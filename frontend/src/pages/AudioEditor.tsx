import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IAlert, IPause, IPlay, IRedo, IUndo } from '../components/Icons'
import Timeline from '../components/Timeline'
import { ErrorBox, Loading, Progress, useToast } from '../components/ui'
import { fmtTime, get, parseTime, post, put } from '../lib/api'
import { dbToGain, StemEngine } from '../lib/audio'
import { isTyping } from '../lib/hooks'

interface Params {
  trim_start: number
  trim_end: number | null
  vocal_gain_db: number
  inst_gain_db: number
  fade_in: number
  fade_out: number
  eq: { low: number; mid: number; high: number }
  normalize: boolean
  target_lufs: number
  limiter: boolean
}

const STEMS = ['vocals', 'instrumental'] as const

/** Non-destructive editor: params are previewed live with Web Audio, saved as a draft,
 * and rendered by the worker into NEW playback files. Sources are never modified. */
export default function AudioEditor({ song, onRendered }: { song: any; onRendered: () => void }) {
  const toast = useToast()
  const dur: number = song.duration
  const ready = song.assets.vocals && song.assets.instrumental
  const [p, setP] = useState<Params | null>(null)
  const [defaults, setDefaults] = useState<Params | null>(null)
  const [rendered, setRendered] = useState<Params | null>(null)
  const [undo, setUndo] = useState<Params[]>([])
  const [redo, setRedo] = useState<Params[]>([])
  const [dirty, setDirty] = useState(false)
  const [lyr, setLyr] = useState<any[]>([])
  const [err, setErr] = useState<string | null>(null)
  const engine = useRef<StemEngine | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [prog, setProg] = useState<number | null>(null)
  const [pos, setPos] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [bypass, setBypass] = useState(false)
  const [sel, setSel] = useState<[number, number] | null>(null)
  const [loop, setLoop] = useState(false)
  const [view, setView] = useState<[number, number]>([0, dur])
  const [peaks, setPeaks] = useState<Record<string, number[]>>({})
  const [renderJob, setRenderJob] = useState<any>(null)
  const pRef = useRef<Params | null>(null)
  pRef.current = p
  const bypassRef = useRef(bypass)
  bypassRef.current = bypass

  useEffect(() => {
    get(`/api/studio/songs/${song.id}/edit`)
      .then((d) => {
        setP(d.params)
        setDefaults({ ...d.defaults, trim_end: null })
        setRendered(d.rendered_params)
        setUndo(d.history || [])
      })
      .catch((e) => setErr(e.message))
    get(`/api/studio/songs/${song.id}/lyrics`).then((d) => setLyr(d.data.lines || [])).catch(() => {})
  }, [song.id])

  useEffect(() => {
    if (!ready) return
    const e = new StemEngine([...STEMS], true)
    engine.current = e
    const ac = new AbortController()
    Promise.all(STEMS.map((n) => get(`/api/studio/songs/${song.id}/peaks/${n}`).then((x) => [n, x] as const))).then((r) => setPeaks(Object.fromEntries(r)))
    e.load({ vocals: `/api/studio/songs/${song.id}/audio/vocals.flac`, instrumental: `/api/studio/songs/${song.id}/audio/instrumental.flac` }, setProg, ac.signal)
      .then(() => setLoaded(true))
      .catch((x) => x.name !== 'AbortError' && setErr(x.message))
    let raf = 0
    const tick = () => {
      const position = e.position
      setPos(position)
      setPlaying(e.playing)
      // fade/trim preview is evaluated against the audio clock position
      const q = pRef.current
      if (q) {
        const a = q.trim_start
        const b = q.trim_end ?? dur
        let g = 1
        if (!bypassRef.current) {
          if (position < a || position > b) g = 0
          else {
            if (q.fade_in > 0 && position < a + q.fade_in) g = Math.min(g, (position - a) / q.fade_in)
            if (q.fade_out > 0 && position > b - q.fade_out) g = Math.min(g, (b - position) / q.fade_out)
          }
        }
        for (const n of STEMS) e.stems.get(n)!.fx!.fade.gain.setTargetAtTime(Math.max(0, g), e.ctx.currentTime, 0.015)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      ac.abort()
      cancelAnimationFrame(raf)
      e.destroy()
    }
  }, [song.id, ready, dur])

  // live preview of gain + EQ
  useEffect(() => {
    const e = engine.current
    if (!e || !p) return
    for (const n of STEMS) {
      const fx = e.stems.get(n)!.fx!
      const t = e.ctx.currentTime
      const g = bypass ? 0 : n === 'vocals' ? p.vocal_gain_db : p.inst_gain_db
      fx.input.gain.setTargetAtTime(dbToGain(g), t, 0.02)
      fx.low.gain.setTargetAtTime(bypass ? 0 : p.eq.low, t, 0.02)
      fx.mid.gain.setTargetAtTime(bypass ? 0 : p.eq.mid, t, 0.02)
      fx.high.gain.setTargetAtTime(bypass ? 0 : p.eq.high, t, 0.02)
    }
  }, [p, bypass, loaded])

  useEffect(() => {
    engine.current?.setLoop(loop && sel ? sel : null)
  }, [loop, sel])

  const change = useCallback((np: Params) => {
    setP((cur) => {
      if (cur) {
        setUndo((u) => [...u.slice(-99), cur])
        setRedo([])
      }
      return np
    })
    setDirty(true)
  }, [])
  // coalesce rapid slider moves into one undo step
  const lastEdit = useRef(0)
  const tweak = (np: Params) => {
    const now = performance.now()
    if (now - lastEdit.current < 600) {
      setP(np)
      setDirty(true)
    } else change(np)
    lastEdit.current = now
  }

  const doUndo = () => {
    if (!undo.length || !p) return
    setRedo((r) => [...r, p])
    setP(undo[undo.length - 1])
    setUndo(undo.slice(0, -1))
    setDirty(true)
  }
  const doRedo = () => {
    if (!redo.length || !p) return
    setUndo((u) => [...u, p])
    setP(redo[redo.length - 1])
    setRedo(redo.slice(0, -1))
    setDirty(true)
  }
  const save = async () => {
    if (!p) return
    try {
      const d = await put(`/api/studio/songs/${song.id}/edit`, { params: p, history: undo.slice(-50) })
      setP(d.params)
      setDirty(false)
      toast('บันทึก draft แล้ว', 'ok')
      return d
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  const render = async () => {
    const d = await save()
    if (!d) return
    try {
      const j = await post(`/api/studio/songs/${song.id}/edit/render`)
      setRenderJob(j)
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  useEffect(() => {
    if (!renderJob || ['done', 'failed', 'canceled'].includes(renderJob.status)) {
      if (renderJob?.status === 'done') {
        toast('Render เสร็จแล้ว — ไฟล์สำหรับเล่นถูกอัปเดต', 'ok')
        setRendered(renderJob.result?.params || null)
        onRendered()
      }
      return
    }
    const h = window.setTimeout(() => get(`/api/jobs/${renderJob.id}`).then(setRenderJob), 700)
    return () => window.clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderJob])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) doRedo()
        else doUndo()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        doRedo()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        save()
      } else if (e.key === ' ' && !e.ctrlKey) {
        e.preventDefault()
        if (playing) engine.current?.pause()
        else engine.current?.play()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const trimEnd = p ? p.trim_end ?? dur : dur
  const trimInfo = useMemo(() => {
    if (!p) return { cut: 0, partial: 0 }
    let cut = 0
    let partial = 0
    for (const l of lyr) {
      if (l.end <= p.trim_start || l.start >= trimEnd) cut++
      else if (l.start < p.trim_start || l.end > trimEnd) partial++
    }
    return { cut, partial }
  }, [lyr, p, trimEnd])

  const tracks = useMemo(
    () => [
      { name: 'เสียงร้อง', color: '#ffc35a', peaks: peaks.vocals || null },
      { name: 'ดนตรี', color: '#7cb4ff', peaks: peaks.instrumental || null },
    ],
    [peaks],
  )

  if (!ready) return <div className="note info">ยังไม่มีไฟล์ที่แยกแล้ว — ต้องแยกเสียงก่อนจึงจะแก้ไขได้</div>
  if (err) return <ErrorBox error={err} />
  if (!p || !defaults) return <Loading />

  const num = (k: keyof Params, v: number) => tweak({ ...p, [k]: v })
  const changedSinceRender = rendered ? JSON.stringify({ ...rendered }) !== JSON.stringify(p) : true

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="sticky-bar row wrap">
        <button className="big-play" style={{ width: 46, height: 46 }} disabled={!loaded} onClick={() => (playing ? engine.current?.pause() : engine.current?.play())}>
          {playing ? <IPause size={20} /> : <IPlay size={20} />}
        </button>
        <span className="mono small">
          {fmtTime(pos, true)} / {fmtTime(dur)}
        </span>
        <div className="ctl-group" style={{ background: 'var(--surface)' }}>
          <button className={`btn sm ${!bypass ? 'on' : 'ghost'}`} onClick={() => setBypass(false)}>
            หลังปรับ
          </button>
          <button className={`btn sm ${bypass ? 'on' : 'ghost'}`} onClick={() => setBypass(true)}>
            ก่อนปรับ
          </button>
        </div>
        <button className="btn icon sm" title="Undo (Ctrl+Z)" disabled={!undo.length} onClick={doUndo}>
          <IUndo size={16} />
        </button>
        <button className="btn icon sm" title="Redo (Ctrl+Y)" disabled={!redo.length} onClick={doRedo}>
          <IRedo size={16} />
        </button>
        <button className="btn sm" onClick={() => change({ ...defaults })}>
          Reset
        </button>
        <div className="spacer" />
        {dirty && <span className="badge amber">ยังไม่บันทึก</span>}
        <button className="btn sm" onClick={save} disabled={!dirty}>
          บันทึก draft
        </button>
        <button className="btn primary sm" onClick={render} disabled={renderJob && ['queued', 'running'].includes(renderJob.status)}>
          Render ไฟล์ใหม่
        </button>
      </div>
      {!loaded && (
        <div>
          <div className="small muted">กำลังโหลดเสียง…</div>
          <Progress value={prog} />
        </div>
      )}
      {renderJob && ['queued', 'running'].includes(renderJob.status) && (
        <div className="card flat col" style={{ gap: 6 }}>
          <div className="small">Render: {renderJob.message}</div>
          <Progress value={renderJob.progress} />
        </div>
      )}
      {renderJob?.status === 'failed' && <ErrorBox error={renderJob.error} />}
      {!changedSinceRender && <div className="small muted">ไฟล์สำหรับเล่นปัจจุบันตรงกับค่าการแก้ไขนี้แล้ว</div>}

      <Timeline
        duration={dur}
        tracks={tracks}
        position={pos}
        view={view}
        onView={setView}
        onSeek={(t) => engine.current?.seek(t)}
        selection={sel}
        onSelect={setSel}
        trim={[p.trim_start, trimEnd]}
        onTrim={([a, b]) => tweak({ ...p, trim_start: +a.toFixed(3), trim_end: b >= dur - 0.01 ? null : +b.toFixed(3) })}
        fades={[p.fade_in, p.fade_out]}
        blocks={lyr.map((l) => ({ id: l.id, start: l.start, end: l.end, label: l.text, warn: l.end <= p.trim_start || l.start >= trimEnd }))}
      />
      <div className="row wrap small">
        <span className="muted">ช่วงที่เลือก: {sel ? `${fmtTime(sel[0], true)} – ${fmtTime(sel[1], true)}` : 'ลากบน waveform เพื่อเลือก'}</span>
        <button className={`btn sm ${loop ? 'on' : ''}`} disabled={!sel} onClick={() => setLoop(!loop)}>
          ฟังวนช่วงที่เลือก
        </button>
        <button className="btn sm" disabled={!sel} onClick={() => sel && change({ ...p, trim_start: +sel[0].toFixed(3), trim_end: sel[1] >= dur - 0.01 ? null : +sel[1].toFixed(3) })}>
          ตัดให้เหลือช่วงที่เลือก
        </button>
        <button className="btn sm" onClick={() => change({ ...p, trim_start: +pos.toFixed(3) })}>
          ตั้งจุดเริ่มที่ playhead
        </button>
        <button className="btn sm" onClick={() => change({ ...p, trim_end: +pos.toFixed(3) })}>
          ตั้งจุดจบที่ playhead
        </button>
      </div>
      {(trimInfo.cut > 0 || trimInfo.partial > 0) && (
        <div className="note">
          <IAlert size={18} />
          <div>
            การตัดนี้จะทำให้เนื้อร้อง {trimInfo.cut} บรรทัดหายไป{trimInfo.partial ? ` และ ${trimInfo.partial} บรรทัดถูกตัดบางส่วน` : ''} — เวลาของบรรทัดที่เหลือจะถูกแปลงให้ตรงกับไฟล์ใหม่อัตโนมัติ
            (เวลาต้นฉบับเก็บไว้บน timeline ของต้นฉบับ ไม่คลาดสะสม)
          </div>
        </div>
      )}

      <div className="grid2">
        <div className="card col">
          <h3 style={{ margin: 0 }}>ตัดต้น/ท้าย และ Fade</h3>
          <TimeField label="เริ่ม" value={p.trim_start} onChange={(v) => change({ ...p, trim_start: Math.max(0, Math.min(v, trimEnd - 1)) })} />
          <TimeField label="จบ" value={trimEnd} onChange={(v) => change({ ...p, trim_end: v >= dur - 0.01 ? null : Math.max(p.trim_start + 1, Math.min(v, dur)) })} />
          <Slider label="Fade in" unit="s" min={0} max={15} step={0.1} value={p.fade_in} onChange={(v) => num('fade_in', v)} />
          <Slider label="Fade out" unit="s" min={0} max={15} step={0.1} value={p.fade_out} onChange={(v) => num('fade_out', v)} />
          <div className="small muted">ความยาวหลังตัด: {fmtTime(trimEnd - p.trim_start, true)}</div>
        </div>
        <div className="card col">
          <h3 style={{ margin: 0 }}>ระดับเสียง</h3>
          <Slider label="เสียงร้อง (ไกด์)" unit="dB" min={-30} max={6} step={0.5} value={p.vocal_gain_db} onChange={(v) => num('vocal_gain_db', v)} />
          <Slider label="ดนตรี" unit="dB" min={-24} max={6} step={0.5} value={p.inst_gain_db} onChange={(v) => num('inst_gain_db', v)} />
          <label className="row small">
            <input type="checkbox" checked={p.normalize} onChange={(e) => change({ ...p, normalize: e.target.checked })} /> Normalize ความดัง (EBU R128)
          </label>
          {p.normalize && <Slider label="เป้าหมาย" unit="LUFS" min={-24} max={-8} step={1} value={p.target_lufs} onChange={(v) => num('target_lufs', v)} />}
          <label className="row small">
            <input type="checkbox" checked={p.limiter} onChange={(e) => change({ ...p, limiter: e.target.checked })} /> Limiter (−1 dBFS) กันเสียงแตก
          </label>
          <div className="tiny muted">Normalize/Limiter มีผลตอน render (ไม่แสดงในพรีวิวสด)</div>
        </div>
        <div className="card col">
          <h3 style={{ margin: 0 }}>EQ พื้นฐาน (ใช้กับทั้งสอง stem)</h3>
          <Slider label="ต่ำ 120 Hz" unit="dB" min={-12} max={12} step={0.5} value={p.eq.low} onChange={(v) => tweak({ ...p, eq: { ...p.eq, low: v } })} />
          <Slider label="กลาง 1.5 kHz" unit="dB" min={-12} max={12} step={0.5} value={p.eq.mid} onChange={(v) => tweak({ ...p, eq: { ...p.eq, mid: v } })} />
          <Slider label="สูง 6 kHz" unit="dB" min={-12} max={12} step={0.5} value={p.eq.high} onChange={(v) => tweak({ ...p, eq: { ...p.eq, high: v } })} />
        </div>
      </div>
      <div className="tiny muted">คีย์ลัด: Space เล่น/หยุด · Ctrl+Z / Ctrl+Y undo/redo · Ctrl+S บันทึก draft</div>
    </div>
  )
}

function Slider({ label, unit, min, max, step, value, onChange }: { label: string; unit: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span className="row">
        <span style={{ flex: 1 }}>{label}</span>
        <span className="mono">
          {value > 0 && unit === 'dB' ? '+' : ''}
          {value} {unit}
        </span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
    </label>
  )
}

function TimeField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [txt, setTxt] = useState(fmtTime(value, true))
  useEffect(() => setTxt(fmtTime(value, true)), [value])
  return (
    <label className="row small">
      <span style={{ width: 40 }} className="muted">
        {label}
      </span>
      <input
        className="input mono"
        style={{ width: 120 }}
        value={txt}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={() => {
          const v = parseTime(txt)
          if (v != null) onChange(v)
          else setTxt(fmtTime(value, true))
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  )
}
