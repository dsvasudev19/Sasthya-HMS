/** A half-filled form, kept while the console is open and forgotten when the operator signs out. Never written to the computer. */
const kept = new Map<string, unknown>()
export const draft = { read: <T,>(k: string) => kept.get(k) as T | undefined, write: (k: string, v: unknown) => { if (v === null) kept.delete(k); else kept.set(k, v) } }
export const forgetDrafts = () => kept.clear()
