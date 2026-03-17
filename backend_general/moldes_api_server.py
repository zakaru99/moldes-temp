# MD_FILE_VERSION: 1.0.016 | CHANGED: 2026-02-24 10-19-39
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi


import os
import sys
from pathlib import Path


def _configure_repo_pycache_prefix() -> None:
    try:
        if getattr(sys, "frozen", False):
            return
    except Exception:
        return
    try:
        here = Path(__file__).resolve().parent
        root = here.parent if here.name in {"backend_general", "backend_data"} else here
        prefix = (root / "__pycache__").resolve()
        os.environ["PYTHONPYCACHEPREFIX"] = str(prefix)
        sys.pycache_prefix = str(prefix)
    except Exception:
        pass


_configure_repo_pycache_prefix()

from moldes_api_server_core import *
from moldes_api_server_runtime import *

if __name__ == "__main__":
    # Lightweight flag parsing to avoid argparse dependency here
    args = sys.argv[1:]
    if any(a in ("--about", "-a") for a in args):
        try:
            import platform
            from rdkit import rdBase as _rdBase
            py = platform.python_version()
            rdv = getattr(_rdBase, 'rdkitVersion', lambda: 'unknown')()
        except Exception:
            py = sys.version.split()[0]
            rdv = 'unknown'
        summary = {
            "python": py,
            "rdkit": rdv,
            "ui": "/ (frontend_index.html)",
            "ketcher": "/ketcher/",
            "api_endpoints": [
                "/health",
                "/auth/status",
                "/auth/login",
                "/auth/logout",
                "/tabs/init",
                "/tabs/reserve_ids",
                "/tabs/list",
                "/tabs/load",
                "/tabs/save",
                "/well_data/catalog",
                "/well_data/resolve_identifiers",
                "/pubchem/lookup",
                "/well_data/batch",
                "/inventory/batch",
                "/annotate",
                "/render/residue_svg",
                "/render/molecule_svg",
                "/molecule/molfile",
                "/validate/smiles_batch",
                "/assembly/replace_sidechain",
                "/calc/molecule_props",
                "/classify/residue_code",
                "/analogs/search",
                "/analogs/library",
                "/acas/match",
                "/acas/assay/available/batch",
                "/acas/assay/batch"
            ],
            "license": "Apache-2.0 (see LICENSE)",
            "settings": {
                "API_DEBUG_ALL_OVERRIDEE": ("True" if API_DEBUG_ALL_OVERRIDEE is True else ("False" if API_DEBUG_ALL_OVERRIDEE is False else "None")),
                "DEBUG": bool(_DEBUG_ALL),
                "DEBUG_CHAIN": bool(_DEBUG_CHAIN),
                "SPAWN_ACAS": bool(SPAWN_ACAS),
                "ACAS_PORT": ACAS_PORT,
                "SMILES_CGI_URL": SMILES_CGI_URL,
                "SMILES_CGI_BATCH_SIZE": int(_SMILES_CGI_BATCH_SIZE),
                "SMILES_CGI_MAX_CONC": int(_SMILES_CGI_MAX_CONC),
                "SMILES_CGI_CACHE_SIZE": int(SMILES_CGI_CACHE_SIZE),
                "PRELOAD_ANALOGS": bool(PRELOAD_ANALOGS),
                "SVG_CACHE_SIZE": int(_SVG_CACHE.capacity),
                "MOL_CACHE_SIZE": int(_MOL_CACHE.capacity),
                "ANN_CACHE_SIZE": int(_ANN_CACHE.capacity),
                "WELL_DB_CONNECT_TIMEOUT_S": int(_WELL_DB_CONNECT_TIMEOUT_S),
                "WELL_DB_STATEMENT_TIMEOUT_S": int(_WELL_DB_STATEMENT_TIMEOUT_S),
                "WELL_DB_BATCH_SIZE": int(_WELL_DB_BATCH_SIZE),
                "WELL_DB_MAX_CONC": int(_WELL_DB_MAX_CONC),
                "WELL_DB_CACHE_SIZE": int(_WELL_DATA_CACHE.capacity),
                "WELL_DB_RDK_CACHE_SIZE": int(_WELL_DATA_RDK_CACHE.capacity),
                "WELL_DB_RDKit_FIELDS": bool(_WELL_DB_RDKit_FIELDS),
                "AUTH_AUTOLOGIN_MODE": str(AUTH_AUTOLOGIN_MODE),
            },
            "notice": "See NOTICE for third-party notices: RDKit (BSD-3-Clause), InChI (IUPAC/NIST; InChI Trust), Ketcher (Apache-2.0)"
        }
        print(json.dumps(summary, indent=2))
        sys.exit(0)
    host, port = _parse_host_port_from_cli(args)
    run(host=host, port=port)
