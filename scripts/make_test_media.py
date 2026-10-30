"""Generate self-made, rights-free test media for Young Sing.

  python scripts/make_test_media.py <out_dir>

Creates:
  test_song.mp3    synthetic band (drums/bass/chords) + spoken-sung vocal from Windows SAPI TTS
  test_song.mp4    same audio with a generated video track
  test_song.truth.json   ground-truth lyric line timings (seconds)
  corrupt.mp3      random bytes with an .mp3 extension (must be rejected)
Requires Windows (System.Speech) and ffmpeg on PATH or WinGet.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 44100
LINES = [
    (8.0, "Hello my friend we sing tonight"),
    (12.5, "The city lights are shining bright"),
    (17.0, "Take my hand and hold it tight"),
    (21.5, "Everything will be all right"),
    # interlude 26..36
    (36.0, "When the morning comes again"),
    (40.5, "I will be here until the end"),
]
TOTAL = 48.0
BPM = 96


def tone(freq, dur, amp=0.2, kind="saw"):
    t = np.arange(int(dur * SR)) / SR
    if kind == "sine":
        w = np.sin(2 * np.pi * freq * t)
    else:
        w = 2 * ((freq * t) % 1.0) - 1
    env = np.minimum(1, t / 0.01) * np.exp(-t * 2.5)
    return (w * env * amp).astype(np.float32)


def band() -> np.ndarray:
    n = int(TOTAL * SR)
    out = np.zeros((n, 2), np.float32)
    beat = 60 / BPM
    rng = np.random.default_rng(1)
    chords = [(220.0, 277.18, 329.63), (196.0, 246.94, 293.66), (174.61, 220.0, 261.63), (196.0, 246.94, 329.63)]
    b = 0
    t = 0.0
    while t < TOTAL - 1:
        i = int(t * SR)
        # kick + snare + hat
        kick = tone(55, 0.25, 0.6, "sine") * np.exp(-np.arange(int(0.25 * SR)) / SR * 18)
        seg = slice(i, min(n, i + len(kick)))
        if b % 2 == 0:
            out[seg, :] += kick[: seg.stop - seg.start, None]
        else:
            sn = (rng.standard_normal(int(0.15 * SR)) * 0.18 * np.exp(-np.arange(int(0.15 * SR)) / SR * 30)).astype(np.float32)
            s2 = slice(i, min(n, i + len(sn)))
            out[s2, :] += sn[: s2.stop - s2.start, None]
        hat = (rng.standard_normal(int(0.05 * SR)) * 0.05).astype(np.float32)
        h0 = i + int(beat / 2 * SR)
        s3 = slice(h0, min(n, h0 + len(hat)))
        out[s3, :] += hat[: s3.stop - s3.start, None]
        if b % 4 == 0:
            ch = chords[(b // 4) % 4]
            for k, f in enumerate(ch):
                pad = tone(f, beat * 4, 0.07)
                s4 = slice(i, min(n, i + len(pad)))
                out[s4, 0 if k % 2 else 1] += pad[: s4.stop - s4.start]
                out[s4, 1 if k % 2 else 0] += pad[: s4.stop - s4.start] * 0.6
            bass = tone(ch[0] / 2, beat * 2, 0.25, "sine")
            s5 = slice(i, min(n, i + len(bass)))
            out[s5, :] += bass[: s5.stop - s5.start, None]
        b += 1
        t += beat
    return out


def tts(text: str, path: Path) -> None:
    ps = (
        "Add-Type -AssemblyName System.Speech;"
        "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        "$s.Rate=-1;"
        f"$s.SetOutputToWaveFile('{path}');"
        f"$s.Speak('{text}');$s.Dispose()"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)


THAI_LINES = [
    (8.0, "คืนนี้เรามาร้องเพลงด้วยกัน"),
    (12.5, "แสงไฟในเมืองสว่างไสว"),
    (17.0, "จับมือฉันไว้ให้แน่น"),
    (21.5, "ทุกอย่างจะผ่านไปด้วยดี"),
    (36.0, "เมื่อพรุ่งนี้มาถึงอีกครั้ง"),
    (40.5, "ฉันจะอยู่ตรงนี้ไม่ไปไหน"),
]


def tts_edge(text: str, path: Path, voice: str) -> list[tuple[float, float, str]]:
    """Test-only TTS with per-word boundaries reported by the synthesizer (word-level ground truth).
    Needs internet + `pip install edge-tts`."""
    import asyncio

    import edge_tts

    mp3 = path.with_suffix(".mp3")
    bounds: list[tuple[float, float, str]] = []

    async def go():
        c = edge_tts.Communicate(text, voice, rate="-10%", boundary="WordBoundary")
        with open(mp3, "wb") as f:
            async for ch in c.stream():
                if ch["type"] == "audio":
                    f.write(ch["data"])
                elif ch["type"] == "WordBoundary":
                    bounds.append((ch["offset"] / 1e7, (ch["offset"] + ch["duration"]) / 1e7, ch["text"]))

    asyncio.run(go())
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(mp3), str(path)], check=True)
    return bounds


def tts_words_thai(text: str, path: Path) -> list[tuple[float, float, str]]:
    """Thai voice does not report word boundaries, so synthesize word by word (PyThaiNLP segmentation)
    and concatenate: every word's position is then known exactly."""
    import asyncio

    import edge_tts
    from pythainlp.tokenize import word_tokenize

    words = [w for w in word_tokenize(text, engine="newmm") if w.strip()]
    pieces, bounds, t = [], [], 0.0
    gap = np.zeros(int(0.06 * SR), np.float32)
    for k, w in enumerate(words):
        mp3 = path.with_name(f"{path.stem}_w{k}.mp3")

        async def go(w=w, mp3=mp3):
            await asyncio.wait_for(edge_tts.Communicate(w, "th-TH-PremwadeeNeural", rate="-5%").save(str(mp3)), 30)

        for attempt in range(8):  # the online TTS occasionally returns no audio / stalls
            if mp3.exists() and mp3.stat().st_size > 1000:
                break
            try:
                asyncio.run(go())
                break
            except Exception as e:  # NoAudioReceived, timeouts
                print(f"  retry {w!r}: {type(e).__name__}", flush=True)
                if attempt == 7:
                    raise
                import time

                time.sleep(2 + attempt * 2)
        wav = mp3.with_suffix(".wav")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(mp3), "-ar", str(SR), "-ac", "1", str(wav)], check=True)
        a, _ = sf.read(str(wav), dtype="float32")
        nz = np.where(np.abs(a) > 0.01)[0]
        a = a[nz[0]: nz[-1] + 1]
        bounds.append((t, t + len(a) / SR, w))
        pieces += [a, gap]
        t += (len(a) + len(gap)) / SR
    sf.write(str(path), np.concatenate(pieces), SR)
    return bounds


def main(out: Path, thai: bool = False, edge_en: bool = False) -> None:
    out.mkdir(parents=True, exist_ok=True)
    inst = band()
    voc = np.zeros_like(inst)
    truth = []
    tmp = out / "_tts"
    tmp.mkdir(exist_ok=True)
    lines = THAI_LINES if thai else LINES
    name = "thai_song" if thai else "en_edge_song" if edge_en else "test_song"
    for k, (start, text) in enumerate(lines):
        p = tmp / f"l{k}.wav"
        if thai:
            bounds = tts_words_thai(text, p)
        elif edge_en:
            bounds = tts_edge(text, p, "en-US-AriaNeural")
        else:
            tts(text, p)
            bounds = []
        a, sr = sf.read(str(p), dtype="float32", always_2d=True)
        a = a.mean(axis=1)
        if sr != SR:
            from scipy.signal import resample_poly

            a = resample_poly(a, SR, sr).astype(np.float32)
        # trim TTS leading/trailing silence so the truth timing is the audible speech
        nz = np.where(np.abs(a) > 0.01)[0]
        lead = nz[0] / SR
        a = a[nz[0]: nz[-1] + 1]
        a = a / (np.abs(a).max() + 1e-9) * 0.5
        i = int(start * SR)
        voc[i: i + len(a), 0] += a
        voc[i: i + len(a), 1] += a
        entry = {"start": start, "end": round(start + len(a) / SR, 3), "text": text}
        if bounds:
            # edge-tts boundary offsets are shifted vs the decoded MP3 (decoder delay, ~0.1 s), so anchor each
            # line on its first audible sample, where the first word starts by construction.
            b0 = bounds[0][0]
            entry["words"] = [{"s": round(start + s - b0, 3), "e": round(start + e - b0, 3), "t": t} for s, e, t in bounds]
            _ = lead
        truth.append(entry)
    mix = inst + voc
    mix /= max(1.0, np.abs(mix).max() / 0.95)
    wav = out / "_mix.wav"
    sf.write(str(wav), mix, SR, subtype="PCM_16")
    ff = "ffmpeg"
    if edge_en:
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libmp3lame", "-b:a", "192k",
                        "-metadata", "title=Word Timing Test", "-metadata", "artist=Young Sing Lab",
                        str(out / "en_edge_song.mp3")], check=True)
    elif thai:
        sf.write(str(out / "thai_truth_vocals.wav"), voc, SR, subtype="PCM_16")
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libmp3lame", "-b:a", "192k",
                        "-metadata", "title=เพลงทดสอบภาษาไทย", "-metadata", "artist=ห้องทดลองยังซิง",
                        str(out / "thai_song.mp3")], check=True)
    else:
        sf.write(str(out / "truth_vocals.wav"), voc, SR, subtype="PCM_16")
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libmp3lame", "-b:a", "192k",
                        "-metadata", "title=Young Sing Test Song", "-metadata", "artist=Young Sing Lab",
                        str(out / "test_song.mp3")], check=True)
        subprocess.run([ff, "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc2=s=640x360:r=25:d={TOTAL}",
                        "-i", str(wav), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                        "-shortest", "-metadata", "title=Young Sing Test Video", str(out / "test_song.mp4")], check=True)
        (out / "corrupt.mp3").write_bytes(np.random.default_rng(7).bytes(300_000))
    (out / f"{name}.truth.json").write_text(json.dumps(truth, indent=1, ensure_ascii=False), "utf-8")
    wav.unlink()
    print("done", name, flush=True)
    shutil.rmtree(tmp, ignore_errors=True)
    print("ok", out)


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(Path(args[0] if args else "testdata"), thai="--thai" in sys.argv, edge_en="--edge-en" in sys.argv)
