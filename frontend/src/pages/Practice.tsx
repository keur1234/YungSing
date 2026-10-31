import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { IAlert, IBack, IMic, IPause, IPlay, IRestart } from '../components/Icons'
import MicHttpsHelp from '../components/MicHttpsHelp'
import { Modal, Progress, useToast } from '../components/ui'
import { fmtTime, get, post, type Lyrics } from '../lib/api'
import { fetchAudio, StemEngine } from '../lib/audio'
import { isTyping, useLocalStorage } from '../lib/hooks'
import { OFFLINE } from '../lib/offline'
import { hzToMidi, micSupport, midiName, PitchInput, type PitchFrame } from '../lib/pitchDetect'
import { Scorer, type MelodyNote, type Reference, type SkillReport, type Summary } from '../lib/practiceScore'
import { VoiceTracker } from '../lib/voiceTrack'
import { measureLatency, type LatencyResult } from '../lib/calibrate'
import { ensureMicPermission, isNativeApp, openAppSettings } from '../lib/nativeMic'
import { deleteTake, getTake, listTakes, saveTake, TakeRecorder, type Take, type TakeInfo } from '../lib/takes'
import TakeStudio from '../components/TakeStudio'
import { LyricLineView, lyricView } from './Player'

interface PitchData {
  hop: number
  contour: (number | null)[]
  notes: MelodyNote[]
  range: { low: number; high: number; low_name: string; high_name: string } | null
  key: { label: string; correlation: number; tonic: string; mode: string } | null
  duration: number
}
interface TrailPt {
  t: number
  m: number | null
  ok: boolean
}

type SummaryFull = Summary & { skills: SkillReport; bleed: boolean }

const PAST = 2.5
const FUTURE = 4.5
const TOL: Record<string, number> = { easy: 1.0, normal: 0.5, strict: 0.3 }

export default function Practice() {
  const { songId = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [song, setSong] = useState<any>(null)
  const [lyrics, setLyrics] = useState<Lyrics | null>(null)
  const [pitch, setPitch] = useState<PitchData | null>(null)
  const [pitchJob, setPitchJob] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loadProg, setLoadProg] = useState<number | null>(null)
  const [ready, setReady] = useState(false)
  const engRef = useRef<StemEngine | null>(null)
  const micRef = useRef<PitchInput | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)

  const [micState, setMicState] = useState<'off' | 'starting' | 'on' | 'error'>('off')
  const [micErr, setMicErr] = useState<string | null>(null)
  const [micBlocked, setMicBlocked] = useState(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useLocalStorage('ys.micDevice', '')
  const [monitor, setMonitor] = useLocalStorage('ys.micMonitor', 0)
  const [guide, setGuide] = useLocalStorage('ys.practiceGuide', 0.35)
  const [volume, setVolume] = useLocalStorage('ys.volume', 0.9)
  const [level, setLevel] = useLocalStorage<'easy' | 'normal' | 'strict'>('ys.practiceLevel', 'normal')
  const [octaveFree, setOctaveFree] = useLocalStorage('ys.octaveFree', true)
  const [calibMs, setCalibMs] = useLocalStorage('ys.micCalibMs', 0)
  const [singer, setSinger] = useLocalStorage('ys.singer', '')
  const [headphones, setHeadphones] = useLocalStorage('ys.headphones', false)
  const [bleedWarn, setBleedWarn] = useState(false)
  const [calibOpen, setCalibOpen] = useState(false)
  const [record, setRecord] = useLocalStorage('ys.recordTakes', true)
  const recordRef = useRef(record)
  recordRef.current = record
  const recRef = useRef<TakeRecorder | null>(null)
  const [lastTake, setLastTake] = useState<Take | null>(null)
  const [openTake, setOpenTake] = useState<Take | null>(null)
  const [takesOpen, setTakesOpen] = useState(false)
  useEffect(() => micRef.current?.tap(record), [record, micState])
  const lastBleedCheck = useRef(0)
  const [key, setKey] = useState(0)
  const [tempo, setTempo] = useState(1)
  const tempoRef = useRef(1)
  const [variantMsg, setVariantMsg] = useState<string | null>(null)
  const [loopLine, setLoopLine] = useState<string | null>(null)
  const [showOpts, setShowOpts] = useState(false)
  const [live, setLive] = useState<{
    target: string | null
    user: string | null
    cents: number | null
    ok: boolean
    rms: number
    loud: number | null
    gate: number
  }>({ target: null, user: null, cents: null, ok: false, rms: 0, loud: null, gate: 0 })
  const [score, setScore] = useState<Summary | null>(null)
  const [summary, setSummary] = useState<SummaryFull | null>(null)
  const [vocalDb, setVocalDb] = useState<Float32Array | null>(null)
  const tracker = useRef(new VoiceTracker())
  const [history, setHistory] = useState<{ best: number | null; recent: any[] } | null>(null)

  const canvas = useRef<HTMLCanvasElement>(null)
  const scorerRef = useRef<Scorer | null>(null)
  const trail = useRef<TrailPt[]>([])
  const lastFrame = useRef<{ f: PitchFrame; r: ReturnType<Scorer['add']> | null; at: number } | null>(null)
  const sup = micSupport()

  // ---------------- load song, lyrics, stems, melody
  useEffect(() => {
    let cancelled = false
    const ac = new AbortController()
    const eng = new StemEngine(['instrumental', 'vocals'])
    engRef.current = eng
    ;(window as any).__ysPractice = {
      engine: eng,
      scorer: () => scorerRef.current,
      startTestInput,
      summary: () => scorerRef.current?.summary(),
      finish: () => finishRef.current(),
      recorder: () => recRef.current,
      mic: () => micRef.current,
    }
    ;(async () => {
      try {
        const [s, l] = await Promise.all([get(`/api/songs/${songId}`), get<Lyrics>(`/api/songs/${songId}/lyrics`)])
        if (cancelled) return
        setSong(s)
        setLyrics(l)
        if (!s.playable) throw new Error('เพลงนี้ยังไม่มีไฟล์สำหรับเล่น')
        const base = `/api/songs/${songId}/playback/${s.playback_rev}`
        await eng.load({ instrumental: `${base}/instrumental.flac`, vocals: `${base}/vocals.flac` }, setLoadProg, ac.signal)
        if (cancelled) return
        setDur(eng.duration)
        eng.onEnded = () => finishRef.current()
        recRef.current = new TakeRecorder(eng.ctx.sampleRate)
        const vb = eng.stems.get('vocals')?.buffer
        if (vb) setVocalDb(levelCurve(vb, REF_HOP))
        setReady(true)
        get(`/api/practice/sessions?song_id=${songId}`).then(setHistory).catch(() => {})
      } catch (e: any) {
        if (!cancelled && e.name !== 'AbortError') setErr(e.message)
      }
    })()
    return () => {
      cancelled = true
      ac.abort()
      eng.destroy()
      micRef.current?.destroy()
      micRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId])

  // melody (computed on the server once per playback revision)
  useEffect(() => {
    let stop = false
    const poll = async () => {
      try {
        const r = await get(`/api/songs/${songId}/pitch`)
        if (stop) return
        if (r.ready) {
          setPitch(r.data)
          setPitchJob(null)
          return
        }
        if (r.error && !r.job) return setErr(r.error)
        let j = r.job
        while (!stop && j && (j.status === 'queued' || j.status === 'running')) {
          setPitchJob(j)
          await new Promise((res) => setTimeout(res, 800))
          j = await get(`/api/jobs/${j.id}`)
        }
        if (stop) return
        if (j?.status === 'failed') {
          setPitchJob(j)
          return
        }
        poll()
      } catch (e: any) {
        if (!stop) setErr(e.message)
      }
    }
    poll()
    return () => {
      stop = true
    }
  }, [songId])

  useEffect(() => {
    if (!pitch) return
    const sr = engRef.current?.ctx.sampleRate || 48000
    const ref: Reference | null = vocalDb ? { contour: pitch.contour, hop: pitch.hop, vocalDb } : null
    if (ref && Math.abs(pitch.hop - REF_HOP) > 1e-6) ref.vocalDb = resampleCurve(vocalDb!, REF_HOP, pitch.hop)
    scorerRef.current = new Scorer(pitch.notes, { keyShift: key, tolerance: TOL[level], octaveFree, hop: 512 / sr, ref })
    trail.current = []
    setScore(null)
  }, [pitch, key, level, octaveFree, vocalDb])

  useEffect(() => engRef.current?.setMaster(volume), [volume, ready])
  useEffect(() => engRef.current?.setLevel('vocals', guide), [guide, ready])
  useEffect(() => micRef.current?.setMonitor(monitor), [monitor, micState])

  // ---------------- microphone
  /** Delay from "song scheduled" to "your voice arrives in the graph": speakers + mic + calibration. */
  const latency = () => {
    const eng = engRef.current!
    return ((eng.ctx as any).outputLatency || eng.ctx.baseLatency || 0) + (micRef.current?.inputLatency || 0) + calibRef.current / 1000
  }
  const onFrame = useCallback((f: PitchFrame) => {
    const eng = engRef.current
    const sc = scorerRef.current
    // noise gate, octave fixes and smoothing happen in the tracker; it may hold or release frames
    for (const v of tracker.current.push(f)) {
      let r: ReturnType<Scorer['add']> | null = null
      if (eng && eng.playing && sc) {
        const t = eng.positionAtContextTime(v.t - latency()) * tempoRef.current
        r = sc.add(t, v.midi, v.db)
        recRef.current?.pushFrame(t, v.midi)
        trail.current.push({ t, m: r.userMidi ?? v.midi, ok: r.ok })
        if (trail.current.length > 4000) trail.current.splice(0, 1000)
      }
      lastFrame.current = { f: { ...f, t: v.t, f0: v.midi != null ? 440 * 2 ** ((v.midi - 69) / 12) : 0 }, r, at: performance.now() }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** Raw mic audio → the take, placed on the song timeline with the same delay the scorer uses. */
  const onPcm = useCallback((t0: number, x: Float32Array) => {
    const eng = engRef.current
    const rec = recRef.current
    if (!eng?.playing || !rec || !recordRef.current) return
    const sr = eng.ctx.sampleRate
    const tt = t0 - latency()
    const skip = tt < eng.startedAt ? Math.ceil((eng.startedAt - tt) * sr) : 0 // before the music started
    if (skip >= x.length) return
    rec.pushPcm(skip ? x.subarray(skip) : x, eng.positionAtContextTime(tt + skip / sr))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const newMic = () => {
    const m = new PitchInput(engRef.current!.ctx)
    m.onFrame = onFrame
    m.onPcm = onPcm
    m.tap(recordRef.current)
    return m
  }
  const calibRef = useRef(calibMs)
  calibRef.current = calibMs

  const startMic = async (id = deviceId) => {
    if (!sup.ok) return
    setMicState('starting')
    setMicErr(null)
    try {
      const eng = engRef.current!
      if (!micRef.current) micRef.current = newMic()
      if (eng.ctx.state === 'suspended') await eng.ctx.resume()
      tracker.current = new VoiceTracker() // new mic / room: learn its noise floor again
      // Android app: ask Android itself — once it remembers a refusal the WebView fails silently
      if ((await ensureMicPermission()) === 'blocked') {
        setMicState('error')
        setMicBlocked(true)
        setMicErr('ไมโครโฟนถูกปิดไว้สำหรับแอปนี้ — กด “เปิดตั้งค่าแอป” → สิทธิ์ → ไมโครโฟน → อนุญาต แล้วกลับมากดเปิดไมค์อีกครั้ง')
        return
      }
      setMicBlocked(false)
      await micRef.current.startMic(id || undefined)
      // Android stops the mic when the app goes to the background; show it as off, not frozen
      micRef.current.stream?.getAudioTracks()[0]?.addEventListener('ended', () => {
        setMicState('off')
        setMicErr('ไมค์ถูกปิดโดยระบบ (เช่น สลับไปแอปอื่น) — กดเปิดไมค์อีกครั้ง')
      })
      micRef.current.setMonitor(monitor)
      setMicState('on')
      if (!headphones && guide > 0.05) {
        // through speakers the mic would hear the original singer and score it as you
        setGuide(0)
        toast('ปิดเสียงร้องไกด์ระหว่างเปิดไมค์ เพื่อไม่ให้ไมค์ได้ยินเสียงต้นฉบับ — ถ้าใส่หูฟัง ติ๊ก “ใส่หูฟัง” ในตัวเลือกแล้วเปิดไกด์คืนได้', 'info')
      }
      const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
      setDevices(list)
    } catch (e: any) {
      setMicState('error')
      setMicBlocked(isNativeApp() && e?.name === 'NotAllowedError')
      setMicErr(
        e?.name === 'NotAllowedError'
          ? isNativeApp()
            ? 'แอปยังไม่ได้รับสิทธิ์ไมโครโฟน — กด “เปิดตั้งค่าแอป” แล้วอนุญาตไมโครโฟน'
            : 'ไม่ได้รับอนุญาตให้ใช้ไมโครโฟน — กดไอคอนกุญแจ/ไมค์ในแถบที่อยู่ของเบราว์เซอร์แล้วอนุญาต'
          : e?.name === 'NotFoundError'
            ? 'ไม่พบไมโครโฟน — ตรวจว่าเสียบไมค์แล้ว และตั้งเป็นอุปกรณ์บันทึกเสียงใน Windows'
            : e?.name === 'NotReadableError'
              ? 'ไมโครโฟนถูกแอปอื่นใช้อยู่ (เช่น โทรศัพท์/อัดเสียง) — ปิดแอปนั้นแล้วลองใหม่'
              : `เปิดไมโครโฟนไม่สำเร็จ (${e?.name || 'error'}): ${e?.message || e}`,
      )
    }
  }
  const stopMic = () => {
    micRef.current?.stop()
    setMicState('off')
  }

  // Android app sent to the background: release the mic and pause, so coming back starts clean
  useEffect(() => {
    if (!isNativeApp()) return
    const onHide = () => {
      if (!document.hidden) return
      if (engRef.current?.playing) pause()
      if (micRef.current?.stream) {
        micRef.current.stop()
        setMicState('off')
      }
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Test hook: use a recorded take instead of the microphone (it plays in sync with the song). */
  async function startTestInput(url: string) {
    const eng = engRef.current!
    if (!micRef.current) micRef.current = newMic()
    const buf = await fetchAudio(url, eng.ctx)
    tracker.current = new VoiceTracker()
    await eng.play(0)
    setPlaying(true)
    const outLat = (eng.ctx as any).outputLatency || eng.ctx.baseLatency || 0
    // the "singer" hears the music outLat later, exactly like a person in the room
    await micRef.current.startBuffer(buf, eng.startedAt + outLat, 0)
    setMicState('on')
  }

  // ---------------- transport
  const play = async () => {
    const eng = engRef.current
    if (!eng?.loaded) return
    if (eng.position >= eng.duration - 0.05) {
      scorerRef.current?.reset()
      trail.current = []
    }
    await eng.play()
    setPlaying(true)
  }
  const pause = () => {
    engRef.current?.pause()
    setPlaying(false)
  }
  const newTake = () => {
    const eng = engRef.current
    if (eng) recRef.current = new TakeRecorder(eng.ctx.sampleRate)
  }
  const restart = () => {
    scorerRef.current?.reset()
    trail.current = []
    setSummary(null)
    newTake()
    engRef.current?.seek(loopLineRange()?.[0] ?? 0)
  }
  const seekSong = (t: number) => engRef.current?.seek(Math.max(0, t) / tempoRef.current)

  const finish = () => {
    setPlaying(false)
    const sc = scorerRef.current
    const s = sc?.summary()
    // keep what was sung, even without a score (e.g. a song with no extracted melody yet)
    const rec = recRef.current
    if (rec && rec.seconds >= 8) {
      const take = rec.finish({ songId, title: song?.title || '', score: s?.notesTotal ? s.score : null, key, tempo })
      if (take)
        saveTake(take)
          .then((removed) => {
            setLastTake(take)
            if (removed) toast(`ลบเสียงที่อัดเก่าสุด ${removed} รายการ (เก็บไว้ 15 รายการล่าสุด)`, 'info')
          })
          .catch((e) => toast(`เก็บเสียงที่อัดไม่สำเร็จ: ${e.message || e}`, 'error'))
    }
    newTake()
    if (!sc || !s || !s.notesTotal) return
    setSummary({ ...s, skills: sc.analyze(), bleed: sc.bleed().suspect })
  }
  const finishRef = useRef(finish)
  finishRef.current = finish

  // practise one lyric line in a loop
  const loopLineRange = (): [number, number] | null => {
    const ln = lyrics?.lines.find((l) => l.id === loopLine)
    return ln ? [Math.max(0, ln.start - 1.2), ln.end + 0.6] : null
  }
  useEffect(() => {
    const eng = engRef.current
    if (!eng) return
    const r = loopLineRange()
    eng.setLoop(r ? [r[0] / tempoRef.current, r[1] / tempoRef.current] : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopLine, tempo, ready])

  // ---------------- key / tempo (server-rendered variants, same as the player)
  const applyVariant = async (k: number, tp: number) => {
    setVariantMsg(`กำลังเตรียมเสียง คีย์ ${k > 0 ? '+' : ''}${k} · ${tp.toFixed(2)}x`)
    try {
      let r = await post(`/api/songs/${songId}/variant`, { key: k, tempo: tp })
      while (!r.ready) {
        const j = await get(`/api/jobs/${r.job.id}`)
        if (j.status === 'failed') throw new Error(j.error)
        setVariantMsg(`${j.message} ${j.progress != null ? Math.round(j.progress * 100) + '%' : ''}`)
        if (j.status === 'done') r = await post(`/api/songs/${songId}/variant`, { key: k, tempo: tp })
        else await new Promise((res) => setTimeout(res, 700))
      }
      const eng = engRef.current!
      const [inst, voc] = await Promise.all([fetchAudio(`${r.base}/instrumental.flac`, eng.ctx), fetchAudio(`${r.base}/vocals.flac`, eng.ctx)])
      const songPos = eng.position * tempoRef.current
      tempoRef.current = r.tempo
      eng.swapBuffers({ instrumental: inst, vocals: voc }, songPos / r.tempo)
      setKey(r.key)
      setTempo(r.tempo)
      setDur(eng.duration)
      setVariantMsg(null)
    } catch (e: any) {
      setVariantMsg(null)
      toast(`เปลี่ยนคีย์/ความเร็วไม่สำเร็จ: ${e.message}`, 'error')
    }
  }

  // ---------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey) return
      if (e.key === ' ') {
        e.preventDefault()
        if (playing) pause()
        else play()
      } else if (e.key === 'r' || e.key === 'R') restart()
      else if (e.key === 'ArrowLeft') seekSong(pos - 5)
      else if (e.key === 'ArrowRight') seekSong(pos + 5)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ---------------- drawing (rAF draws; time comes from the audio clock)
  const yRange = useMemo(() => {
    if (!pitch?.notes.length) return [55, 72]
    const ms = pitch.notes.map((n) => n.midi)
    return [Math.floor(Math.min(...ms)) - 4, Math.ceil(Math.max(...ms)) + 4]
  }, [pitch])

  useEffect(() => {
    let raf = 0
    let lastUi = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const eng = engRef.current
      const c = canvas.current
      if (!eng || !c) return
      const now = eng.position * tempoRef.current
      const tNow = performance.now()
      if (tNow - lastUi > 66) {
        lastUi = tNow
        setPos(now)
        setPlaying(eng.playing)
        const lf = lastFrame.current
        const fresh = lf && tNow - lf.at < 250
        const r = fresh ? lf!.r : null
        const tgt = scorerRef.current && pitch ? scorerRef.current.notes.find((n) => n.s <= now && n.e >= now) : null
        setLive({
          target: tgt ? midiName(tgt.midi + key) : null,
          user: fresh && lf!.f.f0 > 0 ? midiName(r?.userMidi ?? hzToMidi(lf!.f.f0)) : null,
          cents: r?.cents ?? null,
          ok: !!r?.ok,
          rms: fresh ? lf!.f.rms : 0,
          loud: fresh && lf!.f.f0 > 0 ? (r?.loud ?? null) : null,
          gate: 10 ** (tracker.current.gate().on / 20),
        })
        if (scorerRef.current && eng.playing) setScore(scorerRef.current.summary())
        if (scorerRef.current && eng.playing && tNow - lastBleedCheck.current > 4000) {
          lastBleedCheck.current = tNow
          setBleedWarn(scorerRef.current.bleed(now - 30).suspect)
        }
      }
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
      const [lo, hi] = [yRange[0] + key, yRange[1] + key]
      const x0 = w * 0.3
      const pxs = (w - x0) / FUTURE
      const tx = (t: number) => x0 + (t - now) * pxs
      const my = (m: number) => h - ((m - lo) / (hi - lo)) * h
      const rowH = h / (hi - lo)
      // semitone grid, C rows labelled
      for (let m = Math.ceil(lo); m <= hi; m++) {
        const y = my(m)
        const isC = ((m % 12) + 12) % 12 === 0
        g.fillStyle = isC ? 'rgba(255,255,255,.10)' : 'rgba(255,255,255,.035)'
        g.fillRect(0, y, w, 1)
        if (isC || m === Math.ceil(lo)) {
          g.fillStyle = 'rgba(255,255,255,.45)'
          g.font = '11px ui-monospace, Consolas, monospace'
          g.fillText(midiName(m), 6, y - 3)
        }
      }
      // target notes (original singer)
      const sc = scorerRef.current
      if (pitch) {
        for (const n of pitch.notes) {
          if (n.e < now - PAST || n.s > now + FUTURE) continue
          const xa = tx(n.s)
          const xb = tx(n.e)
          const y = my(n.midi + key)
          const judged = n.e < now ? sc?.noteScore(n) : null
          const cur = n.s <= now && n.e >= now
          g.fillStyle =
            judged == null
              ? cur
                ? 'rgba(255,203,92,.95)'
                : n.e < now
                  ? 'rgba(160,160,170,.35)'
                  : 'rgba(253,181,41,.75)'
              : judged >= 0.5
                ? 'rgba(70,211,154,.85)'
                : 'rgba(255,100,100,.55)'
          const bh = Math.max(6, rowH * 0.7)
          roundRect(g, xa, y - bh / 2, Math.max(4, xb - xa - 2), bh, Math.min(8, bh / 2))
          g.fill()
        }
      }
      // user's voice
      g.lineWidth = 3
      g.lineCap = 'round'
      let prev: TrailPt | null = null
      for (const p of trail.current) {
        if (p.t < now - PAST - 0.1 || p.t > now + 0.2) {
          prev = null
          continue
        }
        if (p.m == null) {
          prev = null
          continue
        }
        const x = tx(p.t)
        const y = Math.min(h - 3, Math.max(3, my(p.m)))
        g.strokeStyle = p.ok ? '#46d39a' : '#ff7a6b'
        g.fillStyle = g.strokeStyle
        if (prev && prev.m != null && p.t - prev.t < 0.06) {
          g.beginPath()
          g.moveTo(tx(prev.t), Math.min(h - 3, Math.max(3, my(prev.m))))
          g.lineTo(x, y)
          g.stroke()
        } else {
          g.beginPath()
          g.arc(x, y, 2, 0, Math.PI * 2)
          g.fill()
        }
        prev = p
      }
      // playhead
      g.fillStyle = 'rgba(255,255,255,.8)'
      g.fillRect(x0, 0, 2, h)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [pitch, yRange, key])

  const lines = useMemo(() => lyrics?.lines || [], [lyrics])
  const view = useMemo(() => lyricView(lines, pos), [lines, pos])
  const hasWords = lines.some((l) => l.words?.length) && lyrics?.word_timing !== 'none'

  const saveSession = async (s: SummaryFull) => {
    const skills = Object.fromEntries(Object.entries(s.skills).map(([k, v]) => [k, v.score]))
    try {
      const r = await post('/api/practice/sessions', {
        song_id: songId,
        singer,
        score: s.score,
        notes_hit: s.notesHit,
        notes_total: s.notesTotal,
        mean_cents: s.meanCents,
        key_shift: key,
        tempo,
        sung_seconds: s.sungSeconds,
        details: { level, octaveFree, calibMs, userLow: s.userLow, userHigh: s.userHigh, suggestShift: s.suggestShift, skills, bleed: s.bleed },
      })
      setHistory(r)
      toast('บันทึกผลการฝึกแล้ว', 'ok')
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  return (
    <div className={`player practice ${showOpts ? 'show-more' : ''}`}>
      <div className="player-bg stage" />
      <div className="player-top">
        <button className="btn ghost" onClick={() => nav(-1)} aria-label="กลับ">
          <IBack size={18} />
        </button>
        <div style={{ minWidth: 0 }}>
          <div className="tiny" style={{ color: 'var(--amber-2)', letterSpacing: '.08em' }}>
            โหมดฝึกร้อง
          </div>
          <div className="ellipsis" style={{ fontFamily: 'var(--font-head)', fontSize: '1.15rem' }}>
            {song?.title || '…'}
          </div>
        </div>
        <div className="spacer" />
        {pitch?.key && (
          <span className="badge amber" title={`ประมาณจากโน้ตที่ถอดได้ (ค่าความสัมพันธ์ ${pitch.key.correlation})`}>
            {pitch.key.correlation >= 0.6 ? `คีย์ ~${pitch.key.label}` : 'คีย์ไม่ชัด'}
            {key ? ` (${key > 0 ? '+' : ''}${key})` : ''}
          </span>
        )}
        {pitch?.range && (
          <span className="badge" title="ช่วงเสียงของนักร้องต้นฉบับ (5–95 เปอร์เซ็นไทล์)">
            ช่วงเสียง {midiName(pitch.range.low + key)}–{midiName(pitch.range.high + key)}
          </span>
        )}
        {history?.best != null && <span className="badge ok">ดีที่สุด {history.best}</span>}
      </div>

      <div className="practice-main">
        {err ? (
          <div className="error-box" style={{ margin: 'auto' }}>
            <IAlert size={20} /> {err}
          </div>
        ) : !ready || !pitch ? (
          <div className="col" style={{ margin: 'auto', alignItems: 'center', width: 'min(440px, 86vw)', gap: 14 }}>
            <img src="/brand/logo-light.png" alt="Young Sing" style={{ height: 56 }} />
            {!ready && (
              <>
                <div className="muted">กำลังโหลดเพลง…</div>
                <Progress value={loadProg} />
              </>
            )}
            {ready && !pitch && (
              <>
                <div className="muted">{pitchJob?.status === 'failed' ? 'ถอดทำนองไม่สำเร็จ' : 'กำลังถอดทำนองของนักร้อง (ครั้งแรกของเพลงนี้)…'}</div>
                {pitchJob?.status === 'failed' ? (
                  <div className="error-box">{pitchJob.error}</div>
                ) : (
                  <Progress value={pitchJob?.status === 'running' ? pitchJob.progress : null} />
                )}
                <div className="tiny faint">{pitchJob?.message}</div>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="roll-wrap">
              <canvas ref={canvas} className="roll" />
              <div className="note-readout">
                <div>
                  <div className="tiny muted">โน้ตต้นฉบับ</div>
                  <div className="big">{live.target || '—'}</div>
                </div>
                <div>
                  <div className="tiny muted">เสียงคุณ</div>
                  <div className={`big ${live.user ? (live.ok ? 'ok' : 'off') : ''}`}>{live.user || '—'}</div>
                </div>
                <div style={{ minWidth: 92 }}>
                  {live.cents != null && live.target && (
                    <div className={`cents ${live.ok ? 'ok' : 'off'}`}>
                      {live.ok ? 'ตรงแล้ว' : live.cents > 0 ? 'สูงไป ↓' : 'ต่ำไป ↑'}
                      <div className="tiny mono">
                        {live.cents > 0 ? '+' : ''}
                        {live.cents} cents
                      </div>
                    </div>
                  )}
                </div>
                {live.loud != null && Math.abs(live.loud) >= 6 && (
                  <div title="เทียบกับน้ำหนักเสียงของต้นฉบับในท่อนนี้ (ปรับตามระดับไมค์ของคุณแล้ว)">
                    <div className="tiny muted">ดัง-เบา</div>
                    <div className="cents off">{live.loud > 0 ? 'เบาลงหน่อย' : 'ดันเสียงขึ้น'}</div>
                  </div>
                )}
              </div>
              {bleedWarn && micState === 'on' && (
                <div className="bleed-warn" role="alert">
                  <IAlert size={18} />
                  <div style={{ flex: 1 }}>ไมค์ได้ยินเสียงนักร้องต้นฉบับจากลำโพง — คะแนนช่วงนี้อาจไม่ใช่เสียงคุณ</div>
                  {guide > 0 && (
                    <button className="btn sm" onClick={() => setGuide(0)}>
                      ปิดเสียงไกด์
                    </button>
                  )}
                </div>
              )}
              {score && score.notesTotal > 0 && (
                <div className="live-score">
                  <div className="tiny muted">คะแนน</div>
                  <div className="big">{Math.round(score.score)}</div>
                  <div className="tiny muted">
                    {score.notesHit}/{score.notesTotal} โน้ต
                  </div>
                </div>
              )}
            </div>
            <div className="practice-lyrics">
              {view.cur ? (
                <>
                  <LyricLineView line={view.cur} t={pos} mode={hasWords ? 'word' : 'line'} active={view.active} />
                  <div className="lyric-next">{view.next?.text || ''}</div>
                </>
              ) : view.kind === 'interlude' ? (
                <div className="interlude">
                  ♪ ดนตรี ♪ <span className="mono" style={{ fontSize: '.6em', opacity: 0.7 }}>{Math.ceil(view.untilNext)}s</span>
                </div>
              ) : lines.length === 0 ? (
                <div className="lyric-next">เพลงนี้ไม่มีเนื้อร้อง — ร้องตามแถบโน้ตได้เลย</div>
              ) : null}
            </div>
          </>
        )}
      </div>

      <div className="player-bottom">
        <div className="row small" style={{ marginBottom: 6 }}>
          <span className="mono">{fmtTime(pos)}</span>
          <div className="spacer" />
          {variantMsg && (
            <span className="row">
              <div className="spinner" /> {variantMsg}
            </span>
          )}
          <div className="spacer" />
          <span className="mono">{fmtTime(dur * tempo)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={dur * tempo || 1}
          step={0.1}
          value={pos}
          onChange={(e) => seekSong(+e.target.value)}
          style={{ width: '100%' }}
          aria-label="ตำแหน่งเพลง"
        />
        <div className="controls-panel" style={{ opacity: 1 }}>
          <button className="btn icon ghost" onClick={restart} title="เริ่มใหม่ (R)">
            <IRestart size={20} />
          </button>
          <button className="big-play" disabled={!ready || !pitch} onClick={() => (playing ? pause() : play())}>
            {playing ? <IPause size={26} /> : <IPlay size={26} />}
          </button>
          {sup.ok ? (
            <div className="ctl-group">
              <button className={`btn sm ${micState === 'on' ? 'on' : ''}`} onClick={() => (micState === 'on' ? stopMic() : startMic())} disabled={micState === 'starting'}>
                <IMic size={16} /> {micState === 'on' ? 'ไมค์เปิด' : micState === 'starting' ? 'กำลังเปิด…' : 'เปิดไมค์'}
              </button>
              {micState === 'on' && (
                <div className="meter" title="ระดับเสียงไมค์ — เส้นขาวคือระดับที่ระบบเริ่มฟัง (ปรับตามเสียงรบกวนในห้องอัตโนมัติ)">
                  <div style={{ width: `${Math.min(100, live.rms * 400)}%`, opacity: live.rms >= live.gate ? 1 : 0.4 }} />
                  <i style={{ left: `${Math.min(100, live.gate * 400)}%` }} />
                </div>
              )}
              {devices.length > 1 && (
                <select
                  className="input"
                  style={{ width: 150, padding: '4px 8px', background: 'transparent', border: 'none' }}
                  value={deviceId}
                  onChange={(e) => {
                    setDeviceId(e.target.value)
                    startMic(e.target.value)
                  }}
                >
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || 'ไมโครโฟน'}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <span className="badge danger" title={sup.reason}>
              ไมค์ใช้ไม่ได้ในหน้านี้
            </span>
          )}
          <div className="ctl-group more" title="ระดับเสียงเพลง">
            <span className="lbl">เพลง</span>
            <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(+e.target.value)} style={{ width: 70 }} />
          </div>
          <div className="ctl-group more" title="เสียงร้องต้นฉบับช่วยนำ">
            <span className="lbl">ไกด์</span>
            <input type="range" min={0} max={1} step={0.01} value={guide} onChange={(e) => setGuide(+e.target.value)} style={{ width: 80 }} />
          </div>
          <div className="ctl-group more" title="ได้ยินเสียงตัวเองผ่านลำโพง/หูฟัง (มีดีเลย์)">
            <span className="lbl">เสียงตัวเอง</span>
            <input type="range" min={0} max={1} step={0.01} value={monitor} disabled={micState !== 'on'} onChange={(e) => setMonitor(+e.target.value)} style={{ width: 70 }} />
          </div>
          {!OFFLINE && <div className="ctl-group">
            <span className="lbl">คีย์</span>
            <button className="btn icon sm ghost" disabled={!!variantMsg || key <= -6} onClick={() => applyVariant(key - 1, tempo)}>
              −
            </button>
            <span className="val">{key > 0 ? `+${key}` : key}</span>
            <button className="btn icon sm ghost" disabled={!!variantMsg || key >= 6} onClick={() => applyVariant(key + 1, tempo)}>
              +
            </button>
          </div>}
          {!OFFLINE && <div className="ctl-group more">
            <span className="lbl">ความเร็ว</span>
            <button className="btn icon sm ghost" disabled={!!variantMsg || tempo <= 0.75} onClick={() => applyVariant(key, Math.round((tempo - 0.05) * 100) / 100)}>
              −
            </button>
            <span className="val">{tempo.toFixed(2)}x</span>
            <button className="btn icon sm ghost" disabled={!!variantMsg || tempo >= 1.25} onClick={() => applyVariant(key, Math.round((tempo + 0.05) * 100) / 100)}>
              +
            </button>
          </div>}
          <button className={`btn sm ${showOpts ? 'on' : ''}`} onClick={() => setShowOpts(!showOpts)}>
            ตัวเลือก
          </button>
          <button className="btn sm" disabled={!score?.notesTotal} onClick={finish}>
            ดูสรุปผล
          </button>
        </div>
        {showOpts && (
        <div className="controls-panel" style={{ opacity: 1 }}>
          <div className="ctl-group">
            <span className="lbl">ระดับ</span>
            <select className="input" style={{ width: 'auto', padding: '4px 8px', background: 'transparent', border: 'none' }} value={level} onChange={(e) => setLevel(e.target.value as any)}>
              <option value="easy">ง่าย (±100 cents)</option>
              <option value="normal">ปกติ (±50 cents)</option>
              <option value="strict">เข้ม (±30 cents)</option>
            </select>
          </div>
          <label className="ctl-group small" title="ผู้หญิงร้องเพลงผู้ชาย (หรือกลับกัน) ห่างกัน 1 อ็อกเทฟก็นับว่าตรง">
            <input type="checkbox" checked={octaveFree} onChange={(e) => setOctaveFree(e.target.checked)} /> ไม่สนอ็อกเทฟ
          </label>
          <label className="ctl-group small" title="ใส่หูฟังแล้ว ไมค์จะไม่ได้ยินเสียงไกด์ — เปิดเสียงร้องไกด์ระหว่างฝึกได้">
            <input type="checkbox" checked={headphones} onChange={(e) => setHeadphones(e.target.checked)} /> ใส่หูฟัง
          </label>
          <label className="ctl-group small" title="เก็บเสียงร้องไว้ในเครื่องนี้ เพื่อฟังย้อนพร้อมดนตรีและใส่เอฟเฟกต์">
            <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} /> อัดเสียงไว้ฟังย้อน
          </label>
          <button className="btn sm" onClick={() => setTakesOpen(true)}>
            เสียงที่อัดไว้
          </button>
          {lines.length > 0 && (
            <div className="ctl-group">
              <span className="lbl">ฝึกท่อน</span>
              <select className="input" style={{ width: 170, padding: '4px 8px', background: 'transparent', border: 'none' }} value={loopLine || ''} onChange={(e) => setLoopLine(e.target.value || null)}>
                <option value="">ทั้งเพลง</option>
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {fmtTime(l.start)} {l.text.slice(0, 26)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="ctl-group" title="ถ้าเส้นเสียงของคุณเลื่อนช้า/เร็วกว่าแถบโน้ตเสมอ ปรับค่านี้">
            <span className="lbl">ชดเชยดีเลย์ไมค์</span>
            <button className="btn icon sm ghost" onClick={() => setCalibMs(calibMs - 10)}>
              −
            </button>
            <span className="val mono" style={{ minWidth: 58 }}>
              {calibMs} ms
            </span>
            <button className="btn icon sm ghost" onClick={() => setCalibMs(calibMs + 10)}>
              +
            </button>
            {sup.ok && (
              <button className="btn sm" onClick={() => setCalibOpen(true)}>
                วัดอัตโนมัติ
              </button>
            )}
          </div>
        </div>
        )}
        {!window.isSecureContext && (
          <div style={{ marginTop: 10, maxWidth: 640 }}>
            <MicHttpsHelp compact />
          </div>
        )}
        {window.isSecureContext && (micErr || !sup.ok || micState === 'on') && (
          <div className="tiny" style={{ marginTop: 8, color: micErr || !sup.ok ? '#ffb4b4' : 'var(--faint)' }}>
            {micErr ||
              sup.reason ||
              'แนะนำให้ใส่หูฟัง: ถ้าเสียงเพลงจากลำโพงเข้าไมค์ ระบบอาจจับเสียงเพลงแทนเสียงคุณ · เสียงตัวเองที่ได้ยินผ่านเบราว์เซอร์มีดีเลย์เสมอ'}
            {micBlocked && (
              <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => openAppSettings()}>
                เปิดตั้งค่าแอป
              </button>
            )}
          </div>
        )}
      </div>

      {takesOpen && (
        <Modal onClose={() => setTakesOpen(false)}>
          <TakeList
            songId={songId}
            onOpen={async (id) => {
              const t = await getTake(id)
              if (!t) return toast('ไม่พบไฟล์เสียงนี้แล้ว', 'error')
              pause()
              setTakesOpen(false)
              setOpenTake(t)
            }}
            onClose={() => setTakesOpen(false)}
          />
        </Modal>
      )}
      {calibOpen && (
        <Modal onClose={() => setCalibOpen(false)}>
          <CalibrateDialog
            run={async (signal) => {
              const eng = engRef.current!
              if (eng.playing) pause()
              if (micState !== 'on') await startMic()
              if (!micRef.current) throw new Error('เปิดไมโครโฟนไม่สำเร็จ')
              return measureLatency(eng.ctx, micRef.current, { signal })
            }}
            onApply={(ms) => {
              setCalibMs(ms)
              setCalibOpen(false)
              toast(`ตั้งชดเชยดีเลย์ไมค์เป็น ${ms} ms แล้ว`, 'ok')
            }}
            onClose={() => setCalibOpen(false)}
          />
        </Modal>
      )}
      {summary && (
        <Modal onClose={() => setSummary(null)}>
          <h2 style={{ marginBottom: 4 }}>สรุปการฝึกร้อง</h2>
          <div className="muted small" style={{ marginBottom: 16 }}>
            {song?.title} · คีย์ {key > 0 ? '+' : ''}
            {key} · ความเร็ว {tempo.toFixed(2)}x · ระดับ {level === 'easy' ? 'ง่าย' : level === 'strict' ? 'เข้ม' : 'ปกติ'}
          </div>
          <div className="row" style={{ alignItems: 'flex-end', gap: 24, marginBottom: 16 }}>
            <div>
              <div className="tiny muted">คะแนน</div>
              <div style={{ fontFamily: 'var(--font-head)', fontSize: '3.4rem', lineHeight: 1, color: 'var(--amber-2)' }}>{Math.round(summary.score)}</div>
            </div>
            <dl className="kv">
              <dt>โน้ตที่ร้องตรง</dt>
              <dd>
                {summary.notesHit}/{summary.notesTotal}
              </dd>
              <dt>เวลาที่ร้อง</dt>
              <dd>{summary.sungSeconds} วินาที</dd>
              {summary.userLow != null && (
                <>
                  <dt>ช่วงเสียงที่คุณร้อง</dt>
                  <dd>
                    {midiName(summary.userLow)}–{midiName(summary.userHigh!)}
                  </dd>
                </>
              )}
            </dl>
          </div>
          {summary.bleed && (
            <div className="note" style={{ marginBottom: 10 }}>
              <IAlert size={18} /> ระบบได้ยินเสียงนักร้องต้นฉบับจากลำโพงเข้าไมค์ คะแนนรอบนี้อาจสูงเกินจริง — ใส่หูฟัง หรือปิดเสียงร้องไกด์แล้วลองใหม่
            </div>
          )}
          {summary.tendency && (
            <div className={`note ${summary.tendency === 'ok' ? 'info' : ''}`} style={{ marginBottom: 10 }}>
              {summary.tendency === 'ok'
                ? `ระดับเสียงเฉลี่ยใกล้เคียงโน้ตดีมาก (เฉลี่ย ${summary.meanCents} cents)`
                : summary.tendency === 'sharp'
                  ? `ส่วนใหญ่ร้องสูงกว่าโน้ตเล็กน้อย (เฉลี่ย +${summary.meanCents} cents) — ลองผ่อนเสียงลง`
                  : `ส่วนใหญ่ร้องต่ำกว่าโน้ตเล็กน้อย (เฉลี่ย ${summary.meanCents} cents) — ลองดันเสียงขึ้นอีกนิด`}
            </div>
          )}
          {!OFFLINE && summary.suggestShift != null && summary.suggestShift !== 0 && (
            <div className="note" style={{ marginBottom: 10 }}>
              <div style={{ flex: 1 }}>
                ช่วงเสียงที่คุณร้องห่างจากทำนองประมาณ {summary.suggestShift > 0 ? '+' : ''}
                {summary.suggestShift} ครึ่งเสียง — ลองเปลี่ยนคีย์เป็น {key + summary.suggestShift > 0 ? '+' : ''}
                {Math.max(-6, Math.min(6, key + summary.suggestShift))}
              </div>
              <button
                className="btn sm primary"
                onClick={() => {
                  setSummary(null)
                  applyVariant(Math.max(-6, Math.min(6, key + summary.suggestShift!)), tempo)
                }}
              >
                ใช้คีย์นี้
              </button>
            </div>
          )}
          <SkillPanel skills={summary.skills} />
          {lastTake && (
            <button className="btn" style={{ width: '100%', marginBottom: 12 }} onClick={() => setOpenTake(lastTake)}>
              <IPlay size={16} /> ฟังเสียงที่อัด (ใส่ Reverb / Echo / Pitch ได้)
            </button>
          )}
          <label className="field" style={{ marginBottom: 12 }}>
            ชื่อผู้ร้อง (บันทึกคะแนน)
            <input className="input" value={singer} maxLength={40} onChange={(e) => setSinger(e.target.value)} />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setSummary(null)}>
              ปิด
            </button>
            <button className="btn" onClick={() => { setSummary(null); restart() }}>
              ฝึกอีกรอบ
            </button>
            <button className="btn primary" onClick={() => { saveSession(summary); setSummary(null) }}>
              บันทึกผล
            </button>
          </div>
          {history?.recent?.length ? (
            <div className="small muted" style={{ marginTop: 14 }}>
              ล่าสุด: {history.recent.slice(0, 5).map((r: any) => `${r.singer || '—'} ${r.score}`).join(' · ')}
            </div>
          ) : null}
          <div className="tiny faint" style={{ marginTop: 10 }}>
            คะแนนเทียบกับทำนองที่ AI ถอดจากเสียงร้องต้นฉบับ ซึ่งอาจมีโน้ตผิดในบางช่วง ใช้เป็นแนวทางฝึก ไม่ใช่การตัดสินแบบมืออาชีพ
          </div>
        </Modal>
      )}
      {/* last, so it stacks above the summary it was opened from */}
      {openTake && (
        <Modal wide onClose={() => setOpenTake(null)}>
          <TakeStudio
            take={openTake}
            notes={pitch?.notes || []}
            songKey={pitch?.key ?? null}
            music={
              openTake.key === key && Math.abs(openTake.tempo - tempo) < 1e-6 && engRef.current
                ? { instrumental: engRef.current.stems.get('instrumental')?.buffer ?? null, vocals: engRef.current.stems.get('vocals')?.buffer ?? null }
                : null
            }
            onClose={() => setOpenTake(null)}
          />
        </Modal>
      )}
    </div>
  )
}

function TakeList({ songId, onOpen, onClose }: { songId: string; onOpen: (id: string) => void; onClose: () => void }) {
  const [items, setItems] = useState<TakeInfo[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = () =>
    listTakes(songId)
      .then(setItems)
      .catch((e) => setErr(e.message || String(e)))
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId])
  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>เสียงที่อัดไว้</h2>
      <div className="tiny muted" style={{ marginBottom: 12 }}>
        เก็บในเครื่องนี้เท่านั้น (15 รายการล่าสุดของทุกเพลง) — จบเพลงหรือกด “ดูสรุปผล” เพื่อเก็บเสียงรอบนั้น
      </div>
      {err && <div className="error-box">{err}</div>}
      {items && !items.length && <div className="muted small">ยังไม่มีเสียงที่อัดของเพลงนี้</div>}
      <div className="col" style={{ gap: 6 }}>
        {items?.map((t) => (
          <div key={t.id} className="row" style={{ gap: 8 }}>
            <button className="btn" style={{ flex: 1, justifyContent: 'flex-start' }} onClick={() => onOpen(t.id)}>
              <IPlay size={14} /> {new Date(t.createdAt).toLocaleString('th-TH')} · {t.seconds} วิ
              {t.score != null ? ` · ${Math.round(t.score)} คะแนน` : ''}
              {t.key || t.tempo !== 1 ? ` · คีย์ ${t.key > 0 ? '+' : ''}${t.key} ${t.tempo.toFixed(2)}x` : ''}
            </button>
            <button
              className="btn icon ghost"
              title="ลบ"
              onClick={async () => {
                await deleteTake(t.id)
                load()
              }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
        <button className="btn ghost" onClick={onClose}>
          ปิด
        </button>
      </div>
    </div>
  )
}

function CalibrateDialog({
  run,
  onApply,
  onClose,
}: {
  run: (signal: AbortSignal) => Promise<LatencyResult>
  onApply: (ms: number) => void
  onClose: () => void
}) {
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'error'>('idle')
  const [res, setRes] = useState<LatencyResult | null>(null)
  const [msg, setMsg] = useState('')
  const ac = useRef<AbortController | null>(null)
  useEffect(() => () => ac.current?.abort(), [])
  const go = async () => {
    ac.current = new AbortController()
    setState('running')
    try {
      setRes(await run(ac.current.signal))
      setState('done')
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      setMsg(e.message || String(e))
      setState('error')
    }
  }
  return (
    <div>
      <h2 style={{ marginBottom: 8 }}>วัดดีเลย์ไมค์อัตโนมัติ</h2>
      <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.7, marginBottom: 12 }}>
        <li>
          <b>ถอดหูฟัง</b> เปิดลำโพงพอได้ยินชัด แล้ววางไมค์ (หรือมือถือ) ให้ใกล้ลำโพง
        </li>
        <li>กด “เริ่มวัด” แล้วเงียบไว้ ระบบจะเล่นเสียงบี๊บ 8 ครั้ง (ประมาณ 5 วินาที)</li>
        <li className="muted">ถ้าต้องใส่หูฟัง: ปรบมือหรือพูด “ตะ” ให้ตรงกับเสียงบี๊บแต่ละครั้ง</li>
      </ol>
      {state === 'running' && (
        <div className="row muted" style={{ marginBottom: 12 }}>
          <div className="spinner" /> กำลังฟังเสียงบี๊บ…
        </div>
      )}
      {state === 'error' && (
        <div className="error-box" style={{ marginBottom: 12 }}>
          <IAlert size={18} /> {msg}
        </div>
      )}
      {state === 'done' && res && (
        <div className="note info" style={{ marginBottom: 12 }}>
          ดีเลย์รวมลำโพง → ไมค์ {res.totalMs} ms (ได้ยิน {res.found}/{res.beeps} ครั้ง, คลาดกัน ±{Math.round(res.spreadMs / 2)} ms) → ชดเชยเพิ่ม{' '}
          <b>{res.calibMs} ms</b>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>
          ปิด
        </button>
        {state === 'done' && res ? (
          <button className="btn primary" onClick={() => onApply(res.calibMs)}>
            ใช้ค่านี้
          </button>
        ) : (
          <button className="btn primary" disabled={state === 'running'} onClick={go}>
            {state === 'error' ? 'ลองใหม่' : 'เริ่มวัด'}
          </button>
        )}
      </div>
    </div>
  )
}

const SKILLS: { k: keyof SkillReport; label: string }[] = [
  { k: 'timing', label: 'จังหวะเข้าท่อน' },
  { k: 'sustain', label: 'ลากเสียงยาว' },
  { k: 'steadiness', label: 'ความนิ่งของเสียง' },
  { k: 'dynamics', label: 'ดัง-เบาตามต้นฉบับ' },
  { k: 'vibrato', label: 'เสียงสั่น (vibrato)' },
]

function SkillPanel({ skills }: { skills: SkillReport }) {
  return (
    <div className="skills">
      <div className="tiny muted" style={{ marginBottom: 6 }}>
        ทักษะอื่นนอกจากโน้ต (ไม่รวมในคะแนนหลัก)
      </div>
      {SKILLS.map(({ k, label }) => {
        const s = skills[k]
        const tone = s.score == null ? '' : s.score >= 75 ? 'ok' : s.score >= 45 ? 'mid' : 'low'
        return (
          <div key={k} className={`skill ${tone}`}>
            <div className="skill-head">
              <span>{label}</span>
              <span className="mono">{s.score == null ? '—' : s.score}</span>
            </div>
            <div className="skill-bar">
              <div style={{ width: `${s.score ?? 0}%` }} />
            </div>
            <div className="tiny muted">{s.value}</div>
            <div className="small">{s.tip}</div>
          </div>
        )
      })}
    </div>
  )
}

/** Original singer's level per `hop` seconds (dBFS), from the decoded vocal stem. */
const REF_HOP = 0.02
function levelCurve(buf: AudioBuffer, hop: number): Float32Array {
  const n = Math.floor(buf.duration / hop)
  const out = new Float32Array(n)
  const step = Math.round(hop * buf.sampleRate)
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c))
  for (let i = 0; i < n; i++) {
    let p = 0
    for (const ch of chans) for (let j = i * step; j < (i + 1) * step && j < ch.length; j += 2) p += ch[j] * ch[j]
    out[i] = 10 * Math.log10(p / (Math.ceil(step / 2) * chans.length) + 1e-10)
  }
  return out
}
function resampleCurve(c: Float32Array, from: number, to: number): Float32Array {
  const n = Math.floor((c.length * from) / to)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = c[Math.min(c.length - 1, Math.round((i * to) / from))]
  return out
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}
