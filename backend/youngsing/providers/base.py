from __future__ import annotations

import gc
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Protocol

from ..config import config

log = logging.getLogger("youngsing.ai")

# Models live under data/models so the app works offline after the first download.
MODELS_DIR = Path(os.environ["YS_MODELS_DIR"]) if os.environ.get("YS_MODELS_DIR") else config.dir("models")
os.environ.setdefault("TORCH_HOME", str(MODELS_DIR / "torch"))
os.environ.setdefault("HF_HOME", str(MODELS_DIR / "hf"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")


class Canceled(RuntimeError):
    pass


@dataclass
class JobContext:
    job_id: int
    progress: Callable[[float | None, str | None], None]
    is_canceled: Callable[[], bool]
    log: logging.Logger

    def check(self) -> None:
        if self.is_canceled():
            raise Canceled()


class SeparationProvider(Protocol):
    name: str

    def separate(self, input_wav: Path, out_dir: Path, mode: str, ctx: JobContext) -> dict: ...


class TranscriptionProvider(Protocol):
    name: str

    def transcribe(self, vocals_wav: Path, language: str | None, ctx: JobContext) -> dict: ...


_torch_lock = threading.Lock()


def torch_device(pref: str | None = None) -> tuple[str, dict[str, Any]]:
    """Pick cuda when usable, else cpu. Returns (device, info)."""
    pref = (pref or config.device or "auto").lower()
    info: dict[str, Any] = {"cuda_available": False}
    try:
        import torch

        info["torch"] = torch.__version__
        if torch.cuda.is_available():
            info.update(cuda_available=True, gpu=torch.cuda.get_device_name(0),
                        vram_gb=round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 1),
                        cuda=torch.version.cuda)
    except Exception as e:  # torch missing / broken install
        info["torch_error"] = str(e)
    if pref == "cpu":
        return "cpu", info
    if info["cuda_available"]:
        return "cuda", info
    return "cpu", info


class ModelSlot:
    """Keeps at most ONE heavy model resident so RAM/VRAM is never shared by two big models."""

    def __init__(self) -> None:
        self.key: str | None = None
        self.obj: Any = None
        self.lock = threading.RLock()

    def get(self, key: str, loader: Callable[[], Any]) -> Any:
        with self.lock:
            if self.key == key and self.obj is not None:
                return self.obj
            self.release()
            self.obj = loader()
            self.key = key
            return self.obj

    def release(self) -> None:
        with self.lock:
            self.obj = None
            self.key = None
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass


SLOT = ModelSlot()


def is_oom(e: BaseException) -> bool:
    s = str(e).lower()
    return "out of memory" in s or "cuda_error_out_of_memory" in s or type(e).__name__ == "OutOfMemoryError"
