#!/usr/bin/env python3
# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-24 13-29-57
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This module integrates with:
# 1) PubChem PUG-REST / AutoComplete public services (NCBI / NIH).
# 2) requests (Apache-2.0) for HTTP transport.
# See NOTICE and upstream licenses/terms for details.
"""
pubchem_lookup.py

Lookup PubChem SMILES (prefer IsomericSMILES, fall back to CanonicalSMILES)
from *non-structural* identifiers (names, brand names, internal codes, CAS RNs, InChIKeys, CIDs).

Usage:
  python pubchem_lookup.py input.txt report.csv

Input:
  input.txt - one identifier per line (no header)

Output:
  report.csv - two columns:
      pubchem_input_identifier,pubchem_smiles

Notes on PubChem usage limits:
  This script rate-limits requests (default 5 req/s, per PubChem PUG-REST usage policy) and
  reacts to PubChem dynamic throttling feedback headers (X-Throttling-Control) by slowing down
  automatically and retrying on HTTP 503/429.

Dependencies:
  pip install requests
"""

from __future__ import annotations

import argparse
import csv
import difflib
import os
import random
import re
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import quote

try:
    import requests  # type: ignore
except ImportError as e:  # pragma: no cover
    raise SystemExit(
        "Missing dependency: requests\n"
        "Install with: pip install requests\n"
    ) from e


PUBCHEM_PUG_REST_BASE = "https://pubchem.ncbi.nlm.nih.gov/rest/pug"
PUBCHEM_AUTOCOMPLETE_BASE = "https://pubchem.ncbi.nlm.nih.gov/rest/autocomplete"


# -----------------------------
# Utility: basic string cleanup
# -----------------------------

_SMILES_HINT_CHARS = set("[]=#@\\/")  # characters that strongly suggest SMILES/InChI-like strings


def looks_like_smiles(s: str) -> bool:
    """
    Heuristic to reject SMILES/InChI input, per user's request.
    It's intentionally conservative (few false positives).
    """
    t = s.strip()
    if not t:
        return False
    if t.upper().startswith("INCHI="):
        return True
    # If there are whitespace characters, it's very unlikely to be SMILES.
    if any(ch.isspace() for ch in t):
        return False
    # If it contains strong SMILES-only-ish chars, assume it's SMILES.
    if any(ch in _SMILES_HINT_CHARS for ch in t):
        return True
    # Very rough additional heuristic: long strings with many bond/branch-like chars.
    if len(t) >= 25 and sum(ch in "()+-" for ch in t) >= 3:
        # Still allow e.g. long product codes with hyphens by requiring at least one atom-like char.
        if re.search(r"[BCNOSPFIclbr]", t):
            return True
    return False


def normalize_for_match(s: str) -> str:
    """
    Normalize for fuzzy comparisons (not for submitting to PubChem):
      - lowercase
      - keep alphanumerics as tokens
      - collapse whitespace
    """
    s = s.lower()
    s = re.sub(r"[^0-9a-z]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def generate_query_variants(s: str) -> List[str]:
    """
    Generate a small set of query variants to tolerate common formatting mistakes:
      - extra spaces
      - hyphens vs spaces
      - punctuation noise
    Keep this *small* to control request volume.
    """
    base = s.strip()
    if not base:
        return []
    variants: List[str] = []
    seen = set()

    def add(x: str) -> None:
        x = x.strip()
        if x and x not in seen:
            seen.add(x)
            variants.append(x)

    add(base)
    add(re.sub(r"\s+", " ", base))
    add(re.sub(r"[-_]+", " ", base))
    add(re.sub(r"[-_]+", "", base))
    cleaned = re.sub(r"[^0-9A-Za-z ]+", " ", base)
    add(re.sub(r"\s+", " ", cleaned))
    return variants


# -----------------------------
# CAS RN parsing + validation
# -----------------------------

_CAS_DASHED_RE = re.compile(r"^\s*(\d{2,7})-(\d{2})-(\d)\s*$")
_CAS_DIGITS_RE = re.compile(r"^\s*(\d{5,10})\s*$")


def cas_check_digit_ok(cas: str) -> bool:
    """
    Validate CAS check digit.
    CAS format: X{2..7}-YY-Z
    Check digit Z = (sum_{i=1..n} digit_i_from_right * i) mod 10
    where digit_i_from_right excludes check digit.
    """
    m = _CAS_DASHED_RE.match(cas)
    if not m:
        return False
    left, mid, check = m.group(1), m.group(2), m.group(3)
    digits = list(map(int, list(left + mid)))
    chk = int(check)
    total = 0
    # multiply from rightmost digit of left+mid by 1..n
    for i, d in enumerate(reversed(digits), start=1):
        total += i * d
    return (total % 10) == chk


def normalize_cas(s: str) -> Optional[str]:
    """
    Accept:
      - standard dashed CAS: 50-78-2
      - digits-only: 50782  -> 50-78-2 (validated)
      - with stray spaces: " 50 -78- 2 "
    Returns normalized dashed CAS if valid.
    """
    if not s:
        return None
    t = re.sub(r"\s+", "", s)
    # Commonly, people use en-dash/em-dash; normalize to hyphen.
    t = t.replace("–", "-").replace("—", "-")
    m = _CAS_DASHED_RE.match(t)
    if m:
        cas = f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
        return cas if cas_check_digit_ok(cas) else None
    m2 = _CAS_DIGITS_RE.match(t)
    if m2:
        digits = m2.group(1)
        prefix = digits[:-3]
        mid = digits[-3:-1]
        chk = digits[-1]
        if not (2 <= len(prefix) <= 7):
            return None
        cas = f"{prefix}-{mid}-{chk}"
        return cas if cas_check_digit_ok(cas) else None
    return None


# -----------------------------
# Rate limiting + retries
# -----------------------------

@dataclass
class ThrottleState:
    worst_status: str = "Green"  # Green, Yellow, Red, Black


@dataclass
class LookupCandidate:
    cid: int
    smiles: str
    selected_name: str
    score: float
    source: str


class RateLimiter:
    """
    A simple, thread-safe limiter supporting:
      - max requests per second (default 5)
      - max requests per minute (default 400)
      - dynamic slow-down factor (driven by X-Throttling-Control)
    """

    def __init__(self, base_rps: float = 5.0, max_per_min: int = 400) -> None:
        self.base_rps = float(base_rps)
        self.max_per_min = int(max_per_min)
        self._lock = threading.Lock()
        self._last_req = 0.0
        self._req_times = deque()  # type: deque[float]
        self._rate_factor = 1.0  # >=1.0; 1.0 means full speed

    def set_rate_factor(self, factor: float) -> None:
        # Clamp to avoid absurd sleep times.
        factor = max(1.0, min(float(factor), 10.0))
        with self._lock:
            self._rate_factor = factor

    def maybe_relax(self) -> None:
        # Gradually relax toward 1.0
        with self._lock:
            if self._rate_factor > 1.0:
                self._rate_factor = max(1.0, self._rate_factor * 0.9)

    def acquire(self) -> None:
        while True:
            wait_for = 0.0
            with self._lock:
                now = time.monotonic()

                # Per-minute window
                while self._req_times and (now - self._req_times[0] > 60.0):
                    self._req_times.popleft()

                min_interval = (self._rate_factor / self.base_rps) if self.base_rps > 0 else 0.2
                wait_for = max(0.0, (self._last_req + min_interval) - now)

                if self.max_per_min > 0 and len(self._req_times) >= self.max_per_min:
                    wait_for = max(wait_for, (self._req_times[0] + 60.0) - now)

                if wait_for <= 0.0:
                    self._last_req = now
                    self._req_times.append(now)
                    return

            time.sleep(wait_for)


class PubChemClient:
    def __init__(
        self,
        email_for_user_agent: Optional[str] = None,
        max_rps: float = 5.0,
        max_per_min: int = 400,
        timeout_s: float = 20.0,
        max_retries: int = 6,
    ) -> None:
        self.timeout_s = float(timeout_s)
        self.max_retries = int(max_retries)
        self.limiter = RateLimiter(base_rps=max_rps, max_per_min=max_per_min)
        self.throttle = ThrottleState()

        tool_email = email_for_user_agent or os.environ.get("PUBCHEM_TOOL_EMAIL") or ""
        ua = "pubchem_lookup.py/1.0"
        if tool_email:
            ua += f" ({tool_email})"

        self._base_headers = {
            "User-Agent": ua,
            "Accept": "application/json",
        }

        self._local = threading.local()

        # Caches to minimize calls for duplicates.
        self._cache_lock = threading.Lock()
        self._smiles_cache: Dict[str, Optional[str]] = {}
        self._candidate_cache: Dict[str, List[Dict[str, Any]]] = {}
        self._autocomplete_cache: Dict[str, List[str]] = {}
        self._syn_cache: Dict[int, List[str]] = {}  # CID -> synonyms list (may be large)

    def _session(self) -> requests.Session:
        sess = getattr(self._local, "session", None)
        if sess is None:
            sess = requests.Session()
            sess.headers.update(self._base_headers)
            self._local.session = sess
        return sess

    @staticmethod
    def _worst_status_from_header(x_throttle: str) -> str:
        statuses = re.findall(r"\b(Green|Yellow|Red|Black)\b", x_throttle, flags=re.IGNORECASE)
        if not statuses:
            return "Green"
        # Normalize capitalization
        statuses = [s.capitalize() for s in statuses]
        rank = {"Green": 0, "Yellow": 1, "Red": 2, "Black": 3}
        return max(statuses, key=lambda s: rank.get(s, 0))

    def _update_throttle_from_response(self, headers: Dict[str, str]) -> None:
        x = headers.get("X-Throttling-Control") or headers.get("x-throttling-control")
        if not x:
            # No feedback; slowly relax.
            self.limiter.maybe_relax()
            return

        worst = self._worst_status_from_header(x)
        self.throttle.worst_status = worst
        # Conservative mapping: if PubChem warns, slow down.
        factor = {"Green": 1.0, "Yellow": 1.5, "Red": 2.0, "Black": 3.0}.get(worst, 1.0)
        self.limiter.set_rate_factor(factor)

        if worst == "Green":
            self.limiter.maybe_relax()

    def _get_json(self, url: str, params: Optional[Dict[str, str]] = None) -> Optional[dict]:
        for attempt in range(self.max_retries):
            self.limiter.acquire()
            try:
                resp = self._session().get(url, params=params, timeout=self.timeout_s)
            except requests.RequestException:
                # Network error -> backoff and retry
                backoff = min(30.0, (2.0 ** attempt) + random.random())
                time.sleep(backoff)
                continue

            self._update_throttle_from_response(dict(resp.headers))

            if resp.status_code == 200:
                try:
                    return resp.json()
                except ValueError:
                    return None

            if resp.status_code in (400, 404):
                return None

            if resp.status_code in (429, 503, 500, 502, 504):
                retry_after = resp.headers.get("Retry-After")
                if retry_after:
                    try:
                        sleep_s = float(retry_after)
                    except ValueError:
                        sleep_s = 0.0
                else:
                    sleep_s = 0.0

                # Exponential backoff + jitter (and honor Retry-After if present)
                backoff = min(60.0, (2.0 ** attempt) + random.random())
                time.sleep(max(sleep_s, backoff))
                continue

            # Unexpected status -> don't loop forever
            return None

        return None

    # -----------------------------
    # Core PubChem endpoints
    # -----------------------------

    def _pug_compound_property_by_cid(self, cid: int) -> Optional[str]:
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/cid/{cid}/property/IsomericSMILES,CanonicalSMILES/JSON"
        data = self._get_json(url)
        return self._extract_smiles_from_property_json(data)

    def _pug_compound_property_by_name(self, name: str, name_type: Optional[str] = None) -> List[dict]:
        q = quote(name, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/name/{q}/property/IsomericSMILES,CanonicalSMILES/JSON"
        params = {"name_type": name_type} if name_type else None
        data = self._get_json(url, params=params)
        if not data:
            return []
        props = data.get("PropertyTable", {}).get("Properties", [])
        if isinstance(props, list):
            return [p for p in props if isinstance(p, dict)]
        return []

    def _pug_compound_cids_by_name(self, name: str, name_type: Optional[str] = None) -> List[int]:
        q = quote(name, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/name/{q}/cids/JSON"
        params = {"name_type": name_type} if name_type else None
        data = self._get_json(url, params=params)
        if not data:
            return []
        cids = data.get("IdentifierList", {}).get("CID", [])
        return [int(x) for x in cids] if isinstance(cids, list) else []

    def _pug_substance_cids_by_name(self, name: str, name_type: Optional[str] = None) -> List[int]:
        # Fallback when identifier is present as a Substance synonym but not as a Compound synonym.
        q = quote(name, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/substance/name/{q}/cids/JSON"
        params = {"name_type": name_type} if name_type else None
        data = self._get_json(url, params=params)
        if not data:
            return []
        cids = data.get("IdentifierList", {}).get("CID", [])
        return [int(x) for x in cids] if isinstance(cids, list) else []

    def _pug_compound_synonyms_by_cid(self, cid: int) -> List[str]:
        with self._cache_lock:
            if cid in self._syn_cache:
                return self._syn_cache[cid]

        url = f"{PUBCHEM_PUG_REST_BASE}/compound/cid/{cid}/synonyms/JSON"
        data = self._get_json(url)
        syns: List[str] = []
        if data:
            infos = data.get("InformationList", {}).get("Information", [])
            if isinstance(infos, list) and infos:
                info0 = infos[0]
                if isinstance(info0, dict):
                    syns_raw = info0.get("Synonym", [])
                    if isinstance(syns_raw, list):
                        syns = [str(x) for x in syns_raw if isinstance(x, (str, int))]
        with self._cache_lock:
            self._syn_cache[cid] = syns
        return syns

    def _autocomplete_terms(self, query: str, limit: int = 10) -> List[str]:
        key = normalize_for_match(query)
        with self._cache_lock:
            if key in self._autocomplete_cache:
                return list(self._autocomplete_cache[key])

        # Per PubChem docs: /rest/autocomplete/<dictionary>/<term>/json?limit=...
        # We use dictionary=compound.
        q = quote(query, safe="")
        url = f"{PUBCHEM_AUTOCOMPLETE_BASE}/compound/{q}/json"
        data = self._get_json(url, params={"limit": str(limit)})

        terms: List[str] = []
        if isinstance(data, dict):
            # Most common key name (from PubChem docs): "dictionary_terms"
            for k in ("dictionary_terms", "dictionaryTerms", "terms", "suggestions"):
                v = data.get(k)
                if isinstance(v, list) and all(isinstance(x, str) for x in v):
                    terms = v
                    break
            if not terms:
                # Fallback: first list-of-strings found anywhere
                for v in data.values():
                    if isinstance(v, list) and v and all(isinstance(x, str) for x in v):
                        terms = v
                        break

        # Deduplicate while preserving order
        dedup: List[str] = []
        seen = set()
        for t in terms:
            t2 = t.strip()
            if t2 and t2.lower() not in seen:
                seen.add(t2.lower())
                dedup.append(t2)

        with self._cache_lock:
            self._autocomplete_cache[key] = list(dedup)
        return dedup

    # -----------------------------
    # Extraction + scoring
    # -----------------------------

    @staticmethod
    def _extract_smiles_from_property_record(rec: dict) -> Optional[str]:
        # Prefer IsomericSMILES; fall back to CanonicalSMILES.
        for key in ("IsomericSMILES", "SMILES", "CanonicalSMILES", "ConnectivitySMILES"):
            v = rec.get(key)
            if isinstance(v, str) and v.strip():
                return v.strip()
        return None

    def _extract_smiles_from_property_json(self, data: Optional[dict]) -> Optional[str]:
        if not data:
            return None
        props = data.get("PropertyTable", {}).get("Properties", [])
        if isinstance(props, list) and props:
            return self._extract_smiles_from_property_record(props[0])
        return None

    @staticmethod
    def _similarity(a: str, b: str) -> float:
        # Combine SequenceMatcher ratio with token overlap.
        a_n = normalize_for_match(a)
        b_n = normalize_for_match(b)
        if not a_n or not b_n:
            return 0.0
        ratio = difflib.SequenceMatcher(None, a_n, b_n).ratio()
        a_tokens = set(a_n.split())
        b_tokens = set(b_n.split())
        jacc = (len(a_tokens & b_tokens) / len(a_tokens | b_tokens)) if (a_tokens | b_tokens) else 0.0
        return 0.7 * ratio + 0.3 * jacc

    def _choose_best_cid_by_synonyms(self, query: str, cids: Sequence[int]) -> Optional[int]:
        # Use synonyms to disambiguate.
        best_cid: Optional[int] = None
        best_score = -1.0
        for cid in cids:
            syns = self._pug_compound_synonyms_by_cid(cid)
            # quick check: exact match on normalized string
            qn = normalize_for_match(query)
            for s in syns[:2000]:  # cap work for huge synonym lists
                if normalize_for_match(s) == qn:
                    return cid
            # otherwise compute max similarity against a subset
            score = 0.0
            for s in syns[:200]:  # cap comparisons
                score = max(score, self._similarity(query, s))
                if score >= 0.98:
                    break
            if score > best_score:
                best_score = score
                best_cid = cid
        return best_cid

    def _cid_similarity_details(
        self,
        query: str,
        cid: int,
        *,
        exact_scan_limit: int = 1000,
        fuzzy_scan_limit: int = 200,
    ) -> Tuple[float, str]:
        syns = self._pug_compound_synonyms_by_cid(cid)
        if not syns:
            return 0.0, ""
        qn = normalize_for_match(query)
        if qn:
            for s in syns[:max(1, exact_scan_limit)]:
                if normalize_for_match(s) == qn:
                    return 1.0, s
        best_score = 0.0
        best_name = ""
        for s in syns[:max(1, fuzzy_scan_limit)]:
            sc = self._similarity(query, s)
            if sc > best_score:
                best_score = sc
                best_name = s
            if best_score >= 0.995:
                break
        return best_score, best_name

    @staticmethod
    def _candidate_dict(c: LookupCandidate) -> Dict[str, Any]:
        return {
            "cid": int(c.cid),
            "smiles": str(c.smiles or "").strip(),
            "selected_name": str(c.selected_name or "").strip(),
            "score": float(c.score),
            "source": str(c.source or "").strip(),
        }

    def _build_candidates_from_cids(
        self,
        query: str,
        cid_order: Sequence[int],
        *,
        base_scores: Optional[Dict[int, float]] = None,
        name_hints: Optional[Dict[int, str]] = None,
        smiles_hints: Optional[Dict[int, str]] = None,
        source_label: str = "name",
        max_candidates: int = 3,
        max_cids_scan: int = 16,
    ) -> List[LookupCandidate]:
        base_scores = dict(base_scores or {})
        name_hints = dict(name_hints or {})
        smiles_hints = dict(smiles_hints or {})
        seen_cids = set()
        out: List[LookupCandidate] = []

        for cid0 in (cid_order or []):
            try:
                cid = int(cid0)
            except Exception:
                continue
            if cid <= 0 or cid in seen_cids:
                continue
            seen_cids.add(cid)
            if len(seen_cids) > max(1, int(max_cids_scan)):
                break

            smi = (smiles_hints.get(cid) or "").strip()
            if not smi:
                smi = (self._pug_compound_property_by_cid(cid) or "").strip()
            if not smi:
                continue

            syn_score, syn_name = self._cid_similarity_details(query, cid)
            base = float(base_scores.get(cid, 0.0) or 0.0)
            score = max(base, syn_score)
            sel_name = syn_name or (name_hints.get(cid) or "").strip() or f"CID {cid}"

            out.append(
                LookupCandidate(
                    cid=cid,
                    smiles=smi,
                    selected_name=sel_name,
                    score=score,
                    source=source_label,
                )
            )

        out.sort(key=lambda c: (float(c.score), -int(c.cid)), reverse=True)
        return out[: max(1, int(max_candidates))]

    def _lookup_candidates_by_cas(
        self,
        cas: str,
        *,
        max_candidates: int = 3,
    ) -> List[LookupCandidate]:
        cids: List[int] = []
        q = quote(cas, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/xref/RN/{q}/cids/JSON"
        data = self._get_json(url)
        if data:
            raw = data.get("IdentifierList", {}).get("CID", [])
            if isinstance(raw, list):
                try:
                    cids = [int(x) for x in raw]
                except Exception:
                    cids = []

        if not cids:
            cids = self._pug_compound_cids_by_name(cas, name_type=None)
        if not cids:
            cids = self._pug_substance_cids_by_name(cas, name_type=None)
        if not cids:
            return []

        base_scores = {int(cid): 0.98 for cid in cids[:24] if int(cid) > 0}
        name_hints = {int(cid): cas for cid in cids[:24] if int(cid) > 0}
        return self._build_candidates_from_cids(
            cas,
            cids,
            base_scores=base_scores,
            name_hints=name_hints,
            source_label="cas",
            max_candidates=max_candidates,
            max_cids_scan=max(8, int(max_candidates) * 5),
        )

    def _lookup_candidates_by_name(
        self,
        name: str,
        *,
        max_candidates: int = 3,
    ) -> List[LookupCandidate]:
        variants = generate_query_variants(name)[:4]
        cid_order: List[int] = []
        base_scores: Dict[int, float] = {}
        name_hints: Dict[int, str] = {}
        smiles_hints: Dict[int, str] = {}

        def _add_cid(cid0: int, score: float, hint: str = "", smi_hint: str = "") -> None:
            try:
                cid = int(cid0)
            except Exception:
                return
            if cid <= 0:
                return
            if cid not in base_scores:
                cid_order.append(cid)
            base_scores[cid] = max(float(base_scores.get(cid, 0.0) or 0.0), float(score))
            if hint and cid not in name_hints:
                name_hints[cid] = str(hint).strip()
            if smi_hint and cid not in smiles_hints:
                smiles_hints[cid] = str(smi_hint).strip()

        # 1) Exact compound name property lookups.
        for q in variants:
            props = self._pug_compound_property_by_name(q, name_type=None)
            for p in props[:40]:
                cid = p.get("CID")
                if not isinstance(cid, int):
                    continue
                smi = self._extract_smiles_from_property_record(p) or ""
                _add_cid(cid, 0.95, hint=q, smi_hint=smi)
            if len(cid_order) >= max(8, max_candidates * 4):
                break

        # 2) Broader matching by words.
        if len(cid_order) < max(8, max_candidates * 3):
            for q in variants:
                props = self._pug_compound_property_by_name(q, name_type="word")
                for p in props[:40]:
                    cid = p.get("CID")
                    if not isinstance(cid, int):
                        continue
                    smi = self._extract_smiles_from_property_record(p) or ""
                    _add_cid(cid, 0.82, hint=q, smi_hint=smi)
                if len(cid_order) >= max(10, max_candidates * 5):
                    break

        # 3) CID-only lookups (compound first, then substance).
        if len(cid_order) < max(8, max_candidates * 3):
            for q in variants:
                for cid in self._pug_compound_cids_by_name(q, name_type="word")[:24]:
                    _add_cid(cid, 0.72, hint=q)
                if len(cid_order) >= max(10, max_candidates * 5):
                    break

        if len(cid_order) < max(6, max_candidates * 2):
            for q in variants:
                for cid in self._pug_substance_cids_by_name(q, name_type="word")[:24]:
                    _add_cid(cid, 0.62, hint=q)
                if len(cid_order) >= max(10, max_candidates * 5):
                    break

        # 4) Light fuzzy fallback via autocomplete suggestions.
        if len(cid_order) < max(3, max_candidates):
            suggestions: List[str] = []
            for q in variants[:2]:
                suggestions.extend(self._autocomplete_terms(q, limit=6))
            suggestions = self._rank_suggestions(name, suggestions, top_n=4)
            for s in suggestions:
                props = self._pug_compound_property_by_name(s, name_type=None)
                for p in props[:20]:
                    cid = p.get("CID")
                    if not isinstance(cid, int):
                        continue
                    smi = self._extract_smiles_from_property_record(p) or ""
                    _add_cid(cid, 0.60, hint=s, smi_hint=smi)
                for cid in self._pug_compound_cids_by_name(s, name_type="word")[:12]:
                    _add_cid(cid, 0.55, hint=s)
                if len(cid_order) >= max(10, max_candidates * 5):
                    break

        if not cid_order:
            return []
        return self._build_candidates_from_cids(
            name,
            cid_order,
            base_scores=base_scores,
            name_hints=name_hints,
            smiles_hints=smiles_hints,
            source_label="name",
            max_candidates=max_candidates,
            max_cids_scan=max(8, int(max_candidates) * 5),
        )

    def lookup_candidates(self, identifier: str, max_candidates: int = 3) -> List[Dict[str, Any]]:
        ident = str(identifier or "").strip()
        if not ident:
            return []
        max_candidates = max(1, min(int(max_candidates or 0) or 3, 10))

        cache_key = f"CANDS::{max_candidates}::{ident}"
        with self._cache_lock:
            if cache_key in self._candidate_cache:
                return [dict(x) for x in self._candidate_cache[cache_key]]

        if looks_like_smiles(ident):
            with self._cache_lock:
                self._candidate_cache[cache_key] = []
            return []

        out: List[LookupCandidate] = []

        cid = self._parse_cid(ident)
        if cid is not None:
            smi = self._pug_compound_property_by_cid(cid)
            if smi:
                out = [LookupCandidate(cid=cid, smiles=smi, selected_name=f"CID {cid}", score=1.0, source="cid")]
        else:
            inchikey = self._parse_inchikey(ident)
            if inchikey is not None:
                q = quote(inchikey, safe="")
                cids = self._pug_compound_cids_by_name(inchikey, name_type=None)
                if not cids:
                    cids = self._pug_compound_cids_by_name(inchikey, name_type="word")
                if not cids:
                    url = f"{PUBCHEM_PUG_REST_BASE}/compound/inchikey/{q}/cids/JSON"
                    data = self._get_json(url)
                    raw = (data or {}).get("IdentifierList", {}).get("CID", [])
                    if isinstance(raw, list):
                        try:
                            cids = [int(x) for x in raw]
                        except Exception:
                            cids = []
                if cids:
                    out = self._build_candidates_from_cids(
                        inchikey,
                        cids,
                        base_scores={int(x): 0.95 for x in cids[:24]},
                        name_hints={int(x): inchikey for x in cids[:24]},
                        source_label="inchikey",
                        max_candidates=max_candidates,
                        max_cids_scan=max(8, max_candidates * 5),
                    )
            else:
                cas = normalize_cas(ident)
                if cas:
                    out = self._lookup_candidates_by_cas(cas, max_candidates=max_candidates)
                else:
                    out = self._lookup_candidates_by_name(ident, max_candidates=max_candidates)

        packed = [self._candidate_dict(c) for c in out[:max_candidates]]
        with self._cache_lock:
            self._candidate_cache[cache_key] = [dict(x) for x in packed]
        return packed

    # -----------------------------
    # Public: lookup logic
    # -----------------------------

    def lookup_smiles(self, identifier: str) -> Optional[str]:
        ident = identifier.strip()
        if not ident:
            return None

        cache_key = f"ID::{ident}"
        with self._cache_lock:
            if cache_key in self._smiles_cache:
                return self._smiles_cache[cache_key]

        # Reject SMILES-like input (per user request)
        if looks_like_smiles(ident):
            with self._cache_lock:
                self._smiles_cache[cache_key] = None
            return None

        # Support CID inputs too (helpful for mixed identifier lists)
        cid = self._parse_cid(ident)
        if cid is not None:
            smiles = self._pug_compound_property_by_cid(cid)
            with self._cache_lock:
                self._smiles_cache[cache_key] = smiles
            return smiles

        # Support InChIKey inputs
        inchikey = self._parse_inchikey(ident)
        if inchikey is not None:
            smiles = self._lookup_smiles_by_inchikey(inchikey)
            with self._cache_lock:
                self._smiles_cache[cache_key] = smiles
            return smiles

        # Prefer CAS logic if identifier is (or can be made into) a valid CAS RN.
        cas = normalize_cas(ident)
        if cas:
            smiles = self._lookup_smiles_by_cas(cas)
            with self._cache_lock:
                self._smiles_cache[cache_key] = smiles
            return smiles

        # Otherwise treat as a name/synonym/trade name/internal code.
        smiles = self._lookup_smiles_by_name(ident)
        with self._cache_lock:
            self._smiles_cache[cache_key] = smiles
        return smiles

    @staticmethod
    def _parse_cid(s: str) -> Optional[int]:
        t = s.strip()
        m = re.match(r"^(?:CID\s*)?(\d{1,12})$", t, flags=re.IGNORECASE)
        if not m:
            return None
        try:
            return int(m.group(1))
        except ValueError:
            return None

    @staticmethod
    def _parse_inchikey(s: str) -> Optional[str]:
        t = s.strip().upper()
        # InChIKey: 27 chars with two dashes, e.g. BSYNRYMUTXBXSQ-UHFFFAOYSA-N
        if re.fullmatch(r"[A-Z]{14}-[A-Z]{10}-[A-Z]", t):
            return t
        return None

    def _lookup_smiles_by_inchikey(self, inchikey: str) -> Optional[str]:
        q = quote(inchikey, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/inchikey/{q}/property/IsomericSMILES,CanonicalSMILES/JSON"
        data = self._get_json(url)
        return self._extract_smiles_from_property_json(data)

    def _lookup_smiles_by_cas(self, cas: str) -> Optional[str]:
        # 1) Try xref/RN (CAS Registry Number). If unavailable, fall back to name-based lookup.
        cids: List[int] = []

        # Try compound/xref/RN -> CIDs
        q = quote(cas, safe="")
        url = f"{PUBCHEM_PUG_REST_BASE}/compound/xref/RN/{q}/cids/JSON"
        data = self._get_json(url)
        if data:
            raw = data.get("IdentifierList", {}).get("CID", [])
            if isinstance(raw, list):
                cids = [int(x) for x in raw]

        # Fallback: compound/name/<CAS> often works too (CAS listed among synonyms)
        if not cids:
            cids = self._pug_compound_cids_by_name(cas)

        # Fallback: substance/name/<CAS>/cids can help when CAS is present in a Substance record
        # but not in the standardized Compound record.
        if not cids:
            cids = self._pug_substance_cids_by_name(cas)

        if not cids:
            return None

        # If multiple CIDs, try to pick the one whose synonyms best match the CAS.
        best_cid = cids[0] if len(cids) == 1 else (self._choose_best_cid_by_synonyms(cas, cids) or cids[0])
        return self._pug_compound_property_by_cid(best_cid)

    def _lookup_smiles_by_name(self, name: str) -> Optional[str]:
        # 1) Try direct property lookup with a few query variants (complete name resolution)
        for q in generate_query_variants(name):
            props = self._pug_compound_property_by_name(q, name_type=None)
            smiles = self._best_smiles_from_property_records(name, props)
            if smiles:
                return smiles

        # 2) Broader matching via name_type=word
        for q in generate_query_variants(name):
            props = self._pug_compound_property_by_name(q, name_type="word")
            smiles = self._best_smiles_from_property_records(name, props)
            if smiles:
                return smiles

        # 3) Fuzzy correction via PubChem Auto-Complete (supports fuzzy matching)
        suggestions: List[str] = []
        for q in generate_query_variants(name):
            suggestions.extend(self._autocomplete_terms(q, limit=10))

        # Rank suggestions by local similarity to prioritize likely matches
        suggestions = self._rank_suggestions(name, suggestions, top_n=15)

        for s in suggestions:
            props = self._pug_compound_property_by_name(s, name_type=None)
            smiles = self._best_smiles_from_property_records(name, props)
            if smiles:
                return smiles

        # 4) Last-chance: name -> CIDs (compound, then substance), then property by CID
        for q in generate_query_variants(name):
            cids = self._pug_compound_cids_by_name(q, name_type="word")
            if not cids:
                cids = self._pug_substance_cids_by_name(q, name_type="word")
            if cids:
                best_cid = cids[0] if len(cids) == 1 else (self._choose_best_cid_by_synonyms(name, cids) or cids[0])
                smi = self._pug_compound_property_by_cid(best_cid)
                if smi:
                    return smi

        return None

    def _best_smiles_from_property_records(self, query: str, props: Sequence[dict]) -> Optional[str]:
        if not props:
            return None
        if len(props) == 1:
            return self._extract_smiles_from_property_record(props[0])
        cids = [int(p.get("CID")) for p in props if isinstance(p.get("CID"), int)]
        if not cids:
            # fallback: just take first record
            return self._extract_smiles_from_property_record(props[0])
        best_cid = self._choose_best_cid_by_synonyms(query, cids) or cids[0]
        for p in props:
            if p.get("CID") == best_cid:
                return self._extract_smiles_from_property_record(p)
        return self._extract_smiles_from_property_record(props[0])

    def _rank_suggestions(self, query: str, suggestions: Sequence[str], top_n: int = 15) -> List[str]:
        # Deduplicate first
        seen = set()
        uniq: List[str] = []
        for s in suggestions:
            k = normalize_for_match(s)
            if k and k not in seen:
                seen.add(k)
                uniq.append(s)

        scored = [(self._similarity(query, s), s) for s in uniq]
        scored.sort(key=lambda x: x[0], reverse=True)

        out: List[str] = []
        for _, s in scored[:max(1, top_n)]:
            out.append(s)
        return out


# -----------------------------
# Public batch helper (server integration)
# -----------------------------

def lookup_pubchem_candidates_for_queries(
    queries: Sequence[str],
    *,
    max_candidates: int = 3,
    email_for_user_agent: Optional[str] = None,
    max_rps: float = 5.0,
    max_per_min: int = 300,
    timeout_s: float = 8.0,
    max_retries: int = 2,
) -> Dict[str, Any]:
    max_candidates = max(1, min(int(max_candidates or 0) or 3, 10))
    client = PubChemClient(
        email_for_user_agent=email_for_user_agent,
        max_rps=float(max_rps),
        max_per_min=int(max_per_min),
        timeout_s=float(timeout_s),
        max_retries=int(max_retries),
    )

    ordered: List[str] = []
    seen = set()
    for raw in (queries or []):
        s = str(raw or "").strip()
        if not s:
            continue
        if len(s) > 256:
            s = s[:256]
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    items: List[Dict[str, Any]] = []
    resolved = 0
    ambiguous = 0
    not_found = 0
    errors = 0

    for q in ordered:
        try:
            cands = client.lookup_candidates(q, max_candidates=max_candidates)
            if cands:
                resolved += 1
                if len(cands) > 1:
                    ambiguous += 1
            else:
                not_found += 1
            items.append({"query": q, "candidates": cands, "error": ""})
        except Exception as e:
            errors += 1
            not_found += 1
            items.append({"query": q, "candidates": [], "error": f"{type(e).__name__}: {e}"})

    return {
        "items": items,
        "stats": {
            "input": len(ordered),
            "resolved": int(resolved),
            "ambiguous": int(ambiguous),
            "not_found": int(not_found),
            "errors": int(errors),
            "worst_throttle_status": str(client.throttle.worst_status or "Green"),
        },
    }


# -----------------------------
# CLI + file processing
# -----------------------------

def iter_identifiers_from_file(path: str) -> Iterable[str]:
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.rstrip("\n\r")
            if not line.strip():
                continue
            yield line


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Lookup PubChem SMILES from names/CAS/InChIKey/CID using PUG-REST with fuzzy fallback.",
    )
    parser.add_argument("input_txt", help="Input text file, one identifier per line.")
    parser.add_argument("output_csv", help="Output CSV file (two columns: pubchem_input_identifier,pubchem_smiles).")
    parser.add_argument("--workers", type=int, default=4, help="Number of worker threads (default: 4).")
    parser.add_argument("--max-rps", type=float, default=5.0, help="Max requests per second (default: 5).")
    parser.add_argument("--email", type=str, default=None, help="Email to include in User-Agent (recommended by NCBI).")

    args = parser.parse_args(argv)

    input_path = args.input_txt
    output_path = args.output_csv

    if not os.path.exists(input_path):
        print(f"ERROR: input file not found: {input_path}", file=sys.stderr)
        return 2

    # PubChem usage policy: no more than 5 req/s, 400 req/min, dynamic throttling may lower. (see PubChem PUG-REST papers)
    client = PubChemClient(
        email_for_user_agent=args.email,
        max_rps=args.max_rps,
        max_per_min=400,
        timeout_s=20.0,
        max_retries=6,
    )

    identifiers = list(iter_identifiers_from_file(input_path))
    total = len(identifiers)
    if total == 0:
        print("No identifiers found in input file (after removing blank lines).", file=sys.stderr)
        # still write header
        with open(output_path, "w", newline="", encoding="utf-8") as out_f:
            w = csv.writer(out_f)
            w.writerow(["pubchem_input_identifier", "pubchem_smiles"])
        return 0

    # Write CSV incrementally, keeping input order even with concurrency.
    with open(output_path, "w", newline="", encoding="utf-8") as out_f:
        writer = csv.writer(out_f)
        writer.writerow(["pubchem_input_identifier", "pubchem_smiles"])

        # Producer/consumer with limited in-flight futures so we can stream output.
        from concurrent.futures import ThreadPoolExecutor, FIRST_COMPLETED, wait

        max_workers = max(1, int(args.workers))
        in_flight: Dict[object, int] = {}
        buffer: Dict[int, Optional[str]] = {}
        next_to_write = 0

        def submit_one(executor: ThreadPoolExecutor, idx: int, ident: str) -> None:
            fut = executor.submit(client.lookup_smiles, ident)
            in_flight[fut] = idx

        it = iter(enumerate(identifiers))
        with ThreadPoolExecutor(max_workers=max_workers) as ex:
            # Prime queue
            prefetch = max_workers * 4
            for _ in range(min(prefetch, total)):
                idx, ident = next(it)
                submit_one(ex, idx, ident)

            processed = 0
            last_progress_t = time.monotonic()

            while in_flight:
                done, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                for fut in done:
                    idx = in_flight.pop(fut)
                    try:
                        buffer[idx] = fut.result()
                    except Exception as e:
                        buffer[idx] = None
                        print(f"WARNING: lookup failed for line {idx+1}: {identifiers[idx]} ({e})", file=sys.stderr)

                    processed += 1

                # Write any contiguous results
                while next_to_write in buffer:
                    ident = identifiers[next_to_write]
                    smiles = buffer.pop(next_to_write)
                    writer.writerow([ident, smiles or ""])
                    next_to_write += 1

                # Submit more tasks to keep pipeline full
                while len(in_flight) < prefetch:
                    try:
                        idx, ident = next(it)
                    except StopIteration:
                        break
                    submit_one(ex, idx, ident)

                # Simple progress
                now = time.monotonic()
                if now - last_progress_t >= 2.0:
                    print(f"Processed {processed}/{total} identifiers...", file=sys.stderr)
                    last_progress_t = now

    print(f"Done. Wrote: {output_path}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
