"""SQLite access + migrations. WAL mode so the API and worker processes can share it."""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import config

MIGRATIONS = Path(__file__).parent / "migrations"
_local = threading.local()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def connect(path: Path | None = None) -> sqlite3.Connection:
    path = path or config.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30, isolation_level=None, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("PRAGMA busy_timeout=30000")
    return con


def get() -> sqlite3.Connection:
    con = getattr(_local, "con", None)
    if con is None:
        con = connect()
        _local.con = con
    return con


def reset_thread_connection() -> None:
    con = getattr(_local, "con", None)
    if con is not None:
        con.close()
        _local.con = None


@contextmanager
def tx() -> Iterator[sqlite3.Connection]:
    con = get()
    con.execute("BEGIN IMMEDIATE")
    try:
        yield con
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise


def migrate(con: sqlite3.Connection | None = None) -> list[str]:
    con = con or get()
    con.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)")
    done = {r[0] for r in con.execute("SELECT name FROM schema_migrations")}
    applied = []
    for f in sorted(MIGRATIONS.glob("*.sql")):
        if f.name in done:
            continue
        con.execute("BEGIN IMMEDIATE")
        try:
            # executescript would commit implicitly; run statements one by one inside our tx
            for stmt in _split_sql(f.read_text("utf-8")):
                con.execute(stmt)
            con.execute("INSERT INTO schema_migrations VALUES (?, ?)", (f.name, now()))
            con.execute("COMMIT")
        except BaseException:
            con.execute("ROLLBACK")
            raise
        applied.append(f.name)
    return applied


def _split_sql(sql: str) -> list[str]:
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    return [s.strip() for s in "\n".join(lines).split(";") if s.strip()]


def row(r: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(r) if r is not None else None


def rows(rs) -> list[dict[str, Any]]:
    return [dict(r) for r in rs]


def one(sql: str, *args) -> dict[str, Any] | None:
    return row(get().execute(sql, args).fetchone())


def all_(sql: str, *args) -> list[dict[str, Any]]:
    return rows(get().execute(sql, args).fetchall())


def execute(sql: str, *args) -> sqlite3.Cursor:
    return get().execute(sql, args)


def jloads(s: str | None, default: Any = None) -> Any:
    if not s:
        return default
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        return default


def get_setting(key: str, default: Any = None) -> Any:
    r = one("SELECT value FROM settings WHERE key=?", key)
    return jloads(r["value"], default) if r else default


def set_setting(key: str, value: Any) -> None:
    execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            key, json.dumps(value))
