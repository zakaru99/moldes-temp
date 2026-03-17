# MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-36-36
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (graph edits and stereochemistry handling): BSD 3-Clause License.
# See corresponding backend module docstrings for detailed attributions.

"""
peptides_smiles_assembly.py
======================


Purpose & Scope
---------------
Side-chain surgery and graft assembly for peptide SMILES using RDKit. This module
exposes a single public function, `surgical_replace_sidechain(molecule_smiles, position, edited_residue_smiles) -> str`,
which replaces only the side chain at the specified residue index while preserving
peptide backbone topology, staples/crosslinks, terminal chemistry, and stereochemistry
as specified in the edited residue. It supports alpha,alpha-disubstitution and
re-creation of N-C-alpha ring closures (e.g., proline-like rings) when present in the
edited residue. The implementation is template-free and relies on graph operations.

In the Molecular Designer suite, this powers `POST /assembly/replace_sidechain`
(see `moldes_api_server.py`) and is used by the UI residue editor. The route
expects `molecule_smiles`, `position` (1-based), and `residue_smiles` in the
JSON payload and returns an updated peptide SMILES plus a fresh annotation.

This module collaborates closely with `peptides_smiles_breakdown.py` for peptide chain
ordering, staple detection, and side-chain delineation.


Processing Pipeline
-------------------
1) Parse & sanitize
   - Parse peptide and edited residue SMILES to RDKit molecules.
   - Apply a safe sanitize helper that uses broad ops and falls back to a minimal
     hydrogen/aromaticity sanitize when necessary.

2) Locate residue and protected regions
   - Compute stable peptide chain order and resolve the C-alpha index for `position`.
   - Detect staple cores/components and collect side-chain atoms to remove, excluding
     backbone and staple cores.

3) Analyze the edited residue
   - Identify the best C-alpha candidate (richest side graph by size, then mass).
   - Determine intended stereochemistry at C-alpha (explicit tag -> keep; no tag -> flat intent).
   - Select C-alpha roots (attachment points) and exclude the edited residue's own C-alpha and N
     from the graft set to avoid duplicating backbone atoms.
   - If any ring includes both edited N and C-alpha, plan a single N-C-alpha ring closure.
   - Collect N-substituent components (and N-acyl caps at the N-terminus) for optional
     closures at the peptide's backbone N.

4) Remove the current side chain
   - Delete the residue's side atoms; remap indices and defensively re-locate C-alpha if needed.
   - For C-terminus edits, remove existing C-caps attached to the terminal carbonyl C.
   - For N-terminus edits, remove existing N-attached caps away from protected backbone atoms.

5) Site preparation
   - If attaching two or more C-alpha roots, pre-strip protium at C-alpha to avoid transient valence-5.
   - If making N closures, pre-strip protium at backbone N to allow a new substituent bond.

6) Build closures
   - Prefer re-creating a single N-C-alpha ring closure when the edited residue contains an N-C-alpha ring.
   - Otherwise attach N-substituents while N has available valence (up to three total neighbors).
   - Closure bonds are created as SINGLE in the peptide graft for chemical consistency.

7) Graft the edited side chain
   - Add graft atoms/bonds reachable from planned roots; prevent floating fragments.
   - Preserve double-bond E/Z metadata and aromatic [nH] where appropriate.
   - Connect C-alpha roots and optional closures to the peptide backbone.

8) Enforce stereochemistry
   - Re-impose original tags for all tetrahedral centers in the graft and match CIP
     letters by minimal toggling. Enforce C-alpha LAST so it reflects the final topology.

9) Finalize & return SMILES
   - Sanitize/repair as needed. If multiple fragments are produced, keep the largest
     heavy-atom component. Generate robust isomeric SMILES with a MolBlock round-trip
     fallback. Lock-in the edited position's C-alpha tag by round-tripping and re-assigning,
     then return canonical isomeric SMILES.

     
Determinism & Environment
-------------------------
- Determinism
  - C-alpha selection in the edited residue uses explicit graph-based scoring (component size,
    then mass). Stereochemistry enforcement sets all non-C-alpha tags first and performs CIP
    checks in batched passes to avoid order dependence; C-alpha is finalized last.
  - Graft construction copies bond stereo metadata (including StereoAtoms) where relevant,
    and sanitization re-derives hybridization/conjugation consistently.
  - Final round-trip lock-in ensures the returned SMILES is self-consistent for the edited
    position, even across RDKit builds.

- RDKit & Python
  - Requires Python 3.9+ and a recent RDKit build (conda-forge recommended). Newer RDKit
    versions provide more robust stereo handling and coordinatization.

- Logging & Debug Controls
  - PEPASSEMBL_DEBUG_ALL_OVERRIDE (module variable):
      None -> follow env; True -> force all DEBUG on; False -> force all DEBUG off.
  - Environment variables honored:
      LOG_DIR (log directory), LOG_FILE_ASSEMBLY (log filename),
      LOG_LEVEL_CONSOLE, LOG_LEVEL_FILE.
  - The server may call `enable_debug_logging()`; a hard OFF override takes precedence.

  
Usage (Python one-liners)
------------------------
Examples assume an alpha-peptide SMILES and an edited residue side-chain drawing.

  # Replace residue 2 side chain using an alanine-like side chain
  python - << 'PY'
  from rdkit import Chem
  import peptides_smiles_assembly as asm
  pep   = 'NCC(=O)N[C@@H](C)C(=O)NCC(=O)O'   # Gly-Ala-Gly (example)
  edit  = 'N[C@@H](C)C(=O)O'                 # residue fragment with intended C-alpha tag
  out = asm.surgical_replace_sidechain(pep, 2, edit)
  print(out)
  PY

  # N-substituted residue (attach substituent at backbone N when present)
  python - << 'PY'
  import peptides_smiles_assembly as asm
  pep   = 'N[C@@H](C)C(=O)NCC(=O)O'          # Ala-Gly
  edit  = 'N(C)[C@@H](C)C(=O)O'              # N-methyl alanine motif
  print(asm.surgical_replace_sidechain(pep, 1, edit))
  PY

Notes:
- `position` is 1-based in peptide N->C order determined by the engine.
- The edited residue SMILES should contain its C-alpha and any intended tetrahedral tags; if the
  C-alpha tag is omitted, the C-alpha is treated as intentionally flat.


Performance Tips
----------------
- Disable debug logging in production for best throughput (set `PEPASSEMBL_DEBUG_ALL_OVERRIDE = False`
  in this module or set console/file log levels to WARNING via env).
- Complex grafts with many chiral centers benefit from the batched CIP enforcement already
  implemented; avoid extra instrumentation around `surgical_replace_sidechain`.
- Extremely large ring systems or highly substituted graphs can increase sanitize costs; the
  module uses limited sanitize passes between edits and a final full sanitize to balance speed
  and safety.


Known Limitations
-----------------
- Backbone recognition assumes alpha-peptide topology; exotic backbones are handled best-effort.
- Closure bonds for N-substituents and terminal caps are created as SINGLE in the peptide graph.
- Small-ring completion in side-chain carving can conservatively include near-C-alpha ring atoms;
  the module explicitly excludes the edited C-alpha and N from the graft to avoid duplication.
- Minor stereochemical edge cases can vary across RDKit versions (especially CIP naming in
  constrained macrocycles); the round-trip lock-in mitigates most divergences.

  
"""


from rdkit import Chem
from rdkit import RDLogger
from rdkit.Chem.rdmolops import SanitizeFlags as SF

RDLogger.DisableLog("rdApp.info")
RDLogger.DisableLog("rdApp.warning")

__all__ = ["surgical_replace_sidechain", "enable_debug_logging", "get_log_file_path"]

# ----------------------------
# Logging (quiet console, rotating file)
# ----------------------------
import os
import logging
from moldes_log_routing import (
    OwnerRoutingRotatingFileHandler,
    get_log_owner,
    log_dir_for_owner,
    log_file_for_owner,
    resolve_user_data_base,
)

LOGGER = logging.getLogger("assembly")
_LOG_INITIALIZED = False
_CONSOLE_HANDLER = None
_FILE_HANDLER = None
LOG_FILE_PATH = None
_LOG_BASE_DIR = resolve_user_data_base(__file__)

# Master debug override for this module.
# None: follow environment variables; True: force all DEBUG on; False: force all DEBUG off
PEPASSEMBL_DEBUG_ALL_OVERRIDE = False

def _default_log_dir() -> str:
    """Default owner-scoped system log folder."""
    logdir = log_dir_for_owner(_LOG_BASE_DIR, "system")
    return str(logdir)

def _ensure_log_setup():
    """Initialize console + rotating file handlers once."""
    global _LOG_INITIALIZED, _CONSOLE_HANDLER, _FILE_HANDLER, LOG_FILE_PATH
    if _LOG_INITIALIZED:
        return

    _ = os.environ.get("LOG_DIR", _default_log_dir())
    LOG_FILE_PATH = str(log_file_for_owner(_LOG_BASE_DIR, "assembly", get_log_owner("system")))

    console_level_name = os.environ.get("LOG_LEVEL_CONSOLE", "WARNING").upper()
    file_level_name = os.environ.get("LOG_LEVEL_FILE", "DEBUG").upper()

    # Apply in-file master override if set
    _ov = globals().get("PEPASSEMBL_DEBUG_ALL_OVERRIDE", None)
    if _ov is True:
        console_level_name = "DEBUG"
        file_level_name = "DEBUG"
    elif _ov is False:
        console_level_name = "WARNING"
        file_level_name = "WARNING"

    _CONSOLE_HANDLER = logging.StreamHandler()
    _CONSOLE_HANDLER.setLevel(getattr(logging, console_level_name, logging.WARNING))
    _CONSOLE_HANDLER.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_CONSOLE_HANDLER)

    _FILE_HANDLER = OwnerRoutingRotatingFileHandler(
        base_dir=_LOG_BASE_DIR,
        service_name="assembly",
        max_bytes=5_000_000,
        backup_count=10,
        max_open_files=128,
        level=logging.DEBUG,
    )
    _FILE_HANDLER.setLevel(getattr(logging, file_level_name, logging.DEBUG))
    _FILE_HANDLER.setFormatter(logging.Formatter("%(asctime)s %(levelname)s:%(name)s:%(message)s"))
    LOGGER.addHandler(_FILE_HANDLER)

    # Effective logger level = min(handler levels) so isEnabledFor(DEBUG) reflects configuration
    try:
        eff_level = min(_CONSOLE_HANDLER.level, _FILE_HANDLER.level)
    except Exception:
        eff_level = getattr(logging, file_level_name, logging.DEBUG)
    LOGGER.setLevel(eff_level)

    # avoid double logging via root logger
    LOGGER.propagate = False
    _LOG_INITIALIZED = True

def get_log_file_path() -> str:
    """Return absolute path to this module's log file."""
    _ensure_log_setup()
    try:
        return str(log_file_for_owner(_LOG_BASE_DIR, "assembly", get_log_owner("system")))
    except Exception:
        return str(LOG_FILE_PATH or "")

def enable_debug_logging():
    """Convenience: make both console and file DEBUG for interactive runs/tepepbreak."""
    _ensure_log_setup()
    # Respect hard OFF override
    if globals().get("PEPASSEMBL_DEBUG_ALL_OVERRIDE", None) is False:
        return
    _CONSOLE_HANDLER.setLevel(logging.DEBUG)
    _FILE_HANDLER.setLevel(logging.DEBUG)
    LOGGER.setLevel(logging.DEBUG)

# initialize logging on import
_ensure_log_setup()

# ----------------------------
# Utilities
# ----------------------------

def _branch_score(mol, idx, blocked_set):
    """Heuristic score for picking attachment roots: (component_size, total_mass).

    Larger/heavier branches get higher scores and tend to be preferred when
    multiple neighbors are possible, preserving the editor-specified main branch.
    """
    comp = _extract_branch_component(mol, idx, blocked_set)
    size = len(comp)
    mass = sum(mol.GetAtomWithIdx(i).GetMass() for i in comp)
    return (size, mass)

def _reachable_subgraph(mol, candidates: set[int], seeds: list[int]) -> set[int]:
    """Return the subset of `candidates` reachable from any atom in `seeds` within `mol`."""
    cand = set(candidates)
    seen = set()
    dq = [s for s in seeds if s in cand]
    while dq:
        u = dq.pop()
        if u in seen:
            continue
        seen.add(u)
        for nb in mol.GetAtomWithIdx(u).GetNeighbors():
            v = nb.GetIdx()
            if v in cand and v not in seen:
                dq.append(v)
    return seen

def _safe_sanitize(mol, ops=None):
    """Best-effort sanitize with a permissive fallback.

    Tries the requested `ops` set (or a broad default). On failure, falls back
    to a minimal sanitize that adjusts hydrogens and aromaticity only.
    """
    if ops is None:
        ops = SF.SANITIZE_PROPERTIES | SF.SANITIZE_SYMMRINGS | SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY
    try:
        Chem.SanitizeMol(mol, sanitizeOps=ops)
    except Exception:
        Chem.SanitizeMol(mol, sanitizeOps=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
    return mol

def _assign_cip(m):
    """Assign CIP stereochemistry (R/S) in-place; ignore benign failures."""
    try:
        Chem.AssignStereochemistry(m, cleanIt=False, force=True, flagPossibleStereoCenters=True)
    except Exception:
        # tolerate RDKit failures on unusual intermediates
        pass

def _cip(m, idx):
    """Return CIP code ("R"/"S") for atom `idx`, or None if not available."""
    try:
        _assign_cip(m)
        a = m.GetAtomWithIdx(idx)
        return a.GetProp("_CIPCode") if a.HasProp("_CIPCode") else None
    except Exception:
        return None

def _is_tetra(tag):
    """True if `tag` is one of RDKit's tetrahedral chiral tags."""
    T = Chem.rdchem.ChiralType
    return tag in (T.CHI_TETRAHEDRAL_CW, T.CHI_TETRAHEDRAL_CCW, T.CHI_TETRAHEDRAL)

def _toggle(atom):
    """Toggle CW/CCW on a chiral atom (no-op if tag is not tetrahedral)."""
    T = Chem.rdchem.ChiralType
    t = atom.GetChiralTag()
    if t == T.CHI_TETRAHEDRAL_CW:
        atom.SetChiralTag(T.CHI_TETRAHEDRAL_CCW)
    elif t == T.CHI_TETRAHEDRAL_CCW:
        atom.SetChiralTag(T.CHI_TETRAHEDRAL_CW)


def _extract_branch_component(mol, start_idx, blocked_set):
    """Collect contiguous heavy-atom component starting at `start_idx`.

    Stops at hydrogens and any atom in `blocked_set`.
    Returns a sorted list of atom indices.
    """
    seen, out, dq = set(), [], [start_idx]
    while dq:
        i = dq.pop()
        if i in seen or i in blocked_set:
            continue
        seen.add(i); out.append(i)
        ai = mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j in seen or j in blocked_set or mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                continue
            dq.append(j)
    return sorted(out)


def _side_roots_from_edited_residue(res_mol, pepbreak):
    """C-alpha index + ALL (root_idx, bond_type) neighbors that are not N and not carbonyl C.

    If multiple C-alpha candidates exist in the edited residue, choose the one that yields
    the richest side graph (size, then mass) to better match intended side topology and avoid picking
    an incidental C-alpha from an embedded fragment.
    """
    ca_list = [a.GetIdx() for a in res_mol.GetAtoms() if pepbreak.is_ca(a, res_mol)]
    if not ca_list:
        return None, []

    best = None  # (score_tuple, ca_idx, roots, blocked)
    for ca_idx_cand in ca_list:
        n_prev, c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(res_mol, ca_idx_cand)
        blocked = {ca_idx_cand}
        if n_prev is not None:
            blocked.add(n_prev)
        if c_carbonyl is not None:
            blocked.add(c_carbonyl)

        roots = []
        for nb in res_mol.GetAtomWithIdx(ca_idx_cand).GetNeighbors():
            j = nb.GetIdx()
            if j in blocked or nb.GetAtomicNum() == 1:
                continue
            b = res_mol.GetBondBetweenAtoms(ca_idx_cand, j)
            bt = b.GetBondType() if b is not None else Chem.BondType.SINGLE
            roots.append((j, bt))

        # Prefer candidates that create larger side graphs (excluding backbone connectors)
        try:
            side = pepbreak.side_atoms_excluding_core(res_mol, ca_idx_cand, staple_core_atoms=set())
        except Exception:
            side = set(r for (r, _bt) in roots)
        size = len(side)
        # Summarize mass of the side component for tie-breaking
        try:
            mass = sum(res_mol.GetAtomWithIdx(i).GetMass() for i in side)
        except Exception:
            mass = 0.0
        # Also consider how many roots are present
        score = (size, mass, len(roots))
        if best is None or score > best[0]:
            best = (score, ca_idx_cand, roots, blocked)

    # Use the best C-alpha
    _score, ca_idx, roots, blocked = best
    roots.sort(key=lambda rb: _branch_score(res_mol, rb[0], blocked), reverse=True)
    return ca_idx, roots


def _remap_idx_after_deletions(idx, deleted_sorted):
    """Map old atom index to its new value after deletions.

    Returns None if `idx` is None or was among the deleted indices.
    `deleted_sorted` must be sorted ascending.
    """
    if idx is None:
        return None
    if not deleted_sorted:
        return idx
    # fast path: binary search to detect deletion and count items below idx
    lo, hi = 0, len(deleted_sorted) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        d = deleted_sorted[mid]
        if d == idx:
            return None
        if d < idx:
            lo = mid + 1
        else:
            hi = mid - 1
    # number of deletions strictly below idx == lo
    return idx - lo


def _strip_protium_and_zero_Hcount_on_atom(mol, anchor_idx):
    """Remove explicit protium Hs on anchor_idx; set NumExplicitHs=0 and allow implicit H."""
    to_remove = []
    anchor = mol.GetAtomWithIdx(anchor_idx)
    for nb in anchor.GetNeighbors():
        if nb.GetAtomicNum() == 1 and nb.GetIsotope() == 0:
            to_remove.append(nb.GetIdx())

    rw = Chem.RWMol(mol)
    for i in sorted(to_remove, reverse=True):
        rw.RemoveAtom(i)
    new_anchor = _remap_idx_after_deletions(anchor_idx, sorted(to_remove))

    a = rw.GetAtomWithIdx(new_anchor)
    try: a.SetNumExplicitHs(0)
    except Exception: pass
    try: a.SetNoImplicit(False)
    except Exception: pass

    out = rw.GetMol()
    _safe_sanitize(out, ops=SF.SANITIZE_ADJUSTHS)
    return out, new_anchor, sorted(to_remove)

def _prepare_backbone_n_for_substitution(mol, n_idx):
    """Remove explicit protium from backbone N and allow adding a new substituent bond."""
    to_remove = []
    a = mol.GetAtomWithIdx(n_idx)
    for nb in a.GetNeighbors():
        if nb.GetAtomicNum() == 1 and nb.GetIsotope() == 0:
            to_remove.append(nb.GetIdx())

    rw = Chem.RWMol(mol)
    for i in sorted(to_remove, reverse=True):
        rw.RemoveAtom(i)
    new_n = _remap_idx_after_deletions(n_idx, sorted(to_remove))

    a2 = rw.GetAtomWithIdx(new_n)
    try: a2.SetNumExplicitHs(0)
    except Exception: pass
    try: a2.SetNoImplicit(False)
    except Exception: pass

    out = rw.GetMol()
    _safe_sanitize(out, ops=SF.SANITIZE_ADJUSTHS)
    return out, new_n, sorted(to_remove)

def _collect_stereo_targets(res_mol, ed_ca_idx, graft_branch):
    """
    From the edited residue, collect for every tetrahedral center:
      - original chiral tag (CW/CCW) if present
      - original CIP R/S if present
    Returns dicts:
      tags: {atom_idx: chiral_tag}
      cips: {atom_idx: "R"/"S"}
    Includes C-alpha and all tetra centers in graft_branch.
    """
    _assign_cip(res_mol)
    tags, cips = {}, {}
    consider = set(graft_branch)
    consider.add(ed_ca_idx)
    for i in consider:
        a = res_mol.GetAtomWithIdx(i)
        t = a.GetChiralTag()
        if _is_tetra(t):
            tags[i] = t
        if a.HasProp("_CIPCode"):
            cips[i] = a.GetProp("_CIPCode")
    return tags, cips


def _graft_sidechain(
    peptide_mol,
    ca_idx,
    new_branch_mol,
    new_branch_atom_idxs,
    new_roots,  # list[(root_idx, bond_type)]
    extra_closures=None,
):
    """
    Add the graft atoms/bonds; connect each root to C-alpha; add optional closures.
    Returns (out_mol, idx_map) where idx_map maps res_mol indices -> new indices.
    """
    rw = Chem.RWMol(peptide_mol)

    idx_map = {}

    branch_set = set(new_branch_atom_idxs or [])

    # Seeds = C-alpha roots + any edited-residue atoms used in N-closures
    seeds = [r_idx for (r_idx, _) in (new_roots or [])]
    if extra_closures:
        for _pep_anchor, ed_atom, _bt in extra_closures:
            seeds.append(ed_atom)

    # Filter to only atoms reachable from seeds (prevents floating/disconnected fragments)
    reachable = _reachable_subgraph(new_branch_mol, branch_set, seeds) if seeds else set()
    if seeds and reachable:
        branch_set = reachable
    elif seeds and not reachable:
        # Seeds exist but produced no reachable set (unexpected).
        # Restrict to a conservative subset around the seeds to avoid floating fragments.
        try:
            LOGGER.warning("[assembly] seed reachability empty; constraining branch_set to seed neighborhood | seeds=%s", seeds)
        except Exception:
            pass
        seed_set = set(seeds)
        seed_neighbors = set()
        for r_idx in seed_set:
            if r_idx in branch_set:
                seed_neighbors.add(r_idx)
            try:
                a = new_branch_mol.GetAtomWithIdx(r_idx)
                for nb in a.GetNeighbors():
                    j = nb.GetIdx()
                    if j in branch_set and nb.GetAtomicNum() > 1:
                        seed_neighbors.add(j)
            except Exception:
                continue
        if seed_neighbors:
            branch_set = seed_neighbors

    branch_list = sorted(branch_set)

    # Capture source double-bond stereo so we can reapply after attachments
    src_db_stereo = []  # (i, j, stereo, sa0, sa1) in edited residue indices
    for i in branch_list:
        ai = new_branch_mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j <= i or j not in branch_list:
                continue
            b = new_branch_mol.GetBondBetweenAtoms(i, j)
            if b.GetBondType() == Chem.BondType.DOUBLE:
                st = b.GetStereo()
                sa = b.GetStereoAtoms() or []
                sa0 = sa[0] if len(sa) > 0 else -1
                sa1 = sa[1] if len(sa) > 1 else -1
                # Record even if st==STEREONONE; StereoAtoms can still carry E/Z
                src_db_stereo.append((i, j, st, sa0, sa1))

    # Add atoms, preserving critical props (let RDKit handle Hs implicitly):
    for i in branch_list:
        a = new_branch_mol.GetAtomWithIdx(i)
        na = Chem.Atom(a.GetAtomicNum())
        na.SetFormalCharge(a.GetFormalCharge())
        na.SetIsAromatic(a.GetIsAromatic())
        na.SetIsotope(a.GetIsotope())
        na.SetChiralTag(a.GetChiralTag())
        na.SetNumRadicalElectrons(a.GetNumRadicalElectrons())
        # Hybridization will be rederived by sanitize; skip explicit copy
        if a.HasProp("molAtomMapNumber"):
            na.SetProp("molAtomMapNumber", a.GetProp("molAtomMapNumber"))
        idx_map[i] = rw.AddAtom(na)

    # Internal graft bonds (+ stereo metadata):
    for i in branch_list:
        ai = new_branch_mol.GetAtomWithIdx(i)
        for nb in ai.GetNeighbors():
            j = nb.GetIdx()
            if j not in idx_map or j < i:
                continue
            b = new_branch_mol.GetBondBetweenAtoms(i, j)
            rw.AddBond(idx_map[i], idx_map[j], b.GetBondType())
            nb2 = rw.GetBondBetweenAtoms(idx_map[i], idx_map[j])
            try:
                # Copy E/Z metadata if present; safe on DOUBLE bonds
                nb2.SetStereo(b.GetStereo())
                sa = b.GetStereoAtoms()
                if sa and len(sa) == 2 and sa[0] in idx_map and sa[1] in idx_map:
                    nb2.SetStereoAtoms(idx_map[sa[0]], idx_map[sa[1]])
            except Exception:
                pass

            # Preserve single-bond directions that encode E/Z (ENDUPRIGHT/ENDDOWNRIGHT/EITHERDOUBLE)
            try:
                if b.GetBondType() == Chem.BondType.SINGLE:
                    bd = b.GetBondDir()
                    if bd in (
                        Chem.rdchem.BondDir.ENDUPRIGHT,
                        Chem.rdchem.BondDir.ENDDOWNRIGHT,
                        Chem.rdchem.BondDir.EITHERDOUBLE,
                    ):
                        # Only keep when this single bond is adjacent to a double bond (cis/trans context)
                        # on either end in the SOURCE graft:
                        is_adjacent_to_db = False
                        for x in (i, j):
                            ax = new_branch_mol.GetAtomWithIdx(x)
                            for n2 in ax.GetNeighbors():
                                k = n2.GetIdx()
                                if k == (j if x == i else i):
                                    continue
                                b2 = new_branch_mol.GetBondBetweenAtoms(x, k)
                                if b2 and b2.GetBondType() == Chem.BondType.DOUBLE:
                                    is_adjacent_to_db = True
                                    break
                            if is_adjacent_to_db:
                                break
                        if is_adjacent_to_db:
                            nb2.SetBondDir(bd)
            except Exception:
                pass

            # Conjugation is rederived by sanitize; skip explicit copy

    # Debug: show root attachment plan
    LOGGER.debug("[DBG graft] ca_idx=%s new_roots=%s idx_map_keys=%s", ca_idx, new_roots, list(idx_map.keys()))

    # Connect roots to C-alpha:
    for r_idx, bt in (new_roots or []):
        if r_idx in idx_map and rw.GetBondBetweenAtoms(ca_idx, idx_map[r_idx]) is None:
            rw.AddBond(ca_idx, idx_map[r_idx], bt or Chem.BondType.SINGLE)

    # Optional closures (e.g., N-substitution). Always add as SINGLE and only if safe.
    # Note: For peptide chemistry, N-closures/caps are constrained to single bonds
    # even if the edited residue's source graph shows a different bond type.
    if extra_closures:
        for pep_anchor, ed_atom, _bt in extra_closures:
            if ed_atom not in idx_map:
                continue
            aN = rw.GetAtomWithIdx(pep_anchor)
            # Do not exceed typical amide N valence (max 3 neighbors)
            if aN.GetDegree() >= 3:
                continue
            if rw.GetBondBetweenAtoms(pep_anchor, idx_map[ed_atom]) is None:
                rw.AddBond(pep_anchor, idx_map[ed_atom], Chem.BondType.SINGLE)

    # Reapply E/Z to the newly created double bonds now that attachments exist
    for i, j, st, sa0, sa1 in src_db_stereo:
        if i not in idx_map or j not in idx_map:
            continue
        bi = idx_map[i]
        bj = idx_map[j]
        bnew = rw.GetBondBetweenAtoms(bi, bj)
        if not bnew or bnew.GetBondType() != Chem.BondType.DOUBLE:
            continue
        try:
            bnew.SetStereo(st)
            # Remap StereoAtoms if both were part of the graft
            if sa0 in idx_map and sa1 in idx_map and sa0 >= 0 and sa1 >= 0:
                bnew.SetStereoAtoms(idx_map[sa0], idx_map[sa1])
        except Exception:
            pass

    # Post-check: clear single-bond directions that no longer neighbor a double bond
    try:
        for i in branch_list:
            for nb in new_branch_mol.GetAtomWithIdx(i).GetNeighbors():
                j = nb.GetIdx()
                if j not in idx_map or i not in idx_map:
                    continue
                bi = idx_map[i]
                bj = idx_map[j]
                bnew = rw.GetBondBetweenAtoms(bi, bj)
                if not bnew or bnew.GetBondType() != Chem.BondType.SINGLE:
                    continue
                bd = bnew.GetBondDir()
                if bd not in (
                    Chem.rdchem.BondDir.ENDUPRIGHT,
                    Chem.rdchem.BondDir.ENDDOWNRIGHT,
                    Chem.rdchem.BondDir.EITHERDOUBLE,
                ):
                    continue
                # Determine if either endpoint is adjacent to a double bond in the TARGET graph
                def _adjacent_to_double(atom_idx: int) -> bool:
                    a = rw.GetAtomWithIdx(atom_idx)
                    for n2 in a.GetNeighbors():
                        k = n2.GetIdx()
                        if k == (bj if atom_idx == bi else bi):
                            continue
                        b2 = rw.GetBondBetweenAtoms(atom_idx, k)
                        if b2 and b2.GetBondType() == Chem.BondType.DOUBLE:
                            return True
                    return False
                if not (_adjacent_to_double(bi) or _adjacent_to_double(bj)):
                    try:
                        bnew.SetBondDir(Chem.rdchem.BondDir.NONE)
                    except Exception:
                        pass
    except Exception:
        pass
    # Preserve aromatic [nH] from the edited residue (e.g., imidazole)
    # If the source atom was [nH] (aromatic N with exactly one H, neutral),
    # enforce an explicit H on the mapped atom and disable implicit H to pin it.
    nH_src = []
    for i in branch_list:
        ai = new_branch_mol.GetAtomWithIdx(i)
        if ai.GetAtomicNum() == 7 and ai.GetIsAromatic():
            # [nH] in RDKit typically shows TotalNumHs == 1 and formal charge 0
            try:
                if ai.GetFormalCharge() == 0 and ai.GetTotalNumHs() == 1:
                    nH_src.append(i)
            except Exception:
                pass

    for i in nH_src:
        if i not in idx_map:
            continue
        j = idx_map[i]
        aj = rw.GetAtomWithIdx(j)
        try:
            aj.SetFormalCharge(0)
            aj.SetNumExplicitHs(1)   # make the H explicit
            aj.SetNoImplicit(True)   # ensure it stays as [nH], not implicit
        except Exception:
            pass

    out = rw.GetMol()
    # Light sanitize + re-assign stereo on the FINAL graph
    _safe_sanitize(out, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
    try:
        Chem.AssignStereochemistry(out, force=True, cleanIt=True)
    except Exception:
        pass
    return out, idx_map

def _enforce_all_stereo(out_mol, res_mol, idx_map, ed_ca_idx, ca_idx2, graft_branch, ca_should_be_flat=False, desired_cip=None):
    """
    Re-impose original chiral tags for every tetra center from the edited residue,
    then toggle per-atom until final CIP matches the original drawing.
    Do C-alpha LAST (after closures exist) so alpha is guaranteed.
    """
    tags_orig, cips_orig = _collect_stereo_targets(res_mol, ed_ca_idx, graft_branch)

    # First, set tags for all non-C-alpha centers in one pass
    T = Chem.rdchem.ChiralType
    for i in graft_branch:
        if i not in idx_map:
            continue
        if i in tags_orig:
            out_mol.GetAtomWithIdx(idx_map[i]).SetChiralTag(tags_orig[i])

    # Compute CIP once after setting tags
    _assign_cip(out_mol)

    # Toggle any centers that have an explicit desired CIP letter and currently mismatch
    for i in graft_branch:
        if i not in idx_map:
            continue
        if (i in tags_orig) and (i in cips_orig) and (cips_orig[i] in ("R", "S")):
            j = idx_map[i]
            a_new = out_mol.GetAtomWithIdx(j)
            now = _cip(out_mol, j)
            if now in ("R", "S") and now != cips_orig[i]:
                _toggle(a_new)

    # Refresh CIP once after toggles
    _assign_cip(out_mol)

    # Now C-alpha:
    a_new_ca = out_mol.GetAtomWithIdx(ca_idx2)
    T = Chem.rdchem.ChiralType

    if ca_should_be_flat:
        # If the edited residue specifies C-alpha as flat, keep it flat.
        a_new_ca.SetChiralTag(T.CHI_UNSPECIFIED)
        for b in out_mol.GetAtomWithIdx(ca_idx2).GetBonds():
            try:
                b.SetStereo(Chem.rdchem.BondStereo.STEREONONE)
                b.SetBondDir(Chem.rdchem.BondDir.NONE)
            except Exception:
                pass
        _assign_cip(out_mol)
        return

    # Prefer the exact tag specified in the edited residue at C-alpha (as drawn wins).
    if ed_ca_idx in tags_orig:
        a_new_ca.SetChiralTag(tags_orig[ed_ca_idx])
        _assign_cip(out_mol)
        return

    # Fallback: if no explicit tag but a definite CIP letter was computed for the edited CA,
    # choose CW/CCW deterministically to yield that CIP in the final, grafted context.
    if desired_cip in ("R", "S"):
        for trial in (T.CHI_TETRAHEDRAL_CW, T.CHI_TETRAHEDRAL_CCW):
            a_new_ca.SetChiralTag(trial)
            _assign_cip(out_mol)
            if _cip(out_mol, ca_idx2) == desired_cip:
                return
        return  # leave as last set if neither resolves cleanly

    # Debug: final state at exit
    if LOGGER.isEnabledFor(logging.DEBUG):
        _assign_cip(out_mol)
        try:
            final_cip = _cip(out_mol, ca_idx2)
        except Exception as _e:
            final_cip = f"ERR {type(_e).__name__}: {_e}"
        LOGGER.debug("[DBG enf] EXIT: CA_idx2=%s tag=%s final_CIP=%s", ca_idx2, a_new_ca.GetChiralTag(), final_cip)


# ----------------------------
# Public API
# ----------------------------

def surgical_replace_sidechain(molecule_smiles: str, position: int, edited_residue_smiles: str) -> str:
    """
    Replace only the side chain at residue index 'position' with the side chain
    from 'edited_residue_smiles'. Preserves ALL tetrahedral centers (C-alpha and intra-graft)
    exactly as drawn in the edited residue. Supports alpha,alpha-disubstitution and ring closures.
    """
    import peptides_smiles_breakdown as pepbreak  # project utility

    # Parse & sanitize inputs
    mol = Chem.MolFromSmiles(molecule_smiles)
    if mol is None:
        raise ValueError("Invalid peptide SMILES.")
    _safe_sanitize(mol)

    ca_order = pepbreak.find_peptide_chain_order(mol)
    if not (1 <= position <= len(ca_order)):
        raise ValueError(f"Residue position {position} out of range (1..{len(ca_order)})")
    ca_idx = ca_order[position - 1]
    is_last_pos = (position == len(ca_order))

    # Staple core (don't touch)
    res = pepbreak.detect_staples(mol, ca_order)
    staple_core_atoms = res[2] # works for 3- or 4-item returns
    staple_core_atoms = set(staple_core_atoms or [])

    # Side atoms to remove (exclude backbone + staple core)
    side_atoms = pepbreak.side_atoms_excluding_core(mol, ca_idx, staple_core_atoms=staple_core_atoms)

    # Edited residue
    res_mol = Chem.MolFromSmiles(edited_residue_smiles)
    if res_mol is None:
        raise ValueError("Edited residue SMILES is invalid.")
    _safe_sanitize(res_mol)

    ed_ca_idx, ed_roots = _side_roots_from_edited_residue(res_mol, pepbreak)
    if ed_ca_idx is None:
        raise ValueError("Edited residue must contain an identifiable alpha carbon (C-alpha).")
    
    # Determine intent for C-alpha stereochemistry (flat vs specified) from the edited residue
    Chem.AssignStereochemistry(res_mol, force=True, flagPossibleStereoCenters=True)
    ed_ca_atom = res_mol.GetAtomWithIdx(ed_ca_idx)
    T = Chem.rdchem.ChiralType
    ed_ca_has_tag = ed_ca_atom.GetChiralTag() in (T.CHI_TETRAHEDRAL_CW, T.CHI_TETRAHEDRAL_CCW, T.CHI_TETRAHEDRAL)
    # Intent is determined by the tag drawn in the edited residue, not by CIP availability in the isolated residue.
    ca_should_be_flat = not ed_ca_has_tag
    
    desired_cip = ed_ca_atom.GetProp("_CIPCode") if ed_ca_atom.HasProp("_CIPCode") else None

    # Debug: intent snapshot
    LOGGER.debug("[DBG assembl] desired edited residue: CA_idx=%s tag=%s desired_CIP=%s flat=%s", ed_ca_idx, ed_ca_atom.GetChiralTag(), desired_cip, ca_should_be_flat)

    # Graft branch atoms from edited residue (not N / carbonyl C)
    graft_branch = set(pepbreak.side_atoms_excluding_core(res_mol, ed_ca_idx, staple_core_atoms=set()))

    # Also capture N-substituent components from the edited residue (to attach to backbone N)
    ed_n_prev, ed_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(res_mol, ed_ca_idx)

    # Note: side_atoms_excluding_core() includes a small-ring completion step.
    # For edited residues with an N-C-alpha ring (e.g., aziridine/proline-like), that step can
    # pull the edited residue's own backbone N and even the C-alpha into the graft set, which
    # would duplicate backbone atoms when we also add the peptide-side closure.
    # Prevent this by explicitly excluding the edited C-alpha and its backbone N from graft_branch.
    graft_branch.discard(ed_ca_idx)
    if ed_n_prev is not None:
        graft_branch.discard(ed_n_prev)

    # If ANY ring contains both the edited residue's N and C-alpha, plan to re-make ONE N-C-alpha ring bond.
    ring_closure_target = None
    try:
        if ed_n_prev is not None:
            ringinfo = res_mol.GetRingInfo()
            rings = ringinfo.AtomRings()
            # Any ring that has BOTH N and C-alpha?
            if any((ed_n_prev in r) and (ed_ca_idx in r) for r in rings):
                # choose a heavy neighbor of N that is in such a ring (but not the C-alpha itself)
                for nb in res_mol.GetAtomWithIdx(ed_n_prev).GetNeighbors():
                    j = nb.GetIdx()
                    if j == ed_ca_idx or res_mol.GetAtomWithIdx(j).GetAtomicNum() == 1:
                        continue
                    if any((ed_n_prev in r) and (ed_ca_idx in r) and (j in r) for r in rings):
                        ring_closure_target = j
                        break
    except Exception:
        ring_closure_target = None

    if ring_closure_target is not None:
        graft_branch.add(ring_closure_target)

    graft_branch_n = set()
    n_roots_for_graft = []  # list of (root_idx_in_res_mol, bond_type)

    side_full_ed = set(pepbreak.sidechain_atom_indices(res_mol, ed_ca_idx))
    n_comps_ed = pepbreak.n_substituent_components(
        res_mol,
        ed_ca_idx,
        side_set=side_full_ed,
        staple_atoms=set()
    )

    for comp in (n_comps_ed or []):
        root = pepbreak.comp_root_for_n(res_mol, ed_n_prev, comp)
        if root is None:
            continue
        # add all atoms in this N-attached component (except the edited N itself) to the graft set
        for aidx in comp:
            if aidx != ed_n_prev:
                graft_branch_n.add(aidx)
        b = res_mol.GetBondBetweenAtoms(ed_n_prev, root)
        bt = b.GetBondType() if b else Chem.BondType.SINGLE
        n_roots_for_graft.append((root, bt))

    # Special-case: N-acyl (or other carbonyl-based) caps are excluded by n_substituent_components.
    # For the terminal residue only (position == 1), explicitly detect an N neighbor that is a carbonyl carbon
    # distinct from the residue backbone carbonyl, and include its component as an N-substituent to preserve caps.
    if position == 1 and ed_n_prev is not None:
        try:
            for nb in res_mol.GetAtomWithIdx(ed_n_prev).GetNeighbors():
                j = nb.GetIdx()
                if j == ed_ca_idx:
                    continue
                # skip the residue's backbone carbonyl carbon
                if ed_c_carbonyl is not None and j == ed_c_carbonyl:
                    continue
                if pepbreak.is_carbonyl_c(nb, res_mol):
                    # Collect the acyl (or carbamate, etc.) component starting from this carbonyl carbon,
                    # blocking the edited residue's N and CA so we don't cross into the residue itself.
                    blocked = {ed_n_prev, ed_ca_idx}
                    comp = []
                    stack = [j]
                    seen = set(blocked)
                    while stack:
                        u = stack.pop()
                        if u in seen:
                            continue
                        seen.add(u)
                        comp.append(u)
                        au = res_mol.GetAtomWithIdx(u)
                        for nb2 in au.GetNeighbors():
                            v = nb2.GetIdx()
                            # stay on heavy atoms and avoid entering the residue core
                            if v not in seen and res_mol.GetAtomWithIdx(v).GetAtomicNum() != 1 and v not in blocked:
                                stack.append(v)
                    # Merge this component into graft set
                    for aidx in comp:
                        if aidx != ed_n_prev:
                            graft_branch_n.add(aidx)
                    # Root for closure is this carbonyl carbon; preserve original bond type to N (usually SINGLE)
                    b = res_mol.GetBondBetweenAtoms(ed_n_prev, j)
                    bt = b.GetBondType() if b else Chem.BondType.SINGLE
                    # Avoid duplicate roots
                    if all(r != j for (r, _bt) in n_roots_for_graft):
                        n_roots_for_graft.append((j, bt))
        except Exception:
            pass

    # Ensure we don't connect N-closure into the same atom already connected via the C-alpha path
    # (shouldn't happen with n_substituent_components, but keep it safe)
    graft_branch_n.difference_update({ed_ca_idx})

    # Merge N-sub atoms into overall graft set
    graft_branch.update(graft_branch_n)

    # Side-chain graft is via C-alpha roots; additionally:
    # - If the edited residue's N and C-alpha are in ANY ring, re-make ONE N-C-alpha ring bond (single).
    # - Else, if the edited residue carries an N-substituent, attach ONE substituent (single).
    ed_n_prev, ed_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(res_mol, ed_ca_idx)
    # No closures; keep side-chain graft strictly off C-alpha.

    # --- Remove current side chain ---
    rw = Chem.RWMol(mol)
    for idx in sorted(side_atoms, reverse=True):
        rw.RemoveAtom(idx)
    mol_after_cut = rw.GetMol()
    _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)

    deleted_sorted = sorted(side_atoms)
    ca_idx2 = _remap_idx_after_deletions(ca_idx, deleted_sorted)
    if ca_idx2 is None:
        # Defensive: CA should be protected from deletion; recompute by position
        try:
            ca_order_cut = pepbreak.find_peptide_chain_order(mol_after_cut)
            if 1 <= position <= len(ca_order_cut):
                ca_idx2 = ca_order_cut[position - 1]
            else:
                LOGGER.warning("C-alpha index lost after deletion and recompute failed (position=%s)", position)
                raise RuntimeError("C-alpha index lost after deletion")
        except Exception:
            LOGGER.exception("Failed to recompute C-alpha after deletion")
            raise


    # Debug: peptide CA after cut/remap
    if LOGGER.isEnabledFor(logging.DEBUG):
        try:
            Chem.AssignStereochemistry(mol_after_cut, force=True, flagPossibleStereoCenters=True)
            _pre_cip = mol_after_cut.GetAtomWithIdx(ca_idx2).GetProp("_CIPCode") if mol_after_cut.GetAtomWithIdx(ca_idx2).HasProp("_CIPCode") else None
            _is_ca_flag = pepbreak.is_ca(mol_after_cut.GetAtomWithIdx(ca_idx2), mol_after_cut)
            LOGGER.debug("[DBG assembl] post-cut CA_idx2=%s is_ca?=%s CIP_before_graft=%s", ca_idx2, _is_ca_flag, _pre_cip)
        except Exception as _e:
            LOGGER.debug("[DBG assembl] post-cut CIP probe failed: %s: %s", type(_e).__name__, _e)


    # Prepare expected roots (for C-alpha site prep decision)
    expected_roots = ed_roots
    if not expected_roots and graft_branch:
        ca_neighs = [
            (nb.GetIdx(), res_mol.GetBondBetweenAtoms(ed_ca_idx, nb.GetIdx()).GetBondType())
            for nb in res_mol.GetAtomWithIdx(ed_ca_idx).GetNeighbors()
            if nb.GetIdx() in graft_branch and nb.GetAtomicNum() > 1
        ]
        ca_neighs.sort(key=lambda ijbt: _branch_score(res_mol, ijbt[0], {ed_ca_idx}), reverse=True)
        expected_roots = ca_neighs

    # If we plan to attach two or more roots, prepare C-alpha to avoid transient valence-5
    if len(expected_roots) >= 2:
        mol_after_cut, ca_idx2, _ = _strip_protium_and_zero_Hcount_on_atom(mol_after_cut, ca_idx2)

    # Backbone anchors (post-cut)
    pep_n_prev, pep_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(mol_after_cut, ca_idx2)

    # For C-terminus edits, remove any existing C-cap (O/N/S single bonds from the terminal carbonyl C)
    if is_last_pos and pep_c_carbonyl is not None:
        try:
            rwc = Chem.RWMol(mol_after_cut)
            cc = rwc.GetAtomWithIdx(pep_c_carbonyl)
            blocked = {pep_c_carbonyl, ca_idx2}
            to_del = set()
            for nb in list(cc.GetNeighbors()):
                j = nb.GetIdx()
                b = rwc.GetBondBetweenAtoms(pep_c_carbonyl, j)
                if not b:
                    continue
                # preserve CA neighbor and double-bond O; remove other single-bond O/N/S components
                if j in blocked:
                    continue
                if nb.GetAtomicNum() in (7, 8, 16) and b.GetBondType() == Chem.BondType.SINGLE:
                    st = [j]; seen = set(blocked)
                    while st:
                        u = st.pop()
                        if u in seen:
                            continue
                        seen.add(u); to_del.add(u)
                        au = rwc.GetAtomWithIdx(u)
                        for nb2 in au.GetNeighbors():
                            v = nb2.GetIdx()
                            if v not in seen and rwc.GetAtomWithIdx(v).GetAtomicNum() != 1 and v not in blocked:
                                st.append(v)
            if to_del:
                for i in sorted(to_del, reverse=True):
                    rwc.RemoveAtom(i)
                mol_after_cut = rwc.GetMol()
                _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
                # refresh anchors since indices may have shifted
                pep_n_prev, pep_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(mol_after_cut, ca_idx2)
        except Exception:
            pass

    # For N-terminus edits (position==1), remove any existing N-attached cap before attaching the new one
    if position == 1 and pep_n_prev is not None:
        try:
            # Build a backbone-protection set so we never traverse/delete into the peptide core
            protect = set()
            try:
                ca_order_cut = pepbreak.find_peptide_chain_order(mol_after_cut)
            except Exception:
                ca_order_cut = []
            for _ca in (ca_order_cut or []):
                protect.add(_ca)
                try:
                    _n_prev_bk, _cC_bk = pepbreak.get_backbone_neighbors_of_ca(mol_after_cut, _ca)
                except Exception:
                    _n_prev_bk, _cC_bk = None, None
                if _n_prev_bk is not None:
                    protect.add(_n_prev_bk)
                if _cC_bk is not None:
                    protect.add(_cC_bk)
                    try:
                        cC = mol_after_cut.GetAtomWithIdx(_cC_bk)
                        for _nb in cC.GetNeighbors():
                            if _nb.GetAtomicNum() == 8:  # O atoms attached to carbonyl carbon
                                protect.add(_nb.GetIdx())
                    except Exception:
                        pass

            rw_tmp = Chem.RWMol(mol_after_cut)
            aN = rw_tmp.GetAtomWithIdx(pep_n_prev)
            to_del = set()
            blocked = set(protect or set())
            # Always block current N and CA (redundant if in protect but harmless)
            blocked.add(pep_n_prev)
            blocked.add(ca_idx2)

            for nb in list(aN.GetNeighbors()):
                j = nb.GetIdx()
                if j in blocked or nb.GetAtomicNum() == 1:
                    continue
                # BFS the existing substituent away from N without crossing back through any protected backbone atom
                st = [j]
                seen = set(blocked)
                while st:
                    u = st.pop()
                    if u in seen:
                        continue
                    seen.add(u)
                    to_del.add(u)
                    au = rw_tmp.GetAtomWithIdx(u)
                    for nb2 in au.GetNeighbors():
                        v = nb2.GetIdx()
                        if v not in seen and rw_tmp.GetAtomWithIdx(v).GetAtomicNum() != 1 and v not in blocked:
                            st.append(v)

            if to_del:
                # Work on a candidate copy first; only commit if backbone still recognized afterward
                rw_cand = Chem.RWMol(mol_after_cut)
                for i in sorted(to_del, reverse=True):
                    rw_cand.RemoveAtom(i)
                deleted_sorted = sorted(to_del)
                ca_idx2_cand = _remap_idx_after_deletions(ca_idx2, deleted_sorted)
                pep_n_prev_cand = _remap_idx_after_deletions(pep_n_prev, deleted_sorted)
                mol_cand = rw_cand.GetMol()
                _safe_sanitize(mol_cand, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)

                try:
                    _n_cand, _cC_cand = pepbreak.get_backbone_neighbors_of_ca(mol_cand, ca_idx2_cand)
                except Exception:
                    _n_cand, _cC_cand = None, None

                # Commit only if both anchors are still present (peptide core intact)
                if _n_cand is not None and _cC_cand is not None:
                    mol_after_cut = mol_cand
                    ca_idx2 = ca_idx2_cand
                    pep_n_prev = pep_n_prev_cand
                    _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
                # else: skip deletion entirely (keep existing cap rather than risking backbone loss)
        except Exception:
            pass
    # For internal residues (position != 1), remove any existing N-attached substituents (e.g., N-methyl)
    # prior to attaching closures derived from the edited residue. Preserve the backbone connections:
    # - exclude the CA neighbor and the previous-residue carbonyl carbon.
    if position != 1 and pep_n_prev is not None:
        try:
            # Identify the previous residue carbonyl carbon attached to this backbone N
            try:
                c_prev = pepbreak.find_prev_carbonyl_carbon(mol_after_cut, pep_n_prev)
            except Exception:
                c_prev = None
            rw_tmp2 = Chem.RWMol(mol_after_cut)
            aN2 = rw_tmp2.GetAtomWithIdx(pep_n_prev)
            blocked2 = {pep_n_prev, ca_idx2}
            if c_prev is not None:
                blocked2.add(c_prev)
            to_del2 = set()
            for nb in list(aN2.GetNeighbors()):
                j = nb.GetIdx()
                if j in blocked2 or nb.GetAtomicNum() == 1:
                    continue
                # BFS this substituent away from N without crossing back through N, CA, or c_prev
                st2 = [j]
                seen2 = set(blocked2)
                while st2:
                    u = st2.pop()
                    if u in seen2:
                        continue
                    seen2.add(u)
                    to_del2.add(u)
                    au = rw_tmp2.GetAtomWithIdx(u)
                    for nb2 in au.GetNeighbors():
                        v = nb2.GetIdx()
                        if v not in seen2 and rw_tmp2.GetAtomWithIdx(v).GetAtomicNum() != 1 and v not in blocked2:
                            st2.append(v)
            if to_del2:
                for i_del in sorted(to_del2, reverse=True):
                    rw_tmp2.RemoveAtom(i_del)
                deleted_sorted2 = sorted(to_del2)
                # Remap indices after deletion
                ca_idx2 = _remap_idx_after_deletions(ca_idx2, deleted_sorted2)
                pep_n_prev = _remap_idx_after_deletions(pep_n_prev, deleted_sorted2)
                if ca_idx2 is None:
                    try:
                        ca_order_cut2 = pepbreak.find_peptide_chain_order(mol_after_cut)
                        if 1 <= position <= len(ca_order_cut2):
                            ca_idx2 = ca_order_cut2[position - 1]
                    except Exception:
                        pass
                if pep_n_prev is None:
                    try:
                        pep_n_prev, pep_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(mol_after_cut, ca_idx2)
                    except Exception:
                        pep_n_prev = None
                mol_after_cut = rw_tmp2.GetMol()
                _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
                # refresh anchors since indices may have shifted
                pep_n_prev, pep_c_carbonyl = pepbreak.get_backbone_neighbors_of_ca(mol_after_cut, ca_idx2)
        except Exception:
            pass

    # Build closures: prefer N-C-alpha ring closure (if the edited residue has a ring including both N and C-alpha);
    # otherwise, attach N-substituents while N has available valence (up to three total neighbors).
    # Ring closure takes precedence; closures and ring closure are not combined.
    closure_specs = []
    if pep_n_prev is not None:
        degN = mol_after_cut.GetAtomWithIdx(pep_n_prev).GetDegree()

        if ring_closure_target is not None:
            # Re-make ONE N-C-alpha ring bond (single), but only if N is not already trisubstituted
            if degN <= 2:
                mol_after_cut, pep_n_prev, removed_Hs = _prepare_backbone_n_for_substitution(mol_after_cut, pep_n_prev)
                if removed_Hs:
                    ca_idx2 = _remap_idx_after_deletions(ca_idx2, removed_Hs)
                    if ca_idx2 is None:
                        try:
                            ca_order_cut3 = pepbreak.find_peptide_chain_order(mol_after_cut)
                            if 1 <= position <= len(ca_order_cut3):
                                ca_idx2 = ca_order_cut3[position - 1]
                        except Exception:
                            pass
                closure_specs.append((pep_n_prev, ring_closure_target, Chem.BondType.SINGLE))

        elif n_roots_for_graft:
            # N-substituted residue (no shared N-C-alpha ring): attach substituents while valence allows (up to 3 total neighbors)
            if degN <= 2:
                mol_after_cut, pep_n_prev, removed_Hs = _prepare_backbone_n_for_substitution(mol_after_cut, pep_n_prev)
                if removed_Hs:
                    ca_idx2 = _remap_idx_after_deletions(ca_idx2, removed_Hs)
                    if ca_idx2 is None:
                        try:
                            ca_order_cut4 = pepbreak.find_peptide_chain_order(mol_after_cut)
                            if 1 <= position <= len(ca_order_cut4):
                                ca_idx2 = ca_order_cut4[position - 1]
                        except Exception:
                            pass
                # Add N-substituent roots while N has available valence.
                # Build attachable roots (allow all at N-terminus; otherwise skip N-acyl roots).
                roots_for_attach = n_roots_for_graft if (position == 1) else [(r, bt) for (r, bt) in n_roots_for_graft if not pepbreak.is_carbonyl_c(res_mol.GetAtomWithIdx(r), res_mol)]
                for root, _bt_ignored in roots_for_attach:
                    if mol_after_cut.GetAtomWithIdx(pep_n_prev).GetDegree() >= 3:
                        break
                    # Capture the original bond type for diagnostics; grafting applies SINGLE for N-closures.
                    try:
                        bt = _bt_ignored
                        if bt not in (Chem.BondType.SINGLE, Chem.BondType.DOUBLE):
                            bt = Chem.BondType.SINGLE
                    except Exception:
                        bt = Chem.BondType.SINGLE
                    closure_specs.append((pep_n_prev, root, bt))

    # C-terminal cap from edited residue (if editing last position): include cap atoms and a closure from the peptide carbonyl C (closure bond is SINGLE)
    if is_last_pos and ed_c_carbonyl is not None and pep_c_carbonyl is not None:
        try:
            # choose dominant cap root in edited residue: N > O > S attached via SINGLE bond to the carbonyl C
            cC_ed = res_mol.GetAtomWithIdx(ed_c_carbonyl)
            candN = candO = candS = -1
            for nb in cC_ed.GetNeighbors():
                j = nb.GetIdx()
                if j == ed_ca_idx: continue
                b = res_mol.GetBondBetweenAtoms(ed_c_carbonyl, j)
                if not b: continue
                if nb.GetAtomicNum() == 7 and b.GetBondType() == Chem.BondType.SINGLE: candN = j
                elif nb.GetAtomicNum() == 8 and b.GetBondType() == Chem.BondType.SINGLE: candO = j
                elif nb.GetAtomicNum() == 16 and b.GetBondType() == Chem.BondType.SINGLE: candS = j
            cap_root = candN if candN >= 0 else (candO if candO >= 0 else (candS if candS >= 0 else -1))
            if cap_root >= 0:
                blocked = {ed_ca_idx, ed_c_carbonyl}
                comp = []
                st = [cap_root]
                seen = set(blocked)
                while st:
                    u = st.pop()
                    if u in seen: continue
                    seen.add(u)
                    comp.append(u)
                    au = res_mol.GetAtomWithIdx(u)
                    for nb2 in au.GetNeighbors():
                        v = nb2.GetIdx()
                        if v not in seen and res_mol.GetAtomWithIdx(v).GetAtomicNum() != 1 and v not in blocked:
                            st.append(v)
                for aidx in comp:
                    graft_branch.add(aidx)
                closure_specs.append((pep_c_carbonyl, cap_root, Chem.BondType.SINGLE))
        except Exception:
            pass

    # --- Graft ---
    if graft_branch:
        roots = expected_roots  # C-alpha roots (side chain)
        if roots:
            # Normal case: side chain via C-alpha, plus optional N-closures if present
            mol_after_cut, idx_map = _graft_sidechain(
                mol_after_cut,
                ca_idx2,
                res_mol,
                graft_branch,
                roots,
                extra_closures=closure_specs  # may be []
            )

            # Debug: check CA neighbors right after graft
            if LOGGER.isEnabledFor(logging.DEBUG):
                ca_atom = mol_after_cut.GetAtomWithIdx(ca_idx2)
                neighs = [(nb.GetIdx(), nb.GetAtomicNum(),
                        mol_after_cut.GetBondBetweenAtoms(ca_idx2, nb.GetIdx()).GetBondType())
                        for nb in ca_atom.GetNeighbors()]
                LOGGER.debug("[DBG assembl] after graft, CA_idx2=%s neighbors=%s", ca_idx2, neighs)

        elif closure_specs:
            # Pure N-substitution (glycine-like side; no C-alpha roots): attach only via N
            mol_after_cut, idx_map = _graft_sidechain(
                mol_after_cut,
                ca_idx2,
                res_mol,
                graft_branch,
                [], # no C-alpha roots
                extra_closures=closure_specs
            )
        else:
            raise RuntimeError("Edited residue side graph found, but neither C-alpha roots nor N-substituent closures were found.")
    else:
        # Glycine-like case: no C-alpha roots and no N-closures. After removing the side chain,
        # ensure the alpha carbon allows implicit hydrogens so it doesn't appear as a radical.
        idx_map = {}
        try:
            mol_after_cut, ca_idx2, _ = _strip_protium_and_zero_Hcount_on_atom(mol_after_cut, ca_idx2)
        except Exception:
            pass
        _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)


    # Debug: CIP at CA just before enforcement
    if LOGGER.isEnabledFor(logging.DEBUG):
        try:
            Chem.AssignStereochemistry(mol_after_cut, force=True, flagPossibleStereoCenters=True)
            _cip_pre_enf = mol_after_cut.GetAtomWithIdx(ca_idx2).GetProp("_CIPCode") if mol_after_cut.GetAtomWithIdx(ca_idx2).HasProp("_CIPCode") else None
            LOGGER.debug("[DBG assembl] CIP_before_enforce=%s", _cip_pre_enf)
        except Exception as _e:
            LOGGER.debug("[DBG assembl] CIP_before_enforce probe failed: %s: %s", type(_e).__name__, _e)


    if LOGGER.isEnabledFor(logging.DEBUG):
        dbg_smiles = Chem.MolToSmiles(mol_after_cut, isomericSmiles=True, canonical=False)
        LOGGER.debug("[DBG assembl] SMILES after enforce (non-canon): %s", dbg_smiles)
        dbg_smiles_can = Chem.MolToSmiles(mol_after_cut, isomericSmiles=True, canonical=True)
        LOGGER.debug("[DBG assembl] SMILES after enforce (canonical): %s", dbg_smiles_can)


    # --- ENFORCE ALL STEREOCENTERS (-alpha centers first, then C-alpha last) ---
    _enforce_all_stereo(mol_after_cut, res_mol, idx_map, ed_ca_idx, ca_idx2, graft_branch, ca_should_be_flat, desired_cip)


    # Debug: CIP at CA right after enforcement
    if LOGGER.isEnabledFor(logging.DEBUG):
        try:
            Chem.AssignStereochemistry(mol_after_cut, force=True, flagPossibleStereoCenters=True)
            _cip_post_enf = mol_after_cut.GetAtomWithIdx(ca_idx2).GetProp("_CIPCode") if mol_after_cut.GetAtomWithIdx(ca_idx2).HasProp("_CIPCode") else None
            LOGGER.debug("[DBG assembl] CIP_after_enforce=%s", _cip_post_enf)
        except Exception as _e:
            LOGGER.debug("[DBG assembl] CIP_after_enforce probe failed: %s: %s", type(_e).__name__, _e)

    # Final thorough sanitize (full) to ensure aromaticity perception is restored; then robust SMILES with fallback
    try:
        Chem.SanitizeMol(mol_after_cut)
    except Exception:
        # Try a milder pass; RDKit should still produce a valid SMILES if graph is consistent
        _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)

    # Debug: final CIP at CA before SMILES
    if LOGGER.isEnabledFor(logging.DEBUG):
        try:
            Chem.AssignStereochemistry(mol_after_cut, force=True, flagPossibleStereoCenters=True)
            _cip_final = mol_after_cut.GetAtomWithIdx(ca_idx2).GetProp("_CIPCode") if mol_after_cut.GetAtomWithIdx(ca_idx2).HasProp("_CIPCode") else None
            LOGGER.debug("[DBG assembl] FINAL CIP_at_CA=%s", _cip_final)
        except Exception as _e:
            LOGGER.debug("[DBG assembl] FINAL CIP probe failed: %s: %s", type(_e).__name__, _e)

    # Fragment handling: prefer largest heavy-atom component without building all submols
    if LOGGER.isEnabledFor(logging.DEBUG):
        try:
            _frags_dbg = Chem.GetMolFrags(mol_after_cut, asMols=True, sanitizeFrags=False)
            LOGGER.debug("[DBG assembl] fragment count: %s", len(_frags_dbg))
            for i, frag in enumerate(_frags_dbg):
                LOGGER.debug("[DBG assembl] frag[%d] SMILES=%s", i, Chem.MolToSmiles(frag, isomericSmiles=True, canonical=True))
        except Exception:
            pass

    frags_idx = Chem.GetMolFrags(mol_after_cut, asMols=False, sanitizeFrags=False)
    if len(frags_idx) > 1:
        try:
            # choose fragment with maximum heavy-atom count
            best = None  # (count, tuple_of_atom_idx)
            for frag in frags_idx:
                c = 0
                for ai in frag:
                    try:
                        if mol_after_cut.GetAtomWithIdx(ai).GetAtomicNum() > 1:
                            c += 1
                    except Exception:
                        pass
                if best is None or c > best[0]:
                    best = (c, frag)
            if best is not None:
                keep = set(best[1])
                rw_main = Chem.RWMol(mol_after_cut)
                to_del = [i for i in range(mol_after_cut.GetNumAtoms()) if i not in keep]
                for i in sorted(to_del, reverse=True):
                    rw_main.RemoveAtom(i)
                mol_after_cut = rw_main.GetMol()
                try:
                    Chem.SanitizeMol(mol_after_cut)
                except Exception:
                    _safe_sanitize(mol_after_cut, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
        except Exception:
            pass

    # Prefer robust whole-molecule SMILES; canonical keeps @/@@
    try:
        out_smiles = Chem.MolToSmiles(mol_after_cut, isomericSmiles=True, canonical=True)
    except Exception:
        out_smiles = Chem.MolToSmiles(mol_after_cut, isomericSmiles=True, canonical=False)

    # If for any reason it doesn't re-parse, try MolBlock rebuild once
    if Chem.MolFromSmiles(out_smiles) is None:
        try:
            mb = Chem.MolToMolBlock(mol_after_cut)
            m_re = Chem.MolFromMolBlock(mb, sanitize=False)
            try:
                Chem.SanitizeMol(m_re)
            except Exception:
                _safe_sanitize(m_re, ops=SF.SANITIZE_ADJUSTHS | SF.SANITIZE_SETAROMATICITY)
            Chem.AssignStereochemistry(m_re, force=True, cleanIt=True)
            out_smiles = Chem.MolToSmiles(m_re, isomericSmiles=True, canonical=True)
        except Exception:
            out_smiles = Chem.MolToSmiles(mol_after_cut, isomericSmiles=True, canonical=False)

    # Final guard: if still unparsable, raise (should be very rare now)
    if Chem.MolFromSmiles(out_smiles) is None:
        raise ValueError(
            f"Assembled SMILES could not be parsed (len={len(out_smiles)}). "
            f"This usually means a residual valence/stereo metadata issue."
        )

    # --- Round-trip lock-in for the EDITED position only ---
    try:
        # Re-parse what we're about to return
        m_rt = Chem.MolFromSmiles(out_smiles)
        _safe_sanitize(m_rt)
        Chem.AssignStereochemistry(m_rt, force=True, cleanIt=True)

        # Find CA at the edited 'position' in the round-tripped mol
        ca_order_rt = pepbreak.find_peptide_chain_order(m_rt)
        if 1 <= position <= len(ca_order_rt):
            ca_idx_rt = ca_order_rt[position - 1]

            # Lock-in according to user intent
            T = Chem.rdchem.ChiralType
            if ca_should_be_flat:
                # Keep C-alpha flat
                m_rt.GetAtomWithIdx(ca_idx_rt).SetChiralTag(T.CHI_UNSPECIFIED)
            else:
                if desired_cip in ("R", "S"):
                    # Deterministically choose CW/CCW so that final CIP == desired_cip
                    for trial in (T.CHI_TETRAHEDRAL_CW, T.CHI_TETRAHEDRAL_CCW):
                        m_rt.GetAtomWithIdx(ca_idx_rt).SetChiralTag(trial)
                        Chem.AssignStereochemistry(m_rt, force=True, cleanIt=True)
                        if _cip(m_rt, ca_idx_rt) == desired_cip:
                            break
                    # If neither yielded the exact letter (extremely rare), leave as last set
                else:
                    # No CIP letter; mirror the tag we set on the working mol (if any)
                    tag_now = mol_after_cut.GetAtomWithIdx(ca_idx2).GetChiralTag()
                    if tag_now != T.CHI_UNSPECIFIED:
                        m_rt.GetAtomWithIdx(ca_idx_rt).SetChiralTag(tag_now)
                        Chem.AssignStereochemistry(m_rt, force=True, cleanIt=True)

            # Rewrite out_smiles from the lock-in molecule
            out_smiles = Chem.MolToSmiles(m_rt, isomericSmiles=True, canonical=True)
    except Exception:
        # If anything fails, fall back to the previously computed out_smiles
        pass

    LOGGER.debug("[DBG assembl] returning out_smiles=%s", out_smiles)
    return out_smiles