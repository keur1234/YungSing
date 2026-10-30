import { useEffect, useRef, useState } from 'react'
import { get } from './api'

export interface QueueItem {
  id: number
  song_id: string
  singer: string
  added_by: string
  state: string
  position: number
  song: { id: string; title: string; artist: string; duration: number; has_cover: boolean; lyrics_status: string } | null
}
export interface RoomState {
  type: 'state'
  room: { id: string; name: string; active: boolean }
  version: number
  queue: QueueItem[]
  recent: any[]
  devices?: number
  can_manage?: boolean
}
export interface PlayerStatus {
  item_id?: number
  song_id?: string
  position?: number
  duration?: number
  paused?: boolean
  key?: number
  tempo?: number
  guide?: boolean
}

/**
 * Room connection: WebSocket for pushes, plus a REST snapshot on every (re)connect so a phone
 * that slept or lost Wi-Fi always shows the latest queue. Snapshots with an older version than
 * what we already have are ignored.
 */
export function useRoom(roomId: string | null, onCommand?: (cmd: string, value: number | null) => void) {
  const [state, setState] = useState<RoomState | null>(null)
  const [player, setPlayer] = useState<PlayerStatus | null>(null)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const cmdRef = useRef(onCommand)
  useEffect(() => {
    cmdRef.current = onCommand
  })
  const verRef = useRef(-1)

  useEffect(() => {
    if (!roomId) return
    let closed = false
    let retry: number | null = null
    let backoff = 1000
    const apply = (s: RoomState) => {
      if (s.version >= verRef.current) {
        verRef.current = s.version
        setState(s)
      }
    }
    const snapshot = () =>
      get<RoomState>(`/api/party/rooms/${roomId}/state`)
        .then((s) => {
          apply(s)
          setError(null)
        })
        .catch((e) => setError(e.message))
    const open = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      const ws = new WebSocket(`${proto}://${location.host}/ws/party/${roomId}`)
      wsRef.current = ws
      ws.onopen = () => {
        setConnected(true)
        backoff = 1000
        snapshot()
      }
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data)
        if (m.type === 'state') apply(m)
        else if (m.type === 'player') setPlayer(m)
        else if (m.type === 'command') cmdRef.current?.(m.cmd, m.value)
        else if (m.type === 'closed') setError('ห้องนี้ปิดแล้ว')
      }
      ws.onclose = (ev) => {
        setConnected(false)
        if (closed) return
        if (ev.code === 4403) {
          setError('ไม่มีสิทธิ์เข้าห้องนี้ (PIN หมดอายุหรือห้องปิดแล้ว)')
          return
        }
        retry = window.setTimeout(open, backoff)
        backoff = Math.min(10000, backoff * 1.6)
      }
    }
    snapshot()
    open()
    const onVis = () => document.visibilityState === 'visible' && snapshot()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      closed = true
      if (retry) window.clearTimeout(retry)
      wsRef.current?.close()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [roomId])

  const send = (msg: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(msg))
  }
  const refresh = () =>
    roomId &&
    get<RoomState>(`/api/party/rooms/${roomId}/state`).then((s) => {
      verRef.current = s.version
      setState(s)
    })
  return { state, player, connected, error, send, refresh }
}
