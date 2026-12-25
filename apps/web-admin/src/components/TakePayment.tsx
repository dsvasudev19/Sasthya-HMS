import { useState } from 'react'
import clsx from 'clsx'
import { Banknote, Building2, CreditCard, FileCheck2, Plus, Smartphone, Trash2, Wallet, type LucideIcon } from 'lucide-react'
import { rupees } from '../lib/format'
import { inWords, onlyAmount, paiseOf, TENDERS, type Tender } from '../lib/money'
import { Button, Field, inputCls } from './ui'

const ICON: Record<Tender, LucideIcon> = { CASH: Banknote, UPI: Smartphone, CARD: CreditCard, BANK_TRANSFER: Building2, CHEQUE: FileCheck2 }
export const REFERENCE: Record<Tender, string> = { CASH: '', UPI: 'UPI reference', CARD: 'Last 4 digits or slip number', BANK_TRANSFER: 'NEFT or RTGS reference', CHEQUE: 'Cheque number and bank' }
export interface Paid { amountPaise: number; method: Tender | 'ADVANCE'; reference?: string }

/** How the money came, as buttons, none of them chosen beforehand: a payment booked as cash that came by UPI is only found at the end of the day. */
export function TenderPick({ value, onChange, label = 'How they pay', more, wide, only }: { value: Tender | null; onChange: (t: Tender) => void; label?: string; /** A further choice beside the ways of paying. */ more?: { on: boolean; label: string; onPick: () => void }; /** All in one row, for a wide form. */ wide?: boolean; /** The ways this place can take. */ only?: Tender[] }) {
  const cls = (on: boolean) => clsx('flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-surface')
  return (
    <Field label={label} group>
      <div className={clsx('grid grid-cols-2 gap-2', wide && 'sm:grid-cols-3')}>
        {TENDERS.filter((t) => !only || only.includes(t.value)).map((t) => { const Icon = ICON[t.value]; return <button key={t.value} type="button" aria-pressed={value === t.value} onClick={() => onChange(t.value)} className={cls(value === t.value)}><Icon size={16} />{t.label}</button> })}
        {more && <button type="button" aria-pressed={more.on} onClick={more.onPick} className={cls(more.on)}>{more.label}</button>}
      </div>
    </Field>
  )
}

interface Row { amount: string; method: Tender | null; reference: string }
/** Takes what is due in two presses: how it was paid, then Take. An amount can be typed for a part payment, and one visit can be paid in several ways. */
export default function TakePayment({ duePaise, onDepositPaise = 0, busy, onTake }: { duePaise: number; /** Unused on the patient's deposits. */ onDepositPaise?: number; busy: boolean; onTake: (p: Paid[]) => void }) {
  const [rows, setRows] = useState<Row[]>([{ amount: String(duePaise / 100), method: null, reference: '' }])
  const set = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const sum = rows.reduce((a, r) => a + paiseOf(r.amount), 0), split = rows.length > 1
  const ready = rows.every((r) => r.method && paiseOf(r.amount) > 0) && sum <= duePaise
  const take = () => { if (ready && !busy) onTake(rows.map((r) => ({ amountPaise: paiseOf(r.amount), method: r.method!, reference: r.reference.trim() || undefined }))) }
  const useDeposit = Math.min(duePaise, onDepositPaise)
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); take() }}>
      {useDeposit > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-brand-50 p-3 text-sm ring-1 ring-brand-200">
          <Wallet className="shrink-0 text-brand-700" size={18} /><p className="min-w-0 flex-1"><b>{rupees(onDepositPaise)}</b> is unused on this patient’s deposits.</p>
          <Button type="button" size="sm" onClick={() => onTake([{ amountPaise: useDeposit, method: 'ADVANCE' }])}>Use {rupees(useDeposit)}</Button>
        </div>
      )}
      {rows.map((r, i) => (
        <div key={i} className={clsx('space-y-3', split && 'rounded-xl p-3 ring-1 ring-line')}>
          <div className="flex items-end gap-2">
            <Field label={split ? `Amount ${i + 1} (₹)` : 'Amount (₹)'} className="flex-1"><input className={`${inputCls} text-lg font-semibold tabular-nums`} inputMode="decimal" value={r.amount} onFocus={(e) => e.target.select()} onChange={(e) => set(i, { amount: onlyAmount(e.target.value) })} /></Field>
            {split && <button type="button" aria-label={`Take out amount ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))} className="mb-1 rounded-lg p-2.5 text-muted outline-none hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200"><Trash2 size={16} /></button>}
          </div>
          <TenderPick value={r.method} onChange={(method) => set(i, { method })} />
          {r.method && r.method !== 'CASH' && <Field label={`${REFERENCE[r.method]} (optional)`}><input className={inputCls} maxLength={80} value={r.reference} onChange={(e) => set(i, { reference: e.target.value })} /></Field>}
          {r.method === 'CHEQUE' && <p className="text-xs text-muted">The bill is marked paid now. When the bank answers, mark the cheque under Billing, To follow up.</p>}
        </div>
      ))}
      {sum > duePaise && <p role="alert" className="text-sm text-red-600">Only {rupees(duePaise)} is due.</p>}
      <Button type="submit" className="w-full" disabled={!ready || busy}>{busy ? 'Saving…' : !rows.every((r) => r.method) ? 'Choose how they pay' : `Take ${rupees(sum)}${split ? '' : ` by ${inWords(rows[0]!.method!)}`}`}</Button>
      <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
        {rows.length < 4 && <button type="button" className="inline-flex items-center gap-1 rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-400" onClick={() => setRows([...rows, { amount: sum < duePaise ? String((duePaise - sum) / 100) : '', method: null, reference: '' }])}><Plus size={13} /> Paid in more than one way</button>}
        {ready && sum < duePaise && <span>{rupees(duePaise - sum)} stays due.</span>}
      </div>
    </form>
  )
}
