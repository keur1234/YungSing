import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { IAlert, ICheck, ILink, IUpload, IX } from '../components/Icons'
import { ErrorBox, Progress, useToast } from '../components/ui'
import { fmtBytes, fmtTime, get, patch, post, uploadRaw } from '../lib/api'
import { useMe } from '../lib/hooks'
import AdminGate from './AdminGate'

interface Item {
  key: string
  file: File
  state: 'waiting' | 'uploading' | 'done' | 'error' | 'duplicate'
  progress: number
  song?: any
  error?: string
  abort?: () => void
}

const LANGS = [
  ['', 'ตรวจจับอัตโนมัติ'],
  ['th', 'ไทย'],
  ['en', 'อังกฤษ'],
]

export default function StudioImport() {
  const me = useMe()
  if (me && me.role !== 'admin') return <AdminGate />
  return <ImportPage />
}

function ImportPage() {
  const [items, setItems] = useState<Item[]>([])
  const [over, setOver] = useState(false)
  const [mode, setMode] = useState<'fast' | 'quality'>('fast')
  const [keepVideo, setKeepVideo] = useState(true)
  const [language, setLanguage] = useState('')
  const [caps, setCaps] = useState<any>(null)
  const input = useRef<HTMLInputElement>(null)
  const busy = useRef(false)

  useEffect(() => {
    get('/api/studio/import-capabilities').then(setCaps).catch(() => {})
  }, [])

  const update = (key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)))

  const addFiles = (files: FileList | File[]) => {
    const list = Array.from(files).map((f) => ({ key: `${f.name}-${f.size}-${Math.random()}`, file: f, state: 'waiting' as const, progress: 0 }))
    setItems((xs) => [...xs, ...list])
  }

  // sequential upload queue
  useEffect(() => {
    if (busy.current) return
    const next = items.find((i) => i.state === 'waiting')
    if (!next) return
    busy.current = true
    const qs = new URLSearchParams({ filename: next.file.name, keep_video: String(keepVideo), mode, language })
    const up = uploadRaw(`/api/studio/upload?${qs}`, next.file, (p) => update(next.key, { progress: p }))
    update(next.key, { state: 'uploading', abort: up.abort })
    up.promise
      .then((song) => update(next.key, { state: 'done', song, progress: 1 }))
      .catch((e) => {
        if (e.status === 409) update(next.key, { state: 'duplicate', song: e.data?.song, error: e.message })
        else update(next.key, { state: 'error', error: e.message })
      })
      .finally(() => {
        busy.current = false
        setItems((xs) => [...xs])
      })
  }, [items, keepVideo, mode, language])

  return (
    <div>
      <div className="page-head">
        <div>
          <Link to="/studio" className="muted small">
            ← Creator Studio
          </Link>
          <h1>นำเข้าเพลง</h1>
          <div className="sub">ไฟล์ต้นฉบับจะถูกเก็บไว้เสมอ (อ่านอย่างเดียว) ระบบสร้างไฟล์ใหม่ทุกครั้งที่ประมวลผล</div>
        </div>
      </div>

      <div className="grid2" style={{ alignItems: 'start' }}>
        <div className="col" style={{ gap: 16 }}>
          <div
            className={`dropzone ${over ? 'over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setOver(true)
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setOver(false)
              addFiles(e.dataTransfer.files)
            }}
            onClick={() => input.current?.click()}
            role="button"
            tabIndex={0}
          >
            <div className="icon">
              <IUpload size={30} />
            </div>
            <h3>ลากไฟล์มาวาง หรือคลิกเพื่อเลือก</h3>
            <div className="muted small">
              MP3, MP4, WAV, M4A, FLAC (เลือกหลายไฟล์ได้) · สูงสุด {caps?.max_upload_mb ?? '…'} MB ต่อไฟล์
            </div>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              accept=".mp3,.mp4,.m4a,.wav,.flac,.aac,.ogg,.webm,.mkv,.mov,audio/*,video/*"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
          <div className="card col">
            <h3 style={{ margin: 0 }}>ตัวเลือกการประมวลผล</h3>
            <div className="row wrap">
              <span className="small muted" style={{ width: 120 }}>แยกเสียง</span>
              <button className={`chip ${mode === 'fast' ? 'on' : ''}`} onClick={() => setMode('fast')}>
                เร็ว (htdemucs)
              </button>
              <button className={`chip ${mode === 'quality' ? 'on' : ''}`} onClick={() => setMode('quality')}>
                คุณภาพสูง (htdemucs_ft, ช้ากว่า ~4×)
              </button>
            </div>
            <div className="row wrap">
              <span className="small muted" style={{ width: 120 }}>ภาษาเนื้อร้อง</span>
              {LANGS.map(([v, l]) => (
                <button key={v} className={`chip ${language === v ? 'on' : ''}`} onClick={() => setLanguage(v)}>
                  {l}
                </button>
              ))}
            </div>
            <label className="row small">
              <input type="checkbox" checked={keepVideo} onChange={(e) => setKeepVideo(e.target.checked)} />
              ไฟล์ MP4: เก็บวิดีโอเดิมไว้เป็นพื้นหลังตอนร้อง
            </label>
          </div>
        </div>
        <UrlImport caps={caps} mode={mode} language={language} />
      </div>

      {items.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2>คิวการนำเข้า</h2>
            <span className="hint">
              {items.filter((i) => i.state === 'done').length}/{items.length} เสร็จ
            </span>
          </div>
          <div className="col" style={{ gap: 12 }}>
            {items.map((it) => (
              <ImportCard key={it.key} it={it} onRemove={() => setItems((xs) => xs.filter((x) => x.key !== it.key))} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function ImportCard({ it, onRemove }: { it: Item; onRemove: () => void }) {
  const s = it.song
  const info = s?.media_info
  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="row">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="ellipsis" style={{ fontWeight: 600 }}>
            {it.file.name}
          </div>
          <div className="small muted">
            {fmtBytes(it.file.size)}
            {info && (
              <>
                {' · '}
                {fmtTime(info.duration)} · {info.audio.codec?.toUpperCase()} {info.audio.sample_rate / 1000} kHz · {info.audio.channels} ch
                {info.audio.bit_rate ? ` · ${Math.round(info.audio.bit_rate / 1000)} kbps` : ''}
                {info.video ? ` · วิดีโอ ${info.video.width}×${info.video.height} ${info.video.codec}` : ''}
              </>
            )}
          </div>
        </div>
        {it.state === 'uploading' && (
          <button className="btn sm" onClick={() => it.abort?.()}>
            ยกเลิก
          </button>
        )}
        {it.state === 'done' && <span className="badge ok"><ICheck size={12} /> นำเข้าแล้ว — เข้าคิวประมวลผล</span>}
        {it.state === 'waiting' && <span className="badge">รออัปโหลด</span>}
        {(it.state === 'error' || it.state === 'duplicate' || it.state === 'waiting') && (
          <button className="btn icon sm ghost" onClick={onRemove} aria-label="เอาออก">
            <IX size={14} />
          </button>
        )}
      </div>
      {it.state === 'uploading' && (
        <div style={{ marginTop: 10 }}>
          <Progress value={it.progress < 1 ? it.progress : null} />
          <div className="tiny muted" style={{ marginTop: 4 }}>
            {it.progress < 1 ? `อัปโหลด ${Math.round(it.progress * 100)}%` : 'ตรวจสอบไฟล์ (ffprobe + hash)…'}
          </div>
        </div>
      )}
      {it.state === 'error' && <div style={{ marginTop: 10 }}><ErrorBox error={it.error || 'error'} /></div>}
      {it.state === 'duplicate' && (
        <div className="note" style={{ marginTop: 10 }}>
          <IAlert size={18} />
          <div>
            {it.error}{' '}
            {s && (
              <Link to={`/studio/song/${s.id}`} style={{ textDecoration: 'underline' }}>
                เปิดเพลงเดิม
              </Link>
            )}
          </div>
        </div>
      )}
      {it.state === 'done' && s && <MetaForm song={s} />}
    </div>
  )
}

export function MetaForm({ song, onSaved }: { song: any; onSaved?: () => void }) {
  const [f, setF] = useState({
    title: song.title || '',
    artist: song.artist || '',
    language: song.language || '',
    genre: song.genre || '',
    tags: (song.tags || []).join(', '),
  })
  const [saving, setSaving] = useState(false)
  const [coverV, setCoverV] = useState(0)
  const toast = useToast()
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value })
  return (
    <form
      className="col"
      style={{ marginTop: 14 }}
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        try {
          await patch(`/api/studio/songs/${song.id}`, { ...f, tags: f.tags.split(',').map((t: string) => t.trim()).filter(Boolean) })
          toast('บันทึกข้อมูลเพลงแล้ว', 'ok')
          onSaved?.()
        } catch (er: any) {
          toast(er.message, 'error')
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className="grid2" style={{ gap: 10 }}>
        <label className="field">
          ชื่อเพลง
          <input className="input" value={f.title} onChange={set('title')} required />
        </label>
        <label className="field">
          ศิลปิน
          <input className="input" value={f.artist} onChange={set('artist')} />
        </label>
        <label className="field">
          ภาษา
          <select className="input" value={f.language} onChange={set('language')}>
            <option value="">ไม่ระบุ / ตรวจจับอัตโนมัติ</option>
            <option value="th">ไทย</option>
            <option value="en">อังกฤษ</option>
            <option value="ja">ญี่ปุ่น</option>
            <option value="ko">เกาหลี</option>
            <option value="zh">จีน</option>
          </select>
        </label>
        <label className="field">
          แนวเพลง
          <input className="input" value={f.genre} onChange={set('genre')} placeholder="เช่น ลูกทุ่ง, ป๊อป, ร็อก" />
        </label>
      </div>
      <label className="field">
        แท็ก (คั่นด้วย ,)
        <input className="input" value={f.tags} onChange={set('tags')} placeholder="เช่น เพลงช้า, งานแต่ง, ยุค 90" />
      </label>
      <div className="row wrap">
        <label className="btn sm">
          เปลี่ยนภาพปก
          <input
            type="file"
            hidden
            accept="image/jpeg,image/png,image/webp"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file) return
              const r = await fetch(`/api/studio/songs/${song.id}/cover`, { method: 'POST', body: file })
              if (r.ok) {
                toast('อัปเดตภาพปกแล้ว', 'ok')
                setCoverV(coverV + 1)
                onSaved?.()
              } else toast((await r.json()).message, 'error')
            }}
          />
        </label>
        <div className="spacer" />
        <Link to={`/studio/song/${song.id}`} className="btn sm ghost">
          เปิดโปรเจกต์
        </Link>
        <button className="btn primary sm" disabled={saving}>
          {saving ? 'กำลังบันทึก…' : 'บันทึกข้อมูล'}
        </button>
      </div>
    </form>
  )
}

function UrlImport({ caps, mode, language }: { caps: any; mode: string; language: string }) {
  const [url, setUrl] = useState('')
  const [rights, setRights] = useState(false)
  const [keepVideo, setKeepVideo] = useState(false)
  const [job, setJob] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const isYT = /(^|\.)(youtube\.com|youtu\.be)\//i.test(url.replace(/^https?:\/\//, '').split('?')[0] + '/') || /youtu\.?be/i.test(url)
  const ytAvail = caps?.youtube?.available

  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'failed' || job.status === 'canceled') return
    const h = window.setTimeout(() => get(`/api/jobs/${job.id}`).then(setJob).catch(() => {}), 800)
    return () => window.clearTimeout(h)
  }, [job])

  return (
    <div className="card col">
      <h3 style={{ margin: 0 }}>
        <ILink size={18} /> นำเข้าจากลิงก์ / YouTube
      </h3>
      <p className="small muted" style={{ margin: 0 }}>
        ลิงก์ไฟล์เสียง/วิดีโอโดยตรง (http/https) หรือ YouTube — ใช้กับเนื้อหาที่คุณเป็นเจ้าของหรือได้รับอนุญาตเท่านั้น ระบบไม่หลบเลี่ยง DRM
        การจำกัดอายุ หรือการลงชื่อเข้าใช้ ถ้านำเข้าไม่ได้ ให้อัปโหลดไฟล์ที่คุณมีสิทธิ์แทน (การอัปโหลดไฟล์ไม่ขึ้นกับ YouTube)
      </p>
      <input className="input" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
      {isYT && (
        <>
          {!ytAvail && caps && (
            <div className="note">
              <IAlert size={18} />
              <div>{caps.youtube.reason}</div>
            </div>
          )}
          <label className="row small">
            <input type="checkbox" checked={keepVideo} onChange={(e) => setKeepVideo(e.target.checked)} /> เก็บวิดีโอไว้เป็นพื้นหลัง
          </label>
        </>
      )}
      <label className="row small">
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
        ฉันยืนยันว่ามีสิทธิ์ใช้เนื้อหานี้สำหรับใช้ในบ้าน
      </label>
      {err && <ErrorBox error={err} />}
      <button
        className="btn primary"
        disabled={!url || !rights || (isYT && !ytAvail) || (job && (job.status === 'queued' || job.status === 'running'))}
        title={isYT && !ytAvail ? caps?.youtube?.reason : undefined}
        onClick={async () => {
          setErr(null)
          try {
            setJob(await post('/api/studio/import-url', { url, mode, language, keep_video: keepVideo, rights_confirmed: rights }))
          } catch (e: any) {
            setErr(e.message)
          }
        }}
      >
        นำเข้า
      </button>
      {job && (
        <div className="col" style={{ gap: 6 }}>
          <div className="row small">
            <span style={{ flex: 1 }}>{job.label}</span>
            <span className={`badge ${job.status === 'done' ? 'ok' : job.status === 'failed' ? 'danger' : 'amber'}`}>{job.status}</span>
          </div>
          {(job.status === 'running' || job.status === 'queued') && <Progress value={job.progress} />}
          <div className="tiny muted">{job.status === 'failed' ? job.error : job.message}</div>
          {job.status === 'failed' && (
            <div className="small">
              แนะนำ: อัปโหลดไฟล์ที่คุณมีสิทธิ์ใช้แทน (ลากมาวางทางซ้าย)
            </div>
          )}
          {job.status === 'done' && job.result?.song_id && (
            <Link className="btn sm" to={`/studio/song/${job.result.song_id}`}>
              เปิดโปรเจกต์เพลง
            </Link>
          )}
        </div>
      )}
    </div>
  )
}
