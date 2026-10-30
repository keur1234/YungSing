"""Household auth: admin (creator) vs guest. Tokens are random and stored in SQLite.

* Requests from this computer (127.0.0.1/::1) are admin when trust_localhost_admin = true.
* Other devices become admin only with the admin PIN; guests join a party room with its PIN.
"""
from __future__ import annotations

import secrets
import time
from collections import defaultdict
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request

from . import db
from .config import config

COOKIE = "ys_session"
_attempts: dict[str, list[float]] = defaultdict(list)


@dataclass
class User:
    role: str  # admin | guest | anon
    token: str | None = None
    room_id: str | None = None
    name: str = ""
    local: bool = False

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def client_ip(request: Request) -> str:
    return request.client.host if request.client else ""


def is_local(request: Request) -> bool:
    return client_ip(request) in ("127.0.0.1", "::1", "localhost")


def rate_limit(request: Request, key: str = "pin", limit: int = 8, window: float = 60) -> None:
    k = f"{key}:{client_ip(request)}"
    now = time.time()
    _attempts[k] = [t for t in _attempts[k] if now - t < window]
    if len(_attempts[k]) >= limit:
        raise HTTPException(429, "ลองหลายครั้งเกินไป กรุณารอ 1 นาที")
    _attempts[k].append(now)


def tag(token: str | None) -> str:
    """Public, non-secret identifier for a session (safe to broadcast to other devices)."""
    import hashlib

    return hashlib.sha256((token or "host").encode()).hexdigest()[:16]


def create_session(role: str, room_id: str | None = None, name: str = "") -> str:
    tok = secrets.token_urlsafe(24)
    db.execute("INSERT INTO sessions(token,role,room_id,name,created_at) VALUES(?,?,?,?,?)", tok, role, room_id,
               name[:40], db.now())
    return tok


def current_user(request: Request) -> User:
    tok = request.cookies.get(COOKIE) or request.headers.get("X-YS-Token") or request.query_params.get("token")
    local = is_local(request)
    s = db.one("SELECT * FROM sessions WHERE token=?", tok) if tok else None
    if s:
        role = s["role"]
        if local and config.trust_localhost_admin:
            role = "admin"
        return User(role, tok, s["room_id"], s["name"], local)
    if local and config.trust_localhost_admin:
        return User("admin", None, None, "", True)
    return User("anon", None, None, "", local)


def require_admin(user: User = Depends(current_user)) -> User:
    if not user.is_admin:
        raise HTTPException(403, "ต้องเข้าสู่ระบบผู้ดูแล (Creator) ก่อน")
    return user


def check_pin(pin: str) -> bool:
    return secrets.compare_digest(str(pin).strip(), str(config.admin_pin))
