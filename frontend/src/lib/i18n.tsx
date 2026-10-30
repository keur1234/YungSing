import { createContext, useContext, useState, type ReactNode } from 'react'

type Dict = Record<string, string>

const th: Dict = {
  'nav.home': 'หน้าแรก',
  'nav.search': 'ค้นหา',
  'nav.library': 'คลังเพลง',
  'nav.party': 'ปาร์ตี้',
  'nav.practice': 'ฝึกร้อง',
  'nav.studio': 'Creator Studio',
  'nav.settings': 'ตั้งค่า',
  'nav.sing': 'ร้องเพลง',
  'home.greeting': 'คืนนี้ร้องเพลงอะไรดี?',
  'home.recent': 'เพิ่มล่าสุด',
  'home.most': 'ร้องบ่อยในบ้าน',
  'home.continue': 'เล่นต่อจากเดิม',
  'home.favorites': 'เพลงโปรด',
  'home.playlists': 'เพลย์ลิสต์',
  'home.recommended': 'แนะนำสำหรับบ้านนี้',
  'home.recommended_recent': 'เริ่มจากเพลงที่เพิ่งเพิ่ม',
  'home.random': 'สุ่มเพลงเริ่มร้อง',
  'home.shuffle': 'สุ่มใหม่',
  'home.empty.title': 'คลังเพลงยังว่างอยู่',
  'home.empty.body': 'นำเข้าเพลงใน Creator Studio แล้วเผยแพร่เข้าคลัง เพลงจะปรากฏที่นี่',
  'home.empty.cta': 'ไปที่ Creator Studio',
  'search.placeholder': 'ค้นหาชื่อเพลง ศิลปิน หรือแท็ก',
  'search.all_lang': 'ทุกภาษา',
  'search.all_genre': 'ทุกแนว',
  'search.ready': 'เนื้อร้องตรวจแล้ว',
  'search.none': 'ไม่พบเพลงที่ตรงกับคำค้น',
  'search.results': 'ผลการค้นหา',
  'song.sing': 'ร้องเลย',
  'song.queue': 'เพิ่มคิว',
  'song.queued': 'เพิ่มในคิวแล้ว',
  'song.fav': 'เพลงโปรด',
  'song.unfav': 'เอาออกจากเพลงโปรด',
  'song.preview': 'ฟังตัวอย่าง',
  'song.related': 'เพลงที่เกี่ยวข้องในคลัง',
  'song.add_playlist': 'เพิ่มในเพลย์ลิสต์',
  'lyrics.none': 'ไม่มีเนื้อร้อง',
  'lyrics.draft': 'เนื้อร้อง AI (ยังไม่ตรวจ)',
  'lyrics.reviewed': 'ตรวจแล้ว',
  'lyrics.published': 'เนื้อร้องพร้อม',
  'lyrics.short.none': 'ไม่มีเนื้อ',
  'lyrics.short.draft': 'เนื้อ AI',
  'lyrics.short.reviewed': 'เนื้อตรวจแล้ว',
  'lyrics.short.published': 'เนื้อพร้อม',
  'lib.all': 'เพลงทั้งหมด',
  'lib.artists': 'ศิลปิน',
  'lib.playlists': 'เพลย์ลิสต์',
  'lib.favorites': 'เพลงโปรด',
  'lib.history': 'ประวัติการร้อง',
  'common.loading': 'กำลังโหลด…',
  'common.retry': 'ลองใหม่',
  'common.save': 'บันทึก',
  'common.cancel': 'ยกเลิก',
  'common.delete': 'ลบ',
  'common.close': 'ปิด',
  'common.error': 'เกิดข้อผิดพลาด',
  'player.guide': 'เสียงร้องไกด์',
  'player.key': 'คีย์',
  'player.tempo': 'ความเร็ว',
  'player.offset': 'เลื่อนซับ',
  'player.volume': 'เสียง',
  'player.next': 'เพลงถัดไป',
  'player.music': 'ดนตรี',
  'player.no_lyrics': 'เพลงนี้ยังไม่มีเนื้อร้อง — ร้องตามดนตรีได้เลย',
  'player.ai_note': 'เนื้อร้องจาก AI ยังไม่ได้ตรวจทาน อาจคลาดเคลื่อน',
  'player.preparing': 'กำลังเตรียมเสียง',
  'player.tv': 'โหมดทีวี',
  'player.shortcuts': 'คีย์ลัด',
  'party.title': 'ปาร์ตี้คาราโอเกะ',
  'studio.import': 'นำเข้าเพลง',
  'lang.label': 'ภาษา',
}

const en: Dict = {
  'nav.home': 'Home',
  'nav.search': 'Search',
  'nav.library': 'Library',
  'nav.party': 'Party',
  'nav.practice': 'Practice',
  'nav.studio': 'Creator Studio',
  'nav.settings': 'Settings',
  'nav.sing': 'Sing',
  'home.greeting': 'What shall we sing tonight?',
  'home.recent': 'Recently added',
  'home.most': 'Most sung at home',
  'home.continue': 'Continue',
  'home.favorites': 'Favorites',
  'home.playlists': 'Playlists',
  'home.recommended': 'Recommended for this home',
  'home.recommended_recent': 'Start with something new',
  'home.random': 'Random picks',
  'home.shuffle': 'Shuffle',
  'home.empty.title': 'Your library is empty',
  'home.empty.body': 'Import songs in Creator Studio and publish them to see them here.',
  'home.empty.cta': 'Open Creator Studio',
  'search.placeholder': 'Search title, artist or tag',
  'search.all_lang': 'All languages',
  'search.all_genre': 'All genres',
  'search.ready': 'Reviewed lyrics',
  'search.none': 'No songs match your search',
  'search.results': 'Results',
  'song.sing': 'Sing now',
  'song.queue': 'Add to queue',
  'song.queued': 'Added to queue',
  'song.fav': 'Favorite',
  'song.unfav': 'Remove favorite',
  'song.preview': 'Preview',
  'song.related': 'Related in your library',
  'song.add_playlist': 'Add to playlist',
  'lyrics.none': 'No lyrics',
  'lyrics.draft': 'AI lyrics (unreviewed)',
  'lyrics.reviewed': 'Reviewed',
  'lyrics.published': 'Lyrics ready',
  'lyrics.short.none': 'no lyrics',
  'lyrics.short.draft': 'AI lyrics',
  'lyrics.short.reviewed': 'reviewed',
  'lyrics.short.published': 'lyrics ready',
  'lib.all': 'All songs',
  'lib.artists': 'Artists',
  'lib.playlists': 'Playlists',
  'lib.favorites': 'Favorites',
  'lib.history': 'History',
  'common.loading': 'Loading…',
  'common.retry': 'Retry',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.close': 'Close',
  'common.error': 'Something went wrong',
  'player.guide': 'Guide vocal',
  'player.key': 'Key',
  'player.tempo': 'Tempo',
  'player.offset': 'Lyrics offset',
  'player.volume': 'Volume',
  'player.next': 'Up next',
  'player.music': 'Music',
  'player.no_lyrics': 'No lyrics for this song yet — sing along with the music',
  'player.ai_note': 'AI lyrics, not reviewed yet — may be inaccurate',
  'player.preparing': 'Preparing audio',
  'player.tv': 'TV mode',
  'player.shortcuts': 'Shortcuts',
  'party.title': 'Karaoke party',
  'studio.import': 'Import songs',
  'lang.label': 'Language',
}

const dicts: Record<string, Dict> = { th, en }
export type Lang = 'th' | 'en'

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: (k: string) => string }>({
  lang: 'th',
  setLang: () => {},
  t: (k) => th[k] || k,
})

function readLang(): Lang {
  try {
    const v = localStorage.getItem('ys.lang')
    return v === 'en' ? 'en' : 'th'
  } catch {
    return 'th'
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readLang)
  const setLang = (l: Lang) => {
    setLangState(l)
    try {
      localStorage.setItem('ys.lang', l)
    } catch {
      /* private mode */
    }
    document.documentElement.lang = l
  }
  const t = (k: string) => dicts[lang][k] ?? th[k] ?? k
  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>
}

export const useI18n = () => useContext(Ctx)
