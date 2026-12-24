import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDaysTo, istDate } from '@hms/contracts'
import clsx from 'clsx'
import { PackagePlus, Plus, Trash2 } from 'lucide-react'
import { Fragment, useEffect, useState } from 'react'
import MedicineSearch from '../../components/MedicineSearch'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { useAsk } from '../../components/Ask'
import { LoadError, Loading } from '../../components/States'
import { api, ApiError } from '../../lib/api'
import { useScanner } from '../../lib/scan'
import { fmtDate, rupees } from '../../lib/format'
import { onlyAmount, paiseOf, useMoney } from '../../lib/money'
import type { Medicine } from '../../lib/types'
import { medName, PageHead, Table, Tabs } from './shared'
import { useSuppliers } from './Suppliers'

interface Suggestion { medicineId: string; name: string; onHand: number; reorderLevel: number; suggestedQty: number; lastCostPaise: number }
interface PO { id: string; poNo: string; status: 'DRAFT' | 'ORDERED' | 'PARTIAL' | 'RECEIVED' | 'CLOSED' | 'CANCELLED'; receivedPercent: number; closeReason: string | null; createdAt: string; supplier: { name: string }; supplierId: string; lines: { id: string; medicineId: string; qty: number; receivedQty: number; pendingQty: number; costPaise: number }[]; notes: string | null }
interface GRN { id: string; grnNo: string; billNo: string | null; totalPaise: number; paidPaise: number; createdAt: string; supplier: { name: string }; lines: { id: string }[] }
const tone = { DRAFT: 'bg-stone-200 text-stone-600', ORDERED: 'bg-sky-100 text-sky-700', PARTIAL: 'bg-amber-100 text-amber-800', RECEIVED: 'bg-brand-100 text-brand-700', CLOSED: 'bg-stone-200 text-stone-600', CANCELLED: 'bg-red-100 text-red-600' }
const word = { DRAFT: 'Draft', ORDERED: 'Ordered', PARTIAL: 'Partly received', RECEIVED: 'Received', CLOSED: 'Closed short', CANCELLED: 'Cancelled' }
const OPEN = ['DRAFT', 'ORDERED', 'PARTIAL']

interface OrderLine { medicineId: string; name: string; qty: string; cost: string }

function PoModal({ seed, onClose }: { seed: OrderLine[]; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: suppliers } = useSuppliers()
  const [supplierId, setSupplierId] = useState('')
  const [lines, setLines] = useState<OrderLine[]>(seed)
  const [notes, setNotes] = useState('')
  const total = lines.reduce((a, l) => a + Number(l.qty || 0) * Math.round(Number(l.cost || 0) * 100), 0)
  const save = useMoney<unknown, boolean>({
    scope: 'purchase-order', label: `Purchase order of ${rupees(total)}`, path: '/purchase-orders',
    body: (placeOrder) => ({ supplierId, notes: notes || undefined, placeOrder, lines: lines.map((l) => ({ medicineId: l.medicineId, qty: Number(l.qty), costPaise: paiseOf(l.cost) })) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['purchase-orders'] }); onClose() },
  })
  const ok = supplierId && lines.length > 0 && lines.every((l) => Number(l.qty) > 0 && l.cost !== '')
  return (
    <Modal title="New purchase order" onClose={onClose} size="xl">
      <Hold m={save} className="space-y-4">
        <Field label="Supplier"><Select value={supplierId} onChange={setSupplierId} placeholder="Choose supplier" options={(suppliers ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name, hint: s.phone ?? undefined }))} /></Field>
        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={l.medicineId} className="grid grid-cols-[1fr_90px_110px_auto] items-center gap-2"><span className="truncate text-sm font-medium">{l.name}</span>
              <input className={`${inputCls} !py-2`} inputMode="numeric" placeholder="Qty" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} />
              <input className={`${inputCls} !py-2`} inputMode="decimal" placeholder="Cost ₹" value={l.cost} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, cost: e.target.value.replace(/[^\d.]/g, '') } : x)))} />
              <button className="text-muted hover:text-red-600" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button></div>
          ))}
          <MedicineSearch placeholder="Add a medicine" onPick={(m: Medicine) => !lines.some((l) => l.medicineId === m.id) && setLines([...lines, { medicineId: m.id, name: medName(m), qty: '', cost: String(Math.round(m.pricePaise * 0.7) / 100) }])} />
        </div>
        <Field label="Notes (optional)"><input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="flex items-center gap-2"><p className="mr-auto text-sm text-muted">Order value <b className="text-ink">{rupees(total)}</b></p><Button variant="ghost" disabled={!ok} onClick={() => save.send(false)}>Save draft</Button><Button disabled={!ok} onClick={() => save.send(true)}>Place order</Button></div>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={save} /></div>
    </Modal>
  )
}

/** GST and HSN are copied from the supplier's bill. They go to the purchase report and never change the medicine's own rate. */
interface GrnLine { key: string; ordered?: { qty: number; pending: number }; medicineId: string; name: string; batchNo: string; expiry: string; qty: string; cost: string; gst: string; hsn: string }
const fromBook = (m?: Medicine) => ({ gst: '', hsn: m?.hsnCode ?? '' })

function ReceiveModal({ po, onClose }: { po: PO | null; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: suppliers } = useSuppliers()
  const ask = useAsk()
  const { data: meds } = useQuery({ queryKey: ['medicines', 'all'], queryFn: () => api<Medicine[]>('/medicines?all=1') })
  const [supplierId, setSupplierId] = useState(po?.supplierId ?? '')
  const [billNo, setBillNo] = useState('')
  const [billDate, setBillDate] = useState('')
  const [lines, setLines] = useState<GrnLine[]>([])
  const [seeded, setSeeded] = useState(false)
  const [payMethod, setPayMethod] = useState<'NONE' | 'CASH' | 'UPI' | 'CARD'>('NONE')
  const [payAmount, setPayAmount] = useState('')
  if (po && meds && !seeded) { setSeeded(true); setLines(po.lines.filter((l) => l.pendingQty > 0).map((l) => { const m = meds.find((x) => x.id === l.medicineId); return { key: l.id, ordered: { qty: l.qty, pending: l.pendingQty }, medicineId: l.medicineId, name: m ? medName(m) : 'Medicine', batchNo: '', expiry: '', qty: String(l.pendingQty), cost: String(l.costPaise / 100), ...fromBook(m) } })) }
  const total = lines.reduce((a, l) => a + Number(l.qty || 0) * Math.round(Number(l.cost || 0) * 100), 0)
  const today = istDate()
  // Scan each carton's barcode while booking in goods: a new line appears, or the quantity of the same medicine goes up by one.
  useScanner(async (code) => {
    const m = (await api<Medicine[]>(`/medicines?barcode=${encodeURIComponent(code)}`).catch(() => []))[0]
    if (!m) return false
    setLines((ls) => ls.some((l) => l.medicineId === m.id) ? ls.map((l) => (l.medicineId === m.id ? { ...l, qty: String(Number(l.qty || 0) + 1) } : l)) : [...ls, { key: crypto.randomUUID(), medicineId: m.id, name: medName(m), batchNo: '', expiry: '', qty: '1', cost: '', ...fromBook(m) }])
    return true
  })
  const save = useMoney<unknown, boolean>({
    scope: 'goods-receipt', label: `Goods received, ${rupees(total)}`, path: '/goods-receipts',
    body: (acceptExtra) => ({
      supplierId, poId: po?.id, acceptExtra, billNo: billNo || undefined, billDate: billDate || undefined,
      lines: lines.map((l) => ({ medicineId: l.medicineId, batchNo: l.batchNo, expiryDate: l.expiry, qty: Number(l.qty), costPaise: paiseOf(l.cost), gstPercent: l.gst === '' ? undefined : Number(l.gst), hsnCode: l.hsn || undefined })),
      payment: payMethod !== 'NONE' && Number(payAmount) > 0 ? { method: payMethod, amountPaise: paiseOf(payAmount) } : undefined,
    }),
    onSuccess: () => { for (const k of ['reorder', 'purchase-orders', 'goods-receipts', 'suppliers', 'medicines', 'pharmacy-alerts', 'batches']) void qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  // A few more than ordered, within what suppliers usually round up by: the person counting confirms it.
  const extra = save.error instanceof ApiError && save.error.code === 'CONFIRM_EXTRA' ? save.error.body?.extra as { name: string; pending: number; arriving: number }[] : null
  useEffect(() => {
    if (extra) void ask({ title: 'More has arrived than was ordered', body: extra.map((x) => `${x.name}: ${x.arriving} counted, ${x.pending} still due.`).join(' '), yes: 'Accept the extra' }).then((v) => v !== null && save.send(true))
  }, [save.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, p: Partial<GrnLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const ok = supplierId && lines.length > 0 && lines.every((l) => l.batchNo && l.expiry > today && Number(l.qty) > 0 && l.cost !== '' && hsnReady(l.hsn))
  return (
    <Modal title={po ? `Receive goods for ${po.poNo}` : 'Receive goods'} onClose={onClose} size="xl">
      <Hold m={save} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Supplier"><Select value={supplierId} onChange={setSupplierId} disabled={!!po} placeholder="Choose supplier" options={(suppliers ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))} /></Field>
          <Field label="Supplier bill no."><input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
          <Field label="Bill date"><input type="date" className={inputCls} max={today} min={addDaysTo(today, -366)} value={billDate} onChange={(e) => setBillDate(e.target.value)} /></Field>
        </div>
        <div className="overflow-x-auto"><div className="min-w-[700px] space-y-2">
          {lines.length > 0 && <div className="grid grid-cols-[1.2fr_90px_146px_62px_72px_52px_92px_20px] gap-2 text-xs font-semibold text-muted"><span>Medicine</span><span>Batch no.</span><span>Expiry</span><span>Qty</span><span>Cost ₹</span><span>GST %</span><span>HSN</span><span /></div>}
          {lines.map((l, i) => (
            <div key={l.key} className="grid grid-cols-[1.2fr_90px_146px_62px_72px_52px_92px_20px] items-center gap-2"><span className="min-w-0 text-sm font-medium"><span className="block truncate">{l.name}</span>
              <span className="flex flex-wrap gap-x-2 text-xs font-normal text-muted">{l.ordered && <span>{l.ordered.pending} of {l.ordered.qty} due</span>}<button type="button" className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => setLines([...lines.slice(0, i + 1), { ...l, key: crypto.randomUUID(), ordered: undefined, batchNo: '', expiry: '', qty: '' }, ...lines.slice(i + 1)])}>Another batch</button></span></span>
              <input className={`${inputCls} !py-2`} value={l.batchNo} onChange={(e) => set(i, { batchNo: e.target.value })} aria-label="Batch number" />
              <input type="date" className={clsx(inputCls, '!py-2', l.expiry && l.expiry <= today && 'border-red-300')} min={today} value={l.expiry} onChange={(e) => set(i, { expiry: e.target.value })} aria-label="Expiry" />
              <input className={`${inputCls} !py-2`} inputMode="numeric" value={l.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, '') })} aria-label="Quantity" />
              <input className={`${inputCls} !py-2`} inputMode="decimal" value={l.cost} onChange={(e) => set(i, { cost: e.target.value.replace(/[^\d.]/g, '') })} aria-label="Cost, GST included" />
              <input className={`${inputCls} !px-2 !py-2`} inputMode="numeric" maxLength={2} value={l.gst} onChange={(e) => set(i, { gst: e.target.value.replace(/\D/g, '') })} aria-label="GST percent on the supplier's bill" />
              <HsnInput className="!px-2 !py-2" value={l.hsn} onChange={(hsn) => set(i, { hsn })} ariaLabel="HSN code on the supplier's bill" />
              <button className="text-muted hover:text-red-600" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button></div>
          ))}
        </div></div>
        {lines.length > 0 && <p className="text-xs text-muted">Copy batch, expiry, GST and HSN from the supplier's bill. The cost is per unit with GST included. {lines.some((l) => !hsnReady(l.hsn)) && <span className="text-red-600">{HSN_HINT}</span>}</p>}
        {po ? <p className="text-xs text-muted">Remove what did not come. The order stays open for the rest. Something that was not ordered is received separately, without the order.</p> : <MedicineSearch placeholder="Add a medicine received" onPick={(m: Medicine) => !lines.some((l) => l.medicineId === m.id) && setLines([...lines, { key: crypto.randomUUID(), medicineId: m.id, name: medName(m), batchNo: '', expiry: '', qty: '', cost: '', ...fromBook(m) }])} />}
        <div className="grid items-end gap-3 sm:grid-cols-3">
          <Field label="Pay now (optional)"><Select value={payMethod} onChange={setPayMethod} options={[{ value: 'NONE', label: 'Pay later' }, { value: 'CASH', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'CARD', label: 'Card' }]} /></Field>
          {payMethod !== 'NONE' && <Field label="Amount ₹"><input className={inputCls} inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(onlyAmount(e.target.value))} placeholder={String(total / 100)} /></Field>}
        </div>
        <div className="flex items-center gap-3"><p className="mr-auto text-sm text-muted">Bill total <b className="text-ink">{rupees(total)}</b></p><Button disabled={!ok} onClick={() => save.send(false)}><PackagePlus size={16} /> {save.isPending ? 'Saving…' : 'Add to stock'}</Button></div>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={save} hide={!!extra} /></div>
    </Modal>
  )
}

interface PoDetail extends PO { receipts: { id: string; grnNo: string; createdAt: string; billNo: string | null }[] }

/** What was ordered, what has come and what is still due, line by line, with the deliveries it came in. */
function PoLines({ id }: { id: string }) {
  const { data: meds } = useQuery({ queryKey: ['medicines', 'all'], queryFn: () => api<Medicine[]>('/medicines?all=1') })
  const q = useQuery({ queryKey: ['purchase-orders', id], queryFn: () => api<PoDetail>(`/purchase-orders/${id}`) })
  return (
    <tr className="bg-surface/60"><td colSpan={7} className="px-4 py-3">
      {q.isLoading ? <Loading /> : q.error || !q.data ? <LoadError error={q.error} retry={() => void q.refetch()} what="The order" /> : (
        <div className="space-y-3">
          <table className="w-full text-sm"><thead className="text-xs text-muted"><tr><th className="py-1 text-left font-semibold">Medicine</th><th className="text-right font-semibold">Ordered</th><th className="text-right font-semibold">Received</th><th className="text-right font-semibold">Still due</th></tr></thead>
            <tbody>{q.data.lines.map((l) => { const m = meds?.find((x) => x.id === l.medicineId); return <tr key={l.id}><td className="py-1">{m ? medName(m) : 'Medicine'}</td><td className="text-right">{l.qty}</td><td className="text-right">{l.receivedQty}</td><td className={clsx('text-right font-semibold', l.pendingQty > 0 ? 'text-amber-700' : 'text-muted')}>{l.pendingQty}</td></tr> })}</tbody></table>
          <p className="text-xs text-muted">{q.data.receipts.length ? `Deliveries: ${q.data.receipts.map((r) => `${r.grnNo} on ${fmtDate(r.createdAt)}${r.billNo ? ` (bill ${r.billNo})` : ''}`).join(', ')}` : 'Nothing has arrived yet.'}</p>
        </div>
      )}
    </td></tr>
  )
}

export default function Purchases() {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'reorder' | 'orders' | 'receipts'>('reorder')
  const [po, setPo] = useState<OrderLine[] | null>(null)
  const [receive, setReceive] = useState<PO | 'new' | null>(null)
  const sug = useQuery({ queryKey: ['reorder'], queryFn: () => api<Suggestion[]>('/pharmacy/reorder-suggestions') })
  const orders = useQuery({ queryKey: ['purchase-orders'], queryFn: () => api<PO[]>('/purchase-orders'), enabled: tab === 'orders' })
  const grns = useQuery({ queryKey: ['goods-receipts'], queryFn: () => api<GRN[]>('/goods-receipts'), enabled: tab === 'receipts' })
  const ask = useAsk()
  const [shown, setShown] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const act = useMutation({ mutationFn: (v: { id: string; what: 'order' | 'cancel' | 'close'; reason?: string }) => api(`/purchase-orders/${v.id}/${v.what}`, { method: 'POST', body: JSON.stringify(v.reason ? { reason: v.reason } : {}) }), onSuccess: () => qc.invalidateQueries({ queryKey: ['purchase-orders'] }) })
  const toLines = (rows: Suggestion[]): OrderLine[] => rows.map((s) => ({ medicineId: s.medicineId, name: s.name, qty: String(s.suggestedQty), cost: String(s.lastCostPaise / 100) }))
  return (
    <div>
      <PageHead title="Purchases" sub="Reorder, place purchase orders and book in supplier deliveries">
        <Tabs value={tab} onChange={setTab} tabs={[{ k: 'reorder', label: `Reorder${sug.data?.length ? ` (${sug.data.length})` : ''}` }, { k: 'orders', label: 'Purchase orders' }, { k: 'receipts', label: 'Goods received' }]} />
        <Button variant="ghost" onClick={() => setPo([])}><Plus size={16} /> New order</Button>
        <Button onClick={() => setReceive('new')}><PackagePlus size={16} /> Receive goods</Button>
      </PageHead>
      {tab === 'reorder' && (
        <>
          <div className="mb-3 flex items-center gap-3"><p className="mr-auto text-sm text-muted">Items at or below their reorder level in this branch. Suggested quantity brings stock to twice the reorder level.</p>
            <Button disabled={picked.size === 0} onClick={() => setPo(toLines((sug.data ?? []).filter((s) => picked.has(s.medicineId))))}>Create order from {picked.size || 'selected'}</Button></div>
          <Table head={['', 'Medicine', 'In stock', 'Reorder at', 'Suggested', 'Last cost']} empty={sug.data?.length === 0 ? 'Nothing needs reordering right now.' : undefined}>
            {sug.data?.map((s) => (
              <tr key={s.medicineId}><td className="px-4 py-3"><input type="checkbox" aria-label={`Select ${s.name}`} checked={picked.has(s.medicineId)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(s.medicineId); else n.delete(s.medicineId); setPicked(n) }} /></td>
                <td className="px-4 py-3 font-medium">{s.name}</td><td className="px-4 py-3"><b className={s.onHand === 0 ? 'text-red-600' : 'text-amber-700'}>{s.onHand}</b></td><td className="px-4 py-3 text-muted">{s.reorderLevel}</td><td className="px-4 py-3">{s.suggestedQty}</td><td className="px-4 py-3 text-muted">{rupees(s.lastCostPaise)}</td></tr>
            ))}
          </Table>
        </>
      )}
      {tab === 'orders' && orders.error && <LoadError error={orders.error} retry={() => void orders.refetch()} what="The orders" />}
      {tab === 'orders' && !orders.error && (
        <Table head={['Order', 'Supplier', 'Date', 'Items', 'Value', 'Status', '']} empty={orders.data?.length === 0 ? 'No purchase orders yet.' : undefined}>
          {orders.data?.map((o) => (
            <Fragment key={o.id}><tr><td className="px-4 py-3 font-semibold"><button className="whitespace-nowrap rounded text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" aria-expanded={shown === o.id} onClick={() => setShown(shown === o.id ? null : o.id)}>{o.poNo}</button></td><td className="px-4 py-3">{o.supplier.name}</td><td className="px-4 py-3 text-muted">{fmtDate(o.createdAt)}</td><td className="px-4 py-3">{o.lines.length}</td><td className="px-4 py-3">{rupees(o.lines.reduce((a, l) => a + l.qty * l.costPaise, 0))}</td>
              <td className="px-4 py-3"><span className={clsx('whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold', tone[o.status])}>{word[o.status]}</span>{o.status === 'PARTIAL' && <span className="mt-1 block text-xs text-muted">{o.receivedPercent}% in, {o.lines.filter((l) => l.pendingQty > 0).length} {o.lines.filter((l) => l.pendingQty > 0).length === 1 ? 'item' : 'items'} still due</span>}{o.closeReason && <span className="mt-1 block text-xs text-muted">{o.closeReason}</span>}</td>
              <td className="px-3 py-3 text-right"><span className="inline-flex gap-1">
                {o.status === 'DRAFT' && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => act.mutate({ id: o.id, what: 'order' })}>Place</Button>}
                {OPEN.includes(o.status) && <Button className="!px-3 !py-1.5 text-xs" onClick={() => setReceive(o)}>Receive</Button>}
                {(o.status === 'DRAFT' || o.status === 'ORDERED') && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => void ask({ title: `Cancel ${o.poNo}?`, body: 'Nothing on it has arrived. Tell the supplier as well.', yes: 'Cancel the order', danger: true }).then((v) => v !== null && act.mutate({ id: o.id, what: 'cancel' }))}>Cancel</Button>}
                {o.status === 'PARTIAL' && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => void ask({ title: `Close ${o.poNo} short?`, body: 'What has come stays in stock. The rest is no longer expected.', yes: 'Close the order', input: { label: 'Why will the rest not come?', placeholder: 'Supplier is out of stock' } }).then((reason) => reason && act.mutate({ id: o.id, what: 'close', reason }))}>Close short</Button>}
              </span></td></tr>
              {shown === o.id && <PoLines id={o.id} />}</Fragment>
          ))}
        </Table>
      )}
      {tab === 'receipts' && (
        <Table head={['Receipt', 'Supplier', 'Bill', 'Date', 'Items', 'Total', 'Paid']} empty={grns.data?.length === 0 ? 'No deliveries received yet.' : undefined}>
          {grns.data?.map((g) => <tr key={g.id}><td className="px-4 py-3 font-semibold">{g.grnNo}</td><td className="px-4 py-3">{g.supplier.name}</td><td className="px-4 py-3 text-muted">{g.billNo ?? '-'}</td><td className="px-4 py-3 text-muted">{fmtDate(g.createdAt)}</td><td className="px-4 py-3">{g.lines.length}</td><td className="px-4 py-3">{rupees(g.totalPaise)}</td><td className="px-4 py-3">{g.paidPaise >= g.totalPaise ? <span className="font-semibold text-brand-700">Paid</span> : <span className="text-amber-700">{rupees(g.totalPaise - g.paidPaise)} due</span>}</td></tr>)}
        </Table>
      )}
      {act.error && <p className="mt-3 text-sm text-red-600">{(act.error as Error).message}</p>}
      {po && <PoModal seed={po} onClose={() => { setPo(null); setPicked(new Set()) }} />}
      {receive && <ReceiveModal po={receive === 'new' ? null : receive} onClose={() => setReceive(null)} />}
    </div>
  )
}
