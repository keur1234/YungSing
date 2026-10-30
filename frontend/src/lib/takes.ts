/**
 * Practice takes: the singer's raw mic audio, placed on the song timeline, kept on this device
 * (IndexedDB) so it can be listened back with the music and effects.
 */

export interface TakeSegment {
  pos: number // song buffer position (s) of pcm[0] (the key/tempo variant the take was sung with)
  pcm: Int16Array
}

export interface Take {
  id: string
  songId: string
  title: string
  createdAt: string
  score: number | null
  key: number
  tempo: number
  sr: number
  seconds: number
  segments: TakeSegment[]
  frames: { t: Float32Array; m: Float32Array } // voice pitch per frame on song time (NaN = silent)
}

export type TakeInfo = Omit<Take, 'segments' | 'frames'>

/** Collects mic blocks while the song plays. A seek / loop jump starts a new segment. */
export class TakeRecorder {
  sr: number
  private segs: { pos: number; parts: Int16Array[]; len: number }[] = []
  private fT: number[] = []
  private fM: number[] = []

  constructor(sr: number) {
    this.sr = sr
  }

  get seconds() {
    return this.segs.reduce((a, s) => a + s.len, 0) / this.sr
  }

  pushPcm(x: Float32Array, pos: number) {
    const pcm = new Int16Array(x.length)
    for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-1, Math.min(1, x[i])) * 32767
    const last = this.segs[this.segs.length - 1]
    if (last && Math.abs(last.pos + last.len / this.sr - pos) < 0.03) {
      last.parts.push(pcm)
      last.len += pcm.length
    } else this.segs.push({ pos, parts: [pcm], len: pcm.length })
  }

  pushFrame(t: number, midi: number | null) {
    this.fT.push(t)
    this.fM.push(midi ?? NaN)
  }

  /** Final take; a later pass over the same part of the song replaces the earlier one. */
  finish(meta: Pick<Take, 'songId' | 'title' | 'score' | 'key' | 'tempo'>): Take | null {
    const kept: TakeSegment[] = []
    for (const s of this.segs) {
      if (s.len < this.sr * 0.3) continue
      const pcm = new Int16Array(s.len)
      let o = 0
      for (const p of s.parts) {
        pcm.set(p, o)
        o += p.length
      }
      const end = s.pos + s.len / this.sr
      for (let i = kept.length - 1; i >= 0; i--) {
        const k = kept[i]
        if (k.pos < end && k.pos + k.pcm.length / this.sr > s.pos) kept.splice(i, 1)
      }
      kept.push({ pos: s.pos, pcm })
    }
    if (!kept.length) return null
    kept.sort((a, b) => a.pos - b.pos)
    const order = this.fT.map((t, i) => [t, this.fM[i]] as const).sort((a, b) => a[0] - b[0])
    return {
      ...meta,
      id: Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join(''),
      createdAt: new Date().toISOString(),
      sr: this.sr,
      seconds: Math.round(kept.reduce((a, s) => a + s.pcm.length, 0) / this.sr),
      segments: kept,
      frames: { t: Float32Array.from(order.map((x) => x[0])), m: Float32Array.from(order.map((x) => x[1])) },
    }
  }
}

// ------------------------------------------------------------------ storage (IndexedDB)

const DB = 'ys-takes'
const MAX_TAKES = 15

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => {
      const db = r.result
      db.createObjectStore('takes', { keyPath: 'id' })
      db.createObjectStore('info', { keyPath: 'id' }).createIndex('song', 'songId')
    }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}

function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((res, rej) => {
        const t = db.transaction(stores, mode)
        const req = fn(t)
        t.oncomplete = () => {
          res(req ? req.result : (undefined as T))
          db.close()
        }
        t.onerror = () => rej(t.error)
        t.onabort = () => rej(t.error || new Error('บันทึกเสียงไม่สำเร็จ (พื้นที่เก็บข้อมูลอาจเต็ม)'))
      }),
  )
}

const info = (t: Take): TakeInfo => {
  const { segments: _s, frames: _f, ...rest } = t
  return rest
}

export async function listTakes(songId?: string): Promise<TakeInfo[]> {
  const all = await tx<TakeInfo[]>(['info'], 'readonly', (t) => t.objectStore('info').getAll())
  return all.filter((x) => !songId || x.songId === songId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export const getTake = (id: string) => tx<Take | undefined>(['takes'], 'readonly', (t) => t.objectStore('takes').get(id))

export async function deleteTake(id: string) {
  await tx(['takes', 'info'], 'readwrite', (t) => {
    t.objectStore('takes').delete(id)
    t.objectStore('info').delete(id)
  })
}

/** Save, keeping only the newest takes (each is ~5–25 MB). Returns how many old ones were removed. */
export async function saveTake(take: Take): Promise<number> {
  await tx(['takes', 'info'], 'readwrite', (t) => {
    t.objectStore('takes').put(take)
    t.objectStore('info').put(info(take))
  })
  const all = await listTakes()
  const old = all.slice(MAX_TAKES)
  for (const o of old) await deleteTake(o.id)
  return old.length
}
