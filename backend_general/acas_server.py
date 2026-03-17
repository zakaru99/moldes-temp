# MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-23 11-12-58
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
acas_server.py
==============

Purpose
-------
Smiles.cgi-oriented Structure ID sidecar for Molecular Designer.

This replaces the previous ACAS CSV/hash pipeline with a lightweight HTTP
service that performs exact-SMILES lookups via:
  http://informatics.calibr.local/cgi-bin/smiles.cgi

Why a sidecar?
--------------
`moldes_api_server.py` can be busy doing heavy RDKit work (annotation, SVG
depiction, property calculation). A separate process ensures Structure ID
resolution continues in parallel without being starved by CPU-heavy tasks.

API
---
- GET  /health
- POST /acas/match

POST /acas/match accepts either:
  1) { "smiles": "..." , "session_key":"...", "username":"...", "password":"..." }  (single)
  2) { "rows": [{"id":"q0","smiles":"..."}...], "session_key":"...", "username":"...", "password":"..." }

Notes:
  - `session_key` is the Molecular Designer browser session id (cookie value) and is
    used to keep remote cookies isolated per user.
  - When username/password are omitted, the request can still return cached hits,
    but cannot perform new remote lookups.

Behavior
--------
- Results are cached by sanitized SMILES (including "no match" as empty list).
- New SMILES are enqueued for background lookup and reported as `pending:true`
  until the cache is filled.
- Read timeouts are treated as transient: never reported as "unavailable"; the
  SMILES stays pending and is retried with backoff.
- Connection failures are treated as "smiles.cgi unavailable".
- Bad credentials are reported as "smiles.cgi login failed".

Notes
-----
This service is intended to be spawned/managed by `moldes_api_server.py` and to
listen only on loopback by default.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
import heapq
from collections import OrderedDict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Set, Tuple


def _configure_repo_pycache_prefix() -> None:
    try:
        if getattr(sys, "frozen", False):
            return
    except Exception:
        return
    try:
        here = Path(__file__).resolve().parent
        root = here.parent if here.name in {"backend_general", "backend_data"} else here
        prefix = (root / "__pycache__").resolve()
        os.environ["PYTHONPYCACHEPREFIX"] = str(prefix)
        sys.pycache_prefix = str(prefix)
    except Exception:
        pass


_configure_repo_pycache_prefix()

import requests

_HERE = Path(__file__).resolve().parent
_PROJECT_ROOT = _HERE.parent if _HERE.name in {"backend_general", "backend_data"} else _HERE
for _p in (_PROJECT_ROOT, _PROJECT_ROOT / "backend_general", _PROJECT_ROOT / "backend_data"):
    _s = str(_p.resolve())
    if _s and _s not in sys.path:
        sys.path.insert(0, _s)

import smiles_cgi_lookup as cgi
from moldes_log_routing import (
    OwnerRoutingRotatingFileHandler,
    get_log_owner,
    log_dir_for_owner,
    reset_log_owner,
    sanitize_owner,
    set_log_owner,
)


SMILES_CGI_URL = os.environ.get("SMILES_CGI_URL", cgi.DEFAULT_SMILES_URL)
SMILES_CGI_UNAVAILABLE_TEXT = "Could not look up a Structure ID, smiles.cgi is not available"
SMILES_CGI_LOGIN_FAILED_TEXT = "smiles.cgi login failed"

# Max unique SMILES per remote call.
SMILES_CGI_BATCH_SIZE = max(1, int(os.environ.get("SMILES_CGI_BATCH_SIZE", "50") or "50"))
# Max total size (characters) of the "search" payload (0 disables).
SMILES_CGI_BATCH_MAX_CHARS = max(0, int(os.environ.get("SMILES_CGI_BATCH_MAX_CHARS", "200000") or "200000"))

# Dynamic batch cap (auto-tuned on transient errors). This stays <= SMILES_CGI_BATCH_SIZE.
_DYN_BATCH_SIZE = SMILES_CGI_BATCH_SIZE

# Cache sizing for completed lookups.
SMILES_CGI_CACHE_SIZE = max(1, int(os.environ.get("SMILES_CGI_CACHE_SIZE", "4096") or "4096"))

# Request timeout tuning: keep connect timeout small to detect true unreachability,
# but allow slow reads under load (do NOT mark as unavailable on read timeouts).
_CONNECT_TIMEOUT_S = float(os.environ.get("SMILES_CGI_CONNECT_TIMEOUT_S", "3.0") or "3.0")
_READ_TIMEOUT_S = float(os.environ.get("SMILES_CGI_READ_TIMEOUT_S", "180.0") or "180.0")
_REQ_TIMEOUT = (_CONNECT_TIMEOUT_S, _READ_TIMEOUT_S)

# Retry backoff (for transient failures like read timeouts).
_RETRY_DELAY_INIT_S = float(os.environ.get("SMILES_CGI_RETRY_INIT_S", "1.0") or "1.0")
_RETRY_DELAY_MAX_S = float(os.environ.get("SMILES_CGI_RETRY_MAX_S", "30.0") or "30.0")

# Listen config (kept compatible with old naming).
ACAS_HOST = os.environ.get("ACAS_HOST", "127.0.0.1")
ACAS_PORT = int(os.environ.get("ACAS_PORT", "8691") or "8691")

try:
    _LOG_BASE_DIR = Path(os.environ.get("MOLDES_USER_DATA_BASE", "") or "").expanduser()
    if not str(_LOG_BASE_DIR):
        raise ValueError("empty")
    if not _LOG_BASE_DIR.is_absolute():
        _LOG_BASE_DIR = (Path.cwd() / _LOG_BASE_DIR).resolve()
except Exception:
    try:
        _LOG_BASE_DIR = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    except Exception:
        _LOG_BASE_DIR = Path(__file__).resolve().parent


def _default_log_dir() -> Path:
    d = log_dir_for_owner(_LOG_BASE_DIR, "system")
    return d


LOG = logging.getLogger("acas_server")
LOG.setLevel(logging.INFO)
if not LOG.handlers:
    h = OwnerRoutingRotatingFileHandler(
        base_dir=_LOG_BASE_DIR,
        service_name="acas_server",
        max_bytes=5_000_000,
        backup_count=5,
        max_open_files=128,
        level=logging.DEBUG,
    )
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    LOG.addHandler(h)


class _LRU:
    def __init__(self, capacity: int = 1024) -> None:
        self.capacity = max(1, int(capacity))
        self._d: "OrderedDict[str, Tuple[str, ...]]" = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[Tuple[str, ...]]:
        with self._lock:
            if key not in self._d:
                return None
            val = self._d.pop(key)
            self._d[key] = val
            return val

    def put(self, key: str, value: Tuple[str, ...]) -> None:
        with self._lock:
            if key in self._d:
                self._d.pop(key, None)
            self._d[key] = value
            while len(self._d) > self.capacity:
                self._d.popitem(last=False)

    def __len__(self) -> int:
        with self._lock:
            return len(self._d)


# Completed lookups (smiles -> tuple(ids)). Empty tuple means "no match".
_CACHE = _LRU(capacity=SMILES_CGI_CACHE_SIZE)

# Transient error markers (smiles -> (kind, message, until_ts))
_ERR: Dict[str, Tuple[str, str, float]] = {}
_ERR_LOCK = threading.Lock()

# In-flight SMILES (dedupe remote lookups).
_INFLIGHT: Set[str] = set()

# Work queue holds SMILES strings; `pending_set` ensures uniqueness.
_Q: Deque[str] = deque()
_Q_PENDING: Set[str] = set()
_Q_LOCK = threading.Lock()
_Q_COND = threading.Condition(_Q_LOCK)

# Retry state per SMILES (delay seconds).
_RETRY: Dict[str, float] = {}
_RETRY_DUE: Dict[str, float] = {}
_RETRY_HEAP: List[Tuple[float, str]] = []

# Probe state for distinguishing "truly unavailable" from transient connection issues.
_PROBE_LOCK = threading.Lock()
_PROBE_LAST_TS: float = 0.0
_PROBE_LAST_UNAVAILABLE: bool = False

# Per Molecular Designer session (cookie) auth context.
#
# We keep per-session `requests.Session` objects so multiple Molecular Designer
# users (different browser sessions) can coexist without clobbering each other.
_CTX_LOCK = threading.Lock()
_CTX: Dict[str, "_AuthCtx"] = {}
_LAST_ACTIVE_SESSION_KEY: str = ""
_AUTH_FAIL_TTL_S = float(os.environ.get("SMILES_CGI_AUTH_FAIL_TTL_S", "30.0") or "30.0")
_CTX_IDLE_TTL_S = float(os.environ.get("SMILES_CGI_CTX_IDLE_TTL_S", str(8 * 60 * 60)) or str(8 * 60 * 60))


class _AuthCtx:
    __slots__ = ("username", "password", "owner", "session", "last_seen", "auth_failed_until")

    def __init__(self, username: str, password: str, owner: str = "system") -> None:
        self.username = (username or "").strip()
        self.password = password or ""
        self.owner = sanitize_owner(owner, fallback="system")
        self.session = requests.Session()
        self.last_seen = time.time()
        self.auth_failed_until = 0.0

    def mark_seen(self) -> None:
        try:
            self.last_seen = time.time()
        except Exception:
            pass

    def auth_failed_now(self) -> bool:
        try:
            return float(self.auth_failed_until) > time.time()
        except Exception:
            return False


def _set_error(smiles: str, kind: str, message: str, ttl_s: float) -> None:
    until = time.time() + max(0.0, float(ttl_s))
    with _ERR_LOCK:
        _ERR[smiles] = (kind, message, until)


def _get_error(smiles: str) -> Optional[Tuple[str, str]]:
    now = time.time()
    with _ERR_LOCK:
        rec = _ERR.get(smiles)
        if not rec:
            return None
        kind, msg, until = rec
        if until and now > until:
            _ERR.pop(smiles, None)
            return None
        return (kind, msg)


def _enqueue(smiles: str) -> None:
    if not smiles:
        return
    with _Q_COND:
        if smiles in _Q_PENDING:
            return
        _Q.append(smiles)
        _Q_PENDING.add(smiles)
        _Q_COND.notify()


def _schedule_retry(smiles: str, delay_s: float) -> None:
    """Schedule a SMILES to be re-enqueued after delay without spawning many Timer threads."""
    if not smiles:
        return
    due = time.time() + max(0.0, float(delay_s))
    with _Q_COND:
        prev = _RETRY_DUE.get(smiles)
        if prev is None or due < prev:
            _RETRY_DUE[smiles] = due
            heapq.heappush(_RETRY_HEAP, (due, smiles))
        _Q_COND.notify()


def _cancel_retry(smiles: str) -> None:
    try:
        _RETRY.pop(smiles, None)
    except Exception:
        pass
    with _Q_COND:
        _RETRY_DUE.pop(smiles, None)


def _drain_due_retries_locked(now: float) -> None:
    """Move due retries from heap into the work queue. Caller must hold _Q_COND."""
    while _RETRY_HEAP and _RETRY_HEAP[0][0] <= now:
        due, smi = heapq.heappop(_RETRY_HEAP)
        if _RETRY_DUE.get(smi) != due:
            continue  # stale entry
        _RETRY_DUE.pop(smi, None)
        if smi in _Q_PENDING:
            continue
        if _CACHE.get(smi) is not None:
            continue
        if smi not in _INFLIGHT:
            continue
        _Q.append(smi)
        _Q_PENDING.add(smi)


def _probe_smiles_cgi_unavailable(min_interval_s: float = 2.0) -> bool:
    """
    Return True only when smiles.cgi appears truly unreachable.

    Probe timeouts are treated as inconclusive (return False) to avoid false
    "unavailable" reports when smiles.cgi is slow or under load.
    """
    global _PROBE_LAST_TS, _PROBE_LAST_UNAVAILABLE
    now = time.time()
    with _PROBE_LOCK:
        if (now - _PROBE_LAST_TS) < float(min_interval_s):
            return bool(_PROBE_LAST_UNAVAILABLE)
        _PROBE_LAST_TS = now

    try:
        # A light probe: any HTTP response (200/302/etc) means "reachable".
        requests.get(SMILES_CGI_URL, timeout=(_CONNECT_TIMEOUT_S, 2.0), allow_redirects=False)
        unavailable = False
    except requests.ConnectionError:
        unavailable = True
    except requests.Timeout:
        unavailable = False
    except Exception:
        unavailable = False

    with _PROBE_LOCK:
        _PROBE_LAST_UNAVAILABLE = bool(unavailable)
    return bool(unavailable)


def _next_retry_delay(smiles: str) -> float:
    cur = float(_RETRY.get(smiles, _RETRY_DELAY_INIT_S))
    delay = min(_RETRY_DELAY_MAX_S, max(_RETRY_DELAY_INIT_S, cur))
    _RETRY[smiles] = min(_RETRY_DELAY_MAX_S, delay * 1.7 + 0.2)
    return float(delay)


def _norm_session_key(raw: str) -> str:
    s = (raw or "").strip()
    return s if s else "__default__"


def _sweep_ctx_locked(now: float) -> None:
    ttl = float(_CTX_IDLE_TTL_S)
    if ttl <= 0:
        return
    dead: List[str] = []
    for k, ctx in list(_CTX.items()):
        try:
            last = float(getattr(ctx, "last_seen", 0.0) or 0.0)
        except Exception:
            last = 0.0
        if (now - last) > ttl:
            dead.append(k)
    for k in dead:
        _CTX.pop(k, None)


def _get_ctx(session_key: str) -> Optional[_AuthCtx]:
    sk = _norm_session_key(session_key)
    with _CTX_LOCK:
        _sweep_ctx_locked(time.time())
        ctx = _CTX.get(sk)
        if ctx is not None:
            ctx.mark_seen()
        return ctx


def _ensure_ctx(session_key: str, username: str, password: str, *, owner: str = "system", reset: bool = False) -> _AuthCtx:
    sk = _norm_session_key(session_key)
    u = (username or "").strip()
    p = password or ""
    o = sanitize_owner(owner, fallback="system")
    global _LAST_ACTIVE_SESSION_KEY
    with _CTX_LOCK:
        _sweep_ctx_locked(time.time())
        ctx = _CTX.get(sk)
        if ctx is None or reset or u != ctx.username or p != ctx.password or o != ctx.owner:
            ctx = _AuthCtx(u, p, o)
            _CTX[sk] = ctx
        else:
            ctx.owner = o
        ctx.mark_seen()
        _LAST_ACTIVE_SESSION_KEY = sk
        return ctx


def _pick_ctx_for_fetch() -> Optional[_AuthCtx]:
    now = time.time()
    with _CTX_LOCK:
        _sweep_ctx_locked(now)
        keys: List[str] = []
        if _LAST_ACTIVE_SESSION_KEY and _LAST_ACTIVE_SESSION_KEY in _CTX:
            keys.append(_LAST_ACTIVE_SESSION_KEY)
        keys.extend([k for k in _CTX.keys() if k != _LAST_ACTIVE_SESSION_KEY])
        for k in keys:
            ctx = _CTX.get(k)
            if ctx is None:
                continue
            if not (ctx.username and ctx.password):
                continue
            if ctx.auth_failed_now():
                continue
            ctx.mark_seen()
            return ctx
    return None


def _classify_smiles_cgi_error(exc: BaseException) -> str:
    # Prefer causal chain when available (fetch_exact_smiles_hits uses "raise ... from err"),
    # but also handle direct requests exceptions.
    cause = getattr(exc, "__cause__", None)
    target = cause if cause is not None else exc
    if isinstance(target, requests.Timeout):
        return "timeout"
    if isinstance(target, requests.ConnectionError):
        return "conn_error"
    # Login failure (no cause)
    s = str(exc or "")
    if "login did not succeed" in s.lower() or "authentication required" in s.lower():
        return "auth_failed"
    return "other"


def _fetch_batch(smiles_batch: List[str], ctx: _AuthCtx) -> Dict[str, List[str]]:
    # Provide a unique second column so we can map results back to input SMILES.
    lines: List[str] = []
    key_to_smiles: Dict[str, str] = {}
    for i, smi in enumerate(smiles_batch):
        key = f"q{i}"
        lines.append(f"{smi}\t{key}")
        key_to_smiles[key] = smi

    sess = ctx.session
    hits = cgi.fetch_exact_smiles_hits(
        lines,
        base_url=SMILES_CGI_URL,
        timeout=_REQ_TIMEOUT,
        username=ctx.username,
        password=ctx.password,
        download=True,
        session=sess,
    )
    key_to_ids = cgi.group_unique_structure_ids(hits, key_field="user_data", fallback_field="query")

    out: Dict[str, List[str]] = {}
    for key, smi in key_to_smiles.items():
        out[smi] = list(key_to_ids.get(key, []) or [])
    return out


def _worker_loop() -> None:
    global _DYN_BATCH_SIZE
    while True:
        # Pull next batch (best-effort).
        with _Q_COND:
            _drain_due_retries_locked(time.time())
            while not _Q:
                _drain_due_retries_locked(time.time())
                if _Q:
                    break
                next_due = _RETRY_HEAP[0][0] if _RETRY_HEAP else None
                if next_due is None:
                    _Q_COND.wait(timeout=1.0)
                else:
                    wait_s = max(0.05, float(next_due - time.time()))
                    _Q_COND.wait(timeout=wait_s)
            batch_cap = max(1, min(int(SMILES_CGI_BATCH_SIZE), int(_DYN_BATCH_SIZE) or 1))
            max_chars = int(SMILES_CGI_BATCH_MAX_CHARS)
            total_chars = 0
            batch: List[str] = []
            while _Q and len(batch) < batch_cap:
                peek = _Q[0]
                peek_len = len(peek) + 8  # rough overhead for tab/key/newline
                if max_chars > 0 and batch and (total_chars + peek_len) > max_chars:
                    break

                smi = _Q.popleft()
                _Q_PENDING.discard(smi)
                # If another thread completed it while it sat in the queue, skip.
                if _CACHE.get(smi) is not None:
                    _INFLIGHT.discard(smi)
                    continue
                batch.append(smi)
                total_chars += peek_len

        if not batch:
            continue

        ctx = _pick_ctx_for_fetch()
        if ctx is None:
            # No known-good credentials available to query smiles.cgi. Clear inflight markers so
            # callers can retry after credentials are provided.
            for smi in batch:
                _cancel_retry(smi)
                _INFLIGHT.discard(smi)
            continue

        log_tok = set_log_owner(getattr(ctx, "owner", "system"))
        try:
            try:
                t0 = time.time()
                result = _fetch_batch(batch, ctx)
                dt = time.time() - t0
                LOG.info("smiles.cgi batch ok | n=%s | dt=%.2fs", len(batch), dt)
                if int(_DYN_BATCH_SIZE) < int(SMILES_CGI_BATCH_SIZE):
                    _DYN_BATCH_SIZE = min(int(SMILES_CGI_BATCH_SIZE), int(_DYN_BATCH_SIZE) + 1)

                for smi in batch:
                    ids = result.get(smi, []) or []
                    try:
                        _CACHE.put(smi, tuple(ids))
                    except Exception:
                        pass
                    with _ERR_LOCK:
                        _ERR.pop(smi, None)
                    _cancel_retry(smi)
                    _INFLIGHT.discard(smi)

            except Exception as e:
                kind = _classify_smiles_cgi_error(e)
                if kind == "timeout":
                    # Treat as transient: keep pending and retry with backoff.
                    if len(batch) > 1:
                        _DYN_BATCH_SIZE = max(1, min(int(_DYN_BATCH_SIZE), max(1, len(batch) // 2)))
                    for smi in batch:
                        delay = _next_retry_delay(smi)
                        # Keep inflight marker so requests see `pending:true`.
                        _schedule_retry(smi, delay)
                    LOG.warning("smiles.cgi batch timeout | n=%s | err=%s", len(batch), e)
                    continue

                if kind == "auth_failed":
                    try:
                        ctx.auth_failed_until = time.time() + float(_AUTH_FAIL_TTL_S)
                    except Exception:
                        pass
                    for smi in batch:
                        _cancel_retry(smi)
                        _INFLIGHT.discard(smi)
                    LOG.warning("smiles.cgi login failed | n=%s | err=%s", len(batch), e)
                    continue

                if kind == "conn_error":
                    # Distinguish transient connection drops from true unavailability.
                    if _probe_smiles_cgi_unavailable():
                        for smi in batch:
                            _set_error(smi, "unavailable", SMILES_CGI_UNAVAILABLE_TEXT, ttl_s=10.0)
                            _cancel_retry(smi)
                            _INFLIGHT.discard(smi)
                        LOG.warning("smiles.cgi unavailable (probe) | n=%s | err=%s", len(batch), e)
                        continue
                    # Otherwise treat as transient and keep pending.
                    if len(batch) > 1:
                        _DYN_BATCH_SIZE = max(1, min(int(_DYN_BATCH_SIZE), max(1, len(batch) // 2)))
                    for smi in batch:
                        delay = _next_retry_delay(smi)
                        _schedule_retry(smi, delay)
                    LOG.warning("smiles.cgi connection error (transient) | n=%s | err=%s", len(batch), e)
                    continue

                # Unknown/transient: keep pending with backoff (better than false 'unavailable').
                if len(batch) > 1:
                    _DYN_BATCH_SIZE = max(1, min(int(_DYN_BATCH_SIZE), max(1, len(batch) // 2)))
                for smi in batch:
                    delay = _next_retry_delay(smi)
                    _schedule_retry(smi, delay)
                LOG.exception("smiles.cgi batch error (transient) | n=%s", len(batch))
                continue
        finally:
            reset_log_owner(log_tok)


_WORKER_STARTED = False


def _start_worker_once() -> None:
    global _WORKER_STARTED
    if _WORKER_STARTED:
        return
    t = threading.Thread(target=_worker_loop, name="smiles-cgi-worker", daemon=True)
    t.start()
    _WORKER_STARTED = True


def _json_body(handler: BaseHTTPRequestHandler) -> Dict[str, Any]:
    try:
        length = int(handler.headers.get("Content-Length", "0") or "0")
    except Exception:
        length = 0
    if length <= 0 or length > 10_000_000:
        return {}
    raw = handler.rfile.read(length).decode("utf-8", errors="replace")
    try:
        obj = json.loads(raw) if raw else {}
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _write_json(handler: BaseHTTPRequestHandler, status: int, payload: Dict[str, Any]) -> None:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(int(status))
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)


class Handler(BaseHTTPRequestHandler):
    def parse_request(self):
        ok = super().parse_request()
        if not ok:
            return ok
        tok = None
        try:
            raw_owner = str(self.headers.get("X-MD-Log-Owner", "") or "").strip()
        except Exception:
            raw_owner = ""
        try:
            tok = set_log_owner(sanitize_owner(raw_owner, fallback="system"))
        except Exception:
            tok = None
        try:
            self._md_log_owner_token = tok
        except Exception:
            pass
        return ok

    def handle_one_request(self):
        try:
            return super().handle_one_request()
        finally:
            tok = getattr(self, "_md_log_owner_token", None)
            if tok is not None:
                try:
                    reset_log_owner(tok)
                except Exception:
                    pass
                try:
                    self._md_log_owner_token = None
                except Exception:
                    pass

    def log_message(self, fmt: str, *args) -> None:
        # Keep stdout quiet; use rotating logs instead.
        try:
            LOG.info("%s - %s", self.address_string(), fmt % args)
        except Exception:
            pass

    def do_GET(self) -> None:
        if self.path in ("/health", "/health/"):
            _start_worker_once()
            _write_json(
                self,
                200,
                {
                    "ok": True,
                    "service": "smiles.cgi",
                    "smiles_cgi_url": SMILES_CGI_URL,
                    "batch_size": int(SMILES_CGI_BATCH_SIZE),
                    "batch_max_chars": int(SMILES_CGI_BATCH_MAX_CHARS),
                    "dyn_batch_size": int(_DYN_BATCH_SIZE),
                    "cache_size": int(SMILES_CGI_CACHE_SIZE),
                    "cache_len": int(len(_CACHE)),
                    "inflight": int(len(_INFLIGHT)),
                },
            )
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:
        if self.path != "/acas/match":
            self.send_response(404)
            self.end_headers()
            return

        _start_worker_once()
        data = _json_body(self)

        session_key = _norm_session_key(str(data.get("session_key") or data.get("sessionKey") or data.get("session") or "").strip())
        request_owner = get_log_owner("system")

        username = str(data.get("username") or data.get("user") or "").strip()
        password = str(data.get("password") or "").strip()
        reset = bool(data.get("reset") or data.get("reset_session") or data.get("resetSession"))
        if username and password:
            ctx = _ensure_ctx(session_key, username, password, owner=request_owner, reset=reset)
        else:
            ctx = _get_ctx(session_key)
            if ctx is not None:
                try:
                    ctx.owner = sanitize_owner(request_owner, fallback="system")
                except Exception:
                    pass
            # Still mark this session as "active" for the worker's fetch selection.
            global _LAST_ACTIVE_SESSION_KEY
            with _CTX_LOCK:
                _LAST_ACTIVE_SESSION_KEY = session_key

        rows_in = data.get("rows", None)
        if isinstance(rows_in, list):
            req_rows = rows_in
        else:
            req_rows = [{"id": "0", "smiles": str(data.get("smiles") or "")}]

        # Build normalized input list (preserve per-row ids).
        inputs: List[Dict[str, str]] = []
        for idx, row in enumerate(req_rows):
            rid = str(idx)
            smi = ""
            try:
                if isinstance(row, dict):
                    rid = str(row.get("id") or row.get("key") or idx)
                    smi = str(row.get("smiles") or "").strip()
                else:
                    smi = str(row or "").strip()
            except Exception:
                smi = ""
            inputs.append({"index": str(idx), "id": rid, "smiles": smi})

        # Dedupe for scheduling.
        unique_smiles: List[str] = []
        for it in inputs:
            smi = it["smiles"]
            if smi and smi not in unique_smiles:
                unique_smiles.append(smi)

        # Fill from cache; enqueue misses.
        ids_by_smiles: Dict[str, List[str]] = {}
        pending_smiles: Set[str] = set()
        unavailable_smiles: Set[str] = set()
        auth_failed_smiles: Set[str] = set()
        auth_blocked = bool(ctx is None or not (getattr(ctx, "username", "") and getattr(ctx, "password", "")) or ctx.auth_failed_now())

        for smi in unique_smiles:
            hit = _CACHE.get(smi)
            if hit is not None:
                ids_by_smiles[smi] = list(hit)
                continue

            err = _get_error(smi)
            if err:
                kind, _msg = err
                if kind == "unavailable":
                    unavailable_smiles.add(smi)
                else:
                    pending_smiles.add(smi)
                continue

            if auth_blocked:
                auth_failed_smiles.add(smi)
                continue

            if smi in _INFLIGHT:
                pending_smiles.add(smi)
                continue

            _INFLIGHT.add(smi)
            pending_smiles.add(smi)
            _enqueue(smi)

        items: List[Dict[str, Any]] = []
        for it in inputs:
            smi = it["smiles"]
            ids = ids_by_smiles.get(smi, []) if smi else []

            unavailable = bool(smi and smi in unavailable_smiles)
            auth_failed = bool(smi and smi in auth_failed_smiles)
            pending = bool(smi and smi in pending_smiles) and not (unavailable or auth_failed)

            msg = ""
            if unavailable:
                msg = SMILES_CGI_UNAVAILABLE_TEXT
            elif auth_failed:
                msg = SMILES_CGI_LOGIN_FAILED_TEXT

            items.append(
                {
                    "index": int(it["index"]),
                    "id": it["id"],
                    "smiles": smi,
                    "structure_ids": ids,
                    "matches": [{"structure_id": sid} for sid in ids],
                    "pending": pending,
                    "unavailable": unavailable,
                    "auth_failed": auth_failed,
                    "message": msg,
                }
            )

        # Legacy single-smiles response for older callers.
        if not isinstance(rows_in, list):
            only = items[0] if items else {}
            _write_json(
                self,
                200,
                {
                    "ok": True,
                    "smiles": only.get("smiles", ""),
                    "structure_ids": only.get("structure_ids", []),
                    "matches": only.get("matches", []),
                    "pending": bool(only.get("pending", False)),
                    "unavailable": bool(only.get("unavailable", False)),
                    "auth_failed": bool(only.get("auth_failed", False)),
                    "message": only.get("message", ""),
                },
            )
            return

        _write_json(
            self,
            200,
            {
                "ok": True,
                "unavailable": bool(len(unavailable_smiles) > 0),
                "auth_failed": bool(len(auth_failed_smiles) > 0),
                "pending": bool(len(pending_smiles) > 0),
                "message": (SMILES_CGI_UNAVAILABLE_TEXT if unavailable_smiles else (SMILES_CGI_LOGIN_FAILED_TEXT if auth_failed_smiles else "")),
                "items": items,
            },
        )


def run(host: str = ACAS_HOST, port: int = ACAS_PORT) -> None:
    _start_worker_once()
    httpd = ThreadingHTTPServer((host, int(port)), Handler)
    LOG.info("Structure ID sidecar at http://%s:%s | smiles.cgi=%s", host, port, SMILES_CGI_URL)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    run()
