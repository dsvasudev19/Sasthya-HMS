import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { dueOf, methodLabel, useMoney } from '../../lib/money'
import type { InvoiceRow, PatientRow } from '../../lib/types'

interface Online {
  id: string; gatewayPaymentId: string; amountPaise: number; method: string | null; cause: string; receivedAt: string; status: 'OPEN' | 'RESOLVED'
  patient: { id: string; fullName: string; patientNo: string; phone: string | null } | null; invoice: { id: string; invoiceNo: string; status: string } | null; openBills: { id: string; invoiceNo: string; duePaise: number }[]
  resolution: 'APPLIED' | 'DEPOSIT' | 'REFUNDED' | null; appliedPaise: number | null; resolvedAt: string | null; resolvedByName: string | null; note: string | null; advance: { receiptNo: string } | null
}
const CAUSE: Record<string, string> = { BILL_VOID: 'The bill had been voided', BILL_REFUNDED: 'The bill had been refunded', MORE_THAN_DUE: 'More was paid than was due', LINK_NOT_FOUND: 'Its payment link was not found', NOT_RECORDED: 'It arrived but was not put on the bill' }
type Action = 'APPLY' | 'DEPOSIT' | 'REFUNDED'

function Resolve({ u, onClose }: { u: Online; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [action, setAction] = useState<Action>(u.openBills.length ? 'APPLY' : u.patient ? 'DEPOSIT' : 'APPLY')
  const [billId, setBillId] = useState(u.openBills[0]?.id ?? '')
  const [find, setFind] = useState('')
  const [patient, setPatient] = useState<PatientRow | null>(u.patient as PatientRow | null)
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const found = useQuery({ queryKey: ['invoices', 'find', find], queryFn: () => api<InvoiceRow[]>(`/invoices?q=${encodeURIComponent(find.trim())}`), enabled: action === 'APPLY' && find.trim().length >= 3 })
  const bills = [...u.openBills, ...(found.data ?? []).filter((i) => dueOf(i) > 0 && !u.openBills.some((b) => b.id === i.id)).map((i) => ({ id: i.id, invoiceNo: `${i.invoiceNo}, ${i.patient?.fullName ?? i.customerName ?? 'Walk-in'}`, duePaise: dueOf(i) }))]
  const bill = bills.find((b) => b.id === billId)
  const go = useMoney({
    scope: `online:${u.id}`, label: `Online payment of ${rupees(u.amountPaise)}`, path: `/billing/unmatched/${u.id}/resolve`,
    body: () => ({ action, note: note.trim(), ...(action === 'APPLY' ? { invoiceId: billId } : action === 'DEPOSIT' ? { patientId: patient?.id } : { reference: reference.trim() }) }),
    onSuccess: () => { for (const k of ['unmatched', 'invoices', 'advances', 'patient-advances', 'collections', 'inbox']) void qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  const ok = note.trim().length >= 3 && (action === 'APPLY' ? !!bill : action === 'DEPOSIT' ? !!patient : reference.trim().length >= 3)
  return (
    <Modal title={`${rupees(u.amountPaise)} received online`} onClose={onClose}>
      <Hold m={go} className="space-y-4 text-sm">
        <p className="text-muted">{fmtDate(u.receivedAt)} · {u.gatewayPaymentId} · {CAUSE[u.cause] ?? 'It could not be matched to a bill'}{u.invoice ? ` (${u.invoice.invoiceNo})` : ''}</p>
        <div role="radiogroup" aria-label="What happens with this money" className="grid gap-2">
          {([['APPLY', 'Use it on a bill', true], ['DEPOSIT', "Keep it as the patient's deposit", true], ['REFUNDED', 'It was sent back', can('billing:refund')]] as const).filter((x) => x[2]).map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={action === k} onClick={() => setAction(k)} className={clsx('rounded-xl border-2 px-4 py-2.5 text-left font-semibold', action === k ? 'border-brand-500 bg-brand-50' : 'border-line')}>{l}</button>)}
        </div>
        {action === 'APPLY' && <>
          <Field label="Find a bill (number or patient)"><input className={inputCls} value={find} onChange={(e) => setFind(e.target.value)} /></Field>
          <Field label="Bill"><Select value={billId} onChange={setBillId} ariaLabel="Bill" placeholder={bills.length ? 'Choose the bill' : 'Search above for an unpaid bill'} options={bills.map((b) => ({ value: b.id, label: `${b.invoiceNo}, ${rupees(b.duePaise)} due` }))} /></Field>
          {bill && bill.duePaise < u.amountPaise && <p className="text-xs text-muted">The bill needs {rupees(bill.duePaise)}. The other {rupees(u.amountPaise - bill.duePaise)} becomes a deposit of the patient.</p>}
        </>}
        {action === 'DEPOSIT' && <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} /></Field>}
        {action === 'REFUNDED' && <><p className="rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200">Send the money back from your payment company's own page first. This only records that it was done.</p><Field label="Their refund reference"><input className={inputCls} maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} /></Field></>}
        <Field label="Note"><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Patient called, paid twice" /></Field>
        <Button className="w-full" disabled={!ok} onClick={() => go.send()}>{go.isPending ? 'Saving…' : action === 'APPLY' ? 'Use it on this bill' : action === 'DEPOSIT' ? 'Keep it as a deposit' : 'Record that it was sent back'}</Button>
      </Hold>
      <div className="mt-3 empty:hidden"><MoneyNotice m={go} /></div>
    </Modal>
  )
}

/** Money that arrived online but that no bill could take. It belongs to somebody, so it stays on this list until a person says whose. */
export default function Unmatched() {
  const { can } = useAuth()
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN')
  const [open, setOpen] = useState<Online | null>(null)
  const q = useQuery({ queryKey: ['unmatched', status], queryFn: () => api<Online[]>(`/billing/unmatched?status=${status}`) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><p className="mr-auto max-w-xl text-sm text-muted">Online payments that no bill could take, because it was already paid or voided. The money belongs to the patient, so it stays here until somebody says what it is for.</p>
        <div className="w-44"><Select value={status} onChange={setStatus} ariaLabel="Show" options={[{ value: 'OPEN', label: 'To settle' }, { value: 'RESOLVED', label: 'Settled' }]} /></div></div>
      {!q.data ? <Load q={q} what="Online payments" /> : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Received', 'Amount', 'From', 'Why it is here', status === 'OPEN' ? '' : 'What was done'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{q.data.map((u) => (
              <tr key={u.id}><td className="px-4 py-3">{fmtDate(u.receivedAt)}<span className="block text-xs text-muted">{u.gatewayPaymentId}</span></td><td className="px-4 py-3 font-semibold">{rupees(u.amountPaise)}<span className="block text-xs font-normal text-muted">{u.method ? methodLabel(u.method) : 'Online'}</span></td>
                <td className="px-4 py-3">{u.patient?.fullName ?? 'Not known'}<span className="block text-xs text-muted">{u.patient?.phone ?? u.patient?.patientNo ?? ''}</span></td><td className="px-4 py-3">{CAUSE[u.cause] ?? 'It could not be matched to a bill'}<span className="block text-xs text-muted">{u.invoice?.invoiceNo ?? ''}</span></td>
                <td className="px-4 py-3">{u.status === 'OPEN' ? (can('billing:close') ? <Button className="!px-3 !py-1.5 text-xs" onClick={() => setOpen(u)}>Settle</Button> : <span className="text-xs text-muted">The owner or an admin settles this</span>)
                  : <>{u.resolution === 'REFUNDED' ? 'Sent back' : [u.appliedPaise ? `${rupees(u.appliedPaise)} used on a bill` : '', u.advance ? `deposit ${u.advance.receiptNo}` : ''].filter(Boolean).join(', ')}<span className="block text-xs text-muted">{u.resolvedByName ?? ''} · {fmtDate(u.resolvedAt)} · {u.note}</span></>}</td></tr>))}</tbody>
          </table>
          {q.data.length === 0 && <p className="py-10 text-center text-sm text-muted">{status === 'OPEN' ? 'Every online payment has found its bill.' : 'Nothing has been settled here yet.'}</p>}
        </div>
      )}
      {open && <Resolve u={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
