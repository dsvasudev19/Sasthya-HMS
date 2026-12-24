import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import InvoiceModal from '../../components/InvoiceModal'
import { LoadState } from '../../components/Money'
import { Button, Field, inputCls } from '../../components/ui'
import { api, downloadFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'

interface Ask { id: string; context: 'BILL' | 'POS' | 'IPD'; subtotalPaise: number; discountPaise: number; percent: number; reason: string; customerName: string | null; patient: { fullName: string; patientNo: string } | null; branch: { code: string }; requestedByName: string | null; requestedAt: string; mine: boolean }
interface Report { from: string; to: string; billedPaise: number; discountPaise: number; percent: number; byPerson: { name: string; bills: number; discountPaise: number }[]; rows: { id: string; invoiceNo: string; createdAt: string; customer: string; subtotalPaise: number; discountPaise: number; percent: number; reason: string | null; givenBy: string | null; approvedBy: string | null }[] }
const WHERE = { BILL: 'Bill', POS: 'Pharmacy counter', IPD: 'Final bill of a stay' } as const
const ist = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

export const useAsks = (on: boolean) => useQuery({ queryKey: ['discount-asks'], queryFn: () => api<Ask[]>('/billing/discount-approvals'), enabled: on, refetchInterval: 15_000 })

function AskCard({ a }: { a: Ask }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [note, setNote] = useState('')
  const [no, setNo] = useState(false)
  const done = () => { for (const k of ['discount-asks', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }) }
  const decide = useMutation({ mutationFn: (approve: boolean) => api(`/billing/discount-approvals/${a.id}/decide`, { method: 'POST', body: JSON.stringify({ approve, note: note.trim() || undefined }) }), onSuccess: done })
  return (
    <li className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{a.discountPaise > 0 ? `${rupees(a.discountPaise)} off ${rupees(a.subtotalPaise)} (${a.percent}%)` : `Item at no charge on a bill of ${rupees(a.subtotalPaise)}`}</p><p className="text-muted">{a.patient ? `${a.patient.fullName}, ${a.patient.patientNo}` : a.customerName ?? 'Walk-in customer'} · {WHERE[a.context]}</p></div><p className="text-xs text-muted">{a.requestedByName ?? 'Staff'}, {new Date(a.requestedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</p></div>
      <p>“{a.reason}”</p>
      {a.mine ? <p className="text-xs text-muted">You asked for this, so someone else has to answer.</p> : can('billing:discount_approve') && (
        <>
          {no && <Field label="Why not (they see this)"><input className={inputCls} autoFocus maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
          <div className="flex gap-2">{no ? <><Button className="!bg-red-700 hover:!bg-red-800" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Say no</Button><Button variant="ghost" onClick={() => setNo(false)}>Go back</Button></> : <><Button disabled={decide.isPending} onClick={() => decide.mutate(true)}>Approve</Button><Button variant="ghost" onClick={() => setNo(true)}>Say no</Button></>}</div>
        </>
      )}
      {decide.error && <p role="alert" className="text-red-600">{decide.error.message}</p>}
    </li>
  )
}

function DiscountReport() {
  const { can } = useAuth()
  const [from, setFrom] = useState(`${ist().slice(0, 8)}01`)
  const [to, setTo] = useState(ist())
  const [bill, setBill] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['discounts', from, to], queryFn: () => api<Report>(`/billing/discounts?from=${from}&to=${to}`), enabled: from <= to })
  const file = useMutation({ mutationFn: () => downloadFile(`/exports/DISCOUNTS?from=${from}&to=${to}`, `discounts-${from}-to-${to}.csv`) })
  const r = q.data
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3"><h2 className="mr-auto text-base font-semibold">Discounts given</h2><Field label="From"><input type="date" className={inputCls} max={to} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className={inputCls} max={ist()} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></Field>{can('exports:read') && <Button variant="ghost" disabled={file.isPending} onClick={() => file.mutate()}>Download</Button>}</div>
      {file.error && <p role="alert" className="text-sm text-red-600">{file.error.message}</p>}
      {from > to ? <p className="text-sm text-red-600">The start date must not be after the end date.</p> : !r ? <LoadState q={q} what="The discounts" /> : (
        <>
          <p className="text-sm"><b>{rupees(r.discountPaise)}</b> given away on {rupees(r.billedPaise)} billed, {r.percent}%.</p>
          {r.byPerson.length > 0 && <ul className="flex flex-wrap gap-2 text-sm">{r.byPerson.map((p) => <li key={p.name} className="rounded-xl bg-surface px-3 py-2 ring-1 ring-line"><b>{p.name}</b> {rupees(p.discountPaise)} on {p.bills} bill{p.bills > 1 ? 's' : ''}</li>)}</ul>}
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="bg-surface text-xs font-semibold"><tr>{['Bill', 'Customer', 'Before discount', 'Discount', 'Reason', 'Given by', 'Agreed by'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{r.rows.map((x) => <tr key={x.id}><td className="px-4 py-3"><button className="font-semibold text-brand-700 hover:underline" onClick={() => setBill(x.id)}>{x.invoiceNo}</button><span className="block text-xs text-muted">{fmtDate(x.createdAt)}</span></td><td className="px-4 py-3">{x.customer}</td><td className="px-4 py-3">{rupees(x.subtotalPaise)}</td><td className="px-4 py-3 font-semibold">{rupees(x.discountPaise)} <span className="font-normal text-muted">{x.percent}%</span></td><td className="px-4 py-3">{x.reason ?? <span className="text-muted">Not recorded</span>}</td><td className="px-4 py-3">{x.givenBy ?? '-'}</td><td className="px-4 py-3">{x.approvedBy ?? '-'}</td></tr>)}</tbody>
            </table>
            {r.rows.length === 0 && <p className="py-10 text-center text-sm text-muted">No discount was given in these days.</p>}
          </div>
        </>
      )}
      {bill && <InvoiceModal invoiceId={bill} onClose={() => setBill(null)} />}
    </section>
  )
}

export default function Discounts() {
  const { can } = useAuth()
  const asks = useAsks(true)
  return (
    <div className="space-y-8">
      <section className="space-y-3"><h2 className="text-base font-semibold">Waiting for approval</h2>
        {!asks.data ? <LoadState q={asks} what="The requests" /> : asks.data.length === 0 ? <p className="text-sm text-muted">Nobody is waiting.</p> : <ul className="grid gap-3 lg:grid-cols-2">{asks.data.map((a) => <AskCard key={a.id} a={a} />)}</ul>}
      </section>
      {can('billing:close') && <DiscountReport />}
    </div>
  )
}
