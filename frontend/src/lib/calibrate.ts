/**
 * Automatic mic latency measurement for Practice mode.
 *
 * Plays short beeps at known AudioContext times and finds them in the raw mic input
 * (PitchInput tap). Beep scheduled at T is heard at T + output latency and reaches the
 * graph at T + output + input latency — exactly the delay the scorer must undo, so
 *   calibration = measured − (reported output latency + reported input latency).
 * Speaker → mic (no headphones) measures the hardware precisely; with headphones the
 * singer claps / says "ta" on each beep, which adds their own timing (usually < 30 ms).
 */
import type { PitchInput } from './pitchDetect'

export interface LatencyResult {
  totalMs: number // measured output + input delay
  calibMs: number // what to add on top of the browser-reported latencies
  spreadMs: number // inter-quartile range of the beeps (consistency)
  found: number
  beeps: number
}

const BEEPS = 8
const GAP = 0.55

export async function measureLatency(
  ctx: AudioContext,
  input: PitchInput,
  opts: { out?: AudioNode; reportedS?: number; signal?: AbortSignal } = {},
): Promise<LatencyResult> {
  if (ctx.state === 'suspended') await ctx.resume()
  const chunks: { t0: number; x: Float32Array }[] = []
  const prev = input.onPcm
  input.onPcm = (t0, x) => chunks.push({ t0, x })
  input.tap(true)
  const out = opts.out ?? ctx.destination
  const start = ctx.currentTime + 0.5
  const times: number[] = []
  for (let i = 0; i < BEEPS; i++) {
    const T = start + i * GAP
    const osc = ctx.createOscillator()
    osc.frequency.value = 1500
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, T)
    g.gain.linearRampToValueAtTime(0.6, T + 0.002)
    g.gain.setValueAtTime(0.6, T + 0.03)
    g.gain.linearRampToValueAtTime(0, T + 0.034)
    osc.connect(g).connect(out)
    osc.start(T)
    osc.stop(T + 0.05)
    times.push(T)
  }
  try {
    await new Promise<void>((res, rej) => {
      const id = window.setTimeout(res, (start - ctx.currentTime + BEEPS * GAP + 0.4) * 1000)
      opts.signal?.addEventListener('abort', () => {
        window.clearTimeout(id)
        rej(new DOMException('aborted', 'AbortError'))
      })
    })
  } finally {
    input.tap(false)
    input.onPcm = prev
  }
  if (!chunks.length) throw new Error('ไม่ได้รับเสียงจากไมค์')
  const sr = ctx.sampleRate
  const t0 = chunks[0].t0
  const all = new Float32Array(chunks.reduce((a, c) => a + c.x.length, 0))
  for (const c of chunks) all.set(c.x.subarray(0, Math.max(0, all.length - Math.round((c.t0 - t0) * sr))), Math.round((c.t0 - t0) * sr))

  const lats: number[] = []
  for (const T of times) {
    const a = Math.max(0, Math.round((T - 0.15 - t0) * sr))
    const b = Math.min(all.length, Math.round((T + 0.45 - t0) * sr))
    if (b - a < sr * 0.3) continue
    // noise level just before the beep could have arrived, peak inside the window
    let noise = 0
    for (let i = a; i < a + sr * 0.15 && i < b; i++) noise += all[i] * all[i]
    noise = Math.sqrt(noise / (sr * 0.15))
    let peak = 0
    for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(all[i]))
    if (peak < noise * 6 || peak < 0.003) continue // beep not heard clearly
    const th = Math.max(noise * 5, peak * 0.3)
    const from = Math.round((T - t0) * sr) // a beep cannot arrive before it was played
    for (let i = Math.max(a, from); i < b; i++) {
      if (Math.abs(all[i]) >= th) {
        lats.push(t0 + i / sr - T)
        break
      }
    }
  }
  if (lats.length < 5) throw new Error('ได้ยินเสียงบี๊บไม่ชัด — เพิ่มเสียงลำโพง วางไมค์ใกล้ลำโพง หรือถ้าใส่หูฟังให้ปรบมือตรงจังหวะบี๊บ')
  const s = [...lats].sort((x, y) => x - y)
  const total = s[s.length >> 1]
  const spread = s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)]
  if (spread > 0.06) throw new Error(`จังหวะที่วัดได้ไม่สม่ำเสมอ (คลาด ±${Math.round(spread * 500)} ms) — ลองใหม่ในห้องที่เงียบกว่า`)
  const reported = opts.reportedS ?? ((ctx as any).outputLatency || ctx.baseLatency || 0) + input.inputLatency
  return {
    totalMs: Math.round(total * 1000),
    calibMs: Math.round(((total - reported) * 1000) / 5) * 5,
    spreadMs: Math.round(spread * 1000),
    found: lats.length,
    beeps: BEEPS,
  }
}
