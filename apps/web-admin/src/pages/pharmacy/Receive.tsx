import { numCls, PageHeader, toast } from '@hms/ui-web'
import { addDaysTo, istDate } from '@hms/contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Copy, PackagePlus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import MedicineSearch from '../../components/MedicineSearch'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Load } from '../../components/States'
import { REFERENCE, TenderPick } from '../../components/TakePayment'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Button, Field, inputCls } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { readDraft, writeDraft } from '../../lib/drafts'
import { fmtDate, rupees } from '../../lib/format'
import { onlyAmount, paiseOf, useMoney, type Tender } from '../../lib/money'
import { useScanner } from '../../lib/scan'
import type { Medicine } from '../../lib/types'
import ExpiryInput from './ExpiryInput'
import type { PO } from './Purchases'
import { medName } from './shared'
import { useSuppliers } from './Suppliers'
import { STOCK_KEYS } from './WriteOff'

/** GST and HSN are copied from the supplier's bill. They go to the purchase report and never change the medicine's own rate. */
interface Line { key: string; ordered?: { qty: number; pending: number }; medicineId: string; name: string; unit?: string; batchNo: string; expiry: string; qty: string; /** On top of what is billed. */ free: string; cost: string; /** Printed on the batch, for one. */ mrp: string; /** What it is sold at now, and whether the printed price takes its place. */ price?: number; setPrice?: boolean; gst: string; hsn: string }
interface Sheet { supplierId: string; billNo: string; billDate: string; lines: Line[]; pay: Tender | null; amount: string; ref: string }
const BLANK: Sheet = { supplierId: '', billNo: '', billDate: '', lines: [], pay: null, amount: '', ref: '' }
const lineOf = (m: Medicine, p: Partial<Line> = {}): Line => ({ key: crypto.randomUUID(), medicineId: m.id, name: medName(m), unit: m.unitLabel, batchNo: '', expiry: '', qty: '', free: '', cost: '', mrp: '', price: m.pricePaise, gst: '', hsn: m.hsnCode ?? '', ...p })
const COLS = 'grid grid-cols-[minmax(170px,1.6fr)_104px_88px_70px_60px_86px_86px_58px_92px_92px_60px] items-start gap-2'

/**
 * Booking in a delivery, laid out like the supplier's bill. Enter goes to the next box and, after the last one, back to the medicine search, so a
 * long bill is typed without the mouse. What is typed stays if the person looks something up on another page; it is forgotten at sign-out.
 */
export default function Receive() {
  const [params] = useSearchParams()
  const poId = params.get('po')
  const po = useQuery({ queryKey: ['purchase-orders', poId], queryFn: () => api<PO>(`/purchase-orders/${poId}`), enabled: !!poId })
  const meds = useQuery({ queryKey: ['medicines', 'order', poId], queryFn: () => api<Medicine[]>(`/medicines?all=1&ids=${[...new Set(po.data!.lines.map((l) => l.medicineId))].join(',')}`), enabled: !!po.data })
  if (!poId) return <Entry key="new" po={null} />
  return <Load q={po} what="The order">{(o) => <Load q={meds} what="The medicines">{(m) => <Entry key={poId} po={o} meds={m} />}</Load>}</Load>
}

function Entry({ po, meds = [] }: { po: PO | null; meds?: Medicine[] }) {
  const qc = useQueryClient(), nav = useNavigate(), ask = useAsk()
  const { branch, branchId, can } = useAuth()
  const { data: suppliers } = useSuppliers()
  const draft = `receive:${branchId}:${po?.id ?? 'new'}`
  const [f, setF] = useState<Sheet>(() => readDraft<Sheet>(draft) ?? (po ? { ...BLANK, supplierId: po.supplierId, lines: po.lines.filter((l) => l.pendingQty > 0).map((l) => { const m = meds.find((x) => x.id === l.medicineId), p = { ordered: { qty: l.qty, pending: l.pendingQty }, qty: String(l.pendingQty), cost: String(l.costPaise / 100) }; return m ? lineOf(m, p) : { key: l.id, medicineId: l.medicineId, name: 'Medicine', batchNo: '', expiry: '', free: '', mrp: '', gst: '', hsn: '', ...p } }) } : BLANK))
  const [resumed] = useState(() => !!readDraft(draft))
  const [touched, setTouched] = useState(resumed)
  const set = useCallback((p: Partial<Sheet>) => { setTouched(true); setF((x) => ({ ...x, ...p })) }, [])
  const setLine = (key: string, p: Partial<Line>) => { setTouched(true); setF((x) => ({ ...x, lines: x.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) })) }
  useEffect(() => { if (touched) writeDraft(draft, f) }, [f, touched, draft])
  const sheet = useRef<HTMLDivElement>(null), search = useRef<HTMLDivElement>(null)
  const next = useRef<string | null>(null)
  // A medicine just added: the hands are already on the keyboard, so the batch box is next.
  useEffect(() => { if (next.current) { sheet.current?.querySelector<HTMLInputElement>(`[data-line="${next.current}"] [data-cell=batch]`)?.focus(); next.current = null } }, [f.lines.length])
  const toSearch = () => (search.current?.querySelector('input') ?? document.getElementById('receive-save'))?.focus()
  const add = (m: Medicine) => { const l = lineOf(m); next.current = l.key; set({ lines: [...f.lines, l] }) }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') return
    e.preventDefault()
    const all = Array.from(sheet.current!.querySelectorAll<HTMLInputElement>('input[data-cell], [data-hsn] input')), i = all.indexOf(e.target as HTMLInputElement), to = all[i + (e.shiftKey ? -1 : 1)]
    if (to && (e.shiftKey || po || to.closest('[data-line]') === (e.target as HTMLElement).closest('[data-line]'))) { to.focus(); to.select() } else if (!e.shiftKey) toSearch()
  }
  // Each carton scanned adds a line, or one more to the line that is there.
  useScanner(async (code) => {
    const m = (await api<Medicine[]>(`/medicines?barcode=${encodeURIComponent(code)}`).catch(() => []))[0]
    if (!m) return false
    setTouched(true)
    setF((x) => ({ ...x, lines: x.lines.some((l) => l.medicineId === m.id) ? x.lines.map((l) => (l.medicineId === m.id ? { ...l, qty: String(Number(l.qty || 0) + 1) } : l)) : [...x.lines, lineOf(m, { qty: '1' })] }))
    return true
  })

  const total = f.lines.reduce((a, l) => a + Number(l.qty || 0) * paiseOf(l.cost), 0)
  const today = istDate()
  const paid = f.pay ? paiseOf(f.amount) || total : 0
  const save = useMoney<{ grnNo: string }, { acceptExtra?: boolean; acceptSameBill?: boolean }>({
    scope: `goods-receipt:${po?.id ?? 'new'}`, label: `Goods received, ${rupees(total)}`, path: '/goods-receipts',
    body: (v) => ({
      supplierId: f.supplierId, poId: po?.id, ...v, billNo: f.billNo.trim() || undefined, billDate: f.billDate || undefined,
      lines: f.lines.map((l) => ({ medicineId: l.medicineId, batchNo: l.batchNo.trim(), expiryDate: l.expiry, qty: Number(l.qty), freeQty: Number(l.free || 0), costPaise: paiseOf(l.cost), mrpPaise: paiseOf(l.mrp) || undefined, setPrice: !!l.setPrice && paiseOf(l.mrp) > 0, gstPercent: l.gst === '' ? undefined : Number(l.gst), hsnCode: l.hsn || undefined })),
      payment: f.pay && paid > 0 ? { method: f.pay, amountPaise: paid, reference: f.ref.trim() || undefined } : undefined,
    }),
    onSuccess: (r) => { for (const k of [...STOCK_KEYS, 'purchase-orders', 'goods-receipts', 'suppliers', 'supplier-ledger']) void qc.invalidateQueries({ queryKey: [k] }); writeDraft(draft, null); setTouched(false); toast(`${r.grnNo} saved. ${f.lines.length} ${f.lines.length === 1 ? 'item is' : 'items are'} in stock`); nav('/pharmacy/purchases?tab=receipts', { replace: true }) },
  })
  // Two things a person can confirm: a little more than was ordered, and a bill number that is already in the books.
  const said = useRef<{ acceptExtra?: boolean; acceptSameBill?: boolean }>({})
  const body = save.error instanceof ApiError ? save.error.body : undefined
  const code = save.error instanceof ApiError && (save.error.code === 'CONFIRM_EXTRA' || save.error.code === 'SAME_BILL') ? save.error.code : null
  useEffect(() => {
    if (!code) return
    const extra = (body?.extra ?? []) as { name: string; pending: number; arriving: number }[]
    void ask(code === 'CONFIRM_EXTRA'
      ? { title: 'More has arrived than was ordered', body: extra.map((x) => `${x.name}: ${x.arriving} counted, ${x.pending} still due.`).join(' '), yes: 'Accept the extra' }
      : { title: `Bill ${f.billNo} is already in the books`, body: `It was received as ${body?.grnNo} on ${fmtDate(body?.receivedAt as string)}, ${rupees(Number(body?.totalPaise))}. Receiving it again adds the stock and what you owe a second time.`, yes: 'It is a different delivery', danger: true },
    ).then((v) => { if (v === null) return; said.current = { ...said.current, [code === 'CONFIRM_EXTRA' ? 'acceptExtra' : 'acceptSameBill']: true }; save.send(said.current) })
  }, [save.error]) // eslint-disable-line react-hooks/exhaustive-deps

  const missing = !f.supplierId ? 'Choose the supplier' : !f.lines.length ? 'Add what was delivered' : f.lines.some((l) => !l.batchNo.trim() || !l.expiry || !Number(l.qty) || l.cost === '') ? 'Fill in batch, expiry, quantity and cost on every line'
    : f.lines.some((l) => l.expiry <= today) ? 'One of these batches has already expired' : f.lines.some((l) => l.mrp && paiseOf(l.mrp) < paiseOf(l.cost)) ? 'An MRP is below the cost. Check that both are for one' : f.lines.some((l) => !hsnReady(l.hsn)) ? HSN_HINT : paid > total ? 'The payment is more than the bill' : null
  const drop = () => void ask({ title: 'Clear this delivery?', body: 'Everything typed here is lost.', yes: 'Clear it', danger: true }).then((v) => { if (v === null) return; writeDraft(draft, null); setTouched(false); nav('/pharmacy/purchases') })
  const cell = '!px-2.5 !py-2'
  return (
    <div>
      <PageHeader title={po ? `Receive goods for ${po.poNo}` : 'Receive goods'} sub={`Into ${branch?.name ?? 'this branch'}. Copy it from the supplier’s bill.`} back={<Link to="/pharmacy/purchases" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Purchases</Link>}>
        {touched && <Button variant="ghost" onClick={drop}><Trash2 size={15} /> Clear</Button>}
      </PageHeader>
      {resumed && <p role="status" className="mb-4 rounded-xl bg-brand-50 px-4 py-2.5 text-sm text-brand-800 ring-1 ring-brand-200">You are back where you left this delivery.</p>}
      <Hold m={save} className="space-y-5">
        <div className="grid max-w-4xl gap-3 sm:grid-cols-[1.4fr_1fr_1fr]">
          <Field label="Supplier" required>{suppliers && suppliers.filter((s) => s.active).length === 0 ? <p className="py-2 text-sm">No suppliers yet. <Link className="font-semibold text-brand-700 hover:underline" to="/pharmacy/suppliers">Add one first</Link></p> : <Select value={f.supplierId} onChange={(supplierId) => set({ supplierId })} disabled={!!po} placeholder="Choose the supplier" ariaLabel="Supplier" options={(suppliers ?? []).filter((s) => s.active || s.id === f.supplierId).map((s) => ({ value: s.id, label: s.name, hint: s.gstin ?? undefined }))} />}</Field>
          <Field label="Bill no."><input className={inputCls} maxLength={40} value={f.billNo} onChange={(e) => { said.current = {}; set({ billNo: e.target.value }) }} /></Field>
          <Field label="Bill date"><input type="date" className={inputCls} max={today} min={addDaysTo(today, -366)} value={f.billDate} onChange={(e) => set({ billDate: e.target.value })} /></Field>
        </div>
        <div>
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><div className="min-w-[1080px]" ref={sheet} onKeyDown={onKey}>
            <div className={`${COLS} bg-surface px-3 py-2.5 text-xs font-semibold text-muted`}><span>Medicine</span><span>Batch no.</span><span>Expiry</span><span className="text-right">Quantity</span><span className="text-right">Free</span><span className="text-right">Cost of one ₹</span><span className="text-right">MRP of one ₹</span><span className="text-right">GST %</span><span>HSN</span><span className="text-right">Amount</span><span className="sr-only">Actions</span></div>
            <div className="divide-y divide-line">
              {f.lines.map((l) => (
                <div key={l.key} data-line={l.key} className={`${COLS} px-3 py-2 text-sm`}>
                  <span className="min-w-0"><span className="block truncate font-medium" title={l.name}>{l.name}</span><span className="block text-xs text-muted">{l.ordered ? `${l.ordered.pending} of ${l.ordered.qty} due` : l.unit ? `counted in ${l.unit}s` : ''}</span></span>
                  <input data-cell="batch" className={clsx(inputCls, cell)} maxLength={40} value={l.batchNo} onChange={(e) => setLine(l.key, { batchNo: e.target.value.toUpperCase() })} aria-label={`Batch number of ${l.name}`} />
                  <ExpiryInput data-cell="expiry" className={clsx(cell, l.expiry && l.expiry <= today && '!border-red-400')} value={l.expiry} onChange={(expiry) => setLine(l.key, { expiry })} aria-label={`Expiry of ${l.name}`} />
                  <input data-cell="qty" className={clsx(inputCls, cell, 'text-right tabular-nums')} inputMode="numeric" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value.replace(/\D/g, '') })} aria-label={`Quantity of ${l.name}`} />
                  <input data-cell="free" className={clsx(inputCls, cell, 'text-right tabular-nums')} inputMode="numeric" placeholder="0" value={l.free} onChange={(e) => setLine(l.key, { free: e.target.value.replace(/\D/g, '') })} aria-label={`Free quantity of ${l.name}`} />
                  <input data-cell="cost" className={clsx(inputCls, cell, 'text-right tabular-nums')} inputMode="decimal" value={l.cost} onChange={(e) => setLine(l.key, { cost: onlyAmount(e.target.value) })} aria-label={`Cost of one ${l.name}, GST included`} />
                  <span className="min-w-0">
                    <input data-cell="mrp" className={clsx(inputCls, cell, 'text-right tabular-nums', l.mrp && paiseOf(l.mrp) < paiseOf(l.cost) && '!border-red-400')} inputMode="decimal" value={l.mrp} onChange={(e) => setLine(l.key, { mrp: onlyAmount(e.target.value) })} aria-label={`MRP of one ${l.name}`} />
                    {l.mrp && l.price !== undefined && paiseOf(l.mrp) !== l.price && (
                      <label className={clsx('mt-1 flex items-start gap-1.5 text-xs leading-4', !l.setPrice && paiseOf(l.mrp) < l.price ? 'text-red-700' : 'text-muted')}>
                        {can('pharmacy:write') && <input type="checkbox" className="mt-0.5 size-3.5 accent-brand-700" checked={!!l.setPrice} onChange={(e) => setLine(l.key, { setPrice: e.target.checked })} />}
                        <span>{l.setPrice ? 'New selling price' : `Sells at ${rupees(l.price)}. ${can('pharmacy:write') ? 'Sell at MRP' : 'Tell whoever sets prices'}`}</span>
                      </label>
                    )}
                  </span>
                  <input data-cell="gst" className={clsx(inputCls, cell, 'text-right tabular-nums')} inputMode="numeric" maxLength={2} value={l.gst} onChange={(e) => setLine(l.key, { gst: e.target.value.replace(/\D/g, '') })} aria-label={`GST percent on the bill for ${l.name}`} />
                  <span data-hsn><HsnInput className={cell} value={l.hsn} onChange={(hsn) => setLine(l.key, { hsn })} ariaLabel={`HSN code on the bill for ${l.name}`} /></span>
                  <span className={clsx(numCls, 'pt-2')}>{rupees(Number(l.qty || 0) * paiseOf(l.cost))}</span>
                  <span className="flex justify-end">
                    <button type="button" className="rounded-lg p-1.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-2 focus-visible:ring-brand-500" title="Another batch of the same medicine" aria-label={`Another batch of ${l.name}`} onClick={() => { const n = { ...l, key: crypto.randomUUID(), ordered: undefined, batchNo: '', expiry: '', qty: '', free: '', mrp: '', setPrice: false }, i = f.lines.indexOf(l); next.current = n.key; set({ lines: [...f.lines.slice(0, i + 1), n, ...f.lines.slice(i + 1)] }) }}><Copy size={15} /></button>
                    <button type="button" className="rounded-lg p-1.5 text-muted outline-none hover:bg-surface hover:text-red-700 focus-visible:ring-2 focus-visible:ring-brand-500" title="Take this line out" aria-label={`Take out ${l.name}`} onClick={() => set({ lines: f.lines.filter((x) => x !== l) })}><Trash2 size={15} /></button>
                  </span>
                </div>
              ))}
              {f.lines.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted">Search or scan the first medicine on the bill.</p>}
            </div>
          </div></div>
          {po ? <p className="mt-2 text-xs text-muted">Take out what did not come: the order stays open for the rest. Something that was not on the order is received separately.</p>
            : <div ref={search} className="mt-3 max-w-xl"><MedicineSearch placeholder="Medicine name, or scan the carton" onPick={add} quiet /></div>}
          <p className="mt-2 text-xs text-muted">Enter moves to the next box. Quantity, cost and MRP are for one {f.lines[0]?.unit ?? 'tablet or bottle'}; the cost includes GST. For “10 + 1 free” write 10 and 1. Expiry as printed: 08/27.</p>
        </div>
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_340px]">
          <div className="max-w-2xl space-y-3">
            <TenderPick value={f.pay} onChange={(pay) => set({ pay, amount: f.amount || String(total / 100) })} label="Paid to the supplier" wide more={{ on: !f.pay, label: 'Not yet', onPick: () => set({ pay: null, amount: '', ref: '' }) }} />
            {f.pay && <div className="grid gap-3 sm:grid-cols-2"><Field label="Amount (₹)"><input className={inputCls} inputMode="decimal" placeholder={String(total / 100)} value={f.amount} onChange={(e) => set({ amount: onlyAmount(e.target.value) })} /></Field>{f.pay !== 'CASH' && <Field label={`${REFERENCE[f.pay]} (optional)`}><input className={inputCls} maxLength={80} value={f.ref} onChange={(e) => set({ ref: e.target.value })} /></Field>}</div>}
          </div>
          <div className="space-y-2 rounded-2xl bg-surface p-4 text-sm ring-1 ring-line">
            <p className="flex justify-between text-muted"><span>{f.lines.length} {f.lines.length === 1 ? 'line' : 'lines'}</span></p>
            <p className="flex justify-between text-lg font-bold"><span>Bill total</span><span className="tabular-nums">{rupees(total)}</span></p>
            {total > 0 && <p className="flex justify-between text-muted"><span>To be paid later</span><span className="tabular-nums">{rupees(Math.max(0, total - paid))}</span></p>}
            <p className="text-xs text-muted">Check the total against the paper before you save.</p>
            <Button id="receive-save" className="w-full" disabled={!!missing} onClick={() => save.send(said.current)}><PackagePlus size={16} /> {save.isPending ? 'Saving…' : 'Add to stock'}</Button>
            {missing && touched && <p className="text-xs text-muted">{missing}.</p>}
          </div>
        </div>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={save} hide={!!code} /></div>
    </div>
  )
}
