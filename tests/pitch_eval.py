"""Melody extraction accuracy vs known notes (real Demucs + CREPE).

    .venv\\Scripts\\python.exe tests\\pitch_eval.py
"""
from __future__ import annotations

import json
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("YS_DATA_DIR", str(ROOT / "testrun" / "pitcheval"))
os.environ.setdefault("YS_MODELS_DIR", str(ROOT / "data" / "models"))
sys.path.insert(0, str(ROOT / "backend"))

import numpy as np  # noqa: E402

from youngsing.media import extract_audio  # noqa: E402
from youngsing.providers.base import JobContext  # noqa: E402
from youngsing.providers.pitch import get_provider  # noqa: E402
from youngsing.providers.separation import get_provider as sep  # noqa: E402

ctx = JobContext(0, lambda p, m: None, lambda: False, logging.getLogger("x"))


def main() -> dict:
    wd = Path(os.environ["YS_DATA_DIR"])
    wd.mkdir(parents=True, exist_ok=True)
    extract_audio(ROOT / "testdata" / "melody_song.mp3", wd / "master.wav")
    sep().separate(wd / "master.wav", wd / "stems", "fast", ctx)
    d = get_provider().extract(wd / "stems" / "vocals.wav", ctx)
    truth = json.loads((ROOT / "testdata" / "melody_song.truth.json").read_text())
    hop = d["hop"]
    c = d["contour"]
    frame_ok = frame_n = 0
    note_ok = 0
    onset = []
    for tn in truth:
        a, b = int((tn["s"] + 0.1) / hop), int((tn["e"] - 0.05) / hop)  # skip scoop/release
        vals = [v for v in c[a:b] if v is not None]
        frame_n += b - a
        frame_ok += sum(1 for v in vals if abs(v - tn["midi"]) <= 0.5)
        ov = [n for n in d["notes"] if n["s"] < tn["e"] and n["e"] > tn["s"]]
        if ov:
            best = max(ov, key=lambda n: min(n["e"], tn["e"]) - max(n["s"], tn["s"]))
            note_ok += best["note"] == tn["midi"]
            onset.append(abs(best["s"] - tn["s"]))
    inside = np.zeros(len(c), bool)
    for tn in truth:
        inside[int(tn["s"] / hop):int(tn["e"] / hop) + 1] = True
    false_voiced = sum(1 for i, v in enumerate(c) if v is not None and not inside[i]) * hop
    res = {"notes_truth": len(truth), "notes_detected": len(d["notes"]), "note_pitch_correct": f"{note_ok}/{len(truth)}",
           "frames_within_half_semitone": f"{frame_ok / frame_n * 100:.1f}%",
           "onset_err_ms": {"median": round(float(np.median(onset)) * 1000), "max": round(float(max(onset)) * 1000)},
           "voiced_outside_notes_s": round(false_voiced, 2), "key": d["key"], "range": d["range"],
           "device": d["device"], "seconds": d["seconds"]}
    print(json.dumps(res, ensure_ascii=False, indent=1))
    (ROOT / "testrun" / "pitch_report.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), "utf-8")
    return res


if __name__ == "__main__":
    main()
