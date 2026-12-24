import { useSyncExternalStore } from 'react'

/**
 * Long work that is not saved yet: bills held at the counter, a delivery half typed in. It outlives the page it was typed on, and it is kept in
 * memory only, because it can hold a patient's name: closing the tab warns, and signing out or a different person signing in forgets it.
 */
const kept = new Map<string, unknown>()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((f) => f())
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }

export const readDraft = <T,>(name: string) => kept.get(name) as T | undefined
/** Nothing, or an empty list, lets go of it. */
export function writeDraft(name: string, value: unknown) {
  if (value === undefined || value === null || (Array.isArray(value) && !value.length)) { if (!kept.delete(name)) return } else kept.set(name, value)
  tell()
}
export const forgetDrafts = () => { if (kept.size) { kept.clear(); tell() } }
export const useDraft = <T,>(name: string) => useSyncExternalStore(subscribe, () => kept.get(name) as T | undefined)

window.addEventListener('beforeunload', (e) => { if (kept.size) e.preventDefault() })
// Held bills were once kept in the browser's own store.
try { localStorage.removeItem('hms.pos.held') } catch { /* private mode */ }
