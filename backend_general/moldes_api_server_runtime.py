# MD_FILE_VERSION: 1.0.009 | CHANGED: 2026-02-25 10-41-22
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

from moldes_api_server_core import *
from md_configuration import (
    resolve_bool as _cfg_bool,
    resolve_int as _cfg_int,
    resolve_string as _cfg_str,
)

_DB_FETCH_MAX_IDS = max(1, _cfg_int("caches", "db_fetch_max_ids", 500, env_names=("DB_FETCH_MAX_IDS",), minimum=1))
_DB_FETCH_ID_MAX_LEN = max(8, _cfg_int("caches", "db_fetch_id_max_len", 128, env_names=("DB_FETCH_ID_MAX_LEN",), minimum=8))
_DB_FETCH_CONNECT_TIMEOUT_S = max(1, _cfg_int("caches", "db_fetch_connect_timeout_s", 30, env_names=("DB_FETCH_CONNECT_TIMEOUT_S",), minimum=1))
_DB_FETCH_STATEMENT_TIMEOUT_S = _cfg_int("caches", "db_fetch_statement_timeout_s", 60, env_names=("DB_FETCH_STATEMENT_TIMEOUT_S",), minimum=0)
_DB_FETCH_ALLOW_CLIENT_TIMEOUTS = _cfg_bool("caches", "db_fetch_allow_client_timeouts", False, env_names=("DB_FETCH_ALLOW_CLIENT_TIMEOUTS",))
_DB_FETCH_ID_SPLIT_RE = re.compile(r"[,;\s]+")


def _resolve_frontend_static_asset(rel_name: str) -> Optional[Path]:
    rel = str(rel_name or "").strip().lstrip("/\\")
    if not rel.startswith("frontend_"):
        return None
    if not rel.endswith((".js", ".css")):
        return None
    for base in _FRONTEND_STATIC_DIRS:
        try:
            root = Path(base).resolve()
            candidate = (root / rel).resolve()
            if str(candidate).startswith(str(root)) and candidate.exists() and candidate.is_file():
                return candidate
        except Exception:
            continue
    return None


def _md_extract_structure_ids(data, *, max_ids: int) -> list[str]:
    raw_ids = data.get("structure_ids", data.get("structureIds", data.get("ids", [])))
    if isinstance(raw_ids, str):
        raw_ids = [raw_ids]
    if not isinstance(raw_ids, list):
        raise ValueError("structure_ids must be an array of strings")

    ids: list[str] = []
    seen: set[str] = set()
    invalid_too_long = 0
    cap = max(1, int(max_ids))
    for raw in raw_ids:
        s = str(raw or "").strip()
        if not s:
            continue
        parts = _DB_FETCH_ID_SPLIT_RE.split(s)
        for part in parts:
            token = str(part or "").strip()
            if not token:
                continue
            if len(token) > int(_DB_FETCH_ID_MAX_LEN):
                invalid_too_long += 1
                continue
            if token in seen:
                continue
            seen.add(token)
            ids.append(token)
            if len(ids) > cap:
                raise OverflowError(f"Too many structure_ids in one request (max {cap}).")

    if invalid_too_long:
        raise ValueError(f"One or more structure_ids exceed max length ({int(_DB_FETCH_ID_MAX_LEN)}).")
    return ids


def _md_fetch_timeouts_from_request(data) -> tuple[float, Optional[float]]:
    ct = float(_DB_FETCH_CONNECT_TIMEOUT_S)
    st = float(_DB_FETCH_STATEMENT_TIMEOUT_S)
    if st < 0:
        st = 0.0

    if not _DB_FETCH_ALLOW_CLIENT_TIMEOUTS:
        return ct, st

    connect_timeout_s = data.get("connect_timeout_s")
    statement_timeout_s = data.get("statement_timeout_s")

    try:
        req_ct = float(connect_timeout_s) if connect_timeout_s is not None else ct
    except Exception:
        req_ct = ct
    if req_ct <= 0:
        req_ct = ct
    ct = min(req_ct, float(_DB_FETCH_CONNECT_TIMEOUT_S))

    try:
        req_st = float(statement_timeout_s) if statement_timeout_s is not None else st
    except Exception:
        req_st = st
    if req_st <= 0:
        req_st = 0.0
    if float(_DB_FETCH_STATEMENT_TIMEOUT_S) > 0:
        st = min(req_st, float(_DB_FETCH_STATEMENT_TIMEOUT_S))
    else:
        st = req_st
    return ct, st


class Handler(BaseHTTPRequestHandler):
    server_version = "MoldesAPI/0.1"

    def address_string(self):
        """Avoid reverse DNS lookup for speed and reliability in logs."""
        try:
            return self.client_address[0]
        except Exception:
            try:
                return super().address_string()
            except Exception:
                return "?"

    def parse_request(self):
        ok = super().parse_request()
        if not ok:
            return ok
        tok = None
        try:
            sess = _auth_get_session(self, touch=False)
        except Exception:
            sess = None
        try:
            tok = set_log_owner(_log_owner_for_session(sess))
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

    def do_GET(self):
        try:
            if self.path == "/auth/status":
                sess = _auth_get_session(self, touch=False)
                extra: dict[str, str] = {}

                if not sess:
                    try:
                        if _auth_cookie_value(self, AUTH_COOKIE_NAME):
                            extra["Set-Cookie"] = _auth_clear_cookie_header_value(self)
                    except Exception:
                        pass
                    # Best-effort autologin when defaults exist (dev convenience).
                    try:
                        sid = _maybe_autologin(self)
                    except Exception:
                        sid = None
                    if sid:
                        extra["Set-Cookie"] = _auth_cookie_header_value(self, sid)
                        # A Set-Cookie issued in this response will only be sent back by the
                        # browser on the *next* request. Populate `sess` directly from the
                        # newly-created server-side session so the UI can proceed without a refresh.
                        try:
                            with _AUTH_LOCK:
                                sess0 = _AUTH_SESSIONS.get(sid)
                            if isinstance(sess0, dict):
                                sess = dict(sess0)
                                sess["sid"] = sid
                        except Exception:
                            pass

                mode = str((sess or {}).get("mode") or "pending")
                db_access = bool((sess or {}).get("db_access")) if sess else False
                user = ""
                if mode == "guest":
                    user = "Guest"
                elif mode == "user":
                    user = str((sess or {}).get("user") or "")

                _write_json(
                    self,
                    200,
                    {
                        "ok": True,
                        "mode": mode,
                        "db_access": db_access,
                        "user": user,
                        "has_session": bool(sess),
                        "idle_timeout_s": int(AUTH_SESSION_IDLE_TIMEOUT_S),
                        "login_url": str(_LOGIN_CGI_URL),
                    },
                    extra_headers=(extra or None),
                )
                return

            if self.path == "/health":
                sess = _auth_get_session(self, touch=False)
                payload = json.dumps(
                    {
                        "ok": True,
                        "auth": {
                            "mode": str((sess or {}).get("mode") or "pending"),
                            "db_access": bool((sess or {}).get("db_access")) if sess else False,
                            "has_session": bool(sess),
                        },
                    }
                ).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return

            # --- well data catalog (Add Molecules Data: Identifiers + Registration Info) ---
            if self.path in ("/well_data/catalog", "/well_data/catalog/"):
                try:
                    cat = _load_well_data_catalog()
                    _write_json(self, 200, {"ok": True, "catalog": cat})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="well_data/catalog")
                return

            # --- assays catalog (protocol/assay pairs from local cache file) ---
            if self.path in ("/assays/refresh/status", "/assays/refresh/status/"):
                try:
                    st = _assays_refresh_state_copy()
                    _write_json(self, 200, {"ok": True, "refresh": st})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="assays/refresh/status")
                return

            if self.path in ("/assays/catalog", "/assays/catalog/"):
                try:
                    cat = _load_assays_catalog()
                    _write_json(self, 200, {"ok": True, "catalog": cat})
                except FileNotFoundError as e:
                    _json_error(self, 404, error=f"{type(e).__name__}: {e}", stage="assays/catalog")
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="assays/catalog")
                return

            # --- Search Compounds filters cache refresh status ---
            if self.path in ("/search_compounds/filters/refresh/status", "/search_compounds/filters/refresh/status/"):
                try:
                    sess = _auth_get_session(self, touch=False)
                    mode = str((sess or {}).get("mode") or "")
                    db_access = bool((sess or {}).get("db_access")) if sess else False
                    if mode != "user" or not db_access:
                        _write_json(
                            self,
                            403,
                            {"ok": False, "error": "Login required", "code": "DB_ACCESS_REQUIRED"},
                            extra_headers={"Cache-Control": "no-store"},
                        )
                        return
                except Exception:
                    pass
                try:
                    st = _search_compounds_filters_refresh_state_copy()
                    _write_json(self, 200, {"ok": True, "refresh": st})
                except Exception as e:
                    _json_error(
                        self,
                        500,
                        error=f"{type(e).__name__}: {e}",
                        stage="search_compounds/filters/refresh/status",
                    )
                return

            # --- Search Compounds filters catalog (cache file) ---
            if self.path in ("/search_compounds/filters/catalog", "/search_compounds/filters/catalog/"):
                try:
                    sess = _auth_get_session(self, touch=False)
                    mode = str((sess or {}).get("mode") or "")
                    db_access = bool((sess or {}).get("db_access")) if sess else False
                    if mode != "user" or not db_access:
                        _write_json(
                            self,
                            403,
                            {"ok": False, "error": "Login required", "code": "DB_ACCESS_REQUIRED"},
                            extra_headers={"Cache-Control": "no-store"},
                        )
                        return
                except Exception:
                    pass
                try:
                    cat = _load_search_compounds_filters_catalog()
                    _write_json(self, 200, {"ok": True, "catalog": cat})
                except FileNotFoundError as e:
                    _json_error(
                        self,
                        404,
                        error=f"{type(e).__name__}: {e}",
                        stage="search_compounds/filters/catalog",
                    )
                except Exception as e:
                    _json_error(
                        self,
                        500,
                        error=f"{type(e).__name__}: {e}",
                        stage="search_compounds/filters/catalog",
                    )
                return
             
            # --- serve UI root (index HTML) ---
            if self.path in ("/", "/index.html", "/frontend_index.html"):
                try:
                    extra_headers = {}
                    if not _HTML_INDEX.exists() or not _HTML_INDEX.is_file():
                        raise FileNotFoundError(str(_HTML_INDEX))
                    data = _HTML_INDEX.read_bytes()
                    self.send_response(200)
                    self._cors()
                    for k, v in (extra_headers or {}).items():
                        self.send_header(k, v)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except Exception:
                    self.send_response(404); self._cors(); self.end_headers()
                return

            # --- serve About fragment (About side pane) ---
            if self.path in ("/about.html", "/about"):
                try:
                    target = _HTML_ABOUT.resolve()
                    if not target.exists() or not target.is_file():
                        raise FileNotFoundError(str(target))
                    _serve_static_file(self, target)
                except Exception:
                    self.send_response(404)
                    self._cors()
                    self.end_headers()
                return
            
            # --- serve app logo ---
            if self.path == "/scripps_logo.png":
                try:
                    target = _LOGO_PNG.resolve()
                    if not target.exists() or not target.is_file():
                        raise FileNotFoundError(str(target))
                    _serve_static_file(self, target)
                except Exception:
                    self.send_response(404); self._cors(); self.end_headers()
                return

            # --- serve split frontend static assets (frontend_*.js/css) ---
            if self.path.startswith("/frontend_"):
                rel = unquote(self.path.lstrip("/")).lstrip("/\\")
                target = _resolve_frontend_static_asset(rel)
                if target is None:
                    self.send_response(404); self._cors(); self.end_headers(); return
                _serve_static_file(self, target)
                return

            # The /library/atlas route returns 404; the UI uses a table-only view
            if self.path.startswith("/library/atlas"):
                self.send_response(404); self._cors(); self.end_headers(); return

            # --- serve Ketcher static files ---
            if self.path in ("/ketcher", "/ketcher/"):
                self.send_response(301); self._cors()
                self.send_header("Location", "/ketcher/index.html")
                self.end_headers()
                return

            if self.path.startswith("/ketcher/"):
                rel = unquote(self.path[len("/ketcher/"):]).lstrip("/\\")
                base = _KETCHER_DIR.resolve()
                target = (base / rel).resolve()
                if not str(target).startswith(str(base)):
                    self.send_response(403); self._cors(); self.end_headers(); return
                _serve_static_file(self, target)
                return

            self.send_response(404)
            self._cors()
            self.end_headers()
        except Exception as e:
            _write_json(self, 500, {"error": str(e)})
            return

    def do_HEAD(self):
        if self.path in ("/health", "/auth/status"):
            self.send_response(200)
            self._cors()
            self.end_headers()
            return
        self.send_response(404)
        self._cors()
        self.end_headers()

    def _cors(self):
        # Security headers (browser deployments).
        try:
            self.send_header("X-Content-Type-Options", "nosniff")
        except Exception:
            pass
        try:
            self.send_header("Referrer-Policy", "no-referrer")
        except Exception:
            pass
        try:
            self.send_header("X-Frame-Options", "SAMEORIGIN")
        except Exception:
            pass
        try:
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        except Exception:
            pass
        try:
            if _auth_is_https(self):
                self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        except Exception:
            pass

        # CORS is disabled by default. Enable only for explicit allowlisted origins.
        try:
            origin = (self.headers.get("Origin") or "").strip()
        except Exception:
            origin = ""
        if origin and origin in _CORS_ALLOW_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "OPTIONS, POST, GET")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        try:
            def _drain_body(max_bytes: int = 262_144) -> None:
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length <= 0:
                    return
                if max_bytes is not None and int(max_bytes) >= 0 and length > int(max_bytes):
                    try:
                        self.close_connection = True
                    except Exception:
                        pass
                    return
                try:
                    # Read and discard to keep the HTTP connection in a clean state.
                    remaining = length
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 65_536))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                except Exception:
                    pass

            # --- authentication ---
            if self.path == "/auth/login":
                # Enforce small request bodies for safety.
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length <= 0 or length > 16_384:
                    _drain_body()
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return

                ip = ""
                try:
                    ip = getattr(self, "client_address", ("", 0))[0] or ""
                except Exception:
                    ip = ""

                wait_s = _auth_rate_limit_check(ip)
                if wait_s is not None and wait_s > 0:
                    _drain_body()
                    _write_json(
                        self,
                        429,
                        {"ok": False, "error": "Too many failed attempts. Try again later.", "code": "RATE_LIMIT", "retry_after_s": round(wait_s, 1)},
                        extra_headers={"Retry-After": str(int(wait_s) + 1)},
                    )
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                user_raw = data.get("username", data.get("user", ""))
                pass_raw = data.get("password", "")
                user_in = "" if user_raw is None else str(user_raw)
                pw_in = "" if pass_raw is None else str(pass_raw)

                if not user_in.strip() or not pw_in:
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 401, {"ok": False, "error": "Invalid username or password", "code": "AUTH_FAILED"}, extra_headers={"Cache-Control": "no-store"})
                    return

                if len(user_in) > int(AUTH_USERNAME_MAX_LEN) or len(pw_in) > int(AUTH_PASSWORD_MAX_LEN):
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 401, {"ok": False, "error": "Invalid username or password", "code": "AUTH_FAILED"}, extra_headers={"Cache-Control": "no-store"})
                    return

                u = _auth_norm_user(user_in)

                try:
                    verify_login_cgi(u, pw_in, login_url=_LOGIN_CGI_URL)
                except LoginCgiAuthError:
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 401, {"ok": False, "error": "Invalid username or password", "code": "AUTH_FAILED"}, extra_headers={"Cache-Control": "no-store"})
                    return
                except LoginCgiNetworkError as e:
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 503, {"ok": False, "error": str(e), "code": "LOGIN_CGI_UNREACHABLE"}, extra_headers={"Cache-Control": "no-store"})
                    return
                except LoginCgiError as e:
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 500, {"ok": False, "error": str(e), "code": "LOGIN_CGI_ERROR"}, extra_headers={"Cache-Control": "no-store"})
                    return
                except Exception as e:
                    _auth_rate_limit_record(ip, ok=False)
                    time.sleep(float(AUTH_FAIL_DELAY_S))
                    _write_json(self, 500, {"ok": False, "error": f"{type(e).__name__}: {e}", "code": "LOGIN_CGI_ERROR"}, extra_headers={"Cache-Control": "no-store"})
                    return

                _auth_rate_limit_record(ip, ok=True)
                sid = _auth_replace_session(self, mode="user", user=u, password=pw_in, db_access=True)
                _write_json(
                    self,
                    200,
                    {"ok": True, "mode": "user", "db_access": True, "user": u, "idle_timeout_s": int(AUTH_SESSION_IDLE_TIMEOUT_S)},
                    extra_headers={"Set-Cookie": _auth_cookie_header_value(self, sid), "Cache-Control": "no-store"},
                )
                return

            if self.path == "/auth/guest":
                _drain_body()
                sid = _auth_replace_session(self, mode="guest", user="", password="", db_access=False)
                _write_json(
                    self,
                    200,
                    {"ok": True, "mode": "guest", "db_access": False, "user": "Guest", "idle_timeout_s": int(AUTH_SESSION_IDLE_TIMEOUT_S)},
                    extra_headers={"Set-Cookie": _auth_cookie_header_value(self, sid), "Cache-Control": "no-store"},
                )
                return

            if self.path == "/auth/logout":
                _drain_body()
                sid = _auth_replace_session(self, mode="guest", user="", password="", db_access=False)
                _write_json(
                    self,
                    200,
                    {"ok": True, "mode": "guest", "db_access": False, "user": "Guest", "idle_timeout_s": int(AUTH_SESSION_IDLE_TIMEOUT_S)},
                    extra_headers={"Set-Cookie": _auth_cookie_header_value(self, sid), "Cache-Control": "no-store"},
                )
                return

            # Require a local session (guest or user) for all other POST endpoints.
            sess = _auth_get_session(self, touch=True)
            if not sess:
                _drain_body()
                extra = None
                try:
                    if _auth_cookie_value(self, AUTH_COOKIE_NAME):
                        extra = {"Set-Cookie": _auth_clear_cookie_header_value(self)}
                except Exception:
                    extra = None
                _write_json(self, 401, {"ok": False, "error": "Session required", "code": "SESSION_REQUIRED"}, extra_headers=extra)
                return
            try:
                self._auth_session = sess
            except Exception:
                pass

            # --- Import Tabs (per-user on-disk tab storage) ---
            if self.path in ("/tabs/init", "/tabs/init/"):
                # No request body expected.
                _drain_body(max_bytes=16_384)
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    tabs_store.ensure_user_folder(_TABS_ROOT, mode=mode, user=user)
                    try:
                        max_tab_id = int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0)
                    except Exception:
                        max_tab_id = 0
                    _write_json(
                        self,
                        200,
                        {
                            "ok": True,
                            "mode": mode,
                            "current_user": tabs_store.user_folder_suffix_for_session(mode=mode, user=user),
                            "can_all_users": (str(mode).strip().lower() != "guest"),
                            "max_tab_id": max_tab_id,
                        },
                        extra_headers={"Cache-Control": "no-store"},
                    )
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/init")
                return

            if self.path in ("/tabs/reserve_ids", "/tabs/reserve_ids/"):
                # Small body: { count: N } -> reserve globally unique tab id(s).
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 16_384:
                    _drain_body(max_bytes=16_384)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                try:
                    count = int((data or {}).get("count") or 1)
                except Exception:
                    count = 1
                if count <= 0:
                    count = 1
                if count > 2_000:
                    count = 2_000

                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    tabs_store.ensure_user_folder(_TABS_ROOT, mode=mode, user=user)
                    ids = tabs_store.reserve_next_tab_ids(_TABS_ROOT, count=count)
                    try:
                        max_tab_id = max(
                            int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0),
                            max((int(x) for x in ids), default=0),
                        )
                    except Exception:
                        max_tab_id = max((int(x) for x in ids), default=0)
                    _write_json(
                        self,
                        200,
                        {
                            "ok": True,
                            "mode": mode,
                            "current_user": tabs_store.user_folder_suffix_for_session(mode=mode, user=user),
                            "count": int(len(ids)),
                            "ids": [int(x) for x in ids],
                            "max_tab_id": int(max_tab_id),
                        },
                        extra_headers={"Cache-Control": "no-store"},
                    )
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/reserve_ids")
                return

            if self.path in ("/tabs/list", "/tabs/list/"):
                # Small request body: { scope: "this" | "all" }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 16_384:
                    _drain_body(max_bytes=16_384)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                scope = str((data or {}).get("scope") or (data or {}).get("view") or "this")
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.list_tabs_for_import_ui(
                        _TABS_ROOT,
                        mode=mode,
                        session_user=user,
                        scope=scope,
                    )
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/list")
                return

            if self.path in ("/tabs/load", "/tabs/load/"):
                # { keys: [rowKey, ...] }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 131_072:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                keys0 = (data or {}).get("keys") or (data or {}).get("selected") or []
                try:
                    keys = [str(x) for x in (keys0 if isinstance(keys0, list) else []) if str(x or "").strip()]
                except Exception:
                    keys = []
                if not keys:
                    _write_json(self, 400, {"ok": False, "error": "No keys provided", "code": "NO_KEYS"})
                    return
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.load_tabs_for_display(_TABS_ROOT, mode=mode, session_user=user, keys=keys)
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    try:
                        payload_out["max_tab_id"] = int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0)
                    except Exception:
                        payload_out["max_tab_id"] = 0
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/load")
                return

            if self.path in ("/tabs/copy", "/tabs/copy/"):
                # { keys: [rowKey, ...] }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 131_072:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                keys0 = (data or {}).get("keys") or (data or {}).get("selected") or []
                try:
                    keys = [str(x) for x in (keys0 if isinstance(keys0, list) else []) if str(x or "").strip()]
                except Exception:
                    keys = []
                if not keys:
                    _write_json(self, 400, {"ok": False, "error": "No keys provided", "code": "NO_KEYS"})
                    return
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.copy_tabs_for_user(_TABS_ROOT, mode=mode, session_user=user, keys=keys)
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    try:
                        payload_out["max_tab_id"] = int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0)
                    except Exception:
                        payload_out["max_tab_id"] = 0
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/copy")
                return

            if self.path in ("/tabs/visibility", "/tabs/visibility/"):
                # { keys: [...], visibility: "Open"|"Hidden" } or { hidden: true|false }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 131_072:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                keys0 = (data or {}).get("keys") or (data or {}).get("selected") or []
                try:
                    keys = [str(x) for x in (keys0 if isinstance(keys0, list) else []) if str(x or "").strip()]
                except Exception:
                    keys = []
                if not keys:
                    _write_json(self, 400, {"ok": False, "error": "No keys provided", "code": "NO_KEYS"})
                    return
                vis = (data or {}).get("visibility")
                if vis is None:
                    hidden = bool((data or {}).get("hidden"))
                    vis = "Hidden" if hidden else "Open"
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.set_visibility_for_keys(
                        _TABS_ROOT,
                        mode=mode,
                        session_user=user,
                        keys=keys,
                        visibility=str(vis),
                    )
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/visibility")
                return

            if self.path in ("/tabs/delete", "/tabs/delete/"):
                # { keys: [...] }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 131_072:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                keys0 = (data or {}).get("keys") or (data or {}).get("selected") or []
                try:
                    keys = [str(x) for x in (keys0 if isinstance(keys0, list) else []) if str(x or "").strip()]
                except Exception:
                    keys = []
                if not keys:
                    _write_json(self, 400, {"ok": False, "error": "No keys provided", "code": "NO_KEYS"})
                    return
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.delete_tabs_for_user(_TABS_ROOT, mode=mode, session_user=user, keys=keys)
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/delete")
                return

            if self.path in ("/tabs/save", "/tabs/save/"):
                # Large body: { tabs: [exportLikeTab,...], owners: { tabId: ownerSuffix, ... } }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                max_bytes = 0
                try:
                    max_bytes = int(getattr(tabs_store, "TABS_MAX_PARSE_BYTES", 50 * 1024 * 1024) or 0)
                except Exception:
                    max_bytes = 50 * 1024 * 1024
                if max_bytes < 5 * 1024 * 1024:
                    max_bytes = 5 * 1024 * 1024
                if length < 0 or length > max_bytes:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                tabs0 = (data or {}).get("tabs") or []
                tabs_arr = tabs0 if isinstance(tabs0, list) else []
                owners0 = (data or {}).get("owners") or (data or {}).get("owners_by_id") or {}
                owners_map: dict[int, str] = {}
                try:
                    if isinstance(owners0, dict):
                        for k, v in owners0.items():
                            try:
                                tid = int(str(k).strip())
                            except Exception:
                                continue
                            if tid <= 0:
                                continue
                            owners_map[int(tid)] = str(v or "").strip()
                except Exception:
                    owners_map = {}
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.save_tabs_from_client(
                        _TABS_ROOT,
                        mode=mode,
                        session_user=user,
                        tabs=tabs_arr,
                        owners=owners_map,
                    )
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    try:
                        payload_out["max_tab_id"] = int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0)
                    except Exception:
                        payload_out["max_tab_id"] = 0
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/save")
                return

            if self.path in ("/tabs/save_owned", "/tabs/save_owned/"):
                # Large body: { tabs: [exportLikeTab,...] }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                max_bytes = 0
                try:
                    max_bytes = int(getattr(tabs_store, "TABS_MAX_PARSE_BYTES", 50 * 1024 * 1024) or 0)
                except Exception:
                    max_bytes = 50 * 1024 * 1024
                if max_bytes < 5 * 1024 * 1024:
                    max_bytes = 5 * 1024 * 1024
                if length < 0 or length > max_bytes:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                tabs0 = (data or {}).get("tabs") or []
                tabs_arr = tabs0 if isinstance(tabs0, list) else []
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    payload = tabs_store.save_owned_tabs_from_client(_TABS_ROOT, mode=mode, session_user=user, tabs=tabs_arr)
                    payload_out = {"ok": True}
                    payload_out.update(payload or {})
                    try:
                        payload_out["max_tab_id"] = int(tabs_store.find_global_max_tab_id(_TABS_ROOT) or 0)
                    except Exception:
                        payload_out["max_tab_id"] = 0
                    _write_json(self, 200, payload_out, extra_headers={"Cache-Control": "no-store"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/save_owned")
                return

            if self.path in ("/tabs/export_json", "/tabs/export_json/"):
                # { tab_id: 123, owner: "alice" }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 16_384:
                    _drain_body(max_bytes=16_384)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                tab_id0 = (data or {}).get("tab_id")
                if tab_id0 is None:
                    tab_id0 = (data or {}).get("tabId")
                owner = str((data or {}).get("owner") or (data or {}).get("owner_suffix") or (data or {}).get("ownerSuffix") or "").strip()
                try:
                    tab_id = int(str(tab_id0).strip())
                except Exception:
                    _write_json(self, 400, {"ok": False, "error": "Invalid tab_id", "code": "BAD_TAB_ID"})
                    return
                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    out_name, out_bytes = tabs_store.export_tab_file_bytes(
                        _TABS_ROOT,
                        mode=mode,
                        session_user=user,
                        tab_id=int(tab_id),
                        owner_suffix=owner,
                    )
                    if not out_name.lower().endswith(".json"):
                        out_name += ".json"
                    self.send_response(200)
                    self._cors()
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename=\"{out_name}\"')
                    self.send_header("Content-Length", str(len(out_bytes)))
                    self.end_headers()
                    try:
                        self.wfile.write(out_bytes)
                    except Exception:
                        pass
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except FileNotFoundError as e:
                    _write_json(self, 404, {"ok": False, "error": str(e), "code": "NOT_FOUND"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/export_json")
                return

            if self.path in ("/tabs/export_zip", "/tabs/export_zip/"):
                # { tab_ids:[...], owners:{ tabId: ownerSuffix, ... }, filename:"tabs_....zip" }
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0 or length > 131_072:
                    _drain_body(max_bytes=131_072)
                    _write_json(self, 400, {"ok": False, "error": "Invalid request size", "code": "BAD_SIZE"})
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                tab_ids0 = (data or {}).get("tab_ids")
                if tab_ids0 is None:
                    tab_ids0 = (data or {}).get("tabIds")
                tab_ids_raw = tab_ids0 if isinstance(tab_ids0, list) else []
                tab_ids: list[int] = []
                try:
                    for x in tab_ids_raw:
                        try:
                            tid = int(str(x).strip())
                        except Exception:
                            continue
                        if tid > 0:
                            tab_ids.append(int(tid))
                except Exception:
                    tab_ids = []
                if not tab_ids:
                    _write_json(self, 400, {"ok": False, "error": "No tab_ids provided", "code": "NO_TABS"})
                    return
                if len(tab_ids) > 5000:
                    _write_json(self, 400, {"ok": False, "error": "Too many tabs requested", "code": "TOO_MANY"})
                    return

                owners0 = (data or {}).get("owners") or (data or {}).get("owners_by_id") or {}
                owners_map: dict[int, str] = {}
                try:
                    if isinstance(owners0, dict):
                        for k, v in owners0.items():
                            try:
                                tid = int(str(k).strip())
                            except Exception:
                                continue
                            if tid <= 0:
                                continue
                            owners_map[int(tid)] = str(v or "").strip()
                except Exception:
                    owners_map = {}

                req_name = str((data or {}).get("filename") or (data or {}).get("zip_name") or "").strip()

                def _safe_zip_name(v: str) -> str:
                    s = (v or "").strip()
                    if not s:
                        return ""
                    # Keep it simple: avoid path separators / control chars.
                    s = s.replace("\\", "_").replace("/", "_").replace("\r", " ").replace("\n", " ").strip()
                    s = "".join((ch if (32 <= ord(ch) <= 126) else "_") for ch in s)
                    # Allow only a conservative set.
                    cleaned = "".join((ch if (ch.isalnum() or ch in "._-") else "_") for ch in s)
                    cleaned = cleaned.strip("._-")[:180]
                    return cleaned

                try:
                    mode = str((sess or {}).get("mode") or "pending")
                    user = str((sess or {}).get("user") or "")
                    cur_suffix = tabs_store.user_folder_suffix_for_session(mode=mode, user=user)

                    # Default zip name: tabs_YYYY_MM_DD_HH_MM_SS_<user>.zip
                    try:
                        from datetime import datetime

                        now_dt = datetime.now()
                        ts = now_dt.strftime("%Y_%m_%d_%H_%M_%S")
                    except Exception:
                        ts = "export"
                    out_name = _safe_zip_name(req_name) or f"tabs_{ts}_{cur_suffix}.zip"
                    if not out_name.lower().endswith(".zip"):
                        out_name += ".zip"

                    exported: list[tuple[str, bytes]] = []
                    skipped_ids: list[int] = []
                    for tid in tab_ids:
                        owner = owners_map.get(int(tid)) or cur_suffix
                        try:
                            fname, fbytes = tabs_store.export_tab_file_bytes(
                                _TABS_ROOT,
                                mode=mode,
                                session_user=user,
                                tab_id=int(tid),
                                owner_suffix=str(owner),
                            )
                            exported.append((fname, fbytes))
                        except FileNotFoundError:
                            skipped_ids.append(int(tid))
                        except PermissionError:
                            raise

                    if not exported:
                        _write_json(
                            self,
                            400,
                            {"ok": False, "error": "No stored per-tab JSON files found to export", "code": "NOTHING_TO_EXPORT", "skipped": skipped_ids},
                            extra_headers={"Cache-Control": "no-store"},
                        )
                        return

                    try:
                        import zipfile
                        from io import BytesIO

                        buf = BytesIO()
                        with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
                            for fname, fbytes in exported:
                                # Ensure no folders inside the zip.
                                arcname = str(fname or "").split("/")[-1].split("\\")[-1]
                                arcname = arcname.strip() or "tab.json"
                                zf.writestr(arcname, fbytes)
                        out_bytes = buf.getvalue()
                    except Exception as e:
                        _json_error(self, 500, error=f"ZIP build failed: {type(e).__name__}: {e}", stage="tabs/export_zip")
                        return

                    self.send_response(200)
                    self._cors()
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", f'attachment; filename=\"{out_name}\"')
                    try:
                        self.send_header("X-MD-TABS-Export-Count", str(len(exported)))
                        self.send_header("X-MD-TABS-Export-Skipped-Count", str(len(skipped_ids)))
                        if skipped_ids:
                            self.send_header("X-MD-TABS-Export-Skipped-Ids", ",".join(str(x) for x in skipped_ids[:100]))
                    except Exception:
                        pass
                    self.send_header("Content-Length", str(len(out_bytes)))
                    self.end_headers()
                    try:
                        self.wfile.write(out_bytes)
                    except Exception:
                        pass
                except PermissionError as e:
                    _write_json(self, 403, {"ok": False, "error": str(e), "code": "FORBIDDEN"})
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="tabs/export_zip")
                return

            # --- assays catalog refresh (rebuild protocols_assays_cache.txt in background) ---
            if self.path in ("/assays/refresh/start", "/assays/refresh/start/"):
                _drain_body()
                mode = str((sess or {}).get("mode") or "")
                db_access = bool((sess or {}).get("db_access")) if sess else False
                if mode != "user" or not db_access:
                    _write_json(
                        self,
                        403,
                        {"ok": False, "error": "Login required", "code": "DB_ACCESS_REQUIRED"},
                        extra_headers={"Cache-Control": "no-store"},
                    )
                    return

                acas_user = str((sess or {}).get("user") or "")
                acas_password = str((sess or {}).get("password") or "")
                started, err = _assays_refresh_start(acas_user=acas_user, acas_password=acas_password)
                if not started:
                    st = _assays_refresh_state_copy()
                    err_text = str(err or "").strip()
                    status = 409
                    if err_text and "missing acas credentials" in err_text.lower():
                        status = 401
                    _write_json(self, status, {"ok": False, "error": err or "Refresh already in progress", "refresh": st}, extra_headers={"Cache-Control": "no-store"})
                    return

                st = _assays_refresh_state_copy()
                _write_json(self, 200, {"ok": True, "refresh": st}, extra_headers={"Cache-Control": "no-store"})
                return

            # --- Search Compounds filters cache refresh ---
            if self.path in ("/search_compounds/filters/refresh/start", "/search_compounds/filters/refresh/start/"):
                _drain_body()
                mode = str((sess or {}).get("mode") or "")
                db_access = bool((sess or {}).get("db_access")) if sess else False
                if mode != "user" or not db_access:
                    _write_json(
                        self,
                        403,
                        {"ok": False, "error": "Login required", "code": "DB_ACCESS_REQUIRED"},
                        extra_headers={"Cache-Control": "no-store"},
                    )
                    return

                started, err = _search_compounds_filters_refresh_start()
                if not started:
                    st = _search_compounds_filters_refresh_state_copy()
                    _write_json(
                        self,
                        409,
                        {"ok": False, "error": err or "Refresh already in progress", "refresh": st},
                        extra_headers={"Cache-Control": "no-store"},
                    )
                    return

                st = _search_compounds_filters_refresh_state_copy()
                _write_json(self, 200, {"ok": True, "refresh": st}, extra_headers={"Cache-Control": "no-store"})
                return

            # --- Search Compounds query ---
            if self.path in ("/search_compounds/query", "/search_compounds/query/"):
                mode = str((sess or {}).get("mode") or "")
                db_access = bool((sess or {}).get("db_access")) if sess else False
                if mode != "user" or not db_access:
                    _write_json(
                        self,
                        403,
                        {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"},
                    )
                    return

                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0:
                    length = 0
                if _SEARCH_COMPOUNDS_QUERY_MAX_BODY_BYTES and length > int(_SEARCH_COMPOUNDS_QUERY_MAX_BODY_BYTES):
                    _drain_body(max_bytes=int(_SEARCH_COMPOUNDS_QUERY_MAX_BODY_BYTES))
                    _write_json(
                        self,
                        413,
                        {"ok": False, "error": "Request too large", "code": "PAYLOAD_TOO_LARGE"},
                    )
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                if not isinstance(data, dict):
                    _write_json(self, 400, {"ok": False, "error": "Request body must be a JSON object"})
                    return

                try:
                    out = _search_compounds_run_query(data)
                    payload = {
                        "ok": True,
                        "items": out.get("items") if isinstance(out, dict) else [],
                        "count": int((out or {}).get("count") or 0),
                        "stats": (out.get("stats") if isinstance(out, dict) else {}),
                    }
                    _write_json(self, 200, payload, extra_headers={"Cache-Control": "no-store"})
                except ValueError as e:
                    _write_json(
                        self,
                        400,
                        {"ok": False, "error": str(e), "code": "BAD_REQUEST"},
                        extra_headers={"Cache-Control": "no-store"},
                    )
                except Exception as e:
                    _json_error(
                        self,
                        500,
                        error=f"{type(e).__name__}: {e}",
                        stage="search_compounds/query",
                    )
                return

            # --- import tabular files for Paste Compounds Data (Excel -> TSV) ---
            if self.path == "/import/tabular":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}

                kind = (data.get("kind") or "").strip().lower()
                mode = (data.get("mode") or "").strip().lower()
                filename = (data.get("filename") or "").strip()
                sheet = (data.get("sheet") or "").strip()
                b64 = data.get("data_base64")

                if kind != "excel":
                    _json_error(self, 400, error="kind must be 'excel'", stage="import/tabular")
                    return
                if mode not in ("sheets", "sheet"):
                    _json_error(self, 400, error="mode must be 'sheets' or 'sheet'", stage="import/tabular")
                    return
                if not isinstance(b64, str) or not b64.strip():
                    _json_error(self, 400, error="data_base64 required", stage="import/tabular")
                    return

                try:
                    raw = base64.b64decode(b64, validate=False)
                except Exception as e:
                    _json_error(self, 400, error=f"Invalid base64: {type(e).__name__}: {e}", stage="import/tabular")
                    return

                try:
                    from io import BytesIO
                    from datetime import date, datetime
                except Exception as e:
                    _json_error(self, 500, error=f"Excel reader unavailable: {type(e).__name__}: {e}", stage="import/tabular")
                    return

                ext = ""
                try:
                    low_name = str(filename or "").strip().lower()
                    if "." in low_name:
                        ext = low_name.rsplit(".", 1)[1]
                except Exception:
                    ext = ""

                wb = None
                wb_mode = ""
                sheets: list[str] = []
                if ext == "xls":
                    try:
                        import xlrd  # type: ignore
                    except Exception as e:
                        _json_error(
                            self,
                            500,
                            error=f"Legacy Excel reader unavailable: {type(e).__name__}: {e}",
                            stage="import/tabular",
                            context={"filename": filename},
                        )
                        return
                    try:
                        wb = xlrd.open_workbook(file_contents=raw, on_demand=True)
                        sheets = [str(s or "") for s in (wb.sheet_names() or [])]
                        wb_mode = "xlrd"
                    except Exception as e:
                        _json_error(
                            self,
                            400,
                            error=f"Failed to read Excel: {type(e).__name__}: {e}",
                            stage="import/tabular",
                            context={"filename": filename},
                        )
                        return
                else:
                    try:
                        import openpyxl  # type: ignore
                    except Exception as e:
                        _json_error(self, 500, error=f"Excel reader unavailable: {type(e).__name__}: {e}", stage="import/tabular")
                        return
                    try:
                        wb = openpyxl.load_workbook(BytesIO(raw), read_only=True, data_only=True)
                        sheets = list(wb.sheetnames or [])
                        wb_mode = "openpyxl"
                    except Exception as e:
                        _json_error(
                            self,
                            400,
                            error=f"Failed to read Excel: {type(e).__name__}: {e}",
                            stage="import/tabular",
                            context={"filename": filename},
                        )
                        return

                if mode == "sheets":
                    _write_json(self, 200, {"ok": True, "kind": "excel", "filename": filename, "sheets": sheets, "default_sheet": (sheets[0] if sheets else "")})
                    return

                # mode == "sheet"
                if not sheets:
                    _json_error(self, 400, error="Excel file has no sheets", stage="import/tabular", context={"filename": filename})
                    return

                target_sheet = sheet if sheet in sheets else sheets[0]
                lines = []
                if wb_mode == "xlrd":
                    try:
                        ws = wb.sheet_by_name(target_sheet)
                    except Exception:
                        _json_error(
                            self,
                            400,
                            error=f"Unknown sheet: {target_sheet}",
                            stage="import/tabular",
                            context={"filename": filename, "sheet": target_sheet},
                        )
                        return

                    try:
                        import xlrd  # type: ignore
                    except Exception as e:
                        _json_error(
                            self,
                            500,
                            error=f"Legacy Excel reader unavailable: {type(e).__name__}: {e}",
                            stage="import/tabular",
                            context={"filename": filename},
                        )
                        return

                    def _cell_to_text_xls(cell):
                        try:
                            ctype = int(getattr(cell, "ctype", -1))
                        except Exception:
                            ctype = -1
                        val = getattr(cell, "value", None)
                        if ctype == getattr(xlrd, "XL_CELL_EMPTY", 0):
                            return ""
                        if ctype == getattr(xlrd, "XL_CELL_BLANK", 6):
                            return ""
                        if ctype == getattr(xlrd, "XL_CELL_BOOLEAN", 4):
                            return "TRUE" if bool(val) else "FALSE"
                        if ctype == getattr(xlrd, "XL_CELL_NUMBER", 2):
                            try:
                                num = float(val)
                                return str(int(num)) if num.is_integer() else str(num)
                            except Exception:
                                return str(val or "")
                        if ctype == getattr(xlrd, "XL_CELL_DATE", 3):
                            try:
                                dt = xlrd.xldate.xldate_as_datetime(val, wb.datemode)
                                if isinstance(dt, datetime):
                                    if dt.hour == 0 and dt.minute == 0 and dt.second == 0 and dt.microsecond == 0:
                                        return dt.date().isoformat()
                                    return dt.isoformat()
                                return str(dt)
                            except Exception:
                                return str(val or "")
                        return str(val or "")

                    try:
                        for rix in range(int(ws.nrows or 0)):
                            vals = []
                            row = ws.row(rix)
                            for cell in row:
                                s = _cell_to_text_xls(cell)
                                if s:
                                    s = s.replace("\r\n", "\n").replace("\r", "\n").replace("\n", " ").replace("\t", " ")
                                vals.append(s)
                            while vals and vals[-1] == "":
                                vals.pop()
                            if not vals:
                                continue
                            lines.append("\t".join(vals))
                    except Exception as e:
                        _json_error(
                            self,
                            500,
                            error=f"Failed to read sheet: {type(e).__name__}: {e}",
                            stage="import/tabular",
                            context={"filename": filename, "sheet": target_sheet},
                        )
                        return
                else:
                    try:
                        ws = wb[target_sheet]
                    except Exception:
                        _json_error(self, 400, error=f"Unknown sheet: {target_sheet}", stage="import/tabular", context={"filename": filename, "sheet": target_sheet})
                        return

                    def _cell_to_text(v):
                        if v is None:
                            return ""
                        if isinstance(v, bool):
                            return "TRUE" if v else "FALSE"
                        if isinstance(v, (int, float)):
                            return str(v)
                        if isinstance(v, (datetime, date)):
                            try:
                                return v.isoformat()
                            except Exception:
                                return str(v)
                        return str(v)

                    try:
                        for row in ws.iter_rows(values_only=True):
                            if row is None:
                                continue
                            vals = []
                            for v in row:
                                s = _cell_to_text(v)
                                if s:
                                    s = s.replace("\r\n", "\n").replace("\r", "\n").replace("\n", " ").replace("\t", " ")
                                vals.append(s)
                            while vals and vals[-1] == "":
                                vals.pop()
                            if not vals:
                                continue
                            lines.append("\t".join(vals))
                    except Exception as e:
                        _json_error(self, 500, error=f"Failed to read sheet: {type(e).__name__}: {e}", stage="import/tabular", context={"filename": filename, "sheet": target_sheet})
                        return

                tsv = "\n".join(lines)
                _write_json(self, 200, {"ok": True, "kind": "excel", "filename": filename, "sheet": target_sheet, "tsv": tsv})
                return

            # --- export tabular data (server-side XLSX) ---
            if self.path == "/export/tabular":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                fmt = (data.get("format") or data.get("ext") or "").strip().lower()
                filename = (data.get("filename") or "").strip() or "export.xlsx"
                tabs_data = data.get("tabs", [])

                if fmt != "xlsx":
                    _json_error(self, 400, error="format must be 'xlsx'", stage="export/tabular")
                    return
                if not isinstance(tabs_data, list) or not tabs_data:
                    _json_error(self, 400, error="tabs must be a non-empty array", stage="export/tabular")
                    return

                try:
                    import openpyxl  # type: ignore
                    from io import BytesIO
                except Exception as e:
                    _json_error(self, 500, error=f"Excel writer unavailable: {type(e).__name__}: {e}", stage="export/tabular")
                    return

                def _cell(v):
                    if v is None:
                        return ""
                    if isinstance(v, (int, float, bool)):
                        return v
                    if isinstance(v, str):
                        return v
                    try:
                        return str(v)
                    except Exception:
                        return ""

                def _sanitize_sheet_name(name, used):
                    base = (name or "").strip() or "Tab"
                    # Excel sheet name restrictions: max 31 chars and no : \\ / ? * [ ]
                    bad = ':\\\\/\\?\\*\\[\\]'
                    cleaned = "".join(("_" if ch in bad else ch) for ch in base).strip()
                    if not cleaned:
                        cleaned = "Tab"
                    cleaned = cleaned[:31]
                    cand = cleaned
                    i = 2
                    while cand in used:
                        suffix = f" ({i})"
                        cand = (cleaned[: max(0, 31 - len(suffix))] + suffix).strip()
                        i += 1
                    used.add(cand)
                    return cand

                try:
                    wb = openpyxl.Workbook(write_only=True)
                    used_names = set()
                    for t in tabs_data:
                        if not isinstance(t, dict):
                            continue
                        tname = str(t.get("name") or "Tab")
                        ws = wb.create_sheet(title=_sanitize_sheet_name(tname, used_names))

                        cols = t.get("columns", [])
                        if isinstance(cols, list) and cols:
                            ws.append([_cell(c) for c in cols])

                        rows = t.get("rows", [])
                        if isinstance(rows, list):
                            for r in rows:
                                if not isinstance(r, list):
                                    continue
                                ws.append([_cell(x) for x in r])

                    buf = BytesIO()
                    wb.save(buf)
                    out = buf.getvalue()
                except Exception as e:
                    _json_error(self, 500, error=f"Failed to build XLSX: {type(e).__name__}: {e}", stage="export/tabular")
                    return

                out_name = filename
                if not out_name.lower().endswith(".xlsx"):
                    out_name += ".xlsx"

                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
                self.send_header("Content-Disposition", f'attachment; filename="{out_name}"')
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                try:
                    self.wfile.write(out)
                except Exception:
                    pass
                return

            # --- export Word document (server-side DOCX) ---
            if self.path == "/export/docx":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                filename = (data.get("filename") or "").strip() or "export.docx"
                orientation = (data.get("orientation") or "portrait").strip().lower()
                if orientation not in ("portrait", "landscape"):
                    orientation = "portrait"
                structure_mode = (data.get("structure_mode") or "pictures").strip().lower()
                if structure_mode not in ("pictures", "smiles"):
                    structure_mode = "pictures"
                atom_label_scale, other_label_scale = _read_label_scales(data)

                cols_in = data.get("columns", [])
                rows_in = data.get("rows", [])
                if not isinstance(cols_in, list) or not cols_in:
                    _json_error(self, 400, error="columns must be a non-empty array", stage="export/docx")
                    return
                if not isinstance(rows_in, list):
                    _json_error(self, 400, error="rows must be an array", stage="export/docx")
                    return

                # Normalize columns and detect the Structure column index/indices.
                col_titles: list[str] = []
                struct_cols: list[int] = []
                for i, c in enumerate(cols_in):
                    if isinstance(c, dict):
                        title = str(c.get("title") or c.get("name") or c.get("label") or c.get("key") or "").strip()
                        key = str(c.get("key") or "").strip().lower()
                        kind = str(c.get("kind") or "").strip().lower()
                        col_titles.append(title or (key or f"Col {i+1}"))
                        if key == "structure" or kind == "structure":
                            struct_cols.append(int(i))
                    else:
                        t = str(c).strip()
                        col_titles.append(t or f"Col {i+1}")

                # Normalize rows to string grid.
                rows_grid: list[list[str]] = []
                for r in rows_in:
                    if not isinstance(r, list):
                        continue
                    arr: list[str] = []
                    for x in r:
                        if x is None:
                            arr.append("")
                        elif isinstance(x, str):
                            arr.append(x)
                        else:
                            try:
                                arr.append(str(x))
                            except Exception:
                                arr.append("")
                    rows_grid.append(arr)

                # Prepare SVG payloads for Structure cells (when requested).
                svg_cells: dict[tuple[int, int], str] = {}
                if structure_mode == "pictures" and struct_cols:
                    # Deduplicate by canonicalized smiles.
                    svg_by_smiles: dict[str, str] = {}
                    for ri, r in enumerate(rows_grid):
                        for ci in struct_cols:
                            try:
                                raw = r[ci] if ci < len(r) else ""
                                smi0 = str(raw or "").strip()
                            except Exception:
                                smi0 = ""
                            if not smi0:
                                continue
                            smi = sanitize_smiles_ketcher(smi0)
                            if not smi:
                                continue
                            if smi in svg_by_smiles:
                                continue
                            try:
                                svg_by_smiles[smi] = molecule_svg(
                                    smi,
                                    width=480,
                                    height=360,
                                    atom_label_scale=atom_label_scale,
                                    other_label_scale=other_label_scale,
                                ) or ""
                            except Exception:
                                svg_by_smiles[smi] = ""
                    for ri, r in enumerate(rows_grid):
                        for ci in struct_cols:
                            try:
                                raw = r[ci] if ci < len(r) else ""
                                smi0 = str(raw or "").strip()
                            except Exception:
                                smi0 = ""
                            if not smi0:
                                continue
                            smi = sanitize_smiles_ketcher(smi0)
                            if not smi:
                                continue
                            svg = (svg_by_smiles.get(smi) or "").strip()
                            if svg:
                                svg_cells[(int(ri), int(ci))] = svg

                try:
                    import word_docx_export as wdocx  # type: ignore
                except Exception as e:
                    _json_error(self, 500, error=f"DOCX exporter unavailable: {type(e).__name__}: {e}", stage="export/docx")
                    return

                try:
                    out = wdocx.build_docx(
                        columns=col_titles,
                        rows=rows_grid,
                        orientation=orientation,
                        svg_cells=svg_cells,
                    )
                except Exception as e:
                    _json_error(self, 500, error=f"Failed to build DOCX: {type(e).__name__}: {e}", stage="export/docx")
                    return

                out_name = filename
                if not out_name.lower().endswith(".docx"):
                    out_name += ".docx"
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
                self.send_header("Content-Disposition", f'attachment; filename=\"{out_name}\"')
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                try:
                    self.wfile.write(out)
                except Exception:
                    pass
                return

            # --- export SDF (server-side molblocks + SD tags) ---
            if self.path == "/export/sdf":
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length <= 0:
                    _json_error(self, 400, error="Request body required", stage="export/sdf")
                    return
                # Guard against accidental huge payloads.
                if length > 50_000_000:
                    _drain_body()
                    _json_error(self, 413, error="Request too large", stage="export/sdf")
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                filename = str((data.get("filename") or "")).strip() or "export.sdf"
                records = data.get("records", [])
                use_v3000 = bool(data.get("v3000", True))
                use_coordgen = bool(data.get("coordgen", True))

                if not isinstance(records, list) or not records:
                    _json_error(self, 400, error="records must be a non-empty array", stage="export/sdf")
                    return

                try:
                    import molecule_coordinates as molcoord  # type: ignore
                except Exception as e:
                    _json_error(self, 500, error=f"Molfile exporter unavailable: {type(e).__name__}: {e}", stage="export/sdf")
                    return

                def _clean_tag_name(v: str) -> str:
                    s = (v or "").replace("\r", "").replace("\n", " ").strip()
                    # Avoid pathological tags and control chars.
                    s = "".join((ch if (ord(ch) >= 32 and ch not in "<>") else " ") for ch in s).strip()
                    return s[:128] if s else ""

                def _clean_tag_value(v) -> str:
                    if v is None:
                        return ""
                    try:
                        s = str(v)
                    except Exception:
                        return ""
                    return s.replace("\r\n", "\n").replace("\r", "\n")

                parts: list[str] = []
                skipped: list[dict] = []
                wrote_any = False
                for i, rec in enumerate(records):
                    if not isinstance(rec, dict):
                        continue
                    title = str(rec.get("title") or f"row_{i+1}")
                    smiles = str(rec.get("smiles") or "").strip()
                    if not smiles:
                        continue

                    try:
                        mol = None

                        # Primary: strict sanitize=True parser (preferred for valid chemistry).
                        try:
                            mol = molcoord.smiles_to_mol(smiles, name=title)
                        except Exception:
                            mol = None

                        # Fallback A (best-effort): parse with sanitize=False to allow exporting
                        # odd/invalid-valence structures that still came from a molblock import.
                        if mol is None:
                            try:
                                mol = Chem.MolFromSmiles(smiles, sanitize=False)
                            except Exception:
                                mol = None
                            if mol is not None:
                                try:
                                    mol.SetProp("_Name", title)
                                except Exception:
                                    pass
                                try:
                                    mol.RemoveAllConformers()
                                except Exception:
                                    pass
                                # Best-effort sanitize to improve downstream depiction, but do not fail.
                                try:
                                    Chem.SanitizeMol(mol)
                                except Exception:
                                    pass

                        if mol is None:
                            raise ValueError("RDKit could not parse the SMILES.")

                        molcoord.compute_2d_coords(mol, use_coordgen=use_coordgen)

                        # If kekulization fails, retry with kekulize=False (still V3000 by default).
                        try:
                            molblock = molcoord.mol_to_molblock(mol, force_v3000=use_v3000, kekulize=True)
                        except Exception:
                            molblock = molcoord.mol_to_molblock(mol, force_v3000=use_v3000, kekulize=False)
                    except Exception as e:
                        # Fallback B: skip the record but complete export for the remaining rows.
                        skipped.append(
                            {
                                "index": i + 1,
                                "error": f"{type(e).__name__}: {e}",
                            }
                        )
                        continue

                    parts.append(molblock.rstrip("\n") + "\n")

                    sd_props = rec.get("props")
                    if isinstance(sd_props, dict):
                        # Support dict format (not ordered).
                        for k, v in sd_props.items():
                            tag = _clean_tag_name(str(k))
                            if not tag:
                                continue
                            val = _clean_tag_value(v).rstrip("\n")
                            parts.append(f"> <{tag}>\n")
                            if val:
                                parts.append(val + "\n")
                            parts.append("\n")
                    elif isinstance(sd_props, list):
                        # Preferred ordered format: [{name, value}, ...]
                        for p in sd_props:
                            if not isinstance(p, dict):
                                continue
                            tag = _clean_tag_name(str(p.get("name") or ""))
                            if not tag:
                                continue
                            val = _clean_tag_value(p.get("value")).rstrip("\n")
                            parts.append(f"> <{tag}>\n")
                            if val:
                                parts.append(val + "\n")
                            parts.append("\n")

                    parts.append("$$$$\n")
                    wrote_any = True

                if not wrote_any:
                    _json_error(
                        self,
                        400,
                        error="No valid records to export",
                        stage="export/sdf",
                        context={"skipped": len(skipped)},
                    )
                    return

                out_name = filename
                if not out_name.lower().endswith(".sdf"):
                    out_name += ".sdf"
                out_bytes = "".join(parts).encode("utf-8", errors="replace")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "chemical/x-mdl-sdfile; charset=utf-8")
                self.send_header("Content-Disposition", f'attachment; filename=\"{out_name}\"')
                # Report skipped rows (if any) so the UI can show a warning without breaking the download.
                try:
                    self.send_header("X-MD-SDF-Skipped-Count", str(len(skipped)))
                    if skipped:
                        idxs = ",".join(str(s.get("index")) for s in skipped[:50] if s.get("index") is not None)
                        if idxs:
                            self.send_header("X-MD-SDF-Skipped-Indices", idxs)
                        first_err = str(skipped[0].get("error") or "").replace("\r", " ").replace("\n", " ").strip()
                        if first_err:
                            self.send_header("X-MD-SDF-Skipped-First", first_err[:220])
                except Exception:
                    pass
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                try:
                    self.wfile.write(out_bytes)
                except Exception:
                    pass
                return

            # --- molfile -> SMILES (SDF import helper) ---
            if self.path == "/molecule/smiles_from_molfile_batch":
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length <= 0:
                    _json_error(self, 400, error="Request body required", stage="molecule/smiles_from_molfile_batch")
                    return
                if length > 50_000_000:
                    _drain_body()
                    _json_error(self, 413, error="Request too large", stage="molecule/smiles_from_molfile_batch")
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                molblocks = data.get("molblocks") or data.get("molfiles") or []
                if not isinstance(molblocks, list):
                    _json_error(self, 400, error="molblocks must be an array", stage="molecule/smiles_from_molfile_batch")
                    return

                items = []
                for mb in molblocks:
                    if not isinstance(mb, str) or not mb.strip():
                        items.append({"ok": False, "smiles": "", "error": "molblock required"})
                        continue
                    try:
                        mol = None
                        try:
                            mol = Chem.MolFromMolBlock(mb, sanitize=True, removeHs=False)
                        except Exception:
                            mol = None
                        if mol is None:
                            try:
                                mol = Chem.MolFromMolBlock(mb, sanitize=False, removeHs=False)
                            except Exception:
                                mol = None
                            if mol is None:
                                raise ValueError("Could not parse molblock")
                            # Best-effort sanitize (do not fail the whole row on sanitize edge cases).
                            try:
                                Chem.SanitizeMol(mol)
                            except Exception:
                                pass

                        smi = Chem.MolToSmiles(mol, isomericSmiles=True, canonical=True)
                        items.append({"ok": True, "smiles": smi})
                    except Exception as e:
                        items.append({"ok": False, "smiles": "", "error": f"{type(e).__name__}: {e}"})

                _write_json(self, 200, {"ok": True, "items": items})
                return

            if self.path == "/molecule/smiles_from_molfile":
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length <= 0 or length > 10_000_000:
                    _drain_body()
                    _json_error(self, 400, error="Invalid request size", stage="molecule/smiles_from_molfile")
                    return
                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                mb = data.get("molblock") or data.get("molfile") or ""
                if not isinstance(mb, str) or not mb.strip():
                    _json_error(self, 400, error="molblock required", stage="molecule/smiles_from_molfile")
                    return
                try:
                    mol = Chem.MolFromMolBlock(mb, sanitize=True, removeHs=False)
                    if mol is None:
                        mol = Chem.MolFromMolBlock(mb, sanitize=False, removeHs=False)
                        if mol is None:
                            raise ValueError("Could not parse molblock")
                        try:
                            Chem.SanitizeMol(mol)
                        except Exception:
                            pass
                    smi = Chem.MolToSmiles(mol, isomericSmiles=True, canonical=True)
                except Exception as e:
                    _json_error(self, 400, error=f"{type(e).__name__}: {e}", stage="molecule/smiles_from_molfile")
                    return
                _write_json(self, 200, {"ok": True, "smiles": smi})
                return

            # --- molecule -> molfile (Ketcher-ready) ---
            if self.path == "/molecule/molfile":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                use_v3000 = bool(data.get("v3000", True))
                use_coordgen = bool(data.get("coordgen", True))

                if not smi:
                    out = json.dumps({"error": "smiles required"}).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return

                # Build cache key based on canonical isomeric SMILES + options
                try:
                    m0 = Chem.MolFromSmiles(smi)
                    can = Chem.MolToSmiles(m0, isomericSmiles=True, canonical=True) if m0 else smi
                except Exception:
                    can = smi
                cache_key = ("mol", can, int(use_v3000), int(use_coordgen))
                hit = _MOL_CACHE.get(cache_key)
                if hit is not None:
                    out = json.dumps({"ok": True, "mol": hit, "v3000": bool(use_v3000)}).encode("utf-8")
                    self.send_response(200); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return

                # Generate via helper module (in-process, not shell)
                try:
                    import molecule_coordinates as molcoord  # type: ignore
                    mol = molcoord.smiles_to_mol(smi, name="Molecule")
                    molcoord.compute_2d_coords(mol, use_coordgen=use_coordgen)
                    molblock = molcoord.mol_to_molblock(mol, force_v3000=use_v3000, kekulize=True)
                except Exception as e:
                    msg = json.dumps({"error": f"{type(e).__name__}: {e}"}).encode("utf-8")
                    self.send_response(500); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(msg))); self.end_headers()
                    self.wfile.write(msg); return

                try:
                    _MOL_CACHE.put(cache_key, molblock)
                except Exception:
                    pass
                out = json.dumps({"ok": True, "mol": molblock, "v3000": bool(use_v3000)}, ensure_ascii=False).encode("utf-8")
                self.send_response(200); self._cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(out))); self.end_headers()
                self.wfile.write(out); return
            # --- validate a batch of SMILES strings (per-row) ---
            if self.path == "/validate/smiles_batch":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                rows = data.get("rows", [])  # [{id, smiles}]
                if not isinstance(rows, list):
                    out = json.dumps({"error": "rows must be an array"}, ensure_ascii=False).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return

                results = []
                all_ok = True
                # Per-request memo to avoid repeated work for identical inputs.
                _val_cache = {}
                for idx, row in enumerate(rows):
                    raw = (row.get("smiles") or "").strip() if isinstance(row, dict) else ""
                    key = raw
                    try:
                        if key in _val_cache:
                            rec = _val_cache[key]
                        else:
                            rec = structure_identity_for_smiles(raw)
                            _val_cache[key] = rec
                        fields = _structure_identity_response_fields(rec)
                        if rec.get("ok"):
                            results.append({"index": idx, "ok": True, **fields})
                        else:
                            all_ok = False
                            results.append({"index": idx, "ok": False, **fields, "error": str(rec.get("error") or "invalid")})
                    except Exception as e:
                        all_ok = False
                        err = f"{type(e).__name__}: {e}"
                        results.append({"index": idx, "ok": False, "smiles": "", "standardized_smiles": "", "hash": "", "error": err})

                _write_json(self, 200, {"ok": bool(all_ok), "results": results})
                return

            # --- structure filtering (Filter pane: Structure column) ---
            # Computes per-target match booleans for:
            # - mode: "substructure" (chirality-insensitive) or "exact" (stereo-sensitive)
            # - join: "and" / "or" across multiple pattern SMILES
            #
            # Note: Regular/Inverted is handled in the frontend (logical NOT).
            if self.path == "/filter/structure":
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                if length < 0:
                    length = 0
                if STRUCT_FILTER_MAX_BODY_BYTES and length > int(STRUCT_FILTER_MAX_BODY_BYTES):
                    _drain_body(max_bytes=int(STRUCT_FILTER_MAX_BODY_BYTES))
                    _write_json(self, 413, {"ok": False, "error": "Request too large", "code": "PAYLOAD_TOO_LARGE"})
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                targets = data.get("targets", [])
                patterns = data.get("patterns", [])
                mode = (data.get("mode") or "substructure")
                join = (data.get("join") or "and")
                use_chirality = bool(data.get("use_chirality", False))

                if not isinstance(targets, list):
                    _write_json(self, 400, {"ok": False, "error": "targets must be an array"})
                    return
                if not isinstance(patterns, list):
                    _write_json(self, 400, {"ok": False, "error": "patterns must be an array"})
                    return
                if STRUCT_FILTER_MAX_TARGETS and len(targets) > int(STRUCT_FILTER_MAX_TARGETS):
                    _write_json(
                        self,
                        413,
                        {"ok": False, "error": f"Too many targets (max {int(STRUCT_FILTER_MAX_TARGETS)})", "code": "TOO_MANY_TARGETS"},
                    )
                    return
                if STRUCT_FILTER_MAX_PATTERNS and len(patterns) > int(STRUCT_FILTER_MAX_PATTERNS):
                    _write_json(
                        self,
                        413,
                        {"ok": False, "error": f"Too many patterns (max {int(STRUCT_FILTER_MAX_PATTERNS)})", "code": "TOO_MANY_PATTERNS"},
                    )
                    return

                patterns_norm = []
                for p in patterns:
                    if p is None:
                        continue
                    if isinstance(p, (str, dict)):
                        patterns_norm.append(p)

                pairs = []
                for i, t in enumerate(targets):
                    if not isinstance(t, dict):
                        continue
                    tid = str(t.get("id") or "").strip() or str(i)
                    smi = str(t.get("smiles") or "")
                    pairs.append((tid, smi))

                if STRUCT_FILTER_MAX_WORK:
                    try:
                        est = int(len(pairs) * len(patterns_norm))
                    except Exception:
                        est = 0
                    if est > int(STRUCT_FILTER_MAX_WORK):
                        _write_json(
                            self,
                            413,
                            {"ok": False, "error": "Structure filter request too complex", "code": "TOO_COMPLEX", "est_work": est},
                        )
                        return

                spec = structure_filter.StructureFilterSpec(mode=str(mode), join=str(join), use_chirality=use_chirality)
                results, stats = structure_filter.evaluate_structure_filter(
                    targets=pairs,
                    patterns=patterns_norm,
                    spec=spec,
                )
                _write_json(self, 200, {"ok": True, "results": results, "stats": stats})
                return

            # --- structure hash for SMILES (per-row, unified structure identity pipeline) ---
            if self.path == "/structure/hash":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                rows = data.get("rows", [])
                if not isinstance(rows, list):
                    _write_json(self, 400, {"error": "rows must be an array", "stage": "structure_hash"})
                    return

                results = []
                # Per-request memo over raw input to avoid duplicate work.
                cache = {}
                for idx, row in enumerate(rows):
                    raw = ""
                    rid = ""
                    try:
                        if isinstance(row, dict):
                            raw = (row.get("smiles") or "").strip()
                            rid = str(row.get("id") or "")
                    except Exception:
                        raw = ""
                    key = raw
                    try:
                        if key in cache:
                            rec = cache[key]
                        else:
                            rec = structure_identity_for_smiles(raw)
                            cache[key] = rec
                        fields = _structure_identity_response_fields(rec)
                        fields["input_smiles"] = raw
                        if rec.get("ok"):
                            results.append({"index": idx, "id": rid, "ok": True, **fields})
                        else:
                            results.append({
                                "index": idx,
                                "id": rid,
                                "ok": False,
                                **fields,
                                "error": str(rec.get("error") or "unhashable"),
                            })
                    except Exception as e:
                        results.append({
                            "index": idx,
                            "id": rid,
                            "ok": False,
                            "hash": "",
                            "error": f"{type(e).__name__}: {e}",
                        })

                _write_json(self, 200, {"results": results})
                return

            # --- normalize + hash SMILES (per-row, unified structure identity pipeline) ---
            if self.path == "/structure/normalize":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                rows = data.get("rows", [])
                if not isinstance(rows, list):
                    _write_json(self, 400, {"error": "rows must be an array", "stage": "structure_normalize"})
                    return

                results = []
                cache = {}
                for idx, row in enumerate(rows):
                    raw = ""
                    rid = ""
                    try:
                        if isinstance(row, dict):
                            raw = (row.get("smiles") or "").strip()
                            rid = str(row.get("id") or "")
                    except Exception:
                        raw = ""
                    key = raw
                    try:
                        if key in cache:
                            rec = cache[key]
                        else:
                            rec = structure_identity_for_smiles(raw)
                            cache[key] = rec
                        fields = _structure_identity_response_fields(rec)
                        fields["input_smiles"] = raw
                        if rec.get("ok"):
                            results.append({"index": idx, "id": rid, "ok": True, **fields})
                        else:
                            results.append({
                                "index": idx,
                                "id": rid,
                                "ok": False,
                                **fields,
                                "error": str(rec.get("error") or "unhashable"),
                            })
                    except Exception as e:
                        results.append({
                            "index": idx,
                            "id": rid,
                            "ok": False,
                            "smiles": "",
                            "standardized_smiles": "",
                            "hash": "",
                            "error": f"{type(e).__name__}: {e}",
                        })

                _write_json(self, 200, {"results": results})
                return

            # --- Structure ID lookup (smiles.cgi via sidecar acas_server.py) ---
            # Supports:
            #   - Legacy single lookup: { "smiles": "..." } -> { matches:[...], ... }
            #   - Batch lookup: { "rows": [{"id":"...","smiles":"..."}, ...] } -> { items:[...], ... }
            if self.path == "/acas/match":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                rows_in = data.get("rows", None)
                if isinstance(rows_in, list):
                    req_rows = rows_in
                else:
                    req_rows = [{"id": "0", "smiles": (data.get("smiles") or "")}]

                # DB-backed (smiles.cgi): blocked in guest mode.
                sess = getattr(self, "_auth_session", None)
                if str((sess or {}).get("mode") or "") != "user" or not bool((sess or {}).get("db_access")):
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                user = (sess.get("user") or "") if isinstance(sess, dict) else ""
                pw = (sess.get("password") or "") if isinstance(sess, dict) else ""

                inputs: list[dict] = []
                for idx, row in enumerate(req_rows):
                    rid = str(idx)
                    raw = ""
                    try:
                        if isinstance(row, dict):
                            rid = str(row.get("id") or row.get("key") or idx)
                            raw = str(row.get("smiles") or "")
                        else:
                            raw = str(row or "")
                    except Exception:
                        raw = ""
                    smi = sanitize_smiles_ketcher(raw.strip())
                    inputs.append({"id": rid, "smiles": smi})

                # Best-effort: ensure the sidecar is up (it runs in a separate process so
                # Structure ID lookup is never starved by RDKit/SVG work in this server).
                try:
                    if not _acas_is_healthy():
                        _spawn_acas_if_needed()
                except Exception:
                    pass

                payload = {"rows": inputs, "session_key": str((sess or {}).get("sid") or ""), "username": str(user), "password": str(pw)}
                url = f"http://127.0.0.1:{ACAS_PORT}/acas/match"
                try:
                    req = urllib.request.Request(url, method="POST")
                    req.add_header("Content-Type", "application/json")
                    req.add_header("X-MD-Log-Owner", get_log_owner("system"))
                    data_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                    with urllib.request.urlopen(req, data=data_bytes, timeout=2.0) as resp:
                        blob = resp.read()
                    try:
                        parsed = json.loads(blob.decode("utf-8", errors="replace"))
                        if isinstance(parsed, dict) and parsed.get("auth_failed"):
                            _write_json(self, 401, {"ok": False, "error": "Session expired. Please sign in again.", "code": "REMOTE_AUTH_REQUIRED"})
                            return
                    except Exception:
                        pass
                    # Pass-through (already JSON). Keep 200 to simplify frontend logic.
                    self.send_response(200)
                    self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(blob)))
                    self.end_headers()
                    try:
                        self.wfile.write(blob)
                    except Exception:
                        pass
                    return
                except Exception:
                    # Sidecar is starting or temporarily unreachable: keep callers pending
                    # (do NOT show the "smiles.cgi unavailable" message based on local timeouts).
                    items = []
                    for idx, it in enumerate(inputs):
                        smi = str(it.get("smiles") or "")
                        is_pending = bool(smi.strip())
                        items.append(
                            {
                                "index": idx,
                                "id": str(it.get("id") or idx),
                                "smiles": smi,
                                "structure_ids": [],
                                "matches": [],
                                "pending": is_pending,
                                "unavailable": False,
                                "auth_failed": False,
                                "message": "",
                            }
                        )

                    if not isinstance(rows_in, list):
                        only = items[0] if items else {}
                        _write_json(
                            self,
                            200,
                            {
                                "ok": True,
                                "smiles": only.get("smiles", ""),
                                "structure_ids": [],
                                "matches": [],
                                "pending": bool(only.get("pending", False)),
                                "unavailable": False,
                                "auth_failed": False,
                                "message": "",
                            },
                        )
                        return

                    _write_json(
                        self,
                        200,
                        {
                            "ok": True,
                            "unavailable": False,
                            "auth_failed": False,
                            "pending": True,
                            "message": "",
                            "items": items,
                        },
                    )
                    return

            # --- Available assays (distinct protocol/assay(/units) tuples per Structure ID; ACAS DB via get_acas_data.py) ---
            # POST /acas/assay/available/batch  { structure_ids:[...], connect_timeout_s?, statement_timeout_s? }
            if self.path == "/acas/assay/available/batch":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                # DB-backed (ACAS DB): blocked in guest mode.
                sess = getattr(self, "_auth_session", None)
                if str((sess or {}).get("mode") or "") != "user" or not bool((sess or {}).get("db_access")):
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return

                try:
                    ids = _md_extract_structure_ids(data, max_ids=min(500, int(_DB_FETCH_MAX_IDS)))
                except OverflowError as e:
                    _json_error(self, 400, error=str(e), stage="acas/assay/available/batch")
                    return
                except ValueError as e:
                    _json_error(self, 400, error=str(e), stage="acas/assay/available/batch")
                    return

                if not ids:
                    _write_json(self, 200, {"ok": True, "items": []})
                    return

                ct, st = _md_fetch_timeouts_from_request(data)

                try:
                    fetched = _acas_assay_available_fetch_batch(
                        ids,
                        connect_timeout_s=ct,
                        statement_timeout_s=st,
                    )
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="acas/assay/available/batch")
                    return

                items = [{"structure_id": sid, "pairs": fetched.get(sid, [])} for sid in fetched.keys()]
                _write_json(self, 200, {"ok": True, "items": items})
                return

            # --- Assay results (ACAS DB via get_acas_data.py) ---
            # POST /acas/assay/batch  { structure_ids:[...], protocol:"...", assay:"...", connect_timeout_s?, statement_timeout_s? }
            if self.path == "/acas/assay/batch":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                # DB-backed (ACAS DB): blocked in guest mode.
                sess = getattr(self, "_auth_session", None)
                if str((sess or {}).get("mode") or "") != "user" or not bool((sess or {}).get("db_access")):
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return

                try:
                    ids = _md_extract_structure_ids(data, max_ids=min(500, int(_DB_FETCH_MAX_IDS)))
                except OverflowError as e:
                    _json_error(self, 400, error=str(e), stage="acas/assay/batch")
                    return
                except ValueError as e:
                    _json_error(self, 400, error=str(e), stage="acas/assay/batch")
                    return

                protocol = data.get("protocol")
                assay = data.get("assay")
                if protocol is not None and not isinstance(protocol, str):
                    _json_error(self, 400, error="protocol must be a string or null", stage="acas/assay/batch")
                    return
                if assay is not None and not isinstance(assay, str):
                    _json_error(self, 400, error="assay must be a string or null", stage="acas/assay/batch")
                    return
                protocol_s = str(protocol).strip() if isinstance(protocol, str) else None
                assay_s = str(assay).strip() if isinstance(assay, str) else None
                if protocol_s == "":
                    protocol_s = None
                if assay_s == "":
                    assay_s = None

                if not ids:
                    _write_json(self, 200, {"ok": True, "items": [], "protocol": protocol_s or "", "assay": assay_s or ""})
                    return

                # Safety guard: unfiltered batch queries can be extremely large.
                try:
                    if protocol_s is None and assay_s is None and len(ids) > 25:
                        _json_error(self, 400, error="Provide protocol/assay for batch queries (or reduce structure_ids).", stage="acas/assay/batch")
                        return
                except Exception:
                    pass

                ct, st = _md_fetch_timeouts_from_request(data)

                try:
                    fetched = _acas_assay_fetch_batch(
                        ids,
                        protocol=protocol_s,
                        assay=assay_s,
                        connect_timeout_s=ct,
                        statement_timeout_s=st,
                    )
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="acas/assay/batch")
                    return

                # Preserve request order (dedup is done in _acas_assay_fetch_batch).
                items = [{"structure_id": sid, **(fetched.get(sid) or {"calibr_ids": [sid], "results": []})} for sid in fetched.keys()]
                _write_json(self, 200, {"ok": True, "items": items, "protocol": protocol_s or "", "assay": assay_s or ""})
                return

            # --- calculate general properties for molecules ---
            if self.path == "/calc/molecule_props":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                rows = data.get("rows", [])  # [{id, smiles}]
                if not isinstance(rows, list):
                    out = json.dumps({"error": "rows must be an array"}, ensure_ascii=False).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                _fields = data.get("fields", [])
                if not isinstance(_fields, list):
                    _fields = []
                fields = list(dict.fromkeys(_fields))  # unique order-preserving

                items = []
                # Deduplicate by sanitized canonical SMILES to avoid repeated work
                _props_cache = {}
                # Cross-request LRU for properties (canonical sanitized SMILES + fields tuple)
                if not hasattr(self.__class__, "_PROPS_CACHE"):
                    self.__class__._PROPS_CACHE = _LRU(capacity=_parse_int_env('PROPS_CACHE_SIZE', 512))
                _props_lru = self.__class__._PROPS_CACHE
                for row in rows:
                    pid = row.get("id", "") or ""
                    smi = (row.get("smiles") or "").strip()
                    if not smi:
                        items.append({"structure_id": pid, "input_smiles": smi, "error": "empty SMILES"})
                        continue
                    try:
                        key = sanitize_smiles_ketcher(smi)
                        field_key = tuple(fields)
                        glo_key = (key, field_key)
                        hit = _props_lru.get(glo_key)
                        if hit is not None:
                            vals = hit
                        elif key in _props_cache:
                            vals = _props_cache[key]
                        else:
                            # Compute on the sanitized key when available for consistency with the cache
                            vals = props.compute_properties(key or smi, fields)
                            _props_cache[key] = vals
                            try:
                                _props_lru.put(glo_key, vals)
                            except Exception:
                                pass
                        items.append({
                            "structure_id": pid,
                            "input_smiles": smi,
                            "values": vals
                        })
                    except Exception as e:
                        items.append({
                            "structure_id": pid,
                            "input_smiles": smi,
                            "error": f"{type(e).__name__}: {e}"
                        })

                out = json.dumps({"items": items}, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
                return

            # --- classify residue via aa_references.csv ---
            if self.path == "/classify/residue_code":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                if not smi:
                    out = json.dumps({"error": "smiles required"}).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                try:
                    # Cross-request LRU for classification (canonical SMILES -> codes)
                    if not hasattr(self.__class__, "_CLASSIFY_CACHE"):
                        self.__class__._CLASSIFY_CACHE = _LRU(capacity=_parse_int_env('CLASSIFY_CACHE_SIZE', 512))
                    _clu = self.__class__._CLASSIFY_CACHE
                    m = Chem.MolFromSmiles(smi)
                    if not m:
                        out = json.dumps({"one":"", "three":""}).encode("utf-8")
                        self.send_response(200); self._cors()
                        self.send_header("Content-Type", "application/json; charset=utf-8")
                        self.send_header("Content-Length", str(len(out))); self.end_headers()
                        self.wfile.write(out); return
                    can = Chem.MolToSmiles(m, isomericSmiles=True, canonical=True)
                    codes = _clu.get(can)
                    if codes is None:
                        ref = getattr(pepbreak, "AA_REFERENCE_DB", {})
                        hit = ref.get(can)
                        one, three = (hit[0], hit[1]) if hit else ("", "")
                        codes = {"one": one, "three": three}
                        try:
                            _clu.put(can, codes)
                        except Exception:
                            pass
                    out = json.dumps(codes, ensure_ascii=False).encode("utf-8")
                    self.send_response(200); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                except Exception as e:
                    msg = json.dumps({"error": f"{type(e).__name__}: {str(e)}", "trace": _trace_lines()}).encode("utf-8")
                    self.send_response(500); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(msg))); self.end_headers()
                    self.wfile.write(msg); return

            # --- quick residue SVG render ---
            if self.path == "/render/residue_svg":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                atom_label_scale, other_label_scale = _read_label_scales(data)
                # Optional expected CIP from full-molecule context ("R"/"S").
                # Passed through for interface stability; the renderer does not
                # enforce CIP (RDKit stereo overlay decides the shown labels).
                cip = (data.get("cip") or "").strip().upper() if isinstance(data, dict) else ""
                if cip not in ("R", "S"):
                    cip = None
                if not smi:
                    _write_json(self, 400, {"error": "smiles required"})
                    return
                try:
                    svg = residue_svg_enforced(
                        smi,
                        expected_cip=cip,
                        atom_label_scale=atom_label_scale,
                        other_label_scale=other_label_scale,
                    )
                    out = (svg or "").encode("utf-8")
                    try:
                        self.send_response(200); self._cors()
                        self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
                        self.send_header("Content-Length", str(len(out))); self.end_headers()
                        self.wfile.write(out); return
                    except Exception as e:
                        if _is_client_disconnect_exc(e):
                            return
                        try:
                            LOG.exception("/render/residue_svg failed to write response")
                        except Exception:
                            pass
                        return
                except Exception as e:
                    _write_json(self, 500, {"error": f"{type(e).__name__}: {str(e)}", "trace": _trace_lines()})
                    return

            # --- molecule SVG render ---
            if self.path == "/render/molecule_svg":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                atom_label_scale, other_label_scale = _read_label_scales(data)
                try:
                    width = int(data.get("width") or 480)
                    height = int(data.get("height") or 360)
                except Exception:
                    _write_json(self, 400, {"error": "width/height must be integers"})
                    return
                if width < 1 or height < 1:
                    _write_json(self, 400, {"error": "width/height must be >= 1"})
                    return
                if not smi:
                    _write_json(self, 400, {"error": "smiles required"})
                    return
                try:
                    svg = molecule_svg(
                        smi,
                        width=width,
                        height=height,
                        atom_label_scale=atom_label_scale,
                        other_label_scale=other_label_scale,
                    )
                except Exception as e:
                    _write_json(self, 500, {"error": f"{type(e).__name__}: {str(e)}", "trace": _trace_lines()})
                    return

                out = (svg or "").encode("utf-8")
                try:
                    self.send_response(200); self._cors()
                    self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                except Exception as e:
                    if _is_client_disconnect_exc(e):
                        return
                    try:
                        LOG.exception("/render/molecule_svg failed to write response")
                    except Exception:
                        pass
                    return

            # Side-chain replacement (canonical route)
            if self.path == "/assembly/replace_sidechain":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                pep = (data.get("molecule_smiles") or "").strip()
                # Robust position parsing with client-friendly errors
                pos_raw = data.get("position")
                try:
                    pos = int(pos_raw)
                except Exception:
                    msg = {"error": "position must be an integer >= 1"}
                    out = json.dumps(msg, ensure_ascii=False).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                if pos < 1:
                    msg = {"error": "position must be >= 1"}
                    out = json.dumps(msg, ensure_ascii=False).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                res_raw = (data.get("residue_smiles") or "").strip()
                res = sanitize_smiles_ketcher(res_raw)

                # Log edited residue and C-alpha CIP (post-sanitize) for diagnostics
                try:
                    _m_dbg = Chem.MolFromSmiles(res)
                    Chem.AssignStereochemistry(_m_dbg, force=True, flagPossibleStereoCenters=True)
                    _ca_idxs = [a.GetIdx() for a in _m_dbg.GetAtoms() if pepbreak.is_ca(a, _m_dbg)]
                    _ca_cip = (_m_dbg.GetAtomWithIdx(_ca_idxs[0]).GetProp("_CIPCode") if _ca_idxs and _m_dbg.GetAtomWithIdx(_ca_idxs[0]).HasProp("_CIPCode") else None)
                    LOG.debug("[DBG api] residue_smiles(sanitized)=%s  CA_idx=%s  CA_CIP=%s", res, (_ca_idxs[0] if _ca_idxs else None), _ca_cip)
                except Exception as _e:
                    LOG.debug("[DBG api] residue_smiles CIP probe failed: %s: %s", type(_e).__name__, _e)

                want_structs = bool(data.get("structures", True))
                atom_label_scale, other_label_scale = _read_label_scales(data)

                if not pep or not res:
                    msg = {"error": "molecule_smiles, position, and residue_smiles are required"}
                    out = json.dumps(msg).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return

                stage = "assembly"
                updated = None
                try:
                    updated = assembly.surgical_replace_sidechain(pep, pos, res)
                    stage = "annotate"
                    ann, staples = pepbreak.annotate_peptide(updated)

                    residues = [{
                        "pos": r["position"],
                        "one": r["one"],
                        "three": r["three"],
                        "name": r["name"],
                        "smiles": r["smiles"],
                        "smiles_display": r.get("smiles_display", r["smiles"]),
                        "ca_cip": r.get("ca_cip", ""),
                        "mixed": r.get("mixed", r["one"] if (r["one"].rstrip("*") != "X") else r["three"]),
                        "svg": (
                            residue_svg_enforced(
                                r.get("smiles_display", r["smiles"]),
                                r.get("ca_cip"),
                                atom_label_scale=atom_label_scale,
                                other_label_scale=other_label_scale,
                            ) if want_structs else ""
                        )
                    } for r in ann]

                    staples_json = [{
                        "index": i+1,
                        "smiles": s,
                        "svg": (staple_svg(s, atom_label_scale=atom_label_scale, other_label_scale=other_label_scale) if want_structs else "")
                    } for i, s in enumerate(staples or [])]

                    # terminal caps for updated structure
                    try:
                        caps = pepbreak.detect_terminal_caps(updated)
                    except Exception:
                        caps = {"ncap": {"label": "", "smiles": ""}, "ccap": {"label": "", "smiles": ""}}

                    _write_json(self, 200, {
                        "updated_smiles": updated,
                        "annotation": {
                            "structure_id": data.get("structure_id") or data.get("molecule_id") or "",
                            "input_smiles": updated,
                            "residues": residues,
                            "staples": staples_json,
                            "ncap": caps.get("ncap", {}),
                            "ccap": caps.get("ccap", {}),
                            "maxPos": max((r["position"] for r in ann), default=0),
                            "stapleCount": len(staples_json)
                        }
                    })
                    return
                except Exception as e:
                    _json_error(self, 400,
                        error=f"{type(e).__name__}: {e}",
                        stage=stage,
                        context={
                            "structure_id": data.get("structure_id") or data.get("molecule_id") or "",
                            "position": pos,
                            "molecule_smiles": pep,
                            "residue_smiles": res,
                            "updated_smiles": updated
                        }
                    )
                    return
            
            # --- commercial analogs search ---
            if self.path == "/analogs/search":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                atom_label_scale, other_label_scale = _read_label_scales(data)
                # Robust parse of page/per_page
                try:
                    page = int(data.get("page") or 1)
                    per_page = int(data.get("per_page") or 25)
                except Exception:
                    out = json.dumps({"error": "page/per_page must be integers"}, ensure_ascii=False).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                if page < 1:
                    page = 1
                if per_page < 1:
                    per_page = 1
                # Optional clamp via env to prevent very large server-side work
                try:
                    _pp_max = int(str(os.environ.get("ANALOGS_PER_PAGE_MAX", "0")).strip() or "0")
                    if _pp_max > 0 and per_page > _pp_max:
                        per_page = _pp_max
                except Exception:
                    pass

                if not smi:
                    out = json.dumps({"error": "smiles required"}).encode("utf-8")
                    self.send_response(400); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return

                try:
                    result = analogs.search_substructure(smi, page=page, per_page=per_page)

                    # Render SVGs here so the client can show thumbnails immediately.
                    # Reuse the residue renderer; these are free AAs.
                    _svgm = {}
                    def add_svg(entry):
                        try:
                            k = entry.get("smiles", "")
                            if k in _svgm:
                                entry["svg"] = _svgm[k]
                            else:
                                svg = residue_svg_enforced(
                                    k,
                                    atom_label_scale=atom_label_scale,
                                    other_label_scale=other_label_scale,
                                )
                                _svgm[k] = svg
                                entry["svg"] = svg
                        except Exception:
                            entry["svg"] = ""
                        return entry

                    original = add_svg(dict(result.get("original") or {}))
                    hits = [add_svg(dict(h)) for h in (result.get("hits") or [])]

                    out = json.dumps({
                        "original": original,
                        "total": result.get("total", 0),
                        "page": result.get("page", page),
                        "per_page": result.get("per_page", per_page),
                        "hits": hits,
                        "db_mtime": result.get("db_mtime", 0)
                    }, ensure_ascii=False).encode("utf-8")

                    self.send_response(200); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                except FileNotFoundError as e:
                    msg = json.dumps({"error": str(e)}).encode("utf-8")
                    self.send_response(404); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(msg))); self.end_headers()
                    self.wfile.write(msg); return
                except Exception as e:
                    msg = json.dumps({"error": str(e), "trace": traceback.format_exc().splitlines()[-5:]}).encode("utf-8")
                    self.send_response(500); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(msg))); self.end_headers()
                    self.wfile.write(msg); return

            # --- full library listing (with original row) ---
            if self.path == "/analogs/library":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}
                raw = (data.get("smiles") or "").strip()
                smi = sanitize_smiles_ketcher(raw)
                atom_label_scale, other_label_scale = _read_label_scales(data)

                try:
                    result = analogs.full_library(smi)

                    # Attach SVGs as in /analogs/search
                    _svgm = {}
                    def add_svg(entry):
                        try:
                            k = entry.get("smiles", "")
                            if k in _svgm:
                                entry["svg"] = _svgm[k]
                            else:
                                svg = residue_svg_enforced(
                                    k,
                                    atom_label_scale=atom_label_scale,
                                    other_label_scale=other_label_scale,
                                )
                                _svgm[k] = svg
                                entry["svg"] = svg
                        except Exception:
                            entry["svg"] = ""
                        return entry

                    original = add_svg(dict(result.get("original") or {}))
                    _raw_hits = list(result.get("hits") or [])
                    try:
                        _lib_lim = int(str(os.environ.get("ANALOGS_LIBRARY_LIMIT", "0")).strip() or "0")
                        if _lib_lim > 0:
                            _raw_hits = _raw_hits[:_lib_lim]
                    except Exception:
                        pass
                    hits = [add_svg(dict(h)) for h in _raw_hits]

                    out = json.dumps({
                        "original": original,
                        "total": result.get("total", len(hits)),
                        "page": 1,
                        "per_page": len(hits),
                        "hits": hits,
                        "db_mtime": result.get("db_mtime", 0)
                    }, ensure_ascii=False).encode("utf-8")

                    self.send_response(200); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(out))); self.end_headers()
                    self.wfile.write(out); return
                except Exception as e:
                    msg = json.dumps({"error": str(e), "trace": traceback.format_exc().splitlines()[-5:]}).encode("utf-8")
                    self.send_response(500); self._cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(msg))); self.end_headers()
                    self.wfile.write(msg); return

            if self.path == "/annotate":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                data = json.loads(body) if body else {}
                rows = data.get("rows", [])  # [{id, smiles}]
                want_structs = bool(data.get("structures", True))
                atom_label_scale, other_label_scale = _read_label_scales(data)

                results = []
                # Per-request caches to avoid repeating heavy work for identical inputs
                ann_cache = {}
                res_svg_memo = {}
                stp_svg_memo = {}
                for row in rows:
                    pid = row.get("id", "") or ""
                    smi = row.get("smiles", "") or ""
                    if not smi:
                        results.append({"structure_id": pid, "input_smiles": smi,
                                        "error": "empty SMILES"})
                        continue
                    try:
                        # Canonical key for dedupe; fall back to the raw SMILES on errors
                        try:
                            _m_can = Chem.MolFromSmiles(smi)
                            _can = Chem.MolToSmiles(_m_can, isomericSmiles=True, canonical=True) if _m_can else smi
                        except Exception:
                            _can = smi

                        entry = ann_cache.get(_can)
                        if entry is None:
                            # Try cross-request cache first
                            _gkey = ("ann", _can)
                            cached = _ANN_CACHE.get(_gkey)
                            if cached is None:
                                ann, staple_smiles = pepbreak.annotate_peptide(smi)
                                try:
                                    caps = pepbreak.detect_terminal_caps(smi)
                                except Exception:
                                    caps = {"ncap": {"label": "", "smiles": ""}, "ccap": {"label": "", "smiles": ""}}
                                cached = {
                                    "ann": ann,
                                    "staples_raw": list(staple_smiles or []),
                                    "caps": caps,
                                    "maxPos": max((r["position"] for r in ann), default=0),
                                }
                                try:
                                    _ANN_CACHE.put(_gkey, cached)
                                except Exception:
                                    pass
                            ann = cached["ann"]
                            staple_smiles = cached["staples_raw"]

                            # Build residues payload once per unique peptide
                            residues = []
                            for r in ann:
                                sd = r.get("smiles_display", r["smiles"]) 
                                cc = r.get("ca_cip")
                                svg = ""
                                if want_structs:
                                    key = (sd, cc)
                                    if key in res_svg_memo:
                                        svg = res_svg_memo[key]
                                    else:
                                        try:
                                            svg = residue_svg_enforced(
                                                sd,
                                                cc,
                                                atom_label_scale=atom_label_scale,
                                                other_label_scale=other_label_scale,
                                            )
                                        except Exception:
                                            svg = ""
                                        res_svg_memo[key] = svg
                                residues.append({
                                    "pos": r["position"],
                                    "one": r["one"],
                                    "three": r["three"],
                                    "name": r["name"],
                                    "smiles": r["smiles"],
                                    "smiles_display": sd,
                                    "ca_cip": r.get("ca_cip", ""),
                                    "mixed": r.get("mixed", r["one"] if (r["one"].rstrip("*") != "X") else r["three"]),
                                    "svg": svg
                                })

                            # Staples payload
                            staples = []
                            for i, s in enumerate(staple_smiles or [], start=1):
                                svg = ""
                                if want_structs:
                                    if s in stp_svg_memo:
                                        svg = stp_svg_memo[s]
                                    else:
                                        try:
                                            svg = staple_svg(
                                                s,
                                                atom_label_scale=atom_label_scale,
                                                other_label_scale=other_label_scale,
                                            )
                                        except Exception:
                                            svg = ""
                                        stp_svg_memo[s] = svg
                                staples.append({
                                    "index": i,
                                    "smiles": s,
                                    "svg": svg
                                })

                            # terminal caps (N- and C-termini)
                            caps = cached.get("caps", {"ncap": {"label": "", "smiles": ""}, "ccap": {"label": "", "smiles": ""}})

                            entry = {
                                "residues": residues,
                                "staples": staples,
                                "caps": caps,
                                "maxPos": int(cached.get("maxPos", max((r["position"] for r in ann), default=0))),
                                "stapleCount": len(staples),
                            }
                            ann_cache[_can] = entry

                        results.append({
                            "structure_id": pid,
                            "input_smiles": smi,
                            "residues": entry["residues"],
                            "staples": entry["staples"],
                            "ncap": entry["caps"].get("ncap", {}),
                            "ccap": entry["caps"].get("ccap", {}),
                            "maxPos": entry["maxPos"],
                            "stapleCount": entry["stapleCount"],
                        })
                    except Exception as e:
                        results.append({
                            "structure_id": pid,
                            "input_smiles": smi,
                            "error": f"{type(e).__name__}: {e}",
                            "trace": _trace_lines(),
                            "stage": "annotate_peptide",
                        })

                out = json.dumps({"items": results}, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
                return

            # --- well identifier resolution (identifier -> structure_id/smiles) ---
            if self.path == "/well_data/resolve_identifiers":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                raw_ids = data.get("identifiers", data.get("ids", data.get("queries", [])))
                if isinstance(raw_ids, str):
                    raw_ids = [raw_ids]
                if not isinstance(raw_ids, list):
                    _json_error(self, 400, error="identifiers must be an array of strings", stage="well_data/resolve_identifiers")
                    return

                # Credentials are stored server-side in the session.
                sess = getattr(self, "_auth_session", None)
                user = (sess.get("user") or "") if isinstance(sess, dict) else ""
                pw = (sess.get("password") or "") if isinstance(sess, dict) else ""

                try:
                    ids = [str(x or "").strip() for x in raw_ids]
                    ids = [x for x in ids if x]
                except Exception:
                    ids = []

                if not ids:
                    _write_json(self, 200, {"ok": True, "items": [], "stats": {"input": 0, "resolved": 0, "not_found": 0, "results": 0}})
                    return

                try:
                    items = _well_data_resolve_identifiers(ids, user=str(user), password=str(pw))
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="well_data/resolve_identifiers")
                    return

                try:
                    resolved = sum(1 for it in (items or []) if it and isinstance(it, dict) and (it.get("results") or []))
                    not_found = sum(1 for it in (items or []) if it and isinstance(it, dict) and not (it.get("results") or []))
                    results_total = sum(len((it.get("results") or [])) for it in (items or []) if it and isinstance(it, dict))
                except Exception:
                    resolved = 0
                    not_found = 0
                    results_total = 0
                _write_json(self, 200, {"ok": True, "items": items, "stats": {"input": len(ids), "resolved": resolved, "not_found": not_found, "results": results_total}})
                return

            # --- PubChem lookup fallback (identifier/query -> candidate smiles) ---
            if self.path == "/pubchem/lookup":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                raw_q = data.get("queries", data.get("identifiers", data.get("ids", [])))
                if isinstance(raw_q, str):
                    raw_q = [raw_q]
                if not isinstance(raw_q, list):
                    _json_error(self, 400, error="queries must be an array of strings", stage="pubchem/lookup")
                    return

                raw_max = data.get("max_candidates", data.get("maxCandidates", None))
                try:
                    max_candidates = int(raw_max) if raw_max is not None else int(_PUBCHEM_LOOKUP_MAX_CANDIDATES)
                except Exception:
                    max_candidates = int(_PUBCHEM_LOOKUP_MAX_CANDIDATES)
                max_candidates = max(1, min(10, max_candidates))

                try:
                    queries = [str(x or "").strip() for x in raw_q]
                    queries = [x for x in queries if x]
                except Exception:
                    queries = []

                if not queries:
                    _write_json(
                        self,
                        200,
                        {
                            "ok": True,
                            "items": [],
                            "stats": {
                                "input": 0,
                                "resolved": 0,
                                "ambiguous": 0,
                                "not_found": 0,
                                "errors": 0,
                                "worst_throttle_status": "Green",
                            },
                        },
                        extra_headers={"Cache-Control": "no-store"},
                    )
                    return

                try:
                    out = _pubchem_lookup_candidates(queries, max_candidates=max_candidates)
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="pubchem/lookup")
                    return

                _write_json(
                    self,
                    200,
                    {
                        "ok": True,
                        "items": out.get("items") if isinstance(out, dict) else [],
                        "stats": out.get("stats") if isinstance(out, dict) else {},
                    },
                    extra_headers={"Cache-Control": "no-store"},
                )
                return

            # --- well registration data (Structure ID -> lots) ---
            if self.path == "/well_data/batch":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                try:
                    ids = _md_extract_structure_ids(data, max_ids=int(_DB_FETCH_MAX_IDS))
                except OverflowError as e:
                    _json_error(self, 400, error=str(e), stage="well_data/batch")
                    return
                except ValueError as e:
                    _json_error(self, 400, error=str(e), stage="well_data/batch")
                    return

                # Credentials are stored server-side in the session.
                sess = getattr(self, "_auth_session", None)
                user = (sess.get("user") or "") if isinstance(sess, dict) else ""
                pw = (sess.get("password") or "") if isinstance(sess, dict) else ""

                if not ids:
                    _write_json(self, 200, {"ok": True, "items": []})
                    return

                try:
                    rows_by = _well_data_fetch_rows(ids, user=str(user), password=str(pw))
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="well_data/batch")
                    return

                # Preserve request order (dedup is done in _well_data_fetch_rows).
                items = [{"structure_id": sid, "rows": rows_by.get(sid, [])} for sid in rows_by.keys()]
                _write_json(self, 200, {"ok": True, "items": items})
                return

            # --- CMG inventory (calibr_location.cgi; Structure ID -> vial locations) ---
            if self.path == "/inventory/batch":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return

                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                except Exception:
                    length = 0
                # Guard against accidental huge payloads (the UI batches; keep server safe).
                if length <= 0 or length > 2_000_000:
                    _drain_body()
                    _json_error(self, 400, error="Invalid request size", stage="inventory/batch")
                    return

                body = self.rfile.read(length).decode("utf-8", errors="replace")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                try:
                    ids = _md_extract_structure_ids(data, max_ids=int(_DB_FETCH_MAX_IDS))
                except OverflowError as e:
                    _json_error(self, 400, error=str(e), stage="inventory/batch")
                    return
                except ValueError as e:
                    _json_error(self, 400, error=str(e), stage="inventory/batch")
                    return

                sess = getattr(self, "_auth_session", None)
                user = (sess.get("user") or "") if isinstance(sess, dict) else ""
                pw = (sess.get("password") or "") if isinstance(sess, dict) else ""
                sid_key = (sess.get("sid") or "") if isinstance(sess, dict) else ""

                if not ids:
                    _write_json(self, 200, {"ok": True, "items": [], "stats": {"input": 0, "cached": 0, "fetched": 0}})
                    return

                # Stats: how many were served from cache vs fetched.
                cached = 0
                try:
                    for x in ids:
                        if _inventory_cache_get(str(x or "").strip()) is not None:
                            cached += 1
                except Exception:
                    cached = 0

                try:
                    rows_by = _inventory_fetch_rows(ids, user=str(user), password=str(pw), session_key=str(sid_key))
                except Exception as e:
                    _json_error(self, 500, error=f"{type(e).__name__}: {e}", stage="inventory/batch")
                    return

                items = [{"structure_id": sid, "rows": rows_by.get(sid, [])} for sid in rows_by.keys()]
                _write_json(
                    self,
                    200,
                    {"ok": True, "items": items, "stats": {"input": len(ids), "cached": int(cached), "fetched": int(max(0, len(ids) - cached))}},
                )
                return

            # --- CAS SciFinder Info (CAS Integration API; SMILES -> SciFinder links) ---
            if self.path == "/cas/scifinder":
                sess0 = getattr(self, "_auth_session", None)
                if str((sess0 or {}).get("mode") or "") != "user" or not bool((sess0 or {}).get("db_access")):
                    _drain_body()
                    _write_json(self, 403, {"ok": False, "error": "Data unavailable in the guest mode", "code": "GUEST_MODE"})
                    return
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length > 2_000_000:
                    _drain_body()
                    _json_error(self, 413, error="Request too large", stage="cas/scifinder")
                    return
                body = self.rfile.read(length).decode("utf-8")
                try:
                    data = json.loads(body) if body else {}
                except Exception:
                    data = {}

                raw_smiles = data.get("smiles", data.get("smiles_string", data.get("smilesString", "")))
                if raw_smiles is None:
                    raw_smiles = ""
                if not isinstance(raw_smiles, str):
                    _json_error(self, 400, error="smiles must be a string", stage="cas/scifinder")
                    return
                smiles = str(raw_smiles or "").strip()

                try:
                    import cas_scifinder_lookup as caslk

                    result = caslk.lookup_scifinder_info(smiles)
                except Exception as e:
                    # Never crash the UI over CAS/network issues; present a stable error payload.
                    _write_json(
                        self,
                        200,
                        {"ok": True, "status": "error", "normalized_smiles": "", "hits": [], "error": f"{type(e).__name__}: {e}"},
                    )
                    return

                try:
                    out = {"ok": True}
                    if isinstance(result, dict):
                        out.update(result)
                    else:
                        out.update({"status": "error", "normalized_smiles": "", "hits": [], "error": "CAS info request error"})
                except Exception:
                    out = {"ok": True, "status": "error", "normalized_smiles": "", "hits": [], "error": "CAS info request error"}
                _write_json(self, 200, out)
                return

            # Unknown endpoint
            _drain_body()
            self.send_response(404)
            self._cors()
            self.end_headers()
        except Exception as e:
            msg = json.dumps({"error": str(e)}).encode("utf-8")
            self.send_response(500)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)

def run(host="127.0.0.1", port=8765):
    # Ensure the Structure ID sidecar is running (best-effort, non-fatal).
    try:
        if SPAWN_ACAS:
            if not _acas_is_healthy():
                _spawn_acas_if_needed()
    except Exception:
        pass

    _spawn_analogs_preloader_if_needed()
    httpd = ThreadingHTTPServer((host, int(port)), Handler)
    try:
        actual_port = int(httpd.server_address[1])
    except Exception:
        actual_port = int(port)
    print(f"Molecular Designer API + UI at http://{host}:{actual_port}  |  UI: /   Ketcher: /ketcher/   (close this window to stop)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()

# ---------------- Structure ID sidecar subprocess mgmt ----------------
# This runs `acas_server.py` (smiles.cgi-oriented) in a separate process so
# Structure ID lookups are not starved by CPU-heavy RDKit/SVG work here.
def _clamp_port(value: int, fallback: int) -> int:
    try:
        n = int(value)
    except Exception:
        n = int(fallback)
    if n < 1 or n > 65535:
        return int(fallback)
    return int(n)


SPAWN_ACAS = _cfg_bool("server", "spawn_acas", True, env_names=("SPAWN_ACAS",))
ACAS_PORT = _clamp_port(
    _cfg_int("server", "acas_port", 8691, env_names=("ACAS_PORT",), minimum=1, maximum=65535),
    8691,
)
PRELOAD_ANALOGS = _cfg_bool("server", "preload_analogs", True, env_names=("PRELOAD_ANALOGS",))
SMILES_CGI_CACHE_SIZE = max(1, _cfg_int("structure_id", "smiles_cgi_cache_size", 4096, env_names=("SMILES_CGI_CACHE_SIZE",), minimum=1))
_ACAS_PROC = None
_ACAS_WATCHER = None

def _acas_server_path() -> str:
    here = Path(__file__).resolve().parent
    return str(here / "acas_server.py")

def _start_acas_once() -> subprocess.Popen:
    exe = sys.executable or "python"
    env = os.environ.copy()
    env.setdefault("ACAS_PORT", str(ACAS_PORT))
    # Keep sidecar aligned with this server's smiles.cgi settings (if the main
    # process is using defaults, also pass defaults to the child explicitly).
    try:
        env.setdefault("SMILES_CGI_URL", SMILES_CGI_URL)
        env.setdefault("SMILES_CGI_BATCH_SIZE", str(int(_parse_int_env("SMILES_CGI_BATCH_SIZE", 50))))
        env.setdefault("SMILES_CGI_CACHE_SIZE", str(int(SMILES_CGI_CACHE_SIZE)))
    except Exception:
        pass
    cmd = [exe, "--mode", "acas"] if getattr(sys, "frozen", False) else [exe, "-u", _acas_server_path()]
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
    )
    return proc

def _watch_acas():
    global _ACAS_PROC
    backoff = 0.5
    while True:
        try:
            p = _ACAS_PROC
            if p is None or p.poll() is not None:
                _ACAS_PROC = _start_acas_once()
                backoff = 0.5
            for _ in range(10):
                time.sleep(0.5)
                if _ACAS_PROC is None:
                    break
            if _ACAS_PROC and _ACAS_PROC.poll() is not None:
                time.sleep(min(5.0, backoff))
                backoff = min(5.0, backoff * 2)
        except Exception:
            time.sleep(1.0)

def _spawn_acas_if_needed():
    global _ACAS_WATCHER, _ACAS_PROC
    try:
        if _ACAS_WATCHER and _ACAS_WATCHER.is_alive():
            return
    except Exception:
        pass
    _ACAS_PROC = _start_acas_once()
    t = threading.Thread(target=_watch_acas, name="acas-watch", daemon=True)
    t.start()
    _ACAS_WATCHER = t

def _acas_is_healthy(timeout: float = 0.5) -> bool:
    """Quick probe for an already-running Structure ID sidecar."""
    try:
        url = f"http://127.0.0.1:{ACAS_PORT}/health"
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status) == 200
    except Exception:
        return False

# ---------------- Analogs DB preloader (background) ----------------
_ANALOGS_PRELOAD_THREAD = None

def _preload_analogs_work():
    try:
        t0 = time.time()
        # Preload the amino-acid database and build substructure index.
        # No throttling by design; optimized for fastest warmup. Runs once.
        try:
            # internal cache object; safe to call ensure() directly
            analogs._CACHE.ensure()  # type: ignore[attr-defined]
        except Exception:
            # Fallback: trigger via a no-op search (still builds cache)
            try:
                analogs.search_substructure("C", page=1, per_page=1)
            except Exception:
                pass

        dt = time.time() - t0
        # Snapshot counts for logs (best-effort; fields are internal)
        try:
            cache = getattr(analogs, "_CACHE", None)
            rows = int(len(getattr(cache, "rows", []) or [])) if cache is not None else 0
            lib_n = int(len(getattr(cache, "idx_to_row", []) or [])) if cache is not None else 0
        except Exception:
            rows = 0; lib_n = 0
        LOG.info("Analogs DB preloaded in %.2fs | rows=%s | lib_mols=%s", dt, rows, lib_n)
    except Exception as e:
        try:
            LOG.exception("Analogs preload failed: %s", e)
        except Exception:
            pass

def _spawn_analogs_preloader_if_needed():
    if not PRELOAD_ANALOGS:
        return
    global _ANALOGS_PRELOAD_THREAD
    try:
        if _ANALOGS_PRELOAD_THREAD and _ANALOGS_PRELOAD_THREAD.is_alive():
            return
    except Exception:
        pass
    t = threading.Thread(target=_preload_analogs_work, name="analogs-preload", daemon=True)
    t.start()
    _ANALOGS_PRELOAD_THREAD = t

def _cli_get_value(args: list[str], names: tuple[str, ...]) -> Optional[str]:
    for i, a in enumerate(args):
        if a in names:
            if i + 1 < len(args):
                return args[i + 1]
            continue
        for n in names:
            prefix = n + "="
            if a.startswith(prefix):
                return a[len(prefix) :]
    return None


def _parse_host_port_from_cli(args: list[str]) -> tuple[str, int]:
    host_cli = _cli_get_value(args, ("--host", "--bind"))
    port_cli = _cli_get_value(args, ("--port", "-p"))
    host = _cfg_str("server", "host", "127.0.0.1", env_names=("MOLDES_HOST",), cli_value=host_cli)
    port = _cfg_int(
        "server",
        "port",
        8765,
        env_names=("MOLDES_PORT",),
        cli_value=port_cli,
        minimum=1,
        maximum=65535,
    )
    return host, _clamp_port(port, 8765)


__all__ = [name for name in globals() if not name.startswith("__")]
