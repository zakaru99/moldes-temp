# MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
# Copyright Information
# =====================
# Copyright (c) 2026, The Scripps Research Institute
# Developed by Dr. Gennadii Grabovyi

"""
get_well_data.py - Synaptic "well" data CLI (Postgres)

Purpose
-------
This script queries the internal Synaptic Postgres database (default DB: `synaptic`)
to fetch chemistry/container data that is commonly retrieved via the internal
`well.html` lookup tool, but in a programmatic, CLI-friendly way.

What you can do:
- Search by the common identifiers: `structure_id`, `calibr_id`, `barcode`, `well`.
- Search by many other fields/columns (exact match) using `field:value`.
- Choose a scope (`--mode`) so you know *which dataset* you're searching:
  `compound` (lots), `vial` (containers), `plate_well` (plate wells).
- Discover columns/fields with `--list-columns`.
- Output as pretty JSON (default), JSON Lines, or TSV.
- Get computed convenience fields (best-effort): `reg_date`, `exactmass`, `logP`,
  `well`, `stereo`.

Search styles
-------------
1) Auto-detect (recommended):
   `--search <term>` where `<term>` can be:
   - `structure_id` (e.g. `mCMX990`)
   - `calibr_id` (e.g. `CBR-001-853-869-7`)
   - vial `barcode` (e.g. `J00000657`, `PK0012240`)
   - plate well `PLATE:WELL` (e.g. `CMG002553:A1`)
   - plate `barcode` (e.g. `CMG002553`) -> returns all wells on the plate

2) Exact field:value:
   `--search field:value`
   - `field` can be ANY column printed by `--list-columns` for the chosen `--mode`.
   - Use quotes when the value contains spaces:
       `--search "location:R1:S5:PRACK_0001:BOX11:B2"`
   - For plate wells you can use either:
       `--search CMG002553:A1`   OR   `--search well:CMG002553:A1`

Output
------
Default output is pretty JSON (one object per record), printed to stdout:
- Each record is printed as an indented JSON object (multi-line), similar to the example
  format you shared.
- Each object includes `"query"` (your original `--search`) and `"mode"` (effective scope),
  plus the requested columns.

For strict JSON Lines (one JSON object per line), use `--output-format jsonl`.
For TSV, use `--output-format tsv`.

Interactive printing (default):
- The script always performs the DB query first.
- It prints `Found N row(s). Print them? [y/N]` and waits for confirmation.
- Use `--yes` to skip the prompt (recommended for scripting).
  (The prompt is printed to stderr, so JSON on stdout stays clean.)

Credentials / DB connection
---------------------------
By default, DB credentials are built into the script (as requested).
You can override them by pointing `--credentials` at a credentials file in this format
(same structure as `credentials.txt` / `credentials_for_well_db_access.txt`):

  DEFAULT_DB_HOST = "..."
  DEFAULT_DB_PORT = 1234
  DEFAULT_DB_NAME = "..."
  DEFAULT_DB_USER = "..."
  DEFAULT_DB_PASSWORD = "..."

CLI reference
-------------
Basic help:
  python get_well_data.py --help

Show all available output columns (grouped by mode):
  python get_well_data.py --list-columns

Search (auto-detect) by common identifiers:
  python get_well_data.py --search mCMX990
  python get_well_data.py --search CBR-001-853-869-7
  python get_well_data.py --search J00000657
  python get_well_data.py --search CMG002553:A1
  python get_well_data.py --search CMG002553   # plate barcode -> all wells

Search using explicit `field:value` (exact match):
  python get_well_data.py --search structure_id:mCMX990
  python get_well_data.py --search calibr_id:CBR-001-853-869-7
  python get_well_data.py --search barcode:J00000657
  python get_well_data.py --search vendor:Pharmaron --limit 10
  python get_well_data.py --mode vial --search location:R1:S5:PRACK_0001:BOX11:B2
  python get_well_data.py --search well:CMG002553:A1

More examples of \"callable\" fields beyond the 4 common identifiers:
  python get_well_data.py --search project:\"CoV-2 Mpro inhibitors\" --limit 5
  python get_well_data.py --search supplier_id:PDM-CLR-CBR-SPC-2022-06B-0-1 --limit 5
  python get_well_data.py --mode vial --search solvation_allowed:yes --limit 20
  python get_well_data.py --mode vial --search state:unsolvated --limit 20

Controlling output columns:
- Return all columns (default):
    python get_well_data.py --search mCMX990
- Return a subset (comma-separated):
    python get_well_data.py --search mCMX990 --return smiles,calibr_id,reg_date

Column name matching for `--return`:
- Case-insensitive
- Spaces/underscores ignored
  Example: `--return "calculated stereo"` matches column `calculated_stereo`.

Modes / scopes
--------------
`--mode` controls which *dataset* is searched when you provide `field:value`:
- `compound`   -> `calibr.batch` (+ related metadata joins)
- `vial`       -> `calibr.vial`  (+ related metadata joins through `calibr.batch`)
- `plate_well` -> `calibr.well` + `calibr.plate` (+ related metadata joins)
- `auto`       -> chooses a default scope depending on the identifier/field

Which fields are allowed?
------------------------
Use:
  python get_well_data.py --list-columns

That output is the source-of-truth for:
- valid `--return` column names
- valid `field:` names for `field:value` searches (within the selected `--mode`)

Commonly useful fields include (not exhaustive):
- Compound/lot (`--mode compound`): `vendor`, `library`, `supplier_id`, `notebook_page`,
  `project`, `name`, `chemist`, `salt`, `cas`, `ikey`, `registration_source`,
  `stereo_category`, `stereo_comment`, `lot_comments`, `parent_comments`, `usr`.
- Vial/container (`--mode vial`): `location`, `tare_weight`, `current_weight`,
  `solvation_allowed`, `state`, `volume`, `concentration`, `usr`.
- Plate wells (`--mode plate_well`): `barcode` (plate barcode), `plate_row`, `plate_col`,
  `volume`, `concentration`, plus plate `description`/`location`.
- Metadata joins (available as columns): `project_id`, `project_*`, `cluster_*` + `center_10k`
  / `dist_10k` / `size_10k` / `center_100k` / `dist_100k` / `size_100k`, `chirality_*`,
  `reframe_*` and `reframe_id`.

Important note about "ANYTHING" searching:
------------------------------------------
This CLI intentionally does NOT scan every table in the database.
It is scoped to the main well-related tables listed above, plus metadata joins:
`calibr.calibr_projects`, `calibr.structure_clusters`, `calibr.chirality_votes`,
`calibr.sebastian_mapping2`.

Computed / derived columns
--------------------------
- `reg_date`: derived from `registration_source` when it contains a LiveDesign-like
  timestamp (best-effort).
- `well`: derived from `plate_row`/`plate_col` (e.g., `A1`) when present.
- `stereo`: alias for `stereo_category` when applicable.
- `exactmass`, `logP`, `calculated_stereo`: computed from SMILES with RDKit when
  RDKit is available; otherwise `exactmass`/`logP` are `NULL` and the DB-provided
  `calculated_stereo` (if any) is used.

Tips
----
- Use `--limit` while exploring to avoid printing huge outputs.
- `--limit` limits the returned/printed rows, but the \"Found N row(s)\" count is the full
  match count in the database.
- Increase/decrease query protection:
    --statement-timeout 0      # disable server-side statement timeout
    --statement-timeout 120    # 2 minutes

Exit codes
----------
- `0` on success (including "No rows found").
- Non-zero on errors (invalid args, unknown columns, DB connection issues).
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

DEFAULT_CONNECT_TIMEOUT_SECONDS = 10
DEFAULT_STATEMENT_TIMEOUT_SECONDS = 60

# Built-in DB credentials. If needed, override with: --credentials path\to\credentials.txt
DEFAULT_DB_HOST = "cal-informatics.scripps.edu"
DEFAULT_DB_PORT = 3247
DEFAULT_DB_NAME = "synaptic"
DEFAULT_DB_USER = "read_user"
DEFAULT_DB_PASSWORD = "c@yg5>XXY/9o3X7"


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


def _maybe_require_rdkit():
    try:
        from rdkit import Chem  # type: ignore[import]
        from rdkit.Chem import Crippen, Descriptors  # type: ignore[import]
    except ImportError:
        return None
    return Chem, Crippen, Descriptors


@dataclass(frozen=True)
class DbConfig:
    host: str
    port: int
    database: str
    user: str
    password: str


def default_db_config() -> DbConfig:
    return DbConfig(
        host=DEFAULT_DB_HOST,
        port=int(DEFAULT_DB_PORT),
        database=DEFAULT_DB_NAME,
        user=DEFAULT_DB_USER,
        password=DEFAULT_DB_PASSWORD,
    )


def _default_credentials_path() -> Path:
    return Path(__file__).resolve().parent.parent / "credentials.txt"


_CRED_LINE_RE = re.compile(r"^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$")


def load_db_config(path: Path) -> DbConfig:
    if not path.exists():
        raise FileNotFoundError(f"Credentials file not found: {path}")

    values: Dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        match = _CRED_LINE_RE.match(line)
        if not match:
            continue
        key, raw_value = match.group(1), match.group(2)
        value = raw_value.strip()
        if (value.startswith('"') and value.endswith('"')) or (
            value.startswith("'") and value.endswith("'")
        ):
            value = value[1:-1]
        values[key] = value

    missing = [
        k
        for k in (
            "DEFAULT_DB_HOST",
            "DEFAULT_DB_PORT",
            "DEFAULT_DB_NAME",
            "DEFAULT_DB_USER",
            "DEFAULT_DB_PASSWORD",
        )
        if k not in values
    ]
    if missing:
        raise ValueError(
            f"Credentials file is missing keys: {', '.join(missing)} (file: {path})"
        )

    return DbConfig(
        host=values["DEFAULT_DB_HOST"],
        port=int(values["DEFAULT_DB_PORT"]),
        database=values["DEFAULT_DB_NAME"],
        user=values["DEFAULT_DB_USER"],
        password=values["DEFAULT_DB_PASSWORD"],
    )


def connect_db(
    cfg: DbConfig,
    *,
    connect_timeout_seconds: int,
    statement_timeout_seconds: int,
):
    psycopg2, _ = _require_psycopg2()
    options: List[str] = ["-c default_transaction_read_only=on"]
    if statement_timeout_seconds <= 0:
        options.append("-c statement_timeout=0")
    else:
        options.append(f"-c statement_timeout={max(1, int(statement_timeout_seconds)) * 1000}")

    params: Dict[str, Any] = {
        "host": cfg.host,
        "port": int(cfg.port),
        "database": cfg.database,
        "user": cfg.user,
        "password": cfg.password,
        "connect_timeout": max(1, int(connect_timeout_seconds)),
        "application_name": os.path.basename(__file__),
        "options": " ".join(options),
    }
    return psycopg2.connect(**params)


def _canonical_field_name(value: str) -> str:
    return re.sub(r"\s+", "_", value.strip().lower())


def _normalize_name(value: str) -> str:
    return re.sub(r"[\s_]+", "", value.strip().lower())


def _parse_search_arg(search: str) -> Tuple[Optional[str], str]:
    if ":" not in search:
        return None, search
    field, value = search.split(":", 1)
    field = field.strip()
    value = value.strip()
    if not field or not value:
        return None, search
    return field, value


def _prompt_confirm(*, count: int, yes: bool) -> bool:
    if yes:
        return True
    if count <= 0:
        return False
    sys.stderr.write(f"Found {count} row(s). Print them? [y/N] ")
    sys.stderr.flush()
    try:
        answer = input().strip().lower()
    except EOFError:
        return False
    return answer in ("y", "yes")


def _tsv_print(rows: Sequence[Mapping[str, Any]], columns: Sequence[str]) -> None:
    def sanitize(value: Any) -> str:
        if value is None:
            return ""
        text = str(value)
        # Ensure copy/paste stays a rectangular table (no embedded row/col breaks).
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = text.replace("\t", "\\t").replace("\n", "\\n")
        return text

    writer = csv.writer(
        sys.stdout,
        delimiter="\t",
        quoting=csv.QUOTE_MINIMAL,
        lineterminator="\n",
    )
    writer.writerow(list(columns))
    for row in rows:
        writer.writerow([sanitize(row.get(col)) for col in columns])


def _to_json_value(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, datetime):
        return value.isoformat(sep=" ", timespec="seconds")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        # Avoid losing precision for very large/specific Decimals.
        try:
            return int(value)
        except Exception:
            return str(value)
    if isinstance(value, (list, tuple)):
        return [_to_json_value(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _to_json_value(v) for k, v in value.items()}
    return str(value)


def _jsonl_print(
    rows: Sequence[Mapping[str, Any]],
    columns: Sequence[str],
    *,
    query: str,
    mode: str,
    indent: Optional[int] = None,
) -> None:
    for row in rows:
        obj: Dict[str, Any] = {"query": query, "mode": mode}
        for col in columns:
            obj[col] = _to_json_value(row.get(col))
        sys.stdout.write(json.dumps(obj, ensure_ascii=False, indent=indent) + "\n")


def _derive_reg_date(row: Dict[str, Any]) -> None:
    raw = (row.get("registration_source") or "").strip()
    if not raw:
        row.setdefault("reg_date", None)
        return

    value = raw
    for prefix in ("Live Design ", "ReFRAME ", "ReFrame "):
        if value.startswith(prefix):
            value = value[len(prefix) :].strip()
            break

    value = " ".join(value.split())
    try:
        parsed = datetime.strptime(value, "%a %b %d %H:%M:%S %Y")
        row.setdefault("reg_date", parsed.date().isoformat())
    except ValueError:
        row.setdefault("reg_date", None)


def _fetch_audit_log_reg_dates(conn, calibr_ids: Sequence[str]) -> Dict[str, str]:
    ids = [str(x).strip() for x in calibr_ids if str(x).strip()]
    if not ids:
        return {}

    sql = """
        select calibr_id, min(trigger_changed) as first_seen
        from (
            select calibr_id, trigger_changed
            from audit_log.batch
            where calibr_id = any(%s)
            union all
            select calibr_id, trigger_changed
            from audit_log.batch_old
            where calibr_id = any(%s)
        ) t
        group by calibr_id
    """.strip()

    out: Dict[str, str] = {}
    try:
        with conn.cursor() as cur:
            cur.execute(sql, (ids, ids))
            for calibr_id, dt in cur.fetchall():
                if not calibr_id or dt is None:
                    continue
                try:
                    out[str(calibr_id)] = dt.date().isoformat()
                except Exception:
                    continue
    except Exception:
        return {}
    return out


def _fill_reg_dates_from_audit_log(conn, rows: List[Dict[str, Any]]) -> None:
    need: List[str] = []
    for row in rows:
        if row.get("reg_date") is not None:
            continue
        calibr_id = row.get("calibr_id")
        if calibr_id is None:
            continue
        cid = str(calibr_id).strip()
        if cid:
            need.append(cid)

    if not need:
        return

    unique = sorted(set(need))
    mapping: Dict[str, str] = {}
    chunk_size = 500
    for i in range(0, len(unique), chunk_size):
        chunk = unique[i : i + chunk_size]
        mapping.update(_fetch_audit_log_reg_dates(conn, chunk))

    if not mapping:
        return

    for row in rows:
        if row.get("reg_date") is not None:
            continue
        calibr_id = row.get("calibr_id")
        if calibr_id is None:
            continue
        cid = str(calibr_id).strip()
        if not cid:
            continue
        hit = mapping.get(cid)
        if hit:
            row["reg_date"] = hit


def _derive_well_identifier(row: Dict[str, Any]) -> None:
    plate_row = row.get("plate_row")
    plate_col = row.get("plate_col")
    if not (isinstance(plate_row, int) and isinstance(plate_col, int)):
        row.setdefault("well", None)
        return

    def row_to_letters(row_num: int) -> str:
        result = ""
        n = row_num
        while n > 0:
            n, rem = divmod(n - 1, 26)
            result = chr(ord("A") + rem) + result
        return result

    row.setdefault("well", f"{row_to_letters(plate_row)}{plate_col}")


def _derive_stereo_alias(row: Dict[str, Any]) -> None:
    if row.get("stereo") is None and row.get("stereo_category") is not None:
        row["stereo"] = row.get("stereo_category")


def _compute_rdkit_props(rows: List[Dict[str, Any]]) -> None:
    rdkit = _maybe_require_rdkit()
    if rdkit is None:
        for r in rows:
            r.setdefault("exactmass", None)
            r.setdefault("logP", None)
        return

    Chem, Crippen, Descriptors = rdkit
    cache: Dict[str, Tuple[Optional[float], Optional[float], Optional[str]]] = {}

    def compute(smiles: str) -> Tuple[Optional[float], Optional[float], Optional[str]]:
        if smiles in cache:
            return cache[smiles]
        mol = Chem.MolFromSmiles(smiles)
        if mol is None:
            cache[smiles] = (None, None, None)
            return cache[smiles]
        exactmass = float(Descriptors.ExactMolWt(mol))
        logp = float(Crippen.MolLogP(mol))
        chiral_centers = Chem.FindMolChiralCenters(mol, includeUnassigned=True)
        calculated_stereo = "achiral" if not chiral_centers else "chiral"
        cache[smiles] = (exactmass, logp, calculated_stereo)
        return cache[smiles]

    for row in rows:
        smiles = (row.get("smiles") or "").strip()
        if not smiles:
            row.setdefault("exactmass", None)
            row.setdefault("logP", None)
            continue
        exactmass, logp, calc_stereo = compute(smiles)
        row.setdefault("exactmass", exactmass)
        row.setdefault("logP", logp)
        if not row.get("calculated_stereo") and calc_stereo:
            row["calculated_stereo"] = calc_stereo


def _apply_derivations(conn, rows: List[Dict[str, Any]]) -> None:
    for row in rows:
        _derive_reg_date(row)
        _derive_well_identifier(row)
        _derive_stereo_alias(row)
    _fill_reg_dates_from_audit_log(conn, rows)
    _compute_rdkit_props(rows)


def _quote_ident(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


@dataclass(frozen=True)
class SchemaInfo:
    batch_cols: List[str]
    vial_cols: List[str]
    well_cols: List[str]
    plate_cols: List[str]
    project_cols: List[str]
    cluster_cols: List[str]
    chirality_cols: List[str]
    reframe_cols: List[str]


def _get_table_columns(conn, schema: str, table: str) -> List[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            select column_name
            from information_schema.columns
            where table_schema=%s and table_name=%s
            order by ordinal_position
            """,
            (schema, table),
        )
        return [r[0] for r in cur.fetchall()]


def _load_schema_info(conn) -> SchemaInfo:
    return SchemaInfo(
        batch_cols=_get_table_columns(conn, "calibr", "batch"),
        vial_cols=_get_table_columns(conn, "calibr", "vial"),
        well_cols=_get_table_columns(conn, "calibr", "well"),
        plate_cols=_get_table_columns(conn, "calibr", "plate"),
        project_cols=_get_table_columns(conn, "calibr", "calibr_projects"),
        cluster_cols=_get_table_columns(conn, "calibr", "structure_clusters"),
        chirality_cols=_get_table_columns(conn, "calibr", "chirality_votes"),
        reframe_cols=_get_table_columns(conn, "calibr", "sebastian_mapping2"),
    )


def _select_prefixed(alias: str, prefix: str, cols: Iterable[str]) -> str:
    return ", ".join(
        f"{alias}.{_quote_ident(col)} as {_quote_ident(prefix + col)}" for col in cols
    )


def _compound_sql_parts(schema: SchemaInfo) -> Tuple[str, str]:
    from_sql = """
        from calibr.batch b
        left join calibr.calibr_projects proj on proj.project_name = b.project
        left join calibr.structure_clusters sc on sc.corporate_id = b.structure_id
        left join calibr.chirality_votes cv on cv.calibr_id = b.calibr_id
        left join calibr.sebastian_mapping2 sm2 on sm2.calibr_id = b.calibr_id
    """.strip()

    select_sql = ", ".join(
        [
            "b.*",
            "proj.project_id as project_id",
            "cv.auto_chirality as calculated_stereo",
            "sm2.rfm_id as reframe_id",
            "sc.corporate_id as cluster_corporate_id",
            "sc.center_10k as center_10k",
            "sc.dist_10k as dist_10k",
            "sc.size_10k as size_10k",
            "sc.center_100k as center_100k",
            "sc.dist_100k as dist_100k",
            "sc.size_100k as size_100k",
            _select_prefixed("proj", "project_", schema.project_cols),
            _select_prefixed("cv", "chirality_", schema.chirality_cols),
            _select_prefixed("sm2", "reframe_", schema.reframe_cols),
            _select_prefixed("sc", "cluster_", schema.cluster_cols),
        ]
    )
    return from_sql, select_sql


def _vial_sql_parts(schema: SchemaInfo) -> Tuple[str, str]:
    from_sql = """
        from calibr.vial v
        left join calibr.batch b on b.calibr_id = v.calibr_id
        left join calibr.calibr_projects proj on proj.project_name = b.project
        left join calibr.structure_clusters sc on sc.corporate_id = b.structure_id
        left join calibr.chirality_votes cv on cv.calibr_id = b.calibr_id
        left join calibr.sebastian_mapping2 sm2 on sm2.calibr_id = b.calibr_id
    """.strip()

    select_sql = ", ".join(
        [
            "v.*",
            "b.structure_id as structure_id",
            "b.smiles as smiles",
            "b.library as library",
            "b.vendor as vendor",
            "b.supplier_id as supplier_id",
            "b.notebook_page as notebook_page",
            "b.name as name",
            "b.fw as fw",
            "b.project as project",
            "b.registration_source as registration_source",
            "b.stereo_category as stereo",
            "b.stereo_comment as stereo_comment",
            "proj.project_id as project_id",
            "cv.auto_chirality as calculated_stereo",
            "sm2.rfm_id as reframe_id",
            "sc.corporate_id as cluster_corporate_id",
            "sc.center_10k as center_10k",
            "sc.dist_10k as dist_10k",
            "sc.size_10k as size_10k",
            "sc.center_100k as center_100k",
            "sc.dist_100k as dist_100k",
            "sc.size_100k as size_100k",
            _select_prefixed("b", "batch_", schema.batch_cols),
            _select_prefixed("proj", "project_", schema.project_cols),
            _select_prefixed("cv", "chirality_", schema.chirality_cols),
            _select_prefixed("sm2", "reframe_", schema.reframe_cols),
            _select_prefixed("sc", "cluster_", schema.cluster_cols),
        ]
    )
    return from_sql, select_sql


def _plate_well_sql_parts(schema: SchemaInfo) -> Tuple[str, str]:
    from_sql = """
        from calibr.well w
        left join calibr.plate p on p.barcode = w.barcode
        left join calibr.batch b on b.calibr_id = w.calibr_id
        left join calibr.calibr_projects proj on proj.project_name = b.project
        left join calibr.structure_clusters sc on sc.corporate_id = b.structure_id
        left join calibr.chirality_votes cv on cv.calibr_id = b.calibr_id
        left join calibr.sebastian_mapping2 sm2 on sm2.calibr_id = b.calibr_id
    """.strip()

    select_sql = ", ".join(
        [
            "w.*",
            "p.description as description",
            "p.location as location",
            "b.structure_id as structure_id",
            "b.smiles as smiles",
            "b.library as library",
            "b.vendor as vendor",
            "b.supplier_id as supplier_id",
            "b.notebook_page as notebook_page",
            "b.name as name",
            "b.fw as fw",
            "b.project as project",
            "b.registration_source as registration_source",
            "b.stereo_category as stereo",
            "b.stereo_comment as stereo_comment",
            "proj.project_id as project_id",
            "cv.auto_chirality as calculated_stereo",
            "sm2.rfm_id as reframe_id",
            "sc.corporate_id as cluster_corporate_id",
            "sc.center_10k as center_10k",
            "sc.dist_10k as dist_10k",
            "sc.size_10k as size_10k",
            "sc.center_100k as center_100k",
            "sc.dist_100k as dist_100k",
            "sc.size_100k as size_100k",
            _select_prefixed("p", "plate_", schema.plate_cols),
            _select_prefixed("b", "batch_", schema.batch_cols),
            _select_prefixed("proj", "project_", schema.project_cols),
            _select_prefixed("cv", "chirality_", schema.chirality_cols),
            _select_prefixed("sm2", "reframe_", schema.reframe_cols),
            _select_prefixed("sc", "cluster_", schema.cluster_cols),
        ]
    )
    return from_sql, select_sql


def _fetch_count(conn, sql_text: str, params: Sequence[Any]) -> int:
    with conn.cursor() as cur:
        cur.execute(sql_text, params)
        row = cur.fetchone()
        return int(row[0]) if row else 0


def _fetch_rows(conn, sql_text: str, params: Sequence[Any]) -> List[Dict[str, Any]]:
    _, RealDictCursor = _require_psycopg2()
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(sql_text, params)
        return list(cur.fetchall())


def _run_query(
    conn,
    *,
    from_sql: str,
    select_sql: str,
    where_sql: str,
    params: Sequence[Any],
    limit: Optional[int],
) -> Tuple[int, List[Dict[str, Any]]]:
    count_sql = f"select count(*) {from_sql} where {where_sql}"
    total = _fetch_count(conn, count_sql, params)
    if total <= 0:
        return 0, []

    query_sql = f"select {select_sql} {from_sql} where {where_sql}"
    if limit is not None and limit > 0:
        query_sql += f" limit {int(limit)}"
    rows = _fetch_rows(conn, query_sql, params)
    _apply_derivations(conn, rows)
    return total, rows


def _select_output_columns(rows: Sequence[Mapping[str, Any]], requested: Optional[str]) -> List[str]:
    if not rows:
        return []

    available = list(rows[0].keys())
    by_norm: Dict[str, str] = {_normalize_name(k): k for k in available}

    if not requested:
        preferred = [
            "barcode",
            "well",
            "description",
            "location",
            "calibr_id",
            "structure_id",
            "reframe_id",
            "reg_date",
            "stereo",
            "calculated_stereo",
            "smiles",
            "volume",
            "concentration",
            "tare_weight",
            "current_weight",
            "solvation_allowed",
            "library",
            "vendor",
            "supplier_id",
            "notebook_page",
            "name",
            "fw",
            "exactmass",
            "logP",
            "project",
            "project_id",
        ]
        result: List[str] = []
        seen = set()
        for key in preferred:
            actual = by_norm.get(_normalize_name(key))
            if actual and actual not in seen:
                result.append(actual)
                seen.add(actual)
        for k in available:
            if k not in seen:
                result.append(k)
        return result

    requested_cols = [c.strip() for c in requested.split(",") if c.strip()]
    resolved: List[str] = []
    missing: List[str] = []
    for col in requested_cols:
        actual = by_norm.get(_normalize_name(col))
        if not actual:
            missing.append(col)
        else:
            resolved.append(actual)
    if missing:
        raise ValueError(
            "Unknown --return column(s): "
            + ", ".join(missing)
            + "\nUse --list-columns to see available names."
        )
    return resolved


def _list_columns(schema: SchemaInfo) -> Dict[str, List[str]]:
    derived = ["reg_date", "exactmass", "logP", "well", "stereo"]

    compound = (
        list(schema.batch_cols)
        + [
            "project_id",
            "calculated_stereo",
            "reframe_id",
            "cluster_corporate_id",
            "center_10k",
            "dist_10k",
            "size_10k",
            "center_100k",
            "dist_100k",
            "size_100k",
        ]
        + [f"project_{c}" for c in schema.project_cols]
        + [f"chirality_{c}" for c in schema.chirality_cols]
        + [f"reframe_{c}" for c in schema.reframe_cols]
        + [f"cluster_{c}" for c in schema.cluster_cols]
        + derived
    )

    vial = (
        list(schema.vial_cols)
        + [
            "structure_id",
            "smiles",
            "library",
            "vendor",
            "supplier_id",
            "notebook_page",
            "name",
            "fw",
            "project",
            "registration_source",
            "stereo",
            "stereo_comment",
            "project_id",
            "calculated_stereo",
            "reframe_id",
            "cluster_corporate_id",
            "center_10k",
            "dist_10k",
            "size_10k",
            "center_100k",
            "dist_100k",
            "size_100k",
        ]
        + [f"batch_{c}" for c in schema.batch_cols]
        + [f"project_{c}" for c in schema.project_cols]
        + [f"chirality_{c}" for c in schema.chirality_cols]
        + [f"reframe_{c}" for c in schema.reframe_cols]
        + [f"cluster_{c}" for c in schema.cluster_cols]
        + derived
    )

    plate_well = (
        list(schema.well_cols)
        + [
            "description",
            "location",
            "structure_id",
            "smiles",
            "library",
            "vendor",
            "supplier_id",
            "notebook_page",
            "name",
            "fw",
            "project",
            "registration_source",
            "stereo",
            "stereo_comment",
            "project_id",
            "calculated_stereo",
            "reframe_id",
            "cluster_corporate_id",
            "center_10k",
            "dist_10k",
            "size_10k",
            "center_100k",
            "dist_100k",
            "size_100k",
        ]
        + [f"plate_{c}" for c in schema.plate_cols]
        + [f"batch_{c}" for c in schema.batch_cols]
        + [f"project_{c}" for c in schema.project_cols]
        + [f"chirality_{c}" for c in schema.chirality_cols]
        + [f"reframe_{c}" for c in schema.reframe_cols]
        + [f"cluster_{c}" for c in schema.cluster_cols]
        + derived
    )

    def uniq(items: Sequence[str]) -> List[str]:
        out: List[str] = []
        seen = set()
        for it in items:
            if it not in seen:
                out.append(it)
                seen.add(it)
        return out

    return {
        "compound": uniq(compound),
        "vial": uniq(vial),
        "plate_well": uniq(plate_well),
    }

_CALIBR_ID_RE = re.compile(r"^CBR-\d{3}-\d{3}-\d{3}-\d$")
_PLATE_WELL_RE = re.compile(r"^(.+?):([A-Za-z]+0*\d+)$")
_WELL_ID_RE = re.compile(r"^([A-Za-z]{1,3})0*(\d+)$")


def _looks_like_well_id(value: str) -> bool:
    m = _WELL_ID_RE.match(value.strip())
    if not m:
        return False
    try:
        col = int(m.group(2))
    except ValueError:
        return False
    return 1 <= col <= 48


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog=os.path.basename(__file__),
        description=(__doc__ or "").strip(),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--search",
        required=False,
        help=(
            "Search term (auto-detect: structure_id / calibr_id / vial barcode / plate barcode / PLATE:WELL) "
            "or exact field:value (field names from --list-columns)"
        ),
    )
    parser.add_argument(
        "--return",
        dest="return_cols",
        help="Comma-separated output columns (case-insensitive; spaces/underscores ignored; default: many columns)",
    )
    parser.add_argument(
        "--mode",
        choices=("auto", "compound", "vial", "plate_well"),
        default="auto",
        help="Query scope/dataset for field:value searches (default: auto)",
    )
    parser.add_argument(
        "--output-format",
        choices=("json", "jsonl", "tsv"),
        default="json",
        help="Output format: json (pretty, default), jsonl (1 line per record), tsv",
    )
    parser.add_argument("--yes", action="store_true", help="Do not prompt; print immediately")
    parser.add_argument("--limit", type=int, default=None, help="Limit returned/printed rows (count still shows full matches)")
    parser.add_argument(
        "--list-columns",
        action="store_true",
        help="List available columns (also usable as field: in field:value searches) and exit",
    )
    parser.add_argument(
        "--credentials",
        type=str,
        default="builtin",
        help="DB credentials source: 'builtin' (default) or path to credentials.txt / credentials_for_well_db_access.txt",
    )
    parser.add_argument(
        "--connect-timeout",
        type=int,
        default=DEFAULT_CONNECT_TIMEOUT_SECONDS,
        help="DB connection timeout in seconds",
    )
    parser.add_argument(
        "--statement-timeout",
        type=int,
        default=DEFAULT_STATEMENT_TIMEOUT_SECONDS,
        help="DB statement timeout in seconds (0 disables)",
    )

    argv_list = list(argv) if argv is not None else sys.argv[1:]
    if not argv_list:
        parser.print_help(sys.stdout)
        return 0
    args = parser.parse_args(argv_list)

    if args.credentials.strip().lower() in ("builtin", "built-in", "default", "internal"):
        cfg = default_db_config()
    else:
        cfg = load_db_config(Path(args.credentials))
    conn = connect_db(
        cfg,
        connect_timeout_seconds=args.connect_timeout,
        statement_timeout_seconds=args.statement_timeout,
    )
    try:
        schema = _load_schema_info(conn)

        if args.list_columns:
            cols_by_mode = _list_columns(schema)
            for mode, cols in cols_by_mode.items():
                sys.stdout.write(f"[{mode}]\n")
                for c in cols:
                    sys.stdout.write(f"  {c}\n")
                sys.stdout.write("\n")
            return 0

        if not args.search:
            parser.error("--search is required unless --list-columns is used")

        raw_search = args.search.strip()
        field, value = _parse_search_arg(raw_search)

        # If the user entered a plate-well identifier like "CMG002553:A1",
        # treat it as a plain search instead of field:value.
        if field is not None and _looks_like_well_id(value):
            f = _canonical_field_name(field)
            known = (
                f in schema.batch_cols
                or f in schema.vial_cols
                or f in schema.well_cols
                or f in ("description", "location", "project_id", "reframe_id", "calculated_stereo", "stereo")
                or f in ("center_10k", "dist_10k", "size_10k", "center_100k", "dist_100k", "size_100k")
                or any(
                    f.startswith(prefix)
                    for prefix in ("project_", "chirality_", "reframe_", "cluster_", "plate_", "batch_")
                )
            )
            if not known:
                field = None
                value = raw_search

        mode = args.mode
        where_sql = ""
        params: List[Any] = []

        if field:
            f = _canonical_field_name(field)
            if f == "well":
                m = _PLATE_WELL_RE.match(value)
                if not m:
                    raise ValueError("well:<plate_barcode>:<well_id> expected, e.g. well:CMG002553:A1")
                plate_barcode, well_id = m.group(1).strip(), m.group(2).strip().upper()
                mode = "plate_well"
                where_sql = (
                    "w.barcode = %s and w.plate_row = calibr.well_row(%s) and w.plate_col = calibr.well_col(%s)"
                )
                params = [plate_barcode, well_id, well_id]
            else:
                # Auto-mode: infer scope based on field name.
                if mode == "auto":
                    if f in schema.vial_cols:
                        mode = "vial"
                    elif f in schema.well_cols or f in ("description", "location") or f.startswith("plate_"):
                        mode = "plate_well"
                    else:
                        mode = "compound"

                if mode == "compound":
                    if f in schema.batch_cols:
                        where_sql = f"b.{_quote_ident(f)} = %s"
                    elif f == "project_id":
                        where_sql = "proj.project_id = %s"
                    elif f == "reframe_id":
                        where_sql = "sm2.rfm_id = %s"
                    elif f == "calculated_stereo":
                        where_sql = "cv.auto_chirality = %s"
                    elif f == "stereo":
                        where_sql = "b.stereo_category = %s"
                    elif f in ("center_10k", "dist_10k", "size_10k", "center_100k", "dist_100k", "size_100k"):
                        where_sql = f"sc.{_quote_ident(f)} = %s"
                    elif f.startswith("project_") and f[len("project_") :] in schema.project_cols:
                        col = f[len("project_") :]
                        where_sql = f"proj.{_quote_ident(col)} = %s"
                    elif f.startswith("chirality_") and f[len("chirality_") :] in schema.chirality_cols:
                        col = f[len("chirality_") :]
                        where_sql = f"cv.{_quote_ident(col)} = %s"
                    elif f.startswith("reframe_") and f[len("reframe_") :] in schema.reframe_cols:
                        col = f[len("reframe_") :]
                        where_sql = f"sm2.{_quote_ident(col)} = %s"
                    elif f.startswith("cluster_") and f[len("cluster_") :] in schema.cluster_cols:
                        col = f[len("cluster_") :]
                        where_sql = f"sc.{_quote_ident(col)} = %s"
                    else:
                        raise ValueError(f"Unsupported field for compound mode: {field}")
                elif mode == "vial":
                    if f in schema.vial_cols:
                        where_sql = f"v.{_quote_ident(f)} = %s"
                    elif f.startswith("batch_") and f[len("batch_") :] in schema.batch_cols:
                        col = f[len("batch_") :]
                        where_sql = f"b.{_quote_ident(col)} = %s"
                    elif f in schema.batch_cols:
                        where_sql = f"b.{_quote_ident(f)} = %s"
                    else:
                        raise ValueError(f"Unsupported field for vial mode: {field}")
                elif mode == "plate_well":
                    if f in schema.well_cols:
                        where_sql = f"w.{_quote_ident(f)} = %s"
                    elif f in ("description", "location"):
                        where_sql = f"p.{_quote_ident(f)} = %s"
                    elif f.startswith("plate_") and f[len("plate_") :] in schema.plate_cols:
                        col = f[len("plate_") :]
                        where_sql = f"p.{_quote_ident(col)} = %s"
                    elif f.startswith("batch_") and f[len("batch_") :] in schema.batch_cols:
                        col = f[len("batch_") :]
                        where_sql = f"b.{_quote_ident(col)} = %s"
                    elif f in schema.batch_cols:
                        where_sql = f"b.{_quote_ident(f)} = %s"
                    else:
                        raise ValueError(f"Unsupported field for plate_well mode: {field}")
                else:
                    raise ValueError(f"Unknown mode: {mode}")
                params = [value]
        else:
            term = value.strip()
            if mode == "vial":
                where_sql = "v.barcode = %s"
                params = [term]
            elif mode == "plate_well":
                m = _PLATE_WELL_RE.match(term)
                if m:
                    plate_barcode, well_id = m.group(1).strip(), m.group(2).strip().upper()
                    where_sql = (
                        "w.barcode = %s and w.plate_row = calibr.well_row(%s) and w.plate_col = calibr.well_col(%s)"
                    )
                    params = [plate_barcode, well_id, well_id]
                else:
                    where_sql = "w.barcode = %s"
                    params = [term]
            elif mode == "compound":
                if _CALIBR_ID_RE.match(term):
                    where_sql = "b.calibr_id = %s"
                else:
                    where_sql = "b.structure_id = %s"
                params = [term]
            else:
                m = _PLATE_WELL_RE.match(term)
                if m:
                    plate_barcode, well_id = m.group(1).strip(), m.group(2).strip().upper()
                    mode = "plate_well"
                    where_sql = (
                        "w.barcode = %s and w.plate_row = calibr.well_row(%s) and w.plate_col = calibr.well_col(%s)"
                    )
                    params = [plate_barcode, well_id, well_id]
                elif _CALIBR_ID_RE.match(term):
                    mode = "compound"
                    where_sql = "b.calibr_id = %s"
                    params = [term]
                else:
                    mode = "compound"
                    where_sql = "b.structure_id = %s"
                    params = [term]

        if mode == "compound":
            from_sql, select_sql = _compound_sql_parts(schema)
            total, rows = _run_query(
                conn,
                from_sql=from_sql,
                select_sql=select_sql,
                where_sql=where_sql,
                params=params,
                limit=args.limit,
            )
            # Auto fallback for plain searches: if no structure hit, try vial barcode, then plate barcode.
            if not field and args.mode == "auto" and total == 0 and not _CALIBR_ID_RE.match(value.strip()):
                from_sql, select_sql = _vial_sql_parts(schema)
                total, rows = _run_query(
                    conn,
                    from_sql=from_sql,
                    select_sql=select_sql,
                    where_sql="v.barcode = %s",
                    params=[value.strip()],
                    limit=args.limit,
                )
                if total == 0:
                    mode = "plate_well"
                    from_sql, select_sql = _plate_well_sql_parts(schema)
                    total, rows = _run_query(
                        conn,
                        from_sql=from_sql,
                        select_sql=select_sql,
                        where_sql="w.barcode = %s",
                        params=[value.strip()],
                        limit=args.limit,
                    )
        elif mode == "vial":
            from_sql, select_sql = _vial_sql_parts(schema)
            total, rows = _run_query(
                conn,
                from_sql=from_sql,
                select_sql=select_sql,
                where_sql=where_sql,
                params=params,
                limit=args.limit,
            )
        elif mode == "plate_well":
            from_sql, select_sql = _plate_well_sql_parts(schema)
            total, rows = _run_query(
                conn,
                from_sql=from_sql,
                select_sql=select_sql,
                where_sql=where_sql,
                params=params,
                limit=args.limit,
            )
        else:
            raise ValueError(f"Unknown mode: {mode}")

        if total <= 0:
            sys.stderr.write("No rows found.\n")
            return 0

        if not _prompt_confirm(count=total, yes=args.yes):
            return 0

        out_cols = _select_output_columns(rows, args.return_cols)
        if args.output_format == "tsv":
            _tsv_print(rows, out_cols)
        elif args.output_format == "jsonl":
            _jsonl_print(rows, out_cols, query=raw_search, mode=mode, indent=None)
        else:
            _jsonl_print(rows, out_cols, query=raw_search, mode=mode, indent=2)
        return 0
    finally:
        try:
            conn.close()
        except Exception:
            pass


if __name__ == "__main__":
    raise SystemExit(main())