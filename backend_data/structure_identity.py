# MD_FILE_VERSION: 1.0.027 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
structure_identity.py

Generate structure identity keys from SMILES.

This script reads a text file containing **one SMILES per line** and writes a
CSV report containing:
  - a strict tautomer-collapsed identity hash (only when tautomer enumeration is complete),
  - two always-available RDKit molhash-based identity hashes, and
  - a best-effort standard InChIKey for cross-checking.

The strict hash is intentionally omitted (left blank) when tautomer enumeration
is incomplete, because any "canonical tautomer" chosen from a truncated
enumeration set can be unstable as an identity key.

What this script DOES
---------------------
- Parse a SMILES into an RDKit Mol.
- Standardize that Mol to a consistent "parent" representation using RDKit
  MolStandardize (cleanup + fragment/charge parenting).
- Generate identity keys from the standardized parent.
- Write one CSV row per input line, including status and error reporting.


Input format
------------
- One SMILES per line (no IDs/names/extra columns).
- Leading/trailing whitespace is stripped.
- Blank lines are skipped.
- The entire line is treated as the SMILES string (no splitting on spaces/tabs).
- Trailing tokens are rejected as invalid SMILES (for example: `CCO ID1` or `CCO<TAB>ID1`).


Output CSV columns (default)
----------------------------
- `input_structure_line_number` (1-based input line number)
- `input_structure_smiles` (the stripped SMILES string)
- `standardized_smiles` (canonical isomeric SMILES after standardization)
- `structure_identity_sha256_hash_strict` (STRICT)
  - Strict tautomer-collapsed identity key.
  - Defined as: `sha256_hex(tautomer_smiles)` where `tautomer_smiles` is the
    canonical isomeric SMILES of the RDKit-picked canonical tautomer.
  - Emitted **only** when tautomer enumeration status is `Completed`.
  - Blank when enumeration is incomplete or when tautomer processing fails.

- `structure_identity_sha256_hash_HetAtomTautomerv2` (ALWAYS)
  - Always-attempted identity key derived from RDKit's molhash function
    `rdMolHash.HashFunction.HetAtomTautomerv2`.
  - The script first computes the underlying RDKit molhash string:
      `molhash = rdMolHash.MolHash(m_standardized, HetAtomTautomerv2)`
    then outputs:
      `sha256_hex(molhash)`
  - This is designed for registration-style matching without enumerating all
    tautomers, which makes it usable even when tautomer enumeration is too large.

- `structure_identity_sha256_hash_HetAtomProtomerv2` (ALWAYS)
  - Always-attempted identity key derived from RDKit's molhash function
    `rdMolHash.HashFunction.HetAtomProtomerv2`.
  - Computed the same way:
      `sha256_hex(rdMolHash.MolHash(m_standardized, HetAtomProtomerv2))`
  - This is typically a more aggressive normalization than the tautomer molhash
    (it may equate additional protomeric forms), so treat it as a broader
    "candidate match" key.

- `structure_identity_standard_InChIKey` (BEST-EFFORT)
  - Standard InChIKey of the standardized parent Mol.
  - Best-effort: blank if RDKit's InChI support is unavailable or if generation fails.
  - This is NOT a strict tautomer key; it is provided as a last-resort cross-check.
- `structure_hash_tautomer_status` (human-readable completeness message)
- `error` (present only for true failures like invalid SMILES; blank for incomplete tautomer enumeration)

Why SHA-256?
------------
All identity keys emitted by this script are 64-char lowercase hex SHA-256
digests. SHA-256 is used here for:
- fixed-length output (easy DB storage and indexing),
- a uniform format across the different underlying identity representations,
- low collision risk for practical registration / lookup use.

Note: SHA-256 here is not for security; it is just a compact deterministic key.


Identity keys: how to use them
------------------------------
The output provides multiple identity keys because no single technique is
perfect across all chemical edge cases and performance constraints.

A typical interpretation is:
- If `structure_identity_sha256_hash_strict` is present AND the status is
  `Completed...`, that strict key is safe to use as your primary registry identity.
- If the status is `Incomplete...`, the strict key is blank by design. Use the
  molhash keys for candidate matching and triage.
- Use `structure_identity_standard_InChIKey` only as an additional sanity check.

This script intentionally does not encode a "matching policy" beyond those
semantics; it only generates the keys and status.


Processing pipeline (end-to-end)
--------------------------------
For each input SMILES:

1) Parse
   - RDKit parses the SMILES into a Mol (`Chem.MolFromSmiles`).
   - Parsing is strict about full-line input; when supported by the installed
     RDKit wrapper, name parsing is disabled so extra trailing text is not
     silently accepted as metadata.

   Optional safety guards (environment variables):
   - `SMILES_PROCESSING_MAX_LINE_LENGTH` (default 0 = unlimited)
     - If > 0, lines longer than this are rejected with `error=line_too_long`.
   - `SMILES_PROCESSING_MAX_ATOMS` (default 0 = unlimited)
     - If > 0, molecules with more atoms are rejected with `error=too_many_atoms`.

2) Standardize (RDKit MolStandardize)
   - `Cleanup`        : normalize/reionize/disconnect metals/etc.
   - `FragmentParent` : collapse salts/mixtures to a parent fragment.
   - `ChargeParent`   : normalize ionization state to a charge parent.

   This step is why the output identity may differ from the raw input SMILES
   even when the chemistry is "the same" (counter-ions removed, charges
   normalized, fragments collapsed, etc.).

   Identity keys derived from the standardized parent:
   - `structure_identity_standard_InChIKey` is computed here (best-effort).
   - The two RDKit molhash keys are also computed here, on the standardized parent.

3) Deterministic round-trip
   - Convert the standardized Mol to a strict canonical isomeric SMILES.
   - Parse that SMILES back to a Mol before tautomer processing.
   - If the re-parse fails, the pipeline falls back to the standardized Mol
     (strict round-trip failures are not fatal by default).

4) Tautomer enumeration + canonical selection (RDKit rdMolStandardize)
    - Enumerate once via `TautomerEnumerator.Enumerate(m)` so we can record:
        - `tautomer_count = len(res)`
        - `tautomer_status = res.status`
    - Pick a canonical tautomer from the enumerated set using:
        - `TautomerEnumerator.PickCanonical(res)`
    - Convert the picked tautomer to canonical isomeric SMILES (`tautomer_smiles`).

   Default tautomer settings (these affect strict identity; keep consistent):
   - `maxTautomers = 500`
   - `maxTransforms = 1500`
   - preserves tetrahedral (sp3) stereochemistry (do not collapse enantiomers)
   - removes bond stereo during tautomer processing (RDKit behavior)
   - removes isotopic Hs at tautomer centers (RDKit behavior)
   - reassigns stereochemistry during tautomer processing (RDKit behavior)

   Rule set:
   - Default RDKit MolStandardize tautomer rules.

5) Hash
    - Strict tautomer identity:
        - compute `sha256(tautomer_smiles)` (hex) **only when** enumeration completed
        - emit as `structure_identity_sha256_hash_strict`, otherwise blank
    - Always-available RDKit molhash identities (no tautomer enumeration required):
        - `structure_identity_sha256_hash_HetAtomTautomerv2`
        - `structure_identity_sha256_hash_HetAtomProtomerv2`


Interpreting the output
-----------------------
`structure_hash_tautomer_status`
  - `Completed, enumerated N tautomers`
    - strict tautomer enumeration completed, strict hash is emitted.
  - `Incomplete, <reason>, enumerated N tautomers, returned a best-effort tautomer`
    - strict enumeration did not complete; strict hash is blank.

`error`
  - Filled only for true failures (invalid SMILES, standardization failure, etc.).
  - Incomplete tautomer enumeration is NOT treated as an error; it is expressed
    via `structure_hash_tautomer_status` and the blank strict hash.

Practical note:
  - The molhash keys are still useful for candidate matching even when strict
    enumeration is incomplete.
  - The InChIKey is best used as a cross-check (it can disagree for valid
    chemistry reasons; do not treat mismatch as definitive).


Notes / limitations
-------------------
- Hashes are only comparable if you use the *same pipeline settings* everywhere.
- Results can change across RDKit releases (standardization + tautomer rules +
  molhash behavior + SMILES canonicalization); pin RDKit versions for backfills.
- Some molecules have combinatorially large tautomer spaces. For those, RDKit
  enumeration can hit `MaxTautomersReached` / `MaxTransformsReached`. The strict
  key will be blank by design in those cases.
- Input and output paths must be different files; in-place overwrite is blocked.

Atom map numbers
----------------
If the input SMILES contains atom map numbers (e.g. `[CH3:1]O`), this script
clears them immediately after parsing (sets all atom map numbers to 0) before
standardization and hashing.

Atom map numbers are typically reaction-mapping metadata and should not affect
structure identity keys.


CLI usage examples
------------------
Basic:
  python structure_identity.py input.smi report.csv

Windows PowerShell (paths with spaces):
  python .\\structure_identity.py \"C:\\Data\\hashing\\input.smi\" \"C:\\Data\\hashing\\report.csv\"

Disable progress output:
  $env:SMILES_PROCESSING_QUIET=1; python .\\structure_identity.py .\\input.smi .\\report.csv

Skip pre-counting lines (faster on very large inputs):
  $env:SMILES_PROCESSING_NO_COUNT=1; python .\\structure_identity.py .\\input.smi .\\report.csv

Limit input size (defense against pathological inputs):
  $env:SMILES_PROCESSING_MAX_LINE_LENGTH=20000
  $env:SMILES_PROCESSING_MAX_ATOMS=400
  python .\\structure_identity.py .\\input.smi .\\report.csv

Inspect non-strict rows (PowerShell):
  Import-Csv .\\report.csv | Where-Object { $_.structure_hash_tautomer_status -like 'Incomplete*' } |
    Select-Object input_structure_line_number,structure_hash_tautomer_status,structure_identity_sha256_hash_HetAtomTautomerv2
"""

from __future__ import annotations

import csv
import hashlib
import os
import re
import sys
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

_RDKit_IMPORT_ERROR: Optional[Exception] = None
_INCHI_IMPORT_ERROR: Optional[Exception] = None
_MOLHASH_IMPORT_ERROR: Optional[Exception] = None
_INCHI_WARNED: bool = False

try:
    from rdkit import Chem  # type: ignore
    from rdkit import RDLogger  # type: ignore
    from rdkit.Chem.MolStandardize import rdMolStandardize as ms  # type: ignore
    try:
        from rdkit.Chem import rdMolHash  # type: ignore
    except Exception as e:  # pragma: no cover
        _MOLHASH_IMPORT_ERROR = e
        rdMolHash = None  # type: ignore[assignment]
    try:
        from rdkit.Chem import inchi  # type: ignore
    except Exception as e:  # pragma: no cover
        _INCHI_IMPORT_ERROR = e
        inchi = None  # type: ignore[assignment]

    RDLogger.DisableLog("rdApp.*")
except Exception as e:  # pragma: no cover
    _RDKit_IMPORT_ERROR = e
    Chem = None  # type: ignore[assignment]
    ms = None  # type: ignore[assignment]
    rdMolHash = None  # type: ignore[assignment]
    inchi = None  # type: ignore[assignment]


def _require_rdkit() -> None:
    if Chem is None or ms is None or rdMolHash is None:
        detail = f" ({_RDKit_IMPORT_ERROR})" if _RDKit_IMPORT_ERROR else ""
        if rdMolHash is None and _MOLHASH_IMPORT_ERROR is not None:
            detail = f" ({_MOLHASH_IMPORT_ERROR})"
        raise SystemExit(f"[ERROR] RDKit is required but not available{detail}.")


_TRUE = {"1", "true", "yes", "y", "on"}
_FALSE = {"0", "false", "no", "n", "off", ""}


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    v = raw.strip().lower()
    if v in _TRUE:
        return True
    if v in _FALSE:
        return False
    # If user sets a weird value, prefer safety: do not flip behavior unexpectedly.
    return default


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return int(raw.strip())
    except Exception:
        return default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return float(raw.strip())
    except Exception:
        return default


class _RuntimeLRU:
    def __init__(self, capacity: int = 256):
        self.capacity = max(1, int(capacity))
        self._od: "OrderedDict[str, str]" = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[str]:
        with self._lock:
            try:
                val = self._od.pop(key)
            except KeyError:
                return None
            self._od[key] = val
            return val

    def put(self, key: str, value: str) -> None:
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


def _clean_text(v: Any) -> str:
    return str(v or "").strip()


_SAN_RX_BENZ_EXPL_EXACT = re.compile(r"C1C=CC=CC=1")
_SAN_RX_CO2H_WEIRD = re.compile(r"C\(O\)=O")

_SAN_LRU_CAP = max(1, _env_int("SAN_LRU_CAP", 256))
_SAN_LRU_ENABLED = _env_bool("SAN_LRU", True)
_SAN_LRU = _RuntimeLRU(capacity=_SAN_LRU_CAP) if _SAN_LRU_ENABLED else None

_MAX_LINE_LEN_RUNTIME = _env_int("SMILES_PROCESSING_MAX_LINE_LENGTH", 0)
_MAX_ATOMS_RUNTIME = _env_int("SMILES_PROCESSING_MAX_ATOMS", 0)

_RUNTIME_TLS = threading.local()

_RUNTIME_IDENTITY_KEY_ORDER = (
    "structure_identity_sha256_hash_strict",
    "structure_identity_sha256_hash_HetAtomTautomerv2",
    "structure_identity_sha256_hash_HetAtomProtomerv2",
    "structure_identity_standard_InChIKey",
    "standardized_smiles",
)


@dataclass(frozen=True)
class PipelineConfig:
    # Standardization
    standardize: bool = True
    fragment_parent: bool = True
    charge_parent: bool = True

    # Tautomer enumerator controls:
    tautomer_max_tautomers: int = 500
    tautomer_max_transforms: int = 1500

    # These are identity-critical:
    # - sp3 stereo preservation is important for not collapsing enantiomers.
    tautomer_preserve_sp3_stereo: bool = True
    tautomer_preserve_bond_stereo: bool = False

    # Tautomer behavior controls exposed via CleanupParameters:
    # Keep defaults aligned with RDKit defaults unless you explicitly change them.
    tautomer_remove_isotopic_hs: bool = True
    tautomer_reassign_stereo: bool = True

    # Determinism
    deterministic_roundtrip: bool = True
    strict_roundtrip: bool = False  # if True, round-trip parse failure becomes an error

@dataclass(frozen=True)
class MoleculeIdentity:
    sha256_hash_strict: str
    sha256_hash_HetAtomTautomerv2: str
    sha256_hash_HetAtomProtomerv2: str


def _sha256_hex(data: str) -> str:
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def _registration_tautomer_status_message(*, status_name: str, tautomer_count: object) -> str:
    """
    Build the human-readable `structure_hash_tautomer_status` message.

    `tautomer_count` is accepted as object because RDKit wrappers can sometimes
    yield non-int-ish values; we still want a stable string.
    """
    count_str = ""
    try:
        # Prefer a clean integer, but fall back to stringification.
        count_str = str(int(tautomer_count))
    except Exception:
        count_str = str(tautomer_count) if tautomer_count is not None else ""

    if status_name == "Completed":
        return f"Completed, enumerated {count_str} tautomers".strip()

    reason_map = {
        "MaxTautomersReached": "tautomer max reached",
        "MaxTransformsReached": "transform max reached",
        "Canceled": "canceled",
        "Unknown": "unknown",
    }
    reason = reason_map.get(status_name, status_name or "unknown")
    return f"Incomplete, {reason}, enumerated {count_str} tautomers, returned a best-effort tautomer".strip()


def _parse_smiles(smi: str) -> Optional["Chem.Mol"]:
    _require_rdkit()
    smi = (smi or "").strip()
    if not smi:
        return None
    # RDKit typically returns None on parse failure.
    try:
        # Enforce "entire line is SMILES": do not treat trailing tokens as a name.
        try:
            params = Chem.SmilesParserParams()
            params.parseName = False
            m = Chem.MolFromSmiles(smi, params)
        except Exception:
            m = Chem.MolFromSmiles(smi)
        if m is None:
            return None

        # Atom map numbers (e.g. `[CH3:1]O`) are metadata and should not affect identity.
        try:
            for atom in m.GetAtoms():
                if atom.GetAtomMapNum():
                    atom.SetAtomMapNum(0)
        except Exception:
            pass

        return m
    except Exception:
        return None


def _mol_to_canonical_smiles(m: "Chem.Mol", *, include_stereo: bool) -> str:
    _require_rdkit()
    if m is None:
        return ""
    try:
        m2 = m
        if not include_stereo:
            m2 = Chem.Mol(m)
            Chem.RemoveStereochemistry(m2)
        # Ensure stereochemistry perception is up-to-date and deterministic.
        try:
            Chem.AssignStereochemistry(m2, force=True, cleanIt=True)
        except Exception:
            pass
        return Chem.MolToSmiles(m2, isomericSmiles=True, canonical=True)
    except Exception:
        return ""


def _rewrite_smiles_input_text(smi: str) -> str:
    s1 = _SAN_RX_BENZ_EXPL_EXACT.sub("C1=CC=CC=C1", smi)
    s1 = _SAN_RX_CO2H_WEIRD.sub("C(=O)O", s1)
    return s1


def sanitize_input_smiles(smiles: str) -> str:
    """
    Best-effort runtime cleanup for non-identity API routes that need a stable
    canonical SMILES string but do not require full identity hashing.
    """
    raw = _clean_text(smiles)
    if not raw:
        return ""

    try:
        if _SAN_LRU is not None:
            hit = _SAN_LRU.get(raw)
            if hit is not None:
                return hit
    except Exception:
        pass

    if Chem is None:
        return raw

    candidates = []
    for cand in (_rewrite_smiles_input_text(raw), raw):
        c = _clean_text(cand)
        if c and c not in candidates:
            candidates.append(c)

    out = ""
    for cand in candidates:
        m = _parse_smiles(cand)
        if m is None:
            continue
        out = _clean_text(_mol_to_canonical_smiles(m, include_stereo=True))
        if out:
            break

    if not out:
        out = raw

    try:
        if _SAN_LRU is not None:
            _SAN_LRU.put(raw, out)
    except Exception:
        pass
    return out


def _mol_to_standard_inchikey(m: "Chem.Mol") -> str:
    """
    Compute a *standard* InChIKey for a Mol.

    This is used only as an optional cross-check column. It is intentionally
    best-effort and must never cause the hashing pipeline to fail.
    """
    _require_rdkit()
    global _INCHI_WARNED

    if inchi is None:
        if not _INCHI_WARNED and not _env_bool("SMILES_PROCESSING_QUIET", False):
            detail = f" ({_INCHI_IMPORT_ERROR})" if _INCHI_IMPORT_ERROR else ""
            sys.stderr.write(
                f"[WARN] RDKit InChI support is not available; structure_identity_standard_InChIKey will be blank{detail}.\n"
            )
            _INCHI_WARNED = True
        return ""
    if m is None:
        return ""
    try:
        return str(inchi.MolToInchiKey(m) or "")
    except Exception as e:
        if not _INCHI_WARNED and not _env_bool("SMILES_PROCESSING_QUIET", False):
            sys.stderr.write(
                f"[WARN] InChIKey generation failed ({type(e).__name__}); structure_identity_standard_InChIKey will be blank for some rows.\n"
            )
            _INCHI_WARNED = True
        return ""


def _mol_to_rdkit_molhash(m: "Chem.Mol", func: "rdMolHash.HashFunction") -> str:
    """
    Compute an RDKit `rdMolHash.MolHash` string (best-effort).
    """
    _require_rdkit()
    if m is None:
        return ""
    try:
        # Ensure stereochemistry perception is up-to-date.
        try:
            Chem.AssignStereochemistry(m, force=True, cleanIt=True)
        except Exception:
            pass
        return str(rdMolHash.MolHash(m, func) or "")
    except Exception:
        return ""


def _count_candidate_lines(path: Path) -> int:
    count = 0
    with path.open("r", encoding="utf-8-sig") as f:
        for raw in f:
            if raw.strip():
                count += 1
    return count


def _build_cleanup_params(cfg: PipelineConfig) -> "ms.CleanupParameters":
    """
    Build CleanupParameters and explicitly align tautomer-related knobs with cfg.
    This makes behavior more auditable and reduces surprises if other APIs use params.
    """
    _require_rdkit()
    params = ms.CleanupParameters()

    # These fields are part of CleanupParameters in the rdMolStandardize Python wrapper.
    # Keep them aligned with cfg.
    params.maxTautomers = max(1, int(cfg.tautomer_max_tautomers))
    params.maxTransforms = max(1, int(cfg.tautomer_max_transforms))
    params.tautomerRemoveSp3Stereo = (not bool(cfg.tautomer_preserve_sp3_stereo))
    params.tautomerRemoveBondStereo = (not bool(cfg.tautomer_preserve_bond_stereo))
    params.tautomerRemoveIsotopicHs = bool(cfg.tautomer_remove_isotopic_hs)
    params.tautomerReassignStereo = bool(cfg.tautomer_reassign_stereo)

    return params


def _configure_tautomer_enumerator(te: "ms.TautomerEnumerator", cfg: PipelineConfig) -> None:
    """
    Apply config to TautomerEnumerator using the public Python wrapper API.

    This is fail-fast: if a setter is missing or errors, we raise because
    producing hashes with unintended defaults is unsafe.
    """
    _require_rdkit()
    # These methods are present in the Python wrapper in current RDKit builds.
    te.SetMaxTautomers(max(1, int(cfg.tautomer_max_tautomers)))
    te.SetMaxTransforms(max(1, int(cfg.tautomer_max_transforms)))
    te.SetRemoveSp3Stereo(not bool(cfg.tautomer_preserve_sp3_stereo))
    te.SetRemoveBondStereo(not bool(cfg.tautomer_preserve_bond_stereo))
    te.SetReassignStereo(bool(cfg.tautomer_reassign_stereo))


def _build_tautomer_enumerator(cfg: PipelineConfig, params: "ms.CleanupParameters") -> "ms.TautomerEnumerator":
    _require_rdkit()
    # Construct enumerator from parameters (captures isotopic-H behavior too).
    te = ms.TautomerEnumerator(params)

    _configure_tautomer_enumerator(te, cfg)

    # Basic sanity verification: ensure key limits match what we think we set.
    if te.GetMaxTautomers() != max(1, int(cfg.tautomer_max_tautomers)):
        raise RuntimeError("TautomerEnumerator MaxTautomers mismatch after configuration.")
    if te.GetMaxTransforms() != max(1, int(cfg.tautomer_max_transforms)):
        raise RuntimeError("TautomerEnumerator MaxTransforms mismatch after configuration.")
    if te.GetRemoveSp3Stereo() != (not bool(cfg.tautomer_preserve_sp3_stereo)):
        raise RuntimeError("TautomerEnumerator RemoveSp3Stereo mismatch after configuration.")
    if te.GetRemoveBondStereo() != (not bool(cfg.tautomer_preserve_bond_stereo)):
        raise RuntimeError("TautomerEnumerator RemoveBondStereo mismatch after configuration.")
    if te.GetReassignStereo() != bool(cfg.tautomer_reassign_stereo):
        raise RuntimeError("TautomerEnumerator ReassignStereo mismatch after configuration.")

    return te


def standardize_mol(m: "Chem.Mol", cfg: PipelineConfig, params: "ms.CleanupParameters") -> Optional["Chem.Mol"]:
    _require_rdkit()
    if m is None:
        return None
    try:
        m2 = Chem.Mol(m)
    except Exception:
        return None

    if not cfg.standardize:
        return m2

    try:
        m2 = ms.Cleanup(m2, params)
        if m2 is None:
            return None

        # Fragment policy (salt/mixture handling)
        if cfg.fragment_parent or cfg.charge_parent:
            # skipStandardize=True (we already did Cleanup)
            m2 = ms.FragmentParent(m2, params, True)
            if m2 is None:
                return None

        # Charge policy
        if cfg.charge_parent:
            # skipStandardize=True (we already did Cleanup / fragment)
            m2 = ms.ChargeParent(m2, params, True)
            if m2 is None:
                return None

        return m2
    except Exception:
        return None


def _tautomer_status_name(status: object) -> str:
    """
    Convert a TautomerEnumeratorStatus enum value to a stable string.
    """
    _require_rdkit()
    try:
        # Preferred: match known enum singletons.
        if status == ms.TautomerEnumeratorStatus.Completed:
            return "Completed"
        if status == ms.TautomerEnumeratorStatus.MaxTautomersReached:
            return "MaxTautomersReached"
        if status == ms.TautomerEnumeratorStatus.MaxTransformsReached:
            return "MaxTransformsReached"
        if status == ms.TautomerEnumeratorStatus.Canceled:
            return "Canceled"
    except Exception:
        pass
    # Fallback:
    return str(status) if status is not None else "Unknown"


def normalize_and_hash(
    smiles: str,
    *,
    cfg: PipelineConfig,
    params: "ms.CleanupParameters",
    te: "ms.TautomerEnumerator",
    max_line_len: int,
    max_atoms: int,
) -> tuple[Optional[MoleculeIdentity], str, dict[str, Any]]:
    """
    Returns: (identity_or_None, error_code, row_info)
    """
    _require_rdkit()
    row_info: dict[str, Any] = {}

    smi = _clean_text(smiles)
    if not smi:
        return None, "empty", row_info
    smi = _rewrite_smiles_input_text(smi)
    smi = _clean_text(smi)
    if not smi:
        return None, "empty", row_info
    if max_line_len > 0 and len(smi) > max_line_len:
        return None, "line_too_long", row_info

    m0 = _parse_smiles(smi)
    if m0 is None:
        return None, "invalid_smiles", row_info

    row_info["normalized_input_smiles"] = _clean_text(_mol_to_canonical_smiles(m0, include_stereo=True)) or smi

    if max_atoms > 0:
        try:
            if int(m0.GetNumAtoms()) > max_atoms:
                return None, "too_many_atoms", row_info
        except Exception:
            pass

    m_std = standardize_mol(m0, cfg, params)
    if m_std is None:
        return None, "standardize_failed", row_info

    std_smiles = _mol_to_canonical_smiles(m_std, include_stereo=True)
    if not std_smiles:
        return None, "standardized_smiles_failed", row_info
    row_info["standardized_smiles"] = std_smiles

    row_info["structure_identity_standard_InChIKey"] = _mol_to_standard_inchikey(m_std)

    # Always-available registration-style identities (computed on the standardized parent mol).
    err_true = ""
    molhash_taut = _mol_to_rdkit_molhash(m_std, rdMolHash.HashFunction.HetAtomTautomerv2)
    molhash_prot = _mol_to_rdkit_molhash(m_std, rdMolHash.HashFunction.HetAtomProtomerv2)

    hash_het_atom_tautomer = _sha256_hex(molhash_taut) if molhash_taut else ""
    hash_het_atom_protomer = _sha256_hex(molhash_prot) if molhash_prot else ""

    if not hash_het_atom_tautomer:
        err_true = err_true or "molhash_failed_HetAtomTautomerv2"
    if not hash_het_atom_protomer:
        err_true = err_true or "molhash_failed_HetAtomProtomerv2"

    # Determinism: round-trip through strict canonical isomeric SMILES before tautomer processing.
    m_for_taut = m_std
    if cfg.deterministic_roundtrip:
        try:
            m_round = Chem.MolFromSmiles(std_smiles)
        except Exception:
            m_round = None
        if m_round is not None:
            m_for_taut = m_round
        elif cfg.strict_roundtrip:
            return None, "roundtrip_failed", row_info

    # Tautomer enumeration with status reporting (single enumeration).
    try:
        res = te.Enumerate(m_for_taut)
    except Exception:
        ident = MoleculeIdentity(
            sha256_hash_strict="",
            sha256_hash_HetAtomTautomerv2=hash_het_atom_tautomer,
            sha256_hash_HetAtomProtomerv2=hash_het_atom_protomer,
        )
        err_true = err_true or "tautomer_enumerate_failed"
        return ident, err_true, row_info

    try:
        taut_count = len(res)
    except Exception:
        taut_count = -1

    try:
        status = res.status  # exposed as a property in the Python wrapper
    except Exception:
        status = None

    status_name = _tautomer_status_name(status)
    row_info["tautomer_count"] = taut_count
    row_info["tautomer_status"] = status_name

    completed = False
    try:
        completed = (status == ms.TautomerEnumeratorStatus.Completed)
    except Exception:
        completed = False

    # Policy:
    # - strict hash only when completed
    err_incomplete = ""
    if not completed:
        # If we can't prove completion, never emit strict identity silently.
        err_incomplete = f"tautomer_incomplete_{status_name}"

    # Pick canonical tautomer from the enumerated results (best-effort if enumeration is truncated).
    try:
        m_taut = te.PickCanonical(res)
    except Exception:
        ident = MoleculeIdentity(
            sha256_hash_strict="",
            sha256_hash_HetAtomTautomerv2=hash_het_atom_tautomer,
            sha256_hash_HetAtomProtomerv2=hash_het_atom_protomer,
        )
        err_true = err_true or "tautomer_pick_canonical_failed"
        return ident, err_true, row_info

    taut_smiles = _mol_to_canonical_smiles(m_taut, include_stereo=True) if m_taut is not None else ""

    if not taut_smiles:
        ident = MoleculeIdentity(
            sha256_hash_strict="",
            sha256_hash_HetAtomTautomerv2=hash_het_atom_tautomer,
            sha256_hash_HetAtomProtomerv2=hash_het_atom_protomer,
        )
        err_true = err_true or "tautomer_smiles_failed"
        return ident, err_true, row_info

    hash_taut = _sha256_hex(taut_smiles)
    if not hash_taut:
        ident = MoleculeIdentity(
            sha256_hash_strict="",
            sha256_hash_HetAtomTautomerv2=hash_het_atom_tautomer,
            sha256_hash_HetAtomProtomerv2=hash_het_atom_protomer,
        )
        err_true = err_true or "hash_failed"
        return ident, err_true, row_info

    strict_hash = hash_taut if completed else ""
    ident = MoleculeIdentity(
        sha256_hash_strict=strict_hash,
        sha256_hash_HetAtomTautomerv2=hash_het_atom_tautomer,
        sha256_hash_HetAtomProtomerv2=hash_het_atom_protomer,
    )

    return ident, (err_true or err_incomplete), row_info


def _runtime_pipeline() -> tuple[PipelineConfig, Any, Any]:
    cfg = getattr(_RUNTIME_TLS, "cfg", None)
    params = getattr(_RUNTIME_TLS, "params", None)
    te = getattr(_RUNTIME_TLS, "te", None)
    if cfg is not None and params is not None and te is not None:
        return cfg, params, te

    _require_rdkit()
    cfg = PipelineConfig()
    params = _build_cleanup_params(cfg)
    te = _build_tautomer_enumerator(cfg, params)
    _RUNTIME_TLS.cfg = cfg
    _RUNTIME_TLS.params = params
    _RUNTIME_TLS.te = te
    return cfg, params, te


def _empty_runtime_identity_record(raw_input_smiles: str) -> dict[str, Any]:
    raw = _clean_text(raw_input_smiles)
    return {
        "ok": False,
        "error": "",
        "input_smiles": raw,
        "normalized_input_smiles": "",
        "standardized_smiles": "",
        "structure_identity_sha256_hash_strict": "",
        "structure_identity_sha256_hash_HetAtomTautomerv2": "",
        "structure_identity_sha256_hash_HetAtomProtomerv2": "",
        "structure_identity_standard_InChIKey": "",
        "structure_hash_tautomer_status": "",
        "comparison_key_level": "",
        "comparison_key": "",
        # Compatibility aliases consumed by existing frontend code.
        "smiles": "",
        "hash": "",
    }


def _coerce_runtime_identity_record(identity_like: Any, raw_input_smiles: str = "") -> dict[str, Any]:
    src = identity_like if isinstance(identity_like, dict) else {}
    raw = _clean_text(raw_input_smiles) or _clean_text(src.get("input_smiles"))
    rec = _empty_runtime_identity_record(raw)

    rec["normalized_input_smiles"] = _clean_text(src.get("normalized_input_smiles")) or raw
    std = _clean_text(src.get("standardized_smiles") or src.get("smiles"))
    rec["standardized_smiles"] = std
    rec["structure_identity_sha256_hash_strict"] = _clean_text(src.get("structure_identity_sha256_hash_strict"))
    rec["structure_identity_sha256_hash_HetAtomTautomerv2"] = _clean_text(
        src.get("structure_identity_sha256_hash_HetAtomTautomerv2")
    )
    rec["structure_identity_sha256_hash_HetAtomProtomerv2"] = _clean_text(
        src.get("structure_identity_sha256_hash_HetAtomProtomerv2")
    )
    rec["structure_identity_standard_InChIKey"] = _clean_text(src.get("structure_identity_standard_InChIKey"))
    rec["structure_hash_tautomer_status"] = _clean_text(src.get("structure_hash_tautomer_status"))

    level = _clean_text(src.get("comparison_key_level"))
    key = _clean_text(src.get("comparison_key") or src.get("hash"))
    if not key:
        for field in _RUNTIME_IDENTITY_KEY_ORDER:
            val = _clean_text(rec.get(field))
            if not val:
                continue
            level = field
            key = val
            break
    elif not level:
        for field in _RUNTIME_IDENTITY_KEY_ORDER:
            if _clean_text(rec.get(field)) == key:
                level = field
                break

    rec["comparison_key_level"] = level
    rec["comparison_key"] = key
    rec["smiles"] = std
    rec["hash"] = key
    rec["error"] = _clean_text(src.get("error"))
    rec["ok"] = bool(std and key)
    return rec


def _has_reusable_identity_payload(identity_like: Any) -> bool:
    if not isinstance(identity_like, dict):
        return False
    rec = _coerce_runtime_identity_record(identity_like, _clean_text(identity_like.get("input_smiles")))
    return bool(_clean_text(rec.get("standardized_smiles")) and _clean_text(rec.get("comparison_key")))


def runtime_identity_record_for_smiles(input_smiles: Any, *, precomputed: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """
    Build the runtime structure-identity record consumed by /validate/* and
    /structure/* routes.

    If a trusted precomputed payload is provided, this function reuses it after
    canonical field coercion to avoid duplicate work.
    """
    if _has_reusable_identity_payload(precomputed):
        return _coerce_runtime_identity_record(precomputed, _clean_text(precomputed.get("input_smiles")))

    raw = ""
    if isinstance(input_smiles, dict):
        if _has_reusable_identity_payload(input_smiles):
            return _coerce_runtime_identity_record(input_smiles, _clean_text(input_smiles.get("input_smiles")))
        raw = _clean_text(input_smiles.get("input_smiles") or input_smiles.get("smiles"))
    else:
        raw = _clean_text(input_smiles)

    rec = _empty_runtime_identity_record(raw)
    if not raw:
        rec["error"] = "empty"
        return rec

    try:
        cfg, params, te = _runtime_pipeline()
        ident, err, info = normalize_and_hash(
            raw,
            cfg=cfg,
            params=params,
            te=te,
            max_line_len=_MAX_LINE_LEN_RUNTIME,
            max_atoms=_MAX_ATOMS_RUNTIME,
        )
    except Exception as e:
        rec["error"] = f"{type(e).__name__}: {e}"
        return rec

    rec["normalized_input_smiles"] = _clean_text(info.get("normalized_input_smiles")) or raw
    if ident is None:
        rec["error"] = _clean_text(err) or "invalid_smiles"
        return rec

    std = _clean_text(info.get("standardized_smiles"))
    rec["standardized_smiles"] = std
    rec["structure_identity_sha256_hash_strict"] = _clean_text(getattr(ident, "sha256_hash_strict", ""))
    rec["structure_identity_sha256_hash_HetAtomTautomerv2"] = _clean_text(
        getattr(ident, "sha256_hash_HetAtomTautomerv2", "")
    )
    rec["structure_identity_sha256_hash_HetAtomProtomerv2"] = _clean_text(
        getattr(ident, "sha256_hash_HetAtomProtomerv2", "")
    )
    rec["structure_identity_standard_InChIKey"] = _clean_text(info.get("structure_identity_standard_InChIKey"))

    try:
        rec["structure_hash_tautomer_status"] = _registration_tautomer_status_message(
            status_name=_clean_text(info.get("tautomer_status")),
            tautomer_count=info.get("tautomer_count"),
        )
    except Exception:
        rec["structure_hash_tautomer_status"] = ""

    err_out = _clean_text(err)
    if err_out.startswith("tautomer_incomplete_"):
        err_out = ""
    rec["error"] = err_out

    rec = _coerce_runtime_identity_record(rec, rec.get("input_smiles", raw))
    rec["error"] = err_out
    rec["ok"] = bool(_clean_text(rec.get("standardized_smiles")) and _clean_text(rec.get("comparison_key")))
    return rec


def _print_usage() -> None:
    script = Path(sys.argv[0]).name or "structure_identity.py"
    sys.stderr.write(
        "Usage:\n"
        f"  python {script} input.smi report.csv\n\n"
        "Notes:\n"
        "  - One SMILES per line; blank lines are skipped.\n"
        "  - Leading/trailing whitespace is stripped; internal spaces are preserved.\n"
        "  - Progress is printed to STDERR by default.\n"
        "    - Disable: set SMILES_PROCESSING_QUIET=1\n"
        "    - Interval: set SMILES_PROCESSING_PROGRESS_SECONDS=5 (default)\n"
        "\n"
        "Optional env vars:\n"
        "  SMILES_PROCESSING_NO_COUNT=1\n"
        "  SMILES_PROCESSING_MAX_LINE_LENGTH=0\n"
        "  SMILES_PROCESSING_MAX_ATOMS=0\n"
    )


def main(argv: Optional[list[str]] = None) -> int:
    argv = argv if argv is not None else sys.argv[1:]
    if any(a in ("-h", "--help") for a in argv):
        _print_usage()
        return 0
    if len(argv) != 2:
        _print_usage()
        return 2

    in_path = Path(argv[0])
    out_path = Path(argv[1])

    if not in_path.exists():
        sys.stderr.write(f"[ERROR] Input not found: {in_path}\n")
        return 2
    try:
        in_norm = os.path.normcase(os.path.normpath(str(in_path.resolve(strict=False))))
        out_norm = os.path.normcase(os.path.normpath(str(out_path.resolve(strict=False))))
    except Exception:
        in_norm = os.path.normcase(os.path.normpath(str(in_path.absolute())))
        out_norm = os.path.normcase(os.path.normpath(str(out_path.absolute())))
    if in_norm == out_norm:
        sys.stderr.write("[ERROR] Input and output paths must be different.\n")
        return 2

    _require_rdkit()

    cfg = PipelineConfig()

    params = _build_cleanup_params(cfg)
    te = _build_tautomer_enumerator(cfg, params)

    out_path.parent.mkdir(parents=True, exist_ok=True)

    fieldnames = [
        "input_structure_line_number",
        "input_structure_smiles",
        "standardized_smiles",
        "structure_identity_sha256_hash_strict",
        "structure_identity_sha256_hash_HetAtomTautomerv2",
        "structure_identity_sha256_hash_HetAtomProtomerv2",
        "structure_identity_standard_InChIKey",
        "structure_hash_tautomer_status",
        "error",
    ]

    progress_enabled = not _env_bool("SMILES_PROCESSING_QUIET", False)
    progress_interval_s = max(0.0, _env_float("SMILES_PROCESSING_PROGRESS_SECONDS", 5.0))
    no_count = _env_bool("SMILES_PROCESSING_NO_COUNT", False)

    total = 0 if no_count else _count_candidate_lines(in_path)

    if progress_enabled:
        sys.stderr.write(f"[INFO] Processing {total if total else '?'} SMILES: {in_path} -> {out_path}\n")

    started = time.monotonic()
    last_report = started
    processed = 0

    max_line_len = _env_int("SMILES_PROCESSING_MAX_LINE_LENGTH", 0)
    max_atoms = _env_int("SMILES_PROCESSING_MAX_ATOMS", 0)

    with in_path.open("r", encoding="utf-8-sig") as fin, out_path.open("w", newline="", encoding="utf-8") as fout:
        writer = csv.DictWriter(fout, fieldnames=fieldnames)
        writer.writeheader()

        for line_number, raw in enumerate(fin, 1):
            smi = raw.strip()
            if not smi:
                continue

            processed += 1
            try:
                ident, err, info = normalize_and_hash(
                    smi,
                    cfg=cfg,
                    params=params,
                    te=te,
                    max_line_len=max_line_len,
                    max_atoms=max_atoms,
                )
            except Exception as e:
                ident, err, info = None, f"unexpected_exception_{type(e).__name__}", {}
                if progress_enabled:
                    sys.stderr.write(f"[WARN] line {line_number}: {err}\n")

            # Incomplete tautomer enumeration is not a hard error for this report format.
            error_out = err or ""
            if error_out.startswith("tautomer_incomplete_"):
                error_out = ""

            status_out = ""
            if ident is not None:
                status_out = _registration_tautomer_status_message(
                    status_name=str(info.get("tautomer_status", "")),
                    tautomer_count=info.get("tautomer_count", ""),
                )

            row: dict[str, Any] = {
                "input_structure_line_number": line_number,
                "input_structure_smiles": smi,
                "standardized_smiles": info.get("standardized_smiles", ""),
                "structure_identity_sha256_hash_strict": ident.sha256_hash_strict if ident else "",
                "structure_identity_sha256_hash_HetAtomTautomerv2": (
                    ident.sha256_hash_HetAtomTautomerv2 if ident else ""
                ),
                "structure_identity_sha256_hash_HetAtomProtomerv2": (
                    ident.sha256_hash_HetAtomProtomerv2 if ident else ""
                ),
                "structure_identity_standard_InChIKey": info.get("structure_identity_standard_InChIKey", ""),
                "structure_hash_tautomer_status": status_out,
                "error": error_out,
            }
            writer.writerow(row)

            if progress_enabled and progress_interval_s > 0:
                now = time.monotonic()
                if (now - last_report) >= progress_interval_s:
                    rate = processed / max(0.001, (now - started))
                    if total:
                        pct = processed / total * 100.0
                        sys.stderr.write(
                            f"[INFO] {processed}/{total} ({pct:0.1f}%) rows; {rate:0.2f} rows/s; last input line {line_number}\n"
                        )
                    else:
                        sys.stderr.write(
                            f"[INFO] {processed} rows; {rate:0.2f} rows/s; last input line {line_number}\n"
                        )
                    try:
                        fout.flush()
                    except Exception:
                        pass
                    last_report = now

    if progress_enabled:
        elapsed = time.monotonic() - started
        rate = processed / max(0.001, elapsed)
        sys.stderr.write(f"[INFO] Done: {processed} rows in {elapsed:0.1f}s ({rate:0.2f} rows/s)\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())