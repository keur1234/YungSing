import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { BrandLogo, BrandMark } from '../components/Layout'
import { IMic, INext, IPause, IPlay, IPlus, IRestart, ISearch, ITrash } from '../components/Icons'
import { Cover, ErrorBox, Loading, useToast } from '../components/ui'
import { del, fmtTime, get, post, rid, type Song } from '../lib/api'
import { refreshMe, useLocalStorage, useMe } from '../lib/hooks'
import { useRoom } from '../lib/party'

/** Mobile remote: search + add to the shared queue. Never plays audio itself. */
export default function Remote() {
  const { roomId = '' } = useParams()
  const me = useMe()
  const [pin, setPin] = useState('')
  const [name, setName] = useLocalStorage('ys.singer', '')
  const [joinErr, setJoinErr] = useState<string | null>(null)
  const member = me && (me.role === 'admin' || me.room_id === roomId)

  if (!me) return <Loading />
  if (!member) {
    return (
      <div className="main" style={{ marginLeft: 0 }}>
        <div className="remote col" style={{ gap: 18, paddingTop: 40 }}>
          <div className="row" style={{ justifyContent: 'center', padding: '8px 0 4px' }}>
            <BrandLogo height={44} />
          </div>
          <div className="card col">
            <h3>เข้าห้องปาร์ตี้</h3>
            <label className="field">
              PIN 4 หลัก (ดูบนจอเครื่องหลัก)
              <input className="input" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value)} style={{ fontSize: '1.6rem', letterSpacing: '0.3em', textAlign: 'center' }} />
            </label>
            <label className="field">
              ชื่อของคุณ (แสดงในคิว)
              <input className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {joinErr && <ErrorBox error={joinErr} />}
            <button
              className="btn primary lg"
              disabled={pin.length < 4}
              onClick={async () => {
                try {
                  await post(`/api/party/rooms/${roomId}/join`, { pin, name })
                  await refreshMe()
                } catch (e: any) {
                  setJoinErr(e.message)
                }
              }}
            >
              เข้าห้อง
            </button>
          </div>
        </div>
      </div>
    )
  }
  return <RemoteRoom roomId={roomId} admin={me.role === 'admin'} defaultSinger={name || me.name} setName={setName} />
}

function RemoteRoom({ roomId, admin, defaultSinger, setName }: { roomId: string; admin: boolean; defaultSinger: string; setName: (s: string) => void }) {
  const room = useRoom(roomId)
  const toast = useToast()
  const me = useMe()
  const [tab, setTab] = useState<'search' | 'queue' | 'now'>('search')
  const [q, setQ] = useState('')
  const [songs, setSongs] = useState<Song[]>([])
  const [singer, setSinger] = useState(defaultSinger)
  const pending = useRef(new Map<string, string>()) // song_id -> client_request_id (retry-safe)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    const h = window.setTimeout(() => {
      get(`/api/songs?q=${encodeURIComponent(q)}&limit=60`).then((r) => setSongs(r.songs)).catch(() => {})
    }, 200)
    return () => window.clearTimeout(h)
  }, [q])

  const add = async (s: Song) => {
    if (busy) return
    // same id for retries of the same tap → the server dedupes double submits
    const reqId = pending.current.get(s.id) || rid()
    pending.current.set(s.id, reqId)
    setBusy(s.id)
    try {
      const r = await post(`/api/party/rooms/${roomId}/queue`, { song_id: s.id, singer, client_request_id: reqId })
      pending.current.delete(s.id)
      toast(r.duplicate ? 'เพลงนี้ถูกเพิ่มไปแล้ว' : `เพิ่ม “${s.title}” ในคิวแล้ว`, 'ok')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setBusy(null)
    }
  }
  const queue = room.state?.queue || []
  const playing = queue.find((x) => x.state === 'playing')
  const waiting = queue.filter((x) => x.state === 'queued')
  const cmd = (c: string, value?: number) => post(`/api/party/rooms/${roomId}/command`, { cmd: c, value }).catch((e) => toast(e.message, 'error'))
  const p = room.player

  return (
    <div className="main" style={{ marginLeft: 0, paddingBottom: 90 }}>
      <div className="remote">
        <div className="row" style={{ marginBottom: 14 }}>
          <BrandMark size={30} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="ellipsis" style={{ fontFamily: 'var(--font-head)' }}>
              {room.state?.room.name || 'ปาร์ตี้'}
            </div>
            <div className="tiny muted">รีโมต — เสียงเล่นที่เครื่องหลักเท่านั้น</div>
          </div>
          <span className={`badge ${room.connected ? 'ok' : 'danger'}`}>{room.connected ? 'ออนไลน์' : 'กำลังเชื่อมต่อ'}</span>
        </div>
        <ErrorBox error={room.error} />
        {playing?.song && (
          <div className="card row" style={{ padding: 12, marginBottom: 14 }} onClick={() => setTab('now')}>
            <div style={{ width: 48, height: 48, borderRadius: 10, overflow: 'hidden' }}>
              <Cover song={{ id: playing.song.id, title: playing.song.title, cover_url: playing.song.has_cover ? `/api/songs/${playing.song.id}/cover` : null }} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="tiny amber" style={{ color: 'var(--amber)' }}>
                กำลังเล่น {p?.position != null && p.song_id === playing.song_id ? `· ${fmtTime(p.position)} / ${fmtTime(p.duration)}` : ''}
              </div>
              <div className="ellipsis">{playing.song.title}</div>
              <div className="tiny muted">{playing.singer}</div>
            </div>
          </div>
        )}
        <div className="tabs">
          <button className={tab === 'search' ? 'on' : ''} onClick={() => setTab('search')}>
            ค้นหา
          </button>
          <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}>
            คิว ({waiting.length})
          </button>
          {admin && (
            <button className={tab === 'now' ? 'on' : ''} onClick={() => setTab('now')}>
              ควบคุม
            </button>
          )}
        </div>
        {tab === 'search' && (
          <div className="col">
            <label className="field">
              ชื่อผู้ร้อง
              <input className="input" value={singer} maxLength={40} onChange={(e) => { setSinger(e.target.value); setName(e.target.value) }} placeholder={me?.name || 'ชื่อ'} />
            </label>
            <div className="search-box">
              <ISearch />
              <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นหาเพลง ศิลปิน" />
            </div>
            <div className="list">
              {songs.map((s) => (
                <div key={s.id} className="list-row">
                  <div className="thumb">
                    <Cover song={s} />
                  </div>
                  <div className="meta">
                    <div className="ellipsis">{s.title}</div>
                    <div className="small muted ellipsis">
                      {s.artist} · {fmtTime(s.duration)}
                    </div>
                  </div>
                  <button className="btn icon primary" onClick={() => add(s)} disabled={busy === s.id} aria-label="เพิ่มคิว">
                    {busy === s.id ? <div className="spinner" /> : <IPlus size={18} />}
                  </button>
                </div>
              ))}
              {!songs.length && <div className="muted small" style={{ padding: 16 }}>ไม่พบเพลง</div>}
            </div>
          </div>
        )}
        {tab === 'queue' && (
          <div className="list">
            {waiting.length === 0 && <div className="muted small">คิวว่าง</div>}
            {waiting.map((x, i) => (
              <div key={x.id} className="list-row" style={{ gridTemplateColumns: '24px 1fr auto' }}>
                <span className="mono muted">{i + 1}</span>
                <div className="meta">
                  <div className="ellipsis">{x.song?.title}</div>
                  <div className="small muted">{x.singer || '—'}</div>
                </div>
                {admin || x.added_by === me?.tag ? (
                  <button className="btn icon sm ghost" title="เอาออก" onClick={() => del(`/api/party/rooms/${roomId}/queue/${x.id}`).catch((e) => toast(e.message, 'error'))}>
                    <ITrash size={14} />
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
          </div>
        )}
        {tab === 'now' && admin && (
          <div className="col" style={{ alignItems: 'center', gap: 18, paddingTop: 10 }}>
            <div className="row" style={{ gap: 16 }}>
              <button className="btn icon lg" onClick={() => cmd('restart')}>
                <IRestart />
              </button>
              <button className="big-play" onClick={() => cmd(p?.paused ? 'play' : 'pause')}>
                {p?.paused === false ? <IPause size={26} /> : <IPlay size={26} />}
              </button>
              <button className="btn icon lg" onClick={() => cmd('skip')}>
                <INext />
              </button>
            </div>
            <button className={`btn ${p?.guide ? 'on' : ''}`} onClick={() => cmd(p?.guide ? 'guide_off' : 'guide_on')}>
              <IMic size={16} /> เสียงร้องไกด์ {p?.guide ? 'เปิด' : 'ปิด'}
            </button>
            <div className="row">
              <span className="small muted">คีย์</span>
              <button className="btn sm" onClick={() => cmd('key', (p?.key ?? 0) - 1)}>−</button>
              <span className="mono">{p?.key ?? 0}</span>
              <button className="btn sm" onClick={() => cmd('key', (p?.key ?? 0) + 1)}>+</button>
            </div>
            <div className="row">
              <span className="small muted">ความเร็ว</span>
              <button className="btn sm" onClick={() => cmd('tempo', (p?.tempo ?? 1) - 0.05)}>−</button>
              <span className="mono">{(p?.tempo ?? 1).toFixed(2)}x</span>
              <button className="btn sm" onClick={() => cmd('tempo', (p?.tempo ?? 1) + 0.05)}>+</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
