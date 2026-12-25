import { xchacha20poly1305 } from '@noble/ciphers/chacha'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils'
import type { Secrets } from './client'

/** A private folder of the app. Names are chosen here and say nothing about what is inside. */
export interface Files { read(name: string): Promise<Uint8Array | null>; /** All or nothing: a phone that dies while writing leaves the old file. */ write(name: string, data: Uint8Array): Promise<void>; remove(name: string): Promise<void>; list(): Promise<string[]> }

const VERSION = 1, NONCE = 24
const text = (b: Uint8Array) => new TextDecoder().decode(b)

/**
 * Encrypted storage for health data on the phone. Every file is sealed with XChaCha20-Poly1305 under a key that only the phone's secure store holds,
 * and is bound to its own name, so files cannot be swapped. Clearing throws the key away first: what is left on the disk is then unreadable.
 */
export function createVault(o: { files: Files; secrets: Secrets; keyName: string; random: (n: number) => Uint8Array }) {
  let key: Promise<Uint8Array> | null = null
  /** One thing at a time: a save that was already on its way can then never land after the data was cleared. */
  let line: Promise<unknown> = Promise.resolve()
  let era = 0
  const inLine = <T>(fn: () => Promise<T>): Promise<T> => { const p = line.then(fn, fn); line = p.catch(() => undefined); return p }

  const theKey = (create: boolean): Promise<Uint8Array | null> => {
    if (key) return key
    const p = (async () => {
      const saved = await o.secrets.get(o.keyName)
      if (saved && /^[0-9a-f]{64}$/.test(saved)) return hexToBytes(saved)
      if (!create) return null
      const fresh = o.random(32)
      await o.secrets.set(o.keyName, bytesToHex(fresh))
      return fresh
    })()
    key = p as Promise<Uint8Array>
    p.then((k) => { if (!k) key = null }, () => { key = null })
    return p
  }

  const put = (name: string, data: Uint8Array) => { const started = era; return inLine(async () => {
    if (started !== era) return
    const k = (await theKey(true))!, nonce = o.random(NONCE)
    const sealed = xchacha20poly1305(k, nonce, utf8ToBytes(name)).encrypt(data)
    const out = new Uint8Array(1 + NONCE + sealed.length)
    out[0] = VERSION; out.set(nonce, 1); out.set(sealed, 1 + NONCE)
    await o.files.write(name, out)
  }) }
  /** Null when there is nothing, or when it cannot be opened: damaged, or sealed with a key that is gone. */
  const get = (name: string) => inLine(async (): Promise<Uint8Array | null> => {
    const raw = await o.files.read(name)
    if (!raw) return null
    const k = await theKey(false)
    try {
      if (!k || raw[0] !== VERSION) throw new Error('unreadable')
      return xchacha20poly1305(k, raw.slice(1, 1 + NONCE), utf8ToBytes(name)).decrypt(raw.slice(1 + NONCE))
    } catch { return null }
  })
  return {
    put, get,
    putJson: (name: string, v: unknown) => put(name, utf8ToBytes(JSON.stringify(v))),
    getJson: async <T>(name: string): Promise<T | null> => { const b = await get(name); if (!b) return null; try { return JSON.parse(text(b)) as T } catch { return null } },
    remove: (name: string) => inLine(() => o.files.remove(name)),
    list: () => inLine(() => o.files.list()),
    clear: () => { era++; return inLine(async () => { key = null; await o.secrets.remove(o.keyName); for (const f of await o.files.list()) await o.files.remove(f) }) },
  }
}
export type Vault = ReturnType<typeof createVault>

export interface Cached<T> { data: T; /** When the server gave it, by the server's clock. */ asOf: number }
/** The last answer to each question, for reading without a connection. Kept per person and place, so nobody ever sees what the previous user of the phone loaded. */
export function createCache(o: { vault: Vault; now: () => number; maxAgeMs: number }) {
  const name = (owner: string, path: string) => `c${bytesToHex(sha256(utf8ToBytes(`${owner}\n${path}`))).slice(0, 40)}`
  return {
    get: async <T>(owner: string, path: string): Promise<Cached<T> | null> => {
      const n = name(owner, path), c = await o.vault.getJson<Cached<T>>(n)
      if (!c) return null
      // Old lists are more dangerous than none. A clock moved back does not make them young again: an age below zero counts as unknown, so as too old after a day.
      const age = o.now() - c.asOf
      if (age > o.maxAgeMs || age < -86_400_000) { await o.vault.remove(n); return null }
      return c
    },
    put: <T>(owner: string, path: string, data: T): Promise<void> => o.vault.putJson(name(owner, path), { data, asOf: o.now() } satisfies Cached<T>),
    /** Something the person may no longer see. */
    clearOne: (owner: string, path: string): Promise<void> => o.vault.remove(name(owner, path)),
    clear: () => o.vault.clear(),
  }
}
export type Cache = ReturnType<typeof createCache>
