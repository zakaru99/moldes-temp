# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-36-36
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (physicochemical descriptor calculations): BSD 3-Clause License.
# See corresponding backend module docstrings for detailed attributions.

"""
properties_calculator.py
========================


Purpose & Scope
---------------
Compute general phys-chem properties for molecules (including peptides) using RDKit.
Part of the Molecular Designer suite; this module powers the API endpoint
`/calc/molecule_props` and can also be run as a small CLI for ad-hoc calculations.
Outputs are JSON-ready with consistent rounding and guards against non-finite values.


Public API
----------
- compute_properties(smiles: str, fields: Iterable[str]) -> dict[str, Any]


Fields
------
- mw           : Average molecular weight (float, 1 dp)
- formula      : Molecular formula (string)
- tpsa         : Total Polar Surface Area (float, 1 dp)
- hbd          : H-bond donors (int)
- hba          : H-bond acceptors (int)
- clogp        : Crippen logP (float, 2 dp)
- rotb         : Rotatable bonds (int)
- amide        : Count of C(=O)-N single bonds (int)
- fsp3         : Fraction of sp3 carbons (float, 3 dp)
- rings        : Number of rings (int)
- largest_ring : Size of largest ring (int)
- heavy_atoms  : Heavy atom count (int)
- nh_oh        : N or O atoms with at least one H (int)
- no_count     : Total N+O atoms (int)
- charge       : Sum of formal charges (int)


Processing Pipeline
-------------------
1) Parse & validate
   - Parse SMILES to an RDKit Mol; raise ValueError on empty/invalid input.
2) Compute requested fields only
   - Calculate descriptors for the requested keys; ring info is computed once
     if any ring metric is requested.
3) Return JSON-ready mapping
   - Floats are rounded; non-finite results become `None` to preserve valid JSON.

   
Determinism & Environment
-------------------------
- Determinism
  - Outputs are deterministic for a fixed RDKit build; minor numeric drift is
    possible across RDKit versions and parameter updates.
- Requirements
  - Python 3.10+ and a recent RDKit (conda-forge recommended). No external services.
- Logging
  - This module itself does not log; callers should handle logging at the API layer.

  
Usage (Python one-liners)
------------------------
>>> compute_properties('NCC(=O)O', ['mw','tpsa','amide'])
{'mw': 75.1, 'tpsa': 63.3, 'amide': 0}


API Usage (curl)
----------------
POST to the main server at `/calc/molecule_props`:

  curl -sS -X POST "http://127.0.0.1:8765/calc/molecule_props" \
    -H "Content-Type: application/json" \
    -d '{"rows":[{"id":"P1","smiles":"NCC(=O)O"}],"fields":["mw","tpsa","amide"]}'

    
CLI Usage (module entrypoint)
-----------------------------
Run the module directly to compute properties for a single SMILES.

- -s, --smiles   : Input SMILES (required)
- -f, --field    : Property key to compute (repeatable)
- --all          : Compute all supported fields
- --indent N     : Pretty-print JSON with indentation N

Examples:
  python -m properties_calculator -s 'NCC(=O)O' -f mw -f tpsa -f amide --indent 2
  python properties_calculator.py --smiles 'N[C@@H](C)C(=O)O' --all

  
Performance Tips
----------------
- Request only the fields you need to minimize descriptor work.
- When both ring metrics are requested, a single ring-info pass is shared.


Known Limitations
-----------------
- No salt/tautomer/charge normalization; inputs are used as-is.
- "amide" is structural: any single C-N bond where the carbon is carbonyl
  (double-bonded to O); it is not a full functional-group classifier.

  
"""


from typing import Any, Dict, Iterable
import math

from rdkit import Chem
from rdkit.Chem import Descriptors, Crippen, Lipinski, rdMolDescriptors
from rdkit.Chem.rdchem import Mol


def _round(x: float, ndigits: int) -> float | None:
    """JSON-safe rounding: returns None for non-finite values or errors.
    This prevents NaN/Infinity from leaking into JSON payloads.
    """
    try:
        y = float(x)
        if not math.isfinite(y):
            return None
        return round(y, ndigits)
    except Exception:
        return None


def _amide_bonds_count(mol: Mol) -> int:
    """
    Count amide bonds as occurrences of a single bond between a carbonyl carbon
    (sp2 C double-bonded to O) and a nitrogen.
    """
    if mol is None:
        return 0
    n = 0
    for b in mol.GetBonds():
        try:
            if b.GetBondType() != Chem.BondType.SINGLE:
                continue
            a1 = b.GetBeginAtom()
            a2 = b.GetEndAtom()
            # identify a candidate C-N single bond; we only use the carbon atom below
            c, _ = (a1, a2) if (a1.GetAtomicNum() == 6 and a2.GetAtomicNum() == 7) else (
                (a2, a1) if (a2.GetAtomicNum() == 6 and a1.GetAtomicNum() == 7) else (None, None)
            )
            if c is None:
                continue
            # carbonyl check on the carbon (has O neighbor with double bond)
            is_carbonyl = False
            for nb in c.GetNeighbors():
                bb = mol.GetBondBetweenAtoms(c.GetIdx(), nb.GetIdx())
                if nb.GetAtomicNum() == 8 and bb is not None and bb.GetBondType() == Chem.BondType.DOUBLE:
                    is_carbonyl = True
                    break
            if is_carbonyl:
                n += 1
        except Exception:
            # be defensive; skip problematic bonds
            continue
    return n


## Note: _largest_ring_size was superseded by a single ring-info pass in compute_properties and has been removed to avoid duplication.


def _nh_oh_count(mol: Mol) -> int:
    if mol is None:
        return 0
    c = 0
    for a in mol.GetAtoms():
        try:
            if a.GetAtomicNum() in (7, 8):  # N or O
                # total (explicit+implicit) hydrogens attached
                if a.GetTotalNumHs() > 0:
                    c += 1
        except Exception:
            continue
    return c


def _no_count(mol: Mol) -> int:
    if mol is None:
        return 0
    return sum(1 for a in mol.GetAtoms() if a.GetAtomicNum() in (7, 8))


def _total_charge(mol: Mol) -> int:
    if mol is None:
        return 0
    q = 0
    for a in mol.GetAtoms():
        try:
            q += int(a.GetFormalCharge())
        except Exception:
            pass
    return int(q)


def compute_properties(smiles: str, fields: Iterable[str]) -> Dict[str, Any]:
    """
    Compute requested fields for a single SMILES. Returns a mapping
    of field -> value. If SMILES is invalid, raises ValueError.
    """
    if not smiles:
        raise ValueError("Empty SMILES")
    m = Chem.MolFromSmiles(smiles)
    if m is None:
        raise ValueError("Invalid SMILES")

    out: Dict[str, Any] = {}
    fs = set(fields or [])

    if "mw" in fs:
        out["mw"] = _round(Descriptors.MolWt(m), 1)
    if "formula" in fs:
        out["formula"] = rdMolDescriptors.CalcMolFormula(m)
    if "tpsa" in fs:
        out["tpsa"] = _round(Descriptors.TPSA(m), 1)
    if "hbd" in fs:
        out["hbd"] = int(Lipinski.NumHDonors(m))
    if "hba" in fs:
        out["hba"] = int(Lipinski.NumHAcceptors(m))
    if "clogp" in fs:
        out["clogp"] = _round(Crippen.MolLogP(m), 2)
    if "rotb" in fs:
        out["rotb"] = int(Lipinski.NumRotatableBonds(m))
    if "amide" in fs:
        out["amide"] = int(_amide_bonds_count(m))
    if "fsp3" in fs:
        out["fsp3"] = _round(rdMolDescriptors.CalcFractionCSP3(m), 3)
    # Compute ring metrics once if requested (avoids duplicate work on large molecules)
    if ("rings" in fs) or ("largest_ring" in fs):
        try:
            ri = m.GetRingInfo()
            atom_rings = ri.AtomRings() if ri is not None else []
            rings_count = len(atom_rings)
            largest = max((len(r) for r in atom_rings), default=0)
        except Exception:
            rings_count = 0
            largest = 0
        if "rings" in fs:
            out["rings"] = int(rings_count)
        if "largest_ring" in fs:
            out["largest_ring"] = int(largest)
    if "heavy_atoms" in fs:
        out["heavy_atoms"] = int(m.GetNumHeavyAtoms())
    if "nh_oh" in fs:
        out["nh_oh"] = int(_nh_oh_count(m))
    if "no_count" in fs:
        out["no_count"] = int(_no_count(m))
    if "charge" in fs:
        out["charge"] = int(_total_charge(m))

    return out

__all__ = ["compute_properties"]

if __name__ == "__main__":
    import argparse, json, sys

    SUPPORTED_FIELDS = (
        "mw","formula","tpsa","hbd","hba","clogp","rotb","amide",
        "fsp3","rings","largest_ring","heavy_atoms","nh_oh","no_count","charge"
    )

    p = argparse.ArgumentParser(description="Compute phys-chem properties from SMILES (RDKit).")
    p.add_argument("-s", "--smiles", required=True, help="Input SMILES string")
    p.add_argument("-f", "--field", dest="fields", action="append", default=[],
                   help="Property key to compute (repeatable)")
    p.add_argument("--all", action="store_true", help="Compute all supported fields")
    p.add_argument("--indent", type=int, default=None, help="Pretty-print JSON with indentation")
    args = p.parse_args()

    try:
        fields = list(SUPPORTED_FIELDS) if args.all else [str(f).strip() for f in (args.fields or [])]
        if not args.all:
            unknown = [f for f in fields if f and f not in SUPPORTED_FIELDS]
            if unknown:
                sys.stderr.write(
                    "Unknown field(s): " + ", ".join(unknown) + "\n" +
                    "Supported: " + ", ".join(SUPPORTED_FIELDS) + "\n"
                )
                sys.exit(2)
        res = compute_properties(args.smiles, fields)
        print(json.dumps(res, ensure_ascii=False, indent=args.indent))
    except Exception as e:
        sys.stderr.write(f"Error: {type(e).__name__}: {e}\n")
        sys.exit(1)