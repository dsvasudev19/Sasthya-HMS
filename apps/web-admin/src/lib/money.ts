import { useMutation } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { api, ApiError, session } from './api'

/** What someone typed, in paise. Nothing typed is zero. */
export const paiseOf = (text: string) => Math.round(Number(text || 0) * 100)
export const onlyAmount = (text: string) => { const [a = '', ...rest] = text.replace(/[^\d.]/g, '').split('.'); return rest.length ? `${a}.${rest.join('').slice(0, 2)}` : a }

export const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', CHEQUE: 'Cheque', BANK_TRANSFER: 'Bank transfer', INSURANCE: 'Insurance', ADVANCE: 'Deposit' }
export const methodLabel = (m: string) => METHOD_LABEL[m] ?? m
/** Inside a sentence: "by cash", "by UPI". */
export const inWords = (m: string) => (m === 'UPI' ? 'UPI' : methodLabel(m).toLowerCase())
export type Tender = 'CASH' | 'UPI' | 'CARD' | 'CHEQUE' | 'BANK_TRANSFER'
export const TENDERS: { value: Tender; label: string }[] = (['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CHEQUE'] as const).map((value) => ({ value, label: METHOD_LABEL[value]! }))

/** What a bill still needs. Money already paid and the value of returned medicines both count. */
export const dueOf = (i: { totalPaise: number; paidPaise: number; creditedPaise?: number; status?: string }) => (i.status === 'VOID' || i.status === 'REFUNDED' ? 0 : Math.max(0, i.totalPaise - i.paidPaise - (i.creditedPaise ?? 0)))

/**
 * One request that moves money or stock, exactly as it was sent. When no answer comes back nobody knows whether it was saved, so it is kept
 * here with its key and can only be sent again as it is: the server then either does it once or gives the answer it gave the first time.
 * In memory only, because it can hold a patient's name; the page warns before it is closed.
 */
export interface Sent { scope: string; label: string; method: string; path: string; body: string; key: string; branch: string | null; at: number }

let unsure: readonly Sent[] = []
let owners: readonly string[] = []
let sending = 0
let user: string | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((f) => f())
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
const drop = (s: Sent) => { if (unsure.includes(s)) { unsure = unsure.filter((x) => x !== s); tell() } }

window.addEventListener('beforeunload', (e) => { if (unsure.length || sending) e.preventDefault() })

/** A request belongs to the person who made it. Somebody else signing in here cannot send it again, so it is not offered to them. */
export const moneyUser = (id: string) => { if (user !== id) { user = id; if (unsure.length) { unsure = []; tell() } } }

/** The server did not say yes or no: the line dropped, it stopped, or something in between answered for it. */
export class NotConfirmed extends Error {}

async function deliver<R>(s: Sent): Promise<R> {
  const again = unsure.includes(s)
  sending++
  try {
    const r = await api<R>(s.path, { method: s.method, body: s.body, headers: { 'idempotency-key': s.key, ...(s.branch ? { 'x-branch-id': s.branch } : {}) }, signal: AbortSignal.timeout(45_000) })
    drop(s)
    return r
  } catch (e) {
    // A clear refusal means nothing was saved. Being asked to sign in or to slow down says nothing about the first try, so that one is kept.
    const refused = e instanceof ApiError && (e.status < 500 || (e.status === 503 && !!e.body)) && !(again && [401, 408, 429].includes(e.status))
    if (refused) { drop(s); throw e }
    if (!again) { unsure = [...unsure, s]; tell() }
    throw new NotConfirmed('No answer came back')
  } finally { sending-- }
}

const RETRY = Symbol('retry')
type Ask<V> = { v: V } | typeof RETRY

export interface MoneySend { unsure: boolean; isPending: boolean; error: Error | null; retry: () => void; forget: () => void }

/**
 * Sends something that moves money or stock. Every press is one action with one key, used again when it is sent again. While an earlier send
 * has not been confirmed, nothing else can be sent from this place: `send` repeats that one, even if the form says something new by now.
 */
export function useMoney<R, V = void>(o: { /** Which form this is, with the record it works on. */ scope: string; /** For the notice when no answer came: "Payment of ₹500". */ label: string | ((v: V) => string); path: string | ((v: V) => string); body?: (v: V) => unknown; onSuccess?: (r: R) => void }) {
  const { scope } = o
  const pending = useSyncExternalStore(subscribe, () => unsure.find((s) => s.scope === scope) ?? null)
  useEffect(() => { owners = [...owners, scope]; tell(); return () => { const i = owners.indexOf(scope); owners = owners.filter((_, j) => j !== i); tell() } }, [scope])
  const busy = useRef(false)
  const m = useMutation<R, Error, Ask<V>>({
    networkMode: 'always', // never parked until the line is back and then sent by itself
    mutationFn: async (a) => {
      const kept = unsure.find((s) => s.scope === scope)
      if (kept) return deliver<R>(kept)
      if (a === RETRY) throw new Error('This has been settled. Look at the list again.')
      const pick = <T,>(x: T | ((v: V) => T)) => (typeof x === 'function' ? (x as (v: V) => T)(a.v) : x)
      return deliver<R>({ scope, label: pick(o.label), method: 'POST', path: pick(o.path), body: JSON.stringify(o.body?.(a.v) ?? {}), key: crypto.randomUUID(), branch: session.branch(), at: Date.now() })
    },
    onSuccess: (r) => o.onSuccess?.(r),
    onSettled: () => { busy.current = false },
  })
  const { mutate, reset } = m
  // Two presses in the same moment are one press.
  const go = useCallback((a: Ask<V>) => { if (busy.current) return; busy.current = true; mutate(a) }, [mutate])
  return {
    send: useCallback((v: V) => go({ v }), [go]), retry: useCallback(() => go(RETRY), [go]), forget: useCallback(() => { const s = unsure.find((x) => x.scope === scope); if (s) drop(s); reset() }, [scope, reset]), reset,
    unsure: !!pending, isPending: m.isPending, isSuccess: m.isSuccess, data: m.data, error: m.error instanceof NotConfirmed ? null : m.error,
  }
}

/** Unconfirmed sends whose form is no longer on screen. */
let orphans: readonly Sent[] = []
const orphanList = () => { const next = unsure.filter((s) => !owners.includes(s.scope)); if (next.length !== orphans.length || next.some((s, i) => s !== orphans[i])) orphans = next; return orphans }
export const useOrphans = () => useSyncExternalStore(subscribe, orphanList)
export const sendAgain = (s: Sent) => deliver<unknown>(s)
export const forgetSent = drop
