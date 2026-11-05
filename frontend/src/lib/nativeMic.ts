/**
 * Android app only: ask for the microphone through Android itself (see MicPermissionPlugin.java).
 * In a browser these are no-ops — the browser shows its own prompt.
 */
interface MicPermissionPlugin {
  check(): Promise<{ state: string }>
  request(): Promise<{ state: string }>
  openSettings(): Promise<void>
}

export const isNativeApp = () => !!(window as any).Capacitor?.isNativePlatform?.()

// Capacitor plugin objects are Proxies that answer *any* property — including `then`. Returned
// from an async function (or awaited), JS treats them as a promise and calls the native "then",
// which never answers: the mic button spun forever. So the proxy is wrapped in a plain object.
let plugin: { p: MicPermissionPlugin } | null = null
async function mic(): Promise<{ p: MicPermissionPlugin }> {
  if (!plugin) {
    const { registerPlugin } = await import('@capacitor/core')
    plugin = { p: registerPlugin<MicPermissionPlugin>('MicPermission') }
  }
  return plugin
}

/** Native calls must never leave the mic button spinning: give up after `ms` and let the WebView ask. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((res) => window.setTimeout(() => res(null), ms))])
}

/**
 * 'granted', 'blocked' when Android will no longer show its dialog (must use Settings),
 * or 'unknown' when the native check did not answer — then getUserMedia asks through the WebView.
 */
export async function ensureMicPermission(): Promise<'granted' | 'blocked' | 'unknown'> {
  if (!isNativeApp()) return 'granted'
  try {
    const { p } = await mic()
    const c = await within(p.check(), 3000)
    if (!c) return 'unknown'
    if (c.state === 'granted') return 'granted'
    // the system dialog waits for the user, so allow it plenty of time
    const r = await within(p.request(), 60000)
    if (!r) return 'unknown'
    return r.state === 'granted' ? 'granted' : 'blocked'
  } catch {
    return 'unknown'
  }
}

export async function openAppSettings() {
  if (isNativeApp()) await (await mic()).p.openSettings()
}
