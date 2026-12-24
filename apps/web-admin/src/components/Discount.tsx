import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { Button, Field, inputCls } from './ui'

export interface Approval { id: string; status: 'PENDING' | 'APPROVED' | 'REFUSED' | 'CANCELLED' | 'USED'; expired: boolean; subtotalPaise: number; discountPaise: number; patientId: string | null; decidedByName: string | null; decisionNote: string | null; requestedAt: string }
/** Rounded the way the server does it, so both agree on whether a limit is passed. */
export const percentOff = (off: number, of: number) => (of > 0 ? Math.round((off / of) * 10_000) / 100 : 0)

/**
 * A discount on the bill being made: it needs a reason, and above the giver's own limit somebody else has to agree from their own screen.
 * `subtotalPaise` and `offPaise` include prices typed below the price list. The server decides; this only asks for what it will ask for.
 */
export function useDiscount({ context, subtotalPaise, offPaise, freeLine = false, patientId, customerName }: { context: 'BILL' | 'POS' | 'IPD'; subtotalPaise: number; offPaise: number; freeLine?: boolean; patientId?: string; customerName?: string }) {
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  const [askId, setAskId] = useState<string | null>(null)
  const given = offPaise > 0 || freeLine
  const limits = useQuery({ queryKey: ['settings', 'money'], queryFn: () => api<{ myCeiling: number }>('/settings/money'), enabled: given })
  const ask = useQuery({ queryKey: ['discount-approval', askId], queryFn: () => api<Approval>(`/billing/discount-approvals/${askId}`), enabled: !!askId, refetchInterval: (q) => (q.state.data && (q.state.data.status !== 'PENDING' || q.state.data.expired) ? false : 3000), refetchIntervalInBackground: true })
  const request = useMutation({
    mutationFn: () => api<{ id: string }>('/billing/discount-approvals', { method: 'POST', body: JSON.stringify({ context, patientId, customerName: customerName || undefined, subtotalPaise, discountPaise: offPaise, reason: freeLine ? `An item at no charge. ${reason.trim()}` : reason.trim() }) }),
    onSuccess: (r) => setAskId(r.id),
  })
  const withdraw = useMutation({ mutationFn: () => api(`/billing/discount-approvals/${askId}/cancel`, { method: 'POST' }), onSettled: () => setAskId(null) })
  const percent = freeLine ? 100 : percentOff(offPaise, subtotalPaise)
  const ceiling = limits.data?.myCeiling
  const over = given && ceiling !== undefined && percent > ceiling
  const a = ask.data
  // An approval is for this much on a bill at least this large. A bigger discount or a smaller bill needs a new one.
  const covers = !!a && offPaise <= a.discountPaise && offPaise * a.subtotalPaise <= a.discountPaise * subtotalPaise && (a.patientId === null || a.patientId === (patientId ?? null))
  const approved = !!a && a.status === 'APPROVED' && !a.expired && covers
  return {
    given, over, percent, ceiling, reason, setReason, ask: askId ? a : undefined, covers, approved, request, withdraw,
    ready: !given || (reason.trim().length >= 3 && (!over || approved)),
    missing: !given ? null : reason.trim().length < 3 ? 'Say why the discount is given' : over && !approved ? (a?.status === 'PENDING' && !a.expired && covers ? 'Waiting for approval of the discount' : 'This discount needs approval first') : null,
    body: given ? { discountReason: reason.trim(), discountApprovalId: over && approved ? askId! : undefined } : {},
    /** The bill was refused over its discount: what we know about limits and the approval is out of date. */
    recheck: () => { void qc.invalidateQueries({ queryKey: ['settings', 'money'] }); void qc.invalidateQueries({ queryKey: ['discount-approval'] }) },
    clear: () => { setReason(''); setAskId(null); request.reset() },
  }
}
export type DiscountState = ReturnType<typeof useDiscount>

export function DiscountPanel({ d, offPaise, note }: { d: DiscountState; offPaise: number; /** Why this counts as a discount when nobody typed one. */ note?: string }) {
  if (!d.given) return null
  const a = d.ask, err = (d.request.error ?? d.withdraw.error) as Error | null
  const waiting = a?.status === 'PENDING' && !a.expired
  return (
    <div className="space-y-2.5 rounded-xl bg-surface p-3 text-sm ring-1 ring-line">
      {note && <p className="text-xs text-muted">{note}</p>}
      <Field label="Why the discount is given"><input className={inputCls} maxLength={200} value={d.reason} disabled={waiting || d.approved} onChange={(e) => d.setReason(e.target.value)} placeholder="Staff family, camp patient, doctor's request" /></Field>
      {d.over && (
        <div role="status" className="space-y-2">
          {d.approved && a ? <p className="rounded-lg bg-brand-100 px-3 py-2 font-semibold text-brand-800">{a.decidedByName ?? 'An approver'} agreed to {rupees(a.discountPaise)} off.</p>
            : waiting && d.covers ? <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200"><span className="min-w-0 flex-1">Waiting for someone who approves discounts. Keep this bill open.</span><button type="button" className="text-xs font-semibold underline underline-offset-2" onClick={() => d.withdraw.mutate()}>Withdraw</button></div>
              : <>
                <p>{d.percent >= 100 && offPaise === 0 ? 'An item is billed at no charge.' : `This is ${d.percent}% off.`} You can give up to {d.ceiling}% by yourself, so someone who approves discounts has to agree.</p>
                {a?.status === 'REFUSED' && <p className="text-red-700">{a.decidedByName ?? 'The approver'} said no{a.decisionNote ? `: ${a.decisionNote}` : '.'}</p>}
                {a && !d.covers && a.status !== 'REFUSED' && <p className="text-amber-800">The bill has changed since you asked. Ask again.</p>}
                {a && (a.expired || a.status === 'USED') && d.covers && <p className="text-amber-800">The earlier approval has run out. Ask again.</p>}
                <Button type="button" variant="ghost" disabled={d.reason.trim().length < 3 || d.request.isPending} onClick={() => d.request.mutate()}>{d.request.isPending ? 'Asking…' : 'Ask for approval'}</Button>
              </>}
        </div>
      )}
      {err && <p role="alert" className="text-red-600">{err.message}</p>}
    </div>
  )
}
