# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

TABS_FOLDER_PREFIX = "moldes_tabs_"
DELETED_FOLDER_PREFIX = "moldes_tabs_deleted_"
LEGACY_FOLDER_PREFIX = "moldes_tabs_legacy_"
USER_DATA_FOLDER_PREFIX = "md_user_data_"
GUEST_FOLDER_SUFFIX = "guest"

# Safety/perf cap: listing may inspect legacy multi-tab exports (potentially large).
TABS_MAX_PARSE_BYTES = int(
    os.environ.get("MOLDES_TABS_MAX_PARSE_BYTES", str(50 * 1024 * 1024)) or str(50 * 1024 * 1024)
)

# In-process allocator for globally unique tab IDs.
# IDs are never reused; gaps are acceptable.
_TAB_ID_ALLOC_LOCK = threading.Lock()
_TAB_SAVE_LOCK = threading.Lock()
_TAB_ID_RESERVED: set[int] = set()


def _tab_uid_from_any(value: Any) -> str:
    try:
        s = str(value or "").strip()
    except Exception:
        s = ""
    return s


def _new_tab_uid() -> str:
    try:
        return f"tabuid_{uuid.uuid4().hex}"
    except Exception:
        return f"tabuid_{uuid.uuid1().hex}"


def _stable_legacy_tab_uid(*, owner: str, tab_id: Optional[int], created_on: Any, source_name: str) -> str:
    raw = f"{str(owner or '').strip()}|{int(tab_id) if isinstance(tab_id, int) else ''}|{str(created_on or '').strip()}|{str(source_name or '').strip()}"
    try:
        return f"legacy_{uuid.uuid5(uuid.NAMESPACE_URL, raw).hex}"
    except Exception:
        return _new_tab_uid()


def _ensure_tab_uid(
    tab: dict[str, Any],
    *,
    owner: str,
    fallback_tab_id: Optional[int],
    created_on: Any,
    source_name: str,
    force_new: bool = False,
) -> str:
    if not isinstance(tab, dict):
        return _new_tab_uid()
    cur = _tab_uid_from_any(tab.get("tab_uid"))
    if not force_new and cur:
        return cur
    if force_new:
        uid = _new_tab_uid()
    else:
        uid = _stable_legacy_tab_uid(
            owner=str(owner or "").strip(),
            tab_id=(int(fallback_tab_id) if isinstance(fallback_tab_id, int) else None),
            created_on=created_on,
            source_name=source_name,
        )
    tab["tab_uid"] = uid
    return uid


def get_tabs_root() -> Path:
    """
    Return the persistent app root folder for tab storage.

    - Source run: folder containing this file (repo root).
    - Frozen run: folder containing the EXE (writable, persistent).
    """
    try:
        override = str(os.environ.get("MOLDES_USER_DATA_BASE", "") or "").strip()
    except Exception:
        override = ""
    if not override:
        try:
            override = str(os.environ.get("MOLDES_TABS_ROOT", "") or "").strip()
        except Exception:
            override = ""
    if override:
        try:
            return Path(override).expanduser().resolve()
        except Exception:
            pass

    frozen = False
    try:
        frozen = bool(getattr(sys, "frozen", False))
    except Exception:
        frozen = False
    if frozen:
        try:
            return Path(sys.executable).resolve().parent
        except Exception:
            pass

    try:
        return Path(__file__).resolve().parent
    except Exception:
        return Path(os.getcwd()).resolve()


def sanitize_username_for_fs(raw: str) -> str:
    try:
        s = str(raw or "")
    except Exception:
        s = ""
    s = re.sub(r"[^A-Za-z0-9]", "", s)
    return s[:32]


def user_folder_suffix_for_session(*, mode: str, user: str) -> str:
    m = str(mode or "").strip().lower()
    if m == "guest":
        return GUEST_FOLDER_SUFFIX
    out = sanitize_username_for_fs(user)
    return out or "user"


def user_data_root_for_suffix(asset_root: Path, suffix: str) -> Path:
    suf = str(suffix or "").strip()
    if not suf:
        raise ValueError("Invalid user-data suffix")
    return (Path(asset_root).resolve() / f"{USER_DATA_FOLDER_PREFIX}{suf}").resolve()


def folder_for_user(asset_root: Path, *, mode: str, user: str) -> Path:
    suffix = user_folder_suffix_for_session(mode=mode, user=user)
    return (user_data_root_for_suffix(asset_root, suffix) / f"{TABS_FOLDER_PREFIX}{suffix}").resolve()


def ensure_user_folder(asset_root: Path, *, mode: str, user: str) -> Path:
    p = folder_for_user(asset_root, mode=mode, user=user)
    p.mkdir(parents=True, exist_ok=True)
    return p


def list_user_folders(asset_root: Path) -> list[tuple[str, Path]]:
    root = Path(asset_root).resolve()
    out: list[tuple[str, Path]] = []
    try:
        for entry in root.iterdir():
            try:
                if not entry.is_dir():
                    continue
                name = entry.name
                if not name.startswith(USER_DATA_FOLDER_PREFIX):
                    continue
                suffix = name[len(USER_DATA_FOLDER_PREFIX) :].strip()
                if not suffix:
                    continue
                if not re.match(r"^[A-Za-z0-9]{1,32}$", suffix):
                    continue
                tabs_dir = (entry.resolve() / f"{TABS_FOLDER_PREFIX}{suffix}").resolve()
                if not tabs_dir.exists() or not tabs_dir.is_dir():
                    continue
                out.append((suffix, tabs_dir))
            except Exception:
                continue
    except FileNotFoundError:
        return []
    except Exception:
        return []
    out.sort(key=lambda it: (it[0].lower(), it[0]))
    return out


_PER_TAB_FILENAME_RE = re.compile(
    r"^tab_(\d{8})_([A-Za-z0-9]{1,32})_(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})\.json$"
)


@dataclass(frozen=True)
class TabListRow:
    key: str
    owner: str
    source_file: str
    source_kind: str  # per_tab | legacy_export | unknown | too_large_to_parse
    tab_name: str
    visibility: Optional[str]  # Open | Hidden | None
    created_by: Optional[str]
    created_on: Optional[str]  # YYYY-MM-DD HH:MM:SS
    modified_by: Optional[str]
    modified_on: Optional[str]  # YYYY-MM-DD HH:MM:SS
    tab_id: Optional[int]

    def to_json(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "owner": self.owner,
            "source_file": self.source_file,
            "source_kind": self.source_kind,
            "tab_name": self.tab_name,
            "visibility": self.visibility,
            "created_by": self.created_by,
            "created_on": self.created_on,
            "modified_by": self.modified_by,
            "modified_on": self.modified_on,
            "tab_id": self.tab_id,
        }


def _ui_ts_from_filename_match(m: re.Match[str]) -> str:
    try:
        y, mo, d, hh, mm, ss = (int(m.group(i)) for i in range(3, 9))
        dt = datetime(y, mo, d, hh, mm, ss)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return ""


def _safe_read_json(path: Path, *, max_bytes: int) -> Optional[dict[str, Any]]:
    try:
        st = path.stat()
        if int(st.st_size) > int(max_bytes):
            return None
    except Exception:
        return None
    try:
        raw = path.read_text("utf-8", errors="replace")
    except Exception:
        return None
    try:
        obj = json.loads(raw) if raw else None
    except Exception:
        obj = None
    return obj if isinstance(obj, dict) else None


def _norm_vis(v: Any) -> Optional[str]:
    s = str(v or "").strip().lower()
    if s in ("open", "visible"):
        return "Open"
    if s in ("hidden", "hide"):
        return "Hidden"
    return None


def _as_ui_ts(v: Any) -> Optional[str]:
    if not v:
        return None
    s = str(v).strip()
    # Accept already formatted UI timestamps.
    if re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$", s):
        return s
    # Accept ISO-ish strings from older exports.
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return None


def list_tabs_for_import_ui(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    scope: str,
) -> dict[str, Any]:
    """
    Return rows for the Import Tabs UI table.

    `scope`:
    - "this": current user only
    - "all":  all users except guest (caller should block guest)
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)

    # Always ensure the current user's folder exists.
    cur_folder = ensure_user_folder(root, mode=m, user=session_user)

    scope0 = str(scope or "").strip().lower()
    if scope0 not in ("all", "this"):
        scope0 = "this"
    if m == "guest":
        scope0 = "this"

    folders: list[tuple[str, Path]]
    if scope0 == "all":
        folders = [(u, p) for (u, p) in list_user_folders(root) if u != GUEST_FOLDER_SUFFIX]
    else:
        folders = [(cur_suffix, cur_folder)]

    rows: list[TabListRow] = []

    for owner, folder in folders:
        try:
            files = sorted([p for p in folder.glob("*.json") if p.is_file()], key=lambda p: p.name.lower())
        except Exception:
            files = []

        for f in files:
            base = f.name
            mname = _PER_TAB_FILENAME_RE.match(base)
            if mname:
                try:
                    tab_id = int(mname.group(1))
                except Exception:
                    tab_id = None
                ts_ui = _ui_ts_from_filename_match(mname) or None
                # Attempt to read minimal metadata if not too large.
                obj = _safe_read_json(f, max_bytes=TABS_MAX_PARSE_BYTES)
                tab_name = None
                visibility = None
                created_on = None
                modified_by = None
                modified_on = ts_ui
                try:
                    if obj:
                        # Future per-tab schema will include these; tolerate variants.
                        tab_name = (obj.get("tab_name") or obj.get("name") or (obj.get("tab") or {}).get("name"))  # type: ignore[union-attr]
                        visibility = _norm_vis(obj.get("visibility") or (obj.get("tab") or {}).get("visibility"))  # type: ignore[union-attr]
                        created_on = _as_ui_ts(obj.get("created_on") or (obj.get("tab") or {}).get("createdOn"))  # type: ignore[union-attr]
                        modified_by = (obj.get("modified_by") or (obj.get("tab") or {}).get("modifiedBy"))  # type: ignore[union-attr]
                        # Prefer JSON modified timestamp when present; otherwise filename timestamp.
                        modified_on_json = _as_ui_ts(obj.get("modified_on") or (obj.get("tab") or {}).get("modifiedOn"))  # type: ignore[union-attr]
                        if modified_on_json:
                            modified_on = modified_on_json
                except Exception:
                    pass

                name_final = str(tab_name or f.stem or "Tab")
                key = f"{owner}|{base}"
                # Hide other users' hidden tabs from "all users" view.
                if scope0 == "all" and owner != cur_suffix and _norm_vis(visibility) == "Hidden":
                    continue
                rows.append(
                    TabListRow(
                        key=key,
                        owner=owner,
                        source_file=base,
                        source_kind="per_tab",
                        tab_name=name_final,
                        visibility=visibility,
                        created_by=owner,
                        created_on=created_on,
                        modified_by=str(modified_by) if modified_by else None,
                        modified_on=modified_on,
                        tab_id=tab_id,
                    )
                )
                continue

            # Legacy: multi-tab export JSON (moldes_export)
            try:
                obj = _safe_read_json(f, max_bytes=TABS_MAX_PARSE_BYTES)
            except Exception:
                obj = None

            if obj is None:
                rows.append(
                    TabListRow(
                        key=f"{owner}|{base}",
                        owner=owner,
                        source_file=base,
                        source_kind="too_large_to_parse",
                        tab_name=f.stem or base,
                        visibility=None,
                        created_by=owner,
                        created_on=None,
                        modified_by=None,
                        modified_on=None,
                        tab_id=None,
                    )
                )
                continue

            try:
                is_export = str(obj.get("__type") or "") == "moldes_export"
                tabs = obj.get("tabs")
            except Exception:
                is_export = False
                tabs = None

            if is_export and isinstance(tabs, list):
                for idx, t in enumerate(tabs):
                    try:
                        nm = None
                        if isinstance(t, dict):
                            nm = t.get("name")
                        tab_name = str(nm or f"Tab {idx + 1}")
                    except Exception:
                        tab_name = f"Tab {idx + 1}"
                    rows.append(
                        TabListRow(
                            key=f"{owner}|{base}|{idx}",
                            owner=owner,
                            source_file=base,
                            source_kind="legacy_export",
                            tab_name=tab_name,
                            visibility=None,
                            created_by=owner,
                            created_on=None,
                            modified_by=None,
                            modified_on=None,
                            tab_id=None,
                        )
                    )
                continue

            # Unknown JSON: represent the file as a single row (best effort).
            rows.append(
                TabListRow(
                    key=f"{owner}|{base}",
                    owner=owner,
                    source_file=base,
                    source_kind="unknown",
                    tab_name=f.stem or base,
                    visibility=None,
                    created_by=owner,
                    created_on=None,
                    modified_by=None,
                    modified_on=None,
                    tab_id=None,
                )
            )

    return {
        "scope": scope0,
        "current_user": cur_suffix,
        "mode": m or "pending",
        "can_all_users": (m != "guest"),
        "rows": [r.to_json() for r in rows],
    }


__all__ = [name for name in globals() if not name.startswith("__")]