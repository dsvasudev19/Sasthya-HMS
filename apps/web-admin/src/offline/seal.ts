/**
 * How what is stored for an internet cut is sealed (docs/OFFLINE.md). Two keys, AES-256-GCM:
 *  - the computer's key is made here, cannot be read out by anyone, and never leaves this browser;
 *  - each person's key comes from the server while they are signed in. Here it is kept only sealed twice: by a key made from their PIN, and then by the computer's key.
 * So a copy of the stored files opens nothing anywhere else, and at this computer it takes the PIN.
 */
const enc = new TextEncoder(), dec = new TextDecoder()
type Bytes = Uint8Array<ArrayBuffer>
export interface Sealed { iv: Bytes; data: ArrayBuffer }
/** OWASP's figure for PBKDF2 with SHA-256 (Password Storage Cheat Sheet). */
const ROUNDS = 600_000

export const newComputerKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
export const importKey = (raw: BufferSource) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
export const salt = (): Bytes => crypto.getRandomValues(new Uint8Array(16))
export async function pinKey(pin: string, s: Bytes) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: s, iterations: ROUNDS }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
/** `label` is tied to the text, so that one sealed thing cannot be put in the place of another. */
export async function sealBytes(key: CryptoKey, data: BufferSource, label: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, data) }
}
export const openBytes = (key: CryptoKey, s: Sealed, label: string) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv, additionalData: enc.encode(label) }, key, s.data)
export const sealJson = (key: CryptoKey, v: unknown, label: string) => sealBytes(key, enc.encode(JSON.stringify(v)), label)
export const openJson = async <T>(key: CryptoKey, s: Sealed, label: string) => JSON.parse(dec.decode(await openBytes(key, s, label))) as T

export const toBase64 = (b: ArrayBuffer | Uint8Array) => { let s = ''; for (const x of b instanceof Uint8Array ? b : new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s) }
export const fromBase64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
