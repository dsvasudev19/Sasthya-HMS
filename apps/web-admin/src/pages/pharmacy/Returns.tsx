import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileDown, Search } from 'lucide-react'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import { paidWays, RefundHowFields, useRefundHow } from '../../components/RefundHow'
import { Load, Notice, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { dueOf, inWords, useMoney } from '../../lib/money'
import type { InvoicePayment } from '../../lib/types'
import { medName, PageHead, Table, Tabs } from './shared'

interface SaleRow { id: string; createdAt: string; invoice: { invoiceNo: string; totalPaise: number; paidPaise: number; refundedPaise: number; creditedPaise: number; status: string; customerName: string | null; patient: { fullName: string } | null } | null }
interface SaleDetail { id: string; lines: { id: string; qty: number; unitPaise: number; returnedQty: number; medicine?: { name: string; strength: string | null } }[]; returns: { lines: { amountPaise: number }[] }[]; invoice: { invoiceNo: string; status: string; subtotalPaise: number; totalPaise: number; paidPaise: number; refundedPaise: number; creditedPaise: number; payments: InvoicePayment[]; refunds: { amountPaise: number; method: string; kind: string }[] } | null }
interface ReturnRow { id: string; returnNo: string; amountPaise: number; creditPaise: number; reason: string; refundMethod: string; createdAt: string; creditNotes: { id: string; noteNo: string }[]; dispense: { invoice: { invoiceNo: string } | null } }
interface ReturnDone { id: string; returnNo: string; refundedPaise: number; creditedPaise: number; creditNote: { id: string; noteNo: string; withinTime: boolean } | null }
const notePdf = (returnId: string) => openFile(`/pos/returns/${returnId}/credit-note.pdf`)

function ReturnModal({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['pos-sale', saleId], queryFn: () => api<SaleDetail>(`/pos/sales/${saleId}`) })
  const data = q.data, inv = data?.invoice
  const [qty, setQty] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [done, setDone] = useState<ReturnDone | null>(null)
  // The same sum the server makes: the bill's discount is shared out, what is still owed goes down first, and only the rest is handed back.
  const ratio = inv && inv.subtotalPaise > 0 ? inv.totalPaise / inv.subtotalPaise : 1
  const before = (data?.returns ?? []).flatMap((r) => r.lines).reduce((n, l) => n + l.amountPaise, 0)
  const all = !!data && data.lines.every((l) => l.returnedQty + Number(qty[l.id] || 0) === l.qty)
  const left = (inv?.totalPaise ?? 0) - before
  const value = all ? left : Math.min(left, (data?.lines ?? []).reduce((n, l) => n + Math.round(l.unitPaise * Number(qty[l.id] || 0) * ratio), 0))
  const credit = inv ? Math.min(value, dueOf(inv)) : 0
  const back = inv ? Math.min(value - credit, inv.paidPaise - inv.refundedPaise) : 0
  const save = useMoney<ReturnDone>({
    scope: `return:${saleId}`, label: `Return on ${inv?.invoiceNo ?? 'a sale'}`, path: '/pos/returns',
    body: () => ({ dispenseId: saleId, reason: reason.trim(), refundMethod: how.method, ...(back > 0 ? how.fields : {}), items: Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([id, v]) => ({ dispenseLineId: id, qty: Number(v) })) }),
    onSuccess: (r) => { for (const k of ['pos-returns', 'pos-sales', 'pos-sale', 'medicines', 'batches', 'pharmacy-dashboard', 'pos-shift', 'receivables', 'invoices', 'collections', 'credit-notes']) void qc.invalidateQueries({ queryKey: [k] }); setDone(r) },
  })
  const how = useRefundHow(inv ? paidWays(inv) : undefined, back, save.error)
  const paper = useMutation({ mutationFn: notePdf })
  if (done) return (
    <Modal title={`Return ${done.returnNo} saved`} onClose={onClose}>
      <div className="space-y-3 text-sm">
        {done.refundedPaise > 0 && <p className="rounded-xl bg-amber-50 px-4 py-3 text-center text-base font-bold text-amber-900 ring-1 ring-amber-200">{how.method === 'ADVANCE' ? `${rupees(done.refundedPaise)} is back on the patient's deposit` : `Give back ${rupees(done.refundedPaise)} by ${inWords(how.method)}`}</p>}
        {done.creditedPaise > 0 && <p className="rounded-xl bg-brand-50 px-4 py-3 text-brand-800 ring-1 ring-brand-200">{rupees(done.creditedPaise)} was still owed on the bill and is taken off it.</p>}
        <p className="text-muted">The medicines are back in the batches they came from.</p>
        {done.creditNote && <p>Credit note <b>{done.creditNote.noteNo}</b> was made for what came back. Give a copy to the customer.</p>}
        {done.creditNote && !done.creditNote.withinTime && <Notice>This bill is from a past financial year and 30 November has gone by, so the GST on it can no longer be reduced.</Notice>}
        <Problem error={paper.error} />
        <div className="flex gap-2">{done.creditNote && <Button className="flex-1" disabled={paper.isPending} onClick={() => paper.mutate(done.id)}><FileDown size={16} /> Credit note</Button>}<Button variant={done.creditNote ? 'ghost' : undefined} className="flex-1" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  )
  if (!data) return <Modal title="Return" onClose={onClose}><Load q={q} what="This sale" /></Modal>
  const any = Object.values(qty).some((v) => Number(v) > 0)
  return (
    <Modal title={`Return from ${inv?.invoiceNo ?? 'sale'}`} onClose={onClose} size="lg">
      <Hold m={save} className="space-y-4 text-sm">
        <ul className="space-y-2">
          {data.lines.map((l) => {
            const open = l.qty - l.returnedQty, name = l.medicine ? medName(l.medicine) : 'Medicine'
            return (
              <li key={l.id} className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3"><div className="min-w-0 flex-1"><p className="font-semibold">{name}</p><p className="text-xs text-muted">Sold {l.qty} at {rupees(l.unitPaise)}{l.returnedQty ? ` · ${l.returnedQty} already returned` : ''}</p></div>
                <input disabled={open === 0} className={`${inputCls} !w-20 !py-2 text-center`} inputMode="numeric" placeholder={`0-${open}`} value={qty[l.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.id]: String(Math.min(open, Number(e.target.value.replace(/\D/g, '') || 0)) || '') })} aria-label={`How many of ${name} came back`} /></li>
            )
          })}
        </ul>
        <Field label="Reason"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wrong item, doctor changed medicine" /></Field>
        {any && (
          <div className="space-y-1 rounded-xl p-3 ring-1 ring-line">
            <p className="flex justify-between"><span>Worth of what came back</span><span>{rupees(value)}</span></p>
            {credit > 0 && <p className="flex justify-between"><span>Taken off what is still owed</span><span>{rupees(credit)}</span></p>}
            <p className="flex justify-between font-bold"><span>To give back</span><span>{rupees(back)}</span></p>
          </div>
        )}
        {any && back > 0 && <RefundHowFields h={how} />}
        <Button className="w-full" disabled={!any || reason.trim().length < 3 || (back > 0 && !how.ready)} onClick={() => save.send()}>{save.isPending ? 'Saving…' : back > 0 ? `Take back and return ${rupees(back)}` : 'Take back the medicines'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={save} /></div>
    </Modal>
  )
}

export default function Returns() {
  const [tab, setTab] = useState<'new' | 'history'>('new')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const paper = useMutation({ mutationFn: notePdf })
  const sales = useQuery({ queryKey: ['pos-sales', q], queryFn: () => api<SaleRow[]>(`/pos/sales${q ? `?q=${encodeURIComponent(q)}` : ''}`) })
  const rets = useQuery({ queryKey: ['pos-returns'], queryFn: () => api<ReturnRow[]>('/pos/returns'), enabled: tab === 'history' })
  return (
    <div>
      <PageHead title="Returns" sub="Find the original bill, pick what came back, refund. The medicines go back into the batch they came from."><Tabs value={tab} onChange={setTab} tabs={[{ k: 'new', label: 'Take a return' }, { k: 'history', label: 'Past returns' }]} /></PageHead>
      {tab === 'new' ? (
        <>
          <div className="mb-3 flex items-center gap-3 rounded-full border border-line bg-white px-5 py-3 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-100"><Search size={17} className="text-muted" /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a sale" placeholder="Bill number, customer name or phone (blank shows today)" className="w-full bg-transparent text-sm outline-none" /></div>
          <Load q={sales} what="The sales" />
          {sales.data && <Table head={['Bill', 'Customer', 'Date', 'Total', '']} empty={sales.data?.length === 0 ? 'No sales found.' : undefined}>
            {sales.data?.map((s) => <tr key={s.id}><td className="px-4 py-3 font-semibold">{s.invoice?.invoiceNo}</td><td className="px-4 py-3">{s.invoice?.patient?.fullName ?? s.invoice?.customerName ?? 'Walk-in'}</td><td className="px-4 py-3 text-muted">{fmtDate(s.createdAt)}</td><td className="px-4 py-3">{rupees(s.invoice?.totalPaise ?? 0)}{!!s.invoice?.refundedPaise && <span className="ml-2 text-xs text-amber-700">{rupees(s.invoice.refundedPaise)} refunded</span>}</td><td className="px-3 py-3 text-right">{s.invoice?.status === 'VOID' ? <span className="text-xs text-muted">Void</span> : <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => setOpen(s.id)}>Return items</Button>}</td></tr>)}
          </Table>}
        </>
      ) : (
        <><Problem error={paper.error} /><Load q={rets} what="Past returns" />
        {rets.data && <Table head={['Return', 'Bill', 'Date', 'Reason', 'Given back', 'Taken off the bill', 'Credit note']} empty={rets.data?.length === 0 ? 'No returns yet.' : undefined}>
          {rets.data?.map((r) => <tr key={r.id}><td className="px-4 py-3 font-semibold">{r.returnNo}</td><td className="px-4 py-3 text-muted">{r.dispense.invoice?.invoiceNo}</td><td className="px-4 py-3 text-muted">{fmtDate(r.createdAt)}</td><td className="px-4 py-3">{r.reason}</td><td className="px-4 py-3 font-semibold">{rupees(r.amountPaise)} {r.amountPaise > 0 && <span className="text-xs font-normal text-muted">{inWords(r.refundMethod)}</span>}</td><td className="px-4 py-3">{r.creditPaise ? rupees(r.creditPaise) : '-'}</td><td className="px-4 py-2">{r.creditNotes[0] ? <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => paper.mutate(r.id)}><FileDown size={14} /> {r.creditNotes[0].noteNo}</Button> : <span className="text-muted">-</span>}</td></tr>)}
        </Table>}</>
      )}
      {open && <ReturnModal saleId={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
