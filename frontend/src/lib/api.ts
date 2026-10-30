export class ApiError extends Error {
  status: number
  data: any
  constructor(status: number, message: string, data?: any) {
    super(message)
    this.status = status
    this.data = data
  }
}

async function handle<T>(r: Response): Promise<T> {
  const ct = r.headers.get('content-type') || ''
  const body = ct.includes('json') ? await r.json().catch(() => null) : await r.text()
  if (!r.ok) {
    const msg =
      (body && typeof body === 'object' && (body.message || body.detail)) ||
      (typeof body === 'string' && body) ||
      `HTTP ${r.status}`
    throw new ApiError(r.status, typeof msg === 'string' ? msg : JSON.stringify(msg), body)
  }
  return body as T
}

export async function api<T = any>(path: string, opts: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = opts
  const init: RequestInit = { credentials: 'same-origin', ...rest }
  if (json !== undefined) {
    init.body = JSON.stringify(json)
    init.headers = { 'Content-Type': 'application/json', ...(rest.headers || {}) }
  }
  let r: Response
  try {
    r = await fetch(path, init)
  } catch {
    throw new ApiError(0, 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ตรวจสอบว่าโปรแกรม Young Sing ยังเปิดอยู่')
  }
  return handle<T>(r)
}

export const get = <T = any>(p: string) => api<T>(p)
export const post = <T = any>(p: string, json?: unknown) => api<T>(p, { method: 'POST', json: json ?? {} })
export const put = <T = any>(p: string, json?: unknown) => api<T>(p, { method: 'PUT', json: json ?? {} })
export const patch = <T = any>(p: string, json?: unknown) => api<T>(p, { method: 'PATCH', json: json ?? {} })
export const del = <T = any>(p: string) => api<T>(p, { method: 'DELETE' })

/** Upload with real progress (XHR exposes upload progress, fetch does not). */
export function uploadRaw(
  url: string,
  file: Blob,
  onProgress: (frac: number) => void,
): { promise: Promise<any>; abort: () => void } {
  const xhr = new XMLHttpRequest()
  const promise = new Promise<any>((resolve, reject) => {
    xhr.open('POST', url)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => {
      let data: any = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        data = xhr.responseText
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data)
      else reject(new ApiError(xhr.status, (data && data.message) || `HTTP ${xhr.status}`, data))
    }
    xhr.onerror = () => reject(new ApiError(0, 'อัปโหลดไม่สำเร็จ (การเชื่อมต่อขาด)'))
    xhr.onabort = () => reject(new ApiError(-1, 'ยกเลิกแล้ว'))
    xhr.send(file)
  })
  return { promise, abort: () => xhr.abort() }
}

export interface Song {
  id: string
  title: string
  artist: string
  language: string
  genre: string
  tags: string[]
  duration: number
  status: string
  lyrics_status: string
  playback_rev: number
  trim_start: number
  trim_end: number | null
  has_cover: boolean
  cover_url: string | null
  favorite?: boolean
  reason?: string
  times?: number
  resume_at?: number
  has_video?: number
  keep_video?: number
  source_type?: string
  source_name?: string
  source_url?: string
  published_at?: string | null
  created_at?: string
  [k: string]: any
}

export interface Job {
  id: number
  song_id: string | null
  type: string
  label: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled'
  progress: number | null
  message: string
  error: string | null
  params?: any
  result?: any
  updated_at?: string
}

export interface LyricWord {
  s: number
  e: number
  t: string
  p?: number // aligner's mean character probability (model output)
}
export interface LyricLine {
  id: string
  start: number
  end: number
  text: string
  words: LyricWord[] | null
  words_src?: 'ai' | 'aligned' | 'manual'
  flags?: string[]
  needs_timing?: boolean
  diag?: Record<string, number>
}
export interface Lyrics {
  version?: number
  timeline?: string
  language?: string
  source?: string
  ai_generated?: boolean
  word_timing?: string
  word_timing_reliable?: boolean
  status?: string
  lines: LyricLine[]
  [k: string]: any
}

export function fmtTime(t: number | null | undefined, ms = false): string {
  if (t == null || !isFinite(t)) return '--:--'
  const neg = t < 0
  t = Math.abs(t)
  const m = Math.floor(t / 60)
  const s = t - m * 60
  const ss = ms ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0')
  return `${neg ? '-' : ''}${m}:${ss}`
}

export function parseTime(s: string): number | null {
  s = s.trim()
  if (!s) return null
  const m = s.match(/^(-)?(?:(\d+):)?(\d+(?:\.\d+)?)$/)
  if (!m) return null
  const v = (m[2] ? parseInt(m[2]) * 60 : 0) + parseFloat(m[3])
  return m[1] ? -v : v
}

export function fmtBytes(b: number): string {
  if (!b) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)))
  return `${(b / Math.pow(1024, i)).toFixed(i >= 2 ? 1 : 0)} ${u[i]}`
}

export function rid(): string {
  const a = new Uint8Array(12)
  crypto.getRandomValues(a)
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('')
}
