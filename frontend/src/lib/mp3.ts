/** Encode a rendered mix as MP3 in a worker. */
export function encodeMp3(buf: AudioBuffer, kbps = 192, onProgress?: (p: number) => void): Promise<Blob> {
  return new Promise((res, rej) => {
    const w = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
    const l = buf.getChannelData(0).slice()
    const r = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice()
    w.onmessage = (e) => {
      if (e.data.progress != null) onProgress?.(e.data.progress)
      if (e.data.done) {
        w.terminate()
        res(e.data.done)
      }
    }
    w.onerror = (e) => {
      w.terminate()
      rej(new Error(e.message || 'เข้ารหัส MP3 ไม่สำเร็จ'))
    }
    w.postMessage({ l, r, sr: buf.sampleRate, kbps }, [l.buffer, r.buffer])
  })
}
