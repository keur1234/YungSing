import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtTime } from '../lib/api'
import { audioContext } from '../lib/audio'
import { useLocalStorage } from '../lib/hooks'
import { encodeMp3 } from '../lib/mp3'
import type { MelodyNote } from '../lib/practiceScore'
import { saveFile } from '../lib/saveFile'
import { processSegment } from '../lib/takeProcess'
import type { Take } from '../lib/takes'
import {
  EQ_FLAT,
  EQ_FREQS,
  EQ_PRESETS,
  encodeWav,
  REVERB_PRESETS,
  HARMONY_VOICES,
  scaleNotes,
  voiceChain,
  type FxSettings,
  type HarmonyMode,
} from '../lib/voiceFx'
import { IPause, IPlay } from './Icons'
import { Progress, useToast } from './ui'

const DEFAULT_FX: FxSettings = {
  voice: 1,
  music: 0.8,
  guide: 0,
  reverb: 0.3,
  reverbTime: 1.1,
  reverbPre: 12,
  reverbTone: 0.5,
  echo: 0,
  echoMs: 280,
  eq: EQ_FLAT,
  harmony: 'off',
  harmLevel: 0.55,
}

const HARMONY_LABEL: Record<HarmonyMode, string> = {
  off: 'ปิด',
  up3: 'คู่ 3 บน',
  down3: 'คู่ 3 ล่าง',
  up5: 'คู่ 5 บน',
  up3down3: 'คู่ 3 บน + ล่าง',
  oct: 'ต่ำ 1 อ็อกเทฟ',
}

export interface KeyInfo {
  tonic: string
  mode: string
  correlation: number
}

interface Props {
  take: Take
  notes: MelodyNote[] // melody of the song (for auto-tune / harmony targets)
  songKey: KeyInfo | null
  music: { instrumental: AudioBuffer | null; vocals: AudioBuffer | null } | null // null: key/tempo differs
  onClose: () => void
}

interface Voice {
  pos: number
  buf: AudioBuffer
  harm: { buf: AudioBuffer; pan: number }[]
}

export default function TakeStudio({ take, notes, songKey, music, onClose }: Props) {
  const toast = useToast()
  const ctx = audioContext()
  const [fxStored, setFx] = useLocalStorage<FxSettings>('ys.takeFx', DEFAULT_FX)
  const fx = { ...DEFAULT_FX, ...fxStored } // settings saved by an older version lack new fields
  const [tune, setTune] = useLocalStorage('ys.takeTune', 0)
  const [shift, setShift] = useState(0)
  const [format, setFormat] = useLocalStorage<'mp3' | 'wav'>('ys.takeFormat', 'mp3')
  const [voice, setVoice] = useState<Voice[] | null>(null)
  const [busy, setBusy] = useState<string | null>('กำลังเตรียมเสียง…')
  const [playing, setPlaying] = useState(false)
  const first = take.segments[0]
  const lastSeg = take.segments[take.segments.length - 1]
  const range = useMemo(
    () => [Math.max(0, first.pos - 1), lastSeg.pos + lastSeg.pcm.length / take.sr + 1.5] as const,
    [first, lastSeg, take.sr],
  )
  const [pos, setPos] = useState(range[0])
  const play = useRef<{
    srcs: AudioScheduledSourceNode[]
    nodes: AudioNode[]
    at: number
    from: number
    set: (f: FxSettings) => void
    gains: GainNode[]
    harmGain: GainNode
  } | null>(null)
  const scale = useMemo(() => scaleNotes(songKey, take.key), [songKey, take.key])

  // level the take so a quiet mic is still audible next to the music
  const gain = useMemo(() => {
    const vals: number[] = []
    for (const s of take.segments) for (let i = 0; i < s.pcm.length; i += 64) vals.push(Math.abs(s.pcm[i]) / 32768)
    vals.sort((a, b) => a - b)
    const p = vals[Math.floor(vals.length * 0.98)] || 0.1
    return Math.max(0.5, Math.min(30, 0.5 / p))
  }, [take])

  // pitch processing (re-run when auto-tune / key / harmony changes)
  const harmony = fx.harmony
  useEffect(() => {
    let stop = false
    setBusy(tune || shift || harmony !== 'off' ? 'กำลังปรับระดับเสียง/สร้างเสียงประสาน…' : 'กำลังเตรียมเสียง…')
    const h = window.setTimeout(() => {
      if (stop) return
      const mk = (x: Float32Array) => {
        const b = ctx.createBuffer(1, x.length, take.sr)
        b.copyToChannel(x as Float32Array<ArrayBuffer>, 0)
        return b
      }
      const out = take.segments.map((s) => ({
        pos: s.pos,
        buf: mk(processSegment(s, take, notes, tune, shift, gain)),
        harm: HARMONY_VOICES[harmony].map((v) => ({
          buf: mk(processSegment(s, take, notes, tune, shift, gain, { steps: v.steps, semis: v.semis, scale })),
          pan: v.pan,
        })),
      }))
      if (stop) return
      setVoice(out)
      setBusy(null)
    }, 60)
    return () => {
      stop = true
      window.clearTimeout(h)
    }
  }, [take, notes, tune, shift, gain, ctx, harmony, scale])

  /** Build music + voice (+ harmony) + effects into `dest`, from buffer position `from`, at context time `when`. */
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
    const harmGain = c.createGain()
    harmGain.gain.value = f.harmLevel
    harmGain.connect(chain.input)
    const startAt = (b: AudioBuffer, pos: number, node: AudioNode, lag = 0) => {
      if (pos + b.duration <= from) return
      const s = c.createBufferSource()
      s.buffer = b
      s.connect(node)
      s.start(when + Math.max(0, pos - from) + lag, Math.max(0, from - pos))
      srcs.push(s)
    }
    for (const v of voice || []) {
      startAt(v.buf, v.pos, chain.input)
      v.harm.forEach((h, k) => {
        const p = c.createStereoPanner()
        p.pan.value = h.pan
        p.connect(harmGain)
        startAt(h.buf, v.pos, p, 0.012 * (k + 1)) // a few ms late, like a second singer
      })
    }
    return { srcs, set: chain.set, gains, harmGain }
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
    play.current = { srcs: g.srcs, nodes: [bus], at, from, set: g.set, gains: g.gains, harmGain: g.harmGain }
    setPlaying(true)
  }

  // live mix changes
  const fxKey = JSON.stringify(fx)
  useEffect(() => {
    const p = play.current
    if (!p) return
    p.set(fx)
    if (p.gains[0]) p.gains[0].gain.value = fx.music
    if (p.gains[1]) p.gains[1].gain.value = fx.guide
    p.harmGain.gain.value = fx.harmLevel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxKey])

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

  const [saving, setSaving] = useState<string | null>(null)
  const exportFile = async () => {
    if (!voice) return
    setSaving('กำลังผสมเสียง…')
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
      const blob =
        format === 'mp3'
          ? await encodeMp3(buf, 192, (p) => setSaving(`กำลังทำ MP3… ${Math.round(p * 100)}%`))
          : encodeWav(buf)
      setSaving('กำลังบันทึก…')
      const name = `YoungSing-${take.title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 40).trim()}-${take.createdAt.slice(0, 10)}.${format}`
      toast(await saveFile(blob, name), 'ok')
    } catch (e: any) {
      toast(`บันทึกไฟล์ไม่สำเร็จ: ${e.message || e}`, 'error')
    } finally {
      setSaving(null)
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
          <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            {REVERB_PRESETS.map((r) => (
              <button
                key={r.name}
                className={`chip ${fx.reverbTime === r.time && fx.reverbPre === r.pre && fx.reverbTone === r.tone ? 'on' : ''}`}
                onClick={() => upd({ reverbTime: r.time, reverbPre: r.pre, reverbTone: r.tone })}
              >
                {r.name}
              </button>
            ))}
          </div>
          <Slider label="ความยาวเสียงก้อง" value={fx.reverbTime} min={0.3} max={5} step={0.1} show={`${fx.reverbTime.toFixed(1)} วิ`} onChange={(v) => upd({ reverbTime: v })} />
          <Slider label="ระยะก่อนก้อง (Pre-delay)" value={fx.reverbPre} min={0} max={120} step={1} show={`${fx.reverbPre} ms`} onChange={(v) => upd({ reverbPre: v })} title="เว้นช่วงสั้น ๆ ก่อนเสียงก้อง ทำให้คำร้องชัดขึ้น" />
          <Slider label="ความสว่างเสียงก้อง" value={fx.reverbTone} min={0} max={1} step={0.01} show={fx.reverbTone < 0.35 ? 'ทุ้ม' : fx.reverbTone > 0.7 ? 'ใส' : 'กลาง'} onChange={(v) => upd({ reverbTone: v })} />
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
        <div className="fx-wide">
          <div className="row small" style={{ marginBottom: 6 }}>
            <span>เสียงประสาน (Harmony)</span>
            <span className="spacer" />
            <span className="tiny muted">{scale ? `ตามสเกลเพลง ${songKey?.tonic} ${songKey?.mode === 'minor' ? 'minor' : 'major'}` : 'ระยะคงที่ (ไม่รู้คีย์เพลงชัด)'}</span>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {(Object.keys(HARMONY_LABEL) as HarmonyMode[]).map((m) => (
              <button key={m} className={`chip ${fx.harmony === m ? 'on' : ''}`} onClick={() => upd({ harmony: m })}>
                {HARMONY_LABEL[m]}
              </button>
            ))}
          </div>
          {fx.harmony !== 'off' && (
            <Slider label="ความดังเสียงประสาน" value={fx.harmLevel} show={pct(fx.harmLevel)} onChange={(v) => upd({ harmLevel: v })} />
          )}
        </div>
        <div className="fx-wide">
          <div className="row small" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
            <span>EQ 16 แบนด์ (เสียงร้อง)</span>
            <span className="spacer" />
            {EQ_PRESETS.map((p) => (
              <button key={p.name} className={`chip ${JSON.stringify(fx.eq) === JSON.stringify(p.gains) ? 'on' : ''}`} onClick={() => upd({ eq: p.gains })}>
                {p.name}
              </button>
            ))}
          </div>
          <div className="eq16">
            {EQ_FREQS.map((f, i) => (
              <label key={f} className="eq-band" title={`${f} Hz`}>
                <span className="tiny mono">{fx.eq[i] > 0 ? `+${fx.eq[i]}` : fx.eq[i]}</span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={fx.eq[i]}
                  onChange={(e) => upd({ eq: fx.eq.map((g, k) => (k === i ? +e.target.value : g)) })}
                  onDoubleClick={() => upd({ eq: fx.eq.map((g, k) => (k === i ? 0 : g)) })}
                  aria-label={`EQ ${f} Hz`}
                />
                <span className="tiny muted">{f >= 1000 ? `${f / 1000}k` : f}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
      {saving && (
        <div style={{ marginTop: 10 }}>
          <div className="tiny muted">{saving}</div>
          <Progress value={null} />
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14, flexWrap: 'wrap', gap: 8 }}>
        <button className="btn ghost" onClick={() => setFx(DEFAULT_FX)}>
          รีเซ็ตเอฟเฟกต์
        </button>
        <div className="row" style={{ gap: 4 }}>
          <button className={`chip ${format === 'mp3' ? 'on' : ''}`} onClick={() => setFormat('mp3')} title="ไฟล์เล็ก ส่ง LINE ได้สะดวก (192 kbps)">
            MP3
          </button>
          <button className={`chip ${format === 'wav' ? 'on' : ''}`} onClick={() => setFormat('wav')} title="คุณภาพเต็ม ไฟล์ใหญ่ (~10 MB/นาที)">
            WAV
          </button>
        </div>
        <button className="btn" disabled={!voice || !!saving} onClick={exportFile}>
          {saving ? 'กำลังบันทึก…' : `บันทึกเป็นไฟล์ ${format.toUpperCase()}`}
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
