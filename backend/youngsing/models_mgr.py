"""Model registry: what is installed, how big it is, and explicit downloads with real progress.

Sizes shown in the UI come from the actual files (on disk, or Content-Length / HF metadata
while downloading) — no made-up numbers.
"""
from __future__ import annotations

import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from .providers import base  # sets TORCH_HOME / HF_HOME
from .storage import dir_size

TORCH_CKPT = Path(os.environ["TORCH_HOME"]) / "hub" / "checkpoints"
WHISPER_DIR = base.MODELS_DIR / "whisper"

DEMUCS = {
    "htdemucs": {"label": "Demucs v4 htdemucs (โหมดเร็ว)", "mode": "fast", "license": "MIT"},
    "htdemucs_ft": {"label": "Demucs v4 htdemucs_ft (โหมดคุณภาพสูง, ช้ากว่า ~4 เท่า)", "mode": "quality",
                    "license": "MIT"},
}
WHISPER = {
    "large-v3-turbo": {"label": "Whisper large-v3-turbo (แนะนำสำหรับ GPU)", "license": "MIT"},
    "large-v3": {"label": "Whisper large-v3 (แม่นที่สุด ช้าที่สุด)", "license": "MIT"},
    "medium": {"label": "Whisper medium", "license": "MIT"},
    "small": {"label": "Whisper small (แนะนำสำหรับ CPU, ภาษาไทยแม่นน้อยกว่า)", "license": "MIT"},
}


DEMUCS_ROOT_URL = "https://dl.fbaipublicfiles.com/demucs/"


def _demucs_remote_dir() -> Path:
    """Locate demucs/remote WITHOUT importing demucs (which would load torch into the API process)."""
    import importlib.util

    spec = importlib.util.find_spec("demucs")
    if not spec or not spec.submodule_search_locations:
        raise ImportError("demucs is not installed")
    return Path(list(spec.submodule_search_locations)[0]) / "remote"


def demucs_files(name: str) -> list[tuple[str, str]]:
    """[(filename, url)] for a pretrained demucs bag, read from the package's own remote/ files."""
    import yaml

    remote_dir = _demucs_remote_dir()
    root, remote = "", {}
    for line in (remote_dir / "files.txt").read_text().splitlines():  # same format as demucs.pretrained
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("root:"):
            root = line.split(":", 1)[1].strip()
        else:
            remote[line.split("-", 1)[0]] = DEMUCS_ROOT_URL + root + line
    bag = yaml.safe_load((remote_dir / f"{name}.yaml").read_text())
    return [(remote[sig].rsplit("/", 1)[1], remote[sig]) for sig in bag["models"]]


# same mapping as faster_whisper.utils._MODELS (kept here to avoid importing ctranslate2 in the API)
WHISPER_REPOS = {
    "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    "large-v3": "Systran/faster-whisper-large-v3",
    "medium": "Systran/faster-whisper-medium",
    "small": "Systran/faster-whisper-small",
}


def whisper_repo(name: str) -> str:
    return WHISPER_REPOS.get(name, name)


MMS_URL = "https://dl.fbaipublicfiles.com/mms/torchaudio/ctc_alignment_mling_uroman/model.pt"
MMS_FILE = "mms_fa_uroman.pt"


def mms_installed() -> bool:
    return (TORCH_CKPT / MMS_FILE).exists()


def whisper_path(name: str) -> Path:
    return WHISPER_DIR / name


def whisper_installed(name: str) -> bool:
    p = whisper_path(name)
    return (p / "model.bin").exists() and (p / ".complete").exists()


def status() -> list[dict]:
    out = []
    for name, meta in DEMUCS.items():
        try:
            files = demucs_files(name)
            present = [TORCH_CKPT / f for f, _ in files if (TORCH_CKPT / f).exists()]
            installed = len(present) == len(files)
            size = sum(p.stat().st_size for p in present)
            err = None
        except Exception as e:  # demucs not installed
            installed, size, files, err = False, 0, [], f"ยังไม่ได้ติดตั้งแพ็กเกจ demucs: {e}"
        out.append({"id": f"demucs:{name}", "kind": "separation", "name": name, **meta, "installed": installed,
                    "size_bytes": size, "files": len(files), "error": err})
    for name, meta in WHISPER.items():
        p = whisper_path(name)
        out.append({"id": f"whisper:{name}", "kind": "transcription", "name": name, **meta,
                    "installed": whisper_installed(name), "size_bytes": dir_size(p), "error": None})
    f = TORCH_CKPT / MMS_FILE
    out.append({"id": "align:mms_fa", "kind": "alignment", "name": "mms_fa",
                "label": "MMS forced aligner (จัดเวลารายคำ ไทย/อังกฤษ/หลายภาษา)", "license": "CC-BY-NC 4.0 (ใช้ส่วนตัว/ไม่เชิงพาณิชย์)",
                "installed": f.exists(), "size_bytes": f.stat().st_size if f.exists() else 0, "error": None})
    return out


Progress = Callable[[float | None, str], None]


def _download(url: str, dst: Path, progress: Progress, done_before: int, total: int | None,
              canceled: Callable[[], bool]) -> int:
    """Stream to <dst>.part with resume (HTTP Range) and retries; rename when complete."""
    tmp = dst.with_suffix(dst.suffix + ".part")
    got = tmp.stat().st_size if tmp.exists() else 0
    last = 0.0
    for attempt in range(6):
        headers = {"User-Agent": "YoungSing/0.1"}
        if got:
            headers["Range"] = f"bytes={got}-"
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=45) as r:
                if got and r.status != 206:  # server ignored Range -> restart
                    got = 0
                with open(tmp, "ab" if got else "wb") as f:
                    while True:
                        if canceled():
                            raise base.Canceled()
                        chunk = r.read(1 << 18)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        if time.time() - last > 0.5:
                            last = time.time()
                            mb = (done_before + got) / 1024**2
                            progress(((done_before + got) / total) if total else None,
                                     f"ดาวน์โหลด {dst.name}: {mb:.0f} MB" + (f" / {total / 1024**2:.0f} MB" if total else ""))
            break
        except base.Canceled:
            raise
        except (OSError, urllib.error.URLError) as e:
            if attempt == 5:
                raise RuntimeError(f"ดาวน์โหลด {dst.name} ไม่สำเร็จ: {e} (ตรวจสอบอินเทอร์เน็ต แล้วกดลองใหม่ — ไฟล์จะโหลดต่อจากเดิม)") from e
            progress(None, f"การเชื่อมต่อขาด กำลังลองใหม่ ({attempt + 1}/5)…")
            time.sleep(2 + attempt * 2)
    os.replace(tmp, dst)
    return got


def _head_size(url: str) -> int | None:
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "YoungSing/0.1"})
        with urllib.request.urlopen(req, timeout=30) as r:
            v = r.headers.get("Content-Length")
            return int(v) if v else None
    except Exception:
        return None


def download(model_id: str, progress: Progress, canceled: Callable[[], bool]) -> dict:
    """Cross-process safe: a lock file makes a second downloader wait instead of corrupting the file."""
    lock = base.MODELS_DIR / f".lock-{model_id.replace(':', '-')}"
    lock.parent.mkdir(parents=True, exist_ok=True)
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.close(fd)
            break
        except FileExistsError:
            if time.time() - lock.stat().st_mtime > 120:  # holder died (lock not refreshed)
                lock.unlink(missing_ok=True)
                continue
            if canceled():
                raise base.Canceled()
            progress(None, f"รอการดาวน์โหลด {model_id} ที่กำลังทำอยู่ในงานอื่น…")
            time.sleep(2)

    def touching(p, m):
        try:
            os.utime(lock)
        except OSError:
            pass
        progress(p, m)

    try:
        return _download_model(model_id, touching, canceled)
    finally:
        lock.unlink(missing_ok=True)


def _download_model(model_id: str, progress: Progress, canceled: Callable[[], bool]) -> dict:
    kind, name = model_id.split(":", 1)
    if kind == "align":
        TORCH_CKPT.mkdir(parents=True, exist_ok=True)
        dst = TORCH_CKPT / MMS_FILE
        if dst.exists():
            return {"model": model_id, "bytes": dst.stat().st_size}
        total = _head_size(MMS_URL)
        got = _download(MMS_URL, dst, progress, 0, total, canceled)
        return {"model": model_id, "bytes": got}
    if kind == "demucs":
        if name not in DEMUCS:
            raise ValueError("unknown model")
        TORCH_CKPT.mkdir(parents=True, exist_ok=True)
        files = demucs_files(name)
        sizes = [_head_size(u) for _, u in files]
        total = sum(s for s in sizes if s) if all(sizes) else None
        done = 0
        for (fn, url), sz in zip(files, sizes):
            dst = TORCH_CKPT / fn
            if dst.exists() and (not sz or dst.stat().st_size == sz):
                done += dst.stat().st_size
                continue
            done += _download(url, dst, progress, done, total, canceled)
        return {"model": model_id, "bytes": done}
    if kind == "whisper":
        if name not in WHISPER:
            raise ValueError("unknown model")
        from huggingface_hub import HfApi, hf_hub_download

        repo = whisper_repo(name)
        info = HfApi().model_info(repo, files_metadata=True)
        wanted = [s for s in info.siblings if s.rfilename in
                  ("config.json", "model.bin", "tokenizer.json", "vocabulary.json", "vocabulary.txt",
                   "preprocessor_config.json")]
        total = sum(s.size or 0 for s in wanted) or None
        dst = whisper_path(name)
        dst.mkdir(parents=True, exist_ok=True)
        done = 0
        for s in wanted:
            target = dst / s.rfilename
            if target.exists() and s.size and target.stat().st_size == s.size:
                done += s.size
                continue
            url = f"https://huggingface.co/{repo}/resolve/{info.sha}/{s.rfilename}"
            done += _download(url, target, progress, done, total, canceled)
        (dst / ".complete").write_text(f"{repo}@{info.sha}\n", "utf-8")
        _ = hf_hub_download  # imported to verify huggingface_hub is usable
        return {"model": model_id, "bytes": done, "repo": repo, "revision": info.sha}
    raise ValueError("unknown model kind")
