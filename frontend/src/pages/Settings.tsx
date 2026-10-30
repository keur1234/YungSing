import { useState } from 'react'
import { IAlert, ICheck, IDownload, IUpload } from '../components/Icons'
import { ErrorBox, Loading, Progress, useToast } from '../components/ui'
import { fmtBytes, get, post } from '../lib/api'
import { refreshMe, useAsync, useJobStream, useMe } from '../lib/hooks'
import { useI18n } from '../lib/i18n'
import AdminGate from './AdminGate'

export default function Settings() {
  const me = useMe()
  const { lang, setLang, t } = useI18n()
  return (
    <div>
      <div className="page-head">
        <h1>{t('nav.settings')}</h1>
      </div>
      <div className="card row wrap" style={{ marginBottom: 20 }}>
        <span>{t('lang.label')}</span>
        <button className={`chip ${lang === 'th' ? 'on' : ''}`} onClick={() => setLang('th')}>
          ไทย
        </button>
        <button className={`chip ${lang === 'en' ? 'on' : ''}`} onClick={() => setLang('en')}>
          English
        </button>
        <div className="spacer" />
        {me && me.role !== 'admin' && <span className="small muted">อุปกรณ์นี้: {me.role === 'guest' ? 'ผู้ร่วมปาร์ตี้' : 'สมาชิกในบ้าน'}</span>}
        {me && me.role === 'admin' && !me.local && (
          <button className="btn sm" onClick={() => post('/api/auth/logout').then(refreshMe)}>
            ออกจากระบบผู้ดูแล
          </button>
        )}
      </div>
      {me && me.role !== 'admin' ? <AdminGate /> : me ? <AdminSettings /> : <Loading />}
    </div>
  )
}

function AdminSettings() {
  const toast = useToast()
  const st = useAsync(() => get('/api/system/status'), [])
  const jobs = useJobStream(true)
  const sig = jobs.filter((j) => j.type === 'download_model').map((j) => `${j.id}${j.status}`).join()
  const models = useAsync(() => get<any[]>('/api/models'), [sig])
  const backups = useAsync(() => get<any[]>('/api/system/backups'), [])
  const [bk, setBk] = useState(false)
  const [restoreRes, setRestoreRes] = useState<any>(null)
  if (st.error) return <ErrorBox error={st.error} onRetry={st.reload} />
  if (!st.data) return <Loading />
  const s = st.data
  const w = s.worker
  return (
    <div className="col" style={{ gap: 20 }}>
      <div className="grid2">
        <div className="card">
          <h3>สถานะระบบ</h3>
          <dl className="kv">
            <dt>Worker</dt>
            <dd>{w.alive ? <span className="badge ok">ทำงานอยู่ (pid {w.pid})</span> : <span className="badge danger">ไม่ทำงาน — รัน scripts\start.ps1</span>}</dd>
            <dt>ประมวลผล AI</dt>
            <dd>
              {w.device === 'cuda' ? `GPU: ${w.gpu} (${w.vram_gb} GB, CUDA ${w.cuda})` : w.device === 'cpu' ? 'CPU (ไม่พบ GPU ที่ใช้ได้)' : '—'}
              {w.torch_error && <div className="tiny" style={{ color: 'var(--danger)' }}>{w.torch_error}</div>}
            </dd>
            <dt>PyTorch</dt>
            <dd>{w.torch || '—'}</dd>
            <dt>FFmpeg</dt>
            <dd>
              {s.ffmpeg.ffmpeg ? s.ffmpeg.version?.split(' ').slice(0, 3).join(' ') : <span style={{ color: 'var(--danger)' }}>{s.ffmpeg.error}</span>}
              {s.ffmpeg.ffmpeg && (
                <div className="tiny muted">
                  rubberband {s.ffmpeg.rubberband ? '✓' : '✗ (ใช้ atempo แทน คุณภาพต่ำกว่า)'} · libass {s.ffmpeg.libass ? '✓' : '✗ (export วิดีโอไม่ได้)'}
                </div>
              )}
            </dd>
            <dt>YouTube adapter</dt>
            <dd>{s.youtube.available ? 'พร้อม (yt-dlp)' : s.youtube.reason}</dd>
            <dt>Python</dt>
            <dd>{s.python}</dd>
          </dl>
        </div>
        <div className="card">
          <h3>พื้นที่เก็บข้อมูล</h3>
          {s.disk.low && (
            <div className="note" style={{ marginBottom: 10 }}>
              <IAlert size={18} /> พื้นที่ดิสก์เหลือน้อย ({s.disk.free_gb} GB) — งานใหม่จะถูกปฏิเสธเมื่อเหลือต่ำกว่า {s.disk.min_free_gb} GB
            </div>
          )}
          <dl className="kv">
            <dt>โฟลเดอร์ข้อมูล</dt>
            <dd className="mono tiny">{s.disk.data_dir}</dd>
            <dt>พื้นที่ว่าง</dt>
            <dd>{s.disk.free_gb} GB</dd>
            {Object.entries(s.disk.sizes).map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <dt>{k}</dt>
                <dd>{fmtBytes(v as number)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <div className="card">
        <h3>โมเดล AI (เก็บในเครื่อง ใช้ offline ได้หลังดาวน์โหลด)</h3>
        <p className="small muted">ขนาดที่แสดงเป็นขนาดไฟล์จริงบนดิสก์ ถ้ายังไม่ได้ดาวน์โหลด ระบบจะดาวน์โหลดให้อัตโนมัติเมื่อใช้งานครั้งแรก</p>
        {models.error && <ErrorBox error={models.error} />}
        <table className="tbl">
          <thead>
            <tr>
              <th>โมเดล</th>
              <th>ใช้สำหรับ</th>
              <th>License</th>
              <th>สถานะ</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {models.data?.map((m) => {
              const j = jobs.find((x) => x.type === 'download_model' && (x.status === 'running' || x.status === 'queued') && m.job?.id === x.id) || m.job
              return (
                <tr key={m.id}>
                  <td>
                    {m.label}
                    {m.error && <div className="tiny" style={{ color: 'var(--danger)' }}>{m.error}</div>}
                  </td>
                  <td className="small">{m.kind === 'separation' ? 'แยกเสียง' : 'ถอดเนื้อร้อง'}</td>
                  <td className="small">{m.license}</td>
                  <td style={{ minWidth: 180 }}>
                    {j ? (
                      <>
                        <Progress value={j.progress} />
                        <div className="tiny muted">{j.message}</div>
                      </>
                    ) : m.installed ? (
                      <span className="badge ok">
                        <ICheck size={12} /> ติดตั้งแล้ว · {fmtBytes(m.size_bytes)}
                      </span>
                    ) : (
                      <span className="badge">ยังไม่ดาวน์โหลด{m.size_bytes ? ` (${fmtBytes(m.size_bytes)} บางส่วน)` : ''}</span>
                    )}
                  </td>
                  <td>
                    {!m.installed && !j && !m.error && (
                      <button
                        className="btn sm"
                        onClick={() => post(`/api/models/${encodeURIComponent(m.id)}/download`).then(() => models.reload()).catch((e) => toast(e.message, 'error'))}
                      >
                        <IDownload size={14} /> ดาวน์โหลด
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="grid2" style={{ alignItems: 'start' }}>
        <div className="card">
          <h3>เปิดใช้บนมือถือ / ทีวี (LAN mode)</h3>
          {s.lan.mode ? (
            <>
              <div className="badge ok" style={{ marginBottom: 10 }}>
                LAN mode เปิดอยู่
              </div>
              <div className="small">เปิดเบราว์เซอร์บนอุปกรณ์ใน Wi-Fi เดียวกันแล้วไปที่:</div>
              {s.lan.urls.map((u: string) => (
                <div key={u} className="mono" style={{ fontSize: '1.1rem', color: 'var(--amber-2)' }}>
                  {u}
                </div>
              ))}
              {s.lan.https_urls?.length > 0 && (
                <>
                  <div className="small" style={{ marginTop: 10 }}>
                    ฝึกร้องด้วยไมค์บนมือถือ (ต้องเป็น HTTPS):
                  </div>
                  {s.lan.https_urls.map((u: string) => (
                    <div key={u} className="mono" style={{ fontSize: '1.05rem', color: 'var(--amber-2)' }}>
                      {u}
                    </div>
                  ))}
                  <div className="small muted">
                    ครั้งแรกมือถือจะเตือนเรื่องใบรับรอง — ติดตั้ง{' '}
                    <a href="/ca.crt" style={{ textDecoration: 'underline' }}>
                      ใบรับรองของบ้าน (ca.crt)
                    </a>{' '}
                    ในมือถือครั้งเดียว (วิธีอยู่ในหน้า ฝึกร้อง บนมือถือ)
                  </div>
                </>
              )}
              <p className="small muted">
                ถ้าเข้าไม่ได้ ให้อนุญาตพอร์ต {s.lan.port}
                {s.lan.https_urls?.length ? ` และ ${s.lan.https_port}` : ''} ใน Windows Firewall สำหรับเครือข่ายแบบ Private (ดู README)
              </p>
            </>
          ) : (
            <>
              <p className="small">
                ตอนนี้เปิดเฉพาะเครื่องนี้ (127.0.0.1) ซึ่งปลอดภัยที่สุด หากต้องการให้มือถือ/ทีวีในบ้านเข้าได้ ให้ปิดโปรแกรมแล้วเริ่มใหม่ด้วย:
              </p>
              <pre className="mono small card flat">scripts\start.ps1 -Lan</pre>
              <p className="small muted">ระบบจะไม่เปิดให้เข้าจากอินเทอร์เน็ต — อย่าตั้ง port forwarding ที่เราเตอร์</p>
            </>
          )}
        </div>
        <div className="card col">
          <h3 style={{ margin: 0 }}>สำรอง / กู้คืนข้อมูล</h3>
          <p className="small muted" style={{ margin: 0 }}>
            สำรองฐานข้อมูล + ข้อมูลเพลง + เนื้อร้อง + ภาพปก (เล็ก) หรือแบบเต็มรวมไฟล์เสียง (ใหญ่) — ก่อนกู้คืน ระบบสำรองสถานะปัจจุบันให้อัตโนมัติ
          </p>
          <div className="row wrap">
            <button
              className="btn"
              disabled={bk}
              onClick={async () => {
                setBk(true)
                try {
                  const r = await post('/api/system/backup', { include_media: false })
                  toast(`สร้าง ${r.name} แล้ว`, 'ok')
                  backups.reload()
                } finally {
                  setBk(false)
                }
              }}
            >
              สำรองข้อมูล (ไม่รวมไฟล์เสียง)
            </button>
            <button
              className="btn"
              disabled={bk}
              onClick={async () => {
                setBk(true)
                try {
                  const r = await post('/api/system/backup', { include_media: true })
                  toast(`สร้าง ${r.name} แล้ว (${fmtBytes(r.bytes)})`, 'ok')
                  backups.reload()
                } catch (e: any) {
                  toast(e.message, 'error')
                } finally {
                  setBk(false)
                }
              }}
            >
              สำรองแบบเต็ม
            </button>
            {bk && <div className="spinner" />}
          </div>
          {backups.data?.slice(0, 6).map((b) => (
            <div key={b.name} className="row small">
              <span className="ellipsis" style={{ flex: 1 }}>
                {b.name}
              </span>
              <span className="muted">{fmtBytes(b.bytes)}</span>
              <a className="btn sm" href={`/api/system/backups/${b.name}`}>
                <IDownload size={14} />
              </a>
            </div>
          ))}
          <label className="btn">
            <IUpload size={16} /> กู้คืนจากไฟล์ .zip
            <input
              type="file"
              hidden
              accept=".zip"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (!f || !confirm(`กู้คืนจาก ${f.name}? ข้อมูลปัจจุบันจะถูกแทนที่ (มีการสำรองอัตโนมัติก่อน)`)) return
                const r = await fetch('/api/system/restore', { method: 'POST', body: f })
                const d = await r.json()
                if (r.ok) {
                  setRestoreRes(d)
                  toast('กู้คืนเรียบร้อย', 'ok')
                } else toast(d.message, 'error')
              }}
            />
          </label>
          {restoreRes && (
            <div className="note info">
              กู้คืน {restoreRes.manifest.songs} เพลง · ไฟล์ {restoreRes.files} ไฟล์ · สำรองก่อนกู้คืนไว้ที่ {restoreRes.safety_backup}
              {restoreRes.songs_missing_media.length > 0 && ` · ${restoreRes.songs_missing_media.length} เพลงไม่มีไฟล์เสียงในเครื่อง (ใช้ไฟล์สำรองแบบเต็ม)`}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
