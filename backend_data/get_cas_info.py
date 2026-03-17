# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
CAS SciFinder lookup helper (CAS Integration API + RDKit Tanimoto).

This script is meant to be a small, command-line friendly bridge between:

- A SMILES string you have on disk (one per line in a `.smi` file), and
- A SciFinder-n web page you can open for the best-matching CAS Substance.

What the script does
--------------------
For each non-empty line in the input file:

1. **Parse the SMILES with RDKit**
   - If the SMILES cannot be parsed, the line is reported as an error.

2. **Salt handling (pragmatic "desalting")**
   - If the SMILES contains multiple fragments separated by `.`, the script keeps the
     **largest fragment** (by heavy atom count) and discards the rest.
   - This is a pragmatic approach that usually removes counter-ions/solvents. It is not a
     full standardization/protonation pipeline.

3. **CAS "As Drawn" search (exact-structure search)**
   - Calls: `GET /integration/v1/substances?str=<structure>&strMode=drw`
     (and automatically retries as a molfile `POST /integration/v1/substances` on HTTP 400)
   - Adds a default filter: `fq=Number of Components:1` (helps ignore multi-component
     mixtures/salts).
   - The response includes a list of candidate substances (max 100 per request).

4. **Exact match decision**
   - The API can return multiple "as drawn" hits for related entities (isotopologues,
     radicals/ions, polymers, etc.). So the script performs its own check:
     - Compute RDKit **Morgan (ECFP-like) fingerprint Tanimoto** with chirality.
     - Apply additional isotope handling (see "Similarity & isotopes" below).
     - If a candidate scores **1.0** and (when available) the candidate InChI matches the
       query InChI, the script treats it as "exact".
   - If multiple "exact" hits exist, the script chooses the most likely "preferred" record.

5. **Similarity fallback**
   - If no exact hit is found, the script calls:
     `GET /integration/v1/substances?str=<structure>&strMode=sim`
     (and automatically retries as a molfile `POST /integration/v1/substances` on HTTP 400)
   - It then **re-ranks** the returned hits using its own RDKit similarity scoring and prints
     the top N (`--return`, capped at 100).

6. **Build a SciFinder link**
   - Each CAS substance in API responses has a `uri` like `substance/pt/50782`.
   - The script formats that into a SciFinder-n link:
     `https://scifinder-n.cas.org/substance?uri=<urlencoded-uri>`
   - Note: SciFinder deep-links reliably for individual substances; deep-linking directly to a
     "list of similar structures" view is generally not stable, so this script prints one link
     per substance.

CLI usage
---------
Basic:

    python get_cas_info.py input.smi

Return more similar hits when no exact match is found (max 100 per CAS API limits):

    python get_cas_info.py input.smi --return 20
    python get_cas_info.py input.smi --return max

Write a CSV report (streamed to `results.csv` in the current directory):

    python get_cas_info.py input.smi --report

Be extra conservative about rate-limits / account lockouts:

    python get_cas_info.py input.smi --min-request-interval 1.0

Authentication / credentials (programmatic flow)
------------------------------------------------
The CAS docs describe OAuth2-based authentication and mention that "Bearer" access tokens
expire (24h for the "Bearer Token"). In practice, the token endpoint returns
an `expires_in` value; this script caches the token in-memory and (on Windows) also caches it
on disk using DPAPI encryption in the **current working directory**:

- `.cas_token_cache.bin` (encrypted token cache)
- `.cas_token_cache.lock` (cross-process lock used to prevent token stampedes)

The cache is encrypted using Windows DPAPI (current user) and is not portable across machines/users.
If an API request returns 401 (token invalidation race), the script clears the cache and retries once.

This script uses the **OAuth2 Client Credentials** grant:

- Token endpoint: `POST https://sso.cas.org/as/token.oauth2`
- Form data includes: `grant_type=client_credentials`, `client_id`, `client_secret`,
  and `scope=cas_content`
- API calls then include the header: `Authorization: Bearer <access_token>`

The CAS docs also note that obtaining a new token can invalidate previously issued tokens for the
same user/session context. If you run multiple scripts in parallel with frequent re-auth, you
may see intermittent 401s when an older token becomes invalid.

Credential sources (precedence)
-------------------------------
This script intentionally supports multiple ways of supplying credentials. Precedence is:

1. `--client-id` / `--client-secret` (highest; **note** `--client-secret` is insecure because it
   can land in shell history/process listings)
2. `--credentials <file>` (a simple key=value file; accepts keys like `client-id`/`client_id`/`default_cas_client_id`
   and `secret`/`client-secret`/`client_secret`/`default_cas_client_secret`; outer quotes are stripped)
3. Environment variables: `CAS_CLIENT_ID` and `CAS_CLIENT_SECRET`
4. Built-in defaults in this file (see `DEFAULT_CAS_CLIENT_ID` / `DEFAULT_CAS_CLIENT_SECRET`)
5. If still missing, the script **prompts interactively** (client secret input is hidden)

Security notes (important)
--------------------------
- `client_secret` and access tokens are **secrets**. Treat them like passwords.
- This script *can* use hardcoded credentials via `DEFAULT_CAS_CLIENT_ID` /
  `DEFAULT_CAS_CLIENT_SECRET` (default is empty). If you ever share the script, do not ship
  credentials inside it.
- Never paste tokens/secrets into logs, tickets, or screenshots. This script avoids printing them.

CAS API request construction & limits
-------------------------------------

- Base URL: `https://helium.cas.org/integration/v1/`
- `GET /substances` supports:
  - `q=<text>` (name / registry number, etc.)
  - or `str=<structure>` (SMILES / InChI / molfile / etc.). When `str` is present, `q` is ignored.
- Structure match modes (`strMode`):
  - `drw` = "As Drawn" (exact-as-drawn)
  - `sub` = substructure
  - `sim` = similarity
- Pagination:
  - `offset` (default 0)
  - `length` (maximum 100)
- Values should be URL/HTML encoded (UTF-8). The `requests` library handles query encoding
  for us; SciFinder links are explicitly URL-encoded by this script.
- Responses can be JSON or XML; this script requests JSON via `Accept: application/json`.
- **Compliance / rate limits** exist; exceeding request limits can lock the user account. This
  script includes retries/backoff for transient errors and a configurable per-request throttle
  (`--min-request-interval`, applies to *all* HTTP requests including token fetches) to help stay under limits.

Facet filtering (`fq`) notes
----------------------------
The CAS docs describe using `fq=<facet>` filters to narrow result sets. Multiple `fq` values are
combined (effectively AND'ed). Common examples include:

- `Number of Components:1` (used by this script)
- `Substance Class:Ring Parent`
- `Substance Class:Organic/Inorganic Small Molecule`
- `Isotopes:Not Containing Isotopes`
- Similarity binning facets like `Similarity Score:>=99` (useful with `strMode=sim`)

Known edge cases (from Appendix II)
-----------------------------------
The CAS docs note that some molecules can trigger **InChI/SMILES conversion errors** (HTTP 400)
due to stereochemical normalization issues. Suggested workarounds include:

- Remove stereocenter information from SMILES for "as drawn" searching (not recommended for
  similarity searching), or
- Search using a **V2000 molfile** representation instead of SMILES/InChI.

This script primarily uses SMILES. If CAS returns HTTP 400 for a structure (known edge case),
the script automatically retries the same query using a V2000 molfile generated by RDKit.

SciFinder-n vs API parity notes
-------------------------------
The CAS docs state that SciFinder-n and the Integration API behave the same, but apparent
differences can occur due to UI defaults:

- SciFinder-n may automatically enable facets for some searches (which changes the initial
  view of results).
- Some SciFinder-n features (e.g., "Analyze Structure Precision") can categorize/filter results
  in ways that look like mismatches if you compare without aligning settings.
- InChI normalization can sometimes increase recall for similarity/substructure searches versus
  other structure formats (due to InChI's handling of some labile proton/tautomer cases).

Similarity & isotopes (implementation detail)
---------------------------------------------
You requested:

- Salts should "not matter" -> we keep the largest fragment.
- Isotopes and stereochemistry **should matter**.

RDKit's Morgan fingerprints do not always penalize isotope labels in a way that matches this
requirement for all structures. To make isotope labeling reliably affect the score, this script:

- Computes a "structural" Morgan fingerprint after clearing isotope labels and removing
  explicit H atoms (so an isotopologue and its unlabeled analog remain structurally comparable).
- Computes a simple **isotope mismatch penalty** based on isotope *counts* (not positional
  mapping) and applies it as a multiplicative penalty to the structural Tanimoto.
- The `--isotope-weight` parameter controls how strongly that penalty reduces the score.

This is a pragmatic approach: it makes isotopes matter without requiring atom-by-atom mapping.

What the API can provide beyond this script
-------------------------------------------
The Integration API supports much more than "find a substance by structure":

- **Substance details**: synonyms, properties, entry date, molecular weight, captured
  experimental properties, captured spectra metadata, etc. (`GET /substances/{uri}`)
- **Documents**: search documents and retrieve document details; find documents associated
  with a substance and vice versa (`/documents`, `/substances/{uri}/documents`, etc.)
- **Commercial sources**: suppliers, offerings, availability metadata (`/substances/{uri}/commercialsources`)
- **Spectra images**: retrieve images for captured experimental spectra when available
  (`/substances/{uri}/captured/experimental/spectra/{spectraId}/image`)
- **Markush**: patent Markush searching (`/markush`)

This script currently focuses on producing a SciFinder link quickly; adding document retrieval
is a natural next step.
"""

from __future__ import annotations

import argparse
import csv
import ctypes
import ctypes.wintypes
import getpass
import hashlib
import json
import os
import random
import sys
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import quote

import requests
from rdkit import RDLogger
from rdkit import Chem, DataStructs
from rdkit.Chem import rdFingerprintGenerator, rdMolDescriptors

RDLogger.DisableLog("rdApp.*")


DEFAULT_RETURN_COUNT = 5
MAX_RETURN_COUNT = 100
DEFAULT_HTTP_TIMEOUT_SECONDS = (10, 60)  # (connect, read)
DEFAULT_RETRIES = 3
DEFAULT_BACKOFF_SECONDS = 1.0
DEFAULT_ISOTOPE_WEIGHT = 0.2
DEFAULT_MIN_REQUEST_INTERVAL_SECONDS = 1.0

# Hardcoded credentials (override via CLI flags / env / --credentials).
# Set these to empty strings to force interactive prompting.
DEFAULT_CAS_CLIENT_ID = "eehqmafyhd.helium.cas.org"
DEFAULT_CAS_CLIENT_SECRET = "cUHxQSozUGdeDqzLSPHZNUuIhJK6Dn496IftuqFQTQF76ppXbiCeSQOQxTyw0F2A"

SSO_TOKEN_URL = "https://sso.cas.org/as/token.oauth2"
INTEGRATION_API_BASE_URL = "https://helium.cas.org/integration/v1"
SCIFINDER_SUBSTANCE_BASE_URL = "https://scifinder-n.cas.org/substance?uri="

TOKEN_CACHE_FILENAME = ".cas_token_cache.bin"
TOKEN_CACHE_LOCK_FILENAME = ".cas_token_cache.lock"
TOKEN_CACHE_MAGIC = b"CAS_TOKEN_CACHE_V1\0"
TOKEN_EXPIRY_SAFETY_SECONDS = 60

REPORT_FIELDNAMES: list[str] = [
    "line_number",
    "input_smiles",
    "query_smiles_used",
    "match_type",
    "found_smiles",
    "similarity_score",
    "cas_rn",
    "cas_uri",
    "scifinder_link",
    "name",
    "error",
]


class CasAuthError(RuntimeError):
    pass


class CasApiError(RuntimeError):
    pass


class CasHttpError(CasApiError):
    def __init__(self, message: str, *, status_code: int) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class ClientCredentials:
    client_id: str
    client_secret: str


@dataclass(frozen=True)
class ParsedHit:
    cas_rn: str
    cas_uri: str
    name: str
    found_smiles: str
    found_inchi: str
    similarity: float


def _eprint(*args: object) -> None:
    print(*args, file=sys.stderr)


def _parse_return_count(value: str) -> int:
    if value.lower() == "max":
        return MAX_RETURN_COUNT
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("must be an integer or 'max'") from exc
    if parsed < 1 or parsed > MAX_RETURN_COUNT:
        raise argparse.ArgumentTypeError(f"must be between 1 and {MAX_RETURN_COUNT}, or 'max'")
    return parsed


def _read_kv_file(path: Path) -> dict[str, str]:
    return _parse_kv_text(path.read_text(encoding="utf-8", errors="ignore"))


def _parse_kv_text(text: str) -> dict[str, str]:
    data: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            key, value = line.split("=", 1)
        elif ":" in line:
            key, value = line.split(":", 1)
        else:
            continue
        data[key.strip().lower()] = value.strip()
    return data


def _strip_outer_quotes(value: str) -> str:
    v = value.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in {"'", '"'}:
        return v[1:-1]
    return v


def _prompt_if_missing(client_id: str | None, client_secret: str | None) -> ClientCredentials:
    resolved_id = (client_id or "").strip()
    resolved_secret = (client_secret or "").strip()

    if not resolved_id or not resolved_secret:
        if not sys.stdin.isatty():
            raise CasAuthError(
                "CAS credentials missing and no interactive terminal is available. "
                "Provide --client-id/--client-secret, --credentials, or set CAS_CLIENT_ID/CAS_CLIENT_SECRET."
            )

    while not resolved_id:
        resolved_id = input("CAS client-id: ").strip()

    while not resolved_secret:
        resolved_secret = getpass.getpass("CAS client-secret: ").strip()

    if not resolved_id or not resolved_secret:
        raise CasAuthError("CAS client-id and client-secret are required.")

    return ClientCredentials(client_id=resolved_id, client_secret=resolved_secret)


def load_credentials(
    *,
    credentials_path: str | None,
    client_id: str | None,
    client_secret: str | None,
) -> ClientCredentials:
    # 1) Optional credentials file (must contain both values).
    file_client_id: str | None = None
    file_client_secret: str | None = None
    if credentials_path:
        kv = _read_kv_file(Path(credentials_path))
        file_client_id = (
            kv.get("client-id")
            or kv.get("client_id")
            or kv.get("default_cas_client_id")
            or kv.get("default-client-id")
            or kv.get("default_client_id")
        )
        file_client_secret = (
            kv.get("secret")
            or kv.get("client-secret")
            or kv.get("client_secret")
            or kv.get("default_cas_client_secret")
            or kv.get("default-client-secret")
            or kv.get("default_client_secret")
        )
        if file_client_id:
            file_client_id = _strip_outer_quotes(file_client_id)
        if file_client_secret:
            file_client_secret = _strip_outer_quotes(file_client_secret)
        if not file_client_id or not file_client_secret:
            raise CasAuthError(f"Could not parse client-id/secret from credentials file: {credentials_path}")

    # 2) Environment variables (fallback).
    env_client_id = os.environ.get("CAS_CLIENT_ID")
    env_client_secret = os.environ.get("CAS_CLIENT_SECRET")
    if env_client_id:
        env_client_id = _strip_outer_quotes(env_client_id)
    if env_client_secret:
        env_client_secret = _strip_outer_quotes(env_client_secret)

    # 3) Built-in defaults (fallback).
    default_client_id = _strip_outer_quotes(DEFAULT_CAS_CLIENT_ID).strip() or None
    default_client_secret = _strip_outer_quotes(DEFAULT_CAS_CLIENT_SECRET).strip() or None

    # 4) Resolve with precedence: CLI flags > credentials file > env > defaults.
    resolved_client_id = client_id or file_client_id or env_client_id or default_client_id
    resolved_client_secret = client_secret or file_client_secret or env_client_secret or default_client_secret

    # If the user explicitly set one CLI value but not the other, do not silently pair it with
    # a potentially unrelated secret from defaults; prompt instead.
    if client_id and not client_secret:
        resolved_client_secret = client_secret or file_client_secret or env_client_secret
    if client_secret and not client_id:
        resolved_client_id = client_id or file_client_id or env_client_id

    return _prompt_if_missing(resolved_client_id, resolved_client_secret)


class RateLimiter:
    def __init__(self, *, min_interval_seconds: float) -> None:
        self._min_interval_seconds = max(0.0, float(min_interval_seconds))
        self._lock = threading.Lock()
        self._next_allowed_at = 0.0

    def wait(self) -> None:
        if self._min_interval_seconds <= 0:
            return
        with self._lock:
            now = time.monotonic()
            if now < self._next_allowed_at:
                time.sleep(self._next_allowed_at - now)
            self._next_allowed_at = time.monotonic() + self._min_interval_seconds


def request_with_retry(
    session: requests.Session,
    method: str,
    url: str,
    *,
    rate_limiter: RateLimiter | None = None,
    headers: dict[str, str] | None = None,
    params: list[tuple[str, str]] | dict[str, str] | None = None,
    data: dict[str, str] | None = None,
    json_data: Any | None = None,
    timeout: tuple[int, int] = DEFAULT_HTTP_TIMEOUT_SECONDS,
    retries: int = DEFAULT_RETRIES,
    backoff_seconds: float = DEFAULT_BACKOFF_SECONDS,
) -> requests.Response:
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        if rate_limiter is not None:
            rate_limiter.wait()
        try:
            resp = session.request(
                method,
                url,
                headers=headers,
                params=params,
                data=data,
                json=json_data,
                timeout=timeout,
            )
            if resp.status_code in {429, 500, 502, 503, 504} and attempt < retries:
                retry_after = resp.headers.get("Retry-After")
                delay: float | None = None
                if retry_after:
                    try:
                        delay = float(retry_after)
                    except ValueError:
                        delay = None
                if delay is None:
                    delay = backoff_seconds * (2**attempt)
                delay *= 1.0 + random.random() * 0.1
                resp.close()
                time.sleep(delay)
                continue
            return resp
        except (requests.Timeout, requests.ConnectionError) as exc:
            last_exc = exc
            if attempt >= retries:
                break
            delay = backoff_seconds * (2**attempt)
            delay *= 1.0 + random.random() * 0.1
            time.sleep(delay)
    raise CasApiError(f"Request failed after retries: {method} {url}") from last_exc


_WARNED_ONCE: set[str] = set()


def _warn_once(key: str, message: str) -> None:
    if key in _WARNED_ONCE:
        return
    _WARNED_ONCE.add(key)
    _eprint(message)


@contextmanager
def interprocess_lock(path: Path, *, timeout_seconds: float = 30.0) -> Iterable[None]:
    """
    Cross-process exclusive lock using a lock file.

    On Windows, uses `msvcrt.locking`; on POSIX, uses `fcntl.flock`.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    start = time.monotonic()
    f = path.open("a+b")
    try:
        while True:
            try:
                if os.name == "nt":
                    import msvcrt

                    f.seek(0)
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() - start > timeout_seconds:
                    raise TimeoutError(f"Timed out waiting for lock: {path}") from None
                time.sleep(0.05)
        yield
    finally:
        try:
            if os.name == "nt":
                import msvcrt

                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        finally:
            f.close()


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", ctypes.wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_byte)),
    ]


def _dpapi_encrypt(data: bytes, *, entropy: bytes) -> bytes:
    if os.name != "nt":
        raise OSError("DPAPI is only available on Windows.")

    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    in_buf = ctypes.create_string_buffer(data, len(data))
    in_blob = _DATA_BLOB(len(data), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_byte)))

    ent_buf = ctypes.create_string_buffer(entropy, len(entropy))
    ent_blob = _DATA_BLOB(len(entropy), ctypes.cast(ent_buf, ctypes.POINTER(ctypes.c_byte)))

    out_blob = _DATA_BLOB()
    CRYPTPROTECT_UI_FORBIDDEN = 0x01

    ok = crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        None,
        ctypes.byref(ent_blob),
        None,
        None,
        CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(ctypes.get_last_error(), "CryptProtectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _dpapi_decrypt(data: bytes, *, entropy: bytes) -> bytes:
    if os.name != "nt":
        raise OSError("DPAPI is only available on Windows.")

    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    in_buf = ctypes.create_string_buffer(data, len(data))
    in_blob = _DATA_BLOB(len(data), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_byte)))

    ent_buf = ctypes.create_string_buffer(entropy, len(entropy))
    ent_blob = _DATA_BLOB(len(entropy), ctypes.cast(ent_buf, ctypes.POINTER(ctypes.c_byte)))

    out_blob = _DATA_BLOB()
    CRYPTPROTECT_UI_FORBIDDEN = 0x01

    ok = crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        ctypes.byref(ent_blob),
        None,
        None,
        CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(ctypes.get_last_error(), "CryptUnprotectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


@dataclass(frozen=True)
class AccessTokenCacheRecord:
    access_token: str
    expires_at: float
    client_id_sha256: str
    token_url: str
    api_base_url: str
    scope: str


class AccessTokenCache:
    def __init__(self, path: Path) -> None:
        self._path = path

    def _entropy(self, *, client_id: str) -> bytes:
        # Non-secret, but binds the encrypted blob to this app/environment + client id.
        seed = f"cas_token_cache|{SSO_TOKEN_URL}|{INTEGRATION_API_BASE_URL}|{client_id}".encode("utf-8")
        return hashlib.sha256(seed).digest()

    def load(self, *, client_id: str) -> AccessTokenCacheRecord | None:
        try:
            raw = self._path.read_bytes()
        except FileNotFoundError:
            return None
        except OSError as exc:
            _warn_once("token_cache_read", f"Warning: could not read token cache ({exc}); continuing without it.")
            return None

        if not raw.startswith(TOKEN_CACHE_MAGIC):
            return None
        encrypted = raw[len(TOKEN_CACHE_MAGIC) :]

        try:
            plaintext = _dpapi_decrypt(encrypted, entropy=self._entropy(client_id=client_id))
            payload = json.loads(plaintext.decode("utf-8"))
        except Exception:
            return None

        try:
            record = AccessTokenCacheRecord(
                access_token=str(payload["access_token"]),
                expires_at=float(payload["expires_at"]),
                client_id_sha256=str(payload["client_id_sha256"]),
                token_url=str(payload["token_url"]),
                api_base_url=str(payload["api_base_url"]),
                scope=str(payload["scope"]),
            )
        except Exception:
            return None

        expected_client = hashlib.sha256(client_id.encode("utf-8")).hexdigest()
        if record.client_id_sha256 != expected_client:
            return None
        if record.token_url != SSO_TOKEN_URL or record.api_base_url != INTEGRATION_API_BASE_URL:
            return None
        return record

    def save(self, record: AccessTokenCacheRecord, *, client_id: str) -> None:
        if os.name != "nt":
            _warn_once(
                "token_cache_platform",
                "Warning: token cache is only supported on Windows (DPAPI); continuing without persistent caching.",
            )
            return
        payload = {
            "access_token": record.access_token,
            "expires_at": record.expires_at,
            "client_id_sha256": record.client_id_sha256,
            "token_url": record.token_url,
            "api_base_url": record.api_base_url,
            "scope": record.scope,
        }
        plaintext = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        try:
            encrypted = _dpapi_encrypt(plaintext, entropy=self._entropy(client_id=client_id))
        except Exception as exc:
            _warn_once("token_cache_encrypt", f"Warning: could not encrypt token cache ({exc}); continuing without it.")
            return

        data = TOKEN_CACHE_MAGIC + encrypted
        tmp_path = self._path.with_name(f"{self._path.name}.tmp_{os.getpid()}")
        try:
            tmp_path.write_bytes(data)
            os.replace(tmp_path, self._path)
        finally:
            try:
                tmp_path.unlink(missing_ok=True)  # type: ignore[arg-type]
            except Exception:
                pass

    def clear(self) -> None:
        try:
            self._path.unlink()
        except FileNotFoundError:
            return
        except Exception:
            return


class CasSession:
    def __init__(
        self,
        credentials: ClientCredentials,
        *,
        rate_limiter: RateLimiter,
        cache_dir: Path,
    ) -> None:
        self._credentials = credentials
        self._session = requests.Session()
        self._rate_limiter = rate_limiter
        self._token_cache = AccessTokenCache(cache_dir / TOKEN_CACHE_FILENAME)
        self._token_lock_path = cache_dir / TOKEN_CACHE_LOCK_FILENAME
        self._in_memory_token: AccessTokenCacheRecord | None = None

    @property
    def session(self) -> requests.Session:
        return self._session

    @property
    def rate_limiter(self) -> RateLimiter:
        return self._rate_limiter

    def invalidate_access_token(self) -> None:
        with interprocess_lock(self._token_lock_path):
            self._in_memory_token = None
            self._token_cache.clear()

    def get_access_token(self) -> str:
        now = time.time()
        if self._in_memory_token is not None:
            if now < self._in_memory_token.expires_at - TOKEN_EXPIRY_SAFETY_SECONDS:
                return self._in_memory_token.access_token

        with interprocess_lock(self._token_lock_path):
            now = time.time()
            cached = self._token_cache.load(client_id=self._credentials.client_id)
            if cached is not None and now < cached.expires_at - TOKEN_EXPIRY_SAFETY_SECONDS:
                self._in_memory_token = cached
                return cached.access_token

            resp = request_with_retry(
                self._session,
                "POST",
                SSO_TOKEN_URL,
                rate_limiter=self._rate_limiter,
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                data={
                    "grant_type": "client_credentials",
                    "client_id": self._credentials.client_id,
                    "client_secret": self._credentials.client_secret,
                    "scope": "cas_content",
                },
            )
            try:
                if resp.status_code != 200:
                    raise CasAuthError(f"Token request failed: HTTP {resp.status_code}")
                payload = resp.json()
            finally:
                resp.close()

            token = payload.get("access_token")
            expires_in = payload.get("expires_in")
            if not token or not isinstance(token, str):
                raise CasAuthError("Token response missing access_token")

            if isinstance(expires_in, (int, float)):
                expires_at = time.time() + float(expires_in)
            else:
                expires_at = time.time() + 3600

            record = AccessTokenCacheRecord(
                access_token=token,
                expires_at=expires_at,
                client_id_sha256=hashlib.sha256(self._credentials.client_id.encode("utf-8")).hexdigest(),
                token_url=SSO_TOKEN_URL,
                api_base_url=INTEGRATION_API_BASE_URL,
                scope="cas_content",
            )
            self._in_memory_token = record
            self._token_cache.save(record, client_id=self._credentials.client_id)
            return token


class CasApi:
    def __init__(self, cas_session: CasSession) -> None:
        self._cas_session = cas_session

    def _request_substances(
        self,
        *,
        method: str,
        params: list[tuple[str, str]],
        json_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        for auth_attempt in range(2):
            token = self._cas_session.get_access_token()
            headers: dict[str, str] = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
            if json_data is not None:
                headers["Content-Type"] = "application/json"

            resp = request_with_retry(
                self._cas_session.session,
                method,
                f"{INTEGRATION_API_BASE_URL}/substances",
                rate_limiter=self._cas_session.rate_limiter,
                headers=headers,
                params=params,
                json_data=json_data,
            )
            try:
                if resp.status_code == 401:
                    if auth_attempt == 0:
                        self._cas_session.invalidate_access_token()
                        continue
                    raise CasAuthError("Unauthorized (401). Access token may be invalid or expired.")
                if resp.status_code != 200:
                    raise CasHttpError(f"CAS API error: HTTP {resp.status_code}", status_code=resp.status_code)
                return resp.json()
            finally:
                resp.close()
        raise CasAuthError("Unauthorized (401).")

    def search_substances(
        self,
        *,
        structure: str,
        mode: str,
        length: int,
        fq_filters: Iterable[str],
    ) -> dict[str, Any]:
        params: list[tuple[str, str]] = [
            ("str", structure),
            ("strMode", mode),
            ("offset", "0"),
            ("length", str(length)),
            ("echo", "false"),
            ("facet", "false"),
            ("strHighlight", "false"),
        ]
        for fq in fq_filters:
            params.append(("fq", fq))
        return self._request_substances(method="GET", params=params, json_data=None)

    def search_substances_molfile(
        self,
        *,
        molfile: str,
        mode: str,
        length: int,
        fq_filters: Iterable[str],
    ) -> dict[str, Any]:
        params: list[tuple[str, str]] = [
            ("offset", "0"),
            ("length", str(length)),
            ("echo", "false"),
            ("facet", "false"),
            ("strHighlight", "false"),
        ]
        for fq in fq_filters:
            params.append(("fq", fq))
        return self._request_substances(
            method="POST",
            params=params,
            json_data={
                "str": molfile,
                "strMode": mode,
            },
        )


def desalt_largest_fragment(mol: Chem.Mol) -> Chem.Mol:
    frags = Chem.GetMolFrags(mol, asMols=True, sanitizeFrags=True)
    if not frags:
        raise ValueError("No fragments found")
    if len(frags) == 1:
        return frags[0]
    return max(
        frags,
        key=lambda frag: (frag.GetNumHeavyAtoms(), frag.GetNumAtoms(), rdMolDescriptors.CalcExactMolWt(frag)),
    )


_MORGAN_GEN = rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=2048, includeChirality=True)


def _normalize_for_similarity(mol: Chem.Mol) -> Chem.Mol:
    # Remove explicit hydrogens (including isotopic H like [2H]) so isotopologues remain structurally comparable.
    m = Chem.RemoveHs(mol, sanitize=True)
    # Clear isotope labels on remaining atoms for the structural fingerprint (we apply isotope penalty separately).
    m = Chem.Mol(m)
    for atom in m.GetAtoms():
        atom.SetIsotope(0)
    return m


def fingerprint_for_similarity(mol: Chem.Mol) -> DataStructs.ExplicitBitVect:
    return _MORGAN_GEN.GetFingerprint(_normalize_for_similarity(mol))


def _isotope_counts(mol: Chem.Mol) -> tuple[dict[tuple[int, int], int], int]:
    counts: dict[tuple[int, int], int] = {}
    total = 0
    for atom in mol.GetAtoms():
        iso = atom.GetIsotope()
        if not iso:
            continue
        key = (atom.GetAtomicNum(), int(iso))
        counts[key] = counts.get(key, 0) + 1
        total += 1
    return counts, total


def isotope_mismatch_penalty(mol_a: Chem.Mol, mol_b: Chem.Mol) -> float:
    """
    Returns a [0..1] penalty based on mismatched isotope labels (counts only, not positional).

    - 0.0 means isotope label counts match.
    - Higher means more mismatch; scaled by approximate molecule size to avoid overly harsh penalties.
    """
    a_counts, a_total = _isotope_counts(mol_a)
    b_counts, b_total = _isotope_counts(mol_b)
    if a_total == 0 and b_total == 0:
        return 0.0
    shared = 0
    for key in set(a_counts) | set(b_counts):
        shared += min(a_counts.get(key, 0), b_counts.get(key, 0))
    mismatch = a_total + b_total - 2 * shared
    denom = mol_a.GetNumHeavyAtoms() + mol_b.GetNumHeavyAtoms() + a_total + b_total
    if denom <= 0:
        return 0.0
    return max(0.0, min(1.0, mismatch / float(denom)))


def similarity_score(
    *,
    query_mol: Chem.Mol,
    query_fp: DataStructs.ExplicitBitVect,
    candidate_mol: Chem.Mol,
    candidate_fp: DataStructs.ExplicitBitVect,
    isotope_weight: float,
) -> float:
    tanimoto = DataStructs.TanimotoSimilarity(query_fp, candidate_fp)
    penalty = isotope_mismatch_penalty(query_mol, candidate_mol)
    return tanimoto * (1.0 - isotope_weight * penalty)


def scifinder_substance_link(cas_uri: str) -> str:
    return f"{SCIFINDER_SUBSTANCE_BASE_URL}{quote(cas_uri, safe='')}"


def _mol_from_hit(hit: dict[str, Any]) -> tuple[Chem.Mol | None, str, str]:
    """
    Returns: (mol, smiles_used, inchi_used)
    """
    for key in ("isomericSmiles", "canonicalSmiles", "smiles"):
        value = hit.get(key)
        if isinstance(value, str) and value.strip():
            mol = Chem.MolFromSmiles(value)
            if mol is not None:
                return mol, value, ""

    inchi_value = hit.get("inchi")
    if isinstance(inchi_value, str) and inchi_value.strip():
        mol = Chem.MolFromInchi(inchi_value, sanitize=True)
        if mol is not None:
            return mol, "", inchi_value

    molfiles = hit.get("molfiles")
    if isinstance(molfiles, list) and molfiles:
        for mf in molfiles:
            if isinstance(mf, str) and mf.strip():
                mol = Chem.MolFromMolBlock(mf, sanitize=True, removeHs=False)
                if mol is not None:
                    return mol, "", ""

    return None, "", ""


def _safe_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return str(value)


def _safe_htmlish_to_text(value: str) -> str:
    # CAS returns some fields as HTML snippets; keep it readable for CLI/CSV.
    return (
        value.replace("<em>", "")
        .replace("</em>", "")
        .replace("<sub>", "")
        .replace("</sub>", "")
        .replace("<sup>", "")
        .replace("</sup>", "")
    )


def _best_exact_hit(exact_hits: list[ParsedHit], raw_hits: list[dict[str, Any]]) -> ParsedHit:
    # If multiple exact hits exist, prefer "preferred RN" when provided, otherwise prefer richer structure fields.
    by_uri: dict[str, dict[str, Any]] = {h.get("uri", ""): h for h in raw_hits if isinstance(h, dict)}

    def score(hit: ParsedHit) -> tuple[int, int]:
        raw = by_uri.get(hit.cas_uri, {})
        preferred = _safe_text(raw.get("preferredRn"))
        base = 0
        if preferred and hit.cas_rn == preferred:
            base += 100
        if _safe_text(raw.get("isomericSmiles")):
            base += 10
        if _safe_text(raw.get("canonicalSmiles")):
            base += 5
        if _safe_text(raw.get("smiles")):
            base += 3
        if isinstance(raw.get("molfiles"), list) and raw.get("molfiles"):
            base += 1
        # tie-breaker: shorter name is often the parent substance, but keep stable
        return base, -len(hit.name)

    return sorted(exact_hits, key=score, reverse=True)[0]


def process_smiles_line(
    cas: CasApi,
    *,
    input_smiles: str,
    return_count: int,
    isotope_weight: float,
) -> tuple[str, str, list[ParsedHit], str]:
    """Returns: (query_smiles_used, match_type, hits, error_message)."""
    input_smiles = input_smiles.lstrip("\ufeff")
    try:
        mol = Chem.MolFromSmiles(input_smiles)
        if mol is None:
            return "", "error", [], "Invalid SMILES"
        mol = desalt_largest_fragment(mol)
        query_smiles_used = Chem.MolToSmiles(mol, isomericSmiles=True)
    except Exception as exc:
        return "", "error", [], f"Failed to parse SMILES: {exc}"

    query_fp = fingerprint_for_similarity(mol)
    query_inchi: str | None = None

    fq_filters = ["Number of Components:1"]

    # 1) Try exact match among first page of "as drawn" results.
    try:
        drw_json = cas.search_substances(structure=query_smiles_used, mode="drw", length=MAX_RETURN_COUNT, fq_filters=fq_filters)
    except CasHttpError as exc:
        if exc.status_code == 400:
            try:
                molfile = Chem.MolToMolBlock(mol)
                drw_json = cas.search_substances_molfile(molfile=molfile, mode="drw", length=MAX_RETURN_COUNT, fq_filters=fq_filters)
            except Exception as inner:
                return query_smiles_used, "error", [], f"CAS API (drw) failed: {inner}"
        else:
            return query_smiles_used, "error", [], f"CAS API (drw) failed: {exc}"
    except Exception as exc:
        return query_smiles_used, "error", [], f"CAS API (drw) failed: {exc}"

    raw_hits = drw_json.get("substances") or []
    exact: list[ParsedHit] = []
    if isinstance(raw_hits, list):
        for hit in raw_hits:
            if not isinstance(hit, dict):
                continue
            mol_hit, _, inchi_hit = _mol_from_hit(hit)
            if mol_hit is None:
                continue
            try:
                hit_fp = fingerprint_for_similarity(mol_hit)
            except Exception:
                continue
            sim = similarity_score(
                query_mol=mol,
                query_fp=query_fp,
                candidate_mol=mol_hit,
                candidate_fp=hit_fp,
                isotope_weight=isotope_weight,
            )
            if sim < 1.0 - 1e-12:
                continue
            if query_inchi is None:
                try:
                    query_inchi = Chem.MolToInchi(mol)
                except Exception:
                    query_inchi = ""
            if query_inchi:
                if not inchi_hit:
                    try:
                        inchi_hit = Chem.MolToInchi(mol_hit)
                    except Exception:
                        inchi_hit = ""
                if inchi_hit and inchi_hit != query_inchi:
                    continue
            cas_rn = _safe_text(hit.get("casRn"))
            cas_uri = _safe_text(hit.get("uri"))
            name = _safe_htmlish_to_text(_safe_text(hit.get("name")))
            found_smiles = Chem.MolToSmiles(mol_hit, isomericSmiles=True)
            exact.append(
                ParsedHit(
                    cas_rn=cas_rn,
                    cas_uri=cas_uri,
                    name=name,
                    found_smiles=found_smiles,
                    found_inchi=inchi_hit or "",
                    similarity=sim,
                )
            )

    if exact:
        chosen = _best_exact_hit(exact, raw_hits if isinstance(raw_hits, list) else [])
        return query_smiles_used, "exact", [chosen], ""

    # 2) No exact match: run similarity search and rank by our own Tanimoto.
    try:
        fetch_length = min(MAX_RETURN_COUNT, max(return_count, 25))
        sim_json = cas.search_substances(structure=query_smiles_used, mode="sim", length=fetch_length, fq_filters=fq_filters)
    except CasHttpError as exc:
        if exc.status_code == 400:
            try:
                molfile = Chem.MolToMolBlock(mol)
                fetch_length = min(MAX_RETURN_COUNT, max(return_count, 25))
                sim_json = cas.search_substances_molfile(molfile=molfile, mode="sim", length=fetch_length, fq_filters=fq_filters)
            except Exception as inner:
                return query_smiles_used, "error", [], f"CAS API (sim) failed: {inner}"
        else:
            return query_smiles_used, "error", [], f"CAS API (sim) failed: {exc}"
    except Exception as exc:
        return query_smiles_used, "error", [], f"CAS API (sim) failed: {exc}"

    sim_raw_hits = sim_json.get("substances") or []
    candidates: list[ParsedHit] = []
    if isinstance(sim_raw_hits, list):
        for hit in sim_raw_hits:
            if not isinstance(hit, dict):
                continue
            mol_hit, _, inchi_hit = _mol_from_hit(hit)
            if mol_hit is None:
                continue
            try:
                hit_fp = fingerprint_for_similarity(mol_hit)
            except Exception:
                continue
            sim = similarity_score(
                query_mol=mol,
                query_fp=query_fp,
                candidate_mol=mol_hit,
                candidate_fp=hit_fp,
                isotope_weight=isotope_weight,
            )
            cas_rn = _safe_text(hit.get("casRn"))
            cas_uri = _safe_text(hit.get("uri"))
            name = _safe_htmlish_to_text(_safe_text(hit.get("name")))
            found_smiles = Chem.MolToSmiles(mol_hit, isomericSmiles=True)
            candidates.append(
                ParsedHit(
                    cas_rn=cas_rn,
                    cas_uri=cas_uri,
                    name=name,
                    found_smiles=found_smiles,
                    found_inchi=inchi_hit or "",
                    similarity=sim,
                )
            )

    candidates.sort(key=lambda h: h.similarity, reverse=True)
    return query_smiles_used, "similar", candidates[:return_count], ""


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="get_cas_info.py",
        description="Lookup CAS substances by SMILES, returning SciFinder links. Uses Tanimoto similarity (RDKit).",
    )
    parser.add_argument("input_smi", help="Input .smi file (one SMILES per line)")
    parser.add_argument(
        "--client-id",
        default=None,
        help="CAS OAuth client-id. Prefer env var CAS_CLIENT_ID or interactive prompt.",
    )
    parser.add_argument(
        "--client-secret",
        default=None,
        help="CAS OAuth client-secret (INSECURE on command line; prefer prompt/env var).",
    )
    parser.add_argument(
        "--return",
        dest="return_count",
        default=str(DEFAULT_RETURN_COUNT),
        type=_parse_return_count,
        help="How many similar hits to return when no exact match is found: 1-100 or 'max' (default: 5)",
    )
    parser.add_argument(
        "--report",
        action="store_true",
        help="Write results.csv to the current directory",
    )
    parser.add_argument(
        "--credentials",
        default=None,
        help="Path to a credentials file containing client-id and secret (key=value).",
    )
    parser.add_argument(
        "--isotope-weight",
        type=float,
        default=DEFAULT_ISOTOPE_WEIGHT,
        help="How strongly isotopes affect similarity (0-1). Default: 0.2",
    )
    parser.add_argument(
        "--min-request-interval",
        type=float,
        default=DEFAULT_MIN_REQUEST_INTERVAL_SECONDS,
        help=f"Minimum time between HTTP requests in seconds (default: {DEFAULT_MIN_REQUEST_INTERVAL_SECONDS:g}).",
    )
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.isotope_weight < 0 or args.isotope_weight > 1:
        _eprint("--isotope-weight must be between 0 and 1")
        return 2
    if args.min_request_interval < 0:
        _eprint("--min-request-interval must be >= 0")
        return 2

    try:
        credentials = load_credentials(
            credentials_path=args.credentials,
            client_id=args.client_id,
            client_secret=args.client_secret,
        )
    except CasAuthError as exc:
        _eprint(str(exc))
        return 2

    rate_limiter = RateLimiter(min_interval_seconds=args.min_request_interval)
    cas_session = CasSession(credentials, rate_limiter=rate_limiter, cache_dir=Path.cwd())
    cas_api = CasApi(cas_session)

    input_path = Path(args.input_smi)
    if not input_path.is_file():
        _eprint(f"Input file not found: {input_path}")
        return 2

    out_path = Path("results.csv")
    report_f = None
    writer: csv.DictWriter | None = None
    if args.report:
        report_f = out_path.open("w", newline="", encoding="utf-8")
        writer = csv.DictWriter(report_f, fieldnames=REPORT_FIELDNAMES)
        writer.writeheader()

    try:
        with input_path.open("r", encoding="utf-8", errors="ignore") as f:
            for line_no, raw in enumerate(f, start=1):
                line = raw.strip().lstrip("\ufeff")
                if not line:
                    continue

                query_smiles_used, match_type, hits, error = process_smiles_line(
                    cas_api,
                    input_smiles=line,
                    return_count=args.return_count,
                    isotope_weight=args.isotope_weight,
                )

                if match_type == "error":
                    print(f"Line {line_no}: ERROR: {error}")
                    if writer is not None:
                        writer.writerow(
                            {
                                "line_number": str(line_no),
                                "input_smiles": line,
                                "query_smiles_used": query_smiles_used,
                                "match_type": "error",
                                "found_smiles": "",
                                "similarity_score": "",
                                "cas_rn": "",
                                "cas_uri": "",
                                "scifinder_link": "",
                                "name": "",
                                "error": error,
                            }
                        )
                    continue

                if match_type == "exact" and hits:
                    h = hits[0]
                    link = scifinder_substance_link(h.cas_uri)
                    print(f"Line {line_no}: Exact match found, linked here: {link}")
                    if writer is not None:
                        writer.writerow(
                            {
                                "line_number": str(line_no),
                                "input_smiles": line,
                                "query_smiles_used": query_smiles_used,
                                "match_type": "exact",
                                "found_smiles": h.found_smiles,
                                "similarity_score": f"{h.similarity:.6f}",
                                "cas_rn": h.cas_rn,
                                "cas_uri": h.cas_uri,
                                "scifinder_link": link,
                                "name": h.name,
                                "error": "",
                            }
                        )
                    continue

                # Similar hits:
                if not hits:
                    print(f"Line {line_no}: No exact matches found; no similar hits returned.")
                    continue

                print(
                    f"Line {line_no}: No exact matches found. Top {len(hits)} similar hits "
                    f"(Tanimoto; isotope_weight={args.isotope_weight:g}):"
                )
                for idx, h in enumerate(hits, start=1):
                    link = scifinder_substance_link(h.cas_uri)
                    print(f"  {idx}. {h.similarity:.3f}  {h.cas_rn}  {h.name}  {link}")
                    if writer is not None:
                        writer.writerow(
                            {
                                "line_number": str(line_no),
                                "input_smiles": line,
                                "query_smiles_used": query_smiles_used,
                                "match_type": "similar",
                                "found_smiles": h.found_smiles,
                                "similarity_score": f"{h.similarity:.6f}",
                                "cas_rn": h.cas_rn,
                                "cas_uri": h.cas_uri,
                                "scifinder_link": link,
                                "name": h.name,
                                "error": "",
                            }
                        )
    finally:
        if report_f is not None:
            report_f.close()

    if args.report:
        print(f"Wrote {out_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))