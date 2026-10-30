"""Vocal / instrumental separation with Demucs v4 (Hybrid Transformer).

Note: the upstream facebookresearch/demucs repository is archived (no new releases). The
4.0.1 PyPI package and its pretrained weights still work with current PyTorch; we bypass
torchaudio I/O (soundfile instead) to avoid torchaudio backend deprecations. Swap this
provider for another implementation of SeparationProvider if Demucs stops working.
Separation is never perfect: some vocal bleed / artefacts remain on many songs.
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import models_mgr
from ..config import config
from .base import SLOT, Canceled, JobContext, is_oom, torch_device


class DemucsProvider:
    name = "demucs"

    def model_for(self, mode: str) -> str:
        return config.separation_model_quality if mode == "quality" else config.separation_model_fast

    def separate(self, input_wav: Path, out_dir: Path, mode: str, ctx: JobContext) -> dict:
        import torch
        from demucs import apply as dapply
        from demucs.pretrained import get_model

        name = self.model_for(mode)
        missing = [f for f, _ in models_mgr.demucs_files(name) if not (models_mgr.TORCH_CKPT / f).exists()]
        if missing:
            ctx.progress(None, f"กำลังดาวน์โหลดโมเดล {name} (ครั้งแรกเท่านั้น)")
            models_mgr.download(f"demucs:{name}", lambda p, m: ctx.progress(p, m), ctx.is_canceled)

        device, dinfo = torch_device()
        ctx.progress(None, f"โหลดโมเดล {name} บน {device.upper()}")
        model = SLOT.get(f"demucs:{name}", lambda: get_model(name).eval())

        audio, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
        if sr != model.samplerate:
            raise RuntimeError(f"sample rate {sr} != {model.samplerate}")
        n = audio.shape[0]
        wav = torch.from_numpy(audio.T.copy())
        if wav.shape[0] == 1:
            wav = wav.repeat(2, 1)
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        x = (wav - mean) / std

        # Real progress: demucs iterates chunks through tqdm; count them (bags run several models).
        n_models = len(getattr(model, "models", [model]))
        state = {"model_i": 0, "done": 0.0}

        class Tq:
            def __init__(self, it, total=None, **_):
                self.it = list(it)
                self.total = len(self.it)

            def __iter__(self):
                for i, item in enumerate(self.it):
                    if ctx.is_canceled():
                        raise Canceled()
                    frac = (state["model_i"] + i / max(1, self.total)) / n_models
                    ctx.progress(min(0.99, frac), f"แยกเสียง ({name}, {device.upper()})")
                    yield item
                state["model_i"] += 1

        orig_tqdm = dapply.tqdm.tqdm
        dapply.tqdm.tqdm = Tq
        notes = []
        t0 = time.time()
        try:
            attempts = [(device, None)]
            if device == "cuda":
                attempts += [("cuda", 4.0), ("cpu", None)]
            out = None
            for dev, seg in attempts:
                state["model_i"] = 0
                try:
                    with torch.no_grad():
                        out = dapply.apply_model(model, x[None], device=dev, shifts=1, split=True, overlap=0.25,
                                                 progress=True, segment=seg)[0]
                    device = dev
                    break
                except Exception as e:
                    if not is_oom(e) and not (isinstance(e, RuntimeError) and "CUDA" in str(e)):
                        raise
                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                    msg = ("หน่วยความจำ GPU ไม่พอ ลองลดขนาดชิ้นงาน" if seg is None and dev == "cuda"
                           else "หน่วยความจำ GPU ยังไม่พอ สลับไปใช้ CPU (ช้ากว่า)")
                    notes.append(msg)
                    ctx.log.warning("separation %s on %s seg=%s failed: %s", name, dev, seg, e)
                    ctx.progress(None, msg)
            if out is None:
                raise RuntimeError("แยกเสียงไม่สำเร็จ")
        finally:
            dapply.tqdm.tqdm = orig_tqdm
        out = out * std + mean
        sources = list(model.sources)
        vi = sources.index("vocals")
        vocals = out[vi]
        inst = sum(out[i] for i in range(len(sources)) if i != vi)
        out_dir.mkdir(parents=True, exist_ok=True)
        res = {}
        for key, t in (("vocals", vocals), ("instrumental", inst)):
            arr = t.cpu().numpy().T.astype(np.float32)
            # stems must start together and have exactly the input length
            if arr.shape[0] < n:
                arr = np.pad(arr, ((0, n - arr.shape[0]), (0, 0)))
            arr = arr[:n]
            final = out_dir / f"{key}.wav"
            tmp = out_dir / f".tmp-{key}.wav"
            sf.write(str(tmp), arr, sr, subtype="FLOAT")
            tmp.replace(final)
            res[key] = final.name
        if device == "cpu":
            SLOT.release()  # do not keep a CPU copy around between jobs
        return {"model": name, "device": device, "gpu": dinfo.get("gpu") if device == "cuda" else None, "seconds": round(time.time() - t0, 1),
                "samples": n, "notes": notes, **res}


def get_provider() -> DemucsProvider:
    return DemucsProvider()
