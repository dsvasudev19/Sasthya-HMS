import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Minus, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { onlyAmount, useMoney } from '../lib/money'
import { useAsk } from './Ask'
import { Hold, MoneyNotice } from './Money'
import Select from './Select'
import { LoadError, Loading, Problem } from './States'
import { Button, inputCls, Modal } from './ui'

export interface ChargeItem { id: string; name: string; category: string; pricePaise: number }
/** One thing done: from the price list, or in the biller's own words with a price. */
export interface Line { feeItemId?: string; description?: string; unitPaise?: number; quantity: number }
export interface CareCharge { id: string; feeItemId: string | null; description: string; quantity: number; unitPaise: number; status: 'PENDING' | 'BILLED' | 'WAIVED' | 'MOVED'; reason: string | null; invoice?: { id: string; invoiceNo: string } | null }
export interface CareCharges { charges: CareCharge[]; pendingPaise: number; noCharge: { reason: string } | null }

const CATEGORY: Record<string, string> = { EMERGENCY: 'Emergency', THEATRE: 'Operation theatre', WARD: 'Ward and nursing', PROCEDURE: 'Procedure', CONSUMABLE: 'Consumable', OTHER: 'Other' }
export const useChargeItems = () => useQuery({ queryKey: ['charge-items'], queryFn: () => api<ChargeItem[]>('/charge-items'), staleTime: 60_000 })
const paise = (s: string) => Math.round(Number(s || 0) * 100)

function Quantity({ value, onChange, label, disabled }: { value: number; onChange: (n: number) => void; label: string; disabled?: boolean }) {
  const btn = 'grid size-8 place-items-center rounded-lg ring-1 ring-line outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-40'
  return (
    <span className="inline-flex items-center gap-1.5">
      <button type="button" className={btn} aria-label={`One less ${label}`} disabled={disabled || value <= 1} onClick={() => onChange(value - 1)}><Minus size={13} /></button>
      <span className="min-w-6 text-center text-sm font-semibold" aria-live="polite">{value}</span>
      <button type="button" className={btn} aria-label={`One more ${label}`} disabled={disabled || value >= 1000} onClick={() => onChange(value + 1)}><Plus size={13} /></button>
    </span>
  )
}

/**
 * Builds a list of what was done, from the hospital's price list. Someone who makes bills can also write in something that is not on it.
 * `taken` are items already noted, which are changed in number instead of added again.
 */
export function ChargePicker({ lines, onChange, taken = [], first = [] }: { lines: Line[]; onChange: (l: Line[]) => void; taken?: string[]; /** Categories to list first. */ first?: string[] }) {
  const { can } = useAuth()
  const items = useChargeItems()
  const [own, setOwn] = useState<{ description: string; rupees: string } | null>(null)
  if (items.isLoading) return <Loading>Loading the price list…</Loading>
  if (items.error) return <LoadError error={items.error} retry={() => void items.refetch()} what="The price list" />
  const list = items.data ?? [], used = new Set([...taken, ...lines.map((l) => l.feeItemId)])
  const rank = (c: string) => { const i = first.indexOf(c); return i < 0 ? 9 : i }
  const free = list.filter((i) => !used.has(i.id) && i.pricePaise > 0).sort((a, b) => rank(a.category) - rank(b.category) || a.name.localeCompare(b.name))
  const unpriced = list.filter((i) => i.pricePaise === 0)
  const priceOf = (l: Line) => l.unitPaise ?? list.find((i) => i.id === l.feeItemId)?.pricePaise ?? 0
  // The same words as an item on the list would be billed at a price of their own.
  const onList = !!own && list.some((i) => i.name.trim().toLowerCase() === own.description.trim().toLowerCase())
  const total = lines.reduce((a, l) => a + l.quantity * priceOf(l), 0)
  return (
    <div className="space-y-3 text-sm">
      {lines.length > 0 && (
        <ul className="divide-y divide-line rounded-xl ring-1 ring-line">
          {lines.map((l, i) => {
            const name = l.description ?? list.find((x) => x.id === l.feeItemId)?.name ?? 'Charge'
            return (
              <li key={l.feeItemId ?? `own-${i}`} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <span className="min-w-32 flex-1 font-medium">{name}</span>
                <Quantity value={l.quantity} label={name} onChange={(quantity) => onChange(lines.map((x, j) => (j === i ? { ...x, quantity } : x)))} />
                <span className="w-24 text-right">{rupees(l.quantity * priceOf(l))}</span>
                <button type="button" className="rounded-full p-1.5 text-muted outline-none hover:bg-red-50 hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`Remove ${name}`} onClick={() => onChange(lines.filter((_, j) => j !== i))}><X size={15} /></button>
              </li>
            )
          })}
          <li className="flex justify-between bg-surface px-3 py-2 font-semibold"><span>Total</span><span>{rupees(total)}</span></li>
        </ul>
      )}
      {free.length > 0 && <Select value="" ariaLabel="Add from the price list" placeholder="Add from the price list" onChange={(feeItemId) => onChange([...lines, { feeItemId, quantity: 1 }])} options={free.map((i) => ({ value: i.id, label: i.name, hint: `${rupees(i.pricePaise)} · ${CATEGORY[i.category] ?? i.category}` }))} />}
      {can('billing:write') && (own ? (
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${inputCls} min-w-40 flex-1`} autoFocus aria-label="What is charged" placeholder="What is charged" maxLength={160} value={own.description} onChange={(e) => setOwn({ ...own, description: e.target.value })} />
          <input className={`${inputCls} !w-28`} inputMode="decimal" aria-label="Price in rupees" placeholder="₹" value={own.rupees} onChange={(e) => setOwn({ ...own, rupees: onlyAmount(e.target.value) })} />
          <Button type="button" variant="ghost" disabled={onList || own.description.trim().length < 2 || !(paise(own.rupees) > 0)} onClick={() => { onChange([...lines, { description: own.description.trim(), unitPaise: paise(own.rupees), quantity: 1 }]); setOwn(null) }}>Add</Button>
          <button type="button" className="rounded-full p-1.5 text-muted hover:text-ink" aria-label="Do not add" onClick={() => setOwn(null)}><X size={15} /></button>
          {onList && <p className="w-full text-xs text-amber-700">This is on the price list. Pick it from the list above, so that it has the hospital's price.</p>}
        </div>
      ) : <button type="button" className="rounded-md text-xs font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => setOwn({ description: '', rupees: '' })}>+ Something that is not on the price list</button>)}
      {free.length === 0 && lines.length === 0 && !own && <p className="rounded-xl bg-surface px-3 py-2 text-muted">{taken.length ? 'Everything on the price list is already noted.' : 'No item on the price list has a price yet.'}{!taken.length && (can('billing:close') ? <> <Link to="/settings?tab=prices" className="font-semibold text-brand-700 hover:underline">Set the prices</Link></> : ' Ask your administrator to set them in Settings, under Price list.')}</p>}
      {unpriced.length > 0 && free.length > 0 && can('billing:close') && <p className="text-xs text-muted">{unpriced.length} more {unpriced.length === 1 ? 'item has' : 'items have'} no price yet. <Link to="/settings?tab=prices" className="font-semibold text-brand-700 hover:underline">Set them</Link></p>}
    </div>
  )
}

/** Charge something, or say why not: one of the two has to be answered before care is closed. */
export interface Decision { lines: Line[]; none: boolean; reason: string }
export const undecided: Decision = { lines: [], none: false, reason: '' }
export const decisionBody = (d: Decision) => (d.none ? { noChargeReason: d.reason.trim() } : d.lines.length ? { charges: d.lines } : {})
export function ChargeDecision({ value: d, onChange, already, first, hint, optional }: { value: Decision; onChange: (d: Decision) => void; already?: CareCharges; first?: string[]; hint?: string; /** Leaving it open is allowed: the visit then waits on the billing desk's list. */ optional?: string }) {
  const pending = already?.charges.filter((c) => c.status === 'PENDING') ?? []
  const pill = (on: boolean) => clsx('rounded-full border px-3 py-1.5 text-xs font-semibold outline-none focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white hover:bg-surface')
  return (
    <section className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line" aria-label="Charges">
      <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto font-semibold">Charges</h3>
        <button type="button" aria-pressed={!d.none} className={pill(!d.none)} onClick={() => onChange({ ...d, none: false })}>Charge</button>
        <button type="button" aria-pressed={d.none} className={pill(d.none)} onClick={() => onChange({ ...d, none: true })}>No charge</button></div>
      {d.none ? (
        <><input className={inputCls} autoFocus aria-label="Why there is no charge" placeholder="Why is there no charge? Staff family, free camp" maxLength={200} value={d.reason} onChange={(e) => onChange({ ...d, reason: e.target.value })} />
          {pending.length > 0 && <p className="text-xs text-amber-700">{pending.length} {pending.length === 1 ? 'charge is' : 'charges are'} already noted ({rupees(already!.pendingPaise)}). Giving {pending.length === 1 ? 'it' : 'them'} up needs an administrator.</p>}</>
      ) : (
        <>
          {pending.length > 0 && <ul className="space-y-1">{pending.map((c) => <li key={c.id} className="flex justify-between"><span>{c.description}{c.quantity > 1 ? ` × ${c.quantity}` : ''}</span><span>{rupees(c.quantity * c.unitPaise)}</span></li>)}</ul>}
          <ChargePicker lines={d.lines} onChange={(lines) => onChange({ ...d, lines })} taken={pending.map((c) => c.feeItemId).filter((x): x is string => !!x)} first={first} />
          {hint && <p className="text-xs text-muted">{hint}</p>}
          {optional && d.lines.length === 0 && pending.length === 0 && <p className="text-xs text-muted">{optional}</p>}
        </>
      )}
    </section>
  )
}

const STATUS = { PENDING: 'To be billed', BILLED: 'Billed', WAIVED: 'Not charged', MOVED: 'On the inpatient bill' } as const

/** What was done for one emergency visit or operation, noted as it happens. */
export function CareChargesModal({ base, title, first, onClose }: { base: string; title: string; first?: string[]; onClose: () => void }) {
  const qc = useQueryClient()
  const [lines, setLines] = useState<Line[]>([])
  const key = ['care-charges', base]
  const q = useQuery({ queryKey: key, queryFn: () => api<CareCharges>(`${base}/charges`) })
  const done = (r: CareCharges) => { qc.setQueryData(key, r); void qc.invalidateQueries({ queryKey: ['unbilled'] }); void qc.invalidateQueries({ queryKey: ['ipd'] }) }
  const add = useMutation({ mutationFn: () => api<CareCharges>(`${base}/charges`, { method: 'POST', body: JSON.stringify({ items: lines }) }), onSuccess: (r) => { setLines([]); done(r) } })
  const change = useMutation({ mutationFn: (v: { id: string; quantity: number }) => api<CareCharges>(`${base}/charges/${v.id}`, { method: 'PATCH', body: JSON.stringify({ quantity: v.quantity }) }), onSuccess: done })
  return (
    <Modal title={`Charges: ${title}`} onClose={onClose} size="lg">
      {q.isLoading ? <Loading /> : q.error || !q.data ? <LoadError error={q.error} retry={() => void q.refetch()} what="The charges" /> : (
        <div className="space-y-4 text-sm">
          {q.data.charges.length === 0 ? <p className="rounded-xl bg-surface px-4 py-3 text-muted">{q.data.noCharge ? `No charge: ${q.data.noCharge.reason}` : 'Nothing noted yet. Registration and the doctor are added by themselves when the visit is closed, once they have a price.'}</p> : (
            <ul className="divide-y divide-line rounded-xl ring-1 ring-line">
              {q.data.charges.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <span className="min-w-32 flex-1"><span className="font-medium">{c.description}</span><span className="block text-xs text-muted">{STATUS[c.status]}{c.invoice ? ` · ${c.invoice.invoiceNo}` : ''}{c.reason ? ` · ${c.reason}` : ''}</span></span>
                  {c.status === 'PENDING' ? <Quantity value={c.quantity} label={c.description} disabled={change.isPending} onChange={(quantity) => change.mutate({ id: c.id, quantity })} /> : <span className="text-muted">× {c.quantity}</span>}
                  <span className={clsx('w-24 text-right', c.status === 'WAIVED' && 'line-through')}>{rupees(c.quantity * c.unitPaise)}</span>
                </li>
              ))}
              <li className="flex justify-between bg-surface px-3 py-2 font-semibold"><span>To be billed</span><span>{rupees(q.data.pendingPaise)}</span></li>
            </ul>
          )}
          <ChargePicker lines={lines} onChange={setLines} first={first} taken={q.data.charges.filter((c) => c.status === 'PENDING').map((c) => c.feeItemId).filter((x): x is string => !!x)} />
          <Problem error={add.error ?? change.error} />
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Close</Button><Button disabled={lines.length === 0 || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Saving…' : 'Add these charges'}</Button></div>
        </div>
      )}
    </Modal>
  )
}

interface StayCharge { id: string; description: string; quantity: number; unitPaise: number; amountPaise: number; status: 'PENDING' | 'BILLED' | 'WAIVED'; reason: string | null; sourceType: string; createdAt: string; byName: string | null; inPackage: number; invoice: { invoiceNo: string } | null; /** Noted in the emergency department or the theatre, and changed there until the final bill. */ waiting: boolean }
interface Running { charges: StayCharge[]; beds: { ward: string; bed: string; days: number; unitPaise: number; amountPaise: number; inPackage: number }[]; bedPaise: number; pendingPaise: number; totalSoFarPaise: number; billStatus: 'OPEN' | 'PENDING' | 'BILLED' | 'NOTHING_TO_BILL' }

/** Adds to the bill of a stay, or to one operation of it. */
export function AddToStay({ admissionId, surgery, onClose }: { admissionId: string; surgery?: { id: string; procedure: string }; onClose: () => void }) {
  const qc = useQueryClient()
  const [lines, setLines] = useState<Line[]>([])
  const add = useMoney({
    scope: `stay-charge:${admissionId}:${surgery?.id ?? ''}`, label: 'Charges for a stay', path: `/ipd/admissions/${admissionId}/charges`, body: () => ({ items: lines, surgeryId: surgery?.id }),
    onSuccess: () => { for (const k of ['ipd', 'unbilled']) void qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  return (
    <Modal title={surgery ? `Charges for ${surgery.procedure}` : 'Add charges to this stay'} onClose={onClose} size="lg">
      <div className="space-y-4"><Hold m={add} className="block"><ChargePicker lines={lines} onChange={setLines} first={surgery ? ['THEATRE', 'CONSUMABLE'] : ['WARD', 'PROCEDURE', 'CONSUMABLE']} /></Hold><MoneyNotice m={add} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Go back</Button><Button disabled={lines.length === 0 || add.isPending || add.unsure} onClick={() => add.send()}>{add.isPending ? 'Saving…' : 'Add to the bill'}</Button></div></div>
    </Modal>
  )
}

/** Gives up a charge of a stay, with a reason that stays on the list. */
export function useGiveUp(admissionId: string) {
  const ask = useAsk()
  const qc = useQueryClient()
  return (c: { id: string; description: string; amountPaise: number }) => void ask({
    title: `Do not charge for ${c.description}?`, body: `${rupees(c.amountPaise)} comes off the bill. The line stays on the list with your reason.`, yes: 'Do not charge', danger: true, input: { label: 'Why?', placeholder: 'Entered twice' },
    run: async (reason) => { await api(`/ipd/admissions/${admissionId}/charges/${c.id}/waive`, { method: 'POST', body: JSON.stringify({ reason }) }); for (const k of ['ipd', 'unbilled']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
}

/** What an inpatient will be billed, as it builds up: the bed for each day and everything done for them. */
export function RunningCharges({ admissionId, open }: { admissionId: string; open: boolean }) {
  const { can } = useAuth()
  const giveUp = useGiveUp(admissionId)
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['ipd', 'charges', admissionId], queryFn: () => api<Running>(`/ipd/admissions/${admissionId}/charges`) })
  if (q.isLoading) return <section className="rounded-2xl p-4 ring-1 ring-line"><Loading>Loading the charges…</Loading></section>
  if (q.error || !q.data) return <LoadError error={q.error} retry={() => void q.refetch()} what="The charges" />
  const d = q.data, billed = d.billStatus === 'BILLED' || d.billStatus === 'NOTHING_TO_BILL'
  return (
    <section className="rounded-2xl p-4 text-sm ring-1 ring-line" aria-label="Charges">
      <div className="mb-2 flex items-center gap-2"><h2 className="mr-auto font-semibold">Charges {open ? 'so far' : ''}</h2>{!billed && can('ipd:write', 'billing:write') && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => setAdding(true)}><Plus size={13} /> Add</Button>}</div>
      <ul className="space-y-2">
        {d.beds.map((b, i) => <li key={i}><p className="flex justify-between gap-3"><span className="font-medium">{b.ward}, bed {b.bed}</span><span>{rupees(b.amountPaise)}</span></p><p className="text-xs text-muted">{b.days} day{b.days > 1 ? 's' : ''} × {rupees(b.unitPaise)}{b.inPackage > 0 && `, ${b.inPackage} in the package`}</p></li>)}
        {d.charges.map((c) => (
          <li key={c.id}>
            <p className="flex justify-between gap-3"><span className="font-medium">{c.description}{c.quantity > 1 ? ` × ${c.quantity}` : ''}</span><span className={clsx(c.status === 'WAIVED' && 'text-muted line-through')}>{rupees(c.amountPaise)}</span></p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted"><span>{new Date(c.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{c.byName ? ` · ${c.byName}` : ''}{c.inPackage > 0 ? ` · ${c.inPackage === c.quantity ? '' : `${c.inPackage} `}in the package` : ''}{c.status === 'BILLED' ? ` · on bill ${c.invoice?.invoiceNo ?? ''}` : c.status === 'WAIVED' ? ` · not charged: ${c.reason}` : ''}</span>
              {c.status === 'PENDING' && !c.waiting && can('billing:close') && <button className="rounded font-semibold text-red-600 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => giveUp(c)}>Do not charge</button>}</p>
          </li>
        ))}
      </ul>
      {d.charges.length === 0 && <p className="mt-2 text-xs text-muted">Nothing besides the bed yet. Lab tests, theatre and emergency charges for this patient arrive here by themselves.</p>}
      <p className="mt-3 flex justify-between border-t border-line pt-2 font-bold"><span>{open ? 'To be billed so far' : 'Still to be billed'}</span><span>{rupees(d.totalSoFarPaise)}</span></p>
      {adding && <AddToStay admissionId={admissionId} onClose={() => setAdding(false)} />}
    </section>
  )
}
