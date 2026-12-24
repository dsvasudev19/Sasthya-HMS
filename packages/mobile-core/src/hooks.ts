import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { Core } from './core'
import { ApiError } from './errors'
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

/**
 * Reads a list or a record. What was loaded last time shows at once, with its time; the server's answer replaces it. When the server cannot be reached it
 * stays, and says how old it is. A refusal (no permission, not found) clears it: what a person may no longer see must not linger.
 */
export function useData<T>(core: Core, path: string | null, o: { every?: number; save?: boolean } = {}): Loaded<T> {
  const [s, set] = useState<{ path: string | null; data: T | null; asOf: number | null; stale: boolean; error: ApiError | null; loading: boolean }>({ path, data: null, asOf: null, stale: false, error: null, loading: true })
  const alive = useRef(0)
  const save = o.save !== false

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
    const t = o.every ? setInterval(() => { if (AppState.currentState === 'active' && core.isOnline()) void load() }, o.every) : null
    return () => { alive.current++; offNet(); app.remove(); if (t) clearInterval(t) }
  }, [core, path, load, save, o.every])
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
