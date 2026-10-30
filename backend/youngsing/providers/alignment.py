"""Word-level forced alignment: fit the KNOWN lyric text onto the separated vocal stem.

Whisper's own word timestamps are a by-product of attention and drift by 100-300 ms (and are
sub-word tokens for Thai). Here the text is fixed and we only search for *when* each word is
sung, using the multilingual MMS CTC forced aligner (torchaudio.pipelines.MMS_FA):

  * words for display: Thai is segmented with PyThaiNLP (newmm), other languages by whitespace
  * each word is romanised with uroman (the aligner was trained on uroman text, ~1100 languages)
  * CTC Viterbi alignment (torchaudio.functional.forced_align) inside each line's time window
  * per-word score = mean model probability of its characters (a real model output, used only to
    flag words to double-check — not presented as a "confidence %")

The lyric TEXT is never changed. MMS weights are CC-BY-NC 4.0 (non-commercial; fine for home use).
"""
from __future__ import annotations

import math
import re
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from .. import models_mgr
from .base import SLOT, Canceled, JobContext, is_oom, torch_device

SR = 16000
PAD = 0.8          # seconds of context around each line window
LOW_SCORE = 0.25   # mean char probability below this → flag the word
_THAI = re.compile(r"[฀-๿]")


def split_words(text: str) -> list[str]:
    """Display units; concatenating them returns the original text exactly."""
    if _THAI.search(text):
        from pythainlp.tokenize import word_tokenize

        toks = word_tokenize(text, engine="newmm", keep_whitespace=True)
        units: list[str] = []
        lead = ""
        for t in toks:
            if t.isspace():
                lead += t
                continue
            units.append(lead + t)
            lead = ""
        if lead and units:
            units[-1] += lead
        elif lead:
            units.append(lead)
        return units
    units = re.findall(r"\s*\S+", text)
    tail = text[len("".join(units)):]
    if tail and units:
        units[-1] += tail
    return units or [text]


class MMSAligner:
    name = "mms_fa"

    def __init__(self) -> None:
        self._uroman = None

    def romanize(self, word: str, labels: dict[str, int]) -> str:
        if self._uroman is None:
            import uroman

            self._uroman = uroman.Uroman()
        r = self._uroman.romanize_string(word.strip()).lower()
        r = r.replace("’", "'")
        return "".join(ch for ch in r if ch in labels and ch not in ("-", "*"))

    def _model(self, device: str):
        import torch
        import torchaudio

        if not models_mgr.mms_installed():
            raise RuntimeError("model missing")
        bundle = torchaudio.pipelines.MMS_FA

        def load():
            m = bundle.get_model(with_star=False, dl_kwargs={"file_name": models_mgr.MMS_FILE,
                                                             "model_dir": str(models_mgr.TORCH_CKPT)})
            return m.to(torch.device(device))

        return SLOT.get(f"mms_fa:{device}", load), bundle.get_dict()

    def align(self, vocals_wav: Path, data: dict, ctx: JobContext, only: set[str] | None = None,
              adjust_lines: bool = True, overwrite_manual: bool = False) -> dict:
        import torch
        import torchaudio.functional as AF

        if not models_mgr.mms_installed():
            ctx.progress(None, "กำลังดาวน์โหลดโมเดลจัดเวลารายคำ MMS (ครั้งแรกเท่านั้น)")
            models_mgr.download("align:mms_fa", lambda p, m: ctx.progress(p, m), ctx.is_canceled)
        device, dinfo = torch_device()
        ctx.progress(None, f"โหลดโมเดลจัดเวลารายคำบน {device.upper()}")
        try:
            model, labels = self._model(device)
        except Exception as e:
            if device == "cuda" and is_oom(e):
                SLOT.release()
                device = "cpu"
                model, labels = self._model(device)
            else:
                raise

        audio, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=True)
        mono = audio.mean(axis=1)
        from scipy.signal import resample_poly

        g = math.gcd(SR, sr)
        wav = resample_poly(mono, SR // g, sr // g).astype(np.float32)
        total = len(wav) / SR

        lines = data.get("lines", [])
        todo = [i for i, ln in enumerate(lines)
                if (only is None or ln["id"] in only) and (overwrite_manual or ln.get("words_src") != "manual")]
        stats = {"aligned": 0, "failed": 0, "skipped_manual": 0, "flagged_words": 0, "words": 0}
        stats["skipped_manual"] = sum(1 for ln in lines if ln.get("words_src") == "manual" and not overwrite_manual)
        t0 = time.time()
        for n, i in enumerate(todo):
            if ctx.is_canceled():
                raise Canceled()
            ctx.progress(n / max(1, len(todo)), f"จัดเวลารายคำ บรรทัด {n + 1}/{len(todo)}")
            ln = lines[i]
            units = split_words(ln["text"])
            romans = [self.romanize(u, labels) for u in units]
            if not any(romans):
                stats["failed"] += 1
                continue
            # window: around the current line time, never deep into neighbouring lines
            lo = max(0.0, ln["start"] - PAD)
            hi = min(total, ln["end"] + PAD)
            if i > 0:
                lo = max(lo, min(ln["start"] - 0.05, lines[i - 1]["end"] - 0.15))
            if i + 1 < len(lines):
                hi = min(hi, max(ln["end"] + 0.05, lines[i + 1]["start"] + 0.15))
            seg = torch.from_numpy(wav[int(lo * SR):int(hi * SR)]).to(device)[None]
            tokens = [labels[ch] for r in romans for ch in r]
            try:
                with torch.inference_mode():
                    emission, _ = model(seg)
                if emission.size(1) < len(tokens) + 1:
                    raise ValueError("audio window shorter than text")
                ali, scores = AF.forced_align(emission, torch.tensor([tokens], dtype=torch.int32, device=device), blank=0)
                spans = AF.merge_tokens(ali[0].cpu(), scores[0].exp().cpu())
            except Exception as e:  # keep the line as it was, just report it
                ctx.log.warning("align line %s failed: %s", ln["id"], e)
                ln.setdefault("flags", [])
                if "align_failed" not in ln["flags"]:
                    ln["flags"].append("align_failed")
                stats["failed"] += 1
                continue
            ratio = (hi - lo) / emission.size(1)
            words = []
            k = 0
            pending_lead = ""
            for u, r in zip(units, romans):
                if not r:  # punctuation / digits the aligner cannot hear: glue onto a neighbour
                    if words:
                        words[-1]["t"] += u
                    else:
                        pending_lead += u
                    continue
                sp = spans[k:k + len(r)]
                k += len(r)
                s = lo + sp[0].start * ratio
                e = lo + sp[-1].end * ratio
                sc = float(np.mean([x.score for x in sp]))
                words.append({"s": round(s, 3), "e": round(max(e, s + 0.05), 3), "t": pending_lead + u, "p": round(sc, 3)})
                pending_lead = ""
            # karaoke wipe: a word ends where the next one starts if the gap is tiny
            for a, b in zip(words, words[1:]):
                if 0 < b["s"] - a["e"] < 0.12:
                    a["e"] = b["s"]
            low = [w for w in words if w["p"] < LOW_SCORE]
            stats["flagged_words"] += len(low)
            stats["words"] += len(words)
            ln["words"] = words
            ln["words_src"] = "aligned"
            ln["flags"] = [f for f in (ln.get("flags") or []) if f not in ("align_failed", "align_low", "needs_timing")]
            if low:
                ln["flags"].append("align_low")
            ln["needs_timing"] = False
            if adjust_lines and words:
                ln["start"], ln["end"] = words[0]["s"], words[-1]["e"]
            stats["aligned"] += 1
        data["word_timing"] = "aligned" if any(ln.get("words_src") == "aligned" for ln in lines) else data.get("word_timing", "none")
        data["word_timing_reliable"] = True if data["word_timing"] in ("aligned", "manual") else data.get("word_timing_reliable", False)
        data["aligner"] = "mms_fa"
        if device == "cpu":
            SLOT.release()
        stats.update(device=device, gpu=dinfo.get("gpu") if device == "cuda" else None, seconds=round(time.time() - t0, 1))
        return stats


def get_provider() -> MMSAligner:
    return MMSAligner()
