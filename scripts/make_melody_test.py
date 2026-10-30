"""Self-made melody test material with KNOWN notes (for Practice mode).

    .venv\\Scripts\\python.exe scripts\\make_melody_test.py testdata

melody_song.mp3          synthetic "sung" vowel melody (vibrato, formants) + the test band
melody_song.truth.json   the exact notes [{s, e, midi}] on the song timeline
melody_user_ontune.wav   a different voice singing the same notes (slightly late/loose) = good singer
melody_user_sharp.wav    same, but 60 cents sharp = singer who is consistently too high
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).parent))
from make_test_media import SR, TOTAL, band  # noqa: E402

# (start, [(midi, beats)]) phrases in A minor, 96 bpm → 0.625 s per beat
BEAT = 60 / 96
PHRASES = [
    (8.0, [(57, 1), (60, 1), (64, 2), (62, 1), (60, 1), (59, 2)]),
    (14.5, [(57, 1), (59, 1), (60, 1), (62, 1), (64, 3)]),
    (21.0, [(67, 1), (65, 1), (64, 1), (62, 1), (60, 2)]),
    (36.0, [(64, 1), (64, 1), (65, 1), (67, 2), (69, 2)]),
    (41.5, [(67, 1), (65, 1), (64, 1), (62, 1), (57, 3)]),
]


def voice(midi: float, dur: float, timbre: int, cents: float = 0.0, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(dur * SR)
    t = np.arange(n) / SR
    f0 = 440 * 2 ** ((midi - 69 + cents / 100) / 12)
    vib = np.where(t > 0.18, 0.25 * np.sin(2 * np.pi * 5.6 * t), 0.0)  # ±25 cents after onset
    scoop = -0.4 * np.exp(-t / 0.04)                                      # small scoop into the note
    jitter = np.cumsum(rng.normal(0, 0.002, n))
    jitter -= np.linspace(jitter[0], jitter[-1], n)
    f = f0 * 2 ** ((vib + scoop + jitter) / 12)
    phase = 2 * np.pi * np.cumsum(f) / SR
    formants = [(700, 1.0), (1200, 0.6), (2600, 0.25)] if timbre == 0 else [(500, 1.0), (1700, 0.5), (2500, 0.3)]
    out = np.zeros(n)
    for k in range(1, 16):
        fk = f0 * k
        if fk > 7000:
            break
        g = sum(a * np.exp(-((fk - fc) / 250) ** 2) for fc, a in formants) + 0.12 / k
        out += g * np.sin(k * phase)
    env = np.minimum(1, t / 0.03) * np.minimum(1, (dur - t) / 0.06).clip(0)
    out *= env * (1 + 0.05 * rng.normal(size=n))
    return (out / (np.abs(out).max() + 1e-9) * 0.5).astype(np.float32)


def render(timbre: int, cents: float, late: float, seed: int) -> tuple[np.ndarray, list[dict]]:
    v = np.zeros(int(TOTAL * SR), np.float32)
    truth = []
    rng = np.random.default_rng(seed)
    for start, notes in PHRASES:
        t = start
        for midi, beats in notes:
            dur = beats * BEAT
            s = t + late + rng.uniform(-0.03, 0.03)
            seg = voice(midi, dur * 0.92, timbre, cents, seed=int(t * 100))
            i = int(s * SR)
            v[i:i + len(seg)] += seg[: len(v) - i]
            truth.append({"s": round(t, 3), "e": round(t + dur * 0.92, 3), "midi": midi})
            t += dur
    return v, truth


def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    voc, truth = render(0, 0, 0.0, 1)
    inst = band()
    mix = inst + np.stack([voc, voc], axis=1)
    mix /= max(1.0, np.abs(mix).max() / 0.95)
    wav = out / "_melody.wav"
    sf.write(str(wav), mix, SR, subtype="PCM_16")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libmp3lame", "-b:a", "192k",
                    "-metadata", "title=Melody Practice Test", "-metadata", "artist=Young Sing Lab",
                    str(out / "melody_song.mp3")], check=True)
    wav.unlink()
    (out / "melody_song.truth.json").write_text(json.dumps(truth, indent=1), "utf-8")
    good, _ = render(1, 0, 0.06, 2)       # other voice, ~60 ms late like a real singer
    sharp, _ = render(1, 60, 0.06, 3)     # same but 60 cents sharp
    sf.write(str(out / "melody_user_ontune.wav"), good, SR, subtype="PCM_16")
    sf.write(str(out / "melody_user_sharp.wav"), sharp, SR, subtype="PCM_16")
    print("ok", len(truth), "notes")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "testdata"))
