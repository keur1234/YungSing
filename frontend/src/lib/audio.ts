/**
 * Multi-stem Web Audio engine.
 *
 * Timing: the AUDIO clock is the only time source. All stems are AudioBufferSourceNodes started
 * at the same AudioContext time, so they stay sample-locked through play/pause/seek. Position is
 * derived from AudioContext.getOutputTimestamp() (what is actually reaching the speakers), never
 * from setInterval. requestAnimationFrame is only used to *draw*.
 */

export interface StemFx {
  input: GainNode
  low: BiquadFilterNode
  mid: BiquadFilterNode
  high: BiquadFilterNode
  fade: GainNode
}

interface Stem {
  name: string
  buffer: AudioBuffer | null
  src: AudioBufferSourceNode | null
  level: GainNode
  mute: GainNode
  fx: StemFx | null
  muted: boolean
  solo: boolean
}

let sharedCtx: AudioContext | null = null
export function audioContext(): AudioContext {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioContext({ latencyHint: 'playback' })
  }
  return sharedCtx
}

export async function fetchAudio(
  url: string,
  ctx: AudioContext,
  onProgress?: (loaded: number, total: number | null) => void,
  signal?: AbortSignal,
): Promise<AudioBuffer> {
  const r = await fetch(url, { signal, credentials: 'same-origin' })
  if (!r.ok) throw new Error(`โหลดไฟล์เสียงไม่สำเร็จ (HTTP ${r.status})`)
  const total = Number(r.headers.get('content-length')) || null
  let data: ArrayBuffer
  if (r.body && onProgress) {
    const reader = r.body.getReader()
    const chunks: Uint8Array[] = []
    let got = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      got += value.length
      onProgress(got, total)
    }
    const all = new Uint8Array(got)
    let off = 0
    for (const c of chunks) {
      all.set(c, off)
      off += c.length
    }
    data = all.buffer
  } else {
    data = await r.arrayBuffer()
  }
  try {
    return await ctx.decodeAudioData(data)
  } catch {
    throw new Error('เบราว์เซอร์นี้ถอดรหัสไฟล์เสียง (FLAC) ไม่ได้ — ลองใช้ Chrome/Edge/Safari รุ่นใหม่')
  }
}

export class StemEngine {
  ctx: AudioContext
  out: GainNode
  stems = new Map<string, Stem>()
  playing = false
  private startCtx = 0
  private startOffset = 0
  private loopAB: [number, number] | null = null
  onEnded: (() => void) | null = null
  private endTimer: number | null = null

  constructor(names: string[], withFx = false) {
    this.ctx = audioContext()
    this.out = this.ctx.createGain()
    this.out.connect(this.ctx.destination)
    for (const n of names) {
      const level = this.ctx.createGain()
      const mute = this.ctx.createGain()
      level.connect(mute)
      mute.connect(this.out)
      let fx: StemFx | null = null
      if (withFx) {
        const input = this.ctx.createGain()
        const low = this.ctx.createBiquadFilter()
        low.type = 'lowshelf'
        low.frequency.value = 120
        const mid = this.ctx.createBiquadFilter()
        mid.type = 'peaking'
        mid.frequency.value = 1500
        mid.Q.value = 1
        const high = this.ctx.createBiquadFilter()
        high.type = 'highshelf'
        high.frequency.value = 6000
        const fade = this.ctx.createGain()
        input.connect(low).connect(mid).connect(high).connect(fade).connect(level)
        fx = { input, low, mid, high, fade }
      }
      this.stems.set(n, { name: n, buffer: null, src: null, level, mute, fx, muted: false, solo: false })
    }
  }

  async load(
    urls: Record<string, string>,
    onProgress?: (frac: number | null) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const prog: Record<string, [number, number | null]> = {}
    const report = () => {
      if (!onProgress) return
      const vals = Object.values(prog)
      if (vals.some(([, t]) => !t)) return onProgress(null)
      const got = vals.reduce((a, [g]) => a + g, 0)
      const tot = vals.reduce((a, [, t]) => a + (t || 0), 0)
      onProgress(tot ? got / tot : null)
    }
    const entries = Object.entries(urls)
    for (const [n] of entries) prog[n] = [0, null]
    const bufs = await Promise.all(
      entries.map(([n, u]) =>
        fetchAudio(
          u,
          this.ctx,
          (g, t) => {
            prog[n] = [g, t]
            report()
          },
          signal,
        ),
      ),
    )
    entries.forEach(([n], i) => {
      const s = this.stems.get(n)
      if (s) s.buffer = bufs[i]
    })
  }

  /** Replace buffers (e.g. a key/tempo variant) and continue at `position` seconds. */
  swapBuffers(bufs: Record<string, AudioBuffer>, position: number) {
    const was = this.playing
    this.stopSources()
    for (const [n, b] of Object.entries(bufs)) {
      const s = this.stems.get(n)
      if (s) s.buffer = b
    }
    this.startOffset = Math.max(0, Math.min(position, this.duration))
    if (was) this.play()
  }

  get duration(): number {
    let d = 0
    for (const s of this.stems.values()) if (s.buffer) d = Math.max(d, s.buffer.duration)
    return d
  }

  get loaded(): boolean {
    return [...this.stems.values()].some((s) => s.buffer)
  }

  /** Context time of the sample currently coming out of the speakers. */
  private heardContextTime(): number {
    const c = this.ctx as AudioContext & { getOutputTimestamp?: () => AudioTimestamp }
    if (c.getOutputTimestamp) {
      const ts = c.getOutputTimestamp()
      if (ts.contextTime && ts.performanceTime) {
        return ts.contextTime + (performance.now() - ts.performanceTime) / 1000
      }
    }
    return this.ctx.currentTime - ((this.ctx as any).outputLatency || this.ctx.baseLatency || 0)
  }

  /** Buffer position that was being *scheduled* at AudioContext time `t` (no output-latency correction). */
  positionAtContextTime(t: number): number {
    if (!this.playing) return this.startOffset
    let p = this.startOffset + (t - this.startCtx)
    if (this.loopAB) {
      const [a, b] = this.loopAB
      if (p > b) p = a + ((p - a) % (b - a))
    }
    return p
  }

  get startedAt(): number {
    return this.startCtx
  }

  get position(): number {
    if (!this.playing) return this.startOffset
    const el = Math.max(0, this.heardContextTime() - this.startCtx)
    let p = this.startOffset + el
    if (this.loopAB) {
      const [a, b] = this.loopAB
      if (p > b) p = a + ((p - a) % (b - a))
    }
    return Math.min(p, this.duration)
  }

  async play(from?: number) {
    if (this.ctx.state === 'suspended') await this.ctx.resume()
    if (from != null) this.startOffset = Math.max(0, Math.min(from, this.duration))
    this.stopSources()
    if (this.startOffset >= this.duration - 0.01) this.startOffset = 0
    const when = this.ctx.currentTime + 0.06
    for (const s of this.stems.values()) {
      if (!s.buffer) continue
      const src = this.ctx.createBufferSource()
      src.buffer = s.buffer
      if (this.loopAB) {
        src.loop = true
        src.loopStart = this.loopAB[0]
        src.loopEnd = this.loopAB[1]
      }
      src.connect(s.fx ? s.fx.input : s.level)
      src.start(when, this.startOffset)
      s.src = src
    }
    this.startCtx = when
    this.playing = true
    this.scheduleEnd()
  }

  private scheduleEnd() {
    if (this.endTimer) window.clearTimeout(this.endTimer)
    this.endTimer = null
    if (this.loopAB || !this.playing) return
    // only a watchdog that *checks the audio clock*; it never defines song time
    const check = () => {
      if (!this.playing) return
      if (this.position >= this.duration - 0.02) {
        this.pause()
        this.startOffset = this.duration
        this.onEnded?.()
      } else {
        this.endTimer = window.setTimeout(check, Math.min(500, Math.max(20, (this.duration - this.position) * 1000)))
      }
    }
    this.endTimer = window.setTimeout(check, 200)
  }

  private stopSources() {
    for (const s of this.stems.values()) {
      if (s.src) {
        try {
          s.src.stop()
        } catch {
          /* already stopped */
        }
        s.src.disconnect()
        s.src = null
      }
    }
  }

  pause() {
    if (!this.playing) return
    this.startOffset = this.position
    this.stopSources()
    this.playing = false
    if (this.endTimer) window.clearTimeout(this.endTimer)
  }

  seek(t: number) {
    t = Math.max(0, Math.min(t, this.duration))
    if (this.playing) this.play(t)
    else this.startOffset = t
  }

  setLoop(ab: [number, number] | null) {
    const was = this.playing
    const pos = this.position
    this.loopAB = ab && ab[1] - ab[0] > 0.05 ? ab : null
    if (was) {
      const start = this.loopAB && (pos < this.loopAB[0] || pos > this.loopAB[1]) ? this.loopAB[0] : pos
      this.play(start)
    }
  }

  get loop() {
    return this.loopAB
  }

  setLevel(name: string, v: number) {
    const s = this.stems.get(name)
    if (s) s.level.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02)
  }

  setMaster(v: number) {
    this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02)
  }

  setMute(name: string, m: boolean) {
    const s = this.stems.get(name)
    if (s) s.muted = m
    this.applyMutes()
  }

  setSolo(name: string, on: boolean) {
    const s = this.stems.get(name)
    if (s) s.solo = on
    this.applyMutes()
  }

  private applyMutes() {
    const anySolo = [...this.stems.values()].some((s) => s.solo)
    for (const s of this.stems.values()) {
      const audible = anySolo ? s.solo : !s.muted
      s.mute.gain.setTargetAtTime(audible ? 1 : 0, this.ctx.currentTime, 0.01)
    }
  }

  destroy() {
    this.pause()
    this.out.disconnect()
    for (const s of this.stems.values()) {
      s.level.disconnect()
      s.mute.disconnect()
    }
  }
}

export const dbToGain = (db: number) => Math.pow(10, db / 20)
