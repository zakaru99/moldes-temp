# MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
structure_filter.py
===================

Backend structure matching for the Molecular Designer Filter pane.

This module is intentionally small and API-friendly:
- "Exact" match: stereo-sensitive equality using RDKit canonical isomeric SMILES.
- "Substructure" match: RDKit HasSubstructMatch with useChirality=False (per UI spec).

The web UI uses this through a thin HTTP wrapper in `moldes_api_server.py` to
filter the fixed "Structure" column (row.smiles) without requiring any browser
cheminformatics libraries.
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import multiprocessing as mp
import os
import threading
import time
from typing import Dict, List, Optional, Sequence, Tuple

from rdkit import Chem

try:
    from md_configuration import resolve_bool as _cfg_bool
    from md_configuration import resolve_int as _cfg_int
except Exception:
    _cfg_bool = None
    _cfg_int = None


class _LRU:
    def __init__(self, capacity: int = 2048) -> None:
        self.capacity = max(1, int(capacity))
        self._lock = threading.Lock()
        self._d: "OrderedDict[str, object]" = OrderedDict()

    def get(self, key: str):
        with self._lock:
            try:
                v = self._d.pop(key)
            except KeyError:
                return None
            self._d[key] = v
            return v

    def put(self, key: str, value) -> None:
        with self._lock:
            if key in self._d:
                try:
                    self._d.pop(key, None)
                except Exception:
                    pass
            self._d[key] = value
            while len(self._d) > self.capacity:
                try:
                    self._d.popitem(last=False)
                except Exception:
                    break


# Cache parsed molecules and canonical SMILES for speed across requests.
_MOL_CACHE = _LRU(capacity=4096)  # smiles -> rdkit.Chem.Mol | None
_MOL_FAST_CACHE = _LRU(capacity=32768)  # smiles -> rdkit.Chem.Mol | None (substructure fast path)
_CAN_CACHE = _LRU(capacity=8192)  # smiles -> canonical isomeric smiles | ""


def _env_bool(name: str, default: bool) -> bool:
    raw = str(os.environ.get(name, "") or "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return bool(default)


def _env_int(name: str, default: int, minimum: int = 1, maximum: Optional[int] = None) -> int:
    try:
        val = int(str(os.environ.get(name, "") or "").strip())
    except Exception:
        val = int(default)
    if val < int(minimum):
        val = int(minimum)
    if maximum is not None and val > int(maximum):
        val = int(maximum)
    return val


if _cfg_bool is not None:
    _SUBSTRUCT_PARALLEL_ENABLED = _cfg_bool(
        "structure_filter",
        "substruct_parallel_enabled",
        True,
        env_names=("MD_SUBSTRUCT_PARALLEL_ENABLED",),
    )
else:
    _SUBSTRUCT_PARALLEL_ENABLED = _env_bool("MD_SUBSTRUCT_PARALLEL_ENABLED", True)

if _cfg_int is not None:
    _SUBSTRUCT_PARALLEL_MIN_TARGETS = _cfg_int(
        "structure_filter",
        "substruct_parallel_min_targets",
        120000,
        env_names=("MD_SUBSTRUCT_PARALLEL_MIN_TARGETS",),
        minimum=1000,
    )
    _SUBSTRUCT_PARALLEL_MAX_WORKERS = _cfg_int(
        "structure_filter",
        "substruct_parallel_max_workers",
        8,
        env_names=("MD_SUBSTRUCT_PARALLEL_MAX_WORKERS",),
        minimum=1,
        maximum=32,
    )
else:
    _SUBSTRUCT_PARALLEL_MIN_TARGETS = _env_int("MD_SUBSTRUCT_PARALLEL_MIN_TARGETS", 120000, minimum=1000)
    _SUBSTRUCT_PARALLEL_MAX_WORKERS = _env_int("MD_SUBSTRUCT_PARALLEL_MAX_WORKERS", 8, minimum=1, maximum=32)
_SUBSTRUCT_FAST_SANITIZE_OPS = (
    Chem.SanitizeFlags.SANITIZE_CLEANUP
    | Chem.SanitizeFlags.SANITIZE_FINDRADICALS
    | Chem.SanitizeFlags.SANITIZE_SYMMRINGS
    | Chem.SanitizeFlags.SANITIZE_KEKULIZE
    | Chem.SanitizeFlags.SANITIZE_SETAROMATICITY
    | Chem.SanitizeFlags.SANITIZE_SETCONJUGATION
    | Chem.SanitizeFlags.SANITIZE_SETHYBRIDIZATION
)


def _norm_smiles(s: str) -> str:
    return (s or "").strip()


def _mol_from_smiles(smiles: str) -> Optional[Chem.Mol]:
    s = _norm_smiles(smiles)
    if not s:
        return None

    cached = _MOL_CACHE.get(s)
    if cached is not None:
        # Cache may store None (parse failure).
        return cached if isinstance(cached, Chem.Mol) else None

    try:
        mol = Chem.MolFromSmiles(s)
    except Exception:
        mol = None
    _MOL_CACHE.put(s, mol if mol is not None else False)
    return mol


def _mol_from_smiles_fast_substructure(smiles: str) -> Optional[Chem.Mol]:
    """
    Fast target parser for large substructure scans.

    Uses sanitize=False + selected sanitize operations that are sufficient for
    aromatic substructure matching while avoiding the full property/valence pass.
    """
    s = _norm_smiles(smiles)
    if not s:
        return None

    cached = _MOL_FAST_CACHE.get(s)
    if cached is not None:
        return cached if isinstance(cached, Chem.Mol) else None

    try:
        mol = Chem.MolFromSmiles(s, sanitize=False)
    except Exception:
        mol = None
    if mol is None:
        _MOL_FAST_CACHE.put(s, False)
        return None

    try:
        Chem.SanitizeMol(mol, sanitizeOps=_SUBSTRUCT_FAST_SANITIZE_OPS)
    except Exception:
        _MOL_FAST_CACHE.put(s, False)
        return None

    _MOL_FAST_CACHE.put(s, mol)
    return mol


def _build_substruct_params(use_chirality: bool):
    params_default = None
    params_wide = None
    try:
        params_default = Chem.SubstructMatchParameters()
        params_default.useChirality = bool(use_chirality)
        params_wide = Chem.SubstructMatchParameters()
        params_wide.useChirality = bool(use_chirality)
        params_wide.aromaticMatchesSingleOrDouble = True
    except Exception:
        params_default = None
        params_wide = None
    return params_default, params_wide


def _has_substruct_match(
    target_mol: Chem.Mol,
    query_mol: Chem.Mol,
    wide: bool,
    *,
    use_chirality: bool,
    params_default,
    params_wide,
) -> bool:
    try:
        if wide and params_wide is not None:
            return bool(target_mol.HasSubstructMatch(query_mol, params_wide))
        if (not wide) and params_default is not None:
            return bool(target_mol.HasSubstructMatch(query_mol, params_default))
        return bool(target_mol.HasSubstructMatch(query_mol, useChirality=use_chirality))
    except Exception:
        return False


def _substructure_worker_task(args):
    (
        chunk_start,
        chunk_targets,
        pattern_recs,
        join,
        use_chirality,
    ) = args

    # Rebuild query mols inside the worker (small fixed cost).
    query_recs: List[Tuple[Chem.Mol, bool]] = []
    for p_smi, p_wide in pattern_recs:
        qmol = _mol_from_smiles(str(p_smi or ""))
        if qmol is None:
            continue
        query_recs.append((qmol, bool(p_wide)))
    if not query_recs:
        return int(chunk_start), [], 0, int(len(chunk_targets or []))

    params_default, params_wide = _build_substruct_params(bool(use_chirality))

    matched_positions: List[int] = []
    invalid_targets = 0
    for i, (_tid, smi) in enumerate(chunk_targets or []):
        mol = _mol_from_smiles_fast_substructure(smi)
        if mol is None:
            invalid_targets += 1
            continue

        if str(join or "").strip().lower() == "or":
            ok = False
            for q, wide in query_recs:
                if _has_substruct_match(
                    mol,
                    q,
                    bool(wide),
                    use_chirality=bool(use_chirality),
                    params_default=params_default,
                    params_wide=params_wide,
                ):
                    ok = True
                    break
        else:
            ok = True
            for q, wide in query_recs:
                if not _has_substruct_match(
                    mol,
                    q,
                    bool(wide),
                    use_chirality=bool(use_chirality),
                    params_default=params_default,
                    params_wide=params_wide,
                ):
                    ok = False
                    break

        if ok:
            matched_positions.append(int(i))

    return int(chunk_start), matched_positions, int(invalid_targets), int(len(chunk_targets or []))


def _evaluate_substructure_parallel(
    *,
    targets: Sequence[Tuple[str, str]],
    pattern_recs: Sequence[Tuple[str, bool]],
    join: str,
    use_chirality: bool,
):
    n = int(len(targets or []))
    if n <= 0:
        return None
    if not _SUBSTRUCT_PARALLEL_ENABLED:
        return None
    if n < int(_SUBSTRUCT_PARALLEL_MIN_TARGETS):
        return None

    cpu_n = int(os.cpu_count() or 1)
    workers = min(int(_SUBSTRUCT_PARALLEL_MAX_WORKERS), cpu_n)
    if workers <= 1:
        return None

    chunk_size = max(1, (n + workers - 1) // workers)
    tasks = []
    for start in range(0, n, chunk_size):
        chunk = list(targets[start : start + chunk_size])
        tasks.append((int(start), chunk, tuple(pattern_recs or ()), str(join or "and"), bool(use_chirality)))
    if not tasks:
        return None

    try:
        ctx = mp.get_context("spawn")
        matched_global_idx = set()
        invalid_targets = 0
        with ctx.Pool(processes=min(workers, len(tasks))) as pool:
            for chunk_start, matched_local, inv_count, _chunk_len in pool.imap_unordered(_substructure_worker_task, tasks):
                invalid_targets += int(inv_count or 0)
                base = int(chunk_start or 0)
                for pos in (matched_local or []):
                    try:
                        matched_global_idx.add(base + int(pos))
                    except Exception:
                        continue
    except Exception:
        return None

    results: List[Dict[str, object]] = []
    hits = 0
    for idx, (tid, _smi) in enumerate(targets or []):
        ok = idx in matched_global_idx
        results.append({"id": tid, "match": bool(ok)})
        if ok:
            hits += 1
    misses = int(len(results) - hits)

    return results, int(hits), misses, int(invalid_targets), {
        "parallel": True,
        "parallel_workers": int(min(workers, len(tasks))),
    }


def _canonical_isomeric_smiles(smiles: str) -> str:
    s = _norm_smiles(smiles)
    if not s:
        return ""

    cached = _CAN_CACHE.get(s)
    if isinstance(cached, str):
        return cached

    mol = _mol_from_smiles(s)
    if mol is None:
        _CAN_CACHE.put(s, "")
        return ""
    try:
        can = Chem.MolToSmiles(mol, isomericSmiles=True, canonical=True)
    except Exception:
        can = ""
    _CAN_CACHE.put(s, can)
    return can


def _normalize_pattern_records(patterns: Sequence[object]) -> List[Tuple[str, bool]]:
    """
    Normalize pattern inputs from API payloads.

    Accepts:
      - "CCO" (string)
      - {"smiles": "CCO", "wide": true} (dict)

    Returns a list of (smiles, wide_match) tuples.
    """
    out: List[Tuple[str, bool]] = []
    for p in (patterns or []):
        if p is None:
            continue
        wide = False
        smi = ""
        if isinstance(p, str):
            smi = p
        elif isinstance(p, dict):
            try:
                smi = p.get("smiles") or ""
                wide = bool(p.get("wide", False))
            except Exception:
                smi = ""
                wide = False
        else:
            continue
        smi = _norm_smiles(smi)
        if not smi:
            continue
        out.append((smi, wide))
    return out


@dataclass(frozen=True)
class StructureFilterSpec:
    mode: str  # "substructure" | "exact"
    join: str  # "and" | "or"
    use_chirality: bool = False


def _coerce_mode(mode: str) -> str:
    m = (mode or "").strip().lower()
    return "exact" if m == "exact" else "substructure"


def _coerce_join(join: str) -> str:
    j = (join or "").strip().lower()
    return "or" if j == "or" else "and"


def evaluate_structure_filter(
    *,
    targets: Sequence[Tuple[str, str]],
    patterns: Sequence[object],
    spec: StructureFilterSpec,
) -> Tuple[List[Dict[str, object]], Dict[str, object]]:
    """
    Evaluate a structure filter for many targets.

    Parameters
    ----------
    targets:
      Sequence of (id, smiles) pairs. The returned results preserve input order.
    patterns:
      SMILES patterns drawn by the user.
    spec:
      Filter mode/join options. Inversion is applied in the UI (logical NOT),
      so this function returns the *base* match.

    Returns
    -------
    (results, stats)
      results: [{ "id": <id>, "match": <bool> }, ...]
      stats:   small diagnostic counters for UI/debug.
    """
    t0 = time.time()

    mode = _coerce_mode(spec.mode)
    join = _coerce_join(spec.join)
    use_chirality = bool(spec.use_chirality)

    pat_recs = _normalize_pattern_records(patterns)
    pat_raw = [s for (s, _wide) in pat_recs]

    invalid_patterns = 0

    pat_can_set = set()
    pat_mols: List[Tuple[Chem.Mol, bool]] = []
    if mode == "exact":
        for p, _wide in pat_recs:
            can = _canonical_isomeric_smiles(p)
            if not can:
                invalid_patterns += 1
                continue
            pat_can_set.add(can)
    else:
        for p, wide in pat_recs:
            mol = _mol_from_smiles(p)
            if mol is None:
                invalid_patterns += 1
                continue
            pat_mols.append((mol, bool(wide)))

    # If no usable patterns exist:
    # - AND: nothing to match -> treat as "no constraint" (match=True)
    # - OR : nothing to match -> treat as "no constraint" (match=True)
    # UI disables effect for empty selection anyway; returning True avoids
    # surprising "hide all rows" on transient states.
    if (mode == "exact" and not pat_can_set) or (mode != "exact" and not pat_mols):
        out = [{"id": tid, "match": True} for (tid, _smi) in (targets or [])]
        return (
            out,
            {
                "mode": mode,
                "join": join,
                "target_count": len(targets or []),
                "pattern_count": len(pat_raw),
                "invalid_patterns": invalid_patterns,
                "hits": len(out),
                "misses": 0,
                "invalid_targets": 0,
                "elapsed_ms": int((time.time() - t0) * 1000),
            },
        )

    # AND with invalid patterns is unsatisfiable (a malformed query cannot match).
    if join == "and" and invalid_patterns:
        out = [{"id": tid, "match": False} for (tid, _smi) in (targets or [])]
        return (
            out,
            {
                "mode": mode,
                "join": join,
                "target_count": len(targets or []),
                "pattern_count": len(pat_raw),
                "invalid_patterns": invalid_patterns,
                "hits": 0,
                "misses": len(out),
                "invalid_targets": 0,
                "elapsed_ms": int((time.time() - t0) * 1000),
            },
        )

    results: List[Dict[str, object]] = []
    hits = 0
    misses = 0
    invalid_targets = 0
    parallel_meta: Dict[str, object] = {}

    if mode == "exact":
        for tid, smi in (targets or []):
            can = _canonical_isomeric_smiles(smi)
            if not can:
                invalid_targets += 1
                results.append({"id": tid, "match": False})
                misses += 1
                continue
            ok = can in pat_can_set
            results.append({"id": tid, "match": bool(ok)})
            if ok:
                hits += 1
            else:
                misses += 1
    else:
        par = _evaluate_substructure_parallel(
            targets=targets,
            pattern_recs=pat_recs,
            join=join,
            use_chirality=use_chirality,
        )
        if par is not None:
            results, hits, misses, invalid_targets, parallel_meta = par
        else:
            params_default, params_wide = _build_substruct_params(bool(use_chirality))
            for tid, smi in (targets or []):
                mol = _mol_from_smiles_fast_substructure(smi)
                if mol is None:
                    invalid_targets += 1
                    results.append({"id": tid, "match": False})
                    misses += 1
                    continue

                if join == "or":
                    ok = False
                    for q, wide in pat_mols:
                        if _has_substruct_match(
                            mol,
                            q,
                            bool(wide),
                            use_chirality=bool(use_chirality),
                            params_default=params_default,
                            params_wide=params_wide,
                        ):
                            ok = True
                            break
                else:
                    ok = True
                    for q, wide in pat_mols:
                        if not _has_substruct_match(
                            mol,
                            q,
                            bool(wide),
                            use_chirality=bool(use_chirality),
                            params_default=params_default,
                            params_wide=params_wide,
                        ):
                            ok = False
                            break

                results.append({"id": tid, "match": bool(ok)})
                if ok:
                    hits += 1
                else:
                    misses += 1

    stats = {
        "mode": mode,
        "join": join,
        "target_count": len(targets or []),
        "pattern_count": len(pat_raw),
        "invalid_patterns": invalid_patterns,
        "hits": hits,
        "misses": misses,
        "invalid_targets": invalid_targets,
        "elapsed_ms": int((time.time() - t0) * 1000),
    }
    if isinstance(parallel_meta, dict) and parallel_meta:
        stats.update(parallel_meta)

    return (results, stats)