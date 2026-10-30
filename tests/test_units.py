"""Fast unit tests for pure logic (no models).   python tests\\test_units.py"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("YS_DATA_DIR", tempfile.mkdtemp(prefix="ys-unit-"))
sys.path.insert(0, str(ROOT / "backend"))

from youngsing import lyrics, render, storage  # noqa: E402
from youngsing.providers import importers  # noqa: E402

fails = 0


def check(name, cond, detail=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  {detail}" if detail else ""))
    fails += 0 if cond else 1


# master-timeline lyrics -> playback timeline after trim
data = lyrics.clean({"lines": [
    {"id": "a", "start": 2.0, "end": 4.0, "text": "intro cut"},
    {"id": "b", "start": 9.0, "end": 11.0, "text": "partly", "words": [{"s": 9.0, "e": 10.0, "t": "part"}, {"s": 10.0, "e": 11.0, "t": "ly"}]},
    {"id": "c", "start": 20.0, "end": 22.5, "text": "kept"},
    {"id": "d", "start": 58.0, "end": 60.0, "text": "outro cut"},
]}, 60)
pb = lyrics.for_playback(data, 10.0, 50.0)
check("trim drops lines outside", [ln["id"] for ln in pb["lines"]] == ["b", "c"] and pb["dropped_lines"] == 2)
check("trim shifts by trim_start exactly", pb["lines"][1]["start"] == 10.0 and pb["lines"][1]["end"] == 12.5)
check("partially trimmed line flagged", "partially_trimmed" in pb["lines"][0]["flags"])
rep = lyrics.trim_report(data, 10.0, 50.0)
check("trim report", rep == {"cut": ["a", "d"], "partial": ["b"]}, str(rep))

# LRC with word timing round trip
lrc = lyrics.to_lrc(data, {"title": "T"})
back = lyrics.parse_lrc(lrc, 60)
check("LRC round trip lines", [ln["text"] for ln in back["lines"]] == [ln["text"] for ln in data["lines"]])
check("LRC word timing kept", back["lines"][1]["words"] and back["lines"][1]["words"][1]["s"] == 10.0)
check("LRC offset tag", lyrics.parse_lrc("[offset:+500]\n[00:10.00]x\n")["lines"][0]["start"] == 9.5)
srt = lyrics.to_srt(data)
check("SRT round trip", [round(ln["start"], 3) for ln in lyrics.parse_srt(srt)["lines"]] == [2.0, 9.0, 20.0, 58.0])

# edited text invalidates mismatching word timing
d2 = lyrics.clean({"lines": [{"start": 1, "end": 2, "text": "changed", "words": [{"s": 1, "e": 2, "t": "orig"}]}]})
check("word timing dropped when text no longer matches", d2["lines"][0]["words"] is None)

# Thai search normalisation + alignment of pasted Thai text (no spaces)
check("norm thai keeps vowels/tones", lyrics.norm("รักเธอ  ที่สุด") == "รักเธอที่สุด")
ai = {"lines": [
    {"start": 5.0, "end": 7.0, "text": "รักเธอที่สุดในโลก", "words": None},
    {"start": 9.0, "end": 11.0, "text": "ไม่มีวันเปลี่ยนใจ", "words": None},
]}
al = lyrics.align_text("รักเธอที่สุด ในโลก\nไม่มีวันเปลี่ยนใจเลย\nบรรทัดที่ไม่ได้ร้อง", ai, 30, "th")
check("align keeps pasted text verbatim", [ln["text"] for ln in al["lines"]] == ["รักเธอที่สุด ในโลก", "ไม่มีวันเปลี่ยนใจเลย", "บรรทัดที่ไม่ได้ร้อง"])
check("align thai timing", abs(al["lines"][0]["start"] - 4.9) < 0.3 and abs(al["lines"][1]["start"] - 8.9) < 0.3,
      f"{al['lines'][0]['start']}, {al['lines'][1]['start']}")
check("unmatched line flagged needs_timing", al["lines"][2]["needs_timing"])

# edit params sanitising
p = render.clean_params({"trim_start": -5, "trim_end": 999, "vocal_gain_db": 99, "eq": {"low": -50}}, 100)
check("edit params clamped", p["trim_start"] == 0 and p["trim_end"] is None and p["vocal_gain_db"] == 12 and p["eq"]["low"] == -12)
check("variant key name", render.variant_key(3, -2, 0.9) == "r3_km2_t0.90")

# ASS generation: Thai text escaping, two lines, countdown for long gap
ass = render.build_ass({"title": "ทดสอบ {x}", "artist": ""}, {"word_timing": "none", "lines": [
    {"start": 10, "end": 12, "text": "สวัสดี {ครับ}", "words": None}, {"start": 30, "end": 32, "text": "บรรทัดสอง", "words": None}]},
    {}, 1280, 720, 40)
check("ASS: braces escaped, next line + countdown", "{ครับ}" not in ass and "Next" in ass and "●" in ass and "ดนตรี" in ass)

# word segmentation for alignment: units must rebuild the exact text
from youngsing.providers.alignment import split_words  # noqa: E402

for txt in ("คืนนี้เรามาร้องเพลงด้วยกัน", "รักเธอ  ที่สุด ในโลก", "Hello, my friend!  we sing", "ไม่ไป OK ไหม"):
    u = split_words(txt)
    check(f"split_words rebuilds text: {txt!r}", "".join(u) == txt and len(u) >= 2, str(u))
from youngsing.providers.transcription import can_break  # noqa: E402

check("no line break after Thai leading vowel / before tone mark",
      not can_break("แ", "สง") and not can_break("ก", "่") and can_break("ไฟ", "ใน") and can_break("hello", " world"))
w = lyrics.clean({"lines": [{"start": 1, "end": 2, "text": "ab cd", "words_src": "aligned",
                             "words": [{"s": 1, "e": 1.5, "t": "ab", "p": 0.9}, {"s": 1.5, "e": 2, "t": " cd", "p": 0.2}]}]})
check("clean keeps word score + source", w["lines"][0]["words"][1]["p"] == 0.2 and w["lines"][0]["words_src"] == "aligned")

# path safety
base = storage.kind_dir("exports")
for bad in ("../x", "..", "a/b", "C:\\x", ""):
    try:
        storage.safe_child(base, bad)
        check(f"safe_child rejects {bad!r}", False)
    except storage.PathError:
        check(f"safe_child rejects {bad!r}", True)

# SSRF guard
for host in ("127.0.0.1", "localhost", "10.0.0.5", "192.168.1.1", "169.254.169.254", "::1"):
    try:
        importers._check_host(host, 80)
        check(f"SSRF blocks {host}", False)
    except importers.ImportRefused:
        check(f"SSRF blocks {host}", True)
check("YouTube host detection", importers.is_youtube("https://youtu.be/abc") and not importers.is_youtube("https://evil.com/youtube.com"))

print(f"\n{'ALL PASSED' if not fails else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
