import { useEffect, useRef, useState } from 'react'
import { fmtTime } from '../lib/api'

export interface Track {
  name: string
  color: string
  peaks: number[] | null
  dim?: boolean
}
export interface Block {
  id: string
  start: number
  end: number
  label: string
  warn?: boolean
}

interface Props {
  duration: number
  tracks: Track[]
  position: number
  view: [number, number]
  onView: (v: [number, number]) => void
  onSeek: (t: number) => void
  selection?: [number, number] | null
  onSelect?: (s: [number, number] | null) => void
  trim?: [number, number] | null
  onTrim?: (t: [number, number]) => void
  fades?: [number, number]
  blocks?: Block[]
  activeBlock?: string | null
  onBlockClick?: (id: string) => void
  trackHeight?: number
}

const RULER = 22
const BLOCKS_H = 30

/** Canvas waveform timeline: zoom (ctrl+wheel / buttons), scroll (wheel), seek (click),
 * select (drag), trim handles (drag the amber edges). Draws from server-computed peaks. */
export default function Timeline(p: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [w, setW] = useState(800)
  const th = p.trackHeight ?? 64
  const h = RULER + p.tracks.length * th + (p.blocks ? BLOCKS_H : 0)
  const [v0, v1] = p.view
  const span = Math.max(0.5, v1 - v0)
  const x2t = (x: number) => v0 + (x / w) * span
  const t2x = (t: number) => ((t - v0) / span) * w
  const drag = useRef<{ mode: 'select' | 'trimA' | 'trimB' | 'seek'; x0: number; t0: number } | null>(null)

  useEffect(() => {
    const ro = new ResizeObserver(() => wrap.current && setW(wrap.current.clientWidth))
    if (wrap.current) ro.observe(wrap.current)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = w * dpr
    c.height = h * dpr
    c.style.width = `${w}px`
    c.style.height = `${h}px`
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    // ruler
    g.fillStyle = '#16161a'
    g.fillRect(0, 0, w, RULER)
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]
    const step = steps.find((s) => (s / span) * w > 70) || 120
    g.fillStyle = '#6e6b65'
    g.font = '11px ui-monospace, Consolas, monospace'
    for (let t = Math.ceil(v0 / step) * step; t <= v1; t += step) {
      const x = t2x(t)
      g.fillRect(x, RULER - 6, 1, 6)
      g.fillText(step < 1 ? t.toFixed(2) : fmtTime(t), x + 3, 13)
    }
    // tracks
    p.tracks.forEach((tr, i) => {
      const y0 = RULER + i * th
      g.fillStyle = i % 2 ? '#121215' : '#141418'
      g.fillRect(0, y0, w, th)
      const pk = tr.peaks
      if (pk && pk.length && p.duration > 0) {
        g.fillStyle = tr.dim ? 'rgba(160,160,170,.25)' : tr.color
        const mid = y0 + th / 2
        const per = pk.length / p.duration
        for (let x = 0; x < w; x++) {
          const ta = x2t(x)
          const tb = x2t(x + 1)
          const ia = Math.max(0, Math.floor(ta * per))
          const ib = Math.min(pk.length, Math.max(ia + 1, Math.ceil(tb * per)))
          let m = 0
          for (let k = ia; k < ib; k++) if (pk[k] > m) m = pk[k]
          const hh = Math.max(1, m * (th / 2 - 4))
          g.fillRect(x, mid - hh, 1, hh * 2)
        }
      }
      g.fillStyle = 'rgba(255,255,255,.55)'
      g.font = '11px "Noto Sans Thai", sans-serif'
      g.fillText(tr.name, 8, y0 + 14)
    })
    const bodyTop = RULER
    const bodyH = p.tracks.length * th
    // trim shading
    if (p.trim) {
      const [a, b] = p.trim
      g.fillStyle = 'rgba(0,0,0,.6)'
      if (a > v0) g.fillRect(0, bodyTop, t2x(a), bodyH)
      if (b < v1) g.fillRect(t2x(b), bodyTop, w - t2x(b), bodyH)
      g.fillStyle = '#f5a524'
      g.fillRect(t2x(a) - 1, bodyTop, 3, bodyH)
      g.fillRect(t2x(b) - 1, bodyTop, 3, bodyH)
      g.fillRect(t2x(a) - 1, bodyTop, 10, 10)
      g.fillRect(t2x(b) - 9, bodyTop, 10, 10)
      if (p.fades) {
        g.strokeStyle = 'rgba(255,195,90,.9)'
        g.lineWidth = 1.5
        g.beginPath()
        g.moveTo(t2x(a), bodyTop + bodyH)
        g.lineTo(t2x(a + p.fades[0]), bodyTop + 2)
        g.lineTo(t2x(b - p.fades[1]), bodyTop + 2)
        g.lineTo(t2x(b), bodyTop + bodyH)
        g.stroke()
      }
    }
    // selection
    if (p.selection) {
      const [a, b] = p.selection
      g.fillStyle = 'rgba(124,180,255,.18)'
      g.fillRect(t2x(a), RULER, t2x(b) - t2x(a), h - RULER)
      g.fillStyle = 'rgba(124,180,255,.8)'
      g.fillRect(t2x(a), RULER, 1, h - RULER)
      g.fillRect(t2x(b), RULER, 1, h - RULER)
    }
    // lyric blocks
    if (p.blocks) {
      const y = RULER + bodyH
      g.fillStyle = '#0f0f12'
      g.fillRect(0, y, w, BLOCKS_H)
      g.font = '12px "Noto Sans Thai", sans-serif'
      for (const b of p.blocks) {
        if (b.end < v0 || b.start > v1) continue
        const xa = t2x(b.start)
        const xb = t2x(b.end)
        const act = b.id === p.activeBlock
        g.fillStyle = act ? 'rgba(245,165,36,.55)' : b.warn ? 'rgba(255,100,100,.25)' : 'rgba(245,165,36,.18)'
        g.fillRect(xa, y + 4, Math.max(2, xb - xa - 1), BLOCKS_H - 8)
        g.save()
        g.beginPath()
        g.rect(xa, y, Math.max(0, xb - xa - 2), BLOCKS_H)
        g.clip()
        g.fillStyle = act ? '#fff' : 'rgba(255,255,255,.75)'
        g.fillText(b.label, xa + 4, y + 19)
        g.restore()
      }
    }
    // playhead
    const px = t2x(p.position)
    if (px >= 0 && px <= w) {
      g.fillStyle = '#fff'
      g.fillRect(px, 0, 1.5, h)
    }
  }, [w, h, p.tracks, p.position, v0, v1, p.selection, p.trim, p.fades, p.blocks, p.activeBlock, p.duration, th])

  const local = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const onDown = (e: React.PointerEvent) => {
    const { x, y } = local(e)
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    const t = x2t(x)
    if (p.blocks && y > h - BLOCKS_H && p.onBlockClick) {
      const b = p.blocks.find((bk) => t >= bk.start && t <= bk.end)
      if (b) {
        p.onBlockClick(b.id)
        return
      }
    }
    if (p.trim && p.onTrim && y > RULER) {
      if (Math.abs(x - t2x(p.trim[0])) < 8) return void (drag.current = { mode: 'trimA', x0: x, t0: t })
      if (Math.abs(x - t2x(p.trim[1])) < 8) return void (drag.current = { mode: 'trimB', x0: x, t0: t })
    }
    drag.current = { mode: p.onSelect && y > RULER ? 'select' : 'seek', x0: x, t0: t }
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    const { x } = local(e)
    const t = Math.max(0, Math.min(p.duration, x2t(x)))
    if (canvas.current) {
      const nearTrim = p.trim && (Math.abs(x - t2x(p.trim[0])) < 8 || Math.abs(x - t2x(p.trim[1])) < 8)
      canvas.current.style.cursor = nearTrim ? 'ew-resize' : 'crosshair'
    }
    if (!d) return
    if (d.mode === 'trimA' && p.trim) p.onTrim!([Math.min(t, p.trim[1] - 1), p.trim[1]])
    else if (d.mode === 'trimB' && p.trim) p.onTrim!([p.trim[0], Math.max(t, p.trim[0] + 1)])
    else if (d.mode === 'select' && Math.abs(x - d.x0) > 4) p.onSelect!([Math.min(d.t0, t), Math.max(d.t0, t)])
  }
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const { x } = local(e)
    if ((d.mode === 'select' || d.mode === 'seek') && Math.abs(x - d.x0) <= 4) {
      p.onSeek(Math.max(0, Math.min(p.duration, x2t(x))))
      if (d.mode === 'select') p.onSelect?.(null)
    }
  }
  const zoom = (factor: number, center?: number) => {
    const c = center ?? (p.position >= v0 && p.position <= v1 ? p.position : (v0 + v1) / 2)
    const ns = Math.max(2, Math.min(p.duration, span * factor))
    let a = c - ((c - v0) / span) * ns
    a = Math.max(0, Math.min(p.duration - ns, a))
    p.onView([a, a + ns])
  }
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      zoom(e.deltaY > 0 ? 1.25 : 0.8, x2t(local(e as any).x))
    } else {
      const dt = ((e.deltaX || e.deltaY) / w) * span
      const a = Math.max(0, Math.min(p.duration - span, v0 + dt))
      p.onView([a, a + span])
    }
  }
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const stop = (e: WheelEvent) => e.preventDefault()
    el.addEventListener('wheel', stop, { passive: false })
    return () => el.removeEventListener('wheel', stop)
  }, [])

  return (
    <div>
      <div className="wave-wrap" ref={wrap}>
        <canvas ref={canvas} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={onWheel} />
      </div>
      <div className="row small" style={{ marginTop: 6 }}>
        <button className="btn sm" onClick={() => zoom(0.5)}>ซูมเข้า</button>
        <button className="btn sm" onClick={() => zoom(2)}>ซูมออก</button>
        <button className="btn sm ghost" onClick={() => p.onView([0, p.duration])}>ทั้งเพลง</button>
        <input
          type="range"
          min={0}
          max={Math.max(0, p.duration - span)}
          step={0.01}
          value={v0}
          onChange={(e) => p.onView([+e.target.value, +e.target.value + span])}
          style={{ flex: 1 }}
          aria-label="เลื่อน timeline"
        />
        <span className="muted tiny">Ctrl+ล้อเมาส์ = ซูม · ลาก = เลือกช่วง</span>
      </div>
    </div>
  )
}
