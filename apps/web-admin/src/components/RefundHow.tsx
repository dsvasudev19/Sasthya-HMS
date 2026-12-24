import { useState } from 'react'
import { ApiError } from '../lib/api'
import { rupees } from '../lib/format'
import { inWords, TENDERS, type Tender } from '../lib/money'
import type { InvoicePayment } from '../lib/types'
import Select from './Select'
import { Field, inputCls } from './ui'

/** What is left on a bill of each way it was paid, after earlier refunds: the ways it can go back without a question. */
export function paidWays(inv: { payments: InvoicePayment[]; refunds: { amountPaise: number; method: string; kind: string }[] }) {
  const left: Record<string, number> = {}
  let deposit = 0, uncleared = 0
  for (const p of inv.payments) { if (p.kind === 'ADVANCE') deposit += p.amountPaise; else left[p.method] = (left[p.method] ?? 0) + p.amountPaise; if (p.chequeStatus === 'PENDING') uncleared += p.amountPaise }
  for (const r of inv.refunds) { if (r.kind === 'TO_ADVANCE') deposit -= r.amountPaise; else left[r.method] = (left[r.method] ?? 0) - r.amountPaise }
  for (const k of Object.keys(left)) if (left[k]! <= 0) delete left[k]
  return { left, deposit: Math.max(0, deposit), uncleared }
}
export type PaidWays = ReturnType<typeof paidWays>

/**
 * How money goes back: the way it was paid unless there is a reason, onto the deposit when it came from one, and never quietly while a cheque
 * is still with the bank. Starts on the way that needs no explaining.
 */
export function useRefundHow(ways: PaidWays | undefined, amountPaise: number, error: Error | null) {
  const [picked, setPicked] = useState<Tender | 'ADVANCE' | null>(null)
  const [why, setWhy] = useState('')
  const [knows, setKnows] = useState(false)
  const largest = Object.entries(ways?.left ?? {}).filter(([k]) => k !== 'INSURANCE').sort((a, b) => b[1] - a[1])[0]?.[0] as Tender | undefined
  const method = picked ?? (ways && ways.deposit > 0 && ways.deposit >= (ways.left[largest ?? ''] ?? 0) ? 'ADVANCE' : largest ?? 'CASH')
  const code = error instanceof ApiError ? error.code : undefined
  const other = method !== 'ADVANCE' && !!ways && (amountPaise > (ways.left[method] ?? 0) || code === 'OTHER_METHOD')
  const cheque = (ways?.uncleared ?? 0) > 0 || code === 'CHEQUE_NOT_CLEARED'
  return {
    ways, method, setMethod: setPicked, why, setWhy, knows, setKnows, other, cheque,
    ready: (!other || why.trim().length >= 5) && (!cheque || knows),
    fields: { otherMethodReason: other ? why.trim() : undefined, unclearedOk: cheque && knows ? true : undefined },
  }
}
export type RefundHow = ReturnType<typeof useRefundHow>

export function RefundHowFields({ h, label = 'Return it by' }: { h: RefundHow; label?: string }) {
  const w = h.ways
  const paid = w ? [...Object.entries(w.left).map(([k, v]) => `${rupees(v)} by ${inWords(k)}`), ...(w.deposit > 0 ? [`${rupees(w.deposit)} from a deposit`] : [])].join(', ') : ''
  return (
    <div className="space-y-3">
      <Field label={label}><Select value={h.method} onChange={h.setMethod} ariaLabel={label} options={[...(w && w.deposit > 0 ? [{ value: 'ADVANCE' as const, label: 'Back onto the deposit' }] : []), ...TENDERS]} /></Field>
      {paid && <p className="text-xs text-muted">Paid: {paid}.</p>}
      {h.other && <Field label="Why it is returned another way"><input className={inputCls} maxLength={200} value={h.why} onChange={(e) => h.setWhy(e.target.value)} placeholder="Card machine is down, card has expired" /></Field>}
      {h.cheque && <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200"><input type="checkbox" className="mt-0.5 size-4" checked={h.knows} onChange={(e) => h.setKnows(e.target.checked)} /><span>A cheque{w?.uncleared ? ` for ${rupees(w.uncleared)}` : ''} has not cleared yet. If it comes back unpaid, this refund is lost. Refund anyway.</span></label>}
    </div>
  )
}
