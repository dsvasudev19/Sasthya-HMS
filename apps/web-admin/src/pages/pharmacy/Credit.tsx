import { Empty, Kpi, numCls, PageHeader, SearchBox, Table, toast, Toolbar } from '@hms/ui-web'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Phone } from 'lucide-react'
import { useState } from 'react'
import { Hold, MoneyNotice } from '../../components/Money'
import { Load } from '../../components/States'
import { REFERENCE, TenderPick } from '../../components/TakePayment'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { inWords, onlyAmount, paiseOf, useMoney, type Tender } from '../../lib/money'

interface Row { patient: { id: string; fullName: string; phone: string | null; patientNo: string }; duePaise: number; bills: number; oldest: string }
interface Detail { patient: Row['patient']; bills: { id: string; invoiceNo: string; createdAt: string; totalPaise: number; paidPaise: number; duePaise: number }[]; duePaise: number; recent: { id: string; amountPaise: number; method: string; receivedAt: string; invoice: { invoiceNo: string } }[] }

/** What one customer owes. The full amount stands in the box, so settling takes two presses: how it was paid, then Take. */
function Collect({ data, onDone }: { data: Detail; onDone: () => void }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState(String(data.duePaise / 100))
  const [method, setMethod] = useState<Tender | null>(null)
  const [ref, setRef] = useState('')
  const entered = paiseOf(amount)
  const collect = useMoney<{ remainingPaise: number; applied: { invoiceNo: string; amountPaise: number }[] }>({
    scope: `credit:${data.patient.id}`, label: `Dues of ${rupees(entered)} from ${data.patient.fullName}`, path: `/pharmacy/receivables/${data.patient.id}/collect`, body: () => ({ amountPaise: entered, method, reference: ref.trim() || undefined }),
    onSuccess: (r) => {
      toast(`${rupees(entered)} received${r.remainingPaise > 0 ? `, ${rupees(r.remainingPaise)} still owed` : '. Nothing is owed now'}`)
      for (const k of ['receivable', 'receivables', 'pos-shift', 'invoices', 'collections', 'dues']) void qc.invalidateQueries({ queryKey: [k] })
      onDone()
    },
  })
  const over = entered > data.duePaise, ready = !!method && entered > 0 && !over
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) collect.send() }} className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
      <Hold m={collect} className="space-y-3">
        <Field label="Amount (₹)" hint="Goes to the oldest bill first." error={over ? `Only ${rupees(data.duePaise)} is owed.` : null}><input className={`${inputCls} text-lg font-semibold tabular-nums`} inputMode="decimal" value={amount} onFocus={(e) => e.target.select()} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
        <TenderPick value={method} onChange={setMethod} wide only={['CASH', 'UPI', 'CARD']} />
        {method && method !== 'CASH' && <Field label={`${REFERENCE[method]} (optional)`}><input className={inputCls} maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <Button type="submit" className="w-full" disabled={!ready}>{collect.isPending ? 'Saving…' : method ? `Take ${rupees(entered)} by ${inWords(method)}` : 'Choose how they pay'}</Button>
      </Hold>
      <MoneyNotice m={collect} />
    </form>
  )
}

function Account({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['receivable', id], queryFn: () => api<Detail>(`/pharmacy/receivables/${id}`) })
  return (
    <Modal title={q.data?.patient.fullName ?? 'Customer credit'} onClose={onClose} size="lg">
      <Load q={q} what="This account">{(data) => (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-4"><div><p className="text-xs text-muted">Owes the pharmacy</p><p className="text-2xl font-bold tabular-nums">{rupees(data.duePaise)}</p></div>
            {data.patient.phone && <a href={`tel:${data.patient.phone}`} className="ml-auto inline-flex items-center gap-2 rounded-xl px-4 py-2 font-semibold ring-1 ring-line hover:bg-surface"><Phone size={14} />{data.patient.phone}</a>}</div>
          {data.duePaise > 0 && <Collect data={data} onDone={onClose} />}
          <Table label="Open bills" minWidth={480} dense head={['Bill', 'Date', { label: 'Total', right: true }, { label: 'Paid', right: true }, { label: 'Owed', right: true }]} empty={data.bills.length ? undefined : <Empty>No bill is open.</Empty>}>
            {data.bills.map((b) => <tr key={b.id}><td className="font-medium">{b.invoiceNo}</td><td className="text-muted">{fmtDate(b.createdAt)}</td><td className={numCls}>{rupees(b.totalPaise)}</td><td className={numCls}>{rupees(b.paidPaise)}</td><td className={`${numCls} font-semibold`}>{rupees(b.duePaise)}</td></tr>)}
          </Table>
          {data.recent.length > 0 && <div><p className="mb-1.5 text-xs font-semibold text-muted">Last payments</p><ul className="space-y-1 text-xs text-muted">{data.recent.map((p) => <li key={p.id} className="flex justify-between"><span>{fmtDate(p.receivedAt)}, {p.invoice.invoiceNo}, {inWords(p.method)}</span><b className="tabular-nums text-ink">{rupees(p.amountPaise)}</b></li>)}</ul></div>}
        </div>
      )}</Load>
    </Modal>
  )
}

/** Customers who bought on credit: who owes what, for how long, and a place to take their payment. */
export default function Credit() {
  const list = useQuery({ queryKey: ['receivables'], queryFn: () => api<Row[]>('/pharmacy/receivables') })
  const [open, setOpen] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const isOld = (r: Row) => Date.now() - new Date(r.oldest).getTime() > 30 * 86_400_000
  return (
    <div>
      <PageHeader title="Customer credit" sub="Registered customers who took medicines and will pay later." />
      <Load q={list} what="Customer credit">{(data) => {
        const old = data.filter(isOld), text = find.trim().toLowerCase()
        const rows = data.filter((r) => !text || `${r.patient.fullName} ${r.patient.patientNo} ${r.patient.phone ?? ''}`.toLowerCase().includes(text))
        return (
          <>
            <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Owed to the pharmacy" value={rupees(data.reduce((a, r) => a + r.duePaise, 0))} sub={`${data.length} ${data.length === 1 ? 'customer' : 'customers'}`} />
              <Kpi label="Bill open for over 30 days" value={old.length} tone={old.length ? 'warn' : 'plain'} sub={old.length ? `${rupees(old.reduce((a, r) => a + r.duePaise, 0))} owed by them` : 'nobody'} />
            </div>
            {data.length > 5 && <Toolbar><SearchBox value={find} onChange={setFind} label="Find a customer" placeholder="Name, number or mobile" className="w-80 max-sm:w-full" /></Toolbar>}
            <Table label="Customers who owe" head={['Customer', 'Mobile', { label: 'Open bills', right: true }, 'Oldest bill', { label: 'Owes', right: true }, { label: '', sr: 'Actions' }]} empty={data.length === 0 ? <Empty>Nobody owes the pharmacy. To let someone pay later, link them as a registered patient at the counter.</Empty> : rows.length === 0 ? <Empty>No customer matches “{find}”.</Empty> : undefined}>
              {rows.map((r) => <tr key={r.patient.id}><td><span className="font-medium">{r.patient.fullName}</span><span className="block text-xs text-muted">{r.patient.patientNo}</span></td><td className="text-muted">{r.patient.phone ?? '-'}</td><td className={numCls}>{r.bills}</td><td className={isOld(r) ? 'font-medium text-amber-800' : 'text-muted'}>{fmtDate(r.oldest)}</td><td className={`${numCls} font-semibold`}>{rupees(r.duePaise)}</td><td className="text-right"><Button size="sm" variant="ghost" onClick={() => setOpen(r.patient.id)}>Take payment</Button></td></tr>)}
            </Table>
          </>
        )
      }}</Load>
      {open && <Account id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
