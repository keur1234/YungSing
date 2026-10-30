"""FFmpeg / ffprobe wrappers. Always argument arrays, never a shell string."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from functools import lru_cache
from pathlib import Path
from typing import Callable

from .config import config

SR = 44100


class MediaError(RuntimeError):
    """Error with a message that is safe and useful to show the user."""


class Canceled(RuntimeError):
    pass


def _candidates(name: str) -> list[str]:
    out = []
    configured = config.ffmpeg_path if name == "ffmpeg" else config.ffprobe_path
    if configured:
        out.append(configured)
    w = shutil.which(name)
    if w:
        out.append(w)
    la = os.environ.get("LOCALAPPDATA")
    if la:
        out.append(str(Path(la) / "Microsoft" / "WinGet" / "Links" / f"{name}.exe"))
        pk = Path(la) / "Microsoft" / "WinGet" / "Packages"
        if pk.exists():
            out += [str(p) for p in pk.glob(f"Gyan.FFmpeg*/*/bin/{name}.exe")]
    out.append(str(config.data_dir / "bin" / f"{name}.exe"))
    return out


@lru_cache(maxsize=None)
def tool(name: str) -> str:
    for c in _candidates(name):
        if c and Path(c).exists():
            return c
    raise MediaError(
        f"ไม่พบ {name} — ติดตั้ง FFmpeg ด้วย `winget install Gyan.FFmpeg` หรือกำหนด {name}_path ใน config.toml")


def available() -> dict:
    info: dict = {}
    for n in ("ffmpeg", "ffprobe"):
        try:
            info[n] = tool(n)
        except MediaError as e:
            info[n] = None
            info["error"] = str(e)
    if info.get("ffmpeg"):
        info["rubberband"] = has_filter("rubberband")
        info["libass"] = has_filter("ass")
        info["version"] = version()
    return info


@lru_cache(maxsize=None)
def version() -> str:
    out = subprocess.run([tool("ffmpeg"), "-hide_banner", "-version"], capture_output=True, text=True)
    return out.stdout.splitlines()[0] if out.stdout else ""


@lru_cache(maxsize=None)
def has_filter(name: str) -> bool:
    out = subprocess.run([tool("ffmpeg"), "-hide_banner", "-filters"], capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    return re.search(rf"^\s*\S+\s+{re.escape(name)}\s", out.stdout, re.M) is not None


def probe(path: Path) -> dict:
    """Inspect the real content of a file. Raises MediaError if it is not usable audio/video."""
    try:
        out = subprocess.run(
            [tool("ffprobe"), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
    except subprocess.TimeoutExpired as e:
        raise MediaError("ตรวจสอบไฟล์นานเกินไป ไฟล์อาจเสีย") from e
    if out.returncode != 0:
        msg = out.stderr.strip().splitlines()[-1] if out.stderr.strip() else "unknown error"
        raise MediaError(f"ไฟล์นี้ไม่ใช่ไฟล์เสียง/วิดีโอที่อ่านได้ หรือไฟล์เสีย ({msg})")
    data = json.loads(out.stdout or "{}")
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    video = [s for s in streams if s.get("codec_type") == "video"
             and not (s.get("disposition") or {}).get("attached_pic")]
    cover = [s for s in streams if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic")]
    if not audio:
        raise MediaError("ไม่พบ audio track ในไฟล์นี้ จึงนำมาทำคาราโอเกะไม่ได้")
    dur = float(fmt.get("duration") or audio[0].get("duration") or 0)
    if dur <= 0.5:
        raise MediaError("ไฟล์เสียหรือไม่ใช่ไฟล์เสียง/วิดีโอจริง (อ่านความยาวเสียงไม่ได้) — ตรวจว่าไฟล์เปิดเล่นได้ในเครื่อง")
    a = audio[0]
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    info = {
        "format": fmt.get("format_name", ""),
        "format_long": fmt.get("format_long_name", ""),
        "duration": round(dur, 3),
        "size": int(fmt.get("size") or path.stat().st_size),
        "bit_rate": int(fmt.get("bit_rate") or 0),
        "audio": {
            "codec": a.get("codec_name"), "sample_rate": int(a.get("sample_rate") or 0),
            "channels": a.get("channels"), "channel_layout": a.get("channel_layout", ""),
            "bit_rate": int(a.get("bit_rate") or 0),
        },
        "audio_tracks": len(audio),
        "video": None,
        "has_cover_art": bool(cover),
        "tags": {k: tags[k] for k in ("title", "artist", "album", "genre", "date", "language") if k in tags},
    }
    if video:
        v = video[0]
        fr = v.get("avg_frame_rate") or "0/1"
        try:
            n, d = fr.split("/")
            fps = round(float(n) / float(d), 3) if float(d) else 0
        except (ValueError, ZeroDivisionError):
            fps = 0
        info["video"] = {"codec": v.get("codec_name"), "width": v.get("width"), "height": v.get("height"),
                         "fps": fps, "pix_fmt": v.get("pix_fmt")}
    return info


ProgressCb = Callable[[float | None, str], None]


def run(args: list[str], *, duration: float | None = None, progress: ProgressCb | None = None,
        cancel: Callable[[], bool] | None = None, label: str = "ffmpeg", timeout: float | None = None,
        cwd: Path | None = None) -> str:
    """Run ffmpeg with real progress parsed from `-progress pipe:1`."""
    cmd = [tool("ffmpeg"), "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *args]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            encoding="utf-8", errors="replace", cwd=str(cwd) if cwd else None,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    err_lines: list[str] = []
    import threading

    def drain():
        assert proc.stderr
        for ln in proc.stderr:
            err_lines.append(ln.rstrip())
            if len(err_lines) > 200:
                del err_lines[:100]

    t = threading.Thread(target=drain, daemon=True)
    t.start()
    start = time.time()
    assert proc.stdout
    for line in proc.stdout:
        if cancel and cancel():
            proc.kill()
            proc.wait()
            raise Canceled()
        if timeout and time.time() - start > timeout:
            proc.kill()
            raise MediaError(f"{label}: ใช้เวลานานเกินกำหนด")
        if line.startswith("out_time_us=") and progress and duration:
            try:
                us = int(line.split("=", 1)[1])
                progress(max(0.0, min(1.0, us / 1e6 / duration)), label)
            except ValueError:
                pass
    proc.wait()
    t.join(timeout=2)
    if proc.returncode != 0:
        tail = "\n".join(err_lines[-6:])
        raise MediaError(f"{label} ล้มเหลว (exit {proc.returncode}): {tail}")
    return "\n".join(err_lines)


def extract_audio(src: Path, dst: Path, **kw) -> None:
    """Decode the first audio track to 44.1 kHz stereo float WAV (separation/editing master)."""
    run(["-i", str(src), "-map", "0:a:0", "-vn", "-ac", "2", "-ar", str(SR), "-c:a", "pcm_f32le", "-f", "wav",
         str(dst)], label="แยก audio track", **kw)


def extract_cover(src: Path, dst: Path) -> bool:
    try:
        run(["-i", str(src), "-map", "0:v:0", "-frames:v", "1", "-vf", "scale='min(800,iw)':-2", str(dst)],
            label="cover", timeout=60)
        return dst.exists() and dst.stat().st_size > 0
    except MediaError:
        return False


def video_thumbnail(src: Path, dst: Path, at: float) -> bool:
    try:
        run(["-ss", f"{at:.2f}", "-i", str(src), "-frames:v", "1", "-vf", "scale=800:-2", str(dst)],
            label="thumbnail", timeout=60)
        return dst.exists()
    except MediaError:
        return False


def measure_loudness(inputs: list[tuple[Path, float]]) -> dict:
    """Integrated loudness / true peak of the mix of inputs (each with linear gain)."""
    args: list[str] = []
    for p, _ in inputs:
        args += ["-i", str(p)]
    parts = [f"[{i}:a]volume={g:.6f}[a{i}]" for i, (_, g) in enumerate(inputs)]
    mix = "".join(f"[a{i}]" for i in range(len(inputs)))
    fg = ";".join(parts) + f";{mix}amix=inputs={len(inputs)}:normalize=0,loudnorm=print_format=json[out]"
    log = run(args + ["-filter_complex", fg, "-map", "[out]", "-f", "null", "-"], label="วัดความดัง")
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", log, re.S)
    if not m:
        raise MediaError("วัดความดังไม่สำเร็จ")
    d = json.loads(m.group(0))
    return {"i": float(d["input_i"]), "tp": float(d["input_tp"])}


def peaks(path: Path, points: int = 2000) -> list[float]:
    """Downsampled waveform peaks for the UI (mono, 0..1)."""
    import numpy as np
    import soundfile as sf

    info = sf.info(str(path))
    block = max(1, info.frames // points)
    out: list[float] = []
    with sf.SoundFile(str(path)) as f:
        while True:
            data = f.read(block * 64, dtype="float32", always_2d=True)
            if not len(data):
                break
            mono = np.abs(data).max(axis=1)
            n = len(mono) // block
            if n:
                out += mono[: n * block].reshape(n, block).max(axis=1).tolist()
            rest = mono[n * block:]
            if len(rest):
                out.append(float(rest.max()))
    peak = max(out) if out else 1.0
    return [round(v / peak, 3) if peak else 0 for v in out]
