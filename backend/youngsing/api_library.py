"""Household-facing API: browse, search, play, favorites, playlists, history."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import db, jobs, lyrics, recommend, render, storage
from .api_common import get_song, send_file, song_public
from .auth import User, current_user

router = APIRouter(prefix="/api")


@router.get("/home")
def home(user: User = Depends(current_user)):
    h = recommend.home()
    out = {k: [song_public(s) for s in v] if isinstance(v, list) and k != "playlists" else v for k, v in h.items()}
    return out


@router.get("/songs")
def songs(q: str = "", language: str = "", genre: str = "", ready: bool = False, artist: str = "",
          sort: str = "title", limit: int = 200, user: User = Depends(current_user)):
    sql = "SELECT * FROM songs WHERE status='published'"
    args: list = []
    if language:
        sql += " AND language=?"
        args.append(language)
    if genre:
        sql += " AND lower(genre)=lower(?)"
        args.append(genre)
    if artist:
        sql += " AND artist_norm=?"
        args.append(lyrics.norm(artist))
    if ready:
        sql += " AND lyrics_status IN ('reviewed','published')"
    rows = db.all_(sql, *args)
    if q.strip():
        full = lyrics.norm(q)
        tokens = [lyrics.norm(t) for t in q.split() if lyrics.norm(t)]
        scored = []
        for s in rows:
            hay_t, hay_a, hay_g = s["title_norm"], s["artist_norm"], s["tags_norm"] + lyrics.norm(s["genre"])
            hay = hay_t + "|" + hay_a + "|" + hay_g
            if full and full in hay or (tokens and all(t in hay for t in tokens)):
                sc = (3 if hay_t.startswith(full) else 2 if full in hay_t else 1 if full in hay_a else 0)
                scored.append((sc, s))
        scored.sort(key=lambda x: (-x[0], x[1]["title_norm"]))
        rows = [s for _, s in scored]
    elif sort == "recent":
        rows.sort(key=lambda s: s["published_at"] or "", reverse=True)
    elif sort == "artist":
        rows.sort(key=lambda s: (s["artist_norm"], s["title_norm"]))
    else:
        rows.sort(key=lambda s: s["title_norm"])
    favs = {r["song_id"] for r in db.all_("SELECT song_id FROM favorites")}
    out = []
    for s in rows[:limit]:
        p = song_public(s)
        p["favorite"] = s["id"] in favs
        out.append(p)
    facets = {
        "languages": [r["language"] for r in db.all_("SELECT DISTINCT language FROM songs WHERE status='published' AND language<>''")],
        "genres": [r["genre"] for r in db.all_("SELECT DISTINCT genre FROM songs WHERE status='published' AND genre<>''")],
    }
    return {"songs": out, "total": len(rows), "facets": facets}


@router.get("/artists")
def artists():
    return db.all_("SELECT artist, COUNT(*) AS songs, MIN(id) AS sample_id FROM songs WHERE status='published' "
                   "AND artist<>'' GROUP BY artist_norm ORDER BY artist")


@router.get("/songs/{song_id}")
def song_detail(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    out = song_public(s, user.is_admin)
    out["favorite"] = bool(db.one("SELECT 1 FROM favorites WHERE song_id=?", song_id))
    out["related"] = [song_public(r) for r in recommend.related(s)]
    lr = db.one("SELECT data, status FROM lyrics WHERE song_id=?", song_id)
    d = db.jloads(lr["data"], {}) if lr else {}
    out["lyrics"] = {"status": lr["status"] if lr else "none", "lines": len(d.get("lines", [])),
                     "ai_generated": d.get("ai_generated", False), "word_timing": d.get("word_timing", "none"),
                     "language": d.get("language", "")}
    pd = render.playback_dir(s)
    out["playable"] = bool(pd)
    out["has_background_video"] = bool(s["has_video"] and s["keep_video"] and
                                       (render.work_dir(song_id) / "background.mp4").exists())
    out["play_stats"] = db.one("SELECT COUNT(*) AS times, MAX(started_at) AS last FROM play_history WHERE song_id=?",
                               song_id)
    return out


@router.get("/songs/{song_id}/cover")
def cover(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    return send_file(storage.abs_(s["cover_path"]))


@router.get("/songs/{song_id}/preview.mp3")
def preview(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    pd = render.playback_dir(s)
    return send_file(pd / "preview.mp3" if pd else None)


@router.get("/songs/{song_id}/playback/{rev}/{stem}")
def playback_file(song_id: str, rev: int, stem: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    if stem not in ("vocals.flac", "instrumental.flac", "peaks.json", "render.json"):
        raise HTTPException(404)
    d = storage.song_dir("previews", song_id, create=False) / f"r{int(rev)}"
    return send_file(d / stem)


@router.get("/songs/{song_id}/background.mp4")
def background(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    if not (s["has_video"] and s["keep_video"]):
        raise HTTPException(404)
    return send_file(render.work_dir(song_id) / "background.mp4")


@router.get("/songs/{song_id}/lyrics")
def song_lyrics(song_id: str, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    lr = db.one("SELECT data, status FROM lyrics WHERE song_id=?", song_id)
    if not lr:
        return {"status": "none", "lines": [], "timeline": "playback"}
    data = lyrics.for_playback(json.loads(lr["data"]), s["trim_start"], s["trim_end"])
    data["status"] = lr["status"]
    for ln in data["lines"]:
        ln.pop("diag", None)
    return data


class VariantReq(BaseModel):
    key: int = Field(0, ge=-6, le=6)
    tempo: float = Field(1.0, ge=0.75, le=1.25)


@router.post("/songs/{song_id}/variant")
def variant(song_id: str, body: VariantReq, user: User = Depends(current_user)):
    s = get_song(song_id, user)
    if not s["playback_rev"]:
        raise HTTPException(409, "เพลงนี้ยังไม่มีไฟล์สำหรับเล่น")
    tempo = round(body.tempo, 2)
    if body.key == 0 and tempo == 1.0:
        return {"ready": True, "base": f"/api/songs/{song_id}/playback/{s['playback_rev']}", "key": 0, "tempo": 1.0}
    name = render.variant_key(s["playback_rev"], body.key, tempo)
    d = storage.song_dir("renders", song_id) / name
    if (d / "done.json").exists():
        return {"ready": True, "base": f"/api/songs/{song_id}/variant/{name}", "key": body.key, "tempo": tempo}
    j = jobs.enqueue("variant", song_id, {"key": body.key, "tempo": tempo}, priority=10)
    return {"ready": False, "job": j, "key": body.key, "tempo": tempo}


@router.get("/songs/{song_id}/variant/{name}/{stem}")
def variant_file(song_id: str, name: str, stem: str, user: User = Depends(current_user)):
    get_song(song_id, user)
    if stem not in ("vocals.flac", "instrumental.flac"):
        raise HTTPException(404)
    d = storage.safe_child(storage.song_dir("renders", song_id), name)
    return send_file(d / stem)


# ------------------------------------------------------------ favorites / playlists / history

@router.get("/favorites")
def favorites():
    return [song_public(s) | {"favorite": True} for s in db.all_(
        "SELECT s.* FROM favorites f JOIN songs s ON s.id=f.song_id WHERE s.status='published' ORDER BY f.created_at DESC")]


@router.put("/favorites/{song_id}")
def fav_add(song_id: str, user: User = Depends(current_user)):
    get_song(song_id, user)
    db.execute("INSERT OR IGNORE INTO favorites(song_id, created_at) VALUES(?,?)", song_id, db.now())
    return {"favorite": True}


@router.delete("/favorites/{song_id}")
def fav_del(song_id: str):
    db.execute("DELETE FROM favorites WHERE song_id=?", song_id)
    return {"favorite": False}


class PlaylistIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)


@router.get("/playlists")
def playlists():
    return db.all_("""SELECT p.*, COUNT(i.song_id) AS count FROM playlists p LEFT JOIN playlist_items i ON
        i.playlist_id=p.id GROUP BY p.id ORDER BY p.updated_at DESC""")


@router.post("/playlists")
def playlist_create(body: PlaylistIn):
    pid = db.new_id()
    t = db.now()
    db.execute("INSERT INTO playlists(id,name,created_at,updated_at) VALUES(?,?,?,?)", pid, body.name.strip(), t, t)
    return db.one("SELECT * FROM playlists WHERE id=?", pid)


@router.get("/playlists/{pid}")
def playlist_get(pid: str):
    p = db.one("SELECT * FROM playlists WHERE id=?", pid)
    if not p:
        raise HTTPException(404, "ไม่พบเพลย์ลิสต์")
    p["songs"] = [song_public(s) for s in db.all_(
        "SELECT s.* FROM playlist_items i JOIN songs s ON s.id=i.song_id WHERE i.playlist_id=? AND s.status='published' "
        "ORDER BY i.position", pid)]
    return p


@router.patch("/playlists/{pid}")
def playlist_rename(pid: str, body: PlaylistIn):
    db.execute("UPDATE playlists SET name=?, updated_at=? WHERE id=?", body.name.strip(), db.now(), pid)
    return playlist_get(pid)


@router.delete("/playlists/{pid}")
def playlist_delete(pid: str):
    db.execute("DELETE FROM playlists WHERE id=?", pid)
    return {"ok": True}


class PlaylistItem(BaseModel):
    song_id: str


@router.post("/playlists/{pid}/items")
def playlist_add(pid: str, body: PlaylistItem, user: User = Depends(current_user)):
    if not db.one("SELECT 1 FROM playlists WHERE id=?", pid):
        raise HTTPException(404, "ไม่พบเพลย์ลิสต์")
    get_song(body.song_id, user)
    with db.tx() as con:
        mx = con.execute("SELECT MAX(position) FROM playlist_items WHERE playlist_id=?", (pid,)).fetchone()[0] or 0
        con.execute("INSERT OR IGNORE INTO playlist_items(playlist_id,song_id,position) VALUES(?,?,?)",
                    (pid, body.song_id, mx + 1))
        con.execute("UPDATE playlists SET updated_at=? WHERE id=?", (db.now(), pid))
    return playlist_get(pid)


@router.delete("/playlists/{pid}/items/{song_id}")
def playlist_remove(pid: str, song_id: str):
    db.execute("DELETE FROM playlist_items WHERE playlist_id=? AND song_id=?", pid, song_id)
    return playlist_get(pid)


class OrderIn(BaseModel):
    song_ids: list[str]


@router.put("/playlists/{pid}/order")
def playlist_order(pid: str, body: OrderIn):
    with db.tx() as con:
        for i, sid in enumerate(body.song_ids, 1):
            con.execute("UPDATE playlist_items SET position=? WHERE playlist_id=? AND song_id=?", (i, pid, sid))
    return playlist_get(pid)


class HistoryIn(BaseModel):
    song_id: str
    singer: str = ""


class HistoryUpd(BaseModel):
    position: float = 0
    completed: bool = False


@router.post("/history")
def history_add(body: HistoryIn, user: User = Depends(current_user)):
    get_song(body.song_id, user)
    cur = db.execute("INSERT INTO play_history(song_id,singer,started_at) VALUES(?,?,?)", body.song_id,
                     body.singer[:40], db.now())
    db.execute("UPDATE songs SET play_count=play_count+1 WHERE id=?", body.song_id)
    return {"id": cur.lastrowid}


@router.patch("/history/{hid}")
def history_update(hid: int, body: HistoryUpd):
    db.execute("UPDATE play_history SET position=?, completed=MAX(completed, ?) WHERE id=?", max(0, body.position),
               int(body.completed), hid)
    return {"ok": True}


@router.get("/history")
def history(limit: int = 100):
    rows = db.all_("SELECT h.*, s.title, s.artist, s.cover_path, s.updated_at, s.duration FROM play_history h "
                   "JOIN songs s ON s.id=h.song_id WHERE s.status='published' ORDER BY h.id DESC LIMIT ?", limit)
    for r in rows:
        r["cover_url"] = f"/api/songs/{r['song_id']}/cover" if r.pop("cover_path") else None
    return rows
