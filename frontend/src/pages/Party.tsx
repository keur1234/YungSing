import QRCode from 'qrcode'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { IDown, IParty, IPhone, IPlay, ITrash, ITv, IUp } from '../components/Icons'
import { Cover, Empty, ErrorBox, Loading, useToast } from '../components/ui'
import { del, get, post } from '../lib/api'
import { useAsync, useMe } from '../lib/hooks'
import { useI18n } from '../lib/i18n'
import { useRoom } from '../lib/party'

export default function Party() {
  const { t } = useI18n()
  const me = useMe()
  const nav = useNavigate()
  const toast = useToast()
  const active = useAsync(() => get('/api/party/active'), [])
  const roomId: string | null = active.data?.room?.id || null
  const admin = me?.role === 'admin'
  const info = useAsync(() => (roomId && admin ? get(`/api/party/rooms/${roomId}/info`) : Promise.resolve(null)), [roomId, admin])
  const room = useRoom(active.data?.member ? roomId : null)
  const [qr, setQr] = useState<string | null>(null)
  const [name, setName] = useState('ปาร์ตี้คาราโอเกะ')

  const joinUrl: string | null = info.data?.join_urls?.[0] || null
  useEffect(() => {
    if (joinUrl) QRCode.toDataURL(joinUrl, { margin: 1, width: 400, color: { dark: '#0d0d0f', light: '#ffffff' } }).then(setQr)
    else setQr(null)
  }, [joinUrl])

  if (active.loading || !me) return <Loading />
  if (active.error) return <ErrorBox error={active.error} onRetry={active.reload} />

  if (!roomId) {
    return (
      <div>
        <div className="page-head">
          <h1>{t('party.title')}</h1>
        </div>
        {admin ? (
          <div className="card" style={{ maxWidth: 560 }}>
            <h3>เปิดห้องปาร์ตี้</h3>
            <p className="muted small">
              เครื่องนี้จะเป็น “เครื่องหลัก” ที่เล่นเสียงเพียงเครื่องเดียว มือถือทุกเครื่องเป็นรีโมตสำหรับค้นหาและเพิ่มคิว (ไม่เล่นเสียงซ้ำ)
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="ชื่อห้อง" />
              <button
                className="btn primary"
                onClick={async () => {
                  await post('/api/party/rooms', { name })
                  active.reload()
                }}
              >
                <IParty size={18} /> เปิดห้อง
              </button>
            </div>
          </div>
        ) : (
          <Empty title="ยังไม่มีห้องปาร์ตี้" body="ให้เจ้าของเครื่องหลักเปิดห้องจากหน้านี้ แล้วสแกน QR ด้วยมือถือ" icon={<IParty size={28} />} />
        )}
      </div>
    )
  }

  if (!active.data.member) {
    return (
      <div>
        <div className="page-head">
          <h1>{t('party.title')}</h1>
        </div>
        <Link className="btn primary" to={`/remote/${roomId}`}>
          <IPhone size={18} /> เข้าห้อง “{active.data.room.name}” ด้วย PIN
        </Link>
      </div>
    )
  }

  const queue = room.state?.queue || []
  const playing = queue.find((q) => q.state === 'playing')
  const waiting = queue.filter((q) => q.state === 'queued')
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small">ห้องปาร์ตี้</div>
          <h1>{room.state?.room.name || active.data.room.name}</h1>
        </div>
        <div className="spacer" />
        <span className={`badge ${room.connected ? 'ok' : 'danger'}`}>
          {room.connected ? `เชื่อมต่อแล้ว · ${room.state?.devices ?? 0} อุปกรณ์` : 'กำลังเชื่อมต่อ…'}
        </span>
        {admin && (
          <>
            <button className="btn primary" onClick={() => nav(`/sing?room=${roomId}`)}>
              <ITv size={18} /> เปิดจอร้องเพลง (เครื่องหลัก)
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                if (!confirm('ปิดห้องนี้? มือถือที่เชื่อมต่อจะออกจากห้อง')) return
                await post(`/api/party/rooms/${roomId}/close`)
                active.reload()
              }}
            >
              ปิดห้อง
            </button>
          </>
        )}
      </div>
      <ErrorBox error={room.error} />
      <div className="grid2" style={{ alignItems: 'start' }}>
        {admin && info.data && (
          <div className="card col" style={{ alignItems: 'center', textAlign: 'center' }}>
            <h3>ให้มือถือเข้าห้อง</h3>
            {info.data.lan ? (
              <>
                {qr && <img className="qr" src={qr} alt="QR สำหรับเข้าห้อง" />}
                <div className="small muted">หรือเปิด</div>
                <div className="mono small" style={{ wordBreak: 'break-all' }}>
                  {joinUrl}
                </div>
              </>
            ) : (
              <div className="note" style={{ textAlign: 'left' }}>
                <div>
                  ตอนนี้เซิร์ฟเวอร์เปิดเฉพาะเครื่องนี้ (localhost) มือถือจึงเข้าไม่ได้ — ปิดโปรแกรมแล้วเริ่มใหม่ด้วย
                  <code> scripts\start.ps1 -Lan </code> เพื่อเปิด LAN mode (ดูหน้า ตั้งค่า)
                </div>
              </div>
            )}
            <div className="small muted">PIN ห้อง</div>
            <div className="pin">{info.data.pin}</div>
          </div>
        )}
        <div className="card">
          <h3>กำลังเล่น</h3>
          {playing?.song ? (
            <div className="row">
              <div style={{ width: 64, height: 64, borderRadius: 12, overflow: 'hidden' }}>
                <Cover song={{ id: playing.song.id, title: playing.song.title, cover_url: playing.song.has_cover ? `/api/songs/${playing.song.id}/cover` : null }} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontWeight: 600 }}>
                  {playing.song.title}
                </div>
                <div className="small muted">{playing.singer ? `ผู้ร้อง: ${playing.singer}` : playing.song.artist}</div>
              </div>
              {admin && (
                <button className="btn sm" onClick={() => post(`/api/party/rooms/${roomId}/next`, { expected_item: playing.id, state: 'skipped' })}>
                  ข้าม
                </button>
              )}
            </div>
          ) : (
            <div className="muted small">ยังไม่มีเพลงที่กำลังเล่น {admin && waiting.length > 0 && '— กด “เปิดจอร้องเพลง” เพื่อเริ่ม'}</div>
          )}
          <h3 style={{ marginTop: 20 }}>คิวถัดไป ({waiting.length})</h3>
          {waiting.length === 0 && <div className="muted small">คิวว่าง เพิ่มเพลงจากหน้าค้นหา หรือจากมือถือ</div>}
          <div className="list">
            {waiting.map((q, i) => (
              <div key={q.id} className="list-row" style={{ gridTemplateColumns: '28px 1fr auto' }}>
                <div className="muted mono">{i + 1}</div>
                <div className="meta">
                  <div className="ellipsis">{q.song?.title}</div>
                  <div className="small muted">{q.singer || 'ไม่ระบุผู้ร้อง'}</div>
                </div>
                {admin && (
                  <div className="actions">
                    <button className="btn icon sm ghost" disabled={i === 0} onClick={() => post(`/api/party/rooms/${roomId}/queue/${q.id}/move`, { to: i - 1 })}>
                      <IUp size={14} />
                    </button>
                    <button className="btn icon sm ghost" disabled={i === waiting.length - 1} onClick={() => post(`/api/party/rooms/${roomId}/queue/${q.id}/move`, { to: i + 1 })}>
                      <IDown size={14} />
                    </button>
                    <button
                      className="btn icon sm ghost"
                      onClick={() => del(`/api/party/rooms/${roomId}/queue/${q.id}`).catch((e) => toast(e.message, 'error'))}
                    >
                      <ITrash size={14} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <Link to="/search" className="btn" style={{ marginTop: 14 }}>
            <IPlay size={14} /> ค้นหาเพลงเพื่อเพิ่มคิว
          </Link>
        </div>
      </div>
    </div>
  )
}
