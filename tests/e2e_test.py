"""End-to-end test with REAL AI models (no mocks).

    .venv\\Scripts\\python.exe tests\\e2e_test.py

Uses an isolated data dir (testrun/data), the self-made media from scripts/make_test_media.py,
starts the real worker process and drives the real FastAPI app. Prints a report and writes
testrun/report.json.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "testrun" / "data"
MEDIA = ROOT / "testdata"
if DATA.exists() and "--keep" not in sys.argv:
    shutil.rmtree(DATA, onerror=lambda f, p, e: (os.chmod(p, 0o666), f(p)))
DATA.mkdir(parents=True, exist_ok=True)
# share the already-downloaded models instead of downloading again
models_src = ROOT / "data" / "models"
os.environ["YS_DATA_DIR"] = str(DATA)
os.environ["YS_MODELS_DIR"] = str(models_src)
sys.path.insert(0, str(ROOT / "backend"))

import difflib  # noqa: E402

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from youngsing import db, models_mgr  # noqa: E402
from youngsing.config import config  # noqa: E402
from youngsing.main import app  # noqa: E402

_ = models_mgr
RESULTS: list[dict] = []


def record(name: str, ok: bool, detail: str = "", **extra) -> None:
    RESULTS.append({"test": name, "ok": ok, "detail": detail, **extra})
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def start_worker() -> subprocess.Popen:
    env = {**os.environ, "PYTHONPATH": str(ROOT / "backend"), "PYTHONUTF8": "1"}
    return subprocess.Popen([sys.executable, "-m", "youngsing.worker"], env=env, cwd=str(ROOT),
                            stdout=open(DATA / "worker.out", "a"), stderr=subprocess.STDOUT)


def wait(cond, timeout=1800, every=1.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = cond()
        if v:
            return v
        time.sleep(every)
    return None


def song_state(c, sid):
    return c.get(f"/api/studio/songs/{sid}").json()


def pipeline_done(c, sid):
    s = song_state(c, sid)
    if s["status"] == "failed":
        return {"failed": [j for j in s["jobs"] if j["status"] == "failed"]}
    return s if s["stage"] == "playback" and s["status"] in ("ready", "published") else None


def upload(c, path: Path, **q):
    with open(path, "rb") as f:
        return c.post("/api/studio/upload", params={"filename": path.name, **q}, content=f.read())


def main():
    ref = [start_worker()]
    c = TestClient(app)
    c.__enter__()
    r = c.post("/api/auth/admin", json={"pin": config.admin_pin})
    assert r.status_code == 200, r.text
    try:
        run(c, worker_ref=ref)
    finally:
        worker_ref_kill(ref[0])
        c.__exit__(None, None, None)
        (ROOT / "testrun" / "report.json").write_text(
            json.dumps(RESULTS, indent=1, ensure_ascii=False, default=lambda o: o.item() if hasattr(o, "item") else str(o)), "utf-8")
        npass = sum(r["ok"] for r in RESULTS)
        print(f"\n{npass}/{len(RESULTS)} passed")


def worker_ref_kill(w):
    if w.poll() is None:
        w.terminate()
        try:
            w.wait(20)
        except subprocess.TimeoutExpired:
            w.kill()


def run(c: TestClient, worker_ref):
    # ---- corrupt / validation
    r = upload(c, MEDIA / "corrupt.mp3")
    record("reject corrupt file by content", r.status_code == 422, r.json().get("message", "")[:120])

    # ---- MP3 upload + probe
    t0 = time.time()
    r = upload(c, MEDIA / "test_song.mp3", language="en")
    ok = r.status_code == 200
    s = r.json()
    mi = s.get("media_info", {})
    record("upload MP3 + probe", ok and abs(mi.get("duration", 0) - 48) < 0.5 and mi["audio"]["codec"] == "mp3",
           f"dur={mi.get('duration')} codec={mi.get('audio', {}).get('codec')} sr={mi.get('audio', {}).get('sample_rate')}")
    sid = s["id"]
    r = upload(c, MEDIA / "test_song.mp3")
    record("duplicate detection by SHA-256", r.status_code == 409, r.json().get("message", "")[:80])
    orig = DATA / s["original_path"] if "original_path" in s else None
    _ = orig

    # ---- MP4 upload
    r = upload(c, MEDIA / "test_song.mp4", keep_video="true")
    s4 = r.json()
    record("upload MP4 (audio track + video kept)", r.status_code == 200 and s4["media_info"].get("video") is not None,
           f"video={s4['media_info'].get('video')}")
    sid4 = s4["id"]

    # ---- full AI pipeline on the MP3 (real Demucs + Whisper)
    res = wait(lambda: pipeline_done(c, sid), timeout=1800)
    elapsed = time.time() - t0
    if not res or "failed" in res:
        record("AI pipeline MP3", False, json.dumps(res, ensure_ascii=False)[:500])
        return
    sep = res["separation"]
    record("real stem separation", sep is not None, f"model={sep['model']} device={sep['device']} {sep['seconds']}s", sep=sep)
    stems = DATA / "stems" / sid
    v, sr = sf.read(str(stems / "vocals.wav"), always_2d=True)
    i_, _ = sf.read(str(stems / "instrumental.wav"), always_2d=True)
    m, _ = sf.read(str(DATA / "work" / sid / "master.wav"), always_2d=True)
    record("stems same start + length as master", len(v) == len(i_) == len(m), f"samples v={len(v)} i={len(i_)} m={len(m)}")
    truth, tsr = sf.read(str(MEDIA / "truth_vocals.wav"), always_2d=True)
    n = min(len(truth), len(v))
    tv, ev = truth[:n].mean(1), v[:n].mean(1)
    # scale-invariant SDR of separated vocals vs the true (pre-mix) vocals. MP3 encoding limits the max.
    alpha = np.dot(ev, tv) / (np.dot(tv, tv) + 1e-12)
    sdr = 10 * np.log10(np.sum((alpha * tv) ** 2) / (np.sum((alpha * tv - ev) ** 2) + 1e-12))
    # leakage: vocal energy in a vocals-free region (26..35 s interlude) relative to vocal sections
    seg = lambda a, b: ev[int(a * sr):int(b * sr)]  # noqa: E731
    rms = lambda x: 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)  # noqa: E731
    leak = rms(seg(27, 35)) - rms(seg(8, 23))
    record("separation quality (measured, not perfect)", sdr > 5, f"SI-SDR vocals={sdr:.1f} dB, interlude leakage {leak:.1f} dB",
           si_sdr=round(float(sdr), 2), leakage_db=round(float(leak), 1))

    # ---- transcription accuracy vs ground truth
    lyr = c.get(f"/api/studio/songs/{sid}/lyrics").json()
    lines = lyr["data"]["lines"]
    truth_l = json.loads((MEDIA / "test_song.truth.json").read_text())
    tj = next(j for j in res["jobs"] if j["type"] == "transcribe")
    import difflib

    def norm(x):
        return "".join(ch for ch in x.lower() if ch.isalnum() or ch == " ").split()

    hyp_words = [w for ln in lines for w in norm(ln["text"])]
    ref_words = [w for ln in truth_l for w in norm(ln["text"])]
    sm = difflib.SequenceMatcher(None, ref_words, hyp_words)
    wer = 1 - sum(b.size for b in sm.get_matching_blocks()) / len(ref_words)
    starts = []
    for tl in truth_l:
        best = min(lines, key=lambda ln: abs(ln["start"] - tl["start"]), default=None)
        if best:
            starts.append(abs(best["start"] - tl["start"]))
    in_interlude = [ln for ln in lines if ln["start"] > 24.5 and ln["end"] < 35.5]
    record("real transcription (Whisper)", len(lines) >= 4 and wer < 0.35,
           f"model={tj['result'].get('model')} device={tj['result'].get('device')} lang={tj['result'].get('language')} "
           f"lines={len(lines)} WER≈{wer:.2f}", wer=round(wer, 3), lines=[(ln['start'], ln['end'], ln['text']) for ln in lines])
    record("AI line start error vs truth (model accuracy)", bool(starts) and float(np.median(starts)) < 0.5,
           f"median {np.median(starts) * 1000:.0f} ms, max {max(starts) * 1000:.0f} ms", start_err_ms=[round(x * 1000) for x in starts])
    record("no invented lyrics in instrumental interlude", not in_interlude, f"lines in 24.5–35.5s: {len(in_interlude)}")
    aj = next((j for j in res["jobs"] if j["type"] == "align"), None)
    record("forced word alignment in pipeline (English)",
           lyr["data"].get("word_timing") == "aligned" and all(ln.get("words_src") == "aligned" for ln in lines) and aj and aj["status"] == "done",
           f"{aj and aj['result']}")
    # editing text drops stale word timing; re-align restores it without touching the text
    edited = json.loads(json.dumps(lyr["data"]))
    edited["lines"][2]["text"] = "Take my hand and hold it tight"
    edited["lines"][2]["words"] = None
    c.put(f"/api/studio/songs/{sid}/lyrics", json={"data": edited, "status": "draft"})
    ja2 = c.post(f"/api/studio/songs/{sid}/lyrics/align-words", json={"line_ids": [edited["lines"][2]["id"]]}).json()
    wait(lambda: c.get(f"/api/jobs/{ja2['id']}").json()["status"] in ("done", "failed"), 300)
    l3 = c.get(f"/api/studio/songs/{sid}/lyrics").json()["data"]["lines"][2]
    record("re-align one edited line keeps the user's text", l3["text"] == "Take my hand and hold it tight" and l3.get("words")
           and "".join(w["t"] for w in l3["words"]) == l3["text"], f"words={[w['t'] for w in l3.get('words') or []]}")
    lyr = c.get(f"/api/studio/songs/{sid}/lyrics").json()

    # ---- edit lyrics + save + reopen
    data = lyr["data"]
    data["lines"][0]["text"] = "Hello my friend we sing tonight"
    data["lines"][0]["start"] = 8.0
    r = c.put(f"/api/studio/songs/{sid}/lyrics", json={"data": data, "status": "reviewed"})
    re = c.get(f"/api/studio/songs/{sid}/lyrics").json()
    record("edit lyrics + timing saved and reopened", r.status_code == 200 and re["status"] == "reviewed"
           and re["data"]["lines"][0]["text"] == "Hello my friend we sing tonight" and re["data"]["lines"][0]["start"] == 8.0)

    # ---- LRC round trip
    lrc = c.get(f"/api/studio/songs/{sid}/lyrics/export", params={"format": "lrc", "timeline": "master"}).text
    imp = c.post(f"/api/studio/songs/{sid}/lyrics/import", json={"text": lrc, "format": "lrc"}).json()["data"]
    diffs = [abs(a["start"] - b["start"]) for a, b in zip(re["data"]["lines"], imp["lines"])]
    srt = c.get(f"/api/studio/songs/{sid}/lyrics/export", params={"format": "srt"}).text
    record("LRC export/import round trip (+SRT)", len(imp["lines"]) == len(re["data"]["lines"]) and max(diffs) <= 0.011 and "-->" in srt,
           f"max diff {max(diffs) * 1000:.0f} ms (LRC has 10 ms resolution)")

    # ---- paste existing lyrics -> alignment keeps text
    text = "\n".join(t["text"] for t in truth_l)
    al = c.post(f"/api/studio/songs/{sid}/lyrics/align", json={"text": text}).json()
    same_text = [ln["text"] for ln in al["data"]["lines"]] == [t["text"] for t in truth_l]
    aerr = [abs(a["start"] - t["start"]) for a, t in zip(al["data"]["lines"], truth_l)]
    record("paste lyrics: text unchanged + aligned", same_text and al["needs_timing"] <= 1,
           f"needs_timing={al['needs_timing']} median start err {np.median(aerr) * 1000:.0f} ms")

    # ---- trim -> lyrics remap (no silent drift)
    params = c.get(f"/api/studio/songs/{sid}/edit").json()["params"]
    params.update(trim_start=5.0, trim_end=45.0, fade_in=1.0, fade_out=2.0, inst_gain_db=-1.0, eq={"low": 2, "mid": 0, "high": -1})
    c.put(f"/api/studio/songs/{sid}/edit", json={"params": params, "history": []})
    j = c.post(f"/api/studio/songs/{sid}/edit/render").json()
    jj = wait(lambda: (lambda x: x if x["status"] in ("done", "failed") else None)(c.get(f"/api/jobs/{j['id']}").json()), 300)
    s2 = song_state(c, sid)
    pb = DATA / "previews" / sid / f"r{s2['playback_rev']}"
    pv, _ = sf.read(str(pb / "vocals.flac"), always_2d=True)
    pi, _ = sf.read(str(pb / "instrumental.flac"), always_2d=True)
    record("render edit (trim/fade/EQ/normalize/limiter)", jj and jj["status"] == "done" and len(pv) == len(pi) == 40 * 44100,
           f"len={len(pv) / 44100:.3f}s lufs_in={jj['result'].get('measured_lufs') if jj else None} gain={jj['result'].get('normalize_gain_db') if jj else None}")
    c.post(f"/api/studio/songs/{sid}/publish", json={"publish_lyrics": True})
    pl = c.get(f"/api/songs/{sid}/lyrics").json()
    shift_ok = all(abs((a["start"] - 5.0) - b["start"]) < 0.002 for a, b in zip(re["data"]["lines"], pl["lines"]))
    record("trim maps lyric timestamps onto new audio", shift_ok and pl["timeline"] == "playback",
           f"first line master {re['data']['lines'][0]['start']} -> playback {pl['lines'][0]['start']}")

    # ---- search
    hits = {q: [x["id"] for x in c.get("/api/songs", params={"q": q}).json()["songs"]]
            for q in ("young sing", "YOUNGSING", "test song", "Lab")}
    record("publish then search (case/space-insensitive)", all(sid in h for h in hits.values()), json.dumps({k: len(v) for k, v in hits.items()}))
    d = c.get(f"/api/songs/{sid}").json()
    record("song detail playable", d["playable"] and d["lyrics"]["status"] == "published")

    # ---- practice mode: melody notes are produced for the published song + scores are saved
    pr = wait(lambda: (lambda x: x if x.get("ready") or x.get("error") or (x.get("job") or {}).get("status") == "failed"
                       else None)(c.get(f"/api/songs/{sid}/pitch").json()), 300, every=1.5)
    pdata = (pr or {}).get("data") or {}
    record("practice: singer melody extracted (CREPE)", bool(pdata.get("notes")) and pdata.get("timeline") == "playback",
           f"notes={len(pdata.get('notes', []))} key={pdata.get('key')} range={pdata.get('range')}")
    ps = c.post("/api/practice/sessions", json={"song_id": sid, "singer": "e2e", "score": 87.5, "notes_hit": 7, "notes_total": 8,
                                                "mean_cents": -12, "key_shift": 0, "tempo": 1.0, "sung_seconds": 12}).json()
    record("practice: session saved + best score", ps.get("best") == 87.5 and ps["recent"][0]["singer"] == "e2e")

    # ---- variants: key/tempo render keeps song timeline consistent
    vr = c.post(f"/api/songs/{sid}/variant", json={"key": 2, "tempo": 1.1}).json()
    if not vr.get("ready"):
        wait(lambda: c.get(f"/api/jobs/{vr['job']['id']}").json()["status"] in ("done", "failed"), 300)
        vr = c.post(f"/api/songs/{sid}/variant", json={"key": 2, "tempo": 1.1}).json()
    vdir = DATA / "renders" / sid / vr["base"].rsplit("/", 1)[1]
    fi = sf.info(str(vdir / "instrumental.flac")).frames
    fv = sf.info(str(vdir / "vocals.flac")).frames
    expect = round(len(pi) / 1.1)
    record("key +2 / tempo 1.10x render (rubberband)", vr["ready"] and fi == fv == expect,
           f"frames={fi} expected={expect} → song_pos = audio_time × 1.10 keeps lyrics aligned")

    # ---- exports
    ja = c.post(f"/api/studio/songs/{sid}/export", json={"kind": "audio", "format": "mp3"}).json()
    jv = c.post(f"/api/studio/songs/{sid}/export", json={"kind": "video", "resolution": "720p", "background": "gradient"}).json()
    done = wait(lambda: all(c.get(f"/api/jobs/{x['id']}").json()["status"] in ("done", "failed") for x in (ja, jv)), 600)
    ex = song_state(c, sid)["exports"]
    vids = [e for e in ex if e["name"].endswith(".mp4")]
    record("export instrumental MP3 + karaoke video 720p", bool(done) and any(e["name"].endswith(".mp3") for e in ex) and bool(vids),
           ", ".join(f"{e['name']} ({e['bytes'] // 1024} KB)" for e in ex))
    if vids:
        from youngsing.media import probe

        vi = probe(DATA / "exports" / sid / vids[0]["name"])
        record("video export is 1280x720 H.264", vi["video"]["width"] == 1280 and vi["video"]["codec"] == "h264",
               f"{vi['video']} dur={vi['duration']}")

    # ---- party: two clients add to the queue concurrently
    room = c.post("/api/party/rooms", json={"name": "test"}).json()
    rid, pin = room["id"], room["pin"]
    g1, g2 = TestClient(app), TestClient(app)
    for g, nm in ((g1, "Aom"), (g2, "Ben")):
        assert g.post(f"/api/party/rooms/{rid}/join", json={"pin": pin, "name": nm}).status_code == 200
    bad = TestClient(app).post(f"/api/party/rooms/{rid}/join", json={"pin": "0000" if pin != "0000" else "1111", "name": "x"})
    record("wrong PIN rejected", bad.status_code == 403)
    with g1.websocket_connect(f"/ws/party/{rid}") as ws1, g2.websocket_connect(f"/ws/party/{rid}") as ws2:
        ws1.receive_json()
        ws2.receive_json()
        errs = []

        def add(g, name, reqid):
            r = g.post(f"/api/party/rooms/{rid}/queue", json={"song_id": sid, "singer": name, "client_request_id": reqid})
            if r.status_code != 200:
                errs.append(r.text)

        th = [threading.Thread(target=add, args=(g1, "Aom", f"req-aom-{k}")) for k in range(5)]
        th += [threading.Thread(target=add, args=(g2, "Ben", f"req-ben-{k}")) for k in range(5)]
        th += [threading.Thread(target=add, args=(g2, "Ben", "req-ben-0"))]  # double tap / retry
        for t in th:
            t.start()
        for t in th:
            t.join()
        s1 = g1.get(f"/api/party/rooms/{rid}/state").json()
        s2_ = g2.get(f"/api/party/rooms/{rid}/state").json()
        last1 = last2 = None
        t_end = time.time() + 5
        while time.time() < t_end:
            try:
                m1 = ws1.receive_json()
                if m1.get("type") == "state":
                    last1 = m1
                    if m1["version"] == s1["version"]:
                        break
            except Exception:
                break
        t_end = time.time() + 5
        while time.time() < t_end:
            m2 = ws2.receive_json()
            if m2.get("type") == "state":
                last2 = m2
                if m2["version"] == s2_["version"]:
                    break
        ids1 = [q["id"] for q in s1["queue"]]
        record("queue from 2 clients concurrently: same state, no dupes", not errs and len(ids1) == 10
               and ids1 == [q["id"] for q in s2_["queue"]] and last1 and last2 and last1["version"] == last2["version"],
               f"items={len(ids1)} version={s1['version']} ws_versions={last1 and last1['version']}/{last2 and last2['version']} errors={errs[:1]}")
        # guest cannot remove other's item, owner can reorder
        other = next(q for q in s1["queue"] if q["singer"] == "Ben")
        r1 = g1.delete(f"/api/party/rooms/{rid}/queue/{other['id']}")
        r2 = c.post(f"/api/party/rooms/{rid}/queue/{other['id']}/move", json={"to": 0})
        r3 = g1.post(f"/api/party/rooms/{rid}/queue/{other['id']}/move", json={"to": 3})
        record("permissions: guest can't remove others / reorder; owner can", r1.status_code == 403 and r2.status_code == 200 and r3.status_code == 403)
        r4 = g1.get(f"/api/studio/songs/{sid}")
        r5 = g1.get(f"/api/studio/songs/{sid}/audio/original")
        record("guest cannot access Creator Studio / originals", r4.status_code == 403 and r5.status_code == 403)
    # advance guard
    n1 = c.post(f"/api/party/rooms/{rid}/next", json={"expected_item": None}).json()["now_playing"]
    n2 = c.post(f"/api/party/rooms/{rid}/next", json={"expected_item": n1["id"]}).json()["now_playing"]
    n3 = c.post(f"/api/party/rooms/{rid}/next", json={"expected_item": n1["id"]}).json()["now_playing"]  # stale double-next
    record("next/skip is idempotent (no double skip)", n2["id"] == n3["id"] and n2["id"] != n1["id"])

    # ---- failure + retry (MP4 song): break the input of 'separate', then fix and retry
    rec = wait(lambda: pipeline_done(c, sid4), 1800)
    if rec and "failed" not in rec:
        record("MP4: full pipeline + video background prepared", rec["assets"]["background"])
    # crash recovery: hard-kill the worker WHILE a long job is running (quality separation = 4 models)
    jq = c.post(f"/api/studio/songs/{sid4}/run", json={"stage": "separate", "mode": "quality"}).json()
    running = wait(lambda: (lambda x: x if x["status"] == "running" and (x["progress"] or 0) > 0.05 else None)(
        c.get(f"/api/jobs/{jq['id']}").json()), 600, every=0.2)
    w = worker_ref[0]
    w.kill()
    w.wait()
    stale = c.get(f"/api/jobs/{jq['id']}").json()
    worker_ref[0] = start_worker()
    after_k = wait(lambda: (lambda x: x if x["status"] in ("done", "failed") else None)(c.get(f"/api/jobs/{jq['id']}").json()), 1800)
    record("worker killed mid-job → re-queued and finished after restart", bool(running) and stale["status"] == "running"
           and after_k and after_k["status"] == "done",
           f"killed at progress={running and running['progress']} '{running and running['message']}' → after restart: "
           f"{after_k and after_k['status']} attempts={after_k and after_k['attempts']} model={after_k and after_k['result'].get('model')}")
    master4 = DATA / "work" / sid4 / "master.wav"
    hidden = master4.with_suffix(".hidden")
    master4.rename(hidden)
    jf = c.post(f"/api/studio/songs/{sid4}/run", json={"stage": "separate"}).json()
    f = wait(lambda: (lambda x: x if x["status"] in ("done", "failed") else None)(c.get(f"/api/jobs/{jf['id']}").json()), 300)
    hidden.rename(master4)
    rr = c.post(f"/api/jobs/{jf['id']}/retry").json()
    f2 = wait(lambda: (lambda x: x if x["status"] in ("done", "failed") else None)(c.get(f"/api/jobs/{jf['id']}").json()), 900)
    record("failed job shows useful error, retry succeeds", f and f["status"] == "failed" and f2 and f2["status"] == "done",
           f"error='{(f or {}).get('error')}' retry→{(f2 or {}).get('status')} attempts={(f2 or {}).get('attempts')}")
    _ = rr

    # ---- Thai song (auto language detection, real Whisper)
    rt = upload(c, MEDIA / "thai_song.mp3")
    if rt.status_code == 200:
        tid = rt.json()["id"]
        rest = wait(lambda: pipeline_done(c, tid), 1800)
        if rest and "failed" not in rest:
            tl = c.get(f"/api/studio/songs/{tid}/lyrics").json()["data"]
            tj = next(j for j in rest["jobs"] if j["type"] == "transcribe")["result"]
            from youngsing.lyrics import norm

            ref = "".join(norm(t["text"]) for t in json.loads((MEDIA / "thai_song.truth.json").read_text("utf-8")))
            hyp = "".join(norm(ln["text"]) for ln in tl["lines"])
            sm = difflib.SequenceMatcher(None, ref, hyp, autojunk=False)
            cer = 1 - sum(b.size for b in sm.get_matching_blocks()) / len(ref)
            tt = json.loads((MEDIA / "thai_song.truth.json").read_text("utf-8"))
            terr = [min(abs(ln["start"] - t["start"]) for ln in tl["lines"]) for t in tt] if tl["lines"] else [99]
            record("Thai: auto-detect language + transcription", tj.get("language") == "th" and cer < 0.35,
                   f"lang={tj.get('language')} p={tj.get('language_probability')} CER≈{cer:.2f} lines={len(tl['lines'])} "
                   f"median start err {np.median(terr) * 1000:.0f} ms", cer=round(cer, 3),
                   lines=[(ln["start"], ln["text"]) for ln in tl["lines"]])
            record("Thai: words segmented (PyThaiNLP) + force-aligned → word highlight",
                   tl.get("word_timing") == "aligned" and all(ln.get("words") for ln in tl["lines"]),
                   " | ".join("/".join(w["t"] for w in ln["words"]) for ln in tl["lines"][:2]))
            al = c.post(f"/api/studio/songs/{tid}/lyrics/align", json={"text": "\n".join(t["text"] for t in tt)}).json()
            aerr = [abs(a["start"] - t["start"]) for a, t in zip(al["data"]["lines"], tt)]
            record("Thai: paste correct lyrics → aligned by characters", [x["text"] for x in al["data"]["lines"]] == [t["text"] for t in tt]
                   and al["needs_timing"] <= 2, f"needs_timing={al['needs_timing']} median err {np.median(aerr) * 1000:.0f} ms")
        else:
            record("Thai pipeline", False, json.dumps(rest, ensure_ascii=False)[:300])

    # ---- SSRF protection on URL import
    errs_ssrf = []
    for u in ("http://127.0.0.1/api/me", "http://169.254.169.254/latest/meta-data", "http://localhost:8765/api/me"):
        js = c.post("/api/studio/import-url", json={"url": u, "rights_confirmed": True}).json()
        fs = wait(lambda: (lambda x: x if x["status"] in ("done", "failed") else None)(c.get(f"/api/jobs/{js['id']}").json()), 60)
        errs_ssrf.append((u, fs["status"] if fs else None, (fs or {}).get("error")))
    record("URL import blocks local/private addresses (SSRF)", all(s == "failed" for _, s, _ in errs_ssrf),
           " | ".join(f"{u} → {e}" for u, _, e in errs_ssrf))
    ry = c.post("/api/studio/import-url", json={"url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ", "rights_confirmed": False})
    record("YouTube import requires rights confirmation", ry.status_code == 400, ry.json().get("message"))

    # ---- path traversal
    pt = [c.get(f"/api/studio/songs/{sid}/exports/..%2F..%2Fdb%2Fyoungsing.db").status_code,
          c.get(f"/api/songs/{sid}/variant/..%2F..%2F..%2Fdb/vocals.flac").status_code,
          c.get("/api/system/backups/..%5Csecrets.json").status_code]
    record("path traversal rejected", all(code in (400, 404) for code in pt), str(pt))

    # ---- backup / restore
    b = c.post("/api/system/backup", json={"include_media": False}).json()
    before = c.get("/api/studio/songs").json()
    c.patch(f"/api/studio/songs/{sid}", json={"title": "CHANGED"})
    payload = (DATA / "backups" / b["name"]).read_bytes()
    rr = c.post("/api/system/restore", content=payload)
    after = song_state(c, sid)
    record("backup + restore", rr.status_code == 200 and after["title"] == "Young Sing Test Song" and len(c.get("/api/studio/songs").json()) == len(before),
           f"{b['name']} {b['bytes']} bytes → {rr.json().get('files') if rr.status_code == 200 else rr.text[:100]}")

    # ---- API restart: data still there
    c2 = TestClient(app)
    with c2:
        db.reset_thread_connection()
        n = len(c2.get("/api/songs").json()["songs"])
    record("restart: library persisted", n >= 1, f"published songs after restart: {n}")

    # ---- missing dependency gives useful error
    env = {**os.environ, "PATH": r"C:\Windows\System32", "LOCALAPPDATA": str(DATA / "nowhere"), "PYTHONPATH": str(ROOT / "backend")}
    out = subprocess.run([sys.executable, "-c", "from youngsing import media; print(media.available().get('error'))"],
                         env=env, capture_output=True, text=True, encoding="utf-8")
    record("missing FFmpeg → actionable message", "winget install Gyan.FFmpeg" in out.stdout, out.stdout.strip()[:120])


if __name__ == "__main__":
    main()
