import { useSyncExternalStore } from 'react'
import { api, ApiError } from '../lib/api'
import { after, provisionalNo, type Entry, type Kind, type Pack, type Person, type Visit } from './rules'
import { fromBase64, importKey, newComputerKey, openBytes, openJson, pinKey, salt, sealBytes, sealJson, toBase64 } from './seal'
import * as store from './store'

/** Keeps this computer ready, watches the connection, holds what is entered in a cut and sends it afterwards. docs/OFFLINE.md says why each step is as it is. */
export interface Computer { id: string; code: string; label: string; branchId: string; tenantId: string; key: string }
export interface View {
  /** Null until it has looked. */ ready: boolean | null; reach: 'online' | 'offline' | 'looking'; since: number | null; computer: Pick<Computer, 'code' | 'label' | 'branchId'> | null
  people: { id: string; name: string; hasPin: boolean; filledAt: number | null }[]; waiting: number; sending: boolean; attention: number; problem: string | null; signedIn: string | null
}
let view: View = { ready: store.prepared() ? null : false, reach: 'looking', since: null, computer: null, people: [], waiting: 0, sending: false, attention: 0, problem: null, signedIn: null }
const listeners = new Set<() => void>()
const show = (p: Partial<View>) => { view = { ...view, ...p }; listeners.forEach((f) => f()) }
const listen = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
export const useOffline = () => useSyncExternalStore(listen, () => view)
export const offlineNow = () => view
/** Service workers and sealed storage exist only on a secure address. */
export const supported = () => typeof indexedDB !== 'undefined' && 'serviceWorker' in navigator && !!globalThis.crypto?.subtle && !!navigator.locks

const TRIES = 5, HOUR = 3_600_000
let computer: Computer | null = null, me: { id: string; can: boolean } | null = null
const other = new BroadcastChannel('hms-offline')
const tell = () => other.postMessage('changed')

async function look() {
  const m = await store.meta()
  if (!m) { computer = null; show({ ready: false, computer: null, people: [], waiting: 0 }); return }
  computer = await openJson<Computer>(m.key, m.computer, 'computer')
  const rows = await store.people(), out = await store.outbox()
  show({ ready: true, computer, waiting: out.length, since: m.offSince, people: await Promise.all(rows.map(async (p) => ({ id: p.id, name: await openJson<string>(m.key, p.name, `name:${p.id}`), hasPin: !!p.lock, filledAt: p.pack ? p.filledAt : null }))) })
}

// ───────────── the connection ─────────────
async function ask(): Promise<boolean> {
  try { return (await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(6000) })).ok } catch { return false }
}
let asking: Promise<void> | null = null
/** Looks whether the server answers. The browser's own "online" only knows about the cable. */
export const check = () => (asking ??= (async () => {
  const up = await ask(), now = Date.now()
  if (view.ready) {
    const m = await store.meta()
    if (m) await store.patchMeta({ clock: Math.max(m.clock, now), offSince: up ? null : (m.offSince ?? now) })
    await expire()
  }
  if (up !== (view.reach === 'online') || view.reach === 'looking') { show({ reach: up ? 'online' : 'offline', since: up ? null : (view.since ?? now) }); if (up) window.dispatchEvent(new Event('hms:online')) }
  if (up && view.ready) await contact()
})().catch(() => undefined).finally(() => { asking = null }))

/** After the set time without contact nothing of the lists stays, whatever the clock on this computer was turned to meanwhile. What was entered stays, sealed. */
async function expire() {
  const m = await store.meta(); if (!m) return
  const now = Math.max(Date.now(), m.clock)
  for (const p of await store.people()) if (p.pack && now - m.contactAt > p.hours * HOUR) await wipe(p.id, false)
}
/** Takes its turn with whatever is writing the same lists, so that nothing puts them back a moment later. */
async function wipe(personId: string, pinToo: boolean) { await navigator.locks.request('hms-offline-write', () => store.patchPerson(personId, { pack: null, filledAt: null, ...(pinToo ? { lock: null, salt: null, tries: 0 } : {}) })); if (opened?.person.id === personId) lock(); await look(); tell() }

const door = async <T>(path: string, body: object): Promise<T> => {
  const r = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Device ${computer!.tenantId}.${computer!.key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new ApiError(r.status, 'The server did not take it')
  return (await r.json()) as T
}
let lastContact = 0
/** Asks the server whether this computer may keep what it holds, for whom, and does as it says. */
async function contact(force = false) {
  if (!computer || (!force && Date.now() - lastContact < 60_000)) return
  let r: { on: boolean; ended: boolean; keep: string[] }
  try { r = await door('/public/offline/contact', { waiting: (await store.outbox()).length }) } catch (e) {
    if (e instanceof ApiError && e.status === 401) { for (const p of await store.people()) await wipe(p.id, true); show({ problem: 'The hospital does not know this computer any more. Its stored lists were removed. Records that still wait here have to be entered by hand: tell your administrator.' }) }
    return
  }
  lastContact = Date.now()
  await store.patchMeta({ contactAt: Date.now(), clock: Date.now() })
  void navigator.serviceWorker.getRegistration().then((w) => w?.update()).catch(() => undefined)
  for (const p of await store.people()) if (!r.on || !r.keep.includes(p.id)) await wipe(p.id, true)
  // Records of people who cannot send them themselves go to the hospital's list, sealed as they are.
  const rows = await store.outbox(), stuck = rows.filter((x) => r.ended || !r.keep.includes(x.personId) || (me && x.personId !== me.id))
  await handIn(stuck)
  if (r.ended && !(await store.outbox()).length) { await store.destroy(); computer = null; await navigator.serviceWorker.getRegistration().then((w) => w?.unregister()); show({ ready: false, computer: null, people: [], waiting: 0 }); tell() }
  else await look()
}
async function handIn(rows: store.OutRow[]) {
  for (let i = 0; i < rows.length; i += 20) {
    const part = rows.slice(i, i + 20), r = await door<{ taken: string[]; refused: string[] }>('/public/offline/deposits', { entries: part.map((x) => ({ clientId: x.clientId, personId: x.personId, iv: toBase64(x.sealed.iv), data: toBase64(x.sealed.data) })) }).catch(() => null)
    if (!r) return
    await store.tx('readwrite', (s) => { r.taken.forEach((c) => s.outbox.delete(c)) })
    if (r.refused.length) show({ problem: 'Some records on this computer could not be read by the server. Do not clear this browser. Tell your administrator.' })
  }
}

// ───────────── getting ready ─────────────
export async function prepare(label: string) {
  const c = await api<Computer>('/offline/computers', { method: 'POST', body: JSON.stringify({ label }) }), key = await newComputerKey(), now = Date.now()
  await store.putMeta({ key, computer: await sealJson(key, c, 'computer'), seq: 0, contactAt: now, clock: now, offSince: null })
  await navigator.storage?.persist?.().catch(() => false) // so that a full disk does not make the browser throw it away
  await start(); await look(); tell()
}
type Answer = Omit<Pack, 'ahead'> & { key: string }
const fetchPack = async () => { const { key, ...p } = await api<Answer>('/offline/pack', { method: 'POST', body: JSON.stringify({ key: computer!.key }) }); return { raw: fromBase64(key), pack: { ...p, ahead: Date.now() - new Date(p.now).getTime() } satisfies Pack } }
export async function setPin(pin: string) {
  const { raw, pack } = await fetchPack(), m = (await store.meta())!, dk = await importKey(raw), s = salt(), id = pack.person.id
  const lockBox = await sealBytes(m.key, await packed(await sealBytes(await pinKey(pin, s), raw, `pin:${id}`)), `lock:${id}`); raw.fill(0)
  const row: store.PersonRow = { id, name: await sealJson(m.key, pack.person.name ?? 'You', `name:${id}`), salt: s, lock: lockBox, tries: 0, pack: await sealJson(dk, pack, `pack:${id}`), filledAt: Date.now(), hours: pack.hours }
  await store.tx('readwrite', (x) => { x.people.put(row) }); await store.patchMeta({ contactAt: Date.now() }); await look(); tell()
}
const packed = async (s: { iv: Uint8Array; data: ArrayBuffer }) => { const out = new Uint8Array(12 + s.data.byteLength); out.set(s.iv); out.set(new Uint8Array(s.data), 12); return out }
const unpacked = (b: ArrayBuffer) => ({ iv: new Uint8Array(b.slice(0, 12)), data: b.slice(12) })

/** Runs while somebody is signed in: sends what waits, then brings the stored lists up to date. */
async function refresh() {
  const who = me; if (!who?.can || !computer || view.reach !== 'online') return
  await send()
  if (!(await store.person(who.id))?.lock) return
  try {
    const { raw, pack } = await fetchPack(), dk = await importKey(raw); raw.fill(0)
    // Not over something entered a moment ago that the server has not seen: its stock would come back.
    await navigator.locks.request('hms-offline-write', async () => { // Nor for somebody who has signed out while it was on its way.
      if (me?.id !== who.id || pack.person.id !== who.id || (await store.outbox()).some((x) => x.personId === who.id)) return; await store.patchPerson(pack.person.id, { pack: await sealJson(dk, pack, `pack:${pack.person.id}`), filledAt: Date.now(), hours: pack.hours }) })
    await store.patchMeta({ contactAt: Date.now() }); await look()
  } catch (e) { if (e instanceof ApiError && (e.code === 'COMPUTER_ENDED' || e.code === 'OFF' || e.status === 403)) await contact(true) }
}

// ───────────── a cut ─────────────
let opened: { key: CryptoKey; pack: Pack; person: { id: string } } | null = null
export const work = () => opened
export function lock() { opened = null; show({}) }
export async function unlock(personId: string, pin: string): Promise<void> {
  await expire()
  const m = await store.meta(), p = await store.person(personId)
  if (!m || !p?.lock || !p.salt) throw new Error('This computer holds nothing for this person. It is filled when they sign in with a connection.')
  if (!p.pack) throw new Error(`Nothing is stored for this person any more: they signed out, or there was no contact for ${p.hours} hours. Sign in with a connection.`)
  // Counted before it is tried, so that closing the page does not give another try.
  if (p.tries >= TRIES) { await wipe(personId, true); throw new Error('Too many wrong PINs. The stored lists were removed. Sign in with a connection and set a new PIN.') }
  await store.patchPerson(personId, { tries: p.tries + 1 })
  let key: CryptoKey
  try { key = await importKey(await openBytes(await pinKey(pin, p.salt), unpacked(await openBytes(m.key, p.lock, `lock:${personId}`)), `pin:${personId}`)) } catch {
    const left = TRIES - p.tries - 1
    if (left <= 0) await wipe(personId, true)
    throw new Error(left <= 0 ? 'Too many wrong PINs. The stored lists were removed. Sign in with a connection and set a new PIN.' : `That PIN is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`)
  }
  await store.patchPerson(personId, { tries: 0 })
  opened = { key, pack: await openJson<Pack>(key, p.pack, `pack:${personId}`), person: { id: personId } }
  show({})
}

/** Another window of this computer has written something: this one shows it too. */
async function reread() {
  const o = opened, row = o && (await store.person(o.person.id)); if (!o) return
  if (!row?.pack) return lock()
  const pack = await openJson<Pack>(o.key, row.pack, `pack:${row.id}`); if (opened === o) { opened = { ...o, pack }; show({}) }
}

/** Writes one entry with the next number of this computer. On the disk, together with the changed lists, before anything is printed. */
export function add(kind: Kind, payload: Record<string, unknown>, made?: (no: string, clientId: string, at: string) => { person?: Person; visit?: Visit }): Promise<Entry> {
  const o = opened; if (!o) return Promise.reject(new Error('The screen is locked'))
  return navigator.locks.request('hms-offline-write', async () => {
    const m = await store.meta(), row = await store.person(o.person.id)
    if (!m || !row?.pack) throw new Error('The stored lists are gone. Nothing was saved. Sign in with a connection.')
    const now = await openJson<Pack>(o.key, row.pack, `pack:${row.id}`), seq = m.seq + 1, no = provisionalNo(now.computer.code, seq), clientId = crypto.randomUUID(), at = new Date(Date.now() - now.ahead).toISOString()
    if (kind === 'SALE') for (const i of payload['items'] as { medicineId: string; batches: { batchId: string; qty: number }[] }[]) for (const b of i.batches) if ((now.medicines.find((x) => x.id === i.medicineId)?.batches.find((x) => x.id === b.batchId)?.qty ?? 0) < b.qty) throw new Error('Another window of this computer has sold some of this meanwhile. Nothing was saved. Check the quantities again.')
    const e: Entry = { clientId, kind, localNo: no, capturedAt: at, payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown> }, x = made?.(no, clientId, at), next = after(now, e, x?.person, x?.visit)
    const [sealed, pack] = [await sealJson(o.key, e, clientId), await sealJson(o.key, next, `pack:${row.id}`)]
    await store.tx('readwrite', (s) => { s.outbox.put({ clientId, personId: row.id, order: seq, sealed } satisfies store.OutRow); s.people.put({ ...row, pack }); s.meta.put({ ...m, seq }, 'it') })
    if (opened === o) opened = { ...o, pack: next }
    await look(); tell()
    return e
  }).then((e) => { if (view.reach === 'online') void send(); return e })
}
/** What this person entered that has not been sent. */
export async function waitingEntries(): Promise<Entry[]> {
  const o = opened; if (!o) return []
  return Promise.all((await store.outbox()).filter((x) => x.personId === o.person.id).map((x) => openJson<Entry>(o.key, x.sealed, x.clientId)))
}

// ───────────── afterwards ─────────────
/** Sends in the order it was entered, one at a time, one window at a time. A record leaves this computer only after the server has said what became of it. */
export async function send(): Promise<void> {
  const who = me; if (!who?.can || !computer || view.sending) return
  await navigator.locks.request('hms-offline-send', { ifAvailable: true }, async (got) => {
    if (!got) return
    const mine = (await store.outbox()).filter((x) => x.personId === who.id)
    if (mine.length) {
      show({ sending: true, problem: null })
      try {
        const key = await importKey(fromBase64((await api<{ key: string }>('/offline/key', { method: 'POST', body: JSON.stringify({ key: computer!.key }) })).key))
        for (const x of mine) {
          if (me?.id !== who.id) return // signed out: the rest goes next time
          const entry = await openJson<Entry>(key, x.sealed, x.clientId)
          try { await api('/offline/entries', { method: 'POST', body: JSON.stringify({ key: computer!.key, entry }), signal: AbortSignal.timeout(45_000) }) } catch (e) {
            // No answer, or the server is unwell: it stays, and is sent again as it is. A plain no: it goes to the hospital's list instead.
            if (!(e instanceof ApiError) || e.status >= 500 || e.status === 401 || e.status === 429 || e.status === 0) throw e
            await handIn([x]); continue
          }
          await store.tx('readwrite', (s) => { s.outbox.delete(x.clientId) }); show({ waiting: Math.max(0, view.waiting - 1) })
        }
      } catch { show({ problem: 'Sending stopped. What is left stays on this computer and is sent again by itself.' }); void check() } finally { show({ sending: false }) }
    }
    show({ attention: (await api<{ waiting: number }>('/offline/entries').catch(() => ({ waiting: view.attention }))).waiting })
  })
  await look(); tell()
}
export const countAttention = async () => { try { show({ attention: (await api<{ waiting: number }>('/offline/entries')).waiting }) } catch { /* shown next time */ } }

/** Who is signed in to the ordinary app in this window. */
export function signedIn(p: { id: string; can: boolean } | null) {
  if (me?.id === p?.id && me?.can === p?.can) return
  me = p; show({ signedIn: p?.id ?? null, ...(p ? {} : { attention: 0 }) })
  if (p && view.ready) void check().then(async () => { await contact(true); await refresh() })
}
/** Signing out takes the lists with it. The sealed key stays, because it opens nothing by itself and spares setting the PIN every morning. */
export async function signedOut() { const id = me?.id; me = null; if (id && store.prepared()) await wipe(id, false).catch(() => undefined) }

// ───────────── running ─────────────
async function start() { await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => show({ problem: 'This browser did not let the app be stored, so it will not open in a cut.' })) }
let running = false
export async function run() {
  if (running || !supported()) { if (!supported()) show({ ready: false }); return }
  running = true
  other.onmessage = () => { void look().then(reread) }
  window.addEventListener('offline', () => { if (view.ready) void check() })
  window.addEventListener('online', () => { if (view.ready) void check().then(refresh) })
  if (store.prepared()) { await look().catch(() => show({ ready: false })); if (view.ready) { void start(); await check() } }
  setInterval(() => { if (view.ready) void check().then(() => (view.reach === 'online' && view.waiting ? send() : undefined)) }, 15_000)
  setInterval(() => { if (view.ready) void refresh() }, 5 * 60_000)
}
export { refresh, look }
