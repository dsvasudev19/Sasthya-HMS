import type { Secrets } from './client'
import type { Files } from './vault'

/**
 * The web build is for trying the screens on a computer. A browser has no keychain, so the key lies beside the data: it must not be offered to staff or
 * patients. The hospital's own web app is the place to work in a browser.
 */
export const uuid = () => crypto.randomUUID()
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
export const secrets: Secrets = { get: async (k) => localStorage.getItem(k), set: async (k, v) => localStorage.setItem(k, v), remove: async (k) => localStorage.removeItem(k) }

const b64 = { to: (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s) }, from: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) }
export function privateFiles(folder: string, _keep: boolean): Files {
  const p = `file:${folder}/`
  return {
    read: async (n) => { const v = localStorage.getItem(p + n); return v ? b64.from(v) : null },
    write: async (n, d) => localStorage.setItem(p + n, b64.to(d)),
    remove: async (n) => localStorage.removeItem(p + n),
    list: async () => Object.keys(localStorage).filter((k) => k.startsWith(p)).map((k) => k.slice(p.length)),
  }
}
export async function forgetAfterReinstall(_forget: () => Promise<void>): Promise<void> { /* a browser that is cleared forgets everything by itself */ }
export const deviceName = () => 'Web browser'

export interface Picked { name: string; type: string; size: number; uri: string; bytes: () => Promise<Uint8Array> }
const asPicked = (f: File): Picked => ({ name: f.name, type: f.type || 'application/octet-stream', size: f.size, uri: URL.createObjectURL(f), bytes: async () => new Uint8Array(await f.arrayBuffer()) })
export const pickFile = (types: string[]): Promise<Picked | null> => new Promise((done) => {
  const i = document.createElement('input'); i.type = 'file'; i.accept = types.join(','); i.style.display = 'none'
  i.onchange = () => { done(i.files?.[0] ? asPicked(i.files[0]) : null); i.remove() }
  i.oncancel = () => { done(null); i.remove() }
  document.body.appendChild(i); i.click()
})
export const readPhoto = (uri: string): Picked => ({ name: 'photo.jpg', type: 'image/jpeg', size: 0, uri, bytes: async () => new Uint8Array(await (await fetch(uri)).arrayBuffer()) })
export const deletePhoto = (uri: string) => { if (uri.startsWith('blob:')) URL.revokeObjectURL(uri) }
export const formFile = (bytes: Uint8Array, name: string, type: string): Blob => new File([bytes as BlobPart], name, { type })
