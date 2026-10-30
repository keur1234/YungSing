import { useNavigate } from 'react-router-dom'
import { IAlert, IMic } from '../components/Icons'
import MicHttpsHelp from '../components/MicHttpsHelp'
import { Cover, Empty, ErrorBox, Loading } from '../components/ui'
import { fmtTime, get } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { micSupport } from '../lib/pitchDetect'

export default function PracticeList() {
  const nav = useNavigate()
  const { data, error, loading, reload } = useAsync(() => get<any[]>('/api/practice/songs'), [])
  const sup = micSupport()
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>ฝึกร้อง</h1>
          <div className="sub">
            ร้องตามแถบโน้ตที่ถอดจากเสียงนักร้องต้นฉบับ ระบบฟังเสียงคุณจากไมโครโฟนแล้วบอกทันทีว่าร้องตรง สูง หรือต่ำ
          </div>
        </div>
      </div>
      {!window.isSecureContext ? (
        <div style={{ marginBottom: 16 }}>
          <MicHttpsHelp />
        </div>
      ) : (
        !sup.ok && (
          <div className="note" style={{ marginBottom: 16 }}>
            <IAlert size={18} />
            <div>{sup.reason} (ยังดูทำนองและฟังเพลงได้ แต่ไม่มีการจับเสียง)</div>
          </div>
        )
      )}
      <ErrorBox error={error} onRetry={reload} />
      {loading && <Loading />}
      {data && data.length === 0 && <Empty title="ยังไม่มีเพลงที่เผยแพร่" body="เผยแพร่เพลงจาก Creator Studio ก่อน แล้วกลับมาฝึกร้องได้ที่นี่" icon={<IMic size={28} />} />}
      {data && data.length > 0 && (
        <div className="list">
          {data.map((s) => (
            <div key={s.id} className="list-row" style={{ cursor: 'pointer' }} onClick={() => nav(`/practice/${s.id}`)}>
              <div className="thumb">
                <Cover song={s} />
              </div>
              <div className="meta">
                <div className="ellipsis" style={{ fontWeight: 500 }}>
                  {s.title}
                </div>
                <div className="small muted ellipsis">
                  {s.artist || '—'} · {fmtTime(s.duration)}
                  {s.practice ? ` · ฝึกแล้ว ${s.practice.runs} ครั้ง` : ''}
                </div>
              </div>
              <div className="actions">
                {s.practice?.best != null && <span className="badge ok">ดีที่สุด {s.practice.best}</span>}
                {!s.pitch_ready && <span className="badge">ถอดทำนองเมื่อเปิดครั้งแรก</span>}
                <button className="btn primary sm" onClick={(e) => { e.stopPropagation(); nav(`/practice/${s.id}`) }}>
                  <IMic size={14} /> ฝึก
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
