# แผน: Windows installer + แอป Android (พักไว้ — รอสั่ง build)

สถานะ: **ยังไม่เริ่ม build** (29 ต.ค. 2026) — ผู้ใช้ให้รอจนเน็ตพร้อม
การตัดสินใจที่ได้แล้ว:
- มือถือ: **สตรีมในบ้าน + ดาวน์โหลดเก็บไว้ร้องนอกบ้าน** (ซิงก์อัปเดตอัตโนมัติเมื่อกลับเข้า Wi-Fi บ้าน)
- อนุญาตให้ติดตั้งเครื่องมือ build บนเครื่องนี้: JDK 21, Android SDK (~3 GB), Inno Setup

## 1. Windows installer (`YoungSing-Setup.exe`)
- เครื่องมือ: Inno Setup 6 (`winget install JRSoftware.InnoSetup`)
- รูปแบบ: ตัวติดตั้งเล็ก (bootstrapper) รวมโค้ด + frontend ที่ build แล้ว + ฟอนต์/โลโก้
  แล้วตอนติดตั้งค่อยโหลด Python 3.11 embeddable/venv, FFmpeg (gyan full), PyTorch (CUDA ถ้ามี `nvidia-smi` ไม่งั้น CPU), โมเดล
  (รวมทุกอย่างในไฟล์เดียวจะเกิน 9 GB จึงไม่ทำ)
- สิ่งที่ต้องทำ:
  - `installer/youngsing.iss` + หน้าเลือก GPU/CPU, โฟลเดอร์ข้อมูล, เปิด LAN ไหม
  - ตัวเปิดโปรแกรม: tray app เล็ก ๆ (Python + pystray หรือ PowerShell) เปิด/ปิด API+worker, เปิดเบราว์เซอร์, แสดง PIN/QR
  - Shortcut Start Menu/Desktop, ตัวถอนการติดตั้ง (ถามว่าจะเก็บ `data\` ไว้ไหม)
  - Firewall rule แบบ Private เฉพาะเมื่อเลือก LAN
- ทดสอบ: ติดตั้งลงโฟลเดอร์ใหม่บนเครื่องนี้, เปิดจาก shortcut, ถอนการติดตั้ง

## 2. แอป Android (โหมดผู้ใช้เท่านั้น)
- เครื่องมือ: Capacitor (ห่อ React/Vite เดิม), JDK 21 (`winget install Microsoft.OpenJDK.21`), Android SDK cmdline-tools + platform 35 + build-tools
- build flavor `mobile`: ตัด Creator Studio / ตั้งค่าผู้ดูแลออก เหลือ หน้าแรก ค้นหา คลัง ร้อง ปาร์ตี้/รีโมต ฝึกร้อง
- ไมค์: WebView ของ Capacitor เป็น secure context (`https://localhost`) → ใช้ getUserMedia ได้ + ขอสิทธิ์ `RECORD_AUDIO`
  (เว็บบนมือถือผ่าน http LAN ใช้ไมค์ไม่ได้ — แอปแก้ปัญหานี้)
- ต้องอนุญาต cleartext HTTP ไปยัง IP ในวง LAN (network security config) และให้ server ตอบ CORS เฉพาะ origin ของแอป

### การเชื่อมต่อกับคอมเครื่องหลัก
- จับคู่ครั้งแรก: สแกน QR จากหน้า ตั้งค่า บนคอม (มี URL + token ของอุปกรณ์) หรือค้นหาอัตโนมัติด้วย mDNS/UDP broadcast
- token ของอุปกรณ์ = สิทธิ์ household guest (ค้นหา/ร้อง/คิว/ดาวน์โหลดเพลงที่เผยแพร่) — เพิกถอนได้จากคอม

### เพลงที่ถอดแล้วไปถึงมือถือยังไง
1. **สตรีม (อยู่บ้าน):** แอปดึงคลังจากคอมโดยตรง กดเผยแพร่บนคอม → เพลงขึ้นในแอปทันที
2. **ดาวน์โหลด/ซิงก์ (นอกบ้าน):**
   - API ใหม่ `GET /api/sync/manifest` → รายการเพลงที่เผยแพร่ + `playback_rev`, `lyrics.updated_at`, hash ของภาพปก/ทำนอง
   - แพ็กเกจต่อเพลง: instrumental + vocals แบบ AAC (~4–6 MB/เพลง, render ครั้งเดียวต่อ rev แล้ว cache), lyrics JSON (playback timeline), cover, pitch.json
   - แอปเก็บใน storage ของแอป (Filesystem plugin) + ดัชนีใน SQLite/IndexedDB
   - ซิงก์เมื่อเห็นคอมใน Wi-Fi: เทียบ manifest → โหลดเฉพาะเพลง/ส่วนที่ rev เปลี่ยน, ลบเพลงที่เลิกเผยแพร่, ดาวน์โหลดต่อได้ถ้าหลุด
   - ร้องนอกบ้าน: ใช้ไฟล์ในเครื่อง (ไม่มีปาร์ตี้/คิวรวม), คะแนนฝึกร้องเก็บไว้ก่อนแล้วส่งขึ้นคอมตอนซิงก์
- ทดสอบ: build APK debug, ติดตั้งบนมือถือจริง (ต้องมีมือถือ/อีมูเลเตอร์), ทดสอบสตรีม, ดาวน์โหลด, ปิด Wi-Fi แล้วร้อง, แก้เนื้อร้องบนคอมแล้วซิงก์ใหม่

## ข้อจำกัดที่รู้ล่วงหน้า
- iOS ไม่อยู่ในแผนนี้ (ต้องใช้ Mac + Apple Developer)
- APK ที่ build เองเป็นแบบ sideload (ต้องอนุญาต “ติดตั้งจากแหล่งที่ไม่รู้จัก”) ไม่ได้ขึ้น Play Store
