import { useEffect, useState } from 'react'
import { get } from '../lib/api'
import { IAlert, IMic } from './Icons'

interface Lan {
  lan_mode: boolean
  urls: string[]
  https_urls: string[]
  https_port: number
  ca_url: string | null
  ca_fingerprint: string | null
}

/** Shown when the page is not a secure context (phone over http://LAN): offers the HTTPS address
 * of the same page + how to trust the home certificate once. */
export default function MicHttpsHelp({ compact }: { compact?: boolean }) {
  const [lan, setLan] = useState<Lan | null>(null)
  const [open, setOpen] = useState(!compact)
  useEffect(() => {
    get<Lan>('/api/system/lan').then(setLan).catch(() => {})
  }, [])
  if (window.isSecureContext) return null
  const httpsHere = lan?.https_urls.length ? `https://${location.hostname}:${lan.https_port}${location.pathname}${location.search}` : null
  const caHref = lan?.ca_url ? `${location.origin}${lan.ca_url}` : null
  return (
    <div className="note" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <IAlert size={18} />
        <div style={{ flex: 1 }}>
          เบราว์เซอร์มือถือให้ใช้ไมโครโฟนเฉพาะหน้าเว็บที่เป็น <b>HTTPS</b> — หน้านี้เปิดผ่าน http จึงยังใช้ไมค์ไม่ได้
        </div>
      </div>
      {httpsHere ? (
        <>
          <a className="btn primary" href={httpsHere}>
            <IMic size={16} /> เปิดหน้านี้แบบ HTTPS เพื่อใช้ไมค์
          </a>
          {compact && (
            <button className="btn sm ghost" onClick={() => setOpen(!open)}>
              {open ? 'ซ่อนวิธีติดตั้งใบรับรอง' : 'ขึ้นหน้าเตือนความปลอดภัย? ดูวิธีติดตั้งใบรับรองของบ้าน'}
            </button>
          )}
          {open && (
            <div className="small" style={{ color: 'var(--text)' }}>
              <div style={{ marginBottom: 6 }}>
                ครั้งแรกเบราว์เซอร์จะเตือนว่า “การเชื่อมต่อไม่เป็นส่วนตัว” เพราะใบรับรองออกโดยคอมเครื่องหลักในบ้าน ไม่ใช่บริษัทบนอินเทอร์เน็ต
                ติดตั้ง <b>ใบรับรองของบ้าน</b> ในมือถือครั้งเดียวแล้วจะไม่เตือนอีก:
              </div>
              {caHref && (
                <a className="btn sm" href={caHref} download="YoungSing-Home-CA.crt" style={{ marginBottom: 8 }}>
                  ดาวน์โหลดใบรับรองของบ้าน (YoungSing-Home-CA.crt)
                </a>
              )}
              <div>
                <b>Android:</b> ดาวน์โหลดไฟล์ → การตั้งค่า → ความปลอดภัย/ความเป็นส่วนตัว → การเข้ารหัสและข้อมูลเข้าสู่ระบบ →
                ติดตั้งใบรับรอง → <b>ใบรับรอง CA</b> → เลือกไฟล์ (ชื่อเมนูต่างกันเล็กน้อยตามยี่ห้อ ค้นหาคำว่า “ใบรับรอง CA” ในการตั้งค่าได้)
              </div>
              <div style={{ marginTop: 4 }}>
                <b>iPhone/iPad:</b> เปิดลิงก์ด้วย Safari → อนุญาต → การตั้งค่า → “ดาวน์โหลดโปรไฟล์แล้ว” → ติดตั้ง → แล้วไปที่
                ทั่วไป → เกี่ยวกับ → การตั้งค่าความเชื่อถือใบรับรอง → เปิด “Young Sing Home CA”
              </div>
              {lan?.ca_fingerprint && <div className="tiny faint" style={{ marginTop: 6 }}>ลายนิ้วมือใบรับรอง (SHA-256): {lan.ca_fingerprint}</div>}
              <div className="tiny faint" style={{ marginTop: 4 }}>
                ใบรับรองนี้ใช้ได้เฉพาะคอมเครื่องนี้ในบ้าน กุญแจลับอยู่บนคอมเท่านั้น ลบออกจากมือถือได้ทุกเมื่อในเมนูเดียวกัน
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="small">
          {lan && !lan.lan_mode
            ? 'เซิร์ฟเวอร์ยังไม่ได้เปิด LAN mode'
            : 'เซิร์ฟเวอร์ยังไม่ได้เปิด HTTPS — ปิดโปรแกรมแล้วเริ่มใหม่ด้วย scripts\\start.ps1 -Lan (เวอร์ชันนี้เปิด HTTPS ให้อัตโนมัติ)'}
        </div>
      )}
    </div>
  )
}
