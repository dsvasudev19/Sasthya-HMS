import type { useQueryClient } from '@tanstack/react-query'
import { labFlagFor } from '@hms/contracts'
import type { LabFlag, LabItem, LabLimits, LabOrder, LabVerification } from './types'

export const FLAG_CLS: Record<LabFlag, string> = {
  NORMAL: 'text-brand-700', LOW: 'text-amber-700', HIGH: 'text-amber-700', CRITICAL_LOW: 'font-bold text-red-600', CRITICAL_HIGH: 'font-bold text-red-600',
}
export const FLAG_LABEL: Record<LabFlag, string> = { NORMAL: 'Normal', LOW: 'Low', HIGH: 'High', CRITICAL_LOW: 'Critical, low', CRITICAL_HIGH: 'Critical, high' }
export const isCritical = (f: LabFlag | null) => f === 'CRITICAL_LOW' || f === 'CRITICAL_HIGH'

/** How a released report was checked, in the same words the printed report uses. */
export const VERIFICATION: Record<LabVerification, string> = {
  SECOND_PERSON: 'Checked by a second person',
  SAME_PERSON: 'Entered and verified by the same person, as this hospital allows',
  AMENDER: 'Corrected value entered and issued by the same person',
  NOT_RECORDED: 'How it was verified was not recorded',
}

export const resultOf = (i: Pick<LabItem, 'resultValue' | 'resultText'>) => i.resultValue ?? i.resultText ?? ''
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
export const drName = (n: string) => `Dr ${n.replace(/^Dr\.?\s+/i, '')}`

/** Everything on screen that shows a result, an alert or a count of either. */
export const refreshLab = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ['lab-orders', 'lab-stats', 'lab-alerts', 'lab-history', 'lab-bench', 'lab-machines', 'consult', 'patient-history', 'inbox', 'task-suggestions', 'invoices', 'collections']) void qc.invalidateQueries({ queryKey: [k] })
}

const num = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? null : Number(v))
/** The mark a number would get, by the limits copied onto the order. The server marks it again when it is saved. */
export const flagOf = (value: number, i: LabLimits) => labFlagFor(value, { refLow: num(i.refLow), refHigh: num(i.refHigh), critLow: num(i.critLow), critHigh: num(i.critHigh) })

/** How far a number moved from the last one, in per cent of the last. Null where there is nothing to compare. */
export const moved = (now: string, last?: { value: string | null; numeric: boolean; unit: string | null }, unit?: string | null) => {
  const a = Number(last?.value), b = Number(now)
  return !last?.numeric || (last.unit ?? '') !== (unit ?? '') || now.trim() === '' || !Number.isFinite(b) || !a ? null : Math.round(((b - a) / Math.abs(a)) * 100)
}

const span = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)), h = Math.floor(m / 60), d = Math.floor(h / 24); return m < 1 ? 'less than a minute' : m < 60 ? `${m} min` : h < 24 ? `${h} h${m % 60 && h < 6 ? ` ${m % 60} min` : ''}` : `${d} day${d === 1 ? '' : 's'}` }
/** Where the order stands against the time its slowest test is meant to take, counted from when the sample was taken. */
export function timing(o: Pick<LabOrder, 'status' | 'createdAt' | 'collectedAt' | 'releasedAt' | 'items'>, now = Date.now()): { text: string; late: boolean } {
  if (o.status === 'ORDERED') return { text: `Ordered ${span(now - Date.parse(o.createdAt))} ago`, late: false }
  if (!o.collectedAt || o.status === 'CANCELLED') return { text: '', late: false }
  const taken = Date.parse(o.collectedAt), due = taken + Math.max(...o.items.map((i) => i.test?.turnaroundHours ?? 24)) * 3_600_000
  if (o.status === 'RELEASED') { const end = o.releasedAt ? Date.parse(o.releasedAt) : null; return { text: end ? `Reported in ${span(end - taken)}` : '', late: !!end && end > due } }
  return now > due ? { text: `Late by ${span(now - due)}`, late: true } : { text: `Due in ${span(due - now)}`, late: false }
}
