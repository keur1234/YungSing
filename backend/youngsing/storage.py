"""Filesystem layout. Every path handed to clients is an opaque asset name resolved here,
never a raw client-supplied path, and is checked to stay inside the data directory."""
from __future__ import annotations

import os
import re
import shutil
import stat
from pathlib import Path

from .config import config

KINDS = ("originals", "work", "stems", "previews", "renders", "exports", "covers", "incoming", "logs",
         "backups", "models", "trash", "android")
_SAFE = re.compile(r"^[A-Za-z0-9_.\-]+$")


class PathError(ValueError):
    pass


def data_root() -> Path:
    return config.data_dir.resolve()


def kind_dir(kind: str) -> Path:
    if kind not in KINDS:
        raise PathError(f"unknown storage kind {kind}")
    return config.dir(kind)


def song_dir(kind: str, song_id: str, create: bool = True) -> Path:
    if not _SAFE.match(song_id):
        raise PathError("invalid id")
    p = kind_dir(kind) / song_id
    if create:
        p.mkdir(parents=True, exist_ok=True)
    return p


def safe_child(base: Path, name: str) -> Path:
    """Resolve `name` under `base`, rejecting traversal (.., absolute paths, drive letters)."""
    if not name or not _SAFE.match(name) or name in (".", ".."):
        raise PathError("invalid file name")
    p = (base / name).resolve()
    if not p.is_relative_to(base.resolve()):
        raise PathError("path escapes storage")
    return p


def ensure_inside_data(p: Path) -> Path:
    rp = Path(p).resolve()
    if not rp.is_relative_to(data_root()):
        raise PathError("path outside data dir")
    return rp


def rel(p: Path) -> str:
    """Store paths relative to data dir in the DB so the data folder can be moved/restored."""
    return Path(p).resolve().relative_to(data_root()).as_posix()


def abs_(relpath: str | None) -> Path | None:
    if not relpath:
        return None
    return ensure_inside_data(data_root() / relpath)


def tmp_path(final: Path) -> Path:
    return final.with_name(f".tmp-{os.getpid()}-{final.name}")


def commit_tmp(tmp: Path, final: Path) -> Path:
    os.replace(tmp, final)
    return final


def make_readonly(p: Path) -> None:
    try:
        os.chmod(p, stat.S_IREAD | stat.S_IRGRP | stat.S_IROTH)
    except OSError:
        pass


def remove_tree(p: Path) -> None:
    if not p.exists():
        return

    def onerr(func, path, _exc):  # read-only originals on Windows
        os.chmod(path, stat.S_IWRITE)
        func(path)

    shutil.rmtree(p, onerror=onerr)  # onerror: works on 3.11 (onexc is 3.12+)


def disk_free_gb() -> float:
    return shutil.disk_usage(data_root()).free / 1024**3


def ensure_space(need_bytes: int = 0) -> None:
    free = shutil.disk_usage(data_root()).free
    if free - need_bytes < config.min_free_gb * 1024**3:
        raise OSError(
            f"พื้นที่ดิสก์ไม่พอ: เหลือ {free / 1024**3:.1f} GB ต้องการอย่างน้อย "
            f"{config.min_free_gb + need_bytes / 1024**3:.1f} GB (ตั้งค่า min_free_gb ได้ใน config.toml)")


def dir_size(p: Path) -> int:
    if not p.exists():
        return 0
    return sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
