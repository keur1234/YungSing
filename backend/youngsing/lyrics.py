"""Lyrics model, LRC/SRT conversion, timeline mapping and text alignment.

Canonical rule: lyric timestamps are ALWAYS stored on the *master* timeline (the decoded
original audio, before trim). Playback assets are trimmed, so playback lyrics are derived by
subtracting trim_start at read time. Tempo changes are handled by the player converting
audio-clock time to song position (song_pos = audio_elapsed * tempo), so stored times never
change when the tempo does. This prevents drift from repeated edits.
"""
from __future__ import annotations

import difflib
import re
import unicodedata
from typing import Any

FLAG_TEXT = {
    "low_logprob": "โมเดลไม่ค่อยแน่ใจคำในบรรทัดนี้ (avg_logprob ต่ำ)",
    "no_speech": "โมเดลประเมินว่าช่วงนี้อาจไม่มีเสียงร้อง (no_speech_prob สูง)",
    "quiet_vocal": "เสียงร้องในช่วงเวลานี้เบามาก อาจเป็นคำที่ AI สร้างขึ้นเอง",
    "repetition": "ข้อความซ้ำผิดปกติ (compression ratio สูง)",
    "long_line": "บรรทัดยาวผิดปกติ ควรแยกบรรทัด",
    "trimmed": "บรรทัดนี้อยู่นอกช่วงที่ตัดไว้ จะไม่แสดงตอนร้อง",
    "partially_trimmed": "บรรทัดนี้ถูกตัดบางส่วน",
    "needs_timing": "ยังไม่มีเวลาที่เชื่อถือได้ ต้องจัดเวลาเอง",
    "align_low": "จัดเวลารายคำได้ แต่บางคำโมเดลได้ยินไม่ชัด ควรฟังตรวจ",
    "align_failed": "จัดเวลารายคำไม่สำเร็จ (ข้อความอาจไม่ตรงกับเสียง หรือเวลาบรรทัดคลาดมาก)",
}


def empty(language: str = "") -> dict:
    return {"version": 1, "timeline": "master", "language": language, "source": "manual", "ai_generated": False,
            "word_timing": "none", "lines": []}


def _r(x: float | None) -> float | None:
    return None if x is None else round(float(x), 3)


def clean(data: dict, duration: float | None = None) -> dict:
    """Validate & normalise user-edited lyrics. Keeps text exactly as typed (only strips ends)."""
    out = {**empty(), **{k: v for k, v in data.items() if k != "lines"}}
    out["timeline"] = "master"
    lines = []
    for i, ln in enumerate(data.get("lines") or []):
        text = str(ln.get("text", "")).strip()
        if not text:
            continue
        start = float(ln.get("start") or 0)
        end = float(ln.get("end") or start + 2)
        if duration:
            start = min(max(0.0, start), duration)
            end = min(max(start + 0.05, end), duration + 0.05)
        if end <= start:
            end = start + 0.5
        words = ln.get("words")
        if words:
            words = [{"s": _r(w["s"]), "e": _r(w["e"]), "t": str(w["t"]),
                      **({"p": float(w["p"])} if isinstance(w.get("p"), (int, float)) else {})} for w in words
                     if w.get("t") is not None and w.get("s") is not None and w.get("e") is not None]
            # word timing is only valid if it still matches the line text
            if "".join(w["t"] for w in words).replace(" ", "") != text.replace(" ", ""):
                words = None
        lines.append({"id": str(ln.get("id") or f"l{i + 1}"), "start": _r(start), "end": _r(end), "text": text,
                      "words": words or None, "flags": [f for f in (ln.get("flags") or []) if isinstance(f, str)],
                      "needs_timing": bool(ln.get("needs_timing", False)),
                      **({"words_src": ln["words_src"]} if words and ln.get("words_src") in ("ai", "aligned", "manual") else {}),
                      **({"diag": ln["diag"]} if isinstance(ln.get("diag"), dict) else {})})
    lines.sort(key=lambda x: x["start"])
    seen = set()
    for i, ln in enumerate(lines):
        if ln["id"] in seen:
            ln["id"] = f"l{i + 1}x"
        seen.add(ln["id"])
    out["lines"] = lines
    if out.get("word_timing") != "none" and not any(ln["words"] for ln in lines):
        out["word_timing"] = "none"
    return out


def shift(data: dict, seconds: float) -> dict:
    d = {**data, "lines": []}
    for ln in data["lines"]:
        n = {**ln, "start": _r(max(0, ln["start"] + seconds)), "end": _r(max(0.05, ln["end"] + seconds))}
        if ln.get("words"):
            n["words"] = [{**w, "s": _r(max(0, w["s"] + seconds)), "e": _r(max(0, w["e"] + seconds))}
                          for w in ln["words"]]
        d["lines"].append(n)
    return d


def for_playback(data: dict, trim_start: float, trim_end: float | None) -> dict:
    """Map master-timeline lyrics onto the trimmed playback timeline."""
    out = {**data, "timeline": "playback", "lines": [], "trim_start": trim_start, "trim_end": trim_end,
           "dropped_lines": 0}
    for ln in data.get("lines", []):
        if ln["end"] <= trim_start or (trim_end is not None and ln["start"] >= trim_end):
            out["dropped_lines"] += 1
            continue
        n = dict(ln)
        n["start"] = _r(max(0.0, ln["start"] - trim_start))
        n["end"] = _r(ln["end"] - trim_start if trim_end is None else min(ln["end"], trim_end) - trim_start)
        if ln.get("words"):
            n["words"] = [{**w, "s": _r(w["s"] - trim_start), "e": _r(w["e"] - trim_start)} for w in ln["words"]
                          if w["e"] > trim_start and (trim_end is None or w["s"] < trim_end)]
        if ln["start"] < trim_start or (trim_end is not None and ln["end"] > trim_end):
            n["flags"] = list(set((n.get("flags") or []) + ["partially_trimmed"]))
        out["lines"].append(n)
    return out


def trim_report(data: dict, trim_start: float, trim_end: float | None) -> dict:
    cut, partial = [], []
    for ln in data.get("lines", []):
        if ln["end"] <= trim_start or (trim_end is not None and ln["start"] >= trim_end):
            cut.append(ln["id"])
        elif ln["start"] < trim_start or (trim_end is not None and ln["end"] > trim_end):
            partial.append(ln["id"])
    return {"cut": cut, "partial": partial}


# ---------------------------------------------------------------- LRC / SRT

def _ts_lrc(t: float) -> str:
    t = max(0.0, t)
    m = int(t // 60)
    return f"{m:02d}:{t - m * 60:05.2f}"


def to_lrc(data: dict, meta: dict | None = None, words: bool = True) -> str:
    meta = meta or {}
    out = []
    if meta.get("title"):
        out.append(f"[ti:{meta['title']}]")
    if meta.get("artist"):
        out.append(f"[ar:{meta['artist']}]")
    out.append("[re:Young Sing]")
    if data.get("ai_generated"):
        out.append("[#:AI-generated lyrics - review before use]")
    for ln in data["lines"]:
        if words and ln.get("words"):
            body = "".join(f"<{_ts_lrc(w['s'])}>{w['t']}" for w in ln["words"]) + f"<{_ts_lrc(ln['end'])}>"
        else:
            body = ln["text"]
        out.append(f"[{_ts_lrc(ln['start'])}]{body}")
        # explicit blank line marks the end of the line so players do not hold it forever
        out.append(f"[{_ts_lrc(ln['end'])}]")
    return "\n".join(out) + "\n"


_LRC_TAG = re.compile(r"\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]")
_LRC_WORD = re.compile(r"<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>")


def _lrc_sec(m: str, s: str) -> float:
    return int(m) * 60 + float(s.replace(":", "."))


def parse_lrc(text: str, duration: float | None = None) -> dict:
    offset = 0.0
    entries: list[tuple[float, str]] = []
    for raw in text.splitlines():
        line = raw.strip()
        mo = re.match(r"\[offset:\s*([+-]?\d+)\]", line, re.I)
        if mo:
            offset = int(mo.group(1)) / 1000.0
            continue
        tags = _LRC_TAG.findall(line)
        if not tags:
            continue
        body = _LRC_TAG.sub("", line).strip()
        for m, s in tags:
            entries.append((_lrc_sec(m, s), body))
    entries.sort(key=lambda e: e[0])
    lines = []
    for i, (t, body) in enumerate(entries):
        if not _LRC_WORD.sub("", body).strip():
            continue
        nxt = next((e[0] for e in entries[i + 1:] if e[0] > t), None)
        end = nxt if nxt is not None else (duration or t + 4)
        words = None
        parts = _LRC_WORD.split(body)
        if len(parts) > 1:
            # parts: [pre, m, s, text, m, s, text, ...]
            ws = []
            stamps = [(_lrc_sec(parts[k], parts[k + 1]), parts[k + 2]) for k in range(1, len(parts) - 2, 3)]
            for j, (ws_t, wt) in enumerate(stamps):
                if not wt:
                    continue
                we = stamps[j + 1][0] if j + 1 < len(stamps) else end
                ws.append({"s": ws_t, "e": we, "t": wt})
            words = ws or None
            if stamps and not stamps[-1][1]:
                end = stamps[-1][0]
        clean_text = _LRC_WORD.sub("", body).strip()
        lines.append({"id": f"l{len(lines) + 1}", "start": t - offset, "end": end - offset, "text": clean_text,
                      "words": words})
    d = empty()
    d.update(source="lrc", word_timing="manual" if any(ln["words"] for ln in lines) else "none")
    d["lines"] = lines
    return clean(d, duration)


def _ts_srt(t: float) -> str:
    ms = int(round(max(0.0, t) * 1000))
    h, ms = divmod(ms, 3600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def to_srt(data: dict) -> str:
    out = []
    for i, ln in enumerate(data["lines"], 1):
        out.append(f"{i}\n{_ts_srt(ln['start'])} --> {_ts_srt(ln['end'])}\n{ln['text']}\n")
    return "\n".join(out)


_SRT_T = re.compile(r"(\d+):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{1,3})")


def parse_srt(text: str, duration: float | None = None) -> dict:
    lines = []
    blocks = re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip())
    for b in blocks:
        rows = b.strip().split("\n")
        for k, r in enumerate(rows):
            m = _SRT_T.search(r)
            if m:
                g = [int(x) for x in m.groups()]
                ms1 = int(m.group(4).ljust(3, "0"))
                ms2 = int(m.group(8).ljust(3, "0"))
                st = g[0] * 3600 + g[1] * 60 + g[2] + ms1 / 1000
                en = g[4] * 3600 + g[5] * 60 + g[6] + ms2 / 1000
                txt = " ".join(x.strip() for x in rows[k + 1:] if x.strip())
                txt = re.sub(r"<[^>]+>", "", txt)
                if txt:
                    lines.append({"id": f"l{len(lines) + 1}", "start": st, "end": en, "text": txt})
                break
    d = empty()
    d["source"] = "srt"
    d["lines"] = lines
    return clean(d, duration)


# ---------------------------------------------------------------- search normalisation

def norm(s: str) -> str:
    s = unicodedata.normalize("NFC", s or "").casefold()
    return "".join(ch for ch in s if ch.isalnum() or unicodedata.category(ch).startswith("M"))


# ---------------------------------------------------------------- alignment of pasted text

def align_text(text: str, ai: dict | None, duration: float, language: str = "") -> dict:
    """Give timings to user-supplied lyric text WITHOUT changing the text.

    Uses character-level matching against the AI transcription (works for Thai, which has no
    spaces). Lines that cannot be matched reliably are flagged needs_timing and interpolated so
    the user can fix them with tap-timing.
    """
    raw_lines = [ln.strip() for ln in text.replace("\r\n", "\n").split("\n") if ln.strip()]
    d = empty(language)
    d["source"] = "paste"
    if not raw_lines:
        return d
    # timed character stream from the AI transcript
    ai_chars: list[str] = []
    ai_times: list[float] = []
    for ln in (ai or {}).get("lines", []):
        units = ln.get("words") or [{"s": ln["start"], "e": ln["end"], "t": ln["text"]}]
        for w in units:
            cs = [c for c in norm(w["t"])]
            if not cs:
                continue
            step = (w["e"] - w["s"]) / len(cs)
            for k, c in enumerate(cs):
                ai_chars.append(c)
                ai_times.append(w["s"] + step * (k + 0.5))
    p_chars: list[str] = []
    p_line: list[int] = []
    for i, ln in enumerate(raw_lines):
        for c in norm(ln):
            p_chars.append(c)
            p_line.append(i)
    char_time: dict[int, float] = {}
    if ai_chars and p_chars:
        sm = difflib.SequenceMatcher(None, p_chars, ai_chars, autojunk=False)
        for blk in sm.get_matching_blocks():
            if blk.size < 2:
                continue
            for k in range(blk.size):
                char_time[blk.a + k] = ai_times[blk.b + k]
    out = []
    pos = 0
    for i, ln in enumerate(raw_lines):
        n = len(norm(ln))
        idx = list(range(pos, pos + n))
        pos += n
        matched = [char_time[j] for j in idx if j in char_time]
        good = n > 0 and len(matched) / n >= 0.4
        entry: dict[str, Any] = {"id": f"l{i + 1}", "text": ln, "words": None, "flags": []}
        if good:
            entry["start"], entry["end"] = min(matched) - 0.15, max(matched) + 0.25
        else:
            entry["start"] = entry["end"] = None
            entry["needs_timing"] = True
            entry["flags"].append("needs_timing")
        out.append(entry)
    # interpolate missing timings between known neighbours
    known = [(k, e) for k, e in enumerate(out) if e["start"] is not None]
    for k, e in enumerate(out):
        if e["start"] is not None:
            continue
        prev = next(((j, x) for j, x in reversed(known) if j < k), None)
        nxt = next(((j, x) for j, x in known if j > k), None)
        lo = prev[1]["end"] if prev else 0.0
        hi = nxt[1]["start"] if nxt else duration
        j0 = prev[0] if prev else -1
        j1 = nxt[0] if nxt else len(out)
        span = (hi - lo) / (j1 - j0)
        e["start"] = lo + span * (k - j0 - 1) + 0.05
        e["end"] = e["start"] + max(0.5, span - 0.1)
    d["lines"] = out
    d["word_timing"] = "none"
    return clean(d, duration)
