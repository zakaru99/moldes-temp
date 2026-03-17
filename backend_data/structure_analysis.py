# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
structure_analysis.py

Structure identity comparison policy helpers.

SMILES parsing, normalization, canonicalization, and identity generation are
owned by `structure_identity.py`.
"""

from __future__ import annotations

from typing import Any

IDENTITY_KEY_ORDER = (
    "structure_identity_sha256_hash_strict",
    "structure_identity_sha256_hash_HetAtomTautomerv2",
    "structure_identity_sha256_hash_HetAtomProtomerv2",
    "structure_identity_standard_InChIKey",
    "standardized_smiles",
)


def _clean(v: Any) -> str:
    return str(v or "").strip()


def preferred_identity_level(identity: dict[str, Any]) -> str:
    for key in IDENTITY_KEY_ORDER:
        if _clean(identity.get(key)):
            return key
    return ""


def preferred_identity_key(identity: dict[str, Any]) -> str:
    key = preferred_identity_level(identity)
    return _clean(identity.get(key)) if key else ""


def structures_equivalent(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """
    Comparison hierarchy with strict-hash mismatch override.
    """
    a_strict = _clean(a.get("structure_identity_sha256_hash_strict"))
    b_strict = _clean(b.get("structure_identity_sha256_hash_strict"))
    if a_strict and b_strict:
        return a_strict == b_strict

    for key in IDENTITY_KEY_ORDER[1:]:
        av = _clean(a.get(key))
        bv = _clean(b.get(key))
        if av and bv:
            return av == bv

    return False