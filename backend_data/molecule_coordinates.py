# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-36-36
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi
#
# Third-Party Notices and Licenses
# ================================
# This backend module relies on:
# 1) RDKit (coordinate generation and Molfile conversion): BSD 3-Clause License.
# See corresponding backend module docstrings for detailed attributions.

"""
molecule_coordinates.py
==========================


Purpose and Scope
-----------------
Create Ketcher-ready Molfile (MolBlock) text from a SMILES string using RDKit.
This is a general-purpose coordinate + Molfile export helper in the Molecular
Designer suite (endpoint `/molecule/molfile` in `moldes_api_server.py`). Despite
the historical module name, it works for arbitrary molecules (including peptides)
and can also be invoked as a CLI for ad-hoc conversions.


Public API
----------
- smiles_to_mol(smiles: str, name: str | None = None) -> rdkit.Chem.Mol
  Parse the SMILES, apply basic cleanup, set the title, and remove any existing
  conformers so a fresh 2D layout can be computed.

- compute_2d_coords(mol: Mol, use_coordgen: bool = True) -> None
  Assigns stereochemistry, generates 2D coordinates (prefer CoordGen; falls
  back to RDKit native). When falling back or forcing native, any global
  rdDepictor preference toggles are restored to their previous values to avoid
  side effects in a long-running process (the API server).

- mol_to_molblock(mol: Mol, force_v3000: bool = False, kekulize: bool = True) -> str
  Serializes the molecule to a Molfile string. Uses V3000 when requested and
  tries to include stereo and respect the `kekulize` option on newer RDKit
  builds, with safe fallbacks for older APIs (including MolToV3KMolBlock).


Processing Pipeline
-------------------
1) Parse SMILES
   - `smiles_to_mol()` parses SMILES with RDKit (sanitize=True). Errors raise
     ValueError so callers can report a clear message.
2) Title and cleanup
   - Optional `_Name` is set for the Molfile header title block; existing
     conformers are removed to ensure a clean 2D layout.
3) 2D coordinate layout
   - `compute_2d_coords()` assigns stereochemistry, then:
     a) Tries CoordGen (`rdCoordGen.AddCoords`), preferred for macrocycles.
     b) Falls back to RDKit native `Compute2DCoords`. Any `SetPreferCoordGen`
        toggles are wrapped and restored to avoid leaking global prefs.
4) Stereochemistry finalize
   - Re-assigns stereochemistry after layout so atom tags reflect the final
     depiction.
5) Molfile serialization
   - `mol_to_molblock()` writes V3000 when requested (preferred by the UI) and
     V2000 otherwise. It attempts to pass `includeStereo=True` and `kekulize` on
     newer RDKit versions; if the signature is not available, it falls back to a
     compatible call (and finally to `MolToV3KMolBlock` for legacy builds).
6) Output
   - The CLI prints the Molfile to stdout and can also write it to a file.


Determinism and Environment
---------------------------
- Determinism
  - Given the same RDKit version and options (CoordGen on/off, V3000/V2000,
    kekulize), the output Molfile is stable. Different RDKit versions can change
    2D layouts and writer defaults slightly; the module defends with explicit
    options when possible.
- CoordGen preference hygiene
  - When CoordGen is unavailable or native 2D is explicitly requested, the code
    temporarily adjusts `rdDepictor.SetPreferCoordGen(...)` and restores the
    previous value so other parts of the app are not affected.
- Serialization API compatibility
  - The writer tries newer keywords (`includeStereo`, `forceV3000`, `kekulize`)
    and falls back gracefully so the same source can work across RDKit builds.
- Versions
  - Python 3.9+ recommended. RDKit from conda-forge (recent builds) recommended.


CLI Usage
---------
Basic conversion to a V3000 Molfile (printed to stdout):
  python molecule_coordinates.py 'NCC(=O)O'

Write to a file and set a custom title:
  python molecule_coordinates.py 'NCC(=O)O' -o glycine.mol --name 'Glycine'

Force V2000 and disable kekulization (V2000 path):
  python molecule_coordinates.py 'NCC(=O)O' --no-v3000 --no-kekulize

Disable CoordGen and use RDKit native 2D:
  python molecule_coordinates.py 'NCC(=O)O' --no-coordgen

Flags
- --v3000 / --no-v3000  : choose V3000 (default) or V2000 output
- --no-coordgen         : skip CoordGen and use RDKit native 2D
- --no-kekulize         : do not kekulize (applies to V2000; V3000 tries to
                          honor this option on newer RDKit builds)
- -o, --out             : optional output file path
- --name                : optional title for the Molfile header


Performance Tips
----------------
- Prefer CoordGen for large ring systems and macrocycles for clearer layouts.
- If downstream consumers do not require kekulized V2000, `--no-kekulize` can
  be slightly faster; the UI typically uses V3000, so this matters mainly for
  ad-hoc V2000 output.
- Avoid re-parsing the same SMILES repeatedly in higher layers; the API server
  already caches molblock responses by canonical SMILES + options.


Known Limitations / Caveats
---------------------------
- No 3D coordinates: only 2D depiction is produced.
- Input standardization (salts/tautomers/charges) is not performed here; callers
  should sanitize upstream if needed.
- Molfile text and coordinates can vary across RDKit versions despite efforts to
  pin options; this is expected and harmless for the UI use case (Ketcher load).
- Exceptions from RDKit are surfaced to callers; the CLI exits with code 2 on
  errors and writes a single line to stderr.


Integration Notes
-----------------
This module is used by the API endpoint `/molecule/molfile` in `moldes_api_server.py`.
The web UI requests V3000 first and falls back to V2000 if loading fails.
Outputs are meant to be fed directly into Ketcher (iframe) via text.


"""


import argparse
import sys
from datetime import datetime

# ---------- V2000/V3000 KNOB ----------
# Set True to make V3000 the default, False for V2000:
DEFAULT_V3000 = True
# ---------------------------------

try:
    from rdkit import Chem
    from rdkit.Chem import rdDepictor
except Exception:
    sys.stderr.write("[ERROR] RDKit is required. Install with 'conda install -c conda-forge rdkit' or 'pip install rdkit-pypi'.\n")
    raise


def smiles_to_mol(smiles, name=None):
    mol = Chem.MolFromSmiles(smiles, sanitize=True)
    if mol is None:
        raise ValueError("RDKit could not parse the SMILES.")
    if name:
        mol.SetProp("_Name", name)
    mol.RemoveAllConformers()
    return mol


def compute_2d_coords(mol, use_coordgen=True):
    """Add 2D coords. Prefer CoordGen; fall back to RDKit native.
    Ensures any rdDepictor global preference toggles are restored when possible.
    """
    Chem.AssignStereochemistry(mol, cleanIt=True, force=True)
    if use_coordgen:
        try:
            from rdkit.Chem import rdCoordGen  # CoordGen interface
            rdCoordGen.AddCoords(mol)          # preferred for macrocycles
        except Exception:
            # Fallback to RDKit native with a scoped preferCoordGen(True) if available
            orig_pref = None
            have_getter = False
            try:
                # Not all RDKit builds expose GetPreferCoordGen
                orig_pref = rdDepictor.GetPreferCoordGen()
                have_getter = True
            except Exception:
                pass
            set_ok = False
            try:
                rdDepictor.SetPreferCoordGen(True)
                set_ok = True
            except Exception:
                pass
            try:
                rdDepictor.Compute2DCoords(mol)
            finally:
                if set_ok:
                    try:
                        if have_getter:
                            rdDepictor.SetPreferCoordGen(orig_pref)
                        else:
                            # Best-effort default
                            rdDepictor.SetPreferCoordGen(False)
                    except Exception:
                        pass
    else:
        # Force RDKit native 2D; scope the preference change when possible
        orig_pref = None
        have_getter = False
        try:
            orig_pref = rdDepictor.GetPreferCoordGen()
            have_getter = True
        except Exception:
            pass
        set_ok = False
        try:
            rdDepictor.SetPreferCoordGen(False)
            set_ok = True
        except Exception:
            pass
        try:
            rdDepictor.Compute2DCoords(mol)
        finally:
            if set_ok and have_getter:
                try:
                    rdDepictor.SetPreferCoordGen(orig_pref)
                except Exception:
                    pass
    Chem.AssignStereochemistry(mol, cleanIt=True, force=True)


def mol_to_molblock(mol, force_v3000=False, kekulize=True):
    """Return Molfile text. Use V3000 when requested; otherwise V2000.
    Tries to keep parity for `kekulize` and include stereo metadata where supported.
    """
    if force_v3000:
        # Prefer modern signature; fall back compatibly for older RDKit builds
        try:
            return Chem.MolToMolBlock(mol, forceV3000=True, kekulize=kekulize, includeStereo=True)
        except TypeError:
            try:
                return Chem.MolToMolBlock(mol, forceV3000=True, kekulize=kekulize)
            except TypeError:
                try:
                    return Chem.MolToMolBlock(mol, forceV3000=True)
                except TypeError:
                    return Chem.MolToV3KMolBlock(mol)
    else:
        try:
            return Chem.MolToMolBlock(mol, kekulize=kekulize, includeStereo=True)
        except TypeError:
            try:
                return Chem.MolToMolBlock(mol, kekulize=kekulize)
            except TypeError:
                return Chem.MolToMolBlock(mol)


def main():
    ap = argparse.ArgumentParser(description="Make a Ketcher-ready Molfile with CoordGen 2D coordinates from a SMILES.")
    ap.add_argument("smiles", help="Input SMILES (quote it).")
    ap.add_argument("-o", "--out", help="Optional output .mol path (also prints to STDOUT).")
    ap.add_argument("--name", help="Optional title to embed in the molfile header.")

    # Nice boolean flag with --v3000 / --no-v3000 on Python >= 3.9; portable fallback otherwise.
    try:
        from argparse import BooleanOptionalAction
        ap.add_argument("--v3000", action=BooleanOptionalAction, default=DEFAULT_V3000,
                        help=f"Write V3000 (default: {'on' if DEFAULT_V3000 else 'off'}). Use --no-v3000 to force V2000.")
    except Exception:
        ap.add_argument("--v3000", dest="v3000", action="store_true",
                        help=f"Write V3000 (default: {'on' if DEFAULT_V3000 else 'off'}).")
        ap.add_argument("--no-v3000", dest="v3000", action="store_false", help="Force V2000.")
        ap.set_defaults(v3000=DEFAULT_V3000)

    ap.add_argument("--no-coordgen", action="store_true", help="Disable CoordGen; use RDKit's native 2D.")
    ap.add_argument("--no-kekulize", action="store_true", help="Skip kekulization (applies to V2000 writer).")
    args = ap.parse_args()

    title = args.name or f"RDKit 2D {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}"
    try:
        mol = smiles_to_mol(args.smiles, name=title)
        compute_2d_coords(mol, use_coordgen=not args.no_coordgen)
        molblock = mol_to_molblock(mol, force_v3000=args.v3000, kekulize=not args.no_kekulize)
    except Exception as e:
        sys.stderr.write(f"[ERROR] {e}\n")
        sys.exit(2)

    # Print for copy-paste
    sys.stdout.write(molblock)
    if not molblock.endswith("\n"):
        sys.stdout.write("\n")

    # Optionally write to file
    if args.out:
        try:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(molblock)
            sys.stderr.write(f"[INFO] Wrote molfile to: {args.out}\n")
        except Exception as e:
            sys.stderr.write(f"[WARN] Could not write to file {args.out}: {e}\n")


if __name__ == "__main__":
    main()