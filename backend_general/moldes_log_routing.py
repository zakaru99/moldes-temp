# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
Shared owner-aware logging helpers for Molecular Designer.

This module provides:
- A request-local log-owner context (`system` by default).
- Safe owner/service sanitization.
- Owner-scoped log paths under:
    <base>/md_user_data_<owner>/logs_<owner>/<service>_<owner>.log
- A rotating-file logging handler that routes records to the current owner.
"""

from __future__ import annotations

import contextvars
import logging
import os
import re
import sys
import threading
from collections import OrderedDict
from logging.handlers import RotatingFileHandler
from pathlib import Path

_DEFAULT_OWNER = "system"
_OWNER_MAX_LEN = 32
_OWNER_BAD_CHARS_RE = re.compile(r"[^A-Za-z0-9]")
_SERVICE_BAD_CHARS_RE = re.compile(r"[^A-Za-z0-9_\.-]")

_LOG_OWNER_CTX: contextvars.ContextVar[str] = contextvars.ContextVar("md_log_owner", default=_DEFAULT_OWNER)


def sanitize_owner(raw: object, *, fallback: str = _DEFAULT_OWNER) -> str:
    try:
        s = str(raw or "")
    except Exception:
        s = ""
    s = _OWNER_BAD_CHARS_RE.sub("", s)
    s = s[:_OWNER_MAX_LEN]
    if s:
        return s
    try:
        fb = str(fallback or "")
    except Exception:
        fb = ""
    fb = _OWNER_BAD_CHARS_RE.sub("", fb)[:_OWNER_MAX_LEN]
    return fb or _DEFAULT_OWNER


def sanitize_service_name(raw: object, *, fallback: str = "service") -> str:
    try:
        s = str(raw or "")
    except Exception:
        s = ""
    s = _SERVICE_BAD_CHARS_RE.sub("_", s).strip("._-")
    if s:
        return s
    try:
        fb = str(fallback or "")
    except Exception:
        fb = ""
    fb = _SERVICE_BAD_CHARS_RE.sub("_", fb).strip("._-")
    return fb or "service"


def get_log_owner(default: str = _DEFAULT_OWNER) -> str:
    try:
        return sanitize_owner(_LOG_OWNER_CTX.get(), fallback=default)
    except Exception:
        return sanitize_owner(default, fallback=_DEFAULT_OWNER)


def set_log_owner(owner: object):
    value = sanitize_owner(owner, fallback=_DEFAULT_OWNER)
    return _LOG_OWNER_CTX.set(value)


def reset_log_owner(token) -> None:
    try:
        _LOG_OWNER_CTX.reset(token)
    except Exception:
        return


def resolve_user_data_base(source_file: str) -> Path:
    try:
        override = str(os.environ.get("MOLDES_USER_DATA_BASE", "") or "").strip()
    except Exception:
        override = ""

    if override:
        try:
            p = Path(override).expanduser()
            if not p.is_absolute():
                p = (Path.cwd() / p)
            p = p.resolve()
            p.mkdir(parents=True, exist_ok=True)
            return p
        except Exception:
            pass

    try:
        frozen = bool(getattr(sys, "frozen", False))
    except Exception:
        frozen = False
    if frozen:
        try:
            exe_dir = Path(sys.executable).resolve().parent
            exe_dir.mkdir(parents=True, exist_ok=True)
            return exe_dir
        except Exception:
            pass

    try:
        p = Path(source_file).resolve().parent
    except Exception:
        p = Path.cwd().resolve()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return p


def user_data_root_for_owner(base_dir: Path, owner: object) -> Path:
    owner_s = sanitize_owner(owner, fallback=_DEFAULT_OWNER)
    p = (Path(base_dir).resolve() / f"md_user_data_{owner_s}").resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def log_dir_for_owner(base_dir: Path, owner: object) -> Path:
    owner_s = sanitize_owner(owner, fallback=_DEFAULT_OWNER)
    p = (user_data_root_for_owner(base_dir, owner_s) / f"logs_{owner_s}").resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def log_file_for_owner(base_dir: Path, service_name: object, owner: object) -> Path:
    owner_s = sanitize_owner(owner, fallback=_DEFAULT_OWNER)
    service_s = sanitize_service_name(service_name, fallback="service")
    return (log_dir_for_owner(base_dir, owner_s) / f"{service_s}_{owner_s}.log").resolve()


class OwnerRoutingRotatingFileHandler(logging.Handler):
    """
    Route log records to owner-specific rotating files.

    The owner is read from:
    - record.md_log_owner (if present), else
    - request-local context (`set_log_owner`), else
    - `system`.
    """

    def __init__(
        self,
        *,
        base_dir: Path,
        service_name: str,
        max_bytes: int = 5_000_000,
        backup_count: int = 10,
        encoding: str = "utf-8",
        max_open_files: int = 64,
        level: int = logging.DEBUG,
    ) -> None:
        super().__init__(level=level)
        self._base_dir = Path(base_dir).resolve()
        self._service_name = sanitize_service_name(service_name, fallback="service")
        self._max_bytes = int(max(1, max_bytes))
        self._backup_count = int(max(0, backup_count))
        self._encoding = str(encoding or "utf-8")
        self._max_open_files = int(max(8, max_open_files))
        self._lock = threading.RLock()
        self._handlers: "OrderedDict[str, RotatingFileHandler]" = OrderedDict()

    def _resolve_owner(self, record: logging.LogRecord) -> str:
        try:
            raw = getattr(record, "md_log_owner", None)
        except Exception:
            raw = None
        if raw is None:
            return get_log_owner(_DEFAULT_OWNER)
        return sanitize_owner(raw, fallback=_DEFAULT_OWNER)

    def _get_or_create_handler(self, owner: str) -> RotatingFileHandler:
        owner_s = sanitize_owner(owner, fallback=_DEFAULT_OWNER)
        with self._lock:
            h = self._handlers.get(owner_s)
            if h is not None:
                try:
                    self._handlers.move_to_end(owner_s)
                except Exception:
                    pass
                return h

            log_path = log_file_for_owner(self._base_dir, self._service_name, owner_s)
            h = RotatingFileHandler(
                log_path,
                maxBytes=self._max_bytes,
                backupCount=self._backup_count,
                encoding=self._encoding,
            )
            h.setLevel(self.level)
            if self.formatter is not None:
                h.setFormatter(self.formatter)
            self._handlers[owner_s] = h

            while len(self._handlers) > self._max_open_files:
                try:
                    _, old_h = self._handlers.popitem(last=False)
                except Exception:
                    break
                try:
                    old_h.close()
                except Exception:
                    pass

            return h

    def emit(self, record: logging.LogRecord) -> None:
        try:
            owner = self._resolve_owner(record)
            h = self._get_or_create_handler(owner)
            h.emit(record)
        except Exception:
            self.handleError(record)

    def flush(self) -> None:
        with self._lock:
            for h in list(self._handlers.values()):
                try:
                    h.flush()
                except Exception:
                    continue

    def close(self) -> None:
        with self._lock:
            for h in list(self._handlers.values()):
                try:
                    h.close()
                except Exception:
                    continue
            self._handlers.clear()
        super().close()

    def get_current_log_file_path(self) -> str:
        owner = get_log_owner(_DEFAULT_OWNER)
        return str(log_file_for_owner(self._base_dir, self._service_name, owner))