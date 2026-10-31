import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { IBack, IFull, IMic, INext, IPause, IPlay, IRestart, IVolume } from '../components/Icons'
import NoteRollBg from '../components/NoteRollBg'
import { Cover, Progress } from '../components/ui'
import { ApiError, fmtTime, get, patch, post, type LyricLine, type Lyrics, type Song } from '../lib/api'
import { audioContext, fetchAudio, StemEngine } from '../lib/audio'
import { isTyping, useLocalStorage } from '../lib/hooks'
import { OFFLINE } from '../lib/offline'
import { useI18n } from '../lib/i18n'
import { useRoom } from '../lib/party'
import type { MelodyNote } from '../lib/practiceScore'

type HL = 'auto' | 'word' | 'line'

interface View {
  kind: 'line' | 'interlude' | 'end' | 'none'
  cur: LyricLine | null
  next: LyricLine | null
  prev: LyricLine | null
  active: boolean
  untilNext: number
}

/** Pure function: which lyric lines to show at song time t (seconds, tempo-independent). */
export function lyricView(lines: LyricLine[], t: number): View {
  if (!lines.length) return { kind: 'none', cur: null, next: null, prev: null, active: false, untilNext: 0 }
  let i = -1
  let lo = 0
  let hi = lines.length - 1
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    if (lines[m].start <= t) {
      i = m
      lo = m + 1
    } else hi = m - 1
  }
  if (i >= 0 && t <= lines[i].end + 0.35) {
    return { kind: 'line', cur: lines[i], next: lines[i + 1] || null, prev: lines[i - 1] || null, active: true, untilNext: 0 }
  }
  const up = i + 1
  if (up >= lines.length) return { kind: 'end', cur: null, next: null, prev: lines[i] || null, active: false, untilNext: 0 }
  const gapStart = i >= 0 ? lines[i].end : 0
  const until = lines[up].start - t
  const longGap = lines[up].start - gapStart >= 5
  if (!longGap || until <= 2.2) {
    return { kind: 'line', cur: lines[up], next: lines[up + 1] || null, prev: lines[i] || null, active: false, untilNext: until }
  }
  return { kind: 'interlude', cur: null, next: lines[up], prev: lines[i] || null, active: false, untilNext: until }
}

export function LyricLineView({ line, t, mode, active }: { line: LyricLine; t: number; mode: 'word' | 'line'; active: boolean }) {
  if (mode === 'word' && line.words?.length) {
    return (
      <div className="lyric-cur">
        {line.words.map((w, k) => {
          const p = Math.max(0, Math.min(1, (t - w.s) / Math.max(0.05, w.e - w.s)))
          return (
            <span key={k} className="word" style={{ ['--p' as any]: `${(p * 100).toFixed(1)}%` }}>
              {w.t}
            </span>
          )
        })}
      </div>
    )
  }
  return <div className={`lyric-cur ${active && t >= line.start ? 'line-active' : ''}`}>{line.text}</div>
}

export default function Player() {
  const { songId: routeSong } = useParams()
  const [sp] = useSearchParams()
  const roomId = sp.get('room')
  const playlistId = sp.get('playlist')
  const nav = useNavigate()
  const { t: tr } = useI18n()

  // ---------------- party queue (room mode)
  const [songId, setSongId] = useState<string | null>(routeSong || null)
  const [itemId, setItemId] = useState<number | null>(null)
  const commandRef = useRef<(c: string, v: number | null) => void>(() => {})
  const room = useRoom(roomId, (c, v) => commandRef.current(c, v))

  useEffect(() => {
    if (!roomId || !room.state) return
    const playing = room.state.queue.find((q) => q.state === 'playing')
    if (playing) {
      if (playing.id !== itemId) {
        setItemId(playing.id)
        setSongId(playing.song_id)
      }
    } else if (room.state.queue.length) {
      post(`/api/party/rooms/${roomId}/next`, { expected_item: null })
    } else {
      setItemId(null)
    }
  }, [roomId, room.state, itemId])

  // ---------------- playlist mode
  const [plSongs, setPlSongs] = useState<Song[]>([])
  useEffect(() => {
    if (playlistId) get(`/api/playlists/${playlistId}`).then((p) => setPlSongs(p.songs))
  }, [playlistId])

  // ---------------- song + audio
  const [song, setSong] = useState<any>(null)
  const [lyrics, setLyrics] = useState<Lyrics | null>(null)
  const [loadProg, setLoadProg] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const engineRef = useRef<StemEngine | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0) // song position (s), playback timeline at tempo 1
  const [dur, setDur] = useState(0)
  const historyRef = useRef<number | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const [volume, setVolume] = useLocalStorage('ys.volume', 0.9)
  const [guideOn, setGuideOn] = useLocalStorage('ys.guideOn', false)
  const [guideLevel, setGuideLevel] = useLocalStorage('ys.guideLevel', 0.35)
  const [noteBg, setNoteBg] = useLocalStorage('ys.noteBg', true)
  const [melody, setMelody] = useState<MelodyNote[]>([])
  const [hlPref, setHlPref] = useLocalStorage<HL>('ys.highlight', 'auto')
  const [offsetMs, setOffsetMsRaw] = useState(0)
  const [key, setKey] = useState(0)
  const [tempo, setTempo] = useState(1)
  const [wantKey, setWantKey] = useState(0)
  const [wantTempo, setWantTempo] = useState(1)
  const [variantState, setVariantState] = useState<{ busy: boolean; progress: number | null; msg: string } | null>(null)
  const tempoRef = useRef(1)
  const [idle, setIdle] = useState(false)
  const [showKeys, setShowKeys] = useState(false)

  const setOffsetMs = (v: number) => {
    v = Math.max(-3000, Math.min(3000, Math.round(v)))
    setOffsetMsRaw(v)
    if (songId)
      try {
        localStorage.setItem(`ys.offset.${songId}`, String(v))
      } catch {
        /* ignore */
      }
  }

  // load song when songId changes
  useEffect(() => {
    if (!songId) return
    let cancelled = false
    const ac = new AbortController()
    setLoading(true)
    setError(null)
    setLoadProg(null)
    setKey(0)
    setTempo(1)
    setWantKey(0)
    setWantTempo(1)
    tempoRef.current = 1
    setVariantState(null)
    historyRef.current = null
    try {
      setOffsetMsRaw(Number(localStorage.getItem(`ys.offset.${songId}`) || 0))
    } catch {
      setOffsetMsRaw(0)
    }
    engineRef.current?.destroy()
    const eng = new StemEngine(['instrumental', 'vocals'])
    engineRef.current = eng
    // read-only diagnostics hook (used by the sync-accuracy test)
    ;(window as any).__ysPlayer = { engine: eng, tempo: () => tempoRef.current }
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
        const resume = Number(sp.get('t') || 0)
        eng.seek(resume > 0 ? resume : 0)
        setPos(eng.position)
        eng.onEnded = () => onEndedRef.current()
        setLoading(false)
        // autoplay may be blocked until a user gesture; the big play button covers that case
        try {
          if (audioContext().state !== 'suspended' || roomId) await startPlay()
        } catch {
          /* waits for click */
        }
      } catch (e: any) {
        if (!cancelled && e.name !== 'AbortError') {
          setError(e instanceof ApiError ? e.message : e.message || String(e))
          setLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
      ac.abort()
      eng.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId])

  // melody for the faint background notes; on the computer a song without one gets it extracted
  // in the background (a few seconds on GPU) and the notes appear once it is ready
  useEffect(() => {
    setMelody([])
    if (!songId) return
    let stop = false
    let tries = 0
    const load = () =>
      get(`/api/songs/${songId}/pitch`)
        .then((r) => {
          if (stop) return
          if (r.ready) setMelody(r.data.notes || [])
          else if (r.job && r.job.status !== 'failed' && ++tries < 60) window.setTimeout(load, 3000)
        })
        .catch(() => {})
    load()
    return () => {
      stop = true
    }
  }, [songId])

  // gains
  useEffect(() => {
    engineRef.current?.setMaster(volume)
  }, [volume, loading])
  useEffect(() => {
    engineRef.current?.setLevel('vocals', guideOn ? guideLevel : 0)
  }, [guideOn, guideLevel, loading])

  const startPlay = useCallback(async () => {
    const eng = engineRef.current
    if (!eng || !eng.loaded) return
    await eng.play()
    setPlaying(true)
    if (historyRef.current == null && songId) {
      const singer = roomId ? room.state?.queue.find((q) => q.id === itemId)?.singer || '' : ''
      post('/api/history', { song_id: songId, singer })
        .then((r) => (historyRef.current = r.id))
        .catch(() => {})
    }
  }, [songId, roomId, room.state, itemId])

  const pause = () => {
    engineRef.current?.pause()
    setPlaying(false)
  }
  const toggle = () => (playing ? pause() : startPlay())
  const seekSong = (songPos: number) => {
    const eng = engineRef.current
    if (!eng) return
    eng.seek(Math.max(0, songPos) / tempoRef.current)
    setPos(eng.position * tempoRef.current)
    if (videoRef.current && song) videoRef.current.currentTime = songPos + (song.trim_start || 0)
  }

  const saveHistory = (completed = false) => {
    if (historyRef.current == null) return
    const eng = engineRef.current
    patch(`/api/history/${historyRef.current}`, { position: (eng?.position || 0) * tempoRef.current, completed }).catch(() => {})
  }

  const goNext = useCallback(
    (state: 'done' | 'skipped') => {
      saveHistory(state === 'done')
      if (roomId) {
        post(`/api/party/rooms/${roomId}/next`, { expected_item: itemId, state })
        return
      }
      if (playlistId && plSongs.length) {
        const i = plSongs.findIndex((s) => s.id === songId)
        const nxt = plSongs[i + 1]
        if (nxt) {
          nav(`/sing/${nxt.id}?playlist=${playlistId}`, { replace: true })
          setSongId(nxt.id)
          return
        }
      }
      setPlaying(false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roomId, itemId, playlistId, plSongs, songId],
  )
  const onEndedRef = useRef(() => {})
  onEndedRef.current = () => {
    setPlaying(false)
    goNext('done')
  }

  // ---------------- key / tempo (server-rendered variants, cached)
  const applyVariant = useCallback(
    async (k: number, tmp: number) => {
      if (!songId || !song) return
      setVariantState({ busy: true, progress: null, msg: `${tr('player.preparing')} (คีย์ ${k > 0 ? '+' : ''}${k}, ${tmp.toFixed(2)}x)` })
      try {
        let r = await post(`/api/songs/${songId}/variant`, { key: k, tempo: tmp })
        while (!r.ready) {
          const j = await get(`/api/jobs/${r.job.id}`)
          if (j.status === 'failed') throw new Error(j.error || 'render failed')
          if (j.status === 'canceled') throw new Error('ยกเลิกแล้ว')
          setVariantState({ busy: true, progress: j.progress, msg: j.message })
          if (j.status === 'done') {
            r = await post(`/api/songs/${songId}/variant`, { key: k, tempo: tmp })
            break
          }
          await new Promise((res) => setTimeout(res, 700))
        }
        const eng = engineRef.current!
        const ctx = eng.ctx
        const [inst, voc] = await Promise.all([
          fetchAudio(`${r.base}/instrumental.flac`, ctx),
          fetchAudio(`${r.base}/vocals.flac`, ctx),
        ])
        // keep the same SONG position across the switch
        const songPos = eng.position * tempoRef.current
        tempoRef.current = r.tempo
        eng.swapBuffers({ instrumental: inst, vocals: voc }, songPos / r.tempo)
        setKey(r.key)
        setTempo(r.tempo)
        setDur(eng.duration)
        setVariantState(null)
      } catch (e: any) {
        setVariantState({ busy: false, progress: null, msg: `เปลี่ยนคีย์/ความเร็วไม่สำเร็จ: ${e.message}` })
        setWantKey(key)
        setWantTempo(tempo)
      }
    },
    [songId, song, key, tempo, tr],
  )
  useEffect(() => {
    if (loading || !song) return
    if (wantKey === key && Math.abs(wantTempo - tempo) < 0.001) return
    const h = window.setTimeout(() => applyVariant(wantKey, wantTempo), 450)
    return () => window.clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey, wantTempo, loading])

  // ---------------- clock → UI (rAF only draws; the time comes from the audio clock)
  useEffect(() => {
    let raf = 0
    let lastSent = 0
    const tick = () => {
      const eng = engineRef.current
      if (eng) {
        const p = eng.position * tempoRef.current
        setPos(p)
        const v = videoRef.current
        if (v && song && eng.playing) {
          const target = p + (song.trim_start || 0)
          if (Math.abs(v.currentTime - target) > 0.35) v.currentTime = target
          if (v.paused) v.play().catch(() => {})
          v.playbackRate = tempoRef.current
        } else if (v && !v.paused) v.pause()
        if (roomId && performance.now() - lastSent > 1000) {
          lastSent = performance.now()
          room.send({ type: 'player', item_id: itemId, song_id: songId, position: p, duration: eng.duration * tempoRef.current, paused: !eng.playing, key, tempo: tempoRef.current, guide: guideOn })
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song, roomId, itemId, songId, key, guideOn])

  useEffect(() => {
    const h = window.setInterval(() => playing && saveHistory(false), 10000)
    return () => window.clearInterval(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])

  // ---------------- remote commands (from phones, owner only server-side)
  commandRef.current = (c, v) => {
    if (c === 'play') startPlay()
    else if (c === 'pause') pause()
    else if (c === 'restart') seekSong(0)
    else if (c === 'skip') goNext('skipped')
    else if (c === 'guide_on') setGuideOn(true)
    else if (c === 'guide_off') setGuideOn(false)
    else if (c === 'volume' && v != null) setVolume(Math.max(0, Math.min(1, v)))
    else if (c === 'key' && v != null) setWantKey(Math.max(-6, Math.min(6, Math.round(v))))
    else if (c === 'tempo' && v != null) setWantTempo(Math.max(0.75, Math.min(1.25, Math.round(v * 20) / 20)))
  }

  // ---------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return
      const k = e.key
      const handled = true
      if (k === ' ' || k === 'k') toggle()
      else if (k === 'ArrowLeft') seekSong(pos - 5)
      else if (k === 'ArrowRight') seekSong(pos + 5)
      else if (k === 'ArrowUp') setVolume(Math.min(1, volume + 0.05))
      else if (k === 'ArrowDown') setVolume(Math.max(0, volume - 0.05))
      else if (k === 'g' || k === 'G') setGuideOn(!guideOn)
      else if (k === '[') setOffsetMs(offsetMs - 50)
      else if (k === ']') setOffsetMs(offsetMs + 50)
      else if (k === '-') setWantKey(Math.max(-6, wantKey - 1))
      else if (k === '=' || k === '+') setWantKey(Math.min(6, wantKey + 1))
      else if (k === ',') setWantTempo(Math.max(0.75, Math.round((wantTempo - 0.05) * 100) / 100))
      else if (k === '.') setWantTempo(Math.min(1.25, Math.round((wantTempo + 0.05) * 100) / 100))
      else if (k === 'r' || k === 'R') seekSong(0)
      else if (k === 'n' || k === 'N') goNext('skipped')
      else if (k === 'f' || k === 'F') fullscreen()
      else if (k === '?') setShowKeys((x) => !x)
      else if (k === 'Escape') setShowKeys(false)
      else return
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // idle UI hiding
  useEffect(() => {
    let h = 0
    const wake = () => {
      setIdle(false)
      window.clearTimeout(h)
      h = window.setTimeout(() => setIdle(true), 3500)
    }
    wake()
    window.addEventListener('mousemove', wake)
    window.addEventListener('touchstart', wake)
    window.addEventListener('keydown', wake)
    return () => {
      window.clearTimeout(h)
      window.removeEventListener('mousemove', wake)
      window.removeEventListener('touchstart', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [])

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen?.().catch(() => {})
  }

  // ---------------- lyrics view
  const lines = useMemo(() => lyrics?.lines || [], [lyrics])
  const lt = pos - offsetMs / 1000
  const view = useMemo(() => lyricView(lines, lt), [lines, lt])
  const hasWords = lyrics?.word_timing && lyrics.word_timing !== 'none' && lines.some((l) => l.words?.length)
  const autoWord =
    hasWords && (lyrics?.word_timing === 'manual' || lyrics?.word_timing === 'aligned' || !!lyrics?.word_timing_reliable)
  const mode: 'word' | 'line' = hlPref === 'word' ? (hasWords ? 'word' : 'line') : hlPref === 'line' ? 'line' : autoWord ? 'word' : 'line'

  const queueNext = roomId ? room.state?.queue.find((q) => q.state === 'queued') : null
  const plNext = playlistId ? plSongs[plSongs.findIndex((s) => s.id === songId) + 1] : null
  const nextInfo = queueNext?.song ? { ...queueNext.song, singer: queueNext.singer, cover_url: queueNext.song.has_cover ? `/api/songs/${queueNext.song.id}/cover` : null } : plNext


  if (roomId && room.state && !songId && !room.state.queue.length) {
    return (
      <div className="player">
        <div className="player-bg stage" />
        <div className="player-top">
          <button className="btn ghost" onClick={() => nav('/party')}>
            <IBack size={18} /> ปาร์ตี้
          </button>
        </div>
        <div className="player-stage">
          <img src="/brand/logo-light.png" alt="Young Sing" style={{ height: 'clamp(56px, 9vw, 110px)' }} />
          <div className="lyric-next">คิวว่าง — เพิ่มเพลงจากมือถือหรือหน้าค้นหา</div>
          <div className="muted">ห้อง {room.state.room.name} · อุปกรณ์ที่เชื่อมต่อ {room.state.devices ?? 0}</div>
        </div>
      </div>
    )
  }

  return (
    <div className={`player ${idle && playing ? 'idle' : ''}`}>
      {song?.has_background_video ? (
        <video ref={videoRef} className="bgvideo" src={`/api/songs/${song.id}/background.mp4`} muted playsInline preload="auto" />
      ) : (
        <div className="player-bg stage" />
      )}

      <div className="player-top">
        <button className="btn ghost" onClick={() => { saveHistory(false); nav(roomId ? '/party' : -1 as any) }}>
          <IBack size={18} />
        </button>
        {song && (
          <div style={{ minWidth: 0 }}>
            <div style={{ fontFamily: 'var(--font-head)', fontSize: '1.15rem' }} className="ellipsis">
              {song.title}
            </div>
            <div className="small muted ellipsis">
              {song.artist}
              {roomId && room.state?.queue.find((q) => q.id === itemId)?.singer
                ? ` · ผู้ร้อง: ${room.state.queue.find((q) => q.id === itemId)!.singer}`
                : ''}
            </div>
          </div>
        )}
        <div className="spacer" />
        {lyrics && lyrics.status === 'draft' && lyrics.lines.length > 0 && (
          <span className="badge amber" title={tr('player.ai_note')}>
            {tr('lyrics.draft')}
          </span>
        )}
        {roomId && (
          <span className={`badge ${room.connected ? 'ok' : 'danger'}`}>
            {room.connected ? `ห้อง ${room.state?.room.name || ''}` : 'กำลังเชื่อมต่อห้อง…'}
          </span>
        )}
        <button className="btn ghost sm" onClick={() => setShowKeys(true)}>
          ?
        </button>
        <button className="btn ghost" onClick={fullscreen} title={tr('player.tv')}>
          <IFull size={18} /> <span className="small">{tr('player.tv')}</span>
        </button>
      </div>

      <div className="player-stage">
        {noteBg && !loading && !error && melody.length > 0 && (
          <NoteRollBg notes={melody} keyShift={key} songTime={() => (engineRef.current?.position || 0) * tempoRef.current} />
        )}
        {loading && (
          <div className="col" style={{ alignItems: 'center', width: 'min(420px, 80vw)', gap: 18 }}>
            <img src="/brand/logo-light.png" alt="Young Sing" style={{ height: 64, opacity: 0.95 }} />
            <div className="spinner lg" />
            <div className="muted">{tr('player.preparing')}…</div>
            <Progress value={loadProg} />
          </div>
        )}
        {error && (
          <div className="col" style={{ alignItems: 'center' }}>
            <div className="lyric-next" style={{ color: '#ffb4b4' }}>
              {error}
            </div>
            <button className="btn" onClick={() => nav(-1)}>
              กลับ
            </button>
          </div>
        )}
        {!loading && !error && (
          <>
            {lines.length === 0 ? (
              <>
                <div style={{ width: 'min(30vh, 280px)', aspectRatio: '1', borderRadius: 22, overflow: 'hidden', boxShadow: 'var(--shadow)' }}>
                  {song && <Cover song={song} />}
                </div>
                <div className="lyric-next">{tr('player.no_lyrics')}</div>
              </>
            ) : view.kind === 'interlude' ? (
              <>
                <div className="lyric-prev" />
                <div className="interlude">
                  ♪ {tr('player.music')} ♪ <span className="mono" style={{ fontSize: '0.6em', opacity: 0.7 }}>{Math.ceil(view.untilNext)}s</span>
                </div>
                <div className="countdown">{view.untilNext <= 3.2 && Array.from({ length: Math.max(1, Math.ceil(view.untilNext)) }).map((_, i) => <i key={i} />)}</div>
                {view.next && <div className="lyric-next">{view.next.text}</div>}
              </>
            ) : view.kind === 'end' ? (
              <>
                <div className="interlude">♪</div>
                {nextInfo && <div className="lyric-next">{tr('player.next')}: {nextInfo.title}</div>}
              </>
            ) : (
              view.cur && (
                <>
                  <div className="countdown">
                    {!view.active && view.untilNext > 0 && view.untilNext <= 3.2 && (!view.prev || view.cur.start - view.prev.end > 4) &&
                      Array.from({ length: Math.max(1, Math.ceil(view.untilNext)) }).map((_, i) => <i key={i} />)}
                  </div>
                  <LyricLineView line={view.cur} t={lt} mode={mode} active={view.active} />
                  {mode === 'line' && (
                    <div className="line-bar" aria-hidden>
                      <div style={{ width: `${Math.max(0, Math.min(1, (lt - view.cur.start) / Math.max(0.1, view.cur.end - view.cur.start))) * 100}%` }} />
                    </div>
                  )}
                  <div className="lyric-next">{view.next?.text || ''}</div>
                </>
              )
            )}
          </>
        )}
      </div>

      <div className="player-bottom">
        <div className="row" style={{ marginBottom: 8, alignItems: 'flex-end' }}>
          <span className="mono small">{fmtTime(pos)}</span>
          <div className="spacer" />
          {variantState && (
            <div className="row small" style={{ background: 'rgba(0,0,0,.4)', padding: '4px 12px', borderRadius: 99 }}>
              {variantState.busy && <div className="spinner" />}
              <span>{variantState.msg}</span>
              {variantState.busy && variantState.progress != null && <span className="mono">{Math.round(variantState.progress * 100)}%</span>}
              {!variantState.busy && (
                <button className="btn sm ghost" onClick={() => setVariantState(null)}>
                  ✕
                </button>
              )}
            </div>
          )}
          {nextInfo && (
            <div className="up-next">
              <div className="thumb">
                <Cover song={nextInfo as any} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="tiny muted">{tr('player.next')}</div>
                <div className="small ellipsis" style={{ maxWidth: 220 }}>
                  {nextInfo.title}
                  {(nextInfo as any).singer ? ` · ${(nextInfo as any).singer}` : ''}
                </div>
              </div>
            </div>
          )}
          <div className="spacer" />
          <span className="mono small">{fmtTime(dur * tempo)}</span>
        </div>
        <SeekBar pos={pos} dur={dur * tempo} lines={lines} onSeek={seekSong} />
        <div className="controls-panel">
          <button className="btn icon ghost" title="เริ่มใหม่ (R)" onClick={() => seekSong(0)}>
            <IRestart size={20} />
          </button>
          <button className="big-play" onClick={toggle} disabled={loading || !!error} aria-label={playing ? 'หยุด' : 'เล่น'}>
            {playing ? <IPause size={26} /> : <IPlay size={26} />}
          </button>
          <button className="btn icon ghost" title="เพลงถัดไป (N)" onClick={() => goNext('skipped')} disabled={!roomId && !plNext}>
            <INext size={20} />
          </button>

          <div className="ctl-group" title="ระดับเสียง (↑/↓)">
            <IVolume size={18} />
            <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(+e.target.value)} style={{ width: 90 }} />
          </div>
          <div className="ctl-group" title="เสียงร้องไกด์ (G)">
            <button className={`btn sm ${guideOn ? 'on' : 'ghost'}`} onClick={() => setGuideOn(!guideOn)}>
              <IMic size={16} /> {tr('player.guide')}
            </button>
            <input type="range" min={0} max={1} step={0.01} value={guideLevel} disabled={!guideOn} onChange={(e) => setGuideLevel(+e.target.value)} style={{ width: 80 }} />
          </div>
          {melody.length > 0 && (
            <button className={`btn sm ${noteBg ? 'on' : 'ghost'}`} title="แถบโน้ตทำนองจาง ๆ หลังเนื้อร้อง" onClick={() => setNoteBg(!noteBg)}>
              ♪ โน้ต
            </button>
          )}
          {!OFFLINE && <div className="ctl-group" title="คีย์ (- / =)">
            <span className="lbl">{tr('player.key')}</span>
            <button className="btn icon sm ghost" onClick={() => setWantKey(Math.max(-6, wantKey - 1))} disabled={wantKey <= -6}>
              −
            </button>
            <span className="val">{wantKey > 0 ? `+${wantKey}` : wantKey}</span>
            <button className="btn icon sm ghost" onClick={() => setWantKey(Math.min(6, wantKey + 1))} disabled={wantKey >= 6}>
              +
            </button>
          </div>}
          {!OFFLINE && <div className="ctl-group" title="ความเร็ว (, / .)">
            <span className="lbl">{tr('player.tempo')}</span>
            <button className="btn icon sm ghost" onClick={() => setWantTempo(Math.max(0.75, Math.round((wantTempo - 0.05) * 100) / 100))} disabled={wantTempo <= 0.75}>
              −
            </button>
            <span className="val">{wantTempo.toFixed(2)}x</span>
            <button className="btn icon sm ghost" onClick={() => setWantTempo(Math.min(1.25, Math.round((wantTempo + 0.05) * 100) / 100))} disabled={wantTempo >= 1.25}>
              +
            </button>
          </div>}
          <div className="ctl-group" title="เลื่อนซับ ([ / ])">
            <span className="lbl">{tr('player.offset')}</span>
            <button className="btn icon sm ghost" onClick={() => setOffsetMs(offsetMs - 50)}>
              −
            </button>
            <span className="val mono" style={{ minWidth: 70 }}>
              {offsetMs > 0 ? '+' : ''}
              {offsetMs} ms
            </span>
            <button className="btn icon sm ghost" onClick={() => setOffsetMs(offsetMs + 50)}>
              +
            </button>
            {offsetMs !== 0 && (
              <button className="btn sm ghost" onClick={() => setOffsetMs(0)}>
                รีเซ็ต
              </button>
            )}
          </div>
          {lines.length > 0 && (
            <div className="ctl-group">
              <span className="lbl">ไฮไลต์</span>
              <select className="input" style={{ width: 'auto', padding: '4px 8px', background: 'transparent', border: 'none' }} value={hlPref} onChange={(e) => setHlPref(e.target.value as HL)}>
                <option value="auto">อัตโนมัติ ({autoWord ? 'รายคำ' : 'รายบรรทัด'})</option>
                <option value="word" disabled={!hasWords}>
                  รายคำ{hasWords ? '' : ' (ไม่มีข้อมูล)'}
                </option>
                <option value="line">รายบรรทัด</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {showKeys && (
        <div className="modal-back" onClick={() => setShowKeys(false)}>
          <div className="modal">
            <h2 style={{ marginBottom: 12 }}>{tr('player.shortcuts')}</h2>
            <dl className="kv">
              {[
                ['Space', 'เล่น/หยุด'],
                ['← / →', 'ถอย/เดินหน้า 5 วินาที'],
                ['↑ / ↓', 'ระดับเสียง'],
                ['G', 'เปิด/ปิดเสียงร้องไกด์'],
                ['- / =', 'ลด/เพิ่มคีย์'],
                [', / .', 'ช้าลง/เร็วขึ้น'],
                ['[ / ]', 'ซับเร็วขึ้น/ช้าลง 50 ms'],
                ['R', 'เริ่มใหม่'],
                ['N', 'เพลงถัดไป'],
                ['F', 'เต็มจอ (โหมดทีวี)'],
              ].map(([a, b]) => (
                <div key={a} style={{ display: 'contents' }}>
                  <dt className="mono">{a}</dt>
                  <dd>{b}</dd>
                </div>
              ))}
            </dl>
            <p className="small muted">คีย์ลัดจะไม่ทำงานขณะพิมพ์ในช่องข้อความ</p>
          </div>
        </div>
      )}
    </div>
  )
}

function SeekBar({ pos, dur, lines, onSeek }: { pos: number; dur: number; lines: LyricLine[]; onSeek: (t: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * dur
  }
  return (
    <div
      ref={ref}
      className="seekbar"
      role="slider"
      aria-valuemin={0}
      aria-valuemax={dur}
      aria-valuenow={pos}
      onPointerDown={(e) => {
        ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
        onSeek(at(e.clientX))
      }}
      onPointerMove={(e) => e.buttons && onSeek(at(e.clientX))}
    >
      <div className="track" />
      {dur > 0 && lines.length > 0 && <div className="tick" style={{ left: `${(lines[0].start / dur) * 100}%` }} title="เริ่มร้อง" />}
      <div className="fill" style={{ width: `${pct}%` }} />
      <div className="knob" style={{ left: `${pct}%` }} />
    </div>
  )
}
