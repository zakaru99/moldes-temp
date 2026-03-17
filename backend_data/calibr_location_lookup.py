# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
calibr_location_lookup.py
=========================

Small helper for querying Calibr's `calibr_location.cgi` and extracting inventory
rows (vial locations) for Molecular Designer.

Key points
----------
- Access requires an authenticated Calibr wiki session (login.cgi). This module
  logs in using a provided username/password (stored server-side in Moldes API
  sessions).
- Queries are performed by *structure_id* (but the CGI accepts calibr_id too).
- Results are parsed from the returned HTML table. Only a few fields are
  required by the UI (calibr_id, structure_id, barcode, current weight, volume).

This module is intentionally self-contained and does not depend on the rest of
the Molecular Designer codebase (except `requests`).
"""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import requests


DEFAULT_CALIBR_LOCATION_URL = "http://informatics.calibr.local/cgi-bin/calibr_location.cgi"

# Login gate used across Calibr CGIs (same as moldes_authorization.py defaults).
DEFAULT_LOGIN_URL = "http://informatics.calibr.local/cgi-bin/login.cgi"


def _is_login_url(url: str) -> bool:
    try:
        return "login.cgi" in (urlparse(url).path or "").lower()
    except Exception:
        return False


class CalibrLocationError(RuntimeError):
    pass


class CalibrLocationAuthError(CalibrLocationError):
    pass


class CalibrLocationNetworkError(CalibrLocationError):
    pass


def _safe_float(v: Any) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        x = float(v)
        return x if (x == x) else None
    s = str(v or "").strip()
    if not s:
        return None
    # The CGI often returns plain floats. Be strict but tolerant.
    try:
        x = float(s)
        return x if (x == x) else None
    except Exception:
        return None


def _norm_header(s: str) -> str:
    """
    Normalize a header cell into a stable key.
    - lower
    - µ/μ -> u
    - non-alnum -> _
    """
    t = (s or "").strip().lower()
    t = t.replace("μ", "u").replace("µ", "u")
    t = re.sub(r"[^a-z0-9]+", "_", t)
    t = re.sub(r"_+", "_", t).strip("_")
    return t


def _match_known_header(norm: str) -> str:
    """
    Map normalized header tokens from the CGI into stable API keys.
    """
    n = norm or ""
    if n in ("calibr_id", "calibrid"):
        return "calibr_id"
    if n in ("structure_id", "structureid"):
        return "structure_id"
    if n == "barcode":
        return "barcode"
    if "current" in n and "weight" in n:
        return "current_weight_mg"
    if n.startswith("volume") and ("ul" in n or n == "volume"):
        return "volume_ul"
    # Keep other columns as-is (normalized) for forward compatibility.
    return n


class _HtmlTableParser(HTMLParser):
    """
    Generic HTML table parser that extracts all tables with headers.
    """

    def __init__(self) -> None:
        super().__init__()
        self.tables: List[Dict[str, Any]] = []  # {headers:[...], rows:[[...], ...]}

        self._in_table = False
        self._in_tr = False
        self._cell_kind: Optional[str] = None  # "th" or "td"

        self._cur_table: Optional[Dict[str, Any]] = None
        self._cur_row: List[str] = []
        self._cur_row_is_header = False
        self._cur_cell_parts: List[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        if t == "table":
            self._in_table = True
            self._cur_table = {"headers": [], "rows": []}
            return
        if not self._in_table:
            return
        if t == "tr":
            self._in_tr = True
            self._cur_row = []
            self._cur_row_is_header = False
            return
        if not self._in_tr:
            return
        if t in ("th", "td"):
            self._cell_kind = t
            self._cur_cell_parts = []
            if t == "th":
                self._cur_row_is_header = True

    def handle_data(self, data: str) -> None:
        if not self._in_table:
            return
        if self._cell_kind in ("th", "td"):
            self._cur_cell_parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "table" and self._in_table:
            if self._cur_table is not None:
                # Only keep tables that have a header row and at least one data row.
                try:
                    if self._cur_table.get("headers"):
                        self.tables.append(self._cur_table)
                except Exception:
                    pass
            self._cur_table = None
            self._in_table = False
            self._in_tr = False
            self._cell_kind = None
            self._cur_row = []
            self._cur_cell_parts = []
            return

        if not self._in_table:
            return

        if t in ("th", "td") and self._cell_kind == t:
            text = "".join(self._cur_cell_parts).replace("\xa0", " ").strip()
            self._cur_row.append(text)
            self._cell_kind = None
            self._cur_cell_parts = []
            return

        if t == "tr" and self._in_tr:
            self._in_tr = False
            if not self._cur_row:
                return
            if not self._cur_table:
                return
            if self._cur_row_is_header and not self._cur_table.get("headers"):
                self._cur_table["headers"] = self._cur_row[:]
            elif not self._cur_row_is_header:
                self._cur_table["rows"].append(self._cur_row[:])
            self._cur_row = []
            self._cur_row_is_header = False


def _extract_result_rows(html: str) -> List[Dict[str, Any]]:
    """
    Parse the returned HTML and extract rows from the result table.
    """
    p = _HtmlTableParser()
    p.feed(html or "")

    # Pick the first table that looks like the location result.
    chosen = None
    for t in p.tables:
        headers = t.get("headers") or []
        norm = [_match_known_header(_norm_header(h)) for h in headers]
        if "calibr_id" in norm and "structure_id" in norm and "barcode" in norm:
            chosen = (headers, norm, (t.get("rows") or []))
            break
    if chosen is None:
        return []
    _headers_raw, headers_norm, rows = chosen

    out: List[Dict[str, Any]] = []
    for r in rows:
        if not isinstance(r, list):
            continue
        row_cells = r[: len(headers_norm)]
        if len(row_cells) < len(headers_norm):
            row_cells = row_cells + [""] * (len(headers_norm) - len(row_cells))

        rec: Dict[str, Any] = {}
        for k, v in zip(headers_norm, row_cells):
            key = str(k or "").strip()
            if not key:
                continue
            if key in ("current_weight_mg", "volume_ul"):
                rec[key] = _safe_float(v)
            else:
                rec[key] = ("" if v is None else str(v).strip())
        # Keep only rows with at least calibr_id + structure_id present.
        if not str(rec.get("structure_id") or "").strip():
            continue
        if not str(rec.get("calibr_id") or "").strip():
            # Some pages can include separators/notes; ignore them.
            continue
        out.append(rec)
    return out


class _FormSpecParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.textarea_name: str = ""
        self.vial_select_name: str = ""
        self.vial_available_value: str = ""
        self.submit_name: str = ""
        self.submit_value: str = ""
        self.hidden: List[Tuple[str, str]] = []

        self._in_option = False
        self._cur_select_name = ""
        self._cur_option_value = ""
        self._cur_option_text_parts: List[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        a = {str(k).lower(): ("" if v is None else str(v)) for (k, v) in (attrs or [])}

        if t == "textarea":
            # Prefer the first textarea with a name attribute.
            if not self.textarea_name and a.get("name"):
                self.textarea_name = a.get("name", "").strip()
            return

        if t == "select":
            self._cur_select_name = (a.get("name") or "").strip()
            return

        if t == "option" and self._cur_select_name:
            self._in_option = True
            self._cur_option_value = (a.get("value") or "").strip()
            self._cur_option_text_parts = []
            return

        if t == "input":
            itype = (a.get("type") or "").strip().lower()
            name = (a.get("name") or "").strip()
            val = (a.get("value") or "").strip()
            if itype == "hidden" and name:
                self.hidden.append((name, val))
            if itype in ("submit", "image") and (val.lower() == "submit" or val.lower() == "search" or val.lower() == "go"):
                # Prefer a named submit element if present.
                if name and not self.submit_name:
                    self.submit_name = name
                    self.submit_value = val or "Submit"
            return

        if t == "button":
            name = (a.get("name") or "").strip()
            val = (a.get("value") or "").strip()
            if name and not self.submit_name:
                self.submit_name = name
                self.submit_value = val or "Submit"

    def handle_data(self, data: str) -> None:
        if self._in_option:
            self._cur_option_text_parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "option" and self._in_option:
            self._in_option = False
            text = "".join(self._cur_option_text_parts).replace("\xa0", " ").strip().lower()
            if "available only" in text and self._cur_select_name and not self.vial_select_name:
                self.vial_select_name = self._cur_select_name
                # Prefer explicit value; if missing, the browser sends the label text.
                self.vial_available_value = self._cur_option_value or "available only"
            self._cur_option_text_parts = []
            self._cur_option_value = ""
            return
        if t == "select":
            self._cur_select_name = ""


@dataclass
class _AuthCtx:
    session: requests.Session
    last_seen: float
    lock: threading.Lock
    form_spec: Optional[Dict[str, Any]] = None


_CTX_LOCK = threading.Lock()
_CTX: Dict[str, _AuthCtx] = {}
_CTX_IDLE_TTL_S = float(8 * 60 * 60)


def _ctx_get(session_key: str) -> Optional[_AuthCtx]:
    if not session_key:
        return None
    now = time.time()
    with _CTX_LOCK:
        ctx = _CTX.get(session_key)
        if not ctx:
            return None
        if (now - float(ctx.last_seen or 0.0)) > _CTX_IDLE_TTL_S:
            _CTX.pop(session_key, None)
            return None
        ctx.last_seen = now
        return ctx


def _ctx_put(session_key: str, ctx: _AuthCtx) -> None:
    if not session_key or ctx is None:
        return
    now = time.time()
    with _CTX_LOCK:
        # simple sweep
        for k in list(_CTX.keys()):
            try:
                if (now - float(_CTX[k].last_seen or 0.0)) > _CTX_IDLE_TTL_S:
                    _CTX.pop(k, None)
            except Exception:
                _CTX.pop(k, None)
        _CTX[session_key] = ctx


def _login(session: requests.Session, *, base_url: str, username: str, password: str, timeout: Tuple[float, float]) -> None:
    if not username or not password:
        raise CalibrLocationAuthError("Missing username or password.")
    try:
        r0 = session.get(base_url, timeout=timeout, allow_redirects=True)
    except requests.RequestException as err:
        raise CalibrLocationNetworkError(f"Could not reach calibr_location.cgi for login: {err}") from err

    # If already authenticated, no-op.
    if not _is_login_url(r0.url):
        return

    login_url = r0.url or DEFAULT_LOGIN_URL
    try:
        resp = session.post(
            login_url,
            data={"Login": username, "Password": password, ".submit": "Submit"},
            timeout=timeout,
            allow_redirects=True,
        )
    except requests.RequestException as err:
        raise CalibrLocationNetworkError(f"Login request failed: {err}") from err

    if resp.status_code != 200:
        raise CalibrLocationAuthError(f"Login returned HTTP {resp.status_code}.")
    if _is_login_url(resp.url):
        raise CalibrLocationAuthError("Authentication failed (still on login page).")


def _get_form_spec(session: requests.Session, *, base_url: str, timeout: Tuple[float, float]) -> Dict[str, Any]:
    try:
        resp = session.get(base_url, timeout=timeout, allow_redirects=True)
    except requests.RequestException as err:
        raise CalibrLocationNetworkError(f"Could not load calibr_location.cgi: {err}") from err
    if resp.status_code != 200:
        raise CalibrLocationNetworkError(f"calibr_location.cgi returned HTTP {resp.status_code}.")
    if _is_login_url(resp.url):
        raise CalibrLocationAuthError("Not authenticated for calibr_location.cgi.")

    parser = _FormSpecParser()
    parser.feed(resp.text or "")

    # Defensive fallbacks (in case parsing fails on unexpected HTML).
    textarea_name = parser.textarea_name or "search"
    vial_select_name = parser.vial_select_name or "vial_preference"
    vial_value = parser.vial_available_value or "available only"

    # Some CGIs require a submit field; if we couldn't detect it, try common names.
    submit_name = parser.submit_name or ".submit"
    submit_value = parser.submit_value or "Submit"

    return {
        "textarea_name": textarea_name,
        "vial_select_name": vial_select_name,
        "vial_available_value": vial_value,
        "submit_name": submit_name,
        "submit_value": submit_value,
        "hidden": list(parser.hidden or []),
    }


def fetch_locations_by_structure_ids(
    structure_ids: List[str],
    *,
    username: str,
    password: str,
    session_key: str = "",
    base_url: str = DEFAULT_CALIBR_LOCATION_URL,
    timeout_s: float = 60.0,
    connect_timeout_s: float = 5.0,
) -> Dict[str, List[Dict[str, Any]]]:
    """
    Fetch calibr_location.cgi rows for a list of structure_ids.

    Returns:
      { "<structure_id>": [ {calibr_id, structure_id, barcode, current_weight_mg, volume_ul, ...}, ... ], ... }
    """
    # Normalize inputs early and preserve order in the output map.
    ordered: List[str] = []
    seen = set()
    for raw in (structure_ids or []):
        s = str(raw or "").strip()
        if not s:
            continue
        if len(s) > 256:
            continue
        if s in seen:
            continue
        seen.add(s)
        ordered.append(s)

    out: Dict[str, List[Dict[str, Any]]] = {sid: [] for sid in ordered}
    if not ordered:
        return out

    timeout = (float(connect_timeout_s), float(timeout_s))

    ctx = _ctx_get(session_key) if session_key else None
    if ctx is None:
        ctx = _AuthCtx(session=requests.Session(), last_seen=time.time(), lock=threading.Lock(), form_spec=None)
        if session_key:
            _ctx_put(session_key, ctx)

    # requests.Session is not thread-safe; serialize per-auth-context operations.
    with ctx.lock:
        # Ensure authenticated session and parse the form spec (once per ctx).
        _login(ctx.session, base_url=base_url, username=username, password=password, timeout=timeout)
        if not ctx.form_spec:
            ctx.form_spec = _get_form_spec(ctx.session, base_url=base_url, timeout=timeout)
        spec = ctx.form_spec or {}
    textarea_name = str(spec.get("textarea_name") or "search")
    vial_select_name = str(spec.get("vial_select_name") or "vial_preference")
    vial_value = str(spec.get("vial_available_value") or "available only")
    submit_name = str(spec.get("submit_name") or ".submit")
    submit_value = str(spec.get("submit_value") or "Submit")
    hidden = list(spec.get("hidden") or [])

    # Build POST payload. IDs are newline-separated, same as the web form.
    payload: List[Tuple[str, str]] = []
    try:
        for k, v in hidden:
            if k:
                payload.append((str(k), str(v or "")))
    except Exception:
        pass
    payload.append((textarea_name, "\n".join(ordered)))
    payload.append((vial_select_name, vial_value))
    payload.append((submit_name, submit_value))

    with ctx.lock:
        try:
            resp = ctx.session.post(base_url, data=payload, timeout=timeout, allow_redirects=True)
        except requests.RequestException as err:
            raise CalibrLocationNetworkError(f"calibr_location.cgi request failed: {err}") from err

    if resp.status_code != 200:
        raise CalibrLocationNetworkError(f"calibr_location.cgi returned HTTP {resp.status_code}.")
    if _is_login_url(resp.url):
        # Session cookie expired or was rejected.
        raise CalibrLocationAuthError("Authentication required for calibr_location.cgi.")

    rows = _extract_result_rows(resp.text or "")

    # Split rows by structure_id and preserve original query order.
    for r in rows:
        try:
            sid = str(r.get("structure_id") or "").strip()
        except Exception:
            sid = ""
        if not sid:
            continue
        if sid not in out:
            # The CGI can return related rows not explicitly requested; ignore.
            continue
        out[sid].append(r)
    return out