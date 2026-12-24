/** Kept on the computer and about the work or its patients, as opposed to how somebody likes the screen to look. */
const DRAFTS = /^hms\.(pos\.held|draft)/

/** Removes what a person left half done on this computer. Called when they sign out or someone else signs in. */
export function forgetDrafts(store: Pick<Storage, 'length' | 'key' | 'removeItem'> | undefined = safe()): void {
  if (!store) return
  const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => !!k && DRAFTS.test(k))
  for (const k of keys) store.removeItem(k)
}
function safe() { try { return window.localStorage } catch { return undefined } }
