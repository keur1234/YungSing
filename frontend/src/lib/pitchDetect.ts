/**
 * Live microphone pitch detection for Practice mode.
 *
 * An AudioWorklet (audio thread, not the UI thread) decimates to ~24 kHz and runs YIN on a
 * 1024-sample window every 256 samples (~10.7 ms). Each result carries the AudioContext time of
 * the analysed window's centre, so it can be placed on the song timeline with the same clock that
 * drives the music — no setInterval timing.
 */

const WORKLET = `
class YinPitch extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dec = 2;                    // 48k -> 24k (44.1k -> 22.05k)
    this.win = 1024; this.hop = 256;
    this.ring = new Float32Array(this.win); this.w = 0; this.fill = 0; this.since = 0;
    this.buf = new Float32Array(this.win);
    this.acc = 0; this.accN = 0;
    this.d = new Float32Array(this.win / 2);
  }
  yin(x, sr) {
    const W = this.win / 2, d = this.d;
    const minLag = Math.floor(sr / 1100), maxLag = Math.min(W - 1, Math.ceil(sr / 65));
    let rms = 0; for (let i = 0; i < this.win; i++) rms += x[i] * x[i];
    rms = Math.sqrt(rms / this.win);
    if (rms < 0.003) return { f0: 0, clarity: 0, rms };
    d[0] = 1; let run = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const v = x[i] - x[i + tau]; s += v * v; }
      run += s; d[tau] = run > 0 ? s * tau / run : 1;
    }
    let tau = -1;
    for (let t = minLag; t <= maxLag; t++) {
      if (d[t] < 0.15) { while (t + 1 <= maxLag && d[t + 1] < d[t]) t++; tau = t; break; }
    }
    if (tau < 0) {               // no dip under threshold: take the global minimum but mark low clarity
      let best = minLag; for (let t = minLag; t <= maxLag; t++) if (d[t] < d[best]) best = t;
      tau = best;
      // in noise the global minimum is often a multiple of the true period (sub-octave / octave+fifth):
      // prefer the shortest divisor lag whose dip is nearly as deep
      for (let k = 4; k >= 2; k--) {
        const c = Math.round(best / k);
        if (c - 1 < minLag) continue;
        let m = c; for (let t = c - 1; t <= c + 1; t++) if (d[t] < d[m]) m = t;
        if (d[m] <= d[best] + 0.1) { tau = m; break; }
      }
    }
    const a = d[tau - 1] ?? d[tau], b = d[tau], c = d[tau + 1] ?? d[tau];
    const den = a + c - 2 * b;
    const shift = den ? 0.5 * (a - c) / den : 0;
    return { f0: sr / (tau + shift), clarity: 1 - b, rms };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const sr = sampleRate / this.dec;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.accN++;
      if (this.accN === this.dec) {
        this.ring[this.w] = this.acc / this.dec;
        this.w = (this.w + 1) % this.win;
        if (this.fill < this.win) this.fill++;
        this.acc = 0; this.accN = 0; this.since++;
        if (this.fill === this.win && this.since >= this.hop) {
          this.since = 0;
          // unroll the ring (oldest sample first) into the analysis frame
          const k = this.win - this.w;
          this.buf.set(this.ring.subarray(this.w), 0);
          this.buf.set(this.ring.subarray(0, this.w), k);
          const r = this.yin(this.buf, sr);
          // context time of the window centre
          const end = currentTime + (i + 1) / sampleRate;
          this.port.postMessage({ t: end - (this.win / 2) / sr, f0: r.f0, clarity: r.clarity, rms: r.rms });
        }
      }
    }
    return true;
  }
}
registerProcessor('yin-pitch', YinPitch);

// Raw input tap (recording / latency measurement): posts ~85 ms blocks with the context time
// of their first sample. Silent until told to run, so it costs nothing when unused.
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.buf = new Float32Array(4096); this.n = 0; this.t0 = 0;
    this.port.onmessage = (e) => { this.on = !!e.data.on; this.n = 0; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!this.on || !ch) return true;
    for (let i = 0; i < ch.length; i++) {
      if (this.n === 0) this.t0 = currentTime + i / sampleRate;
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) {
        this.port.postMessage({ t0: this.t0, x: this.buf }, [this.buf.buffer]);
        this.buf = new Float32Array(4096); this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
`

export interface PitchFrame {
  t: number // AudioContext time (s) of the analysed window centre
  f0: number // Hz, 0 = none
  clarity: number // 0..1 (1 - YIN aperiodicity)
  rms: number
}

const loaded = new WeakSet<BaseAudioContext>()

export async function ensureWorklet(ctx: AudioContext) {
  if (loaded.has(ctx)) return
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
  await ctx.audioWorklet.addModule(url)
  URL.revokeObjectURL(url)
  loaded.add(ctx)
}

export function micSupport(): { ok: boolean; reason?: string } {
  if (!window.isSecureContext)
    return {
      ok: false,
      reason:
        'เบราว์เซอร์อนุญาตไมโครโฟนเฉพาะหน้าเว็บที่เปิดผ่าน localhost หรือ HTTPS — เปิดโหมดฝึกร้องบนคอมเครื่องหลักที่ http://127.0.0.1:8765 แล้วต่อไมค์เข้าคอม',
    }
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: 'เบราว์เซอร์นี้ไม่รองรับไมโครโฟน' }
  if (!('audioWorklet' in AudioContext.prototype)) return { ok: false, reason: 'เบราว์เซอร์นี้ไม่รองรับ AudioWorklet' }
  return { ok: true }
}

/** Mic (or a test buffer) → YIN worklet → onFrame. Optional monitor ("hear yourself"). */
export class PitchInput {
  ctx: AudioContext
  node: AudioWorkletNode | null = null
  stream: MediaStream | null = null
  source: AudioNode | null = null
  monitor: GainNode
  inputLatency = 0
  onFrame: (f: PitchFrame) => void = () => {}
  /** Raw input blocks while `tap(true)`: t0 = context time of x[0]. */
  onPcm: ((t0: number, x: Float32Array) => void) | null = null
  private tapNode: AudioWorkletNode | null = null
  private tapping = false

  constructor(ctx: AudioContext) {
    this.ctx = ctx
    this.monitor = ctx.createGain()
    this.monitor.gain.value = 0
    this.monitor.connect(ctx.destination)
  }

  private async attach(src: AudioNode) {
    await ensureWorklet(this.ctx)
    this.detach()
    this.node = new AudioWorkletNode(this.ctx, 'yin-pitch', { numberOfInputs: 1, numberOfOutputs: 0 })
    this.node.port.onmessage = (e) => this.onFrame(e.data)
    src.connect(this.node)
    src.connect(this.monitor)
    this.tapNode = new AudioWorkletNode(this.ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 0 })
    this.tapNode.port.onmessage = (e) => this.onPcm?.(e.data.t0, e.data.x)
    this.tapNode.port.postMessage({ on: this.tapping })
    src.connect(this.tapNode)
    this.source = src
  }

  /** Start/stop delivering raw input to `onPcm` (survives a mic/device switch). */
  tap(on: boolean) {
    this.tapping = on
    this.tapNode?.port.postMessage({ on })
  }

  /** Test hook: any node as the "microphone" (e.g. a delayed copy of the speaker signal). */
  async startNode(node: AudioNode) {
    this.stopStream()
    await this.attach(node)
    this.inputLatency = 0
  }

  async startMic(deviceId?: string) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, // keep the raw voice: AEC/NS distort pitch
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    })
    this.stopStream()
    this.stream = stream
    const s = (stream.getAudioTracks()[0]?.getSettings() as any) || {}
    this.inputLatency = typeof s.latency === 'number' ? s.latency : 0.01
    await this.attach(this.ctx.createMediaStreamSource(stream))
  }

  /** Test hook: feed an AudioBuffer (e.g. a recorded take) instead of the microphone, started at ctx time `when`. */
  async startBuffer(buf: AudioBuffer, when: number, offset = 0) {
    this.stopStream()
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    await this.attach(src)
    src.start(when, offset)
    this.inputLatency = 0
  }

  setMonitor(v: number) {
    this.monitor.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02)
  }

  private detach() {
    try {
      this.source?.disconnect()
    } catch {
      /* ignore */
    }
    if (this.source instanceof AudioBufferSourceNode) {
      try {
        this.source.stop()
      } catch {
        /* not started */
      }
    }
    this.node?.port.close()
    this.node?.disconnect()
    this.node = null
    this.tapNode?.port.close()
    this.tapNode?.disconnect()
    this.tapNode = null
    this.source = null
  }

  private stopStream() {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
  }

  stop() {
    this.detach()
    this.stopStream()
  }

  destroy() {
    this.stop()
    this.monitor.disconnect()
  }
}

export const hzToMidi = (f: number) => 69 + 12 * Math.log2(f / 440)
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const midiName = (m: number) => {
  const n = Math.round(m)
  return `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`
}
