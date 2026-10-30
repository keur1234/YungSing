"""Singer melody extraction for Practice mode.

Pitch of the separated vocal stem with CREPE (torchcrepe, MIT, weights ship with the package so it
works offline), then turned into:
  * contour  : MIDI pitch every 20 ms (None = no voice)          → the singer's line on screen
  * notes    : stable segments {s, e, midi, note}                 → bars the user sings along to
  * range    : 5th..95th percentile of the voiced pitch           → "ช่วงเสียงนักร้อง"
  * key      : Krumhansl-Schmuckler estimate from note durations  → "คีย์โดยประมาณ"
Everything is on the PLAYBACK timeline (trimmed audio), like playback lyrics.
Bleed from the instrumental can create wrong notes; nothing here is guaranteed exact.
"""
from __future__ import annotations

import math
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from .base import SLOT, Canceled, JobContext, is_oom, torch_device

SR = 16000
HOP = 160            # 10 ms analysis hop
OUT_HOP = 0.02       # contour resolution sent to the browser
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
# Krumhansl-Kessler key profiles
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def note_name(m: float) -> str:
    n = int(round(m))
    return f"{NAMES[n % 12]}{n // 12 - 1}"


def energy_dips(rms_db: np.ndarray, radius: int = 8, depth: float = 8.0) -> np.ndarray:
    """Frames that are a local loudness minimum well below both sides → a re-sung (repeated) note."""
    n = len(rms_db)
    dip = np.zeros(n, bool)
    for i in range(1, n - 1):
        if rms_db[i] > rms_db[i - 1] or rms_db[i] > rms_db[i + 1]:
            continue
        left = rms_db[max(0, i - radius):i].max(initial=-120)
        right = rms_db[i + 1:i + 1 + radius].max(initial=-120)
        if left - rms_db[i] > depth and right - rms_db[i] > depth:
            dip[i] = True
    return dip


def segment_notes(t: np.ndarray, midi: np.ndarray, voiced: np.ndarray, hop: float,
                  dips: np.ndarray | None = None) -> list[dict]:
    """Group voiced frames into notes: split on silence, a loudness dip, or a sustained pitch jump (> 0.8 st)."""
    notes: list[dict] = []
    cur: list[int] = []
    off = 0

    def close(frames: list[int]) -> None:
        if len(frames) * hop < 0.1:
            return
        vals = midi[frames]
        notes.append({"s": round(float(t[frames[0]]), 3), "e": round(float(t[frames[-1]] + hop), 3),
                      "midi": round(float(np.median(vals)), 2), "note": int(round(float(np.median(vals))))})

    i = 0
    n = len(midi)
    while i < n:
        if cur and dips is not None and dips[i] and len(cur) * hop >= 0.1:
            close(cur)  # loudness dip = the singer re-articulated, even if voicing never dropped long enough
            cur = []
        if not voiced[i]:
            off += 1
            if off >= 3 and cur:
                close(cur)
                cur = []
            i += 1
            continue
        off = 0
        if cur:
            ref = float(np.median(midi[cur[-8:]]))
            if abs(midi[i] - ref) > 0.8:
                # require the jump to persist (vibrato / scoops are not new notes)
                j = i
                while j < n and j < i + 4 and voiced[j] and abs(midi[j] - ref) > 0.8:
                    j += 1
                if j - i >= 4 or (j < n and not voiced[j] and j - i >= 2):
                    close(cur)
                    cur = []
        cur.append(i)
        i += 1
    if cur:
        close(cur)
    # merge only touching fragments of the same semitone; a real gap (≥ 30 ms of silence) means a
    # re-articulated repeated note, which singers must hit again
    merged: list[dict] = []
    for nt in notes:
        if merged and nt["note"] == merged[-1]["note"] and nt["s"] - merged[-1]["e"] < 0.015:
            merged[-1]["e"] = nt["e"]
        else:
            merged.append(nt)
    return merged


def estimate_key(notes: list[dict]) -> dict | None:
    if not notes:
        return None
    hist = np.zeros(12)
    for nt in notes:
        hist[nt["note"] % 12] += nt["e"] - nt["s"]
    if hist.sum() <= 0:
        return None
    best = None
    for tonic in range(12):
        for mode, prof in (("major", MAJOR), ("minor", MINOR)):
            r = float(np.corrcoef(hist, np.roll(prof, tonic))[0, 1])
            if best is None or r > best[0]:
                best = (r, tonic, mode)
    r, tonic, mode = best  # type: ignore[misc]
    return {"tonic": NAMES[tonic], "mode": mode, "label": f"{NAMES[tonic]} {'major' if mode == 'major' else 'minor'}",
            "correlation": round(r, 3)}


class CrepePitch:
    name = "torchcrepe"

    def extract(self, vocals: Path, ctx: JobContext) -> dict:
        import torch
        import torchcrepe

        audio, sr = sf.read(str(vocals), dtype="float32", always_2d=True)
        mono = audio.mean(axis=1)
        from scipy.signal import resample_poly

        g = math.gcd(SR, sr)
        x = resample_poly(mono, SR // g, sr // g).astype(np.float32)
        device, dinfo = torch_device()
        t0 = time.time()
        chunk = SR * 30
        f0s, pers = [], []
        for dev in ([device, "cpu"] if device == "cuda" else ["cpu"]):
            try:
                f0s, pers = [], []
                for k, a in enumerate(range(0, len(x), chunk)):
                    if ctx.is_canceled():
                        raise Canceled()
                    ctx.progress(min(0.95, a / len(x)), f"ถอดทำนองนักร้อง (CREPE, {dev.upper()})")
                    seg = torch.from_numpy(x[a:a + chunk])[None]
                    f, p = torchcrepe.predict(seg, SR, HOP, fmin=65.0, fmax=1100.0, model="full",
                                              decoder=torchcrepe.decode.viterbi, return_periodicity=True,
                                              batch_size=512, device=dev, pad=True)
                    p = torchcrepe.filter.median(p, 3)
                    f0s.append(f[0].cpu().numpy())
                    pers.append(p[0].cpu().numpy())
                device = dev
                break
            except Canceled:
                raise
            except Exception as e:
                if dev == "cuda" and is_oom(e):
                    SLOT.release()
                    ctx.progress(None, "หน่วยความจำ GPU ไม่พอ สลับไปใช้ CPU")
                    continue
                raise
        f0 = np.concatenate(f0s)
        per = np.concatenate(pers)
        nfr = len(f0)
        # loudness gate: CREPE can be "confident" on quiet bleed
        frame = np.lib.stride_tricks.sliding_window_view(np.pad(x, (512, 512)), 1024)[::HOP]
        nfr = min(nfr, len(frame))  # padding can add one frame on either side
        f0, per, frame = f0[:nfr], per[:nfr], frame[:nfr]
        rms_db = 20 * np.log10(np.sqrt((frame ** 2).mean(axis=1)) + 1e-9)
        loud = rms_db > max(-50.0, float(np.percentile(rms_db, 95)) - 30)
        voiced = (per > 0.45) & loud & (f0 > 0)
        midi = np.where(voiced, 69 + 12 * np.log2(np.maximum(f0, 1e-3) / 440.0), np.nan)
        # light smoothing that keeps note changes sharp
        sm = midi.copy()
        for i in range(2, nfr - 2):
            w = midi[i - 2:i + 3]
            w = w[~np.isnan(w)]
            if voiced[i] and len(w) >= 3:
                sm[i] = float(np.median(w))
        t = np.arange(nfr) * HOP / SR
        notes = segment_notes(t, sm, voiced, HOP / SR, energy_dips(rms_db))
        step = int(round(OUT_HOP / (HOP / SR)))
        contour = [None if np.isnan(v) else round(float(v), 2) for v in sm[::step]]
        vm = sm[voiced]
        rng = None
        if len(vm) > 20:
            lo, hi = float(np.percentile(vm, 5)), float(np.percentile(vm, 95))
            rng = {"low": round(lo, 2), "high": round(hi, 2), "low_name": note_name(lo), "high_name": note_name(hi)}
        ctx.progress(0.99, "สรุปโน้ต")
        if device == "cpu":
            SLOT.release()
        return {
            "version": 1, "timeline": "playback", "hop": OUT_HOP, "contour": contour, "notes": notes,
            "range": rng, "key": estimate_key(notes), "voiced_ratio": round(float(voiced.mean()), 3),
            "model": "torchcrepe-full", "device": device, "gpu": dinfo.get("gpu") if device == "cuda" else None,
            "seconds": round(time.time() - t0, 1), "duration": round(len(x) / SR, 3),
        }


def get_provider() -> CrepePitch:
    return CrepePitch()
