import { noteAt, type MelodyNote } from './practiceScore'
import type { Take, TakeSegment } from './takes'
import { harmonyInterval, psola } from './voiceFx'

/**
 * Pitch-process one segment. Lead: auto-tune toward the melody (+ optional key shift).
 * Harmony (`harm` set): the lead moved by a scale interval chosen per melody note, keeping
 * the singer's own vibrato and phrasing.
 */
export function processSegment(
  seg: TakeSegment,
  take: Take,
  notes: MelodyNote[],
  tune: number,
  shift: number,
  gain: number,
  harm?: { steps: number; semis: number; scale: number[] | null },
): Float32Array {
  const x = new Float32Array(seg.pcm.length)
  for (let i = 0; i < x.length; i++) x[i] = (seg.pcm[i] / 32768) * gain
  if (!tune && !shift && !harm) return x
  const sr = take.sr
  const { t: ft, m: fm } = take.frames
  const songT = (i: number) => (seg.pos + i / sr) * take.tempo
  const midiAt = (i: number) => {
    const t = songT(i)
    let lo = 0
    let hi = ft.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (ft[mid] < t) lo = mid + 1
      else hi = mid
    }
    const j = lo > 0 && Math.abs(ft[lo - 1] - t) < Math.abs(ft[lo] - t) ? lo - 1 : lo
    return ft.length && Math.abs(ft[j] - t) < 0.02 ? fm[j] : NaN
  }
  let corrS = 0
  let intS: number | null = null
  let lastI = 0
  // retune speed: gentle at low strength, snappy ("robot") at 100 %
  const tau = 0.006 + 0.09 * (1 - tune)
  return psola(
    x,
    sr,
    (i) => {
      const m = midiAt(i)
      return isNaN(m) ? 0 : 440 * 2 ** ((m - 69) / 12)
    },
    (i) => {
      const m = midiAt(i)
      const dt = (i - lastI) / sr
      lastI = i
      let corr = 0
      let interval = intS ?? 0
      if (!isNaN(m)) {
        const n = noteAt(notes, songT(i))
        let target = n ? n.midi + take.key : Math.round(m)
        target += 12 * Math.round((m - target) / 12) // keep the singer's octave
        if (tune > 0) corr = (target - m) * tune
        if (harm) interval = harmonyInterval(Math.round(target), harm.steps, harm.semis, harm.scale)
      }
      corrS += (corr - corrS) * Math.min(1, dt / tau)
      intS = intS == null ? interval : intS + (interval - intS) * Math.min(1, dt / 0.03)
      return 2 ** ((shift + corrS + (harm ? intS : 0)) / 12)
    },
  )
}

