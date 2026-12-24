import { NAME_AND_ADDRESS_FROM_PAISE } from '@hms/billing-core/gst'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { api, ApiError } from '../lib/api'
import { rupees } from '../lib/format'
import { inWords, onlyAmount, paiseOf, useMoney, type Tender } from '../lib/money'
import { taxText, treatmentInput, treatmentOptions, type Treatment } from '../lib/tax'
import type { FeeItem, InvoiceDetail, PatientRow, TaxSetup } from '../lib/types'
import { ShareFields, useShare } from './CompanyShare'
import { DiscountPanel, useDiscount } from './Discount'
import { Hold, MoneyNotice } from './Money'
import { Load, Notice, Problem } from './States'
import { REFERENCE, TenderPick } from './TakePayment'
import PatientSearch from './PatientSearch'
import Select from './Select'
import { GstinInput, gstinReady, StateSelect } from './TaxFields'
import { Button, Field, inputCls, Modal } from './ui'

/** A line from the price list brings its own GST; for anything typed by hand, staff say it or leave it to the accountant. */
interface Line { description: string; quantity: string; price: string; item?: FeeItem; tax: Treatment }
const BLANK: Line = { description: '', quantity: '1', price: '', tax: 'UNSPECIFIED' }

/** Nothing is chosen for the desk: null until they say how, or that it is paid later. */
type PayOption = Tender | 'NONE' | null

export default function NewInvoiceModal({ onClose, onCreated, initialPatient = null }: { onClose: () => void; onCreated: (id: string) => void; initialPatient?: PatientRow | null }) {
  const qc = useQueryClient()
  const { can, canStart } = useAuth()
  const [toCompany, setToCompany] = useState(false)
  const [companyId, setCompanyId] = useState('')
  const [patient, setPatient] = useState<PatientRow | null>(initialPatient)
  const [lines, setLines] = useState<Line[]>([BLANK])
  const [discount, setDiscount] = useState('')
  const [method, setMethod] = useState<PayOption>(null)
  const [reference, setReference] = useState('')
  const [buyer, setBuyer] = useState({ open: false, gstin: '', address: '', state: '' })
  const [created, setCreated] = useState<{ id: string; invoiceNo: string; title?: string; taxWarnings: string[] } | null>(null)
  const [find, setFind] = useState('')

  const fees = useQuery({ queryKey: ['fee-items'], queryFn: () => api<FeeItem[]>('/fee-items') })
  const { data: setup } = useQuery({ queryKey: ['tax-setup'], queryFn: () => api<TaxSetup>('/billing/tax-setup') })
  const registered = setup?.status === 'REGISTERED'

  // A line counts once it has a name and a price; a price of 0 is allowed, and is a gift that needs a reason.
  const filled = lines.filter((l) => l.description.trim() && l.price !== '').map((l) => ({ description: l.description.trim(), quantity: Math.max(1, Number(l.quantity || 1)), unitPaise: paiseOf(l.price), ...(l.item ? { feeItemId: l.item.id } : treatmentInput(l.tax)) }))
  const subtotal = filled.reduce((s, l) => s + l.unitPaise * l.quantity, 0)
  const disc = Math.min(subtotal, paiseOf(discount))
  // The same comparison the server makes: a price typed below the price list is a discount too.
  // An item nobody has priced cannot be billed.
  const priced = (fees.data ?? []).filter((f) => f.pricePaise > 0)
  const listed = new Map((fees.data ?? []).flatMap((f) => [[f.id, f.pricePaise] as const, [f.name.trim().toLowerCase(), f.pricePaise] as const]))
  const listPrice = (l: (typeof filled)[number]) => listed.get(('feeItemId' in l && l.feeItemId) || l.description.toLowerCase())
  // On a company's bill the server prices what comes from the list, so only a line typed by hand can go below it.
  const under = filled.filter((l) => !toCompany || !('feeItemId' in l)).reduce((s, l) => s + Math.max(0, (listPrice(l) ?? 0) - l.unitPaise) * l.quantity, 0)
  const freeLine = filled.some((l) => l.unitPaise === 0 && listPrice(l) === undefined)
  const off = (toCompany ? 0 : disc) + under
  const d = useDiscount({ context: 'BILL', subtotalPaise: subtotal + under, offPaise: off, freeLine, patientId: patient?.id })

  const addFeeItem = (f: FeeItem) => {
    const line: Line = { description: f.name, quantity: '1', price: String(f.pricePaise / 100), item: f, tax: '' }
    setLines((ls) => {
      const emptyIdx = ls.findIndex((l) => !l.description && !l.price)
      if (emptyIdx >= 0) {
        return ls.map((l, j) => (j === emptyIdx ? line : l))
      }
      return [...ls, line]
    })
  }

  // A company's bill uses the prices agreed with it, so the server prices the lines before anything is split.
  const quote = useQuery({ queryKey: ['company-quote', companyId, filled], queryFn: () => api<{ lines: { agreed: boolean }[]; totalPaise: number }>(`/companies/${companyId}/quote`, { method: 'POST', body: JSON.stringify({ lines: filled }) }), enabled: toCompany && !!companyId && filled.length > 0, placeholderData: (d) => d })
  const quoted = quote.data?.totalPaise ?? subtotal
  const share = useShare(patient?.id, quoted, toCompany)
  if (share.f.accountId !== companyId) setCompanyId(share.f.accountId)
  const due = toCompany ? quoted - share.sharePaise : subtotal - disc, whole = toCompany ? quoted : due
  const payment = method && method !== 'NONE' && due > 0 ? { method, reference: reference.trim() || undefined } : undefined
  const fresh = () => { for (const k of ['invoices', 'dues', 'collections', 'patient', 'today', 'companies']) void qc.invalidateQueries({ queryKey: [k] }) }

  const forCompany = useMoney<{ invoiceId: string; invoiceNo: string; taxWarnings: string[] }>({
    scope: 'new-company-bill', label: `Bill of ${rupees(whole)} for ${patient?.fullName ?? 'a patient'}`, path: `/companies/${companyId}/bills`,
    body: () => ({ patientId: patient!.id, lines: filled, ...share.body, ...d.body, customerAddress: buyer.address.trim() || undefined, customerState: buyer.state || undefined, payment }),
    onSuccess: (r) => { fresh(); if (r.taxWarnings.length) setCreated({ id: r.invoiceId, invoiceNo: r.invoiceNo, taxWarnings: r.taxWarnings }); else onCreated(r.invoiceId) },
  })
  const forPatient = useMoney<InvoiceDetail>({
    scope: 'new-bill', label: `Bill of ${rupees(whole)} for ${patient?.fullName ?? 'a patient'}`, path: '/invoices',
    body: () => ({
      patientId: patient!.id, lines: filled, discountPaise: disc, ...d.body,
      customerGstin: buyer.gstin || undefined, customerAddress: buyer.address.trim() || undefined, customerState: buyer.gstin ? buyer.gstin.slice(0, 2) : buyer.state || undefined,
      payment,
    }),
    onSuccess: (inv) => { fresh(); if (inv.taxWarnings?.length) setCreated({ ...inv, taxWarnings: inv.taxWarnings }); else onCreated(inv.id) },
  })
  const create = toCompany ? forCompany : forPatient
  const code = create.error instanceof ApiError ? create.error.code : undefined
  useEffect(() => { if (code === 'DISCOUNT_APPROVAL') d.recheck() }, [create.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid && d.ready) create.send() }
  const valid = !!patient && filled.length > 0 && filled.length === lines.filter((l) => l.description.trim() || l.price).length && gstinReady(buyer.gstin) && (!toCompany || (share.ready && !quote.isFetching && !quote.error))

  // The bill exists by now; this only tells the desk what the accountant will ask about.
  if (created) return (
    <Modal title={`${created.title ?? 'Bill'} ${created.invoiceNo} saved`} onClose={() => onCreated(created.id)}>
      <div className="space-y-4"><Notice title="Please check" items={created.taxWarnings} /><Button className="w-full" onClick={() => onCreated(created.id)}>Open the bill</Button></div>
    </Modal>
  )
  const shown = priced.filter((f) => !find.trim() || f.name.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 10)

  return (
    <Modal title="New bill" onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4">
        {setup?.status === 'NOT_SET' && <Notice tone="red" title="GST status is not set">This will be a plain receipt with no GST. The owner or an admin sets the GSTIN under Settings, GST.</Notice>}
        <Hold m={create} className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus={!initialPatient} /></Field>

        <Load q={fees} what="The price list">{() => priced.length === 0 ? null : (
          <div className="space-y-2 rounded-xl bg-surface p-3 ring-1 ring-line">
            <div className="flex items-center gap-3"><p className="flex items-center gap-1.5 text-xs font-semibold text-muted">Price list</p>
              {priced.length > 10 && <input className={`${inputCls} ml-auto !w-56 !py-1.5`} placeholder="Find an item" aria-label="Find an item in the price list" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (shown[0]) { addFeeItem(shown[0]); setFind('') } } }} />}</div>
            <div className="flex flex-wrap gap-1.5">
              {shown.map((f) => (
                <button key={f.id} type="button" onClick={() => addFeeItem(f)} className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-brand-500 hover:text-brand-700 focus-visible:ring-4 focus-visible:ring-brand-200">{f.name} · {rupees(f.pricePaise)}</button>
              ))}
              {shown.length === 0 && <span className="text-xs text-muted">Nothing on the price list matches.</span>}
            </div>
          </div>
        )}</Load>

        <div className="space-y-2">
          <p className="text-sm font-medium">Items</p>
          {lines.map((l, i) => (
            <div key={i} className="flex flex-wrap gap-2 sm:flex-nowrap">
              <input className={`${inputCls} min-w-40 flex-1`} placeholder="Description" aria-label="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
              {registered && (l.item
                ? <span className="flex w-40 shrink-0 items-center rounded-xl bg-surface px-3 text-xs text-muted ring-1 ring-line">{taxText(l.item)}</span>
                : <div className="w-40 shrink-0"><Select value={l.tax} onChange={(tax) => set(i, { tax })} options={treatmentOptions(setup.serviceRates, { goods: false, undecided: true })} ariaLabel="GST" /></div>)}
              <input className={`${inputCls} !w-16 shrink-0`} inputMode="numeric" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value.replace(/\D/g, '') })} aria-label="Quantity" />
              <input className={`${inputCls} !w-28 shrink-0`} inputMode="decimal" placeholder="₹ each" value={l.price} onChange={(e) => set(i, { price: onlyAmount(e.target.value) })} aria-label="Price" />
              {lines.length > 1 && <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="px-1 text-muted hover:text-red-600" aria-label={`Remove ${l.description || 'this item'}`}><Trash2 size={16} /></button>}
            </div>
          ))}
          <button type="button" onClick={() => setLines((ls) => [...ls, BLANK])} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700"><Plus size={14} /> Add item</button>
          {registered && <p className="text-xs text-muted">Prices include any GST. Treatment and care by the hospital are exempt.</p>}
        </div>

        {patient && can('insurance:read') && canStart('insurance') && <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={toCompany} onChange={(e) => { create.reset(); setToCompany(e.target.checked) }} />A company pays for this patient</label>}
        {toCompany && patient && <ShareFields s={share} totalPaise={quoted} error={create.error} />}
        {toCompany && companyId && quote.data && quoted !== subtotal && <p className="text-sm text-muted">{quote.data.lines.some((l) => l.agreed) ? 'With the prices agreed with this company' : 'At the prices of the price list'} the bill is {rupees(quoted)}, not {rupees(subtotal)}.</p>}
        {toCompany && <Problem error={quote.error} />}

        {buyer.open || whole >= NAME_AND_ADDRESS_FROM_PAISE ? (
          <div className="space-y-3 rounded-xl p-4 ring-1 ring-line">
            <p className="text-sm font-medium">Print on the bill{whole >= NAME_AND_ADDRESS_FROM_PAISE && registered ? <span className="font-normal text-muted"> (a taxable bill of ₹50,000 or more needs the address and State)</span> : null}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {!toCompany && <Field label="GSTIN (only if a business buys in its own name)"><GstinInput value={buyer.gstin} onChange={(gstin) => setBuyer({ ...buyer, gstin })} /></Field>}
              <Field label="State">{buyer.gstin && !toCompany ? <StateSelect value={gstinReady(buyer.gstin) ? buyer.gstin.slice(0, 2) : ''} onChange={() => undefined} disabled placeholder="From the GSTIN" /> : <StateSelect value={buyer.state} onChange={(state) => setBuyer({ ...buyer, state })} />}</Field>
              <div className="sm:col-span-2"><Field label="Address"><input className={inputCls} maxLength={300} value={buyer.address} onChange={(e) => setBuyer({ ...buyer, address: e.target.value })} /></Field></div>
            </div>
          </div>
        ) : <button type="button" className="text-sm font-semibold text-brand-700" onClick={() => setBuyer({ ...buyer, open: true })}>+ Address or GSTIN on the bill</button>}
        {!toCompany && <Field label="Discount (₹)" className="max-w-48"><input className={inputCls} inputMode="decimal" value={discount} onChange={(e) => setDiscount(onlyAmount(e.target.value))} /></Field>}
        <DiscountPanel d={d} offPaise={off} note={freeLine ? 'An item has a price of 0, so it is given at no charge.' : under > 0 ? `Prices are ${rupees(under)} below the hospital's price list. That counts as a discount.` : undefined} />
        {due > 0 && <TenderPick wide label={toCompany ? 'The patient’s part is paid by' : 'Payment'} value={method === 'NONE' ? null : method} onChange={setMethod} more={{ on: method === 'NONE', label: 'Pay later', onPick: () => setMethod('NONE') }} />}
        {method && method !== 'CASH' && method !== 'NONE' && <Field label={`${REFERENCE[method]} (optional)`}><input className={inputCls} maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
        <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center gap-3 rounded-b-card border-t border-line bg-white px-6 py-4">
          <p className="mr-auto"><span className="block text-xs text-muted">{toCompany ? 'Patient’s part' : 'Total'}</span><span className="text-xl font-bold tabular-nums">{rupees(due)}</span></p>
          <Button type="submit" disabled={!valid || !d.ready || (due > 0 && !method)}>{create.isPending ? 'Saving…' : d.missing ?? (due > 0 && !method ? 'Choose the payment' : payment ? `Take ${rupees(due)} by ${inWords(payment.method)}` : 'Save the bill')}</Button>
        </div>
        </Hold>
        <MoneyNotice m={create} />
      </form>
    </Modal>
  )
}
