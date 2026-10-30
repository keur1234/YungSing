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

export interface FxSettings {
  voice: number // 0..2
  music: number // 0..1
  guide: number // 0..1
  reverb: number // 0..1 wet
  room: 'room' | 'hall'
  echo: number // 0..1 wet
  echoMs: number
}

export const ROOM_SECONDS = { room: 1.1, hall: 2.6 }

/** Voice bus → compressor → dry + reverb + echo. Returns the input node and a setter. */
export function voiceChain(ctx: BaseAudioContext, out: AudioNode, fx: FxSettings) {
  const input = ctx.createGain()
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -24
  comp.ratio.value = 3
  comp.attack.value = 0.005
  comp.release.value = 0.15
  const level = ctx.createGain()
  input.connect(comp).connect(level)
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
