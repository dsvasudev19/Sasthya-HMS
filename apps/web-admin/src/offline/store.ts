import type { Sealed } from './seal'

/** What lies in this browser for a cut. Everything about a person or the hospital is sealed; in the open are only ids, times and counts. */
export interface PersonRow { id: string; name: Sealed; salt: Uint8Array<ArrayBuffer> | null; /** Their key, sealed by the PIN and then by the computer. */ lock: Sealed | null; tries: number; pack: Sealed | null; filledAt: number | null; hours: number }
export interface OutRow { clientId: string; personId: string; order: number; sealed: Sealed }
export interface Meta { key: CryptoKey; computer: Sealed; seq: number; contactAt: number; clock: number; offSince: number | null }

const NAME = 'hms-offline', FLAG = 'hms.offline'
/** Says only that this browser has such a store, so that nothing is opened or asked on the other computers. */
export const prepared = () => { try { return localStorage.getItem(FLAG) === '1' } catch { return false } }
const mark = (on: boolean) => { try { if (on) localStorage.setItem(FLAG, '1'); else localStorage.removeItem(FLAG) } catch { /* private mode */ } }

let opening: Promise<IDBDatabase> | null = null
const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const r = indexedDB.open(NAME, 1)
  r.onupgradeneeded = () => { r.result.createObjectStore('meta'); r.result.createObjectStore('people', { keyPath: 'id' }); r.result.createObjectStore('outbox', { keyPath: 'clientId' }) }
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null }; resolve(r.result) }
  r.onerror = () => { opening = null; reject(r.error) }
}))
type Stores = { meta: IDBObjectStore; people: IDBObjectStore; outbox: IDBObjectStore }
/** One transaction over all three: either everything in it is on the disk, or nothing is. */
export async function tx<T>(mode: 'readonly' | 'readwrite', work: (s: Stores) => IDBRequest<T> | void): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    // "strict": the browser says yes only once it is written, so a paper is never printed for something a power cut can take away.
    const t = db.transaction(['meta', 'people', 'outbox'], mode, { durability: 'strict' }), r = work({ meta: t.objectStore('meta'), people: t.objectStore('people'), outbox: t.objectStore('outbox') })
    t.oncomplete = () => resolve((r ? r.result : undefined) as T); t.onerror = t.onabort = () => reject(t.error ?? new Error('This computer could not store the record'))
  })
}
export const meta = () => tx<Meta | undefined>('readonly', (s) => s.meta.get('it'))
export const people = () => tx<PersonRow[]>('readonly', (s) => s.people.getAll())
export const person = (id: string) => tx<PersonRow | undefined>('readonly', (s) => s.people.get(id))
export const outbox = async () => (await tx<OutRow[]>('readonly', (s) => s.outbox.getAll())).sort((a, b) => a.order - b.order)
export const putMeta = async (m: Meta) => { await tx('readwrite', (s) => { s.meta.put(m, 'it') }); mark(true) }
export const patchMeta = (p: Partial<Meta>) => tx('readwrite', (s) => { const r = s.meta.get('it'); r.onsuccess = () => { if (r.result) s.meta.put({ ...(r.result as Meta), ...p }, 'it') } })
export const patchPerson = (id: string, p: Partial<PersonRow>) => tx('readwrite', (s) => { const r = s.people.get(id); r.onsuccess = () => { if (r.result) s.people.put({ ...(r.result as PersonRow), ...p }) } })
export async function destroy() { (await open().catch(() => null))?.close(); opening = null; mark(false); await new Promise<void>((done) => { const r = indexedDB.deleteDatabase(NAME); r.onsuccess = r.onerror = r.onblocked = () => done() }) }
