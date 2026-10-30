"""Home-page shelves built only from this household's real library and play history.
No global charts, no invented listener numbers."""
from __future__ import annotations

import random
from collections import Counter

from . import db

PUB = "status='published'"


def _songs(sql: str, *args) -> list[dict]:
    return db.all_(sql, *args)


def features(s: dict) -> dict:
    return {"tags": set(db.jloads(s["tags"], []) or []), "artist": (s["artist"] or "").strip().lower(),
            "language": s["language"], "genre": (s["genre"] or "").strip().lower()}


def score(f: dict, prof: dict) -> tuple[float, str]:
    sc, why = 0.0, ""
    if f["artist"] and prof["artists"].get(f["artist"]):
        sc += 3 * prof["artists"][f["artist"]]
        why = "ศิลปินที่บ้านนี้ร้องบ่อย"
    for t in f["tags"]:
        if prof["tags"].get(t):
            sc += 2 * prof["tags"][t]
            why = why or f"แท็ก “{t}” ที่คุณชอบ"
    if f["genre"] and prof["genres"].get(f["genre"]):
        sc += 2 * prof["genres"][f["genre"]]
        why = why or f"แนว {f['genre']}"
    if f["language"] and prof["languages"].get(f["language"]):
        sc += 0.5 * prof["languages"][f["language"]]
        why = why or "ภาษาที่ร้องบ่อย"
    return sc, why


def profile() -> dict:
    rows = db.all_(f"""SELECT s.* , w.weight FROM songs s JOIN (
        SELECT song_id, COUNT(*) AS weight FROM play_history GROUP BY song_id
        UNION ALL SELECT song_id, 2 FROM favorites) w ON w.song_id = s.id WHERE s.{PUB}""")
    prof = {"artists": Counter(), "tags": Counter(), "genres": Counter(), "languages": Counter(), "seen": set()}
    for r in rows:
        f = features(r)
        w = r["weight"]
        if f["artist"]:
            prof["artists"][f["artist"]] += w
        for t in f["tags"]:
            prof["tags"][t] += w
        if f["genre"]:
            prof["genres"][f["genre"]] += w
        if f["language"]:
            prof["languages"][f["language"]] += w
        prof["seen"].add(r["id"])
    return prof


def home() -> dict:
    recent = _songs(f"SELECT * FROM songs WHERE {PUB} ORDER BY published_at DESC LIMIT 12")
    most = _songs(f"""SELECT s.*, COUNT(h.id) AS times FROM play_history h JOIN songs s ON s.id=h.song_id
        WHERE s.{PUB} GROUP BY s.id ORDER BY times DESC, MAX(h.started_at) DESC LIMIT 12""")
    cont = _songs(f"""SELECT s.*, h.position AS resume_at, h.started_at AS last_played FROM play_history h
        JOIN songs s ON s.id=h.song_id WHERE s.{PUB} AND h.completed=0 AND h.position > 15
        AND h.position < s.duration - 20 AND h.id = (SELECT MAX(id) FROM play_history WHERE song_id=s.id)
        ORDER BY h.id DESC LIMIT 8""")
    favs = _songs(f"SELECT s.* FROM favorites f JOIN songs s ON s.id=f.song_id WHERE s.{PUB} ORDER BY f.created_at DESC LIMIT 12")
    playlists = db.all_("""SELECT p.*, COUNT(i.song_id) AS count, (SELECT song_id FROM playlist_items WHERE playlist_id=p.id
        ORDER BY position LIMIT 1) AS first_song FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id=p.id
        GROUP BY p.id ORDER BY p.updated_at DESC LIMIT 12""")
    allpub = _songs(f"SELECT * FROM songs WHERE {PUB}")
    prof = profile()
    recs = []
    if prof["seen"]:
        recent_played = {r["song_id"] for r in db.all_("SELECT song_id FROM play_history ORDER BY id DESC LIMIT 5")}
        for s in allpub:
            if s["id"] in recent_played:
                continue
            sc, why = score(features(s), prof)
            if sc > 0:
                recs.append({**s, "reason": why, "_score": sc + random.random() * 0.1})
        recs.sort(key=lambda x: -x["_score"])
        recs = recs[:12]
    rec_basis = "history" if recs else "recent"
    if not recs:
        recs = [{**s, "reason": "เพิ่มเข้าคลังล่าสุด"} for s in recent[:8]]
    rnd = random.sample(allpub, min(8, len(allpub)))
    return {"recent": recent, "most_sung": most, "continue": cont, "favorites": favs, "playlists": playlists,
            "recommended": recs, "recommended_basis": rec_basis, "random": rnd, "library_size": len(allpub)}


def related(song: dict, limit: int = 8) -> list[dict]:
    f0 = features(song)
    prof = {"artists": Counter({f0["artist"]: 1}) if f0["artist"] else Counter(),
            "tags": Counter({t: 1 for t in f0["tags"]}), "genres": Counter({f0["genre"]: 1}) if f0["genre"] else Counter(),
            "languages": Counter({f0["language"]: 1}) if f0["language"] else Counter()}
    out = []
    for s in _songs(f"SELECT * FROM songs WHERE {PUB} AND id<>?", song["id"]):
        sc, why = score(features(s), prof)
        if sc > 0:
            out.append({**s, "reason": why.replace("ที่บ้านนี้ร้องบ่อย", "เดียวกัน").replace("ที่คุณชอบ", "เดียวกัน"),
                        "_score": sc})
    out.sort(key=lambda x: -x["_score"])
    return out[:limit]
