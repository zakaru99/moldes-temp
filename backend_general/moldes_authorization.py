# MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
moldes_authorization.py
======================

Server-side authorization helpers for Molecular Designer.

This module verifies Calibr wiki credentials against the ACAS login gate:
  http://informatics.calibr.local/cgi-bin/login.cgi

It is intentionally stdlib-only and returns success only when the response
does not look like the login form and indicates a post-login session.
"""

from __future__ import annotations

import http.cookiejar
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import HTTPCookieProcessor, Request, build_opener

from md_configuration import resolve_string


DEFAULT_LOGIN_URL = resolve_string(
    "auth",
    "login_url",
    "http://informatics.calibr.local/cgi-bin/login.cgi",
    env_names=("MOLDES_LOGIN_URL",),
)

# Optional defaults for local development. Prefer environment variables in shared deployments:
#   - MOLDES_DEFAULT_USERNAME / MOLDES_DEFAULT_PASSWORD
#   - DEFAULT_USERNAME / DEFAULT_PASSWORD (legacy)
DEFAULT_USERNAME = resolve_string(
    "auth",
    "default_username",
    "",
    env_names=("MOLDES_DEFAULT_USERNAME", "DEFAULT_USERNAME"),
    allow_empty=True,
)
DEFAULT_PASSWORD = resolve_string(
    "auth",
    "default_password",
    "",
    env_names=("MOLDES_DEFAULT_PASSWORD", "DEFAULT_PASSWORD"),
    allow_empty=True,
)


class LoginCgiError(RuntimeError):
    pass


class LoginCgiNetworkError(LoginCgiError):
    pass


class LoginCgiAuthError(LoginCgiError):
    pass


_WARNED_INSECURE_LOGIN_URL = False


def _looks_like_login_form(html: str) -> bool:
    low = (html or "").lower()
    return (
        "<form" in low
        and ('name="login"' in low or "name='login'" in low)
        and (
            'type="password"' in low
            or "type='password'" in low
            or 'name="password"' in low
            or "name='password'" in low
        )
    )


def verify_login_cgi(
    username: str,
    password: str,
    *,
    login_url: str = DEFAULT_LOGIN_URL,
    timeout_s: float = 10.0,
    user_agent: str = "MolecularDesigner (urllib)",
) -> None:
    """
    Verify ACAS wiki credentials against login.cgi.

    Returns on success; raises a LoginCgi*Error on failure.
    """
    u = (username or "").strip()
    p = password or ""
    if not u:
        raise LoginCgiAuthError("Username is required.")
    if not p:
        raise LoginCgiAuthError("Password is required.")
    if not login_url:
        raise LoginCgiError("login.cgi URL is not configured.")

    global _WARNED_INSECURE_LOGIN_URL
    try:
        scheme = (urlparse(login_url).scheme or "").lower()
        if scheme and scheme != "https" and not _WARNED_INSECURE_LOGIN_URL:
            _WARNED_INSECURE_LOGIN_URL = True
    except Exception:
        pass

    stage = "initializing"
    cj = http.cookiejar.CookieJar()
    opener = build_opener(HTTPCookieProcessor(cj))
    try:
        stage = "requesting login page"
        get_req = Request(login_url, method="GET")
        get_req.add_header("User-Agent", user_agent)
        with opener.open(get_req, timeout=timeout_s) as resp:
            get_code = int(resp.getcode() or 0)
            get_preview = resp.read(16384).decode("utf-8", errors="replace")

        if get_code and get_code >= 400:
            raise LoginCgiNetworkError(
                f"login.cgi returned HTTP {get_code}. Are you connected to the Calibr VPN / internal network?"
            )
        if not _looks_like_login_form(get_preview):
            raise LoginCgiNetworkError(
                "login.cgi did not look like a login form. Are you connected to the Calibr VPN / internal network?"
            )

        stage = "posting credentials"
        data = urlencode({"Login": u, "Password": p, ".submit": "Submit"}).encode("utf-8")
        post_req = Request(login_url, data=data, method="POST")
        post_req.add_header("Content-Type", "application/x-www-form-urlencoded")
        post_req.add_header("User-Agent", user_agent)
        with opener.open(post_req, timeout=timeout_s) as resp:
            code = int(resp.getcode() or 0)
            preview = resp.read(16384).decode("utf-8", errors="replace")
    except HTTPError as err:
        if stage == "requesting login page":
            raise LoginCgiNetworkError(
                f"login.cgi request failed with HTTP {err.code}. Are you connected to the Calibr VPN / internal network?"
            ) from err
        raise LoginCgiAuthError(f"Login failed with HTTP {err.code}. Check username/password.") from err
    except URLError as err:
        raise LoginCgiNetworkError(
            f"Request failed while {stage}. Are you connected to the Calibr VPN / internal network? ({err})"
        ) from err
    except LoginCgiError:
        raise
    except Exception as err:
        raise LoginCgiError(f"Request failed while {stage}: {err}") from err

    if code and code >= 400:
        raise LoginCgiAuthError(f"Login failed with HTTP {code}. Check username/password.")

    if _looks_like_login_form(preview):
        raise LoginCgiAuthError("Login appears to have failed (still on a login page).")

    cookie_list = list(cj)
    has_session_cookie = bool(cookie_list)
    has_logout_marker = "logout" in (preview or "").lower()
    if not has_session_cookie and not has_logout_marker:
        raise LoginCgiAuthError(
            "Login response did not look like the login form, but also did not set cookies or contain a post-login marker."
        )