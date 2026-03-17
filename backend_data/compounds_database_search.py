# MD_FILE_VERSION: 1.0.010 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
compounds_database_search.py

Backend search engine for the Molecular Designer "Search Compounds" feature.

Phase 1 scope
-------------
- Search compound structures by:
  - Structure patterns (substructure / exact; AND / OR; optional inversion)
  - Text filters (exact-match):
      stereo_category
      registered_by
      supplier
      project
      project_id
      project_distribution_code
      assays
- Reuse the same RDKit structure-matching behavior as the existing Filter pane
  via `structure_filter.evaluate_structure_filter`.
- Build and refresh a local cache file:
      search_compounds_database_filters_cache.txt
  containing distinct values for the supported text filters.

Design notes
------------
- DB access is read-only and uses the same Synaptic credentials path used by
  `get_well_data.py`.
- SQL is parameterized.
- Search semantics are structure-level. For text/assay filters this means:
  a structure matches if ANY lot of that structure satisfies each filter card,
  with per-card AND/OR and inversion applied.
"""

from __future__ import annotations

import argparse
from collections import OrderedDict
import csv
import json
import os
import re
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

_MODULE_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _MODULE_DIR.parent if _MODULE_DIR.name in {"backend_data", "backend_general"} else _MODULE_DIR
_ASSETS_DIR = (_PROJECT_ROOT / "assets").resolve()
for _p in (_PROJECT_ROOT, _PROJECT_ROOT / "backend_general", _PROJECT_ROOT / "backend_data"):
    _s = str(_p.resolve())
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)

import get_well_data as gwd
import structure_filter

try:
    import get_acas_data as gad
except Exception:
    gad = None

try:
    from md_configuration import resolve_float as _cfg_float
    from md_configuration import resolve_int as _cfg_int
except Exception:
    _cfg_float = None
    _cfg_int = None


def _env_int(name: str, default: int, *, minimum: Optional[int] = None) -> int:
    try:
        value = int(str(os.environ.get(name, "") or "").strip())
    except Exception:
        value = int(default)
    if minimum is not None and value < int(minimum):
        value = int(minimum)
    return int(value)


def _env_float(name: str, default: float, *, minimum: Optional[float] = None) -> float:
    try:
        value = float(str(os.environ.get(name, "") or "").strip())
    except Exception:
        value = float(default)
    if minimum is not None and value < float(minimum):
        value = float(minimum)
    return float(value)


if _cfg_int is not None:
    DEFAULT_CONNECT_TIMEOUT_SECONDS = max(
        1,
        _cfg_int(
            "search_compounds",
            "connect_timeout_s",
            10,
            env_names=("SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S",),
            minimum=1,
        ),
    )
    DEFAULT_STATEMENT_TIMEOUT_SECONDS = _cfg_int(
        "search_compounds",
        "statement_timeout_s",
        120,
        env_names=("SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S",),
        minimum=0,
    )
    _ID_CHUNK_SIZE = max(
        1,
        _cfg_int(
            "search_compounds",
            "id_chunk_size",
            50000,
            env_names=("SEARCH_COMPOUNDS_ID_CHUNK_SIZE",),
            minimum=1,
        ),
    )
    _ASSAY_SELECTOR_CACHE_MAX = max(
        1,
        _cfg_int(
            "search_compounds",
            "assay_selector_cache_max",
            128,
            env_names=("SEARCH_COMPOUNDS_ASSAY_SELECTOR_CACHE_MAX",),
            minimum=1,
        ),
    )
    _ASSAY_EXPERIMENT_CHUNK_SIZE = max(
        1,
        _cfg_int(
            "search_compounds",
            "assay_experiment_chunk_size",
            10,
            env_names=("SEARCH_COMPOUNDS_ASSAY_EXPERIMENT_CHUNK_SIZE",),
            minimum=1,
        ),
    )
else:
    DEFAULT_CONNECT_TIMEOUT_SECONDS = _env_int("SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S", 10, minimum=1)
    DEFAULT_STATEMENT_TIMEOUT_SECONDS = _env_int("SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S", 120, minimum=0)
    _ID_CHUNK_SIZE = _env_int("SEARCH_COMPOUNDS_ID_CHUNK_SIZE", 50000, minimum=1)
    _ASSAY_SELECTOR_CACHE_MAX = _env_int("SEARCH_COMPOUNDS_ASSAY_SELECTOR_CACHE_MAX", 128, minimum=1)
    _ASSAY_EXPERIMENT_CHUNK_SIZE = _env_int("SEARCH_COMPOUNDS_ASSAY_EXPERIMENT_CHUNK_SIZE", 10, minimum=1)

if _cfg_float is not None:
    _ASSAY_SELECTOR_CACHE_TTL_SECONDS = _cfg_float(
        "search_compounds",
        "assay_selector_cache_ttl_s",
        5 * 60.0,
        env_names=("SEARCH_COMPOUNDS_ASSAY_SELECTOR_CACHE_TTL_S",),
        minimum=0.0,
    )
else:
    _ASSAY_SELECTOR_CACHE_TTL_SECONDS = _env_float(
        "SEARCH_COMPOUNDS_ASSAY_SELECTOR_CACHE_TTL_S",
        5 * 60.0,
        minimum=0.0,
    )

DEFAULT_CACHE_FILE_NAME = "search_compounds_database_filters_cache.txt"


def _default_cache_path() -> Path:
    candidates = [
        _ASSETS_DIR / DEFAULT_CACHE_FILE_NAME,
        _MODULE_DIR / DEFAULT_CACHE_FILE_NAME,
        Path.cwd().resolve() / DEFAULT_CACHE_FILE_NAME,
    ]
    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p.resolve()
        except Exception:
            continue
    return candidates[0].resolve()


def _default_assays_catalog_path() -> Path:
    candidates = [
        _ASSETS_DIR / "protocols_assays_cache.txt",
        _MODULE_DIR / "protocols_assays_cache.txt",
        Path.cwd().resolve() / "protocols_assays_cache.txt",
    ]
    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p.resolve()
        except Exception:
            continue
    return candidates[0].resolve()


@dataclass(frozen=True)
class TextSearchFilter:
    key: str
    values: Tuple[str, ...]
    join: str = "or"  # and|or
    inverted: bool = False
    active: bool = True


@dataclass(frozen=True)
class StructureSearchFilter:
    patterns: Tuple[object, ...]
    mode: str = "substructure"  # substructure|exact
    join: str = "and"  # and|or
    inverted: bool = False
    use_chirality: bool = False
    active: bool = True


@dataclass(frozen=True)
class SearchSpec:
    text_filters: Tuple[TextSearchFilter, ...]
    structure_filters: Tuple[StructureSearchFilter, ...]


@dataclass
class SearchResult:
    items: List[Dict[str, str]]
    stats: Dict[str, Any]


_TEXT_FIELD_SQL_EXPR = {
    "stereo_category": "coalesce(b2.stereo_category, '')",
    "registered_by": "coalesce(b2.chemist, '')",
    "supplier": "coalesce(b2.vendor, '')",
    "project": "coalesce(b2.project, '')",
    "project_id": "coalesce(proj2.project_id::text, '')",
    "project_distribution_code": "coalesce(proj2.code, '')",
}

_TEXT_FIELD_LABELS = {
    "stereo_category": "Stereo Category",
    "registered_by": "Registered By",
    "supplier": "Supplier",
    "project": "Project",
    "project_id": "Project ID",
    "project_distribution_code": "Project Distribution Code",
    "assays": "Assays",
}

_TEXT_KEY_ALIASES = {
    "stereo": "stereo_category",
    "stereocategory": "stereo_category",
    "stereo_category": "stereo_category",
    "registered_by": "registered_by",
    "registeredby": "registered_by",
    "chemist": "registered_by",
    "supplier": "supplier",
    "vendor": "supplier",
    "project": "project",
    "project_id": "project_id",
    "projectid": "project_id",
    "project_distribution_code": "project_distribution_code",
    "projectdistributioncode": "project_distribution_code",
    "distribution_code": "project_distribution_code",
    "distributioncode": "project_distribution_code",
    "assay": "assays",
    "assays": "assays",
}


_ASSAY_LABEL_RE = re.compile(r"^(?P<protocol>.*)\((?P<assay>[^()]*)\)(?:\s*,\s*(?P<units>.*))?$")
_ASSAY_SELECTOR_IDS_CACHE_LOCK = threading.Lock()
_ASSAY_SELECTOR_IDS_CACHE: "OrderedDict[Tuple[str, str, str], Tuple[float, Tuple[str, ...]]]" = OrderedDict()


def _normalize_join(value: Any, default: str = "or") -> str:
    v = str(value or "").strip().lower()
    if v == "and":
        return "and"
    if v == "or":
        return "or"
    return default


def _canonical_text_key(raw: Any) -> str:
    key = re.sub(r"[\s_]+", "", str(raw or "").strip().lower())
    return _TEXT_KEY_ALIASES.get(key, "")


def _dedupe_preserve(items: Iterable[str]) -> List[str]:
    out: List[str] = []
    seen = set()
    for raw in items:
        v = str(raw or "").strip()
        if not v:
            continue
        if v in seen:
            continue
        seen.add(v)
        out.append(v)
    return out


def _parse_assay_selector(raw: Any) -> Optional[Dict[str, str]]:
    """
    Parse an assay selector from either a dict or string.

    Accepted forms:
    - {"protocol":"...", "assay":"...", "units":"..."}
    - "Protocol (Assay)"
    - "Protocol (Assay), units"
    - "Assay Name"  (assay-only exact match)
    """
    if isinstance(raw, Mapping):
        protocol = str(raw.get("protocol") or "").strip()
        assay = str(raw.get("assay") or "").strip()
        units = str(raw.get("units") or "").strip()
        if protocol and assay:
            return {"protocol": protocol, "assay": assay, "units": units}
        if assay:
            return {"protocol": "", "assay": assay, "units": units}
        return None

    s = str(raw or "").strip()
    if not s:
        return None

    m = _ASSAY_LABEL_RE.match(s)
    if m:
        protocol = str(m.group("protocol") or "").strip()
        assay = str(m.group("assay") or "").strip()
        units = str(m.group("units") or "").strip()
        if protocol and assay:
            return {"protocol": protocol, "assay": assay, "units": units}

    return {"protocol": "", "assay": s, "units": ""}


def _build_text_filter_condition(filter_obj: TextSearchFilter, *, seed_alias: str = "seed") -> Tuple[str, List[Any]]:
    """Build SQL for a single text filter card as structure-level EXISTS clauses."""
    key = _canonical_text_key(filter_obj.key)
    if not key:
        raise ValueError(f"Unsupported text filter key: {filter_obj.key}")
    if key == "assays":
        return _build_assay_filter_condition(filter_obj, seed_alias=seed_alias)

    expr = _TEXT_FIELD_SQL_EXPR.get(key)
    if not expr:
        raise ValueError(f"Unsupported text filter key: {filter_obj.key}")

    values = _dedupe_preserve(filter_obj.values)
    if not values:
        return "", []

    join_proj = ""
    if key in ("project_id", "project_distribution_code"):
        join_proj = " left join calibr.calibr_projects proj2 on proj2.project_name = b2.project "

    join_mode = _normalize_join(filter_obj.join, default="or")
    params: List[Any] = []
    if join_mode == "or":
        clause = (
            "exists ("
            " select 1"
            " from calibr.batch b2"
            f" {join_proj}"
            f" where b2.structure_id = {seed_alias}.structure_id"
            f" and {expr} = any(%s)"
            ")"
        )
        params.append(values)
    else:
        parts: List[str] = []
        for v in values:
            parts.append(
                "exists ("
                " select 1"
                " from calibr.batch b2"
                f" {join_proj}"
                f" where b2.structure_id = {seed_alias}.structure_id"
                f" and {expr} = %s"
                ")"
            )
            params.append(v)
        clause = "(" + " and ".join(parts) + ")"

    if bool(filter_obj.inverted):
        clause = f"(not ({clause}))"
    return clause, params


def _build_assay_filter_condition(filter_obj: TextSearchFilter, *, seed_alias: str = "seed") -> Tuple[str, List[Any]]:
    selectors_raw = [
        _parse_assay_selector(v)
        for v in _dedupe_preserve(filter_obj.values)
    ]
    selectors = [s for s in selectors_raw if s is not None]
    if not selectors:
        return "", []

    base_from = (
        " from calibr.batch b2"
        " join calibr.ld_api_analysis_group_results aagr on aagr.tested_lot = b2.calibr_id"
        " join calibr.ld_api_experiment ae on ae.id = aagr.experiment_id"
        " join calibr.ld_api_protocol ap on ap.protocol_id = ae.protocol_id"
    )
    base_where = (
        " b2.structure_id is not null"
        " and trim(b2.structure_id) <> ''"
        " and aagr.public_data"
        " and aagr.tested_lot <> 'NA'"
        " and aagr.ls_kind <> 'report file'"
    )

    def selector_predicate(sel: Mapping[str, str], params_out: List[Any]) -> str:
        protocol = str(sel.get("protocol") or "").strip()
        assay = str(sel.get("assay") or "").strip()
        units = str(sel.get("units") or "").strip()

        if protocol:
            parts = ["ap.label_text = %s", "aagr.ls_kind = %s"]
            params_out.append(protocol)
            params_out.append(assay)
            if units:
                parts.append("coalesce(nullif(trim(aagr.unit_kind), ''), '') = %s")
                params_out.append(units)
            return "(" + " and ".join(parts) + ")"

        # Assay-only exact match
        params_out.append(assay)
        return "(aagr.ls_kind = %s)"

    join_mode = _normalize_join(filter_obj.join, default="or")
    params: List[Any] = []

    if join_mode == "or":
        pred_parts: List[str] = []
        for sel in selectors:
            pred_parts.append(selector_predicate(sel, params))
        subquery = (
            "select distinct b2.structure_id"
            + base_from
            + " where "
            + base_where
            + " and ("
            + " or ".join(pred_parts)
            + ")"
        )
    else:
        subquery = ""
        for i, sel in enumerate(selectors):
            local_params: List[Any] = []
            pred = selector_predicate(sel, local_params)
            part = (
                "select distinct b2.structure_id"
                + base_from
                + " where "
                + base_where
                + " and "
                + pred
            )
            params.extend(local_params)
            if i == 0:
                subquery = part
            else:
                subquery = (
                    "select distinct q0.structure_id"
                    + " from ("
                    + subquery
                    + ") q0"
                    + " join ("
                    + part
                    + f") q{i} on q{i}.structure_id = q0.structure_id"
                )

    if bool(filter_obj.inverted):
        clause = f"({seed_alias}.structure_id not in ({subquery}))"
    else:
        clause = f"({seed_alias}.structure_id in ({subquery}))"
    return clause, params


def _connect_db(*, connect_timeout_s: int, statement_timeout_s: int):
    cfg = gwd.default_db_config()
    return gwd.connect_db(
        cfg,
        connect_timeout_seconds=max(1, int(connect_timeout_s)),
        statement_timeout_seconds=int(statement_timeout_s),
    )


def _prune_assay_selector_cache_locked(now: float) -> None:
    stale = [k for k, (exp, _ids) in _ASSAY_SELECTOR_IDS_CACHE.items() if float(exp) <= now]
    for key in stale:
        _ASSAY_SELECTOR_IDS_CACHE.pop(key, None)
    while len(_ASSAY_SELECTOR_IDS_CACHE) > int(_ASSAY_SELECTOR_CACHE_MAX):
        try:
            _ASSAY_SELECTOR_IDS_CACHE.popitem(last=False)
        except Exception:
            break


def _cache_get_assay_selector_ids(cache_key: Tuple[str, str, str]) -> Optional[set[str]]:
    now = time.time()
    with _ASSAY_SELECTOR_IDS_CACHE_LOCK:
        _prune_assay_selector_cache_locked(now)
        rec = _ASSAY_SELECTOR_IDS_CACHE.get(cache_key)
        if not rec:
            return None
        exp, ids = rec
        if float(exp) <= now:
            _ASSAY_SELECTOR_IDS_CACHE.pop(cache_key, None)
            return None
        try:
            _ASSAY_SELECTOR_IDS_CACHE.move_to_end(cache_key)
        except Exception:
            pass
        return set(ids or ())


def _cache_put_assay_selector_ids(cache_key: Tuple[str, str, str], ids: set[str]) -> None:
    now = time.time()
    payload = tuple(sorted(_dedupe_preserve(ids)))
    with _ASSAY_SELECTOR_IDS_CACHE_LOCK:
        _ASSAY_SELECTOR_IDS_CACHE[cache_key] = (now + float(_ASSAY_SELECTOR_CACHE_TTL_SECONDS), payload)
        try:
            _ASSAY_SELECTOR_IDS_CACHE.move_to_end(cache_key)
        except Exception:
            pass
        _prune_assay_selector_cache_locked(now)


def _chunked(seq: Sequence[str], size: int) -> Iterable[List[str]]:
    n = len(seq)
    if n <= 0:
        return
    step = max(1, int(size))
    i = 0
    while i < n:
        yield list(seq[i : i + step])
        i += step


def _update_best_smiles(best: Dict[str, Tuple[str, str]], sid: str, cid: str, smi: str) -> None:
    key = str(sid or "").strip()
    if not key:
        return
    cid_s = str(cid or "")
    smi_s = str(smi or "").strip()

    prev = best.get(key)
    if prev is None:
        best[key] = (cid_s, smi_s)
        return

    prev_cid, prev_smi = prev
    prev_rank = (1 if not prev_smi else 0, prev_cid)
    next_rank = (1 if not smi_s else 0, cid_s)
    if next_rank < prev_rank:
        best[key] = (cid_s, smi_s)


def _fetch_best_smiles_for_ids(
    conn,
    *,
    structure_ids: Optional[set[str]],
    limit: Optional[int],
) -> List[Dict[str, str]]:
    """
    Fetch one preferred smiles per structure_id without DB-wide ORDER BY sorts.

    Preference is deterministic and mirrors prior behavior:
    1) non-empty smiles first
    2) then the smallest calibr_id
    """
    best: Dict[str, Tuple[str, str]] = {}
    ordered_ids: Optional[List[str]] = None

    with conn.cursor() as cur:
        if structure_ids is None:
            # Structure-only (or only inverted filters): stream all rows and reduce in Python.
            cur.execute(
                "select b.structure_id, b.calibr_id, coalesce(b.smiles, '') as smiles"
                " from calibr.batch b"
                " where b.structure_id is not null and trim(b.structure_id) <> ''"
            )
            for sid, cid, smi in list(cur.fetchall() or []):
                _update_best_smiles(best, str(sid or ""), str(cid or ""), str(smi or ""))
            ordered_ids = sorted(best.keys())
        else:
            ordered_ids = sorted(_dedupe_preserve(structure_ids))
            if limit is not None and int(limit) > 0:
                ordered_ids = ordered_ids[: int(limit)]
            if not ordered_ids:
                return []

            for chunk in _chunked(ordered_ids, _ID_CHUNK_SIZE):
                cur.execute(
                    "select b.structure_id, b.calibr_id, coalesce(b.smiles, '') as smiles"
                    " from calibr.batch b"
                    " where b.structure_id = any(%s)",
                    (chunk,),
                )
                for sid, cid, smi in list(cur.fetchall() or []):
                    _update_best_smiles(best, str(sid or ""), str(cid or ""), str(smi or ""))

    if ordered_ids is None:
        ordered_ids = sorted(best.keys())
    elif limit is not None and int(limit) > 0:
        ordered_ids = ordered_ids[: int(limit)]

    out: List[Dict[str, str]] = []
    for sid in ordered_ids:
        rec = best.get(sid)
        if rec is None:
            continue
        out.append({"structure_id": sid, "smiles": rec[1]})
    return out


def _fetch_all_structure_ids(conn) -> set[str]:
    out: set[str] = set()
    with conn.cursor() as cur:
        cur.execute(
            "select b.structure_id"
            " from calibr.batch b"
            " where b.structure_id is not null and trim(b.structure_id) <> ''"
        )
        for (sid,) in list(cur.fetchall() or []):
            s = str(sid or "").strip()
            if s:
                out.add(s)
    return out


def _fetch_structure_ids_for_text_filter(conn, filter_obj: TextSearchFilter) -> set[str]:
    key = _canonical_text_key(filter_obj.key)
    if not key:
        raise ValueError(f"Unsupported text filter key: {filter_obj.key}")
    if key == "assays":
        return _fetch_structure_ids_for_assay_filter(conn, filter_obj)

    expr = _TEXT_FIELD_SQL_EXPR.get(key)
    if not expr:
        raise ValueError(f"Unsupported text filter key: {filter_obj.key}")

    values = _dedupe_preserve(filter_obj.values)
    if not values:
        return set()

    join_proj = ""
    if key in ("project_id", "project_distribution_code"):
        join_proj = " left join calibr.calibr_projects proj2 on proj2.project_name = b2.project "
    base_where = " b2.structure_id is not null and trim(b2.structure_id) <> '' "
    join_mode = _normalize_join(filter_obj.join, default="or")

    if join_mode == "or":
        sql = (
            "select distinct b2.structure_id"
            " from calibr.batch b2"
            f" {join_proj}"
            f" where {base_where}"
            f" and {expr} = any(%s)"
        )
        params: List[Any] = [values]
    else:
        sql = (
            "select b2.structure_id"
            " from calibr.batch b2"
            f" {join_proj}"
            f" where {base_where}"
            f" and {expr} = any(%s)"
            f" group by b2.structure_id having count(distinct {expr}) = %s"
        )
        params = [values, int(len(values))]

    out: set[str] = set()
    with conn.cursor() as cur:
        cur.execute(sql, params)
        for (sid,) in list(cur.fetchall() or []):
            s = str(sid or "").strip()
            if s:
                out.add(s)
    return out


def _fetch_structure_ids_for_assay_selector(conn, selector: Mapping[str, str]) -> set[str]:
    protocol = str(selector.get("protocol") or "").strip()
    assay = str(selector.get("assay") or "").strip()
    units = str(selector.get("units") or "").strip()
    if not assay:
        return set()

    cache_key = (protocol, assay, units)
    cached = _cache_get_assay_selector_ids(cache_key)
    if cached is not None:
        return cached

    lots: List[str] = []
    with conn.cursor() as cur:
        if protocol:
            # Resolve protocol -> experiments first. This avoids volatile join plans over
            # large ACAS tables and is consistently faster on production data.
            cur.execute(
                "select distinct p.protocol_id"
                " from calibr.ld_api_protocol p"
                " where p.label_text = %s",
                (protocol,),
            )
            protocol_ids = [int(r[0]) for r in list(cur.fetchall() or []) if r and r[0] is not None]
            if not protocol_ids:
                _cache_put_assay_selector_ids(cache_key, set())
                return set()

            cur.execute(
                "select distinct e.id"
                " from calibr.ld_api_experiment e"
                " where e.protocol_id = any(%s)",
                (protocol_ids,),
            )
            experiment_ids = [int(r[0]) for r in list(cur.fetchall() or []) if r and r[0] is not None]
            if not experiment_ids:
                _cache_put_assay_selector_ids(cache_key, set())
                return set()
            # Large protocol runs can timeout when all experiment IDs are queried at once.
            # Query experiment chunks and adaptively split if a chunk still times out.
            sql_lots = (
                "select distinct aagr.tested_lot as calibr_id"
                " from calibr.ld_api_analysis_group_results aagr"
                " where aagr.public_data"
                " and aagr.tested_lot <> 'NA'"
                " and aagr.experiment_id = any(%s)"
                " and aagr.ls_kind = %s"
            )
            if units:
                sql_lots += " and coalesce(nullif(trim(aagr.unit_kind), ''), '') = %s"

            queue = list(_chunked(list(experiment_ids), _ASSAY_EXPERIMENT_CHUNK_SIZE))
            lots_set: set[str] = set()
            while queue:
                exp_chunk = queue.pop(0)
                if not exp_chunk:
                    continue
                params: List[Any] = [exp_chunk, assay]
                if units:
                    params.append(units)
                try:
                    cur.execute(sql_lots, params)
                except Exception as exc:
                    # Statement timeout on a large chunk: split and retry.
                    msg = str(exc or "").lower()
                    is_timeout = ("statement timeout" in msg) or ("querycanceled" in msg) or ("canceling statement" in msg)
                    if is_timeout and len(exp_chunk) > 1:
                        try:
                            conn.rollback()
                        except Exception:
                            pass
                        mid = max(1, len(exp_chunk) // 2)
                        queue.insert(0, exp_chunk[mid:])
                        queue.insert(0, exp_chunk[:mid])
                        continue
                    raise

                for row in list(cur.fetchall() or []):
                    calibr_id = str((row[0] if isinstance(row, (list, tuple)) else row) or "").strip()
                    if not calibr_id or calibr_id.upper() == "NA":
                        continue
                    lots_set.add(calibr_id)

            lots = _dedupe_preserve(lots_set)
        else:
            # Assay-only selector (no protocol); keep exact-match behavior.
            sql_lots = (
                "select distinct aagr.tested_lot as calibr_id"
                " from calibr.ld_api_analysis_group_results aagr"
                " where aagr.public_data"
                " and aagr.tested_lot <> 'NA'"
                " and aagr.ls_kind = %s"
            )
            params = [assay]
            if units:
                sql_lots += " and coalesce(nullif(trim(aagr.unit_kind), ''), '') = %s"
                params.append(units)

            cur.execute(sql_lots, params)
            lots = [str((r[0] if isinstance(r, (list, tuple)) else r) or "").strip() for r in list(cur.fetchall() or [])]
            lots = _dedupe_preserve([x for x in lots if x and str(x).strip().upper() != "NA"])

    if not lots:
        _cache_put_assay_selector_ids(cache_key, set())
        return set()

    out: set[str] = set()
    with conn.cursor() as cur:
        for chunk in _chunked(lots, _ID_CHUNK_SIZE):
            cur.execute(
                "select distinct b.structure_id"
                " from calibr.batch b"
                " where b.calibr_id = any(%s)"
                " and b.structure_id is not null and trim(b.structure_id) <> ''",
                (chunk,),
            )
            for (sid,) in list(cur.fetchall() or []):
                s = str(sid or "").strip()
                if s:
                    out.add(s)

    _cache_put_assay_selector_ids(cache_key, out)
    return out


def _fetch_structure_ids_for_assay_filter(conn, filter_obj: TextSearchFilter) -> set[str]:
    selectors: List[Dict[str, str]] = []
    seen = set()
    for raw in _dedupe_preserve(filter_obj.values):
        sel = _parse_assay_selector(raw)
        if not sel:
            continue
        key = (str(sel.get("protocol") or "").strip(), str(sel.get("assay") or "").strip(), str(sel.get("units") or "").strip())
        if not key[1]:
            continue
        if key in seen:
            continue
        seen.add(key)
        selectors.append({"protocol": key[0], "assay": key[1], "units": key[2]})

    if not selectors:
        return set()

    join_mode = _normalize_join(filter_obj.join, default="or")
    sets = [_fetch_structure_ids_for_assay_selector(conn, sel) for sel in selectors]
    if not sets:
        return set()

    if join_mode == "or":
        out: set[str] = set()
        for ss in sets:
            out.update(ss)
        return out

    sets.sort(key=len)
    out = set(sets[0])
    for ss in sets[1:]:
        out.intersection_update(ss)
        if not out:
            break
    return out


def _fetch_candidate_rows(
    conn,
    *,
    text_filters: Sequence[TextSearchFilter],
    limit: Optional[int] = None,
) -> Tuple[List[Dict[str, str]], Dict[str, Any]]:
    """
    Fetch structure-level candidates from Synaptic DB using a timeout-resilient pipeline.

    The previous implementation relied on one large DISTINCT ON query with correlated
    subqueries, which could trigger planner-heavy statement timeouts. This pipeline:
    - computes structure_id sets per text filter,
    - combines them in Python with exact same card semantics,
    - fetches preferred smiles for resulting structure_ids without DB-wide sort.
    """
    active_filters = [f for f in (text_filters or []) if bool(f.active)]
    per_filter_stats: List[Dict[str, Any]] = []

    positive_sets: List[set[str]] = []
    negative_sets: List[set[str]] = []
    fetched_universe = False

    for idx, filt in enumerate(active_filters):
        key = _canonical_text_key(filt.key)
        if not key:
            continue

        t_filter = time.time()
        ids = _fetch_structure_ids_for_text_filter(conn, filt)
        per_filter_stats.append(
            {
                "index": idx,
                "key": key,
                "join": _normalize_join(filt.join, default="or"),
                "inverted": bool(filt.inverted),
                "value_count": len(_dedupe_preserve(filt.values)),
                "structure_id_count": len(ids),
                "elapsed_ms": int((time.time() - t_filter) * 1000),
            }
        )

        if bool(filt.inverted):
            negative_sets.append(ids)
        else:
            positive_sets.append(ids)

    if positive_sets:
        positive_sets.sort(key=len)
        candidate_ids = set(positive_sets[0])
        for ss in positive_sets[1:]:
            candidate_ids.intersection_update(ss)
            if not candidate_ids:
                break
    else:
        # Only inverted filters (or no text filters): universe is all registered structures.
        # This keeps semantics equivalent to seed + NOT(card) filtering.
        fetched_universe = True
        candidate_ids = _fetch_all_structure_ids(conn)

    for ss in negative_sets:
        if not candidate_ids:
            break
        candidate_ids.difference_update(ss)

    rows = _fetch_best_smiles_for_ids(
        conn,
        structure_ids=(candidate_ids if active_filters else None),
        limit=limit,
    )

    meta = {
        "text_filter_stats": per_filter_stats,
        "candidate_id_count_before_smiles": int(len(candidate_ids)),
        "fetched_universe_for_text_filters": bool(fetched_universe),
    }
    return rows, meta


def _normalize_structure_patterns(patterns: Sequence[object]) -> List[object]:
    out: List[object] = []
    for p in patterns or []:
        if p is None:
            continue
        if isinstance(p, str):
            s = p.strip()
            if s:
                out.append(s)
            continue
        if isinstance(p, Mapping):
            s = str(p.get("smiles") or "").strip()
            if not s:
                continue
            out.append({"smiles": s, "wide": bool(p.get("wide", False))})
            continue
    return out


def _apply_structure_filters(
    rows: Sequence[Mapping[str, str]],
    structure_filters: Sequence[StructureSearchFilter],
) -> Tuple[List[Dict[str, str]], Dict[str, Any]]:
    current = [
        {
            "structure_id": str(r.get("structure_id") or "").strip(),
            "smiles": str(r.get("smiles") or "").strip(),
        }
        for r in rows
        if str(r.get("structure_id") or "").strip()
    ]

    stats: Dict[str, Any] = {
        "structure_filters_total": len(structure_filters or []),
        "structure_filters_applied": 0,
        "structure_filters_skipped": 0,
        "structure_filter_stats": [],
    }

    for idx, filt in enumerate(structure_filters or []):
        if not filt.active:
            stats["structure_filters_skipped"] += 1
            continue

        patterns = _normalize_structure_patterns(filt.patterns)
        if not patterns:
            stats["structure_filters_skipped"] += 1
            continue

        spec = structure_filter.StructureFilterSpec(
            mode=("exact" if str(filt.mode).strip().lower() == "exact" else "substructure"),
            join=_normalize_join(filt.join, default="and"),
            use_chirality=bool(filt.use_chirality),
        )
        targets = [(r["structure_id"], r["smiles"]) for r in current]
        results, filt_stats = structure_filter.evaluate_structure_filter(
            targets=targets,
            patterns=patterns,
            spec=spec,
        )
        keep = set()
        for rec in results:
            rid = str((rec or {}).get("id") or "").strip()
            if not rid:
                continue
            match = bool((rec or {}).get("match"))
            if bool(filt.inverted):
                match = not match
            if match:
                keep.add(rid)

        current = [r for r in current if r["structure_id"] in keep]
        stats["structure_filters_applied"] += 1
        stats["structure_filter_stats"].append(
            {
                "index": idx,
                "mode": spec.mode,
                "join": spec.join,
                "inverted": bool(filt.inverted),
                "patterns": len(patterns),
                "before": len(targets),
                "after": len(current),
                "backend": filt_stats,
            }
        )

    return current, stats


def search_compounds(
    spec: SearchSpec,
    *,
    connect_timeout_s: int = DEFAULT_CONNECT_TIMEOUT_SECONDS,
    statement_timeout_s: int = DEFAULT_STATEMENT_TIMEOUT_SECONDS,
    require_active_filters: bool = True,
    limit: Optional[int] = None,
) -> SearchResult:
    """
    Execute a compound search and return matching structure_id/smiles records.
    """
    text_filters = tuple(f for f in (spec.text_filters or ()) if bool(f.active))
    structure_filters = tuple(f for f in (spec.structure_filters or ()) if bool(f.active))

    active_count = len(text_filters) + len(structure_filters)
    if require_active_filters and active_count <= 0:
        raise ValueError("At least one active filter is required for compound search.")

    t0 = time.time()

    conn = _connect_db(
        connect_timeout_s=connect_timeout_s,
        statement_timeout_s=statement_timeout_s,
    )
    try:
        db_rows, text_meta = _fetch_candidate_rows(
            conn,
            text_filters=text_filters,
            limit=limit,
        )
    finally:
        try:
            conn.close()
        except Exception:
            pass

    rows_after_struct, struct_stats = _apply_structure_filters(db_rows, structure_filters)

    elapsed_ms = int((time.time() - t0) * 1000)
    stats: Dict[str, Any] = {
        "elapsed_ms": elapsed_ms,
        "active_filter_count": active_count,
        "text_filters_applied": len(text_filters),
        "candidate_count_after_text": len(db_rows),
        "result_count": len(rows_after_struct),
    }
    if isinstance(text_meta, dict):
        stats.update(text_meta)
    stats.update(struct_stats)
    return SearchResult(items=rows_after_struct, stats=stats)


def _parse_assays_catalog_fallback(path: Path) -> List[Dict[str, str]]:
    """Parse protocols_assays_cache.txt-style fallback file."""
    if not path.exists() or not path.is_file():
        return []

    out: List[Dict[str, str]] = []
    seen = set()
    with path.open("r", encoding="utf-8", errors="replace", newline="") as handle:
        reader = csv.reader(handle, delimiter=";", quotechar='"', doublequote=True)
        for row in reader:
            if not row or len(row) < 2:
                continue
            protocol = str(row[0] or "").strip()
            assay = str(row[1] or "").strip()
            units = str(row[2] or "").strip() if len(row) >= 3 else ""
            if not protocol or not assay:
                continue
            label = f"{protocol} ({assay})" + (f", {units}" if units else "")
            key = (protocol, assay, units)
            if key in seen:
                continue
            seen.add(key)
            out.append({"protocol": protocol, "assay": assay, "units": units, "label": label})
    out.sort(key=lambda d: (d["protocol"].lower(), d["assay"].lower(), d["units"].lower(), d["label"]))
    return out


def _query_distinct_text_values(conn, *, key: str) -> List[str]:
    canon = _canonical_text_key(key)
    if canon not in _TEXT_FIELD_SQL_EXPR:
        raise ValueError(f"Unsupported cache key: {key}")

    expr = _TEXT_FIELD_SQL_EXPR[canon]
    _, RealDictCursor = gwd._require_psycopg2()  # type: ignore[attr-defined]

    sql = (
        "select value"
        " from ("
        "   select distinct "
        + expr
        + " as value"
        "   from calibr.batch b2"
        "   left join calibr.calibr_projects proj2 on proj2.project_name = b2.project"
        "   where b2.structure_id is not null and trim(b2.structure_id) <> ''"
        " ) q"
        " order by lower(value), value"
    )

    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(sql)
        rows = list(cur.fetchall() or [])

    values = []
    for r in rows:
        v = str((r or {}).get("value") or "").strip()
        if not v:
            continue
        values.append(v)
    return _dedupe_preserve(values)


def build_compounds_filters_cache(
    *,
    connect_timeout_s: int = DEFAULT_CONNECT_TIMEOUT_SECONDS,
    statement_timeout_s: int = DEFAULT_STATEMENT_TIMEOUT_SECONDS,
    cache_path: Optional[Path] = None,
    refresh_assays_from_db: bool = True,
    include_assays_in_cache: bool = True,
) -> Dict[str, Any]:
    """
    Build an on-disk cache with distinct values for Search Compounds text filters.
    """
    target_path = (cache_path or _default_cache_path()).resolve()

    conn = _connect_db(
        connect_timeout_s=connect_timeout_s,
        statement_timeout_s=statement_timeout_s,
    )
    try:
        stereo = _query_distinct_text_values(conn, key="stereo_category")
        registered_by = _query_distinct_text_values(conn, key="registered_by")
        supplier = _query_distinct_text_values(conn, key="supplier")
        project = _query_distinct_text_values(conn, key="project")
        project_id = _query_distinct_text_values(conn, key="project_id")
        project_distribution_code = _query_distinct_text_values(conn, key="project_distribution_code")
    finally:
        try:
            conn.close()
        except Exception:
            pass

    payload: Dict[str, Any] = {
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cache_version": 1,
        "filters": {
            "stereo_category": stereo,
            "registered_by": registered_by,
            "supplier": supplier,
            "project": project,
            "project_id": project_id,
            "project_distribution_code": project_distribution_code,
        },
        "counts": {
            "stereo_category": len(stereo),
            "registered_by": len(registered_by),
            "supplier": len(supplier),
            "project": len(project),
            "project_id": len(project_id),
            "project_distribution_code": len(project_distribution_code),
        },
    }

    if include_assays_in_cache:
        assays: List[Dict[str, str]] = []
        assay_source = ""
        assay_error = ""

        if refresh_assays_from_db and gad is not None:
            try:
                pairs = gad.fetch_protocol_assay_pairs_db(  # type: ignore[attr-defined]
                    timeout=float(connect_timeout_s),
                    statement_timeout=float(statement_timeout_s) if int(statement_timeout_s) > 0 else None,
                )
                seen = set()
                for rec in pairs or []:
                    protocol = str((rec or {}).get("protocol") or "").strip()
                    assay = str((rec or {}).get("assay") or "").strip()
                    units = str((rec or {}).get("units") or "").strip()
                    if not protocol or not assay:
                        continue
                    key = (protocol, assay, units)
                    if key in seen:
                        continue
                    seen.add(key)
                    label = f"{protocol} ({assay})" + (f", {units}" if units else "")
                    assays.append({"protocol": protocol, "assay": assay, "units": units, "label": label})
                assays.sort(
                    key=lambda d: (
                        d["protocol"].lower(),
                        d["assay"].lower(),
                        d["units"].lower(),
                        d["label"],
                    )
                )
                assay_source = "db"
            except Exception as exc:
                assay_error = f"{type(exc).__name__}: {exc}"

        if not assays:
            fallback = _default_assays_catalog_path().resolve()
            assays = _parse_assays_catalog_fallback(fallback)
            assay_source = "protocols_assays_cache.txt"

        payload["assay_source"] = assay_source
        payload["assay_error"] = assay_error
        payload["filters"]["assays"] = assays
        payload["counts"]["assays"] = len(assays)

    target_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w",
        prefix="search_compounds_database_filters_cache.",
        suffix=".tmp",
        dir=str(target_path.parent),
        encoding="utf-8",
        newline="\n",
        delete=False,
    ) as tmp:
        tmp.write(json.dumps(payload, ensure_ascii=False, indent=2))
        tmp.write("\n")
        tmp_path = Path(tmp.name)

    try:
        os.replace(str(tmp_path), str(target_path))
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise

    payload["path"] = str(target_path)
    return payload


def _parse_spec_from_json(data: Mapping[str, Any]) -> SearchSpec:
    text_filters: List[TextSearchFilter] = []
    structure_filters: List[StructureSearchFilter] = []

    filters = data.get("filters")
    if isinstance(filters, list):
        for raw in filters:
            if not isinstance(raw, Mapping):
                continue
            ftype = str(raw.get("type") or "text").strip().lower()
            active = bool(raw.get("active", True))
            inverted = bool(raw.get("inverted", False))

            if ftype in ("structure", "struct"):
                patterns_raw = raw.get("patterns", raw.get("items", []))
                if isinstance(patterns_raw, (list, tuple)):
                    patterns = tuple(patterns_raw)
                else:
                    patterns = tuple()
                structure_filters.append(
                    StructureSearchFilter(
                        patterns=patterns,
                        mode=str(raw.get("mode") or "substructure"),
                        join=_normalize_join(raw.get("join"), default="and"),
                        inverted=inverted,
                        use_chirality=bool(raw.get("use_chirality", False)),
                        active=active,
                    )
                )
                continue

            key = _canonical_text_key(raw.get("key", ""))
            if not key:
                continue
            values_raw = raw.get("values", [])
            if isinstance(values_raw, (list, tuple)):
                values = tuple(str(v or "").strip() for v in values_raw)
            else:
                one = str(values_raw or "").strip()
                values = (one,) if one else tuple()

            text_filters.append(
                TextSearchFilter(
                    key=key,
                    values=values,
                    join=_normalize_join(raw.get("join"), default="or"),
                    inverted=inverted,
                    active=active,
                )
            )

    if not text_filters and not structure_filters:
        # Convenience shape: direct keys in the root payload.
        for raw_key in (
            "stereo_category",
            "registered_by",
            "supplier",
            "project",
            "project_id",
            "project_distribution_code",
            "assays",
        ):
            if raw_key not in data:
                continue
            vv = data.get(raw_key)
            if isinstance(vv, (list, tuple)):
                values = tuple(str(x or "").strip() for x in vv)
            else:
                s = str(vv or "").strip()
                values = (s,) if s else tuple()
            if not values:
                continue
            text_filters.append(
                TextSearchFilter(
                    key=raw_key,
                    values=values,
                    join="or",
                    inverted=False,
                    active=True,
                )
            )

        structure_raw = data.get("structure")
        if isinstance(structure_raw, Mapping):
            items = structure_raw.get("patterns", structure_raw.get("items", []))
            if isinstance(items, (list, tuple)) and items:
                structure_filters.append(
                    StructureSearchFilter(
                        patterns=tuple(items),
                        mode=str(structure_raw.get("mode") or "substructure"),
                        join=_normalize_join(structure_raw.get("join"), default="and"),
                        inverted=bool(structure_raw.get("inverted", False)),
                        use_chirality=bool(structure_raw.get("use_chirality", False)),
                        active=bool(structure_raw.get("active", True)),
                    )
                )

    return SearchSpec(
        text_filters=tuple(text_filters),
        structure_filters=tuple(structure_filters),
    )


def _rows_to_csv_text(rows: Sequence[Mapping[str, Any]]) -> str:
    lines = ["structure_id,smiles"]
    for row in rows or []:
        sid = str((row or {}).get("structure_id") or "").replace("\n", " ").replace("\r", " ")
        smi = str((row or {}).get("smiles") or "").replace("\n", " ").replace("\r", " ")
        sid = sid.replace('"', '""')
        smi = smi.replace('"', '""')
        lines.append(f'"{sid}","{smi}"')
    return "\n".join(lines) + "\n"


def _read_expected_ids_from_csv(path: Path) -> set[str]:
    out: set[str] = set()
    with path.open("r", encoding="utf-8", errors="replace", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            if not row:
                continue
            sid = str(
                row.get("structure_ID")
                or row.get("structure_id")
                or row.get("structureId")
                or ""
            ).strip()
            if sid:
                out.add(sid)
    return out


def _compare_results_by_structure_id(rows: Sequence[Mapping[str, Any]], expected_csv: Path) -> Dict[str, Any]:
    expected = _read_expected_ids_from_csv(expected_csv)
    actual = {str((r or {}).get("structure_id") or "").strip() for r in rows or []}
    actual.discard("")

    missing = sorted(expected - actual)
    extra = sorted(actual - expected)
    return {
        "expected_count": len(expected),
        "actual_count": len(actual),
        "missing_count": len(missing),
        "extra_count": len(extra),
        "missing_structure_ids": missing,
        "extra_structure_ids": extra,
    }


def _build_cli_spec(args: argparse.Namespace) -> SearchSpec:
    text_filters: List[TextSearchFilter] = []
    structure_filters: List[StructureSearchFilter] = []

    def add_text_filter(key: str, values: Sequence[str], join: str, inverted: bool) -> None:
        vv = tuple(_dedupe_preserve(values))
        if not vv:
            return
        text_filters.append(
            TextSearchFilter(
                key=key,
                values=vv,
                join=join,
                inverted=inverted,
                active=True,
            )
        )

    add_text_filter("stereo_category", args.stereo_category or [], args.stereo_category_join, args.stereo_category_inverted)
    add_text_filter("registered_by", args.registered_by or [], args.registered_by_join, args.registered_by_inverted)
    add_text_filter("supplier", args.supplier or [], args.supplier_join, args.supplier_inverted)
    add_text_filter("project", args.project or [], args.project_join, args.project_inverted)
    add_text_filter("project_id", args.project_id or [], args.project_id_join, args.project_id_inverted)
    add_text_filter(
        "project_distribution_code",
        args.project_distribution_code or [],
        args.project_distribution_code_join,
        args.project_distribution_code_inverted,
    )
    add_text_filter("assays", args.assay or [], args.assay_join, args.assay_inverted)

    patterns: List[object] = []
    for smi in args.structure_smiles or []:
        s = str(smi or "").strip()
        if s:
            patterns.append({"smiles": s, "wide": bool(args.structure_wide)})

    if patterns:
        structure_filters.append(
            StructureSearchFilter(
                patterns=tuple(patterns),
                mode=("exact" if str(args.structure_mode).lower() == "exact" else "substructure"),
                join=_normalize_join(args.structure_join, default="and"),
                inverted=bool(args.structure_inverted),
                use_chirality=bool(args.structure_use_chirality),
                active=True,
            )
        )

    return SearchSpec(
        text_filters=tuple(text_filters),
        structure_filters=tuple(structure_filters),
    )


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        prog=os.path.basename(__file__),
        description=(__doc__ or "").strip(),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )

    p.add_argument("--spec-json", help="Search spec as JSON text.")
    p.add_argument("--spec-file", help="Path to JSON file containing a search spec.")

    p.add_argument("--structure-smiles", action="append", default=[], help="Structure pattern SMILES (repeatable).")
    p.add_argument("--structure-mode", choices=("substructure", "exact"), default="substructure")
    p.add_argument("--structure-join", choices=("and", "or"), default="and")
    p.add_argument("--structure-inverted", action="store_true", help="Invert structure filter result.")
    p.add_argument("--structure-use-chirality", action="store_true", help="Enable chirality for substructure mode.")
    p.add_argument("--structure-wide", action="store_true", help="Mark all CLI structure patterns as wide-match.")

    p.add_argument("--stereo-category", action="append", default=[], help="Stereo Category exact-match value (repeatable).")
    p.add_argument("--stereo-category-join", choices=("and", "or"), default="or")
    p.add_argument("--stereo-category-inverted", action="store_true")

    p.add_argument("--registered-by", action="append", default=[], help="Registered By exact-match value (repeatable).")
    p.add_argument("--registered-by-join", choices=("and", "or"), default="or")
    p.add_argument("--registered-by-inverted", action="store_true")

    p.add_argument("--supplier", action="append", default=[], help="Supplier exact-match value (repeatable).")
    p.add_argument("--supplier-join", choices=("and", "or"), default="or")
    p.add_argument("--supplier-inverted", action="store_true")

    p.add_argument("--project", action="append", default=[], help="Project exact-match value (repeatable).")
    p.add_argument("--project-join", choices=("and", "or"), default="or")
    p.add_argument("--project-inverted", action="store_true")

    p.add_argument("--project-id", action="append", default=[], help="Project ID exact-match value (repeatable).")
    p.add_argument("--project-id-join", choices=("and", "or"), default="or")
    p.add_argument("--project-id-inverted", action="store_true")

    p.add_argument(
        "--project-distribution-code",
        action="append",
        default=[],
        help="Project Distribution Code exact-match value (repeatable).",
    )
    p.add_argument("--project-distribution-code-join", choices=("and", "or"), default="or")
    p.add_argument("--project-distribution-code-inverted", action="store_true")

    p.add_argument(
        "--assay",
        action="append",
        default=[],
        help="Assay selector value (repeatable). Accepts 'Protocol (Assay)', 'Protocol (Assay), units', or assay-only.",
    )
    p.add_argument("--assay-join", choices=("and", "or"), default="or")
    p.add_argument("--assay-inverted", action="store_true")

    p.add_argument("--connect-timeout", type=int, default=DEFAULT_CONNECT_TIMEOUT_SECONDS)
    p.add_argument("--statement-timeout", type=int, default=DEFAULT_STATEMENT_TIMEOUT_SECONDS)
    p.add_argument("--limit", type=int, default=None, help="Optional max number of returned structures.")
    p.add_argument("--allow-empty", action="store_true", help="Allow search with no active filters.")

    p.add_argument("--output-format", choices=("json", "csv", "ids"), default="json")
    p.add_argument("--output", help="Optional output file path. Default: stdout.")

    p.add_argument("--compare-csv", help="Compare returned structure IDs against a source-of-truth CSV file.")

    p.add_argument("--refresh-cache", action="store_true", help="Rebuild search_compounds_database_filters_cache.txt and exit.")
    p.add_argument("--cache-path", default=str(_default_cache_path()), help="Cache path for --refresh-cache and writes.")
    p.add_argument(
        "--cache-assays-from-db",
        action="store_true",
        help="When used with --refresh-cache, fetch assays list directly from DB (fallback to protocols_assays_cache.txt on failure).",
    )

    ns = p.parse_args(list(argv) if argv is not None else None)
    return ns


def main(argv: Optional[Sequence[str]] = None) -> int:
    ns = _parse_args(argv)

    cache_path = Path(ns.cache_path).resolve()

    if ns.refresh_cache:
        payload = build_compounds_filters_cache(
            connect_timeout_s=int(ns.connect_timeout),
            statement_timeout_s=int(ns.statement_timeout),
            cache_path=cache_path,
            refresh_assays_from_db=bool(ns.cache_assays_from_db),
        )
        text = json.dumps(payload, ensure_ascii=False, indent=2)
        if ns.output:
            Path(ns.output).resolve().write_text(text + "\n", encoding="utf-8")
        else:
            sys.stdout.write(text + "\n")
        return 0

    spec: Optional[SearchSpec] = None
    if ns.spec_json:
        data = json.loads(ns.spec_json)
        if not isinstance(data, Mapping):
            raise RuntimeError("--spec-json must decode to a JSON object.")
        spec = _parse_spec_from_json(data)
    elif ns.spec_file:
        pth = Path(ns.spec_file).resolve()
        data = json.loads(pth.read_text(encoding="utf-8"))
        if not isinstance(data, Mapping):
            raise RuntimeError("--spec-file JSON must be an object.")
        spec = _parse_spec_from_json(data)
    else:
        spec = _build_cli_spec(ns)

    result = search_compounds(
        spec,
        connect_timeout_s=int(ns.connect_timeout),
        statement_timeout_s=int(ns.statement_timeout),
        require_active_filters=(not bool(ns.allow_empty)),
        limit=ns.limit,
    )

    payload = {
        "ok": True,
        "items": result.items,
        "count": len(result.items),
        "stats": result.stats,
    }

    compare_summary = None
    if ns.compare_csv:
        compare_summary = _compare_results_by_structure_id(result.items, Path(ns.compare_csv).resolve())
        payload["comparison"] = compare_summary

    fmt = str(ns.output_format or "json").lower()
    if fmt == "csv":
        body = _rows_to_csv_text(result.items)
    elif fmt == "ids":
        body = "\n".join(str(r.get("structure_id") or "") for r in result.items) + "\n"
    else:
        body = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"

    if ns.output:
        out_path = Path(ns.output).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(body, encoding="utf-8")
    else:
        sys.stdout.write(body)

    # Keep CLI return code non-fatal for "extra hits"; only fail on missing expected IDs.
    if compare_summary is not None and int(compare_summary.get("missing_count") or 0) > 0:
        return 2
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
