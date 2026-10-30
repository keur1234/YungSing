/**
 * Turns raw YIN frames into a steady voice track for Practice mode.
 *
 * Raw per-frame pitch jumps around: room noise and mic bumps pass a fixed loudness gate, YIN
 * makes octave errors, and single bad frames spike the line. This tracker:
 *  - learns the room's noise floor (rolling minimum level) and gates relative to it,
 *  - needs a few consistent frames before it believes a voice started, and rejects starts that
 *    die away at once (mic thumps, plucks),
 *  - folds sudden ±12 st octave errors back onto the current line,
 *  - ignores one-frame spikes but follows a real note change within ~2 frames (≈ 21 ms),
 *  - smooths lightly (keeps 5–7 Hz vibrato) and bridges very short dropouts.
 * Output frames keep their own timestamps, so nothing moves on the song timeline.
 */
import { hzToMidi, type PitchFrame } from './pitchDetect'

export interface VoiceFrame {
  t: number // AudioContext time (same as the input frame)
  midi: number | null // smoothed pitch, null = not singing
  db: number // input level in dBFS (relative loudness only — mic gain is unknown)
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y)
  return s[s.length >> 1]
}

const BLOCK = 47 // frames per noise-floor block (≈ 0.5 s)
const BLOCKS = 16 // remember ≈ 8 s: there is always a breath or a gap in that time

export class VoiceTracker {
  private blockMin = Infinity
  private blockN = 0
  private mins: number[] = []
  private open = false
  private pending: { t: number; m: number; db: number }[] = []
  private recent: number[] = []
  private smooth = 0
  private jump: number[] = []
  private gap = 0

  /** Frames needed to start a voice (≈ 11 ms each). */
  static START = 3

  /** Room noise level (dBFS): the quietest moments of the last few seconds. */
  get floor(): number {
    const m = this.mins.length ? Math.min(...this.mins, this.blockMin) : this.blockMin
    return isFinite(m) ? Math.max(-80, m + 3) : -60
  }

  /** Current gate thresholds (dBFS): opens above `on`, stays open above `off`. */
  gate() {
    const f = this.floor
    return { on: Math.max(f + 2, -62), off: Math.max(f, -64) }
  }

  push(f: PitchFrame): VoiceFrame[] {
    const db = 20 * Math.log10(Math.max(f.rms, 1e-6))
    this.blockMin = Math.min(this.blockMin, db)
    if (++this.blockN >= BLOCK) {
      this.mins.push(this.blockMin)
      if (this.mins.length > BLOCKS) this.mins.shift()
      this.blockMin = Infinity
      this.blockN = 0
    }

    const g = this.gate()
    const loud = db >= (this.open ? g.off : g.on)
    // periodicity does most of the work: noise and clicks are not periodic
    const clear = f.f0 > 0 && f.clarity >= (this.open ? 0.7 : 0.8)
    if (!(loud && clear)) return this.silent(f.t, db, loud)

    const m = hzToMidi(f.f0)
    this.gap = 0
    if (!this.open) {
      this.pending.push({ t: f.t, m, db })
      if (this.pending.length < VoiceTracker.START) return []
      const med = median(this.pending.map((p) => p.m))
      const fold = (x: number) => x + 12 * Math.round((med - x) / 12)
      const steady = this.pending.every((p) => Math.abs(fold(p.m) - med) <= 1)
      // a thump/pluck starts loud and dies at once; a voice holds or grows
      const dbs = this.pending.map((p) => p.db)
      const dying = dbs.every((x, i) => i === 0 || x < dbs[i - 1]) && dbs[dbs.length - 1] < dbs[0] - 3
      if (!steady || dying) {
        const old = this.pending.shift()!
        return [{ t: old.t, midi: null, db: old.db }]
      }
      this.open = true
      this.smooth = med
      this.recent = this.pending.map((p) => fold(p.m))
      this.jump = []
      const out = this.pending.map((p) => ({ t: p.t, midi: med, db: p.db }))
      this.pending = []
      return out
    }

    // A jump (incl. a YIN octave error) is believed only when the next frame agrees: one-frame
    // spikes vanish, while real leaps — even exact octaves, which melodies do have — get through.
    if (Math.abs(m - this.smooth) > 0.8) {
      // in a weak/noisy signal a leap must hold one frame longer (sub-octave errors come in runs)
      const need = f.clarity >= 0.85 ? 2 : 3
      this.jump.push(m)
      if (this.jump.length > need) this.jump.shift()
      if (this.jump.length === need && Math.max(...this.jump) - Math.min(...this.jump) <= 0.6) {
        this.smooth = median(this.jump)
        this.recent = [...this.jump]
        this.jump = []
      }
    } else {
      this.jump = []
      this.recent.push(m)
      if (this.recent.length > 3) this.recent.shift()
      this.smooth += (median(this.recent) - this.smooth) * 0.6
    }
    return [{ t: f.t, midi: this.smooth, db }]
  }

  private silent(t: number, db: number, loud: boolean): VoiceFrame[] {
    if (this.pending.length) {
      // a start that never confirmed: those frames were not a voice
      const out: VoiceFrame[] = this.pending.map((p) => ({ t: p.t, midi: null, db: p.db }))
      this.pending = []
      out.push({ t, midi: null, db })
      return out
    }
    if (this.open) {
      this.gap++
      // bridge a consonant / tiny dropout while sound continues, close on real silence
      if (this.gap <= (loud ? 4 : 1)) return [{ t, midi: this.smooth, db }]
      this.open = false
      this.recent = []
      this.jump = []
    }
    return [{ t, midi: null, db }]
  }
}
