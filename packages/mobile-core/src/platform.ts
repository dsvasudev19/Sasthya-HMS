import { Directory, File, Paths } from 'expo-file-system'
import { uuid as nativeUuid } from 'expo-modules-core'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import type { Secrets } from './client'
import { randomFromUuids } from './random'
import type { Files } from './vault'

export const uuid = () => nativeUuid.v4()
export const random = (n: number) => randomFromUuids(n, uuid)

// Only on this phone, and only while it is unlocked: never in a backup, never on the next phone.
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
export const secrets: Secrets = {
  // A keystore that cannot open its own entry (seen after some Android restores) counts as empty. The person signs in again; nothing else is lost.
  get: (k) => SecureStore.getItemAsync(k, OPTS).catch(() => null),
  set: (k, v) => SecureStore.setItemAsync(k, v, OPTS),
  remove: (k) => SecureStore.deleteItemAsync(k, OPTS),
}

/** `keep`: work that has not been sent yet, which the system must never throw away. Otherwise the system may clear it when the phone is full. */
export function privateFiles(folder: string, keep: boolean): Files {
  const dir = new Directory(keep ? Paths.document : Paths.cache, folder)
  const ready = () => { if (!dir.exists) dir.create({ intermediates: true, idempotent: true }) }
  const at = (n: string) => new File(dir, n)
  return {
    read: async (n) => { const f = at(n); return f.exists ? new Uint8Array(await f.bytes()) : null },
    write: async (n, d) => { ready(); const t = at(`${n}.tmp`); if (t.exists) t.delete(); t.create(); await t.write(d); await t.move(at(n), { overwrite: true }) },
    remove: async (n) => { const f = at(n); if (f.exists) f.delete() },
    list: async () => (dir.exists ? dir.list().filter((f): f is File => f instanceof File && !f.name.endsWith('.tmp')).map((f) => f.name) : []),
  }
}
/** iOS keeps the keychain when an app is deleted. A new installation starts signed out, as people expect. */
export async function forgetAfterReinstall(forget: () => Promise<void>): Promise<void> {
  const mark = new File(Paths.document, 'installed')
  if (mark.exists) return
  await forget()
  mark.create(); await mark.write('1')
}

/** What a person would call this phone, for the list of phones they are signed in on. */
export function deviceName(): string {
  const c = Platform.constants as unknown as { Brand?: string; Model?: string; systemName?: string; interfaceIdiom?: string }
  return (Platform.OS === 'android' ? [c.Brand, c.Model].filter(Boolean).join(' ') : c.interfaceIdiom === 'pad' ? 'iPad' : 'iPhone').replace(/[^\w .,()+/-]/g, '').slice(0, 60) || 'Phone'
}

export interface Picked { name: string; type: string; size: number; uri: string; bytes: () => Promise<Uint8Array> }
/** Lets the person choose a photo or PDF with the phone's own picker, which needs no permission. Null when they change their mind. */
export async function pickFile(types: string[]): Promise<Picked | null> {
  const r = await File.pickFileAsync({ mimeTypes: types })
  return r.canceled ? null : asPicked(r.result)
}
const asPicked = (f: File): Picked => ({ name: f.name, type: f.type || 'application/octet-stream', size: f.size, uri: f.uri, bytes: async () => new Uint8Array(await f.bytes()) })
export const readPhoto = (uri: string): Picked => asPicked(new File(uri))
/** The camera leaves its pictures in the clear. They are removed as soon as the page is sent or sealed. */
export const deletePhoto = (uri: string) => { try { const f = new File(uri); if (f.exists) f.delete() } catch { /* already gone */ } }

/** A file inside a form. Expo's own fetch takes an object that can give its bytes; React Native's older { uri } form is refused by it. */
export const formFile = (bytes: Uint8Array, name: string, type: string): Blob => ({ name, type, bytes: async () => bytes }) as unknown as Blob
