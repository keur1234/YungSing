/** Practice-mode scoring. Pure logic: feed (songTime, userMidi) frames, read live state + summary. */

export interface MelodyNote {
  s: number
  e: number
  midi: number // median pitch of the original singer (float)
  note: number // nearest semitone
}

export interface NoteState {
  played: number // frames while the song was at this note (sung or not)
  voiced: number // frames where the user produced a pitch
  hit: number // frames within tolerance
}

export interface FrameResult {
  target: MelodyNote | null
  targetMidi: number | null // with key shift
  userMidi: number | null // possibly octave-folded for display
  cents: number | null // user - target
  ok: boolean
  loud: number | null // dB louder (+) / softer (−) than the original's shape right now; null = not known yet
}

export interface Summary {
  score: number // 0..100
  notesHit: number
  notesTotal: number
  meanCents: number | null // + sharp, - flat (in-tolerance-ish frames only)
  sungSeconds: number
  userLow: number | null
  userHigh: number | null
  suggestShift: number | null // semitones to add to the CURRENT key so the melody sits where the user sang
  tendency: 'sharp' | 'flat' | 'ok' | null
}

/** Original singer reference for the skill analysis (all on the song timeline). */
export interface Reference {
  contour: (number | null)[] // CREPE midi per `hop` seconds
  hop: number
  vocalDb: Float32Array // original vocal stem level per `hop` seconds (dBFS)
}

export interface Skill {
  score: number | null // 0..100, null = not enough material in this take
  value: string // short measured value for display
  tip: string // one-line coaching hint
  n: number // how many notes / phrases it was measured on
}

export interface SkillReport {
  timing: Skill // entering phrases on time
  sustain: Skill // holding long notes to the end
  steadiness: Skill // pitch staying put on long notes
  dynamics: Skill // following the original's loud/soft shape across phrases
  vibrato: Skill & { origNotes: number; userNotes: number; rate: number | null; extent: number | null }
}

interface UFrame {
  t: number
  m: number | null // folded to the target octave when octaveFree
  db: number
}

export function noteAt(notes: MelodyNote[], t: number): MelodyNote | null {
  let lo = 0
  let hi = notes.length - 1
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    if (notes[m].e < t) lo = m + 1
    else if (notes[m].s > t) hi = m - 1
    else return notes[m]
  }
  return null
}

export class Scorer {
  notes: MelodyNote[]
  state = new Map<MelodyNote, NoteState>()
  keyShift: number
  tolerance: number // semitones
  octaveFree: boolean
  hop: number
  private devs: number[] = [] // raw (unfolded) user - original melody, for key suggestion
  private inTol: number[] = []
  private userPitches: number[] = []
  private voicedFrames = 0
  ref: Reference | null
  // every frame of the take, split into passes (a new pass starts when the song jumps back: loop / seek)
  private passes: UFrame[][] = [[]]
  // live loudness: user dB minus original dB, median-normalised (mic gain is unknown)
  private loudDiff: number[] = []
  private userDbEma: number | null = null

  constructor(
    notes: MelodyNote[],
    opts: { keyShift?: number; tolerance?: number; octaveFree?: boolean; hop?: number; ref?: Reference | null } = {},
  ) {
    this.notes = notes
    this.keyShift = opts.keyShift ?? 0
    this.tolerance = opts.tolerance ?? 0.5
    this.octaveFree = opts.octaveFree ?? true
    this.hop = opts.hop ?? 256 / 24000
    this.ref = opts.ref ?? null
  }

  reset() {
    this.state.clear()
    this.devs = []
    this.inTol = []
    this.userPitches = []
    this.voicedFrames = 0
    this.passes = [[]]
    this.loudDiff = []
    this.userDbEma = null
  }

  /** Original vocal level (dBFS) around song time t (±0.15 s). */
  refDbAt(t: number): number | null {
    const r = this.ref
    if (!r) return null
    const a = Math.max(0, Math.floor((t - 0.15) / r.hop))
    const b = Math.min(r.vocalDb.length - 1, Math.ceil((t + 0.15) / r.hop))
    if (b < a) return null
    let p = 0
    for (let i = a; i <= b; i++) p += 10 ** (r.vocalDb[i] / 10)
    return 10 * Math.log10(p / (b - a + 1) + 1e-12)
  }

  add(t: number, userMidi: number | null, db = NaN): FrameResult {
    const target = noteAt(this.notes, t)
    let shown = userMidi
    const pass = this.passes[this.passes.length - 1]
    if (pass.length && t < pass[pass.length - 1].t - 0.2) this.passes.push([])
    this.passes[this.passes.length - 1].push({ t, m: userMidi, db })
    let loud: number | null = null
    if (userMidi != null) {
      this.voicedFrames++
      this.userPitches.push(userMidi)
      const rd = target && isFinite(db) ? this.refDbAt(t) : null
      if (rd != null && rd > -60) {
        this.userDbEma = this.userDbEma == null ? db : this.userDbEma + (db - this.userDbEma) * 0.08
        this.loudDiff.push(db - rd)
        if (this.loudDiff.length > 900) this.loudDiff.shift()
        // after ~3 s of singing we know this mic's gain; then compare shape, not absolute level
        if (this.loudDiff.length > 280) loud = Math.round(this.userDbEma - rd - med(this.loudDiff))
      }
    } else this.userDbEma = null
    if (!target) return { target: null, targetMidi: null, userMidi: shown, cents: null, ok: false, loud }
    const tm = target.midi + this.keyShift
    let st = this.state.get(target)
    if (!st) {
      st = { played: 0, voiced: 0, hit: 0 }
      this.state.set(target, st)
    }
    st.played++
    if (userMidi == null) return { target, targetMidi: tm, userMidi: null, cents: null, ok: false, loud }
    this.devs.push(userMidi - target.midi)
    if (this.octaveFree) shown = userMidi + 12 * Math.round((tm - userMidi) / 12)
    const diff = (shown as number) - tm
    const ok = Math.abs(diff) <= this.tolerance
    st.voiced++
    if (ok) st.hit++
    if (Math.abs(diff) <= 1) this.inTol.push(diff * 100)
    return { target, targetMidi: tm, userMidi: shown, cents: Math.round(diff * 100), ok, loud }
  }

  // ------------------------------------------------------------------ skill analysis (end of take)

  /** Frames of the latest pass that covers [a, b] (sorted by time), or null if none sang through it. */
  private span(a: number, b: number): UFrame[] | null {
    for (let i = this.passes.length - 1; i >= 0; i--) {
      const p = this.passes[i]
      if (!p.length || p[0].t > a + 0.05 || p[p.length - 1].t < b - 0.05) continue
      let lo = 0
      let hi = p.length
      while (lo < hi) {
        const m = (lo + hi) >> 1
        if (p[m].t < a) lo = m + 1
        else hi = m
      }
      const out: UFrame[] = []
      for (let k = lo; k < p.length && p[k].t <= b; k++) out.push(p[k])
      return out
    }
    return null
  }

  private fold(m: number, tm: number) {
    return this.octaveFree ? m + 12 * Math.round((tm - m) / 12) : m
  }

  private refSlice(a: number, b: number): { t: number; m: number }[] {
    const r = this.ref
    if (!r) return []
    const out: { t: number; m: number }[] = []
    for (let i = Math.max(0, Math.ceil(a / r.hop)); i * r.hop <= b && i < r.contour.length; i++) {
      const v = r.contour[i]
      if (v != null) out.push({ t: i * r.hop, m: v })
    }
    return out
  }

  /** Original melody (midi, current key) at song time t, linearly interpolated; null = unvoiced. */
  private refAt(t: number): number | null {
    const r = this.ref
    if (!r) return null
    const x = t / r.hop
    const i = Math.floor(x)
    const a = r.contour[i]
    const b = r.contour[i + 1]
    if (a == null || b == null) return null
    return a + (b - a) * (x - i) + this.keyShift
  }

  /**
   * Is the mic hearing the original singer from the speakers (guide vocal bleeding in)?
   * A person never follows the recording's micro pitch movement (vibrato phase, scoops) frame by
   * frame; a loudspeaker reproduces it exactly, at one constant delay. So: on held notes, find the
   * single delay at which the voice line matches the original line (shape and level) on most notes.
   */
  bleed(fromT = -Infinity): { suspect: boolean; notes: number; matched: number; lagMs: number | null } {
    const LAGS = Array.from({ length: 31 }, (_, i) => (i - 15) * 0.01)
    const hits = new Array(LAGS.length).fill(0)
    let notes = 0
    if (this.ref) {
      for (const n of this.notes) {
        if (n.e - n.s < 0.35 || n.e < fromT) continue
        const fr = this.span(n.s, n.e)
        if (!fr) continue
        const body = fr.filter((f) => f.m != null && f.t >= n.s + 0.06 && f.t <= n.e - 0.04)
        if (body.length < 15) continue
        // only notes where the original itself moves (vibrato, scoops) can prove anything
        const own = body.map((f) => this.refAt(f.t)).filter((v): v is number => v != null)
        if (own.length < 15 || std(own) * 100 < 6) continue
        notes++
        LAGS.forEach((lag, li) => {
          const u: number[] = []
          const r: number[] = []
          for (const f of body) {
            const rv = this.refAt(f.t - lag)
            if (rv != null) {
              u.push(f.m!)
              r.push(rv)
            }
          }
          if (u.length < 15) return
          const mad = med(u.map((x, i) => Math.abs(x - r[i]))) * 100
          if (mad < 25 && pearson(u, r) > 0.8) hits[li]++
        })
      }
    }
    const best = hits.indexOf(Math.max(...hits))
    const matched = notes ? hits[best] : 0
    return { suspect: notes >= 4 && matched / notes >= 0.6, notes, matched, lagMs: matched ? Math.round(LAGS[best] * 1000) : null }
  }

  analyze(): SkillReport {
    const notes = this.notes
    // ---- timing: first sung frame of each phrase vs the original's entry
    const offs: number[] = []
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i]
      if (i > 0 && n.s - notes[i - 1].e < 0.25) continue
      const fr = this.span(n.s - 0.4, n.s + 0.6)
      if (!fr) continue
      const tm = n.midi + this.keyShift
      for (let k = 0; k < fr.length; k++) {
        const f = fr[k]
        if (f.m == null || Math.abs(this.fold(f.m, tm) - tm) > 1.5) continue
        const after = fr.slice(k, k + 6).filter((x) => x.m != null).length
        if (after >= 4) {
          offs.push(f.t - n.s)
          break
        }
      }
    }
    const timing = skillTiming(offs)

    // ---- long notes: sustain, steadiness, vibrato
    let susN = 0
    let susAcc = 0
    let susFull = 0
    let stN = 0
    let stAcc = 0
    const drifts: number[] = []
    let vibOrig = 0
    let vibUser = 0
    let vibBoth = 0
    const vibRates: number[] = []
    const vibExt: number[] = []
    for (const n of notes) {
      const dur = n.e - n.s
      if (dur < 0.4) continue
      const tm = n.midi + this.keyShift
      const fr = this.span(n.s, n.e)
      if (!fr || fr.length < 8) continue
      const voicedIn = (a: number, b: number) => {
        const xs = fr.filter((f) => f.t >= a && f.t <= b)
        return xs.length ? xs.filter((f) => f.m != null && Math.abs(this.fold(f.m, tm) - tm) <= 2).length / xs.length : 0
      }
      const ref = this.refSlice(n.s, n.e)
      if (dur >= 0.6 && voicedIn(n.s, n.s + dur * 0.5) >= 0.5) {
        const refTail = ref.filter((p) => p.t >= n.s + dur * 0.65).length / Math.max(1, (dur * 0.35) / (this.ref?.hop || 0.02))
        if (!this.ref || refTail >= 0.6) {
          const c = Math.min(1, voicedIn(n.s + dur * 0.65, n.e - 0.03) / 0.8)
          susN++
          susAcc += c
          if (c >= 0.75) susFull++
        }
      }
      // pitch series of the body of the note (skip the attack)
      const body = fr.filter((f) => f.m != null && f.t >= n.s + 0.08 && f.t <= n.e - 0.04)
      if (body.length < 0.6 * ((dur - 0.12) / this.hop)) continue
      const ut = body.map((f) => f.t)
      const uc = body.map((f) => (this.fold(f.m!, tm) - tm) * 100)
      const rb = ref.filter((p) => p.t >= n.s + 0.08 && p.t <= n.e - 0.04)
      const uDrift = drift(ut, uc)
      const rDrift = rb.length >= 6 ? drift(rb.map((p) => p.t), rb.map((p) => (p.m - n.midi) * 100)) : 0
      stN++
      drifts.push(uDrift)
      stAcc += clamp01(1 - (Math.max(0, uDrift - rDrift) - 8) / 40)
      if (dur >= 0.5) {
        const seg = (ts: number[]) => ts.map((t, i) => [t, i] as const).filter(([t]) => t >= n.s + 0.15)
        const us = seg(ut)
        const uv = us.length >= 12 ? vibrato(us.map(([t]) => t), us.map(([, i]) => uc[i])) : null
        const rs = rb.filter((p) => p.t >= n.s + 0.15)
        const rv = rs.length >= 8 ? vibrato(rs.map((p) => p.t), rs.map((p) => (p.m - n.midi) * 100)) : null
        if (rv) vibOrig++
        if (uv) {
          vibUser++
          vibRates.push(uv.rate)
          vibExt.push(uv.extent)
        }
        if (rv && uv) vibBoth++
      }
    }
    const sustain: Skill = {
      score: susN >= 3 ? Math.round((susAcc / susN) * 100) : null,
      value: susN ? `ลากครบ ${susFull}/${susN} โน้ตยาว` : '—',
      tip:
        susN < 3
          ? 'ยังมีโน้ตยาวไม่พอให้วัด'
          : susAcc / susN >= 0.8
            ? 'ลากเสียงยาวได้จนสุดโน้ต'
            : 'เสียงหมดก่อนจบโน้ตยาว — หายใจลึกก่อนเข้าท่อน แล้วประคองลมไว้ใช้ท้ายเสียง',
      n: susN,
    }
    const md = drifts.length ? med(drifts) : null
    const stScore = stN >= 3 ? Math.round((stAcc / stN) * 100) : null
    const steadiness: Skill = {
      score: stScore,
      value: md == null ? '—' : `แกว่ง ±${Math.round(md)} cents`,
      tip:
        stScore == null
          ? 'ยังมีโน้ตยาวไม่พอให้วัด'
          : stScore >= 75
            ? 'เสียงนิ่งดีบนโน้ตยาว'
            : 'เสียงแกว่ง/ไหลบนโน้ตยาว — ประคองลมให้สม่ำเสมอ และจับโน้ตให้นิ่งแทนการเลื่อนหาเสียง',
      n: stN,
    }
    const rate = vibRates.length ? Math.round(med(vibRates) * 10) / 10 : null
    const extent = vibExt.length ? Math.round(med(vibExt)) : null
    const vibrato_: SkillReport['vibrato'] = {
      score: vibOrig >= 3 ? Math.round((Math.min(vibBoth, vibOrig) / vibOrig) * 100) : null,
      value: rate != null ? `สั่น ${rate} Hz ±${extent} cents (${vibUser} โน้ต)` : 'ยังไม่พบเสียงสั่น',
      tip:
        rate != null && rate > 7.5
          ? 'เสียงสั่นเร็วเกินไป อาจเกร็งคอ — ผ่อนคอ ให้สั่นช้าลงราว 5–6 ครั้งต่อวินาที'
          : extent != null && extent > 90
            ? 'เสียงสั่นกว้างเกินไป จนฟังเหมือนเพี้ยน — ลดความกว้างลง'
            : vibOrig < 3
              ? 'ต้นฉบับแทบไม่ใช้เสียงสั่น ร้องเสียงตรงได้เลย'
              : vibBoth / vibOrig >= 0.5
                ? 'ใส่เสียงสั่นตามต้นฉบับได้ดี'
                : `ต้นฉบับใช้เสียงสั่น (vibrato) ท้ายโน้ตยาว ${vibOrig} จุด — ลองปล่อยเสียงสั่นเบาๆ ช่วงท้ายโน้ต`,
      n: vibOrig,
      origNotes: vibOrig,
      userNotes: vibUser,
      rate,
      extent,
    }

    return { timing, sustain, steadiness, dynamics: this.dynamics(), vibrato: vibrato_ }
  }

  /** Loud/soft shape across phrases vs the original vocal (relative — mic gain cancels out). */
  private dynamics(): Skill {
    const none = (tip: string): Skill => ({ score: null, value: '—', tip, n: 0 })
    if (!this.ref) return none('ไม่มีข้อมูลเสียงต้นฉบับ')
    const phrases: MelodyNote[][] = []
    for (const n of this.notes) {
      const last = phrases[phrases.length - 1]
      if (last && n.s - last[last.length - 1].e < 0.3) last.push(n)
      else phrases.push([n])
    }
    const u: number[] = []
    const r: number[] = []
    for (const ph of phrases) {
      const a = ph[0].s
      const b = ph[ph.length - 1].e
      if (b - a < 1) continue
      const fr = this.span(a, b)
      if (!fr) continue
      const sung = fr.filter((f) => f.m != null && isFinite(f.db))
      if (sung.length < 0.4 * fr.length) continue
      const ud = powMean(sung.map((f) => f.db))
      const rv: number[] = []
      for (const n of ph) for (let i = Math.ceil(n.s / this.ref.hop); i * this.ref.hop <= n.e && i < this.ref.vocalDb.length; i++) rv.push(this.ref.vocalDb[i])
      if (!rv.length) continue
      u.push(ud)
      r.push(powMean(rv))
    }
    if (u.length < 6) return none('ร้องให้ครบอย่างน้อย 6 ท่อนเพื่อวัดดัง-เบา')
    if (std(r) < 1.2) return none('ท่อนที่ร้องนี้ต้นฉบับร้องดังเท่าๆ กันทั้งหมด จึงยังวัดดัง-เบาไม่ได้')
    const corr = pearson(u, r)
    const ratio = std(u) / Math.max(0.5, std(r))
    const score = Math.round(clamp01(corr / 0.7) * 100)
    return {
      score,
      value: `ตามต้นฉบับ r=${corr.toFixed(2)} · ช่วงดัง-เบา ${Math.round(std(u) * 2)} dB (ต้นฉบับ ${Math.round(std(r) * 2)} dB)`,
      tip:
        ratio < 0.5
          ? 'ร้องดังเท่ากันเกือบทุกท่อน — ต้นฉบับเบาในท่อนเล่าเรื่องและดันเสียงในท่อนฮุก ลองใส่น้ำหนักตาม'
          : ratio > 2.2
            ? 'ระดับเสียงขึ้นลงแรงกว่าต้นฉบับมาก — ถือไมค์ระยะเดิมตลอดเพลง'
            : score < 75
              ? 'ดัง-เบายังไม่ตามต้นฉบับ — ฟังว่าท่อนไหนต้นฉบับดันเสียง ท่อนไหนร้องเบา'
              : 'ใส่น้ำหนักดัง-เบาตามต้นฉบับได้ดี',
      n: u.length,
    }
  }

  /** Score a note: full marks when ≥ 70 % of its expected frames were sung on pitch. */
  noteScore(n: MelodyNote): number | null {
    const st = this.state.get(n)
    if (!st) return null
    const expected = Math.max(1, (n.e - n.s) / this.hop)
    if (st.played < expected * 0.6) return null // mostly skipped (seek) → not judged
    return Math.min(1, st.hit / (expected * 0.7))
  }

  summary(): Summary {
    let w = 0
    let acc = 0
    let hit = 0
    let total = 0
    for (const n of this.notes) {
      const sc = this.noteScore(n)
      if (sc == null) continue
      const d = n.e - n.s
      w += d
      acc += d * sc
      total++
      if (sc >= 0.5) hit++
    }
    const mean = this.inTol.length ? this.inTol.reduce((a, b) => a + b, 0) / this.inTol.length : null
    const sorted = [...this.userPitches].sort((a, b) => a - b)
    const q = (p: number) => (sorted.length ? sorted[Math.floor((sorted.length - 1) * p)] : null)
    let suggest: number | null = null
    if (this.devs.length * this.hop > 8) {
      const ds = [...this.devs].sort((a, b) => a - b)
      const med = ds[Math.floor(ds.length / 2)] - this.keyShift // relative to the current key
      let s = Math.round(med)
      if (this.octaveFree) s = ((((s + 6) % 12) + 12) % 12) - 6 // an octave apart is fine
      suggest = Math.abs(s) >= 2 ? Math.max(-6, Math.min(6, s)) : 0
    }
    return {
      score: w ? Math.round((acc / w) * 1000) / 10 : 0,
      notesHit: hit,
      notesTotal: total,
      meanCents: mean == null ? null : Math.round(mean),
      sungSeconds: Math.round(this.voicedFrames * this.hop * 10) / 10,
      userLow: q(0.1),
      userHigh: q(0.9),
      suggestShift: suggest,
      tendency: mean == null ? null : mean > 20 ? 'sharp' : mean < -20 ? 'flat' : 'ok',
    }
  }
}

// ------------------------------------------------------------------ helpers

function med(a: number[]): number {
  const s = [...a].sort((x, y) => x - y)
  return s[s.length >> 1]
}
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
function std(a: number[]): number {
  const m = a.reduce((x, y) => x + y, 0) / a.length
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length)
}
function pearson(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length
  const mb = b.reduce((x, y) => x + y, 0) / b.length
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb)
    saa += (a[i] - ma) ** 2
    sbb += (b[i] - mb) ** 2
  }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0
}
/** Mean in the power domain (what the ear calls "how loud was that phrase"). */
const powMean = (db: number[]) => 10 * Math.log10(db.reduce((x, d) => x + 10 ** (d / 10), 0) / db.length + 1e-12)

/** Centred moving average over `win` seconds (samples may be unevenly spaced). */
function movAvg(t: number[], v: number[], win: number): number[] {
  const out: number[] = []
  let a = 0
  let b = 0
  let sum = 0
  for (let i = 0; i < t.length; i++) {
    while (b < t.length && t[b] <= t[i] + win / 2) sum += v[b++]
    while (t[a] < t[i] - win / 2) sum -= v[a++]
    out.push(sum / (b - a))
  }
  return out
}

/** Slow pitch wander on a held note (cents): spread of the 150 ms average, so vibrato does not count. */
function drift(t: number[], c: number[]): number {
  return std(movAvg(t, c, 0.15))
}

/** Vibrato on a held note: 4–8.5 Hz oscillation of at least ±15 cents around the slow trend. */
export function vibrato(t: number[], c: number[]): { rate: number; extent: number } | null {
  const span = t[t.length - 1] - t[0]
  if (span < 0.3) return null
  const trend = movAvg(t, c, 0.2)
  const r = c.map((x, i) => x - trend[i])
  let sign = 0
  let cross = 0
  for (const x of r) {
    const s = x > 3 ? 1 : x < -3 ? -1 : 0 // small hysteresis: noise is not a cycle
    if (s && sign && s !== sign) cross++
    if (s) sign = s
  }
  const rate = cross / (2 * span)
  const extent = Math.SQRT2 * Math.sqrt(r.reduce((x, y) => x + y * y, 0) / r.length)
  return rate >= 4 && rate <= 8.5 && extent >= 15 && extent <= 200 ? { rate, extent } : null
}

function skillTiming(offs: number[]): Skill {
  if (offs.length < 3) return { score: null, value: '—', tip: 'ร้องให้ครบหลายท่อนเพื่อวัดจังหวะเข้า', n: offs.length }
  const m = med(offs)
  const s = [...offs].sort((x, y) => x - y)
  const iqr = s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)]
  const score = Math.round((offs.reduce((x, o) => x + clamp01(1 - (Math.abs(o) - 0.1) / 0.25), 0) / offs.length) * 100)
  const ms = Math.round(Math.abs(m) * 1000)
  let tip =
    m > 0.08
      ? `เข้าท่อนช้ากว่าต้นฉบับ ~${ms} ms — หายใจเตรียมไว้ก่อนถึงท่อน`
      : m < -0.08
        ? `เข้าท่อนก่อนจังหวะ ~${ms} ms — ฟังดนตรีให้ถึงจังหวะก่อน`
        : 'เข้าท่อนตรงจังหวะดี'
  if (Math.abs(m) > 0.08 && iqr < 0.08) tip += ' (ถ้าช้า/เร็วเท่ากันทุกท่อน อาจเป็นดีเลย์ของไมค์ — ปรับ "ชดเชยดีเลย์ไมค์" ในตัวเลือก)'
  return { score, value: `${m >= 0 ? 'ช้า' : 'เร็ว'} ${ms} ms (${offs.length} ท่อน)`, tip, n: offs.length }
}
