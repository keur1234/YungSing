"""Creator Studio API (admin only)."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from urllib.parse import unquote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from . import db, importer, jobs, lyrics, render, storage
from .api_common import get_song, send_file, song_public
from .auth import User, require_admin
from .media import MediaError, probe, run
from .providers import importers

router = APIRouter(prefix="/api/studio", dependencies=[Depends(require_admin)])


def _song(song_id: str) -> dict:
    return get_song(song_id, None, require_published=False)


# ------------------------------------------------------------------ import

@router.post("/upload")
async def upload(request: Request, filename: str, title: str = "", artist: str = "", language: str = "",
                 genre: str = "", tags: str = "", keep_video: bool = True, mode: str = "fast"):
    """Raw-body streaming upload (no multipart spooling, constant memory, real size limit)."""
    fname = importer.safe_filename(unquote(filename))
    cl = int(request.headers.get("content-length") or 0)
    if cl and cl > importer.max_bytes():
        raise HTTPException(413, f"ไฟล์ใหญ่เกินขนาดที่อนุญาต ({importer.max_bytes() // 1024**2} MB)")
    try:
        storage.ensure_space(cl * 4)
    except OSError as e:
        raise HTTPException(507, str(e))
    tmp = importer.new_incoming(Path(fname).suffix.lower()[:8])
    h = hashlib.sha256()
    size = 0
    try:
        with open(tmp, "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > importer.max_bytes():
                    raise HTTPException(413, "ไฟล์ใหญ่เกินขนาดที่อนุญาต")
                h.update(chunk)
                f.write(chunk)
        if size == 0:
            raise HTTPException(400, "ไฟล์ว่างเปล่า")
        import anyio

        try:
            s = await anyio.to_thread.run_sync(lambda: importer.import_file(
                tmp, fname, meta={"title": title, "artist": artist, "genre": genre, "tags": tags}, language=language,
                keep_video=keep_video, separation_mode="quality" if mode == "quality" else "fast", sha=h.hexdigest()))
        except importer.DuplicateError as e:
            raise HTTPException(409, {"message": f"ไฟล์นี้มีอยู่แล้วในคลัง: {e.song['title']}",
                                      "song": song_public(e.song, True)})
        except MediaError as e:
            raise HTTPException(422, str(e))
        except OSError as e:
            raise HTTPException(507, str(e))
        return song_public(s, True)
    finally:
        tmp.unlink(missing_ok=True)


class UrlImport(BaseModel):
    url: str = Field(..., max_length=2000)
    title: str = ""
    artist: str = ""
    language: str = ""
    mode: str = "fast"
    keep_video: bool = False
    rights_confirmed: bool = False


@router.post("/import-url")
def import_url(body: UrlImport):
    if importers.is_youtube(body.url):
        from .config import config

        if not config.youtube_enabled:
            raise HTTPException(403, "ปิดการนำเข้าจาก YouTube ไว้ใน config.toml (youtube_enabled = false)")
        ok, why = importers.youtube_available()
        if not ok:
            raise HTTPException(501, why)
        if not body.rights_confirmed:
            raise HTTPException(400, "ต้องยืนยันว่าคุณมีสิทธิ์ใช้เนื้อหานี้ก่อน")
        return jobs.enqueue("youtube_import", None, body.model_dump(), dedupe=True)
    if not body.url.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "รองรับเฉพาะลิงก์ http/https")
    return jobs.enqueue("url_import", None, body.model_dump(), dedupe=True)


@router.get("/import-capabilities")
def import_caps():
    ok, why = importers.youtube_available()
    return {"youtube": {"available": ok, "reason": why}, "max_upload_mb": importer.max_bytes() // 1024**2,
            "formats": sorted(e.lstrip(".") for e in importer.ALLOWED_EXT)}


# ------------------------------------------------------------------ songs

@router.get("/songs")
def studio_songs():
    rows = db.all_("SELECT * FROM songs ORDER BY created_at DESC")
    act = {}
    for j in jobs.list_jobs(active_only=True, limit=500):
        act.setdefault(j["song_id"], []).append(j)
    last_fail = {r["song_id"]: r for r in db.all_(
        "SELECT song_id, error, type FROM jobs j WHERE status='failed' AND id=(SELECT MAX(id) FROM jobs WHERE "
        "song_id=j.song_id)")}
    out = []
    for s in rows:
        p = song_public(s, True)
        p["active_jobs"] = act.get(s["id"], [])
        p["last_error"] = last_fail.get(s["id"])
        out.append(p)
    return out


@router.get("/songs/{song_id}")
def studio_song(song_id: str):
    s = _song(song_id)
    out = song_public(s, True)
    wd = render.work_dir(song_id)
    sd = render.stems_dir(song_id)
    out["assets"] = {
        "master": (wd / "master.flac").exists(),
        "vocals": (wd / "vocals.flac").exists(),
        "instrumental": (wd / "instrumental.flac").exists(),
        "background": (wd / "background.mp4").exists(),
        "playback": bool(render.playback_dir(s)),
    }
    sep = sd / "separation.json"
    out["separation"] = json.loads(sep.read_text("utf-8")) if sep.exists() else None
    ep = db.one("SELECT * FROM edit_projects WHERE song_id=?", song_id)
    out["edit"] = {"params": db.jloads(ep["params"]) if ep else None, "history": db.jloads(ep["history"], []) if ep else [],
                   "rendered_params": db.jloads(ep["rendered_params"]) if ep else None,
                   "defaults": render.DEFAULT_PARAMS}
    pd = render.playback_dir(s)
    out["render"] = json.loads((pd / "render.json").read_text("utf-8")) if pd and (pd / "render.json").exists() else None
    out["jobs"] = jobs.list_jobs(song_id, limit=30)
    out["exports"] = _exports(song_id)
    return out


class SongPatch(BaseModel):
    title: str | None = Field(None, max_length=200)
    artist: str | None = Field(None, max_length=200)
    language: str | None = Field(None, max_length=10)
    genre: str | None = Field(None, max_length=80)
    tags: list[str] | None = None
    keep_video: bool | None = None
    separation_mode: str | None = None


@router.patch("/songs/{song_id}")
def patch_song(song_id: str, body: SongPatch):
    _song(song_id)
    d = body.model_dump(exclude_none=True)
    sets, args = [], []
    for k, v in d.items():
        if k == "tags":
            v = [t.strip()[:40] for t in v if t.strip()][:20]
            sets += ["tags=?", "tags_norm=?"]
            args += [json.dumps(v, ensure_ascii=False), lyrics.norm(" ".join(v))]
            continue
        if k == "separation_mode" and v not in ("fast", "quality"):
            raise HTTPException(400, "โหมดไม่ถูกต้อง")
        if k == "title" and not str(v).strip():
            raise HTTPException(400, "ต้องมีชื่อเพลง")
        sets.append(f"{k}=?")
        args.append(int(v) if isinstance(v, bool) else str(v).strip())
        if k in ("title", "artist"):
            sets.append(f"{k}_norm=?")
            args.append(lyrics.norm(str(v)))
    if sets:
        db.execute(f"UPDATE songs SET {', '.join(sets)}, updated_at=? WHERE id=?", *args, db.now(), song_id)
    if d.get("keep_video"):
        s = _song(song_id)
        if s["has_video"] and not (render.work_dir(song_id) / "background.mp4").exists() and s["stage"]:
            jobs.enqueue("prepare", song_id)
    return studio_song(song_id)


@router.post("/songs/{song_id}/cover")
async def upload_cover(song_id: str, request: Request):
    _song(song_id)
    body = await request.body()
    if len(body) > 15 * 1024 * 1024:
        raise HTTPException(413, "รูปใหญ่เกิน 15 MB")
    cdir = storage.song_dir("covers", song_id)
    tmp = cdir / ".upload"
    tmp.write_bytes(body)
    try:
        info_ok = False
        try:
            import subprocess

            from .media import tool

            out = subprocess.run([tool("ffprobe"), "-v", "error", "-select_streams", "v:0", "-show_entries",
                                  "stream=codec_name,width,height", "-of", "json", str(tmp)], capture_output=True,
                                 text=True, timeout=30)
            codec = (json.loads(out.stdout or "{}").get("streams") or [{}])[0].get("codec_name")
            info_ok = codec in ("mjpeg", "png", "webp", "bmp", "gif")
        except Exception:
            info_ok = False
        if not info_ok:
            raise HTTPException(422, "ไฟล์นี้ไม่ใช่รูปภาพที่รองรับ (JPG/PNG/WebP)")
        dst = cdir / "cover.jpg"
        t2 = cdir / ".cover.jpg"
        run(["-i", str(tmp), "-frames:v", "1", "-vf", "scale='min(800,iw)':-2", "-f", "image2", str(t2)], label="cover")
        t2.replace(dst)
        db.execute("UPDATE songs SET cover_path=?, updated_at=? WHERE id=?", storage.rel(dst), db.now(), song_id)
    finally:
        tmp.unlink(missing_ok=True)
    return {"ok": True}


@router.delete("/songs/{song_id}")
def delete_song(song_id: str):
    _song(song_id)
    for j in jobs.list_jobs(song_id, active_only=True):
        jobs.cancel(j["id"])
    # move files to data/trash/<id> (recoverable by hand) instead of erasing them
    trash = storage.kind_dir("trash") / song_id
    trash.mkdir(parents=True, exist_ok=True)
    for kind in ("originals", "work", "stems", "previews", "renders", "exports", "covers"):
        p = storage.song_dir(kind, song_id, create=False)
        if p.exists():
            try:
                p.rename(trash / kind)
            except OSError:
                storage.remove_tree(p)
    db.execute("DELETE FROM queue_items WHERE song_id=?", song_id)
    db.execute("DELETE FROM songs WHERE id=?", song_id)
    return {"ok": True, "trash": f"data/trash/{song_id}"}


class RunStage(BaseModel):
    stage: str
    mode: str | None = None
    language: str | None = None
    model: str | None = None
    chain: bool = False
    overwrite: bool = False


@router.post("/songs/{song_id}/run")
def run_stage(song_id: str, body: RunStage):
    _song(song_id)
    if body.stage not in jobs.PIPELINE:
        raise HTTPException(400, "unknown stage")
    params = {k: v for k, v in {"mode": body.mode, "language": body.language, "model": body.model,
                                "overwrite": body.overwrite or None}.items() if v}
    return jobs.enqueue(body.stage, song_id, params, chain=body.chain)


@router.get("/songs/{song_id}/audio/{name}")
def studio_audio(song_id: str, name: str):
    s = _song(song_id)
    if name == "original":
        p = storage.abs_(s["original_path"])
        return send_file(p, download_name=s["original_filename"])
    if name not in ("master.flac", "vocals.flac", "instrumental.flac", "background.mp4"):
        raise HTTPException(404)
    return send_file(render.work_dir(song_id) / name, cache=False)


@router.get("/songs/{song_id}/peaks/{name}")
def studio_peaks(song_id: str, name: str):
    _song(song_id)
    if name not in ("master", "vocals", "instrumental"):
        raise HTTPException(404)
    return send_file(render.work_dir(song_id) / f"peaks_{name}.json", cache=False)


# ------------------------------------------------------------------ editor

class EditIn(BaseModel):
    params: dict
    history: list = Field(default_factory=list)


@router.get("/songs/{song_id}/edit")
def get_edit(song_id: str):
    s = _song(song_id)
    ep = db.one("SELECT * FROM edit_projects WHERE song_id=?", song_id)
    params = render.clean_params(db.jloads(ep["params"]) if ep else None, s["duration"])
    lr = db.one("SELECT data FROM lyrics WHERE song_id=?", song_id)
    rep = lyrics.trim_report(json.loads(lr["data"]), params["trim_start"], params["trim_end"]) if lr else None
    return {"params": params, "history": db.jloads(ep["history"], []) if ep else [],
            "rendered_params": db.jloads(ep["rendered_params"]) if ep else None, "trim_report": rep,
            "defaults": render.DEFAULT_PARAMS}


@router.put("/songs/{song_id}/edit")
def save_edit(song_id: str, body: EditIn):
    s = _song(song_id)
    params = render.clean_params(body.params, s["duration"])
    hist = body.history[-100:]
    db.execute("INSERT INTO edit_projects(song_id,params,history,updated_at) VALUES(?,?,?,?) ON CONFLICT(song_id) DO "
               "UPDATE SET params=excluded.params, history=excluded.history, updated_at=excluded.updated_at",
               song_id, json.dumps(params), json.dumps(hist), db.now())
    return get_edit(song_id)


@router.post("/songs/{song_id}/edit/render")
def render_edit(song_id: str):
    s = _song(song_id)
    if not (render.stems_dir(song_id) / "vocals.wav").exists():
        raise HTTPException(409, "ต้องแยกเสียงให้เสร็จก่อน")
    _ = s
    return jobs.enqueue("render_edit", song_id, {}, priority=5)


# ------------------------------------------------------------------ lyrics

@router.get("/songs/{song_id}/lyrics")
def get_lyrics(song_id: str):
    s = _song(song_id)
    lr = db.one("SELECT * FROM lyrics WHERE song_id=?", song_id)
    ep = db.one("SELECT params FROM edit_projects WHERE song_id=?", song_id)
    params = render.clean_params(db.jloads(ep["params"]) if ep else None, s["duration"])
    data = json.loads(lr["data"]) if lr else lyrics.empty(s["language"])
    return {"data": data, "status": lr["status"] if lr else "none", "has_ai": bool(lr and lr["ai_data"]),
            "trim": {"start": params["trim_start"], "end": params["trim_end"]},
            "trim_report": lyrics.trim_report(data, params["trim_start"], params["trim_end"]),
            "flag_text": lyrics.FLAG_TEXT, "duration": s["duration"]}


class LyricsIn(BaseModel):
    data: dict
    status: str = "draft"


def _save_lyrics(song_id: str, data: dict, status: str) -> None:
    db.execute("INSERT INTO lyrics(song_id,data,status,updated_at) VALUES(?,?,?,?) ON CONFLICT(song_id) DO UPDATE SET "
               "data=excluded.data, status=excluded.status, updated_at=excluded.updated_at",
               song_id, json.dumps(data, ensure_ascii=False), status, db.now())
    db.execute("UPDATE songs SET lyrics_status=?, updated_at=? WHERE id=?", status, db.now(), song_id)


@router.put("/songs/{song_id}/lyrics")
def put_lyrics(song_id: str, body: LyricsIn):
    s = _song(song_id)
    if body.status not in ("draft", "reviewed", "published"):
        raise HTTPException(400, "สถานะไม่ถูกต้อง")
    if body.status == "published" and s["status"] != "published":
        raise HTTPException(400, "เผยแพร่เนื้อร้องได้เมื่อเผยแพร่เพลงแล้ว")
    data = lyrics.clean(body.data, s["duration"])
    if data.get("source") == "ai" and body.status != "draft":
        data["source"] = "ai-reviewed"
    _save_lyrics(song_id, data, body.status)
    return get_lyrics(song_id)


class LyricsText(BaseModel):
    text: str = Field(..., max_length=200_000)
    format: str = "lrc"


@router.post("/songs/{song_id}/lyrics/import")
def import_lyrics(song_id: str, body: LyricsText):
    s = _song(song_id)
    fmt = body.format.lower()
    try:
        data = lyrics.parse_srt(body.text, s["duration"]) if fmt == "srt" else lyrics.parse_lrc(body.text, s["duration"])
    except Exception as e:
        raise HTTPException(422, f"อ่านไฟล์ {fmt.upper()} ไม่ได้: {e}")
    if not data["lines"]:
        raise HTTPException(422, f"ไม่พบบรรทัดที่มีเวลาในไฟล์ {fmt.upper()}")
    data["language"] = s["language"]
    return {"data": data}  # returned for the editor to review; saved when the user presses save


@router.post("/songs/{song_id}/lyrics/align")
def align_lyrics(song_id: str, body: LyricsText):
    s = _song(song_id)
    lr = db.one("SELECT ai_data FROM lyrics WHERE song_id=?", song_id)
    ai = db.jloads(lr["ai_data"]) if lr else None
    data = lyrics.align_text(body.text, ai, s["duration"], s["language"])
    n_need = sum(1 for ln in data["lines"] if ln.get("needs_timing"))
    return {"data": data, "aligned_with_ai": bool(ai), "needs_timing": n_need}


class AlignIn(BaseModel):
    line_ids: list[str] | None = None
    adjust_lines: bool = True
    overwrite_manual: bool = False


@router.post("/songs/{song_id}/lyrics/align-words")
def align_words(song_id: str, body: AlignIn):
    """Forced-align the saved lyric text word by word (text is never changed)."""
    _song(song_id)
    if not (render.stems_dir(song_id) / "vocals.wav").exists():
        raise HTTPException(409, "ต้องแยกเสียงร้องก่อน จึงจะจัดเวลารายคำได้")
    if not db.one("SELECT 1 FROM lyrics WHERE song_id=?", song_id):
        raise HTTPException(409, "ยังไม่มีเนื้อร้องที่บันทึกไว้")
    return jobs.enqueue("align", song_id, body.model_dump(exclude_none=True), priority=5)


@router.get("/songs/{song_id}/lyrics/export")
def export_lyrics(song_id: str, format: str = "lrc", timeline: str = "playback"):
    s = _song(song_id)
    lr = db.one("SELECT data FROM lyrics WHERE song_id=?", song_id)
    if not lr:
        raise HTTPException(404, "ยังไม่มีเนื้อร้อง")
    data = json.loads(lr["data"])
    if timeline == "playback":
        data = lyrics.for_playback(data, s["trim_start"], s["trim_end"])
    body = lyrics.to_srt(data) if format == "srt" else lyrics.to_lrc(data, s)
    fname = f"{s['title']}.{ 'srt' if format == 'srt' else 'lrc'}"
    from urllib.parse import quote

    return PlainTextResponse(body, headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(fname)}"})


# ------------------------------------------------------------------ publish / export

class PublishIn(BaseModel):
    publish_lyrics: bool = True


@router.post("/songs/{song_id}/publish")
def publish(song_id: str, body: PublishIn):
    s = _song(song_id)
    if not render.playback_dir(s):
        raise HTTPException(409, "ยังไม่มีไฟล์สำหรับเล่น (ต้องผ่านขั้น 'สร้างไฟล์สำหรับเล่น' ก่อน)")
    db.execute("UPDATE songs SET status='published', published_at=COALESCE(published_at, ?), updated_at=? WHERE id=?",
               db.now(), db.now(), song_id)
    lr = db.one("SELECT status FROM lyrics WHERE song_id=?", song_id)
    if lr and body.publish_lyrics and lr["status"] == "reviewed":
        db.execute("UPDATE lyrics SET status='published' WHERE song_id=?", song_id)
        db.execute("UPDATE songs SET lyrics_status='published' WHERE id=?", song_id)
    return studio_song(song_id)


@router.post("/songs/{song_id}/unpublish")
def unpublish(song_id: str):
    _song(song_id)
    db.execute("UPDATE songs SET status='ready' WHERE id=?", song_id)
    db.execute("UPDATE lyrics SET status='reviewed' WHERE song_id=? AND status='published'", song_id)
    db.execute("UPDATE songs SET lyrics_status=(SELECT status FROM lyrics WHERE song_id=?) WHERE id=? AND "
               "EXISTS(SELECT 1 FROM lyrics WHERE song_id=?)", song_id, song_id, song_id)
    jobs.settle_song_status(song_id)
    return studio_song(song_id)


class ExportIn(BaseModel):
    kind: str
    format: str = "wav"
    guide_db: float | None = None
    resolution: str = "1080p"
    background: str = "stage"
    position: str = "center"
    font_size: int = Field(100, ge=36, le=140)
    highlight_mode: str = "auto"
    notes: bool = True  # scrolling melody strip (when the song's melody has been extracted)
    color1: str = "#3A2508"
    color2: str = "#0D0D10"


@router.post("/songs/{song_id}/export")
def export(song_id: str, body: ExportIn):
    s = _song(song_id)
    if not render.playback_dir(s):
        raise HTTPException(409, "ต้องสร้างไฟล์สำหรับเล่นก่อน")
    if body.kind == "audio":
        return jobs.enqueue("export_audio", song_id, {"format": body.format, "guide_db": body.guide_db}, priority=1)
    if body.kind == "video":
        import re

        for c in (body.color1, body.color2):
            if not re.fullmatch(r"#[0-9A-Fa-f]{6}", c):
                raise HTTPException(400, "สีไม่ถูกต้อง")
        p = body.model_dump()
        p.pop("kind")
        return jobs.enqueue("export_video", song_id, p, priority=1)
    raise HTTPException(400, "unknown export kind")


def _exports(song_id: str) -> list[dict]:
    d = storage.song_dir("exports", song_id, create=False)
    if not d.exists():
        return []
    return sorted([{"name": f.name, "bytes": f.stat().st_size, "url": f"/api/studio/songs/{song_id}/exports/{f.name}"}
                   for f in d.iterdir() if f.is_file() and not f.name.startswith(".")], key=lambda x: x["name"],
                  reverse=True)


@router.get("/songs/{song_id}/exports/{name}")
def get_export(song_id: str, name: str):
    _song(song_id)
    d = storage.song_dir("exports", song_id, create=False)
    try:
        p = storage.safe_child(d, name)
    except storage.PathError:
        raise HTTPException(400, "ชื่อไฟล์ไม่ถูกต้อง")
    return send_file(p, download_name=name)
