# MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
get_acas_data.py — Direct ACAS DB fetch with ACAS login gate

This script is the backend assay data pull engine for a Molecular Designer.
It fetches assay results for a compound identifier (usually `structure_id`)
directly from Postgres, while enforcing an ACAS web-login check via:

  http://informatics.calibr.local/cgi-bin/login.cgi

This login URL is expected to be reachable only from the Calibr internal network
or VPN. Off-network usage should fail at the authentication step.

Security model
--------------
1) The user must pass the ACAS login check (valid username/password).
2) If the login succeeds, the script queries Postgres using a hard-coded
   read-only DB account (per project requirements).

The DB credentials (host/port/db/user/password) are intentionally hard-coded
and are not configurable via CLI flags or environment variables.

Modes
-----
1) Non-interactive (one-shot):
   - Run a single fetch/list command and exit.

2) Interactive “session”:
   - Run `python get_acas_data.py` with no arguments.
   - The script uses built-in ACAS credentials by default (if configured),
     otherwise prompts once. It verifies the login, prints a welcome/help screen,
     then you can run multiple commands without re-entering credentials until you
     type `exit` (or close the terminal).

Data pipeline (fetch mode)
--------------------------
Given an identifier:
1) ACAS login gate:
   - GETs `login.cgi` first to confirm the login page is reachable.
   - POSTs `Login` and `Password` to `login.cgi`.
   - Treats login as failed if the response still looks like the login form, or
     if the response does not show any clear post-login signal (session cookie
     and/or an obvious post-login marker).

2) Resolve identifier -> Calibr IDs:
   - The assay result tables store the compound as `tested_lot` (Calibr ID).
   - If the identifier already looks like a Calibr ID, the script looks it up
     in `calibr.batch_qc` and `calibr.batch`.
   - Otherwise it treats the identifier as a `structure_id` and maps it to one
     or more Calibr IDs via those tables.
   - If no mapping is found, it falls back to querying `tested_lot = <identifier>`
     directly (useful if you already passed a Calibr ID not present in the
     mapping tables).

3) Query assay results:
   - Reads from `calibr.ld_api_analysis_group_results` joined to
     `calibr.ld_api_experiment` and `calibr.ld_api_protocol`.
   - Filters:
       aagr.public_data
       aagr.tested_lot <> 'NA'
       aagr.ls_kind <> 'report file'
       aagr.tested_lot IN (<calibr_ids>)
     Optional exact-match filters:
       ap.label_text = <protocol>    (when --protocol is provided)
       aagr.ls_kind  = <assay>       (when --assay is provided)

4) Output formatting:
   - Outputs a JSON list of objects (replicates become multiple entries).
   - Value selection mirrors ACAS export conventions:
       - prefer `string_value` when present, else use `numeric_value`.
   - `experiment_name` is normalized by stripping everything up to the first
     `::` delimiter (if present).

Data pipeline (list mode)
-------------------------
`--list_protocols_assays` returns all distinct protocol/assay(/units) tuples that exist
in the DB (restricted to public data and excluding `report file`).

Output format is one tuple per line:
  - When units are present:
      "protocol_name";"assay_name";"units"
  - When units are blank/missing:
      "protocol_name";"assay_name"

The first run can take several minutes. Results are cached to:
  protocols_assays_cache.txt  (in the directory you run the script from)

Use `--refresh_protocols_assays` to rebuild the cache.

CLI usage examples
------------------
Help:
  python get_acas_data.py --help

Fetch everything for a structure (may return many rows):
  python get_acas_data.py mCMP980

Fetch one protocol (exact match):
  python get_acas_data.py mCMP980 --protocol "WuXi plasma stability"

Fetch one protocol + one assay (exact match):
  python get_acas_data.py mCMP980 --protocol "WuXi plasma stability" --assay "CD-1 Mouse Plasma % remaining @ 1 hr"

List protocol/assay pairs (cached after first run):
  python get_acas_data.py --list_protocols_assays
  python get_acas_data.py --list_protocols_assays --refresh_protocols_assays

Authentication examples:
  - Recommended (secure prompt for password):
      python get_acas_data.py mCMP980 --user your_username

  - Allowed, but less safe (password visible in shell history / process list):
      python get_acas_data.py mCMP980 --user your_username --password your_password

Interactive session:
  python get_acas_data.py
  acas> mCMP980 --protocol "WuXi plasma stability" --assay "CD-1 Mouse Plasma % remaining @ 1 hr"
  acas> --list_protocols_assays
  acas> help
  acas> exit
"""

from __future__ import annotations

import argparse
from collections import deque
import csv
import json
import os
import shlex
import sys
import tempfile
import threading
import time
import codecs
from dataclasses import dataclass
from datetime import date, datetime
from getpass import getpass
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Tuple

sys.dont_write_bytecode = True

DEFAULT_LOGIN_URL = "http://informatics.calibr.local/cgi-bin/login.cgi"

DEFAULT_CONNECT_TIMEOUT_SECONDS = 30.0
DEFAULT_FETCH_STATEMENT_TIMEOUT_SECONDS = 60.0
DEFAULT_LIST_STATEMENT_TIMEOUT_SECONDS = 15 * 60.0
DEFAULT_AVAILABLE_ASSAYS_BASE_CHUNK_SIZE = 200

DEFAULT_USERNAME = ""
DEFAULT_PASSWORD = ""

DEFAULT_DB_HOST = "cal-informatics.scripps.edu"
DEFAULT_DB_PORT = 3247
DEFAULT_DB_NAME = "synaptic"
DEFAULT_DB_USER = "readonly_user"
DEFAULT_DB_PASSWORD = "n7mYRchC8O!MzI%e"

# One-time warning flags.
_WARNED_INSECURE_LOGIN_URL = False
_DB_SETTINGS_WARNING_EMITTED = False

# Optional: helps prevent accidental bypass of the ACAS login gate when this module
# is imported and DB helpers are called directly.
#
# NOTE: This is NOT a strong security boundary (DB network ACLs + DB role privileges still matter),
# but it enforces the intended usage inside this process.
ENFORCE_ACAS_LOGIN_GATE = False
_ACAS_LOGIN_VERIFIED = False
_ACAS_LOGIN_VERIFIED_USER: str = ""


def _md_unicode_escape_encode_error(err: Exception):
    """
    Codec error handler: replace unencodable text with JSON-safe \\uXXXX escapes.

    This prevents Windows charmap stdout/stderr encodings (e.g. cp1252) from raising
    UnicodeEncodeError when protocol/assay names contain Greek letters like μ/Δ.
    """
    if not isinstance(err, UnicodeEncodeError):
        raise err
    s = err.object[err.start : err.end]
    out: List[str] = []
    for ch in s:
        cp = ord(ch)
        if cp <= 0xFFFF:
            out.append(f"\\u{cp:04x}")
            continue
        # JSON uses UTF-16 surrogate pairs for code points beyond BMP.
        cp -= 0x10000
        hi = 0xD800 + (cp >> 10)
        lo = 0xDC00 + (cp & 0x3FF)
        out.append(f"\\u{hi:04x}\\u{lo:04x}")
    return ("".join(out), err.end)


def _configure_safe_stdio() -> None:
    """
    Ensure stdout/stderr never crash on UnicodeEncodeError in non-UTF8 Windows consoles.

    This is critical for the UI-driven assay refresh, where stdout is redirected
    (DEVNULL), and printing the full protocol list can otherwise crash the process
    even after the cache file has been successfully written.
    """
    try:
        codecs.lookup_error("md_unicode_escape")
    except LookupError:
        try:
            codecs.register_error("md_unicode_escape", _md_unicode_escape_encode_error)
        except Exception:
            return
    except Exception:
        return

    for stream in (sys.stdout, sys.stderr):
        try:
            reconfigure = getattr(stream, "reconfigure", None)
            if callable(reconfigure):
                reconfigure(errors="md_unicode_escape")
        except Exception:
            pass


def _validate_static_config() -> None:
    missing: List[str] = []
    if not DEFAULT_LOGIN_URL:
        missing.append("DEFAULT_LOGIN_URL")

    if not DEFAULT_DB_HOST:
        missing.append("DEFAULT_DB_HOST")
    if not DEFAULT_DB_NAME:
        missing.append("DEFAULT_DB_NAME")
    if not DEFAULT_DB_USER:
        missing.append("DEFAULT_DB_USER")

    # If your environment genuinely doesn't require a password (trust/SSO/etc),
    # you can remove this check.
    if not DEFAULT_DB_PASSWORD:
        missing.append("DEFAULT_DB_PASSWORD")

    if missing:
        raise RuntimeError(
            "Error: Required configuration constants are not set: " + ", ".join(missing)
        )


def _ensure_acas_login_gate() -> None:
    if ENFORCE_ACAS_LOGIN_GATE and not _ACAS_LOGIN_VERIFIED:
        raise RuntimeError(
            "ACAS login gate has not been verified in this process. "
            "Run via the CLI (recommended), or call _verify_acas_login() before querying the DB."
        )


def _verify_acas_login(
    username: str,
    password: str,
    *,
    timeout: float = 10.0,
) -> None:
    if not username or not username.strip():
        raise RuntimeError("ACAS username is required.")
    if not password:
        raise RuntimeError("ACAS password is required.")
    if not DEFAULT_LOGIN_URL:
        raise RuntimeError("ACAS login URL is not configured (DEFAULT_LOGIN_URL is blank).")

    # Warn (once) if credentials are being sent to a non-HTTPS URL.
    global _WARNED_INSECURE_LOGIN_URL
    try:
        from urllib.parse import urlparse

        parsed_url = urlparse(DEFAULT_LOGIN_URL)
        scheme = (parsed_url.scheme or "").lower()
        if scheme and scheme != "https" and not _WARNED_INSECURE_LOGIN_URL:
            _WARNED_INSECURE_LOGIN_URL = True
            sys.stderr.write(
                "Warning: ACAS login URL is not HTTPS. Credentials may be sent in cleartext.\n"
            )
            sys.stderr.flush()
    except Exception:
        # Warning-only; don't block login because a URL parse failed.
        pass

    def looks_like_login_form(html: str) -> bool:
        preview_lower = (html or "").lower()
        return (
            "<form" in preview_lower
            and ('name="login"' in preview_lower or "name='login'" in preview_lower)
            and (
                'type="password"' in preview_lower
                or "type='password'" in preview_lower
                or 'name="password"' in preview_lower
                or "name='password'" in preview_lower
            )
        )

    stage = "initializing ACAS login"
    try:
        import http.cookiejar
        from urllib.error import HTTPError, URLError
        from urllib.parse import urlencode
        from urllib.request import HTTPCookieProcessor, Request, build_opener

        # CookieJar keeps session cookies across redirects/requests.
        cj = http.cookiejar.CookieJar()
        opener = build_opener(HTTPCookieProcessor(cj))

        # First do a GET to ensure the login page is reachable (e.g., user is on VPN)
        # and to pick up any cookies/hidden fields the server may require.
        stage = "requesting ACAS login page"
        get_req = Request(DEFAULT_LOGIN_URL, method="GET")
        get_req.add_header("User-Agent", f"{os.path.basename(__file__)} (urllib)")
        with opener.open(get_req, timeout=timeout) as resp:
            get_status_code = int(resp.getcode() or 0)
            get_preview = resp.read(16384).decode("utf-8", errors="replace")

        if get_status_code and get_status_code >= 400:
            raise RuntimeError(
                f"ACAS login page returned HTTP {get_status_code}. "
                "Are you connected to the Calibr VPN / internal network?"
            )
        if not looks_like_login_form(get_preview):
            raise RuntimeError(
                "ACAS login page did not look like a login form. "
                "Are you connected to the Calibr VPN / internal network?"
            )

        stage = "posting ACAS credentials"
        data = urlencode({"Login": username, "Password": password, ".submit": "Submit"}).encode(
            "utf-8"
        )
        req = Request(DEFAULT_LOGIN_URL, data=data, method="POST")
        req.add_header("Content-Type", "application/x-www-form-urlencoded")
        req.add_header("User-Agent", f"{os.path.basename(__file__)} (urllib)")

        with opener.open(req, timeout=timeout) as resp:
            status_code = int(resp.getcode() or 0)
            text_preview = resp.read(16384).decode("utf-8", errors="replace")
    except HTTPError as err:
        if stage == "requesting ACAS login page":
            raise RuntimeError(
                f"ACAS login page request failed with HTTP {err.code}. "
                "Are you connected to the Calibr VPN / internal network?"
            ) from err
        raise RuntimeError(
            f"Login failed with HTTP {err.code}. Check your username and password."
        ) from err
    except URLError as err:
        raise RuntimeError(
            f"ACAS request failed while {stage}. "
            "Are you connected to the Calibr VPN / internal network? "
            f"({err})"
        ) from err
    except Exception as err:
        raise RuntimeError(f"ACAS request failed while {stage}: {err}") from err

    if status_code and status_code >= 400:
        raise RuntimeError(
            f"Login failed with HTTP {status_code}. Check your username and password."
        )

    # Robust-ish heuristic: if we still see a login form, treat as failed.
    if looks_like_login_form(text_preview):
        raise RuntimeError(
            "Login appears to have failed (still on a login page). "
            "Please verify your username and password."
        )

    # Extra robustness: require at least one cookie OR an obvious post-login marker.
    # (Avoids false positives if the server returns a non-login error page.)
    preview_lower = (text_preview or "").lower()
    cookie_list = list(cj)
    has_session_cookie = bool(cookie_list)
    has_logout_marker = "logout" in preview_lower
    if not has_session_cookie and not has_logout_marker:
        raise RuntimeError(
            "Login response did not look like a login form, but also did not set any cookies "
            "and did not contain an obvious post-login marker. Treating login as failed."
        )

    global _ACAS_LOGIN_VERIFIED, _ACAS_LOGIN_VERIFIED_USER
    _ACAS_LOGIN_VERIFIED = True
    _ACAS_LOGIN_VERIFIED_USER = username.strip()


def _normalize_experiment_name(experiment_name: str) -> str:
    if "::" in experiment_name:
        return experiment_name.split("::", 1)[1]
    return experiment_name


def _format_timestamp(value: Optional[datetime]) -> str:
    if not value:
        return ""
    return value.strftime("%Y-%m-%d %H:%M:%S")


def _format_date(value: Optional[date]) -> str:
    if not value:
        return ""
    return value.strftime("%Y-%m-%d")


def _format_error_message(err: Exception) -> str:
    message = str(err).strip()
    if not message:
        message = err.__class__.__name__
    if message.startswith("Error:"):
        return message
    return f"Error: {message}"


def _normalize_statement_timeout_seconds(
    value: Optional[float],
    *,
    default_seconds: float,
) -> Optional[float]:
    if value is None:
        return default_seconds
    if value <= 0:
        return None
    return value


def _apply_db_session_settings(
    connection: object,
    *,
    statement_timeout_seconds: Optional[float],
) -> None:
    global _DB_SETTINGS_WARNING_EMITTED
    try:
        with connection.cursor() as cur:  # type: ignore[attr-defined]
            cur.execute("SET default_transaction_read_only = on")
            if statement_timeout_seconds is None:
                # In Postgres, statement_timeout = 0 disables the timeout.
                cur.execute("SET statement_timeout = 0")
            else:
                cur.execute(
                    "SET statement_timeout = %s",
                    (max(1, int(statement_timeout_seconds * 1000)),),
                )
    except Exception as err:
        # Best-effort, but don't fail silently forever.
        if not _DB_SETTINGS_WARNING_EMITTED:
            _DB_SETTINGS_WARNING_EMITTED = True
            sys.stderr.write(f"Warning: failed to apply DB session settings: {err}\n")
            sys.stderr.flush()


def _require_psycopg2():
    try:
        import psycopg2  # type: ignore[import]
        from psycopg2.extras import RealDictCursor  # type: ignore[import]
    except ImportError as exc:
        raise RuntimeError(
            "Error: The 'psycopg2' library is required.\n"
            "Install it with: pip install psycopg2-binary"
        ) from exc
    return psycopg2, RealDictCursor


def _connect_db(*, connect_timeout: float) -> object:
    psycopg2, _ = _require_psycopg2()
    conn_params = _load_db_connection_params(
        connect_timeout=connect_timeout,
        statement_timeout=None,
    )
    return psycopg2.connect(**conn_params)


def _load_db_connection_params(
    *,
    connect_timeout: float,
    statement_timeout: Optional[float],
) -> Dict[str, object]:
    params: Dict[str, object] = {
        "host": DEFAULT_DB_HOST,
        "port": int(DEFAULT_DB_PORT),
        "database": DEFAULT_DB_NAME,
        "user": DEFAULT_DB_USER,
        "password": DEFAULT_DB_PASSWORD,
        "connect_timeout": max(1, int(connect_timeout)),
        "application_name": os.path.basename(__file__),
    }
    options: List[str] = ["-c default_transaction_read_only=on"]
    if statement_timeout is not None:
        statement_timeout_ms = max(1, int(statement_timeout * 1000))
        options.append(f"-c statement_timeout={statement_timeout_ms}")
    if options:
        params["options"] = " ".join(options)
    return params


def _iter_chunks(items: List[str], chunk_size: int) -> Iterator[List[str]]:
    step = max(1, int(chunk_size))
    for i in range(0, len(items), step):
        yield items[i : i + step]


def _is_statement_timeout_like_error(err: Exception) -> bool:
    msg = str(err or "").lower()
    return (
        "statement timeout" in msg
        or "querycanceled" in msg
        or "canceling statement" in msg
        or "timeout" in msg
    )


def iter_acas_rows_db(
    identifier: str,
    *,
    protocol: Optional[str] = None,
    assay: Optional[str] = None,
    timeout: float = 30.0,
    statement_timeout: Optional[float] = None,
    db_connection: object | None = None,
) -> Iterator[Dict[str, str]]:
    _ensure_acas_login_gate()

    psycopg2, RealDictCursor = _require_psycopg2()

    effective_statement_timeout = _normalize_statement_timeout_seconds(
        statement_timeout,
        default_seconds=DEFAULT_FETCH_STATEMENT_TIMEOUT_SECONDS,
    )
    conn_params = _load_db_connection_params(
        connect_timeout=timeout,
        statement_timeout=effective_statement_timeout,
    )

    mapping: Dict[str, Dict[str, str]] = {}
    calibr_ids: List[str] = []

    def merge_mapping(rows) -> None:
        for row in rows:
            calibr_id = (row.get("calibr_id") or "").strip()
            if not calibr_id:
                continue

            existing = mapping.get(calibr_id, {"structure_id": "", "smiles": ""})
            structure_id = existing.get("structure_id") or (row.get("structure_id") or "")
            smiles = existing.get("smiles") or (row.get("smiles") or "")

            mapping[calibr_id] = {"structure_id": structure_id, "smiles": smiles}

    conn = db_connection or psycopg2.connect(**conn_params)
    close_conn = db_connection is None
    try:
        with conn:
            # Always apply session settings (fixes --statement-timeout 0 behavior everywhere).
            _apply_db_session_settings(
                conn,
                statement_timeout_seconds=effective_statement_timeout,
            )

            # Resolve identifier -> Calibr IDs + mapping metadata.
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                # If identifier is already a known calibr_id, keep it as-is.
                for table in ("calibr.batch_qc", "calibr.batch"):
                    cur.execute(
                        f"SELECT calibr_id, structure_id, smiles FROM {table} WHERE calibr_id = %s LIMIT 1",
                        (identifier,),
                    )
                    row = cur.fetchone()
                    if row:
                        merge_mapping([row])
                        calibr_ids = [(identifier or "").strip()]
                        break

                # Else treat identifier as structure_id and map to one or more calibr_ids.
                if not calibr_ids:
                    for table in ("calibr.batch_qc", "calibr.batch"):
                        cur.execute(
                            f"SELECT calibr_id, structure_id, smiles FROM {table} WHERE structure_id = %s",
                            (identifier,),
                        )
                        rows = cur.fetchall()
                        if rows:
                            merge_mapping(rows)

                    if mapping:
                        calibr_ids = sorted(mapping.keys())
                    else:
                        # Fallback: allow direct tested_lot lookup (identifier might already be a lot ID).
                        calibr_ids = [(identifier or "").strip()]

            sql = """
                SELECT
                  aagr.tested_lot AS calibr_id,
                  ae.experiment_name,
                  ae.recorded_date AS acas_recorded_date,
                  ae.completion_date::date AS acas_completion_date,
                  ae.recorded_by,
                  ap.label_text AS acas_protocol,
                  aagr.ls_kind AS acas_assay,
                  aagr.unit_kind AS units,
                  aagr.numeric_value,
                  aagr.string_value
                FROM calibr.ld_api_analysis_group_results aagr
                JOIN calibr.ld_api_experiment ae ON ae.id = aagr.experiment_id
                JOIN calibr.ld_api_protocol ap ON ap.protocol_id = ae.protocol_id
                WHERE aagr.public_data
                  AND aagr.tested_lot <> 'NA'
                  AND aagr.ls_kind <> 'report file'
                  AND aagr.tested_lot = ANY(%s)
            """
            params: List[object] = [calibr_ids]

            if protocol is not None:
                sql += " AND ap.label_text = %s"
                params.append(protocol)
            if assay is not None:
                sql += " AND aagr.ls_kind = %s"
                params.append(assay)

            sql += " ORDER BY ae.recorded_date DESC"

            # Stream results using a server-side (named) cursor to avoid buffering huge result sets.
            cursor_name = f"acas_results_{int(time.monotonic() * 1000)}"
            with conn.cursor(name=cursor_name, cursor_factory=RealDictCursor) as cur:
                cur.itersize = 2000
                cur.execute(sql, params)

                for row in cur:
                    calibr_id = (row.get("calibr_id") or "").strip()
                    meta = mapping.get(calibr_id, {})

                    numeric_value = row.get("numeric_value")
                    string_value = row.get("string_value")

                    if string_value not in (None, ""):
                        value = str(string_value)
                    elif numeric_value is not None:
                        value = str(numeric_value)
                    else:
                        value = ""

                    yield {
                        "query": identifier,
                        "calibr_id": calibr_id,
                        "structure_id": meta.get("structure_id", ""),
                        "smiles": meta.get("smiles", ""),
                        "experiment_name": _normalize_experiment_name(
                            row.get("experiment_name") or ""
                        ),
                        "acas_recorded_date": _format_timestamp(row.get("acas_recorded_date")),
                        "acas_completion_date": _format_date(row.get("acas_completion_date")),
                        "recorded_by": row.get("recorded_by") or "",
                        "acas_protocol": row.get("acas_protocol") or "",
                        "acas_assay": row.get("acas_assay") or "",
                        "units": row.get("units") or "",
                        "value": value,
                    }
    finally:
        if close_conn:
            try:
                conn.close()
            except Exception:
                pass


def fetch_acas_rows_db_batch(
    identifiers: Iterable[str],
    *,
    protocol: Optional[str] = None,
    assay: Optional[str] = None,
    timeout: float = 30.0,
    statement_timeout: Optional[float] = None,
    db_connection: object | None = None,
) -> Tuple[Dict[str, List[str]], Dict[str, List[Dict[str, str]]]]:
    """
    Batch version of `iter_acas_rows_db`.

    Returns:
      (calibr_ids_by_query, rows_by_query)

    Notes:
    - Each query in `identifiers` may be a structure_id or a calibr_id.
    - Identifier resolution mirrors `iter_acas_rows_db`:
        * If a query matches a known calibr_id, use it directly.
        * Else map structure_id -> calibr_ids via calibr.batch_qc / calibr.batch.
        * If mapping is empty, fall back to treating the query as a tested_lot (calibr_id).
    - Result rows are ordered by recorded_date DESC within each query.
    """
    _ensure_acas_login_gate()

    psycopg2, RealDictCursor = _require_psycopg2()

    queries: List[str] = []
    seen = set()
    for raw in identifiers or []:
        q = str(raw or "").strip()
        if not q:
            continue
        if q in seen:
            continue
        seen.add(q)
        queries.append(q)

    calibr_ids_by_query: Dict[str, List[str]] = {q: [] for q in queries}
    rows_by_query: Dict[str, List[Dict[str, str]]] = {q: [] for q in queries}
    if not queries:
        return calibr_ids_by_query, rows_by_query

    effective_statement_timeout = _normalize_statement_timeout_seconds(
        statement_timeout,
        default_seconds=DEFAULT_FETCH_STATEMENT_TIMEOUT_SECONDS,
    )
    conn_params = _load_db_connection_params(
        connect_timeout=timeout,
        statement_timeout=effective_statement_timeout,
    )

    mapping: Dict[str, Dict[str, str]] = {}
    calibr_ids_sets: Dict[str, set[str]] = {q: set() for q in queries}

    def merge_mapping(rows) -> None:
        for row in rows:
            calibr_id = (row.get("calibr_id") or "").strip()
            if not calibr_id:
                continue

            existing = mapping.get(calibr_id, {"structure_id": "", "smiles": ""})
            structure_id = existing.get("structure_id") or (row.get("structure_id") or "")
            smiles = existing.get("smiles") or (row.get("smiles") or "")
            mapping[calibr_id] = {"structure_id": structure_id, "smiles": smiles}

    conn = db_connection or psycopg2.connect(**conn_params)
    close_conn = db_connection is None
    try:
        with conn:
            _apply_db_session_settings(
                conn,
                statement_timeout_seconds=effective_statement_timeout,
            )

            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                # 1) Queries that already are calibr_id.
                for table in ("calibr.batch_qc", "calibr.batch"):
                    cur.execute(
                        f"SELECT calibr_id, structure_id, smiles FROM {table} WHERE calibr_id = ANY(%s)",
                        (queries,),
                    )
                    rows = cur.fetchall()
                    if rows:
                        merge_mapping(rows)
                        for row in rows:
                            cid = (row.get("calibr_id") or "").strip()
                            if cid and cid in calibr_ids_sets:
                                calibr_ids_sets[cid].add(cid)

                # 2) structure_id -> calibr_id mapping.
                for table in ("calibr.batch_qc", "calibr.batch"):
                    cur.execute(
                        f"SELECT calibr_id, structure_id, smiles FROM {table} WHERE structure_id = ANY(%s)",
                        (queries,),
                    )
                    rows = cur.fetchall()
                    if rows:
                        merge_mapping(rows)
                        for row in rows:
                            cid = (row.get("calibr_id") or "").strip()
                            sid = (row.get("structure_id") or "").strip()
                            if not cid or not sid:
                                continue
                            if sid in calibr_ids_sets:
                                calibr_ids_sets[sid].add(cid)

            # Final calibr_id list per query (fallback: direct tested_lot lookup).
            for q in queries:
                cids = sorted(calibr_ids_sets.get(q) or [])
                calibr_ids_by_query[q] = cids if cids else [q]

            # Build a stable union list for the results query (preserve query order).
            all_calibr_ids: List[str] = []
            seen_cids: set[str] = set()
            calibr_id_to_queries: Dict[str, List[str]] = {}
            for q in queries:
                for cid in calibr_ids_by_query[q]:
                    if cid not in calibr_id_to_queries:
                        calibr_id_to_queries[cid] = []
                    calibr_id_to_queries[cid].append(q)
                    if cid in seen_cids:
                        continue
                    seen_cids.add(cid)
                    all_calibr_ids.append(cid)

            sql = """
                SELECT
                  aagr.tested_lot AS calibr_id,
                  ae.experiment_name,
                  ae.recorded_date AS acas_recorded_date,
                  ae.completion_date::date AS acas_completion_date,
                  ae.recorded_by,
                  ap.label_text AS acas_protocol,
                  aagr.ls_kind AS acas_assay,
                  aagr.unit_kind AS units,
                  aagr.numeric_value,
                  aagr.string_value
                FROM calibr.ld_api_analysis_group_results aagr
                JOIN calibr.ld_api_experiment ae ON ae.id = aagr.experiment_id
                JOIN calibr.ld_api_protocol ap ON ap.protocol_id = ae.protocol_id
                WHERE aagr.public_data
                  AND aagr.tested_lot <> 'NA'
                  AND aagr.ls_kind <> 'report file'
                  AND aagr.tested_lot = ANY(%s)
            """
            params: List[object] = [all_calibr_ids]
            if protocol is not None:
                sql += " AND ap.label_text = %s"
                params.append(protocol)
            if assay is not None:
                sql += " AND aagr.ls_kind = %s"
                params.append(assay)
            sql += " ORDER BY ae.recorded_date DESC"

            cursor_name = f"acas_batch_{int(time.monotonic() * 1000)}"
            with conn.cursor(name=cursor_name, cursor_factory=RealDictCursor) as cur:
                cur.itersize = 2000
                cur.execute(sql, params)

                for row in cur:
                    calibr_id = (row.get("calibr_id") or "").strip()
                    if not calibr_id:
                        continue

                    numeric_value = row.get("numeric_value")
                    string_value = row.get("string_value")
                    if string_value not in (None, ""):
                        value = str(string_value)
                    elif numeric_value is not None:
                        value = str(numeric_value)
                    else:
                        value = ""

                    meta = mapping.get(calibr_id, {})
                    result = {
                        "query": "",
                        "calibr_id": calibr_id,
                        "structure_id": meta.get("structure_id", ""),
                        "smiles": meta.get("smiles", ""),
                        "experiment_name": _normalize_experiment_name(
                            row.get("experiment_name") or ""
                        ),
                        "acas_recorded_date": _format_timestamp(row.get("acas_recorded_date")),
                        "acas_completion_date": _format_date(row.get("acas_completion_date")),
                        "recorded_by": row.get("recorded_by") or "",
                        "acas_protocol": row.get("acas_protocol") or "",
                        "acas_assay": row.get("acas_assay") or "",
                        "units": row.get("units") or "",
                        "value": value,
                    }

                    qs = calibr_id_to_queries.get(calibr_id) or []
                    for q in qs:
                        result_q = dict(result)
                        result_q["query"] = q
                        rows_by_query[q].append(result_q)
    finally:
        if close_conn:
            try:
                conn.close()
            except Exception:
                pass

    return calibr_ids_by_query, rows_by_query


def fetch_available_assays_db_batch(
    identifiers: Iterable[str],
    *,
    timeout: float = 30.0,
    statement_timeout: Optional[float] = None,
    db_connection: object | None = None,
) -> Tuple[Dict[str, List[str]], Dict[str, List[Dict[str, str]]]]:
    """
    Return distinct (protocol, assay, units) tuples per identifier (structure_id or calibr_id).

    This is an efficient helper for UI "available assays" lists: it does NOT fetch
    individual result rows. It resolves identifiers -> calibr_id(s) using the same
    mapping rules as `fetch_acas_rows_db_batch`, then queries ACAS once for distinct
    protocol/assay/units tuples for all calibr_ids in the batch.

    Returns:
      (calibr_ids_by_query, pairs_by_query)

    pairs_by_query[identifier] is a list of dicts:
      { "protocol": "...", "assay": "...", "units": "..." }

    The list is deduplicated and sorted case-insensitively by (protocol, assay, units),
    with blank units sorted last (so unit-bearing tuples appear first).
    """
    _ensure_acas_login_gate()

    psycopg2, RealDictCursor = _require_psycopg2()

    queries: List[str] = []
    seen = set()
    for raw in identifiers or []:
        q = str(raw or "").strip()
        if not q:
            continue
        if q in seen:
            continue
        seen.add(q)
        queries.append(q)

    calibr_ids_by_query: Dict[str, List[str]] = {q: [] for q in queries}
    pairs_by_query: Dict[str, List[Dict[str, str]]] = {q: [] for q in queries}
    if not queries:
        return calibr_ids_by_query, pairs_by_query

    effective_statement_timeout = _normalize_statement_timeout_seconds(
        statement_timeout,
        default_seconds=DEFAULT_FETCH_STATEMENT_TIMEOUT_SECONDS,
    )
    conn_params = _load_db_connection_params(
        connect_timeout=timeout,
        statement_timeout=effective_statement_timeout,
    )

    calibr_ids_sets: Dict[str, set[str]] = {q: set() for q in queries}

    conn = db_connection or psycopg2.connect(**conn_params)
    close_conn = db_connection is None
    try:
        with conn:
            _apply_db_session_settings(
                conn,
                statement_timeout_seconds=effective_statement_timeout,
            )

            structure_lookup_queries = [q for q in queries if len(q) >= 3]

            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                # 1) Queries that already are calibr_id.
                for table in ("calibr.batch_qc", "calibr.batch"):
                    cur.execute(
                        f"SELECT calibr_id FROM {table} WHERE calibr_id = ANY(%s)",
                        (queries,),
                    )
                    rows = cur.fetchall()
                    if rows:
                        for row in rows:
                            cid = (row.get("calibr_id") or "").strip()
                            if cid and cid in calibr_ids_sets:
                                calibr_ids_sets[cid].add(cid)

                # 2) structure_id -> calibr_id mapping.
                # Skip very short identifiers here; these are frequently non-structure
                # tokens and can explode cardinality for this endpoint.
                if structure_lookup_queries:
                    for table in ("calibr.batch_qc", "calibr.batch"):
                        cur.execute(
                            f"SELECT calibr_id, structure_id FROM {table} WHERE structure_id = ANY(%s)",
                            (structure_lookup_queries,),
                        )
                        rows = cur.fetchall()
                        if rows:
                            for row in rows:
                                cid = (row.get("calibr_id") or "").strip()
                                sid = (row.get("structure_id") or "").strip()
                                if not cid or not sid:
                                    continue
                                if sid in calibr_ids_sets:
                                    calibr_ids_sets[sid].add(cid)

            # Final calibr_id list per query (fallback: direct tested_lot lookup).
            for q in queries:
                cids = sorted(calibr_ids_sets.get(q) or [])
                calibr_ids_by_query[q] = cids if cids else [q]

            # Build a stable union list for the distinct-pairs query (preserve query order).
            all_calibr_ids: List[str] = []
            seen_cids: set[str] = set()
            calibr_id_to_queries: Dict[str, List[str]] = {}
            for q in queries:
                for cid in calibr_ids_by_query[q]:
                    calibr_id_to_queries.setdefault(cid, []).append(q)
                    if cid in seen_cids:
                        continue
                    seen_cids.add(cid)
                    all_calibr_ids.append(cid)

            pair_sets: Dict[str, set[tuple[str, str, str]]] = {q: set() for q in queries}
            if all_calibr_ids:
                # Important performance detail: joining three large ACAS foreign tables
                # (results + experiment + protocol) for this endpoint can hit statement
                # timeout for common search result sets. We pull the base result tuples
                # first, then resolve experiment->protocol->label via two small lookups.
                base_sql = """
                    SELECT DISTINCT
                      aagr.tested_lot AS calibr_id,
                      aagr.experiment_id AS experiment_id,
                      aagr.ls_kind AS acas_assay,
                      NULLIF(TRIM(aagr.unit_kind), '') AS units
                    FROM calibr.ld_api_analysis_group_results aagr
                    WHERE aagr.public_data
                      AND aagr.tested_lot <> 'NA'
                      AND aagr.ls_kind <> 'report file'
                      AND aagr.tested_lot = ANY(%s)
                """

                entries_by_calibr: Dict[str, List[tuple[int, str, str]]] = {}
                experiment_ids: set[int] = set()

                # Query the large results table in tested_lot chunks. If one chunk times out,
                # split it and continue so a large request can still converge.
                def scan_base_chunk(calibr_chunk: List[str], seq: int) -> None:
                    cursor_name = f"acas_pairs_base_{int(time.monotonic() * 1000)}_{seq}"
                    with conn.cursor(name=cursor_name, cursor_factory=RealDictCursor) as cur:
                        cur.itersize = 5000
                        cur.execute(base_sql, (calibr_chunk,))
                        for row in cur:
                            calibr_id = (row.get("calibr_id") or "").strip()
                            assay = (row.get("acas_assay") or "").strip()
                            if not calibr_id or not assay:
                                continue
                            raw_exp = row.get("experiment_id")
                            try:
                                experiment_id = int(raw_exp) if raw_exp is not None else 0
                            except Exception:
                                experiment_id = 0
                            if experiment_id <= 0:
                                continue
                            units = (row.get("units") or "").strip()
                            experiment_ids.add(experiment_id)
                            entries_by_calibr.setdefault(calibr_id, []).append((experiment_id, assay, units))

                pending_chunks: deque[List[str]] = deque(
                    _iter_chunks(all_calibr_ids, DEFAULT_AVAILABLE_ASSAYS_BASE_CHUNK_SIZE)
                )
                seq = 0
                while pending_chunks:
                    chunk = pending_chunks.popleft()
                    if not chunk:
                        continue
                    seq += 1
                    try:
                        scan_base_chunk(chunk, seq)
                    except Exception as err:
                        if _is_statement_timeout_like_error(err) and len(chunk) > 1:
                            half = max(1, len(chunk) // 2)
                            left = chunk[:half]
                            right = chunk[half:]
                            if right:
                                pending_chunks.appendleft(right)
                            if left:
                                pending_chunks.appendleft(left)
                            continue
                        raise

                experiment_to_protocol: Dict[int, int] = {}
                if experiment_ids:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        cur.execute(
                            """
                                SELECT id AS experiment_id, protocol_id
                                FROM calibr.ld_api_experiment
                                WHERE id = ANY(%s)
                            """,
                            (list(experiment_ids),),
                        )
                        for row in cur.fetchall() or []:
                            raw_exp = row.get("experiment_id")
                            raw_protocol = row.get("protocol_id")
                            try:
                                exp_id = int(raw_exp) if raw_exp is not None else 0
                                protocol_id = int(raw_protocol) if raw_protocol is not None else 0
                            except Exception:
                                continue
                            if exp_id > 0 and protocol_id > 0:
                                experiment_to_protocol[exp_id] = protocol_id

                protocol_to_label: Dict[int, str] = {}
                protocol_ids = sorted(set(experiment_to_protocol.values()))
                if protocol_ids:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        cur.execute(
                            """
                                SELECT protocol_id, label_text
                                FROM calibr.ld_api_protocol
                                WHERE protocol_id = ANY(%s)
                            """,
                            (protocol_ids,),
                        )
                        for row in cur.fetchall() or []:
                            raw_protocol = row.get("protocol_id")
                            try:
                                protocol_id = int(raw_protocol) if raw_protocol is not None else 0
                            except Exception:
                                protocol_id = 0
                            if protocol_id <= 0:
                                continue
                            protocol_to_label[protocol_id] = (row.get("label_text") or "").strip()

                for calibr_id, entries in entries_by_calibr.items():
                    targets = calibr_id_to_queries.get(calibr_id, [])
                    if not targets:
                        continue
                    for experiment_id, assay, units in entries:
                        protocol_id = experiment_to_protocol.get(experiment_id)
                        if not protocol_id:
                            continue
                        protocol = (protocol_to_label.get(protocol_id) or "").strip()
                        if not protocol:
                            continue
                        for q in targets:
                            pair_sets[q].add((protocol, assay, units))

            # Sort + emit as JSON-friendly dicts.
            def _sort_key(pair: tuple[str, str, str]) -> tuple[str, str, int, str, str, str, str]:
                p, a, u = pair
                u_low = u.lower()
                u_missing = 1 if not u_low else 0
                return (p.lower(), a.lower(), u_missing, u_low, p, a, u)

            for q in queries:
                pairs = sorted(pair_sets.get(q) or set(), key=_sort_key)
                pairs_by_query[q] = [{"protocol": p, "assay": a, "units": u} for (p, a, u) in pairs]

        return calibr_ids_by_query, pairs_by_query
    finally:
        if close_conn:
            try:
                conn.close()
            except Exception:
                pass


def fetch_protocol_assay_pairs_db(
    *,
    timeout: float = 30.0,
    statement_timeout: Optional[float] = None,
    db_connection: object | None = None,
) -> List[Dict[str, str]]:
    _ensure_acas_login_gate()

    psycopg2, RealDictCursor = _require_psycopg2()

    effective_statement_timeout = _normalize_statement_timeout_seconds(
        statement_timeout,
        default_seconds=DEFAULT_LIST_STATEMENT_TIMEOUT_SECONDS,
    )
    conn_params = _load_db_connection_params(
        connect_timeout=timeout,
        statement_timeout=effective_statement_timeout,
    )

    conn = db_connection or psycopg2.connect(**conn_params)
    try:
        with conn:
            _apply_db_session_settings(
                conn,
                statement_timeout_seconds=effective_statement_timeout,
            )
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT DISTINCT
                      ap.label_text AS protocol,
                      aagr.ls_kind AS assay,
                      NULLIF(TRIM(aagr.unit_kind), '') AS units
                    FROM calibr.ld_api_analysis_group_results aagr
                    JOIN calibr.ld_api_experiment ae ON ae.id = aagr.experiment_id
                    JOIN calibr.ld_api_protocol ap ON ap.protocol_id = ae.protocol_id
                    WHERE aagr.public_data
                      AND aagr.tested_lot <> 'NA'
                      AND aagr.ls_kind <> 'report file'
                      AND ap.label_text IS NOT NULL
                      AND ap.label_text <> ''
                      AND aagr.ls_kind IS NOT NULL
                      AND aagr.ls_kind <> ''
                    ORDER BY ap.label_text, aagr.ls_kind, units
                    """
                )
                rows = cur.fetchall()
    finally:
        if db_connection is None:
            conn.close()

    pairs: List[Dict[str, str]] = []
    for row in rows:
        protocol = (row.get("protocol") or "").strip()
        assay = (row.get("assay") or "").strip()
        units = (row.get("units") or "").strip()
        if protocol and assay:
            pairs.append({"protocol": protocol, "assay": assay, "units": units})

    return pairs


def _quote_semicolon_delimited_field(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def _format_elapsed(seconds: float) -> str:
    total_seconds = max(0, int(seconds))
    minutes, secs = divmod(total_seconds, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h{minutes:02d}m{secs:02d}s"
    return f"{minutes}m{secs:02d}s"


def _start_status_heartbeat(
    label: str,
    *,
    interval_seconds: float = 15.0,
) -> Callable[[], None]:
    stop_event = threading.Event()
    started_at = time.monotonic()

    def run() -> None:
        while not stop_event.wait(interval_seconds):
            elapsed = _format_elapsed(time.monotonic() - started_at)
            sys.stderr.write(f"{label} (elapsed {elapsed})\n")
            sys.stderr.flush()

    thread = threading.Thread(target=run, daemon=True)
    thread.start()

    def stop() -> None:
        stop_event.set()
        thread.join(timeout=1.0)

    return stop


@dataclass
class ParsedArgs:
    identifier: Optional[str] = None
    protocol: Optional[str] = None
    assay: Optional[str] = None
    list_protocols_assays: bool = False
    refresh_protocols_assays: bool = False
    user: Optional[str] = None
    password: Optional[str] = None
    connect_timeout: float = 30.0
    statement_timeout: Optional[float] = None
    compact_json: bool = False
    help: bool = False


def _help_text(script: str) -> str:
    script = script or "get_acas_data.py"
    return (
        f"Welcome to {os.path.basename(script)}\n"
        "\n"
        "This tool requires ACAS authentication (via login.cgi) and then uses a\n"
        "hard-coded read-only Postgres account to query assay data.\n"
        "\n"
        "Commands (non-interactive):\n"
        f"  python {script} <structure_id_or_calibr_id> [--protocol \"...\"] [--assay \"...\"] [--user USER] [--password PASS] [--compact-json]\n"
        f"  python {script} --list_protocols_assays [--refresh_protocols_assays] [--user USER] [--password PASS]\n"
        "\n"
        "Interactive session:\n"
        f"  python {script}\n"
        f"  python {script} --user USER [--password PASS]\n"
        "  Then type commands without the prefix, e.g.:\n"
        "    mCMP980 --protocol \"WuXi plasma stability\" --assay \"CD-1 Mouse Plasma % remaining @ 1 hr\"\n"
        "    --list_protocols_assays\n"
        "    help\n"
        "    exit\n"
        "\n"
        "Notes:\n"
        "  - Exact match is used for --protocol and --assay.\n"
        "  - You must be on the Calibr VPN / internal network to reach login.cgi.\n"
        "  - First --list_protocols_assays run can take minutes; later runs use\n"
        "    ./protocols_assays_cache.txt (in your current working directory).\n"
        "  - protocols_assays_cache.txt output format:\n"
        "      \"protocol\";\"assay\";\"units\"  (when units are present)\n"
        "      \"protocol\";\"assay\"          (when units are blank/missing)\n"
        "  - Optional flags also supported:\n"
        "      --connect-timeout SECONDS\n"
        "      --statement-timeout SECONDS   (0/negative disables)\n"
        "      --compact-json / --pretty-json\n"
        f"    Defaults: --connect-timeout {DEFAULT_CONNECT_TIMEOUT_SECONDS:g}s, "
        f"--statement-timeout {DEFAULT_FETCH_STATEMENT_TIMEOUT_SECONDS:g}s (fetch), "
        f"{DEFAULT_LIST_STATEMENT_TIMEOUT_SECONDS:g}s (list).\n"
        "  - For safety, omit --password to be prompted securely (recommended).\n"
    )


def _print_welcome(*, authenticated_user: str) -> None:
    sys.stdout.write("\n")
    sys.stdout.write(f"Authenticated as: {authenticated_user}\n\n")
    sys.stdout.write(_help_text(sys.argv[0] or "get_acas_data.py"))
    sys.stdout.write("\n")
    sys.stdout.flush()


def _parse_argv(
    argv: List[str],
    *,
    default_connect_timeout: float = DEFAULT_CONNECT_TIMEOUT_SECONDS,
    default_statement_timeout: Optional[float] = None,
    default_compact_json: bool = False,
) -> ParsedArgs:
    class _RaisingArgumentParser(argparse.ArgumentParser):
        def error(self, message: str) -> None:  # type: ignore[override]
            raise RuntimeError(f"Error: {message}") from None

    parser = _RaisingArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("identifier", nargs="?", help="structure_id or calibr_id")
    parser.add_argument("--protocol", dest="protocol")
    parser.add_argument("--assay", dest="assay")
    parser.add_argument(
        "--list_protocols_assays",
        action="store_true",
        dest="list_protocols_assays",
    )
    parser.add_argument(
        "--refresh_protocols_assays",
        action="store_true",
        dest="refresh_protocols_assays",
    )
    parser.add_argument("--user", dest="user")
    parser.add_argument("--password", dest="password")
    parser.add_argument(
        "--connect-timeout",
        type=float,
        default=default_connect_timeout,
        dest="connect_timeout",
        help="DB connection timeout in seconds (default: 30).",
    )
    parser.add_argument(
        "--statement-timeout",
        type=float,
        default=default_statement_timeout,
        dest="statement_timeout",
        help="DB statement timeout in seconds (0/negative disables).",
    )
    output_group = parser.add_mutually_exclusive_group()
    output_group.add_argument(
        "--compact-json",
        action="store_true",
        dest="compact_json",
        help="Output compact JSON (no indentation).",
    )
    output_group.add_argument(
        "--pretty-json",
        action="store_false",
        dest="compact_json",
        help="Output pretty JSON (indentation).",
    )
    parser.set_defaults(compact_json=default_compact_json)
    parser.add_argument("-h", "--help", action="store_true", dest="help")

    ns = parser.parse_args(argv)
    if ns.refresh_protocols_assays:
        ns.list_protocols_assays = True

    connect_timeout = float(ns.connect_timeout)
    if connect_timeout <= 0:
        raise RuntimeError("Error: --connect-timeout must be > 0.") from None

    statement_timeout: Optional[float]
    if ns.statement_timeout is None:
        statement_timeout = None
    else:
        statement_timeout = float(ns.statement_timeout)
        if statement_timeout <= 0:
            statement_timeout = 0.0

    return ParsedArgs(
        identifier=ns.identifier,
        protocol=ns.protocol,
        assay=ns.assay,
        list_protocols_assays=bool(ns.list_protocols_assays),
        refresh_protocols_assays=bool(ns.refresh_protocols_assays),
        user=ns.user,
        password=ns.password,
        connect_timeout=connect_timeout,
        statement_timeout=statement_timeout,
        compact_json=bool(ns.compact_json),
        help=bool(ns.help),
    )


def _strip_python_prefix(argv: List[str]) -> List[str]:
    out = list(argv)
    if out and out[0].lower() in ("python", "python3", "py"):
        out = out[1:]
    if out:
        base = os.path.basename(out[0])
        if base == os.path.basename(__file__):
            out = out[1:]
    return out


def _built_in_acas_credentials() -> Optional[Tuple[str, str]]:
    env_user = (
        os.environ.get("MOLDES_ACAS_USERNAME")
        or os.environ.get("MOLDES_DEFAULT_USERNAME")
        or os.environ.get("DEFAULT_USERNAME")
        or ""
    ).strip()
    env_password = (
        os.environ.get("MOLDES_ACAS_PASSWORD")
        or os.environ.get("MOLDES_DEFAULT_PASSWORD")
        or os.environ.get("DEFAULT_PASSWORD")
        or ""
    )
    if env_user and env_password:
        return env_user, env_password

    user = (DEFAULT_USERNAME or "").strip()
    password = DEFAULT_PASSWORD or ""
    if user and password:
        return user, password
    return None


def _get_acas_credentials(
    *,
    parsed: ParsedArgs,
    allow_prompt: bool,
) -> Tuple[str, str, bool]:
    if parsed.password is not None and not parsed.user:
        raise RuntimeError("Error: --password requires --user.")

    built_in = _built_in_acas_credentials()
    if parsed.user is None and parsed.password is None and built_in is not None:
        return built_in[0], built_in[1], False

    username = (parsed.user or "").strip()
    if not username:
        if not allow_prompt:
            raise RuntimeError(
                "ACAS credentials required. Provide --user (and optionally --password), "
                "or configure DEFAULT_USERNAME/DEFAULT_PASSWORD in the script."
            )
        while not username:
            username = input("ACAS username: ").strip()

    if parsed.password is not None:
        return username, parsed.password, True

    if not allow_prompt:
        raise RuntimeError(
            "ACAS password required. Omit --password to be prompted securely, "
            "or configure DEFAULT_PASSWORD in the script."
        )

    password = getpass(f"ACAS password for {username}: ")
    while not password:
        password = getpass(f"ACAS password for {username}: ")
    return username, password, False


def _print_protocols_assays(
    *,
    refresh: bool,
    connect_timeout: float = DEFAULT_CONNECT_TIMEOUT_SECONDS,
    statement_timeout: Optional[float] = None,
    db_connection: object | None = None,
) -> int:
    cache_dir = os.getcwd()
    cache_path = os.path.join(cache_dir, "protocols_assays_cache.txt")

    if not refresh and os.path.isfile(cache_path):
        sys.stderr.write(
            "Using cached protocol/assay list from "
            f"{cache_path} (use --refresh_protocols_assays to rebuild)\n"
        )
        sys.stderr.flush()
        try:
            with open(cache_path, "r", encoding="utf-8") as handle:
                lines = handle.readlines()
        except BrokenPipeError:
            return 0
        except OSError as err:
            sys.stderr.write(f"Warning: failed to read cache file: {err}\n")
            sys.stderr.flush()
        else:
            cached_pairs = len(lines)
            cached_protocols = set()
            cached_assays = set()
            cached_units = set()
            try:
                for row in csv.reader(
                    lines,
                    delimiter=";",
                    quotechar='"',
                    doublequote=True,
                ):
                    if len(row) >= 2:
                        cached_protocols.add(row[0])
                        cached_assays.add(row[1])
                        if len(row) >= 3:
                            u = (row[2] or "").strip()
                            if u:
                                cached_units.add(u)
            except Exception:
                pass

            try:
                for line in lines:
                    sys.stdout.write(line)
            except BrokenPipeError:
                return 0

            sys.stderr.write(
                f"Cached list contains {cached_pairs} protocol/assay(/units) entries "
                f"({len(cached_protocols)} protocols, {len(cached_assays)} unique assays, {len(cached_units)} unique units).\n"
            )
            sys.stderr.flush()
            return 0

    sys.stderr.write(
        "Fetching protocol/assay list from DB (first run can take several minutes)...\n"
    )
    sys.stderr.flush()

    stop_heartbeat = _start_status_heartbeat(
        "Still fetching protocol/assay list from DB",
        interval_seconds=15.0,
    )
    started_at = time.monotonic()
    try:
        pairs = fetch_protocol_assay_pairs_db(
            timeout=connect_timeout,
            statement_timeout=statement_timeout,
            db_connection=db_connection,
        )
    finally:
        stop_heartbeat()

    elapsed = _format_elapsed(time.monotonic() - started_at)
    unique_protocols = {pair["protocol"] for pair in pairs}
    unique_assays = {pair["assay"] for pair in pairs}
    unique_units = {(pair.get("units") or "").strip() for pair in pairs if (pair.get("units") or "").strip()}
    sys.stderr.write(
        f"Fetched {len(pairs)} protocol/assay(/units) entries "
        f"({len(unique_protocols)} protocols, {len(unique_assays)} unique assays, {len(unique_units)} unique units) "
        f"in {elapsed}.\n"
    )
    sys.stderr.flush()

    cache_written = False
    tmp_path: Optional[str] = None
    try:
        fd, tmp_path = tempfile.mkstemp(
            dir=cache_dir,
            prefix="protocols_assays_cache.",
            suffix=".tmp",
            text=True,
        )
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            for pair in pairs:
                protocol = pair.get("protocol") or ""
                assay = pair.get("assay") or ""
                units = (pair.get("units") or "").strip()
                if units:
                    handle.write(
                        f"{_quote_semicolon_delimited_field(protocol)};"
                        f"{_quote_semicolon_delimited_field(assay)};"
                        f"{_quote_semicolon_delimited_field(units)}\n"
                    )
                else:
                    handle.write(
                        f"{_quote_semicolon_delimited_field(protocol)};"
                        f"{_quote_semicolon_delimited_field(assay)}\n"
                    )
        os.replace(tmp_path, cache_path)
        cache_written = True
    except Exception as err:
        cache_written = False
        if tmp_path and os.path.isfile(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        sys.stderr.write(f"Warning: failed to write cache file: {err}\n")
        sys.stderr.flush()

    try:
        if cache_written and os.path.isfile(cache_path):
            sys.stderr.write(f"Wrote cache file: {cache_path}\n")
            sys.stderr.flush()
        for pair in pairs:
            protocol = pair.get("protocol") or ""
            assay = pair.get("assay") or ""
            units = (pair.get("units") or "").strip()
            if units:
                sys.stdout.write(
                    f"{_quote_semicolon_delimited_field(protocol)};"
                    f"{_quote_semicolon_delimited_field(assay)};"
                    f"{_quote_semicolon_delimited_field(units)}\n"
                )
            else:
                sys.stdout.write(
                    f"{_quote_semicolon_delimited_field(protocol)};"
                    f"{_quote_semicolon_delimited_field(assay)}\n"
                )
    except BrokenPipeError:
        return 0

    return 0

def _dump_json_iter(values: Iterable[object], *, compact_json: bool) -> None:
    """
    Stream a JSON array to stdout without building the full list in memory.
    Produces valid JSON for both compact and pretty modes.
    """
    if compact_json:
        sys.stdout.write("[")
        first = True
        for value in values:
            if not first:
                sys.stdout.write(",")
            first = False
            json.dump(value, sys.stdout, ensure_ascii=False, separators=(",", ":"))
        sys.stdout.write("]\n")
        return

    # Pretty mode (indent the array items).
    sys.stdout.write("[")
    first = True
    for value in values:
        if first:
            sys.stdout.write("\n")
            first = False
        else:
            sys.stdout.write(",\n")
        rendered = json.dumps(value, ensure_ascii=False, indent=2)
        sys.stdout.write("  " + rendered.replace("\n", "\n  "))
    if not first:
        sys.stdout.write("\n")
    sys.stdout.write("]\n")


def _run_parsed_command(
    parsed: ParsedArgs,
    *,
    interactive: bool,
    db_connection: object | None = None,
) -> int:
    if parsed.help:
        sys.stdout.write(_help_text(sys.argv[0] or "get_acas_data.py"))
        return 0

    if interactive and (parsed.user or parsed.password):
        raise RuntimeError(
            "Already authenticated. Remove --user/--password or restart the session to login as a different user."
        )

    if parsed.list_protocols_assays:
        if parsed.identifier is not None:
            raise RuntimeError("Error: --list_protocols_assays does not take an ID argument.")
        return _print_protocols_assays(
            refresh=parsed.refresh_protocols_assays,
            connect_timeout=parsed.connect_timeout,
            statement_timeout=parsed.statement_timeout,
            db_connection=db_connection,
        )

    if parsed.identifier is None:
        raise RuntimeError("Error: missing structure_id/calibr_id. Use --help for examples.")

    rows_iter = iter_acas_rows_db(
        parsed.identifier,
        protocol=parsed.protocol,
        assay=parsed.assay,
        timeout=parsed.connect_timeout,
        statement_timeout=parsed.statement_timeout,
        db_connection=db_connection,
    )
    _dump_json_iter(rows_iter, compact_json=parsed.compact_json)
    return 0


def _run_interactive_session(
    *,
    authenticated_user: str,
    connect_timeout: float,
    statement_timeout: Optional[float],
    compact_json: bool,
) -> int:
    _print_welcome(authenticated_user=authenticated_user)

    db_connection: object | None = None
    try:
        db_connection = _connect_db(connect_timeout=connect_timeout)
    except Exception as err:
        sys.stderr.write(f"Warning: initial DB connection failed: {err}\n")
        sys.stderr.flush()
        db_connection = None

    try:
        while True:
            try:
                line = input("acas> ")
            except EOFError:
                sys.stdout.write("\n")
                return 0
            except KeyboardInterrupt:
                sys.stdout.write("\n")
                continue

            line = line.strip()
            if not line:
                continue

            low = line.lower()
            if low in ("exit", "quit", "q"):
                return 0
            if low in ("help", "h", "?"):
                _print_welcome(authenticated_user=authenticated_user)
                continue

            try:
                cmd_argv = shlex.split(line)
            except ValueError as exc:
                sys.stderr.write(f"Error parsing command: {exc}\n")
                continue
            cmd_argv = _strip_python_prefix(cmd_argv)

            try:
                parsed = _parse_argv(
                    cmd_argv,
                    default_connect_timeout=connect_timeout,
                    default_statement_timeout=statement_timeout,
                    default_compact_json=compact_json,
                )
            except Exception as err:
                sys.stderr.write(_format_error_message(err) + "\n")
                continue

            if (
                db_connection is None
                or getattr(db_connection, "closed", 0)  # type: ignore[attr-defined]
            ) and not parsed.help:
                try:
                    db_connection = _connect_db(connect_timeout=parsed.connect_timeout)
                except Exception as err:
                    sys.stderr.write(_format_error_message(err) + "\n")
                    continue

            try:
                _run_parsed_command(parsed, interactive=True, db_connection=db_connection)
            except Exception as err:
                sys.stderr.write(_format_error_message(err) + "\n")
                continue
    finally:
        if db_connection is not None:
            try:
                db_connection.close()  # type: ignore[attr-defined]
            except Exception:
                pass


def main(argv: Optional[List[str]] = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    # Prevent UnicodeEncodeError in Windows charmap consoles (and when stdout is redirected).
    _configure_safe_stdio()

    try:
        parsed = _parse_argv(argv)
        if parsed.help:
            sys.stdout.write(_help_text(sys.argv[0] or "get_acas_data.py"))
            return 0

        _validate_static_config()

        interactive = False
        if not argv:
            interactive = True
        elif parsed.identifier is None and not parsed.list_protocols_assays:
            if parsed.protocol is not None or parsed.assay is not None:
                raise RuntimeError(
                    "Error: missing structure_id/calibr_id. "
                    "Provide an ID before using --protocol/--assay."
                )
            interactive = True

        allow_prompt = sys.stdin.isatty()
        username, password, used_cli_password = _get_acas_credentials(
            parsed=parsed,
            allow_prompt=allow_prompt,
        )

        if used_cli_password:
            sys.stderr.write(
                "Warning: --password on the command line can be visible in shell history and process lists. "
                "Prefer omitting --password to be prompted securely.\n"
            )
            sys.stderr.flush()

        _verify_acas_login(username, password, timeout=10.0)
        password = ""

        if interactive:
            return _run_interactive_session(
                authenticated_user=username,
                connect_timeout=parsed.connect_timeout,
                statement_timeout=parsed.statement_timeout,
                compact_json=parsed.compact_json,
            )

        return _run_parsed_command(parsed, interactive=False)
    except BrokenPipeError:
        return 0
    except Exception as err:
        sys.stderr.write(_format_error_message(err) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
