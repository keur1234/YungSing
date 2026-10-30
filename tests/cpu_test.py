"""CPU-only pipeline check (forces YS_DEVICE=cpu → Demucs on CPU, Whisper 'small' int8 on CPU).

    .venv\\Scripts\\python.exe tests\\cpu_test.py
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "testrun" / "cpu"
shutil.rmtree(DATA, ignore_errors=True)
DATA.mkdir(parents=True)
os.environ.update(YS_DATA_DIR=str(DATA), YS_MODELS_DIR=str(ROOT / "data" / "models"), YS_DEVICE="cpu", PYTHONUTF8="1")
sys.path.insert(0, str(ROOT / "backend"))
from fastapi.testclient import TestClient  # noqa: E402

from youngsing.main import app  # noqa: E402

w = subprocess.Popen([sys.executable, "-m", "youngsing.worker"], env={**os.environ, "PYTHONPATH": str(ROOT / "backend")},
                     stdout=open(DATA / "worker.out", "w"), stderr=subprocess.STDOUT)
try:
    with TestClient(app, client=("127.0.0.1", 5000)) as c:
        t0 = time.time()
        s = c.post("/api/studio/upload", params={"filename": "test_song.mp3", "language": "en"},
                   content=(ROOT / "testdata" / "test_song.mp3").read_bytes()).json()
        while True:
            st = c.get(f"/api/studio/songs/{s['id']}").json()
            if st["status"] in ("ready", "failed"):
                break
            time.sleep(2)
        jobs = {j["type"]: j for j in st["jobs"]}
        lyr = c.get(f"/api/studio/songs/{s['id']}/lyrics").json()["data"]["lines"]
        out = {"status": st["status"], "total_s": round(time.time() - t0, 1),
               "separate": {k: jobs["separate"]["result"].get(k) for k in ("model", "device", "seconds")},
               "transcribe": {k: jobs["transcribe"]["result"].get(k) for k in ("model", "device", "compute_type", "seconds", "language")},
               "lines": [(round(ln["start"], 2), ln["text"]) for ln in lyr]}
        print(json.dumps(out, ensure_ascii=False, indent=1))
        ok = st["status"] == "ready" and out["separate"]["device"] == "cpu" and out["transcribe"]["device"] == "cpu" and len(lyr) >= 4
        print("PASS cpu pipeline" if ok else "FAIL cpu pipeline")
        (ROOT / "testrun" / "cpu_report.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
finally:
    w.terminate()
