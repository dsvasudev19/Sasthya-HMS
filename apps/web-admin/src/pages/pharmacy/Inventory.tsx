import { Empty, numCls, PageHeader, RowMenu, rowCls, SearchBox, Table, Tabs, toast, Toolbar } from '@hms/ui-web'
import { istDate } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ClipboardList, Download, Plus, Upload } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fieldError, restOf } from '../../lib/unsaved'
import { fmtDate, fmtTime, rupees } from '../../lib/format'
import { Load, Notice, Problem } from '../../components/States'
import { HSN_HINT, HsnInput, hsnReady } from '../../components/TaxFields'
import { ISSUE, RATE_ISSUES, scheduleBadge, SCHEDULE_OPTIONS, taxText, treatmentInput, treatmentOf, treatmentOptions, type ScheduleClass, type Treatment } from '../../lib/tax'
import { onlyAmount, paiseOf, useMoney } from '../../lib/money'
import { useDebounced, usePaged } from '../../lib/paged'
import type { Batch, Medicine } from '../../lib/types'
import MedicineImport from './MedicineImport'
import TaxCheck, { useGoodsTax } from './TaxCheck'
import ExpiryInput from './ExpiryInput'
import { csv, expiresSoon, medName, Schedule, StockPill } from './shared'
import WriteOff, { STOCK_KEYS, type Shelf } from './WriteOff'

const FORMS = ['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'OINTMENT', 'DROPS', 'OTHER'].map((f) => ({ value: f, label: f.charAt(0) + f.slice(1).toLowerCase() }))

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function MedicineModal({ med, onClose }: { med: Medicine | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({
    name: med?.name ?? '', genericName: med?.genericName ?? '', strength: med?.strength ?? '', form: med?.form ?? 'TABLET', unitLabel: med?.unitLabel ?? 'tablet',
    price: med ? String(med.pricePaise / 100) : '', reorder: String(med?.reorderLevel ?? 20),
    packSize: String(med?.packSize ?? 1), packLabel: med?.packLabel ?? 'strip', barcode: med?.barcode ?? '', manufacturer: med?.manufacturer ?? '', hsn: med?.hsnCode ?? '', rack: med?.rack ?? '', active: med?.active ?? true,
  })
  // New medicines start with nothing chosen: a guessed rate or schedule would go straight onto bills.
  const saved = med ? treatmentOf(med) : ''
  const [tax, setTax] = useState<Treatment>(saved)
  const [schedule, setSchedule] = useState<ScheduleClass | ''>(med?.scheduleClass ?? '')
  const goods = useGoodsTax()
  const nil = goods.data?.nilMedicines.find((n) => ` ${words(`${f.name} ${f.genericName}`)} `.includes(` ${words(n)} `))
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name, genericName: f.genericName || undefined, strength: f.strength || undefined, form: f.form, unitLabel: f.unitLabel, packSize: Math.max(1, Number(f.packSize) || 1), packLabel: f.packLabel || 'strip', pricePaise: paiseOf(f.price),
        reorderLevel: Number(f.reorder), ...(tax === saved ? {} : treatmentInput(tax)), barcode: f.barcode || undefined, manufacturer: f.manufacturer || undefined, hsnCode: f.hsn || undefined, rack: f.rack || undefined, scheduleClass: schedule === 'UNCLASSIFIED' || schedule === '' ? undefined : schedule,
      }
      return med ? api(`/medicines/${med.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, active: f.active }) }) : api('/medicines', { method: 'POST', body: JSON.stringify(body) })
    },
    onSuccess: () => { for (const k of ['medicines', 'tax-check', 'pharmacy-alerts']) void qc.invalidateQueries({ queryKey: [k] }); toast(med ? `${f.name} saved` : `${f.name} added`); onClose() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  return (
    <Modal title={med ? `Edit ${med.name}` : 'Add medicine'} onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2"><Field label="Name" required error={fieldError(save.error, 'name')}><input className={inputCls} required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field></div>
          <Field label="Strength"><input className={inputCls} placeholder="500 mg" value={f.strength} onChange={(e) => setF({ ...f, strength: e.target.value })} /></Field>
          <Field label="Generic name" hint="Allergy checks go by this."><input className={inputCls} placeholder="Amoxicillin + Clavulanic acid" value={f.genericName} onChange={(e) => setF({ ...f, genericName: e.target.value })} /></Field>
          <Field label="Form"><Select value={f.form} onChange={(v) => setF({ ...f, form: v })} options={FORMS} /></Field>
          <Field label="Sold per"><input className={inputCls} value={f.unitLabel} onChange={(e) => setF({ ...f, unitLabel: e.target.value })} /></Field>
          <Field label="Units in one pack"><input className={inputCls} inputMode="numeric" value={f.packSize} onChange={(e) => setF({ ...f, packSize: e.target.value.replace(/\D/g, '') })} placeholder="10 tablets to a strip" /></Field>
          <Field label="Pack is called"><input className={inputCls} value={f.packLabel} onChange={(e) => setF({ ...f, packLabel: e.target.value })} placeholder="strip" /></Field>
          <Field label={`Price of one ${f.unitLabel || 'unit'} (₹)`} required error={fieldError(save.error, 'pricePaise')} hint={Number(f.packSize) > 1 && Number(f.price) > 0 ? `${rupees(paiseOf(f.price) * Number(f.packSize))} a ${f.packLabel || 'pack'}, GST included` : 'MRP, GST included'}><input className={inputCls} inputMode="decimal" required value={f.price} onChange={(e) => setF({ ...f, price: onlyAmount(e.target.value) })} /></Field>
          <Field label="GST included in the price"><Select value={tax} onChange={setTax} placeholder={goods.data ? 'Choose' : 'Loading rates…'} disabled={!goods.data} options={treatmentOptions(goods.data?.goodsRates ?? [], { goods: true, saved: saved || undefined, undecided: true })} /></Field>
          <Field label="Reorder at" hint={`${f.unitLabel || 'unit'}s left in a branch`}><input className={inputCls} inputMode="numeric" value={f.reorder} onChange={(e) => setF({ ...f, reorder: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Barcode" error={fieldError(save.error, 'barcode')}><input className={inputCls} value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value.trim() })} placeholder="Scan or type" /></Field>
          <Field label="Manufacturer"><input className={inputCls} value={f.manufacturer} onChange={(e) => setF({ ...f, manufacturer: e.target.value })} /></Field>
          <Field label="HSN code"><HsnInput value={f.hsn} onChange={(hsn) => setF({ ...f, hsn })} placeholder="30049099" /></Field>
          <Field label="Rack / shelf"><input className={inputCls} value={f.rack} onChange={(e) => setF({ ...f, rack: e.target.value })} /></Field>
        </div>
        {goods.error && <Load q={goods} what="The GST rates">{() => null}</Load>}
        {!hsnReady(f.hsn) && <p className="text-xs text-red-600">{HSN_HINT}</p>}
        {nil && tax !== 'NIL' && <Notice>{nil} is on the list of medicines with nil GST (Notification 10/2025-Central Tax (Rate)). If this is that medicine, choose “Nil rated”.</Notice>}
        <Field label="Drug schedule, as printed on the label"><Select value={schedule} onChange={(v) => setSchedule(v)} placeholder="Choose from the label" options={schedule === 'UNCLASSIFIED' ? [{ value: 'UNCLASSIFIED', label: 'Scheduled, H or H1 not said' }, ...SCHEDULE_OPTIONS] : SCHEDULE_OPTIONS} /></Field>
        <p className="text-xs text-muted">The counter asks for the prescriber on Schedule H, H1 and X. H1 sales go into their own register.</p>
        {med && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> On sale. Untick when you stop stocking it: old bills keep it.</label>}
        <Problem error={restOf(save.error, 'name', 'barcode', 'pricePaise')} />
        <Button type="submit" className="w-full" disabled={!f.name || !f.price || !tax || !schedule || !hsnReady(f.hsn) || save.isPending}>{save.isPending ? 'Saving…' : med ? 'Save changes' : 'Add medicine'}</Button>
      </form>
    </Modal>
  )
}

const MOVE: Record<string, string> = { RECEIPT: 'Received', DISPENSE: 'Sold', RETURN: 'Returned by a customer', ADJUSTMENT: 'Written off or corrected', EXPIRY: 'Expired, written off', TRANSFER_IN: 'Came from another branch', TRANSFER_OUT: 'Sent to another branch' }

/** One medicine's batches: what is on the shelf, what happened to it, and where stock without a supplier's bill comes in. */
function StockModal({ med, onClose }: { med: Medicine; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const q = useQuery({ queryKey: ['batches', med.id], queryFn: () => api<{ batches: (Batch & { branch: { code: string } })[]; movements: { id: string; type: string; qty: number; createdAt: string; note: string | null; batch: { batchNo: string } | null }[] }>(`/medicines/${med.id}/batches`) })
  const [f, setF] = useState({ batchNo: '', expiry: '', qty: '', cost: '' })
  const [off, setOff] = useState<Shelf | null>(null)
  const [adding, setAdding] = useState(false)
  const receive = useMoney({
    scope: `receive:${med.id}`, label: `Stock of ${medName(med)}`, path: '/pharmacy/receipts', body: () => ({ medicineId: med.id, batchNo: f.batchNo, expiryDate: f.expiry, qty: Number(f.qty), costPaise: f.cost ? paiseOf(f.cost) : undefined }),
    onSuccess: () => { toast(`${f.qty} ${med.unitLabel}${Number(f.qty) === 1 ? '' : 's'} added to stock`); setF({ batchNo: '', expiry: '', qty: '', cost: '' }); setAdding(false); for (const k of STOCK_KEYS) void qc.invalidateQueries({ queryKey: [k] }) },
  })
  const today = istDate()
  return (
    <Modal title={medName(med)} onClose={onClose} size="lg">
      <Load q={q} what="The batches">{(data) => (
        <div className="space-y-5 text-sm">
          <Table label="Batches" minWidth={560} dense head={['Batch', 'Branch', 'Expiry', { label: 'Cost', right: true }, { label: 'In stock', right: true }, { label: 'Received', right: true }, { label: '', sr: 'Actions' }]} empty={data.batches.length ? undefined : <Empty>No stock received yet.</Empty>}>
            {data.batches.map((b) => {
              const expired = b.expiryDate.slice(0, 10) <= today
              return (
                <tr key={b.id}><td className="font-medium">{b.batchNo}</td><td className="text-muted">{b.branch.code}</td><td className={clsx('whitespace-nowrap', expired && b.qtyOnHand > 0 ? 'font-semibold text-red-700' : 'text-muted')}>{fmtDate(b.expiryDate)}{expired && b.qtyOnHand > 0 && ', expired'}</td><td className={numCls}>{b.costPaise === null ? '-' : rupees(b.costPaise)}</td><td className={`${numCls} font-medium`}>{b.qtyOnHand}</td><td className={`${numCls} text-muted`}>{b.qtyReceived}</td>
                  <td className="text-right">{can('pharmacy:write') && b.qtyOnHand > 0 && <Button size="sm" variant="ghost" onClick={() => setOff({ id: b.id, medicineId: med.id, name: medName(med), batchNo: b.batchNo, expiryDate: b.expiryDate, qtyOnHand: b.qtyOnHand, branch: b.branch.code })}>Write off</Button>}</td></tr>
              )
            })}
          </Table>
          {can('pharmacy:write') && !adding && !receive.unsure && <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Add stock without a supplier’s bill</Button>}
          {can('pharmacy:write') && (adding || receive.unsure) && (
            <form onSubmit={(e) => { e.preventDefault(); receive.send() }} className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
              <Hold m={receive} className="space-y-3">
                <p className="text-muted">For opening stock and samples. What a supplier delivered goes under <Link to="/pharmacy/purchases/receive" className="font-semibold text-brand-700 hover:underline">Purchases, Receive goods</Link>, so that the bill and what you owe are kept.</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Batch no."><input className={inputCls} required autoFocus maxLength={40} value={f.batchNo} onChange={(e) => setF({ ...f, batchNo: e.target.value })} /></Field>
                  <Field label="Expiry"><ExpiryInput value={f.expiry} onChange={(expiry) => setF({ ...f, expiry })} /></Field>
                  <Field label={`How many ${med.unitLabel}s`}><input className={inputCls} inputMode="numeric" required value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} /></Field>
                  <Field label="Cost of one (₹)"><input className={inputCls} placeholder="Optional" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: onlyAmount(e.target.value) })} /></Field>
                </div>
                <div className="flex gap-2"><Button type="submit" disabled={!f.batchNo || !(f.expiry > today) || !Number(f.qty)}>{receive.isPending ? 'Saving…' : 'Add to stock'}</Button><Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button></div>
              </Hold>
              <MoneyNotice m={receive} />
            </form>
          )}
          {data.movements.length > 0 && <div><p className="mb-2 font-semibold">Recent movements</p>
            <ul className="max-h-48 space-y-1.5 overflow-y-auto text-xs text-muted">{data.movements.map((m) => <li key={m.id} className="flex justify-between gap-3"><span>{fmtDate(m.createdAt)}, {fmtTime(m.createdAt)} · {MOVE[m.type] ?? 'Changed'}{m.batch ? `, batch ${m.batch.batchNo}` : ''}{m.note && !/^(EXPIRED|DAMAGE|COUNT_CORRECTION)$/.test(m.note) ? ` · ${m.note.replace(/^(EXPIRED|DAMAGE|COUNT_CORRECTION): /, '')}` : ''}</span><b className="tabular-nums text-ink">{m.qty > 0 ? `+${m.qty}` : m.qty}</b></li>)}</ul></div>}
        </div>
      )}</Load>
      {off && <WriteOff b={off} expired={off.expiryDate.slice(0, 10) <= today} onClose={() => setOff(null)} />}
    </Modal>
  )
}

interface OnShelf { id: string; medicineId: string; batchNo: string; expiryDate: string; qtyOnHand: number; costPaise: number | null; branch: { code: string }; medicine: { name: string; strength: string | null } }
interface Counts { expired: number; expiringSoon: number; lowStock: number }

/** Expired and soon to expire, oldest first, with what to do about each batch beside it. */
function ExpiryView() {
  const { can, me, hasFeature } = useAuth()
  const nav = useNavigate()
  const gone = usePaged<OnShelf>(['pharmacy-alerts'], '/pharmacy/alerts', { state: 'expired' })
  const soon = usePaged<OnShelf>(['pharmacy-alerts'], '/pharmacy/alerts', { state: 'soon' })
  const [off, setOff] = useState<{ b: Shelf; expired: boolean } | null>(null)
  const move = can('pharmacy:transfer') && hasFeature('pharmacy') && (me?.branches.length ?? 0) > 1
  const list = (title: string, sub: string, l: typeof gone, expired: boolean) => (
    <section>
      <h2 className="text-sm font-semibold">{title}</h2><p className="mb-2 text-sm text-muted">{sub}</p>
      <Load q={l} what="The expiry list">{({ rows, total }) => <Table label={title} head={['Medicine', 'Batch', 'Branch', 'Expiry', { label: 'In stock', right: true }, { label: 'Cost', right: true }, { label: '', sr: 'Actions' }]} empty={total ? undefined : <Empty>{expired ? 'Nothing on the shelf has expired.' : 'Nothing expires in the next 60 days.'}</Empty>}>
        {rows.map((b) => (
          <tr key={b.id}><td className="font-medium">{medName(b.medicine)}</td><td>{b.batchNo}</td><td className="text-muted">{b.branch.code}</td><td className={clsx('whitespace-nowrap', expired && 'font-semibold text-red-700')}>{fmtDate(b.expiryDate)}</td><td className={numCls}>{b.qtyOnHand}</td><td className={numCls}>{b.costPaise === null ? '-' : rupees(b.costPaise * b.qtyOnHand)}</td>
            <td><span className="flex justify-end gap-2">
              {!expired && move && <Button size="sm" variant="ghost" onClick={() => nav('/pharmacy/transfers')}>Send to a branch</Button>}
              {can('pharmacy:write') && <Button size="sm" variant="ghost" onClick={() => setOff({ expired, b: { id: b.id, medicineId: b.medicineId, name: medName(b.medicine), batchNo: b.batchNo, expiryDate: b.expiryDate, qtyOnHand: b.qtyOnHand, branch: b.branch.code } })}>Write off</Button>}
            </span></td></tr>
        ))}
      </Table>}</Load>
      {l.pager}
    </section>
  )
  return (
    <div className="space-y-6">
      {list('Expired', 'The counter does not sell these. Take them off the shelf, then write them off.', gone, true)}
      {list('Expires within 60 days', 'The counter sells the batch that expires first by itself.', soon, false)}
      {off && <WriteOff b={off.b} expired={off.expired} onClose={() => setOff(null)} />}
    </div>
  )
}

type View = 'all' | 'low' | 'expiry' | 'tax'
export default function Inventory() {
  const { can, hasFeature } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const asked = params.get('view') === 'alerts' ? 'expiry' : params.get('view')
  const view: View = asked === 'low' || asked === 'expiry' || asked === 'tax' ? asked : 'all'
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Medicine | 'new' | null>(null)
  const [stock, setStock] = useState<Medicine | null>(null)
  const [importing, setImporting] = useState(false)
  const find = useDebounced(q.trim())
  const asking = { all: '1', q: find, low: view === 'low' ? '1' : '' }
  const list = usePaged<Medicine, { unsettled: number }>(['medicines', 'inventory'], '/medicines', asking, { enabled: view === 'all' || view === 'low' })
  const alerts = useQuery({ queryKey: ['pharmacy-alerts', 'counts'], queryFn: () => api<{ counts: Counts }>('/pharmacy/alerts?page=1&pageSize=1') })
  const data = list.rows ?? [], counts = alerts.data?.counts
  const unsettled = list.data?.unsettled ?? 0
  // The spreadsheet holds every medicine that matches, not only the page on screen.
  const download = useMutation({
    mutationFn: async () => {
      const all: Medicine[] = []
      for (let page = 1; ; page++) {
        const got = await api<{ rows: Medicine[]; total: number }>(`/medicines?${new URLSearchParams(Object.entries(asking).filter(([, v]) => v))}&page=${page}&pageSize=100`)
        all.push(...got.rows)
        if (!got.rows.length || all.length >= got.total) break
      }
      csv('stock.csv', [['Medicine', 'Form', 'Price', 'GST', 'HSN', 'Schedule', 'On hand', 'Next expiry', 'Barcode', 'Rack'], ...all.map((m) => [medName(m), m.form, m.pricePaise / 100, taxText(m), m.hsnCode ?? '', m.scheduleClass === 'NONE' ? '' : scheduleBadge(m.scheduleClass)!, m.onHand, m.nextExpiry?.slice(0, 10) ?? '', m.barcode ?? '', m.rack ?? ''])])
    },
  })
  return (
    <div>
      <PageHeader title="Inventory" sub="Medicines, batches and expiry in the branch you are viewing.">
        {can('pharmacy:write') && <Button variant="ghost" onClick={() => setImporting(true)}><Upload size={16} /> Import</Button>}
        {can('pharmacy:write') && <Button onClick={() => setEditing('new')}><Plus size={16} /> Add medicine</Button>}
      </PageHeader>
      <div className="mb-4"><Tabs value={view} onChange={(v) => { setParams(v === 'all' ? {} : { view: v }) }} tabs={[{ key: 'all', label: 'All medicines' }, { key: 'low', label: 'Low stock', count: counts?.lowStock, alert: true }, { key: 'expiry', label: 'Expiry', count: (counts?.expired ?? 0) + (counts?.expiringSoon ?? 0), alert: true }, { key: 'tax', label: 'Tax check' }]} /></div>
      {view === 'expiry' ? <ExpiryView /> : view === 'tax' ? <TaxCheck /> : (
        <>
          {unsettled > 0 && <div className="mb-4"><Notice title={`${unsettled} ${unsettled === 1 ? 'medicine needs' : 'medicines need'} a GST rate`}>Bills carry the wrong GST, or none, until someone confirms it. <button className="font-semibold underline underline-offset-2" onClick={() => setParams({ view: 'tax' })}>Open the tax check</button></Notice></div>}
          <Toolbar>
            <SearchBox value={q} onChange={setQ} label="Find a medicine" placeholder="Name, generic name or barcode" className="w-96 max-sm:w-full" />
            <span className="ml-auto flex gap-2">
              <Button variant="ghost" disabled={!data.length || download.isPending} onClick={() => download.mutate()}><Download size={16} /> CSV</Button>
              {view === 'low' && can('pharmacy:purchase') && hasFeature('pharmacy') && <Button disabled={!data.length} onClick={() => nav('/pharmacy/purchases')}><ClipboardList size={16} /> Order these</Button>}
            </span>
          </Toolbar>
          <Problem error={download.error} />
          <Load q={list} what="The medicines">{() => <Table label="Medicines" minWidth={820} head={['Medicine', { label: 'Price', right: true }, 'GST', 'Rack', 'Next expiry', { label: 'In stock', right: true }, { label: '', sr: 'Actions' }]}
            empty={data.length ? undefined : q ? <Empty>No medicine matches “{q}”.</Empty> : view === 'low' ? <Empty>Nothing is at or below its reorder level.</Empty> : <Empty action={can('pharmacy:write') && <Button variant="ghost" onClick={() => setImporting(true)}><Upload size={16} /> Import your list</Button>}>No medicines yet. Add them one by one, or import the list from your old software.</Empty>}>
            {data.map((m) => (
              <tr key={m.id} className={clsx(rowCls, !m.active && 'text-muted')} onClick={() => setStock(m)}>
                <td><button className="rounded text-left font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500">{medName(m)}</button><Schedule c={m.scheduleClass} />{!m.active && <span className="ml-2 text-xs text-muted">not sold</span>}<span className="block text-xs text-muted">{[m.genericName, m.manufacturer].filter(Boolean).join(' · ') || m.form.toLowerCase()}</span></td>
                <td className={numCls}>{rupees(m.pricePaise)}{m.packSize > 1 && <span className="block text-xs text-muted">{rupees(m.pricePaise * m.packSize)} a {m.packLabel}</span>}</td>
                <td className="text-muted">{taxText(m)}{m.taxIssues.filter((i) => RATE_ISSUES.includes(i)).map((i) => <span key={i} className="block text-xs font-semibold text-amber-800">{ISSUE[i]}</span>)}</td><td className="text-muted">{m.rack ?? '-'}</td>
                <td className={clsx('whitespace-nowrap', m.onHand > 0 && expiresSoon(m.nextExpiry) ? 'font-medium text-amber-800' : 'text-muted')}>{m.nextExpiry && m.onHand > 0 ? fmtDate(m.nextExpiry) : '-'}</td>
                <td className="text-right"><StockPill m={m} />{view === 'low' && <span className="mt-1 block text-xs text-muted">reorder at {m.reorderLevel}</span>}</td>
                <td className="text-right" onClick={(e) => e.stopPropagation()}><RowMenu label={`Actions for ${medName(m)}`} items={[{ label: 'Batches and stock', onSelect: () => setStock(m) }, can('pharmacy:write') && { label: 'Change details or price', onSelect: () => setEditing(m) }]} /></td>
              </tr>
            ))}
          </Table>}</Load>
          {list.pager}
        </>
      )}
      {editing && <MedicineModal med={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {importing && <MedicineImport onClose={() => setImporting(false)} />}
      {stock && <StockModal med={stock} onClose={() => setStock(null)} />}
    </div>
  )
}
