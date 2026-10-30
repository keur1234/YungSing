import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { closeTopLayer, useToast } from './ui'

/**
 * Android Back button in the app: close an open dialog first, then go back a page;
 * on the home screen it takes two presses within 2 s to leave the app (no accidental exits).
 */
export default function BackButton() {
  const nav = useNavigate()
  const loc = useLocation()
  const toast = useToast()
  const lastPress = useRef(0)
  const path = useRef(loc.pathname)
  path.current = loc.pathname

  useEffect(() => {
    if (!(window as any).Capacitor?.isNativePlatform?.()) return
    let remove: (() => void) | null = null
    let gone = false
    import('@capacitor/app').then(({ App }) =>
      App.addListener('backButton', ({ canGoBack }) => {
        if (closeTopLayer()) return
        if (path.current !== '/') {
          if (canGoBack && window.history.length > 1) nav(-1)
          else nav('/', { replace: true })
          return
        }
        const now = Date.now()
        if (now - lastPress.current < 2000) App.exitApp()
        else {
          lastPress.current = now
          toast('กดย้อนกลับอีกครั้งเพื่อออกจากแอป')
        }
      }).then((h) => {
        if (gone) h.remove()
        else remove = () => h.remove()
      }),
    )
    return () => {
      gone = true
      remove?.()
    }
  }, [nav, toast])
  return null
}
