"""Environment check / startup banner / model pre-download.

    python -m youngsing.doctor             # full check with actionable messages
    python -m youngsing.doctor --banner    # short startup banner (URLs + admin PIN)
    python -m youngsing.doctor --download  # download the default models now
"""
from __future__ import annotations

import importlib
import sys

from . import db, media, models_mgr, storage
from .config import config
from .netinfo import lan_urls


def ok(msg: str) -> None:
    print(f"  [OK]   {msg}")


def bad(msg: str, fix: str) -> None:
    print(f"  [!!]   {msg}\n         แก้ไข: {fix}")


def check() -> int:
    problems = 0
    print("Young Sing — ตรวจระบบ")
    ok(f"Python {sys.version.split()[0]}")
    try:
        info = media.available()
        if info.get("ffmpeg") and info.get("ffprobe"):
            ok(f"FFmpeg: {info['version']}")
            if not info.get("rubberband"):
                bad("FFmpeg ไม่มี rubberband (เปลี่ยนคีย์คุณภาพต่ำลง)", "ใช้ gyan.dev full build: winget install Gyan.FFmpeg")
            if not info.get("libass"):
                bad("FFmpeg ไม่มี libass (export วิดีโอไม่ได้)", "ใช้ gyan.dev full build")
        else:
            problems += 1
            bad("ไม่พบ ffmpeg/ffprobe", "winget install Gyan.FFmpeg")
    except Exception as e:
        problems += 1
        bad(f"FFmpeg: {e}", "winget install Gyan.FFmpeg")
    from .providers.base import torch_device

    dev, dinfo = torch_device()
    if "torch_error" in dinfo:
        problems += 1
        bad(f"PyTorch: {dinfo['torch_error']}", "รัน scripts\\install.ps1 อีกครั้ง")
    else:
        ok(f"PyTorch {dinfo.get('torch')} · อุปกรณ์ประมวลผล: {dev.upper()}"
           + (f" ({dinfo['gpu']}, {dinfo['vram_gb']} GB)" if dev == "cuda" else " (ไม่พบ NVIDIA GPU ที่ใช้ได้ จะช้ากว่า)"))
    for mod, label in (("demucs", "Demucs (แยกเสียง)"), ("faster_whisper", "faster-whisper (ถอดเนื้อร้อง)"),
                       ("uroman", "uroman (จัดเวลารายคำ)"), ("pythainlp", "PyThaiNLP (ตัดคำไทย)"),
                       ("torchcrepe", "torchcrepe (ถอดทำนองสำหรับฝึกร้อง)"),
                       ("soundfile", "soundfile"), ("fastapi", "FastAPI")):
        try:
            importlib.import_module(mod)
            ok(label)
        except Exception as e:
            problems += 1
            bad(f"{label}: {e}", "pip install -r backend\\requirements.txt")
    try:
        importlib.import_module("yt_dlp")
        ok("yt-dlp (ตัวเสริม YouTube)")
    except ImportError:
        print("  [--]   yt-dlp ไม่ได้ติดตั้ง (ตัวเสริม) — scripts\\install.ps1 -WithYouTube")
    free = storage.disk_free_gb()
    (ok if free > config.min_free_gb * 2 else lambda m: bad(m, "เพิ่มพื้นที่ดิสก์"))(f"พื้นที่ว่าง {free:.1f} GB ที่ {config.data_dir}")
    for m in models_mgr.status():
        state = f"ติดตั้งแล้ว ({m['size_bytes'] / 1024**2:.0f} MB)" if m["installed"] else "ยังไม่ดาวน์โหลด (ดาวน์โหลดอัตโนมัติเมื่อใช้ครั้งแรก)"
        print(f"  [{'OK' if m['installed'] else '--'}]   โมเดล {m['id']}: {state}")
    return problems


def banner() -> None:
    db.migrate()
    print("=" * 60)
    print(" Young Sing — คาราโอเกะในบ้าน")
    print(f"   เครื่องนี้:   http://127.0.0.1:{config.port}")
    from .netinfo import https_urls

    for u in lan_urls():
        print(f"   มือถือ/ทีวี: {u}")
    for u in https_urls():
        print(f"   มือถือ (ใช้ไมค์ฝึกร้องได้): {u}   ใบรับรองของบ้าน: {lan_urls()[0] if lan_urls() else ''}/ca.crt")
    if not lan_urls():
        print("   (เปิดเฉพาะเครื่องนี้ — ใช้ scripts\\start.ps1 -Lan เพื่อให้อุปกรณ์อื่นในบ้านเข้าได้)")
    print(f"   PIN ผู้ดูแล (Creator Studio จากอุปกรณ์อื่น): {config.admin_pin}")
    print("=" * 60)


def download_defaults() -> None:
    from .providers.base import torch_device

    dev, _ = torch_device()
    wanted = [f"demucs:{config.separation_model_fast}",
              f"whisper:{config.whisper_model_gpu if dev == 'cuda' else config.whisper_model_cpu}",
              "align:mms_fa"]
    for mid in wanted:
        print(f"ดาวน์โหลด {mid} …")
        last = {"m": ""}

        def prog(p, m):
            if m != last["m"]:
                last["m"] = m
                print(f"   {m}" + (f" ({p * 100:.0f}%)" if p is not None else ""), end="\r")

        r = models_mgr.download(mid, prog, lambda: False)
        print(f"\n   เสร็จ: {r['bytes'] / 1024**2:.1f} MB")


if __name__ == "__main__":
    if "--banner" in sys.argv:
        banner()
    elif "--download" in sys.argv:
        download_defaults()
    else:
        sys.exit(1 if check() else 0)
