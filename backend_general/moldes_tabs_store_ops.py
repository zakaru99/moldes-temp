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

from moldes_tabs_store_core import *
def _ui_now_ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _filename_ts(dt: datetime) -> str:
    return dt.strftime("%Y_%m_%d_%H_%M_%S")


def _dt_from_ui_ts(v: Any) -> Optional[datetime]:
    try:
        s = str(v or "").strip()
    except Exception:
        return None
    if not s:
        return None
    try:
        return datetime.strptime(s, "%Y-%m-%d %H:%M:%S")
    except Exception:
        return None


def _dt_from_iso_ts(v: Any) -> Optional[datetime]:
    try:
        s = str(v or "").strip()
    except Exception:
        return None
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except Exception:
        return None


def _atomic_write_json(path: Path, obj: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(obj, ensure_ascii=False, indent=2)
    tmp = path.with_name(path.name + f".tmp_{uuid.uuid4().hex[:8]}")
    tmp.write_text(raw, "utf-8")
    os.replace(str(tmp), str(path))


def _safe_basename(name: str) -> str:
    s = str(name or "").strip()
    if not s:
        raise ValueError("Missing filename")
    if "/" in s or "\\" in s:
        raise ValueError("Invalid filename")
    if Path(s).name != s:
        raise ValueError("Invalid filename")
    return s


_ROW_KEY_OWNER_RE = re.compile(r"^[A-Za-z0-9]{1,32}$")


def parse_row_key(key: str) -> tuple[str, str, Optional[int]]:
    parts = str(key or "").split("|")
    if len(parts) < 2:
        raise ValueError("Invalid row key")
    owner = str(parts[0] or "").strip()
    if not _ROW_KEY_OWNER_RE.match(owner):
        raise ValueError("Invalid owner in row key")
    filename = _safe_basename(str(parts[1] or "").strip())
    if not filename.lower().endswith(".json"):
        raise ValueError("Row key must reference a .json file")
    idx = None
    if len(parts) >= 3 and str(parts[2]).strip() != "":
        try:
            idx = int(str(parts[2]).strip())
        except Exception:
            raise ValueError("Invalid legacy index in row key") from None
        if idx < 0:
            raise ValueError("Invalid legacy index in row key")
    return owner, filename, idx


def folder_for_suffix(asset_root: Path, suffix: str) -> Path:
    suf = str(suffix or "").strip()
    if not _ROW_KEY_OWNER_RE.match(suf):
        raise ValueError("Invalid folder suffix")
    return (user_data_root_for_suffix(asset_root, suf) / f"{TABS_FOLDER_PREFIX}{suf}").resolve()


def deleted_folder_for_suffix(asset_root: Path, suffix: str) -> Path:
    suf = str(suffix or "").strip()
    if not _ROW_KEY_OWNER_RE.match(suf):
        raise ValueError("Invalid deleted folder suffix")
    return (user_data_root_for_suffix(asset_root, suf) / f"{DELETED_FOLDER_PREFIX}{suf}").resolve()


def legacy_archive_folder_for_suffix(asset_root: Path, suffix: str) -> Path:
    suf = str(suffix or "").strip()
    if not _ROW_KEY_OWNER_RE.match(suf):
        raise ValueError("Invalid legacy folder suffix")
    return (user_data_root_for_suffix(asset_root, suf) / f"{LEGACY_FOLDER_PREFIX}{suf}").resolve()


def find_global_max_tab_id(asset_root: Path) -> int:
    root = Path(asset_root).resolve()
    mx = 0
    try:
        for entry in root.iterdir():
            try:
                if not entry.is_dir():
                    continue
                nm = entry.name
                if not nm.startswith(USER_DATA_FOLDER_PREFIX):
                    continue
                owner = nm[len(USER_DATA_FOLDER_PREFIX) :].strip()
                if not _ROW_KEY_OWNER_RE.match(owner):
                    continue
                scan_dirs = (
                    (entry / f"{TABS_FOLDER_PREFIX}{owner}"),
                    (entry / f"{DELETED_FOLDER_PREFIX}{owner}"),
                    (entry / f"{LEGACY_FOLDER_PREFIX}{owner}"),
                )
                # Scan tabs + deleted + legacy folders for monotonic id allocation.
                for scan_dir in scan_dirs:
                    try:
                        if not scan_dir.exists() or not scan_dir.is_dir():
                            continue
                        for p in scan_dir.rglob("tab_*.json"):
                            try:
                                m = _PER_TAB_FILENAME_RE.match(p.name)
                                if not m:
                                    continue
                                n = int(m.group(1))
                                if n > mx:
                                    mx = n
                            except Exception:
                                continue
                    except Exception:
                        continue
            except Exception:
                continue
    except FileNotFoundError:
        return 0
    except Exception:
        return mx
    return mx


def tab_id_exists_anywhere(asset_root: Path, tab_id: int) -> bool:
    try:
        tid = int(tab_id)
    except Exception:
        return False
    if tid <= 0:
        return False

    root = Path(asset_root).resolve()
    try:
        for entry in root.iterdir():
            try:
                if not entry.is_dir():
                    continue
                nm = entry.name
                if not nm.startswith(USER_DATA_FOLDER_PREFIX):
                    continue
                owner = nm[len(USER_DATA_FOLDER_PREFIX) :].strip()
                if not _ROW_KEY_OWNER_RE.match(owner):
                    continue
                scan_dirs = (
                    (entry / f"{TABS_FOLDER_PREFIX}{owner}"),
                    (entry / f"{DELETED_FOLDER_PREFIX}{owner}"),
                    (entry / f"{LEGACY_FOLDER_PREFIX}{owner}"),
                )
                prefix = f"tab_{int(tid):08d}_{owner}_"
                for scan_dir in scan_dirs:
                    try:
                        if not scan_dir.exists() or not scan_dir.is_dir():
                            continue
                        hit = next((p for p in scan_dir.glob(prefix + "*.json") if p.is_file()), None)
                        if hit is not None:
                            return True
                    except Exception:
                        continue
            except Exception:
                continue
    except FileNotFoundError:
        return False
    except Exception:
        return False
    return False


def reserve_next_tab_ids(asset_root: Path, *, count: int = 1) -> list[int]:
    """
    Reserve globally unique tab IDs in-process.

    Safety properties:
    - Every reservation performs a fresh full scan across all users + deleted + legacy files.
    - IDs reserved in this process are excluded until restart (gaps are allowed).
    - Locking makes reservations thread-safe for concurrent HTTP requests.
    """
    root = Path(asset_root).resolve()
    try:
        n = int(count)
    except Exception:
        n = 1
    n = max(1, min(10_000, n))

    out: list[int] = []
    with _TAB_ID_ALLOC_LOCK:
        floor = int(find_global_max_tab_id(root) or 0)
        candidate = max(1, floor + 1)
        for _ in range(n):
            while candidate in _TAB_ID_RESERVED:
                candidate += 1
            _TAB_ID_RESERVED.add(candidate)
            out.append(int(candidate))
            candidate += 1
    return out


def reserve_next_tab_id(asset_root: Path) -> int:
    ids = reserve_next_tab_ids(asset_root, count=1)
    return int(ids[0]) if ids else 1


def _per_tab_filename(tab_id: int, owner_suffix: str, dt: datetime) -> str:
    owner = str(owner_suffix or "").strip()
    if not _ROW_KEY_OWNER_RE.match(owner):
        raise ValueError("Invalid owner suffix")
    return f"tab_{int(tab_id):08d}_{owner}_{_filename_ts(dt)}.json"


def _cleanup_other_versions(folder: Path, *, tab_id: int, owner_suffix: str, keep_name: str) -> None:
    """
    Enforce: keep only the latest file for a given tab id.
    """
    try:
        prefix = f"tab_{int(tab_id):08d}_{owner_suffix}_"
    except Exception:
        return
    try:
        for p in folder.glob(prefix + "*.json"):
            try:
                if p.name == keep_name:
                    continue
                p.unlink(missing_ok=True)
            except Exception:
                continue
    except Exception:
        return


def _load_json_dict(path: Path, *, max_bytes: int) -> dict[str, Any]:
    obj = _safe_read_json(path, max_bytes=max_bytes)
    if not obj:
        raise ValueError("Invalid or too-large JSON file")
    return obj


def _as_nonneg_int(v: Any, *, default: int = 0) -> int:
    try:
        n = int(v)
    except Exception:
        return int(default)
    if n < 0:
        return int(default)
    return int(n)


def _conflict_tab_name(base_name: str, *, editor: str, ts_ui: str) -> str:
    nm = str(base_name or "").strip() or "New Tab"
    who = str(editor or "").strip() or "user"
    ts = str(ts_ui or "").strip() or _ui_now_ts()
    return f"{nm} (conflict {who} {ts})"


def _extract_tab_export_like(obj: dict[str, Any], *, fallback_tab_id: Optional[int]) -> dict[str, Any]:
    """
    Return the "export-like" per-tab object used by the app import code:
    { id, name, rows, customCols, ... }
    """
    tab = obj.get("tab")
    if isinstance(tab, dict):
        out = dict(tab)
    elif obj.get("__type") == "moldes_export" and isinstance(obj.get("tabs"), list) and obj["tabs"]:
        t0 = obj["tabs"][0]
        out = dict(t0) if isinstance(t0, dict) else {}
    else:
        raise ValueError("Unsupported tab JSON format")

    if out.get("id") is None and fallback_tab_id is not None:
        out["id"] = int(fallback_tab_id)
    # Normalize tab name for UI.
    if out.get("name") is None:
        nm = obj.get("tab_name") or obj.get("name")
        if nm is not None:
            out["name"] = str(nm)
    out["base_revision"] = int(
        _as_nonneg_int(
            obj.get("revision") if isinstance(obj, dict) else 0,
            default=0,
        )
    )
    return out


def load_tabs_for_display(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    keys: list[str],
) -> dict[str, Any]:
    """
    Given Import Tabs row keys, return:
    - tabs: list of export-like per-tab dicts (with `id`)
    - key_map: map oldKey -> resolved per-tab key (migration may change filenames)
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)

    out_tabs: list[dict[str, Any]] = []
    key_map: dict[str, str] = {}

    for k0 in keys:
        owner, filename, legacy_idx = parse_row_key(k0)
        if m == "guest" and owner != GUEST_FOLDER_SUFFIX:
            raise PermissionError("Guest cannot access other users")

        folder = folder_for_suffix(root, owner)
        path = (folder / filename).resolve()
        if folder not in path.parents:
            raise ValueError("Invalid path")
        if not path.exists() or not path.is_file():
            raise FileNotFoundError(f"Missing tab file: {filename}")

        # Legacy multi-tab export row: migrate whole file on first Display.
        if legacy_idx is not None:
            mig = migrate_legacy_export_file(root, owner=owner, filename=filename, session_user=cur_suffix)
            new_key = mig["key_by_index"].get(int(legacy_idx))
            if not new_key:
                raise ValueError("Legacy tab index not found after migration")
            key_map[str(k0)] = str(new_key)
            owner, filename, legacy_idx = parse_row_key(new_key)
            folder = folder_for_suffix(root, owner)
            path = (folder / filename).resolve()

        # Per-tab file
        mname = _PER_TAB_FILENAME_RE.match(filename)
        fallback_id = int(mname.group(1)) if mname else None
        obj = _load_json_dict(path, max_bytes=TABS_MAX_PARSE_BYTES)
        tab = _extract_tab_export_like(obj, fallback_tab_id=fallback_id)
        _ensure_tab_uid(
            tab,
            owner=owner,
            fallback_tab_id=fallback_id,
            created_on=obj.get("created_on"),
            source_name=filename,
            force_new=False,
        )
        out_tabs.append(tab)
        key_map.setdefault(str(k0), f"{owner}|{filename}")

    return {"tabs": out_tabs, "key_map": key_map, "current_user": cur_suffix}


def migrate_legacy_export_file(asset_root: Path, *, owner: str, filename: str, session_user: str) -> dict[str, Any]:
    """
    Convert a legacy `moldes_export` multi-tab JSON in `moldes_tabs_<owner>/` into per-tab files.
    The source file is moved to `moldes_tabs_legacy_<owner>/`.
    """
    root = Path(asset_root).resolve()
    owner_suf = str(owner or "").strip()
    filename0 = _safe_basename(filename)
    folder = folder_for_suffix(root, owner_suf)
    src = (folder / filename0).resolve()
    if folder not in src.parents:
        raise ValueError("Invalid legacy path")
    obj = _load_json_dict(src, max_bytes=TABS_MAX_PARSE_BYTES)
    if str(obj.get("__type") or "") != "moldes_export" or not isinstance(obj.get("tabs"), list):
        raise ValueError("Not a legacy export JSON")
    tabs = obj.get("tabs") or []

    base_dt = _dt_from_iso_ts(obj.get("timestamp")) or datetime.fromtimestamp(src.stat().st_mtime)
    base_ui = base_dt.strftime("%Y-%m-%d %H:%M:%S")

    # Allocate globally unique ids (thread-safe for concurrent requests).
    alloc = reserve_next_tab_ids(root, count=max(1, len(tabs)))
    alloc_idx = 0

    key_by_index: dict[int, str] = {}
    written: list[str] = []

    for idx, t0 in enumerate(tabs):
        t = dict(t0) if isinstance(t0, dict) else {}
        if alloc_idx >= len(alloc):
            tab_id = reserve_next_tab_id(root)
        else:
            tab_id = int(alloc[alloc_idx])
            alloc_idx += 1
        t["id"] = tab_id
        _ensure_tab_uid(
            t,
            owner=owner_suf,
            fallback_tab_id=tab_id,
            created_on=base_ui,
            source_name=filename0,
            force_new=True,
        )
        nm = (t.get("name") if t.get("name") is not None else f"Tab {idx + 1}")
        t["name"] = str(nm)
        dt = base_dt
        out_obj: dict[str, Any] = {
            "__type": "moldes_tab",
            "version": 1,
            "revision": 1,
            "tab_id": tab_id,
            "tab_name": str(nm),
            "visibility": "Open",
            "created_by": owner_suf,
            "created_on": base_ui,
            "modified_by": owner_suf,
            "modified_on": base_ui,
            "tab": t,
        }
        out_name = _per_tab_filename(tab_id, owner_suf, dt)
        out_path = (folder / out_name).resolve()
        _atomic_write_json(out_path, out_obj)
        written.append(out_name)
        key_by_index[int(idx)] = f"{owner_suf}|{out_name}"

    # Move legacy file aside so it stops showing in the table.
    legacy_dir = legacy_archive_folder_for_suffix(root, owner_suf)
    legacy_dir.mkdir(parents=True, exist_ok=True)
    dest = (legacy_dir / filename0).resolve()
    if legacy_dir not in dest.parents:
        raise ValueError("Invalid legacy archive path")
    if dest.exists():
        dest = (legacy_dir / (Path(filename0).stem + f"_{uuid.uuid4().hex[:6]}" + Path(filename0).suffix)).resolve()
    shutil.move(str(src), str(dest))

    return {"written": written, "key_by_index": key_by_index}


def copy_tabs_for_user(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    keys: list[str],
) -> dict[str, Any]:
    """
    Create owned copies (new tab ids) of selected tab rows.
    Copy is allowed for any visible tab; saved into current user's folder.
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)
    if m == "guest":
        # Guest can copy only their own (since they cannot see others).
        pass

    cur_folder = ensure_user_folder(root, mode=m, user=session_user)
    now_dt = datetime.now()
    now_ui = now_dt.strftime("%Y-%m-%d %H:%M:%S")

    created: list[dict[str, Any]] = []
    key_map: dict[str, str] = {}

    def _copy_name(nm: str) -> str:
        s = str(nm or "").strip() or "New Tab"
        if re.search(r"\(copy(?:\s+\d+)?\)\s*$", s, flags=re.IGNORECASE):
            return s
        return s + " (copy)"

    for k0 in keys:
        owner, filename, legacy_idx = parse_row_key(k0)
        if m == "guest" and owner != GUEST_FOLDER_SUFFIX:
            raise PermissionError("Guest cannot access other users")

        folder = folder_for_suffix(root, owner)
        src = (folder / filename).resolve()
        if folder not in src.parents:
            raise ValueError("Invalid path")
        if not src.exists() or not src.is_file():
            raise FileNotFoundError(f"Missing tab file: {filename}")

        if legacy_idx is not None:
            # Copy from legacy without mutating the owner's folder.
            obj = _load_json_dict(src, max_bytes=TABS_MAX_PARSE_BYTES)
            if str(obj.get("__type") or "") != "moldes_export" or not isinstance(obj.get("tabs"), list):
                raise ValueError("Not a legacy export JSON")
            tabs = obj.get("tabs") or []
            if int(legacy_idx) >= len(tabs) or int(legacy_idx) < 0:
                raise ValueError("Legacy tab index out of range")
            t0 = tabs[int(legacy_idx)]
            t = dict(t0) if isinstance(t0, dict) else {}
        else:
            mname = _PER_TAB_FILENAME_RE.match(filename)
            fallback_id = int(mname.group(1)) if mname else None
            obj = _load_json_dict(src, max_bytes=TABS_MAX_PARSE_BYTES)
            t = _extract_tab_export_like(obj, fallback_tab_id=fallback_id)

        new_id = reserve_next_tab_id(root)
        t2 = json.loads(json.dumps(t)) if isinstance(t, dict) else {}
        t2["id"] = new_id
        _ensure_tab_uid(
            t2,
            owner=cur_suffix,
            fallback_tab_id=new_id,
            created_on=now_ui,
            source_name=filename,
            force_new=True,
        )
        nm = _copy_name(str(t2.get("name") or "New Tab"))
        t2["name"] = nm

        out_obj: dict[str, Any] = {
            "__type": "moldes_tab",
            "version": 1,
            "revision": 1,
            "tab_id": new_id,
            "tab_name": nm,
            "visibility": "Open",
            "created_by": cur_suffix,
            "created_on": now_ui,
            "modified_by": cur_suffix,
            "modified_on": now_ui,
            "tab": t2,
        }
        out_name = _per_tab_filename(new_id, cur_suffix, now_dt)
        out_path = (cur_folder / out_name).resolve()
        _atomic_write_json(out_path, out_obj)
        _cleanup_other_versions(cur_folder, tab_id=new_id, owner_suffix=cur_suffix, keep_name=out_name)
        created.append({"old_key": k0, "new_key": f"{cur_suffix}|{out_name}"})
        key_map[str(k0)] = f"{cur_suffix}|{out_name}"

    return {"created": created, "key_map": key_map, "current_user": cur_suffix}


def set_visibility_for_keys(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    keys: list[str],
    visibility: str,
) -> dict[str, Any]:
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)
    if m == "guest":
        # Guest can only affect their own tabs.
        pass

    vis_norm = _norm_vis(visibility)
    if vis_norm not in ("Open", "Hidden"):
        raise ValueError("visibility must be Open or Hidden")

    now_dt = datetime.now()
    now_ui = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    key_map: dict[str, str] = {}

    for k0 in keys:
        owner, filename, legacy_idx = parse_row_key(k0)
        if owner != cur_suffix:
            raise PermissionError("Only the owner can change visibility")
        folder = folder_for_suffix(root, owner)
        if legacy_idx is not None:
            mig = migrate_legacy_export_file(root, owner=owner, filename=filename, session_user=cur_suffix)
            new_key = mig["key_by_index"].get(int(legacy_idx))
            if not new_key:
                raise ValueError("Legacy tab index not found after migration")
            owner, filename, legacy_idx = parse_row_key(new_key)
        path = (folder / filename).resolve()
        if folder not in path.parents:
            raise ValueError("Invalid path")
        obj = _load_json_dict(path, max_bytes=TABS_MAX_PARSE_BYTES)

        mname = _PER_TAB_FILENAME_RE.match(filename)
        fallback_id = int(mname.group(1)) if mname else None
        tab = _extract_tab_export_like(obj, fallback_tab_id=fallback_id)
        tab_id = tab.get("id")
        if not isinstance(tab_id, int):
            tab_id = fallback_id
        if not isinstance(tab_id, int):
            raise ValueError("Missing tab id")
        _ensure_tab_uid(
            tab,
            owner=owner,
            fallback_tab_id=int(tab_id),
            created_on=obj.get("created_on"),
            source_name=filename,
            force_new=False,
        )

        nm = str(tab.get("name") or obj.get("tab_name") or "New Tab")
        tab["name"] = nm
        # Mirror visibility/meta into the tab object for compatibility with older readers.
        try:
            tab["visibility"] = vis_norm
            tab["modifiedBy"] = cur_suffix
            tab["modifiedOn"] = now_ui
        except Exception:
            pass

        out_obj: dict[str, Any] = {
            "__type": "moldes_tab",
            "version": 1,
            "tab_id": int(tab_id),
            "tab_name": nm,
            "visibility": vis_norm,
            "created_by": owner,
            "created_on": _as_ui_ts(obj.get("created_on") or obj.get("createdOn") or obj.get("created_on")) or None,
            "modified_by": cur_suffix,
            "modified_on": now_ui,
            "tab": tab,
        }
        # Preserve created_on if present; else best-effort fallback to file timestamp.
        if not out_obj["created_on"]:
            try:
                out_obj["created_on"] = datetime.fromtimestamp(path.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")
            except Exception:
                out_obj["created_on"] = None

        revision = int(_as_nonneg_int(obj.get("revision") if isinstance(obj, dict) else 0, default=0)) + 1
        if revision <= 0:
            revision = 1
        out_obj["revision"] = int(revision)

        out_name = _per_tab_filename(int(tab_id), owner, now_dt)
        out_path = (folder / out_name).resolve()
        _atomic_write_json(out_path, out_obj)
        _cleanup_other_versions(folder, tab_id=int(tab_id), owner_suffix=owner, keep_name=out_name)
        try:
            if path.name != out_name:
                path.unlink(missing_ok=True)
        except Exception:
            pass
        key_map[str(k0)] = f"{owner}|{out_name}"

    return {"key_map": key_map, "current_user": cur_suffix}


def delete_tabs_for_user(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    keys: list[str],
) -> dict[str, Any]:
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)

    key_map: dict[str, str] = {}
    deleted: list[str] = []

    for k0 in keys:
        owner, filename, legacy_idx = parse_row_key(k0)
        if owner != cur_suffix:
            raise PermissionError("Only the owner can delete tabs")

        folder = folder_for_suffix(root, owner)

        if legacy_idx is not None:
            mig = migrate_legacy_export_file(root, owner=owner, filename=filename, session_user=cur_suffix)
            new_key = mig["key_by_index"].get(int(legacy_idx))
            if not new_key:
                raise ValueError("Legacy tab index not found after migration")
            owner, filename, legacy_idx = parse_row_key(new_key)

        path = (folder / filename).resolve()
        if folder not in path.parents:
            raise ValueError("Invalid path")
        if not path.exists() or not path.is_file():
            continue

        # Prefer deleting all versions for this tab id (safety).
        mname = _PER_TAB_FILENAME_RE.match(filename)
        tab_id = int(mname.group(1)) if mname else None

        targets: list[Path]
        if tab_id is not None:
            prefix = f"tab_{int(tab_id):08d}_{owner}_"
            targets = [p for p in folder.glob(prefix + "*.json") if p.is_file()]
            if not targets:
                targets = [path]
        else:
            targets = [path]

        del_dir = deleted_folder_for_suffix(root, owner)
        del_dir.mkdir(parents=True, exist_ok=True)

        for src in targets:
            dest = (del_dir / src.name).resolve()
            if del_dir not in dest.parents:
                raise ValueError("Invalid deleted path")
            if dest.exists():
                dest = (del_dir / (src.stem + f"_{uuid.uuid4().hex[:6]}" + src.suffix)).resolve()
            try:
                shutil.move(str(src), str(dest))
                deleted.append(f"{owner}|{src.name}")
            except Exception:
                continue

        key_map[str(k0)] = ""

    return {"deleted": deleted, "key_map": key_map, "current_user": cur_suffix}


def save_owned_tabs_from_client(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    tabs: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Persist newly-imported tabs (From Third Party) as per-tab JSON files
    in the current user's folder.
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)
    folder = ensure_user_folder(root, mode=m, user=session_user)

    now_dt = datetime.now()
    now_ui = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    saved: list[str] = []
    id_map: dict[int, int] = {}
    revision_map: dict[int, int] = {}
    owner_map: dict[str, str] = {}

    for t0 in tabs:
        if not isinstance(t0, dict):
            continue
        old_id = None
        try:
            old_id = int(t0.get("id"))
            if old_id <= 0:
                old_id = None
        except Exception:
            old_id = None

        new_id = reserve_next_tab_id(root)
        tab = dict(t0)
        nm = str(tab.get("name") or "New Tab").strip() or "New Tab"
        tab["name"] = nm
        tab["id"] = int(new_id)
        _ensure_tab_uid(
            tab,
            owner=cur_suffix,
            fallback_tab_id=int(new_id),
            created_on=now_ui,
            source_name="save_owned_tabs_from_client",
            force_new=True,
        )

        if old_id is not None and int(old_id) != int(new_id):
            try:
                id_map[int(old_id)] = int(new_id)
            except Exception:
                pass

        out_obj: dict[str, Any] = {
            "__type": "moldes_tab",
            "version": 1,
            "revision": 1,
            "tab_id": int(new_id),
            "tab_name": nm,
            "visibility": "Open",
            "created_by": cur_suffix,
            "created_on": now_ui,
            "modified_by": cur_suffix,
            "modified_on": now_ui,
            "tab": tab,
        }
        out_name = _per_tab_filename(int(new_id), cur_suffix, now_dt)
        out_path = (folder / out_name).resolve()
        _atomic_write_json(out_path, out_obj)
        _cleanup_other_versions(folder, tab_id=int(new_id), owner_suffix=cur_suffix, keep_name=out_name)
        saved.append(f"{cur_suffix}|{out_name}")
        revision_map[int(new_id)] = 1
        owner_map[str(int(new_id))] = str(cur_suffix)

    return {
        "saved": saved,
        "current_user": cur_suffix,
        "id_map": id_map,
        "revision_map": revision_map,
        "owner_map": owner_map,
    }


def _latest_per_tab_file(folder: Path, *, tab_id: int, owner_suffix: str) -> Optional[Path]:
    """
    Return the newest stored per-tab file for (tab_id, owner_suffix), or None.

    The timestamp portion is YYYY_MM_DD_HH_MM_SS, so lexicographic max by filename
    matches chronological "latest" within the same tab/owner prefix.
    """
    try:
        prefix = f"tab_{int(tab_id):08d}_{owner_suffix}_"
    except Exception:
        return None
    try:
        candidates = [p for p in folder.glob(prefix + "*.json") if p.is_file()]
    except Exception:
        return None
    if not candidates:
        return None
    try:
        return max(candidates, key=lambda p: p.name)
    except Exception:
        return candidates[-1]


def export_tab_file_bytes(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    tab_id: int,
    owner_suffix: str,
) -> tuple[str, bytes]:
    """
    Return (filename, bytes) for the newest per-tab JSON file matching (tab_id, owner_suffix).

    Notes:
    - Export respects hidden-tab privacy: a user cannot export another user's hidden tab.
    - Guests can only export tabs from `moldes_tabs_guest`.
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)

    try:
        tid = int(tab_id)
    except Exception:
        raise ValueError("tab_id must be an integer")
    if tid <= 0:
        raise ValueError("tab_id must be > 0")

    owner = sanitize_username_for_fs(owner_suffix)
    owner = owner or cur_suffix

    if m == "guest" and owner != cur_suffix:
        raise PermissionError("Guest cannot access other users' tabs")

    folder = folder_for_suffix(root, owner)
    if owner == cur_suffix:
        # Ensure the current user's folder exists (even if empty).
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass

    if not folder.exists() or not folder.is_dir():
        raise FileNotFoundError(f"Missing tabs folder for owner: {owner}")

    path = _latest_per_tab_file(folder, tab_id=tid, owner_suffix=owner)
    if path is None:
        raise FileNotFoundError(f"Missing per-tab JSON for tab_id={tid} owner={owner}")

    data = path.read_bytes()

    if owner != cur_suffix:
        # Enforce: cannot export hidden tabs from other users.
        try:
            obj = json.loads(data.decode("utf-8", errors="replace")) if data else None
        except Exception as e:
            raise PermissionError(f"Unable to read tab visibility for export: {type(e).__name__}: {e}")
        if not isinstance(obj, dict):
            raise PermissionError("Unable to read tab visibility for export")
        vis = _norm_vis(obj.get("visibility"))
        if vis == "Hidden":
            raise PermissionError("Cannot export a hidden tab from another user")

    return (path.name, data)


def save_tabs_from_client(
    asset_root: Path,
    *,
    mode: str,
    session_user: str,
    tabs: list[dict[str, Any]],
    owners: Optional[dict[int, str]] = None,
) -> dict[str, Any]:
    """
    Autosave tab updates back to disk as per-tab JSON files.

    - If `owners[tab_id]` is provided, save into that user's folder (even if it is not
      the current session user). This supports the "edit other users' tabs" workflow.
    - Otherwise, saves into the current user's folder.

    Metadata rules:
    - Preserve `created_by` / `created_on` / `visibility` from the latest stored file
      when present.
    - Always update `modified_by` / `modified_on` using the session user.
    - The filename owner segment remains the tab owner (created-by), not the editor.
    """
    root = Path(asset_root).resolve()
    m = str(mode or "").strip().lower()
    cur_suffix = user_folder_suffix_for_session(mode=m, user=session_user)

    now_dt = datetime.now()
    now_ui = now_dt.strftime("%Y-%m-%d %H:%M:%S")

    saved: list[str] = []
    id_map: dict[int, int] = {}
    revision_map: dict[int, int] = {}
    owner_map: dict[str, str] = {}
    conflicts: list[dict[str, Any]] = []

    owners_map = owners if isinstance(owners, dict) else {}

    for t0 in tabs:
        if not isinstance(t0, dict):
            continue

        tab_id0 = t0.get("id")
        try:
            requested_tab_id = int(tab_id0)
        except Exception:
            continue
        if requested_tab_id <= 0:
            continue

        owner0 = owners_map.get(int(requested_tab_id))
        owner = str(owner0 if owner0 is not None else cur_suffix).strip()
        if not _ROW_KEY_OWNER_RE.match(owner):
            raise ValueError("Invalid owner for tab save")

        # Guest is restricted to their own namespace.
        if m == "guest" and owner != GUEST_FOLDER_SUFFIX:
            raise PermissionError("Guest cannot save other users' tabs")

        with _TAB_SAVE_LOCK:
            # Resolve destination folder.
            if owner == cur_suffix:
                folder = ensure_user_folder(root, mode=m, user=session_user)
            else:
                folder = folder_for_suffix(root, owner)
                if not folder.exists() or not folder.is_dir():
                    raise FileNotFoundError(f"Missing tabs folder for owner: {owner}")

            tab = dict(t0)
            base_revision_raw = tab.pop("base_revision", None) if isinstance(tab, dict) else None
            has_base_revision = base_revision_raw is not None
            base_revision = _as_nonneg_int(base_revision_raw, default=0)
            incoming_uid = _tab_uid_from_any(tab.get("tab_uid"))
            if not incoming_uid:
                incoming_uid = _new_tab_uid()
            tab["tab_uid"] = incoming_uid

            tab_id = int(requested_tab_id)
            prev = _latest_per_tab_file(folder, tab_id=tab_id, owner_suffix=owner)
            prev_obj: Optional[dict[str, Any]] = None
            if prev is not None:
                try:
                    prev_obj = _load_json_dict(prev, max_bytes=TABS_MAX_PARSE_BYTES)
                except Exception:
                    prev_obj = None

            prev_revision = int(_as_nonneg_int((prev_obj or {}).get("revision"), default=0))
            stale_revision_conflict = bool(
                prev_obj is not None
                and has_base_revision
                and int(base_revision) != int(prev_revision)
            )

            conflict_info: Optional[dict[str, Any]] = None
            if stale_revision_conflict:
                server_revision_before_conflict = int(prev_revision)
                conflict_owner = cur_suffix
                folder = ensure_user_folder(root, mode=m, user=session_user)
                old_tab_id = int(tab_id)
                old_owner = str(owner)
                new_id = reserve_next_tab_id(root)
                try:
                    id_map[int(requested_tab_id)] = int(new_id)
                except Exception:
                    pass
                tab_id = int(new_id)
                owner = str(conflict_owner)
                prev = None
                prev_obj = None
                prev_revision = 0
                tab["name"] = _conflict_tab_name(str(tab.get("name") or "New Tab"), editor=cur_suffix, ts_ui=now_ui)
                conflict_info = {
                    "kind": "stale_revision_conflict",
                    "requested_tab_id": int(old_tab_id),
                    "requested_owner": old_owner,
                    "saved_tab_id": int(new_id),
                    "saved_owner": str(owner),
                    "base_revision": int(base_revision),
                    "server_revision": int(server_revision_before_conflict),
                }

            prev_uid = ""
            try:
                if isinstance(prev_obj, dict):
                    prev_tab = prev_obj.get("tab")
                    if isinstance(prev_tab, dict):
                        prev_uid = _tab_uid_from_any(prev_tab.get("tab_uid"))
                    if not prev_uid:
                        prev_uid = _stable_legacy_tab_uid(
                            owner=owner,
                            tab_id=tab_id,
                            created_on=prev_obj.get("created_on"),
                            source_name=(prev.name if prev is not None else f"tab_{tab_id}"),
                        )
            except Exception:
                prev_uid = ""

            remap_due_collision = False
            if prev_obj is None:
                if owner != cur_suffix:
                    # Avoid creating brand-new files inside other users' folders.
                    if not stale_revision_conflict:
                        raise PermissionError("Cannot create a new tab in another user's folder")
                # Global safety guard: if this ID already exists anywhere, remap before write.
                if tab_id_exists_anywhere(root, tab_id):
                    remap_due_collision = True
            else:
                # Save-time safety guard: never overwrite a different tab that happens to share the same id.
                if prev_uid and incoming_uid and prev_uid != incoming_uid:
                    if owner != cur_suffix:
                        raise PermissionError("Cannot create a new tab in another user's folder")
                    remap_due_collision = True

            if remap_due_collision:
                new_id = reserve_next_tab_id(root)
                try:
                    id_map[int(requested_tab_id)] = int(new_id)
                except Exception:
                    pass
                tab_id = int(new_id)
                prev = None
                prev_obj = None
                prev_revision = 0

            vis_prev = None
            created_by_prev = None
            created_on_prev = None
            try:
                if isinstance(prev_obj, dict):
                    vis_prev = _norm_vis(prev_obj.get("visibility"))
                    created_by_prev = prev_obj.get("created_by")
                    created_on_prev = prev_obj.get("created_on")
            except Exception:
                vis_prev = None
                created_by_prev = None
                created_on_prev = None

            created_by = str(created_by_prev or owner).strip() or owner
            if not _ROW_KEY_OWNER_RE.match(created_by):
                created_by = owner
            created_on = _as_ui_ts(created_on_prev) or (created_on_prev if isinstance(created_on_prev, str) and created_on_prev.strip() else None) or now_ui
            visibility = vis_prev or "Open"
            next_revision = int(prev_revision) + 1 if isinstance(prev_obj, dict) else 1
            if next_revision <= 0:
                next_revision = 1

            tab["id"] = int(tab_id)
            nm = str(tab.get("name") or "New Tab").strip() or "New Tab"
            tab["name"] = nm
            _ensure_tab_uid(
                tab,
                owner=owner,
                fallback_tab_id=int(tab_id),
                created_on=created_on,
                source_name=(prev.name if prev is not None else "save_tabs_from_client"),
                force_new=False,
            )

            out_obj: dict[str, Any] = {
                "__type": "moldes_tab",
                "version": 1,
                "revision": int(next_revision),
                "tab_id": int(tab_id),
                "tab_name": nm,
                "visibility": visibility,
                "created_by": created_by,
                "created_on": created_on,
                "modified_by": cur_suffix,
                "modified_on": now_ui,
                "tab": tab,
            }

            out_name = _per_tab_filename(int(tab_id), owner, now_dt)
            out_path = (folder / out_name).resolve()
            _atomic_write_json(out_path, out_obj)
            _cleanup_other_versions(folder, tab_id=int(tab_id), owner_suffix=owner, keep_name=out_name)
            saved.append(f"{owner}|{out_name}")
            revision_map[int(tab_id)] = int(next_revision)
            owner_map[str(int(tab_id))] = str(owner)
            if conflict_info is not None:
                conflict_info["saved_key"] = f"{owner}|{out_name}"
                conflict_info["saved_revision"] = int(next_revision)
                conflicts.append(conflict_info)

    return {
        "saved": saved,
        "current_user": cur_suffix,
        "id_map": id_map,
        "revision_map": revision_map,
        "owner_map": owner_map,
        "conflicts": conflicts,
    }