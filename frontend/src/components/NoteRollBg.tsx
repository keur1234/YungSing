import { useEffect, useRef } from 'react'
import type { MelodyNote } from '../lib/practiceScore'

/**
 * Faint scrolling melody behind the karaoke lyrics (the same notes as Practice mode, no mic).
 * Time comes from the audio clock via `songTime()`, drawn each animation frame.
 */
export default function NoteRollBg({ notes, songTime, keyShift }: { notes: MelodyNote[]; songTime: () => number; keyShift: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const timeRef = useRef(songTime)
  timeRef.current = songTime
  useEffect(() => {
    if (!notes.length) return
    const ms = notes.map((n) => n.midi)
    const lo = Math.floor(Math.min(...ms)) - 3 + keyShift
    const hi = Math.ceil(Math.max(...ms)) + 3 + keyShift
    let raf = 0
    const PAST = 2
    const FUTURE = 6
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const c = ref.current
      if (!c) return
      const dpr = window.devicePixelRatio || 1
      const w = c.clientWidth
      const h = c.clientHeight
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
      }
      const g = c.getContext('2d')!
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const now = timeRef.current()
      const x0 = w * 0.22
      const pxs = (w - x0) / FUTURE
      const top = h * 0.08
      const span = h * 0.84
      const y = (m: number) => top + span - ((m - lo) / (hi - lo)) * span
      const bh = Math.max(8, Math.min(22, (span / (hi - lo)) * 0.75))
      // faint semitone lane lines so the notes read as a "roll"
      g.fillStyle = 'rgba(255,255,255,0.05)'
      for (let m = Math.ceil(lo); m <= hi; m++) g.fillRect(0, y(m), w, 1)
      for (const n of notes) {
        if (n.e < now - PAST || n.s > now + FUTURE) continue
        const xa = x0 + (n.s - now) * pxs
        const xb = x0 + (n.e - now) * pxs
        const cur = n.s <= now && n.e >= now
        g.fillStyle = cur ? 'rgba(255,220,130,1)' : n.e < now ? 'rgba(255,255,255,0.3)' : 'rgba(253,181,41,0.85)'
        g.shadowColor = cur ? 'rgba(255,200,90,0.9)' : 'transparent'
        g.shadowBlur = cur ? 12 : 0
        const yy = y(n.midi + keyShift) - bh / 2
        const ww = Math.max(3, xb - xa - 2)
        g.beginPath()
        g.roundRect(xa, yy, ww, bh, bh / 2)
        g.fill()
      }
      g.shadowBlur = 0
      g.fillStyle = 'rgba(255,255,255,0.45)'
      g.fillRect(x0, top - 6, 2, span + 12)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [notes, keyShift])
  return <canvas ref={ref} className="bg-roll" aria-hidden />
}
