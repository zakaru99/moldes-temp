# MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (substructure search and molecular properties): BSD 3-Clause License.
# See corresponding backend module docstrings for detailed attributions.

"""
peptides_aa_analogs_search.py
========================


Purpose & Scope
---------------
Utilities for searching an amino-acid analogs library (CSV-backed) using RDKit.
This is a peptide/residue-focused component of the Molecular Designer suite.
It provides API-friendly results that include normalized SMILES, vendor code links,
phys-chem properties, and similarity to a query. It is consumed by the local
HTTP server (see `moldes_api_server.py`) via endpoints:
  - POST /analogs/search   → substructure hits for a query residue
  - POST /analogs/library  → full library listing with an "original" row

  
Public API (importable)
-----------------------
- search_substructure(query_smiles: str, page: int = 1, per_page: int = 25) -> dict
- full_library(query_smiles: str) -> dict
- enable_debug_logging() -> None
- get_log_file_path() -> str


Processing Pipeline
-------------------
1) Database load (on first use or when CSV mtime changes):
   - Resolve path from env `AAA_DB` or default to `./peptides_aa_database.csv`.
   - Read with a case-insensitive, BOM-safe header map (ID, smiles, Boc, Fmoc).
   - Optionally standardize each row's SMILES (see Standardization below).
   - Build per-row cache objects with:
       • raw and canonical isomeric SMILES (smiles_raw/smiles_norm)
       • RDKit Mol, phys-chem properties, Morgan2 FP (nBits=2048)
       • optional pattern fingerprint for fast prefiltering
   - If available, build an RDKit SubstructLibrary in memory for fast matching.

2) Query handling (search_substructure):
   - Parse the query and (optionally) standardize a pattern Mol.
   - Compute fingerprints (Morgan2) for similarity ranking, and cache key using
     achiral canonical SMILES of the pattern. Results are memoized in an LRU.
   - Candidate selection:
       • If SubstructLibrary is available, use it. Otherwise iterate rows.
       • Optional bit-subset prefilter (pattern FP) can prune candidates fast.
   - Chemical confirmation via HasSubstructMatch (useChirality=False) on each
     candidate to ensure correctness.
   - Rank by Tanimoto similarity to the query (Morgan2) descending.
   - Return payload with a pinned "original" row (exact normalized match if
     present) and the list of hits.

3) Library listing (full_library):
   - Ensure cache is loaded; compute an "original" row as above.
   - Compute similarity of each library row to the query. Results are returned
     unsorted to match current UI expectations.

     
Determinism & Environment
-------------------------
- Determinism
  - Canonical isomeric SMILES are used for equality checks and cache keys.
  - Substructure checks use RDKit with useChirality=False (chirality-insensitive)
    to broaden matches, matching UI expectations.
  - Sorting in search_substructure is by similarity (DESC); Python's sort is
    stable, so ties preserve source order (CSV order).

- Environment and code-level options (all optional)
  - Database path: `AAA_DB` (falls back to `./peptides_aa_database.csv`).
  - Logging destination/levels: `AAA_LOG_DIR`, `AAA_LOG_FILE`,
    `AAA_LOG_LEVEL_CONSOLE`, `AAA_LOG_LEVEL_FILE`.
  - Total debug override (module-wide): `AAA_DEBUG_ALL_OVERRIDEE` or env
    `AAA_DEBUG_ALL`. Values: True/False/None (None → use env levels).
  - Standardization toggle (DB rows and query alignment):
      • Code: `DB_STANDARDIZE_OVERRIDE` (True/False/None)
      • Env : `AAA_DB_STANDARDIZE` (1/true/yes/on)
  - Prefilter toggle (pattern fingerprint subset when SubstructLibrary is
    unavailable):
      • Code: `DB_PREFILTER_OVERRIDE` (True/False/None)
      • Env : `AAA_DB_PREFILTER` (1/true/yes/on)

      
Usage Examples (Python)
-----------------------
Basic search from a Python shell:
  >>> import peptides_aa_analogs_search as aa
  >>> aa.DB_STANDARDIZE_OVERRIDE = True      # optional
  >>> aa.DB_PREFILTER_OVERRIDE = True        # optional (when no SSL)
  >>> res = aa.search_substructure('N[C@@H](CO)C(=O)O')  # Serine pattern
  >>> res['total'], len(res['hits'])

Full library listing (unsorted hits) with a pinned original row:
  >>> aa.full_library('NCC(=O)O')           # Glycine reference

PowerShell (Windows) environment toggles and start server:
  PS> $env:AAA_DB_STANDARDIZE = '1'
  PS> $env:AAA_DB_PREFILTER   = '1'
  PS> python .\\moldes_api_server.py

POSIX shells:
  $ export AAA_DB_STANDARDIZE=1 AAA_DB_PREFILTER=1
  $ python ./moldes_api_server.py

  
Performance Tips
----------------
- SubstructLibrary (SSL) provides the fastest candidate retrieval; when it is
  unavailable, enable the prefilter (`DB_PREFILTER_OVERRIDE=True`) to prune
  candidates before chemical confirmation.
- Standardization (`DB_STANDARDIZE_OVERRIDE=True`) improves recall and makes
  similarity scores more consistent by aligning query/DB representations.
- Results are memoized in a 1024-entry LRU keyed by the achiral canonical
  pattern; repeated queries return instantly.

  
Known Limitations / Caveats
---------------------------
- When SubstructLibrary is unavailable and prefilter is enabled without also
  enabling standardization, very rare edge cases may see reduced recall due to
  representational differences (e.g., tautomer forms). Enabling standardization
  mitigates this by aligning query and DB molecules prior to prefilter.
- The full library listing intentionally returns hits unsorted; the UI applies
  its own ordering and filtering.
- This module expects a well-formed CSV with at least ID and smiles columns;
  code resolves headers case-insensitively and is BOM-tolerant.
  

"""


import os
import csv
import sys
from pathlib import Path
from dataclasses import dataclass
from typing import List, Optional, Dict, Any

_MODULE_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _MODULE_DIR.parent if _MODULE_DIR.name in {"backend_data", "backend_general"} else _MODULE_DIR
_ASSETS_DIR = (_PROJECT_ROOT / "assets").resolve()
for _p in (_PROJECT_ROOT, _PROJECT_ROOT / "backend_general", _PROJECT_ROOT / "backend_data"):
    _s = str(_p.resolve())
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)

from rdkit import Chem
from rdkit import RDLogger
from rdkit.Chem import Descriptors, Crippen, Lipinski, rdMolDescriptors
from rdkit.Chem.rdchem import Mol
from rdkit.Chem import AllChem, SaltRemover
try:
    from rdkit.Chem import rdSubstructLibrary as SSL  # optional acceleration; falls back to per-row matching when unavailable
except Exception:
    SSL = None
from rdkit.Chem.MolStandardize import rdMolStandardize
from rdkit.DataStructs.cDataStructs import TanimotoSimilarity

import logging
from collections import OrderedDict
from moldes_log_routing import (
    OwnerRoutingRotatingFileHandler,
    get_log_owner,
    log_dir_for_owner,
    log_file_for_owner,
    resolve_user_data_base,
)


class _LRU:
    def __init__(self, capacity: int = 256):
        self.capacity = int(capacity)
        self._od = OrderedDict()
    def get(self, key):
        try:
            v = self._od.pop(key)
        except KeyError:
            return None
        self._od[key] = v
        return v
    def put(self, key, value):
        if key in self._od:
            try:
                self._od.pop(key)
            except Exception:
                pass
        self._od[key] = value
        while len(self._od) > self.capacity:
            try:
                self._od.popitem(last=False)
            except Exception:
                break
    def clear(self):
        self._od.clear()

# module logger (console quiet, file DEBUG)
LOGGER = logging.getLogger("analogs")
_LOG_INITIALIZED = False
_CONSOLE_HANDLER = None
_FILE_HANDLER = None
LOG_FILE_PATH = None
_LOG_BASE_DIR = resolve_user_data_base(__file__)

# Total debug override for this module
# AAA_DEBUG_ALL_OVERRIDEE: None (default) follows env; True forces ON; False forces OFF
# Env fallback (used only when override is None): AAA_DEBUG_ALL=1/true/yes/on or 0/false/no/off
AAA_DEBUG_ALL_OVERRIDEE: Optional[bool] = None

def _default_log_dir() -> str:
    logdir = log_dir_for_owner(_LOG_BASE_DIR, "system")
    logdir.mkdir(parents=True, exist_ok=True)
    return str(logdir)

def _ensure_log_setup():
    global _LOG_INITIALIZED, _CONSOLE_HANDLER, _FILE_HANDLER, LOG_FILE_PATH
    if _LOG_INITIALIZED:
        return

    _ = os.environ.get("AAA_LOG_DIR", _default_log_dir())
    LOG_FILE_PATH = str(log_file_for_owner(_LOG_BASE_DIR, "analogs", get_log_owner("system")))

    console_level_name = os.environ.get("AAA_LOG_LEVEL_CONSOLE", "WARNING").upper()
    file_level_name = os.environ.get("AAA_LOG_LEVEL_FILE", "DEBUG").upper()

    LOGGER.setLevel(logging.DEBUG)

    _CONSOLE_HANDLER = logging.StreamHandler()
    _CONSOLE_HANDLER.setLevel(getattr(logging, console_level_name, logging.WARNING))
    _CONSOLE_HANDLER.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_CONSOLE_HANDLER)

    _FILE_HANDLER = OwnerRoutingRotatingFileHandler(
        base_dir=_LOG_BASE_DIR,
        service_name="analogs",
        max_bytes=5_000_000,
        backup_count=10,
        max_open_files=128,
        level=logging.DEBUG,
    )
    _FILE_HANDLER.setLevel(getattr(logging, file_level_name, logging.DEBUG))
    _FILE_HANDLER.setFormatter(logging.Formatter("%(asctime)s %(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_FILE_HANDLER)

    LOGGER.propagate = False
    # Apply total-debug override if requested
    def _env_debug_all() -> Optional[bool]:
        v = os.environ.get("AAA_DEBUG_ALL")
        if v is None:
            return None
        s = str(v).strip().lower()
        if s in ("1","true","yes","on"):
            return True
        if s in ("0","false","no","off"):
            return False
        return None
    def _get_debug_override() -> Optional[bool]:
        ov = globals().get("AAA_DEBUG_ALL_OVERRIDEE", None)
        if ov is True:
            return True
        if ov is False:
            return False
        return _env_debug_all()
    ov = _get_debug_override()
    try:
        if ov is True:
            LOGGER.setLevel(logging.DEBUG)
            _CONSOLE_HANDLER.setLevel(logging.DEBUG)
            _FILE_HANDLER.setLevel(logging.DEBUG)
        elif ov is False:
            LOGGER.setLevel(logging.WARNING)
            _CONSOLE_HANDLER.setLevel(logging.WARNING)
            _FILE_HANDLER.setLevel(logging.WARNING)
    except Exception:
        pass
    _LOG_INITIALIZED = True

def get_log_file_path() -> str:
    _ensure_log_setup()
    try:
        return str(log_file_for_owner(_LOG_BASE_DIR, "analogs", get_log_owner("system")))
    except Exception:
        return str(LOG_FILE_PATH or "")

def enable_debug_logging():
    _ensure_log_setup()
    # Honor total-debug override: if explicitly forced OFF, do not raise levels
    try:
        ov = globals().get("AAA_DEBUG_ALL_OVERRIDEE", None)
    except Exception:
        ov = None
    if ov is False:
        return
    _CONSOLE_HANDLER.setLevel(logging.DEBUG)
    _FILE_HANDLER.setLevel(logging.DEBUG)

# initialize logging on import
_ensure_log_setup()

RDLogger.DisableLog('rdApp.*')
RDLogger.DisableLog("rdApp.info")
RDLogger.DisableLog("rdApp.warning")

def _default_db_path() -> Path:
    candidates = [
        _ASSETS_DIR / "peptides_aa_database.csv",
        _MODULE_DIR / "peptides_aa_database.csv",
        _PROJECT_ROOT / "peptides_aa_database.csv",
        Path(os.getcwd()).resolve() / "peptides_aa_database.csv",
    ]
    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p.resolve()
        except Exception:
            continue
    return candidates[0].resolve()


DB_PATH = os.environ.get("AAA_DB", str(_default_db_path()))

# Optional: standardize DB molecules (cleanup/tautomer/charge) when loading.
# Default: off. Enable with env AAA_DB_STANDARDIZE=1/true/yes/on
# Code-level override (takes precedence over environment):
#   - Set True to force ON; set False to force OFF; set None to follow env.
DB_STANDARDIZE_OVERRIDE: Optional[bool] = 1

def _db_standardize_enabled() -> bool:
    # Code-level override takes precedence if set
    try:
        override = globals().get("DB_STANDARDIZE_OVERRIDE", None)
    except Exception:
        override = None
    if override is True:
        return True
    if override is False:
        return False
    # Otherwise follow environment
    v = os.environ.get("AAA_DB_STANDARDIZE", "0")
    try:
        return str(v).strip().lower() in ("1", "true", "yes", "on")
    except Exception:
        return False

# Optional: enable a pattern-fingerprint prefilter when SubstructLibrary is unavailable.
# Default: off. Can be enforced via code-level override. Prefilter only reduces candidates;
# final match uses HasSubstructMatch.
DB_PREFILTER_OVERRIDE: Optional[bool] = True

def _db_prefilter_enabled() -> bool:
    try:
        override = globals().get("DB_PREFILTER_OVERRIDE", None)
    except Exception:
        override = None
    if override is True:
        return True
    if override is False:
        return False
    v = os.environ.get("AAA_DB_PREFILTER", "0")
    try:
        return str(v).strip().lower() in ("1", "true", "yes", "on")
    except Exception:
        return False

def pattern_fp(m: Mol, nBits: int = 2048):
    if m is None:
        return None
    try:
        return rdMolDescriptors.GetHashedPatternFingerprint(m, nBits)
    except TypeError:
        try:
            return rdMolDescriptors.GetHashedPatternFingerprint(m, fpSize=nBits)
        except Exception:
            return None
    except Exception:
        return None

def _subset_probe_in_ref(probe, ref) -> bool:
    """True if every set bit in `probe` is also set in `ref`.
    If fingerprints are missing, return True (no filtering)."""
    try:
        if probe is None or ref is None:
            return True
        for b in probe.GetOnBits():
            if not ref.GetBit(int(b)):
                return False
        return True
    except Exception:
        return True

@dataclass
class DBRow:
    id: str
    smiles_raw: str
    smiles_norm: str
    mol_norm: Optional[Mol]
    boc_codes: List[str]
    fmoc_codes: List[str]
    props: Dict[str, Any]
    fp: Optional[Any]  # RDKit ExplicitBitVect
    patt_fp: Optional[Any] = None  # Optional pattern fingerprint for prefiltering

# ------------- Normalization (tautomer/charge) ----------------

try:
    _remover = SaltRemover.SaltRemover()  # default salts
except Exception:
    _remover = None


def normalize_mol_from_smiles(smi: str) -> Optional[Mol]:
    """
    Best-effort normalization:
      - Parse
      - Cleanup (standardize)
      - LargestFragment
      - Normalize + Reionize
      - Remove salts
      - Canonical tautomer
    Returns a sanitized RDKit Mol or None.
    """
    if not smi:
        return None
    m = Chem.MolFromSmiles(smi)
    if m is None:
        return None

    try:
        # General cleanup (handles charge artifacts, etc.)
        m = rdMolStandardize.Cleanup(m)

        # Keep largest organic fragment
        chooser = rdMolStandardize.LargestFragmentChooser()
        m = chooser.choose(m)

        # Normalize functional groups and reionize
        normalizer = rdMolStandardize.Normalizer()
        m = normalizer.normalize(m)
        reionizer = rdMolStandardize.Reionizer()
        m = reionizer.reionize(m)

        # Remove simple salts if present
        if _remover is not None:
            m = _remover.StripMol(m, dontRemoveEverything=True)
        else:
            # Fallback: use FragmentParent logic from MolStandardize
            try:
                m = rdMolStandardize.FragmentParent(m)
            except Exception:
                pass

        # Canonical tautomer (makes substructure more permissive/consistent)
        te = rdMolStandardize.TautomerEnumerator()
        m = te.Canonicalize(m)

        Chem.SanitizeMol(m)
    except Exception:
        # Fall back to the original parsed mol if deep cleanup fails
        try:
            Chem.SanitizeMol(m)
        except Exception:
            return None

    return m


def canon_iso_smiles(m: Mol) -> str:
    return Chem.MolToSmiles(m, isomericSmiles=True, canonical=True) if m is not None else ""


def morgan_fp(m: Mol, nBits: int = 2048, radius: int = 2):
    if m is None:
        return None
    return AllChem.GetMorganFingerprintAsBitVect(m, radius, nBits)


# ------------- Properties ----------------

def calc_props(m: Mol) -> Dict[str, Any]:
    if m is None:
        return {"MW": None, "TPSA": None, "logP": None, "fsp3": None, "HBD": None, "HBA": None}
    return {
        "MW": round(Descriptors.MolWt(m), 3),
        "TPSA": round(Descriptors.TPSA(m), 3),
        "logP": round(Crippen.MolLogP(m), 3),
        "fsp3": round(rdMolDescriptors.CalcFractionCSP3(m), 3),
        "HBD": int(Lipinski.NumHDonors(m)),
        "HBA": int(Lipinski.NumHAcceptors(m)),
    }


# ------------- DB cache ----------------

class _DBCache:
    def __init__(self):
        self.rows: List[DBRow] = []
        self.mtime: float = 0.0
        # fast exact-lookup and substructure index (lazy/rebuilt on reload)
        self.rows_by_norm: Dict[str, DBRow] = {}
        self.lib = None  # rdSubstructLibrary.SubstructLibrary or None
        self.idx_to_row: List[DBRow] = []
        self.query_lru = _LRU(capacity=1024)

    def ensure(self):
        self._load()

    def lookup_by_norm_smiles(self, norm_iso_smiles: str) -> Optional['DBRow']:
        """Fast exact lookup by normalized isomeric SMILES.

        Uses the prebuilt map when available; falls back to a linear scan and
        updates the map on hit. Behavior is unchanged; this only improves speed.
        """
        if not norm_iso_smiles:
            return None
        try:
            hit = self.rows_by_norm.get(norm_iso_smiles)
            if hit is not None:
                return hit
        except Exception:
            hit = None
        # Fallback: linear scan (also populate the map on success)
        for r in self.rows:
            if r.smiles_norm == norm_iso_smiles:
                try:
                    self.rows_by_norm[norm_iso_smiles] = r
                except Exception:
                    pass
                return r
        return None

    def _load(self):
        _ensure_log_setup()
        if not os.path.exists(DB_PATH):
            raise FileNotFoundError(f"peptides_aa_database.csv not found at {DB_PATH}")

        mtime = os.path.getmtime(DB_PATH)
        if self.rows and self.mtime == mtime:
            return  # already cached

        LOGGER.debug("Loading peptides_aa_database.csv from %s", DB_PATH)
        self.rows = []
        self.mtime = mtime
        self.rows_by_norm = {}
        self.lib = None
        self.idx_to_row = []
        # Clear query cache on reload
        try:
            self.query_lru.clear()
        except Exception:
            pass

        with open(DB_PATH, newline="", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            # Build a case-insensitive header map with BOM-trim
            def _hdr_map(fields):
                m = {}
                for h in (fields or []):
                    key = (h or "").strip()
                    low = key.lower().lstrip("\ufeff")
                    m[low] = key
                return m

            hdr = _hdr_map(reader.fieldnames)
            col_smiles = hdr.get("smiles")
            col_boc = hdr.get("boc")
            col_fmoc = hdr.get("fmoc")
            col_id = hdr.get("id")

            use_std = _db_standardize_enabled()
            use_pref = _db_prefilter_enabled()

            for row in reader:
                # id: prefer header-mapped key; fallback to per-row scan for robustness
                if col_id:
                    rid = (row.get(col_id) or "").strip()
                else:
                    id_key = None
                    try:
                        id_key = next((k for k in (row.keys() or []) if (k or "").strip().lstrip("\ufeff").lower() == "id"), None)
                    except Exception:
                        id_key = None
                    rid = ((row.get(id_key) or "") if id_key else "").strip()

                # smiles and code columns via header map (fallback to canonical header names)
                smiles_key = col_smiles or "smiles"
                boc_key = col_boc or "Boc"
                fmoc_key = col_fmoc or "Fmoc"

                rsmiles = (row.get(smiles_key) or "").strip()

                # Choose DB mol according to the optional standardization flag
                if use_std:
                    mol = normalize_mol_from_smiles(rsmiles) or Chem.MolFromSmiles(rsmiles)
                else:
                    mol = Chem.MolFromSmiles(rsmiles)

                smi_norm = Chem.MolToSmiles(mol, isomericSmiles=True, canonical=True) if mol else ""

                # Single semicolon-separated columns 'Boc' and 'Fmoc'
                def _split_codes(val: str):
                    if not val:
                        return []
                    # preserve original casing; strip whitespace and ignore empties
                    return [p.strip() for p in str(val).split(';') if p and p.strip()]

                boc_codes = _split_codes((row.get(boc_key) or "").strip())
                fmoc_codes = _split_codes((row.get(fmoc_key) or "").strip())

                props = calc_props(mol)
                fp = morgan_fp(mol)
                pfp = pattern_fp(mol) if use_pref else None

                row_obj = DBRow(
                    id=rid,
                    smiles_raw=rsmiles,
                    smiles_norm=smi_norm,
                    mol_norm=mol,
                    boc_codes=boc_codes,
                    fmoc_codes=fmoc_codes,
                    props=props,
                    fp=fp,
                    patt_fp=pfp
                )
                self.rows.append(row_obj)
                if smi_norm:
                    self.rows_by_norm[smi_norm] = row_obj
        LOGGER.debug("Loaded %d rows (with mol: %d)", len(self.rows), sum(1 for r in self.rows if r.mol_norm))

        # Build SubstructLibrary lazily here (in-memory, no persistence)
        if SSL is not None:
            try:
                mholder = SSL.CachedMolHolder()
                pholder = SSL.PatternHolder()
                lib = SSL.SubstructLibrary(mholder, pholder)
                idx_to_row: List[DBRow] = []
                for r in self.rows:
                    if r.mol_norm is not None:
                        lib.AddMol(r.mol_norm)
                        idx_to_row.append(r)
                self.lib = lib
                self.idx_to_row = idx_to_row
                LOGGER.debug("Built SubstructLibrary: mols=%d", len(idx_to_row))
            except Exception as e:
                LOGGER.debug("SubstructLibrary build failed (%s); falling back to per-row match", type(e).__name__)
                self.lib = None
                self.idx_to_row = []


_CACHE = _DBCache()


# ------------- Public API ----------------

def search_substructure(query_smiles: str, page: int = 1, per_page: int = 25) -> Dict[str, Any]:
    """
    Normalize the query, then substructure-match against normalized DB mols
    with useChirality=False (chirality-insensitive) to broaden matches. Return results including
    Tanimoto similarity to the normalized query (Morgan2, 2048).

    Notes on pagination: The API accepts `page` and `per_page` for compatibility
    with callers, but this function returns all hits in one page. The UI performs
    any filtering/sorting/paging client-side to keep interactions responsive.
    """
    _CACHE.ensure()
    LOGGER.debug("Query: %s", query_smiles)

    qmol_raw = Chem.MolFromSmiles(query_smiles)
    if qmol_raw is None:
        return {
            "original": _row_to_payload_for_original(query_smiles),
            "total": 0,
            "page": page,
            "per_page": per_page,
            "hits": []
        }

    use_std = _db_standardize_enabled()
    use_pref = _db_prefilter_enabled()

    # stereo-preserving canonical smiles for equality check (align with DB when std enabled)
    patt = normalize_mol_from_smiles(query_smiles) or qmol_raw
    if use_std:
        q_smiles_norm = canon_iso_smiles(patt) if patt is not None else canon_iso_smiles(qmol_raw)
    else:
        q_smiles_norm = canon_iso_smiles(qmol_raw)

    # Similarity fingerprint: use standardized query mol when std enabled (for consistency)
    qfp = morgan_fp(patt) if (use_std and patt is not None) else morgan_fp(qmol_raw)
    # Optional prefilter fingerprint
    q_pfp = pattern_fp(patt) if use_pref else None

    # For substructure search use the normalized/achiral pattern computed above

    # LRU key: achiral canonical of pattern + original normalized form
    try:
        patt_key = Chem.MolToSmiles(patt, isomericSmiles=False, canonical=True)
    except Exception:
        patt_key = query_smiles.strip()
    cache_key = f"achiral:{patt_key}|orig:{q_smiles_norm or query_smiles.strip()}"
    cached = _CACHE.query_lru.get(cache_key)
    if cached is not None:
        return cached

    hits = []
    rows_iter: List[DBRow] = []
    if _CACHE.lib is not None and patt is not None:
        try:
            idxs = list(_CACHE.lib.GetMatches(patt, useChirality=False))
            rows_iter = [_CACHE.idx_to_row[i] for i in idxs if 0 <= i < len(_CACHE.idx_to_row)]
        except Exception:
            base_rows = [r for r in _CACHE.rows if r.mol_norm is not None]
            if use_pref:
                rows_iter = [r for r in base_rows if _subset_probe_in_ref(q_pfp, getattr(r, 'patt_fp', None))]
            else:
                rows_iter = base_rows
    else:
        base_rows = [r for r in _CACHE.rows if r.mol_norm is not None]
        if use_pref:
            rows_iter = [r for r in base_rows if _subset_probe_in_ref(q_pfp, getattr(r, 'patt_fp', None))]
        else:
            rows_iter = base_rows

    for r in rows_iter:
        try:
            # For library path, matches are pre-filtered; for fallback, double-check
            if _CACHE.lib is None and r.mol_norm is not None:
                if not r.mol_norm.HasSubstructMatch(patt, useChirality=False):
                    continue
            sim = float(TanimotoSimilarity(qfp, r.fp)) if (qfp is not None and r.fp is not None) else 0.0
            hits.append((sim, r))
        except Exception:
            continue

    if q_smiles_norm:
        hits = [(sim, r) for (sim, r) in hits if (r.smiles_norm != q_smiles_norm)]

    # No server-side ordering enforced; client can sort any column.
    # But to make results intuitive, sort by similarity DESC as default.
    hits.sort(key=lambda t: t[0], reverse=True)

    total = len(hits)

    payload_hits = []
    for sim, r in hits:  # return all hits on one page
        payload_hits.append(_row_to_payload(r, similarity=sim))


    # Pinned "original" row (top/frozen). If the exact normalized form exists in DB,
    # include its links; otherwise compute props from the query and leave links empty.
    orig_row = _CACHE.lookup_by_norm_smiles(q_smiles_norm)
    if orig_row:
        original_payload = _row_to_payload(orig_row, similarity=1.0)  # identical normalization
    else:
        original_payload = _row_to_payload_for_original(query_smiles, qmol=qmol_raw, q_smiles_norm=q_smiles_norm)

    LOGGER.debug("Query normalized=%s | hits=%d", q_smiles_norm, total)

    result = {
        "original": original_payload,
        "total": total,
        "page": 1,           # single page
        "per_page": total,   # all results in one page
        "hits": payload_hits,
        "db_mtime": _CACHE.mtime,
    }
    # Store in LRU for instant repeats
    try:
        _CACHE.query_lru.put(cache_key, result)
    except Exception:
        pass
    return result

def _vendor_url_for_code(code: str) -> str:
    """Return vendor URL for known code prefixes; otherwise empty string.
    Rules:
      - CSSB*/CSSS* -> chem-space
      - STA-*       -> WuXi Tides
      - others      -> '' (UI may show plain text)
    """
    c = code or ""
    up = c.upper()
    if up.startswith("STA-"):
        return f"https://tides.wuxiapptec.com/catalog-product/product/{c}"
    if up.startswith("CSSB") or up.startswith("CSSS"):
        return f"https://chem-space.com/{c}"
    return ""

def _row_to_payload(r: DBRow, similarity: float) -> Dict[str, Any]:
    # de-dup while preserving order (on canonicalized codes)
    def _uniq(seq):
        seen = set(); out = []
        for c in seq or []:
            if not c or c in seen:
                continue
            seen.add(c)
            out.append(c)
        return out

    boc_codes = _uniq(r.boc_codes)
    fmoc_codes = _uniq(r.fmoc_codes)

    return {
        "id": r.id,
        "smiles": r.smiles_norm or r.smiles_raw,
        "similarity": round(float(similarity), 4),
        "props": r.props,
        "boc": [{"code": c, "url": _vendor_url_for_code(c)} for c in boc_codes],
        "fmoc": [{"code": c, "url": _vendor_url_for_code(c)} for c in fmoc_codes],
    }

def _row_to_payload_for_original(query_smiles: str, qmol: Optional[Mol] = None, q_smiles_norm: Optional[str] = None) -> Dict[str, Any]:
    if qmol is None:
        qmol = normalize_mol_from_smiles(query_smiles)
    smi = q_smiles_norm or (canon_iso_smiles(qmol) if qmol else query_smiles.strip())
    props = calc_props(qmol) if qmol is not None else {"MW": None, "TPSA": None, "logP": None, "fsp3": None, "HBD": None, "HBA": None}
    return {
        "id": "(original)",
        "smiles": smi,
        "similarity": 1.0,
        "props": props,
        "boc": [],
        "fmoc": [],
    }
__all__ = ["search_substructure", "enable_debug_logging", "get_log_file_path"]

# ------------- Full library listing ----------------

def full_library(query_smiles: str) -> Dict[str, Any]:
    """
    Return the entire amino-acid library as hits along with an "original"
    row derived from the provided query_smiles. Similarity to the query is
    computed when possible; otherwise 0.0. The response mirrors the shape of
    search_substructure(), with a single page containing all rows.
    """
    _CACHE.ensure()

    qmol = Chem.MolFromSmiles(query_smiles)
    use_std = _db_standardize_enabled()
    q_std = normalize_mol_from_smiles(query_smiles) if use_std else None
    q_base = q_std or qmol
    q_smiles_norm = canon_iso_smiles(q_base) if q_base is not None else (query_smiles or "").strip()
    qfp = morgan_fp(q_base) if q_base is not None else None

    # Original row (if exact normalized exists) or synthetic original payload
    orig_row = _CACHE.lookup_by_norm_smiles(q_smiles_norm)
    if orig_row:
        original_payload = _row_to_payload(orig_row, similarity=1.0)
    else:
        original_payload = _row_to_payload_for_original(query_smiles, qmol=qmol, q_smiles_norm=q_smiles_norm)

    hits: List[Dict[str, Any]] = []
    for r in _CACHE.rows:
        try:
            if r.mol_norm is None:
                continue
            # exclude exact original if present
            if orig_row is not None and r is orig_row:
                continue
            sim = float(TanimotoSimilarity(qfp, r.fp)) if (qfp is not None and r.fp is not None) else 0.0
            hits.append(_row_to_payload(r, similarity=sim))
        except Exception:
            continue

    total = len(hits)
    return {
        "original": original_payload,
        "total": total,
        "page": 1,
        "per_page": total,
        "hits": hits,
        "db_mtime": _CACHE.mtime,
    }

__all__.append("full_library")
