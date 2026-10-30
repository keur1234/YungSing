import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { IPlay, IQueue, ISearch } from '../components/Icons'
import { addToQueue, Empty, ErrorBox, FavButton, Loading, LyricsBadge, SongRow, useToast } from '../components/ui'
import { get, type Song } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { OFFLINE } from '../lib/offline'

interface Res {
  songs: Song[]
  total: number
  facets: { languages: string[]; genres: string[] }
}

const LANG_NAMES: Record<string, string> = { th: 'ไทย', en: 'อังกฤษ', ja: 'ญี่ปุ่น', ko: 'เกาหลี', zh: 'จีน' }

export function SongActions({ song }: { song: Song }) {
  const nav = useNavigate()
  const toast = useToast()
  const { t } = useI18n()
  return (
    <>
      <LyricsBadge status={song.lyrics_status} />
      <FavButton song={song} />
      {!OFFLINE && (
        <button
          className="btn icon ghost"
          title={t('song.queue')}
          onClick={async () => {
            try {
              const room = await addToQueue(song.id)
              toast(`${t('song.queued')} (${room})`, 'ok')
            } catch (e: any) {
              toast(e.message, 'error')
            }
          }}
        >
          <IQueue size={18} />
        </button>
      )}
      <button className="btn icon primary" title={t('song.sing')} onClick={() => nav(`/sing/${song.id}`)}>
        <IPlay size={16} />
      </button>
    </>
  )
}

export default function Search() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') || '')
  const [lang, setLang] = useState(params.get('lang') || '')
  const [genre, setGenre] = useState(params.get('genre') || '')
  const [ready, setReady] = useState(params.get('ready') === '1')
  const [res, setRes] = useState<Res | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const h = window.setTimeout(() => {
      const sp = new URLSearchParams()
      if (q) sp.set('q', q)
      if (lang) sp.set('language', lang)
      if (genre) sp.set('genre', genre)
      if (ready) sp.set('ready', 'true')
      setParams(
        Object.fromEntries(
          Object.entries({ q, lang, genre, ready: ready ? '1' : '' }).filter(([, v]) => v),
        ),
        { replace: true },
      )
      setLoading(true)
      get<Res>(`/api/songs?${sp}`)
        .then((r) => {
          setRes(r)
          setError(null)
        })
        .catch(setError)
        .finally(() => setLoading(false))
    }, 180)
    return () => window.clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, lang, genre, ready])

  return (
    <div>
      <div className="page-head">
        <h1>{t('nav.search')}</h1>
      </div>
      <div className="search-box">
        <ISearch />
        <input
          className="input"
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
        />
      </div>
      <div className="row wrap" style={{ margin: '16px 0 8px' }}>
        <button className={`chip ${!lang ? 'on' : ''}`} onClick={() => setLang('')}>
          {t('search.all_lang')}
        </button>
        {res?.facets.languages.map((l) => (
          <button key={l} className={`chip ${lang === l ? 'on' : ''}`} onClick={() => setLang(lang === l ? '' : l)}>
            {LANG_NAMES[l] || l.toUpperCase()}
          </button>
        ))}
        <span style={{ width: 12 }} />
        {res && res.facets.genres.length > 0 && (
          <select className="input" style={{ width: 'auto' }} value={genre} onChange={(e) => setGenre(e.target.value)}>
            <option value="">{t('search.all_genre')}</option>
            {res.facets.genres.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        )}
        <button className={`chip ${ready ? 'on' : ''}`} onClick={() => setReady(!ready)}>
          {t('search.ready')}
        </button>
      </div>
      <ErrorBox error={error} />
      {loading && !res && <Loading />}
      {res && (
        <div className="section" style={{ marginTop: 16 }}>
          <div className="section-head">
            <h3>{q ? t('search.results') : t('lib.all')}</h3>
            <span className="hint">{res.total} เพลง</span>
            {loading && <div className="spinner" />}
          </div>
          {res.songs.length === 0 ? (
            <Empty title={t('search.none')} body={q ? `“${q}”` : 'ยังไม่มีเพลงที่เผยแพร่ในคลัง'} icon={<ISearch size={28} />} />
          ) : (
            <div className="list">
              {res.songs.map((s) => (
                <SongRow key={s.id} song={s} right={<SongActions song={s} />} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
