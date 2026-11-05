/**
 * Voice effects for listening back to a practice take: pitch (auto-tune / key shift),
 * reverb, echo, and WAV export. All local, Web Audio + plain TypeScript.
 */

/**
 * TD-PSOLA pitch shifting with a known pitch track: cut the voice into two-period grains around
 * pitch marks and lay them out again closer together (higher) or further apart (lower).
 * Duration and timing stay the same, so the take stays in sync with the music.
 * `f0At(i)` = Hz at sample i (0 = unvoiced), `ratioAt(i)` = pitch ratio wanted there.
 */
export function psola(x: Float32Array, sr: number, f0At: (i: number) => number, ratioAt: (i: number) => number): Float32Array {
  const N = x.length
  const marks: number[] = []
  const periods: number[] = []
  const voiced: boolean[] = []
  let i = 0
  while (i < N) {
    const f = f0At(i)
    if (f > 0) {
      // marks exactly one period apart are pitch-synchronous with each other, which is what
      // the overlap-add needs (snapping them to waveform peaks jumps between peaks of rich voices)
      // whole-sample period: with ratio 1 the output grid then lands exactly on the marks (identity)
      const P = Math.max(16, Math.round(sr / f))
      marks.push(i)
      periods.push(P)
      voiced.push(true)
      i += P
    } else {
      marks.push(i)
      periods.push(Math.round(sr * 0.01))
      voiced.push(false)
      i += Math.round(sr * 0.01)
    }
  }
  const out = new Float32Array(N)
  const wsum = new Float32Array(N)
  let s = marks[0] ?? 0
  let k = 0
  while (s < N && marks.length) {
    while (k + 1 < marks.length && Math.abs(marks[k + 1] - s) <= Math.abs(marks[k] - s)) k++
    const P = periods[k]
    const ratio = voiced[k] ? ratioAt(marks[k]) : 1
    const L = Math.max(16, Math.round(P))
    const c = marks[k]
    const so = Math.round(s)
    for (let j = -L; j <= L; j++) {
      const a = c + j
      const o = so + j
      if (a < 0 || a >= N || o < 0 || o >= N) continue
      const w = 0.5 + 0.5 * Math.cos((Math.PI * j) / L)
      out[o] += x[a] * w
      wsum[o] += w
    }
    s += P / ratio
  }
  for (let o = 0; o < N; o++) out[o] = wsum[o] > 0.05 ? out[o] / Math.max(wsum[o], 0.5) : 0
  return out
}

/**
 * Synthetic room impulse response: a few early reflections, then decaying stereo noise.
 * `seconds` = RT60 (time to fall 60 dB), `preMs` = gap before the reverb starts (keeps words clear),
 * `tone` 0..1 = dark (soft walls) … bright (hard plate); high frequencies always die first.
 */
export function reverbIR(ctx: BaseAudioContext, seconds: number, preMs = 12, tone = 0.5): AudioBuffer {
  const sr = ctx.sampleRate
  const pre = Math.round((preMs / 1000) * sr)
  const len = pre + Math.round(sr * seconds)
  const ir = ctx.createBuffer(2, len, sr)
  const k = 6.9 / seconds // amplitude falls 60 dB over `seconds`
  const lp0 = 0.25 + 0.7 * tone // one-pole low-pass coefficient at the start of the tail
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c)
    let lp = 0
    let seed = 1234 + c * 777
    for (let i = pre; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const n = seed / 2 ** 31 - 1
      const t = (i - pre) / sr
      lp += (n - lp) * Math.max(0.05, lp0 * Math.exp(-t * 1.5 / seconds))
      d[i] = lp * Math.exp(-k * t) * 0.6
    }
    // early reflections: walls a few metres away, slightly different per ear
    for (const [ms, g] of [[7, 0.5], [13, 0.35], [21, 0.28], [29 + c * 4, 0.2]]) {
      const j = pre + Math.round((ms / 1000) * sr * Math.min(1.5, 0.6 + seconds / 3))
      if (j < len) d[j] += g * (c ? -1 : 1) * (0.4 + tone * 0.6)
    }
  }
  return ir
}

/** One-tap reverb rooms; each sets length, pre-delay and tone (all adjustable afterwards). */
export const REVERB_PRESETS: { name: string; time: number; pre: number; tone: number }[] = [
  { name: 'ห้องเล็ก', time: 0.6, pre: 4, tone: 0.55 },
  { name: 'ห้องนั่งเล่น', time: 1.1, pre: 12, tone: 0.5 },
  { name: 'คาราโอเกะ', time: 1.6, pre: 18, tone: 0.6 },
  { name: 'ฮอลล์', time: 2.6, pre: 28, tone: 0.45 },
  { name: 'โบสถ์', time: 4.2, pre: 45, tone: 0.35 },
  { name: 'เพลท (สตูดิโอ)', time: 1.8, pre: 0, tone: 0.85 },
]

export type HarmonyMode = 'off' | 'up3' | 'down3' | 'up5' | 'up3down3' | 'oct'

export interface FxSettings {
  voice: number // 0..2
  music: number // 0..1
  guide: number // 0..1
  reverb: number // 0..1 wet
  room?: 'room' | 'hall' // older saved settings; replaced by the three below
  reverbTime: number // seconds (RT60)
  reverbPre: number // ms
  reverbTone: number // 0 dark .. 1 bright
  echo: number // 0..1 wet
  echoMs: number
  eq: number[] // dB per EQ_FREQS band, −12..+12
  harmony: HarmonyMode
  harmLevel: number // 0..1
}


/** 16 bands, 2/3 octave apart. */
export const EQ_FREQS = [20, 32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12500, 16000]
export const EQ_FLAT = EQ_FREQS.map(() => 0)
export const EQ_PRESETS: { name: string; gains: number[] }[] = [
  { name: 'แบน', gains: EQ_FLAT },
  { name: 'เสียงใส', gains: [-4, -3, -2, -1, 0, -1, -2, -1, 0, 1, 2, 3, 3, 3, 2, 1] },
  { name: 'อบอุ่น', gains: [0, 0, 1, 2, 3, 3, 2, 1, 0, 0, -1, -2, -2, -3, -3, -3] },
  { name: 'ลดเสียงอู้', gains: [-6, -5, -4, -3, -3, -4, -4, -2, 0, 0, 1, 1, 1, 0, 0, 0] },
  { name: 'ลดเสียงแหลมบาด', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -3, -4, -3, -2, -2] },
  { name: 'วิทยุ', gains: [-12, -12, -12, -12, -10, -6, 0, 3, 4, 4, 3, 0, -6, -12, -12, -12] },
]

/** Harmony voices for a mode, as diatonic steps from the melody note (chromatic semitones if the key is unknown). */
export const HARMONY_VOICES: Record<HarmonyMode, { steps: number; semis: number; pan: number }[]> = {
  off: [],
  up3: [{ steps: 2, semis: 4, pan: 0.3 }],
  down3: [{ steps: -2, semis: -3, pan: -0.3 }],
  up5: [{ steps: 4, semis: 7, pan: 0.3 }],
  up3down3: [
    { steps: 2, semis: 4, pan: 0.4 },
    { steps: -2, semis: -3, pan: -0.4 },
  ],
  oct: [{ steps: -7, semis: -12, pan: 0 }],
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const MINOR = [0, 2, 3, 5, 7, 8, 10]

/** The song's scale as sorted MIDI notes (null when the key is too uncertain to harmonise diatonically). */
export function scaleNotes(key: { tonic: string; mode: string; correlation: number } | null, keyShift: number): number[] | null {
  if (!key || key.correlation < 0.5) return null
  const tonic = NAMES.indexOf(key.tonic)
  if (tonic < 0) return null
  const degs = key.mode === 'minor' ? MINOR : MAJOR
  const out: number[] = []
  for (let o = -1; o < 11; o++) for (const d of degs) out.push(12 * o + tonic + keyShift + d)
  return out.sort((a, b) => a - b)
}

/** Interval (semitones) from `base` to the harmony note `steps` scale degrees away. */
export function harmonyInterval(base: number, steps: number, semis: number, scale: number[] | null): number {
  if (!scale) return semis
  let i = 0
  for (let k = 1; k < scale.length; k++) if (Math.abs(scale[k] - base) < Math.abs(scale[i] - base)) i = k
  const j = Math.max(0, Math.min(scale.length - 1, i + steps))
  return scale[j] - scale[i]
}

/** Voice bus → compressor → dry + reverb + echo. Returns the input node and a setter. */
export function voiceChain(ctx: BaseAudioContext, out: AudioNode, fx: FxSettings) {
  const input = ctx.createGain()
  // 16-band EQ: shelves at the ends, peaking bands (Q ≈ 2.1 for 2/3-octave spacing) between
  const eq = EQ_FREQS.map((f, i) => {
    const b = ctx.createBiquadFilter()
    b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking'
    b.frequency.value = f
    b.Q.value = 2.1
    return b
  })
  let node: AudioNode = input
  for (const b of eq) node = node.connect(b)
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -24
  comp.ratio.value = 3
  comp.attack.value = 0.005
  comp.release.value = 0.15
  const level = ctx.createGain()
  node.connect(comp).connect(level)
  const dry = ctx.createGain()
  level.connect(dry).connect(out)
  const conv = ctx.createConvolver()
  conv.buffer = reverbIR(ctx, fx.reverbTime, fx.reverbPre, fx.reverbTone)
  const wet = ctx.createGain()
  level.connect(conv).connect(wet).connect(out)
  const delay = ctx.createDelay(1.5)
  const fb = ctx.createGain()
  const tone = ctx.createBiquadFilter()
  tone.type = 'lowpass'
  tone.frequency.value = 3500
  const echo = ctx.createGain()
  level.connect(delay)
  delay.connect(tone).connect(fb).connect(delay)
  tone.connect(echo).connect(out)
  let irKey = `${fx.reverbTime}|${fx.reverbPre}|${fx.reverbTone}`
  let irTimer: number | null = null
  const set = (f: FxSettings) => {
    eq.forEach((b, i) => (b.gain.value = f.eq?.[i] ?? 0))
    level.gain.value = f.voice
    dry.gain.value = 1 - f.reverb * 0.35
    wet.gain.value = f.reverb * 0.9
    echo.gain.value = f.echo * 0.7
    fb.gain.value = 0.25 + f.echo * 0.2
    delay.delayTime.value = f.echoMs / 1000
    const key = `${f.reverbTime}|${f.reverbPre}|${f.reverbTone}`
    if (key !== irKey) {
      irKey = key
      // rebuilding the room is cheap, but not on every pixel of a slider drag
      if (irTimer != null) clearTimeout(irTimer)
      const apply = () => (conv.buffer = reverbIR(ctx, f.reverbTime, f.reverbPre, f.reverbTone))
      if (typeof window === 'undefined' || ctx instanceof OfflineAudioContext) apply()
      else irTimer = window.setTimeout(apply, 120)
    }
  }
  set(fx)
  return { input, set }
}

/** 16-bit PCM WAV. */
export function encodeWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels
  const n = buf.length
  const b = new ArrayBuffer(44 + n * ch * 2)
  const v = new DataView(b)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + n * ch * 2, true)
  w(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, ch, true)
  v.setUint32(24, buf.sampleRate, true)
  v.setUint32(28, buf.sampleRate * ch * 2, true)
  v.setUint16(32, ch * 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, n * ch * 2, true)
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c))
  let o = 44
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      v.setInt16(o, Math.max(-1, Math.min(1, data[c][i])) * 32767, true)
      o += 2
    }
  return new Blob([b], { type: 'audio/wav' })
}
