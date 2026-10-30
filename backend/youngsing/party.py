"""Party mode: one shared queue per room, synced to every device over WebSocket.

Consistency: every mutation runs in a BEGIN IMMEDIATE transaction and bumps rooms.version;
adds carry a client_request_id (UNIQUE per room) so double taps / retries are idempotent.
Clients that reconnect simply receive the latest full snapshot.
"""
from __future__ import annotations

import asyncio
import json
import secrets
from typing import Any

from fastapi import WebSocket

from . import db


def _song_brief(sid: str) -> dict | None:
    s = db.one("SELECT id,title,artist,duration,cover_path,lyrics_status,status FROM songs WHERE id=?", sid)
    if s:
        s["has_cover"] = bool(s.pop("cover_path"))
    return s


def create_room(name: str = "") -> dict:
    # one active room at a time keeps the household UX simple
    db.execute("UPDATE rooms SET active=0 WHERE active=1")
    rid = secrets.token_hex(3)
    pin = f"{secrets.randbelow(10000):04d}"
    host = secrets.token_urlsafe(16)
    db.execute("INSERT INTO rooms(id,pin,name,host_token,created_at) VALUES(?,?,?,?,?)", rid, pin, name[:60], host,
               db.now())
    return db.one("SELECT * FROM rooms WHERE id=?", rid)  # type: ignore[return-value]


def active_room() -> dict | None:
    return db.one("SELECT * FROM rooms WHERE active=1 ORDER BY created_at DESC LIMIT 1")


def get_room(rid: str) -> dict | None:
    return db.one("SELECT * FROM rooms WHERE id=?", rid)


def snapshot(rid: str) -> dict:
    r = get_room(rid)
    if not r:
        return {"error": "room not found"}
    items = db.all_("SELECT * FROM queue_items WHERE room_id=? AND state IN ('queued','playing') ORDER BY "
                    "CASE state WHEN 'playing' THEN 0 ELSE 1 END, position", rid)
    for it in items:
        it["song"] = _song_brief(it["song_id"])
    history = db.all_("SELECT q.*, s.title FROM queue_items q JOIN songs s ON s.id=q.song_id WHERE room_id=? AND "
                      "state IN ('done','skipped') ORDER BY q.id DESC LIMIT 10", rid)
    return {"type": "state", "room": {"id": r["id"], "name": r["name"], "active": bool(r["active"])},
            "version": r["version"], "queue": items, "recent": history}


def _bump(con, rid: str) -> None:
    con.execute("UPDATE rooms SET version=version+1 WHERE id=?", (rid,))


def add(rid: str, song_id: str, singer: str, client_request_id: str, added_by: str) -> dict:
    with db.tx() as con:
        ex = con.execute("SELECT * FROM queue_items WHERE room_id=? AND client_request_id=?",
                         (rid, client_request_id)).fetchone()
        if ex:
            return {"item": dict(ex), "duplicate": True}
        s = con.execute("SELECT status FROM songs WHERE id=?", (song_id,)).fetchone()
        if not s or s["status"] != "published":
            raise ValueError("เพลงนี้ยังไม่พร้อมร้อง")
        mx = con.execute("SELECT MAX(position) FROM queue_items WHERE room_id=?", (rid,)).fetchone()[0] or 0
        cur = con.execute("INSERT INTO queue_items(room_id,song_id,singer,added_by,client_request_id,position,created_at) "
                          "VALUES(?,?,?,?,?,?,?)", (rid, song_id, singer[:40], added_by[:40], client_request_id[:64],
                                                   mx + 1, db.now()))
        _bump(con, rid)
        return {"item": dict(con.execute("SELECT * FROM queue_items WHERE id=?", (cur.lastrowid,)).fetchone()),
                "duplicate": False}


def remove(rid: str, item_id: int) -> None:
    with db.tx() as con:
        con.execute("UPDATE queue_items SET state='removed' WHERE id=? AND room_id=? AND state='queued'", (item_id, rid))
        _bump(con, rid)


def move(rid: str, item_id: int, to_index: int) -> None:
    with db.tx() as con:
        items = [dict(r) for r in con.execute(
            "SELECT id FROM queue_items WHERE room_id=? AND state='queued' ORDER BY position", (rid,))]
        ids = [i["id"] for i in items]
        if item_id not in ids:
            raise ValueError("ไม่พบรายการในคิว")
        ids.remove(item_id)
        ids.insert(max(0, min(to_index, len(ids))), item_id)
        for pos, iid in enumerate(ids, 1):
            con.execute("UPDATE queue_items SET position=? WHERE id=?", (pos, iid))
        _bump(con, rid)


def advance(rid: str, finished_state: str = "done", expected_item: int | None = None) -> dict | None:
    """Finish the current song and start the next one. expected_item guards against double 'next'."""
    with db.tx() as con:
        cur = con.execute("SELECT * FROM queue_items WHERE room_id=? AND state='playing'", (rid,)).fetchone()
        if cur and (expected_item is None or cur["id"] != expected_item):
            # None = "start if idle"; a different id = someone already advanced → no double skip
            return dict(cur)
        if cur:
            con.execute("UPDATE queue_items SET state=? WHERE id=?", (finished_state, cur["id"]))
        nxt = con.execute("SELECT * FROM queue_items WHERE room_id=? AND state='queued' ORDER BY position LIMIT 1",
                          (rid,)).fetchone()
        if nxt:
            con.execute("UPDATE queue_items SET state='playing' WHERE id=?", (nxt["id"],))
        con.execute("UPDATE rooms SET now_playing=? WHERE id=?", (nxt["id"] if nxt else None, rid))
        _bump(con, rid)
        return dict(nxt) if nxt else None


class Hub:
    def __init__(self) -> None:
        self.rooms: dict[str, set[WebSocket]] = {}
        self.lock = asyncio.Lock()

    async def join(self, rid: str, ws: WebSocket) -> None:
        async with self.lock:
            self.rooms.setdefault(rid, set()).add(ws)

    async def leave(self, rid: str, ws: WebSocket) -> None:
        async with self.lock:
            self.rooms.get(rid, set()).discard(ws)

    def count(self, rid: str) -> int:
        return len(self.rooms.get(rid, ()))

    async def send(self, rid: str, msg: dict[str, Any]) -> None:
        data = json.dumps(msg, ensure_ascii=False)
        dead = []
        for ws in list(self.rooms.get(rid, ())):
            try:
                await ws.send_text(data)
            except Exception:
                dead.append(ws)
        for ws in dead:
            await self.leave(rid, ws)

    async def broadcast_state(self, rid: str) -> None:
        snap = snapshot(rid)
        snap["devices"] = self.count(rid)
        await self.send(rid, snap)


hub = Hub()
