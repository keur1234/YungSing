import { Link } from 'react-router-dom'
import { IStudio, IUpload } from '../components/Icons'
import { Cover, Empty, ErrorBox, Loading, LyricsBadge, Progress } from '../components/ui'
import { fmtBytes, fmtTime, get } from '../lib/api'
import { useAsync, useJobStream, useMe } from '../lib/hooks'
import AdminGate from './AdminGate'

export const STATUS_TEXT: Record<string, [string, string]> = {
  imported: ['นำเข้าแล้ว', ''],
  processing: ['กำลังประมวลผล', 'amber'],
  ready: ['พร้อมตรวจ/เผยแพร่', 'info'],
  published: ['เผยแพร่แล้ว', 'ok'],
  failed: ['มีขั้นตอนล้มเหลว', 'danger'],
}

export default function Studio() {
  const me = useMe()
  if (me && me.role !== 'admin') return <AdminGate />
  return <StudioList />
}

function StudioList() {
  const jobs = useJobStream(true)
  const sig = jobs.map((j) => `${j.id}:${j.status}`).join(',')
  const { data, error, loading, reload } = useAsync(() => get<any[]>('/api/studio/songs'), [sig])
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small">สำหรับผู้สร้าง/ผู้ดูแล</div>
          <h1>Creator Studio</h1>
          <div className="sub">นำเข้าเพลง → แยกเสียง → ถอดเนื้อร้อง → ตรวจแก้ → เผยแพร่เข้าคลังของบ้าน</div>
        </div>
        <div className="spacer" />
        <Link to="/studio/import" className="btn primary lg">
          <IUpload size={18} /> นำเข้าเพลง
        </Link>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <Empty
          icon={<IStudio size={28} />}
          title="ยังไม่มีโปรเจกต์เพลง"
          body="ลากไฟล์ MP3/MP4/WAV/M4A/FLAC มาวางในหน้านำเข้า ระบบจะแยกเสียงร้องและถอดเนื้อร้องให้อัตโนมัติ"
          action={<Link to="/studio/import" className="btn primary">นำเข้าเพลงแรก</Link>}
        />
      )}
      {data && data.length > 0 && (
        <div className="list">
          {data.map((s) => {
            const st = STATUS_TEXT[s.status] || [s.status, '']
            const job = s.active_jobs?.find((j: any) => j.status === 'running') || s.active_jobs?.[0]
            return (
              <Link key={s.id} to={`/studio/song/${s.id}`} className="list-row" style={{ gridTemplateColumns: '52px 1fr minmax(120px, 260px) auto' }}>
                <div className="thumb">
                  <Cover song={s} />
                </div>
                <div className="meta">
                  <div className="ellipsis" style={{ fontWeight: 500 }}>
                    {s.title}
                  </div>
                  <div className="small muted ellipsis">
                    {s.artist || '—'} · {fmtTime(s.duration)} · {fmtBytes(s.original_size)} · {s.original_filename}
                  </div>
                </div>
                <div className="col" style={{ gap: 4 }}>
                  {job ? (
                    <>
                      <div className="tiny muted ellipsis">
                        {job.label} — {job.status === 'queued' ? 'รอคิว' : job.message}
                      </div>
                      <Progress value={job.status === 'queued' ? 0 : job.progress} />
                    </>
                  ) : s.last_error && s.status === 'failed' ? (
                    <div className="tiny" style={{ color: 'var(--danger)' }} title={s.last_error.error}>
                      {s.last_error.error?.slice(0, 80)}
                    </div>
                  ) : (
                    <LyricsBadge status={s.lyrics_status} />
                  )}
                </div>
                <span className={`badge ${st[1]}`}>{st[0]}</span>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
