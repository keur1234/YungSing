/**
 * Practice-mode bench (not part of the app bundle). Run in a browser on the Vite dev server:
 *   const b = await import('/src/test/practiceBench.ts'); await b.runBench()
 *
 * Synthesises a melody (phrases, long notes, vibrato, loud/soft phrases) as the "original",
 * then synthetic singers. Each take goes through the real YIN AudioWorklet in an
 * OfflineAudioContext, then the old fixed gate vs the VoiceTracker, then Scorer + analyze().
 */
import { PitchInput, hzToMidi, type PitchFrame } from '../lib/pitchDetect'
import { Scorer, noteAt, type MelodyNote, type Reference } from '../lib/practiceScore'
import { VoiceTracker } from '../lib/voiceTrack'

const SR = 48000
const HOP = 0.02

interface Melody {
  notes: (MelodyNote & { vib: boolean; gain: number })[]
  duration: number
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

function makeMelody(): Melody {
  const r = rng(7)
  const notes: Melody['notes'] = []
  let t = 1.0
  const scale = [57, 59, 61, 62, 64, 66, 68, 69] // A major, A3..A4
  for (let ph = 0; ph < 10; ph++) {
    const gain = ph % 4 === 3 ? 1.0 : ph % 2 ? 0.55 : 0.3 // verse soft, chorus loud
    const len = 4 + Math.floor(r() * 4)
    for (let i = 0; i < len; i++) {
      const long = i === len - 1 || r() < 0.15
      const d = long ? 0.9 + r() * 0.6 : 0.25 + r() * 0.2
      const m = scale[Math.floor(r() * scale.length)]
      notes.push({ s: t, e: t + d, midi: m, note: m, vib: long && r() < 0.7, gain })
      t += d + 0.04
    }
    t += 0.8 + r() * 0.6 // breath / interlude
  }
  return { notes, duration: t + 1 }
}

interface Singer {
  late?: number // s, entry delay at phrase starts
  sustain?: number // fraction of long notes actually held
  wobble?: number // cents of slow drift on long notes
  vibrato?: boolean
  flat?: boolean // same loudness on every phrase
  detune?: number // cents
  noise?: number // room noise RMS
  bumps?: boolean // mic handling thumps + clicks in the gaps
  level?: number // overall mic level
  exact?: boolean // a loudspeaker playing the original (guide bleed): same vibrato phase, no human jitter
  delay?: number // s, whole take arrives this much later (uncalibrated latency)
}

/** Harmonic "voice" following the melody, plus room noise / bumps. */
function synth(mel: Melody, s: Singer, seed: number): Float32Array {
  const r = rng(seed)
  const n = Math.ceil(mel.duration * SR)
  const out = new Float32Array(n)
  let ph = 0
  for (let k = 0; k < mel.notes.length; k++) {
    const nt = mel.notes[k]
    const phraseStart = k === 0 || nt.s - mel.notes[k - 1].e > 0.3
    const s0 = nt.s + (phraseStart ? s.late || 0 : 0)
    const long = nt.e - nt.s > 0.8
    const e0 = long && s.sustain != null ? nt.s + (nt.e - nt.s) * s.sustain : nt.e
    const gain = (s.flat ? 0.5 : nt.gain) * (s.level ?? 0.25)
    const wph = r() * 6.28
    // a person's vibrato has its own rate and phase on every note; a loudspeaker copies the record
    const vRate = s.exact ? 5.6 : 5 + r() * 1.2
    const vPh = s.exact ? 0 : r() * 6.28
    let walk = 0
    const d0 = Math.round((s.delay || 0) * SR)
    for (let i = Math.floor(s0 * SR); i < Math.floor(e0 * SR) && i + d0 < n; i++) {
      const t = i / SR
      const into = t - s0
      if (!s.exact && i % 480 === 0) walk = Math.max(-6, Math.min(6, walk + (r() - 0.5) * 3)) // small human pitch drift
      let cents = (s.detune || 0) + walk + (long && s.wobble ? s.wobble * Math.sin(2 * Math.PI * 0.9 * into + wph) : 0)
      if (s.vibrato && nt.vib && into > 0.25) cents += 40 * Math.sin(2 * Math.PI * vRate * into + vPh)
      const f = 440 * 2 ** ((nt.midi - 69 + cents / 100) / 12)
      ph += (2 * Math.PI * f) / SR
      const env = Math.min(1, into / 0.03, (e0 - t) / 0.04)
      let v = 0
      for (let h = 1; h <= 8; h++) v += Math.sin(ph * h) / (h * 1.3)
      out[i + d0] += v * gain * env * 0.5
    }
  }
  if (s.noise) {
    let lp = 0
    for (let i = 0; i < n; i++) {
      lp += ((r() * 2 - 1) - lp) * 0.2 // fan/room hum-ish noise
      out[i] += lp * s.noise * 3
    }
  }
  if (s.bumps) {
    // in every gap between phrases: a low thump (mic handling) and a click train
    for (let k = 1; k < mel.notes.length; k++) {
      const gs = mel.notes[k - 1].e
      if (mel.notes[k].s - gs < 0.5) continue
      const a = Math.floor((gs + 0.15) * SR)
      for (let i = 0; i < 0.12 * SR; i++) out[a + i] += 0.35 * Math.sin((2 * Math.PI * 85 * i) / SR) * Math.exp(-i / (0.04 * SR))
      const b = Math.floor((gs + 0.4) * SR)
      for (let c = 0; c < 4; c++) for (let i = 0; i < 60; i++) out[b + c * 900 + i] += (r() * 2 - 1) * 0.4
    }
  }
  return out
}

async function detect(take: Float32Array): Promise<PitchFrame[]> {
  const ctx = new OfflineAudioContext(1, take.length, SR)
  const buf = ctx.createBuffer(1, take.length, SR)
  buf.copyToChannel(take as Float32Array<ArrayBuffer>, 0)
  const pin = new PitchInput(ctx as unknown as AudioContext)
  const frames: PitchFrame[] = []
  pin.onFrame = (f) => frames.push(f)
  await pin.startBuffer(buf, 0)
  await ctx.startRendering()
  await new Promise((r) => setTimeout(r, 50)) // last port messages
  return frames
}

function reference(mel: Melody): Reference {
  const n = Math.ceil(mel.duration / HOP)
  const contour: (number | null)[] = new Array(n).fill(null)
  const vocalDb = new Float32Array(n).fill(-90)
  for (const nt of mel.notes)
    for (let i = Math.ceil(nt.s / HOP); i * HOP < nt.e; i++) {
      const into = i * HOP - nt.s
      contour[i] = nt.midi + (nt.vib && into > 0.25 ? 0.4 * Math.sin(2 * Math.PI * 5.6 * into) : 0)
      vocalDb[i] = 20 * Math.log10(nt.gain * 0.25) - 3
    }
  return { contour, hop: HOP, vocalDb }
}

/** How clean is a voice line: false voice in gaps, wild frames on notes, frame-to-frame jitter. */
function lineStats(mel: Melody, track: { t: number; m: number | null }[]) {
  let gapV = 0
  let gapN = 0
  let wild = 0
  let onN = 0
  let jit = 0
  let jitN = 0
  let prev: number | null = null
  for (const f of track) {
    const nt = noteAt(mel.notes, f.t)
    if (!nt) {
      // only real gaps (breaths / interludes), not the release of the note just sung
      const prevNote = mel.notes.filter((n) => n.e < f.t).pop()
      const next = mel.notes.find((n) => n.s > f.t)
      if (prevNote && f.t - prevNote.e < 0.12) continue
      if (next && prevNote && next.s - prevNote.e < 0.3) continue
      gapN++
      if (f.m != null) gapV++
    } else if (f.m != null) {
      onN++
      const d = f.m - nt.midi
      if (Math.abs(d - 12 * Math.round(d / 12)) > 1 || Math.abs(d) > 1.5) wild++
    }
    if (f.m != null && prev != null) {
      jit += Math.abs(f.m - prev)
      jitN++
    }
    prev = f.m
  }
  const pct = (a: number, b: number) => Math.round((a / Math.max(1, b)) * 1000) / 10
  return { falseVoiceInGaps: `${pct(gapV, gapN)}%`, wildFramesOnNotes: `${pct(wild, onN)}%`, jitterCents: Math.round((jit / Math.max(1, jitN)) * 100) }
}

function score(mel: Melody, track: { t: number; m: number | null; db: number }[]) {
  const sc = new Scorer(mel.notes, { tolerance: 0.5, octaveFree: true, hop: 512 / SR, ref: reference(mel) })
  for (const f of track) sc.add(f.t, f.m, f.db)
  const sum = sc.summary()
  const sk = sc.analyze()
  return {
    score: sum.score,
    skills: Object.fromEntries(Object.entries(sk).map(([k, v]) => [k, `${v.score ?? '—'} | ${v.value}`])),
    bleed: sc.bleed(),
  }
}

/** Where do bad frames come from? (time since gap/note start, deviation) */
export async function diagnose(name: 'bumps' | 'wobbly' | 'quiet') {
  const mel = makeMelody()
  const s: Singer =
    name === 'bumps'
      ? { vibrato: true, noise: 0.012, bumps: true }
      : name === 'quiet'
        ? { vibrato: true, noise: 0.008, bumps: true, level: 0.08 }
        : { wobble: 45, noise: 0.004 }
  const frames = await detect(synth(mel, s, 11))
  const tr = new VoiceTracker()
  const out = frames.flatMap((f) => tr.push(f))
  const bad: string[] = []
  const byT = new Map(frames.map((f) => [f.t, f]))
  for (const v of out) {
    if (v.midi == null) continue
    const nt = noteAt(mel.notes, v.t)
    if (!nt) {
      const p = mel.notes.filter((n) => n.e < v.t).pop()
      const nx = mel.notes.find((n) => n.s > v.t)
      if (p && nx && nx.s - p.e >= 0.3 && v.t - p.e >= 0.12) bad.push(`gap+${(v.t - p.e).toFixed(2)} m=${v.midi.toFixed(1)}`)
    } else {
      const d = v.midi - nt.midi
      if (Math.abs(d - 12 * Math.round(d / 12)) > 1 || Math.abs(d) > 1.5) {
        const i = mel.notes.findIndex((n) => n.s === nt.s)
        const f = byT.get(v.t)
        bad.push(
          `note+${(v.t - nt.s).toFixed(3)} d=${d.toFixed(2)} raw=${f && f.f0 ? (hzToMidi(f.f0) - nt.midi).toFixed(1) : '-'} cl=${f?.clarity.toFixed(2)} db=${v.db.toFixed(0)} gain=${mel.notes[i].gain} step=${i ? nt.midi - mel.notes[i - 1].midi : '-'}`,
        )
      }
    }
  }
  return { n: bad.length, sample: bad.slice(0, 40) }
}

/** A synthetic take for a real song (its extracted melody), as a WAV blob URL for __ysPractice.startTestInput. */
export function songTake(notes: MelodyNote[], singer: Singer = { vibrato: true, noise: 0.006, bumps: true }, secs = 40): string {
  const end = notes.find((n) => n.s > secs)?.s ?? secs
  const mel: Melody = { notes: notes.filter((n) => n.e < end).map((n) => ({ ...n, vib: n.e - n.s > 0.8, gain: 0.6 })), duration: end + 0.5 }
  const pcm = synth(mel, singer, 3)
  const b = new ArrayBuffer(44 + pcm.length * 2)
  const v = new DataView(b)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVEfmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, SR, true)
  v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true)
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }))
}

/** Auto-calibration: beeps → known delay (+ room noise) → mic input. Should measure the delay. */
export async function calibBench(delayS = 0.137, noise = 0.01) {
  const { audioContext } = await import('../lib/audio')
  const { measureLatency } = await import('../lib/calibrate')
  const ctx = audioContext()
  const out = ctx.createGain()
  const d = ctx.createDelay(1)
  d.delayTime.value = delayS
  const mix = ctx.createGain()
  out.connect(d).connect(mix)
  // room noise into the "mic"
  const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
  nb.getChannelData(0).forEach((_, i, a) => (a[i] = (Math.random() * 2 - 1) * noise))
  const ns = ctx.createBufferSource()
  ns.buffer = nb
  ns.loop = true
  ns.connect(mix)
  ns.start()
  const pin = new PitchInput(ctx)
  await pin.startNode(mix)
  try {
    return await measureLatency(ctx, pin, { out, reportedS: 0 })
  } finally {
    ns.stop()
    pin.destroy()
  }
}

/** Pitch effects: detuned voice → auto-tune 100 % / shift +3 → measure what comes out. */
export async function fxBench() {
  const { psola } = await import('../lib/voiceFx')
  const mel = makeMelody()
  mel.notes = mel.notes.slice(0, 20)
  mel.duration = mel.notes[mel.notes.length - 1].e + 0.5
  const x = synth(mel, { detune: 40 }, 5) // sung 40 cents sharp
  const frames = await detect(x)
  const tr = new VoiceTracker()
  const vf = frames.flatMap((f) => tr.push(f))
  const ft = vf.map((v) => v.t)
  const fm = vf.map((v) => v.midi ?? NaN)
  const midiAt = (i: number) => {
    const t = i / SR
    let lo = 0
    let hi = ft.length - 1
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (ft[m] < t) lo = m + 1
      else hi = m
    }
    return Math.abs(ft[lo] - t) < 0.02 ? fm[lo] : NaN
  }
  const f0At = (i: number) => (isNaN(midiAt(i)) ? 0 : 440 * 2 ** ((midiAt(i) - 69) / 12))
  const measure = async (y: Float32Array) => {
    const fr = await detect(y)
    const cents: number[] = []
    for (const f of fr) {
      const n = noteAt(mel.notes, f.t)
      if (!n || f.f0 <= 0 || f.clarity < 0.8 || f.t < n.s + 0.06 || f.t > n.e - 0.06) continue
      cents.push((hzToMidi(f.f0) - n.midi) * 100)
    }
    cents.sort((a, b) => a - b)
    return { medianCents: Math.round(cents[cents.length >> 1]), frames: cents.length }
  }
  const ident = psola(x, SR, f0At, () => 1)
  let err = 0
  let pow = 0
  for (let i = SR; i < x.length - SR; i++) {
    err += (ident[i] - x[i]) ** 2
    pow += x[i] ** 2
  }
  const tuned = psola(x, SR, f0At, (i) => {
    const m = midiAt(i)
    const n = noteAt(mel.notes, i / SR)
    return isNaN(m) || !n ? 1 : 2 ** ((n.midi - m) / 12)
  })
  const up3 = psola(x, SR, f0At, () => 2 ** (3 / 12))
  return {
    input: await measure(x),
    autotune100: await measure(tuned),
    shiftPlus3: await measure(up3),
    identitySnrDb: Math.round(10 * Math.log10(pow / Math.max(err, 1e-12))),
  }
}

/** Harmony: a voice singing the melody → "3rd above" / "3rd above+below" in A major → are the new notes on the scale? */
export async function harmonyBench() {
  const { processSegment } = await import('../lib/takeProcess')
  const { scaleNotes, harmonyInterval } = await import('../lib/voiceFx')
  const mel = makeMelody()
  mel.notes = mel.notes.slice(0, 24)
  mel.duration = mel.notes[mel.notes.length - 1].e + 0.5
  const x = synth(mel, { vibrato: true }, 9)
  const frames = await detect(x)
  const tr = new VoiceTracker()
  const vf = frames.flatMap((f) => tr.push(f))
  const pcm = new Int16Array(x.length)
  x.forEach((v, i) => (pcm[i] = Math.max(-1, Math.min(1, v)) * 32767))
  const take = {
    id: 't', songId: 's', title: 't', createdAt: '', score: null, key: 0, tempo: 1, sr: SR, seconds: 0,
    segments: [{ pos: 0, pcm }],
    frames: { t: Float32Array.from(vf.map((v) => v.t)), m: Float32Array.from(vf.map((v) => v.midi ?? NaN)) },
  }
  const scale = scaleNotes({ tonic: 'A', mode: 'major', correlation: 0.9 }, 0)!
  const out: Record<string, unknown> = {}
  for (const [name, steps] of [['third_above', 2], ['third_below', -2], ['fifth_above', 4]] as const) {
    const y = processSegment(take.segments[0], take, mel.notes, 0, 0, 1, { steps, semis: 0, scale })
    const fr = await detect(y)
    let ok = 0
    let n = 0
    const errs: number[] = []
    for (const nt of mel.notes) {
      const want = nt.midi + harmonyInterval(nt.midi, steps, 0, scale)
      const vals = fr
        .filter((f) => f.t > nt.s + 0.08 && f.t < nt.e - 0.06 && f.f0 > 0 && f.clarity > 0.8)
        .map((f) => hzToMidi(f.f0))
      if (vals.length < 5) continue
      vals.sort((a, b) => a - b)
      const med = vals[vals.length >> 1]
      n++
      errs.push(Math.round((med - want) * 100))
      if (Math.abs(med - want) < 0.35) ok++
    }
    out[name] = { notesOnTarget: `${ok}/${n}`, medianErrCents: errs.sort((a, b) => a - b)[errs.length >> 1] }
  }
  return out
}

/** EQ: gain of single tones through the voice chain for a preset, relative to flat. */
export async function eqBench() {
  const { voiceChain, EQ_PRESETS, EQ_FLAT } = await import('../lib/voiceFx')
  const level = async (freq: number, eq: number[]) => {
    const off = new OfflineAudioContext(1, SR, SR)
    const o = off.createOscillator()
    o.frequency.value = freq
    const g = off.createGain()
    g.gain.value = 0.05 // quiet, so the compressor stays out of the way
    const ch = voiceChain(off, off.destination, { voice: 1, music: 0, guide: 0, reverb: 0, reverbTime: 1.1, reverbPre: 12, reverbTone: 0.5, echo: 0, echoMs: 300, eq, harmony: 'off', harmLevel: 0 })
    o.connect(g).connect(ch.input)
    o.start()
    const b = await off.startRendering()
    const d = b.getChannelData(0)
    let p = 0
    for (let i = SR / 2; i < SR; i++) p += d[i] * d[i]
    return 10 * Math.log10(p / (SR / 2))
  }
  const res: Record<string, string> = {}
  const radio = EQ_PRESETS.find((p) => p.name === 'วิทยุ')!.gains
  for (const f of [80, 1250, 8000]) res[`radio_${f}Hz`] = `${(await level(f, radio)) - (await level(f, EQ_FLAT)) > 0 ? '+' : ''}${((await level(f, radio)) - (await level(f, EQ_FLAT))).toFixed(1)} dB`
  const boost = EQ_FLAT.map((_, i) => (i === 9 ? 12 : 0))
  res.band1250_plus12 = `${((await level(1250, boost)) - (await level(1250, EQ_FLAT))).toFixed(1)} dB`
  return res
}

/** MP3: encode 3 s of A4 and decode it back. */
export async function mp3Bench() {
  const { encodeMp3 } = await import('../lib/mp3')
  const off = new OfflineAudioContext(2, SR * 3, SR)
  const b = off.createBuffer(2, SR * 3, SR)
  for (let c = 0; c < 2; c++) b.getChannelData(c).forEach((_, i, a) => (a[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / SR)))
  const t0 = performance.now()
  const blob = await encodeMp3(b, 192)
  const ms = Math.round(performance.now() - t0)
  const dec = await new AudioContext().decodeAudioData(await blob.arrayBuffer())
  const d = dec.getChannelData(0)
  let zc = 0
  for (let i = SR; i < SR * 2; i++) if (d[i - 1] < 0 && d[i] >= 0) zc++
  return { bytes: blob.size, encodeMs: ms, decodedSeconds: +dec.duration.toFixed(2), freqHz: zc, type: blob.type }
}

export async function runBench() {
  const mel = makeMelody()
  const singers: Record<string, Singer> = {
    good_quiet_room: { vibrato: true, noise: 0.002 },
    good_noisy_room_bumps: { vibrato: true, noise: 0.012, bumps: true },
    late_short_flat: { late: 0.22, sustain: 0.5, flat: true, noise: 0.004 },
    wobbly_no_vibrato: { wobble: 45, noise: 0.004 },
    quiet_singer_noisy_room: { vibrato: true, noise: 0.008, bumps: true, level: 0.08 },
    guide_bleed: { exact: true, vibrato: true, noise: 0.004 },
    guide_bleed_60ms_uncalibrated: { exact: true, vibrato: true, noise: 0.004, delay: 0.06 },
  }
  const out: Record<string, unknown> = { notes: mel.notes.length, seconds: Math.round(mel.duration) }
  for (const [name, s] of Object.entries(singers)) {
    const frames = await detect(synth(mel, s, 11))
    const old = frames.map((f) => ({
      t: f.t,
      m: f.f0 > 0 && f.clarity > 0.8 && f.rms > 0.008 ? hzToMidi(f.f0) : null,
      db: 20 * Math.log10(Math.max(f.rms, 1e-6)),
    }))
    const tr = new VoiceTracker()
    const neu = frames.flatMap((f) => tr.push(f)).map((v) => ({ t: v.t, m: v.midi, db: v.db }))
    out[name] = {
      frames: `${frames.length} → ${neu.length}`,
      before: { line: lineStats(mel, old), ...score(mel, old) },
      after: { line: lineStats(mel, neu), ...score(mel, neu) },
    }
  }
  return out
}
