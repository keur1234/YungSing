"""Practice mode API: singer melody (pitch notes) + practice scores."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from . import db, jobs, render
from .api_common import get_song, song_public
from .auth import User, current_user

router = APIRouter(prefix="/api")


@router.get("/songs/{song_id}/pitch")
def pitch(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    pd = render.playback_dir(s)
    if not pd:
        return {"ready": False, "error": "เพลงนี้ยังไม่มีไฟล์สำหรับเล่น"}
    f = pd / "pitch.json"
    if f.exists():
        return {"ready": True, "data": json.loads(f.read_text("utf-8"))}
    # computed on demand once per playback revision (idempotent: dedupes an active job)
    j = jobs.enqueue("pitch", song_id, priority=8)
    if j["status"] == "failed":
        return {"ready": False, "job": j, "error": j["error"]}
    return {"ready": False, "job": j}


@router.get("/practice/songs")
def practice_songs():
    rows = db.all_("SELECT * FROM songs WHERE status='published' ORDER BY title_norm")
    best = {r["song_id"]: r for r in db.all_(
        "SELECT song_id, MAX(score) AS best, COUNT(*) AS runs, MAX(created_at) AS last FROM practice_sessions GROUP BY song_id")}
    out = []
    for s in rows:
        p = song_public(s)
        pd = render.playback_dir(s)
        p["pitch_ready"] = bool(pd and (pd / "pitch.json").exists())
        p["practice"] = best.get(s["id"])
        out.append(p)
    return out


class SessionIn(BaseModel):
    song_id: str
    singer: str = Field("", max_length=40)
    score: float = Field(..., ge=0, le=100)
    notes_hit: int = Field(0, ge=0)
    notes_total: int = Field(0, ge=0)
    mean_cents: float | None = None
    key_shift: int = Field(0, ge=-6, le=6)
    tempo: float = Field(1.0, ge=0.75, le=1.25)
    sung_seconds: float = Field(0, ge=0)
    details: dict = Field(default_factory=dict)


@router.post("/practice/sessions")
def add_session(body: SessionIn, user: User = Depends(current_user)):
    get_song(body.song_id, user)
    d = body.model_dump()
    details = json.dumps(d.pop("details"), ensure_ascii=False)[:20000]
    cur = db.execute(
        "INSERT INTO practice_sessions(song_id,singer,score,notes_hit,notes_total,mean_cents,key_shift,tempo,sung_seconds,"
        "details,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)", d["song_id"], d["singer"], round(d["score"], 1), d["notes_hit"],
        d["notes_total"], d["mean_cents"], d["key_shift"], d["tempo"], d["sung_seconds"], details, db.now())
    return {"id": cur.lastrowid, **sessions(body.song_id)}


@router.get("/practice/sessions")
def sessions(song_id: str):
    rows = db.all_("SELECT id, singer, score, notes_hit, notes_total, mean_cents, key_shift, tempo, sung_seconds, created_at "
                   "FROM practice_sessions WHERE song_id=? ORDER BY id DESC LIMIT 20", song_id)
    best = db.one("SELECT MAX(score) AS best FROM practice_sessions WHERE song_id=?", song_id)
    return {"recent": rows, "best": best["best"] if best else None}
