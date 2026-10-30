/**
 * Save a generated file: a normal download in a browser; in the Android app, write it to the
 * app's Documents folder and open the share sheet (LINE, Drive, Files…).
 * Returns a short Thai message saying where it went.
 */
export async function saveFile(blob: Blob, name: string): Promise<string> {
  const cap = (window as any).Capacitor
  if (cap?.isNativePlatform?.()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const path = `YoungSing/${name}`
    // write in pieces: one giant base64 string can exhaust a phone's memory
    const write = async (directory: (typeof Directory)[keyof typeof Directory]) => {
      const CHUNK = 3 * 256 * 1024 // multiple of 3 so base64 pieces concatenate cleanly
      for (let o = 0; o < blob.size; o += CHUNK) {
        const data = await toBase64(blob.slice(o, o + CHUNK))
        if (o === 0) await Filesystem.writeFile({ path, data, directory, recursive: true })
        else await Filesystem.appendFile({ path, data, directory })
      }
      return (await Filesystem.getUri({ path, directory })).uri
    }
    let uri: string
    let where = `Documents/${path}`
    try {
      uri = await write(Directory.Documents)
    } catch {
      // older Android without storage permission: keep it inside the app and rely on sharing
      uri = await write(Directory.Cache)
      where = 'ในแอป (ส่งต่อผ่านหน้าแชร์)'
    }
    try {
      await Share.share({ title: name, files: [uri] })
    } catch {
      /* share sheet dismissed — the file is still saved */
    }
    return `บันทึกแล้ว: ${where}`
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  return `ดาวน์โหลดแล้ว: ${name}`
}

function toBase64(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1] || '')
    r.onerror = () => rej(r.error)
    r.readAsDataURL(b)
  })
}
