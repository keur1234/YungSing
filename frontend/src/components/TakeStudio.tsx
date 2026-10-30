import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtTime } from '../lib/api'
import { audioContext } from '../lib/audio'
import { useLocalStorage } from '../lib/hooks'
import { noteAt, type MelodyNote } from '../lib/practiceScore'
import { saveFile } from '../lib/saveFile'
import type { Take, TakeSegment } from '../lib/takes'
import { encodeWav, psola, voiceChain, type FxSettings } from '../lib/voiceFx'
import { IPause, IPlay } from './Icons'
import { Progress, useToast } from './ui'

const DEFAULT_FX: FxSettings = { voice: 1, music: 0.8, guide: 0, reverb: 0.3, room: 'room', echo: 0, echoMs: 280 }

interface Props {
  take: Take
  notes: MelodyNote[] // melody of the song (for auto-tune targets)
  music: { instrumental: AudioBuffer | null; vocals: AudioBuffer | null } | null // null: key/tempo differs
  onClose: () => void
}

/** Pitch-process one segment: auto-tune toward the melody (+ optional key shift for the voice). */
function processSegment(seg: TakeSegment, take: Take, notes: MelodyNote[], tune: number, shift: number, gain: number): Float32Array {
  const x = new Float32Array(seg.pcm.length)
  for (let i = 0; i < x.length; i++) x[i] = (seg.pcm[i] / 32768) * gain
  if (!tune && !shift) return x
  const sr = take.sr
  const { t: ft, m: fm } = take.frames
  const songT = (i: number) => (seg.pos + i / sr) * take.tempo
  const midiAt = (i: number) => {
    const t = songT(i)
    let lo = 0
    let hi = ft.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (ft[mid] < t) lo = mid + 1
      else hi = mid
    }
    const j = lo > 0 && Math.abs(ft[lo - 1] - t) < Math.abs(ft[lo] - t) ? lo - 1 : lo
    return ft.length && Math.abs(ft[j] - t) < 0.02 ? fm[j] : NaN
  }
  let corrS = 0
  let lastI = 0
  // retune speed: gentle at low strength, snappy ("robot") at 100 %
  const tau = 0.006 + 0.09 * (1 - tune)
  return psola(
    x,
    sr,
    (i) => {
      const m = midiAt(i)
      return isNaN(m) ? 0 : 440 * 2 ** ((m - 69) / 12)
    },
    (i) => {
      const m = midiAt(i)
      let corr = 0
      if (!isNaN(m) && tune > 0) {
        const n = noteAt(notes, songT(i))
        let target = n ? n.midi + take.key : Math.round(m)
        target += 12 * Math.round((m - target) / 12) // keep the singer's octave
        corr = (target - m) * tune
      }
      const dt = (i - lastI) / sr
      lastI = i
      corrS += (corr - corrS) * Math.min(1, dt / tau)
      return 2 ** ((shift + corrS) / 12)
    },
  )
}

export default function TakeStudio({ take, notes, music, onClose }: Props) {
  const toast = useToast()
  const ctx = audioContext()
  const [fx, setFx] = useLocalStorage<FxSettings>('ys.takeFx', DEFAULT_FX)
  const [tune, setTune] = useLocalStorage('ys.takeTune', 0)
  const [shift, setShift] = useState(0)
  const [voice, setVoice] = useState<{ pos: number; buf: AudioBuffer }[] | null>(null)
  const [busy, setBusy] = useState<string | null>('กำลังเตรียมเสียง…')
  const [playing, setPlaying] = useState(false)
  const first = take.segments[0]
  const lastSeg = take.segments[take.segments.length - 1]
  const range = useMemo(
    () => [Math.max(0, first.pos - 1), lastSeg.pos + lastSeg.pcm.length / take.sr + 1.5] as const,
    [first, lastSeg, take.sr],
  )
  const [pos, setPos] = useState(range[0])
  const play = useRef<{ srcs: AudioScheduledSourceNode[]; nodes: AudioNode[]; at: number; from: number; set: (f: FxSettings) => void; gains: GainNode[] } | null>(null)

  // level the take so a quiet mic is still audible next to the music
  const gain = useMemo(() => {
    const vals: number[] = []
    for (const s of take.segments) for (let i = 0; i < s.pcm.length; i += 64) vals.push(Math.abs(s.pcm[i]) / 32768)
    vals.sort((a, b) => a - b)
    const p = vals[Math.floor(vals.length * 0.98)] || 0.1
    return Math.max(0.5, Math.min(30, 0.5 / p))
  }, [take])

  // pitch processing (re-run when auto-tune / key changes)
  useEffect(() => {
    let stop = false
    setBusy(tune || shift ? 'กำลังปรับระดับเสียง…' : 'กำลังเตรียมเสียง…')
    const h = window.setTimeout(() => {
      if (stop) return
      const out = take.segments.map((s) => {
        const x = processSegment(s, take, notes, tune, shift, gain)
        const b = ctx.createBuffer(1, x.length, take.sr)
        b.copyToChannel(x as Float32Array<ArrayBuffer>, 0)
        return { pos: s.pos, buf: b }
      })
      if (stop) return
      setVoice(out)
      setBusy(null)
    }, 60)
    return () => {
      stop = true
      window.clearTimeout(h)
    }
  }, [take, notes, tune, shift, gain, ctx])

  /** Build music + voice + effects into `dest`, starting at buffer position `from`, at context time `when`. */
  const build = (c: BaseAudioContext, dest: AudioNode, from: number, when: number, f: FxSettings) => {
    const srcs: AudioScheduledSourceNode[] = []
    const gains: GainNode[] = []
    const add = (buf: AudioBuffer | null, level: number) => {
      const g = c.createGain()
      g.gain.value = level
      g.connect(dest)
      gains.push(g)
      if (!buf || from >= buf.duration) return
      const s = c.createBufferSource()
      s.buffer = buf
      s.connect(g)
      s.start(when, from)
      srcs.push(s)
    }
    add(music?.instrumental ?? null, f.music)
    add(music?.vocals ?? null, f.guide)
    const chain = voiceChain(c, dest, f)
    for (const v of voice || []) {
      const end = v.pos + v.buf.duration
      if (end <= from) continue
      const s = c.createBufferSource()
      s.buffer = v.buf
      s.connect(chain.input)
      s.start(when + Math.max(0, v.pos - from), Math.max(0, from - v.pos))
      srcs.push(s)
    }
    return { srcs, set: chain.set, gains }
  }

  const stopPlay = () => {
    const p = play.current
    if (!p) return
    for (const s of p.srcs) {
      try {
        s.stop()
      } catch {
        /* not started */
      }
    }
    for (const n of p.nodes) n.disconnect()
    play.current = null
    setPlaying(false)
  }

  const startPlay = async (from = pos) => {
    stopPlay()
    if (!voice) return
    if (ctx.state === 'suspended') await ctx.resume()
    const bus = ctx.createGain()
    bus.connect(ctx.destination)
    const at = ctx.currentTime + 0.08
    const g = build(ctx, bus, from, at, fx)
    play.current = { srcs: g.srcs, nodes: [bus], at, from, set: g.set, gains: g.gains }
    setPlaying(true)
  }

  // live mix changes
  useEffect(() => {
    const p = play.current
    if (!p) return
    p.set(fx)
    if (p.gains[0]) p.gains[0].gain.value = fx.music
    if (p.gains[1]) p.gains[1].gain.value = fx.guide
  }, [fx])

  // restart from the same place when the processed voice changes
  useEffect(() => {
    if (play.current && voice) startPlay(play.current.from + (ctx.currentTime - play.current.at))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice])

  useEffect(() => {
    const id = window.setInterval(() => {
      const p = play.current
      if (!p) return
      const now = p.from + Math.max(0, ctx.currentTime - p.at)
      if (now >= range[1]) {
        stopPlay()
        setPos(range[0])
      } else setPos(now)
    }, 100)
    return () => {
      window.clearInterval(id)
      stopPlay()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range])

  const [saving, setSaving] = useState(false)
  const exportWav = async () => {
    if (!voice) return
    setSaving(true)
    try {
      const sr = 44100
      const len = Math.ceil((range[1] - range[0]) * sr)
      const off = new OfflineAudioContext(2, len, sr)
      build(off, off.destination, range[0], 0, fx)
      const buf = await off.startRendering()
      // keep the mix from clipping
      let peak = 0
      for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) peak = Math.max(peak, Math.abs(v))
      if (peak > 0.98) for (let c = 0; c < buf.numberOfChannels; c++) buf.getChannelData(c).forEach((v, i, a) => (a[i] = (v * 0.98) / peak))
      const name = `YoungSing-${take.title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 40).trim()}-${take.createdAt.slice(0, 10)}.wav`
      const where = await saveFile(encodeWav(buf), name)
      toast(where, 'ok')
    } catch (e: any) {
      toast(`บันทึกไฟล์ไม่สำเร็จ: ${e.message || e}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  const upd = (p: Partial<FxSettings>) => setFx({ ...fx, ...p })
  const pct = (v: number) => `${Math.round(v * 100)}%`
  return (
    <div className="take-studio">
      <h2 style={{ marginBottom: 2 }}>ฟังเสียงที่อัด</h2>
      <div className="muted small" style={{ marginBottom: 14 }}>
        {take.title} · {new Date(take.createdAt).toLocaleString('th-TH')} · {take.seconds} วินาที
        {take.score != null ? ` · คะแนน ${Math.round(take.score)}` : ''}
      </div>
      {!music && (
        <div className="note" style={{ marginBottom: 10 }}>
          เสียงนี้อัดด้วยคีย์/ความเร็วอื่น (คีย์ {take.key > 0 ? '+' : ''}
          {take.key}, {take.tempo.toFixed(2)}x) — เปลี่ยนคีย์/ความเร็วให้ตรงก่อนเพื่อฟังพร้อมดนตรี ตอนนี้เล่นเฉพาะเสียงร้อง
        </div>
      )}
      <div className="row" style={{ gap: 12, marginBottom: 12 }}>
        <button className="big-play" style={{ width: 52, height: 52 }} disabled={!voice} onClick={() => (playing ? stopPlay() : startPlay())}>
          {playing ? <IPause size={22} /> : <IPlay size={22} />}
        </button>
        <div style={{ flex: 1 }}>
          <input
            type="range"
            min={range[0]}
            max={range[1]}
            step={0.1}
            value={pos}
            style={{ width: '100%' }}
            onChange={(e) => {
              const v = +e.target.value
              setPos(v)
              if (playing) startPlay(v)
            }}
            aria-label="ตำแหน่ง"
          />
          <div className="row tiny mono muted">
            <span>{fmtTime(pos * take.tempo)}</span>
            <div className="spacer" />
            <span>{fmtTime(range[1] * take.tempo)}</span>
          </div>
        </div>
      </div>
      {busy && (
        <div style={{ marginBottom: 10 }}>
          <div className="tiny muted">{busy}</div>
          <Progress value={null} />
        </div>
      )}
      <div className="fx-grid">
        <Slider label="เสียงคุณ" value={fx.voice} max={2} show={pct(fx.voice)} onChange={(v) => upd({ voice: v })} />
        <Slider label="ดนตรี" value={fx.music} show={pct(fx.music)} onChange={(v) => upd({ music: v })} disabled={!music} />
        <Slider label="เสียงร้องไกด์" value={fx.guide} show={pct(fx.guide)} onChange={(v) => upd({ guide: v })} disabled={!music} />
        <div>
          <Slider label="Reverb (เสียงก้องห้อง)" value={fx.reverb} show={pct(fx.reverb)} onChange={(v) => upd({ reverb: v })} />
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            <button className={`chip ${fx.room === 'room' ? 'on' : ''}`} onClick={() => upd({ room: 'room' })}>
              ห้อง
            </button>
            <button className={`chip ${fx.room === 'hall' ? 'on' : ''}`} onClick={() => upd({ room: 'hall' })}>
              ฮอลล์
            </button>
          </div>
        </div>
        <div>
          <Slider label="Echo (เสียงสะท้อน)" value={fx.echo} show={pct(fx.echo)} onChange={(v) => upd({ echo: v })} />
          <Slider label="ระยะ Echo" value={fx.echoMs} min={100} max={500} step={10} show={`${fx.echoMs} ms`} onChange={(v) => upd({ echoMs: v })} />
        </div>
        <div>
          <Slider
            label="Pitch: แก้เสียงเพี้ยน (Auto-tune)"
            value={tune}
            show={tune ? pct(tune) : 'ปิด'}
            onChange={setTune}
            title="ดึงเสียงร้องเข้าหาโน้ตของเพลง — 100% จะได้เสียงแบบหุ่นยนต์"
          />
          <div className="row small" style={{ gap: 6, marginTop: 6 }}>
            <span className="muted">Pitch: คีย์เสียงร้อง</span>
            <button className="btn icon sm ghost" onClick={() => setShift(Math.max(-12, shift - 1))}>
              −
            </button>
            <span className="mono">{shift > 0 ? `+${shift}` : shift}</span>
            <button className="btn icon sm ghost" onClick={() => setShift(Math.min(12, shift + 1))}>
              +
            </button>
          </div>
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
        <button className="btn ghost" onClick={() => setFx(DEFAULT_FX)}>
          รีเซ็ตเอฟเฟกต์
        </button>
        <button className="btn" disabled={!voice || saving} onClick={exportWav}>
          {saving ? 'กำลังบันทึก…' : 'บันทึกเป็นไฟล์ (WAV)'}
        </button>
        <button className="btn primary" onClick={onClose}>
          ปิด
        </button>
      </div>
    </div>
  )
}

function Slider(p: {
  label: string
  value: number
  onChange: (v: number) => void
  show: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  title?: string
}) {
  return (
    <label className="fx-slider" title={p.title}>
      <span className="row small">
        <span>{p.label}</span>
        <span className="spacer" />
        <span className="mono muted">{p.show}</span>
      </span>
      <input
        type="range"
        min={p.min ?? 0}
        max={p.max ?? 1}
        step={p.step ?? 0.01}
        value={p.value}
        disabled={p.disabled}
        onChange={(e) => p.onChange(+e.target.value)}
      />
    </label>
  )
}
