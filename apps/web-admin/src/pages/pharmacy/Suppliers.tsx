import { Empty, Kpi, numCls, PageHeader, Pill, RowMenu, rowCls, SearchBox, Table, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import { Load, Problem } from '../../components/States'
import { REFERENCE, TenderPick } from '../../components/TakePayment'
import { GstinInput, gstinReady } from '../../components/TaxFields'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { inWords, methodLabel, onlyAmount, paiseOf, useMoney, type Tender } from '../../lib/money'
import { fieldError, restOf } from '../../lib/unsaved'

export interface Supplier { id: string; name: string; phone: string | null; gstin: string | null; address: string | null; active: boolean; billedPaise: number; duePaise: number }
interface Ledger { supplier: Supplier; grns: { id: string; grnNo: string; billNo: string | null; totalPaise: number; paidPaise: number; createdAt: string }[]; payments: { id: string; amountPaise: number; method: string; reference: string | null; paidAt: string }[]; bills: number; duePaise: number }

export const useSuppliers = () => useQuery({ queryKey: ['suppliers'], queryFn: () => api<Supplier[]>('/suppliers') })

function SupplierModal({ s, onClose }: { s: Supplier | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: s?.name ?? '', phone: s?.phone ?? '', gstin: s?.gstin ?? '', address: s?.address ?? '', active: s?.active ?? true })
  const save = useMutation({
    mutationFn: () => { const none = s ? null : undefined, body = { name: f.name, phone: f.phone || none, gstin: f.gstin || none, address: f.address || none }; return s ? api(`/suppliers/${s.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, active: f.active }) }) : api('/suppliers', { method: 'POST', body: JSON.stringify(body) }) },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); toast(`${f.name} saved`); onClose() },
  })
  const ok = f.name.trim().length > 1 && gstinReady(f.gstin)
  return (
    <Modal title={s ? s.name : 'Add supplier'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ok && !save.isPending) save.mutate() }}>
        <Field label="Name" required error={fieldError(save.error, 'name')}><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="GSTIN" hint="From the supplier’s bill." error={fieldError(save.error, 'gstin')}><GstinInput value={f.gstin} onChange={(gstin) => setF({ ...f, gstin })} /></Field>
        <Field label="Phone" error={fieldError(save.error, 'phone')}><input className={inputCls} inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Address" error={fieldError(save.error, 'address')}><input className={inputCls} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        {s && <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /><span>Still buying from them<span className="block text-xs text-muted">Untick to take them off new orders. Bills and what is owed stay.</span></span></label>}
        <Problem error={restOf(save.error, 'name', 'gstin', 'phone', 'address')} />
        <Button type="submit" className="w-full" disabled={!ok || save.isPending}>{save.isPending ? 'Saving…' : 'Save supplier'}</Button>
      </form>
    </Modal>
  )
}

function Pay({ data, onDone }: { data: Ledger; onDone: () => void }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState(String(data.duePaise / 100))
  const [method, setMethod] = useState<Tender | null>(null)
  const [ref, setRef] = useState('')
  const paise = paiseOf(amount), over = paise > data.duePaise, ready = !!method && paise > 0 && !over
  const pay = useMoney({
    scope: `supplier-pay:${data.supplier.id}`, label: `Payment of ${rupees(paise)} to ${data.supplier.name}`, path: `/suppliers/${data.supplier.id}/payments`, body: () => ({ amountPaise: paise, method, reference: ref.trim() || undefined }),
    onSuccess: () => { toast(`${rupees(paise)} to ${data.supplier.name} noted as paid`); for (const k of ['supplier-ledger', 'suppliers', 'goods-receipts']) void qc.invalidateQueries({ queryKey: [k] }); onDone() },
  })
  return (
    <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (ready) pay.send() }}>
      <Hold m={pay} className="space-y-3">
        <Field label="Amount paid (₹)" hint="Settles the oldest bill first. This notes the payment; it does not move money." error={over ? `Only ${rupees(data.duePaise)} is owed.` : null}><input className={`${inputCls} text-lg font-semibold tabular-nums`} inputMode="decimal" value={amount} onFocus={(e) => e.target.select()} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
        <TenderPick value={method} onChange={setMethod} label="How it was paid" wide />
        {method && method !== 'CASH' && <Field label={`${REFERENCE[method]} (optional)`}><input className={inputCls} maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <Button type="submit" className="w-full" disabled={!ready}>{pay.isPending ? 'Saving…' : method ? `Note ${rupees(paise)} by ${inWords(method)}` : 'Choose how it was paid'}</Button>
      </Hold>
      <MoneyNotice m={pay} />
    </form>
  )
}

function Account({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['supplier-ledger', id], queryFn: () => api<Ledger>(`/suppliers/${id}/ledger`) })
  const [paying, setPaying] = useState(false)
  return (
    <Modal title={q.data?.supplier.name ?? 'Supplier'} onClose={onClose} size="lg">
      <Load q={q} what="This supplier’s account">{(data) => (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-4"><div className="mr-auto"><p className="text-xs text-muted">You owe</p><p className="text-2xl font-bold tabular-nums">{rupees(data.duePaise)}</p><p className="mt-0.5 text-xs text-muted">{[data.supplier.phone, data.supplier.gstin && `GSTIN ${data.supplier.gstin}`].filter(Boolean).join(' · ')}</p></div>
            {data.duePaise > 0 && !paying && <Button onClick={() => setPaying(true)}>Note a payment</Button>}</div>
          {paying && data.duePaise > 0 && <Pay data={data} onDone={() => setPaying(false)} />}
          <div><p className="mb-2 font-semibold">Bills</p>
            <Table label="Bills" dense minWidth={520} head={['Receipt', 'Bill no.', 'Received', { label: 'Total', right: true }, { label: 'Still to pay', right: true }]} empty={data.grns.length ? undefined : <Empty>Nothing received from them yet.</Empty>}>
              {data.grns.map((g) => <tr key={g.id}><td className="font-medium">{g.grnNo}</td><td className="text-muted">{g.billNo ?? '-'}</td><td className="text-muted">{fmtDate(g.createdAt)}</td><td className={numCls}>{rupees(g.totalPaise)}</td><td className={numCls}>{g.paidPaise >= g.totalPaise ? <span className="text-muted">Paid</span> : rupees(g.totalPaise - g.paidPaise)}</td></tr>)}
            </Table>{data.bills > data.grns.length && <p className="mt-1.5 text-xs text-muted">The last {data.grns.length} of {data.bills} bills. What you owe counts all of them.</p>}</div>
          {data.payments.length > 0 && <div><p className="mb-2 font-semibold">Payments</p>
            <Table label="Payments" dense minWidth={420} head={['Date', 'Paid by', 'Reference', { label: 'Amount', right: true }]}>
              {data.payments.map((p) => <tr key={p.id}><td className="text-muted">{fmtDate(p.paidAt)}</td><td>{methodLabel(p.method)}</td><td className="text-muted">{p.reference ?? '-'}</td><td className={numCls}>{rupees(p.amountPaise)}</td></tr>)}
            </Table></div>}
        </div>
      )}</Load>
    </Modal>
  )
}

export default function Suppliers() {
  const q = useSuppliers()
  const [edit, setEdit] = useState<Supplier | 'new' | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  const [find, setFind] = useState('')
  return (
    <div>
      <PageHeader title="Suppliers" sub="Whom you buy from and what you owe them."><Button onClick={() => setEdit('new')}><Plus size={16} /> Add supplier</Button></PageHeader>
      <Load q={q} what="The suppliers">{(data) => {
        const text = find.trim().toLowerCase(), rows = data.filter((s) => !text || `${s.name} ${s.phone ?? ''} ${s.gstin ?? ''}`.toLowerCase().includes(text)), owing = data.filter((s) => s.duePaise > 0)
        return (
          <>
            {data.length > 0 && <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Kpi label="You owe suppliers" value={rupees(owing.reduce((a, s) => a + s.duePaise, 0))} sub={owing.length ? `to ${owing.length} of ${data.length}` : 'every bill is paid'} /></div>}
            {data.length > 5 && <Toolbar><SearchBox value={find} onChange={setFind} label="Find a supplier" placeholder="Name, phone or GSTIN" className="w-80 max-sm:w-full" /></Toolbar>}
            <Table label="Suppliers" head={['Supplier', 'Phone', 'GSTIN', { label: 'Bought so far', right: true }, { label: 'You owe', right: true }, { label: '', sr: 'Actions' }]} empty={data.length === 0 ? <Empty>No suppliers yet. Add the distributors you buy from.</Empty> : rows.length === 0 ? <Empty>No supplier matches “{find}”.</Empty> : undefined}>
              {rows.map((s) => (
                <tr key={s.id} className={rowCls} onClick={() => setAccount(s.id)}><td><button className="rounded text-left font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-500">{s.name}</button>{!s.active && <Pill className="ml-2 bg-surface text-muted ring-1 ring-line">Not in use</Pill>}</td><td className="text-muted">{s.phone ?? '-'}</td><td className="text-muted">{s.gstin ?? '-'}</td><td className={numCls}>{rupees(s.billedPaise)}</td><td className={`${numCls} ${s.duePaise > 0 ? 'font-semibold' : 'text-muted'}`}>{rupees(s.duePaise)}</td>
                  <td className="text-right" onClick={(e) => e.stopPropagation()}><RowMenu label={`Actions for ${s.name}`} items={[{ label: 'Account and payments', onSelect: () => setAccount(s.id) }, { label: 'Change details', onSelect: () => setEdit(s) }]} /></td></tr>
              ))}
            </Table>
          </>
        )
      }}</Load>
      {edit && <SupplierModal s={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {account && <Account id={account} onClose={() => setAccount(null)} />}
    </div>
  )
}
