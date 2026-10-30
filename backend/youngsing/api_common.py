from __future__ import annotations

from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import FileResponse

from . import db, storage
from .auth import User

MIME = {".flac": "audio/flac", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4", ".jpg": "image/jpeg",
        ".png": "image/png", ".json": "application/json", ".m4a": "audio/mp4", ".zip": "application/zip",
        ".lrc": "text/plain", ".srt": "text/plain", ".webm": "video/webm"}


def song_public(s: dict, admin: bool = False) -> dict:
    out = {k: s[k] for k in ("id", "title", "artist", "language", "genre", "duration", "status", "lyrics_status",
                             "playback_rev", "trim_start", "trim_end", "play_count", "created_at", "published_at",
                             "has_video", "keep_video", "source_type", "source_name", "source_url") if k in s}
    out["tags"] = db.jloads(s.get("tags"), [])
    out["has_cover"] = bool(s.get("cover_path"))
    out["cover_url"] = f"/api/songs/{s['id']}/cover?v={(s.get('updated_at') or '')[-6:]}" if s.get("cover_path") else None
    for extra in ("reason", "times", "resume_at", "last_played"):
        if extra in s:
            out[extra] = s[extra]
    if admin:
        for k in ("stage", "separation_mode", "original_filename", "original_size", "original_sha256", "updated_at"):
            out[k] = s.get(k)
        out["media_info"] = db.jloads(s.get("media_info"), {})
    return out


def get_song(song_id: str, user: User | None = None, require_published: bool = True) -> dict:
    s = db.one("SELECT * FROM songs WHERE id=?", song_id)
    if not s:
        raise HTTPException(404, "ไม่พบเพลง")
    if require_published and s["status"] != "published" and not (user and user.is_admin):
        raise HTTPException(404, "ไม่พบเพลง")
    return s


def send_file(p: Path | None, download_name: str | None = None, cache: bool = True) -> FileResponse:
    if not p or not p.exists() or not p.is_file():
        raise HTTPException(404, "ไม่พบไฟล์")
    storage.ensure_inside_data(p)
    headers = {"Cache-Control": "private, max-age=86400" if cache else "no-store"}
    return FileResponse(p, media_type=MIME.get(p.suffix.lower(), "application/octet-stream"), headers=headers,
                        filename=download_name)
