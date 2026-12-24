import { useSyncExternalStore } from 'react'

/**
 * Work that is not saved yet: a delivery half typed in, a ward note, a discharge. It outlives the page it was typed on, so looking at another tab or
 * patient loses nothing. In memory only, because it can hold a patient's name: closing the tab warns, and signing out or a different person signing
 * in forgets it. The notes of a visit are kept by visitDraft, which also sends them to the server.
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
export const useDraft = <T,>(name: string) => useSyncExternalStore(subscribe, () => kept.get(name) as T | undefined)
/** Like useState for a form, under a name that says which form and which record. Setting it to `empty` lets go of it. */
export function useTyped<T>(name: string, empty: T): [T, (v: T) => void] {
  return [useDraft<T>(name) ?? empty, (v) => writeDraft(name, v === empty ? undefined : v)]
}

/** What earlier versions kept on the computer, as opposed to how somebody likes the screen to look. */
const STORED = /^hms\.(pos\.held|draft)/
/** Lets go of everything a person left half done. Called when they sign out or someone else signs in. */
export function forgetDrafts(store: Pick<Storage, 'length' | 'key' | 'removeItem'> | undefined = safe()): void {
  if (kept.size) { kept.clear(); tell() }
  if (!store) return
  const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => !!k && STORED.test(k))
  for (const k of keys) store.removeItem(k)
}
function safe() { try { return window.localStorage } catch { return undefined } }

if (typeof window !== 'undefined') window.addEventListener('beforeunload', (e) => { if (kept.size) e.preventDefault() })
