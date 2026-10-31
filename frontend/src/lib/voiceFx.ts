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

/** Synthetic room impulse response: decaying stereo noise, darker in the tail. */
export function reverbIR(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.round(ctx.sampleRate * seconds)
  const ir = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c)
    let lp = 0
    let seed = 1234 + c * 777
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const n = seed / 2 ** 31 - 1
      const t = i / len
      lp += (n - lp) * (0.9 - 0.75 * t) // high frequencies die first
      const pre = i < ctx.sampleRate * 0.012 ? 0 : 1 // a short pre-delay keeps the voice clear
      d[i] = lp * pre * Math.pow(1 - t, 3.2)
    }
  }
  return ir
}

export type HarmonyMode = 'off' | 'up3' | 'down3' | 'up5' | 'up3down3' | 'oct'

export interface FxSettings {
  voice: number // 0..2
  music: number // 0..1
  guide: number // 0..1
  reverb: number // 0..1 wet
  room: 'room' | 'hall'
  echo: number // 0..1 wet
  echoMs: number
  eq: number[] // dB per EQ_FREQS band, −12..+12
  harmony: HarmonyMode
  harmLevel: number // 0..1
}

export const ROOM_SECONDS = { room: 1.1, hall: 2.6 }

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
  conv.buffer = reverbIR(ctx, ROOM_SECONDS[fx.room])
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
  let room = fx.room
  const set = (f: FxSettings) => {
    eq.forEach((b, i) => (b.gain.value = f.eq?.[i] ?? 0))
    level.gain.value = f.voice
    dry.gain.value = 1 - f.reverb * 0.35
    wet.gain.value = f.reverb * 0.9
    echo.gain.value = f.echo * 0.7
    fb.gain.value = 0.25 + f.echo * 0.2
    delay.delayTime.value = f.echoMs / 1000
    if (f.room !== room) {
      room = f.room
      conv.buffer = reverbIR(ctx, ROOM_SECONDS[f.room])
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
