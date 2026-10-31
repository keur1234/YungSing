/// <reference lib="webworker" />
// MP3 encoding off the main thread (LAME via lamejs, LGPL-3.0) so the page stays responsive.
import { Mp3Encoder } from '@breezystack/lamejs'

self.onmessage = (e: MessageEvent<{ l: Float32Array; r: Float32Array; sr: number; kbps: number }>) => {
  const { l, r, sr, kbps } = e.data
  const enc = new Mp3Encoder(2, sr, kbps)
  const toI16 = (f: Float32Array) => {
    const o = new Int16Array(f.length)
    for (let i = 0; i < f.length; i++) o[i] = Math.max(-1, Math.min(1, f[i])) * 32767
    return o
  }
  const parts: Uint8Array[] = []
  const BLOCK = 1152 * 64
  for (let i = 0; i < l.length; i += BLOCK) {
    const b = enc.encodeBuffer(toI16(l.subarray(i, i + BLOCK)), toI16(r.subarray(i, i + BLOCK)))
    if (b.length) parts.push(new Uint8Array(b))
    if ((i / BLOCK) % 8 === 0) self.postMessage({ progress: i / l.length })
  }
  const tail = enc.flush()
  if (tail.length) parts.push(new Uint8Array(tail))
  self.postMessage({ done: new Blob(parts as BlobPart[], { type: 'audio/mpeg' }) })
}
