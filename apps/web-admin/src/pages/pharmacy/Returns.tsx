import { Empty, numCls, PageHeader, SearchBox, Table, Tabs, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileDown } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Hold, MoneyNotice } from '../../components/Money'
import { paidWays, RefundHowFields, useRefundHow } from '../../components/RefundHow'
import { Load, Notice, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { dueOf, inWords, useMoney } from '../../lib/money'
import type { InvoicePayment } from '../../lib/types'
import { medName } from './shared'
import { useDebounced, usePaged } from '../../lib/paged'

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
        {done.refundedPaise > 0 && <p className="rounded-xl bg-brand-50 px-4 py-3 text-center text-base font-bold text-brand-800 ring-1 ring-brand-200">{how.method === 'ADVANCE' ? `${rupees(done.refundedPaise)} is back on the patient's deposit` : `Give back ${rupees(done.refundedPaise)} by ${inWords(how.method)}`}</p>}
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
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'history' ? 'history' : 'new'
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const paper = useMutation({ mutationFn: notePdf })
  const asked = useDebounced(q.trim())
  const sales = usePaged<SaleRow>(['pos-sales'], '/pos/sales', { q: asked }, { enabled: tab === 'new' })
  const rets = usePaged<ReturnRow>(['pos-returns'], '/pos/returns', {}, { enabled: tab === 'history' })
  return (
    <div>
      <PageHeader title="Returns" sub="Find the bill, say what came back, and give the money back the way it was paid." />
      <div className="mb-4"><Tabs value={tab} onChange={(v) => setParams(v === 'new' ? {} : { tab: v })} tabs={[{ key: 'new', label: 'Take a return' }, { key: 'history', label: 'Past returns' }]} /></div>
      {tab === 'new' ? (
        <>
          <Toolbar><SearchBox autoFocus value={q} onChange={setQ} label="Find a sale" placeholder="Bill number, customer or mobile" className="w-96 max-sm:w-full" /><p className="text-sm text-muted">{q ? '' : 'Today’s sales are shown. Search for older ones.'}</p></Toolbar>
          <Load q={sales} what="The sales">{({ rows }) => <Table label="Sales" head={['Bill', 'Customer', 'Date', { label: 'Total', right: true }, { label: 'Given back', right: true }, { label: '', sr: 'Actions' }]} empty={rows.length ? undefined : <Empty>{asked ? `No sale matches “${asked}”.` : 'Nothing was sold today.'}</Empty>}>
            {rows.map((s) => <tr key={s.id}><td className="font-medium">{s.invoice?.invoiceNo}</td><td>{s.invoice?.patient?.fullName ?? s.invoice?.customerName ?? <span className="text-muted">Walk-in</span>}</td><td className="whitespace-nowrap text-muted">{fmtDate(s.createdAt)}</td><td className={numCls}>{rupees(s.invoice?.totalPaise ?? 0)}</td><td className={`${numCls} text-muted`}>{s.invoice?.refundedPaise ? rupees(s.invoice.refundedPaise) : '-'}</td><td className="text-right">{s.invoice?.status === 'VOID' ? <span className="text-xs text-muted">Cancelled</span> : <Button size="sm" variant="ghost" onClick={() => setOpen(s.id)}>Return items</Button>}</td></tr>)}
          </Table>}</Load>
          {sales.pager}
        </>
      ) : (
        <><Problem error={paper.error} />
          <Load q={rets} what="Past returns">{({ rows }) => <Table label="Past returns" minWidth={860} head={['Return', 'Bill', 'Date', 'Reason', { label: 'Given back', right: true }, { label: 'Taken off the bill', right: true }, 'Credit note']} empty={rows.length ? undefined : <Empty>No returns yet.</Empty>}>
            {rows.map((r) => <tr key={r.id}><td className="font-medium">{r.returnNo}</td><td className="text-muted">{r.dispense.invoice?.invoiceNo}</td><td className="whitespace-nowrap text-muted">{fmtDate(r.createdAt)}</td><td>{r.reason}</td><td className={numCls}>{r.amountPaise > 0 ? <>{rupees(r.amountPaise)}<span className="block text-xs text-muted">{inWords(r.refundMethod)}</span></> : '-'}</td><td className={numCls}>{r.creditPaise ? rupees(r.creditPaise) : '-'}</td><td>{r.creditNotes[0] ? <Button size="sm" variant="ghost" disabled={paper.isPending} onClick={() => paper.mutate(r.id)}><FileDown size={14} /> {r.creditNotes[0].noteNo}</Button> : <span className="text-muted">-</span>}</td></tr>)}
          </Table>}</Load>
          {rets.pager}</>
      )}
      {open && <ReturnModal saleId={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
