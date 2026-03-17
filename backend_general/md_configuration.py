# MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-23 08-57-14
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
Central INI configuration loader for Molecular Designer.

Design goals:
- One global config file: <app_root>/md_configuration.ini
- Loaded once at process start (module import time)
- Permissive parsing: unknown keys are warned and ignored
- Resolution precedence for each key:
    built-in default < environment variable(s) < CLI value < INI value
"""

from __future__ import annotations

import configparser
import os
import sys
from pathlib import Path
from typing import Iterable, Optional


_KNOWN_KEYS: dict[str, set[str]] = {
    "paths": {
        "md_user_data_destination",
    },
    "server": {
        "host",
        "port",
        "spawn_acas",
        "acas_port",
        "preload_analogs",
    },
    "auth": {
        "login_url",
        "default_username",
        "default_password",
        "auth_autologin_mode",
        "autologin_only_loopback",
        "autologin_cooldown_s",
        "session_idle_timeout_s",
        "cookie_secure",
    },
    "structure_id": {
        "smiles_cgi_url",
        "smiles_cgi_batch_size",
        "smiles_cgi_max_conc",
        "smiles_cgi_cache_size",
    },
    "well_db": {
        "connect_timeout_s",
        "statement_timeout_s",
        "batch_size",
        "max_conc",
        "cache_size",
        "rdk_cache_size",
        "use_rdkit_fields",
    },
    "search_compounds": {
        "connect_timeout_s",
        "statement_timeout_s",
        "query_max_body_bytes",
        "query_max_limit",
        "id_chunk_size",
        "assay_selector_cache_max",
        "assay_selector_cache_ttl_s",
    },
    "structure_filter": {
        "substruct_parallel_enabled",
        "substruct_parallel_min_targets",
        "substruct_parallel_max_workers",
    },
    "caches": {
        "svg_cache_size",
        "mol_cache_size",
        "annotation_cache_size",
        "inventory_cache_size",
        "inventory_batch_size",
        "inventory_max_conc",
        "acas_assay_cache_size",
        "acas_assay_available_cache_size",
    },
    "rendering": {
        "svg_canvas_min",
        "svg_canvas_max",
    },
    "limits": {
        "struct_filter_max_body_bytes",
        "struct_filter_max_targets",
        "struct_filter_max_patterns",
        "struct_filter_max_work",
    },
    "debug": {
        "debug",
        "debug_chain",
        "api_debug_override",
    },
}


def _runtime_app_root() -> Path:
    try:
        if getattr(sys, "frozen", False):
            return Path(sys.executable).resolve().parent
        here = Path(__file__).resolve().parent
        candidates = []
        if here.name in {
            "backend_general",
            "backend_data",
            "frontend_general",
            "frontend_data",
            "frontend_visuals",
            "assets",
        }:
            candidates.append(here.parent.resolve())
        candidates.append(here.resolve())
        candidates.append(Path.cwd().resolve())
        for p in candidates:
            if (p / "md_configuration.ini").exists():
                return p
        return candidates[0]
    except Exception:
        return Path.cwd().resolve()


def _warn(msg: str) -> None:
    try:
        sys.stderr.write(f"[md_configuration] {msg}\n")
    except Exception:
        pass


def _normalize_section(name: object) -> str:
    try:
        return str(name or "").strip().lower()
    except Exception:
        return ""


def _normalize_key(name: object) -> str:
    try:
        return str(name or "").strip().lower()
    except Exception:
        return ""


def _load_ini() -> tuple[Path, dict[str, dict[str, str]], bool]:
    path = (_runtime_app_root() / "md_configuration.ini").resolve()
    if not path.exists() or not path.is_file():
        return path, {}, False

    parser = configparser.ConfigParser(interpolation=None)
    try:
        parser.read(path, encoding="utf-8")
    except Exception as e:
        _warn(f"Failed to parse {path.name}; using defaults/env/CLI only ({type(e).__name__}: {e}).")
        return path, {}, True

    out: dict[str, dict[str, str]] = {}
    for sec in parser.sections():
        s = _normalize_section(sec)
        if not s:
            continue
        bucket = out.setdefault(s, {})
        for k, v in parser.items(sec):
            kk = _normalize_key(k)
            if not kk:
                continue
            bucket[kk] = str(v)

    for s, kv in out.items():
        if s not in _KNOWN_KEYS:
            _warn(f"Unknown section [{s}] in {path.name}; section ignored.")
            continue
        known = _KNOWN_KEYS[s]
        for k in kv.keys():
            if k not in known:
                _warn(f"Unknown key [{s}] {k} in {path.name}; key ignored.")

    return path, out, True


CONFIG_PATH, _INI_DATA, _HAS_INI_FILE = _load_ini()


def has_ini_file() -> bool:
    return bool(_HAS_INI_FILE)


def ini_path() -> Path:
    return CONFIG_PATH


def _ini_get_raw(section: str, key: str) -> tuple[bool, str]:
    s = _normalize_section(section)
    k = _normalize_key(key)
    bucket = _INI_DATA.get(s)
    if not bucket:
        return False, ""
    if s not in _KNOWN_KEYS:
        return False, ""
    if k not in _KNOWN_KEYS[s]:
        return False, ""
    if k not in bucket:
        return False, ""
    return True, str(bucket.get(k) or "")


def _first_env_raw(env_names: Iterable[str] | None) -> Optional[str]:
    if not env_names:
        return None
    for name in env_names:
        n = str(name or "").strip()
        if not n:
            continue
        if n in os.environ:
            try:
                return str(os.environ.get(n) or "")
            except Exception:
                return ""
    return None


def _parse_bool_raw(raw: object) -> tuple[bool, bool]:
    t = str(raw if raw is not None else "").strip().lower()
    if t in ("1", "true", "yes", "on", "y"):
        return True, True
    if t in ("0", "false", "no", "off", "n"):
        return True, False
    return False, False


def resolve_string(
    section: str,
    key: str,
    default: str,
    *,
    env_names: Iterable[str] | None = None,
    cli_value: object | None = None,
    allow_empty: bool = False,
) -> str:
    value = str(default if default is not None else "")

    def _apply(raw: object, *, source: str) -> None:
        nonlocal value
        if raw is None:
            return
        text = str(raw).strip()
        if text or allow_empty:
            value = text
        elif source == "ini":
            # Explicit blank INI value can be used to clear a setting when allow_empty=True.
            pass

    _apply(_first_env_raw(env_names), source="env")
    _apply(cli_value, source="cli")
    found, ini_raw = _ini_get_raw(section, key)
    if found:
        _apply(ini_raw, source="ini")
        if allow_empty and not str(ini_raw).strip():
            value = ""
    return value


def resolve_choice(
    section: str,
    key: str,
    default: str,
    *,
    choices: Iterable[str],
    env_names: Iterable[str] | None = None,
    cli_value: object | None = None,
) -> str:
    valid = {str(c).strip().lower() for c in choices if str(c).strip()}
    d = str(default or "").strip().lower()
    if d not in valid:
        d = next(iter(valid)) if valid else ""
    value = d

    def _apply(raw: object, *, source: str) -> None:
        nonlocal value
        if raw is None:
            return
        text = str(raw).strip().lower()
        if not text:
            return
        if text in valid:
            value = text
        else:
            _warn(f"Invalid value for [{section}] {key} from {source}; keeping previous value.")

    _apply(_first_env_raw(env_names), source="env")
    _apply(cli_value, source="cli")
    found, ini_raw = _ini_get_raw(section, key)
    if found:
        _apply(ini_raw, source="ini")
    return value


def resolve_bool(
    section: str,
    key: str,
    default: bool,
    *,
    env_names: Iterable[str] | None = None,
    cli_value: object | None = None,
) -> bool:
    value = bool(default)

    def _apply(raw: object, *, source: str) -> None:
        nonlocal value
        if raw is None:
            return
        ok, parsed = _parse_bool_raw(raw)
        if ok:
            value = parsed
        else:
            _warn(f"Invalid boolean for [{section}] {key} from {source}; keeping previous value.")

    _apply(_first_env_raw(env_names), source="env")
    _apply(cli_value, source="cli")
    found, ini_raw = _ini_get_raw(section, key)
    if found:
        _apply(ini_raw, source="ini")
    return value


def resolve_int(
    section: str,
    key: str,
    default: int,
    *,
    env_names: Iterable[str] | None = None,
    cli_value: object | None = None,
    minimum: int | None = None,
    maximum: int | None = None,
) -> int:
    value = int(default)

    def _apply(raw: object, *, source: str) -> None:
        nonlocal value
        if raw is None:
            return
        text = str(raw).strip()
        if not text:
            return
        try:
            n = int(text)
        except Exception:
            _warn(f"Invalid integer for [{section}] {key} from {source}; keeping previous value.")
            return
        if minimum is not None and n < int(minimum):
            _warn(f"Value below minimum for [{section}] {key} from {source}; keeping previous value.")
            return
        if maximum is not None and n > int(maximum):
            _warn(f"Value above maximum for [{section}] {key} from {source}; keeping previous value.")
            return
        value = n

    _apply(_first_env_raw(env_names), source="env")
    _apply(cli_value, source="cli")
    found, ini_raw = _ini_get_raw(section, key)
    if found:
        _apply(ini_raw, source="ini")
    return int(value)


def resolve_float(
    section: str,
    key: str,
    default: float,
    *,
    env_names: Iterable[str] | None = None,
    cli_value: object | None = None,
    minimum: float | None = None,
    maximum: float | None = None,
) -> float:
    value = float(default)

    def _apply(raw: object, *, source: str) -> None:
        nonlocal value
        if raw is None:
            return
        text = str(raw).strip()
        if not text:
            return
        try:
            n = float(text)
        except Exception:
            _warn(f"Invalid float for [{section}] {key} from {source}; keeping previous value.")
            return
        if minimum is not None and n < float(minimum):
            _warn(f"Value below minimum for [{section}] {key} from {source}; keeping previous value.")
            return
        if maximum is not None and n > float(maximum):
            _warn(f"Value above maximum for [{section}] {key} from {source}; keeping previous value.")
            return
        value = n

    _apply(_first_env_raw(env_names), source="env")
    _apply(cli_value, source="cli")
    found, ini_raw = _ini_get_raw(section, key)
    if found:
        _apply(ini_raw, source="ini")
    return float(value)


__all__ = [
    "has_ini_file",
    "ini_path",
    "resolve_string",
    "resolve_choice",
    "resolve_bool",
    "resolve_int",
    "resolve_float",
]
