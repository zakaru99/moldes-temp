# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
cas_scifinder_lookup.py
======================

Programmatic wrapper around `get_cas_info.py` for the Molecular Designer web app.

The UI only needs two pieces of data per hit:
  - similarity_score
  - scifinder_link

This module provides a safe, concurrency-limited, cached lookup that can be called
from the local API server without invoking the CLI flow of `get_cas_info.py`.
"""

from __future__ import annotations

import os
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from rdkit import Chem

import get_cas_info

_MODULE_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _MODULE_DIR.parent if _MODULE_DIR.name in {"backend_data", "backend_general"} else _MODULE_DIR


DEFAULT_EXACT_THRESHOLD = 0.999999
DEFAULT_RETURN_COUNT = 5
DEFAULT_ISOTOPE_WEIGHT = getattr(get_cas_info, "DEFAULT_ISOTOPE_WEIGHT", 0.2)


@dataclass(frozen=True)
class CasSciFinderHit:
    similarity_score: float
    scifinder_link: str


@dataclass
class _CacheRecord:
    ts: float
    value: Dict[str, Any]


class _LRU:
    def __init__(self, *, capacity: int) -> None:
        self._cap = max(1, int(capacity))
        self._od: "OrderedDict[str, _CacheRecord]" = OrderedDict()

    def get(self, key: str) -> Optional[_CacheRecord]:
        if not key:
            return None
        try:
            rec = self._od.pop(key)
        except KeyError:
            return None
        self._od[key] = rec
        return rec

    def put(self, key: str, rec: _CacheRecord) -> None:
        if not key:
            return
        try:
            self._od.pop(key, None)
        except Exception:
            pass
        self._od[key] = rec
        while len(self._od) > self._cap:
            try:
                self._od.popitem(last=False)
            except Exception:
                break


def _default_cache_dir() -> Path:
    # Keep runtime artifacts out of repo root; persistent token caching is only
    # supported on Windows (DPAPI), but the lock file still lives here.
    base = os.environ.get("CAS_CACHE_DIR") or str((_PROJECT_ROOT / "assets" / "temp_cas_files" / "shared_caches" / "cas_scifinder").resolve())
    try:
        p = Path(base).expanduser().resolve()
    except Exception:
        p = (_PROJECT_ROOT / "assets" / "temp_cas_files" / "shared_caches" / "cas_scifinder").resolve()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return p


def _canonicalize_smiles(input_smiles: str) -> Tuple[str, str]:
    s = (input_smiles or "").lstrip("\ufeff").strip()
    if not s:
        return "", "Empty SMILES"
    if len(s) > 20000:
        return "", "SMILES too long"
    try:
        mol = Chem.MolFromSmiles(s)
        if mol is None:
            return "", "Invalid SMILES"
        mol = get_cas_info.desalt_largest_fragment(mol)
        canon = Chem.MolToSmiles(mol, isomericSmiles=True)
        return canon, ""
    except Exception as exc:
        return "", f"Failed to parse SMILES: {exc}"


class CasSciFinderService:
    def __init__(
        self,
        *,
        cache_ttl_s: float,
        cache_size: int,
        max_concurrency: int,
        min_request_interval_s: float,
        return_count: int,
        exact_threshold: float,
        isotope_weight: float,
    ) -> None:
        self._cache_ttl_s = max(0.0, float(cache_ttl_s))
        self._cache = _LRU(capacity=max(16, int(cache_size)))
        self._cache_lock = threading.Lock()

        self._sem = threading.Semaphore(max(1, int(max_concurrency)))
        self._call_lock = threading.Lock()  # requests.Session is not thread-safe

        self._return_count = max(1, min(int(return_count), 100))
        self._exact_threshold = float(exact_threshold)
        self._isotope_weight = float(isotope_weight)

        creds = get_cas_info.load_credentials(credentials_path=None, client_id=None, client_secret=None)
        rate_limiter = get_cas_info.RateLimiter(min_interval_seconds=float(min_request_interval_s))
        self._cas_session = get_cas_info.CasSession(creds, rate_limiter=rate_limiter, cache_dir=_default_cache_dir())
        self._cas_api = get_cas_info.CasApi(self._cas_session)

    def _cache_get(self, canon_smiles: str) -> Optional[Dict[str, Any]]:
        if not canon_smiles:
            return None
        with self._cache_lock:
            rec = self._cache.get(canon_smiles)
        if rec is None:
            return None
        if self._cache_ttl_s > 0:
            try:
                if (time.time() - float(rec.ts or 0.0)) > self._cache_ttl_s:
                    return None
            except Exception:
                return None
        return dict(rec.value or {})

    def _cache_put(self, canon_smiles: str, value: Dict[str, Any]) -> None:
        if not canon_smiles:
            return
        try:
            rec = _CacheRecord(ts=time.time(), value=dict(value or {}))
        except Exception:
            return
        with self._cache_lock:
            self._cache.put(canon_smiles, rec)

    def lookup(self, input_smiles: str) -> Dict[str, Any]:
        canon, err = _canonicalize_smiles(input_smiles)
        if not canon:
            return {"status": "invalid_smiles", "normalized_smiles": "", "hits": [], "error": err or "Invalid SMILES"}

        cached = self._cache_get(canon)
        if cached is not None:
            return cached

        # Concurrency + session safety: bound active lookups and serialize session usage.
        with self._sem:
            with self._call_lock:
                query_smiles_used, match_type, hits, error = get_cas_info.process_smiles_line(
                    self._cas_api,
                    input_smiles=canon,
                    return_count=self._return_count,
                    isotope_weight=self._isotope_weight,
                )

        if match_type == "error":
            return {
                "status": "error",
                "normalized_smiles": query_smiles_used or canon,
                "hits": [],
                "error": error or "CAS info request error",
            }

        # Map ParsedHit -> minimal payload.
        payload_hits: List[Dict[str, Any]] = []
        try:
            for h in (hits or []):
                try:
                    sim = float(getattr(h, "similarity", 0.0))
                except Exception:
                    sim = 0.0
                try:
                    uri = str(getattr(h, "cas_uri", "") or "").strip()
                except Exception:
                    uri = ""
                link = get_cas_info.scifinder_substance_link(uri) if uri else ""
                if not link:
                    continue
                payload_hits.append({"similarity_score": sim, "scifinder_link": link})
        except Exception:
            payload_hits = []

        # Treat near-1.0 as exact (UI prefers a tolerant threshold).
        status = "none"
        if payload_hits:
            top_sim = 0.0
            try:
                top_sim = float(payload_hits[0].get("similarity_score") or 0.0)
            except Exception:
                top_sim = 0.0
            if match_type == "exact" or top_sim >= self._exact_threshold:
                status = "exact"
                payload_hits = payload_hits[:1]
            else:
                status = "similar"
                payload_hits = payload_hits[: self._return_count]

        result = {
            "status": status,
            "normalized_smiles": query_smiles_used or canon,
            "hits": payload_hits,
            "error": "",
        }
        self._cache_put(canon, result)
        return result


_DEFAULT_SERVICE_LOCK = threading.Lock()
_DEFAULT_SERVICE: Optional[CasSciFinderService] = None


def _get_default_service() -> CasSciFinderService:
    global _DEFAULT_SERVICE
    with _DEFAULT_SERVICE_LOCK:
        if _DEFAULT_SERVICE is not None:
            return _DEFAULT_SERVICE

        cache_ttl_s = float(os.environ.get("CAS_SCIFINDER_CACHE_TTL_S", "86400") or "86400")
        cache_size = int(os.environ.get("CAS_SCIFINDER_CACHE_SIZE", "10000") or "10000")
        max_conc = int(os.environ.get("CAS_SCIFINDER_MAX_CONC", "1") or "1")
        min_interval_s = float(os.environ.get("CAS_SCIFINDER_MIN_INTERVAL_S", "1.0") or "1.0")
        return_count = int(os.environ.get("CAS_SCIFINDER_RETURN_COUNT", str(DEFAULT_RETURN_COUNT)) or str(DEFAULT_RETURN_COUNT))
        exact_thr = float(os.environ.get("CAS_SCIFINDER_EXACT_THRESHOLD", str(DEFAULT_EXACT_THRESHOLD)) or str(DEFAULT_EXACT_THRESHOLD))
        isotope_weight = float(os.environ.get("CAS_SCIFINDER_ISOTOPE_WEIGHT", str(DEFAULT_ISOTOPE_WEIGHT)) or str(DEFAULT_ISOTOPE_WEIGHT))

        _DEFAULT_SERVICE = CasSciFinderService(
            cache_ttl_s=cache_ttl_s,
            cache_size=cache_size,
            max_concurrency=max_conc,
            min_request_interval_s=min_interval_s,
            return_count=return_count,
            exact_threshold=exact_thr,
            isotope_weight=isotope_weight,
        )
        return _DEFAULT_SERVICE


def lookup_scifinder_info(smiles: str) -> Dict[str, Any]:
    """
    Lookup SciFinder links for a SMILES string.

    Returns a dict with keys:
      - status: exact | similar | none | invalid_smiles | error
      - normalized_smiles: canonical (desalted) SMILES used for the search
      - hits: [{similarity_score: float, scifinder_link: str}, ...]
      - error: optional error message
    """
    svc = _get_default_service()
    return svc.lookup(smiles)
