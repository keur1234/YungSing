import { useState } from 'react'
import { Link } from 'react-router-dom'
import { post } from '../lib/api'
import { useJobStream } from '../lib/hooks'
import { IDown, IUp, IX } from './Icons'
import { Progress } from './ui'

/** Floating panel with live background jobs (Server-Sent Events). */
export default function JobsDock() {
  const jobs = useJobStream(true)
  const [open, setOpen] = useState(true)
  const active = jobs.filter((j) => j.status === 'queued' || j.status === 'running')
  const recentFail = jobs.filter((j) => j.status === 'failed').slice(0, 3)
  if (!active.length && !recentFail.length) return null
  return (
    <div className="jobs-dock">
      <div className="head" onClick={() => setOpen(!open)}>
        {active.length > 0 && <div className="spinner" />}
        <div style={{ flex: 1, fontWeight: 600 }}>
          งานเบื้องหลัง {active.length > 0 ? `(${active.length})` : ''}
        </div>
        {open ? <IDown size={18} /> : <IUp size={18} />}
      </div>
      {open && (
        <div className="body">
          {[...active, ...recentFail].map((j) => (
            <div key={j.id} className="col" style={{ gap: 4 }}>
              <div className="row small">
                <span className="ellipsis" style={{ flex: 1 }}>
                  {j.song_id ? <Link to={`/studio/song/${j.song_id}`}>{j.label}</Link> : j.label}
                </span>
                {j.status === 'failed' ? (
                  <span className="badge danger">ล้มเหลว</span>
                ) : j.status === 'queued' ? (
                  <span className="badge">รอคิว</span>
                ) : (
                  <span className="mono tiny">{j.progress != null ? `${Math.round(j.progress * 100)}%` : ''}</span>
                )}
                {(j.status === 'running' || j.status === 'queued') && (
                  <button className="btn icon sm ghost" title="ยกเลิก" onClick={() => post(`/api/jobs/${j.id}/cancel`)}>
                    <IX size={14} />
                  </button>
                )}
              </div>
              {j.status !== 'failed' && <Progress value={j.status === 'queued' ? 0 : j.progress} />}
              <div className="tiny muted ellipsis" title={j.error || j.message}>
                {j.status === 'failed' ? j.error : j.message}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
