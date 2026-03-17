# MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (peptide graph analysis and stereochemistry): BSD 3-Clause License.
# See corresponding backend module docstrings for detailed attributions.

"""
peptides_smiles_breakdown.py
===================


Purpose & Scope
---------------
This module analyzes peptide-like SMILES using RDKit to produce a deterministic,
display-ready annotation for each residue and any crosslink ("staple") motifs.
It is the peptide annotation engine within the Molecular Designer suite (API
endpoint `/annotate` and peptide editing flows) and is intentionally template-free:
fragments and labels are derived directly from the molecular graph to preserve
stereochemistry and unusual features.

What it provides:
- Residue discovery and ordering (C-alpha based chain walk).
- Per-residue side-chain extraction (optionally excluding staple cores).
- Staple detection and linker-only core carving across residues.
- Terminal cap detection (N-term/C-term labels, tokenization for common groups).
- Optional classification to 1-/3-letter codes using a small reference set.
- Consistent, debug-friendly logging for troubleshooting.


Processing Pipeline
-------------------
1) Parse & sanitize
   - Parse SMILES -> RDKit Mol, sanitize defensively.
   - Optional tautomer canonicalization for reference matching (MolStandardize).

2) Backbone topology
   - Identify C-alpha atoms with `is_ca` (non-aromatic C, SP3/SP2; neighbors: N and carbonyl C).
   - For each C-alpha, find backbone neighbors: previous N and carbonyl C.
   - Build a directed next-map from carbonyl C to the next residue N (single bond).
   - Compute a stable chain order, including linear, cyclic, and disconnected pieces.

3) Side roots & staples
   - For each residue, enumerate side-roots (non-backbone neighbors of C-alpha).
   - Build components after cutting CA–side-root edges and blocking backbone atoms.
   - Promote components that contain roots from ≥2 residues to staples.
   - Optionally promote single-root components above a size threshold.
   - Carve linker-only cores by trimming tails to the nearest anchor (N/O/S or non-aromatic sp/sp2 C),
     with safeguards for guanidinium and heteroaromatic 5-member rings.

4) Residue fragments
   - For each residue, assemble the residue subgraph: C-alpha + side atoms (excluding staple core)
     + backbone N + backbone carbonyl C + its O atoms (+ explicit Hs when present).
   - Preserve proline’s 5-membered N–C-alpha ring when canonical and unsubstituted.
   - Prepare sub-mol for display: restore [nH] in aromatic rings when appropriate; cap backbone carbonyl as C(=O)O when needed.

5) Terminal caps
   - N-term labeling: analyze the N substituents and acyl branch; detect common tokens (Ac, Boc, Cbz, Fmoc);
     treat stapled/cyclized branches conservatively.
   - C-term labeling: distinguish OH / O-ester / thioester / amide; produce tokenized labels or formula fallbacks.

6) Classification (optional)
   - Compare residue fragment SMILES against `peptides_aa_references.csv` (stereo-sensitive and insensitive maps)
     to assign 1-/3-letter codes. Labels are display-only and never drive the graph logic.

     
Determinism & Environment
-------------------------
- Determinism
  - Stable chain ordering uses graph topology with explicit tie-breaking (neighbor order) to avoid drift.
  - Staple detection and core carving operate on components with explicit, documented rules.
  - Fragment generation avoids templates; all stereochemistry from the input is preserved.
  - CIP reporting for C-alpha is gated on explicit tetrahedral tags; the check is robust to RDKit versions.

- Runtime requirements
  - Python ≥ 3.9, RDKit (recommended recent builds from conda-forge).
  - Optional: `rdkit.Chem.MolStandardize` for tautomer canonicalization; code guards its absence.

- Logging & env knobs (this module)
  - DEBUG_ALL_OVERRIDE (module variable): None (default) follows env; True forces ON; False forces OFF.
  - DEBUG_ALL=0/1: master switch OFF/ON for all debug output (overrides other knobs and enable_debug_logging).
  - LOG_DIR, LOG_FILE: override log directory/file (default: ./logs/peptides_smiles_breakdown.log).
  - LOG_LEVEL_CONSOLE, LOG_LEVEL_FILE: override console/file levels (default: WARNING/DEBUG).
  - DEBUG_CHAIN=1: augment DEBUG logs with chain/staple trace details (ignored if DEBUG_ALL is set).
  - AA_REF: override path to `peptides_aa_references.csv` used for residue code classification.
  - SINGLE_ROOT_PROMOTE_MIN_SIZE (constant): size threshold for promoting mono-root components to staples.

  
CLI / Usage Examples
--------------------
This module is primarily imported by the API. For ad-hoc checks, use Python one-liners:

  # Show residues and staples
  python - << 'PY'
  from rdkit import Chem
  import peptides_smiles_breakdown as pepbreak
  smi = 'NCC(=O)NCC(=O)O'  # Gly-Gly
  ann, staples = pepbreak.annotate_peptide(smi)
  print('Residues:', [(r['position'], r['one'], r['three']) for r in ann])
  print('Staples:', staples)
  PY

  # Show terminal caps
  python - << 'PY'
  import peptides_smiles_breakdown as pepbreak
  print(pepbreak.detect_terminal_caps('N[C@@H](C)C(=O)NCC(=O)O'))  # Ala-Gly
  PY

  
Performance Tips
----------------
- Favor recent RDKit builds; aromaticity/stereo processing is faster and more robust.
- Large macrocycles or highly substituted graphs: enabling DEBUG_CHAIN=1 helps pinpoint slow regions.
- The staple detector precomputes ring information and reuses C-alpha sets to reduce repeated work.
- Classification (`peptides_aa_references.csv`) is small and held in memory; set AA_REF to a local path for speed.


Known Limitations
-----------------
- Backbone model targets alpha-peptides; exotic topologies may be annotated best-effort.
- Staple detection is graph-rule based; unusual linkers may be conservatively ignored or partially carved.
- Terminal cap tokenization covers common cases (Ac, Boc, Cbz, Fmoc); rare groups fall back to formulas.
- Input quality matters: salt states, valence anomalies, or extreme tautomerism can affect classification; core graph
  logic is resilient but display labels may degrade gracefully.

  
"""


import os
import sys
from rdkit import Chem
from rdkit.Chem import rdMolDescriptors
try:
    from rdkit.Chem.MolStandardize import rdMolStandardize as ms  # tautomer canonicalization
except Exception:
    ms = None  # optional; guarded use
from rdkit.Chem.rdchem import HybridizationType as HT
from rdkit.Chem.rdchem import ChiralType as T
from collections import deque, defaultdict
import csv
import logging
from pathlib import Path
from typing import List, Set, Tuple

_MODULE_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _MODULE_DIR.parent if _MODULE_DIR.name in {"backend_data", "backend_general"} else _MODULE_DIR
_ASSETS_DIR = (_PROJECT_ROOT / "assets").resolve()
for _p in (_PROJECT_ROOT, _PROJECT_ROOT / "backend_general", _PROJECT_ROOT / "backend_data"):
    _s = str(_p.resolve())
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)

from moldes_log_routing import (
    OwnerRoutingRotatingFileHandler,
    get_log_owner,
    log_dir_for_owner,
    log_file_for_owner,
    resolve_user_data_base,
)

# -------- logging --------
LOGGER = logging.getLogger("peptides_smiles_breakdown")
_LOG_INITIALIZED = False
_CONSOLE_HANDLER = None
_FILE_HANDLER = None
LOG_FILE_PATH = None
_LOG_BASE_DIR = resolve_user_data_base(__file__)
"""
In-file master debug override. Set to:
  - True  to force all debugging ON (console/file DEBUG + chain traces)
  - False to force all debugging OFF (console/file WARNING + no chain traces)
  - None  to allow environment variables to control behavior (default)
"""
DEBUG_ALL_OVERRIDE = False

def _default_log_dir() -> str:
    """Default owner-scoped system log folder."""
    logdir = log_dir_for_owner(_LOG_BASE_DIR, "system")
    return str(logdir)

def _ensure_log_setup():
    """Initialize console + rotating file handlers once."""
    global _LOG_INITIALIZED, _CONSOLE_HANDLER, _FILE_HANDLER, LOG_FILE_PATH
    if _LOG_INITIALIZED:
        return

    # Paths and levels (overridable via env)
    _ = os.environ.get("LOG_DIR", _default_log_dir())
    LOG_FILE_PATH = str(log_file_for_owner(_LOG_BASE_DIR, "peptides_smiles_breakdown", get_log_owner("system")))

    console_level_name = os.environ.get("LOG_LEVEL_CONSOLE", "WARNING").upper()
    file_level_name = os.environ.get("LOG_LEVEL_FILE", "DEBUG").upper()

    # First, apply in-file override when set
    _override = globals().get("DEBUG_ALL_OVERRIDE", None)
    if _override is True:
        console_level_name = "DEBUG"
        file_level_name = "DEBUG"
        try:
            globals()["DEBUG_CHAIN"] = True
        except Exception:
            pass
    elif _override is False:
        console_level_name = "WARNING"
        file_level_name = "WARNING"
        try:
            globals()["DEBUG_CHAIN"] = False
        except Exception:
            pass

    # Master switch: DEBUG_ALL overrides individual level/env knobs (unless in-file override was applied)
    _dbg_all_env = os.environ.get("DEBUG_ALL")
    if _dbg_all_env is not None and _override is None:
        v = str(_dbg_all_env).strip().lower()
        if v in ("1", "true", "yes", "on"):  # force ON
            console_level_name = "DEBUG"
            file_level_name = "DEBUG"
            try:
                globals()["DEBUG_CHAIN"] = True
            except Exception:
                pass
        elif v in ("0", "false", "no", "off"):  # force OFF
            console_level_name = "WARNING"
            file_level_name = "WARNING"
            try:
                globals()["DEBUG_CHAIN"] = False
            except Exception:
                pass

    # Base logger must be DEBUG so the file handler can capture debug lines
    LOGGER.setLevel(logging.DEBUG)

    # Console (quiet by default)
    _CONSOLE_HANDLER = logging.StreamHandler()
    _CONSOLE_HANDLER.setLevel(getattr(logging, console_level_name, logging.WARNING))
    _CONSOLE_HANDLER.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_CONSOLE_HANDLER)

    # Rotating file (always on, defaults to DEBUG to keep rich logs users can send)
    _FILE_HANDLER = OwnerRoutingRotatingFileHandler(
        base_dir=_LOG_BASE_DIR,
        service_name="peptides_smiles_breakdown",
        max_bytes=5_000_000,
        backup_count=10,
        max_open_files=128,
        level=logging.DEBUG,
    )
    _FILE_HANDLER.setLevel(getattr(logging, file_level_name, logging.DEBUG))
    _FILE_HANDLER.setFormatter(logging.Formatter("%(asctime)s %(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_FILE_HANDLER)

    LOGGER.propagate = False

    # Optional: enable deep chain-walk logs via env (unless a master switch was handled)
    if _override is None and _dbg_all_env is None:
        if os.environ.get("DEBUG_CHAIN") in ("1", "true", "True"):
            globals()["DEBUG_CHAIN"] = True

    _LOG_INITIALIZED = True

def get_log_file_path() -> str:
    """Return the path of the active log file (so your UI can surface it)."""
    _ensure_log_setup()
    try:
        return str(log_file_for_owner(_LOG_BASE_DIR, "peptides_smiles_breakdown", get_log_owner("system")))
    except Exception:
        return str(LOG_FILE_PATH or "")

def enable_debug_logging(chain: bool = False):
    """
    Convenience for apps/tests:
      - Make console & file DEBUG.
      - Optionally enable chain-walk DEBUG messages.
    """
    _ensure_log_setup()
    # Respect in-file override first
    _override = globals().get("DEBUG_ALL_OVERRIDE", None)
    if _override is False:
        try:
            _CONSOLE_HANDLER.setLevel(logging.WARNING)
            _FILE_HANDLER.setLevel(logging.WARNING)
            globals()["DEBUG_CHAIN"] = False
        except Exception:
            pass
        return
    if _override is True:
        _CONSOLE_HANDLER.setLevel(logging.DEBUG)
        _FILE_HANDLER.setLevel(logging.DEBUG)
        globals()["DEBUG_CHAIN"] = True if (chain or True) else False
        return

    # Then respect DEBUG_ALL master switch (keep quiet if OFF)
    v = os.environ.get("DEBUG_ALL")
    if v is not None and str(v).strip().lower() in ("0", "false", "no", "off"):
        try:
            _CONSOLE_HANDLER.setLevel(logging.WARNING)
            _FILE_HANDLER.setLevel(logging.WARNING)
            globals()["DEBUG_CHAIN"] = False
        except Exception:
            pass
        return
    _CONSOLE_HANDLER.setLevel(logging.DEBUG)
    _FILE_HANDLER.setLevel(logging.DEBUG)
    if chain or (v is not None and str(v).strip().lower() in ("1", "true", "yes", "on")):
        globals()["DEBUG_CHAIN"] = True

# ---------- External AA references ----------
def _default_aa_reference_path() -> Path:
    candidates = [
        _ASSETS_DIR / "peptides_aa_references.csv",
        _MODULE_DIR / "peptides_aa_references.csv",
        _PROJECT_ROOT / "peptides_aa_references.csv",
        Path(os.getcwd()).resolve() / "peptides_aa_references.csv",
    ]
    for p in candidates:
        try:
            if p.exists() and p.is_file():
                return p.resolve()
        except Exception:
            continue
    return candidates[0].resolve()


AA_REFERENCE_PATH = os.environ.get("AA_REF", str(_default_aa_reference_path()))
AA_REFERENCE_DB = {}  # tautomer-canonical, stereo-sensitive key -> (one, three)
AA_REFERENCE_DB_NOSTEREO = {}  # tautomer-canonical, stereo-insensitive key -> (one, three)

def _tautomer_canonical_mol(m):
    if m is None:
        return None
    if ms is None:
        return m
    try:
        te = ms.TautomerEnumerator()
        # Preserve stereochemistry in canonicalization
        try:
            te.SetRemoveSp3Stereo(False)
            te.SetRemoveBondStereo(False)
        except Exception:
            pass
        m2 = te.Canonicalize(m)
        try:
            Chem.SanitizeMol(m2)
        except Exception:
            pass
        return m2 or m
    except Exception:
        return m

if os.path.exists(AA_REFERENCE_PATH):
    with open(AA_REFERENCE_PATH, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            one = row.get("1-letter code", "").strip()
            three = row.get("3-letter code", "").strip()
            smiles = row.get("smiles", "").strip()
            if one and three and smiles:
                try:
                    m = Chem.MolFromSmiles(smiles)
                    if m:
                        m2 = _tautomer_canonical_mol(m)
                        can = Chem.MolToSmiles(m2, isomericSmiles=True, canonical=True)
                        AA_REFERENCE_DB[can] = (one, three)
                        try:
                            m3 = Chem.Mol(m2)
                            Chem.RemoveStereochemistry(m3)
                            can_ns = Chem.MolToSmiles(m3, isomericSmiles=False, canonical=True)
                            AA_REFERENCE_DB_NOSTEREO[can_ns] = (one, three)
                        except Exception:
                            pass
                except Exception:
                    pass

# ---------- Basic chem helpers ----------

# ---- DEBUG switches ----
DEBUG_CHAIN = False  # default quiet; use LOGGER.setLevel(logging.DEBUG) to enable

def _dbg_chain(msg: str):
    if DEBUG_CHAIN:
        LOGGER.debug(msg)

# Initialize logging on import  <-- moved here
_ensure_log_setup()

def _atom_desc(m, i: int) -> str:
    try:
        a = m.GetAtomWithIdx(i)
        return f"{i}:{a.GetSymbol()}"
    except Exception:
        return f"{i}:?"

# --- Present residue as a free acid without using templates: add OH if backbone C=O lacks it ---
def _cap_backbone_carboxyl_to_OH(frag_smi: str) -> str:
    """
    Given a residue fragment SMILES (cut directly from the peptide),
    if the backbone carbonyl carbon (the C=O single-bonded to C-alpha) has only one
    oxygen neighbor (amide-like), add a hydroxyl O so the fragment presents as
    a free acid (...C(=O)O). No canonical templates are used; all stereo is preserved.
    """
    m = Chem.MolFromSmiles(frag_smi)
    if m is None:
        return frag_smi
    try:
        Chem.SanitizeMol(m)
    except Exception:
        pass

    # Find C-alpha in the fragment (non-aromatic carbon with N neighbor and carbonyl C neighbor)
    ca_candidates = [a.GetIdx() for a in m.GetAtoms() if is_ca(a, m)]
    if not ca_candidates:
        return frag_smi
    ca_idx = ca_candidates[0]

    # Find the backbone carbonyl carbon (C=O) that is SINGLE-bonded to C-alpha
    c_carbonyl = None
    ca = m.GetAtomWithIdx(ca_idx)
    for nb in ca.GetNeighbors():
        if nb.GetAtomicNum() != 6:
            continue
        b = m.GetBondBetweenAtoms(ca_idx, nb.GetIdx())
        if not b or b.GetBondType() != Chem.BondType.SINGLE:
            continue
        if is_carbonyl_c(nb, m):
            c_carbonyl = nb.GetIdx()
            break
    if c_carbonyl is None:
        return frag_smi

    # Count oxygen neighbors on that carbonyl carbon
    o_nei = []
    cC = m.GetAtomWithIdx(c_carbonyl)
    for nb in cC.GetNeighbors():
        if nb.GetAtomicNum() == 8:
            o_nei.append(nb.GetIdx())

    if len(o_nei) >= 2:
        # Already carboxyl-like (COOH/COO- etc.) -> leave as-is
        return frag_smi

    if len(o_nei) == 1:
        # Add hydroxyl oxygen
        rw = Chem.RWMol(m)
        new_o = rw.AddAtom(Chem.Atom(8))  # O
        rw.AddBond(c_carbonyl, new_o, Chem.BondType.SINGLE)
        try:
            Chem.SanitizeMol(
                rw,
                sanitizeOps=Chem.SanitizeFlags.SANITIZE_ADJUSTHS | Chem.SanitizeFlags.SANITIZE_SETAROMATICITY
            )
        except Exception:
            pass
        m2 = rw.GetMol()
        try:
            Chem.SanitizeMol(m2)
        except Exception:
            pass
        return Chem.MolToSmiles(m2, isomericSmiles=True)

    return frag_smi

def is_carbonyl_c(atom, mol):
    if atom.GetAtomicNum() != 6:
        return False
    for nb in atom.GetNeighbors():
        b = mol.GetBondBetweenAtoms(atom.GetIdx(), nb.GetIdx())
        if nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.DOUBLE:
            return True
    return False

def is_ca(atom, mol):
    # C-alpha can be sp3 (normal) or sp2 (dehydro), but never aromatic.
    if atom.GetAtomicNum() != 6 or atom.GetIsAromatic():
        return False
    hyb = atom.GetHybridization()
    if hyb not in (HT.SP3, HT.SP2):
        return False

    i = atom.GetIdx()
    # must have an N neighbor via SINGLE or DOUBLE bond (accept imine-like)
    ns = []
    for n in atom.GetNeighbors():
        if n.GetAtomicNum() != 7:
            continue
        b = mol.GetBondBetweenAtoms(i, n.GetIdx())
        if b and b.GetBondType() in (Chem.BondType.SINGLE, Chem.BondType.DOUBLE):
            ns.append(n)
    if not ns:
        return False

    # must have a carbonyl carbon neighbor via SINGLE bond (C=O next door)
    cs = [
        c for c in atom.GetNeighbors()
        if c.GetAtomicNum() == 6
           and mol.GetBondBetweenAtoms(i, c.GetIdx()).GetBondType() == Chem.BondType.SINGLE
           and is_carbonyl_c(c, mol)
    ]
    return bool(cs)

def get_backbone_neighbors_of_ca(mol, ca_idx):
    """Return (backbone_N_idx, carbonyl_C_idx) for the residue at C-alpha.

    - Accepts N attached by single or double bond (handles imine-like cases).
    - When multiple N candidates exist, prefer the one that appears to be part
      of the previous-residue amide (i.e., has a neighboring carbonyl carbon
      reachable via single bond). If still ambiguous, fall back to the first
      neighbor order from the molecular graph (stable behavior).
    """
    a = mol.GetAtomWithIdx(ca_idx)
    c_carbonyl = None
    n_candidates = []
    for nb in a.GetNeighbors():
        b = mol.GetBondBetweenAtoms(a.GetIdx(), nb.GetIdx())
        if b is None:
            continue
        # collect candidate backbone N
        if nb.GetAtomicNum() == 7 and b.GetBondType() in (Chem.BondType.SINGLE, Chem.BondType.DOUBLE):
            n_candidates.append(nb.GetIdx())
        # detect carbonyl carbon attached to CA via single bond
        if nb.GetAtomicNum() == 6 and b.GetBondType() == Chem.BondType.SINGLE and is_carbonyl_c(nb, mol):
            c_carbonyl = nb.GetIdx()

    n_prev = None
    if n_candidates:
        # score candidates: prefer those with a plausible previous carbonyl,
        # and prefer that carbonyl to be different from this residue's own C=O
        scored = []
        for order_idx, n_idx in enumerate(n_candidates):
            try:
                prev_c = find_prev_carbonyl_carbon(mol, n_idx)
            except Exception:
                prev_c = None
            has_prev = (prev_c is not None)
            not_own = (prev_c is not None and (c_carbonyl is None or prev_c != c_carbonyl))
            # sort descending by (has_prev, not_own), using neighbor order as a stable tie-breaker
            scored.append(((1 if has_prev else 0, 1 if not_own else 0, -order_idx), n_idx))
        scored.sort(reverse=True, key=lambda t: t[0])
        n_prev = scored[0][1]

    return n_prev, c_carbonyl

def frag_smiles(mol, atom_idxs, root_idx=None, isomeric=True):
    if not atom_idxs:
        return ""
    try:
        if root_idx is None:
            return Chem.MolFragmentToSmiles(mol, atom_idxs, isomericSmiles=isomeric, canonical=True)
        return Chem.MolFragmentToSmiles(
            mol, atom_idxs, isomericSmiles=isomeric, canonical=True, rootedAtAtom=root_idx
        )
    except TypeError:
        if root_idx is None:
            return Chem.MolFragmentToSmiles(mol, atom_idxs, None, None, None, isomeric, False, -1, True, False, False)
        return Chem.MolFragmentToSmiles(mol, atom_idxs, None, None, None, isomeric, False, root_idx, True, False, False)

def _precompute_staple_atoms_for_chain_guard(mol):
    """
    Identify:
      (A) staple_like_atoms: all atoms inside components connecting side-roots
          from >= 2 different residues (with CA-root edges cut and backbone atoms blocked).
      (B) ca_in_staple_like: set of CA indices whose *own side-root(s)* occur in such
          multi-root components (i.e., the CA participates in a staple-like bridge).
    Returns: (staple_like_atoms, ca_in_staple_like)
    """
    # 1) All C-alpha candidates
    ca_list = [a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)]
    if not ca_list:
        return set(), set()

    # 2) For each C-alpha, collect backbone N, carbonyl C, and side roots
    root_to_pos = {}
    ca_to_roots = {}
    cut_edges = set()
    blocked_atoms = set()  # block CA, its backbone N and carbonyl C to keep component "off-backbone"
    for pos, ca_idx in enumerate(ca_list, start=1):
        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
        blocked_atoms.add(ca_idx)
        if n_prev is not None:
            blocked_atoms.add(n_prev)
        if c_carbonyl is not None:
            blocked_atoms.add(c_carbonyl)

        roots = side_roots(mol, ca_idx)
        ca_to_roots[ca_idx] = roots
        for r in roots:
            root_to_pos[r] = pos
            cut_edges.add(tuple(sorted((ca_idx, r))))

    # 3) Build components over heavy atoms, avoiding blocked atoms and cut CA-root edges
    visited = set()
    staple_like_atoms = set()
    heavy_idxs = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() != 1]

    # Track which roots end up in multi-root components
    roots_in_multi_components = set()

    for start in heavy_idxs:
        if start in visited or start in blocked_atoms:
            continue
        stack = [start]
        comp = []
        while stack:
            i = stack.pop()
            if i in visited or i in blocked_atoms:
                continue
            visited.add(i)
            comp.append(i)
            ai = mol.GetAtomWithIdx(i)
            for nb in ai.GetNeighbors():
                j = nb.GetIdx()
                if j in visited or j in blocked_atoms:
                    continue
                if tuple(sorted((i, j))) in cut_edges:
                    continue
                stack.append(j)

        # 4) Keep components that include roots from >= 2 different residues
        roots_here = [r for r in comp if r in root_to_pos]
        if len({root_to_pos[r] for r in roots_here}) >= 2:
            staple_like_atoms.update(comp)
            roots_in_multi_components.update(roots_here)

    # 5) Map those roots back to their CA owners
    ca_in_staple_like = set()
    if roots_in_multi_components:
        # Invert ca_to_roots quickly
        for ca_idx, roots in ca_to_roots.items():
            if any(r in roots_in_multi_components for r in roots):
                ca_in_staple_like.add(ca_idx)

    return staple_like_atoms, ca_in_staple_like

def _n_reaches_any_side_root(mol, n_idx: int, ca_idx: int, c_carbonyl_idx: int) -> bool:
    """
    BFS from candidate nitrogen (attached to the current residue's carbonyl-C).
    If it can reach ANY of this residue's side-roots without passing through
    (CA or carbonyl-C), that N belongs to a staple bridge (not backbone).
    """
    blocked = {ca_idx, c_carbonyl_idx}
    roots = set(side_roots(mol, ca_idx))
    if not roots:
        _dbg_chain(f"[DBG chain]  no roots for CA {_atom_desc(mol, ca_idx)} -> treat as not reaching roots")
        return False

    _dbg_chain(f"[DBG chain]  BFS from N {_atom_desc(mol, n_idx)}; blocked={{CA {_atom_desc(mol, ca_idx)}, Ccarb {_atom_desc(mol, c_carbonyl_idx)}}}; roots={sorted(list(roots))}")

    seen = set(blocked)
    from collections import deque as _deque
    dq = _deque([n_idx])
    while dq:
        i = dq.popleft()
        if i in seen:
            continue
        seen.add(i)
        if i in roots:
            _dbg_chain(f"[DBG chain]   [OK] N {_atom_desc(mol, n_idx)} reaches side-root {_atom_desc(mol, i)} -> STAPLE bridge")
            return True
        ai = mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j in seen or j in blocked:
                continue
            if mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                continue
            dq.append(j)
    _dbg_chain(f"[DBG chain]   [X] N {_atom_desc(mol, n_idx)} cannot reach any side-root of CA {_atom_desc(mol, ca_idx)}")
    return False

def _ca_reachable_from_any_side_root(mol):
    """
    Return a set of CA indices that are reachable from the side-root(s) of
    *some* residue without passing through that residue's own CA or its
    backbone carbonyl/N. These CAs live in side/staple branches and should
    not be treated as separate backbone starts.
    """
    # Collect all CA candidates once
    ca_list = [a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)]
    ca_set = set(ca_list)
    if not ca_list:
        return set()

    flagged = set()
    for ca_idx in ca_list:
        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
        roots = side_roots(mol, ca_idx)
        if not roots:
            continue

        blocked = {ca_idx}
        if n_prev is not None: blocked.add(n_prev)
        if c_carbonyl is not None: blocked.add(c_carbonyl)

        # BFS from each root, staying off the backbone pair {CA, Ccarb, Nprev}
        for r in roots:
            seen = set(blocked)
            dq = [r]
            while dq:
                i = dq.pop()
                if i in seen:
                    continue
                seen.add(i)
                # If we hit a *different* CA, mark it
                if i in ca_set and i != ca_idx:
                    flagged.add(i)
                    # no need to explore past this CA (we don't want to wander the backbone)
                    continue
                ai = mol.GetAtomWithIdx(i)
                for nb in ai.GetNeighbors():
                    j = nb.GetIdx()
                    if j in seen or j in blocked:
                        continue
                    if mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                        continue
                    dq.append(j)
    return flagged

# ---------- Chain walk ----------
def find_peptide_chain_order(mol):
    """
    Return an ordering of all detected C-alpha atoms by following inferred peptide links.
    Covers linear, cyclic, and any disconnected components due to imperfect link inference.
    """
    ca_idxs = sorted([a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)])
    if not ca_idxs:
        raise ValueError("No peptide-like (alpha) backbone found.")
    
    _dbg_chain(f"[DBG chain] CA candidates: {ca_idxs}")

    # Map backbone N to CA

    # For visibility, also log side-roots per CA:
    try:
        for _ca in ca_idxs:
            _roots = side_roots(mol, _ca)
            _dbg_chain(f"[DBG chain]  CA {_atom_desc(mol, _ca)} side_roots={_roots}")
    except Exception as _e:
        _dbg_chain(f"[DBG chain]  side_roots log failed: {type(_e).__name__}: {_e}")

    staple_guard, ca_in_staple_like = _precompute_staple_atoms_for_chain_guard(mol)
    _dbg_chain(f"[DBG chain] staple_guard size={len(staple_guard)}; ca_in_staple_like size={len(ca_in_staple_like)}")

    ca_single_side = _ca_reachable_from_any_side_root(mol)
    _dbg_chain(f"[DBG chain] ca_single_side size={len(ca_single_side)}")

    # Map each backbone N to its C-alpha
    ca_for_n = {}
    for ca in ca_idxs:
        n_prev, _ = get_backbone_neighbors_of_ca(mol, ca)
        if n_prev is not None:
            ca_for_n[n_prev] = ca

    # Build "next residue" map by finding N attached to this residue's carbonyl C
    next_map, has_prev = {}, set()

    for ca in ca_idxs:
        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca)
        _dbg_chain(f"[DBG chain] CA {_atom_desc(mol, ca)}: Nprev={n_prev} Ccarb={c_carbonyl}")
        if c_carbonyl is None:
            continue
        cC = mol.GetAtomWithIdx(c_carbonyl)
        for nb in cC.GetNeighbors():
            if nb.GetAtomicNum() != 7:
                continue
            n_idx = nb.GetIdx()
            ownN = (n_prev is not None and n_idx == n_prev)
            b = mol.GetBondBetweenAtoms(c_carbonyl, n_idx)
            single = (b is not None and b.GetBondType() == Chem.BondType.SINGLE)
            _dbg_chain(f"[DBG chain]  trial edge Ccarb {_atom_desc(mol, c_carbonyl)} -> N {_atom_desc(mol, n_idx)} | ownN={ownN} single={single}")

            if ownN:
                _dbg_chain("            skip: own backbone N")
                continue
            if not single:
                _dbg_chain("            skip: not single bond")
                continue

            # First: if this N is the backbone N for some residue, accept as backbone.
            nxt = ca_for_n.get(n_idx)
            _dbg_chain(f"            maps to CA (via N->CA_for_N) = {nxt}")
            if nxt is not None:
                next_map[ca] = nxt
                has_prev.add(nxt)
                _dbg_chain(f"            [OK] ACCEPT backbone edge: CA {ca} -> CA {nxt} (via N {n_idx})")
                break

            # Otherwise, apply staple guards.
            reaches_roots = _n_reaches_any_side_root(mol, n_idx, ca, c_carbonyl)
            if reaches_roots:
                _dbg_chain("            skip: N reaches CA side-roots -> staple bridge, not backbone")
                continue

            if n_idx in staple_guard:
                _dbg_chain("            skip: N is in staple_guard component")
                continue

    # Preferred starts = nodes with no incoming edge.
    # Among them, put the *true N-terminus* first: a residue whose backbone N has no previous carbonyl.
    candidate_starts = [ca for ca in ca_idxs if ca not in has_prev]

    # Identify true N-terminus candidates deterministically
    nterm_candidates = []
    for ca in candidate_starts:
        n_prev, _c = get_backbone_neighbors_of_ca(mol, ca)
        # "True N-terminus" if its backbone N does NOT attach to a previous residue's carbonyl
        if n_prev is not None and find_prev_carbonyl_carbon(mol, n_prev) is None:
            nterm_candidates.append(ca)

    # Order: (1) all N-termini (sorted), then (2) the rest (sorted) - keeps numbering stable
    if candidate_starts:
        nterm_candidates = sorted(set(nterm_candidates))
        others = sorted(set(candidate_starts) - set(nterm_candidates))
        candidate_starts = nterm_candidates + others
    else:
        # pure cycle (no node has incoming edge) - pick the minimum CA index for stability
        candidate_starts = [min(ca_idxs)]

    # Drop any CA whose side-roots participate in a staple-like multi-root component
    _before = list(candidate_starts)
    candidate_starts = [ca for ca in candidate_starts if ca not in ca_in_staple_like]
    if _before != candidate_starts:
        _dbg_chain(f"[DBG chain] pruned candidate_starts (removed staple-like CAs): before={_before} after={candidate_starts}")

    # Safety: if we pruned everything (unlikely), fall back to the pre-pruning list to avoid empty starts
    if not candidate_starts:
        candidate_starts = _before

    # Also drop any CA that is reachable from *some* residue's side-root
    # (single-residue-attached staple / amino-acid-like motif in a side branch)
    _before2 = list(candidate_starts)
    candidate_starts = [ca for ca in candidate_starts if ca not in ca_single_side]
    if _before2 != candidate_starts:
        _dbg_chain(f"[DBG chain] pruned candidate_starts (removed single-side CAs): before={_before2} after={candidate_starts}")

    # Safety fallback again
    if not candidate_starts:
        candidate_starts = _before2

    order, seen = [], set()

    _dbg_chain(f"[DBG chain] candidate_starts={candidate_starts}")

    def walk_from(start):
        cur = start
        while cur is not None and cur not in seen:
            order.append(cur)
            _dbg_chain(f"[DBG chain]  walk: append CA {cur} (next={next_map.get(cur)})")
            seen.add(cur)
            cur = next_map.get(cur)

    # Walk from each available start (the true backbone path)
    for s in candidate_starts:
        if s not in seen:
            walk_from(s)

    # After walking from starts, also cover remaining backbone CAs - but
    # exclude CAs that are in side-branches or staple-like components.
    for ca in ca_idxs:
        if ca not in seen and ca not in ca_single_side and ca not in ca_in_staple_like:
            walk_from(ca)

    _dbg_chain(f"[DBG chain] FINAL order (CA idxs) = {order}")

    return order

# ---------- Side/N-sub helpers ----------
def sidechain_atom_indices(mol, ca_idx):
    ca = mol.GetAtomWithIdx(ca_idx)
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
    blocked = {ca_idx}
    if n_prev is not None: blocked.add(n_prev)
    if c_carbonyl is not None: blocked.add(c_carbonyl)
    to_visit = [nb.GetIdx() for nb in ca.GetNeighbors() if nb.GetIdx() not in blocked and nb.GetAtomicNum() != 1]
    side = set()
    while to_visit:
        idx = to_visit.pop()
        if idx in side or idx in blocked:
            continue
        side.add(idx)
        at = mol.GetAtomWithIdx(idx)
        for nb in at.GetNeighbors():
            if nb.GetAtomicNum() != 1 and nb.GetIdx() not in side and nb.GetIdx() not in blocked:
                to_visit.append(nb.GetIdx())
    return sorted(side)

def side_roots(mol, ca_idx):
    ca = mol.GetAtomWithIdx(ca_idx)
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
    roots = []
    for nb in ca.GetNeighbors():
        j = nb.GetIdx()
        if nb.GetAtomicNum() == 1:
            continue
        if j == (n_prev if n_prev is not None else -1):
            continue
        if j == (c_carbonyl if c_carbonyl is not None else -1):
            continue
        roots.append(j)
    return roots

def comp_root_for_n(mol, n_idx, comp):
    comp_set = set(comp)
    for nb in mol.GetAtomWithIdx(n_idx).GetNeighbors():
        if nb.GetIdx() in comp_set and nb.GetAtomicNum() != 1:
            return nb.GetIdx()
    return comp[0]

def n_atom_for_residue(mol, ca_idx):
    n_prev, _ = get_backbone_neighbors_of_ca(mol, ca_idx)
    return n_prev

def n_substituent_components(mol, ca_idx, side_set=None, staple_atoms=None, staple_exclude_atoms=None):

    n_idx = n_atom_for_residue(mol, ca_idx)
    if n_idx is None:
        return []
    n = mol.GetAtomWithIdx(n_idx)
    blocked = {n_idx, ca_idx}
    for nb in n.GetNeighbors():
        if nb.GetAtomicNum() == 6 and is_carbonyl_c(nb, mol):
            blocked.add(nb.GetIdx())
    if side_set is None:
        side_set = set(sidechain_atom_indices(mol, ca_idx))
    else:
        side_set = set(side_set)

    if staple_atoms is not None:
        staple_atoms = set(staple_atoms)


    if staple_exclude_atoms is not None:
        staple_exclude_atoms = set(staple_exclude_atoms)

    comps, seen = [], set()
    for nb in n.GetNeighbors():
        j = nb.GetIdx()
        if j in blocked or mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
            continue
        if j in side_set:
            continue
        if (staple_atoms is not None and j in staple_atoms) or (staple_exclude_atoms is not None and j in staple_exclude_atoms):
            continue
        if j in seen:
            continue
        stack = [j]; seen.add(j); comp = []
        while stack:
            a = stack.pop()
            comp.append(a)
            for nb2 in mol.GetAtomWithIdx(a).GetNeighbors():
                k = nb2.GetIdx()
                if k not in seen and k not in blocked and mol.GetAtomWithIdx(k).GetAtomicNum() != 1:
                    if k in side_set:
                        continue
                    if (staple_atoms is not None and k in staple_atoms) or (staple_exclude_atoms is not None and k in staple_exclude_atoms):
                        continue
                    seen.add(k); stack.append(k)
        comps.append(sorted(comp))
    return comps

# ---------- Proline (only *unsubstituted* ring proline counts) ----------
def is_proline_residue(mol, ca_idx):
    """
    Return True only for canonical, unsubstituted proline:
      - C-alpha and backbone N share a 5-membered, non-aromatic, all-sp3 ring
      - Ring atoms: 4 carbons + 1 nitrogen (the backbone N)
      - No heavy-atom substituents from ring atoms to outside the ring:
          * For C-alpha: only the backbone carbonyl C is allowed outside the ring
          * For N:   only the previous-residue carbonyl C is allowed outside the ring
          * For other ring carbons: zero heavy neighbors outside the ring
    Any substitution (e.g., 4-OH-Pro, N-Me-Pro) -> returns False.
    """
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
    if n_prev is None:
        return False

    ringinfo = mol.GetRingInfo()
    candidate_ring = None
    for ring in ringinfo.AtomRings():
        if len(ring) == 5 and ca_idx in ring and n_prev in ring:
            candidate_ring = set(ring)
            break
    if candidate_ring is None:
        return False

    n_in_ring = [i for i in candidate_ring if mol.GetAtomWithIdx(i).GetAtomicNum() == 7]
    if len(n_in_ring) != 1 or n_in_ring[0] != n_prev:
        return False
    if any(mol.GetAtomWithIdx(i).GetAtomicNum() not in (6, 7) for i in candidate_ring):
        return False

    for i in candidate_ring:
        ai = mol.GetAtomWithIdx(i)
        if ai.GetIsAromatic():
            return False
        if i == n_prev:
            if ai.GetHybridization() not in (HT.SP2, HT.SP3):
                return False
        else:
            if ai.GetHybridization() != HT.SP3:
                return False

    def heavy_outside_neighbors(i):
        ai = mol.GetAtomWithIdx(i)
        out = []
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if nb.GetAtomicNum() == 1:
                continue
            if j not in candidate_ring:
                out.append(j)
        return out

    def is_carbonyl_carbon(idx):
        a = mol.GetAtomWithIdx(idx)
        if a.GetAtomicNum() != 6:
            return False
        for nb in a.GetNeighbors():
            b = mol.GetBondBetweenAtoms(idx, nb.GetIdx())
            if nb.GetAtomicNum() == 8 and b is not None and b.GetBondType() == Chem.BondType.DOUBLE:
                return True
        return False

    for i in candidate_ring:
        outs = heavy_outside_neighbors(i)

        if i == ca_idx:
            if not outs:
                return False
            if len(outs) != 1 or not is_carbonyl_carbon(outs[0]):
                return False
            continue

        if i == n_prev:
            if len(outs) != 1 or not is_carbonyl_carbon(outs[0]):
                return False
            continue

        if len(outs) != 0:
            return False

    return True

# ---------- CIP helpers ----------
def get_original_ca_cip(mol, ca_idx):
    Chem.AssignStereochemistry(mol, force=True, flagPossibleStereoCenters=True)
    a = mol.GetAtomWithIdx(ca_idx)
    is_ca_flag = is_ca(a, mol) if a is not None else None
    # Only report CIP if this atom carries an explicit tetrahedral tag (robust across RDKit versions)
    tag = a.GetChiralTag()
    allowed = set()
    for name in ("CHI_TETRAHEDRAL_CW", "CHI_TETRAHEDRAL_CCW", "CHI_OTHER"):
        try:
            allowed.add(getattr(T, name))
        except Exception:
            pass
    cip = None
    try:
        if tag in allowed and a.HasProp("_CIPCode"):
            cip = a.GetProp("_CIPCode")
    except Exception:
        cip = None
    LOGGER.debug("[DBG ann] get_original_ca_cip: ca_idx=%d is_ca?=%s CIP=%s", ca_idx, is_ca_flag, cip)
    return cip

# ---------- Free-AA builders ----------

def find_prev_carbonyl_carbon(mol, n_prev_idx):
    """Find the carbonyl carbon (sp2 C=O) bonded to the backbone N (previous residue)."""
    if n_prev_idx is None:
        return None
    n = mol.GetAtomWithIdx(n_prev_idx)
    for nb in n.GetNeighbors():
        j = nb.GetIdx()
        a = mol.GetAtomWithIdx(j)
        if a.GetAtomicNum() == 6 and a.GetHybridization() == HT.SP2 and is_carbonyl_c(a, mol):
            b = mol.GetBondBetweenAtoms(n_prev_idx, j)
            if b and b.GetBondType() == Chem.BondType.SINGLE:
                return j
    return None

# ---------- Staple detection (linker-only core) ----------

# Mono-staple promotion knob (code-controlled only): promote single-residue
# components to staples ONLY when their component size (heavy atoms in the
# component) is >= threshold. Adjust by changing the constant below and restart
# the server.
SINGLE_ROOT_PROMOTE_MIN_SIZE = 20

def get_single_root_promote_min_size() -> int:
    return int(SINGLE_ROOT_PROMOTE_MIN_SIZE)

def _comp_metrics(mol, comp_atoms: List[int], cut_edges: Set[Tuple[int, int]], ca_set: set[int] | None = None):
    """
    Return simple diagnostics for a component:
      - size
      - num_amide_like: count of carbonyl C (C=O) that is SINGLE-bonded to an N in the comp
      - has_ca_like: whether any atom in comp satisfies our is_ca()
      - hetero_count: number of heteroatoms (N,O,S) in comp
    """
    size = len(comp_atoms)
    hetero_count = 0
    num_amide_like = 0
    has_ca_like = False

    for i in comp_atoms:
        a = mol.GetAtomWithIdx(i)
        Z = a.GetAtomicNum()
        if Z in (7, 8, 16):
            hetero_count += 1
        if ca_set is not None:
            if i in ca_set:
                has_ca_like = True
        else:
            if is_ca(a, mol):
                has_ca_like = True
        if Z == 6:
            # amide-like: this carbon has a DOUBLE bond to O AND a SINGLE bond to N
            has_double_o = False
            has_single_n = False
            for nb in a.GetNeighbors():
                j = nb.GetIdx()
                if (min(i,j), max(i,j)) in cut_edges:
                    continue
                b = mol.GetBondBetweenAtoms(i, j)
                if nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.DOUBLE:
                    has_double_o = True
                if nb.GetAtomicNum() == 7 and b and b.GetBondType() == Chem.BondType.SINGLE:
                    has_single_n = True
            if has_double_o and has_single_n:
                num_amide_like += 1

    return {"size": size, "hetero": hetero_count, "amide": num_amide_like, "has_ca_like": has_ca_like}

def _is_anchor_like_atom(atom):
    """
    True for natural attachment points:
      - heteroatoms: N, O, S
      - non-aromatic sp/sp2 carbons (e.g., alkenes, carbonyl C)
    Aromatic carbons are NOT anchors (avoid dragging aromatic rings into cores).
    """
    Z = atom.GetAtomicNum()
    if Z in (7, 8, 16):
        return True
    if atom.GetIsAromatic():
        return False
    hyb = atom.GetHybridization()
    if hyb in (HT.SP2, HT.SP):
        return True
    if Z == 6:
        m = atom.GetOwningMol()
        i = atom.GetIdx()
        for nb in atom.GetNeighbors():
            b = m.GetBondBetweenAtoms(i, nb.GetIdx())
            if nb.GetAtomicNum() == 8 and b is not None and b.GetBondType() == Chem.BondType.DOUBLE:
                return True
    return False

def detect_staples(mol, ca_order):
    """
    1) Cut all C-alpha-side-root bonds.
    2) Find components that contain side roots from >=2 residues.
    3) For each component, for each participating residue, remove the tail
       from its side-root up to and including the first 'anchor-like' atom
       (S/O/N; else non-aromatic sp/sp2 C). Remainder = linker-only core.
    """
    # Diagnostics: map residue position -> CA index for logging
    pos_to_ca = {pos: ca_idx for pos, ca_idx in enumerate(ca_order, start=1)}
    ca_set = set(ca_order)
    ringinfo = mol.GetRingInfo()

    # map: side root -> residue position
    root_to_pos = {}
    ca_to_roots = {}
    blocked_atoms = set()

    for pos, ca_idx in enumerate(ca_order, start=1):
        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
        blocked_atoms.add(ca_idx)
        if n_prev is not None:
            blocked_atoms.add(n_prev)
        if c_carbonyl is not None:
            blocked_atoms.add(c_carbonyl)
        roots = side_roots(mol, ca_idx)
        ca_to_roots[ca_idx] = roots
        for r in roots:
            root_to_pos[r] = pos

    # Anchor->position maps so we can star N-/C=O-/O-anchored staples
    n_to_pos = {}
    ccarb_to_pos = {}
    ocarb_to_pos = {}
    # Anchor-aware maps (neighbors of blocked backbone atoms)
    n_neighbor_to_pos = {}
    ccarb_osingle_to_pos = {}
    ccarb_acyl_neighbor_to_pos = {}
    for pos, ca_idx in enumerate(ca_order, start=1):
        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
        if n_prev is not None:
            n_to_pos[n_prev] = pos
            # Map heavy neighbors of backbone N (excluding CA)
            try:
                aN = mol.GetAtomWithIdx(n_prev)
                for nb in aN.GetNeighbors():
                    j = nb.GetIdx()
                    if j == ca_idx:
                        continue
                    if mol.GetAtomWithIdx(j).GetAtomicNum() != 1:
                        n_neighbor_to_pos[j] = pos
            except Exception:
                pass
        if c_carbonyl is not None:
            ccarb_to_pos[c_carbonyl] = pos
            cC = mol.GetAtomWithIdx(c_carbonyl)
            for nb in cC.GetNeighbors():
                if nb.GetAtomicNum() == 8:  # carbonyl oxygens (C=O and C-O)
                    ocarb_to_pos[nb.GetIdx()] = pos
            # Classify O-single vs O-double and acyl-side neighbors
            try:
                oyl = None
                osingles = []
                for nb in cC.GetNeighbors():
                    b = mol.GetBondBetweenAtoms(c_carbonyl, nb.GetIdx())
                    if nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.DOUBLE:
                        oyl = nb.GetIdx()
                    elif nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.SINGLE:
                        osingles.append(nb.GetIdx())
                for oidx in osingles:
                    ccarb_osingle_to_pos[oidx] = pos
                for nb in cC.GetNeighbors():
                    j = nb.GetIdx()
                    if j == ca_idx:
                        continue
                    if oyl is not None and j == oyl:
                        continue
                    if mol.GetAtomWithIdx(j).GetAtomicNum() != 1:
                        ccarb_acyl_neighbor_to_pos[j] = pos
            except Exception:
                pass

    # Cut edges between each C-alpha and its side roots
    cut_edges = {tuple(sorted((ca, r))) for ca, roots in ca_to_roots.items() for r in roots}

    # Build components in the graph with cut edges and blocked backbone atoms
    visited = set()
    heavy_idxs = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() != 1 and a.GetIdx() not in blocked_atoms]
    components = []
    for start in heavy_idxs:
        if start in visited:
            continue
        stack = [start]
        comp = []
        while stack:
            i = stack.pop()
            if i in visited or i in blocked_atoms:
                continue
            visited.add(i)
            comp.append(i)
            ai = mol.GetAtomWithIdx(i)
            for nb in ai.GetNeighbors():
                j = nb.GetIdx()
                if j in blocked_atoms or j in visited:
                    continue
                if tuple(sorted((i, j))) in cut_edges:
                    continue
                stack.append(j)
        components.append(sorted(comp))

    # Diagnostics: scan all components before promotion
    for idx, comp in enumerate(components):
        roots_in_comp = [r for r in comp if r in root_to_pos]
        resids = sorted({root_to_pos[r] for r in roots_in_comp})
        m = _comp_metrics(mol, comp, cut_edges, ca_set=ca_set)
        _dbg_chain(f"[DBG staple] comp#{idx} size={m['size']} hetero={m['hetero']} amide={m['amide']} has_ca_like={m['has_ca_like']} roots={roots_in_comp} resid_set={resids}")
        if len(resids) == 1:
            # Single-root component we currently IGNORE (candidate for single-anchor staple)
            _dbg_chain(f"[DBG staple]   single-root component for resid {resids[0]} - currently NOT promoted to staple")

    # Keep multi-root (multi-residue) components as staples, and apply size-only
    # promotion to single-residue components based on SINGLE_ROOT_PROMOTE_MIN_SIZE.
    staple_comps = []
    single_root_promote = []  # diagnostics + promotion list

    for idx, comp in enumerate(components):
        roots_in_comp = [r for r in comp if r in root_to_pos]
        resid_set = {root_to_pos[r] for r in roots_in_comp}
        # Anchor-aware augmentation: include residues if component contains neighbors
        # of backbone N or carbonyl atoms belonging to that residue
        resid_set_aug = set(resid_set)
        for j in comp:
            if j in n_neighbor_to_pos:
                resid_set_aug.add(n_neighbor_to_pos[j])
            if j in ccarb_osingle_to_pos:
                resid_set_aug.add(ccarb_osingle_to_pos[j])
            if j in ccarb_acyl_neighbor_to_pos:
                resid_set_aug.add(ccarb_acyl_neighbor_to_pos[j])
        m = _comp_metrics(mol, comp, cut_edges, ca_set=ca_set)

        if len(resid_set) >= 2 or len(resid_set_aug) >= 2:
            # standard multi-residue staple
            staple_comps.append(comp)
            continue

        # ----- SINGLE-RESIDUE PROMOTION RULE (mono-root size-only) -----
        # Apply SINGLE_ROOT_PROMOTE_MIN_SIZE ONLY to mono-rooted (exactly one CA-root) components.
        promote = (m["size"] >= get_single_root_promote_min_size())

        if promote and len(resid_set) == 1 and len(roots_in_comp) == 1:
            single_root_promote.append((idx, comp, roots_in_comp, sorted(resid_set)))
            _dbg_chain(f"[DBG staple]   PROMOTE mono-root comp#{idx} size={m['size']} threshold={get_single_root_promote_min_size()} resid_set={sorted(resid_set)}")

    # Merge single-root promotions
    for _, comp, _, _ in single_root_promote:
        staple_comps.append(comp)

    # For each staple component, carve out linker-only core

    staple_smiles_list = []
    staple_core_atoms = set()
    staple_component_atoms = set()  # All atoms that belong to any promoted staple component
    starred_positions = set()

    for comp in staple_comps:

        roots_here = [r for r in comp if r in root_to_pos]
        resids = sorted({root_to_pos[r] for r in roots_here})
        _dbg_chain(f"[DBG staple] promote comp: roots={roots_here} resid_set={resids}")

        # Extra diagnostics: for each participating residue, show its CA and side-roots that appear in this component
        for resid in resids:
            ca_i = pos_to_ca.get(resid)
            if ca_i is not None:
                roots_for_res = [r for r in roots_here if root_to_pos.get(r) == resid]
                _dbg_chain(f"[DBG staple]   resid {resid} CA={_atom_desc(mol, ca_i)} roots_in_comp={roots_for_res}")

        staple_component_atoms.update(comp)  # record the entire promoted component

        comp_set = set(comp)
        # adjacency restricted to comp (cut edges already excluded)
        adj = defaultdict(list)
        for i in comp:
            for nb in mol.GetAtomWithIdx(i).GetNeighbors():
                j = nb.GetIdx()
                if j in comp_set and tuple(sorted((i, j))) not in cut_edges:
                    adj[i].append(j)

        roots_here = [r for r in comp if r in root_to_pos]
        for r in roots_here:
            starred_positions.add(root_to_pos[r])

        # Also star residues if this staple component touches their backbone N or carbonyl (C or O).
        comp_set = set(comp)
        for i in comp:
            # If the carbonyl oxygen itself is part of the component (O-anchored), star directly
            if i in ocarb_to_pos:
                starred_positions.add(ocarb_to_pos[i])
            ai = mol.GetAtomWithIdx(i)
            for nb in ai.GetNeighbors():
                j = nb.GetIdx()
                if j in n_to_pos:        # N-anchored staple (backbone N is blocked, but neighbors touch)
                    starred_positions.add(n_to_pos[j])
                if j in ccarb_to_pos:    # C=O carbonyl carbon anchored staple
                    starred_positions.add(ccarb_to_pos[j])
                if j in ocarb_to_pos:    # carbonyl oxygen anchored staple via adjacency
                    starred_positions.add(ocarb_to_pos[j])

        # --- anchor selection with hetero preference (even if one bond farther) ---
        tails_to_remove = set()
        # Guard atoms on the staple side of the chosen anchor that we must keep in the core
        must_keep_in_core = set()

        def _is_guanidinium_atom(idx: int) -> bool:
            a = mol.GetAtomWithIdx(idx)
            # central sp2 carbon with >= 2 nitrogens
            if a.GetAtomicNum() == 6 and a.GetHybridization() == HT.SP2:
                n_count = sum(1 for x in a.GetNeighbors() if x.GetAtomicNum() == 7)
                if n_count >= 2:
                    return True
            # nitrogens directly attached to such a carbon
            if a.GetAtomicNum() == 7:
                for nb in a.GetNeighbors():
                    if nb.GetAtomicNum() == 6 and nb.GetHybridization() == HT.SP2:
                        n_count = sum(1 for x in nb.GetNeighbors() if x.GetAtomicNum() == 7)
                        if n_count >= 2:
                            return True
            return False

        def _is_histidine_ring_atom(idx: int) -> bool:
            a = mol.GetAtomWithIdx(idx)
            if not a.GetIsAromatic():
                return False
            if a.GetAtomicNum() not in (6, 7):
                return False
            # in a 5-membered ring containing an aromatic N
            for ring in ringinfo.AtomRings():
                if len(ring) == 5 and idx in ring:
                    if any(mol.GetAtomWithIdx(i).GetAtomicNum() == 7 and mol.GetAtomWithIdx(i).GetIsAromatic() for i in ring):
                        return True
            return False

        def _anchor_priority(idx: int):
            a = mol.GetAtomWithIdx(idx)
            Z = a.GetAtomicNum()
            if Z in (7, 8, 16):  # N, O, S
                return (0, idx)
            if (not a.GetIsAromatic()) and a.GetHybridization() in (HT.SP, HT.SP2):
                return (1, idx)
            return (2, idx)

        def _is_hetero(idx: int) -> bool:
            return mol.GetAtomWithIdx(idx).GetAtomicNum() in (7, 8, 16)
        
        for r in roots_here:
            # BFS: collect anchors at nearest level L; allow scanning to L+1
            q = deque([(r, 0)])
            seen = {r}
            anchors_by_level = defaultdict(list)
            found_level = None

            while q:
                u, d = q.popleft()
                if u != r and _is_anchor_like_atom(mol.GetAtomWithIdx(u)):
                    anchors_by_level[d].append(u)
                    if found_level is None:
                        found_level = d
                # once L is known, don't expand beyond L+1
                if found_level is not None and d >= found_level + 1:
                    continue
                for v in adj[u]:
                    if v not in seen:
                        seen.add(v)
                        q.append((v, d + 1))

            # Diagnostics: summarize anchors by nearest level (after BFS)
            if found_level is not None:
                snap = {lev: anchors_by_level[lev] for lev in sorted(anchors_by_level.keys()) if lev <= found_level + 1}
                _dbg_chain(f"[DBG staple]   root {_atom_desc(mol, r)} nearest_anchor_level={found_level} anchors_snapshot={snap}")
            else:
                _dbg_chain(f"[DBG staple]   root {_atom_desc(mol, r)} found_level=None (no anchors), adj[r]={adj.get(r, [])}")

            # Choose anchor: prefer hetero at L; else hetero at L+1; else any at L; else fallback
            if found_level is None:
                anchor = adj[r][0] if adj[r] else r
            else:
                L = found_level
                cands_L = anchors_by_level[L]
                hetero_L = [i for i in cands_L if _is_hetero(i)]
                if hetero_L:
                    cands = hetero_L
                else:
                    cands_L1 = anchors_by_level.get(L + 1, [])
                    hetero_L1 = [i for i in cands_L1 if _is_hetero(i)]
                    cands = hetero_L1 if hetero_L1 else cands_L
                cands.sort(key=_anchor_priority)
                anchor = cands[0]

                # --- Arg-specific safety: prefer guanidinium central carbon over N ---
                a = mol.GetAtomWithIdx(anchor)
                if a.GetAtomicNum() == 7:
                    # Check immediate neighbors for a guanidinium-like center: sp2 carbon with >= 2 N neighbors
                    for nb in a.GetNeighbors():
                        if nb.GetAtomicNum() == 6 and nb.GetHybridization() == HT.SP2:
                            n_count = sum(1 for x in nb.GetNeighbors() if x.GetAtomicNum() == 7)
                            if n_count >= 2:
                                anchor = nb.GetIdx()
                                break
                # --- end Arg safety ---
                
                # --- His-specific safety: if anchor is in a 5-membered aromatic N ring (imidazole-like),
                # push anchor one bond toward the linker (outside the ring) if possible.
                ring_hit = None
                if mol.GetAtomWithIdx(anchor).GetIsAromatic():
                    for ring in ringinfo.AtomRings():
                        if anchor in ring and len(ring) == 5:
                            if any(mol.GetAtomWithIdx(i).GetAtomicNum() == 7 and mol.GetAtomWithIdx(i).GetIsAromatic() for i in ring):
                                ring_hit = set(ring)
                                break
                if ring_hit is not None:
                    for nb in mol.GetAtomWithIdx(anchor).GetNeighbors():
                        j = nb.GetIdx()
                        # choose a neighbor that belongs to the staple component adjacency but is *not* in the ring
                        if j in adj.get(anchor, []) and j not in ring_hit:
                            anchor = j
                            break
                # --- end His safety ---

                # Diagnostics: final chosen anchor for this root
                aobj = mol.GetAtomWithIdx(anchor)
                _dbg_chain(f"[DBG staple]   chosen_anchor={_atom_desc(mol, anchor)} Z={aobj.GetAtomicNum()} aromatic={aobj.GetIsAromatic()} hyb={aobj.GetHybridization()}")
                
            # Remove region reachable from r without passing through the chosen anchor
            blocked_anchor = {anchor}
            region = set()
            q2 = deque([r])
            while q2:
                u = q2.popleft()
                if u in region or u in blocked_anchor:
                    continue
                region.add(u)
                for v in adj[u]:
                    if v not in region and v not in blocked_anchor:
                        q2.append(v)

            tails_to_remove.update(region)
            tails_to_remove.add(anchor)

            # Diagnostics: region-to-remove from this root up to anchor (exclusive), plus anchor itself
            resid = root_to_pos.get(r)
            ca_i = pos_to_ca.get(resid) if resid is not None else None
            # Compute the residue's entire side (without backbone) for overlap report
            try:
                side_all = set(sidechain_atom_indices(mol, ca_i)) if ca_i is not None else set()
            except Exception:
                side_all = set()
            overlap_with_side = sorted(region & side_all)
            _dbg_chain(f"[DBG staple]   remove_region_n={len(region)} overlap_with_res{resid}_side_n={len(overlap_with_side)} "
                       f"overlap_atoms={overlap_with_side} + anchor={anchor}")

            # Record staple-side neighbors of the anchor as core guards
            try:
                anchor_neighbors = [j for j in adj.get(anchor, [])]
            except Exception:
                anchor_neighbors = []
            for nb in anchor_neighbors:
                if nb not in region and nb not in tails_to_remove:
                    must_keep_in_core.add(nb)

        # --- end anchor selection ---

        # Core = comp minus removed tails/anchors
        core = [a for a in comp if a not in tails_to_remove]
        # Ensure the guard atoms near the anchor remain in the core to block residue-side traversal
        core_set = set(core)
        core_set.update(must_keep_in_core)
        core = sorted(core_set)
        
        # --- PROTECT AA MOTIFS (Arg guanidinium, 5-membered aromatic N rings) ---
        core_set = set(core)

        # 1) Drop ANY guanidinium atoms from the core (central C and its directly bound Ns)
        core_set -= {i for i in list(core_set) if _is_guanidinium_atom(i)}

        # 2) Drop ALL atoms of any 5-membered aromatic ring that contains an aromatic N
        rings5 = [set(r) for r in ringinfo.AtomRings()
                  if len(r) == 5 and any(mol.GetAtomWithIdx(i).GetAtomicNum() == 7 and mol.GetAtomWithIdx(i).GetIsAromatic() for i in r)]
        for rset in rings5:
            # only if this ring is part of the current staple component
            if rset & set(comp):
                core_set -= rset

        # 3) (Optional) keep the short-range guard near each root (<=2 bonds)
        protected = set()
        for r in roots_here:
            q = deque([(r, 0)])
            seen = {r}
            while q:
                u, d = q.popleft()
                if d > 2:
                    continue
                if u in core_set and (_is_guanidinium_atom(u) or _is_histidine_ring_atom(u)):
                    protected.add(u)
                for v in adj[u]:
                    if v not in seen:
                        seen.add(v)
                        q.append((v, d + 1))

        core_set.difference_update(protected)
        core = sorted(core_set)
        # --- end protection block ---
        
        # Prune atoms that are isolated within the core subgraph (degree 0),
        # respecting the same cut-edge rules used to build components.
        core_set = set(core)
        changed = True
        while changed:
            changed = False
            to_drop = []
            for i in list(core_set):
                deg = 0
                ai = mol.GetAtomWithIdx(i)
                for nb in ai.GetNeighbors():
                    j = nb.GetIdx()
                    if j in core_set and tuple(sorted((i, j))) not in cut_edges:
                        deg += 1
                        if deg:
                            break
                # Never drop explicit guard atoms
                if i in must_keep_in_core:
                    continue
                if deg == 0:
                    to_drop.append(i)
            if to_drop:
                for i in to_drop:
                    core_set.remove(i)
                changed = True

        core = sorted(core_set)

        # --- Fallback: ensure non-empty core for promoted single-root components ---
        if not core:
            _dbg_chain("[DBG staple]   core empty after carving; applying fallback")
            tentative = [a for a in comp if a not in tails_to_remove]
            core = tentative if tentative else comp[:]
        # --- end fallback ---

        # Update AFTER fallback so the set includes fallback atoms
        staple_core_atoms.update(core)

        core_smi = frag_smiles(mol, core, root_idx=None, isomeric=True)
        staple_smiles_list.append(core_smi)
        
        _dbg_chain(f"[DBG staple]   core_atoms_n={len(core)} tails_removed_n={len(tails_to_remove)}")
        _dbg_chain(f"[DBG staple]   core_smiles={core_smi}")
        _dbg_chain(f"[DBG staple]   comp_done")


    _dbg_chain(f"[DBG staple] SUMMARY core_atoms_total={len(staple_core_atoms)} component_atoms_total={len(staple_component_atoms)}")

    return starred_positions, staple_smiles_list, staple_core_atoms, staple_component_atoms

# ---------- Canonical key (local side up to anchor; never enters core) ----------

def side_atoms_excluding_core(mol, ca_idx, staple_core_atoms=None, staple_exclude_atoms=None):

    """Return the set of side-chain atom indices reachable from C-alpha without entering staple core."""
    staple_core_atoms = set(staple_core_atoms or [])

    staple_exclude_atoms = set(staple_exclude_atoms or [])
    # Union of all atoms we must avoid entering
    staple_block = staple_core_atoms | staple_exclude_atoms


    ca = mol.GetAtomWithIdx(ca_idx)
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
    blocked = {ca_idx}
    if n_prev is not None: blocked.add(n_prev)
    if c_carbonyl is not None: blocked.add(c_carbonyl)

    roots = [nb.GetIdx() for nb in ca.GetNeighbors()
             if nb.GetIdx() not in blocked and nb.GetAtomicNum() != 1]
    side = set()
    dq = deque(roots)
    seen = set(roots)
    while dq:
        i = dq.pop()
        if i in staple_block:
            continue
        side.add(i)
        ai = mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j in seen or j in blocked or mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                continue
            seen.add(j)
            dq.append(j)
    return side

# ---------- Annotate ----------

def annotate_peptide(smiles):
    """
    Canonical-free peptide annotation:
    - Assumes only alpha-amino-acid topology (C-alpha has N and a SINGLE-bonded carbonyl C).
    - Extracts residue fragments directly from the peptide graph (preserves all stereo).
    - Ensures each residue fragment presents as a free acid by capping backbone carbonyl to OH if needed.
    - Detects staples and marks starred positions.
    - Retains best-effort 1-/3-letter code classification for labels ONLY (never used to rebuild).
    """
    mol = Chem.MolFromSmiles(smiles)
    LOGGER.debug("[DBG ann] input SMILES=%s", smiles)
    if mol is None:
        raise ValueError("Invalid SMILES input")
    try:
        Chem.SanitizeMol(mol)
    except Exception as e:
        raise ValueError(f"RDKit sanitize error for input SMILES: {smiles}\n{e}")

    ca_order = find_peptide_chain_order(mol)

    starred_positions, staple_smiles_list, staple_core_atoms, staple_component_atoms = detect_staples(mol, ca_order)

    LOGGER.debug("[DBG ann] chain order CA indices: %s", ca_order)

    results = []
    for pos, ca_idx in enumerate(ca_order, start=1):
        # Diagnostics: per-residue before classification
        cip_here = get_original_ca_cip(mol, ca_idx)
        LOGGER.debug("[DBG ann] pos=%d ca_idx=%d CIP_at_CA=%s", pos, ca_idx, cip_here)

        # Build residue fragment directly from the peptide graph (no templates):
        #   res_atoms = C-alpha + side chain (excluding staple core) + backbone N + backbone carbonyl C + its O atoms (+ explicit Hs)

        side_full = set(sidechain_atom_indices(mol, ca_idx))

        n_subs = n_substituent_components(
            mol, ca_idx,
            side_set=side_full,
            staple_atoms=staple_core_atoms
        )

        n_sub_count = len(n_subs)

        side_atoms = side_atoms_excluding_core(
            mol, ca_idx,
            staple_core_atoms=staple_core_atoms
        )

        # Extra safety: prevent staple atoms directly attached to protected 5-membered aromatic N rings
        try:
            ringinfo = mol.GetRingInfo()
            rings5 = [set(r) for r in ringinfo.AtomRings()
                      if len(r) == 5 and any(mol.GetAtomWithIdx(i).GetAtomicNum() == 7 and mol.GetAtomWithIdx(i).GetIsAromatic() for i in r)]
            # Only consider rings that belong to this residue side
            side_set_all = set(side_full)
            protected_rings = [r for r in rings5 if (r & side_set_all)]
            if protected_rings:
                block = set()
                comp_atoms = set(staple_component_atoms or [])
                for rset in protected_rings:
                    for i in rset:
                        ai = mol.GetAtomWithIdx(i)
                        # Only consider aromatic ring nitrogens
                        if ai.GetAtomicNum() != 7 or not ai.GetIsAromatic():
                            continue
                        for nb in ai.GetNeighbors():
                            j = nb.GetIdx()
                            # neighbor that is in a staple component, not part of the ring itself,
                            # and is a non-aromatic carbon (likely staple-side substituent)
                            if j in comp_atoms and j not in rset:
                                if mol.GetAtomWithIdx(j).GetAtomicNum() == 6 and not mol.GetAtomWithIdx(j).GetIsAromatic():
                                    block.add(j)
                if block:
                    side_atoms = [a for a in side_atoms if a not in block]
        except Exception:
            pass

        # Diagnostics: which side atoms were excluded (and why)
        excluded = sorted(side_full - set(side_atoms))
        excl_core = sorted(set(excluded) & set(staple_core_atoms))
        excl_comp = sorted(set(excluded) & set(staple_component_atoms))
        _dbg_chain(f"[DBG res] pos={pos} excluded_n={len(excluded)} "
                   f"(in_core={len(excl_core)} in_component={len(excl_comp)}) excluded_atoms={excluded}")

        _dbg_chain(f"[DBG res] pos={pos} CA={ca_idx} side_full_n={len(side_full)} side_n={len(side_atoms)} n_subs={n_sub_count}")
        if n_sub_count:
            sizes = [len(x) for x in n_subs]
            _dbg_chain(f"[DBG res] pos={pos} N-sub component sizes={sizes}")

        res_atoms = {ca_idx, *side_atoms}

        n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_idx)
        if n_prev is not None:

            # ALSO include all atoms from N-substituent components so N-alkyl/aryls are preserved
            for comp in (n_subs or []):
                for aidx in comp:
                    res_atoms.add(aidx)
            res_atoms.add(n_prev)

        if c_carbonyl is not None:
            res_atoms.add(c_carbonyl)
            cC = mol.GetAtomWithIdx(c_carbonyl)
            for nb in cC.GetNeighbors():
                if nb.GetAtomicNum() == 8:
                    res_atoms.add(nb.GetIdx())
                    # include explicit H on that oxygen if present
                    for nb2 in nb.GetNeighbors():
                        if nb2.GetAtomicNum() == 1:
                            res_atoms.add(nb2.GetIdx())

    # --- Preserve only the canonical proline-like 5-membered N-C-alpha ring.
        # Avoid pulling macrocycles / large rings into the residue fragment.
        try:
            if n_prev is not None and is_proline_residue(mol, ca_idx):
                ringinfo = mol.GetRingInfo()
                for ring in ringinfo.AtomRings():
                    if len(ring) == 5 and (ca_idx in ring) and (n_prev in ring):
                        # Extra safety: do not include any other residue C-alpha in this ring
                        if not any((i != ca_idx and is_ca(mol.GetAtomWithIdx(i), mol)) for i in ring):
                            res_atoms.update(ring)
                        break  # only need the proline ring
        except Exception:
            pass

        # Extract fragment as a sanitized sub-molecule; restore heteroaromatic [nH] where needed;
        # then ensure backbone carbonyl is presented as -C(=O)O in the sub-mol before SMILES.
        def _sum_charge(m):
            q = 0
            for a in m.GetAtoms():
                try:
                    q += int(a.GetFormalCharge())
                except Exception:
                    pass
            return int(q)

        def _add_h_on_n(m, n_idx):
            rw = Chem.RWMol(m)
            try:
                h_idx = rw.AddAtom(Chem.Atom(1))
                rw.AddBond(int(n_idx), int(h_idx), Chem.BondType.SINGLE)
                out = rw.GetMol()
                Chem.SanitizeMol(out)
                return out
            except Exception:
                try:
                    out = rw.GetMol()
                    Chem.SanitizeMol(out)
                    return out
                except Exception:
                    return None

        def _cap_carboxyl_in_mol(m):
            try:
                cas = [a.GetIdx() for a in m.GetAtoms() if is_ca(a, m)]
                if not cas:
                    return m
                ca_local = cas[0]
                n_prev, c_carb = get_backbone_neighbors_of_ca(m, ca_local)
                if c_carb is None:
                    return m
                # Count O neighbors on carbonyl C
                o_nei = []
                cA = m.GetAtomWithIdx(c_carb)
                for nb in cA.GetNeighbors():
                    if nb.GetAtomicNum() == 8:
                        o_nei.append(nb.GetIdx())
                if len(o_nei) >= 2:
                    return m
                if len(o_nei) == 1:
                    rw = Chem.RWMol(m)
                    new_o = rw.AddAtom(Chem.Atom(8))
                    rw.AddBond(c_carb, new_o, Chem.BondType.SINGLE)
                    try:
                        out = rw.GetMol()
                        Chem.SanitizeMol(out)
                        return out
                    except Exception:
                        try:
                            out = rw.GetMol()
                            return out
                        except Exception:
                            return m
            except Exception:
                return m

        full_smiles = ""
        try:
            bonds_in = []
            res_set = set(res_atoms)
            for b in mol.GetBonds():
                i = b.GetBeginAtomIdx(); j = b.GetEndAtomIdx()
                if i in res_set and j in res_set:
                    bonds_in.append(b.GetIdx())
            if bonds_in:
                sub = Chem.PathToSubmol(mol, bonds_in)
            else:
                sub = Chem.RWMol(Chem.MolFromSmiles(""))
            # Restore [nH] on five-member heteroaromatic rings when appropriate
            try:
                ringinfo_sub = sub.GetRingInfo()
                def _has_bracket_nh(mol_obj):
                    try:
                        s = Chem.MolToSmiles(mol_obj, isomericSmiles=True, canonical=True)
                        return '[nH]' in s
                    except Exception:
                        return False
                def _re_arom(mol_obj):
                    try:
                        SF = Chem.SanitizeFlags
                        Chem.SanitizeMol(mol_obj, sanitizeOps=SF.SANITIZE_FINDRINGS | SF.SANITIZE_SETAROMATICITY | SF.SANITIZE_ADJUSTHS)
                    except Exception:
                        pass
                    return mol_obj
                for ring in ringinfo_sub.AtomRings():
                    if len(ring) != 5:
                        continue
                    n_in = [i for i in ring if sub.GetAtomWithIdx(i).GetAtomicNum() == 7]
                    if not n_in:
                        continue
                    if len(n_in) == 1:
                        cand = n_in[0]
                        sub2 = _add_h_on_n(sub, cand)
                        sub2 = _re_arom(sub2) if sub2 is not None else None
                        if sub2 is not None and _has_bracket_nh(sub2):
                            sub = sub2
                    else:
                        best = None; best_q = None; best_has = False
                        for cand in n_in:
                            sub2 = _add_h_on_n(sub, cand)
                            if sub2 is None:
                                continue
                            sub2 = _re_arom(sub2)
                            q = _sum_charge(sub2)
                            has = _has_bracket_nh(sub2)
                            if best is None or (not best_has and has) or (has == best_has and abs(q) < abs(best_q)):
                                best, best_q, best_has = sub2, q, has
                        if best is not None and (best_has or True):
                            sub = best
            except Exception:
                pass
            # Ensure free-acid OH on backbone carbonyl within sub-mol (avoid string parse)
            sub = _cap_carboxyl_in_mol(sub)
            try:
                Chem.SanitizeMol(sub)
            except Exception:
                pass
            full_smiles = Chem.MolToSmiles(sub, isomericSmiles=True, canonical=True)
        except Exception:
            # Fallback to fragment SMILES + string-based cap
            full_smiles = frag_smiles(mol, sorted(res_atoms), root_idx=ca_idx, isomeric=True)
            full_smiles = _cap_backbone_carboxyl_to_OH(full_smiles)

        # Final safety: if the residue string appears to contain a five-member azole without [nH],
        # try a minimal string correction on the azole N, only if needed and only when RDKit cannot parse it.
        try:
            mt = Chem.MolFromSmiles(full_smiles)
        except Exception:
            mt = None
        if mt is None and ('n1' in full_smiles or 'cnc' in full_smiles):
            import re
            s0 = full_smiles
            s1 = s0
            # Case A: terminal ring closure like ...n1 -> ...[nH]1 (choose last occurrence)
            idx = s1.rfind('n1')
            if idx != -1:
                s1 = s1[:idx] + '[nH]' + s1[idx+1:]
            # Case B: fused indole-like ...cnc2 -> ...c[nH]c2 (first occurrence only)
            if 'c[nH]c' not in s1:
                s1 = re.sub(r'(c1c)nc(\d)', r'\1[nH]c\2', s1, count=1)
            try:
                mfix = Chem.MolFromSmiles(s1)
                if mfix is not None:
                    full_smiles = Chem.MolToSmiles(mfix, isomericSmiles=True, canonical=True)
            except Exception:
                pass

        # ---- Labeling: CSV-only, no heuristics, no D/L, keep star on 1-letter if stapled ----
        one, three, fullname = "X", "Unt", "Unnatural (no reference match)"
        try:
            m_ref = Chem.MolFromSmiles(full_smiles)
            if m_ref is not None:
                # Tautomer-invariant, stereo-sensitive lookup
                m_norm = _tautomer_canonical_mol(m_ref)
                try:
                    key_iso = Chem.MolToSmiles(m_norm, isomericSmiles=True, canonical=True)
                except Exception:
                    key_iso = None
                hit = AA_REFERENCE_DB.get(key_iso) if key_iso else None
                # Fallback: stereo-insensitive lookup to avoid D/L mismatches for label purposes
                if not hit:
                    try:
                        m_ns = Chem.Mol(m_norm)
                        Chem.RemoveStereochemistry(m_ns)
                        key_ns = Chem.MolToSmiles(m_ns, isomericSmiles=False, canonical=True)
                        hit = AA_REFERENCE_DB_NOSTEREO.get(key_ns)
                    except Exception:
                        hit = None
                # Heuristic fallback: recognize histidine imidazole regardless of tautomer
                if not hit:
                    try:
                        ri = m_norm.GetRingInfo()
                        for ring in ri.AtomRings():
                            if len(ring) != 5:
                                continue
                            n_in = [i for i in ring if m_norm.GetAtomWithIdx(i).GetAtomicNum() == 7]
                            if len(n_in) < 2:
                                continue
                            # any ring N with at least one H attached -> [nH]
                            has_nh = any(m_norm.GetAtomWithIdx(i).GetTotalNumHs() > 0 for i in n_in)
                            if has_nh:
                                hit = ("H", "His")
                                break
                    except Exception:
                        pass
                if hit:
                    ref_one, ref_three = hit
                    one = ref_one or "X"
                    three = (ref_three or "Unt")
                    fullname = "Reference match (peptides_aa_references.csv)"
        except Exception:
            pass

        # Preserve staple mark as a star on the 1-letter code only
        if pos in starred_positions:
            one = one + "*"
            three = three + "*"

        # MIXED view: use 1-letter unless it's exactly 'X' (ignoring the trailing star), else use 3-letter
        base_one = one[:-1] if one.endswith("*") else one
        mixed = one if base_one != "X" else three

        # The display should preserve ALL stereo (alpha, beta, gamma ...)
        display_smiles = full_smiles
        ca_cip_here = cip_here or "?"

        LOGGER.debug("[DBG ann] pos=%d label(one=%s, three=%s) source=CSV_only full_smiles=%s", pos, one, three, full_smiles)

        results.append({
            "position": pos,
            "one": one,
            "three": three,
            "mixed": mixed,
            "name": fullname,
            "smiles": full_smiles,            # full chemistry as drawn (capped to COOH if needed)
            "smiles_display": display_smiles, # identical; keep all stereo visible
            "ca_idx": ca_idx,
            "ca_cip": ca_cip_here,            # show only C-alpha CIP
        })

    return results, staple_smiles_list
__all__ = ["annotate_peptide", "enable_debug_logging", "get_log_file_path"]
 
# -------------------- Terminal caps detection --------------------

# Editable caps/token configuration (priority order defines deterministic output)
CAP_TOKENS_ORDER = [
    "Me", "Et", "n-Pr", "i-Pr", "n-Bu", "s-Bu", "t-Bu", "Bn", "Ph"
]

def _tok_priority(tok: str) -> int:
    try:
        return CAP_TOKENS_ORDER.index(tok)
    except ValueError:
        return len(CAP_TOKENS_ORDER)

def _collapse_tokens(tokens):
    """Return list like ["Me", "Me", "Et"] -> ordered display segments ["[Me]2", "[Et]"]
    (without the leading N/O/S); assume tokens are already validated.
    """
    counts = {}
    for t in tokens:
        counts[t] = counts.get(t, 0) + 1
    ordered = sorted(counts.items(), key=lambda kv: _tok_priority(kv[0]))
    out = []
    for t, c in ordered:
        if c == 1:
            out.append(f"[{t}]")
        else:
            out.append(f"[{t}]{c}")
    return out

def _fmt_n_label(prefix: str, tokens, plus: bool = False) -> str:
    tail = ''.join(_collapse_tokens(tokens)) if tokens else ''
    return f"{prefix}{tail}{'+' if plus else ''}"

def _is_aromatic(atom):
    return bool(atom.GetIsAromatic())

def _heavy_neighbors(mol, idx, exclude: set | None = None):
    exclude = exclude or set()
    out = []
    ai = mol.GetAtomWithIdx(idx)
    for nb in ai.GetNeighbors():
        j = nb.GetIdx()
        if j in exclude:
            continue
        if mol.GetAtomWithIdx(j).GetAtomicNum() != 1:
            out.append(j)
    return out

def _is_ch3(mol, c_idx, exclude: set | None = None) -> bool:
    a = mol.GetAtomWithIdx(c_idx)
    if a.GetAtomicNum() != 6:
        return False
    nbs = _heavy_neighbors(mol, c_idx, exclude)
    # Zero (when excluding the anchor) or one heavy neighbor total, rest Hs -> CH3
    if len(nbs) > 1:
        return False
    try:
        return a.GetTotalNumHs() >= 3
    except Exception:
        return False

def _linear_chain_len_to_terminal_me(mol, start_idx, prev_idx) -> int:
    """Walk a linear carbon chain from start_idx (carbon) avoiding prev_idx
    until a terminal CH3 is found without branching; return number of carbons including start..terminal.
    Return 0 if branching encountered.
    """
    length = 1
    cur = start_idx
    prev = prev_idx
    while True:
        # neighbors excluding prev
        nbs = [j for j in _heavy_neighbors(mol, cur, {prev}) if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]
        if len(nbs) == 0:
            # terminal at current
            return length if _is_ch3(mol, cur, {prev}) else 0
        if len(nbs) > 1:
            return 0  # branching
        nxt = nbs[0]
        # Check if next is terminal CH3
        if _is_ch3(mol, nxt, {cur}):
            return length + 1
        # ensure no branching further
        if len([j for j in _heavy_neighbors(mol, nxt, {cur}) if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]) != 1:
            return 0
        prev, cur = cur, nxt
        length += 1

def _detect_simple_token_for_anchor(mol, anchor_idx, sub_idx) -> str | None:
    """Detect substituent token attached at sub_idx to anchor atom (N/O/S).
    Returns one of CAP_TOKENS_ORDER tokens or None if unknown.
    Heuristics cover: Me, Et, n-Pr, i-Pr, n-Bu, s-Bu, t-Bu, Bn, Ph.
    """
    a = mol.GetAtomWithIdx(sub_idx)
    if a.GetAtomicNum() == 6:
        # Aromatic directly -> Ph (prefer Bn check below if CH2-Ph)
        if _is_aromatic(a):
            return "Ph"

        nbs_no_anchor = _heavy_neighbors(mol, sub_idx, {anchor_idx})

        # Benzyl: CH2 attached to aromatic
        if a.GetTotalNumHs() >= 2:
            for j in nbs_no_anchor:
                if mol.GetAtomWithIdx(j).GetAtomicNum() == 6 and _is_aromatic(mol.GetAtomWithIdx(j)):
                    return "Bn"

        # t-Bu: carbon attached to three CH3 carbons
        if len([j for j in nbs_no_anchor if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]) == 3 and a.GetTotalNumHs() == 0:
            cjs = [j for j in nbs_no_anchor if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]
            if all(_is_ch3(mol, j, {sub_idx}) for j in cjs):
                return "t-Bu"

        # i-Pr: carbon attached to two CH3 carbons (and possibly one H)
        cjs = [j for j in nbs_no_anchor if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]
        if len(cjs) == 2 and sum(1 for j in cjs if _is_ch3(mol, j, {sub_idx})) == 2:
            return "i-Pr"

        # Me: terminal CH3 directly
        if _is_ch3(mol, sub_idx, {anchor_idx}):
            return "Me"

        # Et: CH2-CH3
        if a.GetTotalNumHs() >= 2:
            cjs = [j for j in nbs_no_anchor if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]
            if len(cjs) == 1 and _is_ch3(mol, cjs[0], {sub_idx}):
                return "Et"

        # n-Pr / n-Bu via linear unbranched chain length
        if len([j for j in nbs_no_anchor if mol.GetAtomWithIdx(j).GetAtomicNum() == 6]) == 1:
            chain = _linear_chain_len_to_terminal_me(mol, sub_idx, anchor_idx)
            if chain == 3:
                return "n-Pr"
            if chain == 4:
                return "n-Bu"

        # s-Bu: central CH attached to one CH3 and one Et chain
        if len(cjs) == 2 and a.GetTotalNumHs() == 1:
            ch3s = [j for j in cjs if _is_ch3(mol, j, {sub_idx})]
            others = [j for j in cjs if j not in ch3s]
            if len(ch3s) == 1 and len(others) == 1:
                # other should be CH2-CH3
                other = others[0]
                if _linear_chain_len_to_terminal_me(mol, other, sub_idx) == 3:
                    return "s-Bu"

    return None

def _bfs_from_seeds(mol, seeds: list[int], blocked: set[int]) -> set[int]:
    seen = set()
    q = deque(seeds)
    while q:
        i = q.popleft()
        if i in seen or i in blocked:
            continue
        if mol.GetAtomWithIdx(i).GetAtomicNum() == 1:
            continue
        seen.add(i)
        ai = mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j not in seen and j not in blocked:
                q.append(j)
    return seen

def _formula_for_atoms(mol, atoms: set[int]) -> str:
    if not atoms:
        return ""
    try:
        smi = Chem.MolFragmentToSmiles(mol, atoms, isomericSmiles=False, canonical=True)
        m = Chem.MolFromSmiles(smi)
        if m is None:
            return ""
        return rdMolDescriptors.CalcMolFormula(m)
    except Exception:
        return ""

def _amide_acyl_token(mol, c_amide_idx, n_idx) -> str | None:
    """Classify acyl token on an amide carbonyl carbon bound to N (n_idx).
    Recognizes Boc, Cbz, Fmoc, Ac. Returns first matching token; None if unknown.
    """
    cC = mol.GetAtomWithIdx(c_amide_idx)
    # Boc/Cbz/Fmoc via O-R arm
    o_singles = []
    for nb in cC.GetNeighbors():
        if nb.GetAtomicNum() == 8:
            b = mol.GetBondBetweenAtoms(c_amide_idx, nb.GetIdx())
            if b and b.GetBondType() == Chem.BondType.SINGLE:
                o_singles.append(nb.GetIdx())
    for oidx in o_singles:
        # neighbor beyond carbonyl
        for j in _heavy_neighbors(mol, oidx, {c_amide_idx}):
            aj = mol.GetAtomWithIdx(j)
            if aj.GetAtomicNum() != 6:
                continue
            # Boc: O-C(tBu)
            if _detect_simple_token_for_anchor(mol, oidx, j) == "t-Bu":
                return "Boc"
            # Cbz vs Fmoc: O-CH2-Ar
            if aj.GetTotalNumHs() >= 2:
                for k in _heavy_neighbors(mol, j, {oidx}):
                    ak = mol.GetAtomWithIdx(k)
                    if ak.GetAtomicNum() == 6 and _is_aromatic(ak):
                        # Fmoc (approx): fused/aromatic hub (>=3 aromatic neighbors)
                        arom_nei = sum(1 for t in _heavy_neighbors(mol, k, {j}) if mol.GetAtomWithIdx(t).GetIsAromatic())
                        if arom_nei >= 3:
                            return "Fmoc"
                        return "Cbz"
    # Ac: carbonyl C single-bond to methyl carbon (besides N and O)
    for nb in cC.GetNeighbors():
        if nb.GetIdx() == n_idx:
            continue
        if nb.GetAtomicNum() == 6:
            if _is_ch3(mol, nb.GetIdx(), {c_amide_idx}):
                return "Ac"
    return None

def _compose_n_sub_tokens_with_atoms(mol, n_idx, exclude_atoms: set):
    """Return list of (token, neighbor_atom_idx) for substituents on a nitrogen.
    If any substituent cannot be tokenized, return None to trigger fallback category.
    """
    pairs = []
    for j in _heavy_neighbors(mol, n_idx, exclude_atoms):
        t = _detect_simple_token_for_anchor(mol, n_idx, j)
        if not t:
            return None
        pairs.append((t, j))
    return pairs

def _reaches_other_ca(mol, seeds: list[int], blocked: set[int], ca_set: set[int], exclude_ca: int) -> bool:
    """Return True if a BFS from seeds (avoiding 'blocked') reaches any CA other than 'exclude_ca'."""
    try:
        atoms = _bfs_from_seeds(mol, seeds, blocked=blocked)
    except Exception:
        atoms = set()
    for i in atoms:
        if i != exclude_ca and i in ca_set:
            return True
    return False

def _n_term_label(mol, ca_first_idx, ca_set: set[int] | None = None, res_backbone_carb_set: set[int] | None = None) -> str:
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_first_idx)
    if n_prev is None:
        return ""
    aN = mol.GetAtomWithIdx(n_prev)

    # Is N quaternary (formal +)?
    plus = (aN.GetFormalCharge() > 0)

    # Amide? (N single-bonded to a carbonyl carbon that is not the residue's carbonyl)
    amide_pairs = []
    for nb in aN.GetNeighbors():
        if nb.GetAtomicNum() != 6:
            continue
        b = mol.GetBondBetweenAtoms(n_prev, nb.GetIdx())
        if not b or b.GetBondType() != Chem.BondType.SINGLE:
            continue
        if is_carbonyl_c(nb, mol):
            amide_pairs.append(nb.GetIdx())

    if amide_pairs:
        cam = amide_pairs[0]
        # True backbone macrocycle: N is bound to a carbonyl that is a residue backbone carbonyl of another residue
        if res_backbone_carb_set and (cam in res_backbone_carb_set):
            # If this carbonyl is not this residue's own carbonyl, suppress cap entirely
            if c_carbonyl is None or cam != c_carbonyl:
                return ""
        # Determine if the amide acyl side reaches another CA (staple/cyclization)
        if ca_set is None:
            try:
                ca_set = {a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)}
            except Exception:
                ca_set = set()
        acyl_tok = _amide_acyl_token(mol, cam, n_prev)
        if not acyl_tok:
            cC = mol.GetAtomWithIdx(cam)
            oyl = None
            o_single = []
            for nb in cC.GetNeighbors():
                b = mol.GetBondBetweenAtoms(cam, nb.GetIdx())
                if nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.DOUBLE:
                    oyl = nb.GetIdx()
                elif nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.SINGLE:
                    o_single.append(nb.GetIdx())
            # Carbamate-like if there is an O-single branch
            if o_single:
                oidx = o_single[0]
                seeds = [j for j in _heavy_neighbors(mol, oidx, {cam})]
                # If carbamate side reaches another CA, suppress cap (stapled)
                if not _reaches_other_ca(mol, seeds, blocked={cam, oidx, n_prev, *(set([oyl]) if oyl is not None else set())}, ca_set=ca_set, exclude_ca=ca_first_idx):
                    atoms = _bfs_from_seeds(mol, seeds, blocked={cam, oidx, n_prev, *(set([oyl]) if oyl is not None else set())})
                    R = _formula_for_atoms(mol, atoms)
                    prefix = "NH" if aN.GetTotalNumHs() > 0 else "N"
                    return f"{prefix}[C(O)O-{R}]" if R else f"{prefix}[C(O)O]"
                # reaches other CA -> treat as staple: fall through to possibly use only N-sub tokens
            # Plain acyl (no O-single)
            seeds = []
            for nb in cC.GetNeighbors():
                if nb.GetIdx() in (n_prev, *(set([oyl]) if oyl is not None else set())):
                    continue
                seeds.append(nb.GetIdx())
            # If acyl side reaches another CA, suppress acyl contribution
            if not _reaches_other_ca(mol, seeds, blocked={cam, n_prev, *(set([oyl]) if oyl is not None else set())}, ca_set=ca_set, exclude_ca=ca_first_idx):
                atoms = _bfs_from_seeds(mol, seeds, blocked={cam, n_prev, *(set([oyl]) if oyl is not None else set())})
                R = _formula_for_atoms(mol, atoms)
                prefix = "NH" if aN.GetTotalNumHs() > 0 else "N"
                return f"{prefix}[C(O)-{R}]" if R else f"{prefix}[C(O)]"
            # If we get here, the acyl branch is stapled/cyclized; we will continue to consider only N-sub tokens
        # Known acyl token
        exclude = {ca_first_idx, cam}
        pairs = _compose_n_sub_tokens_with_atoms(mol, n_prev, exclude)
        # Filter N-substituents that are part of a staple (reach other CA)
        kept_tokens = []
        if pairs is None:
            # Unknown tokens: build formulas for non-stapled branches only
            seeds = [j for j in _heavy_neighbors(mol, n_prev, exclude)]
            parts = []
            for j in seeds:
                if _reaches_other_ca(mol, [j], blocked={n_prev, cam}, ca_set=ca_set, exclude_ca=ca_first_idx):
                    continue
                atoms = _bfs_from_seeds(mol, [j], blocked={n_prev, cam})
                R = _formula_for_atoms(mol, atoms)
                if R:
                    parts.append(f"[{R}]")
            # Only keep the acyl token if its side does not reach other CA
            prefix = "NH" if aN.GetTotalNumHs() > 0 else "N"
            base = ("N+" if plus else prefix) + (f"[{acyl_tok}]" if acyl_tok else "")
            # If the acyl token is actually a crosslink (detected earlier), drop it by setting base to ''
            if base and not _reaches_other_ca(mol, [j for j in seeds], blocked={n_prev, cam}, ca_set=ca_set, exclude_ca=ca_first_idx):
                return (base + ''.join(parts)) if parts else base
            # Acyl branch is stapled and no safe parts -> if nothing left, possibly blank
            if not seeds:
                return "NH2"
            if not parts:
                return "NH" if aN.GetTotalNumHs() > 0 else ("N+" if plus else "")
            return (("N+" if plus else prefix) + ''.join(parts))
        else:
            for (tok, j) in pairs:
                if _reaches_other_ca(mol, [j], blocked={n_prev, cam}, ca_set=ca_set, exclude_ca=ca_first_idx):
                    continue
                kept_tokens.append(tok)
            prefix = "NH" if aN.GetTotalNumHs() > 0 else "N"
            # Only include acyl token if its side is not stapled
            # Determine if the acyl side is stapled by exploring neighbors as above
            cC = mol.GetAtomWithIdx(cam)
            oyl = None
            for nb in cC.GetNeighbors():
                b = mol.GetBondBetweenAtoms(cam, nb.GetIdx())
                if nb.GetAtomicNum() == 8 and b and b.GetBondType() == Chem.BondType.DOUBLE:
                    oyl = nb.GetIdx()
                    break
            seeds_acyl = [nb.GetIdx() for nb in cC.GetNeighbors() if nb.GetIdx() not in ({n_prev} | ({oyl} if oyl is not None else set()))]
            acyl_is_stapled = _reaches_other_ca(mol, seeds_acyl, blocked={cam, n_prev, *(set([oyl]) if oyl is not None else set())}, ca_set=ca_set, exclude_ca=ca_first_idx)
            tokens = ([] if acyl_is_stapled else ([acyl_tok] if acyl_tok else [])) + kept_tokens
            if not tokens:
                return "N+" if plus else ("NH" if aN.GetTotalNumHs() > 0 else "")
            return _fmt_n_label(prefix, tokens, plus=plus)

    # Non-acyl amine
    exclude = {ca_first_idx}
    if ca_set is None:
        try:
            ca_set = {a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)}
        except Exception:
            ca_set = set()
    pairs = _compose_n_sub_tokens_with_atoms(mol, n_prev, exclude)
    if pairs is None:
        seeds = [j for j in _heavy_neighbors(mol, n_prev, exclude)]
        # Keep only non-stapled branches
        parts = []
        for j in seeds:
            if _reaches_other_ca(mol, [j], blocked={n_prev}, ca_set=ca_set, exclude_ca=ca_first_idx):
                continue
            atoms = _bfs_from_seeds(mol, [j], blocked={n_prev})
            R = _formula_for_atoms(mol, atoms)
            if R:
                parts.append(f"[{R}]")
        if (aN.GetFormalCharge() > 0):
            return "N+" + ''.join(parts) if parts else "N+"
        prefix = "NH" if aN.GetTotalNumHs() > 0 else "N"
        # If there are no heavy neighbors beyond CA, it's a free amine (NH2)
        if not seeds:
            return "NH2"
        # Seeds existed but all were stapled -> show NH if an H remains on N, else blank
        if not parts:
            return "NH" if aN.GetTotalNumHs() > 0 else ""
        return prefix + ''.join(parts)
    
    # Primary/secondary/tertiary/quaternary
    # If there are no heavy neighbors beyond CA, it's a free amine (NH2)
    if not pairs:
        return "N+" if plus else "NH2"
    kept_tokens = []
    for (tok, j) in pairs:
        if _reaches_other_ca(mol, [j], blocked={n_prev}, ca_set=ca_set, exclude_ca=ca_first_idx):
            continue
        kept_tokens.append(tok)
    if plus:
        return _fmt_n_label("N", kept_tokens, plus=True) if kept_tokens else "N+"
    if not kept_tokens:
        # Had neighbors but all were stapled -> show NH if N retains H, else blank
        return "NH" if aN.GetTotalNumHs() > 0 else ""
    if len(kept_tokens) == 1:
        return _fmt_n_label("NH", kept_tokens)
    return _fmt_n_label("N", kept_tokens)

def _c_term_label(mol, ca_last_idx, ca_set: set[int] | None = None, res_backbone_n_set: set[int] | None = None) -> str:
    n_prev, c_carbonyl = get_backbone_neighbors_of_ca(mol, ca_last_idx)
    if c_carbonyl is None:
        return ""
    cC = mol.GetAtomWithIdx(c_carbonyl)

    # Scan neighbors (exclude CA)
    o_single = []
    s_single = []
    n_single = []
    for nb in cC.GetNeighbors():
        j = nb.GetIdx()
        if j == ca_last_idx:
            continue
        b = mol.GetBondBetweenAtoms(c_carbonyl, j)
        if not b or b.GetBondType() != Chem.BondType.SINGLE:
            continue
        Z = nb.GetAtomicNum()
        if Z == 8:
            o_single.append(j)
        elif Z == 16:
            s_single.append(j)
        elif Z == 7:
            # amide nitrogen (terminal amide)
            n_single.append(j)

    # Acid (OH / carboxylate): if there is a single-bond O that is terminal (no further heavy atoms)
    for oidx in o_single:
        o = mol.GetAtomWithIdx(oidx)
        others = _heavy_neighbors(mol, oidx, {c_carbonyl})
        if not others:
            return "OH"
        # carboxylate O- also reports OH
        if o.GetFormalCharge() < 0:
            return "OH"
        # Otherwise O-ester: build token on its substituent carbon
        sub_tok = None
        for j in others:
            t = _detect_simple_token_for_anchor(mol, oidx, j)
            if t:
                sub_tok = t
                break
        if sub_tok:
            # If the O-ester branch reaches another CA, suppress (likely part of staple)
            if ca_set is None:
                try:
                    ca_set = {a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)}
                except Exception:
                    ca_set = set()
            if not _reaches_other_ca(mol, others, blocked={c_carbonyl, oidx}, ca_set=ca_set, exclude_ca=ca_last_idx):
                return f"C(O)O-[{sub_tok}]"
            # else: skip this O-branch and continue
        # Fallback: formula beyond the O
        atoms = _bfs_from_seeds(mol, others, blocked={c_carbonyl, oidx})
        R = _formula_for_atoms(mol, atoms)
        # If O-branch reaches other CA, suppress entirely
        if ca_set is None:
            try:
                ca_set = {a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)}
            except Exception:
                ca_set = set()
        if not _reaches_other_ca(mol, list(others), blocked={c_carbonyl, oidx}, ca_set=ca_set, exclude_ca=ca_last_idx):
            return f"C(O)O-{R}" if R else "C(O)O"

    # Thioester
    for sidx in s_single:
        others = _heavy_neighbors(mol, sidx, {c_carbonyl})
        if not others:
            continue
        sub_tok = None
        for j in others:
            t = _detect_simple_token_for_anchor(mol, sidx, j)
            if t:
                sub_tok = t
                break
        if sub_tok:
            return f"S[{sub_tok}]"
        atoms = _bfs_from_seeds(mol, others, blocked={c_carbonyl, sidx})
        R = _formula_for_atoms(mol, atoms)
        return f"C(O)S-{R}" if R else "C(O)S"

    # Amide (C-term): analyze the amide nitrogen substituents using N-term logic
    if n_single:
        nidx = n_single[0]
        aN = mol.GetAtomWithIdx(nidx)
        # True backbone macrocycle: this carbonyl is bound to a residue backbone N of another residue
        if res_backbone_n_set and (nidx in res_backbone_n_set):
            if n_prev is None or nidx != n_prev:
                return ""
        plus = (aN.GetFormalCharge() > 0)
        # Exclude only the carbonyl carbon
        if ca_set is None:
            try:
                ca_set = {a.GetIdx() for a in mol.GetAtoms() if is_ca(a, mol)}
            except Exception:
                ca_set = set()
        pairs = _compose_n_sub_tokens_with_atoms(mol, nidx, {c_carbonyl})
        if pairs is None:
            seeds = [j for j in _heavy_neighbors(mol, nidx, {c_carbonyl})]
            parts = []
            for j in seeds:
                if _reaches_other_ca(mol, [j], blocked={nidx}, ca_set=ca_set, exclude_ca=ca_last_idx):
                    continue
                atoms = _bfs_from_seeds(mol, [j], blocked={nidx})
                R = _formula_for_atoms(mol, atoms)
                if R:
                    parts.append(f"[{R}]")
            if plus:
                return "N+" + ''.join(parts) if parts else "N+"
            # If there are no heavy neighbors beyond carbonyl, primary amide NH2
            if not seeds:
                return "NH2"
            if not parts:
                return "NH" if aN.GetTotalNumHs() > 0 else ""  # seeds existed but all branches stapled
            return ("NH" if aN.GetTotalNumHs() > 0 else "N") + ''.join(parts)
        # pairs present
        if not pairs:
            return "N+" if plus else "NH2"
        kept_tokens = []
        for (tok, j) in pairs:
            if _reaches_other_ca(mol, [j], blocked={nidx}, ca_set=ca_set, exclude_ca=ca_last_idx):
                continue
            kept_tokens.append(tok)
        if plus:
            return _fmt_n_label("N", kept_tokens, plus=True) if kept_tokens else "N+"
        if not kept_tokens:
            return "NH" if aN.GetTotalNumHs() > 0 else ""
        if len(kept_tokens) == 1:
            return _fmt_n_label("NH", kept_tokens)
        return _fmt_n_label("N", kept_tokens)

    return ""

def detect_terminal_caps(smiles):
    """
    Detect terminal caps for the first and last residues.
    Returns {"ncap": {"label": str, "smiles": ""}, "ccap": {"label": str, "smiles": ""}}.
    """
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return {"ncap": {"label": "", "smiles": ""}, "ccap": {"label": "", "smiles": ""}}
    try:
        Chem.SanitizeMol(mol)
    except Exception:
        pass

    try:
        ca_order = find_peptide_chain_order(mol)
    except Exception:
        ca_order = []
    if not ca_order:
        return {"ncap": {"label": "", "smiles": ""}, "ccap": {"label": "", "smiles": ""}}

    ca_set = set(ca_order)
    # Collect backbone neighbor sets to detect true cyclic closure across residues
    res_backbone_carb_set = set()
    res_backbone_n_set = set()
    try:
        for ca_idx in ca_order:
            n_prev_i, c_carb_i = get_backbone_neighbors_of_ca(mol, ca_idx)
            if c_carb_i is not None:
                res_backbone_carb_set.add(c_carb_i)
            if n_prev_i is not None:
                res_backbone_n_set.add(n_prev_i)
    except Exception:
        pass
    n_label = _n_term_label(mol, ca_order[0], ca_set, res_backbone_carb_set) if ca_order else ""
    c_label = _c_term_label(mol, ca_order[-1], ca_set, res_backbone_n_set) if ca_order else ""

    return {
        "ncap": {"label": n_label or "", "smiles": ""},
        "ccap": {"label": c_label or "", "smiles": ""},
    }

# Export detect_terminal_caps via __all__
__all__.append("detect_terminal_caps")
