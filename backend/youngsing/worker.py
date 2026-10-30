"""Background worker process (separate from the API).

    python -m youngsing.worker

Lanes run in their own threads so a quick key/tempo render never waits behind a long AI job:
  heavy: AI separation / transcription — strictly one at a time (one model resident)
  light: ffmpeg renders/exports
  net:   downloads (models, URL / YouTube imports)
Every stage writes to temp files and renames atomically, so a restart simply re-runs the
stage that was interrupted.
"""
from __future__ import annotations

import json
import logging
import os
import signal
import threading
import time
import traceback
from logging.handlers import RotatingFileHandler

from . import db, importer, jobs, lyrics, render, storage
from .config import config
from .media import Canceled as FFCanceled
from .media import MediaError, extract_audio, extract_cover, peaks, run, video_thumbnail
from .providers.base import Canceled, JobContext, torch_device

log = logging.getLogger("youngsing.worker")
STOP = threading.Event()


def setup_logging() -> None:
    logdir = storage.kind_dir("logs")
    h = RotatingFileHandler(logdir / "worker.log", maxBytes=5_000_000, backupCount=3, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(h)
    sh = logging.StreamHandler()
    sh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(threadName)s] %(message)s"))
    root.addHandler(sh)


def song(song_id: str) -> dict:
    s = db.one("SELECT * FROM songs WHERE id=?", song_id)
    if not s:
        raise MediaError("ไม่พบเพลง (อาจถูกลบแล้ว)")
    return s


def set_stage(song_id: str, stage: str) -> None:
    db.execute("UPDATE songs SET stage=?, updated_at=? WHERE id=?", stage, db.now(), song_id)


# ------------------------------------------------------------------ handlers

def h_prepare(job: dict, ctx: JobContext) -> dict:
    s = song(job["song_id"])
    orig = storage.abs_(s["original_path"])
    if not orig or not orig.exists():
        raise MediaError("ไม่พบไฟล์ต้นฉบับ")
    wd = render.work_dir(s["id"])
    master = wd / "master.wav"
    if not master.exists():
        storage.ensure_space(int(s["duration"] * 44100 * 2 * 4 * 6))
        tmp = storage.tmp_path(master)
        extract_audio(orig, tmp, duration=s["duration"], progress=lambda v, m: ctx.progress(v * 0.7, "แยก audio track"),
                      cancel=ctx.is_canceled)
        storage.commit_tmp(tmp, master)
    proxy = wd / "master.flac"
    if not proxy.exists():
        tmp = storage.tmp_path(proxy)
        run(["-i", str(master), "-c:a", "flac", "-sample_fmt", "s16", "-f", "flac", str(tmp)], label="proxy",
            cancel=ctx.is_canceled)
        storage.commit_tmp(tmp, proxy)
    ctx.progress(0.85, "สร้าง waveform")
    (wd / "peaks_master.json").write_text(json.dumps(peaks(master)), "utf-8")
    if not s["cover_path"]:
        cdir = storage.song_dir("covers", s["id"])
        cover = cdir / "cover.jpg"
        info = db.jloads(s["media_info"], {})
        ok = False
        if info.get("has_cover_art"):
            ok = extract_cover(orig, cover)
        if not ok and s["has_video"]:
            ok = video_thumbnail(orig, cover, min(30.0, s["duration"] * 0.25))
        if ok:
            db.execute("UPDATE songs SET cover_path=? WHERE id=?", storage.rel(cover), s["id"])
    if s["has_video"] and s["keep_video"]:
        # browser-friendly background copy (H.264, no audio, max 720p); original stays untouched
        bg = wd / "background.mp4"
        if not bg.exists():
            tmp = storage.tmp_path(bg)
            run(["-i", str(orig), "-map", "0:v:0", "-an", "-vf", "scale='min(1280,iw)':-2,fps=30", "-c:v", "libx264",
                 "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-f", "mp4",
                 str(tmp)], duration=s["duration"],
                progress=lambda v, m: ctx.progress(0.88 + v * 0.12, "เตรียมวิดีโอพื้นหลัง"), cancel=ctx.is_canceled,
                label="video background")
            storage.commit_tmp(tmp, bg)
    set_stage(s["id"], "prepare")
    return {"master": "master.wav"}


def h_separate(job: dict, ctx: JobContext) -> dict:
    from .providers.separation import get_provider

    s = song(job["song_id"])
    master = render.work_dir(s["id"]) / "master.wav"
    if not master.exists():
        raise MediaError("ยังไม่มีไฟล์เสียงหลัก ต้องทำขั้น 'เตรียมไฟล์เสียง' ก่อน")
    mode = job["params"].get("mode") or s["separation_mode"] or "fast"
    out = render.stems_dir(s["id"])
    tmp_out = out.with_name(f".tmp-{s['id']}")
    storage.remove_tree(tmp_out)
    res = get_provider().separate(master, tmp_out, mode, ctx)
    ctx.progress(0.99, "บันทึก stems")
    for f in tmp_out.glob("*.wav"):
        os.replace(f, out / f.name)
    storage.remove_tree(tmp_out)
    wd = render.work_dir(s["id"])
    for key in ("vocals", "instrumental"):
        run(["-i", str(out / f"{key}.wav"), "-c:a", "flac", "-sample_fmt", "s16", str(wd / f"{key}.flac")],
            label="proxy")
        (wd / f"peaks_{key}.json").write_text(json.dumps(peaks(out / f"{key}.wav")), "utf-8")
    (out / "separation.json").write_text(json.dumps(res, ensure_ascii=False), "utf-8")
    db.execute("UPDATE songs SET separation_mode=? WHERE id=?", mode, s["id"])
    set_stage(s["id"], "separate")
    return res


def h_transcribe(job: dict, ctx: JobContext) -> dict:
    from .providers.transcription import get_provider

    s = song(job["song_id"])
    voc = render.stems_dir(s["id"]) / "vocals.wav"
    if not voc.exists():
        raise MediaError("ยังไม่มีเสียงร้องที่แยกแล้ว ต้องแยกเสียงก่อน")
    lang = job["params"].get("language") or s["language"] or None
    res = get_provider().transcribe(voc, lang, ctx, job["params"].get("model"))
    data = lyrics.clean(res.pop("lyrics"), s["duration"])
    data["model"] = res.get("model")
    existing = db.one("SELECT * FROM lyrics WHERE song_id=?", s["id"])
    t = db.now()
    keep_user = existing and (existing["status"] != "draft" or db.jloads(existing["data"], {}).get("source") != "ai")
    if keep_user and not job["params"].get("overwrite"):
        # never overwrite lyrics the user has edited/reviewed; keep AI result for alignment only
        db.execute("UPDATE lyrics SET ai_data=?, updated_at=? WHERE song_id=?", json.dumps(data, ensure_ascii=False),
                   t, s["id"])
        res["kept_user_lyrics"] = True
    else:
        db.execute("INSERT INTO lyrics(song_id,data,ai_data,status,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(song_id) "
                   "DO UPDATE SET data=excluded.data, ai_data=excluded.ai_data, status='draft', updated_at=excluded.updated_at",
                   s["id"], json.dumps(data, ensure_ascii=False), json.dumps(data, ensure_ascii=False), "draft", t)
        db.execute("UPDATE songs SET lyrics_status='draft' WHERE id=?", s["id"])
    if not s["language"] and res.get("language"):
        db.execute("UPDATE songs SET language=? WHERE id=?", res["language"], s["id"])
    set_stage(s["id"], "transcribe")
    res["lines"] = len(data["lines"])
    return res


def h_align(job: dict, ctx: JobContext) -> dict:
    """Word-level forced alignment of the current lyric text (AI draft or user-edited) to the vocals."""
    from .providers.alignment import get_provider

    s = song(job["song_id"])
    voc = render.stems_dir(s["id"]) / "vocals.wav"
    if not voc.exists():
        raise MediaError("ยังไม่มีเสียงร้องที่แยกแล้ว ต้องแยกเสียงก่อน")
    row = db.one("SELECT * FROM lyrics WHERE song_id=?", s["id"])
    if not row or not db.jloads(row["data"], {}).get("lines"):
        set_stage(s["id"], "align")
        return {"skipped": "ยังไม่มีเนื้อร้อง — ข้ามขั้นจัดเวลารายคำ"}
    data = db.jloads(row["data"], {})
    p = job["params"]
    only = set(p["line_ids"]) if p.get("line_ids") else None
    stats = get_provider().align(voc, data, ctx, only=only, adjust_lines=p.get("adjust_lines", True),
                                 overwrite_manual=bool(p.get("overwrite_manual")))
    data = lyrics.clean(data, s["duration"])
    # compare-and-save: if the user saved lyrics while we were aligning, keep theirs
    cur = db.one("SELECT updated_at FROM lyrics WHERE song_id=?", s["id"])
    if cur and cur["updated_at"] != row["updated_at"]:
        raise MediaError("เนื้อร้องถูกแก้ไขระหว่างจัดเวลา — กด “จัดเวลารายคำ” อีกครั้ง")
    db.execute("UPDATE lyrics SET data=?, updated_at=? WHERE song_id=?", json.dumps(data, ensure_ascii=False),
               db.now(), s["id"])
    if s["stage"] == "transcribe":
        set_stage(s["id"], "align")
    return stats


def h_playback(job: dict, ctx: JobContext) -> dict:
    s = song(job["song_id"])
    ep = db.one("SELECT params FROM edit_projects WHERE song_id=?", s["id"])
    params = db.jloads(ep["params"], {}) if ep else {}
    info = render.render_playback(s, params, ctx)
    if ep:
        db.execute("UPDATE edit_projects SET rendered_params=? WHERE song_id=?", json.dumps(info["params"]), s["id"])
    if job["type"] == "playback" or s["stage"] in ("transcribe", "align"):
        set_stage(s["id"], "playback")
    return info


def h_pitch(job: dict, ctx: JobContext) -> dict:
    """Singer melody (notes / key / range) for Practice mode, from the current playback vocals."""
    from .providers.pitch import get_provider

    s = song(job["song_id"])
    pd = render.playback_dir(s)
    if not pd:
        raise MediaError("เพลงนี้ยังไม่มีไฟล์สำหรับเล่น")
    out = pd / "pitch.json"
    if out.exists() and not job["params"].get("force"):
        return {"cached": True}
    data = get_provider().extract(pd / "vocals.flac", ctx)
    data["rev"] = s["playback_rev"]
    tmp = storage.tmp_path(out)
    tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
    storage.commit_tmp(tmp, out)
    return {k: data[k] for k in ("key", "range", "voiced_ratio", "device", "seconds")} | {"notes": len(data["notes"])}


def h_variant(job: dict, ctx: JobContext) -> dict:
    s = song(job["song_id"])
    return render.render_variant(s, int(job["params"].get("key", 0)), float(job["params"].get("tempo", 1.0)), ctx)


def h_export_audio(job: dict, ctx: JobContext) -> dict:
    p = job["params"]
    return render.export_audio(song(job["song_id"]), p.get("format", "wav"), p.get("guide_db"), ctx)


def h_export_video(job: dict, ctx: JobContext) -> dict:
    return render.export_video(song(job["song_id"]), job["params"], ctx)


def h_download_model(job: dict, ctx: JobContext) -> dict:
    from . import models_mgr

    return models_mgr.download(job["params"]["model"], lambda p, m: ctx.progress(p, m), ctx.is_canceled)


def h_remote_import(job: dict, ctx: JobContext) -> dict:
    from .providers import importers

    p = job["params"]
    wd = storage.kind_dir("incoming") / f"job-{job['id']}"
    storage.remove_tree(wd)
    wd.mkdir(parents=True)
    try:
        if job["type"] == "youtube_import":
            if not p.get("rights_confirmed"):
                raise importers.ImportRefused("ต้องยืนยันว่าคุณมีสิทธิ์ใช้เนื้อหานี้ก่อนนำเข้า")
            r = importers.youtube_fetch(p["url"], wd, bool(p.get("keep_video")), lambda v, m: ctx.progress(v, m),
                                        ctx.is_canceled)
            meta = {"title": p.get("title") or r["title"], "artist": p.get("artist") or r["uploader"]}
            src_name = f"YouTube: {r['uploader']}" + (f" ({r['license']})" if r["license"] else "")
            fname = r["path"].name
            song_row = importer.import_file(r["path"], f"{meta['title']}{r['path'].suffix}", source_type="youtube",
                                            source_name=src_name, source_url=r["webpage_url"], meta=meta,
                                            keep_video=bool(p.get("keep_video")),
                                            separation_mode=p.get("mode", "fast"), language=p.get("language", ""))
        else:
            dst = wd / "download"
            r = importers.fetch_url(p["url"], dst, lambda v, m: ctx.progress(v, m), ctx.is_canceled)
            fname = importer.safe_filename(r["filename"])
            song_row = importer.import_file(dst, fname, source_type="url", source_name=p.get("source_name") or
                                            (r["final_url"].split("/")[2]), source_url=r["final_url"],
                                            meta={"title": p.get("title"), "artist": p.get("artist")},
                                            separation_mode=p.get("mode", "fast"), language=p.get("language", ""))
        db.execute("UPDATE jobs SET song_id=? WHERE id=?", song_row["id"], job["id"])
        return {"song_id": song_row["id"], "file": fname}
    except importer.DuplicateError as e:
        raise MediaError(f"เพลงนี้มีอยู่แล้วในคลัง: {e.song['title']} (id {e.song['id']})") from e
    except importers.ImportRefused as e:
        raise MediaError(str(e)) from e
    finally:
        storage.remove_tree(wd)


HANDLERS = {
    "prepare": h_prepare, "separate": h_separate, "transcribe": h_transcribe, "align": h_align, "playback": h_playback,
    "render_edit": h_playback, "variant": h_variant, "pitch": h_pitch, "export_audio": h_export_audio, "export_video": h_export_video,
    "download_model": h_download_model, "url_import": h_remote_import, "youtube_import": h_remote_import,
}


def process(job: dict) -> None:
    jid = job["id"]
    jlog = logging.getLogger(f"youngsing.job.{jid}")
    last = {"t": 0.0}

    def prog(v, msg=None):
        now = time.time()
        if now - last["t"] < 0.4 and v not in (0, 1):
            return
        last["t"] = now
        jobs.progress(jid, None if v is None else round(float(v), 4), msg)

    canceled_flag = {"v": False, "t": 0.0}

    def is_canceled() -> bool:
        if STOP.is_set():
            return True
        now = time.time()
        if now - canceled_flag["t"] > 0.5:
            canceled_flag["t"] = now
            canceled_flag["v"] = jobs.cancel_requested(jid)
        return canceled_flag["v"]

    ctx = JobContext(jid, prog, is_canceled, jlog)
    jlog.info("start %s song=%s params=%s", job["type"], job["song_id"], job["params"])
    t0 = time.time()
    try:
        res = HANDLERS[job["type"]](job, ctx)
        jobs.finish(jid, res)
        jlog.info("done in %.1fs: %s", time.time() - t0, json.dumps(res, ensure_ascii=False)[:500])
        if job["chain"] and job["song_id"]:
            nxt = jobs.next_stage(job["type"])
            if nxt:
                jobs.enqueue(nxt, job["song_id"], chain=True)
        if job["type"] in ("playback", "render_edit") and job["song_id"]:
            # new playback audio → refresh the practice melody in the background
            jobs.enqueue("pitch", job["song_id"])
    except (Canceled, FFCanceled):
        if STOP.is_set():
            # shutting down: put it back so it resumes after restart
            db.execute("UPDATE jobs SET status='queued', message='รอทำต่อหลังรีสตาร์ท' WHERE id=?", jid)
            jlog.info("interrupted by shutdown")
        else:
            jobs.mark_canceled(jid)
            jlog.info("canceled")
    except MediaError as e:
        jlog.warning("failed: %s", e)
        jobs.fail(jid, str(e))
    except OSError as e:
        jlog.error("os error: %s", e)
        jobs.fail(jid, f"ข้อผิดพลาดของไฟล์/ดิสก์: {e}")
    except Exception as e:
        tb = traceback.format_exc()
        jlog.error("crash: %s", tb)
        hint = ""
        if isinstance(e, ImportError) or isinstance(e, ModuleNotFoundError):
            hint = " — ติดตั้ง dependencies ไม่ครบ ให้รัน scripts\\install.ps1 อีกครั้ง"
        jobs.fail(jid, f"{type(e).__name__}: {e}{hint}")
    finally:
        if job["song_id"]:
            jobs.settle_song_status(job["song_id"])


def lane_loop(lane: str) -> None:
    db.reset_thread_connection()
    while not STOP.is_set():
        try:
            job = jobs.claim(lane)
        except Exception:
            log.exception("claim failed")
            time.sleep(2)
            continue
        if not job:
            STOP.wait(0.7)
            continue
        process(job)


def heartbeat() -> None:
    db.reset_thread_connection()
    device, info = torch_device()
    info.update(device=device, pid=os.getpid())
    while not STOP.is_set():
        info["time"] = time.time()
        info["disk_free_gb"] = round(storage.disk_free_gb(), 1)
        try:
            db.set_setting("worker_status", info)
        except Exception:
            log.exception("heartbeat")
        STOP.wait(3)


def main() -> None:
    setup_logging()
    db.migrate()
    n = jobs.recover_stale()
    if n:
        log.info("re-queued %d interrupted job(s)", n)
    importer.cleanup_incoming()
    log.info("Young Sing worker started (data=%s)", config.data_dir)

    def stop(*_):
        log.info("stopping…")
        STOP.set()

    signal.signal(signal.SIGINT, stop)
    try:
        signal.signal(signal.SIGTERM, stop)
    except (AttributeError, ValueError):
        pass
    threads = [threading.Thread(target=heartbeat, name="heartbeat", daemon=True)]
    for lane in ("heavy", "light", "net"):
        threads.append(threading.Thread(target=lane_loop, args=(lane,), name=f"lane-{lane}", daemon=True))
    for t in threads:
        t.start()
    try:
        while not STOP.is_set():
            time.sleep(0.5)
    except KeyboardInterrupt:
        STOP.set()
    for t in threads[1:]:
        t.join(timeout=15)
    try:
        db.set_setting("worker_status", {"stopped": True, "time": time.time()})
    except Exception:
        pass


if __name__ == "__main__":
    main()
