import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { rupees } from '../lib/format'
import { onlyAmount, paiseOf, TENDERS, useMoney, type Tender } from '../lib/money'
import type { FeeItem, InvoiceDetail, PatientRow } from '../lib/types'
import { DiscountPanel, useDiscount } from './Discount'
import { Hold, MoneyNotice } from './Money'
import PatientSearch from './PatientSearch'
import Select from './Select'
import { Button, Field, inputCls, Modal } from './ui'

interface Line { description: string; quantity: string; price: string }

type PayOption = Tender | 'NONE'

export default function NewInvoiceModal({ onClose, onCreated, initialPatient = null }: { onClose: () => void; onCreated: (id: string) => void; initialPatient?: PatientRow | null }) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(initialPatient)
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: '1', price: '' }])
  const [discount, setDiscount] = useState('')
  const [method, setMethod] = useState<PayOption>('CASH')
  const [reference, setReference] = useState('')

  const { data: feeItems = [] } = useQuery({ queryKey: ['fee-items'], queryFn: () => api<FeeItem[]>('/fee-items') })

  // A line counts once it has a name and a price; a price of 0 is allowed, and is a gift that needs a reason.
  const filled = lines.filter((l) => l.description.trim() && l.price !== '').map((l) => ({ description: l.description.trim(), quantity: Math.max(1, Number(l.quantity || 1)), unitPaise: paiseOf(l.price) }))
  const subtotal = filled.reduce((s, l) => s + l.unitPaise * l.quantity, 0)
  const disc = Math.min(subtotal, paiseOf(discount))
  // The same comparison the server makes: a price typed below the price list is a discount too.
  const listed = new Map(feeItems.map((f) => [f.name.trim().toLowerCase(), f.pricePaise]))
  const under = filled.reduce((s, l) => s + Math.max(0, (listed.get(l.description.toLowerCase()) ?? 0) - l.unitPaise) * l.quantity, 0)
  const freeLine = filled.some((l) => l.unitPaise === 0 && !listed.has(l.description.toLowerCase()))
  const d = useDiscount({ context: 'BILL', subtotalPaise: subtotal + under, offPaise: disc + under, freeLine, patientId: patient?.id })

  const addFeeItem = (f: FeeItem) => {
    setLines((ls) => {
      const emptyIdx = ls.findIndex((l) => !l.description && !l.price)
      if (emptyIdx >= 0) {
        return ls.map((l, j) => (j === emptyIdx ? { description: f.name, quantity: '1', price: String(f.pricePaise / 100) } : l))
      }
      return [...ls, { description: f.name, quantity: '1', price: String(f.pricePaise / 100) }]
    })
  }

  const total = subtotal - disc
  const create = useMoney<InvoiceDetail>({
    scope: 'new-bill', label: `Bill of ${rupees(total)} for ${patient?.fullName ?? 'a patient'}`, path: '/invoices',
    body: () => ({ patientId: patient!.id, lines: filled, discountPaise: disc, ...d.body, payment: method !== 'NONE' && total > 0 ? { method, reference: reference.trim() || undefined } : undefined }),
    onSuccess: (inv) => { for (const k of ['invoices', 'collections', 'patient', 'today']) void qc.invalidateQueries({ queryKey: [k] }); onCreated(inv.id) },
  })
  const code = create.error instanceof ApiError ? create.error.code : undefined
  useEffect(() => { if (code === 'DISCOUNT_APPROVAL') d.recheck() }, [create.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid && d.ready) create.send() }
  const valid = !!patient && filled.length > 0 && filled.length === lines.filter((l) => l.description.trim() || l.price).length

  return (
    <Modal title="New bill" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Hold m={create} className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus={!initialPatient} /></Field>

        {feeItems.length > 0 && (
          <div className="space-y-1 rounded-xl bg-surface p-3 ring-1 ring-line">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">
              <Sparkles size={13} className="text-brand-600" /> Price list
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {feeItems.slice(0, 8).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => addFeeItem(f)}
                  className="rounded-lg border border-line bg-white px-2.5 py-1 text-xs font-medium text-ink transition hover:border-brand-500 hover:text-brand-700"
                >
                  {f.name} · {rupees(f.pricePaise)}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium">Items</p>
          {lines.map((l, i) => (
            <div key={i} className="flex gap-2">
              <input className={`${inputCls} min-w-0 flex-1`} aria-label="Description" placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
              <input className={`${inputCls} !w-16 shrink-0`} inputMode="numeric" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value.replace(/\D/g, '') })} aria-label="Quantity" />
              <input className={`${inputCls} !w-28 shrink-0`} inputMode="decimal" placeholder="₹" value={l.price} onChange={(e) => set(i, { price: onlyAmount(e.target.value) })} aria-label="Price" />
              {lines.length > 1 && <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="px-1 text-muted hover:text-red-600" aria-label="Remove"><Trash2 size={16} /></button>}
            </div>
          ))}
          <button type="button" onClick={() => setLines((ls) => [...ls, { description: '', quantity: '1', price: '' }])} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700"><Plus size={14} /> Add item</button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Discount (₹)"><input className={inputCls} inputMode="decimal" value={discount} onChange={(e) => setDiscount(onlyAmount(e.target.value))} /></Field>
          <Field label="Collect now">
            <Select value={method} onChange={setMethod} options={[...TENDERS, { value: 'NONE' as const, label: 'Bill only, pay later' }]} ariaLabel="Collect now" />
          </Field>
        </div>
        {method !== 'CASH' && method !== 'NONE' && <Field label={method === 'CHEQUE' ? 'Cheque number and bank' : 'Payment reference'}><input className={inputCls} maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
        <DiscountPanel d={d} offPaise={disc + under} note={freeLine ? 'An item has a price of 0, so it is given at no charge.' : under > 0 ? `Prices are ${rupees(under)} below the hospital's price list. That counts as a discount.` : undefined} />
        <Button type="submit" className="w-full" disabled={!valid || !d.ready}>{create.isPending ? 'Saving…' : d.missing ?? (method !== 'NONE' && total > 0 ? `Collect ${rupees(total)}` : `Create bill for ${rupees(total)}`)}</Button>
        </Hold>
        <MoneyNotice m={create} />
      </form>
    </Modal>
  )
}
