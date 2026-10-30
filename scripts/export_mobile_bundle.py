"""Export the published library as an offline bundle for the Android app.

    python scripts/export_mobile_bundle.py [--out mobile/offline]

Writes catalog.json (the same JSON the household API returns) plus per-song
instrumental/vocals as Ogg Opus, preview.mp3 and pitch.json. Missing melody
(pitch.json) is computed first with the normal Practice pipeline.
"""
from __future__ import annotations

import argparse
import json
import logging
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from fastapi.testclient import TestClient  # noqa: E402

from youngsing import __version__, db, media, render  # noqa: E402
from youngsing.main import app  # noqa: E402
from youngsing.providers.base import JobContext  # noqa: E402

# Opus keeps lyrics in sync (decoders honour pre-skip) and is ~1/7 the size of FLAC
BITRATE = {"instrumental": "128k", "vocals": "64k"}


def ensure_pitch(s: dict) -> None:
    from youngsing import worker

    pd = render.playback_dir(s)
    if pd and not (pd / "pitch.json").exists():
        print(f"  ถอดทำนอง: {s['title']}")
        ctx = JobContext(0, lambda p, m: None, lambda: False, logging.getLogger("export"))
        worker.h_pitch({"song_id": s["id"], "params": {}}, ctx)


def encode(src: Path, dst: Path, bitrate: str) -> None:
    if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
        return
    tmp = dst.with_suffix(".tmp.opus")
    media.run(["-i",str(src), "-vn", "-c:a", "libopus", "-b:a", bitrate, "-vbr", "on",
               "-application", "audio", "-map_metadata", "-1", str(tmp)])
    tmp.replace(dst)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(ROOT / "mobile" / "offline"))
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    songs = [s for s in db.all_("SELECT * FROM songs WHERE status='published' ORDER BY title_norm")
             if render.playback_dir(s)]
    for s in songs:
        ensure_pitch(s)

    c = TestClient(app)

    def j(path: str):
        r = c.get(path)
        r.raise_for_status()
        return r.json()

    cat = {
        "version": __version__, "exported_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "home": j("/api/home"), "songs": j("/api/songs?limit=10000")["songs"],
        "facets": j("/api/songs?limit=1")["facets"], "artists": j("/api/artists"),
        "practice_songs": j("/api/practice/songs"), "details": {}, "lyrics": {},
    }
    keep = set()
    total = 0
    for s in songs:
        sid = s["id"]
        keep.add(sid)
        print(f"- {s['title']}")
        d = j(f"/api/songs/{sid}")
        d["play_stats"] = {"times": 0, "last": None}
        cat["details"][sid] = d
        cat["lyrics"][sid] = j(f"/api/songs/{sid}/lyrics")
        pd = render.playback_dir(s)
        sd = out / sid
        sd.mkdir(exist_ok=True)
        for stem, br in BITRATE.items():
            encode(pd / f"{stem}.flac", sd / f"{stem}.opus", br)
        for name in ("pitch.json", "preview.mp3"):
            if (pd / name).exists():
                shutil.copy2(pd / name, sd / name)
        total += sum(f.stat().st_size for f in sd.iterdir())
    for p in cat["practice_songs"]:
        p["practice"] = None
    # songs dropped from the library since the last export
    for d in out.iterdir():
        if d.is_dir() and d.name not in keep:
            shutil.rmtree(d)
    (out / "catalog.json").write_text(json.dumps(cat, ensure_ascii=False), "utf-8")
    print(f"ส่งออก {len(songs)} เพลง · {total / 1024 / 1024:.1f} MB → {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
