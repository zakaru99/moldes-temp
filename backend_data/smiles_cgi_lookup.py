# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

import csv
import io
import json
import os
import sys
import getpass
from html.parser import HTMLParser
from typing import Dict, List, Optional, Sequence
from urllib.parse import urlparse

import requests

DEFAULT_SMILES_URL = "http://informatics.calibr.local/cgi-bin/smiles.cgi"


class _SmilesResultTableParser(HTMLParser):
    """Parse the result table from exact SMILES search HTML."""

    def __init__(self) -> None:
        super().__init__()
        self.in_table = False
        self.in_tbody = False
        self.in_th = False
        self.in_td = False
        self.current_cell_parts: List[str] = []
        self.headers: List[str] = []
        self.current_row: List[str] = []
        self.rows: List[List[str]] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        tag_l = tag.lower()
        attrs_dict = dict(attrs)

        if tag_l == "table":
            class_attr = attrs_dict.get("class", "")
            classes = {c.strip() for c in class_attr.split()} if class_attr else set()
            if "data_table" in classes:
                self.in_table = True
        elif not self.in_table:
            return
        elif tag_l == "thead":
            # nothing specific needed; headers detected via <th>
            return
        elif tag_l == "tbody":
            self.in_tbody = True
        elif tag_l == "th":
            self.in_th = True
            self.current_cell_parts = []
        elif tag_l == "td":
            self.in_td = True
            self.current_cell_parts = []

    def handle_data(self, data: str) -> None:
        if not self.in_table:
            return
        if self.in_th or self.in_td:
            self.current_cell_parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l == "th" and self.in_th:
            text = "".join(self.current_cell_parts).strip()
            self.headers.append(text)
            self.in_th = False
            self.current_cell_parts = []
        elif tag_l == "td" and self.in_td:
            text = "".join(self.current_cell_parts).replace("\xa0", " ").strip()
            self.current_row.append(text)
            self.in_td = False
            self.current_cell_parts = []
        elif tag_l == "tr" and self.in_table and self.in_tbody:
            if self.current_row:
                self.rows.append(self.current_row)
                self.current_row = []
        elif tag_l == "tbody":
            self.in_tbody = False
        elif tag_l == "table" and self.in_table:
            self.in_table = False


def _parse_smiles_html_table(html: str) -> List[Dict[str, str]]:
    """Extract rows from the result <table class=\"data_table\"> in HTML."""
    parser = _SmilesResultTableParser()
    parser.feed(html)

    # Normalize headers similarly to ACAS: lowercase with underscores.
    norm_headers: List[str] = []
    for h in parser.headers:
        key = h.strip().lower().replace(" ", "_") if h else ""
        if key:
            norm_headers.append(key)

    rows: List[Dict[str, str]] = []
    for row_cells in parser.rows:
        if not norm_headers:
            break
        # Truncate or pad row to match header length.
        cells = row_cells[: len(norm_headers)]
        if len(cells) < len(norm_headers):
            cells = cells + [""] * (len(norm_headers) - len(cells))
        row_dict = {h: (v if v is not None else "") for h, v in zip(norm_headers, cells)}
        rows.append(row_dict)

    return rows


def _is_login_url(url: str) -> bool:
    try:
        return "login.cgi" in urlparse(url).path.lower()
    except Exception:
        return False


def _login(session: requests.Session, *, base_url: str, timeout: float, username: str, password: str) -> None:
    """
    Perform a login to calibr-informatics.scripps.edu and store the resulting cookie in the session.

    The login form expects:
      - Login
      - Password
      - .submit (present)

    It is typically reached via redirect from smiles.cgi:
      /cgi-bin/login.cgi?back=<encoded smiles.cgi url>
    """
    if not username or not password:
        raise RuntimeError("Missing username or password for SMILES CGI login.")

    # Hit the SMILES URL once to obtain the correct login.cgi?back=... action URL.
    try:
        r0 = session.get(base_url, timeout=timeout, allow_redirects=True)
    except requests.RequestException as err:
        raise RuntimeError(f"Could not reach SMILES CGI for login: {err}") from err

    login_url = r0.url
    if not _is_login_url(login_url):
        # Already authenticated.
        return

    try:
        resp = session.post(
            login_url,
            data={"Login": username, "Password": password, ".submit": "Submit"},
            timeout=timeout,
            allow_redirects=True,
        )
    except requests.RequestException as err:
        raise RuntimeError(f"Login request failed: {err}") from err

    if resp.status_code != 200:
        raise RuntimeError(f"Login returned HTTP {resp.status_code}. URL: {resp.url}")

    if _is_login_url(resp.url):
        raise RuntimeError("Authentication failed (still on login page). Check username/password.")


def _csv_text_without_leading_dot_line(text: str) -> str:
    """
    smiles.cgi 'download' responses begin with a single '.' line before the CSV header.
    Strip that sentinel so csv.DictReader sees the real header.
    """
    raw_lines = (text or "").splitlines()
    i = 0
    while i < len(raw_lines) and raw_lines[i].strip() == ".":
        i += 1
    return "\n".join(raw_lines[i:])


def _parse_smiles_csv(text: str) -> List[Dict[str, str]]:
    cleaned = _csv_text_without_leading_dot_line(text)
    reader = csv.DictReader(io.StringIO(cleaned))
    rows: List[Dict[str, str]] = []
    for row in reader:
        if not row or not any((v or "").strip() for v in row.values() if v is not None):
            continue
        normalized_row: Dict[str, str] = {}
        for raw_key, value in row.items():
            if raw_key is None:
                continue
            key = raw_key.strip().lower().replace(" ", "_")
            normalized_row[key] = value if value is not None else ""
        rows.append(normalized_row)
    return rows


def fetch_exact_smiles_hits(
    smiles_list: Sequence[str],
    *,
    base_url: str = DEFAULT_SMILES_URL,
    timeout: float = 30.0,
    username: Optional[str] = None,
    password: Optional[str] = None,
    download: bool = False,
    session: Optional[requests.Session] = None,
) -> List[Dict[str, str]]:
    """
    Perform an exact SMILES search using smiles.cgi and return hits as dicts.

    This reproduces the behavior of the web form at:
        http://informatics.calibr.local/cgi-bin/smiles.cgi

    It sends a POST with:
        - search: newline-separated SMILES strings (and optional extra columns)
        - all checkboxes left unchecked (default behavior)
        - HTML submit by default; CSV download when download=True
    """
    cleaned_smiles = [s for s in (smiles_list or []) if str(s).strip()]
    if not cleaned_smiles:
        raise ValueError("At least one non-empty SMILES string is required.")

    search_payload = "\n".join(cleaned_smiles)

    # Reproduce the form submission as closely as practical. We omit all
    # checkbox fields to keep them "blank" (unchecked), and include the
    # .cgifields entries and debug as seen in the HTML.
    form_fields: List[tuple[str, str]] = []
    form_fields.append(("search", search_payload))
    form_fields.append(("debug", ""))
    for name in (
        "count",
        "internal",
        "keepone",
        "render",
        "skip",
        "skip_found",
        "strip",
        "strip_2nd",
        "translate",
        "vials",
    ):
        form_fields.append((".cgifields", name))
    # Submit button: either normal HTML output or CSV download.
    if download:
        form_fields.append(("download", "download"))
    else:
        form_fields.append((".submit", "Submit"))

    s = session or requests.Session()

    try:
        resp = s.post(base_url, data=form_fields, timeout=timeout, allow_redirects=True)
    except requests.RequestException as err:
        raise RuntimeError(f"Request to SMILES search failed: {err}") from err

    if resp.status_code != 200:
        raise RuntimeError(
            f"SMILES search returned HTTP {resp.status_code}. URL: {resp.url}"
        )

    # If we got redirected back to login, try to authenticate once (when credentials are provided).
    if _is_login_url(resp.url):
        if not (username and password):
            raise RuntimeError(
                "Authentication is required to access SMILES search. "
                "Re-run this script with --user, or set ACAS_LOGIN / ACAS_PASSWORD."
            )
        _login(s, base_url=base_url, timeout=timeout, username=username, password=password)
        try:
            resp = s.post(base_url, data=form_fields, timeout=timeout, allow_redirects=True)
        except requests.RequestException as err:
            raise RuntimeError(f"Request to SMILES search failed after login: {err}") from err
        if resp.status_code != 200:
            raise RuntimeError(
                f"SMILES search returned HTTP {resp.status_code}. URL: {resp.url}"
            )
        if _is_login_url(resp.url):
            raise RuntimeError("Authentication required for SMILES search, but login did not succeed.")

    # Expect HTML with a data_table; parse it.
    text_preview = resp.text.lstrip()[:256]
    if not text_preview.startswith("<"):
        # CSV (download mode) or other non-HTML output.
        return _parse_smiles_csv(resp.text)

    return _parse_smiles_html_table(resp.text)


def group_unique_structure_ids(
    hits: Sequence[Dict[str, str]],
    *,
    key_field: str = "user_data",
    fallback_field: str = "query",
) -> Dict[str, List[str]]:
    """
    Reduce raw hits into a mapping from input key -> unique structure_id list.

    When a second input column is provided to smiles.cgi (tab-separated), the
    output includes a "User Data" column which becomes `user_data` here (after
    normalization). This function groups by that column when present.

    For inputs without user_data, groups by the raw query string.
    """
    out: Dict[str, List[str]] = {}
    seen: Dict[str, set] = {}
    for h in hits or []:
        key = (h.get(key_field) or "").strip() or (h.get(fallback_field) or "").strip()
        if not key:
            continue
        sid = (h.get("structure_id") or "").strip()
        if key not in out:
            out[key] = []
            seen[key] = set()
        if sid and sid not in seen[key]:
            out[key].append(sid)
            seen[key].add(sid)
    return out


def _print_usage() -> None:
    script = sys.argv[0] or "smiles_cgi_lookup.py"
    msg = (
        f"Usage:\n"
        f"  python {script} <SMILES> [<SMILES> ...] [--file PATH] [--user USERNAME]\n\n"
        f"Examples:\n"
        f"  python {script} \"N[C@@H]1CS(=O)(C[C@H]1S(=O)(C2=CC=CS2)=O)=O\"\n"
        f"  python {script} --file smiles_list.txt\n"
        f"  python {script} \"SMILES1\" \"SMILES2\" --user your_scripps_username\n"
        f"\n"
        f"Authentication:\n"
        f"  - Use --user USERNAME to be prompted for your password securely, or\n"
        f"  - Set ACAS_LOGIN and ACAS_PASSWORD environment variables, or\n"
        f"  - Set ACAS_PASSWORD and omit --user to use environment defaults.\n"
    )
    sys.stderr.write(msg)


def main(argv: Optional[List[str]] = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    smiles_args: List[str] = []
    file_path: Optional[str] = None
    username: Optional[str] = None

    it = iter(argv)
    for token in it:
        if token == "--file":
            try:
                file_path = next(it)
            except StopIteration:
                sys.stderr.write("Error: --file requires a path.\n")
                return 1
        elif token == "--user":
            try:
                username = next(it)
            except StopIteration:
                sys.stderr.write("Error: --user requires a username value.\n")
                return 1
        elif token in ("-h", "--help"):
            _print_usage()
            return 0
        elif token.startswith("--"):
            sys.stderr.write(f"Error: unknown option '{token}'.\n")
            _print_usage()
            return 1
        else:
            smiles_args.append(token)

    if file_path:
        try:
            with open(file_path, "r", encoding="utf-8") as handle:
                for line in handle:
                    line = line.rstrip("\n")
                    if line.strip():
                        smiles_args.append(line)
        except OSError as err:
            sys.stderr.write(f"Error reading SMILES file '{file_path}': {err}\n")
            return 1

    if not smiles_args:
        _print_usage()
        return 1

    if username is None:
        username = os.environ.get("ACAS_LOGIN") or os.environ.get("ACAS_USER")

    password = os.environ.get("ACAS_PASSWORD")
    if username and not password:
        try:
            password = getpass.getpass(f"Password for {username}: ")
        except (EOFError, KeyboardInterrupt):
            sys.stderr.write("\nAborted.\n")
            return 1

    try:
        rows = fetch_exact_smiles_hits(
            smiles_args,
            username=username,
            password=password,
        )
    except Exception as err:
        sys.stderr.write(f"Error: {err}\n")
        return 1

    json.dump(rows, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())