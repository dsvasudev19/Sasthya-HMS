import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { Core } from './core'
import { ApiError } from './errors'
import { lockAvailable, unlock } from './lock'
import type { Entry } from './outbox'

export interface Loaded<T> {
  data: T | null
  /** When the server gave what is on the screen. */
  asOf: number | null
  /** What is on the screen comes from the phone, because the server could not be reached. */
  stale: boolean
  /** Nothing to show yet. */
  loading: boolean
  /** Why there is nothing to show, or why it could not be brought up to date. */
  error: ApiError | null
  reload: () => Promise<void>
}

/** False for a screen that lies under another one: it keeps its place and its filters but asks the server for nothing until it is seen again. */
export const OnScreen = createContext(true)

/**
 * Reads a list or a record. What was loaded last time shows at once, with its time; the server's answer replaces it. When the server cannot be reached it
 * stays, and says how old it is. A refusal (no permission, not found) clears it: what a person may no longer see must not linger.
 */
export function useData<T>(core: Core, path: string | null, o: { every?: number; save?: boolean } = {}): Loaded<T> {
  const [s, set] = useState<{ path: string | null; data: T | null; asOf: number | null; stale: boolean; error: ApiError | null; loading: boolean }>({ path, data: null, asOf: null, stale: false, error: null, loading: true })
  const alive = useRef(0)
  const save = o.save !== false
  const seen = useContext(OnScreen), shown = useRef(seen)

  const load = useCallback(async () => {
    if (!path) return
    const run = alive.current, owner = core.cacheOwner()
    try {
      const data = await core.api<T>(path)
      if (run !== alive.current) return
      set({ path, data, asOf: core.client.now(), stale: false, error: null, loading: false })
      if (save) void core.cache.put(owner, path, data).catch(() => undefined) // a full phone still shows the list
    } catch (e) {
      if (run !== alive.current) return
      const error = e instanceof ApiError ? e : new ApiError(0, (e as Error).message)
      set((p) => (error.temporary ? { ...p, path, stale: p.data !== null, error, loading: false } : { path, data: null, asOf: null, stale: false, error, loading: false }))
      if (!error.temporary && save) void core.cache.clearOne(owner, path)
    }
  }, [core, path, save])

  useEffect(() => {
    const run = ++alive.current
    set({ path, data: null, asOf: null, stale: false, error: null, loading: !!path })
    if (!path) return
    let answered = false
    void load().finally(() => { answered = true })
    if (save) void core.cache.get<T>(core.cacheOwner(), path).then((c) => { if (c && run === alive.current) set((p) => (p.data !== null || (answered && !p.error?.temporary) ? p : { ...p, data: c.data, asOf: c.asOf, stale: true, loading: false })) }).catch(() => undefined)
    const offNet = core.onNet((v) => { if (v) void load() })
    const app = AppState.addEventListener('change', (x) => { if (x === 'active') void load() })
    // Something that waited on the phone has arrived: the lists it belongs in are older than it.
    let waiting = 0
    const count = () => core.outbox.list(core.owner() ?? '').then((l) => l.filter((e) => e.state === 'waiting').length)
    void count().then((n) => { waiting = n })
    const offBox = core.outbox.watch(() => void count().then((n) => { if (n < waiting && run === alive.current && shown.current) void load(); waiting = n }))
    const t = o.every ? setInterval(() => { if (shown.current && AppState.currentState === 'active' && core.isOnline()) void load() }, o.every) : null
    return () => { alive.current++; offBox(); offNet(); app.remove(); if (t) clearInterval(t) }
  }, [core, path, load, save, o.every])
  useEffect(() => { const back = seen && !shown.current; shown.current = seen; if (back) void load() }, [seen, load])
  // Between two paths the old answer must not show under the new heading, not even for one frame.
  return s.path === path ? { ...s, reload: load } : { data: null, asOf: null, stale: false, error: null, loading: true, reload: load }
}

export function useOnline(core: Core): boolean {
  const [v, set] = useState(core.isOnline())
  useEffect(() => { set(core.isOnline()); return core.onNet(set) }, [core])
  return v
}

/** What this person has saved on the phone that the hospital does not have yet, and how much belongs to others who use the phone. */
export function useWaiting(core: Core): { entries: Entry[]; others: number } {
  const [v, set] = useState<{ entries: Entry[]; others: number }>({ entries: [], others: 0 })
  useEffect(() => {
    let alive = true
    const read = async () => { const who = core.owner(); const next = { entries: who ? await core.outbox.list(who) : [], others: await core.outbox.others(who) }; if (alive) set(next) }
    void read()
    const off = core.outbox.watch(() => void read())
    return () => { alive = false; off() }
  }, [core])
  return v
}

/** One action at a time, with its error in words. Answers undefined when it failed. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const now = useRef(false)
  const run = useCallback(async <T,>(fn: () => Promise<T>, name = 'x'): Promise<T | undefined> => {
    if (now.current) return undefined // a double tap
    now.current = true; setBusy(name); setError(null)
    try { return await fn() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, (e as Error).message)); return undefined } finally { now.current = false; setBusy(null) }
  }, [])
  return { run, busy, error, clear: () => setError(null) }
}

/** How long the app may be out of sight before the phone's lock is asked for again. A glance at another app should not cost a fingerprint. */
const LOCK_AFTER_MS = 60_000
/** The optional lock in front of the app. `state` is null until it is known whether this person wants it: show nothing of theirs before then. */
export function useAppLock(core: Core, words: { prompt: string; cancel: string }) {
  const [state, set] = useState<{ on: boolean; locked: boolean; possible: boolean } | null>(null)
  const left = useRef<number | null>(null)
  useEffect(() => { void Promise.all([core.choice.get('lock'), lockAvailable()]).then(([v, possible]) => { const on = v === '1' && possible; set({ on, locked: on, possible }) }) }, [core])
  useEffect(() => {
    const s = AppState.addEventListener('change', (x) => {
      if (x === 'background') left.current = Date.now()
      if (x === 'active') { const away = left.current === null ? 0 : Math.abs(Date.now() - left.current); left.current = null; if (away > LOCK_AFTER_MS) set((p) => (p?.on ? { ...p, locked: true } : p)) }
    })
    return () => s.remove()
  }, [])
  const open = useCallback(async () => { if (await unlock(words.prompt, words.cancel)) set((p) => p && { ...p, locked: false }) }, [words.prompt, words.cancel])
  /** Turning it on or off asks for the lock itself, so that a phone left open cannot be changed by whoever picks it up. */
  const change = useCallback(async (on: boolean) => { if (!(await unlock(words.prompt, words.cancel))) return; await core.choice.set('lock', on ? '1' : null); set((p) => p && { ...p, on, locked: false }) }, [core, words.prompt, words.cancel])
  return { state, open, change }
}
