import { NavLink, Outlet } from 'react-router-dom'
import { useI18n } from '../lib/i18n'
import { useMe } from '../lib/hooks'
import { OFFLINE } from '../lib/offline'
import { IHome, ILibrary, IMic, IParty, ISearch, ISettings, IStudio } from './Icons'
import JobsDock from './JobsDock'

export function BrandMark({ size = 36 }: { size?: number }) {
  return <img src="/brand/mark-192.png" alt="" width={size} height={size} style={{ display: 'block' }} />
}

export function BrandLogo({ height = 34 }: { height?: number }) {
  return <img className="brand-logo" src="/brand/logo-light.png" alt="Young Sing" style={{ height }} />
}

export default function Layout() {
  const { t, lang, setLang } = useI18n()
  const me = useMe()
  const admin = me?.role === 'admin'
  const links = [
    { to: '/', icon: <IHome />, label: t('nav.home'), end: true },
    { to: '/search', icon: <ISearch />, label: t('nav.search') },
    { to: '/library', icon: <ILibrary />, label: t('nav.library') },
    { to: '/party', icon: <IParty />, label: t('nav.party') },
    { to: '/practice', icon: <IMic />, label: t('nav.practice') },
  ].filter((l) => !OFFLINE || l.to !== '/party')
  return (
    <div className="app">
      <aside className="sidebar">
        <NavLink to="/" className="brand" aria-label="Young Sing — หน้าแรก">
          <BrandLogo height={36} />
        </NavLink>
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end} className="nav-link">
            {l.icon} {l.label}
          </NavLink>
        ))}
        {!OFFLINE && (
          <>
            <div className="nav-section">Creator</div>
            <NavLink to="/studio" className="nav-link">
              <IStudio /> {t('nav.studio')}
            </NavLink>
            <NavLink to="/settings" className="nav-link">
              <ISettings /> {t('nav.settings')}
            </NavLink>
          </>
        )}
        <div className="sidebar-foot">
          <div className="row" style={{ marginBottom: 8 }}>
            <button className={`chip ${lang === 'th' ? 'on' : ''}`} onClick={() => setLang('th')}>
              ไทย
            </button>
            <button className={`chip ${lang === 'en' ? 'on' : ''}`} onClick={() => setLang('en')}>
              EN
            </button>
          </div>
          {me && (
            <div>
              {admin ? 'Creator' : me.role === 'guest' ? `Guest${me.name ? ` · ${me.name}` : ''}` : 'Household'} ·{' '}
              v{me.version}
            </div>
          )}
        </div>
      </aside>
      <main className="main">
        <div className="mobile-top">
          <NavLink to="/" aria-label="Young Sing — หน้าแรก">
            <BrandLogo height={28} />
          </NavLink>
          <div className="spacer" />
          {!OFFLINE && (
            <>
              <NavLink to="/studio" className="btn sm ghost">
                <IStudio size={16} /> Studio
              </NavLink>
              <NavLink to="/settings" className="btn icon sm ghost" aria-label={t('nav.settings')}>
                <ISettings size={16} />
              </NavLink>
            </>
          )}
        </div>
        <Outlet />
      </main>
      <nav className="tabbar">
        {links.map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end}>
            {l.icon}
            {l.label}
          </NavLink>
        ))}
      </nav>
      {admin && <JobsDock />}
    </div>
  )
}
