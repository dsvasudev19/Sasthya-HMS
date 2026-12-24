import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Printer, ReceiptText, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAuth } from '../../auth'
import { DiscountPanel, useDiscount } from '../../components/Discount'
import InvoiceModal from '../../components/InvoiceModal'
import { Hold, LoadState, MoneyNotice } from '../../components/Money'
import NewAdvanceModal from '../../components/NewAdvanceModal'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, ApiError, openFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { methodLabel, onlyAmount, paiseOf, TENDERS, useMoney, type Tender } from '../../lib/money'
import type { PatientRow } from '../../lib/types'

interface Charge { id: string; description: string; quantity: number; unitPaise: number; amountPaise: number; by?: string | null }
export interface Account {
  billStatus: 'OPEN' | 'PENDING' | 'BILLED' | 'NOTHING_TO_BILL'; invoiceId: string | null
  beds: Charge[]; charges: Charge[]; theatreUnpriced: { surgeryId: string; procedure: string; on: string }[]
  otherBills: { id: string; invoiceNo: string; source: string; createdAt: string; totalPaise: number; duePaise: number; items: string[]; duringStay: boolean }[]
  deposits: { id: string; receiptNo: string; amountPaise: number; balancePaise: number; method: string; chequeStatus: string | null }[]
  stayPaise: number; otherPaise: number; depositPaise: number; toPayPaise: number; toReturnPaise: number
}
interface Stay { id: string; admissionNo: string; patient: Pick<PatientRow, 'id' | 'fullName' | 'patientNo'> }

const KEYS = ['ipd', 'invoices', 'invoice', 'advances', 'patient-advances', 'collections', 'inbox', 'patient']
export const useAccount = (id: string, on = true) => useQuery({ queryKey: ['ipd', 'account', id], queryFn: () => api<Account>(`/ipd/admissions/${id}/account`), enabled: on })
const useRefresh = () => { const qc = useQueryClient(); return () => { for (const k of KEYS) void qc.invalidateQueries({ queryKey: [k] }) } }

const Row = ({ l, r, sub, strong }: { l: React.ReactNode; r: React.ReactNode; sub?: React.ReactNode; strong?: boolean }) => <div className={strong ? 'font-bold' : ''}><p className="flex justify-between gap-3"><span className="min-w-0">{l}</span><span className="shrink-0">{r}</span></p>{sub && <p className="text-xs font-normal text-muted">{sub}</p>}</div>
const Head = ({ children }: { children: React.ReactNode }) => <h3 className="text-xs font-semibold text-muted">{children}</h3>

/** A charge noted for the stay as it happens, or the price of an operation. */
function ChargeForm({ stay, theatre, onDone, onCancel }: { stay: Stay; theatre?: Account['theatreUnpriced'][number]; onDone: () => void; onCancel: () => void }) {
  const refresh = useRefresh()
  const [f, setF] = useState({ description: theatre ? `Operation: ${theatre.procedure}` : '', quantity: '1', price: '' })
  const add = useMoney<unknown, number>({
    scope: `charge:${stay.id}:${theatre?.surgeryId ?? ''}`, label: `Charge for ${stay.patient.fullName}`, path: `/ipd/admissions/${stay.id}/charges`,
    body: (unitPaise) => ({ description: f.description.trim(), quantity: theatre ? 1 : Number(f.quantity) || 1, unitPaise, surgeryId: theatre?.surgeryId }), onSuccess: () => { refresh(); onDone() },
  })
  return (
    <div className="space-y-3 rounded-xl bg-surface p-3">
      <Hold m={add} className="space-y-3">
        <Field label="What for"><input className={inputCls} maxLength={120} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Nursing, oxygen, dressing" /></Field>
        <div className="grid grid-cols-2 gap-2">
          {!theatre && <Field label="Quantity"><input className={inputCls} inputMode="numeric" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value.replace(/\D/g, '') })} /></Field>}
          <Field label={theatre ? 'Charge (₹)' : 'Price each (₹)'}><input className={inputCls} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: onlyAmount(e.target.value) })} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={f.description.trim().length < 2 || paiseOf(f.price) <= 0} onClick={() => add.send(paiseOf(f.price))}>{add.isPending ? 'Saving…' : 'Add charge'}</Button>
          {theatre && <Button variant="ghost" disabled={f.description.trim().length < 2} onClick={() => add.send(0)}>Do not charge for it</Button>}
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </Hold>
      <MoneyNotice m={add} />
    </div>
  )
}

function CancelCharge({ stay, charge, onDone }: { stay: Stay; charge: Charge; onDone: () => void }) {
  const refresh = useRefresh()
  const [reason, setReason] = useState('')
  const drop = useMoney({ scope: `charge-cancel:${charge.id}`, label: `Cancelling ${charge.description}`, path: `/ipd/admissions/${stay.id}/charges/${charge.id}/cancel`, body: () => ({ reason: reason.trim() }), onSuccess: () => { refresh(); onDone() } })
  return (
    <div className="space-y-2 rounded-xl bg-red-50 p-3">
      <Hold m={drop} className="space-y-2">
        <Field label={`Why “${charge.description}” is taken off`}><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="flex gap-2"><Button className="!bg-red-700 hover:!bg-red-800" disabled={reason.trim().length < 3} onClick={() => drop.send()}>{drop.isPending ? 'Saving…' : 'Take it off'}</Button><Button variant="ghost" onClick={onDone}>Keep it</Button></div>
      </Hold>
      <MoneyNotice m={drop} />
    </div>
  )
}

/** Everything the stay has cost so far, line by line, so nothing is found missing after the patient has gone home. */
function Lines({ stay, a, editable }: { stay: Stay; a: Account; editable: boolean }) {
  const [form, setForm] = useState<null | 'new' | string>(null)
  const [off, setOff] = useState<string | null>(null)
  const during = a.otherBills.filter((b) => b.duringStay), before = a.otherBills.filter((b) => !b.duringStay)
  return (
    <div className="space-y-4">
      <div className="space-y-2"><Head>Bed</Head>{a.beds.map((b) => <Row key={b.id} l={b.description} r={rupees(b.amountPaise)} sub={`${rupees(b.unitPaise)} a day`} />)}</div>
      <div className="space-y-2">
        <Head>Charges noted during the stay</Head>
        {a.charges.map((c) => off === c.id ? <CancelCharge key={c.id} stay={stay} charge={c} onDone={() => setOff(null)} /> : (
          <Row key={c.id} l={<>{c.description}{c.quantity > 1 ? ` × ${c.quantity}` : ''}</>} r={c.unitPaise === 0 ? 'Not charged' : rupees(c.amountPaise)} sub={<>{c.by ?? ''}{editable && <button className="ml-2 font-semibold text-red-700 underline underline-offset-2" onClick={() => setOff(c.id)}>Take off</button>}</>} />))}
        {a.charges.length === 0 && <p className="text-xs text-muted">None yet.</p>}
      </div>
      {a.theatreUnpriced.length > 0 && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-300">
          <h3 className="text-sm font-semibold">Operations without a charge</h3>
          {a.theatreUnpriced.map((t) => form === t.surgeryId ? <ChargeForm key={t.surgeryId} stay={stay} theatre={t} onDone={() => setForm(null)} onCancel={() => setForm(null)} /> : (
            <div key={t.surgeryId} className="flex items-center justify-between gap-2"><span>{t.procedure}<span className="block text-xs">{fmtDate(t.on)}</span></span>{editable && <Button variant="ghost" className="!px-3 !py-1.5 text-xs" onClick={() => setForm(t.surgeryId)}>Enter the charge</Button>}</div>))}
        </div>
      )}
      {editable && (form === 'new' ? <ChargeForm stay={stay} onDone={() => setForm(null)} onCancel={() => setForm(null)} /> : <button className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700" onClick={() => setForm('new')}><Plus size={14} /> Add a charge</button>)}
      {during.length > 0 && <div className="space-y-2"><Head>Other unpaid bills from this stay</Head>{during.map((b) => <Row key={b.id} l={b.invoiceNo} r={rupees(b.duePaise)} sub={b.items.join(', ')} />)}</div>}
      {before.length > 0 && <div className="space-y-2"><Head>Older unpaid bills, not part of this stay</Head>{before.map((b) => <Row key={b.id} l={b.invoiceNo} r={rupees(b.duePaise)} sub={fmtDate(b.createdAt)} />)}</div>}
      {a.deposits.length > 0 && <div className="space-y-2"><Head>Deposits not used yet</Head>{a.deposits.map((d) => <Row key={d.id} l={d.receiptNo} r={rupees(d.balancePaise)} sub={`${methodLabel(d.method)}${d.chequeStatus === 'PENDING' ? ', not cleared yet' : ''}`} />)}</div>}
    </div>
  )
}

/** The one final bill of a stay: what goes on it, what else is open, what the deposits cover, and what is left to collect. */
export function FinalBillModal({ stay, onClose }: { stay: Stay; onClose: () => void }) {
  const refresh = useRefresh()
  const q = useAccount(stay.id)
  const a = q.data
  const [discount, setDiscount] = useState('')
  const [useDeposits, setUseDeposits] = useState(true)
  const [leaveOff, setLeaveOff] = useState(false)
  const [method, setMethod] = useState<Tender | 'NONE'>('NONE')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const off = Math.min(a?.stayPaise ?? 0, paiseOf(discount))
  const d = useDiscount({ context: 'IPD', subtotalPaise: a?.stayPaise ?? 0, offPaise: off, patientId: stay.patient.id })
  const total = (a?.stayPaise ?? 0) - off, all = total + (a?.otherPaise ?? 0)
  const fromDeposits = useDeposits ? Math.min(a?.depositPaise ?? 0, all) : 0
  const toPay = all - fromDeposits
  const paying = method === 'NONE' ? 0 : amount === '' ? toPay : paiseOf(amount)
  const bill = useMoney<{ invoice: { id: string; invoiceNo: string; totalPaise: number } | null; settled: { invoiceId: string; invoiceNo: string; fromDepositPaise: number; paidPaise: number }[]; outstandingPaise: number }>({
    scope: `final-bill:${stay.id}`, label: `Final bill of ${stay.patient.fullName}`, path: `/ipd/admissions/${stay.id}/bill`,
    body: () => ({ discountPaise: off, ...d.body, useDeposits, theatreUnbilledOk: leaveOff, payment: method !== 'NONE' && paying > 0 ? { method, amountPaise: paying, reference: reference.trim() || undefined } : undefined }),
    onSuccess: refresh,
  })
  const code = bill.error instanceof ApiError ? bill.error.code : undefined
  useEffect(() => { if (code === 'DISCOUNT_APPROVAL') d.recheck(); if (code === 'THEATRE_NOT_PRICED') void q.refetch() }, [bill.error]) // eslint-disable-line react-hooks/exhaustive-deps

  if (open) return <InvoiceModal invoiceId={open} onClose={onClose} />
  const r = bill.data
  if (r) {
    const used = r.settled.reduce((n, s) => n + s.fromDepositPaise, 0), paid = r.settled.reduce((n, s) => n + s.paidPaise, 0)
    return (
      <Modal title={r.invoice ? `Final bill ${r.invoice.invoiceNo}` : 'Nothing to bill'} onClose={onClose}>
        <div className="space-y-3 text-sm">
          {r.invoice ? <Row strong l="Final bill" r={rupees(r.invoice.totalPaise)} /> : <p>The stay is closed without a bill.</p>}
          {used > 0 && <Row l="Paid from deposits" r={rupees(used)} />}
          {paid > 0 && <Row l="Collected now" r={rupees(paid)} />}
          {r.outstandingPaise > 0 && <p className="rounded-xl bg-amber-50 px-4 py-3 font-semibold text-amber-900 ring-1 ring-amber-200">{rupees(r.outstandingPaise)} is still unpaid on this patient's bills.</p>}
          {q.data && q.data.depositPaise > 0 && <p className="rounded-xl bg-brand-50 px-4 py-3 text-brand-800 ring-1 ring-brand-200">{rupees(q.data.depositPaise)} of the deposit is unused. Give it back under Billing, Deposits.</p>}
          <div className="flex gap-2">{r.invoice && <Button className="flex-1" onClick={() => setOpen(r.invoice!.id)}><ReceiptText size={16} /> Open the bill</Button>}<Button variant="ghost" onClick={onClose}>Close</Button></div>
        </div>
      </Modal>
    )
  }
  if (!a) return <Modal title="Final bill" onClose={onClose}><LoadState q={q} what="The account of this stay" /></Modal>
  if (a.billStatus !== 'PENDING' && !bill.unsure) return <Modal title="Final bill" onClose={onClose}><p className="text-sm">{a.billStatus === 'OPEN' ? 'The final bill is raised after the doctor discharges the patient.' : 'The final bill for this stay has already been raised.'}</p></Modal>
  return (
    <Modal title={`Final bill for ${stay.patient.fullName}`} onClose={onClose} size="lg">
      <div className="space-y-5 text-sm">
        <Lines stay={stay} a={a} editable={!bill.unsure && !bill.isPending} />
        <Hold m={bill} className="space-y-4 border-t border-line pt-4">
          {a.theatreUnpriced.length > 0 && <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200"><input type="checkbox" className="mt-0.5 size-4" checked={leaveOff} onChange={(e) => setLeaveOff(e.target.checked)} /><span>Leave the operations without a charge off this bill. This is written in the audit trail.</span></label>}
          {a.stayPaise > 0 && <div className="grid gap-3 sm:grid-cols-2"><Field label="Discount on the final bill (₹)"><input className={inputCls} inputMode="decimal" value={discount} onChange={(e) => setDiscount(onlyAmount(e.target.value))} /></Field></div>}
          <DiscountPanel d={d} offPaise={off} />
          {a.depositPaise > 0 && <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={useDeposits} onChange={(e) => setUseDeposits(e.target.checked)} /> Use the deposits ({rupees(a.depositPaise)}) for this stay's bills</label>}
          <div className="space-y-1.5 rounded-xl bg-surface p-4">
            <Row l="Final bill" r={rupees(total)} sub={off > 0 ? `after ${rupees(off)} discount` : undefined} />
            {a.otherPaise > 0 && <Row l="Other bills from this stay" r={rupees(a.otherPaise)} />}
            {fromDeposits > 0 && <Row l="Paid from deposits" r={`−${rupees(fromDeposits)}`} />}
            <Row strong l="Left to collect" r={rupees(toPay)} />
            {useDeposits && a.depositPaise > fromDeposits && <Row l="Deposit left to give back" r={rupees(a.depositPaise - fromDeposits)} />}
          </div>
          {toPay > 0 && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Collect now"><Select value={method} onChange={setMethod} ariaLabel="Collect now" options={[{ value: 'NONE' as const, label: 'Pay later' }, ...TENDERS]} /></Field>
              {method !== 'NONE' && <Field label="Amount (₹)"><input className={inputCls} inputMode="decimal" placeholder={String(toPay / 100)} value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>}
              {method !== 'NONE' && method !== 'CASH' && <Field label={method === 'CHEQUE' ? 'Cheque number and bank' : 'Payment reference'}><input className={inputCls} maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
            </div>
          )}
          {paying > toPay && <p className="text-red-600">Only {rupees(toPay)} is left to collect. Take more as a deposit instead.</p>}
          <Button className="w-full" disabled={!d.ready || paying > toPay || (a.theatreUnpriced.length > 0 && !leaveOff)} onClick={() => bill.send()}>
            {bill.isPending ? 'Saving…' : a.theatreUnpriced.length > 0 && !leaveOff ? 'Enter the charge for the operations first' : d.missing ?? (a.stayPaise > 0 ? `Raise the final bill${paying > 0 ? ` and collect ${rupees(paying)}` : ''}` : 'Close the stay without a bill')}
          </Button>
        </Hold>
        <MoneyNotice m={bill} />
      </div>
    </Modal>
  )
}

/** The money side of a stay, beside the care chart, for people who may see bills. */
export default function AccountPanel({ stay }: { stay: Stay }) {
  const { can } = useAuth()
  const q = useAccount(stay.id)
  const [show, setShow] = useState<null | 'deposit' | 'final' | 'invoice'>(null)
  const [fileError, setFileError] = useState('')
  const a = q.data
  const write = can('billing:write')
  const raised = a?.billStatus === 'BILLED' || a?.billStatus === 'NOTHING_TO_BILL'
  return (
    <section className="space-y-4 rounded-2xl p-4 text-sm ring-1 ring-line">
      <h2 className="font-semibold">Account</h2>
      {!a ? <LoadState q={q} what="The account" /> : raised ? (
        a.billStatus === 'BILLED' ? <div className="space-y-3"><p>The final bill has been raised.</p><Button variant="ghost" className="w-full" onClick={() => setShow('invoice')}><ReceiptText size={15} /> Open the final bill</Button></div> : <p className="text-muted">This stay had nothing to bill.</p>
      ) : (
        <>
          {a.billStatus === 'PENDING' && <p className="rounded-xl bg-amber-50 px-3 py-2 font-semibold text-amber-900 ring-1 ring-amber-200">Discharged. The final bill has not been raised.</p>}
          <Lines stay={stay} a={a} editable={write} />
          <div className="space-y-1.5 border-t border-line pt-3">
            <Row l="This stay so far" r={rupees(a.stayPaise)} />
            {a.otherPaise > 0 && <Row l="Other bills from this stay" r={rupees(a.otherPaise)} />}
            {a.depositPaise > 0 && <Row l="Deposits" r={`−${rupees(a.depositPaise)}`} />}
            {a.toReturnPaise > 0 ? <Row strong l="More deposit than charges" r={rupees(a.toReturnPaise)} /> : <Row strong l="To pay" r={rupees(a.toPayPaise)} />}
          </div>
          <div className="grid gap-2">
            {write && a.billStatus === 'PENDING' && <Button onClick={() => setShow('final')}><ReceiptText size={15} /> Prepare the final bill</Button>}
            {write && <Button variant="ghost" onClick={() => setShow('deposit')}><Wallet size={15} /> Take a deposit</Button>}
            <Button variant="ghost" onClick={() => { setFileError(''); openFile(`/ipd/admissions/${stay.id}/interim-bill.pdf`).catch((e: Error) => setFileError(e.message)) }}><Printer size={15} /> Interim bill</Button>
            {fileError && <p role="alert" className="text-red-600">{fileError}</p>}
          </div>
        </>
      )}
      {show === 'deposit' && <NewAdvanceModal initialPatient={stay.patient as PatientRow} onClose={() => setShow(null)} />}
      {show === 'final' && <FinalBillModal stay={stay} onClose={() => setShow(null)} />}
      {show === 'invoice' && a?.invoiceId && <InvoiceModal invoiceId={a.invoiceId} onClose={() => setShow(null)} />}
    </section>
  )
}
