import clsx from 'clsx'
import { Problem, Pill } from '../../../components/States'
import { Button, inputCls } from '../../../components/ui'
import { openFile } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { FileText } from 'lucide-react'
import { useState } from 'react'

export interface Line { id: string; kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER'; code: string; label: string; amountPaise: number; source: 'RULE' | 'SALARY' | 'MANUAL' | 'ARREARS'; reason: string | null; forPeriod: string | null }
export interface Slip { id: string; identityId: string; name: string; employeeNo: string; designation: string | null; period: string; daysInMonth: number; employedHalfDays: number; countedHalfDays: number; paidHalfDays: number; dayCounts: Record<string, number>; daysBy: string | null; daysNote: string | null; grossPaise: number; wagesPaise: number; deductionsPaise: number; netPaise: number; employerPaise: number; payMode: string; accountLast4: string | null; flags: { text: string; stop?: boolean }[]; lines: Line[] }
export const RUN: Record<string, [string, string]> = { DRAFT: ['Draft', 'bg-amber-100 text-amber-800'], CHECKED: ['Waiting for approval', 'bg-sky-100 text-sky-800'], APPROVED: ['Approved, to be paid', 'bg-violet-100 text-violet-800'], LOCKED: ['Paid', 'bg-emerald-100 text-emerald-800'], CANCELLED: ['Cancelled', 'bg-slate-100 text-slate-700'] }
export const RunPill = ({ status }: { status: string }) => <Pill className={RUN[status]![1]}>{RUN[status]![0]}</Pill>
export const month = (p: string) => new Date(`${p}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
export const days = (half: number) => `${half / 2}`
export const PAY_MODE: Record<string, string> = { BANK: 'Bank transfer', CHEQUE: 'Cheque', CASH: 'Cash' }

const Col = ({ title, list, total, sum, onRemove }: { title: string; list: Line[]; total: string; sum: number; onRemove?: (l: Line) => void }) => (
  <div className="flex flex-col rounded-xl p-4 ring-1 ring-line"><h3 className="mb-2 font-semibold">{title}</h3>
    <ul className="flex-1 space-y-1.5">{list.map((l) => <li key={l.id} className="flex items-start gap-3"><span className="min-w-0 flex-1">{l.label}{l.reason && <span className="block text-xs text-muted">{l.reason}</span>}{onRemove && l.source === 'MANUAL' && <button type="button" onClick={() => onRemove(l)} className="text-xs font-semibold text-red-700 hover:underline">Remove</button>}</span><span className="tabular-nums">{rupees(l.amountPaise)}</span></li>)}{!list.length && <li className="text-muted">None</li>}</ul>
    <p className="mt-3 flex justify-between gap-3 border-t border-line pt-2 font-semibold"><span>{total}</span><span className="tabular-nums">{rupees(sum)}</span></p></div>
)

/** Earnings on one side, deductions on the other, as on the printed payslip. */
export function SlipLines({ s, onRemove }: { s: Pick<Slip, 'lines' | 'grossPaise' | 'deductionsPaise' | 'netPaise' | 'employerPaise'>; onRemove?: (l: Line) => void }) {
  const list = (kind: Line['kind']) => s.lines.filter((l) => l.kind === kind)
  return (
    <div className="space-y-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2"><Col title="Earnings" list={list('EARNING')} onRemove={onRemove} total="Gross pay" sum={s.grossPaise} /><Col title="Deductions" list={list('DEDUCTION')} onRemove={onRemove} total="Total deductions" sum={s.deductionsPaise} /></div>
      <p className="flex justify-between rounded-xl bg-brand-50 px-4 py-3 text-base font-semibold text-brand-900"><span>Net pay</span><span className="tabular-nums">{rupees(s.netPaise)}</span></p>
      {list('EMPLOYER').length > 0 && <details className="rounded-xl px-4 py-3 ring-1 ring-line"><summary className="cursor-pointer font-medium">Paid by the hospital on top: {rupees(s.employerPaise)}</summary><ul className="mt-2 space-y-1.5">{list('EMPLOYER').map((l) => <li key={l.id} className="flex justify-between gap-3"><span>{l.label}</span><span className="tabular-nums">{rupees(l.amountPaise)}</span></li>)}</ul></details>}
    </div>
  )
}

export function OpenPdf({ path, children = 'Payslip', size = 'sm' }: { path: string; children?: string; size?: 'sm' | 'md' }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<Error | null>(null)
  return <span className="inline-flex flex-wrap items-center gap-2"><Button type="button" size={size} variant="ghost" disabled={busy} onClick={() => { setBusy(true); setError(null); openFile(path).catch(setError).finally(() => setBusy(false)) }}><FileText size={14} /> {children}</Button><Problem error={error} /></span>
}

/** A number shown in rupees or per cent and kept in hundredths. The text stays as typed until it can be read. */
export function Hundredths({ value, onChange, label, suffix, className }: { value: number; onChange: (v: number) => void; label?: string; suffix?: string; className?: string }) {
  const [text, setText] = useState(String(value / 100))
  const shown = Math.round(Number(text) * 100) === value ? text : String(value / 100)
  return <span className={clsx('relative block', className)}><input className={clsx(inputCls, suffix && '!pr-9')} inputMode="decimal" aria-label={label} value={shown} onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ''); if (/^\d*\.?\d{0,2}$/.test(v)) { setText(v); onChange(Math.round(Number(v || 0) * 100)) } }} />{suffix && <span className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center text-sm text-muted">{suffix}</span>}</span>
}
