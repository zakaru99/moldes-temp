# MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
Split guardrails checker for frontend script wiring.

Purpose:
- Detect split-init hazards where a ready-helper executes callbacks immediately
  ("else fn();") and those callbacks call symbols defined only in later scripts.
- Validate that JS scripts referenced by frontend_index.html exist.

Exit codes:
- 0: no risks found
- 1: one or more risks or missing files found
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import List, Dict, Set


SCRIPT_RE = re.compile(r'<script[^>]+src="/([^\"]+\.js)"', re.IGNORECASE)
FUNC_DEF_RE = re.compile(r"\bfunction\s+([A-Za-z_$][\w$]*)\s*\(")
ASSIGN_DEF_RE = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=")
# Only capture bare-symbol calls, not member calls like obj.filter(...)
CALL_RE = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(")
HELPER_DEF_RE = re.compile(r"function\s+([A-Za-z_$][\w$]*)\s*\(\s*fn\s*\)\s*\{", re.MULTILINE)


IGNORE_CALLS = {
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "function",
    "try",
    "setTimeout",
    "setInterval",
    "requestAnimationFrame",
    "fetch",
    "console",
    "Array",
    "Object",
    "String",
    "Number",
    "Boolean",
    "Math",
    "Date",
}


@dataclass
class Risk:
    file: str
    helper: str
    called_symbol: str
    defined_in: str
    script_order_file: int
    script_order_def: int
    line: int


@dataclass
class OrderViolation:
    before: str
    after: str
    script_order_before: int
    script_order_after: int
    reason: str


REQUIRED_ORDER = [
    # Core globals before modules that run fetches/health checks at load-time.
    ("frontend_config.js", "frontend_identity.js"),
    ("frontend_config.js", "frontend_state_tabs_health_lock.js"),
    # Health lock reads globals initialized in frontend_utils.js.
    ("frontend_utils.js", "frontend_state_tabs_health_lock.js"),
    # Snapshot helpers depend on ID alloc helpers.
    ("frontend_state_tabs_id_alloc.js", "frontend_state_tabs_snapshot.js"),
    # Paste orchestrator must run after split files expose handlers.
    ("frontend_paste_import_common.js", "frontend_paste_import.js"),
    ("frontend_paste_import_detection.js", "frontend_paste_import.js"),
    ("frontend_paste_import_rows.js", "frontend_paste_import.js"),
    # Editor structure tools relies on editor session globals.
    ("frontend_editor_session.js", "frontend_editor_structure_tools.js"),
]


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _scripts_in_order(index_path: Path) -> List[str]:
    text = _read_text(index_path)
    return [m.group(1).strip() for m in SCRIPT_RE.finditer(text)]


def _frontend_dirs(repo_root: Path) -> List[Path]:
    return [
        (repo_root / "frontend_general").resolve(),
        (repo_root / "frontend_data").resolve(),
        (repo_root / "frontend_visuals").resolve(),
        repo_root.resolve(),
    ]


def _resolve_script_path(repo_root: Path, script_name: str) -> Path:
    rel = str(script_name or "").strip().lstrip("/\\")
    for base in _frontend_dirs(repo_root):
        p = (base / rel).resolve()
        if p.exists() and p.is_file():
            return p
    return (repo_root / rel).resolve()


def _extract_defs(text: str) -> Set[str]:
    out: Set[str] = set(FUNC_DEF_RE.findall(text))
    out.update(ASSIGN_DEF_RE.findall(text))
    return out


def _find_matching_brace(text: str, open_idx: int) -> int:
    depth = 0
    i = open_idx
    while i < len(text):
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _extract_ready_helpers(text: str) -> Dict[str, str]:
    helpers: Dict[str, str] = {}
    for m in HELPER_DEF_RE.finditer(text):
        name = m.group(1)
        open_brace = text.find("{", m.start())
        if open_brace < 0:
            continue
        close_brace = _find_matching_brace(text, open_brace)
        if close_brace < 0:
            continue
        body = text[open_brace + 1 : close_brace]
        if "readyState" not in body:
            continue
        if "DOMContentLoaded" not in body:
            continue
        if not re.search(r"\belse\s+fn\s*\(", body):
            continue
        helpers[name] = body
    return helpers


def _extract_helper_callbacks(text: str, helper_name: str) -> List[tuple[int, str]]:
    patt = re.compile(rf"\b{re.escape(helper_name)}\s*\(\s*\(\)\s*=>\s*\{{")
    out: List[tuple[int, str]] = []
    for m in patt.finditer(text):
        open_brace = text.find("{", m.end() - 1)
        if open_brace < 0:
            continue
        close_brace = _find_matching_brace(text, open_brace)
        if close_brace < 0:
            continue
        block = text[open_brace + 1 : close_brace]
        line = text.count("\n", 0, m.start()) + 1
        out.append((line, block))
    return out


def _called_symbols(block: str) -> List[str]:
    names: List[str] = []
    for name in CALL_RE.findall(block):
        if name in IGNORE_CALLS:
            continue
        if name not in names:
            names.append(name)
    return names


def run_check(repo_root: Path) -> dict:
    index_path = _resolve_script_path(repo_root, "frontend_index.html")
    scripts = _scripts_in_order(index_path)
    script_pos = {s: i for i, s in enumerate(scripts)}

    missing_files: List[str] = []
    file_defs: Dict[str, Set[str]] = {}
    def_to_files: Dict[str, List[str]] = {}

    for s in scripts:
        p = _resolve_script_path(repo_root, s)
        if not p.exists() or not p.is_file():
            missing_files.append(s)
            file_defs[s] = set()
            continue
        text = _read_text(p)
        defs = _extract_defs(text)
        file_defs[s] = defs
        for d in defs:
            def_to_files.setdefault(d, []).append(s)

    risks: List[Risk] = []
    order_violations: List[OrderViolation] = []

    for s in scripts:
        p = _resolve_script_path(repo_root, s)
        if not p.exists() or not p.is_file():
            continue
        text = _read_text(p)
        helpers = _extract_ready_helpers(text)
        if not helpers:
            continue

        defs_here = file_defs.get(s, set())

        for helper in helpers:
            callbacks = _extract_helper_callbacks(text, helper)
            for line, block in callbacks:
                for sym in _called_symbols(block):
                    if sym in defs_here:
                        continue
                    files = def_to_files.get(sym) or []
                    if not files:
                        continue
                    earliest = min(files, key=lambda f: script_pos.get(f, 10**9))
                    if script_pos.get(earliest, 10**9) > script_pos.get(s, 10**9):
                        risks.append(
                            Risk(
                                file=s,
                                helper=helper,
                                called_symbol=sym,
                                defined_in=earliest,
                                script_order_file=script_pos.get(s, -1),
                                script_order_def=script_pos.get(earliest, -1),
                                line=line,
                            )
                        )

    for before, after in REQUIRED_ORDER:
        b_pos = script_pos.get(before)
        a_pos = script_pos.get(after)
        if b_pos is None or a_pos is None:
            # Missing scripts are already reported via missing_files.
            continue
        if b_pos >= a_pos:
            order_violations.append(
                OrderViolation(
                    before=before,
                    after=after,
                    script_order_before=b_pos,
                    script_order_after=a_pos,
                    reason="required_precedence",
                )
            )

    # Keep bootstrap last so all globals are ready before it validates/inits.
    if scripts:
        last = scripts[-1]
        if last != "frontend_app_init.js":
            order_violations.append(
                OrderViolation(
                    before="(all_scripts)",
                    after="frontend_app_init.js",
                    script_order_before=len(scripts) - 1,
                    script_order_after=script_pos.get("frontend_app_init.js", -1),
                    reason=f"bootstrap_not_last(last={last})",
                )
            )

    result = {
        "ok": (len(missing_files) == 0 and len(risks) == 0 and len(order_violations) == 0),
        "script_count": len(scripts),
        "missing_files": missing_files,
        "risk_count": len(risks),
        "risks": [asdict(r) for r in risks],
        "order_violation_count": len(order_violations),
        "order_violations": [asdict(v) for v in order_violations],
    }
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description="Frontend split guardrails checker")
    ap.add_argument("--root", default=".", help="Repo root path (default: current directory)")
    ap.add_argument("--json", action="store_true", help="Emit JSON result")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    result = run_check(root)

    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(
            "split_guardrails_check:"
            f" scripts={result['script_count']}"
            f" missing={len(result['missing_files'])}"
            f" risks={result['risk_count']}"
            f" order_violations={result['order_violation_count']}"
        )
        for m in result["missing_files"]:
            print(f"  missing: {m}")
        for r in result["risks"]:
            print(
                "  risk:"
                f" file={r['file']}:{r['line']}"
                f" helper={r['helper']}"
                f" calls={r['called_symbol']}"
                f" defined_in={r['defined_in']}"
                )
        for v in result["order_violations"]:
            print(
                "  order:"
                f" before={v['before']}"
                f" after={v['after']}"
                f" reason={v['reason']}"
            )

    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
