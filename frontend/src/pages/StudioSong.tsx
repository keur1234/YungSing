import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { IAlert, IDownload, IPause, IPlay, IRestart, ITrash } from '../components/Icons'
import Timeline from '../components/Timeline'
import { Cover, ErrorBox, Loading, LyricsBadge, Progress, useToast } from '../components/ui'
import { del, fmtBytes, fmtTime, get, post, type Job } from '../lib/api'
import { StemEngine } from '../lib/audio'
import { useAsync, useJobStream, useMe } from '../lib/hooks'
import AdminGate from './AdminGate'
import AudioEditor from './AudioEditor'
import LyricsEditor from './LyricsEditor'
import { STATUS_TEXT } from './Studio'
import { MetaForm } from './StudioImport'

const STAGES = [
  { key: 'prepare', label: 'เตรียมไฟล์เสียง', desc: 'แยก audio track + waveform' },
  { key: 'separate', label: 'แยกเสียงร้อง/ดนตรี', desc: 'AI source separation' },
  { key: 'transcribe', label: 'ถอดเนื้อร้อง', desc: 'Speech recognition ในเครื่อง' },
  { key: 'align', label: 'จัดเวลารายคำ', desc: 'Forced alignment กับเสียงร้อง' },
  { key: 'playback', label: 'สร้างไฟล์สำหรับเล่น', desc: 'Render + normalize' },
]
const ORDER = ['', 'prepare', 'separate', 'transcribe', 'align', 'playback']

export default function StudioSong() {
  const me = useMe()
  if (me && me.role !== 'admin') return <AdminGate />
  return <SongProject />
}

function SongProject() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const [tab, setTab] = useState('overview')
  const live = useJobStream(true)
  const mine = live.filter((j) => j.song_id === id)
  const sig = mine.map((j) => `${j.id}:${j.status}`).join(',')
  const { data: s, error, loading, reload } = useAsync(() => get<any>(`/api/studio/songs/${id}`), [id, sig])
  if (error) return <ErrorBox error={error} onRetry={reload} />
  if (loading && !s) return <Loading />
  if (!s) return null
  const st = STATUS_TEXT[s.status] || [s.status, '']
  const tabs: [string, string][] = [
    ['overview', 'ภาพรวม'],
    ['stems', 'แยกเสียง / มิกซ์'],
    ['editor', 'แก้ไขเสียง'],
    ['lyrics', 'เนื้อร้อง'],
    ['export', 'Export & เผยแพร่'],
  ]
  return (
    <div>
      <div className="page-head" style={{ alignItems: 'center' }}>
        <div style={{ width: 84, height: 84, borderRadius: 16, overflow: 'hidden', flex: 'none' }}>
          <Cover song={s} />
        </div>
        <div style={{ minWidth: 0 }}>
          <Link to="/studio" className="muted small">
            ← Creator Studio
          </Link>
          <h1 className="ellipsis">{s.title}</h1>
          <div className="row wrap small">
            <span className="muted">{s.artist || 'ไม่ระบุศิลปิน'}</span>
            <span className={`badge ${st[1]}`}>{st[0]}</span>
            <LyricsBadge status={s.lyrics_status} />
          </div>
        </div>
        <div className="spacer" />
        {s.status === 'published' && (
          <button className="btn" onClick={() => nav(`/sing/${s.id}`)}>
            <IPlay size={16} /> ทดลองร้อง
          </button>
        )}
      </div>
      <Pipeline song={s} live={mine} onChange={reload} />
      <div className="tabs" style={{ marginTop: 24 }}>
        {tabs.map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'overview' && (
        <div className="grid2" style={{ alignItems: 'start' }}>
          <div className="card">
            <h3>ข้อมูลเพลง</h3>
            <MetaForm song={s} onSaved={reload} />
          </div>
          <div className="card">
            <h3>ไฟล์ต้นฉบับ</h3>
            <dl className="kv">
              <dt>ไฟล์</dt>
              <dd className="ellipsis">{s.original_filename}</dd>
              <dt>ขนาด</dt>
              <dd>{fmtBytes(s.original_size)}</dd>
              <dt>ความยาว</dt>
              <dd>{fmtTime(s.duration)}</dd>
              <dt>รูปแบบ</dt>
              <dd>{s.media_info?.format_long}</dd>
              <dt>เสียง</dt>
              <dd>
                {s.media_info?.audio?.codec} · {s.media_info?.audio?.sample_rate} Hz · {s.media_info?.audio?.channels} ch
              </dd>
              {s.media_info?.video && (
                <>
                  <dt>วิดีโอ</dt>
                  <dd>
                    {s.media_info.video.codec} {s.media_info.video.width}×{s.media_info.video.height} @ {s.media_info.video.fps} fps
                    <label className="row small" style={{ marginTop: 6 }}>
                      <input
                        type="checkbox"
                        checked={!!s.keep_video}
                        onChange={async (e) => {
                          await fetch(`/api/studio/songs/${s.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keep_video: e.target.checked }) })
                          reload()
                        }}
                      />
                      ใช้วิดีโอเดิมเป็นพื้นหลังตอนร้อง
                    </label>
                  </dd>
                </>
              )}
              <dt>SHA-256</dt>
              <dd className="mono tiny ellipsis">{s.original_sha256}</dd>
              <dt>แหล่งที่มา</dt>
              <dd>
                {s.source_type === 'upload' ? 'อัปโหลดจากเครื่อง' : s.source_name}
                {s.source_url && (
                  <div className="tiny">
                    <a href={s.source_url} target="_blank" rel="noreferrer noopener" style={{ textDecoration: 'underline' }}>
                      {s.source_url}
                    </a>
                  </div>
                )}
              </dd>
            </dl>
            <div className="row wrap" style={{ marginTop: 16 }}>
              <a className="btn sm" href={`/api/studio/songs/${s.id}/audio/original`}>
                <IDownload size={14} /> ดาวน์โหลดต้นฉบับ
              </a>
              <div className="spacer" />
              <button
                className="btn sm danger"
                onClick={async () => {
                  if (!confirm(`ลบ “${s.title}” ออกจากคลัง? ไฟล์จะถูกย้ายไปที่ data\\trash (กู้คืนเองได้)`)) return
                  await del(`/api/studio/songs/${s.id}`)
                  toast('ลบเพลงแล้ว')
                  nav('/studio')
                }}
              >
                <ITrash size={14} /> ลบเพลง
              </button>
            </div>
          </div>
        </div>
      )}
      {tab === 'stems' && <StemMixer song={s} />}
      {tab === 'editor' && <AudioEditor song={s} onRendered={reload} />}
      {tab === 'lyrics' && <LyricsEditor song={s} onSaved={reload} />}
      {tab === 'export' && <ExportPanel song={s} reload={reload} live={mine} />}
    </div>
  )
}

function Pipeline({ song, live, onChange }: { song: any; live: Job[]; onChange: () => void }) {
  const toast = useToast()
  const [mode, setMode] = useState(song.separation_mode || 'fast')
  const [lang, setLang] = useState(song.language || 'auto')
  const done = ORDER.indexOf(song.stage)
  const jobsBy = (type: string) => song.jobs.filter((j: any) => j.type === type || (type === 'playback' && j.type === 'render_edit'))
  const run = async (stage: string, extra: any = {}) => {
    try {
      await post(`/api/studio/songs/${song.id}/run`, { stage, ...extra })
      onChange()
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  return (
    <div className="pipeline">
      {STAGES.map((stg, i) => {
        const liveJob = live.find((j) => j.type === stg.key && (j.status === 'running' || j.status === 'queued'))
        const last = jobsBy(stg.key)[0]
        const j = liveJob || last
        const isDone = done >= i + 1
        const state = liveJob ? 'running' : j?.status === 'failed' ? 'failed' : isDone ? 'done' : ''
        const prereq = done >= i
        return (
          <div key={stg.key} className={`stage ${state}`}>
            <div className="n">ขั้นที่ {i + 1}</div>
            <div style={{ fontWeight: 600 }}>{stg.label}</div>
            <div className="tiny muted">{stg.desc}</div>
            {liveJob ? (
              <>
                <Progress value={liveJob.status === 'queued' ? 0 : liveJob.progress} />
                <div className="tiny muted ellipsis" title={liveJob.message}>
                  {liveJob.status === 'queued' ? 'รอคิว' : liveJob.message}
                </div>
                <button className="btn sm ghost" onClick={() => post(`/api/jobs/${liveJob.id}/cancel`).then(onChange)}>
                  ยกเลิก
                </button>
              </>
            ) : j?.status === 'failed' ? (
              <>
                <div className="tiny" style={{ color: 'var(--danger)' }}>
                  {j.error}
                </div>
                <button className="btn sm" onClick={() => post(`/api/jobs/${j.id}/retry`).then(onChange)}>
                  <IRestart size={14} /> ลองใหม่
                </button>
              </>
            ) : isDone ? (
              <>
                <span className="badge ok">เสร็จแล้ว</span>
                {stg.key === 'separate' && j?.result?.device && (
                  <div className="tiny muted">
                    {j.result.model} · {j.result.device.toUpperCase()} · {j.result.seconds}s
                  </div>
                )}
                {stg.key === 'align' && j?.result && (
                  <div className="tiny muted">
                    {j.result.skipped || `${j.result.aligned} บรรทัด · ${j.result.words} คำ${j.result.flagged_words ? ` · ควรตรวจ ${j.result.flagged_words} คำ` : ''}`}
                  </div>
                )}
                {stg.key === 'transcribe' && j?.result?.language && (
                  <div className="tiny muted">
                    ภาษา {j.result.language} · {j.result.lines} บรรทัด · {j.result.model}
                    {j.result.dropped_segments ? ` · ตัดช่วงไม่มีเสียงร้อง ${j.result.dropped_segments}` : ''}
                  </div>
                )}
              </>
            ) : (
              <span className="badge">{prereq ? 'พร้อมเริ่ม' : 'รอขั้นก่อนหน้า'}</span>
            )}
            {!liveJob && prereq && (
              <div className="col" style={{ gap: 6, marginTop: 'auto' }}>
                {stg.key === 'separate' && (
                  <select className="input" value={mode} onChange={(e) => setMode(e.target.value)} style={{ padding: '4px 8px' }}>
                    <option value="fast">โหมดเร็ว</option>
                    <option value="quality">คุณภาพสูง</option>
                  </select>
                )}
                {stg.key === 'transcribe' && (
                  <select className="input" value={lang} onChange={(e) => setLang(e.target.value)} style={{ padding: '4px 8px' }}>
                    <option value="auto">ตรวจจับภาษาอัตโนมัติ</option>
                    <option value="th">ไทย</option>
                    <option value="en">อังกฤษ</option>
                  </select>
                )}
                <button
                  className="btn sm"
                  onClick={() => {
                    if (stg.key === 'transcribe' && song.lyrics_status !== 'none' && song.lyrics_status !== 'draft') {
                      if (!confirm('มีเนื้อร้องที่ตรวจแล้ว ผลถอดใหม่จะถูกเก็บไว้ใช้จัดเวลาเท่านั้น ไม่เขียนทับเนื้อร้องเดิม ดำเนินการต่อ?')) return
                    }
                    run(stg.key, stg.key === 'separate' ? { mode } : stg.key === 'transcribe' ? { language: lang } : {})
                  }}
                >
                  {isDone ? 'ทำใหม่' : 'เริ่ม'}
                </button>
              </div>
            )}
          </div>
        )
      })}
      <div className={`stage ${song.status === 'published' ? 'done' : ''}`}>
        <div className="n">ขั้นที่ 6</div>
        <div style={{ fontWeight: 600 }}>ตรวจทาน & เผยแพร่</div>
        <div className="tiny muted">เข้าคลังของบ้าน</div>
        {song.status === 'published' ? <span className="badge ok">เผยแพร่แล้ว</span> : <span className="badge">{done >= 5 ? 'พร้อมเผยแพร่' : 'รอไฟล์สำหรับเล่น'}</span>}
      </div>
    </div>
  )
}

/** Listen to original / vocals / instrumental separately with solo, mute and level. */
const MIX_NAMES = ['master', 'vocals', 'instrumental']
const MIX_LABELS: Record<string, string> = { master: 'ต้นฉบับ', vocals: 'เสียงร้อง', instrumental: 'ดนตรี' }
const MIX_COLORS: Record<string, string> = { master: '#a39f96', vocals: '#ffc35a', instrumental: '#7cb4ff' }

function StemMixer({ song }: { song: any }) {
  const names = MIX_NAMES
  const labels = MIX_LABELS
  const colors = MIX_COLORS
  const ready = song.assets.vocals && song.assets.instrumental
  const engine = useRef<StemEngine | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [prog, setProg] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pos, setPos] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [peaks, setPeaks] = useState<Record<string, number[]>>({})
  const [st, setSt] = useState<Record<string, { level: number; mute: boolean; solo: boolean }>>({
    master: { level: 1, mute: true, solo: false },
    vocals: { level: 1, mute: false, solo: false },
    instrumental: { level: 1, mute: false, solo: false },
  })
  const [view, setView] = useState<[number, number]>([0, song.duration])

  useEffect(() => {
    if (!ready) return
    const e = new StemEngine(names)
    engine.current = e
    const ac = new AbortController()
    Promise.all(names.map((n) => get(`/api/studio/songs/${song.id}/peaks/${n}`).then((p) => [n, p] as const))).then((r) => setPeaks(Object.fromEntries(r)))
    e.load(Object.fromEntries(names.map((n) => [n, `/api/studio/songs/${song.id}/audio/${n}.flac`])), setProg, ac.signal)
      .then(() => setLoaded(true))
      .catch((x) => x.name !== 'AbortError' && setErr(x.message))
    let raf = 0
    const tick = () => {
      setPos(e.position)
      setPlaying(e.playing)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      ac.abort()
      cancelAnimationFrame(raf)
      e.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id, ready])

  useEffect(() => {
    const e = engine.current
    if (!e) return
    for (const n of names) {
      e.setLevel(n, st[n].level)
      e.setMute(n, st[n].mute)
      e.setSolo(n, st[n].solo)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, loaded])

  const tracks = useMemo(
    () => MIX_NAMES.map((n) => ({ name: MIX_LABELS[n], color: MIX_COLORS[n], peaks: peaks[n] || null, dim: st[n].mute && !st[n].solo })),
    [peaks, st],
  )

  if (!ready)
    return (
      <div className="note info">
        <IAlert size={18} /> ยังไม่มีไฟล์ที่แยกแล้ว — รันขั้น “แยกเสียงร้อง/ดนตรี” ก่อน
      </div>
    )
  const sep = song.separation
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="note">
        <IAlert size={18} />
        <div>
          การแยกเสียงด้วย AI ไม่สะอาด 100% ทุกเพลง อาจมีเสียงร้องหลงเหลือในดนตรี หรือเสียงเครื่องดนตรีปนในเสียงร้อง
          {sep && ` · แยกด้วย ${sep.model} บน ${String(sep.device).toUpperCase()}${sep.gpu ? ` (${sep.gpu})` : ''} ใช้เวลา ${sep.seconds} วินาที`}
          {sep?.notes?.length ? ` · ${sep.notes.join(', ')}` : ''}
        </div>
      </div>
      {err && <ErrorBox error={err} />}
      {!loaded && !err && (
        <div className="col">
          <div className="small muted">กำลังโหลดไฟล์เสียง…</div>
          <Progress value={prog} />
        </div>
      )}
      <Timeline duration={song.duration} tracks={tracks} position={pos} view={view} onView={setView} onSeek={(t) => engine.current?.seek(t)} />
      <div className="row">
        <button className="big-play" disabled={!loaded} onClick={() => (playing ? engine.current?.pause() : engine.current?.play())}>
          {playing ? <IPause size={24} /> : <IPlay size={24} />}
        </button>
        <span className="mono">
          {fmtTime(pos, true)} / {fmtTime(song.duration)}
        </span>
      </div>
      <div className="card" style={{ padding: 0 }}>
        {names.map((n) => (
          <div key={n} className="track-row">
            <div className="row">
              <span style={{ width: 10, height: 10, borderRadius: 5, background: colors[n] }} />
              <b>{labels[n]}</b>
            </div>
            <div className="row">
              <button className={`btn sm ${st[n].solo ? 'on' : ''}`} onClick={() => setSt({ ...st, [n]: { ...st[n], solo: !st[n].solo } })}>
                Solo
              </button>
              <button className={`btn sm ${st[n].mute ? 'on' : ''}`} onClick={() => setSt({ ...st, [n]: { ...st[n], mute: !st[n].mute } })}>
                Mute
              </button>
              <input type="range" min={0} max={1.5} step={0.01} value={st[n].level} onChange={(e) => setSt({ ...st, [n]: { ...st[n], level: +e.target.value } })} />
              <span className="mono small" style={{ width: 54 }}>
                {Math.round(st[n].level * 100)}%
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="row wrap">
        <button className="btn sm" onClick={() => setSt({ master: { level: 1, mute: true, solo: false }, vocals: { level: 0.2, mute: false, solo: false }, instrumental: { level: 1, mute: false, solo: false } })}>
          พรีเซ็ต: ดนตรี + ไกด์ร้องเบา ๆ
        </button>
        <button className="btn sm" onClick={() => setSt({ master: { level: 1, mute: false, solo: true }, vocals: { level: 1, mute: true, solo: false }, instrumental: { level: 1, mute: true, solo: false } })}>
          ฟังต้นฉบับ
        </button>
        <span className="small muted">ระดับไกด์ในคลังกำหนดตอนร้องได้ที่ปุ่ม “เสียงร้องไกด์” บนหน้าร้องเพลง</span>
      </div>
    </div>
  )
}

function ExportPanel({ song, reload, live }: { song: any; reload: () => void; live: Job[] }) {
  const toast = useToast()
  const [publishLyrics, setPublishLyrics] = useState(true)
  const [aud, setAud] = useState({ format: 'wav', guide: false, guide_db: -12 })
  const [vid, setVid] = useState({ resolution: '1080p', background: song.keep_video && song.has_video ? 'video' : 'stage', position: song.keep_video && song.has_video ? 'bottom' : 'center', font_size: 100, highlight_mode: 'auto', notes: true, guide: false, guide_db: -14, color1: '#3A2508', color2: '#0D0D10' })
  const playable = song.assets.playback
  const exportJobs = live.filter((j) => j.type.startsWith('export'))
  const ex = async (body: any) => {
    try {
      await post(`/api/studio/songs/${song.id}/export`, body)
      toast('เพิ่มงาน export เข้าคิวแล้ว', 'ok')
      reload()
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <div className="card col">
        <h3 style={{ margin: 0 }}>เผยแพร่เข้าคลังในบ้าน</h3>
        {!playable && <div className="note">ยังไม่มีไฟล์สำหรับเล่น — รอขั้น “สร้างไฟล์สำหรับเล่น” ให้เสร็จก่อน</div>}
        {song.lyrics_status === 'draft' && (
          <div className="note">
            <IAlert size={18} />
            <div>เนื้อร้องยังเป็นฉบับร่างจาก AI — เผยแพร่ได้ แต่ผู้ร้องจะเห็นป้าย “ยังไม่ตรวจ” จนกว่าคุณจะตรวจทานและตั้งสถานะเป็น “ตรวจแล้ว”</div>
          </div>
        )}
        {song.status === 'published' ? (
          <>
            <div className="row">
              <span className="badge ok">เผยแพร่แล้ว</span>
              <span className="small muted">ค้นหาและร้องได้จากทุกอุปกรณ์ในบ้าน</span>
            </div>
            <div className="row">
              {song.lyrics_status === 'reviewed' && (
                <button className="btn primary sm" onClick={() => post(`/api/studio/songs/${song.id}/publish`, { publish_lyrics: true }).then(reload)}>
                  เผยแพร่เนื้อร้องที่ตรวจแล้ว
                </button>
              )}
              <button className="btn sm" onClick={() => post(`/api/studio/songs/${song.id}/unpublish`).then(reload)}>
                ยกเลิกการเผยแพร่
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="row small">
              <input type="checkbox" checked={publishLyrics} onChange={(e) => setPublishLyrics(e.target.checked)} /> เผยแพร่เนื้อร้องที่ตรวจแล้วด้วย
            </label>
            <button
              className="btn primary"
              disabled={!playable}
              onClick={async () => {
                try {
                  await post(`/api/studio/songs/${song.id}/publish`, { publish_lyrics: publishLyrics })
                  toast('เผยแพร่เข้าคลังแล้ว', 'ok')
                  reload()
                } catch (e: any) {
                  toast(e.message, 'error')
                }
              }}
            >
              เผยแพร่
            </button>
          </>
        )}
        <h3 style={{ margin: '12px 0 0' }}>Export เนื้อร้อง</h3>
        <div className="row wrap">
          {['lrc', 'srt'].map((f) => (
            <a key={f} className={`btn sm ${song.lyrics_status === 'none' ? 'disabled' : ''}`} href={`/api/studio/songs/${song.id}/lyrics/export?format=${f}`} aria-disabled={song.lyrics_status === 'none'}>
              <IDownload size={14} /> {f.toUpperCase()}
            </a>
          ))}
          <span className="tiny muted">เวลาตรงกับไฟล์ที่ตัดแล้ว (playback)</span>
        </div>
        <h3 style={{ margin: '12px 0 0' }}>Export ดนตรี</h3>
        <div className="row wrap">
          <select className="input" style={{ width: 'auto' }} value={aud.format} onChange={(e) => setAud({ ...aud, format: e.target.value })}>
            <option value="wav">WAV (16-bit)</option>
            <option value="mp3">MP3 320 kbps</option>
          </select>
          <label className="row small">
            <input type="checkbox" checked={aud.guide} onChange={(e) => setAud({ ...aud, guide: e.target.checked })} /> ผสมเสียงร้องไกด์
          </label>
          {aud.guide && (
            <label className="row small">
              <input className="input" type="number" min={-40} max={0} value={aud.guide_db} onChange={(e) => setAud({ ...aud, guide_db: +e.target.value })} style={{ width: 80 }} /> dB
            </label>
          )}
          <button className="btn sm primary" disabled={!playable} onClick={() => ex({ kind: 'audio', format: aud.format, guide_db: aud.guide ? aud.guide_db : null })}>
            Export
          </button>
        </div>
      </div>
      <div className="card col">
        <h3 style={{ margin: 0 }}>Export วิดีโอคาราโอเกะ (MP4)</h3>
        <div className="grid2" style={{ gap: 10 }}>
          <label className="field">
            ความละเอียด
            <select className="input" value={vid.resolution} onChange={(e) => setVid({ ...vid, resolution: e.target.value })}>
              <option value="1080p">1080p (แนะนำ — ตัวหนังสือคม)</option>
              <option value="720p">720p (ไฟล์เล็กกว่า)</option>
            </select>
          </label>
          <label className="field">
            พื้นหลัง
            <select className="input" value={vid.background} onChange={(e) => setVid({ ...vid, background: e.target.value })}>
              <option value="stage">เวที Young Sing (ค่าเริ่มต้น)</option>
              <option value="gradient">สี gradient</option>
              <option value="cover" disabled={!song.has_cover}>
                ภาพปก (เบลอ){!song.has_cover ? ' — ไม่มีภาพปก' : ''}
              </option>
              <option value="video" disabled={!(song.has_video && song.keep_video)}>
                วิดีโอต้นฉบับ{!(song.has_video && song.keep_video) ? ' — ไม่มีวิดีโอ' : ''}
              </option>
            </select>
          </label>
          <label className="field">
            ตำแหน่งเนื้อร้อง
            <select className="input" value={vid.position} onChange={(e) => setVid({ ...vid, position: e.target.value })}>
              <option value="bottom">ล่าง</option>
              <option value="center">กลาง</option>
              <option value="top">บน</option>
            </select>
          </label>
          <label className="field">
            ขนาดตัวอักษร ({vid.font_size})
            <input type="range" min={40} max={120} value={vid.font_size} onChange={(e) => setVid({ ...vid, font_size: +e.target.value })} />
          </label>
          <label className="field">
            การไฮไลต์
            <select className="input" value={vid.highlight_mode} onChange={(e) => setVid({ ...vid, highlight_mode: e.target.value })}>
              <option value="auto">อัตโนมัติ</option>
              <option value="word">รายคำ (ถ้ามีข้อมูล)</option>
              <option value="line">รายบรรทัด</option>
            </select>
          </label>
          <label className="field" title="แถบโน้ตทำนองวิ่ง แบบเดียวกับหน้าร้องในแอป (ต้องถอดทำนองแล้ว — เปิดหน้าฝึกร้องหรือหน้าร้องของเพลงนี้ครั้งหนึ่ง)">
            <span>
              <input type="checkbox" checked={vid.notes} onChange={(e) => setVid({ ...vid, notes: e.target.checked })} /> โน้ตวิ่ง (ทำนอง)
            </span>
          </label>
          {vid.background === 'gradient' && (
            <div className="field">
              สี gradient
              <div className="row">
                <input type="color" value={vid.color1} onChange={(e) => setVid({ ...vid, color1: e.target.value })} />
                <input type="color" value={vid.color2} onChange={(e) => setVid({ ...vid, color2: e.target.value })} />
              </div>
            </div>
          )}
        </div>
        <label className="row small">
          <input type="checkbox" checked={vid.guide} onChange={(e) => setVid({ ...vid, guide: e.target.checked })} /> ใส่เสียงร้องไกด์เบา ๆ ({vid.guide_db} dB)
        </label>
        <div className="tiny muted">ใช้ฟอนต์ Kanit ผ่าน libass (HarfBuzz) เพื่อให้สระและวรรณยุกต์ไทยแสดงถูกต้อง · แสดงบรรทัดปัจจุบัน + บรรทัดถัดไป · นับถอยหลังช่วงดนตรี</div>
        <button
          className="btn primary"
          disabled={!playable}
          onClick={() => ex({ kind: 'video', ...vid, guide_db: vid.guide ? vid.guide_db : null })}
        >
          Export วิดีโอ
        </button>
        {exportJobs.map((j) => (
          <div key={j.id} className="col" style={{ gap: 4 }}>
            <div className="small">{j.label} — {j.message}</div>
            {(j.status === 'running' || j.status === 'queued') && <Progress value={j.progress} />}
            {j.status === 'failed' && <ErrorBox error={j.error} />}
          </div>
        ))}
        <h3 style={{ margin: '12px 0 0' }}>ไฟล์ที่ export แล้ว</h3>
        {song.exports.length === 0 && <div className="small muted">ยังไม่มี</div>}
        {song.exports.map((f: any) => (
          <div key={f.name} className="row small">
            <span className="ellipsis" style={{ flex: 1 }}>
              {f.name}
            </span>
            <span className="muted">{fmtBytes(f.bytes)}</span>
            <a className="btn sm" href={f.url}>
              <IDownload size={14} />
            </a>
          </div>
        ))}
      </div>
    </div>
  )
}
