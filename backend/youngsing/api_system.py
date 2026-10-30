"""Auth, system status, models, jobs, backup/restore."""
from __future__ import annotations

import asyncio
import json
import platform
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from . import __version__, backup, db, jobs, media, models_mgr, storage
from .api_common import send_file
from .auth import COOKIE, User, check_pin, create_session, current_user, rate_limit, require_admin
from .config import config
from .netinfo import https_urls, lan_ips, lan_urls
from .providers import importers

router = APIRouter(prefix="/api")


@router.get("/me")
def me(user: User = Depends(current_user)):
    from .auth import tag

    return {"role": user.role, "name": user.name, "room_id": user.room_id, "local": user.local, "tag": tag(user.token),
            "lan_mode": config.host not in ("127.0.0.1", "localhost"), "version": __version__}


class PinIn(BaseModel):
    pin: str


@router.post("/auth/admin")
def login(body: PinIn, request: Request, response: Response):
    rate_limit(request, "admin", limit=5)
    if not check_pin(body.pin):
        raise HTTPException(403, "PIN ไม่ถูกต้อง")
    tok = create_session("admin")
    response.set_cookie(COOKIE, tok, httponly=True, samesite="lax", max_age=60 * 60 * 24 * 30)
    return {"ok": True, "token": tok}


@router.post("/auth/logout")
def logout(response: Response, user: User = Depends(current_user)):
    if user.token:
        db.execute("DELETE FROM sessions WHERE token=?", user.token)
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/system/lan")
def lan():
    from . import tls

    return {"lan_mode": config.host not in ("127.0.0.1", "localhost"), "urls": lan_urls(), "port": config.port,
            "https_urls": https_urls(), "https_port": config.https_port,
            "ca_url": "/ca.crt" if https_urls() and tls.ca_der() else None, "ca_fingerprint": tls.ca_fingerprint()}


@router.get("/system/status")
def status(user: User = Depends(require_admin)):
    ws = db.get_setting("worker_status", {}) or {}
    alive = bool(ws.get("time") and time.time() - ws["time"] < 15 and not ws.get("stopped"))
    sizes = {k: storage.dir_size(storage.kind_dir(k)) for k in
             ("originals", "work", "stems", "previews", "renders", "exports", "models", "backups")}
    yt_ok, yt_why = importers.youtube_available()
    try:
        ff = media.available()
    except Exception as e:
        ff = {"error": str(e)}
    free = storage.disk_free_gb()
    return {
        "version": __version__, "python": platform.python_version(), "os": platform.platform(),
        "worker": {"alive": alive, **ws},
        "ffmpeg": ff,
        "disk": {"free_gb": round(free, 1), "min_free_gb": config.min_free_gb, "low": free < config.min_free_gb * 2,
                 "data_dir": str(config.data_dir), "sizes": sizes},
        "lan": {"mode": config.host not in ("127.0.0.1", "localhost"), "host": config.host, "port": config.port,
                "ips": lan_ips(), "urls": lan_urls(), "https_urls": https_urls(),
                "https_port": config.https_port},
        "youtube": {"available": yt_ok, "reason": yt_why, "enabled": config.youtube_enabled},
        "ai": {"device_pref": config.device, "separation_fast": config.separation_model_fast,
               "separation_quality": config.separation_model_quality, "whisper_gpu": config.whisper_model_gpu,
               "whisper_cpu": config.whisper_model_cpu},
        "max_upload_mb": config.max_upload_mb,
    }


@router.get("/models")
def models(user: User = Depends(require_admin)):
    active = {j["params"].get("model"): j for j in jobs.list_jobs(active_only=True) if j["type"] == "download_model"}
    out = models_mgr.status()
    for m in out:
        m["job"] = active.get(m["id"])
    return out


@router.post("/models/{model_id}/download")
def model_download(model_id: str, user: User = Depends(require_admin)):
    if model_id not in {m["id"] for m in models_mgr.status()}:
        raise HTTPException(404, "ไม่รู้จักโมเดลนี้")
    return jobs.enqueue("download_model", None, {"model": model_id})


# ------------------------------------------------------------------ jobs

@router.get("/jobs")
def list_jobs(song_id: str | None = None, active: bool = False, user: User = Depends(require_admin)):
    return jobs.list_jobs(song_id, active)


@router.get("/jobs/{job_id}")
def get_job(job_id: int, user: User = Depends(current_user)):
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404)
    if not user.is_admin and j["type"] != "variant":
        raise HTTPException(403)
    return j


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: int, user: User = Depends(require_admin)):
    return jobs.cancel(job_id)


@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: int, user: User = Depends(require_admin)):
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404)
    if j["status"] not in ("failed", "canceled"):
        raise HTTPException(409, "งานนี้ไม่ได้ล้มเหลว/ถูกยกเลิก")
    return jobs.retry(job_id)


@router.get("/jobs-stream")
async def jobs_stream(request: Request, user: User = Depends(require_admin)):
    """SSE: pushes the active/recent job list whenever it changes."""

    async def gen():
        last = None
        while not await request.is_disconnected():
            rows = db.all_("SELECT id, song_id, type, status, progress, message, error, updated_at FROM jobs "
                           "WHERE status IN ('queued','running') OR updated_at > datetime('now','-60 seconds') "
                           "ORDER BY id DESC LIMIT 50")
            for r in rows:
                r["label"] = jobs.LABEL.get(r["type"], r["type"])
            payload = json.dumps(rows, ensure_ascii=False)
            if payload != last:
                last = payload
                yield f"data: {payload}\n\n"
            else:
                yield ": keepalive\n\n"
            await asyncio.sleep(1.0)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------ backup / restore

class BackupIn(BaseModel):
    include_media: bool = False


@router.post("/system/backup")
async def make_backup(body: BackupIn, user: User = Depends(require_admin)):
    import anyio

    p = await anyio.to_thread.run_sync(lambda: backup.create(body.include_media))
    return {"name": p.name, "bytes": p.stat().st_size}


@router.get("/system/backups")
def list_backups(user: User = Depends(require_admin)):
    d = storage.kind_dir("backups")
    return sorted([{"name": f.name, "bytes": f.stat().st_size, "time": f.stat().st_mtime} for f in d.glob("*.zip")],
                  key=lambda x: -x["time"])


@router.get("/system/backups/{name}")
def get_backup(name: str, user: User = Depends(require_admin)):
    try:
        p = storage.safe_child(storage.kind_dir("backups"), name)
    except storage.PathError:
        raise HTTPException(400, "ชื่อไฟล์ไม่ถูกต้อง")
    return send_file(p, download_name=name, cache=False)


@router.post("/system/restore")
async def restore(request: Request, user: User = Depends(require_admin)):
    import anyio

    tmp = storage.kind_dir("incoming") / f"restore-{db.new_id()}.zip"
    size = 0
    with open(tmp, "wb") as f:
        async for chunk in request.stream():
            size += len(chunk)
            if size > 50 * 1024**3:
                raise HTTPException(413, "ไฟล์ใหญ่เกินไป")
            f.write(chunk)
    try:
        res = await anyio.to_thread.run_sync(lambda: backup.restore(tmp))
    except (ValueError, OSError) as e:
        raise HTTPException(422, str(e))
    except Exception as e:
        raise HTTPException(422, f"กู้คืนไม่สำเร็จ: {e}")
    finally:
        tmp.unlink(missing_ok=True)
    db.reset_thread_connection()
    return res
