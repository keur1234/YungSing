"""Lyrics transcription with faster-whisper (CTranslate2), run on the separated vocal stem.

Anti-hallucination measures (no invented confidence scores are produced):
  * Silero VAD filter + condition_on_previous_text=False
  * segments are dropped when the vocal stem is actually near-silent in that span
  * remaining doubtful lines are FLAGGED using the model's own avg_logprob / no_speech_prob /
    compression_ratio, so the user knows what to review.
Thai word timestamps from Whisper are sub-word token timings; they are kept but the lyrics are
marked so the player defaults to reliable line-level highlighting for Thai.
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import models_mgr
from ..config import config
from .base import SLOT, Canceled, JobContext, is_oom, torch_device

WORD_RELIABLE_LANGS = {"en"}
MAX_CHARS = {"th": 38, "default": 44}


def _add_cuda_dll_dirs() -> None:
    """ctranslate2 needs cuBLAS/cuDNN DLLs; PyTorch CUDA wheels ship them in torch/lib."""
    if sys.platform != "win32":
        return
    try:
        import torch

        lib = Path(torch.__file__).parent / "lib"
        if lib.exists():
            os.add_dll_directory(str(lib))
            os.environ["PATH"] = str(lib) + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


def _rms_db(x: np.ndarray) -> float:
    if x.size == 0:
        return -120.0
    return float(20 * np.log10(np.sqrt(np.mean(np.square(x), dtype=np.float64)) + 1e-9))


class FasterWhisperProvider:
    name = "faster-whisper"

    def transcribe(self, vocals_wav: Path, language: str | None, ctx: JobContext, model_name: str | None = None) -> dict:
        _add_cuda_dll_dirs()
        from faster_whisper import WhisperModel

        device, dinfo = torch_device()
        name = model_name or (config.whisper_model_gpu if device == "cuda" else config.whisper_model_cpu)
        if not models_mgr.whisper_installed(name):
            ctx.progress(None, f"กำลังดาวน์โหลดโมเดล Whisper {name} (ครั้งแรกเท่านั้น)")
            models_mgr.download(f"whisper:{name}", lambda p, m: ctx.progress(p, m), ctx.is_canceled)
        path = str(models_mgr.whisper_path(name))

        audio, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=True)
        mono = audio.mean(axis=1)
        # resample 44.1k -> 16k for whisper
        import math

        g = math.gcd(16000, sr)
        from scipy.signal import resample_poly

        a16 = resample_poly(mono, 16000 // g, sr // g).astype(np.float32)
        duration = len(a16) / 16000

        notes: list[str] = []
        attempts = [("cuda", "float16"), ("cuda", "int8_float16"), ("cpu", "int8")] if device == "cuda" \
            else [("cpu", "int8")]
        t0 = time.time()
        for dev, ctype in attempts:
            try:
                ctx.progress(None, f"โหลด Whisper {name} บน {dev.upper()} ({ctype})")
                model = SLOT.get(f"whisper:{name}:{dev}:{ctype}",
                                 lambda: WhisperModel(path, device=dev, compute_type=ctype))
                result = self._run(model, a16, mono, sr, duration, language, ctx)
                result.update(model=name, device=dev, compute_type=ctype, gpu=dinfo.get("gpu") if dev == "cuda" else None,
                              seconds=round(time.time() - t0, 1), notes=notes)
                if dev == "cpu":
                    SLOT.release()
                return result
            except Canceled:
                raise
            except Exception as e:
                SLOT.release()
                if dev == "cuda" and (is_oom(e) or "cublas" in str(e).lower() or "cudnn" in str(e).lower()
                                      or "cuda" in str(e).lower()):
                    msg = f"GPU ใช้ไม่ได้/หน่วยความจำไม่พอ ({type(e).__name__}) ลองโหมดถัดไป"
                    notes.append(msg)
                    ctx.log.warning("whisper %s %s failed: %s", dev, ctype, e)
                    ctx.progress(None, msg)
                    continue
                raise
        raise RuntimeError("ถอดเนื้อร้องไม่สำเร็จ")

    def _run(self, model, a16, mono, sr, duration, language, ctx: JobContext) -> dict:
        lang = language if language and language != "auto" else None
        segments, info = model.transcribe(
            a16, language=lang, task="transcribe", beam_size=5, word_timestamps=True,
            vad_filter=True, vad_parameters={"min_silence_duration_ms": 700, "speech_pad_ms": 200},
            condition_on_previous_text=False, temperature=[0.0, 0.2, 0.4, 0.6],
            no_speech_threshold=0.6, compression_ratio_threshold=2.4, log_prob_threshold=-1.0)
        detected = info.language
        ctx.progress(0.0, f"ถอดเนื้อร้อง (ภาษา: {detected})")
        # vocal activity reference: loudness of the loudest 50% of 1-second windows
        win = sr
        frames = [mono[i:i + win] for i in range(0, len(mono) - win, win)]
        levels = np.array([_rms_db(f) for f in frames]) if frames else np.array([-120.0])
        active_ref = float(np.median(levels[levels > np.percentile(levels, 50)])) if len(levels) > 1 else -20.0
        raw = []
        dropped = 0
        for seg in segments:
            if ctx.is_canceled():
                raise Canceled()
            ctx.progress(min(0.99, seg.end / max(duration, 1)), f"ถอดเนื้อร้อง {seg.end:.0f}/{duration:.0f} วินาที")
            text = seg.text.strip()
            if not text:
                continue
            span = mono[int(seg.start * sr):int(seg.end * sr)]
            level = _rms_db(span)
            flags = []
            if seg.avg_logprob < -1.0:
                flags.append("low_logprob")
            if seg.no_speech_prob > 0.6:
                flags.append("no_speech")
            if seg.compression_ratio > 2.4:
                flags.append("repetition")
            if level < active_ref - 25 or level < -55:
                flags.append("quiet_vocal")
            # instrumental-only region: do not invent lyrics there
            if "quiet_vocal" in flags and ("no_speech" in flags or "low_logprob" in flags or level < -60):
                dropped += 1
                continue
            words = [{"s": round(w.start, 3), "e": round(w.end, 3), "t": w.word} for w in (seg.words or [])]
            raw.append({"start": seg.start, "end": seg.end, "text": text, "words": words, "flags": flags,
                        "diag": {"avg_logprob": round(seg.avg_logprob, 3), "no_speech_prob": round(seg.no_speech_prob, 3),
                                 "compression_ratio": round(seg.compression_ratio, 2), "vocal_rms_db": round(level, 1)}})
        lines = _split_lines(raw, detected)
        return {
            "lyrics": {
                "version": 1, "timeline": "master", "language": detected, "source": "ai", "ai_generated": True,
                "word_timing": "ai" if any(ln.get("words") for ln in lines) else "none",
                "word_timing_reliable": detected in WORD_RELIABLE_LANGS,
                "lines": lines,
            },
            "language": detected, "language_probability": round(info.language_probability, 3),
            "dropped_segments": dropped, "segments": len(raw), "duration": round(duration, 2),
        }


def _join(words: list[dict], lang: str) -> str:
    s = "".join(w["t"] for w in words)
    return s.strip()


THAI_LEADING = set("เแโใไ")  # written before the consonant: a word can never end with these
THAI_FOLLOWING = set("ะัาำิีึืุู็่้๊๋์ํๅ")  # vowels / tone marks that can never start a word


def can_break(prev: str, nxt: str) -> bool:
    """Whisper's Thai 'words' are byte-level tokens; never cut a line inside a Thai syllable."""
    p, n = prev.rstrip(), nxt.lstrip()
    if not p or not n:
        return True
    return p[-1] not in THAI_LEADING and n[0] not in THAI_FOLLOWING


def _split_lines(segments: list[dict], lang: str) -> list[dict]:
    """Break whisper segments into singable lines at pauses / length limits."""
    limit = MAX_CHARS.get(lang, MAX_CHARS["default"])
    lines: list[dict] = []
    for seg in segments:
        words = seg["words"]
        if not words:
            lines.append({"start": seg["start"], "end": seg["end"], "text": seg["text"], "words": None,
                          "flags": seg["flags"], "diag": seg["diag"]})
            continue
        cur: list[dict] = []
        for w in words:
            if cur:
                gap = w["s"] - cur[-1]["e"]
                length = len(_join(cur, lang))
                if (gap > 0.6 or length + len(w["t"]) > limit) and can_break(cur[-1]["t"], w["t"]):
                    lines.append(_mk(cur, seg, lang))
                    cur = []
            cur.append(dict(w))
        if cur:
            lines.append(_mk(cur, seg, lang))
    # a 1-2 character fragment is never a real line: glue it to the following line
    merged: list[dict] = []
    for ln in lines:
        if merged and ln.get("words") and merged[-1].get("words") and len(merged[-1]["text"].strip()) <= 2 \
                and ln["start"] - merged[-1]["end"] < 3.0:
            prev = merged.pop()
            ws = prev["words"] + ln["words"]
            ln = {**ln, "start": prev["start"], "text": _join(ws, lang), "words": ws,
                  "flags": sorted(set(prev["flags"]) | set(ln["flags"]))}
        merged.append(ln)
    lines = merged
    for i, ln in enumerate(lines):
        ln["id"] = f"l{i + 1}"
        if len(ln["text"]) > limit * 1.5:
            ln["flags"] = list(ln["flags"]) + ["long_line"]
    return lines


def _mk(words: list[dict], seg: dict, lang: str) -> dict:
    # first word of a line should not keep its leading space
    words[0]["t"] = words[0]["t"].lstrip()
    words[-1]["t"] = words[-1]["t"].rstrip()
    words = [w for w in words if w["t"]]
    return {"start": round(words[0]["s"], 3), "end": round(words[-1]["e"], 3), "text": _join(words, lang),
            "words": words, "words_src": "ai", "flags": list(seg["flags"]), "diag": seg["diag"]}


def get_provider() -> FasterWhisperProvider:
    return FasterWhisperProvider()
