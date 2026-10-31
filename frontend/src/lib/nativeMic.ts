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

let plugin: MicPermissionPlugin | null = null
async function mic(): Promise<MicPermissionPlugin> {
  if (!plugin) {
    const { registerPlugin } = await import('@capacitor/core')
    plugin = registerPlugin<MicPermissionPlugin>('MicPermission')
  }
  return plugin
}

/** 'granted', or 'blocked' when Android will no longer show its dialog (must use Settings). */
export async function ensureMicPermission(): Promise<'granted' | 'blocked'> {
  if (!isNativeApp()) return 'granted'
  const p = await mic()
  let { state } = await p.check()
  if (state !== 'granted') state = (await p.request()).state
  return state === 'granted' ? 'granted' : 'blocked'
}

export async function openAppSettings() {
  if (isNativeApp()) await (await mic()).openSettings()
}
