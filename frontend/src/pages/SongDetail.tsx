import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { IBack, IMic, IPause, IPlay, IPlus, IQueue, IStudio } from '../components/Icons'
import { addToQueue, Cover, ErrorBox, FavButton, Loading, LyricsBadge, Modal, SongCard, useToast } from '../components/ui'
import { fmtTime, get, post, type Song } from '../lib/api'
import { mediaUrl, OFFLINE } from '../lib/offline'
import { useAsync, useMe } from '../lib/hooks'
import { useI18n } from '../lib/i18n'

export default function SongDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const { t } = useI18n()
  const toast = useToast()
  const me = useMe()
  const { data: s, error, loading, reload } = useAsync(() => get<Song & any>(`/api/songs/${id}`), [id])
  const audio = useRef<HTMLAudioElement>(null)
  const [previewing, setPreviewing] = useState(false)
  const [plOpen, setPlOpen] = useState(false)

  if (error) return <ErrorBox error={error} onRetry={reload} />
  if (loading || !s) return <Loading />
  const lyr = s.lyrics
  return (
    <div>
      <button className="btn ghost sm" onClick={() => nav(-1)} style={{ marginBottom: 12 }}>
        <IBack size={16} /> กลับ
      </button>
      <div className="hero">
        <div className="cover-wrap">
          <Cover song={s} />
        </div>
        <div className="col" style={{ gap: 14 }}>
          <div className="row wrap">
            <LyricsBadge status={s.lyrics_status} />
            {lyr.ai_generated && s.lyrics_status === 'draft' && <span className="badge">ถอดโดย AI</span>}
            {lyr.word_timing !== 'none' && <span className="badge info">ไฮไลต์รายคำ</span>}
            {s.language && <span className="badge">{s.language.toUpperCase()}</span>}
            {s.genre && <span className="badge">{s.genre}</span>}
          </div>
          <h1>{s.title}</h1>
          <div className="muted" style={{ fontSize: '1.1rem' }}>
            {s.artist || 'ไม่ระบุศิลปิน'} · {fmtTime(s.duration)}
          </div>
          {s.tags.length > 0 && (
            <div className="row wrap">
              {s.tags.map((tg: string) => (
                <Link key={tg} to={`/search?q=${encodeURIComponent(tg)}`} className="chip">
                  #{tg}
                </Link>
              ))}
            </div>
          )}
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button className="btn primary lg" onClick={() => nav(`/sing/${s.id}`)} disabled={!s.playable}>
              <IPlay size={18} /> {t('song.sing')}
            </button>
            {!OFFLINE && (
              <button
                className="btn lg"
                onClick={async () => {
                  try {
                    const room = await addToQueue(s.id)
                    toast(`${t('song.queued')} (${room})`, 'ok')
                  } catch (e: any) {
                    toast(e.message, 'error')
                  }
                }}
              >
                <IQueue size={18} /> {t('song.queue')}
              </button>
            )}
            <button
              className="btn lg"
              disabled={!s.playable}
              onClick={() => {
                const a = audio.current!
                if (previewing) {
                  a.pause()
                } else {
                  a.play().catch(() => toast('เล่นตัวอย่างไม่ได้', 'error'))
                }
              }}
            >
              {previewing ? <IPause size={16} /> : <IPlay size={16} />} {t('song.preview')}
            </button>
            <button className="btn lg" disabled={!s.playable} onClick={() => nav(`/practice/${s.id}`)}>
              <IMic size={16} /> ฝึกร้อง
            </button>
            <FavButton song={s} />
            <button className="btn icon ghost" title={t('song.add_playlist')} onClick={() => setPlOpen(true)}>
              <IPlus size={18} />
            </button>
            {me?.role === 'admin' && (
              <Link to={`/studio/song/${s.id}`} className="btn ghost">
                <IStudio size={16} /> แก้ไขใน Studio
              </Link>
            )}
          </div>
          <audio
            ref={audio}
            src={mediaUrl(`/api/songs/${s.id}/preview.mp3`)}
            preload="none"
            onPlay={() => setPreviewing(true)}
            onPause={() => setPreviewing(false)}
            onEnded={() => setPreviewing(false)}
          />
          <div className="small faint">
            {lyr.status === 'none'
              ? 'ยังไม่มีเนื้อร้อง ร้องตามดนตรีได้'
              : `เนื้อร้อง ${lyr.lines} บรรทัด${lyr.ai_generated && lyr.status === 'draft' ? ' — สร้างโดย AI ยังไม่ได้ตรวจทาน' : ''}`}
            {s.play_stats?.times ? ` · ร้องในบ้านนี้ ${s.play_stats.times} ครั้ง` : ''}
            {s.source_name ? ` · แหล่งที่มา: ${s.source_name}` : ''}
          </div>
        </div>
      </div>
      <section className="section">
        <div className="section-head">
          <h2>{t('song.related')}</h2>
        </div>
        {s.related.length ? (
          <div className="shelf">
            {s.related.map((r: Song) => (
              <SongCard key={r.id} song={r} />
            ))}
          </div>
        ) : (
          <div className="muted small">ยังไม่มีเพลงที่มีศิลปิน แท็ก หรือแนวเพลงเดียวกันในคลัง</div>
        )}
      </section>
      {plOpen && <AddToPlaylist songId={s.id} onClose={() => setPlOpen(false)} />}
    </div>
  )
}

function AddToPlaylist({ songId, onClose }: { songId: string; onClose: () => void }) {
  const lists = useAsync(() => get<any[]>('/api/playlists'), [])
  const [name, setName] = useState('')
  const toast = useToast()
  const add = async (pid: string) => {
    await post(`/api/playlists/${pid}/items`, { song_id: songId })
    toast('เพิ่มในเพลย์ลิสต์แล้ว', 'ok')
    onClose()
  }
  return (
    <Modal onClose={onClose}>
      <h2 style={{ marginBottom: 16 }}>เพิ่มในเพลย์ลิสต์</h2>
      <div className="col">
        {lists.data?.map((p) => (
          <button key={p.id} className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => add(p.id)}>
            {p.name} <span className="muted small">({p.count})</span>
          </button>
        ))}
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!name.trim()) return
            const p = await post('/api/playlists', { name })
            await add(p.id)
          }}
        >
          <input className="input" placeholder="หรือสร้างเพลย์ลิสต์ใหม่" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={!name.trim()}>
            สร้าง
          </button>
        </form>
      </div>
    </Modal>
  )
}
