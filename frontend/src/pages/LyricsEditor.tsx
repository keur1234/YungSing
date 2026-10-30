import { useEffect, useMemo, useRef, useState } from 'react'
import { IAlert, IDownload, IPause, IPlay, IPlus, ITrash, IUndo, IUpload } from '../components/Icons'
import Timeline from '../components/Timeline'
import { ErrorBox, Loading, Modal, Progress, useToast } from '../components/ui'
import { fmtTime, get, parseTime, post, put, type LyricLine, type Lyrics } from '../lib/api'
import { StemEngine } from '../lib/audio'
import { isTyping } from '../lib/hooks'

let uid = 0
const newId = () => `n${Date.now().toString(36)}${uid++}`

export default function LyricsEditor({ song, onSaved }: { song: any; onSaved: () => void }) {
  const toast = useToast()
  const dur: number = song.duration
  const [data, setData] = useState<Lyrics | null>(null)
  const [status, setStatus] = useState('draft')
  const [flagText, setFlagText] = useState<Record<string, string>>({})
  const [trim, setTrim] = useState<{ start: number; end: number | null }>({ start: 0, end: null })
  const [hist, setHist] = useState<LyricLine[][]>([])
  const [dirty, setDirty] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [sel, setSel] = useState(0)
  const [tap, setTap] = useState(false)
  const [tapUnit, setTapUnit] = useState<'line' | 'word'>('line')
  const [wordIdx, setWordIdx] = useState(0)
  const [alignJob, setAlignJob] = useState<any>(null)
  const [offsetMs, setOffsetMs] = useState(0)
  const [modal, setModal] = useState<null | 'paste' | 'import'>(null)
  const [vocalsOnly, setVocalsOnly] = useState(false)
  const engine = useRef<StemEngine | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [prog, setProg] = useState<number | null>(null)
  const [pos, setPos] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [view, setView] = useState<[number, number]>([0, Math.min(dur, 40)])
  const [peaks, setPeaks] = useState<number[] | null>(null)
  const caret = useRef<Record<string, number>>({})
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const ready = song.assets.master

  const load = () =>
    get(`/api/studio/songs/${song.id}/lyrics`)
      .then((d) => {
        setData(d.data)
        setStatus(d.status === 'none' ? 'draft' : d.status)
        setFlagText(d.flag_text)
        setTrim(d.trim)
        setDirty(false)
        setHist([])
      })
      .catch((e) => setErr(e.message))
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id])

  useEffect(() => {
    if (!ready) return
    const names = song.assets.vocals ? ['master', 'vocals'] : ['master']
    const e = new StemEngine(names)
    engine.current = e
    const ac = new AbortController()
    get(`/api/studio/songs/${song.id}/peaks/${song.assets.vocals ? 'vocals' : 'master'}`).then(setPeaks).catch(() => {})
    e.load(Object.fromEntries(names.map((n) => [n, `/api/studio/songs/${song.id}/audio/${n}.flac`])), setProg, ac.signal)
      .then(() => {
        setLoaded(true)
        e.setMute('vocals', true)
      })
      .catch((x) => x.name !== 'AbortError' && setErr(x.message))
    let raf = 0
    const tick = () => {
      setPos(e.position)
      setPlaying(e.playing)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      ac.abort()
      cancelAnimationFrame(raf)
      e.destroy()
    }
  }, [song.id, ready, song.assets.vocals])

  useEffect(() => {
    const e = engine.current
    if (!e || !loaded) return
    e.setMute('master', vocalsOnly)
    e.setMute('vocals', !vocalsOnly)
  }, [vocalsOnly, loaded])

  const lines = useMemo(() => data?.lines || [], [data])
  const curIdx = useMemo(() => {
    let k = -1
    for (let i = 0; i < lines.length; i++) if (lines[i].start <= pos) k = i
    return k >= 0 && pos <= lines[k].end + 0.3 ? k : -1
  }, [lines, pos])

  // keep the playing line visible
  useEffect(() => {
    if (playing && curIdx >= 0) rowRefs.current[lines[curIdx].id]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curIdx, playing])
  // timeline follows the playhead
  useEffect(() => {
    if (playing && (pos > view[1] - 2 || pos < view[0])) {
      const span = view[1] - view[0]
      const a = Math.max(0, Math.min(dur - span, pos - span * 0.15))
      setView([a, a + span])
    }
  }, [pos, playing, view, dur])

  const commit = (nl: LyricLine[], extra: Partial<Lyrics> = {}) => {
    setHist((h) => [...h.slice(-80), lines])
    const sorted = [...nl].sort((a, b) => a.start - b.start)
    setData({ ...(data as Lyrics), ...extra, lines: sorted })
    setDirty(true)
  }
  const undo = () => {
    if (!hist.length || !data) return
    setData({ ...data, lines: hist[hist.length - 1] })
    setHist(hist.slice(0, -1))
    setDirty(true)
  }
  const upd = (i: number, patch: Partial<LyricLine>) => {
    const nl = lines.map((l, k) => {
      if (k !== i) return l
      const n = { ...l, ...patch }
      if (patch.text !== undefined && patch.text !== l.text) n.words = null // word timing no longer matches text
      if (patch.start !== undefined || patch.end !== undefined) {
        n.needs_timing = false
        n.flags = (n.flags || []).filter((f) => f !== 'needs_timing')
        if (n.words && patch.start !== undefined) {
          const d = n.start - l.start
          n.words = n.words.map((w) => ({ ...w, s: w.s + d, e: w.e + d }))
        }
      }
      return n
    })
    commit(nl)
  }

  const save = async (st = status) => {
    if (!data) return
    try {
      const d = await put(`/api/studio/songs/${song.id}/lyrics`, { data, status: st })
      setData(d.data)
      setStatus(d.status)
      setDirty(false)
      toast(st === 'reviewed' ? 'บันทึกและตั้งเป็น “ตรวจแล้ว”' : 'บันทึกเนื้อร้องแล้ว', 'ok')
      onSaved()
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  const playFrom = (t: number) => {
    engine.current?.play(Math.max(0, t))
  }

  const tapNow = () => {
    if (!lines.length) return
    const t = +(engine.current?.position || 0).toFixed(3)
    const i = Math.min(sel, lines.length - 1)
    const nl = lines.map((l) => ({ ...l }))
    const cur = nl[i]
    const len = Math.max(0.5, cur.end - cur.start)
    cur.start = t
    cur.end = i + 1 < nl.length ? Math.max(t + 0.3, Math.min(t + len, nl[i + 1].start > t ? nl[i + 1].start - 0.05 : t + len)) : t + len
    cur.needs_timing = false
    cur.flags = (cur.flags || []).filter((f) => f !== 'needs_timing')
    cur.words = null
    if (i > 0 && nl[i - 1].end > t) nl[i - 1].end = Math.max(nl[i - 1].start + 0.2, t - 0.02)
    setHist((h) => [...h.slice(-80), lines])
    setData({ ...(data as Lyrics), lines: nl, word_timing: nl.some((l) => l.words) ? data!.word_timing : 'none' })
    setDirty(true)
    setSel(Math.min(i + 1, nl.length - 1))
  }
  /** Word tap: each tap starts the next word of the selected line (and ends the previous one). */
  const tapWord = () => {
    const l = lines[sel]
    if (!l?.words?.length) return toast('บรรทัดนี้ยังไม่มีการแบ่งคำ — กด “จัดเวลารายคำ (AI)” ก่อน', 'info')
    const t = +(engine.current?.position || 0).toFixed(3)
    const ws = l.words.map((w) => ({ ...w }))
    if (wordIdx < ws.length) {
      ws[wordIdx].s = t
      if (wordIdx > 0) ws[wordIdx - 1].e = t
      if (ws[wordIdx].e <= t) ws[wordIdx].e = t + 0.3
    } else {
      ws[ws.length - 1].e = Math.max(ws[ws.length - 1].s + 0.05, t) // final tap = end of last word
    }
    const nl: LyricLine[] = lines.map((x, k) =>
      k === sel ? { ...x, words: ws, words_src: 'manual' as const, start: ws[0].s, end: Math.max(ws[ws.length - 1].e, ws[0].s + 0.1) } : x,
    )
    setHist((h) => [...h.slice(-80), lines])
    setData({ ...(data as Lyrics), lines: nl, word_timing: data!.word_timing === 'aligned' ? 'aligned' : 'manual', word_timing_reliable: true })
    setDirty(true)
    if (wordIdx >= ws.length) {
      setSel(Math.min(sel + 1, lines.length - 1))
      setWordIdx(0)
    } else setWordIdx(wordIdx + 1)
  }

  const alignWords = async (lineIds?: string[]) => {
    try {
      if (dirty) await save()
      setAlignJob(await post(`/api/studio/songs/${song.id}/lyrics/align-words`, { line_ids: lineIds ?? null, adjust_lines: true }))
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  useEffect(() => {
    if (!alignJob) return
    if (['done', 'failed', 'canceled'].includes(alignJob.status)) {
      if (alignJob.status === 'done') {
        const r = alignJob.result || {}
        toast(r.skipped || `จัดเวลารายคำแล้ว ${r.aligned} บรรทัด (${r.words} คำ)${r.failed ? ` · ไม่สำเร็จ ${r.failed}` : ''}`, 'ok')
        load()
        onSaved()
      } else toast(alignJob.error || 'จัดเวลารายคำไม่สำเร็จ', 'error')
      return
    }
    const h = window.setTimeout(() => get(`/api/jobs/${alignJob.id}`).then(setAlignJob), 700)
    return () => window.clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alignJob])

  const tapEnd = () => {
    const t = +(engine.current?.position || 0).toFixed(3)
    const i = Math.max(0, sel - 1)
    if (lines[i] && t > lines[i].start) upd(i, { end: t })
  }

  const split = (i: number) => {
    const l = lines[i]
    const at = caret.current[l.id] ?? Math.floor(l.text.length / 2)
    if (at <= 0 || at >= l.text.length) return toast('วางเคอร์เซอร์ในข้อความตรงจุดที่ต้องการแยก', 'info')
    const a = l.text.slice(0, at).trim()
    const b = l.text.slice(at).trim()
    let mid = l.start + (l.end - l.start) * (at / l.text.length)
    let wa: any = null
    let wb: any = null
    if (l.words) {
      let c = 0
      const k = l.words.findIndex((w) => (c += w.t.length) > at)
      if (k > 0) {
        mid = l.words[k].s
        wa = l.words.slice(0, k)
        wb = l.words.slice(k)
        if ('' + wa.map((w: any) => w.t).join('').trim() !== a) wa = wb = null
      }
    }
    const nl = [...lines]
    nl.splice(i, 1, { ...l, text: a, end: mid, words: wa }, { ...l, id: newId(), text: b, start: mid, words: wb })
    commit(nl)
  }
  const merge = (i: number) => {
    if (i + 1 >= lines.length) return
    const a = lines[i]
    const b = lines[i + 1]
    const sep = /[a-zA-Z0-9]$/.test(a.text) ? ' ' : ' '
    const nl = [...lines]
    nl.splice(i, 2, {
      ...a,
      text: a.text + sep + b.text,
      end: Math.max(a.end, b.end),
      words: null,
      flags: Array.from(new Set([...(a.flags || []), ...(b.flags || [])])),
    })
    commit(nl)
  }
  const insert = (i: number) => {
    const prevEnd = lines[i]?.end ?? 0
    const nextStart = lines[i + 1]?.start ?? Math.min(dur, prevEnd + 4)
    const s = lines.length ? prevEnd + 0.05 : pos
    const nl = [...lines]
    nl.splice(i + 1, 0, { id: newId(), start: s, end: Math.max(s + 0.5, Math.min(nextStart - 0.05, s + 3)), text: '…', words: null, flags: [] })
    commit(nl)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        save()
        return
      }
      if (isTyping(e)) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undo()
      } else if (tap && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault()
        if (tapUnit === 'word') tapWord()
        else tapNow()
      } else if (tap && e.key === 'Backspace') {
        e.preventDefault()
        tapEnd()
      } else if (e.key === ' ') {
        e.preventDefault()
        if (playing) engine.current?.pause()
        else engine.current?.play()
      } else if (e.key === 'ArrowDown') setSel(Math.min(lines.length - 1, sel + 1))
      else if (e.key === 'ArrowUp') setSel(Math.max(0, sel - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const flagged = lines.filter((l) => (l.flags || []).some((f) => f !== 'partially_trimmed'))
  const trimEnd = trim.end ?? dur
  const tracks = useMemo(() => [{ name: song.assets.vocals ? 'เสียงร้อง (แยกแล้ว)' : 'ต้นฉบับ', color: '#ffc35a', peaks }], [peaks, song.assets.vocals])

  if (!ready) return <div className="note info">ต้องเตรียมไฟล์เสียงก่อน (ขั้นที่ 1)</div>
  if (err) return <ErrorBox error={err} />
  if (!data) return <Loading />

  return (
    <div className="col" style={{ gap: 14 }}>
      {data.ai_generated && (
        <div className="note">
          <IAlert size={18} />
          <div>
            เนื้อร้องนี้สร้างโดย AI ({data.model || 'Whisper'}) — <b>ต้องตรวจทานก่อนใช้</b>. {flagged.length > 0 ? `มี ${flagged.length} บรรทัดที่ควรตรวจ (ขอบสีส้ม) ` : ''}
            ป้ายเตือนมาจากค่าที่โมเดลรายงานจริงและระดับเสียงร้องในช่วงนั้น ไม่ใช่คะแนนความมั่นใจที่แต่งขึ้น
            {data.word_timing === 'aligned'
              ? ' · เวลารายคำจัดด้วย forced alignment จากเสียงร้องจริงแล้ว (แก้ข้อความแล้วกด “จัดเวลารายคำ” ใหม่ได้)'
              : ' · เวลารายคำจาก Whisper เป็นค่าประมาณ — กด “จัดเวลารายคำ (AI)” เพื่อให้ไฮไลต์วิ่งตรงคำ'}
          </div>
        </div>
      )}
      <div className="sticky-bar col" style={{ gap: 10 }}>
        <div className="row wrap">
          <button className="big-play" style={{ width: 46, height: 46 }} disabled={!loaded} onClick={() => (playing ? engine.current?.pause() : engine.current?.play())}>
            {playing ? <IPause size={20} /> : <IPlay size={20} />}
          </button>
          <span className="mono small">{fmtTime(pos, true)}</span>
          <button className={`btn sm ${vocalsOnly ? 'on' : ''}`} disabled={!song.assets.vocals} onClick={() => setVocalsOnly(!vocalsOnly)}>
            ฟังเฉพาะเสียงร้อง
          </button>
          <button className={`btn sm ${tap ? 'on' : ''}`} onClick={() => setTap(!tap)}>
            โหมดจับจังหวะ
          </button>
          <button className="btn icon sm" title="Undo (Ctrl+Z)" disabled={!hist.length} onClick={undo}>
            <IUndo size={16} />
          </button>
          <div className="spacer" />
          <select className="input" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="draft">ฉบับร่าง</option>
            <option value="reviewed">ตรวจแล้ว</option>
            {song.status === 'published' && <option value="published">เผยแพร่</option>}
          </select>
          {dirty && <span className="badge amber">ยังไม่บันทึก</span>}
          <button className="btn primary sm" onClick={() => save()}>
            บันทึก
          </button>
        </div>
        {!loaded && <Progress value={prog} />}
        {tap && (
          <div className="col" style={{ gap: 6 }}>
            <div className="row">
              <button className={`chip ${tapUnit === 'line' ? 'on' : ''}`} onClick={() => setTapUnit('line')}>
                แตะรายบรรทัด
              </button>
              <button className={`chip ${tapUnit === 'word' ? 'on' : ''}`} onClick={() => { setTapUnit('word'); setWordIdx(0) }}>
                แตะรายคำ
              </button>
            </div>
            {tapUnit === 'line' ? (
              <button className="tap-btn" onClick={tapNow}>
                แตะ (Space) — เริ่มบรรทัด {sel + 1}: “{lines[sel]?.text?.slice(0, 40) || '—'}”
              </button>
            ) : (
              <button className="tap-btn" onClick={tapWord}>
                แตะ (Space) —{' '}
                {lines[sel]?.words?.length
                  ? wordIdx < lines[sel].words!.length
                    ? `เริ่มคำ “${lines[sel].words![wordIdx].t.trim()}” (${wordIdx + 1}/${lines[sel].words!.length})`
                    : 'จบคำสุดท้าย แล้วไปบรรทัดถัดไป'
                  : 'บรรทัดนี้ยังไม่มีการแบ่งคำ'}
              </button>
            )}
            <div className="row small muted">
              <span>
                {tapUnit === 'line'
                  ? 'เล่นเพลงแล้วกด Space/Enter ตอนที่บรรทัดเริ่ม · Backspace = จบบรรทัดก่อนหน้า ณ ตอนนี้'
                  : 'กด Space ตรงจังหวะที่แต่ละคำเริ่ม แตะครั้งสุดท้ายเมื่อคำสุดท้ายจบ — แนะนำให้ “จัดเวลารายคำ (AI)” ก่อน แล้วแตะแก้เฉพาะบรรทัดที่ยังไม่เป๊ะ'}
              </span>
              <div className="spacer" />
              <button className="btn sm" onClick={() => playFrom((lines[sel]?.start ?? 0) - 3)}>
                เล่นจาก 3 วินาทีก่อนบรรทัดนี้
              </button>
            </div>
          </div>
        )}
      </div>

      <Timeline
        duration={dur}
        tracks={tracks}
        position={pos}
        view={view}
        onView={setView}
        onSeek={(t) => engine.current?.seek(t)}
        blocks={lines.map((l) => ({ id: l.id, start: l.start, end: l.end, label: l.text, warn: !!l.needs_timing }))}
        activeBlock={lines[curIdx]?.id || lines[sel]?.id}
        onBlockClick={(id) => {
          const i = lines.findIndex((l) => l.id === id)
          setSel(i)
          playFrom(lines[i].start)
        }}
        trackHeight={56}
      />

      <div className="row wrap">
        <button
          className="btn sm primary"
          disabled={!song.assets.vocals || !lines.length || (alignJob && ['queued', 'running'].includes(alignJob.status))}
          title={!song.assets.vocals ? 'ต้องแยกเสียงร้องก่อน' : 'จับเวลาแต่ละคำจากเสียงร้องจริง (ข้อความไม่ถูกแก้)'}
          onClick={() => alignWords()}
        >
          จัดเวลารายคำ (AI)
        </button>
        <button className="btn sm" disabled={!song.assets.vocals || !lines[sel] || (alignJob && ['queued', 'running'].includes(alignJob.status))} onClick={() => alignWords([lines[sel].id])}>
          เฉพาะบรรทัดที่เลือก
        </button>
        <button className="btn sm" onClick={() => setModal('paste')}>
          วางเนื้อร้องที่มีอยู่ (จัดเวลาอัตโนมัติ)
        </button>
        <button className="btn sm" onClick={() => setModal('import')}>
          <IUpload size={14} /> นำเข้า LRC/SRT
        </button>
        <a className="btn sm" href={`/api/studio/songs/${song.id}/lyrics/export?format=lrc&timeline=master`}>
          <IDownload size={14} /> LRC
        </a>
        <a className="btn sm" href={`/api/studio/songs/${song.id}/lyrics/export?format=srt&timeline=master`}>
          <IDownload size={14} /> SRT
        </a>
        <div className="spacer" />
        <span className="small muted">เลื่อนทั้งเพลง</span>
        <input className="input mono" type="number" step={10} style={{ width: 100 }} value={offsetMs} onChange={(e) => setOffsetMs(+e.target.value)} />
        <span className="small muted">ms</span>
        <button
          className="btn sm"
          disabled={!offsetMs}
          onClick={() => {
            const d = offsetMs / 1000
            commit(lines.map((l) => ({ ...l, start: Math.max(0, l.start + d), end: Math.max(0.05, l.end + d), words: l.words ? l.words.map((w) => ({ ...w, s: Math.max(0, w.s + d), e: Math.max(0, w.e + d) })) : null })))
            setOffsetMs(0)
          }}
        >
          ใช้ offset
        </button>
      </div>
      {alignJob && ['queued', 'running'].includes(alignJob.status) && (
        <div className="card flat col" style={{ gap: 6 }}>
          <div className="small">{alignJob.status === 'queued' ? 'รอคิว…' : alignJob.message}</div>
          <Progress value={alignJob.status === 'queued' ? 0 : alignJob.progress} />
        </div>
      )}
      {lines[sel]?.words?.length ? (
        <div className="card flat" style={{ padding: 12 }}>
          <div className="row small muted" style={{ marginBottom: 8 }}>
            <span>
              คำในบรรทัด {sel + 1} ·{' '}
              {lines[sel].words_src === 'aligned' ? 'จัดเวลาโดย forced alignment' : lines[sel].words_src === 'manual' ? 'จัดเวลาด้วยมือ' : 'เวลาจาก Whisper (ประมาณ)'}
            </span>
            <div className="spacer" />
            <span className="tiny">กดคำเพื่อฟังจากคำนั้น · สีส้ม = โมเดลได้ยินไม่ชัด</span>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            {lines[sel].words!.map((w, k) => {
              const active = pos >= w.s && pos < w.e
              return (
                <button
                  key={k}
                  className={`chip ${active ? 'on' : ''}`}
                  style={!active && w.p != null && w.p < 0.25 ? { borderColor: 'var(--amber)', color: 'var(--amber-2)' } : undefined}
                  title={`${fmtTime(w.s, true)} – ${fmtTime(w.e, true)}${w.p != null ? ` · p=${w.p}` : ''}`}
                  onClick={() => {
                    setWordIdx(k)
                    playFrom(w.s - 0.3)
                  }}
                >
                  {w.t.trim()} <span className="mono tiny">{w.s.toFixed(2)}</span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
      {(trim.start > 0 || trim.end) && (
        <div className="small muted">
          เวลาในตารางเป็นเวลาของเพลงต้นฉบับ — ไฟล์ที่ตัดแล้วเริ่มที่ {fmtTime(trim.start, true)}
          {trim.end ? ` จบที่ ${fmtTime(trim.end, true)}` : ''} ระบบแปลงเวลาให้อัตโนมัติตอนเล่นและ export
        </div>
      )}

      {lines.length === 0 ? (
        <div className="empty">
          <h3>ยังไม่มีเนื้อร้อง</h3>
          <div>รันขั้น “ถอดเนื้อร้อง” วางเนื้อร้องที่มีอยู่ นำเข้า LRC/SRT หรือเพิ่มบรรทัดเอง</div>
          <button className="btn primary" onClick={() => insert(-1)}>
            <IPlus size={16} /> เพิ่มบรรทัดแรกที่ {fmtTime(pos)}
          </button>
        </div>
      ) : (
        <div className="lyr-table">
          {lines.map((l, i) => {
            const fl = (l.flags || []).filter((f) => f !== 'partially_trimmed')
            const outside = l.end <= trim.start || l.start >= trimEnd
            return (
              <div
                key={l.id}
                ref={(el) => {
                  rowRefs.current[l.id] = el
                }}
                className={`lyr-row ${i === curIdx ? 'cur' : ''} ${i === sel ? 'sel' : ''} ${fl.length ? 'flagged' : ''} ${outside ? 'trimmed' : ''}`}
                onClick={() => {
                  if (i !== sel) setWordIdx(0)
                  setSel(i)
                }}
              >
                <button className="btn icon sm ghost" title="เล่นจากบรรทัดนี้" onClick={() => playFrom(l.start)}>
                  <IPlay size={14} />
                </button>
                <TimeInput value={l.start} onChange={(v) => upd(i, { start: v, end: Math.max(v + 0.1, l.end) })} />
                <TimeInput value={l.end} onChange={(v) => upd(i, { end: Math.max(l.start + 0.1, v) })} />
                <div className="col" style={{ gap: 2 }}>
                  <input
                    className="input text-input"
                    value={l.text}
                    onChange={(e) => {
                      const nl = lines.map((x, k) => (k === i ? { ...x, text: e.target.value, words: null } : x))
                      if (!dirty) setHist((h) => [...h, lines])
                      setData({ ...data, lines: nl })
                      setDirty(true)
                    }}
                    onSelect={(e) => (caret.current[l.id] = (e.target as HTMLInputElement).selectionStart || 0)}
                  />
                  {(fl.length > 0 || outside || l.words) && (
                    <div className="row wrap tiny">
                      {l.words && (
                        <span className={`badge ${l.words_src === 'ai' ? '' : 'info'}`}>
                          {l.words_src === 'aligned' ? 'รายคำ (align)' : l.words_src === 'manual' ? 'รายคำ (มือ)' : 'รายคำ (ประมาณ)'} {l.words.length}
                        </span>
                      )}
                      {outside && <span className="badge">{flagText.trimmed}</span>}
                      {fl.map((f) => (
                        <span key={f} className="badge amber" title={l.diag ? JSON.stringify(l.diag) : undefined}>
                          {flagText[f] || f}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="row row-actions" style={{ gap: 2 }}>
                  <button className="btn sm ghost" title="แยกบรรทัดที่ตำแหน่งเคอร์เซอร์" onClick={() => split(i)}>
                    แยก
                  </button>
                  <button className="btn sm ghost" title="รวมกับบรรทัดถัดไป" disabled={i + 1 >= lines.length} onClick={() => merge(i)}>
                    รวม
                  </button>
                  <button className="btn icon sm ghost" title="แทรกบรรทัดใหม่" onClick={() => insert(i)}>
                    <IPlus size={14} />
                  </button>
                  <button className="btn icon sm ghost" title="ลบบรรทัด" onClick={() => commit(lines.filter((_, k) => k !== i))}>
                    <ITrash size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {modal === 'paste' && (
        <PasteModal
          songId={song.id}
          onClose={() => setModal(null)}
          onApply={(d) => {
            commit(d.lines, { ...d, ai_generated: false })
            setModal(null)
          }}
        />
      )}
      {modal === 'import' && (
        <ImportModal
          songId={song.id}
          onClose={() => setModal(null)}
          onApply={(d) => {
            commit(d.lines, { ...d, ai_generated: false })
            setModal(null)
          }}
        />
      )}
    </div>
  )
}

function TimeInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [txt, setTxt] = useState(fmtTime(value, true))
  useEffect(() => setTxt(fmtTime(value, true)), [value])
  return (
    <input
      className="input time-input"
      value={txt}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => {
        const v = parseTime(txt)
        if (v != null && v >= 0) onChange(v)
        else setTxt(fmtTime(value, true))
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

function PasteModal({ songId, onClose, onApply }: { songId: string; onClose: () => void; onApply: (d: Lyrics) => void }) {
  const [text, setText] = useState('')
  const [res, setRes] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal onClose={onClose} wide>
      <h2 style={{ marginBottom: 8 }}>วางเนื้อร้องที่มีอยู่</h2>
      <p className="small muted">
        หนึ่งบรรทัดต่อหนึ่งท่อน ข้อความของคุณจะถูกใช้ตามที่พิมพ์ทุกตัวอักษร ระบบเพียงหาเวลาให้โดยเทียบกับผลถอดเสียงของ AI (ใช้ได้กับภาษาไทย)
        บรรทัดที่เทียบไม่ได้จะถูกทำเครื่องหมาย “ต้องจัดเวลาเอง” ให้ใช้โหมดจับจังหวะ
      </p>
      <textarea className="input" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="วางเนื้อร้องที่นี่…" />
      {err && <ErrorBox error={err} />}
      {res && (
        <div className="note info" style={{ marginTop: 10 }}>
          {res.aligned_with_ai
            ? `จัดเวลาได้ ${res.data.lines.length - res.needs_timing}/${res.data.lines.length} บรรทัด จากผลถอดเสียง AI`
            : 'ยังไม่มีผลถอดเสียง AI จึงกระจายเวลาโดยประมาณทั้งหมด — ต้องจัดเวลาเองด้วยโหมดจับจังหวะ'}
          {res.needs_timing > 0 && ` · ${res.needs_timing} บรรทัดต้องจัดเวลาเอง`}
        </div>
      )}
      <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>
          ยกเลิก
        </button>
        {!res ? (
          <button
            className="btn primary"
            disabled={!text.trim() || busy}
            onClick={async () => {
              setBusy(true)
              try {
                setRes(await post(`/api/studio/songs/${songId}/lyrics/align`, { text }))
              } catch (e: any) {
                setErr(e.message)
              } finally {
                setBusy(false)
              }
            }}
          >
            จัดเวลา
          </button>
        ) : (
          <button className="btn primary" onClick={() => onApply(res.data)}>
            ใช้เนื้อร้องนี้ (แทนที่ในตัวแก้ไข ยังไม่บันทึก)
          </button>
        )}
      </div>
    </Modal>
  )
}

function ImportModal({ songId, onClose, onApply }: { songId: string; onClose: () => void; onApply: (d: Lyrics) => void }) {
  const [err, setErr] = useState<string | null>(null)
  return (
    <Modal onClose={onClose}>
      <h2 style={{ marginBottom: 8 }}>นำเข้า LRC / SRT</h2>
      <p className="small muted">เวลาในไฟล์ต้องอ้างอิงเพลงต้นฉบับ (ก่อนตัด) · รองรับ LRC แบบมีเวลารายคำ (&lt;mm:ss.xx&gt;)</p>
      <input
        type="file"
        accept=".lrc,.srt,text/plain"
        onChange={async (e) => {
          const f = e.target.files?.[0]
          if (!f) return
          const text = await f.text()
          const format = f.name.toLowerCase().endsWith('.srt') ? 'srt' : 'lrc'
          try {
            const r = await post(`/api/studio/songs/${songId}/lyrics/import`, { text, format })
            onApply(r.data)
          } catch (er: any) {
            setErr(er.message)
          }
        }}
      />
      {err && <ErrorBox error={err} />}
    </Modal>
  )
}
