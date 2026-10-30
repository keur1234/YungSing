"""Shared import path for uploads, URL downloads and the YouTube adapter.

The original file is hashed, verified with ffprobe (content, not extension), stored once in
data/originals/<song_id>/ and made read-only. It is never overwritten.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
from pathlib import Path

from . import db, jobs, lyrics, storage
from .config import config
from .media import MediaError, probe

ALLOWED_EXT = {".mp3", ".mp4", ".m4a", ".wav", ".flac", ".aac", ".ogg", ".opus", ".webm", ".mkv", ".mov", ".m4v"}
ALLOWED_FORMATS = ("mp3", "mov,mp4,m4a,3gp,3g2,mj2", "wav", "flac", "aac", "ogg", "matroska,webm", "mp4")


class DuplicateError(Exception):
    def __init__(self, song: dict):
        super().__init__("duplicate")
        self.song = song


def max_bytes() -> int:
    return int(config.max_upload_mb) * 1024 * 1024


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_filename(name: str) -> str:
    base = Path(name.replace("\\", "/")).name
    base = re.sub(r"[^\w.\- ()\[\]฀-๿]", "_", base).strip(" .") or "file"
    return base[:120]


def guess_meta(filename: str, info: dict) -> dict:
    tags = info.get("tags", {})
    stem = Path(filename).stem
    title, artist = tags.get("title", ""), tags.get("artist", "")
    if not title:
        m = re.match(r"^\s*(.+?)\s+-\s+(.+)$", stem)
        if m:
            artist, title = artist or m.group(1).strip(), m.group(2).strip()
        else:
            title = stem.replace("_", " ").strip()
    return {"title": title[:200] or "ไม่มีชื่อ", "artist": artist[:200], "genre": tags.get("genre", "")[:80]}


def import_file(tmp: Path, original_filename: str, *, source_type: str = "upload", source_name: str = "",
                source_url: str = "", meta: dict | None = None, keep_video: bool = True,
                separation_mode: str = "fast", language: str = "", auto_pipeline: bool = True,
                sha: str | None = None) -> dict:
    """Validate and register a downloaded/uploaded temp file. Consumes `tmp`."""
    try:
        size = tmp.stat().st_size
        if size > max_bytes():
            raise MediaError(f"ไฟล์ใหญ่เกิน {config.max_upload_mb} MB")
        storage.ensure_space(size * 4)
        info = probe(tmp)  # raises MediaError when content is not media
        fmt = info["format"]
        if not any(f in fmt for f in ("mp3", "mp4", "wav", "flac", "aac", "ogg", "matroska", "webm", "mov")):
            raise MediaError(f"ไม่รองรับรูปแบบไฟล์ {info['format_long'] or fmt}")
        sha = sha or sha256_file(tmp)
        dup = db.one("SELECT * FROM songs WHERE original_sha256=?", sha)
        if dup:
            raise DuplicateError(dup)
        song_id = db.new_id()
        ext = Path(original_filename).suffix.lower()
        if ext not in ALLOWED_EXT:
            ext = ".mp4" if info.get("video") else ".bin"
        odir = storage.song_dir("originals", song_id)
        dst = odir / f"original{ext}"
        shutil.move(str(tmp), dst)
        storage.make_readonly(dst)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    guessed = guess_meta(original_filename, info)
    m = {**guessed, **{k: v for k, v in (meta or {}).items() if v}}
    tags = m.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]
    t = db.now()
    has_video = bool(info.get("video"))
    db.execute(
        "INSERT INTO songs(id,title,title_norm,artist,artist_norm,language,genre,tags,tags_norm,source_type,source_name,"
        "source_url,original_filename,original_path,original_sha256,original_size,duration,media_info,has_video,"
        "keep_video,status,separation_mode,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        song_id, m["title"], lyrics.norm(m["title"]), m.get("artist", ""), lyrics.norm(m.get("artist", "")),
        language or m.get("language", ""), m.get("genre", ""), json.dumps(tags, ensure_ascii=False),
        lyrics.norm(" ".join(tags)), source_type, source_name, source_url, safe_filename(original_filename),
        storage.rel(dst), sha, size, info["duration"], json.dumps(info, ensure_ascii=False), int(has_video),
        int(has_video and keep_video), "imported", separation_mode, t, t)
    if auto_pipeline:
        jobs.enqueue("prepare", song_id, chain=True)
    return db.one("SELECT * FROM songs WHERE id=?", song_id)  # type: ignore[return-value]


def new_incoming(suffix: str = "") -> Path:
    d = storage.kind_dir("incoming")
    return d / f"in-{db.new_id()}{suffix}"


def cleanup_incoming(max_age_s: int = 6 * 3600) -> None:
    import time

    for p in storage.kind_dir("incoming").glob("*"):
        try:
            if time.time() - p.stat().st_mtime > max_age_s:
                if p.is_dir():
                    shutil.rmtree(p, ignore_errors=True)
                else:
                    p.unlink()
        except OSError:
            pass


__all__ = ["import_file", "DuplicateError", "new_incoming", "max_bytes", "safe_filename", "os"]
