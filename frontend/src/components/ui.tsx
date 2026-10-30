import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { post, type Song, fmtTime } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { IAlert, IHeart, IMusic, IPlay } from './Icons'

/* ------------------------------------------------------------- cover */
const PALETTE = [
  ['#5b3a12', '#f5a524'],
  ['#3d1f3a', '#e0607e'],
  ['#14324a', '#4fa3e0'],
  ['#1f3a2a', '#46d39a'],
  ['#3a2a14', '#d98b3a'],
  ['#2a2440', '#9b8cff'],
]
function hash(s: string) {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}
export function Cover({ song, size }: { song: Pick<Song, 'id' | 'title' | 'cover_url'>; size?: number }) {
  const [broken, setBroken] = useState(false)
  if (song.cover_url && !broken)
    return (
      <img
        className="cover"
        src={song.cover_url}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        style={size ? { width: size, height: size } : undefined}
      />
    )
  const [a, b] = PALETTE[hash(song.id) % PALETTE.length]
  // skip Thai leading vowels (เ แ โ ใ ไ) so the fallback shows a consonant
  const letter = Array.from((song.title || '♪').trim()).find((ch) => !'เแโใไ'.includes(ch)) || '♪'
  return (
    <div
      className="cover-fallback"
      style={{ background: `linear-gradient(135deg, ${a}, ${b})`, width: size, height: size }}
      aria-hidden
    >
      {letter}
    </div>
  )
}

export function LyricsBadge({ status }: { status: string }) {
  const { t } = useI18n()
  if (status === 'published' || status === 'reviewed')
    return <span className="badge ok">{t(status === 'published' ? 'lyrics.published' : 'lyrics.reviewed')}</span>
  if (status === 'draft') return <span className="badge amber">{t('lyrics.draft')}</span>
  return <span className="badge">{t('lyrics.none')}</span>
}

export function SongCard({ song, onQueue }: { song: Song; onQueue?: (s: Song) => void }) {
  const nav = useNavigate()
  return (
    <div className="song-card" onClick={() => nav(`/song/${song.id}`)} role="link" tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && nav(`/song/${song.id}`)}>
      <div className="cover-wrap">
        <Cover song={song} />
        <button
          className="play-fab"
          aria-label="ร้องเลย"
          onClick={(e) => {
            e.stopPropagation()
            nav(`/sing/${song.id}`)
          }}
        >
          <IPlay size={20} />
        </button>
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="t ellipsis">{song.title}</div>
        <div className="a ellipsis">{song.artist || '—'}</div>
        {song.reason && <div className="tiny faint ellipsis">{song.reason}</div>}
        {song.times != null && <div className="tiny faint">ร้องแล้ว {song.times} ครั้ง</div>}
        {song.resume_at != null && <div className="tiny faint">ค้างไว้ที่ {fmtTime(song.resume_at)}</div>}
      </div>
      {onQueue && null}
    </div>
  )
}

export function SongRow({ song, right }: { song: Song; right?: ReactNode }) {
  const nav = useNavigate()
  const { t } = useI18n()
  return (
    <div className="list-row">
      <div className="thumb" onClick={() => nav(`/song/${song.id}`)} style={{ cursor: 'pointer' }}>
        <Cover song={song} />
      </div>
      <div className="meta" onClick={() => nav(`/song/${song.id}`)} style={{ cursor: 'pointer' }}>
        <div className="ellipsis" style={{ fontWeight: 500 }}>
          {song.title}
        </div>
        <div className="small muted ellipsis">
          {song.artist || '—'} · {fmtTime(song.duration)} {song.language ? `· ${song.language.toUpperCase()}` : ''}
          <span className="lyr-short"> · {t(`lyrics.short.${song.lyrics_status}`)}</span>
        </div>
      </div>
      <div className="actions">{right}</div>
    </div>
  )
}

export function FavButton({ song, onChange }: { song: Song; onChange?: (v: boolean) => void }) {
  const [fav, setFav] = useState(!!song.favorite)
  const toast = useToast()
  const { t } = useI18n()
  return (
    <button
      className={`btn icon ghost ${fav ? 'on' : ''}`}
      title={fav ? t('song.unfav') : t('song.fav')}
      aria-pressed={fav}
      onClick={async (e) => {
        e.stopPropagation()
        const nv = !fav
        setFav(nv)
        try {
          await fetch(`/api/favorites/${song.id}`, { method: nv ? 'PUT' : 'DELETE' })
          onChange?.(nv)
        } catch {
          setFav(!nv)
          toast('บันทึกเพลงโปรดไม่สำเร็จ', 'error')
        }
      }}
    >
      <IHeart filled={fav} size={18} />
    </button>
  )
}

/* ------------------------------------------------------------- states */
export function Empty({ title, body, action, icon }: { title: string; body?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="empty">
      <div className="icon">{icon || <IMusic size={30} />}</div>
      <h3>{title}</h3>
      {body && <div style={{ maxWidth: 440 }}>{body}</div>}
      {action}
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: Error | string | null; onRetry?: () => void }) {
  const { t } = useI18n()
  if (!error) return null
  return (
    <div className="error-box" role="alert">
      <IAlert size={20} />
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 600 }}>{t('common.error')}</div>
        <div className="small">{typeof error === 'string' ? error : error.message}</div>
      </div>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  )
}

export function Loading({ label }: { label?: string }) {
  const { t } = useI18n()
  return (
    <div className="row muted" style={{ padding: 24, justifyContent: 'center' }}>
      <div className="spinner" /> {label || t('common.loading')}
    </div>
  )
}

export function ShelfSkeleton() {
  return (
    <div className="shelf">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i}>
          <div className="skeleton" style={{ aspectRatio: '1' }} />
          <div className="skeleton" style={{ height: 14, marginTop: 10, width: '70%' }} />
        </div>
      ))}
    </div>
  )
}

export function Progress({ value }: { value: number | null | undefined }) {
  const ind = value == null
  return (
    <div className={`progress ${ind ? 'indeterminate' : ''}`} role="progressbar" aria-valuenow={ind ? undefined : Math.round((value || 0) * 100)}>
      <div style={{ width: `${Math.round((value || 0) * 100)}%` }} />
    </div>
  )
}

// open dialogs, newest last: the phone's Back button closes the top one first
const layers: { current: () => void }[] = []
/** Close the top-most open dialog. Returns false when none is open. */
export function closeTopLayer(): boolean {
  const top = layers[layers.length - 1]
  if (!top) return false
  top.current()
  return true
}

export function Modal({ children, onClose, wide }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const entry = close
    layers.push(entry)
    return () => {
      const i = layers.lastIndexOf(entry)
      if (i >= 0) layers.splice(i, 1)
    }
  }, [])
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal>
        {children}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------- toasts */
type ToastKind = 'info' | 'ok' | 'error'
const ToastCtx = createContext<(msg: string, kind?: ToastKind) => void>(() => {})
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; kind: ToastKind }[]>([])
  const push = useCallback((msg: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random()
    setItems((x) => [...x, { id, msg, kind }])
    window.setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'error' ? 6000 : 3200)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" aria-live="polite">
        {items.map((i) => (
          <div key={i.id} className={`toast ${i.kind}`}>
            {i.msg}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}
export const useToast = () => useContext(ToastCtx)

/* ------------------------------------------------------------- add to queue (active party room) */
export async function addToQueue(songId: string, singer = ''): Promise<string> {
  const a = await (await fetch('/api/party/active')).json()
  if (!a.room) throw new Error('ยังไม่มีห้องปาร์ตี้ — ไปที่หน้า “ปาร์ตี้” เพื่อเปิดห้องก่อน')
  if (!a.member) throw new Error('อุปกรณ์นี้ยังไม่ได้เข้าห้อง — สแกน QR หรือใส่ PIN ที่หน้าปาร์ตี้')
  const id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => x.toString(16).padStart(2, '0')).join('')
  await post(`/api/party/rooms/${a.room.id}/queue`, { song_id: songId, singer, client_request_id: id })
  return a.room.name
}
