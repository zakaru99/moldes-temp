# MD_FILE_VERSION: 1.0.011 | CHANGED: 2026-02-24 10-19-39
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (cheminformatics and depiction): BSD 3-Clause License.
# 2) InChI (via RDKit integration): IUPAC/NIST InChI terms.
# 3) Ketcher (served static frontend assets): Apache License 2.0.
# See NOTICE and upstream licenses for detailed attributions.

"""
moldes_api_server.py
===================


Purpose and Scope
-----------------
Lightweight local HTTP API used by the Molecular Designer UI. Serves the UI
(`frontend_index.html` + `frontend_*.js/css`) and embedded Ketcher assets, and
exposes HTTP endpoints for general molecule workflows (depiction as raw
`image/svg+xml`, molfile export, properties, validation, normalization/hashing)
plus peptide-focused
tools (residue/staple annotation, side-chain replacement, amino-acid analog
search).


Endpoints (summary)
-------------------
- GET  /                (UI)
- GET  /health
- GET  /ketcher/...     (static Ketcher assets)

General molecule endpoints:
- POST /molecule/molfile
- POST /render/molecule_svg
- POST /calc/molecule_props
- POST /validate/smiles_batch
- POST /structure/normalize
- POST /structure/hash

Peptide / residue endpoints:
- POST /annotate
- POST /render/residue_svg
- POST /assembly/replace_sidechain
- POST /classify/residue_code
- POST /analogs/search
- POST /analogs/library

Structure ID lookup (smiles.cgi):
- POST /acas/match


Processing Pipeline (high level)
--------------------------------
1) Parse and validate JSON per endpoint; enforce required fields and integer ranges.
2) Sanitize SMILES for Ketcher interop; canonicalize where possible.
3) General molecule operations: molfile export, depiction, properties, validation, normalization and hashing.
4) Peptide tools: residue/staple annotation, terminal cap detection, residue code classification, and side-chain replacement.
5) Databases and identity: amino-acid analog search (CSV) and Structure ID lookup via smiles.cgi.


Determinism and Environment
---------------------------
- RDKit operations are deterministic for a fixed RDKit version and options.
- CoordGen is preferred where available; preferences are set defensively.
- Peptide annotation and side-chain assembly are template-free and preserve input stereochemistry.


Debug and Logging Control
-------------------------
- API_DEBUG_ALL_OVERRIDEE: None (default; follow env), True (force ON),
  False (force OFF). When forced OFF, the module logger is WARNING.
- DEBUG / DEBUG_CHAIN enable engine debugging when not overridden.


Caching and Performance
-----------------------
- Global LRUs: SVG, molblocks, annotation, optional sanitize, classification,
  properties, and Structure ID lookup results (all capacity via env).
- Request-level memos avoid repeated work within a single payload.
- RDKit Mols are reused within helpers to avoid extra parses.


Operations and External Services
--------------------------------
- Structure ID lookup calls `calibr-informatics.scripps.edu/cgi-bin/smiles.cgi` using the authenticated user session.
- About summary: python moldes_api_server.py --about


Known Limitations
-----------------
- RDKit version changes can slightly affect depiction/canonicalization.
- /analogs/library can be heavy for very large libraries; consider limits.


"""


import os
import sys
from pathlib import Path


def _source_project_root() -> Path:
    here = Path(__file__).resolve().parent
    if here.name in {
        "backend_general",
        "backend_data",
        "frontend_general",
        "frontend_data",
        "frontend_visuals",
        "assets",
    }:
        return here.parent.resolve()
    return here.resolve()


_PROJECT_ROOT = _source_project_root()
_BACKEND_GENERAL_DIR = (_PROJECT_ROOT / "backend_general").resolve()
_BACKEND_DATA_DIR = (_PROJECT_ROOT / "backend_data").resolve()
for _p in (_PROJECT_ROOT, _BACKEND_GENERAL_DIR, _BACKEND_DATA_DIR):
    _s = str(_p)
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)

from moldes_log_routing import (
    OwnerRoutingRotatingFileHandler,
    get_log_owner,
    log_dir_for_owner,
    log_file_for_owner,
    reset_log_owner,
    sanitize_owner,
    set_log_owner,
)
from md_configuration import (
    resolve_bool as _cfg_bool,
    resolve_choice as _cfg_choice,
    resolve_float as _cfg_float,
    resolve_int as _cfg_int,
    resolve_string as _cfg_str,
)

# User-generated data base path.
# Empty string -> use the app root folder.
MD_USER_DATA_DESTINATION = _cfg_str(
    "paths",
    "md_user_data_destination",
    "",
    env_names=("MOLDES_USER_DATA_BASE", "MOLDES_TABS_ROOT"),
    allow_empty=True,
)


def _runtime_app_root() -> Path:
    try:
        return Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else _PROJECT_ROOT.resolve()
    except Exception:
        return _PROJECT_ROOT.resolve()


def _resolve_user_data_base() -> Path:
    raw = str(MD_USER_DATA_DESTINATION or "").strip()
    if raw:
        try:
            p = Path(raw).expanduser()
            if not p.is_absolute():
                # Accept Windows-style absolute destinations on non-Windows runtimes.
                # Example: C:\\Users\\me\\MDData or \\\\server\\share\\MDData
                if os.name != "nt" and len(raw) >= 3 and raw[1] == ":" and raw[0].isalpha() and raw[2] in ("\\", "/"):
                    drive = raw[0].upper()
                    tail = raw[2:].replace("\\", "/").lstrip("/")
                    p = Path(f"/{drive}:/{tail}" if tail else f"/{drive}:")
                elif os.name != "nt" and raw.startswith("\\\\"):
                    tail = raw.lstrip("\\").replace("\\", "/")
                    p = Path("//" + tail)
                else:
                    p = (Path.cwd() / p)
            p = p.resolve()
        except Exception:
            p = _runtime_app_root().resolve()
    else:
        p = _runtime_app_root().resolve()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return p


def _sanitize_owner_suffix(raw: str) -> str:
    return sanitize_owner(raw, fallback="guest")


def _user_data_root_for(owner_suffix: str) -> Path:
    owner = _sanitize_owner_suffix(owner_suffix)
    p = (_USER_DATA_BASE / f"md_user_data_{owner}").resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


_USER_DATA_BASE = _resolve_user_data_base()
_SYSTEM_LOG_DIR = log_dir_for_owner(_USER_DATA_BASE, "system")

# Keep child modules/services aligned with this process-wide destination.
os.environ["MOLDES_USER_DATA_BASE"] = str(_USER_DATA_BASE)
if not str(os.environ.get("LOG_DIR", "") or "").strip():
    os.environ["LOG_DIR"] = str(_SYSTEM_LOG_DIR)
if not str(os.environ.get("AAA_LOG_DIR", "") or "").strip():
    os.environ["AAA_LOG_DIR"] = str(_SYSTEM_LOG_DIR)

import json
import csv
import base64
import hashlib
import hmac
import secrets
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from http.cookies import SimpleCookie
import threading
import time
import importlib
import traceback
import peptides_smiles_assembly as assembly  # side-chain editing lives here
import peptides_aa_analogs_search as analogs  # commercial analogs search
import properties_calculator as props  # phys-chem properties
import structure_filter  # structure matching for Filter pane (Structure column)
import structure_identity as struct_identity  # unified runtime structure identity helpers
import moldes_tabs_store as tabs_store  # per-user tab storage (Import Tabs UI)
import re
import uuid, logging

import subprocess
import mimetypes
from urllib.parse import unquote
import urllib.request

from rdkit import Chem
from rdkit.Chem import rdDepictor
from rdkit.Chem.Draw import rdMolDraw2D
from rdkit.Geometry import Point2D
from math import cos, sin, pi, isfinite
from typing import Optional
from rdkit import RDLogger
RDLogger.DisableLog('rdApp.*')  # silence RDKit kekulize/aromaticity warnings

def _log_owner_for_session(sess: Optional[dict]) -> str:
    if not isinstance(sess, dict):
        return "system"
    mode = str(sess.get("mode") or "").strip().lower()
    if mode == "guest":
        return "guest"
    if mode == "user":
        return _sanitize_owner_suffix(str(sess.get("user") or ""))
    return "system"

# --- Static asset roots (source & PyInstaller) ---

def _first_existing_dir(*candidates: Path) -> Path:
    for c in candidates:
        try:
            p = Path(c).resolve()
            if p.exists() and p.is_dir():
                return p
        except Exception:
            continue
    if candidates:
        try:
            return Path(candidates[0]).resolve()
        except Exception:
            pass
    return _PROJECT_ROOT


def _first_existing_file(*candidates: Path) -> Path:
    for c in candidates:
        try:
            p = Path(c).resolve()
            if p.exists() and p.is_file():
                return p
        except Exception:
            continue
    if candidates:
        try:
            return Path(candidates[0]).resolve()
        except Exception:
            pass
    return _PROJECT_ROOT / "_missing"


_BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", _PROJECT_ROOT)).resolve()
_ASSETS_DIR = _first_existing_dir(
    _PROJECT_ROOT / "assets",
    _BUNDLE_ROOT / "assets",
    _PROJECT_ROOT,
    _BUNDLE_ROOT,
)
_FRONTEND_GENERAL_DIR = _first_existing_dir(
    _PROJECT_ROOT / "frontend_general",
    _BUNDLE_ROOT / "frontend_general",
    _ASSETS_DIR,
    _PROJECT_ROOT,
    _BUNDLE_ROOT,
)
_FRONTEND_DATA_DIR = _first_existing_dir(
    _PROJECT_ROOT / "frontend_data",
    _BUNDLE_ROOT / "frontend_data",
    _ASSETS_DIR,
    _PROJECT_ROOT,
    _BUNDLE_ROOT,
)
_FRONTEND_VISUALS_DIR = _first_existing_dir(
    _PROJECT_ROOT / "frontend_visuals",
    _BUNDLE_ROOT / "frontend_visuals",
    _ASSETS_DIR,
    _PROJECT_ROOT,
    _BUNDLE_ROOT,
)
_FRONTEND_STATIC_DIRS = (
    _FRONTEND_GENERAL_DIR,
    _FRONTEND_DATA_DIR,
    _FRONTEND_VISUALS_DIR,
)
_ASSET_ROOT = _ASSETS_DIR

# Persistent, writable data root for user-generated tab storage.
try:
    _TABS_ROOT = tabs_store.get_tabs_root()
except Exception:
    _TABS_ROOT = _USER_DATA_BASE.resolve()

# Prefer relocated assets/ketcher and keep legacy/source/bundle fallbacks.
try:
    _exe_parent = Path(sys.executable).resolve().parent
except Exception:
    _exe_parent = _PROJECT_ROOT
_KETCHER_DIR = _first_existing_dir(
    _ASSETS_DIR / "ketcher",
    _PROJECT_ROOT / "ketcher",
    _BUNDLE_ROOT / "ketcher",
    _exe_parent / "ketcher",
)

_HTML_INDEX = _first_existing_file(
    _FRONTEND_GENERAL_DIR / "frontend_index.html",
    _ASSETS_DIR / "frontend_index.html",
    _PROJECT_ROOT / "frontend_index.html",
    _BUNDLE_ROOT / "frontend_index.html",
)
_HTML_ABOUT = _first_existing_file(
    _FRONTEND_GENERAL_DIR / "about.html",
    _ASSETS_DIR / "about.html",
    _PROJECT_ROOT / "about.html",
    _BUNDLE_ROOT / "about.html",
)
_LOGO_PNG = _first_existing_file(
    _ASSETS_DIR / "scripps_logo.png",
    _FRONTEND_GENERAL_DIR / "scripps_logo.png",
    _PROJECT_ROOT / "scripps_logo.png",
    _BUNDLE_ROOT / "scripps_logo.png",
)

# --- Import your existing engine (must be in the same folder) ---
# It must define: annotate_peptide(), is_ca(), get_backbone_neighbors_of_ca()
pepbreak = importlib.import_module("peptides_smiles_breakdown")

# --- TOTAL DEBUG override (module-level) ---
# None (default) -> follow env flags; True -> force all debug ON; False -> force all debug OFF
_API_DEBUG_OVERRIDE_RAW = _cfg_choice(
    "debug",
    "api_debug_override",
    "auto",
    choices=("auto", "true", "false"),
    env_names=("API_DEBUG_ALL_OVERRIDEE",),
)
if _API_DEBUG_OVERRIDE_RAW == "true":
    API_DEBUG_ALL_OVERRIDEE = True
elif _API_DEBUG_OVERRIDE_RAW == "false":
    API_DEBUG_ALL_OVERRIDEE = False
else:
    API_DEBUG_ALL_OVERRIDEE = None

# --- Force verbose DEBUG logs for troubleshooting (file + console) ---
def _env_flag(name: str, default: str = "0") -> bool:
    try:
        v = str(os.environ.get(name, default)).strip().lower()
        return v in ("1", "true", "yes", "on")
    except Exception:
        return False

# --- Optional verbose DEBUG logs (env-gated) ---
_DEBUG_ALL = _cfg_bool("debug", "debug", False, env_names=("DEBUG",))
_DEBUG_CHAIN = _cfg_bool("debug", "debug_chain", False, env_names=("DEBUG_CHAIN",))

# Apply TOTAL DEBUG override precedence
try:
    _ovr = API_DEBUG_ALL_OVERRIDEE
except Exception:
    _ovr = None
if _ovr is True:
    _DEBUG_ALL = True
    _DEBUG_CHAIN = True
elif _ovr is False:
    _DEBUG_ALL = False
    _DEBUG_CHAIN = False
try:
    if _DEBUG_ALL and hasattr(assembly, "enable_debug_logging"):
        assembly.enable_debug_logging()
except Exception:
    pass
try:
    if _DEBUG_ALL and hasattr(pepbreak, "enable_debug_logging"):
        try:
            pepbreak.enable_debug_logging(chain=bool(_DEBUG_CHAIN))
        except TypeError:
            pepbreak.enable_debug_logging()
except Exception:
    pass

# ---- logging (rotating 5MB x 10) ----
LOG = logging.getLogger("MoldesAPI")
LOG.setLevel(logging.DEBUG)
if not LOG.handlers:
    _h = OwnerRoutingRotatingFileHandler(
        base_dir=_USER_DATA_BASE,
        service_name="moldes_api",
        max_bytes=5_000_000,
        backup_count=10,
        max_open_files=128,
        level=logging.DEBUG,
    )
    _h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    LOG.addHandler(_h)

# Respect TOTAL DEBUG override for this module's logger level
try:
    _ovr = API_DEBUG_ALL_OVERRIDEE
    if _ovr is True:
        LOG.setLevel(logging.DEBUG)
    elif _ovr is False:
        LOG.setLevel(logging.WARNING)
except Exception:
    pass

# Default to INFO level when no explicit debug override is set and env debug is off
try:
    if API_DEBUG_ALL_OVERRIDEE is None and not _DEBUG_ALL:
        LOG.setLevel(logging.INFO)
except Exception:
    pass

def _trace_lines():
    try:
        return traceback.format_exc().splitlines()
    except Exception:
        return []

def _is_client_disconnect_exc(e: BaseException) -> bool:
    try:
        return isinstance(e, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError))
    except Exception:
        return False

def _write_json(handler, status, payload: dict, extra_headers: Optional[dict] = None):
    try:
        b = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        handler.send_response(status)
        handler._cors()
        handler.send_header("Content-Type", "application/json; charset=utf-8")
        if extra_headers:
            for k, v in extra_headers.items():
                handler.send_header(k, v)
        handler.send_header("Content-Length", str(len(b)))
        handler.end_headers()
        handler.wfile.write(b)
    except Exception as e:
        if _is_client_disconnect_exc(e):
            return
        try:
            LOG.exception("_write_json failed")
        except Exception:
            pass
        return

def _json_error(handler, status: int, *, error: str, stage: Optional[str] = None, context: Optional[dict] = None):
    """Uniform error body + Error-ID header + server log."""
    eid = uuid.uuid4().hex[:12]
    payload = {
        "error": error,            # e.g. "ValueError: Invalid SMILES"
        "stage": stage,            # e.g. "assembly" / "annotate" / endpoint name
        "context": context or {},  # small dict (ids, positions, inputs, updated_smiles, etc.)
        "trace": _trace_lines(),
        "error_id": eid,
    }
    # Log as one JSON line so it's trivial to grep by error_id
    try:
        LOG.error(json.dumps({**payload, "ts": None}, ensure_ascii=False))
    except Exception:
        LOG.error("%s | %s", eid, error)
    _write_json(handler, status, payload, extra_headers={"X-Error-Id": eid})

def structure_identity_for_smiles(smiles: str) -> dict:
    """Return unified runtime identity record from structure_identity."""
    try:
        return struct_identity.runtime_identity_record_for_smiles(smiles)
    except Exception as e:
        return {
            "ok": False,
            "error": f"{type(e).__name__}: {e}",
            "input_smiles": str(smiles or ""),
            "normalized_input_smiles": "",
            "standardized_smiles": "",
            "structure_identity_sha256_hash_strict": "",
            "structure_identity_sha256_hash_HetAtomTautomerv2": "",
            "structure_identity_sha256_hash_HetAtomProtomerv2": "",
            "structure_identity_standard_InChIKey": "",
            "structure_hash_tautomer_status": "",
            "comparison_key_level": "",
            "comparison_key": "",
            "smiles": "",
            "hash": "",
        }


def structure_hash_for_smiles(smiles: str, use3d: Optional[bool] = None) -> Optional[str]:
    """
    Compatibility helper for call sites that still request a single hash value.
    """
    try:
        rec = structure_identity_for_smiles(smiles)
        h = str(rec.get("comparison_key") or "").strip()
        return h if h else None
    except Exception:
        return None


def structure_normalize_for_smiles(smiles: str, use3d: Optional[bool] = None):
    """Compatibility helper returning (standardized_smiles, preferred_hash)."""
    try:
        rec = structure_identity_for_smiles(smiles)
        if not rec.get("ok"):
            return None
        can = str(rec.get("standardized_smiles") or "").strip()
        h = str(rec.get("comparison_key") or "").strip()
        if not can or not h:
            return None
        return can, h
    except Exception:
        return None


def _structure_identity_response_fields(rec: dict) -> dict:
    """Normalize identity fields sent by /structure/* and /validate/* endpoints."""
    return {
        "input_smiles": str(rec.get("input_smiles") or ""),
        "normalized_input_smiles": str(rec.get("normalized_input_smiles") or ""),
        "smiles": str(rec.get("standardized_smiles") or ""),  # legacy alias
        "standardized_smiles": str(rec.get("standardized_smiles") or ""),
        "hash": str(rec.get("comparison_key") or ""),  # legacy alias
        "comparison_key": str(rec.get("comparison_key") or ""),
        "comparison_key_level": str(rec.get("comparison_key_level") or ""),
        "structure_identity_sha256_hash_strict": str(rec.get("structure_identity_sha256_hash_strict") or ""),
        "structure_identity_sha256_hash_HetAtomTautomerv2": str(
            rec.get("structure_identity_sha256_hash_HetAtomTautomerv2") or ""
        ),
        "structure_identity_sha256_hash_HetAtomProtomerv2": str(
            rec.get("structure_identity_sha256_hash_HetAtomProtomerv2") or ""
        ),
        "structure_identity_standard_InChIKey": str(rec.get("structure_identity_standard_InChIKey") or ""),
        "structure_hash_tautomer_status": str(rec.get("structure_hash_tautomer_status") or ""),
    }


def _serve_static_file(handler: BaseHTTPRequestHandler, abspath: Path):
    try:
        if not abspath.exists() or not abspath.is_file():
            handler.send_response(404); handler._cors(); handler.end_headers(); return
        ctype = mimetypes.guess_type(str(abspath))[0] or "application/octet-stream"
        data = abspath.read_bytes()
        handler.send_response(200)
        handler._cors()
        if ctype.startswith("text/") or ctype in ("application/javascript","application/json","image/svg+xml"):
            handler.send_header("Content-Type", f"{ctype}; charset=utf-8")
        else:
            handler.send_header("Content-Type", ctype)
        handler.send_header("Content-Length", str(len(data)))
        handler.end_headers()
        handler.wfile.write(data)
    except Exception as e:
        msg = json.dumps({"error": str(e)}).encode("utf-8")
        handler.send_response(500); handler._cors()
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(msg)))
        handler.end_headers()
        handler.wfile.write(msg)

def sanitize_smiles_ketcher(s: str) -> str:
    """
    Compatibility wrapper for legacy call sites.
    Runtime SMILES sanitization is centralized in `structure_identity.py`.
    """
    return struct_identity.sanitize_input_smiles(s)

# ---------- SVG helpers (server-side) ----------

# Small thread-safe LRU cache for SVG data-URIs to avoid repeated RDKit draws
from collections import OrderedDict

class _LRU:
    def __init__(self, capacity: int = 512):
        self.capacity = int(max(16, capacity))
        self._od = OrderedDict()
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0
    def get(self, key):
        with self._lock:
            try:
                v = self._od.pop(key)
            except KeyError:
                self.misses += 1
                return None
            self._od[key] = v
            self.hits += 1
            return v
    def put(self, key, value):
        with self._lock:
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

def _parse_int_env(name: str, default: int) -> int:
    try:
        v = str(os.environ.get(name, "")).strip()
        if not v:
            return int(default)
        return int(v)
    except Exception:
        return int(default)

def _coerce_scale(value, default: float = 1.0, min_v: float = 0.05, max_v: float = 5.0) -> float:
    """Parse and clamp a positive float scale factor for depiction knobs."""
    try:
        v = float(value)
        if not isfinite(v):
            raise ValueError("non-finite")
    except Exception:
        v = float(default)
    try:
        if min_v is not None:
            v = max(float(min_v), v)
        if max_v is not None:
            v = min(float(max_v), v)
    except Exception:
        return float(default)
    return float(v)

def _read_label_scales(data):
    """Read depiction label scaling knobs from a request body dict."""
    if not isinstance(data, dict):
        return 1.0, 1.0
    als = _coerce_scale(
        data.get("atom_label_scale")
        or data.get("atomLabelScale")
        or data.get("atomScale")
        or data.get("atomLabel")
        or data.get("atom_label"),
        default=1.0,
    )
    ols = _coerce_scale(
        data.get("other_label_scale")
        or data.get("otherLabelScale")
        or data.get("otherScale")
        or data.get("annotation_scale")
        or data.get("annotationScale"),
        default=1.0,
    )
    return als, ols

_SVG_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "svg_cache_size", 4096, env_names=("SVG_CACHE_SIZE",), minimum=1)))

# Small LRU cache for molfile generation (full peptide 2D coordinates)
_MOL_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "mol_cache_size", 128, env_names=("MOL_CACHE_SIZE",), minimum=1)))

# Cross-request LRU cache for peptide annotation (raw data only)
_ANN_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "annotation_cache_size", 512, env_names=("ANN_CACHE_SIZE",), minimum=1)))

# --- Structure ID lookup (smiles.cgi) ---
# This replaces the legacy local ACAS CSV matching pipeline.
SMILES_CGI_URL = _cfg_str(
    "structure_id",
    "smiles_cgi_url",
    "http://informatics.calibr.local/cgi-bin/smiles.cgi",
    env_names=("SMILES_CGI_URL",),
)
_SMILES_CGI_BATCH_SIZE = max(1, _cfg_int("structure_id", "smiles_cgi_batch_size", 50, env_names=("SMILES_CGI_BATCH_SIZE",), minimum=1))  # max unique SMILES per remote call
_SMILES_CGI_MAX_CONC = max(1, _cfg_int("structure_id", "smiles_cgi_max_conc", 1, env_names=("SMILES_CGI_MAX_CONC",), minimum=1))  # max concurrent remote calls

# --- PubChem fallback lookup ---
_PUBCHEM_LOOKUP_MAX_CANDIDATES = max(1, min(10, _cfg_int("pubchem", "max_candidates", 3, env_names=("PUBCHEM_LOOKUP_MAX_CANDIDATES",), minimum=1)))
_PUBCHEM_LOOKUP_MAX_RPS = max(0.2, _cfg_float("pubchem", "max_rps", 5.0, env_names=("PUBCHEM_LOOKUP_MAX_RPS",), minimum=0.2))
_PUBCHEM_LOOKUP_MAX_PER_MIN = max(10, _cfg_int("pubchem", "max_per_min", 300, env_names=("PUBCHEM_LOOKUP_MAX_PER_MIN",), minimum=10))
_PUBCHEM_LOOKUP_TIMEOUT_S = max(1.0, _cfg_float("pubchem", "timeout_s", 8.0, env_names=("PUBCHEM_LOOKUP_TIMEOUT_S",), minimum=1.0))
_PUBCHEM_LOOKUP_MAX_RETRIES = max(0, _cfg_int("pubchem", "max_retries", 2, env_names=("PUBCHEM_LOOKUP_MAX_RETRIES",), minimum=0))
_PUBCHEM_LOOKUP_EMAIL = _cfg_str("pubchem", "tool_email", "", env_names=("PUBCHEM_TOOL_EMAIL",), allow_empty=True).strip()

# --- Well registration data (Synaptic Postgres via get_well_data.py) ---
#
# Used by the frontend "Add Molecules Data" pane (Identifiers + Registration Info).
# Rows are fetched by Structure ID from the internal Synaptic Postgres database
# (calibr.batch + metadata joins).
#
# Some `id:*` identifiers are UI mirrors and must NOT be fetched from lots:
# - id:smiles         (available on the row as the canonical SMILES string)
# - id:structure_id   (mirrors the built-in Structure ID resolved via the smiles.cgi pipeline)
#
# DB access is enforced by the server-side session (/auth/login). The browser never sees DB credentials.
_WELL_DB_CONNECT_TIMEOUT_S = max(1, _cfg_int("well_db", "connect_timeout_s", 10, env_names=("WELL_DB_CONNECT_TIMEOUT_S",), minimum=1))
_WELL_DB_STATEMENT_TIMEOUT_S = _cfg_int("well_db", "statement_timeout_s", 60, env_names=("WELL_DB_STATEMENT_TIMEOUT_S",), minimum=0)  # 0 disables
_WELL_DB_BATCH_SIZE = max(1, _cfg_int("well_db", "batch_size", 200, env_names=("WELL_DB_BATCH_SIZE",), minimum=1))
_WELL_DB_MAX_CONC = max(1, _cfg_int("well_db", "max_conc", 2, env_names=("WELL_DB_MAX_CONC",), minimum=1))
_WELL_DB_SEM = threading.Semaphore(_WELL_DB_MAX_CONC)

_WELL_DATA_CACHE = _LRU(capacity=max(1, _cfg_int("well_db", "cache_size", 2048, env_names=("WELL_DB_CACHE_SIZE",), minimum=1)))  # structure_id -> list[dict]
# Cache RDKit-derived helper fields by SMILES (optional but helps match legacy outputs).
_WELL_DATA_RDK_CACHE = _LRU(capacity=max(1, _cfg_int("well_db", "rdk_cache_size", 4096, env_names=("WELL_DB_RDK_CACHE_SIZE",), minimum=1)))  # smiles -> {exactmass, logp, kekule}
_WELL_DATA_CATALOG = {
    "identifiers": [
        {
            "key": "id:smiles",
            "label": "SMILES",
            "tip": "The Simplified Molecular Input Line Entry System (SMILES) is a specification in the form of a line notation for describing the structure of chemical species using short ASCII strings.",
            "source": "UI (row input)",
            "column": "row.smiles",
        },
        {
            "key": "id:calibr_id",
            "label": "Calibr ID",
            "tip": "A batch/lot number for a compound registered with Calibr ACAS system.",
            "source": "Synaptic DB",
            "column": "calibr_id",
        },
        {
            "key": "id:structure_id",
            "label": "Structure ID",
            "tip": 'A unique compound ID specific for a chemical structure; same chemical structure registered as "achiral/racemic/scalemic" will have a different Structure ID. Mirrors the built-in Structure ID resolved from SMILES via smiles.cgi (ACAS match), not from lot records.',
            "source": "smiles.cgi (ACAS match)",
            "column": "mirrors built-in Structure ID",
        },
        {
            "key": "id:stereo",
            "label": "Stereo Category",
            "tip": "Stereo category of the compounds: achiral / racemic / scalemic.",
            "source": "Synaptic DB",
            "column": "stereo",
        },
    ],
    "registration": [
        {
            "key": "reg:chemist",
            "label": "Registered By",
            "tip": "Scientists who registered the compound.",
            "source": "Synaptic DB",
            "column": "chemist",
        },
        {
            "key": "reg:reg_date",
            "label": "Registered On",
            "tip": "All dates when lots were registered with Calibr ACAS system (derived).",
            "source": "Synaptic DB",
            "column": "reg_date",
        },
        {
            "key": "reg:vendor",
            "label": "Supplier",
            "tip": "Organization who provided the compound (vendor).",
            "source": "Synaptic DB",
            "column": "vendor",
        },
        {
            "key": "reg:supplier_id",
            "label": "Supplier ID",
            "tip": "The ID used by the providing organization (supplier_id).",
            "source": "Synaptic DB",
            "column": "supplier_id",
        },
        {
            "key": "reg:notebook_page",
            "label": "Notebook Page",
            "tip": "Synthetic notebook reference (notebook_page).",
            "source": "Synaptic DB",
            "column": "notebook_page",
        },
        {
            "key": "reg:salt",
            "label": "Salt Info",
            "tip": "The nature of the salt, if present (salt).",
            "source": "Synaptic DB",
            "column": "salt",
        },
        {
            "key": "reg:correction_factor",
            "label": "Correction Factor",
            "tip": "Compound/salt correction factor used for in vivo calculations (derived).",
            "source": "Synaptic DB",
            "column": "correction_factor",
        },
        {
            "key": "reg:project",
            "label": "Project",
            "tip": "Project name under which the compound was registered (project).",
            "source": "Synaptic DB",
            "column": "project",
        },
        {
            "key": "reg:project_id",
            "label": "Project ID",
            "tip": "Project ID (numeric; different from the project name).",
            "source": "Synaptic DB",
            "column": "project_id",
        },
        {
            "key": "reg:distribution_code",
            "label": "Project Distribution Code",
            "tip": "Project budget/distribution code (derived).",
            "source": "Synaptic DB",
            "column": "distribution_code",
        },
        {
            "key": "reg:lot_comments",
            "label": "Lot Comment",
            "tip": "Specific lot comments in ACAS (lot_comments).",
            "source": "Synaptic DB",
            "column": "lot_comments",
        },
        {
            "key": "reg:parent_comments",
            "label": "Parent Comment",
            "tip": "The original parent compound comment in ACAS (parent_comments).",
            "source": "Synaptic DB",
            "column": "parent_comments",
        },
        {
            "key": "reg:structure_comment",
            "label": "Structure Comment",
            "tip": "General structure comments in Calibr ACAS system (structure_comment).",
            "source": "Synaptic DB",
            "column": "structure_comment",
        },
        {
            "key": "reg:cmg_inventory_solid",
            "label": "CMG inventory (solid stock)",
            "tip": "Current solid stock (mg) per Calibr vial location (available vials only).",
            "source": "calibr_location.cgi",
            "column": "current_weight_mg (barcode)",
        },
        {
            "key": "reg:cmg_inventory_liquid",
            "label": "CMG inventory (liquid stock)",
            "tip": "Current liquid stock volume (μL) per Calibr vial location (available vials only).",
            "source": "calibr_location.cgi",
            "column": "volume_ul (barcode)",
        },
        {
            "key": "reg:cas_scifinder_info",
            "label": "CAS SciFinder Info",
            "tip": "On-demand CAS SciFinder-n lookup by SMILES (cell shows a Request button; returns exact-match link or top similar analog links).",
            "source": "CAS Integration API",
            "column": "similarity_score + scifinder_link",
        },
    ],
    # Kept for backwards compatibility with older clients (historically used XLSX mtime).
    "mtime": 0.0,
}

def _load_well_data_catalog() -> dict:
    """
    Return the embedded well-data catalog.

    The file get_well_data_map.xlsx is treated as guidance only and is not read at runtime.
    """
    try:
        return {
            "identifiers": [dict(x) for x in (_WELL_DATA_CATALOG.get("identifiers") or [])],
            "registration": [dict(x) for x in (_WELL_DATA_CATALOG.get("registration") or [])],
            "mtime": float(_WELL_DATA_CATALOG.get("mtime") or 0.0),
        }
    except Exception:
        # Ultra-defensive fallback: never crash the server on catalog access.
        return {"identifiers": [], "registration": [], "mtime": 0.0}


# --- CMG inventory (calibr_location.cgi) ---
#
# This powers the "CMG inventory (solid stock)" and "CMG inventory (liquid stock)"
# Registration Info items in the UI.
#
# The query is Structure ID-based (textarea accepts multiple IDs). Access requires
# a valid Calibr login.cgi session; credentials are stored server-side in the
# /auth/login session (browser never sees them).
_INV_CACHE_TTL_S = float(os.environ.get("INVENTORY_CACHE_TTL_S", "300") or "300")  # 5 min
_INV_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "inventory_cache_size", 25000, env_names=("INVENTORY_CACHE_SIZE",), minimum=1)))  # structure_id -> (ts, rows)
_INV_BATCH_SIZE = max(1, _cfg_int("caches", "inventory_batch_size", 50, env_names=("INVENTORY_BATCH_SIZE",), minimum=1))  # IDs per calibr_location.cgi POST
_INV_MAX_CONC = max(1, _cfg_int("caches", "inventory_max_conc", 2, env_names=("INVENTORY_MAX_CONC",), minimum=1))  # concurrent remote calls across all requests
_INV_SEM = threading.Semaphore(_INV_MAX_CONC)
_INV_CONNECT_TIMEOUT_S = float(os.environ.get("INVENTORY_CONNECT_TIMEOUT_S", "5.0") or "5.0")
_INV_TIMEOUT_S = float(os.environ.get("INVENTORY_TIMEOUT_S", "120.0") or "120.0")
_INV_URL = str(os.environ.get("CALIBR_LOCATION_URL", "") or "").strip() or "http://informatics.calibr.local/cgi-bin/calibr_location.cgi"


def _inventory_cache_get(structure_id: str) -> Optional[list[dict]]:
    sid = (structure_id or "").strip()
    if not sid:
        return None
    hit = _INV_CACHE.get(sid)
    if hit is None:
        return None
    try:
        ts, rows = hit
    except Exception:
        return None
    try:
        ttl = float(_INV_CACHE_TTL_S)
    except Exception:
        ttl = 0.0
    if ttl > 0:
        try:
            if (time.time() - float(ts or 0.0)) > ttl:
                return None
        except Exception:
            return None
    return rows if isinstance(rows, list) else []


def _inventory_cache_put(structure_id: str, rows: list[dict]) -> None:
    sid = (structure_id or "").strip()
    if not sid:
        return
    try:
        _INV_CACHE.put(sid, (time.time(), list(rows or [])))
    except Exception:
        pass


def _inventory_fetch_rows(
    structure_ids: list[str],
    *,
    user: str = "",
    password: str = "",
    session_key: str = "",
) -> dict[str, list[dict]]:
    """
    Fetch inventory rows from calibr_location.cgi by Structure ID.

    Returns:
      { structure_id: [ {calibr_id, structure_id, barcode, current_weight_mg, volume_ul, ...}, ... ], ... }
    """
    ordered: list[str] = []
    seen: set[str] = set()
    for raw in (structure_ids or []):
        sid = str(raw or "").strip()
        if not sid:
            continue
        if len(sid) > 256:
            continue
        if sid in seen:
            continue
        seen.add(sid)
        ordered.append(sid)

    out: dict[str, list[dict]] = {sid: [] for sid in ordered}
    if not ordered:
        return out

    # 1) Cache hits
    to_fetch: list[str] = []
    for sid in ordered:
        hit = _inventory_cache_get(sid)
        if hit is not None:
            out[sid] = hit
        else:
            to_fetch.append(sid)

    if not to_fetch:
        return out

    # 2) Remote fetch in bounded batches (polite to the CGI).
    try:
        import calibr_location_lookup as clo  # local module (requests-based)
    except Exception as e:
        raise RuntimeError(f"calibr_location_lookup.py unavailable: {type(e).__name__}: {e}") from e

    def _chunks(seq: list[str], n: int):
        for i in range(0, len(seq), max(1, int(n))):
            yield seq[i : i + max(1, int(n))]

    for chunk in _chunks(to_fetch, int(_INV_BATCH_SIZE)):
        # Global semaphore: protects calibr_location.cgi across all UI requests.
        with _INV_SEM:
            rows_by = clo.fetch_locations_by_structure_ids(
                chunk,
                username=str(user or ""),
                password=str(password or ""),
                session_key=str(session_key or ""),
                base_url=str(_INV_URL),
                timeout_s=float(_INV_TIMEOUT_S),
                connect_timeout_s=float(_INV_CONNECT_TIMEOUT_S),
            )
        # Fill both output and cache (including empty results).
        for sid in chunk:
            rows = rows_by.get(sid) or []
            out[sid] = rows
            _inventory_cache_put(sid, rows)

    return out


# --- Assay data (ACAS DB via get_acas_data.py) ---
#
# The UI reads a local cache file with all known protocol/assay pairs:
#   protocols_assays_cache.txt
#
# This file is generated externally via:
#   python get_acas_data.py --list_protocols_assays
#
# Keeping the cache file in the project root makes the ASSAYS pane populate instantly.
_ASSAYS_CATALOG_FILE_NAME = "protocols_assays_cache.txt"
_ASSAYS_CATALOG_LOCK = threading.Lock()
_ASSAYS_CATALOG_CACHE: Optional[dict] = None  # { path:str, mtime:float, items:list[dict] }

# Background refresh for protocols_assays_cache.txt (runs out-of-band so the UI stays responsive).
_ASSAYS_REFRESH_LOCK = threading.Lock()
_ASSAYS_REFRESH_THREAD: Optional[threading.Thread] = None
_ASSAYS_REFRESH_STATE: dict = {
    "running": False,
    "started_ms": 0.0,
    "last_update_ms": 0.0,
    "last_message": "",
    "done_ms": 0.0,
    "success": False,
    "error": "",
    "exit_code": None,
    "pid": None,
}


def _assays_refresh_state_copy() -> dict:
    with _ASSAYS_REFRESH_LOCK:
        return dict(_ASSAYS_REFRESH_STATE)


def _assays_refresh_update(**patch) -> None:
    with _ASSAYS_REFRESH_LOCK:
        _ASSAYS_REFRESH_STATE.update(patch)


def _assays_refresh_worker(log_owner: str = "system", acas_user: str = "", acas_password: str = "") -> None:
    """
    Rebuild `protocols_assays_cache.txt` in a background subprocess.

    Uses `get_acas_data.py --list_protocols_assays --refresh_protocols_assays`, which writes
    via a temp file + atomic replace so the UI can keep using the old catalog until ready.
    """
    tok = set_log_owner(log_owner)
    try:
        acas_user = str(acas_user or "").strip()
        acas_password = str(acas_password or "")
        # In source runs, write refreshed cache into assets/. In PyInstaller runs,
        # keep writing next to the EXE (self-contained app folder).
        here = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else _ASSETS_DIR.resolve()
        script = _first_existing_file(
            _BACKEND_DATA_DIR / "get_acas_data.py",
            _PROJECT_ROOT / "get_acas_data.py",
            Path(__file__).resolve().parent / "get_acas_data.py",
        )
        now_ms = time.time() * 1000.0
        _assays_refresh_update(last_update_ms=now_ms, last_message="Starting…", error="", success=False, done_ms=0.0, exit_code=None, pid=None)
        if not acas_user or not acas_password:
            fail_msg = "Missing ACAS credentials in session. Please log in again and retry."
            done_ms = time.time() * 1000.0
            _assays_refresh_update(
                running=False,
                done_ms=done_ms,
                success=False,
                error=fail_msg,
                exit_code=None,
                last_update_ms=done_ms,
                last_message=fail_msg,
            )
            return

        if not getattr(sys, "frozen", False):
            if not script.exists():
                _assays_refresh_update(running=False, done_ms=time.time() * 1000.0, success=False, error=f"Missing script: {script}")
                return

        cmd = (
            [sys.executable, "--mode", "get_acas_data", "--list_protocols_assays", "--refresh_protocols_assays"]
            if getattr(sys, "frozen", False)
            else [sys.executable, str(script), "--list_protocols_assays", "--refresh_protocols_assays"]
        )

        # Force UTF-8 stdio for the refresh subprocess so protocol names containing e.g. "μ" cannot
        # crash the helper (stdout may be redirected to DEVNULL, but encoding still applies).
        env = os.environ.copy()
        env.setdefault("PYTHONUTF8", "1")
        env.setdefault("PYTHONIOENCODING", "utf-8")
        # Provide authenticated ACAS credentials non-interactively.
        env["MOLDES_ACAS_USERNAME"] = acas_user
        env["MOLDES_ACAS_PASSWORD"] = acas_password
        acas_password = ""

        # Persist refresh helper output to owner-scoped logs.
        refresh_log = None
        try:
            refresh_owner = get_log_owner("system")
            refresh_log_path = log_file_for_owner(_USER_DATA_BASE, "assays_refresh", refresh_owner)
            refresh_log = open(refresh_log_path, "a", encoding="utf-8", errors="replace")
            try:
                refresh_log.write("\n")
                refresh_log.write(time.strftime("%Y-%m-%d %H:%M:%S") + " START " + " ".join(cmd) + "\n")
            except Exception:
                pass
        except Exception:
            refresh_log = None
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(here),
                env=env,
                stdin=subprocess.DEVNULL,  # hard-disable hidden credential prompts (avoids indefinite "Starting..." hangs)
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
        except Exception as e:
            try:
                if refresh_log is not None:
                    refresh_log.write(f"Failed to start refresh: {type(e).__name__}: {e}\n")
            except Exception:
                pass
            try:
                if refresh_log is not None:
                    refresh_log.close()
            except Exception:
                pass
            _assays_refresh_update(running=False, done_ms=time.time() * 1000.0, success=False, error=f"Failed to start refresh: {type(e).__name__}: {e}")
            return

        try:
            _assays_refresh_update(pid=int(proc.pid or 0))
        except Exception:
            pass

        last_err_line = ""
        try:
            if proc.stderr is not None:
                for line in proc.stderr:
                    msg = (line or "").strip()
                    if not msg:
                        continue
                    last_err_line = msg
                    try:
                        if refresh_log is not None:
                            refresh_log.write(msg + "\n")
                    except Exception:
                        pass
                    _assays_refresh_update(last_update_ms=time.time() * 1000.0, last_message=msg)
        except Exception:
            pass

        try:
            rc = int(proc.wait() or 0)
        except Exception:
            rc = -1
        try:
            if refresh_log is not None:
                refresh_log.write(time.strftime("%Y-%m-%d %H:%M:%S") + f" DONE exit_code={rc}\n")
        except Exception:
            pass
        try:
            if refresh_log is not None:
                refresh_log.close()
        except Exception:
            pass

        done_ms = time.time() * 1000.0
        if rc == 0:
            # Invalidate the in-process catalog cache so the next /assays/catalog GET reloads immediately.
            try:
                global _ASSAYS_CATALOG_CACHE
                with _ASSAYS_CATALOG_LOCK:
                    _ASSAYS_CATALOG_CACHE = None
            except Exception:
                pass
            _assays_refresh_update(
                running=False,
                done_ms=done_ms,
                success=True,
                error="",
                exit_code=rc,
                last_update_ms=done_ms,
                last_message="Done",
            )
            return

        _assays_refresh_update(
            running=False,
            done_ms=done_ms,
            success=False,
            exit_code=rc,
            error=f"Refresh exited with code {rc}" + (f": {last_err_line}" if last_err_line else ""),
            last_update_ms=done_ms,
        )
    finally:
        reset_log_owner(tok)


def _assays_refresh_start(*, acas_user: str = "", acas_password: str = "") -> tuple[bool, str]:
    """Start a background refresh; returns (started, error_message)."""
    acas_user = str(acas_user or "").strip()
    acas_password = str(acas_password or "")
    if not acas_user or not acas_password:
        return False, "Missing ACAS credentials in session. Please log in again."

    global _ASSAYS_REFRESH_THREAD
    with _ASSAYS_REFRESH_LOCK:
        if bool(_ASSAYS_REFRESH_STATE.get("running")):
            return False, "Refresh already in progress"
        now_ms = time.time() * 1000.0
        _ASSAYS_REFRESH_STATE.update(
            {
                "running": True,
                "started_ms": now_ms,
                "last_update_ms": now_ms,
                "last_message": "Queued",
                "done_ms": 0.0,
                "success": False,
                "error": "",
                "exit_code": None,
                "pid": None,
            }
        )

    try:
        owner_for_refresh = get_log_owner("system")
        t = threading.Thread(
            target=_assays_refresh_worker,
            args=(owner_for_refresh, acas_user, acas_password),
            name="assays-refresh",
            daemon=True,
        )
        _ASSAYS_REFRESH_THREAD = t
        t.start()
        return True, ""
    except Exception as e:
        _assays_refresh_update(running=False, done_ms=time.time() * 1000.0, success=False, error=f"Failed to start thread: {type(e).__name__}: {e}")
        return False, f"Failed to start thread: {type(e).__name__}: {e}"

# Cache assay query results by (protocol, assay, structure_id).
_ACAS_ASSAY_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "acas_assay_cache_size", 2048, env_names=("ACAS_ASSAY_CACHE_SIZE",), minimum=1)))  # (proto,assay,structure_id) -> {calibr_ids, results}

# Cache distinct available protocol/assay(/units) tuples by structure_id.
_ACAS_ASSAY_AVAIL_CACHE = _LRU(capacity=max(1, _cfg_int("caches", "acas_assay_available_cache_size", 4096, env_names=("ACAS_ASSAY_AVAIL_CACHE_SIZE",), minimum=1)))  # structure_id -> list[{protocol,assay,units?}]


def _assays_catalog_path() -> Path:
    """
    Locate protocols_assays_cache.txt for both source and packaged runs.

    Preference order:
      - Source run: script folder, then CWD
      - Frozen run: EXE folder (writable override), then CWD, then bundled assets
    """
    here = _PROJECT_ROOT
    candidates: list[Path] = []
    frozen = False
    try:
        frozen = bool(getattr(sys, "frozen", False))
    except Exception:
        frozen = False

    # Frozen app: prefer a writable override next to the EXE (where refresh writes).
    if frozen:
        try:
            candidates.append((Path(sys.executable).resolve().parent / _ASSAYS_CATALOG_FILE_NAME).resolve())
        except Exception:
            pass

    # Source run: prefer assets/ first.
    if not frozen:
        try:
            candidates.append((_ASSETS_DIR / _ASSAYS_CATALOG_FILE_NAME).resolve())
        except Exception:
            pass
        try:
            candidates.append((here / _ASSAYS_CATALOG_FILE_NAME).resolve())
        except Exception:
            pass

    # Then allow CWD override (useful for tests / alternative launchers).
    try:
        candidates.append((Path(os.getcwd()).resolve() / _ASSAYS_CATALOG_FILE_NAME).resolve())
    except Exception:
        pass

    # Finally, fall back to bundled assets / legacy locations.
    try:
        candidates.append((_BUNDLE_ROOT / "assets" / _ASSAYS_CATALOG_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((_BUNDLE_ROOT / _ASSAYS_CATALOG_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((_ASSET_ROOT / _ASSAYS_CATALOG_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((Path(__file__).resolve().parent / _ASSAYS_CATALOG_FILE_NAME).resolve())
    except Exception:
        pass

    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p
        except Exception:
            continue
    return candidates[0] if candidates else (here / _ASSAYS_CATALOG_FILE_NAME)


def _load_assays_catalog() -> dict:
    """
    Parse protocols_assays_cache.txt into a JSON-ready list.

    Returns: { path, mtime, items:[{protocol, assay, units, label}...] }
    """
    global _ASSAYS_CATALOG_CACHE
    path = _assays_catalog_path()
    try:
        mtime = float(path.stat().st_mtime)
    except Exception:
        mtime = 0.0

    with _ASSAYS_CATALOG_LOCK:
        try:
            if _ASSAYS_CATALOG_CACHE and float(_ASSAYS_CATALOG_CACHE.get("mtime") or 0.0) == mtime:
                return dict(_ASSAYS_CATALOG_CACHE)
        except Exception:
            pass

        items: list[dict] = []
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            reader = csv.reader(handle, delimiter=";", quotechar='"', doublequote=True)
            for row in reader:
                if not row or len(row) < 2:
                    continue
                protocol = str(row[0] or "").strip()
                assay = str(row[1] or "").strip()
                units = ""
                if len(row) >= 3:
                    units = str(row[2] or "").strip()
                if not protocol or not assay:
                    continue
                label = f"{protocol} ({assay})" + (f", {units}" if units else "")
                items.append(
                    {"protocol": protocol, "assay": assay, "units": units, "label": label}
                )

        cat = {"path": str(path), "mtime": mtime, "items": items}
        _ASSAYS_CATALOG_CACHE = dict(cat)
        return cat


# --- Search Compounds cache + query (compounds_database_search.py) ---
_SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME = "search_compounds_database_filters_cache.txt"
_SEARCH_COMPOUNDS_CATALOG_LOCK = threading.Lock()
_SEARCH_COMPOUNDS_CATALOG_CACHE: Optional[dict] = None  # { path:str, mtime:float, ...payload }

_SEARCH_COMPOUNDS_REFRESH_LOCK = threading.Lock()
_SEARCH_COMPOUNDS_REFRESH_THREAD: Optional[threading.Thread] = None
_SEARCH_COMPOUNDS_REFRESH_STATE: dict = {
    "running": False,
    "started_ms": 0.0,
    "last_update_ms": 0.0,
    "last_message": "",
    "done_ms": 0.0,
    "success": False,
    "error": "",
}

_SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S = max(
    1,
    _cfg_int(
        "search_compounds",
        "connect_timeout_s",
        10,
        env_names=("SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S",),
        minimum=1,
    ),
)
_SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S = _cfg_int(
    "search_compounds",
    "statement_timeout_s",
    120,
    env_names=("SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S",),
    minimum=0,
)
_SEARCH_COMPOUNDS_QUERY_MAX_BODY_BYTES = max(
    16_384,
    _cfg_int(
        "search_compounds",
        "query_max_body_bytes",
        1_048_576,
        env_names=("SEARCH_COMPOUNDS_QUERY_MAX_BODY_BYTES",),
        minimum=16_384,
    ),
)
_SEARCH_COMPOUNDS_QUERY_MAX_LIMIT = max(
    1,
    _cfg_int(
        "search_compounds",
        "query_max_limit",
        200_000,
        env_names=("SEARCH_COMPOUNDS_QUERY_MAX_LIMIT",),
        minimum=1,
    ),
)

_SEARCH_COMPOUNDS_MOD_LOCK = threading.Lock()
_SEARCH_COMPOUNDS_MOD = None


def _search_compounds_filters_refresh_state_copy() -> dict:
    with _SEARCH_COMPOUNDS_REFRESH_LOCK:
        return dict(_SEARCH_COMPOUNDS_REFRESH_STATE)


def _search_compounds_filters_refresh_update(**patch) -> None:
    with _SEARCH_COMPOUNDS_REFRESH_LOCK:
        _SEARCH_COMPOUNDS_REFRESH_STATE.update(patch)


def _load_search_compounds_module():
    global _SEARCH_COMPOUNDS_MOD
    with _SEARCH_COMPOUNDS_MOD_LOCK:
        if _SEARCH_COMPOUNDS_MOD is not None:
            return _SEARCH_COMPOUNDS_MOD
        try:
            _SEARCH_COMPOUNDS_MOD = importlib.import_module("compounds_database_search")
        except Exception as e:
            raise RuntimeError(f"compounds_database_search.py unavailable: {type(e).__name__}: {e}") from e
        return _SEARCH_COMPOUNDS_MOD


def _search_compounds_filters_cache_path() -> Path:
    """
    Locate search_compounds_database_filters_cache.txt for source and packaged runs.
    """
    here = _PROJECT_ROOT
    candidates: list[Path] = []
    frozen = False
    try:
        frozen = bool(getattr(sys, "frozen", False))
    except Exception:
        frozen = False

    if frozen:
        try:
            candidates.append((Path(sys.executable).resolve().parent / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
        except Exception:
            pass

    if not frozen:
        try:
            candidates.append((_ASSETS_DIR / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
        except Exception:
            pass
        try:
            candidates.append((here / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
        except Exception:
            pass

    try:
        candidates.append((Path(os.getcwd()).resolve() / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
    except Exception:
        pass

    try:
        candidates.append((_BUNDLE_ROOT / "assets" / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((_BUNDLE_ROOT / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((_ASSET_ROOT / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
    except Exception:
        pass
    try:
        candidates.append((Path(__file__).resolve().parent / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME).resolve())
    except Exception:
        pass

    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p
        except Exception:
            continue
    return candidates[0] if candidates else (here / _SEARCH_COMPOUNDS_FILTERS_CACHE_FILE_NAME)


def _load_search_compounds_filters_catalog() -> dict:
    """
    Parse search_compounds_database_filters_cache.txt into a JSON-ready payload.
    """
    global _SEARCH_COMPOUNDS_CATALOG_CACHE
    path = _search_compounds_filters_cache_path()
    try:
        mtime = float(path.stat().st_mtime)
    except Exception:
        mtime = 0.0
    assays_path = _assays_catalog_path()
    try:
        assays_mtime = float(assays_path.stat().st_mtime)
    except Exception:
        assays_mtime = 0.0

    with _SEARCH_COMPOUNDS_CATALOG_LOCK:
        try:
            if (
                _SEARCH_COMPOUNDS_CATALOG_CACHE
                and str(_SEARCH_COMPOUNDS_CATALOG_CACHE.get("path") or "") == str(path)
                and float(_SEARCH_COMPOUNDS_CATALOG_CACHE.get("mtime") or 0.0) == mtime
                and str(_SEARCH_COMPOUNDS_CATALOG_CACHE.get("assays_path") or "") == str(assays_path)
                and float(_SEARCH_COMPOUNDS_CATALOG_CACHE.get("assays_mtime") or 0.0) == assays_mtime
            ):
                return dict(_SEARCH_COMPOUNDS_CATALOG_CACHE)
        except Exception:
            pass

        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(raw, dict):
            raise ValueError("Cache payload must be a JSON object")

        filters = raw.get("filters")
        if not isinstance(filters, dict):
            filters = {}

        # Normalize fields expected by the frontend.
        text_keys = (
            "stereo_category",
            "registered_by",
            "supplier",
            "project",
            "project_id",
            "project_distribution_code",
        )
        norm_filters = {}
        for key in text_keys:
            vv = filters.get(key)
            if not isinstance(vv, list):
                vv = []
            norm_filters[key] = [str(x or "").strip() for x in vv if str(x or "").strip()]

        assay_source = _ASSAYS_CATALOG_FILE_NAME
        assay_error = ""
        norm_assays = []
        try:
            assays_cat = _load_assays_catalog()
            assays_items = assays_cat.get("items") if isinstance(assays_cat, dict) else []
            seen_assays = set()
            if isinstance(assays_items, list):
                for rec in assays_items:
                    if not isinstance(rec, dict):
                        continue
                    protocol = str(rec.get("protocol") or "").strip()
                    assay = str(rec.get("assay") or "").strip()
                    units = str(rec.get("units") or "").strip()
                    label = str(rec.get("label") or "").strip()
                    if not protocol or not assay:
                        continue
                    if not label:
                        label = f"{protocol} ({assay})" + (f", {units}" if units else "")
                    sig = (protocol, assay, units, label)
                    if sig in seen_assays:
                        continue
                    seen_assays.add(sig)
                    norm_assays.append(
                        {
                            "protocol": protocol,
                            "assay": assay,
                            "units": units,
                            "label": label,
                        }
                    )
        except Exception as e:
            assay_error = f"{type(e).__name__}: {e}"
        norm_filters["assays"] = norm_assays

        counts = raw.get("counts")
        if not isinstance(counts, dict):
            counts = {}
        norm_counts = {
            "stereo_category": int(len(norm_filters["stereo_category"])),
            "registered_by": int(len(norm_filters["registered_by"])),
            "supplier": int(len(norm_filters["supplier"])),
            "project": int(len(norm_filters["project"])),
            "project_id": int(len(norm_filters["project_id"])),
            "project_distribution_code": int(len(norm_filters["project_distribution_code"])),
            "assays": int(len(norm_filters["assays"])),
        }
        for k, v in counts.items():
            if k in norm_counts:
                continue
            try:
                norm_counts[str(k)] = int(v)
            except Exception:
                pass

        cat = {
            "path": str(path),
            "mtime": mtime,
            "assays_path": str(assays_path),
            "assays_mtime": assays_mtime,
            "generated_at_utc": str(raw.get("generated_at_utc") or ""),
            "cache_version": int(raw.get("cache_version") or 1),
            "assay_source": str(assay_source or ""),
            "assay_error": str(assay_error or ""),
            "filters": norm_filters,
            "counts": norm_counts,
        }
        _SEARCH_COMPOUNDS_CATALOG_CACHE = dict(cat)
        return cat


def _search_compounds_filters_refresh_worker(log_owner: str = "system") -> None:
    """
    Rebuild search_compounds_database_filters_cache.txt in a background thread.
    """
    tok = set_log_owner(log_owner)
    try:
        _search_compounds_filters_refresh_update(
            last_update_ms=time.time() * 1000.0,
            last_message="Starting…",
            done_ms=0.0,
            success=False,
            error="",
        )
        mod = _load_search_compounds_module()
        cache_path = _search_compounds_filters_cache_path()
        payload = mod.build_compounds_filters_cache(
            connect_timeout_s=int(_SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S),
            statement_timeout_s=int(_SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S),
            cache_path=cache_path,
            refresh_assays_from_db=False,
            include_assays_in_cache=False,
        )
        try:
            with _SEARCH_COMPOUNDS_CATALOG_LOCK:
                global _SEARCH_COMPOUNDS_CATALOG_CACHE
                _SEARCH_COMPOUNDS_CATALOG_CACHE = None
        except Exception:
            pass
        done_ms = time.time() * 1000.0
        try:
            c = payload.get("counts") if isinstance(payload, dict) else {}
            txt_total = 0
            if isinstance(c, dict):
                txt_total = int(sum(int(c.get(k) or 0) for k in (
                    "stereo_category",
                    "registered_by",
                    "supplier",
                    "project",
                    "project_id",
                    "project_distribution_code",
                )))
            msg = f"Done ({txt_total} text values)"
        except Exception:
            msg = "Done"
        _search_compounds_filters_refresh_update(
            running=False,
            done_ms=done_ms,
            success=True,
            error="",
            last_update_ms=done_ms,
            last_message=msg,
        )
    except Exception as e:
        done_ms = time.time() * 1000.0
        _search_compounds_filters_refresh_update(
            running=False,
            done_ms=done_ms,
            success=False,
            error=f"{type(e).__name__}: {e}",
            last_update_ms=done_ms,
            last_message="Failed",
        )
    finally:
        reset_log_owner(tok)


def _search_compounds_filters_refresh_start() -> tuple[bool, str]:
    """Start background refresh; returns (started, error_message)."""
    global _SEARCH_COMPOUNDS_REFRESH_THREAD
    with _SEARCH_COMPOUNDS_REFRESH_LOCK:
        if bool(_SEARCH_COMPOUNDS_REFRESH_STATE.get("running")):
            return False, "Refresh already in progress"
        now_ms = time.time() * 1000.0
        _SEARCH_COMPOUNDS_REFRESH_STATE.update(
            {
                "running": True,
                "started_ms": now_ms,
                "last_update_ms": now_ms,
                "last_message": "Queued",
                "done_ms": 0.0,
                "success": False,
                "error": "",
            }
        )

    try:
        owner_for_refresh = get_log_owner("system")
        t = threading.Thread(
            target=_search_compounds_filters_refresh_worker,
            args=(owner_for_refresh,),
            name="search-compounds-filters-refresh",
            daemon=True,
        )
        _SEARCH_COMPOUNDS_REFRESH_THREAD = t
        t.start()
        return True, ""
    except Exception as e:
        _search_compounds_filters_refresh_update(
            running=False,
            done_ms=time.time() * 1000.0,
            success=False,
            error=f"Failed to start thread: {type(e).__name__}: {e}",
            last_message="Failed",
        )
        return False, f"Failed to start thread: {type(e).__name__}: {e}"


def _search_compounds_run_query(payload: dict) -> dict:
    """
    Execute a compounds search query payload and return a normalized JSON-safe result.
    """
    mod = _load_search_compounds_module()
    data = payload if isinstance(payload, dict) else {}

    if not hasattr(mod, "_parse_spec_from_json"):
        raise RuntimeError("Search parser is unavailable")
    spec = mod._parse_spec_from_json(data)  # type: ignore[attr-defined]

    allow_empty = bool(data.get("allow_empty", False))
    limit = None
    raw_limit = data.get("limit")
    if raw_limit not in (None, "", 0, "0"):
        try:
            n = int(raw_limit)
            if n > 0:
                limit = min(n, int(_SEARCH_COMPOUNDS_QUERY_MAX_LIMIT))
        except Exception:
            limit = None

    result = mod.search_compounds(
        spec,
        connect_timeout_s=int(_SEARCH_COMPOUNDS_CONNECT_TIMEOUT_S),
        statement_timeout_s=int(_SEARCH_COMPOUNDS_STATEMENT_TIMEOUT_S),
        require_active_filters=(not allow_empty),
        limit=limit,
    )

    items_in = result.items if hasattr(result, "items") else []
    stats_in = result.stats if hasattr(result, "stats") else {}
    items_out = []
    seen = set()
    for rec in (items_in or []):
        if not isinstance(rec, dict):
            continue
        sid = str(rec.get("structure_id") or "").strip()
        smi = str(rec.get("smiles") or "").strip()
        if not sid:
            continue
        if sid in seen:
            continue
        seen.add(sid)
        items_out.append({"structure_id": sid, "smiles": smi})

    return {
        "items": items_out,
        "count": int(len(items_out)),
        "stats": (stats_in if isinstance(stats_in, dict) else {}),
    }


def _acas_assay_fetch_batch(
    structure_ids: list[str],
    *,
    protocol: Optional[str],
    assay: Optional[str],
    connect_timeout_s: float = 30.0,
    statement_timeout_s: Optional[float] = None,
) -> dict[str, dict]:
    """
    Fetch ACAS assay rows per structure_id with an internal cache.

    Returns dict: structure_id -> { calibr_ids:[...], results:[...]}
    """
    # Lazy import so the server can start even if psycopg2 isn't installed (assay feature optional).
    try:
        import get_acas_data as gad  # type: ignore
    except Exception as e:
        raise RuntimeError(f"get_acas_data.py unavailable: {type(e).__name__}: {e}") from e

    ordered: list[str] = []
    seen = set()
    for sid in (structure_ids or []):
        s = str(sid or "").strip()
        if not s:
            continue
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    out: dict[str, dict] = {sid: {"calibr_ids": [sid], "results": []} for sid in ordered}
    if not ordered:
        return out

    missing: list[str] = []
    for sid in ordered:
        ck = (str(protocol or ""), str(assay or ""), sid)
        hit = _ACAS_ASSAY_CACHE.get(ck)
        if hit is not None:
            out[sid] = hit
        else:
            missing.append(sid)

    if not missing:
        return out

    calibr_ids_by, rows_by = gad.fetch_acas_rows_db_batch(  # type: ignore[attr-defined]
        missing,
        protocol=protocol,
        assay=assay,
        timeout=float(connect_timeout_s),
        statement_timeout=statement_timeout_s,
    )
    for sid in missing:
        rec = {
            "calibr_ids": list(calibr_ids_by.get(sid) or [sid]),
            "results": list(rows_by.get(sid) or []),
        }
        out[sid] = rec
        _ACAS_ASSAY_CACHE.put((str(protocol or ""), str(assay or ""), sid), rec)

    return out


def _acas_assay_available_fetch_batch(
    structure_ids: list[str],
    *,
    connect_timeout_s: float = 30.0,
    statement_timeout_s: Optional[float] = None,
) -> dict[str, list[dict]]:
    """
    Fetch distinct (protocol, assay, units) tuples per structure_id with an internal cache.

    Returns dict: structure_id -> [{protocol:str, assay:str, units?:str}, ...]
    """
    # Lazy import so the server can start even if psycopg2 isn't installed (assay feature optional).
    try:
        import get_acas_data as gad  # type: ignore
    except Exception as e:
        raise RuntimeError(f"get_acas_data.py unavailable: {type(e).__name__}: {e}") from e

    ordered: list[str] = []
    seen = set()
    for sid in (structure_ids or []):
        s = str(sid or "").strip()
        if not s:
            continue
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    out: dict[str, list[dict]] = {sid: [] for sid in ordered}
    if not ordered:
        return out

    missing: list[str] = []
    for sid in ordered:
        hit = _ACAS_ASSAY_AVAIL_CACHE.get(sid)
        if hit is not None:
            out[sid] = hit
        else:
            missing.append(sid)

    if not missing:
        return out

    # Returns (calibr_ids_by_query, pairs_by_query). We use only pairs_by_query.
    _calibr_ids_by, pairs_by = gad.fetch_available_assays_db_batch(  # type: ignore[attr-defined]
        missing,
        timeout=float(connect_timeout_s),
        statement_timeout=statement_timeout_s,
    )
    for sid in missing:
        pairs = list(pairs_by.get(sid) or [])
        out[sid] = pairs
        _ACAS_ASSAY_AVAIL_CACHE.put(sid, pairs)

    return out


# Thread-local DB connections for well-data queries (one per server thread).
_WELL_DB_TLOCAL = threading.local()
_WELL_SALT_MASS_RE = re.compile(r"/\s*([0-9.]+)\s*$")
_WELL_CORR_BASE = 100.0 / 95.0  # legacy well.php convention: assume 95% purity baseline
_WELL_DB_RDKit_FIELDS = _cfg_bool("well_db", "use_rdkit_fields", False, env_names=("WELL_DB_RDKit_FIELDS",))


def _well_data_fetch_rows(structure_ids: list[str], *, user: str = "", password: str = "") -> dict[str, list[dict]]:
    """
    Fetch lot rows grouped by structure_id from the Synaptic Postgres database.

    The `user`/`password` arguments are intentionally ignored: DB access is enforced by
    the server-side session established via /auth/login. The browser never sees DB creds.
    """
    # Lazy import: psycopg2 is optional unless this feature is used.
    try:
        import get_well_data as gwd  # type: ignore
    except Exception as e:
        raise RuntimeError(f"get_well_data.py unavailable: {type(e).__name__}: {e}") from e

    # Only to preserve call signature compatibility with older callers.
    _ = (user, password)

    # Normalize and de-dup inputs while preserving order.
    ordered: list[str] = []
    seen = set()
    for sid in (structure_ids or []):
        s = str(sid or "").strip()
        if not s:
            continue
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    out: dict[str, list[dict]] = {sid: [] for sid in ordered}
    if not ordered:
        return out

    # Pull from cache first.
    cached_missing_reg_date: list[dict] = []
    to_fetch: list[str] = []
    for sid in ordered:
        hit = _WELL_DATA_CACHE.get(sid)
        if hit is not None:
            out[sid] = hit
            try:
                for row in hit:
                    if not isinstance(row, dict):
                        continue
                    if row.get("reg_date"):
                        continue
                    cid = str(row.get("calibr_id") or "").strip()
                    if cid:
                        cached_missing_reg_date.append(row)
            except Exception:
                pass
        else:
            to_fetch.append(sid)

    if not to_fetch and not cached_missing_reg_date:
        return out

    def _get_conn():
        conn = getattr(_WELL_DB_TLOCAL, "conn", None)
        try:
            if conn is not None and getattr(conn, "closed", 1) == 0:
                return conn
        except Exception:
            pass
        try:
            cfg = gwd.default_db_config()
            conn = gwd.connect_db(
                cfg,
                connect_timeout_seconds=int(_WELL_DB_CONNECT_TIMEOUT_S),
                statement_timeout_seconds=int(_WELL_DB_STATEMENT_TIMEOUT_S),
            )
        except Exception as e:
            raise RuntimeError(f"Well DB connection failed: {type(e).__name__}: {e}") from e
        try:
            _WELL_DB_TLOCAL.conn = conn
        except Exception:
            pass
        return conn

    def _derive_reg_date(registration_source: str) -> str:
        from datetime import datetime as _dt
        raw = (registration_source or "").strip()
        if not raw:
            return ""
        value = raw
        for prefix in ("Live Design ", "ReFRAME ", "ReFrame "):
            if value.startswith(prefix):
                value = value[len(prefix) :].strip()
                break
        value = " ".join(value.split())
        try:
            parsed = _dt.strptime(value, "%a %b %d %H:%M:%S %Y")
            return parsed.date().isoformat()
        except Exception:
            return ""

    def _fetch_audit_log_reg_dates(calibr_ids: list[str]) -> dict[str, str]:
        ids = [str(x).strip() for x in (calibr_ids or []) if str(x).strip()]
        if not ids:
            return {}

        sql = """
            select calibr_id, min(trigger_changed) as first_seen
            from (
                select calibr_id, trigger_changed
                from audit_log.batch
                where calibr_id = any(%s)
                union all
                select calibr_id, trigger_changed
                from audit_log.batch_old
                where calibr_id = any(%s)
            ) t
            group by calibr_id
        """.strip()

        out: dict[str, str] = {}
        try:
            conn = _get_conn()
            with conn.cursor() as cur:
                cur.execute(sql, (ids, ids))
                for calibr_id, dt in cur.fetchall():
                    if not calibr_id or dt is None:
                        continue
                    try:
                        out[str(calibr_id)] = dt.date().isoformat()
                    except Exception:
                        continue
        except Exception:
            return {}
        return out

    def _fill_reg_dates_from_audit_log(rows: list[dict]) -> None:
        if not rows:
            return

        need: list[str] = []
        for row in rows:
            if row.get("reg_date"):
                continue
            cid = str(row.get("calibr_id") or "").strip()
            if cid:
                need.append(cid)

        if not need:
            return

        unique = sorted(set(need))
        mapping: dict[str, str] = {}
        chunk_size = 500
        for i in range(0, len(unique), chunk_size):
            chunk = unique[i : i + chunk_size]
            mapping.update(_fetch_audit_log_reg_dates(chunk))

        if not mapping:
            return

        for row in rows:
            if row.get("reg_date"):
                continue
            cid = str(row.get("calibr_id") or "").strip()
            hit = mapping.get(cid)
            if hit:
                row["reg_date"] = hit

    def _derive_correction_factor(fw, salt):
        # Legacy well.php convention:
        # - If no salt: assume 95% purity baseline => 100/95 (= 1.053).
        # - If salt present: multiply by salt_factor = fw/(fw-salt_mass), where salt_mass is parsed from "... / <mass>".
        s = (salt or "").strip()
        if not s:
            return round(_WELL_CORR_BASE, 3)
        try:
            fw_f = float(fw)
        except Exception:
            return None
        m = _WELL_SALT_MASS_RE.search(s)
        if not m:
            return None
        try:
            salt_mass = float(m.group(1))
        except Exception:
            return None
        base = fw_f - salt_mass
        if base <= 0:
            return None
        try:
            return round(_WELL_CORR_BASE * (fw_f / base), 3)
        except Exception:
            return None

    def _rdkit_fields_for_smiles(smiles: str) -> dict:
        key = (smiles or "").strip()
        if not key:
            return {"exactmass": None, "logp": None, "kekule": None}
        hit = _WELL_DATA_RDK_CACHE.get(key)
        if hit is not None:
            return hit
        try:
            from rdkit.Chem import Crippen, Descriptors  # type: ignore
            mol = Chem.MolFromSmiles(key)
            if not mol:
                out = {"exactmass": None, "logp": None, "kekule": None}
            else:
                em = float(Descriptors.ExactMolWt(mol))
                lp = float(Crippen.MolLogP(mol))
                kek = Chem.MolToSmiles(mol, isomericSmiles=True, canonical=True, kekuleSmiles=True)
                out = {
                    "exactmass": f"{em:.3f}",
                    "logp": f"{lp:.5f}",
                    "kekule": kek,
                }
        except Exception:
            out = {"exactmass": None, "logp": None, "kekule": None}
        _WELL_DATA_RDK_CACHE.put(key, out)
        return out

    _fill_reg_dates_from_audit_log(cached_missing_reg_date)
    if not to_fetch:
        return out

    # Fetch missing Structure IDs in bounded batches. Keep the query polite and the results cacheable.
    grouped: dict[str, list[dict]] = {sid: [] for sid in to_fetch}
    _, RealDictCursor = gwd._require_psycopg2()  # type: ignore[attr-defined]

    def _fetch_one_batch(sids: list[str]) -> list[dict]:
        if not sids:
            return []
        placeholders = ",".join(["%s"] * len(sids))
        sql = f"""
            select
              b.calibr_id as calibr_id,
              b.structure_id as structure_id,
              b.stereo_category as stereo_category,
              b.chemist as chemist,
              b.registration_source as registration_source,
              b.vendor as vendor,
              b.supplier_id as supplier_id,
              b.notebook_page as notebook_page,
              b.salt as salt,
              b.fw as fw,
              b.project as project,
              b.lot_comments as lot_comments,
              b.parent_comments as parent_comments,
              b.structure_comment as structure_comment,
              b.usr as usr,
              b.smiles as smiles,
              b.library as library,
              b.name as name,
              b.high_value_annotation as high_value_annotation,
              proj.project_id as project_id,
              proj.code as distribution_code,
              sm2.rfm_id as reframe_id
            from calibr.batch b
            left join calibr.calibr_projects proj on proj.project_name = b.project
            left join calibr.sebastian_mapping2 sm2 on sm2.calibr_id = b.calibr_id
            where b.structure_id in ({placeholders})
        """.strip()
        conn = _get_conn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, list(sids))
            return list(cur.fetchall() or [])

    def _to_well_row(db_row: dict) -> dict:
        # Match the legacy structure-id lookup keys from well.php so the frontend
        # and exports remain stable.
        s = (db_row.get("structure_id") or "").strip()
        smiles = (db_row.get("smiles") or "").strip()
        stereo_cat = db_row.get("stereo_category")
        registration_source = db_row.get("registration_source") or ""
        fw = db_row.get("fw")
        salt = db_row.get("salt")

        row = {
            "structure_id": s,
            "calibr_id": db_row.get("calibr_id") or "",
            "stereo": stereo_cat or "",
            "chemist": db_row.get("chemist") or "",
            "reg_date": _derive_reg_date(str(registration_source)),
            "vendor": db_row.get("vendor") or "",
            "supplier_id": db_row.get("supplier_id") or "",
            "notebook_page": db_row.get("notebook_page"),
            "salt": salt,
            "correction_factor": _derive_correction_factor(fw, salt),
            "project": db_row.get("project") or "",
            "project_id": db_row.get("project_id"),
            "distribution_code": db_row.get("distribution_code"),
            "lot_comments": db_row.get("lot_comments") or "",
            "parent_comments": db_row.get("parent_comments") or "",
            "structure_comment": db_row.get("structure_comment"),
            "fw": fw,
            "smiles": smiles,
            "library": db_row.get("library") or "",
            "name": db_row.get("name"),
            "high_value_annotation": db_row.get("high_value_annotation"),
            "usr": db_row.get("usr"),
            "reframe_id": db_row.get("reframe_id"),
            # Present for compatibility with legacy clients; not currently used by the UI.
            "stereo_check": None,
            "kekule": None,
            "exactmass": None,
            "logp": None,
        }

        if _WELL_DB_RDKit_FIELDS and smiles:
            rdk = _rdkit_fields_for_smiles(smiles)
            row["exactmass"] = rdk.get("exactmass")
            row["logp"] = rdk.get("logp")
            row["kekule"] = rdk.get("kekule")
        return row

    def _chunks(seq, n):
        for i in range(0, len(seq), n):
            yield seq[i : i + n]

    try:
        with _WELL_DB_SEM:
            for chunk in _chunks(to_fetch, int(_WELL_DB_BATCH_SIZE)):
                db_rows = _fetch_one_batch(chunk)
                chunk_rows: list[dict] = []
                for r in db_rows:
                    if not isinstance(r, dict):
                        continue
                    sid = str(r.get("structure_id") or "").strip()
                    if not sid or sid not in grouped:
                        continue
                    chunk_rows.append(_to_well_row(r))
                _fill_reg_dates_from_audit_log(chunk_rows)
                for row in chunk_rows:
                    sid = str(row.get("structure_id") or "").strip()
                    if not sid or sid not in grouped:
                        continue
                    grouped[sid].append(row)
    except Exception as e:
        raise RuntimeError(f"Well DB fetch failed: {type(e).__name__}: {e}") from e

    for sid in to_fetch:
        data = grouped.get(sid) or []
        out[sid] = data
        try:
            _WELL_DATA_CACHE.put(sid, data)
        except Exception:
            pass

    return out


# --- Identifier -> (structure_id, smiles) resolution for Paste Compounds Data ---
_WELL_RESOLVE_CALIBR_ID_RE = re.compile(r"^CBR-\d{3}-\d{3}-\d{3}-\d$", flags=re.IGNORECASE)
_WELL_RESOLVE_PLATE_WELL_RE = re.compile(r"^(.+?):([A-Za-z]{1,3}0*\d+)$")
_WELL_RESOLVE_WELL_ID_RE = re.compile(r"^([A-Za-z]{1,3})0*(\d+)$")
_WELL_RESOLVE_FORCED_PREFIXES = {
    "structure_id": "structure_id",
    "structureid": "structure_id",
    "calibr_id": "calibr_id",
    "calibrid": "calibr_id",
    "barcode": "barcode",
    "well": "plate_well",
}


def _well_resolve_strip_quotes(value: str) -> str:
    t = (value or "").strip()
    if len(t) >= 2 and t[0] == t[-1] and t[0] in ("'", '"'):
        return t[1:-1].strip()
    return t


def _well_resolve_forced_kind_and_value(token: str) -> tuple[Optional[str], str]:
    """
    Support optional explicit prefixes:
    - structure_id:<id>
    - calibr_id:<id>
    - barcode:<barcode>
    - well:<plate_barcode>:<well>
    """
    raw = (token or "").strip()
    if ":" not in raw:
        return None, raw
    head, rest = raw.split(":", 1)
    k = (head or "").strip().lower()
    forced = _WELL_RESOLVE_FORCED_PREFIXES.get(k)
    if not forced:
        return None, raw
    return forced, (rest or "").strip()


def _well_resolve_well_row_col(well_id: str) -> Optional[tuple[int, int]]:
    m = _WELL_RESOLVE_WELL_ID_RE.match((well_id or "").strip())
    if not m:
        return None
    letters = m.group(1).upper()
    try:
        col = int(m.group(2))
    except Exception:
        return None
    if not (1 <= col <= 48):
        return None
    row = 0
    for ch in letters:
        if not ("A" <= ch <= "Z"):
            return None
        row = row * 26 + (ord(ch) - ord("A") + 1)
    if row <= 0:
        return None
    return row, col


def _well_data_resolve_identifiers(
    identifiers: list[str],
    *,
    user: str = "",
    password: str = "",
) -> list[dict]:
    """
    Resolve a list of identifier strings to unique (structure_id, smiles) pairs.

    Supported identifiers:
    - structure_id
    - calibr_id (CBR-###-###-###-#)
    - vial barcode
    - plate barcode (returns all wells; duplicates collapsed)
    - PLATE:WELL (e.g. CMG002553:A1)

    Returns a list of:
      { identifier:str, type:str, results:[{structure_id:str, smiles:str}, ...] }

    Notes:
    - The `user`/`password` args are intentionally ignored; access is enforced by session.
    - Duplicates are collapsed per identifier by distinct (structure_id, smiles).
    """
    # Lazy import: psycopg2 is optional unless this feature is used.
    try:
        import get_well_data as gwd  # type: ignore
    except Exception as e:
        raise RuntimeError(f"get_well_data.py unavailable: {type(e).__name__}: {e}") from e

    # Only to preserve call signature compatibility with older callers.
    _ = (user, password)

    # Normalize and de-dup inputs while preserving order (per-identifier metadata is handled client-side).
    ordered: list[str] = []
    seen = set()
    for raw in (identifiers or []):
        s = _well_resolve_strip_quotes(str(raw or "").strip())
        if not s:
            continue
        if len(s) > 512:
            continue
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    items_by_ident: dict[str, dict] = {s: {"identifier": s, "type": "unknown", "results": []} for s in ordered}
    pairs_by_ident: dict[str, set[tuple[str, str]]] = {s: set() for s in ordered}
    term_by_ident: dict[str, str] = {}
    forced_by_ident: dict[str, Optional[str]] = {}

    # Classify identifiers into query groups.
    calibr_terms: dict[str, list[str]] = {}  # calibr_id term -> [identifier...]
    struct_forced_terms: dict[str, list[str]] = {}  # structure_id term -> [identifier...]
    barcode_forced_terms: dict[str, list[str]] = {}  # barcode term -> [identifier...]
    auto_terms: dict[str, list[str]] = {}  # term -> [identifier...]

    plate_wells_by_plate: dict[str, dict[tuple[int, int], list[str]]] = {}  # plate -> {(r,c): [identifier...]}

    def _add_term(map_by_term: dict[str, list[str]], term: str, ident: str) -> None:
        t = str(term or "").strip()
        if not t:
            return
        map_by_term.setdefault(t, []).append(ident)

    for ident in ordered:
        forced, value0 = _well_resolve_forced_kind_and_value(ident)
        forced_by_ident[ident] = forced
        value = _well_resolve_strip_quotes(value0)
        term = value if forced else ident
        term = str(term or "").strip()
        term_by_ident[ident] = term

        if forced == "calibr_id":
            items_by_ident[ident]["type"] = "calibr_id"
            _add_term(calibr_terms, term, ident)
            continue
        if forced == "structure_id":
            items_by_ident[ident]["type"] = "structure_id"
            _add_term(struct_forced_terms, term, ident)
            continue
        if forced == "barcode":
            items_by_ident[ident]["type"] = "barcode"
            _add_term(barcode_forced_terms, term, ident)
            continue
        if forced == "plate_well":
            items_by_ident[ident]["type"] = "plate_well"
            m = _WELL_RESOLVE_PLATE_WELL_RE.match(term)
            if not m:
                continue
            plate = (m.group(1) or "").strip()
            well_id = (m.group(2) or "").strip().upper()
            rc = _well_resolve_well_row_col(well_id)
            if not plate or rc is None:
                continue
            plate_wells_by_plate.setdefault(plate, {}).setdefault(rc, []).append(ident)
            continue

        # Auto detect for plain tokens.
        m_pw = _WELL_RESOLVE_PLATE_WELL_RE.match(term)
        if m_pw:
            plate = (m_pw.group(1) or "").strip()
            well_id = (m_pw.group(2) or "").strip().upper()
            rc = _well_resolve_well_row_col(well_id)
            if plate and rc is not None:
                items_by_ident[ident]["type"] = "plate_well"
                plate_wells_by_plate.setdefault(plate, {}).setdefault(rc, []).append(ident)
                continue

        if _WELL_RESOLVE_CALIBR_ID_RE.match(term):
            items_by_ident[ident]["type"] = "calibr_id"
            _add_term(calibr_terms, term, ident)
            continue

        items_by_ident[ident]["type"] = "auto"
        _add_term(auto_terms, term, ident)

    def _get_conn():
        conn = getattr(_WELL_DB_TLOCAL, "conn", None)
        try:
            if conn is not None and getattr(conn, "closed", 1) == 0:
                return conn
        except Exception:
            pass
        try:
            cfg = gwd.default_db_config()
            conn = gwd.connect_db(
                cfg,
                connect_timeout_seconds=int(_WELL_DB_CONNECT_TIMEOUT_S),
                statement_timeout_seconds=int(_WELL_DB_STATEMENT_TIMEOUT_S),
            )
        except Exception as e:
            raise RuntimeError(f"Well DB connection failed: {type(e).__name__}: {e}") from e
        try:
            _WELL_DB_TLOCAL.conn = conn
        except Exception:
            pass
        return conn

    def _chunks(seq: list[str], n: int):
        for i in range(0, len(seq), n):
            yield seq[i : i + n]

    _, RealDictCursor = gwd._require_psycopg2()  # type: ignore[attr-defined]

    def _add_pair(ident: str, sid: str, smiles: str) -> None:
        s = str(sid or "").strip()
        if not s:
            return
        smi = str(smiles or "").strip()
        pairs_by_ident.setdefault(ident, set()).add((s, smi))

    def _query_batch_by_in(sql_template: str, terms: list[str]) -> list[dict]:
        if not terms:
            return []
        conn = _get_conn()
        out_rows: list[dict] = []
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            for chunk in _chunks(terms, 500):
                placeholders = ",".join(["%s"] * len(chunk))
                sql = sql_template.format(placeholders=placeholders)
                cur.execute(sql, list(chunk))
                out_rows.extend(list(cur.fetchall() or []))
        return out_rows

    # 1) calibr_id -> batch
    try:
        calibr_list = list(calibr_terms.keys())
        sql_calibr = """
            select distinct
              b.calibr_id as query,
              b.structure_id as structure_id,
              b.smiles as smiles
            from calibr.batch b
            where b.calibr_id in ({placeholders})
        """.strip()
        rows = _query_batch_by_in(sql_calibr, calibr_list)
        for r in rows:
            q = str((r or {}).get("query") or "").strip()
            sid = str((r or {}).get("structure_id") or "").strip()
            smi = str((r or {}).get("smiles") or "").strip()
            for ident in calibr_terms.get(q, []):
                _add_pair(ident, sid, smi)
    except Exception as e:
        raise RuntimeError(f"Well DB resolve (calibr_id) failed: {type(e).__name__}: {e}") from e

    # 2) plate_well -> specific wells (grouped by plate barcode)
    try:
        conn = _get_conn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            for plate, locs in (plate_wells_by_plate or {}).items():
                if not plate or not isinstance(locs, dict) or not locs:
                    continue
                pairs = list(locs.keys())
                # Chunk to keep SQL size reasonable (2 params per pair).
                for i in range(0, len(pairs), 350):
                    chunk = pairs[i : i + 350]
                    tup_sql = ",".join(["(%s,%s)"] * len(chunk))
                    params: list = [plate]
                    for (rr, cc) in chunk:
                        params.extend([int(rr), int(cc)])
                    sql = f"""
                        select distinct
                          w.plate_row as plate_row,
                          w.plate_col as plate_col,
                          b.structure_id as structure_id,
                          b.smiles as smiles
                        from calibr.well w
                        left join calibr.batch b on b.calibr_id = w.calibr_id
                        where w.barcode = %s and (w.plate_row, w.plate_col) in ({tup_sql})
                    """.strip()
                    cur.execute(sql, params)
                    for r in (cur.fetchall() or []):
                        rr = r.get("plate_row")
                        cc = r.get("plate_col")
                        sid = str((r or {}).get("structure_id") or "").strip()
                        smi = str((r or {}).get("smiles") or "").strip()
                        try:
                            key = (int(rr), int(cc))
                        except Exception:
                            continue
                        for ident in (locs.get(key) or []):
                            _add_pair(ident, sid, smi)
    except Exception as e:
        raise RuntimeError(f"Well DB resolve (plate_well) failed: {type(e).__name__}: {e}") from e

    # 3) forced structure_id -> batch (no fallback)
    try:
        struct_list = list(struct_forced_terms.keys())
        sql_struct = """
            select distinct
              b.structure_id as query,
              b.structure_id as structure_id,
              b.smiles as smiles
            from calibr.batch b
            where b.structure_id in ({placeholders})
        """.strip()
        rows = _query_batch_by_in(sql_struct, struct_list)
        for r in rows:
            q = str((r or {}).get("query") or "").strip()
            sid = str((r or {}).get("structure_id") or "").strip()
            smi = str((r or {}).get("smiles") or "").strip()
            for ident in struct_forced_terms.get(q, []):
                _add_pair(ident, sid, smi)
    except Exception as e:
        raise RuntimeError(f"Well DB resolve (structure_id) failed: {type(e).__name__}: {e}") from e

    # Helper for barcode-like terms (vial then plate).
    def _resolve_barcode_terms(term_to_idents: dict[str, list[str]], *, update_auto_type: bool) -> set[str]:
        unresolved = set(term_to_idents.keys())
        if not unresolved:
            return unresolved

        # vial barcode
        try:
            sql_vial = """
                select distinct
                  v.barcode as query,
                  b.structure_id as structure_id,
                  b.smiles as smiles
                from calibr.vial v
                left join calibr.batch b on b.calibr_id = v.calibr_id
                where v.barcode in ({placeholders})
            """.strip()
            rows = _query_batch_by_in(sql_vial, list(unresolved))
            for r in rows:
                q = str((r or {}).get("query") or "").strip()
                sid = str((r or {}).get("structure_id") or "").strip()
                smi = str((r or {}).get("smiles") or "").strip()
                if not sid:
                    continue
                for ident in term_to_idents.get(q, []):
                    _add_pair(ident, sid, smi)
                    if update_auto_type:
                        items_by_ident[ident]["type"] = "vial_barcode"
                    else:
                        # forced barcode: refine kind once resolved
                        if items_by_ident[ident]["type"] == "barcode":
                            items_by_ident[ident]["type"] = "vial_barcode"
                if q in unresolved:
                    unresolved.discard(q)
        except Exception as e:
            raise RuntimeError(f"Well DB resolve (vial barcode) failed: {type(e).__name__}: {e}") from e

        if not unresolved:
            return unresolved

        # plate barcode
        try:
            sql_plate = """
                select distinct
                  w.barcode as query,
                  b.structure_id as structure_id,
                  b.smiles as smiles
                from calibr.well w
                left join calibr.batch b on b.calibr_id = w.calibr_id
                where w.barcode in ({placeholders})
            """.strip()
            rows = _query_batch_by_in(sql_plate, list(unresolved))
            for r in rows:
                q = str((r or {}).get("query") or "").strip()
                sid = str((r or {}).get("structure_id") or "").strip()
                smi = str((r or {}).get("smiles") or "").strip()
                if not sid:
                    continue
                for ident in term_to_idents.get(q, []):
                    _add_pair(ident, sid, smi)
                    if update_auto_type:
                        items_by_ident[ident]["type"] = "plate_barcode"
                    else:
                        if items_by_ident[ident]["type"] == "barcode":
                            items_by_ident[ident]["type"] = "plate_barcode"
                if q in unresolved:
                    unresolved.discard(q)
        except Exception as e:
            raise RuntimeError(f"Well DB resolve (plate barcode) failed: {type(e).__name__}: {e}") from e

        return unresolved

    # 4) auto terms: structure_id then fallback to barcode
    try:
        auto_term_list = list(auto_terms.keys())
        sql_auto_struct = """
            select distinct
              b.structure_id as query,
              b.structure_id as structure_id,
              b.smiles as smiles
            from calibr.batch b
            where b.structure_id in ({placeholders})
        """.strip()
        rows = _query_batch_by_in(sql_auto_struct, auto_term_list)
        resolved_terms = set()
        for r in rows:
            q = str((r or {}).get("query") or "").strip()
            sid = str((r or {}).get("structure_id") or "").strip()
            smi = str((r or {}).get("smiles") or "").strip()
            if not sid:
                continue
            resolved_terms.add(q)
            for ident in auto_terms.get(q, []):
                _add_pair(ident, sid, smi)
                items_by_ident[ident]["type"] = "structure_id"

        # Remaining auto terms -> treat as barcode (vial then plate).
        remaining: dict[str, list[str]] = {t: auto_terms[t] for t in auto_terms.keys() if t not in resolved_terms}
        _resolve_barcode_terms(remaining, update_auto_type=True)
        for ident in ordered:
            if items_by_ident[ident]["type"] == "auto":
                items_by_ident[ident]["type"] = "unknown"
    except Exception as e:
        raise RuntimeError(f"Well DB resolve (auto) failed: {type(e).__name__}: {e}") from e

    # 5) forced barcode terms: vial then plate (no structure_id search)
    try:
        _resolve_barcode_terms(barcode_forced_terms, update_auto_type=False)
    except Exception as e:
        raise RuntimeError(f"Well DB resolve (barcode) failed: {type(e).__name__}: {e}") from e

    # Finalize items: unique, stable result ordering.
    out: list[dict] = []
    for ident in ordered:
        pairs = pairs_by_ident.get(ident) or set()
        results = [{"structure_id": sid, "smiles": smi} for (sid, smi) in sorted(pairs)]
        item = items_by_ident.get(ident) or {"identifier": ident, "type": "unknown", "results": []}
        item["results"] = results
        out.append(item)
    return out


def _pubchem_lookup_candidates(
    queries: list[str],
    *,
    max_candidates: Optional[int] = None,
) -> dict:
    mc = int(max_candidates) if isinstance(max_candidates, int) else int(_PUBCHEM_LOOKUP_MAX_CANDIDATES)
    mc = max(1, min(10, mc))

    ordered: list[str] = []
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

    if not ordered:
        return {
            "items": [],
            "stats": {
                "input": 0,
                "resolved": 0,
                "ambiguous": 0,
                "not_found": 0,
                "errors": 0,
                "worst_throttle_status": "Green",
            },
        }

    try:
        import pubchem_lookup as _pubchem_mod  # type: ignore
    except Exception as e:
        raise RuntimeError(f"pubchem_lookup.py unavailable: {type(e).__name__}: {e}") from e

    try:
        out = _pubchem_mod.lookup_pubchem_candidates_for_queries(
            ordered,
            max_candidates=mc,
            email_for_user_agent=(_PUBCHEM_LOOKUP_EMAIL or None),
            max_rps=float(_PUBCHEM_LOOKUP_MAX_RPS),
            max_per_min=int(_PUBCHEM_LOOKUP_MAX_PER_MIN),
            timeout_s=float(_PUBCHEM_LOOKUP_TIMEOUT_S),
            max_retries=int(_PUBCHEM_LOOKUP_MAX_RETRIES),
        )
    except Exception as e:
        raise RuntimeError(f"PubChem lookup failed: {type(e).__name__}: {e}") from e

    items_in = out.get("items") if isinstance(out, dict) else []
    if not isinstance(items_in, list):
        items_in = []

    items: list[dict] = []
    for it in items_in:
        if not isinstance(it, dict):
            continue
        query = str(it.get("query") or "").strip()
        if not query:
            continue
        cands_raw = it.get("candidates")
        cands: list[dict] = []
        if isinstance(cands_raw, list):
            for c in cands_raw:
                if not isinstance(c, dict):
                    continue
                smiles = str(c.get("smiles") or "").strip()
                if not smiles:
                    continue
                cid_val = c.get("cid")
                cid = None
                try:
                    cid = int(cid_val)
                except Exception:
                    cid = None
                score_val = c.get("score")
                try:
                    score = float(score_val)
                except Exception:
                    score = 0.0
                cands.append(
                    {
                        "cid": cid,
                        "smiles": smiles,
                        "selected_name": str(c.get("selected_name") or "").strip(),
                        "score": score,
                        "source": str(c.get("source") or "").strip(),
                    }
                )
        items.append(
            {
                "query": query,
                "candidates": cands[:mc],
                "error": str(it.get("error") or "").strip(),
            }
        )

    try:
        resolved = sum(1 for it in items if (it.get("candidates") or []))
        ambiguous = sum(1 for it in items if len(it.get("candidates") or []) > 1)
        not_found = sum(1 for it in items if not (it.get("candidates") or []))
    except Exception:
        resolved = 0
        ambiguous = 0
        not_found = len(items)

    stats = out.get("stats") if isinstance(out, dict) and isinstance(out.get("stats"), dict) else {}
    return {
        "items": items,
        "stats": {
            "input": int(stats.get("input") or len(ordered)),
            "resolved": int(stats.get("resolved") or resolved),
            "ambiguous": int(stats.get("ambiguous") or ambiguous),
            "not_found": int(stats.get("not_found") or not_found),
            "errors": int(stats.get("errors") or 0),
            "worst_throttle_status": str(stats.get("worst_throttle_status") or "Green"),
        },
    }

_SVG_FIXED_BOND_LEN = float(os.environ.get("SVG_BOND_LEN", "100.0") or "100.0")
_SVG_CANVAS_MIN = _cfg_int("rendering", "svg_canvas_min", 420, env_names=("SVG_CANVAS_MIN",), minimum=1)
_SVG_CANVAS_MAX = _cfg_int("rendering", "svg_canvas_max", 16000, env_names=("SVG_CANVAS_MAX",), minimum=1)
_SVG_TIGHT_MARGIN_FRAC = float(os.environ.get("SVG_TIGHT_MARGIN_FRAC", "0.0025") or "0.0025")
_SVG_TIGHT_MARGIN_MIN = float(os.environ.get("SVG_TIGHT_MARGIN_MIN", "2.0") or "2.0")
_SVG_BOND_LINE_WIDTH = float(os.environ.get("SVG_BOND_LINE_WIDTH", "6.0") or "6.0")
_SVG_LABEL_GAP_PX = float(os.environ.get("SVG_LABEL_GAP_PX", "1.0") or "1.0")
# If a depiction is significantly taller than wide, rotate by 90 degrees (keep bond angles intact).
# Adjust this coefficient (or set env `SVG_TALL_ROTATE_RATIO`) to fine-tune behavior.
_SVG_TALL_ROTATE_RATIO = float(os.environ.get("SVG_TALL_ROTATE_RATIO", "1.05") or "1.05")

_SVG_COLORED_ELEMS = {"N", "O", "S", "P", "F", "Cl", "Br", "I", "B"}

_PATH_D_RE = re.compile(r"<path[^>]*\sd=([\"'])(.*?)\1", flags=re.DOTALL)
_NUM_RE = re.compile(r"[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?")
_SVG_OPEN_RE = re.compile(r"<svg\b[^>]*>", flags=re.DOTALL)
_ATOM_PATH_RE = re.compile(
    r"<path\b([^>]*\bclass=)(['\"])(atom-(\d+))\2([^>]*?)(\s*/?>)",
    flags=re.DOTALL,
)
_SVG_PATH_TAG_RE = re.compile(r"<path\b[^>]*?/>", flags=re.DOTALL)
_SVG_CLASS_IN_TAG_RE = re.compile(r"\bclass\s*=\s*([\"'])(.*?)\1", flags=re.DOTALL)
_SVG_D_IN_TAG_RE = re.compile(r"\bd\s*=\s*([\"'])(.*?)\1", flags=re.DOTALL)

def _bond_key(a: int, b: int) -> tuple[int, int]:
    ia = int(a)
    ib = int(b)
    return (ia, ib) if ia <= ib else (ib, ia)

try:
    _SMARTS_OCH3 = Chem.MolFromSmarts("[OX2][CH3]")
except Exception:
    _SMARTS_OCH3 = None
try:
    _SMARTS_CN = Chem.MolFromSmarts("[C]#[N]")
except Exception:
    _SMARTS_CN = None

_SVG_ABBREV_RULES = (
    {
        "smarts": _SMARTS_OCH3,
        "label_atom_pos": 0,   # O
        "group_atom_pos": 1,   # methyl C
        "label_left": "OCH<sub>3</sub>",
        "label_right": "CH<sub>3</sub>O",
        "default_side": "left",
        "tint_elems": ("O",),
        "suppress_match_pos": (),
    },
    {
        "smarts": _SMARTS_CN,
        "label_atom_pos": 0,   # nitrile C
        "group_atom_pos": 1,   # nitrile N
        "label_left": "CN",
        "label_right": "NC",
        "default_side": "left",
        "tint_elems": ("N",),
        "suppress_match_pos": (1,),
    },
)

def _choose_abbrev_anchor_side(
    conf,
    *,
    label_atom_idx: int,
    attach_atom_idx: int | None,
    default_side: str = "left",
    min_horiz_frac: float = 0.2,
) -> str:
    default = (str(default_side or "left")).lower().strip() or "left"
    if conf is None or attach_atom_idx is None:
        return default
    try:
        p0 = conf.GetAtomPosition(int(label_atom_idx))
        p1 = conf.GetAtomPosition(int(attach_atom_idx))
        dx = float(p1.x) - float(p0.x)
        dy = float(p1.y) - float(p0.y)
        seg = (dx * dx + dy * dy) ** 0.5
        if seg <= 1e-6:
            return default
        horiz = abs(dx) / seg
        if horiz < float(min_horiz_frac):
            return default
        return "right" if dx > 0 else "left"
    except Exception:
        return default

def _plan_svg_group_locks(
    mol,
) -> tuple[dict[int, str], set[tuple[int, int]], dict[int, str], dict[int, tuple[str, tuple[str, ...]]]]:
    """
    Universal drawing-only abbreviations (data-driven).
    Any abbreviated multi-glyph atom label gets the same auto-flip + flush pipeline.
    Returns:
      (atom_labels, hidden_bond_pairs, anchor_side_by_atom, abbrev_style_by_atom)
        - anchor_side_by_atom: atom_idx -> "left" or "right" indicating which glyph should be anchored to atom coords
        - abbrev_style_by_atom: atom_idx -> (label_html, tint_elems) for consistent per-glyph coloring
    """
    labels: dict[int, str] = {}
    hide_bonds: set[tuple[int, int]] = set()
    anchor_side: dict[int, str] = {}
    abbrev_style: dict[int, tuple[str, tuple[str, ...]]] = {}

    if mol is None:
        return labels, hide_bonds, anchor_side, abbrev_style

    try:
        conf = mol.GetConformer() if mol.GetNumConformers() else None
    except Exception:
        conf = None

    for rule in _SVG_ABBREV_RULES:
        q = rule.get("smarts")
        if q is None:
            continue
        try:
            matches = mol.GetSubstructMatches(q)
        except Exception:
            matches = ()
        if not matches:
            continue

        by_label: dict[int, set[int]] = {}
        for mt in matches:
            try:
                label_idx = int(mt[int(rule.get("label_atom_pos", 0))])
                group_idx = int(mt[int(rule.get("group_atom_pos", 1))])
            except Exception:
                continue
            by_label.setdefault(label_idx, set()).add(group_idx)
            for pos in (rule.get("suppress_match_pos") or ()):
                try:
                    labels[int(mt[int(pos)])] = ""
                except Exception:
                    continue

        for label_idx, group_atoms in by_label.items():
            if label_idx in abbrev_style:
                continue
            for g in group_atoms:
                hide_bonds.add(_bond_key(label_idx, g))

            attach_idx = None
            try:
                a = mol.GetAtomWithIdx(int(label_idx))
                for nb in a.GetNeighbors():
                    try:
                        nbi = int(nb.GetIdx())
                        if nbi in group_atoms:
                            continue
                        if int(nb.GetAtomicNum()) == 1:
                            continue
                        attach_idx = nbi
                        break
                    except Exception:
                        continue
            except Exception:
                attach_idx = None

            side = _choose_abbrev_anchor_side(
                conf,
                label_atom_idx=label_idx,
                attach_atom_idx=attach_idx,
                default_side=str(rule.get("default_side") or "left"),
            )
            lbl = str(rule.get("label_right") if side == "right" else rule.get("label_left"))
            labels[label_idx] = lbl
            anchor_side[label_idx] = side
            tint_elems = tuple(str(x) for x in (rule.get("tint_elems") or ()))
            abbrev_style[label_idx] = (lbl, tint_elems)

    return labels, hide_bonds, anchor_side, abbrev_style

def _svg_remove_hidden_bond_paths(svg_text: str, hidden_bonds: set[tuple[int, int]]) -> str:
    if not svg_text or not hidden_bonds:
        return svg_text
    hidden = {_bond_key(a, b) for (a, b) in (hidden_bonds or set())}

    def repl(m: re.Match) -> str:
        tag = m.group(0)
        if "bond-" not in tag:
            return tag
        m_cls = _SVG_CLASS_IN_TAG_RE.search(tag)
        if not m_cls:
            return tag
        cls = m_cls.group(2) or ""
        if "bond-" not in cls:
            return tag
        atom_ids: list[int] = []
        for tok in cls.split():
            if not tok.startswith("atom-"):
                continue
            try:
                atom_ids.append(int(tok[5:]))
            except Exception:
                continue
        uniq = sorted(set(atom_ids))
        if len(uniq) < 2:
            return tag
        if len(uniq) == 2:
            return "" if _bond_key(uniq[0], uniq[1]) in hidden else tag
        # Defensive: if class contains more atoms, remove when any hidden pair matches.
        for i in range(len(uniq)):
            for j in range(i + 1, len(uniq)):
                if _bond_key(uniq[i], uniq[j]) in hidden:
                    return ""
        return tag

    try:
        return _SVG_PATH_TAG_RE.sub(repl, svg_text)
    except Exception:
        return svg_text

def _svg_d_bbox(d_attr: str) -> tuple[float, float, float, float] | None:
    nums = _NUM_RE.findall(d_attr or "")
    if len(nums) < 4:
        return None
    xs: list[float] = []
    ys: list[float] = []
    for i in range(0, len(nums) - 1, 2):
        try:
            xs.append(float(nums[i]))
            ys.append(float(nums[i + 1]))
        except Exception:
            continue
    if not xs or not ys:
        return None
    return min(xs), max(xs), min(ys), max(ys)

def _svg_shift_d(d_attr: str, dx: float, dy: float) -> str:
    if not d_attr:
        return d_attr
    if not isinstance(dx, (int, float)) or not isinstance(dy, (int, float)):
        return d_attr
    if abs(float(dx)) < 1e-9 and abs(float(dy)) < 1e-9:
        return d_attr

    parts: list[str] = []
    last = 0
    coord_i = 0
    for m in _NUM_RE.finditer(d_attr):
        parts.append(d_attr[last : m.start()])
        s = m.group(0)
        try:
            v = float(s)
        except Exception:
            parts.append(s)
            last = m.end()
            continue
        v2 = v + (float(dx) if (coord_i % 2 == 0) else float(dy))
        coord_i += 1
        parts.append(f"{v2:.3f}".rstrip("0").rstrip("."))
        last = m.end()
    parts.append(d_attr[last:])
    return "".join(parts)

def _svg_replace_number_indices(d_attr: str, replacements: dict[int, float]) -> str:
    if not d_attr or not replacements:
        return d_attr

    parts: list[str] = []
    last = 0
    idx = 0
    for m in _NUM_RE.finditer(d_attr):
        parts.append(d_attr[last : m.start()])
        s = m.group(0)
        if idx in replacements:
            try:
                v = float(replacements[idx])
                parts.append(f"{v:.3f}".rstrip("0").rstrip("."))
            except Exception:
                parts.append(s)
        else:
            parts.append(s)
        idx += 1
        last = m.end()
    parts.append(d_attr[last:])
    return "".join(parts)

def _svg_anchor_atom_label_glyphs(
    svg_text: str,
    anchor_side_by_atom: dict[int, str],
    draw_coords_by_atom: dict[int, tuple[float, float]],
) -> tuple[str, dict[int, tuple[float, float, float, float]]]:
    """
    RDKit centers multi-glyph atomLabels on the atom coord, which makes bonds appear to connect into the
    middle of strings like OCH₃ or CN. This shifts glyph paths so the chosen anchor glyph aligns to the
    atom draw coordinate:
      - anchor side "left": leftmost glyph (e.g., O in OCH₃, C in CN)
      - anchor side "right": rightmost glyph (e.g., O in CH₃O)
    """
    if not svg_text or not anchor_side_by_atom or not draw_coords_by_atom:
        return svg_text, {}

    out = svg_text
    anchor_glyph_bbox_by_atom: dict[int, tuple[float, float, float, float]] = {}
    for atom_idx, side in sorted(anchor_side_by_atom.items(), key=lambda kv: int(kv[0])):
        try:
            idx = int(atom_idx)
        except Exception:
            continue
        target = draw_coords_by_atom.get(idx)
        if not target:
            continue
        try:
            tx, ty = float(target[0]), float(target[1])
        except Exception:
            continue

        tag_re = re.compile(
            rf"<path\b[^>]*\bclass=(['\"])atom-{idx}\1[^>]*?/>",
            flags=re.DOTALL,
        )
        matches = list(tag_re.finditer(out))
        if len(matches) <= 1:
            continue

        glyphs: list[tuple[float, float, float, float, int, int]] = []
        for m in matches:
            tag = m.group(0)
            m_d = _SVG_D_IN_TAG_RE.search(tag)
            if not m_d:
                continue
            bbox = _svg_d_bbox(m_d.group(2) or "")
            if not bbox:
                continue
            min_x, max_x, min_y, max_y = bbox
            glyphs.append((min_x, max_x, min_y, max_y, m.start(), m.end()))
        if not glyphs:
            continue

        side_s = (str(side or "left")).lower().strip()
        if side_s == "right":
            anchor = max(glyphs, key=lambda g: g[1])  # max_x
        else:
            anchor = min(glyphs, key=lambda g: g[0])  # min_x

        ax = (anchor[0] + anchor[1]) / 2.0
        ay = (anchor[2] + anchor[3]) / 2.0
        dx = tx - ax
        dy = ty - ay
        anchor_glyph_bbox_by_atom[idx] = (
            float(anchor[0]) + float(dx),
            float(anchor[1]) + float(dx),
            float(anchor[2]) + float(dy),
            float(anchor[3]) + float(dy),
        )
        if abs(dx) < 1e-6 and abs(dy) < 1e-6:
            continue

        for min_x, max_x, min_y, max_y, s, e in sorted(glyphs, key=lambda g: g[4], reverse=True):
            tag = out[s:e]
            m_d = _SVG_D_IN_TAG_RE.search(tag)
            if not m_d:
                continue
            d_old = m_d.group(2) or ""
            d_new = _svg_shift_d(d_old, dx, dy)
            new_tag = tag[: m_d.start(2)] + d_new + tag[m_d.end(2) :]
            out = out[:s] + new_tag + out[e:]

    return out, anchor_glyph_bbox_by_atom

def _svg_extend_bonds_to_anchor_glyph(
    svg_text: str,
    anchor_glyph_bbox_by_atom: dict[int, tuple[float, float, float, float]],
    draw_coords_by_atom: dict[int, tuple[float, float]],
) -> str:
    """
    RDKit trims bond endpoints based on the full atom-label bbox. For locked groups like CH₃O or CN,
    we anchor only a specific glyph (O or C) to the atom coordinate. After anchoring, the bond may
    appear to stop short (visible gap). This extends the bond endpoint to meet the anchor glyph bbox.
    """
    if not svg_text or not anchor_glyph_bbox_by_atom:
        return svg_text

    anchored_atoms = {int(k) for k in anchor_glyph_bbox_by_atom.keys()}
    out = svg_text

    # Collect candidate bond path tags grouped by (bond_idx, atoms...).
    groups: dict[tuple[int, tuple[int, ...]], list[dict]] = {}
    for m in _SVG_PATH_TAG_RE.finditer(out):
        tag = m.group(0)
        if "bond-" not in tag or "atom-" not in tag:
            continue
        m_cls = _SVG_CLASS_IN_TAG_RE.search(tag)
        if not m_cls:
            continue
        cls = (m_cls.group(2) or "").strip()
        if "bond-" not in cls or "atom-" not in cls:
            continue

        bond_idx = -1
        atom_ids: list[int] = []
        for tok in cls.split():
            if tok.startswith("bond-"):
                try:
                    bond_idx = int(tok[5:])
                except Exception:
                    bond_idx = -1
            elif tok.startswith("atom-"):
                try:
                    atom_ids.append(int(tok[5:]))
                except Exception:
                    continue
        uniq = sorted(set(atom_ids))
        if len(uniq) < 2:
            continue
        if not (anchored_atoms.intersection(uniq)):
            continue

        m_d = _SVG_D_IN_TAG_RE.search(tag)
        if not m_d:
            continue
        d_attr = m_d.group(2) or ""
        nums = _NUM_RE.findall(d_attr)
        if len(nums) < 4:
            continue
        try:
            x1 = float(nums[0])
            y1 = float(nums[1])
            x2 = float(nums[2])
            y2 = float(nums[3])
        except Exception:
            continue

        key = (int(bond_idx), tuple(uniq))
        groups.setdefault(key, []).append(
            {
                "start": m.start(),
                "end": m.end(),
                "tag": tag,
                "d_attr": d_attr,
                "x1": x1,
                "y1": y1,
                "x2": x2,
                "y2": y2,
                "atoms": uniq,
            }
        )

    if not groups:
        return out

    tol = 1.0  # px: include both parallel lines for double bonds, but not far dashed segments

    # Mutate the stored endpoints first, then write back tags in one reverse pass.
    for (_, atoms), segs in groups.items():
        anchors_in_bond = sorted(anchored_atoms.intersection(atoms))
        if not anchors_in_bond:
            continue

        for a_idx in anchors_in_bond:
            bbox = anchor_glyph_bbox_by_atom.get(int(a_idx))
            if not bbox:
                continue
            min_x, max_x, min_y, max_y = bbox
            hx = (float(max_x) - float(min_x)) / 2.0
            hy = (float(max_y) - float(min_y)) / 2.0
            if hx <= 1e-6 or hy <= 1e-6:
                continue

            center = draw_coords_by_atom.get(int(a_idx))
            if center:
                cx, cy = float(center[0]), float(center[1])
            else:
                cx = (float(min_x) + float(max_x)) / 2.0
                cy = (float(min_y) + float(max_y)) / 2.0

            candidates: list[tuple[float, int, int]] = []
            for si, seg in enumerate(segs):
                dx1 = float(seg["x1"]) - cx
                dy1 = float(seg["y1"]) - cy
                dx2 = float(seg["x2"]) - cx
                dy2 = float(seg["y2"]) - cy
                d1 = (dx1 * dx1 + dy1 * dy1) ** 0.5
                d2 = (dx2 * dx2 + dy2 * dy2) ** 0.5
                if d1 <= d2:
                    candidates.append((d1, si, 0))  # anchor at (x1,y1)
                else:
                    candidates.append((d2, si, 1))  # anchor at (x2,y2)

            if not candidates:
                continue
            min_d = min(c[0] for c in candidates)

            for dist, si, which in candidates:
                if dist > (min_d + tol):
                    continue
                seg = segs[si]
                if which == 0:
                    ex, ey = float(seg["x1"]), float(seg["y1"])
                    ox, oy = float(seg["x2"]), float(seg["y2"])
                else:
                    ex, ey = float(seg["x2"]), float(seg["y2"])
                    ox, oy = float(seg["x1"]), float(seg["y1"])

                vx = ox - cx
                vy = oy - cy
                if abs(vx) < 1e-9 and abs(vy) < 1e-9:
                    continue

                avx = abs(vx)
                avy = abs(vy)
                tx = (hx / avx) if avx > 1e-9 else float("inf")
                ty = (hy / avy) if avy > 1e-9 else float("inf")
                t = min(tx, ty)
                if not isfinite(t) or t <= 1e-9:
                    continue
                nx = cx + t * vx
                ny = cy + t * vy

                cur_d = ((ex - cx) ** 2 + (ey - cy) ** 2) ** 0.5
                new_d = ((nx - cx) ** 2 + (ny - cy) ** 2) ** 0.5
                # Only extend toward the glyph (i.e., closer to center).
                if new_d >= (cur_d - 1e-6):
                    continue

                if which == 0:
                    seg["x1"], seg["y1"] = float(nx), float(ny)
                else:
                    seg["x2"], seg["y2"] = float(nx), float(ny)

    mods: list[tuple[int, int, str]] = []
    for segs in groups.values():
        for seg in segs:
            tag = seg["tag"]
            m_d = _SVG_D_IN_TAG_RE.search(tag)
            if not m_d:
                continue
            d_attr = seg["d_attr"]
            new_d = _svg_replace_number_indices(
                d_attr,
                {0: seg["x1"], 1: seg["y1"], 2: seg["x2"], 3: seg["y2"]},
            )
            if new_d == d_attr:
                continue
            new_tag = tag[: m_d.start(2)] + new_d + tag[m_d.end(2) :]
            mods.append((int(seg["start"]), int(seg["end"]), new_tag))

    if not mods:
        return out

    for s, e, new_tag in sorted(mods, key=lambda t: t[0], reverse=True):
        out = out[:s] + new_tag + out[e:]
    return out

def _svg_collect_atom_label_bboxes(svg_text: str) -> dict[int, tuple[float, float, float, float]]:
    """
    Returns union bboxes for each label-bearing atom index based on `<path class='atom-X' .../>` glyphs.
    (min_x, max_x, min_y, max_y) in SVG coordinate space.
    """
    if not svg_text:
        return {}

    out: dict[int, list[float]] = {}
    tag_re = re.compile(r"<path\b[^>]*\bclass=(['\"])atom-(\d+)\1[^>]*?/>", flags=re.DOTALL)
    for m in tag_re.finditer(svg_text):
        try:
            idx = int(m.group(2))
        except Exception:
            continue
        tag = m.group(0)
        m_d = _SVG_D_IN_TAG_RE.search(tag)
        if not m_d:
            continue
        bbox = _svg_d_bbox(m_d.group(2) or "")
        if not bbox:
            continue
        min_x, max_x, min_y, max_y = bbox
        if idx not in out:
            out[idx] = [float(min_x), float(max_x), float(min_y), float(max_y)]
        else:
            acc = out[idx]
            acc[0] = min(acc[0], float(min_x))
            acc[1] = max(acc[1], float(max_x))
            acc[2] = min(acc[2], float(min_y))
            acc[3] = max(acc[3], float(max_y))

    return {k: (v[0], v[1], v[2], v[3]) for k, v in out.items()}

def _svg_apply_label_gap(
    svg_text: str,
    *,
    label_gap_px: float,
    atom_draw_coords: dict[int, tuple[float, float]] | None = None,
) -> str:
    """
    Adds a consistent visual gap between round-capped bond strokes and atom labels by retracting
    bond endpoints for label-bearing atoms by `(stroke_width/2 + label_gap_px)`.

    Only affects bonds connected to atoms that actually have labels in the SVG (i.e., non-carbon
    heteroatoms, explicit labels, and backend-locked groups).
    """
    if not svg_text:
        return svg_text
    try:
        gap = float(label_gap_px)
    except Exception:
        gap = 0.0
    if gap < 0:
        gap = 0.0

    label_bboxes = _svg_collect_atom_label_bboxes(svg_text)
    if not label_bboxes:
        return svg_text

    def stroke_width_from_tag(tag: str) -> float:
        try:
            m = re.search(r"stroke-width\s*:\s*([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)", tag)
            if m:
                return float(m.group(1))
        except Exception:
            pass
        try:
            return float(_SVG_BOND_LINE_WIDTH)
        except Exception:
            return 6.0

    # Detect hashed wedge bonds (stereochemistry) which RDKit draws as many thin line segments.
    # Applying per-segment endpoint retraction to those segments can skew the wedge because each
    # segment endpoint gets independently assigned to the labeled atom (sometimes flipping sides).
    try:
        base_sw = float(_SVG_BOND_LINE_WIDTH)
    except Exception:
        base_sw = 6.0
    thin_seg_counts: dict[int, int] = {}
    for m in _SVG_PATH_TAG_RE.finditer(svg_text):
        tag = m.group(0)
        if "bond-" not in tag or "atom-" not in tag:
            continue
        m_cls = _SVG_CLASS_IN_TAG_RE.search(tag)
        if not m_cls:
            continue
        cls = (m_cls.group(2) or "").strip()
        if "bond-" not in cls or "atom-" not in cls:
            continue

        bond_idx = None
        for tok in cls.split():
            if tok.startswith("bond-"):
                try:
                    bond_idx = int(tok[5:])
                except Exception:
                    bond_idx = None
                break
        if bond_idx is None:
            continue

        m_d = _SVG_D_IN_TAG_RE.search(tag)
        if not m_d:
            continue
        d_attr = m_d.group(2) or ""
        nums = _NUM_RE.findall(d_attr)
        if len(nums) != 4:
            continue

        sw = max(0.0, float(stroke_width_from_tag(tag)))
        if sw < (base_sw - 1e-6):
            thin_seg_counts[int(bond_idx)] = thin_seg_counts.get(int(bond_idx), 0) + 1

    # Heuristic: hashed wedges typically have many (10+) thin segments; use a conservative cutoff.
    hashed_wedge_bonds = {b for b, c in thin_seg_counts.items() if c >= 6}

    mods: list[tuple[int, int, str]] = []
    coords = atom_draw_coords or {}
    for m in _SVG_PATH_TAG_RE.finditer(svg_text):
        tag = m.group(0)
        if "bond-" not in tag or "atom-" not in tag:
            continue
        m_cls = _SVG_CLASS_IN_TAG_RE.search(tag)
        if not m_cls:
            continue
        cls = (m_cls.group(2) or "").strip()
        if "bond-" not in cls or "atom-" not in cls:
            continue

        bond_idx = -1
        atom_ids: list[int] = []
        for tok in cls.split():
            if tok.startswith("bond-"):
                try:
                    bond_idx = int(tok[5:])
                except Exception:
                    bond_idx = -1
            elif tok.startswith("atom-"):
                try:
                    atom_ids.append(int(tok[5:]))
                except Exception:
                    continue
        uniq = sorted(set(atom_ids))
        if len(uniq) < 2:
            continue

        labeled = [i for i in uniq if i in label_bboxes]
        if not labeled:
            continue

        m_d = _SVG_D_IN_TAG_RE.search(tag)
        if not m_d:
            continue
        d_attr = m_d.group(2) or ""
        nums = _NUM_RE.findall(d_attr)
        # Avoid polygons/wedges: only adjust simple M-L bond segments.
        if len(nums) != 4:
            continue
        try:
            x1, y1, x2, y2 = map(float, nums[:4])
        except Exception:
            continue

        sw = max(0.0, float(stroke_width_from_tag(tag)))
        if bond_idx in hashed_wedge_bonds and sw < (base_sw - 1e-6):
            continue
        retract = (sw / 2.0) + float(gap)
        if retract <= 0:
            continue

        # Decide which endpoint belongs to which labeled atom by distance to RDKit draw coords.
        chosen: dict[int, int] = {}  # atom_idx -> 1 or 2
        if coords and all(i in coords for i in uniq[:2]):
            # Fast path for typical 2-atom bonds.
            a, b = uniq[0], uniq[1]
            ax, ay = coords.get(a, (0.0, 0.0))
            bx, by = coords.get(b, (0.0, 0.0))
            d1a = ((x1 - ax) ** 2 + (y1 - ay) ** 2) ** 0.5
            d1b = ((x1 - bx) ** 2 + (y1 - by) ** 2) ** 0.5
            if d1a <= d1b:
                if a in label_bboxes:
                    chosen[a] = 1
                if b in label_bboxes:
                    chosen[b] = 2
            else:
                if b in label_bboxes:
                    chosen[b] = 1
                if a in label_bboxes:
                    chosen[a] = 2
        else:
            # General: assign each endpoint to the closest atom coord among the bond's atoms.
            endpoint_to_atom: dict[int, int] = {}
            for which, (px, py) in ((1, (x1, y1)), (2, (x2, y2))):
                best = None
                best_d = None
                for a in uniq:
                    c = coords.get(a)
                    if not c:
                        continue
                    cx, cy = c
                    d = ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5
                    if best_d is None or d < best_d:
                        best_d = d
                        best = a
                if best is not None:
                    endpoint_to_atom[which] = int(best)

            for which, a in endpoint_to_atom.items():
                if a in label_bboxes:
                    chosen[int(a)] = int(which)

        new_x1, new_y1, new_x2, new_y2 = x1, y1, x2, y2
        orig_seg_len = ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5
        if orig_seg_len <= 1e-6:
            continue
        max_retract = orig_seg_len * 0.45
        r = min(retract, max_retract)
        if r <= 0:
            continue

        for a_idx, which in chosen.items():
            if which == 1:
                ex, ey = new_x1, new_y1
                ox, oy = new_x2, new_y2
            else:
                ex, ey = new_x2, new_y2
                ox, oy = new_x1, new_y1

            vx = ox - ex
            vy = oy - ey
            seg_len = (vx * vx + vy * vy) ** 0.5
            if seg_len <= 1e-6:
                continue
            ux = vx / seg_len
            uy = vy / seg_len
            ex2 = ex + ux * r
            ey2 = ey + uy * r

            if which == 1:
                new_x1, new_y1 = ex2, ey2
            else:
                new_x2, new_y2 = ex2, ey2

        new_d = _svg_replace_number_indices(d_attr, {0: new_x1, 1: new_y1, 2: new_x2, 3: new_y2})
        if new_d == d_attr:
            continue
        new_tag = tag[: m_d.start(2)] + new_d + tag[m_d.end(2) :]
        mods.append((m.start(), m.end(), new_tag))

    if not mods:
        return svg_text

    out = svg_text
    for s, e, new_tag in sorted(mods, key=lambda t: t[0], reverse=True):
        out = out[:s] + new_tag + out[e:]
    return out

def _svg_apply_abbrev_glyph_tints(
    svg_text: str,
    abbrev_style_by_atom: dict[int, tuple[str, tuple[str, ...]]],
) -> str:
    """
    For abbreviated multi-glyph atom labels, clear any inherited `data-el` and then apply `data-el`
    only to glyphs that correspond to configured element symbols (e.g., tint just the O in OCH3).
    """
    if not svg_text or not abbrev_style_by_atom:
        return svg_text

    out = svg_text
    for idx, (label_html, tint_elems) in sorted({int(k): v for k, v in abbrev_style_by_atom.items()}.items()):
        tag_re = re.compile(
            rf"<path\b[^>]*\bclass=(['\"])atom-{idx}\1[^>]*?/>",
            flags=re.DOTALL,
        )
        matches = list(tag_re.finditer(out))
        if len(matches) <= 1:
            continue

        glyphs: list[tuple[float, float, int, int]] = []
        for m in matches:
            tag = m.group(0)
            m_d = _SVG_D_IN_TAG_RE.search(tag)
            if not m_d:
                continue
            bbox = _svg_d_bbox(m_d.group(2) or "")
            if not bbox:
                continue
            min_x, max_x, _, _ = bbox
            glyphs.append((float(min_x), float(max_x), m.start(), m.end()))
        if len(glyphs) <= 1:
            continue
        glyphs.sort(key=lambda g: (g[0], g[1], g[2]))

        visible = re.sub(r"<[^>]+>", "", str(label_html or ""))
        tint_set = {str(e) for e in (tint_elems or ()) if str(e) in _SVG_COLORED_ELEMS}
        tint2 = {e for e in tint_set if len(e) == 2}
        tint1 = {e for e in tint_set if len(e) == 1}
        el_by_pos: list[str | None] = [None] * len(visible)
        i = 0
        while i < len(visible):
            if i + 1 < len(visible):
                two = visible[i : i + 2]
                if two in tint2:
                    el_by_pos[i] = two
                    el_by_pos[i + 1] = two
                    i += 2
                    continue
            ch = visible[i]
            if ch in tint1:
                el_by_pos[i] = ch
            i += 1

        mods: list[tuple[int, int, str]] = []
        for pos, (_, __, s, e) in enumerate(glyphs):
            tag = out[s:e]
            tag2 = re.sub(r"\sdata-el=(['\"]).*?\1", "", tag, count=1, flags=re.DOTALL)
            el = el_by_pos[pos] if pos < len(el_by_pos) else None
            if el:
                tag2 = re.sub(r"\s*/>$", f" data-el=\"{el}\"/>", tag2, count=1)
            mods.append((s, e, tag2))
        for s, e, new_tag in sorted(mods, key=lambda t: t[0], reverse=True):
            out = out[:s] + new_tag + out[e:]

    return out

def _svg_strip_xml_header(svg: str) -> str:
    s = (svg or "").lstrip()
    if s.startswith("<?xml"):
        end = s.find("?>")
        if end != -1:
            s = s[end + 2 :]
    return s.lstrip()

def _svg_canvas_for_mol(mol) -> tuple[int, int]:
    """Estimate a canvas big enough to honor `_SVG_FIXED_BOND_LEN` without compressing large molecules."""
    try:
        conf = mol.GetConformer()
        n = mol.GetNumAtoms()
        if (not conf) or n <= 0:
            raise ValueError("no conformer")

        xs: list[float] = []
        ys: list[float] = []
        for i in range(n):
            p = conf.GetAtomPosition(i)
            xs.append(float(p.x))
            ys.append(float(p.y))
        span_x = (max(xs) - min(xs)) if xs else 0.0
        span_y = (max(ys) - min(ys)) if ys else 0.0
        if span_x <= 0 or span_y <= 0:
            span_x = max(span_x, 1.0)
            span_y = max(span_y, 1.0)

        # Estimate current coord bond length and scale to `_SVG_FIXED_BOND_LEN`.
        bl: list[float] = []
        for b in mol.GetBonds():
            i = b.GetBeginAtomIdx()
            j = b.GetEndAtomIdx()
            try:
                if mol.GetAtomWithIdx(i).GetAtomicNum() == 1 or mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                    continue
            except Exception:
                pass
            p1 = conf.GetAtomPosition(i)
            p2 = conf.GetAtomPosition(j)
            dx = float(p1.x) - float(p2.x)
            dy = float(p1.y) - float(p2.y)
            d = (dx * dx + dy * dy) ** 0.5
            if d > 1e-6:
                bl.append(d)
        bl.sort()
        coord_bond = bl[len(bl) // 2] if bl else 1.0  # median
        scale = float(_SVG_FIXED_BOND_LEN) / float(coord_bond if coord_bond > 0 else 1.0)

        # Add a generous label allowance; final whitespace is removed by viewBox tightening.
        pad = float(_SVG_FIXED_BOND_LEN) * 6.0
        w = (span_x * scale) + pad
        h = (span_y * scale) + pad

        w_i = int(max(1, min(max(_SVG_CANVAS_MIN, int(round(w))), _SVG_CANVAS_MAX)))
        h_i = int(max(1, min(max(_SVG_CANVAS_MIN, int(round(h))), _SVG_CANVAS_MAX)))
        return w_i, h_i
    except Exception:
        side = int(max(1, _SVG_CANVAS_MIN))
        return side, side

def _maybe_rotate_molecule_90_if_tall(mol) -> bool:
    """Rotate 2D coordinates by 90° when the molecule is much taller than wide."""
    try:
        if mol is None or int(mol.GetNumAtoms()) <= 1:
            return False
        if int(mol.GetNumConformers()) <= 0:
            return False

        conf = mol.GetConformer()
        heavy = [i for i, a in enumerate(mol.GetAtoms()) if int(a.GetAtomicNum()) > 1]
        if len(heavy) < 2:
            return False

        xs = [float(conf.GetAtomPosition(i).x) for i in heavy]
        ys = [float(conf.GetAtomPosition(i).y) for i in heavy]
        w = (max(xs) - min(xs)) if xs else 0.0
        h = (max(ys) - min(ys)) if ys else 0.0
        if w <= 1e-9 or h <= 1e-9:
            return False

        try:
            thresh = float(_SVG_TALL_ROTATE_RATIO)
        except Exception:
            thresh = 1.05
        if not (thresh > 1.0):
            thresh = 1.0

        # Rotate only when clearly taller than wide.
        if h <= (w * thresh):
            return False

        # Rotate 90° counterclockwise around heavy centroid (preserves bond angles; keeps labels upright).
        cx = sum(xs) / float(len(xs))
        cy = sum(ys) / float(len(ys))
        n = int(mol.GetNumAtoms())
        for i in range(n):
            p = conf.GetAtomPosition(i)
            x = float(p.x) - cx
            y = float(p.y) - cy
            conf.SetAtomPosition(i, (cx - y, cy + x, float(getattr(p, "z", 0.0))))
        return True
    except Exception:
        return False

def _svg_tighten_viewbox(svg_text: str) -> tuple[str, tuple[float, float, float, float] | None]:
    try:
        path_d = _PATH_D_RE.findall(svg_text or "")
        xs: list[float] = []
        ys: list[float] = []
        for _, d_attr in path_d:
            nums = _NUM_RE.findall(d_attr)
            if len(nums) < 4:
                continue
            for i in range(0, len(nums) - 1, 2):
                try:
                    x = float(nums[i])
                    y = float(nums[i + 1])
                except Exception:
                    continue
                xs.append(x)
                ys.append(y)
        if not xs or not ys:
            return svg_text, None
        min_x = min(xs)
        max_x = max(xs)
        min_y = min(ys)
        max_y = max(ys)
        w = max_x - min_x
        h = max_y - min_y
        if w <= 0 or h <= 0:
            return svg_text, None

        margin = max(float(_SVG_TIGHT_MARGIN_MIN), float(max(w, h)) * float(_SVG_TIGHT_MARGIN_FRAC))
        vb = (min_x - margin, min_y - margin, w + (2 * margin), h + (2 * margin))
        vb_str = f"viewBox=\"{vb[0]:.1f} {vb[1]:.1f} {vb[2]:.1f} {vb[3]:.1f}\""

        if re.search(r"\bviewBox\s*=", svg_text):
            svg_text = re.sub(r"\bviewBox\s*=\s*['\"][^'\"]*['\"]", vb_str, svg_text, count=1)
        else:
            svg_text = _SVG_OPEN_RE.sub(lambda m: m.group(0)[:-1] + " " + vb_str + ">", svg_text, count=1)
        return svg_text, vb
    except Exception:
        return svg_text, None

def _svg_normalize_root(svg_text: str) -> str:
    def repl(m: re.Match) -> str:
        tag = m.group(0)
        # width/height: always percentage so CSS layout drives sizing
        if re.search(r"\bwidth\s*=", tag):
            tag = re.sub(r"\bwidth\s*=\s*['\"][^'\"]*['\"]", "width=\"100%\"", tag, count=1)
        else:
            tag = tag[:-1] + " width=\"100%\">"
        if re.search(r"\bheight\s*=", tag):
            tag = re.sub(r"\bheight\s*=\s*['\"][^'\"]*['\"]", "height=\"100%\"", tag, count=1)
        else:
            tag = tag[:-1] + " height=\"100%\">"

        # preserveAspectRatio: never crop; always meet
        if re.search(r"\bpreserveAspectRatio\s*=", tag):
            tag = re.sub(
                r"\bpreserveAspectRatio\s*=\s*['\"][^'\"]*['\"]",
                "preserveAspectRatio=\"xMidYMid meet\"",
                tag,
                count=1,
            )
        else:
            tag = tag[:-1] + " preserveAspectRatio=\"xMidYMid meet\">"

        # Mark SVG for CSS selectors
        if re.search(r"\bclass\s*=", tag):
            m2 = re.search(r"\bclass\s*=\s*(['\"])(.*?)\1", tag, flags=re.DOTALL)
            if m2:
                q = m2.group(1)
                val = (m2.group(2) or "").strip()
                parts = [p for p in re.split(r"\s+", val) if p]
                if "md-svg" not in parts:
                    parts.append("md-svg")
                new_val = " ".join(parts)
                tag = tag[: m2.start()] + f"class={q}{new_val}{q}" + tag[m2.end() :]
        else:
            tag = tag[:-1] + " class=\"md-svg\">"

        if "data-md=" not in tag:
            tag = tag[:-1] + " data-md=\"1\">"
        return tag

    return _SVG_OPEN_RE.sub(repl, svg_text, count=1)

def _svg_add_atom_data(svg_text: str, mol) -> str:
    def repl(m: re.Match) -> str:
        pre = m.group(1)
        q = m.group(2)
        cls = m.group(3)
        idx_s = m.group(4)
        post = m.group(5)
        close = m.group(6)
        try:
            idx = int(idx_s)
        except Exception:
            return m.group(0)
        try:
            atom = mol.GetAtomWithIdx(idx)
            sym = str(atom.GetSymbol() or "")
        except Exception:
            sym = ""
        extra = " data-md-atom=\"1\""
        if sym in _SVG_COLORED_ELEMS:
            extra += f" data-el=\"{sym}\""
        return f"<path{pre}{q}{cls}{q}{post}{extra}{close}"

    try:
        return _ATOM_PATH_RE.sub(repl, svg_text)
    except Exception:
        return svg_text

def _render_svg_from_mol(
    mol,
    *,
    atom_labels: dict[int, str] | None = None,
    atom_label_scale: float = 1.0,
    other_label_scale: float = 1.0,
) -> str:
    if mol is None:
        return ""

    atom_label_scale = _coerce_scale(atom_label_scale, default=1.0)
    other_label_scale = _coerce_scale(other_label_scale, default=1.0)

    rdDepictor.SetPreferCoordGen(True)
    if not mol.GetNumConformers():
        rdDepictor.Compute2DCoords(mol)

    w, h = _svg_canvas_for_mol(mol)

    m = Chem.Mol(mol)
    try:
        prepared = rdMolDraw2D.PrepareMolForDrawing(m, wedgeBonds=True, addChiralHs=False)
    except TypeError:
        prepared = rdMolDraw2D.PrepareMolForDrawing(m, wedgeBonds=True)
    if prepared is not None:
        m = prepared

    d = rdMolDraw2D.MolDraw2DSVG(w, h)
    opts = d.drawOptions()
    try:
        opts.prepareMolsBeforeDrawing = False
    except Exception:
        pass
    try:
        opts.useBWAtomPalette()
    except Exception:
        pass
    try:
        opts.padding = 0.0
    except Exception:
        pass
    opts.clearBackground = False
    opts.addAtomIndices = False
    try:
        opts.bondLineWidth = float(_SVG_BOND_LINE_WIDTH)
    except Exception:
        pass

    atom_factor = float(atom_label_scale)
    try:
        opts.fixedBondLength = float(_SVG_FIXED_BOND_LEN)
        atom_factor *= 0.8
    except Exception:
        pass

    try:
        base_fs = getattr(opts, "baseFontSize", -1.0)
        if base_fs is not None and float(base_fs) > 0:
            opts.baseFontSize = float(base_fs) * atom_factor
        else:
            min_fs = getattr(opts, "minFontSize", None)
            max_fs = getattr(opts, "maxFontSize", None)
            if min_fs is not None:
                new_min = int(round(float(min_fs) * atom_factor))
                opts.minFontSize = max(1, new_min)
            if max_fs is not None:
                new_max = int(round(float(max_fs) * atom_factor))
                if hasattr(opts, "minFontSize"):
                    opts.maxFontSize = max(int(opts.minFontSize), new_max)
                else:
                    opts.maxFontSize = max(1, new_max)
    except Exception:
        pass

    Chem.AssignStereochemistry(m, force=True, flagPossibleStereoCenters=True)
    try:
        opts.addStereoAnnotation = True
    except Exception:
        pass
    try:
        base_ann = float(getattr(opts, "annotationFontScale", 1.0))
        denom = atom_factor if (isinstance(atom_factor, (int, float)) and atom_factor > 0) else 1.0
        opts.annotationFontScale = base_ann * (float(other_label_scale) / denom)
    except Exception:
        pass

    try:
        if atom_labels:
            for idx, lbl in atom_labels.items():
                try:
                    opts.atomLabels[int(idx)] = str(lbl)
                except Exception:
                    pass
    except Exception:
        pass
    # Universal abbreviations (drawing-only): data-driven across all renderables.
    lock_labels, hide_bonds, anchor_side, abbrev_style = _plan_svg_group_locks(m)
    try:
        for idx, lbl in (lock_labels or {}).items():
            try:
                opts.atomLabels[int(idx)] = str(lbl)
            except Exception:
                continue
    except Exception:
        hide_bonds = set()
        anchor_side = {}
        abbrev_style = {}

    d.DrawMolecule(m)

    atom_coords: dict[int, tuple[float, float]] = {}
    try:
        n_atoms = int(m.GetNumAtoms())
        for i in range(n_atoms):
            try:
                pt = d.GetDrawCoords(int(i))
                atom_coords[int(i)] = (float(pt.x), float(pt.y))
            except Exception:
                continue
    except Exception:
        atom_coords = {}

    anchor_coords: dict[int, tuple[float, float]] = {}
    try:
        for idx in (anchor_side or {}).keys():
            try:
                i = int(idx)
            except Exception:
                continue
            pt = atom_coords.get(i)
            if pt:
                anchor_coords[i] = pt
    except Exception:
        anchor_coords = {}
    d.FinishDrawing()

    svg_text = _svg_strip_xml_header(d.GetDrawingText())
    svg_text = _svg_remove_hidden_bond_paths(svg_text, hide_bonds)
    svg_text, anchor_bbox = _svg_anchor_atom_label_glyphs(svg_text, anchor_side, anchor_coords)
    svg_text = _svg_extend_bonds_to_anchor_glyph(svg_text, anchor_bbox, anchor_coords)
    svg_text = _svg_apply_label_gap(svg_text, label_gap_px=_SVG_LABEL_GAP_PX, atom_draw_coords=atom_coords)
    svg_text, _ = _svg_tighten_viewbox(svg_text)
    svg_text = _svg_normalize_root(svg_text)
    svg_text = _svg_add_atom_data(svg_text, m)
    svg_text = _svg_apply_abbrev_glyph_tints(svg_text, abbrev_style)
    return svg_text

def _align_residue_axes_inplace(mol, ca_idx):
    """
    CoordGen-only layout (stable and symmetric):
        N (y=0) ---- CA (y=-DROP) ---- C(=O) (y=0) ---- O
    - C=O strictly vertical up; OH strictly to the right
    - side roots:
        - 1 root  -> straight down
        - 2 roots -> main (heavier/ring/hetero/unsat) down-left, secondary down-right
          (flip with MAIN_ON_LEFT = False if you prefer the opposite)
    Rings (e.g., proline) remain regular because we do not post-edit coords.
    """
    rdDepictor.SetPreferCoordGen(True)

    # Backbone neighbors from your engine
    n_prev, c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(mol, ca_idx)
    if n_prev is None or c_carbonyl is None:
        rdDepictor.Compute2DCoords(mol)
        return

    # Identify carbonyl O atoms: oyl (double) and oh (single)
    oyl, oh = None, None
    cA = mol.GetAtomWithIdx(c_carbonyl)
    for nb in cA.GetNeighbors():
        b = mol.GetBondBetweenAtoms(c_carbonyl, nb.GetIdx())
        if not b or nb.GetAtomicNum() != 8:
            continue
        if b.GetBondType().name == "DOUBLE":
            oyl = nb.GetIdx()
        elif b.GetBondType().name == "SINGLE":
            oh = nb.GetIdx()

    # ---- fixed template (units are drawing units; CoordGen rescales) ----
    BASE_HALF = 2.6     # half distance N...C
    DROP      = 0.60    # CA dip below baseline
    OY_UP     = 1.10    # C=O height
    OH_STEP   = 1.10    # OH to the right of C
    SIDE_LEN  = 1.60    # CA->root visual length

    cm = {
        n_prev:     Point2D(-BASE_HALF,  0.0),
        ca_idx:     Point2D( 0.0,       -DROP),
        c_carbonyl: Point2D( BASE_HALF,  0.0),
    }
    if oyl is not None: cm[oyl] = Point2D(BASE_HALF,           OY_UP)   # vertical C=O
    if oh  is not None: cm[oh]  = Point2D(BASE_HALF + OH_STEP, 0.0)     # OH to the right

    # ---- alpha-substituent roots (neighbors of CA except backbone & H) ----
    blocked = {ca_idx}
    if n_prev is not None: blocked.add(n_prev)
    if c_carbonyl is not None: blocked.add(c_carbonyl)
    roots = [nb.GetIdx() for nb in mol.GetAtomWithIdx(ca_idx).GetNeighbors()
             if nb.GetIdx() not in blocked and nb.GetAtomicNum() != 1]

    # Layout knobs
    MAIN_ON_LEFT = True            # set False to put main branch on the right
    TILT = 30.0 * pi / 180.0       # symmetry angle around vertical

    # Generic branch ranking for ANY substituent (CN/NO2/ester/aryl/alkyl/etc.)
    # Priority tuple (higher is "more main"):
    # (ring_atoms, hetero_atoms, ca_root_unsat, unsat_bonds_in_branch, heavy_atoms, root_Z, -root_idx)
    def branch_score(root_idx: int):
        seen = set(blocked)
        stack = [root_idx]
        ring_atoms = hetero = unsat = heavy = 0
        while stack:
            i = stack.pop()
            if i in seen:
                continue
            seen.add(i)
            ai = mol.GetAtomWithIdx(i)
            Zi = ai.GetAtomicNum()
            if Zi != 1:
                heavy += 1
                if ai.IsInRing() or ai.GetIsAromatic():
                    ring_atoms += 1
                if Zi not in (1, 6):  # any hetero
                    hetero += 1
            for nb in ai.GetNeighbors():
                j = nb.GetIdx()
                if j in seen or j in blocked or mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                    continue
                b = mol.GetBondBetweenAtoms(i, j)
                if b and b.GetBondType().name != "SINGLE":
                    unsat += 1
                stack.append(j)
        b0 = mol.GetBondBetweenAtoms(ca_idx, root_idx)
        ca_unsat = 1 if (b0 and b0.GetBondType().name != "SINGLE") else 0
        root_Z = mol.GetAtomWithIdx(root_idx).GetAtomicNum()
        return (ring_atoms, hetero, ca_unsat, unsat, heavy, root_Z, -root_idx)

    # Decide angles for up to two roots
    if len(roots) == 0:
        angles = []
    elif len(roots) == 1:
        angles = [-pi/2]  # straight down
    else:
        roots = sorted(roots[:2], key=branch_score, reverse=True)
        left_ang, right_ang = (-(pi/2 + TILT), -(pi/2 - TILT))  # down-left / down-right
        angles = [left_ang, right_ang] if MAIN_ON_LEFT else [right_ang, left_ang]

    # Pin root atom(s) exactly; CoordGen will place the rest (keeps rings regular)
    for r, ang in zip(roots, angles):
        cm[r] = Point2D(SIDE_LEN * cos(ang), -DROP + SIDE_LEN * sin(ang))

    # One clean pass; no post-transforms
    rdDepictor.Compute2DCoords(mol, coordMap=cm, canonOrient=False)

def residue_svg_enforced(residue_smiles, expected_cip=None,
                         atom_label_scale: float = 1.0,
                         other_label_scale: float = 1.0):
    # The 'expected_cip' parameter is accepted for interface stability; CIP labels
    # are shown by RDKit’s stereo overlay. The renderer does not enforce CIP.
    # Cache key based on canonical SMILES and label knobs. Canvas sizing is
    # deterministic from the SMILES and sizing knobs, so it is not included.
    als = _coerce_scale(atom_label_scale, default=1.0)
    ols = _coerce_scale(other_label_scale, default=1.0)
    cache_key = None
    k_m = None
    try:
        k_m = Chem.MolFromSmiles(residue_smiles)
        can = Chem.MolToSmiles(k_m, isomericSmiles=True, canonical=True) if k_m else (residue_smiles or '')
        cache_key = ("res", can, round(als, 3), round(ols, 3))
        hit = _SVG_CACHE.get(cache_key)
        if hit is not None:
            return hit
    except Exception:
        cache_key = None
    m = k_m if k_m is not None else Chem.MolFromSmiles(residue_smiles)
    if m is None:
        return ''
    cas = [a.GetIdx() for a in m.GetAtoms() if pepbreak.is_ca(a, m)]
    if cas:
        try:
            _align_residue_axes_inplace(m, cas[0])
        except Exception:
            pass

    out = _render_svg_from_mol(
        m,
        atom_labels=None,
        atom_label_scale=als,
        other_label_scale=ols,
    )
    try:
        if cache_key is not None:
            _SVG_CACHE.put(cache_key, out)
    except Exception:
        pass
    return out



def staple_svg(staple_smiles,
               atom_label_scale: float = 1.0,
               other_label_scale: float = 1.0):
    m = Chem.MolFromSmiles(staple_smiles)
    if m is None:
        return ''
    return _render_svg_from_mol(
        m,
        atom_labels=None,
        atom_label_scale=atom_label_scale,
        other_label_scale=other_label_scale,
    )

def molecule_svg(molecule_smiles, width=480, height=360,
                atom_label_scale: float = 1.0,
                other_label_scale: float = 1.0):
    als = _coerce_scale(atom_label_scale, default=1.0)
    ols = _coerce_scale(other_label_scale, default=1.0)
    cache_key = None
    k_m = None
    try:
        k_m = Chem.MolFromSmiles(molecule_smiles)
        can = Chem.MolToSmiles(k_m, isomericSmiles=True, canonical=True) if k_m else (molecule_smiles or '')
        # Cache only by canonical SMILES so thumbnails and zooms share
        # exactly the same RDKit depiction geometry.
        cache_key = ("pep", can, round(als, 3), round(ols, 3))
        hit = _SVG_CACHE.get(cache_key)
        if hit is not None:
            return hit
    except Exception:
        cache_key = None
    m = k_m if k_m is not None else Chem.MolFromSmiles(molecule_smiles)
    if m is None:
        return ''
    try:
        rdDepictor.SetPreferCoordGen(True)
        if not m.GetNumConformers():
            rdDepictor.Compute2DCoords(m)
        _maybe_rotate_molecule_90_if_tall(m)
    except Exception:
        pass
    out = _render_svg_from_mol(
        m,
        atom_labels=None,
        atom_label_scale=als,
        other_label_scale=ols,
    )
    try:
        if cache_key is not None:
            _SVG_CACHE.put(cache_key, out)
    except Exception:
        pass
    return out

# ---------- HTTP server ----------

# ---------- Authentication / authorization ----------
#
# Molecular Designer uses a local, server-side session (HttpOnly cookie). Each
# browser session is in one of three modes:
# - pending: no local session cookie yet (UI shows Welcome modal: Login / Guest).
# - guest:   local session exists, but DB-backed features are disabled.
# - user:    local session exists and credentials were verified via login.cgi.
#
# Credentials are never stored in the browser. They are stored only in memory in
# this server process for the lifetime of the session, so downstream integrations
# (smiles.cgi, DB-backed endpoints, etc) can be enabled as needed.

from moldes_authorization import (
    DEFAULT_LOGIN_URL as _LOGIN_CGI_URL,
    DEFAULT_PASSWORD,
    DEFAULT_USERNAME,
    LoginCgiAuthError,
    LoginCgiError,
    LoginCgiNetworkError,
    verify_login_cgi,
)

# Session expires after N seconds of inactivity (sliding window).
AUTH_SESSION_IDLE_TIMEOUT_S = _cfg_float(
    "auth",
    "session_idle_timeout_s",
    float(8 * 60 * 60),
    env_names=("MOLDES_SESSION_IDLE_TIMEOUT_S",),
    minimum=60.0,
)

AUTH_COOKIE_NAME = "moldes_session"
AUTH_USERNAME_MAX_LEN = 256
AUTH_PASSWORD_MAX_LEN = 2048

# Dev convenience: when configured, /auth/status can auto-login without showing the modal.
# Defaults are loaded from `moldes_authorization.DEFAULT_USERNAME/DEFAULT_PASSWORD` and can be
# overridden via environment variables (recommended).
AUTH_AUTOLOGIN_MODE = _cfg_choice(
    "auth",
    "auth_autologin_mode",
    "auto",
    choices=("auto", "on", "off"),
    env_names=("MOLDES_AUTOLOGIN_MODE",),
)
AUTH_AUTOLOGIN_ONLY_LOOPBACK = _cfg_bool(
    "auth",
    "autologin_only_loopback",
    True,
    env_names=("MOLDES_AUTOLOGIN_ONLY_LOOPBACK",),
)
AUTH_AUTOLOGIN_COOLDOWN_S = _cfg_float(
    "auth",
    "autologin_cooldown_s",
    30.0,
    env_names=("MOLDES_AUTOLOGIN_COOLDOWN_S",),
    minimum=0.0,
)
AUTH_COOKIE_SECURE = _cfg_bool("auth", "cookie_secure", False, env_names=("MOLDES_COOKIE_SECURE",))

# Optional CORS allowlist (default: none / same-origin only).
# If you truly need cross-origin embedding, set:
#   MOLDES_CORS_ALLOW_ORIGINS="https://your-host.example,https://other.example"
try:
    _CORS_ALLOW_ORIGINS = {
        o.strip()
        for o in str(os.environ.get("MOLDES_CORS_ALLOW_ORIGINS", "")).split(",")
        if o.strip()
    }
except Exception:
    _CORS_ALLOW_ORIGINS = set()

# ---- Structure filter request limits (safety / performance) ----
def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)) or str(default))
    except Exception:
        return int(default)

# NOTE: The frontend batches targets and de-duplicates SMILES, but enforce a
# server-side cap anyway to protect this ThreadingHTTPServer process.
STRUCT_FILTER_MAX_BODY_BYTES = max(0, _cfg_int("limits", "struct_filter_max_body_bytes", 10 * 1024 * 1024, env_names=("MOLDES_STRUCT_FILTER_MAX_BODY_BYTES",), minimum=0))
STRUCT_FILTER_MAX_TARGETS = max(0, _cfg_int("limits", "struct_filter_max_targets", 10_000, env_names=("MOLDES_STRUCT_FILTER_MAX_TARGETS",), minimum=0))
STRUCT_FILTER_MAX_PATTERNS = max(0, _cfg_int("limits", "struct_filter_max_patterns", 512, env_names=("MOLDES_STRUCT_FILTER_MAX_PATTERNS",), minimum=0))
# Simple worst-case guard for substructure matching cost (~targets * patterns).
STRUCT_FILTER_MAX_WORK = max(0, _cfg_int("limits", "struct_filter_max_work", 4_000_000, env_names=("MOLDES_STRUCT_FILTER_MAX_WORK",), minimum=0))

# ---- Simple in-memory session store (ThreadingHTTPServer => guard with a lock) ----
_AUTH_LOCK = threading.Lock()
_AUTH_SESSIONS: dict[str, dict] = {}  # sid -> {mode, user, password, db_access, created, last_seen, ip}
_AUTH_LAST_SWEEP_TS = 0.0
_AUTH_SWEEP_INTERVAL_S = 30.0

# ---- Brute-force throttling (per IP) ----
AUTH_FAIL_WINDOW_S = 5 * 60
AUTH_FAIL_LOCKOUT_S = 60
AUTH_FAIL_MAX = 20
AUTH_FAIL_DELAY_S = 0.25
_AUTH_FAILS: dict[str, dict] = {}  # ip -> {n, window_start, locked_until}

def _auth_norm_user(u: str) -> str:
    try:
        return str(u or "").strip()
    except Exception:
        return ""

def _auth_is_loopback(handler: BaseHTTPRequestHandler) -> bool:
    try:
        ip = getattr(handler, "client_address", ("", 0))[0] or ""
    except Exception:
        ip = ""
    return ip in ("127.0.0.1", "::1", "localhost")

def _auth_is_https(handler: BaseHTTPRequestHandler) -> bool:
    # Support reverse-proxy deployments.
    try:
        xf = (handler.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        if xf == "https":
            return True
    except Exception:
        pass
    return bool(AUTH_COOKIE_SECURE)

def _auth_cookie_value(handler: BaseHTTPRequestHandler, name: str) -> Optional[str]:
    try:
        raw = handler.headers.get("Cookie") or ""
    except Exception:
        raw = ""
    if not raw:
        return None
    try:
        c = SimpleCookie()
        c.load(raw)
        if name in c:
            return c[name].value
    except Exception:
        return None
    return None

def _auth_cookie_header_value(handler: BaseHTTPRequestHandler, sid: str) -> str:
    parts = [f"{AUTH_COOKIE_NAME}={sid}", "Path=/", "HttpOnly", "SameSite=Strict"]
    if _auth_is_https(handler):
        parts.append("Secure")
    return "; ".join(parts)

def _auth_clear_cookie_header_value(handler: BaseHTTPRequestHandler) -> str:
    parts = [f"{AUTH_COOKIE_NAME}=deleted", "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0"]
    if _auth_is_https(handler):
        parts.append("Secure")
    return "; ".join(parts)

def _auth_sweep_expired(now: float) -> None:
    global _AUTH_LAST_SWEEP_TS
    if (now - _AUTH_LAST_SWEEP_TS) < _AUTH_SWEEP_INTERVAL_S:
        return
    _AUTH_LAST_SWEEP_TS = now
    try:
        expired: list[str] = []
        for sid, sess in list(_AUTH_SESSIONS.items()):
            try:
                last = float(sess.get("last_seen") or 0.0)
            except Exception:
                last = 0.0
            if (now - last) >= float(AUTH_SESSION_IDLE_TIMEOUT_S):
                expired.append(sid)
        for sid in expired:
            _AUTH_SESSIONS.pop(sid, None)
    except Exception:
        pass

def _auth_get_session(handler: BaseHTTPRequestHandler, *, touch: bool = True) -> Optional[dict]:
    sid = _auth_cookie_value(handler, AUTH_COOKIE_NAME)
    if not sid:
        return None
    now = time.time()
    with _AUTH_LOCK:
        _auth_sweep_expired(now)
        sess = _AUTH_SESSIONS.get(sid)
        if not sess:
            return None
        try:
            last = float(sess.get("last_seen") or 0.0)
        except Exception:
            last = 0.0
        if (now - last) >= float(AUTH_SESSION_IDLE_TIMEOUT_S):
            _AUTH_SESSIONS.pop(sid, None)
            return None
        if touch:
            sess["last_seen"] = now
        out = dict(sess)
        out["sid"] = sid
        return out


def _auth_delete_session_by_sid(sid: str) -> None:
    if not sid:
        return
    with _AUTH_LOCK:
        _AUTH_SESSIONS.pop(sid, None)


def _auth_replace_session(
    handler: BaseHTTPRequestHandler,
    *,
    mode: str,
    user: str = "",
    password: str = "",
    db_access: bool = False,
) -> str:
    prev_sid = _auth_cookie_value(handler, AUTH_COOKIE_NAME) or ""
    if prev_sid:
        _auth_delete_session_by_sid(prev_sid)
    sid = secrets.token_urlsafe(32)
    now = time.time()
    ip = ""
    try:
        ip = getattr(handler, "client_address", ("", 0))[0] or ""
    except Exception:
        ip = ""
    sess = {
        "mode": str(mode or "guest"),
        "user": _auth_norm_user(user),
        "password": str(password or ""),
        "db_access": bool(db_access),
        "created": now,
        "last_seen": now,
        "ip": ip,
    }
    with _AUTH_LOCK:
        _AUTH_SESSIONS[sid] = sess
    return sid


_AUTOLOGIN_LOCK = threading.Lock()
_AUTOLOGIN_LAST_TS = 0.0
_AUTOLOGIN_LAST_OK = False
_AUTOLOGIN_MISSING_CREDS_WARNED = False


def _maybe_autologin(handler: BaseHTTPRequestHandler) -> Optional[str]:
    """
    Best-effort autologin when DEFAULT_USERNAME/PASSWORD are configured.

    Returns new session id on success; None on failure or when disabled.
    """
    mode = str(AUTH_AUTOLOGIN_MODE or "auto").strip().lower()
    if mode == "off":
        return None

    u = (DEFAULT_USERNAME or "").strip()
    p = DEFAULT_PASSWORD or ""
    if not (u and p):
        global _AUTOLOGIN_MISSING_CREDS_WARNED
        if mode == "on" and not _AUTOLOGIN_MISSING_CREDS_WARNED:
            _AUTOLOGIN_MISSING_CREDS_WARNED = True
            try:
                LOG.warning("auth_autologin_mode=on but default username/password are blank; autologin disabled.")
            except Exception:
                pass
        return None
    if AUTH_AUTOLOGIN_ONLY_LOOPBACK and not _auth_is_loopback(handler):
        return None

    global _AUTOLOGIN_LAST_TS, _AUTOLOGIN_LAST_OK
    now = time.time()
    with _AUTOLOGIN_LOCK:
        if (now - float(_AUTOLOGIN_LAST_TS)) < float(AUTH_AUTOLOGIN_COOLDOWN_S) and not _AUTOLOGIN_LAST_OK:
            return None
        _AUTOLOGIN_LAST_TS = now

    try:
        verify_login_cgi(u, p, login_url=_LOGIN_CGI_URL)
        _AUTOLOGIN_LAST_OK = True
    except Exception:
        _AUTOLOGIN_LAST_OK = False
        return None

    return _auth_replace_session(handler, mode="user", user=u, password=p, db_access=True)

def _auth_rate_limit_check(ip: str) -> Optional[float]:
    """Return seconds to wait if locked out; otherwise None."""
    now = time.time()
    key = ip or "?"
    with _AUTH_LOCK:
        info = _AUTH_FAILS.get(key) or {}
        try:
            locked_until = float(info.get("locked_until") or 0.0)
        except Exception:
            locked_until = 0.0
        if locked_until > now:
            return max(0.0, locked_until - now)
    return None

def _auth_rate_limit_record(ip: str, ok: bool) -> None:
    now = time.time()
    key = ip or "?"
    with _AUTH_LOCK:
        if ok:
            _AUTH_FAILS.pop(key, None)
            return
        info = _AUTH_FAILS.get(key)
        if not info:
            _AUTH_FAILS[key] = {"n": 1, "window_start": now, "locked_until": 0.0}
            return
        try:
            ws = float(info.get("window_start") or 0.0)
        except Exception:
            ws = 0.0
        if (now - ws) > float(AUTH_FAIL_WINDOW_S):
            info["n"] = 1
            info["window_start"] = now
            info["locked_until"] = 0.0
            return
        info["n"] = int(info.get("n") or 0) + 1
        if int(info["n"]) >= int(AUTH_FAIL_MAX):
            info["locked_until"] = now + float(AUTH_FAIL_LOCKOUT_S)


__all__ = [name for name in globals() if not name.startswith("__")]
