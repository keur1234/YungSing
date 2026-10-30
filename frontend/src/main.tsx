import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import '@fontsource/kanit/thai-400.css'
import '@fontsource/kanit/thai-500.css'
import '@fontsource/kanit/thai-600.css'
import '@fontsource/kanit/latin-400.css'
import '@fontsource/kanit/latin-500.css'
import '@fontsource/kanit/latin-600.css'
import '@fontsource/noto-sans-thai/thai-400.css'
import '@fontsource/noto-sans-thai/thai-500.css'
import '@fontsource/noto-sans-thai/thai-600.css'
import '@fontsource/noto-sans-thai/latin-400.css'
import '@fontsource/noto-sans-thai/latin-500.css'
import './index.css'
import BackButton from './components/BackButton'
import Layout from './components/Layout'
import { ToastProvider } from './components/ui'
import { I18nProvider } from './lib/i18n'
import { OFFLINE, installOffline } from './lib/offline'
import Home from './pages/Home'
import Search from './pages/Search'
import Library from './pages/Library'
import SongDetail from './pages/SongDetail'
import Player from './pages/Player'
import Party from './pages/Party'
import Practice from './pages/Practice'
import PracticeList from './pages/PracticeList'
import Remote from './pages/Remote'
import Studio from './pages/Studio'
import StudioImport from './pages/StudioImport'
import StudioSong from './pages/StudioSong'
import Settings from './pages/Settings'

const root = createRoot(document.getElementById('root')!)

function render() {
  root.render(
    <StrictMode>
      <I18nProvider>
        <ToastProvider>
          <BrowserRouter>
            {OFFLINE && <BackButton />}
            <Routes>
              <Route path="/sing/:songId" element={<Player />} />
              <Route path="/sing" element={<Player />} />
              {!OFFLINE && <Route path="/remote/:roomId" element={<Remote />} />}
              <Route path="/practice/:songId" element={<Practice />} />
              <Route element={<Layout />}>
                <Route path="/" element={<Home />} />
                <Route path="/search" element={<Search />} />
                <Route path="/library" element={<Library />} />
                <Route path="/library/:tab" element={<Library />} />
                <Route path="/song/:id" element={<SongDetail />} />
                <Route path="/practice" element={<PracticeList />} />
                {!OFFLINE && (
                  <>
                    <Route path="/party" element={<Party />} />
                    <Route path="/studio" element={<Studio />} />
                    <Route path="/studio/import" element={<StudioImport />} />
                    <Route path="/studio/song/:id" element={<StudioSong />} />
                    <Route path="/settings" element={<Settings />} />
                  </>
                )}
                <Route path="*" element={<div className="empty">ไม่พบหน้านี้</div>} />
              </Route>
            </Routes>
          </BrowserRouter>
        </ToastProvider>
      </I18nProvider>
    </StrictMode>,
  )
}

if (OFFLINE)
  installOffline().then(render, (e) => {
    document.getElementById('root')!.textContent = `โหลดคลังเพลงในแอปไม่สำเร็จ: ${e}`
  })
else render()
