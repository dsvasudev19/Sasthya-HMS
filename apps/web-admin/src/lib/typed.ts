import { useState } from 'react'

/** What was typed and not saved yet, kept in memory while the app is open, so that looking at another tab or patient loses nothing. Never on the device; gone at sign-out and with the page. */
const store = new Map<string, unknown>()
export const forgetTyped = () => store.clear()

/** Like useState for a form, under a key that names the form and the record. Setting it to `empty` forgets it. */
export function useTyped<T>(key: string, empty: T): [T, (v: T) => void] {
  const [, draw] = useState(0)
  return [(store.get(key) as T | undefined) ?? empty, (v) => { if (v === empty) store.delete(key); else store.set(key, v); draw((n) => n + 1) }]
}
