/**
 * Offline mode for the Android app (`vite build --mode mobile`).
 *
 * The app ships the published library as static files (scripts/export_mobile_bundle.py →
 * /offline/catalog.json + /offline/<song>/*). This module answers the household `/api/*`
 * calls the user pages make from that bundle, so the same pages run with no computer.
 * Favorites, playlists, history and practice scores live in localStorage on the phone.
 */
import type { Song } from './api'

export const OFFLINE = import.meta.env.MODE === 'mobile'

interface Catalog {
  version: string
  exported_at: string
  home: Record<string, any>
  songs: Song[]
  facets: { languages: string[]; genres: string[] }
  artists: { artist: string; songs: number; sample_id: string }[]
  practice_songs: Song[]
  details: Record<string, any>
  lyrics: Record<string, any>
}

interface Store {
  favorites: { song_id: string; at: string }[]
  playlists: { id: string; name: string; created_at: string; updated_at: string; items: string[] }[]
  history: { id: number; song_id: string; singer: string; started_at: string; position: number; completed: number }[]
  practice: Record<string, any>[]
  seq: number
}

const KEY = 'ys.offline.store'
let cat: Catalog
let store: Store

function load(): Store {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (s && s.seq != null) return s
  } catch {
    /* fresh store */
  }
  return { favorites: [], playlists: [], history: [], practice: [], seq: 0 }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(store))
  } catch {
    /* storage full — keep in memory */
  }
}
const now = () => new Date().toISOString()
const nextId = () => ++store.seq
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join('')

/** Same as lyrics.norm on the server: NFC + casefold, keep letters/digits/combining marks. */
export function norm(s: string): string {
  return Array.from((s || '').normalize('NFC').toLowerCase())
    .filter((ch) => /[\p{L}\p{N}\p{M}]/u.test(ch))
    .join('')
}

/** Bundle paths for media used directly in <audio>/<img> (fetch() is intercepted below). */
export function mediaUrl(path: string): string {
  if (!OFFLINE) return path
  const m = path.match(/^\/api\/songs\/([\w-]+)\/(preview\.mp3|playback\/\d+\/(instrumental|vocals)\.flac)/)
  if (!m) return path
  return m[3] ? `/offline/${m[1]}/${m[3]}.opus` : `/offline/${m[1]}/preview.mp3`
}

const favSet = () => new Set(store.favorites.map((f) => f.song_id))
const byId = (id: string) => cat.songs.find((s) => s.id === id)
const withFav = (s: Song) => ({ ...s, favorite: favSet().has(s.id) })

class HttpErr extends Error {
  status: number
  constructor(status: number, msg: string) {
    super(msg)
    this.status = status
  }
}
function need(id: string): Song {
  const s = byId(id)
  if (!s) throw new HttpErr(404, 'ไม่พบเพลง')
  return s
}

function songs(q: URLSearchParams) {
  let rows = cat.songs.slice()
  const lang = q.get('language'),
    genre = q.get('genre'),
    artist = q.get('artist')
  if (lang) rows = rows.filter((s) => s.language === lang)
  if (genre) rows = rows.filter((s) => (s.genre || '').toLowerCase() === genre.toLowerCase())
  if (artist) rows = rows.filter((s) => norm(s.artist) === norm(artist))
  if (q.get('ready') === 'true') rows = rows.filter((s) => ['reviewed', 'published'].includes(s.lyrics_status))
  const text = (q.get('q') || '').trim()
  if (text) {
    const full = norm(text)
    const toks = text.split(/\s+/).map(norm).filter(Boolean)
    const scored: [number, Song][] = []
    for (const s of rows) {
      const t = norm(s.title),
        a = norm(s.artist)
      const hay = `${t}|${a}|${(s.tags || []).map(norm).join('')}${norm(s.genre)}`
      if ((full && hay.includes(full)) || (toks.length && toks.every((x) => hay.includes(x))))
        scored.push([t.startsWith(full) ? 3 : t.includes(full) ? 2 : a.includes(full) ? 1 : 0, s])
    }
    scored.sort((x, y) => y[0] - x[0] || norm(x[1].title).localeCompare(norm(y[1].title)))
    rows = scored.map((x) => x[1])
  } else if (q.get('sort') === 'recent') rows.sort((a, b) => (b.published_at || '').localeCompare(a.published_at || ''))
  else if (q.get('sort') === 'artist')
    rows.sort((a, b) => norm(a.artist).localeCompare(norm(b.artist)) || norm(a.title).localeCompare(norm(b.title)))
  else rows.sort((a, b) => norm(a.title).localeCompare(norm(b.title)))
  const limit = Number(q.get('limit') || 200)
  return { songs: rows.slice(0, limit).map(withFav), total: rows.length, facets: cat.facets }
}

function playStats(id: string) {
  const h = store.history.filter((x) => x.song_id === id)
  return { times: h.length, last: h.length ? h[h.length - 1].started_at : null }
}

function home() {
  const counts = new Map<string, number>()
  store.history.forEach((h) => counts.set(h.song_id, (counts.get(h.song_id) || 0) + 1))
  const most = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .flatMap(([id, times]) => (byId(id) ? [{ ...withFav(byId(id)!), times }] : []))
  const cont: any[] = []
  const seen = new Set<string>()
  for (const h of store.history.slice().reverse()) {
    if (seen.has(h.song_id)) continue
    seen.add(h.song_id)
    const s = byId(h.song_id)
    if (s && !h.completed && h.position > 15 && h.position < (s.duration || 0) - 20)
      cont.push({ ...withFav(s), resume_at: h.position, last_played: h.started_at })
  }
  const rnd = cat.songs
    .map((s) => [Math.random(), s] as const)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 8)
    .map((x) => withFav(x[1]))
  return {
    ...cat.home,
    recent: (cat.home.recent || []).map(withFav),
    recommended: (cat.home.recommended || []).map(withFav),
    most_sung: most,
    continue: cont.slice(0, 8),
    favorites: favorites().slice(0, 12),
    playlists: playlists(),
    random: rnd,
    library_size: cat.songs.length,
  }
}

function favorites() {
  return store.favorites
    .slice()
    .reverse()
    .flatMap((f) => (byId(f.song_id) ? [{ ...byId(f.song_id)!, favorite: true }] : []))
}
function playlists() {
  return store.playlists
    .slice()
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map(({ items, ...p }) => ({ ...p, count: items.length }))
}
function playlist(pid: string) {
  const p = store.playlists.find((x) => x.id === pid)
  if (!p) throw new HttpErr(404, 'ไม่พบเพลย์ลิสต์')
  const { items, ...rest } = p
  return { ...rest, songs: items.flatMap((id) => (byId(id) ? [withFav(byId(id)!)] : [])) }
}

function practiceSessions(songId: string) {
  const rows = store.practice.filter((r) => r.song_id === songId)
  const best = rows.length ? Math.max(...rows.map((r) => r.score)) : null
  return { recent: rows.slice().reverse().slice(0, 20), best }
}

async function route(method: string, url: URL, body: any): Promise<any> {
  const p = url.pathname
  const q = url.searchParams
  let m: RegExpMatchArray | null
  if (p === '/api/me')
    return { role: 'anon', name: '', room_id: null, local: true, tag: '', lan_mode: false, version: cat.version, offline: true }
  if (p === '/api/home') return home()
  if (p === '/api/songs') return songs(q)
  if (p === '/api/artists') return cat.artists
  if (p === '/api/system/lan') return { lan_mode: false, urls: [], https_urls: [], port: 0, https_port: 0, ca_url: null }
  if (p === '/api/party/active') return { room: null, member: false }
  if ((m = p.match(/^\/api\/songs\/([\w-]+)$/))) {
    need(m[1])
    return { ...cat.details[m[1]], favorite: favSet().has(m[1]), play_stats: playStats(m[1]) }
  }
  if ((m = p.match(/^\/api\/songs\/([\w-]+)\/lyrics$/))) return need(m[1]) && cat.lyrics[m[1]]
  if ((m = p.match(/^\/api\/songs\/([\w-]+)\/pitch$/))) {
    need(m[1])
    const r = await origFetch(`/offline/${m[1]}/pitch.json`)
    if (!r.ok) return { ready: false, error: 'เพลงนี้ยังไม่มีโน้ตทำนองในแอป — ส่งออกเพลงจากคอมใหม่อีกครั้ง' }
    return { ready: true, data: await r.json() }
  }
  if ((m = p.match(/^\/api\/songs\/([\w-]+)\/variant$/))) {
    const s = need(m[1])
    if (Number(body?.key || 0) === 0 && Math.abs(Number(body?.tempo || 1) - 1) < 1e-6)
      return { ready: true, base: `/api/songs/${s.id}/playback/${s.playback_rev}`, key: 0, tempo: 1 }
    throw new HttpErr(409, 'แอปมือถือยังปรับคีย์/ความเร็วไม่ได้ — ใช้ได้เมื่อร้องผ่านคอม')
  }
  if (p === '/api/practice/songs')
    return cat.practice_songs.map((s) => {
      const r = store.practice.filter((x) => x.song_id === s.id)
      return {
        ...s,
        practice: r.length
          ? { song_id: s.id, best: Math.max(...r.map((x) => x.score)), runs: r.length, last: r[r.length - 1].created_at }
          : null,
      }
    })
  if (p === '/api/practice/sessions') {
    if (method === 'POST') {
      need(body.song_id)
      const { details: _d, ...row } = body
      const id = nextId()
      store.practice.push({ id, ...row, score: Math.round(row.score * 10) / 10, created_at: now() })
      store.practice = store.practice.slice(-500)
      save()
      return { id, ...practiceSessions(body.song_id) }
    }
    return practiceSessions(q.get('song_id') || '')
  }
  if (p === '/api/favorites') return favorites()
  if ((m = p.match(/^\/api\/favorites\/([\w-]+)$/))) {
    store.favorites = store.favorites.filter((f) => f.song_id !== m![1])
    if (method === 'PUT') store.favorites.push({ song_id: need(m[1]).id, at: now() })
    save()
    return { favorite: method === 'PUT' }
  }
  if (p === '/api/playlists') {
    if (method === 'POST') {
      const t = now()
      const pl = { id: rid(), name: String(body?.name || '').trim().slice(0, 80) || 'เพลย์ลิสต์', created_at: t, updated_at: t, items: [] }
      store.playlists.push(pl)
      save()
      return playlist(pl.id)
    }
    return playlists()
  }
  if ((m = p.match(/^\/api\/playlists\/([\w-]+)(\/items(?:\/([\w-]+))?|\/order)?$/))) {
    const pid = m[1]
    const pl = store.playlists.find((x) => x.id === pid)
    if (!pl) throw new HttpErr(404, 'ไม่พบเพลย์ลิสต์')
    if (method === 'GET') return playlist(pid)
    if (method === 'DELETE' && !m[2]) {
      store.playlists = store.playlists.filter((x) => x.id !== pid)
      save()
      return { ok: true }
    }
    if (method === 'PATCH') pl.name = String(body?.name || pl.name).trim().slice(0, 80)
    if (method === 'POST' && m[2] === '/items' && !pl.items.includes(need(body.song_id).id)) pl.items.push(body.song_id)
    if (method === 'DELETE' && m[3]) pl.items = pl.items.filter((x) => x !== m![3])
    if (method === 'PUT' && m[2] === '/order') pl.items = (body.song_ids as string[]).filter((x) => pl.items.includes(x))
    pl.updated_at = now()
    save()
    return playlist(pid)
  }
  if (p === '/api/history') {
    if (method === 'POST') {
      const id = nextId()
      store.history.push({ id, song_id: need(body.song_id).id, singer: String(body.singer || '').slice(0, 40), started_at: now(), position: 0, completed: 0 })
      store.history = store.history.slice(-1000)
      save()
      return { id }
    }
    const lim = Number(q.get('limit') || 100)
    return store.history
      .slice()
      .reverse()
      .slice(0, lim)
      .flatMap((h) => {
        const s = byId(h.song_id)
        return s ? [{ ...h, title: s.title, artist: s.artist, duration: s.duration, cover_url: s.cover_url }] : []
      })
  }
  if ((m = p.match(/^\/api\/history\/(\d+)$/))) {
    const h = store.history.find((x) => x.id === Number(m![1]))
    if (h) {
      h.position = Math.max(0, Number(body?.position || 0))
      h.completed = Math.max(h.completed, body?.completed ? 1 : 0)
      save()
    }
    return { ok: true }
  }
  throw new HttpErr(503, 'ส่วนนี้ใช้ได้เมื่อเปิด Young Sing บนคอม')
}

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

let origFetch: typeof fetch = fetch

/** Load the bundled catalog and route /api/* to it. Call once before rendering. */
export async function installOffline(): Promise<void> {
  origFetch = window.fetch.bind(window)
  store = load()
  const r = await origFetch('/offline/catalog.json')
  cat = await r.json()
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, location.href)
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return origFetch(input, init)
    const media = mediaUrl(url.pathname)
    if (media !== url.pathname) return origFetch(media, { signal: init?.signal })
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()
    let body: any = null
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    } catch {
      /* not JSON */
    }
    try {
      return json(200, await route(method, url, body))
    } catch (e: any) {
      return json(e instanceof HttpErr ? e.status : 500, { detail: e.message || String(e) })
    }
  }
}

export const offlineInfo = () => (cat ? { songs: cat.songs.length, exported_at: cat.exported_at } : null)
