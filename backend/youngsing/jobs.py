"""Persisted job queue in SQLite (no Redis). Worker process claims jobs per lane."""
from __future__ import annotations

import json
from typing import Any

from . import db

PIPELINE = ["prepare", "separate", "transcribe", "align", "playback"]
LANE = {"prepare": "light", "separate": "heavy", "transcribe": "heavy", "align": "heavy", "playback": "light",
        "render_edit": "light", "variant": "light", "export_audio": "light", "export_video": "light",
        "download_model": "net", "url_import": "net", "youtube_import": "net", "pitch": "heavy"}
LABEL = {"prepare": "เตรียมไฟล์เสียง", "separate": "แยกเสียงร้อง/ดนตรี", "transcribe": "ถอดเนื้อร้อง",
         "align": "จัดเวลารายคำ", "pitch": "ถอดทำนองสำหรับฝึกร้อง",
         "playback": "สร้างไฟล์สำหรับเล่น", "render_edit": "Render การแก้ไขเสียง", "variant": "เปลี่ยนคีย์/ความเร็ว",
         "export_audio": "Export เสียง", "export_video": "Export วิดีโอ", "download_model": "ดาวน์โหลดโมเดล",
         "url_import": "นำเข้าจาก URL", "youtube_import": "นำเข้าจาก YouTube"}
ACTIVE = ("queued", "running")


def public(j: dict | None) -> dict | None:
    if j is None:
        return None
    j = dict(j)
    j["params"] = db.jloads(j["params"], {})
    j["result"] = db.jloads(j["result"], {})
    j["label"] = LABEL.get(j["type"], j["type"])
    return j


def enqueue(type_: str, song_id: str | None = None, params: dict | None = None, *, priority: int = 0,
            chain: bool = False, dedupe: bool = True) -> dict:
    params = params or {}
    with db.tx() as con:
        if dedupe:
            ex = con.execute(
                "SELECT * FROM jobs WHERE type=? AND IFNULL(song_id,'')=IFNULL(?, '') AND params=? "
                "AND status IN ('queued','running')", (type_, song_id, json.dumps(params, sort_keys=True))).fetchone()
            if ex:
                return public(dict(ex))  # type: ignore[return-value]
        t = db.now()
        cur = con.execute(
            "INSERT INTO jobs(song_id,type,lane,params,priority,chain,created_at,updated_at,message) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (song_id, type_, LANE.get(type_, "light"), json.dumps(params, sort_keys=True), priority, int(chain), t, t,
             "รอคิว"))
        if song_id and type_ in PIPELINE:
            con.execute("UPDATE songs SET status=CASE WHEN status='published' THEN status ELSE 'processing' END, "
                        "updated_at=? WHERE id=?", (t, song_id))
        return public(dict(con.execute("SELECT * FROM jobs WHERE id=?", (cur.lastrowid,)).fetchone()))  # type: ignore


def get(job_id: int) -> dict | None:
    return public(db.one("SELECT * FROM jobs WHERE id=?", job_id))


def claim(lane: str) -> dict | None:
    with db.tx() as con:
        r = con.execute("SELECT * FROM jobs WHERE status='queued' AND lane=? ORDER BY priority DESC, id LIMIT 1",
                        (lane,)).fetchone()
        if not r:
            return None
        t = db.now()
        con.execute("UPDATE jobs SET status='running', started_at=?, updated_at=?, attempts=attempts+1, "
                    "progress=NULL, message='กำลังเริ่ม', error=NULL WHERE id=?", (t, t, r["id"]))
        return public(dict(con.execute("SELECT * FROM jobs WHERE id=?", (r["id"],)).fetchone()))


def progress(job_id: int, value: float | None, message: str | None = None) -> None:
    if message is None:
        db.execute("UPDATE jobs SET progress=?, updated_at=? WHERE id=?", value, db.now(), job_id)
    else:
        db.execute("UPDATE jobs SET progress=?, message=?, updated_at=? WHERE id=?", value, message, db.now(), job_id)


def cancel_requested(job_id: int) -> bool:
    r = db.one("SELECT cancel_requested FROM jobs WHERE id=?", job_id)
    return bool(r and r["cancel_requested"])


def finish(job_id: int, result: dict | None = None, message: str = "เสร็จแล้ว") -> None:
    t = db.now()
    db.execute("UPDATE jobs SET status='done', progress=1, message=?, result=?, finished_at=?, updated_at=? WHERE id=?",
               message, json.dumps(result or {}, ensure_ascii=False), t, t, job_id)


def fail(job_id: int, error: str) -> None:
    t = db.now()
    db.execute("UPDATE jobs SET status='failed', error=?, message='ล้มเหลว', finished_at=?, updated_at=? WHERE id=?",
               error[:4000], t, t, job_id)


def mark_canceled(job_id: int) -> None:
    t = db.now()
    db.execute("UPDATE jobs SET status='canceled', message='ยกเลิกแล้ว', finished_at=?, updated_at=? WHERE id=?",
               t, t, job_id)


def cancel(job_id: int) -> dict | None:
    with db.tx() as con:
        con.execute("UPDATE jobs SET cancel_requested=1, updated_at=? WHERE id=? AND status IN ('queued','running')",
                    (db.now(), job_id))
        con.execute("UPDATE jobs SET status='canceled', message='ยกเลิกแล้ว', finished_at=? "
                    "WHERE id=? AND status='queued'", (db.now(), job_id))
    _settle_song(job_id)
    return get(job_id)


def retry(job_id: int) -> dict | None:
    db.execute("UPDATE jobs SET status='queued', cancel_requested=0, error=NULL, progress=NULL, message='รอคิว (ลองใหม่)', "
               "updated_at=?, finished_at=NULL WHERE id=? AND status IN ('failed','canceled')", db.now(), job_id)
    j = get(job_id)
    if j and j["song_id"] and j["type"] in PIPELINE:
        db.execute("UPDATE songs SET status=CASE WHEN status='published' THEN status ELSE 'processing' END WHERE id=?",
                   j["song_id"])
    return j


def _settle_song(job_id: int) -> None:
    j = get(job_id)
    if j and j["song_id"]:
        settle_song_status(j["song_id"])


def settle_song_status(song_id: str) -> None:
    """Derive song.status from its jobs when nothing is running anymore."""
    s = db.one("SELECT status, stage FROM songs WHERE id=?", song_id)
    if not s or s["status"] == "published":
        return
    active = db.one("SELECT COUNT(*) n FROM jobs WHERE song_id=? AND status IN ('queued','running') AND type IN "
                    f"({','.join('?' * len(PIPELINE))})", song_id, *PIPELINE)
    if active and active["n"]:
        st = "processing"
    else:
        failed = db.one("SELECT COUNT(*) n FROM jobs j WHERE song_id=? AND status='failed' AND type IN "
                        f"({','.join('?' * len(PIPELINE))}) AND id = (SELECT MAX(id) FROM jobs WHERE song_id=j.song_id "
                        "AND type=j.type)", song_id, *PIPELINE)
        if failed and failed["n"]:
            st = "failed"
        elif s["stage"] == "playback":
            st = "ready"
        else:
            st = "imported"
    db.execute("UPDATE songs SET status=? WHERE id=?", st, song_id)


def recover_stale() -> int:
    """After a crash/restart, running jobs go back to the queue; each stage is idempotent."""
    cur = db.execute("UPDATE jobs SET status='queued', message='กลับมาทำต่อหลังรีสตาร์ท', updated_at=? "
                     "WHERE status='running'", db.now())
    return cur.rowcount


def next_stage(stage: str) -> str | None:
    if stage in PIPELINE and PIPELINE.index(stage) + 1 < len(PIPELINE):
        return PIPELINE[PIPELINE.index(stage) + 1]
    return None


def list_jobs(song_id: str | None = None, active_only: bool = False, limit: int = 100) -> list[dict[str, Any]]:
    q = "SELECT * FROM jobs WHERE 1=1"
    args: list[Any] = []
    if song_id:
        q += " AND song_id=?"
        args.append(song_id)
    if active_only:
        q += " AND status IN ('queued','running')"
    q += " ORDER BY id DESC LIMIT ?"
    args.append(limit)
    return [public(j) for j in db.all_(q, *args)]  # type: ignore[misc]
