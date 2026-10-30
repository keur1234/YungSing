"""Backup / restore of the database and metadata (optionally the media files too).

    python -m youngsing.backup create [--media]
    python -m youngsing.backup restore <file.zip>
"""
from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path

from . import __version__, db, storage
from .config import config

MEDIA_KINDS = ("originals", "stems", "previews", "work")
# android = the APK signing key: losing it means the phone app can no longer be updated in place
META_KINDS = ("covers", "android")


def create(include_media: bool = False, prefix: str = "youngsing-backup") -> Path:
    out_dir = storage.kind_dir("backups")
    stamp = db.now()[:19].replace(":", "").replace("-", "")
    dst = out_dir / f"{prefix}-{stamp}{'-full' if include_media else ''}.zip"
    n = 1
    while dst.exists():  # never overwrite an existing backup
        n += 1
        dst = out_dir / f"{prefix}-{stamp}-{n}{'-full' if include_media else ''}.zip"
    with tempfile.TemporaryDirectory() as td:
        snap = Path(td) / "youngsing.db"
        src = db.connect()
        bk = sqlite3.connect(snap)
        src.backup(bk)  # consistent snapshot even while the app runs
        bk.close()
        src.close()
        songs = db.all_("SELECT * FROM songs")
        lyr = {r["song_id"]: {"status": r["status"], "data": db.jloads(r["data"], {})}
               for r in db.all_("SELECT * FROM lyrics")}
        manifest = {"app": "Young Sing", "version": __version__, "created_at": db.now(), "songs": len(songs),
                    "include_media": include_media, "schema": [r["name"] for r in
                                                                db.all_("SELECT name FROM schema_migrations")]}
        tmp = dst.with_suffix(".part")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            z.write(snap, "db/youngsing.db")
            z.writestr("metadata/songs.json", json.dumps(songs, ensure_ascii=False, indent=1))
            z.writestr("metadata/lyrics.json", json.dumps(lyr, ensure_ascii=False, indent=1))
            kinds = META_KINDS + (MEDIA_KINDS if include_media else ())
            for kind in kinds:
                base = storage.kind_dir(kind)
                for f in base.rglob("*"):
                    if f.is_file() and not f.name.startswith(".tmp"):
                        z.write(f, f"data/{kind}/{f.relative_to(base).as_posix()}",
                                compress_type=zipfile.ZIP_STORED if kind in MEDIA_KINDS else zipfile.ZIP_DEFLATED)
        tmp.replace(dst)
    return dst


def restore(zip_path: Path) -> dict:
    with zipfile.ZipFile(zip_path) as z:
        names = z.namelist()
        if "manifest.json" not in names or "db/youngsing.db" not in names:
            raise ValueError("ไฟล์นี้ไม่ใช่ไฟล์สำรองของ Young Sing")
        manifest = json.loads(z.read("manifest.json"))
        allowed = {f"data/{k}/" for k in MEDIA_KINDS + META_KINDS}
        # zip-slip protection: every member must stay inside its storage kind
        members = []
        for n in names:
            if n.endswith("/"):
                continue
            if n.startswith("data/"):
                if not any(n.startswith(a) for a in allowed) or ".." in Path(n).parts or Path(n).is_absolute():
                    raise ValueError(f"พบไฟล์ที่ไม่ปลอดภัยในไฟล์สำรอง: {n}")
                members.append(n)
        safety = create(include_media=False, prefix="before-restore")  # snapshot current state first
        with tempfile.TemporaryDirectory() as td:
            dbfile = Path(td) / "restore.db"
            dbfile.write_bytes(z.read("db/youngsing.db"))
            srccon = sqlite3.connect(dbfile)
            ok = srccon.execute("PRAGMA integrity_check").fetchone()[0]
            if ok != "ok":
                raise ValueError("ฐานข้อมูลในไฟล์สำรองเสีย")
            live = db.connect()
            srccon.backup(live)  # replaces content in-place; other connections see the new data
            srccon.close()
            live.close()
        root = storage.data_root()
        for n in members:
            target = (root / n[len("data/"):]).resolve()
            if not target.is_relative_to(root):
                raise ValueError("unsafe path")
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                try:
                    target.chmod(0o666)
                except OSError:
                    pass
            with z.open(n) as srcf, open(target, "wb") as out:
                while chunk := srcf.read(1 << 20):
                    out.write(chunk)
    db.reset_thread_connection()
    db.migrate()
    missing = [s["id"] for s in db.all_("SELECT id, original_path FROM songs")
               if s["original_path"] and not (storage.data_root() / s["original_path"]).exists()]
    return {"manifest": manifest, "files": len(members), "safety_backup": safety.name, "songs_missing_media": missing}


def main(argv: list[str]) -> None:
    db.migrate()
    if len(argv) >= 1 and argv[0] == "create":
        p = create("--media" in argv)
        print(f"สร้างไฟล์สำรองแล้ว: {p}")
    elif len(argv) >= 2 and argv[0] == "restore":
        r = restore(Path(argv[1]))
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print(__doc__)
    _ = config


if __name__ == "__main__":
    main(sys.argv[1:])
