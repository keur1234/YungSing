"""Non-destructive audio rendering: edit params -> new playback files; key/tempo variants;
audio and lyric-video exports. Sources (originals, separated stems) are never modified."""
from __future__ import annotations

import json
import math
import re
import shutil
import time
from pathlib import Path

import soundfile as sf

from . import db, lyrics, storage
from .media import SR, MediaError, has_filter, run
from .providers.base import JobContext

FONTS_DIR = Path(__file__).parent / "assets" / "fonts"
BRAND_BG = Path(__file__).parent / "assets" / "brand" / "stage-bg.jpg"
BRAND_AMBER = "#FDB529"

DEFAULT_PARAMS = {
    "trim_start": 0.0, "trim_end": None,
    "vocal_gain_db": 0.0, "inst_gain_db": 0.0,
    "fade_in": 0.0, "fade_out": 0.0,
    "eq": {"low": 0.0, "mid": 0.0, "high": 0.0},
    "normalize": True, "target_lufs": -14.0, "limiter": True,
}


def _clamp(v, lo, hi, default):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return default
    if math.isnan(v):
        return default
    return max(lo, min(hi, v))


def clean_params(p: dict | None, duration: float) -> dict:
    p = {**DEFAULT_PARAMS, **(p or {})}
    eq = {**DEFAULT_PARAMS["eq"], **(p.get("eq") or {})}
    ts = _clamp(p["trim_start"], 0, max(0, duration - 1), 0.0)
    te = p.get("trim_end")
    te = None if te in (None, "") else _clamp(te, ts + 1, duration, duration)
    if te is not None and te >= duration - 0.001:
        te = None
    length = (te or duration) - ts
    return {
        "trim_start": round(ts, 3), "trim_end": None if te is None else round(te, 3),
        "vocal_gain_db": _clamp(p["vocal_gain_db"], -60, 12, 0.0),
        "inst_gain_db": _clamp(p["inst_gain_db"], -60, 12, 0.0),
        "fade_in": _clamp(p["fade_in"], 0, min(30, length / 2), 0.0),
        "fade_out": _clamp(p["fade_out"], 0, min(30, length / 2), 0.0),
        "eq": {k: _clamp(eq[k], -12, 12, 0.0) for k in ("low", "mid", "high")},
        "normalize": bool(p.get("normalize", True)),
        "target_lufs": _clamp(p.get("target_lufs", -14), -24, -8, -14.0),
        "limiter": bool(p.get("limiter", True)),
    }


def stems_dir(song_id: str) -> Path:
    return storage.song_dir("stems", song_id)


def work_dir(song_id: str) -> Path:
    return storage.song_dir("work", song_id)


def _chain(p: dict, gain_db: float, length: float) -> str:
    s0 = int(round(p["trim_start"] * SR))
    parts = [f"atrim=start_sample={s0}" + (f":end_sample={int(round(p['trim_end'] * SR))}" if p["trim_end"] else ""),
             "asetpts=PTS-STARTPTS"]
    if gain_db:
        parts.append(f"volume={gain_db:.2f}dB")
    eq = p["eq"]
    if eq["low"]:
        parts.append(f"bass=g={eq['low']:.2f}:f=120")
    if eq["mid"]:
        parts.append(f"equalizer=f=1500:t=q:w=1:g={eq['mid']:.2f}")
    if eq["high"]:
        parts.append(f"treble=g={eq['high']:.2f}:f=6000")
    if p["fade_in"] > 0:
        parts.append(f"afade=t=in:st=0:d={p['fade_in']:.3f}")
    if p["fade_out"] > 0:
        parts.append(f"afade=t=out:st={max(0, length - p['fade_out']):.3f}:d={p['fade_out']:.3f}")
    return ",".join(parts)


def render_playback(song: dict, params: dict, ctx: JobContext) -> dict:
    """Render edited stems into a new playback revision (FLAC, lossless => no encoder offset)."""
    sid = song["id"]
    sd = stems_dir(sid)
    voc, ins = sd / "vocals.wav", sd / "instrumental.wav"
    if not voc.exists() or not ins.exists():
        raise MediaError("ยังไม่มีไฟล์เสียงที่แยกแล้ว ต้องแยกเสียงก่อน")
    n = sf.info(str(ins)).frames
    duration = n / SR
    p = clean_params(params, duration)
    length = (p["trim_end"] or duration) - p["trim_start"]
    storage.ensure_space(int(length * SR * 2 * 4 * 3))
    rev = int(song["playback_rev"]) + 1
    out = storage.song_dir("previews", sid) / f"r{rev}"
    tmpd = out.with_name(f".tmp-r{rev}")
    storage.remove_tree(tmpd)
    tmpd.mkdir(parents=True)
    # pass 1: processed float stems (pre-normalisation)
    pre = {}
    for i, (key, src, g) in enumerate((("vocals", voc, p["vocal_gain_db"]), ("instrumental", ins, p["inst_gain_db"]))):
        dst = tmpd / f"pre_{key}.wav"
        run(["-i", str(src), "-af", _chain(p, g, length), "-c:a", "pcm_f32le", str(dst)], duration=length,
            progress=lambda v, _m, i=i: ctx.progress(v * 0.35 + i * 0.35, "ประมวลผลเสียง (trim/gain/EQ/fade)"),
            cancel=ctx.is_canceled, label="render")
        pre[key] = dst
    norm_db = 0.0
    measured = None
    if p["normalize"]:
        ctx.progress(0.72, "วัดความดัง (EBU R128)")
        measured = storage_measure(pre)
        if measured["i"] > -70:
            norm_db = max(-20.0, min(20.0, p["target_lufs"] - measured["i"]))
    for key in ("vocals", "instrumental"):
        af = []
        if norm_db:
            af.append(f"volume={norm_db:.2f}dB")
        if p["limiter"]:
            af.append("alimiter=limit=0.891:attack=5:release=50:level=false:latency=1")
        args = ["-i", str(pre[key])]
        if af:
            args += ["-af", ",".join(af)]
        args += ["-c:a", "flac", "-sample_fmt", "s16", "-ar", str(SR), str(tmpd / f"{key}.flac")]
        run(args, cancel=ctx.is_canceled, label="encode")
        ctx.progress(0.8 if key == "vocals" else 0.88, "เข้ารหัสไฟล์สำหรับเล่น")
    # equal length guarantee
    lens = {k: sf.info(str(tmpd / f"{k}.flac")).frames for k in ("vocals", "instrumental")}
    if abs(lens["vocals"] - lens["instrumental"]) > 1:
        raise MediaError(f"stem length mismatch {lens}")
    # 30 s preview of the mix for song pages
    pstart = max(0.0, min(length * 0.35, length - 30))
    run(["-ss", f"{pstart:.2f}", "-t", "30", "-i", str(tmpd / "vocals.flac"), "-ss", f"{pstart:.2f}", "-t", "30",
         "-i", str(tmpd / "instrumental.flac"), "-filter_complex",
         "[0:a]volume=0.9[a];[1:a][a]amix=inputs=2:normalize=0,afade=t=in:d=1,afade=t=out:st=28:d=2[m]",
         "-map", "[m]", "-c:a", "libmp3lame", "-b:a", "128k", str(tmpd / "preview.mp3")], label="preview")
    from .media import peaks

    (tmpd / "peaks.json").write_text(json.dumps(peaks(tmpd / "instrumental.flac", 1200)), "utf-8")
    for k in pre.values():
        k.unlink(missing_ok=True)
    storage.remove_tree(out)
    tmpd.rename(out)
    info = {"rev": rev, "params": p, "length": round(lens["instrumental"] / SR, 3), "normalize_gain_db": round(norm_db, 2),
            "measured_lufs": measured["i"] if measured else None}
    (out / "render.json").write_text(json.dumps(info, ensure_ascii=False), "utf-8")
    db.execute("UPDATE songs SET playback_rev=?, trim_start=?, trim_end=?, updated_at=? WHERE id=?", rev,
               p["trim_start"], p["trim_end"], db.now(), sid)
    # keep only the newest two revisions (a player may still be streaming the previous one)
    for old in storage.song_dir("previews", sid).glob("r*"):
        m = re.fullmatch(r"r(\d+)", old.name)
        if m and int(m.group(1)) < rev - 1:
            storage.remove_tree(old)
    return info


def storage_measure(pre: dict[str, Path]) -> dict:
    from .media import measure_loudness

    return measure_loudness([(pre["vocals"], 1.0), (pre["instrumental"], 1.0)])


def playback_dir(song: dict) -> Path | None:
    if not song["playback_rev"]:
        return None
    d = storage.song_dir("previews", song["id"], create=False) / f"r{song['playback_rev']}"
    return d if d.exists() else None


def variant_key(rev: int, key: int, tempo: float) -> str:
    return f"r{rev}_k{key:+d}_t{tempo:.2f}".replace("+", "p").replace("-", "m")


def render_variant(song: dict, key: int, tempo: float, ctx: JobContext) -> dict:
    key = int(max(-6, min(6, key)))
    tempo = round(max(0.75, min(1.25, float(tempo))), 2)
    src = playback_dir(song)
    if not src:
        raise MediaError("เพลงนี้ยังไม่มีไฟล์สำหรับเล่น")
    name = variant_key(song["playback_rev"], key, tempo)
    out = storage.song_dir("renders", song["id"]) / name
    if (out / "done.json").exists():
        return json.loads((out / "done.json").read_text("utf-8"))
    tmpd = out.with_name(".tmp-" + name)
    storage.remove_tree(tmpd)
    tmpd.mkdir(parents=True)
    n = sf.info(str(src / "instrumental.flac")).frames
    target = int(round(n / tempo))
    ratio = 2 ** (key / 12)
    engine = "rubberband" if has_filter("rubberband") else "atempo"
    for i, stem in enumerate(("instrumental", "vocals")):
        if engine == "rubberband":
            f = f"rubberband=tempo={tempo}:pitch={ratio:.6f}:pitchq=quality:transients=mixed"
            if stem == "vocals":
                f += ":formant=preserved"
        else:  # fallback: pitch via resample + tempo correction (formants shift)
            f = f"asetrate={SR * ratio:.3f},aresample={SR},atempo={tempo / ratio:.6f}"
        f += f",apad=whole_len={target},atrim=end_sample={target}"
        run(["-i", str(src / f"{stem}.flac"), "-af", f, "-c:a", "flac", "-sample_fmt", "s16", "-ar", str(SR),
             str(tmpd / f"{stem}.flac")], duration=n / SR / tempo,
            progress=lambda v, _m, i=i: ctx.progress((i + v) / 2, f"เปลี่ยนคีย์ {key:+d} / ความเร็ว {tempo:.2f}x"),
            cancel=ctx.is_canceled, label="variant")
    info = {"name": name, "key": key, "tempo": tempo, "engine": engine, "rev": song["playback_rev"], "frames": target}
    (tmpd / "done.json").write_text(json.dumps(info), "utf-8")
    storage.remove_tree(out)
    tmpd.rename(out)
    return info


# ------------------------------------------------------------------ exports

def _slug(s: str) -> str:
    s = re.sub(r"[^\w฀-๿\- ]", "", s).strip().replace(" ", "_")
    return s[:60] or "song"


def export_audio(song: dict, fmt: str, guide_db: float | None, ctx: JobContext) -> dict:
    src = playback_dir(song)
    if not src:
        raise MediaError("ยังไม่มีไฟล์สำหรับเล่น ต้อง render ก่อน")
    fmt = "mp3" if fmt == "mp3" else "wav"
    ed = storage.song_dir("exports", song["id"])
    stamp = time.strftime("%Y%m%d-%H%M%S")  # local time: matches the clock the user sees
    name = f"{_slug(song['title'])}-instrumental{'-guide' if guide_db is not None else ''}-{stamp}.{fmt}"
    dst = ed / name
    args = ["-i", str(src / "instrumental.flac")]
    if guide_db is not None:
        args += ["-i", str(src / "vocals.flac"), "-filter_complex",
                 f"[1:a]volume={float(guide_db):.1f}dB[g];[0:a][g]amix=inputs=2:normalize=0[m]", "-map", "[m]"]
    args += (["-c:a", "libmp3lame", "-b:a", "320k"] if fmt == "mp3" else ["-c:a", "pcm_s16le"])
    tmp = storage.tmp_path(dst)
    length = sf.info(str(src / "instrumental.flac")).duration
    run(args + ["-f", "mp3" if fmt == "mp3" else "wav", str(tmp)], duration=length,
        progress=lambda v, m: ctx.progress(v, "Export เสียง"), cancel=ctx.is_canceled, label="export")
    storage.commit_tmp(tmp, dst)
    return {"file": name, "bytes": dst.stat().st_size}


def _ass_color(hexrgb: str, alpha: int = 0) -> str:
    h = hexrgb.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def _ass_time(t: float) -> str:
    t = max(0.0, t)
    cs = int(round(t * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _esc(s: str) -> str:
    return s.replace("\\", "＼").replace("{", "(").replace("}", ")").replace("\n", " ")


def note_roll_events(notes: list[dict], w: int, h: int, band: tuple[float, float], scale: float) -> list[str]:
    """Scrolling melody (as in the app) drawn with ASS vector shapes: each note slides from the
    right edge to the playhead at 22 % width, lights up while it is sung, then fades past it."""
    if not notes:
        return []
    future, past = 6.0, 2.0
    x0 = w * 0.22
    pxs = (w - x0) / future
    top, bot = h * band[0], h * band[1]
    lo = min(n["midi"] for n in notes) - 2
    hi = max(n["midi"] for n in notes) + 2
    bh = max(int(14 * scale), min(int(26 * scale), int((bot - top) / max(1, hi - lo) * 1.1)))
    amber, lit, done = _ass_color("#FDB529"), _ass_color("#FFE7A0"), _ass_color("#B8B8B8")
    ev = [f"Dialogue: 0,{_ass_time(0)},{_ass_time(notes[-1]['e'] + past)},Band,,0,0,0,,"
          f"{{\\an7\\pos(0,0)\\1c{_ass_color('#FFFFFF')}\\1a&HA0&\\p1}}"
          f"m {int(x0)} {int(top - 8)} l {int(x0) + max(2, int(3 * scale))} {int(top - 8)} "
          f"{int(x0) + max(2, int(3 * scale))} {int(bot + 8)} {int(x0)} {int(bot + 8)}{{\\p0}}"]
    for n in notes:
        s_, e_ = float(n["s"]), float(n["e"])
        start, end = max(0.0, s_ - future), e_ + past
        xs = x0 + (s_ - start) * pxs  # left edge at the event's first frame
        xe = x0 + (s_ - end) * pxs
        y = int(bot - (n["midi"] - lo) / (hi - lo) * (bot - top) - bh / 2)
        wd = max(4, int((e_ - s_) * pxs) - 2)
        r = min(bh // 2, wd // 2)
        shape = (f"m {r} 0 l {wd - r} 0 b {wd} 0 {wd} {bh} {wd - r} {bh} l {r} {bh} b 0 {bh} 0 0 {r} 0")
        t_on = int((s_ - start) * 1000)
        t_off = int((e_ - start) * 1000)
        dur = int((end - start) * 1000)
        ev.append(f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Band,,0,0,0,,"
                  f"{{\\an7\\move({xs:.0f},{y},{xe:.0f},{y},0,{dur})\\1c{amber}\\1a&H50&\\bord0\\shad0\\blur1"
                  f"\\t({t_on},{t_on + 60},\\1c{lit}\\1a&H00&)\\t({t_off},{t_off + 200},\\1c{done}\\1a&HA8&)\\p1}}"
                  f"{shape}{{\\p0}}")
    return ev


def build_ass(song: dict, lyr: dict, opts: dict, w: int, h: int, total: float, notes: list[dict] | None = None) -> str:
    scale = h / 1080
    size = int(float(opts.get("font_size", 72)) * scale)
    pos = opts.get("position", "bottom")
    y1 = {"top": int(h * 0.22), "center": int(h * 0.48), "bottom": int(h * 0.74)}.get(pos, int(h * 0.74))
    y2 = y1 + int(size * 1.45)
    cx = w // 2
    hl = _ass_color(opts.get("highlight", BRAND_AMBER))
    white = _ass_color("#FFFFFF")
    # Kanit Medium + synthetic bold: thick, crisp Thai strokes that survive video compression
    font = opts.get("font", "Kanit Medium")
    mode = opts.get("highlight_mode", "auto")
    has_words = lyr.get("word_timing") not in (None, "none") and any(ln.get("words") for ln in lyr["lines"])
    reliable = lyr.get("word_timing") in ("manual", "aligned") or lyr.get("word_timing_reliable")
    use_words = has_words and (mode == "word" or (mode == "auto" and reliable))
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {w}
PlayResY: {h}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cur,{font},{size},{hl},{white},&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,{max(3, round(6 * scale))},{max(2, round(3 * scale))},5,40,40,40,1
Style: Next,{font},{int(size * 0.8)},&H00E8E8E8,&H00E8E8E8,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,{max(3, round(5 * scale))},{max(1, round(2 * scale))},5,40,40,40,1
Style: Title,{font},{int(size * 1.2)},{white},{white},&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,{max(3, round(6 * scale))},{max(2, round(3 * scale))},5,40,40,40,1
Style: Info,{font},{int(size * 0.62)},{hl},{hl},&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,{max(3, round(4 * scale))},{max(1, round(2 * scale))},5,40,40,40,1
Style: Band,{font},10,&H00000000,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    ev = []
    lines = lyr["lines"]
    if lines and opts.get("band", True):
        # soft dark band behind the two lyric lines: readable on bright video / stage lights
        top = y1 - int(size * 1.0)
        bot = y2 + int(size * 0.85)
        ev.append(f"Dialogue: 0,{_ass_time(max(0.0, lines[0]['start'] - 2.5))},{_ass_time(lines[-1]['end'] + 1)},Band,,0,0,0,,"
                  f"{{\\an7\\pos(0,0)\\1a&H78&\\blur{max(8, int(24 * scale))}\\p1}}m 0 {top} l {w} {top} {w} {bot} 0 {bot}{{\\p0}}")
    if notes and opts.get("notes", True):
        # notes get their own strip, away from the lyric lines
        ev += note_roll_events(notes, w, h, (0.6, 0.86) if pos == "top" else (0.06, 0.33), scale)
    first = lines[0]["start"] if lines else total
    if first > 3:
        ev.append(f"Dialogue: 1,{_ass_time(0.3)},{_ass_time(min(6, first - 1.5))},Title,,0,0,0,,"
                  f"{{\\an5\\pos({cx},{int(h * 0.42)})\\fad(400,400)}}{_esc(song['title'])}")
        if song.get("artist"):
            ev.append(f"Dialogue: 1,{_ass_time(0.3)},{_ass_time(min(6, first - 1.5))},Info,,0,0,0,,"
                      f"{{\\an5\\pos({cx},{int(h * 0.42 + size * 1.4)})\\fad(400,400)}}{_esc(song['artist'])}")
    prev_end = 0.0
    for i, ln in enumerate(lines):
        st, en = ln["start"], ln["end"]
        gap = st - prev_end
        lead = min(1.5, max(0.2, gap - 0.1)) if i else min(2.0, st)
        show = max(0.0, st - lead)
        hide = en if i + 1 >= len(lines) else min(max(en, st + 0.3), lines[i + 1]["start"] - 0.05)
        hide = max(hide, en)
        # interlude / intro: countdown dots during the last 3 s of a long gap
        if gap > 6:
            ev.append(f"Dialogue: 0,{_ass_time(prev_end + 0.6)},{_ass_time(st - 3.2)},Info,,0,0,0,,"
                      f"{{\\an5\\pos({cx},{y1})\\fad(300,300)}}♪  ดนตรี  ♪")
            for k, dots in enumerate(("●  ●  ●", "●  ●", "●")):
                ev.append(f"Dialogue: 0,{_ass_time(st - 3 + k)},{_ass_time(st - 2 + k)},Info,,0,0,0,,"
                          f"{{\\an5\\pos({cx},{y1 - int(size * 1.2)})}}{dots}")
        lead_cs = int(round((st - show) * 100))
        if use_words and ln.get("words"):
            body = ""
            cur = st
            for wd in ln["words"]:
                if wd["s"] > cur + 0.01:
                    body += f"{{\\k{int(round((wd['s'] - cur) * 100))}}}"
                body += f"{{\\kf{max(1, int(round((wd['e'] - wd['s']) * 100)))}}}{_esc(wd['t'])}"
                cur = wd["e"]
        else:
            # line-level: the whole line lights up when it starts (no fake per-word timing)
            body = f"{{\\k{max(1, int(round((en - st) * 100)))}}}{_esc(ln['text'])}"
        ev.append(f"Dialogue: 2,{_ass_time(show)},{_ass_time(hide)},Cur,,0,0,0,,"
                  f"{{\\an5\\pos({cx},{y1})\\k{lead_cs}}}{body}")
        if i + 1 < len(lines):
            ev.append(f"Dialogue: 1,{_ass_time(show)},{_ass_time(hide)},Next,,0,0,0,,"
                      f"{{\\an5\\pos({cx},{y2})}}{_esc(lines[i + 1]['text'])}")
        prev_end = en
    return head + "\n".join(ev) + "\n"


def export_video(song: dict, opts: dict, ctx: JobContext) -> dict:
    src = playback_dir(song)
    if not src:
        raise MediaError("ยังไม่มีไฟล์สำหรับเล่น ต้อง render ก่อน")
    if not has_filter("ass"):
        raise MediaError("FFmpeg ที่ติดตั้งไม่มี libass จึง export วิดีโอพร้อมเนื้อร้องไม่ได้ (ใช้ build 'full' ของ gyan.dev)")
    res = "720p" if opts.get("resolution") == "720p" else "1080p"
    w, h = (1920, 1080) if res == "1080p" else (1280, 720)
    total = sf.info(str(src / "instrumental.flac")).duration
    lr = db.one("SELECT data FROM lyrics WHERE song_id=?", song["id"])
    lyr = lyrics.for_playback(json.loads(lr["data"]), song["trim_start"], song["trim_end"]) if lr else lyrics.empty()
    ed = storage.song_dir("exports", song["id"])
    stamp = time.strftime("%Y%m%d-%H%M%S")  # local time: matches the clock the user sees
    wd = ed / f".video-{stamp}"
    wd.mkdir(parents=True, exist_ok=True)
    try:
        pf = src / "pitch.json"
        melody = json.loads(pf.read_text("utf-8")).get("notes") if pf.exists() else None
        (wd / "subs.ass").write_text(build_ass(song, lyr, opts, w, h, total, melody), "utf-8")
        fd = wd / "fonts"
        fd.mkdir(exist_ok=True)
        for f in FONTS_DIR.glob("*.ttf"):
            shutil.copy2(f, fd / f.name)
        bg = opts.get("background", "stage")
        args: list[str] = []
        vf_bg = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1"
        if bg == "video" and song["has_video"] and song["keep_video"]:
            orig = storage.abs_(song["original_path"])
            args += ["-ss", f"{song['trim_start']:.3f}", "-i", str(orig)]
            vf = f"[0:v]{vf_bg},eq=brightness=-0.12:saturation=0.9,tpad=stop_mode=clone:stop_duration={total:.2f},fps=30"
        elif bg == "image" and opts.get("image_asset"):
            img = storage.safe_child(storage.song_dir("covers", "custom"), opts["image_asset"])
            args += ["-loop", "1", "-framerate", "30", "-i", str(img)]
            vf = f"[0:v]{vf_bg},eq=brightness=-0.18"
        elif bg == "stage":
            args += ["-loop", "1", "-framerate", "30", "-i", str(BRAND_BG)]
            vf = f"[0:v]{vf_bg}"
        elif bg == "cover" and song.get("cover_path"):
            img = storage.abs_(song["cover_path"])
            args += ["-loop", "1", "-framerate", "30", "-i", str(img)]
            vf = f"[0:v]{vf_bg},gblur=sigma=30,eq=brightness=-0.25"
        else:
            c0 = opts.get("color1", "#3A2508").lstrip("#")
            c1 = opts.get("color2", "#0D0D10").lstrip("#")
            args += ["-f", "lavfi", "-i",
                     f"gradients=s={w}x{h}:c0=0x{c0}:c1=0x{c1}:c2=0x141218:nb_colors=3:speed=0.004:r=30:d={total + 1:.2f}"]
            vf = "[0:v]null"
        args += ["-i", str(src / "instrumental.flac")]
        guide = opts.get("guide_db")
        if guide is not None:
            args += ["-i", str(src / "vocals.flac")]
            af = f";[2:a]volume={float(guide):.1f}dB[g];[1:a][g]amix=inputs=2:normalize=0[a]"
        else:
            af = ";[1:a]anull[a]"
        # draw the lyrics in RGB (sharp edges), then convert to standard TV-range BT.709 for players
        fc = (f"{vf},format=rgb24,ass=subs.ass:fontsdir=fonts,"
              f"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]{af}")
        with_notes = bool(melody) and opts.get("notes", True)
        name = f"{_slug(song['title'])}-karaoke-{res}{'-notes' if with_notes else ''}-{stamp}.mp4"
        args += ["-filter_complex", fc, "-map", "[v]", "-map", "[a]", "-t", f"{total:.3f}", "-c:v", "libx264",
                 "-preset", "medium", "-crf", "17", "-profile:v", "high", "-level", "4.1", "-pix_fmt", "yuv420p",
                 "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                 "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", "out.mp4"]
        storage.ensure_space(int(total * 1.5e6))
        run(args, duration=total, progress=lambda v, m: ctx.progress(v, f"Export วิดีโอ {res}"),
            cancel=ctx.is_canceled, label="export video", cwd=wd)
        (wd / "out.mp4").replace(ed / name)
        return {"file": name, "bytes": (ed / name).stat().st_size, "highlight": "word" if "\\kf" in
                (wd / "subs.ass").read_text("utf-8") else "line"}
    finally:
        storage.remove_tree(wd)
