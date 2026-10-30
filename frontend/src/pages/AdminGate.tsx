import { useState } from 'react'
import { ErrorBox } from '../components/ui'
import { post } from '../lib/api'
import { refreshMe } from '../lib/hooks'

/** Shown to non-admin devices on Creator pages. */
export default function AdminGate() {
  const [pin, setPin] = useState('')
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="card" style={{ maxWidth: 440, margin: '40px auto' }}>
      <h2 style={{ marginBottom: 8 }}>ส่วนของผู้ดูแล (Creator)</h2>
      <p className="muted small">
        การจัดการไฟล์ ประมวลผล แก้ไข และลบเพลง ต้องใช้ PIN ผู้ดูแล — PIN แสดงในหน้าต่างที่รันโปรแกรมบนคอมพิวเตอร์หลัก
        (หรือในไฟล์ data\secrets.json)
      </p>
      <form
        className="col"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await post('/api/auth/admin', { pin })
            await refreshMe()
          } catch (e: any) {
            setErr(e.message)
          }
        }}
      >
        <input className="input" type="password" inputMode="numeric" autoComplete="off" placeholder="PIN ผู้ดูแล" value={pin} onChange={(e) => setPin(e.target.value)} />
        {err && <ErrorBox error={err} />}
        <button className="btn primary" disabled={!pin}>
          เข้าสู่ระบบ
        </button>
      </form>
    </div>
  )
}
