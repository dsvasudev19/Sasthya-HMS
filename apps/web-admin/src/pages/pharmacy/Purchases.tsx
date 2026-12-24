import { Empty, numCls, PageHeader, Pill, RowMenu, Table, Tabs, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, PackagePlus, Plus, Trash2 } from 'lucide-react'
import { Fragment, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import MedicineSearch from '../../components/MedicineSearch'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { readDraft, useDraft } from '../../lib/drafts'
import { fmtDate, rupees } from '../../lib/format'
import { onlyAmount, paiseOf, useMoney } from '../../lib/money'
import type { Medicine } from '../../lib/types'
import { medName } from './shared'
import { useSuppliers } from './Suppliers'

interface Suggestion { medicineId: string; name: string; onHand: number; reorderLevel: number; suggestedQty: number; lastCostPaise: number }
export interface PO { id: string; poNo: string; status: 'DRAFT' | 'ORDERED' | 'PARTIAL' | 'RECEIVED' | 'CLOSED' | 'CANCELLED'; receivedPercent: number; closeReason: string | null; createdAt: string; supplier: { name: string }; supplierId: string; lines: { id: string; medicineId: string; qty: number; receivedQty: number; pendingQty: number; costPaise: number }[]; notes: string | null }
interface GRN { id: string; grnNo: string; billNo: string | null; totalPaise: number; paidPaise: number; createdAt: string; supplier: { name: string }; lines: { id: string; medicineId: string; batchNo: string; expiryDate: string; qty: number; freeQty: number; costPaise: number; mrpPaise: number | null }[] }
const STATE: Record<PO['status'], [string, string]> = {
  DRAFT: ['Not sent yet', 'bg-surface text-muted ring-1 ring-line'], ORDERED: ['Ordered', 'bg-sky-50 text-sky-800'], PARTIAL: ['Partly received', 'bg-amber-50 text-amber-800'],
  RECEIVED: ['Received', 'bg-brand-50 text-brand-800'], CLOSED: ['Closed short', 'bg-surface text-muted ring-1 ring-line'], CANCELLED: ['Cancelled', 'bg-surface text-muted ring-1 ring-line'],
}
const OPEN = ['DRAFT', 'ORDERED', 'PARTIAL']
const useNames = () => { const { data } = useQuery({ queryKey: ['medicines', 'all'], queryFn: () => api<Medicine[]>('/medicines?all=1') }); return (id: string) => { const m = data?.find((x) => x.id === id); return m ? medName(m) : 'Medicine' } }

interface OrderLine { medicineId: string; name: string; qty: string; cost: string }

function OrderModal({ seed, onClose, onPlaced }: { seed: OrderLine[]; onClose: () => void; onPlaced: () => void }) {
  const qc = useQueryClient()
  const { data: suppliers } = useSuppliers()
  const [supplierId, setSupplierId] = useState('')
  const [lines, setLines] = useState<OrderLine[]>(seed)
  const [notes, setNotes] = useState('')
  const total = lines.reduce((a, l) => a + Number(l.qty || 0) * paiseOf(l.cost), 0)
  const save = useMoney<PO, boolean>({
    scope: 'purchase-order', label: `Purchase order of ${rupees(total)}`, path: '/purchase-orders',
    body: (placeOrder) => ({ supplierId, notes: notes || undefined, placeOrder, lines: lines.map((l) => ({ medicineId: l.medicineId, qty: Number(l.qty), costPaise: paiseOf(l.cost) })) }),
    onSuccess: (r) => { for (const k of ['purchase-orders', 'reorder']) void qc.invalidateQueries({ queryKey: [k] }); toast(r.status === 'DRAFT' ? `${r.poNo} saved, not sent yet` : `${r.poNo} placed. Print or share it from the list`); onPlaced() },
  })
  const set = (i: number, p: Partial<OrderLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const ok = supplierId && lines.length > 0 && lines.every((l) => Number(l.qty) > 0 && l.cost !== '')
  return (
    <Modal title="New purchase order" onClose={onClose} size="xl" dirty={seed.length > 0 || lines.length > 0 || undefined}>
      <Hold m={save} className="space-y-4">
        <Field label="Supplier" required className="max-w-md"><Select value={supplierId} onChange={setSupplierId} placeholder="Choose the supplier" ariaLabel="Supplier" options={(suppliers ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name, hint: s.phone ?? undefined }))} /></Field>
        {lines.length > 0 && (
          <Table label="What to order" dense minWidth={560} head={['Medicine', { label: 'Quantity', right: true, className: 'w-28' }, { label: 'Cost of one (₹)', right: true, className: 'w-36' }, { label: 'Amount', right: true }, { label: '', sr: 'Actions' }]}>
            {lines.map((l, i) => (
              <tr key={l.medicineId}><td className="font-medium">{l.name}</td>
                <td><input className={`${inputCls} !py-2 text-right tabular-nums`} inputMode="numeric" value={l.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, '') })} aria-label={`Quantity of ${l.name}`} /></td>
                <td><input className={`${inputCls} !py-2 text-right tabular-nums`} inputMode="decimal" value={l.cost} onChange={(e) => set(i, { cost: onlyAmount(e.target.value) })} aria-label={`Cost of one ${l.name}`} /></td>
                <td className={numCls}>{rupees(Number(l.qty || 0) * paiseOf(l.cost))}</td>
                <td className="text-right"><button type="button" className="rounded-lg p-2 text-muted outline-none hover:text-red-700 focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`Take out ${l.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button></td></tr>
            ))}
          </Table>
        )}
        <MedicineSearch placeholder="Add a medicine" onPick={(m) => !lines.some((l) => l.medicineId === m.id) && setLines([...lines, { medicineId: m.id, name: medName(m), qty: '', cost: '' }])} />
        <Field label="Note to the supplier (optional)"><input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="flex flex-wrap items-center gap-2"><p className="mr-auto text-sm text-muted">Order value <b className="tabular-nums text-ink">{rupees(total)}</b></p><Button variant="ghost" disabled={!ok} onClick={() => save.send(false)}>Save for later</Button><Button disabled={!ok} onClick={() => save.send(true)}>{save.isPending ? 'Saving…' : 'Place order'}</Button></div>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={save} /></div>
    </Modal>
  )
}

interface OrderDetail extends PO { receipts: { id: string; grnNo: string; createdAt: string; billNo: string | null }[] }

/** What was ordered, what has come and what is still due, line by line, with the deliveries it came in. */
function OrderLines({ id }: { id: string }) {
  const name = useNames()
  const q = useQuery({ queryKey: ['purchase-orders', id], queryFn: () => api<OrderDetail>(`/purchase-orders/${id}`) })
  return (
    <tr className="bg-surface/60"><td colSpan={7}>
      <Load q={q} what="The order">{(o) => (
        <div className="space-y-3">
          <table className="w-full max-w-2xl text-sm [&_td]:!px-0 [&_td]:!py-1"><thead className="text-xs text-muted"><tr><th className="!px-0 !py-1 text-left font-semibold">Medicine</th><th className="!p-1 text-right font-semibold">Ordered</th><th className="!p-1 text-right font-semibold">Received</th><th className="!p-1 text-right font-semibold">Still due</th></tr></thead>
            <tbody>{o.lines.map((l) => <tr key={l.id}><td>{name(l.medicineId)}</td><td className={numCls}>{l.qty}</td><td className={numCls}>{l.receivedQty}</td><td className={clsx(numCls, l.pendingQty > 0 ? 'font-semibold text-ink' : 'text-muted')}>{l.pendingQty}</td></tr>)}</tbody></table>
          <p className="text-xs text-muted">{o.receipts.length ? `Deliveries: ${o.receipts.map((r) => `${r.grnNo} on ${fmtDate(r.createdAt)}${r.billNo ? ` (bill ${r.billNo})` : ''}`).join(', ')}` : 'Nothing has arrived yet.'}{o.notes ? ` Note: ${o.notes}` : ''}</p>
        </div>
      )}</Load>
    </td></tr>
  )
}
const Opener = ({ open, onClick, children }: { open: boolean; onClick: () => void; children: string }) => <button className="inline-flex items-center gap-1 whitespace-nowrap rounded font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500" aria-expanded={open} onClick={onClick}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{children}</button>

type Tab = 'reorder' | 'orders' | 'receipts'
export default function Purchases() {
  const qc = useQueryClient(), nav = useNavigate(), ask = useAsk(), name = useNames()
  const { branchId } = useAuth()
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab'), tab: Tab = asked === 'orders' || asked === 'receipts' ? asked : 'reorder'
  const [order, setOrder] = useState<OrderLine[] | null>(null)
  const sug = useQuery({ queryKey: ['reorder'], queryFn: () => api<Suggestion[]>('/pharmacy/reorder-suggestions') })
  const orders = useQuery({ queryKey: ['purchase-orders'], queryFn: () => api<PO[]>('/purchase-orders') })
  const grns = useQuery({ queryKey: ['goods-receipts'], queryFn: () => api<GRN[]>('/goods-receipts'), enabled: tab === 'receipts' })
  const [shown, setShown] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const half = useDraft(`receive:${branchId}:new`)
  const act = useMutation({ mutationFn: (v: { id: string; what: 'order' | 'cancel' | 'close'; reason?: string; said: string }) => api(`/purchase-orders/${v.id}/${v.what}`, { method: 'POST', body: JSON.stringify(v.reason ? { reason: v.reason } : {}) }), onSuccess: (_, v) => { toast(v.said); void qc.invalidateQueries({ queryKey: ['purchase-orders'] }) } })
  const paper = useMutation({ mutationFn: (o: PO) => openFile(`/purchase-orders/${o.id}/pdf`) })
  const toLines = (rows: Suggestion[]): OrderLine[] => rows.map((s) => ({ medicineId: s.medicineId, name: s.name, qty: String(s.suggestedQty), cost: String(s.lastCostPaise / 100) }))
  const waiting = orders.data?.filter((o) => OPEN.includes(o.status)).length
  const receive = (o?: PO) => nav(`/pharmacy/purchases/receive${o ? `?po=${o.id}` : ''}`)
  const menu = (o: PO) => [
    { label: 'Open the order (PDF)', hint: 'To print or send to the supplier', onSelect: () => paper.mutate(o) },
    o.status === 'DRAFT' && { label: 'Mark as sent to the supplier', onSelect: () => act.mutate({ id: o.id, what: 'order', said: `${o.poNo} placed` }) },
    (o.status === 'DRAFT' || o.status === 'ORDERED') && { label: 'Cancel the order', danger: true, onSelect: () => void ask({ title: `Cancel ${o.poNo}?`, body: 'Nothing on it has arrived. Tell the supplier as well.', yes: 'Cancel the order', danger: true }).then((v) => v !== null && act.mutate({ id: o.id, what: 'cancel', said: `${o.poNo} cancelled` })) },
    o.status === 'PARTIAL' && { label: 'Close it short', hint: 'The rest will not come', onSelect: () => void ask({ title: `Close ${o.poNo} short?`, body: 'What has come stays in stock. The rest is no longer expected.', yes: 'Close the order', input: { label: 'Why will the rest not come?', placeholder: 'Supplier is out of stock' } }).then((reason) => reason && act.mutate({ id: o.id, what: 'close', reason, said: `${o.poNo} closed` })) },
  ]
  return (
    <div>
      <PageHeader title="Purchases" sub="What to order, what is on its way and what was delivered.">
        <Button variant="ghost" onClick={() => setOrder([])}><Plus size={16} /> New order</Button>
        <Button onClick={() => receive()}><PackagePlus size={16} /> Receive goods</Button>
      </PageHeader>
      {!!half && <p role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200"><span className="mr-auto">A delivery with {readDraft<{ lines: unknown[] }>(`receive:${branchId}:new`)?.lines.length ?? 0} lines is half typed in. It is not in stock yet.</span><Button size="sm" variant="ghost" onClick={() => receive()}>Go on with it</Button></p>}
      <div className="mb-4"><Tabs value={tab} onChange={(t) => { act.reset(); setParams(t === 'reorder' ? {} : { tab: t }) }} tabs={[{ key: 'reorder', label: 'To order', count: sug.data?.length, alert: true }, { key: 'orders', label: 'Orders', count: waiting }, { key: 'receipts', label: 'Goods received' }]} /></div>
      <Problem error={act.error ?? paper.error} />
      {tab === 'reorder' && <Load q={sug} what="The list of what to order">{(rows) => (
        <>
          <Toolbar><p className="mr-auto max-w-2xl text-sm text-muted">Medicines at or below their reorder level in this branch. The quantity suggested brings each to twice that level.</p>
            <Button variant="ghost" disabled={picked.size === 0} onClick={() => setOrder(toLines(rows.filter((s) => picked.has(s.medicineId))))}>{picked.size ? `Order ${picked.size} ${picked.size === 1 ? 'medicine' : 'medicines'}` : 'Tick what to order'}</Button></Toolbar>
          <Table label="Medicines to order" head={[{ label: rows.length > 0 && <input type="checkbox" className="size-4" aria-label="Tick all" checked={picked.size === rows.length} onChange={(e) => setPicked(new Set(e.target.checked ? rows.map((s) => s.medicineId) : []))} />, className: 'w-10' }, 'Medicine', { label: 'In stock', right: true }, { label: 'Reorder at', right: true }, { label: 'Suggested', right: true }, { label: 'Last cost of one', right: true }]} empty={rows.length ? undefined : <Empty>Nothing is running low.</Empty>}>
            {rows.map((s) => (
              <tr key={s.medicineId}><td><input type="checkbox" className="size-4" aria-label={`Order ${s.name}`} checked={picked.has(s.medicineId)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(s.medicineId); else n.delete(s.medicineId); setPicked(n) }} /></td>
                <td className="font-medium">{s.name}</td><td className={numCls}>{s.onHand === 0 ? <Pill className="bg-red-50 text-red-700">Out</Pill> : s.onHand}</td><td className={`${numCls} text-muted`}>{s.reorderLevel}</td><td className={numCls}>{s.suggestedQty}</td><td className={`${numCls} text-muted`}>{rupees(s.lastCostPaise)}</td></tr>
            ))}
          </Table>
        </>
      )}</Load>}
      {tab === 'orders' && <Load q={orders} what="The orders">{(list) => (
        <>
          <Table label="Purchase orders" minWidth={760} head={['Order', 'Supplier', 'Date', { label: 'Items', right: true }, { label: 'Value', right: true }, 'State', { label: '', sr: 'Actions' }]} empty={list.length ? undefined : <Empty>No purchase orders yet. Start one from “To order”.</Empty>}>
            {list.map((o) => {
              const due = o.lines.filter((l) => l.pendingQty > 0).length
              return (
                <Fragment key={o.id}><tr><td><Opener open={shown === o.id} onClick={() => setShown(shown === o.id ? null : o.id)}>{o.poNo}</Opener></td><td>{o.supplier.name}</td><td className="whitespace-nowrap text-muted">{fmtDate(o.createdAt)}</td><td className={numCls}>{o.lines.length}</td><td className={numCls}>{rupees(o.lines.reduce((a, l) => a + l.qty * l.costPaise, 0))}</td>
                  <td><Pill className={STATE[o.status][1]}>{STATE[o.status][0]}</Pill>{o.status === 'PARTIAL' && <span className="mt-1 block text-xs text-muted">{due} {due === 1 ? 'item' : 'items'} still due</span>}{o.closeReason && <span className="mt-1 block text-xs text-muted">{o.closeReason}</span>}</td>
                  <td><span className="flex items-center justify-end gap-1">{OPEN.includes(o.status) && <Button size="sm" variant="ghost" onClick={() => receive(o)}>Receive</Button>}<RowMenu label={`Actions for ${o.poNo}`} items={menu(o)} /></span></td></tr>
                  {shown === o.id && <OrderLines id={o.id} />}</Fragment>
              )
            })}
          </Table>
          {list.length >= 80 && <p className="mt-2 text-xs text-muted">The last 80 orders are shown.</p>}
        </>
      )}</Load>}
      {tab === 'receipts' && <Load q={grns} what="The deliveries">{(list) => (
        <>
          <Table label="Goods received" minWidth={760} head={['Receipt', 'Supplier', 'Bill no.', 'Received', { label: 'Items', right: true }, { label: 'Total', right: true }, { label: 'Still to pay', right: true }]} empty={list.length ? undefined : <Empty>No deliveries yet.</Empty>}>
            {list.map((g) => (
              <Fragment key={g.id}><tr><td><Opener open={shown === g.id} onClick={() => setShown(shown === g.id ? null : g.id)}>{g.grnNo}</Opener></td><td>{g.supplier.name}</td><td className="text-muted">{g.billNo ?? '-'}</td><td className="whitespace-nowrap text-muted">{fmtDate(g.createdAt)}</td><td className={numCls}>{g.lines.length}</td><td className={numCls}>{rupees(g.totalPaise)}</td><td className={numCls}>{g.paidPaise >= g.totalPaise ? <span className="text-muted">Paid</span> : rupees(g.totalPaise - g.paidPaise)}</td></tr>
                {shown === g.id && <tr className="bg-surface/60"><td colSpan={7}><ul className="max-w-2xl space-y-1 text-sm">{g.lines.map((l) => <li key={l.id} className="flex justify-between gap-4"><span>{name(l.medicineId)} <span className="text-xs text-muted">batch {l.batchNo}, expires {fmtDate(l.expiryDate)}</span></span><span className="whitespace-nowrap tabular-nums">{l.qty}{l.freeQty > 0 && ` + ${l.freeQty} free`} × {rupees(l.costPaise)}{l.mrpPaise !== null && <span className="text-muted">, MRP {rupees(l.mrpPaise)}</span>}</span></li>)}</ul></td></tr>}</Fragment>
            ))}
          </Table>
          {list.length >= 80 && <p className="mt-2 text-xs text-muted">The last 80 deliveries are shown. Older ones are in each supplier’s account.</p>}
        </>
      )}</Load>}
      {order && <OrderModal seed={order} onClose={() => setOrder(null)} onPlaced={() => { setOrder(null); setPicked(new Set()); setParams({ tab: 'orders' }) }} />}
    </div>
  )
}
