import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { FileDown, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import InvoiceModal from '../../components/InvoiceModal'
import { Hold, MoneyNotice } from '../../components/Money'
import NewAdvanceModal from '../../components/NewAdvanceModal'
import { RefundHowFields, useRefundHow } from '../../components/RefundHow'
import { Load } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { inWords, methodLabel, onlyAmount, paiseOf, useMoney } from '../../lib/money'
import type { PatientAdvance } from '../../lib/types'

interface Detail extends PatientAdvance {
  untracedPaise: number; receivedByName: string | null
  allocations: { id: string; amountPaise: number; createdAt: string; invoice: { id: string; invoiceNo: string } }[]
  refunds: { id: string; voucherNo: string; kind: 'PAID_OUT' | 'CHEQUE_RETURNED'; amountPaise: number; method: string; reason: string; otherMethodReason: string | null; createdAt: string; byName: string | null }[]
}

/** Gives back what was never used. A bill paid from the deposit is refunded on that bill instead. */
function GiveBack({ a, onDone, onCancel }: { a: Detail; onDone: () => void; onCancel: () => void }) {
  const [amount, setAmount] = useState(String(a.balancePaise / 100))
  const [reason, setReason] = useState('')
  const paise = paiseOf(amount)
  const refund = useMoney({ scope: `deposit-refund:${a.id}`, label: `${rupees(paise)} given back from ${a.receiptNo}`, path: `/advances/${a.id}/refunds`, body: () => ({ amountPaise: paise, method: how.method, reason: reason.trim(), ...how.fields }), onSuccess: onDone })
  const how = useRefundHow({ left: { [a.method]: a.balancePaise }, deposit: 0, uncleared: a.chequeStatus === 'PENDING' ? a.balancePaise : 0 }, paise, refund.error)
  return (
    <div className="space-y-3 rounded-2xl bg-red-50 p-4">
      <Hold m={refund} className="space-y-3">
        <Field label={`Amount (₹, up to ${rupees(a.balancePaise)})`}><input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
        <RefundHowFields h={how} />
        <Field label="Reason"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Patient discharged, not needed" /></Field>
        <div className="flex gap-2"><Button className="flex-1" disabled={paise <= 0 || paise > a.balancePaise || reason.trim().length < 3 || !how.ready} onClick={() => refund.send()}>{refund.isPending ? 'Saving…' : `Give back ${rupees(paise)}`}</Button><Button variant="ghost" onClick={onCancel}>Cancel</Button></div>
      </Hold>
      <MoneyNotice m={refund} />
    </div>
  )
}

function DepositModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const q = useQuery({ queryKey: ['advance', id], queryFn: () => api<Detail>(`/advances/${id}`) })
  const [giving, setGiving] = useState(false)
  const [bill, setBill] = useState<string | null>(null)
  const a = q.data
  if (bill) return <InvoiceModal invoiceId={bill} onClose={() => setBill(null)} />
  if (!a) return <Modal title="Deposit" onClose={onClose}><Load q={q} what="This deposit" /></Modal>
  const line = (l: string, v: number, minus = false) => <p className="flex justify-between"><span>{l}</span><span>{minus && v > 0 ? '−' : ''}{rupees(v)}</span></p>
  const bounced = a.chequeStatus === 'BOUNCED'
  return (
    <Modal title={`Deposit ${a.receiptNo}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div><p className="font-semibold">{a.patient?.fullName}</p><p className="text-xs text-muted">{a.patient?.patientNo} · {fmtDate(a.createdAt)} · {methodLabel(a.method)}{a.reference ? ` · ${a.reference}` : ''}{a.receivedByName ? ` · taken by ${a.receivedByName}` : ''}</p>{a.notes && <p className="text-xs text-muted">{a.notes}</p>}</div>
        {a.chequeStatus === 'PENDING' && <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">The cheque has not cleared yet.</p>}
        {bounced && <p className="rounded-xl bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200">The cheque came back unpaid, so nothing of this deposit can be used.</p>}
        <div className="space-y-1 rounded-xl bg-surface p-4">{line('Taken', a.amountPaise)}{line('Used on bills', a.appliedPaise, true)}{line(bounced ? 'Taken back, cheque unpaid' : 'Given back', a.refundedPaise, true)}<div className="border-t border-line pt-1 font-bold">{line('Unused', a.balancePaise)}</div></div>
        {(a.allocations.length > 0 || a.untracedPaise > 0) && (
          <div className="space-y-1.5"><h3 className="text-xs font-semibold text-muted">Used on</h3>
            {a.allocations.map((x) => <p key={x.id} className="flex justify-between gap-3"><span><button className="font-semibold text-brand-700 hover:underline" onClick={() => setBill(x.invoice.id)}>{x.invoice.invoiceNo}</button> <span className="text-xs text-muted">{fmtDate(x.createdAt)}{x.amountPaise < 0 ? ', put back' : ''}</span></span><span>{x.amountPaise < 0 ? '−' : ''}{rupees(Math.abs(x.amountPaise))}</span></p>)}
            {a.untracedPaise > 0 && <p className="text-xs text-muted">{rupees(a.untracedPaise)} was used before the bill was noted with each deposit, so which bill it paid is not known.</p>}
          </div>
        )}
        {a.refunds.length > 0 && (
          <div className="space-y-1.5"><h3 className="text-xs font-semibold text-muted">Given back</h3>
            {a.refunds.map((r) => <div key={r.id}><p className="flex justify-between gap-3"><span>{r.voucherNo} · {r.kind === 'CHEQUE_RETURNED' ? 'cheque unpaid' : inWords(r.method)}</span><span>{rupees(r.amountPaise)}</span></p><p className="text-xs text-muted">{fmtDate(r.createdAt)} · {r.reason}{r.otherMethodReason ? ` (${r.otherMethodReason})` : ''}{r.byName ? ` · ${r.byName}` : ''}</p></div>)}
          </div>
        )}
        {giving ? <GiveBack a={a} onCancel={() => setGiving(false)} onDone={() => { setGiving(false); for (const k of ['advance', 'advances', 'patient-advances', 'collections', 'ipd']) void qc.invalidateQueries({ queryKey: [k] }) }} /> : (
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => void openFile(`/advances/${a.id}/receipt.pdf`)}><FileDown size={15} /> Receipt</Button>
            {can('billing:refund') && a.balancePaise > 0 && <Button className="flex-1" onClick={() => setGiving(true)}>Give back what is unused</Button>}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default function Deposits() {
  const { can } = useAuth()
  const [term, setTerm] = useState('')
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['advances'], queryFn: () => api<PatientAdvance[]>('/billing/advances') })
  const t = term.trim().toLowerCase()
  const rows = (q.data ?? []).filter((a) => !t || [a.receiptNo, a.patient?.fullName, a.patient?.patientNo].some((x) => x?.toLowerCase().includes(t)))
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="ml-auto flex min-w-60 items-center gap-2 rounded-full bg-surface px-4 py-2.5 ring-1 ring-line focus-within:ring-2 focus-within:ring-brand-500"><Search size={16} className="text-muted" /><input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Receipt number or patient" aria-label="Find a deposit" className="w-full bg-transparent text-sm outline-none" /></label>
        {can('billing:write') && <Button onClick={() => setAdding(true)}><Plus size={18} /> Take a deposit</Button>}
      </div>
      {!q.data ? <Load q={q} what="The deposits" /> : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold"><tr>{['Receipt', 'Patient', 'Date', 'Taken', 'Unused', 'Paid by'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((a) => (
                <tr key={a.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(a.id)}>
                  <td className="px-4 py-3.5"><button className="font-semibold text-brand-800 hover:underline">{a.receiptNo}</button></td>
                  <td className="px-4 py-3.5"><p className="font-medium">{a.patient?.fullName ?? '-'}</p><p className="text-xs text-muted">{a.patient?.patientNo}</p></td>
                  <td className="px-4 py-3.5 text-muted">{fmtDate(a.createdAt)}</td>
                  <td className="px-4 py-3.5">{rupees(a.amountPaise)}</td>
                  <td className={clsx('px-4 py-3.5 font-semibold', a.balancePaise > 0 ? 'text-brand-700' : 'text-muted')}>{a.balancePaise > 0 ? rupees(a.balancePaise) : a.chequeStatus === 'BOUNCED' ? 'Cheque unpaid' : a.refundedPaise > 0 && a.appliedPaise === 0 ? 'Given back' : 'All used'}</td>
                  <td className="px-4 py-3.5 text-muted">{methodLabel(a.method)}{a.chequeStatus === 'PENDING' ? ', not cleared' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="py-10 text-center text-sm text-muted">{t ? 'No deposit matches.' : 'No deposits taken yet.'}</p>}
        </div>
      )}
      {adding && <NewAdvanceModal onClose={() => setAdding(false)} />}
      {open && <DepositModal id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
