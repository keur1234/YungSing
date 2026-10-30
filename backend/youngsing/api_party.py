"""Party mode API + WebSocket."""
from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from . import db, party
from .auth import COOKIE, User, create_session, current_user, rate_limit, require_admin, tag
from .netinfo import lan_urls

router = APIRouter(prefix="/api/party")


def _member(rid: str, user: User) -> None:
    r = party.get_room(rid)
    if not r or not r["active"]:
        raise HTTPException(404, "ไม่พบห้อง หรือห้องปิดแล้ว")
    if not (user.is_admin or user.room_id == rid):
        raise HTTPException(403, "ต้องเข้าห้องด้วย PIN ก่อน")


class RoomIn(BaseModel):
    name: str = ""


@router.post("/rooms")
async def create(body: RoomIn, user: User = Depends(require_admin)):
    r = party.create_room(body.name or "ปาร์ตี้คาราโอเกะ")
    return info(r["id"], user)


@router.get("/active")
def active(user: User = Depends(current_user)):
    r = party.active_room()
    if not r:
        return {"room": None}
    out = {"room": {"id": r["id"], "name": r["name"]}, "member": user.is_admin or user.room_id == r["id"]}
    return out


@router.get("/rooms/{rid}/info")
def info(rid: str, user: User = Depends(require_admin)):
    r = party.get_room(rid)
    if not r:
        raise HTTPException(404, "ไม่พบห้อง")
    urls = lan_urls()
    return {"id": r["id"], "name": r["name"], "pin": r["pin"], "active": bool(r["active"]),
            "join_urls": [f"{u}/remote/{r['id']}" for u in urls], "lan": bool(urls)}


@router.post("/rooms/{rid}/close")
async def close(rid: str, user: User = Depends(require_admin)):
    db.execute("UPDATE rooms SET active=0 WHERE id=?", rid)
    await party.hub.send(rid, {"type": "closed"})
    return {"ok": True}


class JoinIn(BaseModel):
    pin: str = Field(..., max_length=8)
    name: str = Field("", max_length=40)


@router.post("/rooms/{rid}/join")
def join(rid: str, body: JoinIn, request: Request, response: Response, user: User = Depends(current_user)):
    rate_limit(request, "join")
    r = party.get_room(rid)
    if not r or not r["active"]:
        raise HTTPException(404, "ไม่พบห้อง หรือห้องปิดแล้ว")
    if body.pin.strip() != r["pin"]:
        raise HTTPException(403, "PIN ไม่ถูกต้อง")
    tok = create_session("guest", rid, body.name.strip())
    response.set_cookie(COOKIE, tok, httponly=True, samesite="lax", max_age=60 * 60 * 24 * 30)
    return {"ok": True, "token": tok, "room": {"id": rid, "name": r["name"]}}


@router.get("/rooms/{rid}/state")
def state(rid: str, user: User = Depends(current_user)):
    _member(rid, user)
    s = party.snapshot(rid)
    s["devices"] = party.hub.count(rid)
    s["can_manage"] = user.is_admin
    return s


class AddIn(BaseModel):
    song_id: str
    singer: str = Field("", max_length=40)
    client_request_id: str = Field(..., min_length=6, max_length=64)


@router.post("/rooms/{rid}/queue")
async def add(rid: str, body: AddIn, user: User = Depends(current_user)):
    _member(rid, user)
    try:
        res = party.add(rid, body.song_id, body.singer or user.name, body.client_request_id, tag(user.token))
    except ValueError as e:
        raise HTTPException(400, str(e))
    await party.hub.broadcast_state(rid)
    return res


@router.delete("/rooms/{rid}/queue/{item_id}")
async def remove(rid: str, item_id: int, user: User = Depends(current_user)):
    _member(rid, user)
    it = db.one("SELECT * FROM queue_items WHERE id=? AND room_id=?", item_id, rid)
    if not it:
        raise HTTPException(404)
    if not user.is_admin and it["added_by"] != tag(user.token):
        raise HTTPException(403, "ลบได้เฉพาะเพลงที่คุณเพิ่มเอง")
    party.remove(rid, item_id)
    await party.hub.broadcast_state(rid)
    return {"ok": True}


class MoveIn(BaseModel):
    to: int


@router.post("/rooms/{rid}/queue/{item_id}/move")
async def move(rid: str, item_id: int, body: MoveIn, user: User = Depends(require_admin)):
    try:
        party.move(rid, item_id, body.to)
    except ValueError as e:
        raise HTTPException(400, str(e))
    await party.hub.broadcast_state(rid)
    return {"ok": True}


class NextIn(BaseModel):
    expected_item: int | None = None
    state: str = "done"


@router.post("/rooms/{rid}/next")
async def next_(rid: str, body: NextIn, user: User = Depends(require_admin)):
    nxt = party.advance(rid, "skipped" if body.state == "skipped" else "done", body.expected_item)
    await party.hub.broadcast_state(rid)
    return {"now_playing": nxt}


class CmdIn(BaseModel):
    cmd: str
    value: float | None = None


ALLOWED_CMDS = {"play", "pause", "restart", "skip", "guide_on", "guide_off", "volume", "key", "tempo"}


@router.post("/rooms/{rid}/command")
async def command(rid: str, body: CmdIn, user: User = Depends(require_admin)):
    if body.cmd not in ALLOWED_CMDS:
        raise HTTPException(400, "unknown command")
    await party.hub.send(rid, {"type": "command", "cmd": body.cmd, "value": body.value})
    return {"ok": True}


async def ws_endpoint(ws: WebSocket, rid: str):
    # auth via cookie / token query (same rules as HTTP)
    from .auth import is_local
    from .config import config

    tok = ws.cookies.get(COOKIE) or ws.query_params.get("token")
    s = db.one("SELECT * FROM sessions WHERE token=?", tok) if tok else None
    local = ws.client is not None and ws.client.host in ("127.0.0.1", "::1")
    admin = (s and s["role"] == "admin") or (local and config.trust_localhost_admin)
    r = party.get_room(rid)
    _ = is_local
    if not r or not r["active"] or not (admin or (s and s["room_id"] == rid)):
        await ws.close(code=4403)
        return
    await ws.accept()
    await party.hub.join(rid, ws)
    try:
        await party.hub.broadcast_state(rid)
        while True:
            try:
                msg = await asyncio.wait_for(ws.receive_text(), timeout=45)
            except asyncio.TimeoutError:
                await ws.send_text(json.dumps({"type": "ping"}))
                continue
            try:
                data = json.loads(msg)
            except json.JSONDecodeError:
                continue
            t = data.get("type")
            if t == "hello":
                snap = party.snapshot(rid)
                snap["devices"] = party.hub.count(rid)
                await ws.send_text(json.dumps(snap, ensure_ascii=False))
            elif t == "player" and admin:
                # host player status relayed to remotes (now playing, position, paused)
                await party.hub.send(rid, {"type": "player", **{k: data.get(k) for k in
                                                                ("item_id", "song_id", "position", "duration",
                                                                 "paused", "key", "tempo", "guide")}})
    except WebSocketDisconnect:
        pass
    finally:
        await party.hub.leave(rid, ws)
        try:
            await party.hub.broadcast_state(rid)
        except Exception:
            pass
