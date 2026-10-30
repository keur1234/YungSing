"""Word-timing accuracy vs ground truth (real Demucs + Whisper + MMS aligner, no mocks).

    .venv\\Scripts\\python.exe tests\\word_timing_eval.py [en_edge_song thai_song ...]

For each test song (made by scripts/make_test_media.py with per-word truth) it measures the error of
each word's START time for:
  A) Whisper word timestamps (what the app had before)
  B) forced alignment of the Whisper text   (automatic pipeline)
  C) forced alignment of the correct pasted lyrics (user pasted/fixed text)
Errors are matched by character position, so word segmentation differences do not matter.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("YS_DATA_DIR", str(ROOT / "testrun" / "wordeval"))
os.environ.setdefault("YS_MODELS_DIR", str(ROOT / "data" / "models"))
sys.path.insert(0, str(ROOT / "backend"))

import numpy as np  # noqa: E402

from youngsing import lyrics as L  # noqa: E402
from youngsing.media import extract_audio  # noqa: E402
from youngsing.providers.alignment import get_provider as aligner  # noqa: E402
from youngsing.providers.base import JobContext  # noqa: E402
from youngsing.providers.separation import get_provider as separator  # noqa: E402
from youngsing.providers.transcription import get_provider as transcriber  # noqa: E402

ctx = JobContext(0, lambda p, m: None, lambda: False, logging.getLogger("eval"))


def char_starts(lines: list[dict]) -> list[float | None]:
    """Start time of the word containing each normalised character, over the whole song."""
    out: list[float | None] = []
    for ln in lines:
        units = ln.get("words") or [{"s": None, "t": ln["text"]}]
        for w in units:
            out += [w["s"]] + [None] * (len(L.norm(w["t"])) - 1) if L.norm(w["t"]) else []
    return out


def errors(truth: list[dict], hyp: list[dict]) -> list[float]:
    import difflib

    ref_chars = "".join(L.norm(w["t"]) for ln in truth for w in ln["words"])
    ref_st = char_starts(truth)
    hyp_chars = "".join(L.norm(w["t"]) for ln in hyp for w in (ln.get("words") or [{"t": ln["text"]}]))
    hyp_st = char_starts(hyp)
    sm = difflib.SequenceMatcher(None, ref_chars, hyp_chars, autojunk=False)
    m = {}
    for b in sm.get_matching_blocks():
        for k in range(b.size):
            m[b.a + k] = b.b + k
    errs = []
    for i, s in enumerate(ref_st):
        if s is None:
            continue  # only word-initial characters
        j = m.get(i)
        if j is not None and hyp_st[j] is not None:
            errs.append(abs(hyp_st[j] - s))
    return errs


def summary(e: list[float], total: int) -> dict:
    if not e:
        return {"matched": 0, "of": total}
    a = np.array(e) * 1000
    return {"matched": len(e), "of": total, "median_ms": round(float(np.median(a))), "p90_ms": round(float(np.percentile(a, 90))),
            "max_ms": round(float(a.max())), "within_50ms": f"{(a <= 50).mean() * 100:.0f}%", "within_100ms": f"{(a <= 100).mean() * 100:.0f}%"}


def run(name: str) -> dict:
    src = ROOT / "testdata" / f"{name}.mp3"
    truth = json.loads((ROOT / "testdata" / f"{name}.truth.json").read_text("utf-8"))
    nwords = sum(len(t["words"]) for t in truth)
    wd = Path(os.environ["YS_DATA_DIR"]) / name
    wd.mkdir(parents=True, exist_ok=True)
    extract_audio(src, wd / "master.wav")
    separator().separate(wd / "master.wav", wd / "stems", "fast", ctx)
    voc = wd / "stems" / "vocals.wav"
    tr = transcriber().transcribe(voc, None, ctx)
    ai = L.clean(tr["lyrics"])
    res = {"song": name, "language": tr["language"], "words_truth": nwords}
    res["A_whisper_words"] = summary(errors(truth, ai["lines"]), nwords)
    b = json.loads(json.dumps(ai))
    t0 = time.time()
    st = aligner().align(voc, b, ctx)
    res["B_aligned_whisper_text"] = {**summary(errors(truth, L.clean(b)["lines"]), nwords), "align_s": round(time.time() - t0, 2),
                                     "flagged_words": st["flagged_words"], "device": st["device"]}
    pasted = L.align_text("\n".join(t["text"] for t in truth), ai, tr["duration"], tr["language"])
    aligner().align(voc, pasted, ctx)
    res["C_aligned_correct_text"] = summary(errors(truth, L.clean(pasted)["lines"]), nwords)
    res["example_line"] = [(w["t"], w["s"], w.get("p")) for w in L.clean(pasted)["lines"][1]["words"]]
    res["truth_line"] = [(w["t"], w["s"]) for w in truth[1]["words"]]
    return res


if __name__ == "__main__":
    names = sys.argv[1:] or ["en_edge_song", "thai_song"]
    out = [run(n) for n in names]
    print(json.dumps(out, ensure_ascii=False, indent=1))
    (ROOT / "testrun" / "word_timing_report.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
