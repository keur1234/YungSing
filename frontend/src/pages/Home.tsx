import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { IShuffle, IStudio } from '../components/Icons'
import { Empty, ErrorBox, ShelfSkeleton, SongCard } from '../components/ui'
import { get, type Song } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { useI18n } from '../lib/i18n'
import { OFFLINE } from '../lib/offline'

interface HomeData {
  recent: Song[]
  most_sung: Song[]
  continue: Song[]
  favorites: Song[]
  playlists: any[]
  recommended: Song[]
  recommended_basis: 'history' | 'recent'
  random: Song[]
  library_size: number
}

function Shelf({ title, hint, songs, action }: { title: string; hint?: string; songs: Song[]; action?: ReactNode }) {
  if (!songs.length) return null
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {hint && <span className="hint">{hint}</span>}
        <div className="spacer" />
        {action}
      </div>
      <div className="shelf">
        {songs.map((s) => (
          <SongCard key={s.id} song={s} />
        ))}
      </div>
    </section>
  )
}

export default function Home() {
  const { t } = useI18n()
  const { data, error, loading, reload } = useAsync(() => get<HomeData>('/api/home'), [])
  const [rnd, setRnd] = useState<Song[] | null>(null)
  const [greet] = useState(() => {
    const hour = new Date().getHours()
    return hour < 12 ? 'สวัสดีตอนเช้า' : hour < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนค่ำ'
  })
  return (
    <div>
      <div className="home-hero">
        <div>
          <div className="small" style={{ color: 'var(--amber-2)' }}>
            {greet}
          </div>
          <h1 style={{ fontSize: 'clamp(1.7rem, 3.4vw, 2.6rem)' }}>{t('home.greeting')}</h1>
        </div>
        <div className="spacer" />
        <Link to="/search" className="btn">
          {t('nav.search')}
        </Link>
        {OFFLINE ? (
          <Link to="/practice" className="btn primary">
            {t('nav.practice')}
          </Link>
        ) : (
          <Link to="/party" className="btn primary">
            {t('nav.party')}
          </Link>
        )}
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && (
        <>
          <ShelfSkeleton />
          <div style={{ height: 30 }} />
          <ShelfSkeleton />
        </>
      )}
      {data && data.library_size === 0 && (
        <Empty
          title={t('home.empty.title')}
          body={t('home.empty.body')}
          action={
            <Link to="/studio/import" className="btn primary">
              <IStudio size={18} /> {t('home.empty.cta')}
            </Link>
          }
        />
      )}
      {data && data.library_size > 0 && (
        <>
          <Shelf title={t('home.continue')} songs={data.continue} />
          <Shelf
            title={data.recommended_basis === 'history' ? t('home.recommended') : t('home.recommended_recent')}
            hint={data.recommended_basis === 'history' ? 'จากแท็ก ภาษา ศิลปิน และประวัติการร้องในบ้าน' : 'ยังมีประวัติการร้องไม่พอสำหรับการแนะนำ'}
            songs={data.recommended}
          />
          <Shelf title={t('home.most')} hint="นับจากการร้องจริงในเครื่องนี้" songs={data.most_sung} />
          <Shelf title={t('home.recent')} songs={data.recent} />
          <Shelf title={t('home.favorites')} songs={data.favorites} />
          {data.playlists.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>{t('home.playlists')}</h2>
              </div>
              <div className="row wrap">
                {data.playlists.map((p) => (
                  <Link key={p.id} to={`/library/playlists?open=${p.id}`} className="card" style={{ minWidth: 200 }}>
                    <div style={{ fontWeight: 600 }}>{p.name}</div>
                    <div className="small muted">{p.count} เพลง</div>
                  </Link>
                ))}
              </div>
            </section>
          )}
          <Shelf
            title={t('home.random')}
            songs={rnd || data.random}
            action={
              <button
                className="btn sm"
                onClick={() => get<HomeData>('/api/home').then((d) => setRnd(d.random))}
              >
                <IShuffle size={16} /> {t('home.shuffle')}
              </button>
            }
          />
        </>
      )}
    </div>
  )
}
