import { useCallback, useEffect, useRef, useState } from 'react'
import { get, type Job } from './api'

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const run = useCallback(() => {
    const n = ++seq.current
    setLoading(true)
    setError(null)
    fn()
      .then((d) => n === seq.current && setData(d))
      .catch((e) => n === seq.current && setError(e))
      .finally(() => n === seq.current && setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => {
    run()
  }, [run])
  return { data, error, loading, reload: run, setData }
}

export interface Me {
  role: 'admin' | 'guest' | 'anon'
  name: string
  room_id: string | null
  local: boolean
  tag: string
  lan_mode: boolean
  version: string
}

let meCache: Me | null = null
const meSubs = new Set<(m: Me) => void>()
export async function refreshMe(): Promise<Me> {
  meCache = await get<Me>('/api/me')
  meSubs.forEach((f) => f(meCache!))
  return meCache
}
export function useMe(): Me | null {
  const [me, setMe] = useState<Me | null>(meCache)
  useEffect(() => {
    meSubs.add(setMe)
    if (!meCache) refreshMe().catch(() => {})
    return () => {
      meSubs.delete(setMe)
    }
  }, [])
  return me
}

/** Live job list over Server-Sent Events (admin only). */
export function useJobStream(enabled = true): Job[] {
  const [jobs, setJobs] = useState<Job[]>([])
  useEffect(() => {
    if (!enabled) return
    let es: EventSource | null = null
    let retry: number | null = null
    const open = () => {
      es = new EventSource('/api/jobs-stream')
      es.onmessage = (ev) => {
        try {
          setJobs(JSON.parse(ev.data))
        } catch {
          /* ignore */
        }
      }
      es.onerror = () => {
        es?.close()
        retry = window.setTimeout(open, 3000)
      }
    }
    open()
    return () => {
      es?.close()
      if (retry) window.clearTimeout(retry)
    }
  }, [enabled])
  return jobs
}

export function useLocalStorage<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key)
      return s == null ? initial : (JSON.parse(s) as T)
    } catch {
      return initial
    }
  })
  const set = useCallback(
    (nv: T) => {
      setV(nv)
      try {
        localStorage.setItem(key, JSON.stringify(nv))
      } catch {
        /* storage unavailable */
      }
    },
    [key],
  )
  return [v, set]
}

/** True when keyboard shortcuts must be ignored (user is typing). */
export function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}
