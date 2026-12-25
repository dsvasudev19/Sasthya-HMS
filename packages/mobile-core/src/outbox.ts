import { ApiError } from './errors'
import type { Vault } from './vault'

/**
 * Work that may wait on the phone for a connection. Only entries that stay true while they wait: readings, nursing notes, an arrival, a scanned page.
 * Prescriptions, released results, payments and anything that depends on what others are doing right now are never put here.
 */
export type EntryKind = 'visit-vitals' | 'ward-note' | 'check-in' | 'document'
export interface Draft {
  kind: EntryKind
  method: 'POST' | 'PUT' | 'PATCH'
  path: string
  body: Record<string, unknown>
  /** For a scanned page: its bytes, kept beside the entry. */
  file?: { bytes: Uint8Array; name: string; type: string }
  /** What it is and who it is about, for the list the nurse sees. */
  title: string
  who: string
  /** Pointless after this moment, for instance an arrival on another day. */
  until?: number
}
export interface Entry extends Omit<Draft, 'file'> {
  /** Made on the phone, once. The server does the work for it once, however often it arrives. */
  id: string
  owner: string
  branchId?: string
  /** When the person pressed Save, by the server's clock. Travels with the entry and never changes. */
  at: number
  file?: { name: string; type: string }
  state: 'waiting' | 'refused'
  error?: { status: number; code?: string; message: string; body?: Record<string, unknown> }
}
export type Submitted = { state: 'sent'; result: any } | { state: 'waiting'; entry: Entry }

const entryFile = (id: string) => `e${id}`, blobFile = (id: string) => `b${id}`

export function createOutbox(o: { vault: Vault; now: () => number; uuid: () => string; send: (e: Entry, file: Uint8Array | null) => Promise<any> }) {
  let entries: Entry[] | null = null
  let flushing: Promise<void> | null = null
  const busy = new Set<string>()
  const watchers = new Set<() => void>()
  const told = () => watchers.forEach((w) => w())

  const load = async (): Promise<Entry[]> => {
    if (entries) return entries
    const found: Entry[] = []
    for (const f of await o.vault.list()) if (f.startsWith('e')) { const e = await o.vault.getJson<Entry>(f); if (e?.id) found.push(e) }
    return (entries ??= found.sort((a, b) => a.at - b.at))
  }
  const drop = async (id: string) => { entries = (await load()).filter((e) => e.id !== id); await o.vault.remove(entryFile(id)); await o.vault.remove(blobFile(id)); told() }
  const save = async (e: Entry) => { const all = await load(); const i = all.findIndex((x) => x.id === e.id); if (i < 0) all.push(e); else all[i] = e; entries = [...all]; await o.vault.putJson(entryFile(e.id), e); told() }

  /** Tries one entry. True: done with it. False: nobody answered, it keeps waiting. */
  const attempt = async (e: Entry): Promise<{ done: true; result: any } | { done: false; error: ApiError }> => {
    busy.add(e.id)
    try {
      const file = e.file ? await o.vault.get(blobFile(e.id)) : null
      if (e.file && !file) throw new ApiError(410, 'The scanned page could not be read back from the phone. Please scan it again.')
      const result = await o.send(e, file)
      await drop(e.id)
      return { done: true, result }
    } catch (err) {
      const error = err instanceof ApiError ? err : new ApiError(0, 'Cannot reach the server.')
      // Someone else has done it already: that is what the entry wanted.
      if (e.kind === 'check-in' && error.code === 'ALREADY') { await drop(e.id); return { done: true, result: { already: true } } }
      return { done: false, error }
    } finally { busy.delete(e.id) }
  }

  const flush = (owner: string): Promise<void> => {
    flushing ??= (async () => {
      const seen = new Set<string>()
      for (;;) {
        const next = (await load()).find((e) => e.owner === owner && e.state === 'waiting' && !seen.has(e.id) && !busy.has(e.id))
        if (!next) return
        seen.add(next.id)
        if (next.until && o.now() > next.until) { await save({ ...next, state: 'refused', error: { status: 0, code: 'TOO_LATE', message: 'This was not sent in time, so it was not saved. Enter it again if it is still needed.' } }); continue }
        const r = await attempt(next)
        if (r.done) continue
        if (r.error.temporary || r.error.status === 401) return // still no way through, or the sign-in has to be renewed first; the rest would fare no better
        await save({ ...next, state: 'refused', error: { status: r.error.status, code: r.error.code, message: r.error.message, body: r.error.body } })
      }
    })().finally(() => { flushing = null })
    return flushing
  }

  return {
    /**
     * Saves on the phone first and sends straight away. "sent": the hospital has it. "waiting": it is safe on the phone and goes by itself later. A
     * refusal is thrown for the form to show, and nothing is kept.
     */
    submit: async (d: Draft, by: { owner: string; branchId?: string }): Promise<Submitted> => {
      const { file, ...rest } = d
      const e: Entry = { ...rest, id: o.uuid(), owner: by.owner, branchId: by.branchId, at: o.now(), state: 'waiting', ...(file ? { file: { name: file.name, type: file.type } } : {}) }
      busy.add(e.id)
      if (file) await o.vault.put(blobFile(e.id), file.bytes)
      await save(e)
      const r = await attempt(e)
      if (r.done) return { state: 'sent', result: r.result }
      if (r.error.temporary || r.error.status === 401) { told(); return { state: 'waiting', entry: e } }
      await drop(e.id)
      throw r.error
    },
    flush,
    list: async (owner: string) => (await load()).filter((e) => e.owner === owner),
    /** Entries that belong to other people who used this phone: they wait for that person. Only their number is ever shown. */
    others: async (owner: string | null) => (await load()).filter((e) => e.owner !== owner).length,
    /** After looking at a refusal: send it again as it is, or with the person's decision added. */
    retry: async (id: string, more: Record<string, unknown> = {}) => { const e = (await load()).find((x) => x.id === id); if (e) await save({ ...e, body: { ...e.body, ...more }, state: 'waiting', error: undefined }) },
    discard: drop,
    watch: (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn) } },
  }
}
export type Outbox = ReturnType<typeof createOutbox>
