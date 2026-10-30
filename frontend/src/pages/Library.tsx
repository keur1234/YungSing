import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { IPlay, IPlus, ITrash } from '../components/Icons'
import { Cover, Empty, ErrorBox, Loading, SongRow, useToast } from '../components/ui'
import { del, fmtTime, get, post, type Song } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { useI18n } from '../lib/i18n'
import { SongActions } from './Search'

const TABS = ['all', 'artists', 'playlists', 'favorites', 'history'] as const

function AllSongs() {
  const [sort, setSort] = useState('title')
  const { data, error, loading, reload } = useAsync(() => get<{ songs: Song[] }>(`/api/songs?sort=${sort}`), [sort])
  if (error) return <ErrorBox error={error} onRetry={reload} />
  if (loading && !data) return <Loading />
  if (!data?.songs.length)
    return <Empty title="ยังไม่มีเพลงในคลัง" body={<Link to="/studio/import" className="btn primary">นำเข้าเพลง</Link>} />
  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        {[
          ['title', 'ชื่อเพลง'],
          ['artist', 'ศิลปิน'],
          ['recent', 'เพิ่มล่าสุด'],
        ].map(([k, l]) => (
          <button key={k} className={`chip ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="list">
        {data.songs.map((s) => (
          <SongRow key={s.id} song={s} right={<SongActions song={s} />} />
        ))}
      </div>
    </>
  )
}

function Artists() {
  const { data, error, loading } = useAsync(() => get<any[]>('/api/artists'), [])
  const [open, setOpen] = useState<string | null>(null)
  const songs = useAsync(
    () => (open ? get<{ songs: Song[] }>(`/api/songs?artist=${encodeURIComponent(open)}`) : Promise.resolve({ songs: [] })),
    [open],
  )
  if (error) return <ErrorBox error={error} />
  if (loading) return <Loading />
  if (!data?.length) return <Empty title="ยังไม่มีข้อมูลศิลปิน" body="ใส่ชื่อศิลปินให้เพลงใน Creator Studio" />
  return (
    <div className="grid2">
      <div className="list">
        {data.map((a) => (
          <button
            key={a.artist}
            className={`list-row ${open === a.artist ? 'card' : ''}`}
            style={{ border: 'none', background: open === a.artist ? 'var(--surface)' : 'none', textAlign: 'left', cursor: 'pointer', gridTemplateColumns: '52px 1fr auto' }}
            onClick={() => setOpen(a.artist)}
          >
            <div className="thumb">
              <Cover song={{ id: a.sample_id, title: a.artist, cover_url: null }} />
            </div>
            <div className="meta">
              <div style={{ fontWeight: 500 }}>{a.artist}</div>
              <div className="small muted">{a.songs} เพลง</div>
            </div>
            <span />
          </button>
        ))}
      </div>
      <div>
        {open ? (
          <div className="list">
            {songs.data?.songs.map((s) => <SongRow key={s.id} song={s} right={<SongActions song={s} />} />)}
          </div>
        ) : (
          <div className="muted small" style={{ padding: 20 }}>
            เลือกศิลปินเพื่อดูเพลง
          </div>
        )}
      </div>
    </div>
  )
}

function Playlists() {
  const [sp] = useSearchParams()
  const [open, setOpen] = useState<string | null>(sp.get('open'))
  const [name, setName] = useState('')
  const toast = useToast()
  const nav = useNavigate()
  const lists = useAsync(() => get<any[]>('/api/playlists'), [])
  const pl = useAsync(() => (open ? get<any>(`/api/playlists/${open}`) : Promise.resolve(null)), [open])
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <div className="col">
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!name.trim()) return
            const p = await post('/api/playlists', { name })
            setName('')
            lists.reload()
            setOpen(p.id)
          }}
        >
          <input className="input" placeholder="ชื่อเพลย์ลิสต์ใหม่" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={!name.trim()}>
            <IPlus size={16} /> สร้าง
          </button>
        </form>
        {lists.error && <ErrorBox error={lists.error} />}
        {lists.data?.length === 0 && <Empty title="ยังไม่มีเพลย์ลิสต์" body="สร้างเพลย์ลิสต์ แล้วเพิ่มเพลงจากหน้ารายละเอียดเพลง" />}
        {lists.data?.map((p) => (
          <button
            key={p.id}
            className="card"
            style={{ textAlign: 'left', cursor: 'pointer', borderColor: open === p.id ? 'var(--amber)' : undefined }}
            onClick={() => setOpen(p.id)}
          >
            <div style={{ fontWeight: 600 }}>{p.name}</div>
            <div className="small muted">{p.count} เพลง</div>
          </button>
        ))}
      </div>
      <div>
        {pl.data && (
          <div className="card">
            <div className="row" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0, flex: 1 }}>{pl.data.name}</h3>
              {pl.data.songs.length > 0 && (
                <button className="btn primary sm" onClick={() => nav(`/sing/${pl.data.songs[0].id}?playlist=${pl.data.id}`)}>
                  <IPlay size={14} /> เล่นทั้งหมด
                </button>
              )}
              <button
                className="btn danger sm"
                onClick={async () => {
                  if (!confirm(`ลบเพลย์ลิสต์ “${pl.data.name}”?`)) return
                  await del(`/api/playlists/${pl.data.id}`)
                  setOpen(null)
                  lists.reload()
                  toast('ลบเพลย์ลิสต์แล้ว')
                }}
              >
                <ITrash size={14} />
              </button>
            </div>
            {pl.data.songs.length === 0 && <div className="muted small">ยังไม่มีเพลง</div>}
            <div className="list">
              {pl.data.songs.map((s: Song) => (
                <SongRow
                  key={s.id}
                  song={s}
                  right={
                    <button
                      className="btn icon sm ghost"
                      title="เอาออก"
                      onClick={async () => {
                        await del(`/api/playlists/${pl.data.id}/items/${s.id}`)
                        pl.reload()
                        lists.reload()
                      }}
                    >
                      <ITrash size={14} />
                    </button>
                  }
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Favorites() {
  const { data, error, loading } = useAsync(() => get<Song[]>('/api/favorites'), [])
  if (error) return <ErrorBox error={error} />
  if (loading) return <Loading />
  if (!data?.length) return <Empty title="ยังไม่มีเพลงโปรด" body="กดรูปหัวใจที่เพลงเพื่อเก็บไว้ที่นี่" />
  return (
    <div className="list">
      {data.map((s) => (
        <SongRow key={s.id} song={s} right={<SongActions song={s} />} />
      ))}
    </div>
  )
}

function History() {
  const nav = useNavigate()
  const { data, error, loading } = useAsync(() => get<any[]>('/api/history'), [])
  if (error) return <ErrorBox error={error} />
  if (loading) return <Loading />
  if (!data?.length) return <Empty title="ยังไม่มีประวัติการร้อง" body="เมื่อร้องเพลง ประวัติจะถูกบันทึกในเครื่องนี้" />
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>เพลง</th>
          <th>ผู้ร้อง</th>
          <th>เวลา</th>
          <th>ร้องถึง</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {data.map((h) => (
          <tr key={h.id}>
            <td>
              <Link to={`/song/${h.song_id}`}>{h.title}</Link>
              <div className="tiny muted">{h.artist}</div>
            </td>
            <td>{h.singer || '—'}</td>
            <td className="small muted nowrap">{new Date(h.started_at).toLocaleString('th-TH')}</td>
            <td className="small">
              {h.completed ? <span className="badge ok">จบเพลง</span> : `${fmtTime(h.position)} / ${fmtTime(h.duration)}`}
            </td>
            <td>
              {!h.completed && h.position > 10 && (
                <button className="btn sm" onClick={() => nav(`/sing/${h.song_id}?t=${Math.floor(h.position)}`)}>
                  เล่นต่อ
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default function Library() {
  const { t } = useI18n()
  const { tab = 'all' } = useParams()
  const nav = useNavigate()
  const labels: Record<string, string> = {
    all: t('lib.all'),
    artists: t('lib.artists'),
    playlists: t('lib.playlists'),
    favorites: t('lib.favorites'),
    history: t('lib.history'),
  }
  return (
    <div>
      <div className="page-head">
        <h1>{t('nav.library')}</h1>
      </div>
      <div className="tabs">
        {TABS.map((k) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => nav(k === 'all' ? '/library' : `/library/${k}`)}>
            {labels[k]}
          </button>
        ))}
      </div>
      {tab === 'all' && <AllSongs />}
      {tab === 'artists' && <Artists />}
      {tab === 'playlists' && <Playlists />}
      {tab === 'favorites' && <Favorites />}
      {tab === 'history' && <History />}
    </div>
  )
}
