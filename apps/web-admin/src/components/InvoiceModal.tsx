import { stateTaxName } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileDown, Link2, Printer, ReceiptText, Undo2, Wallet } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api, ApiError, openFile, printPdf } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { taxText } from '../lib/tax'
import { inWords, methodLabel, onlyAmount, paiseOf, TENDERS, useMoney, type Tender } from '../lib/money'
import type { InvoiceDetail, InvoicePayment, InvoiceStatus, PatientAdvance } from '../lib/types'
import { CompanyBillModal } from './CompanyShare'
import { Hold, MoneyNotice } from './Money'
import { paidWays, RefundHowFields, useRefundHow } from './RefundHow'
import Select from './Select'
import { Load, Notice, Problem } from './States'
import { Button, Field, inputCls, Modal } from './ui'

export const BILL_STATUS: Record<InvoiceStatus, { label: string; cls: string }> = {
  PAID: { label: 'Paid', cls: 'bg-brand-100 text-brand-700' }, PARTIAL: { label: 'Part paid', cls: 'bg-amber-100 text-amber-800' }, UNPAID: { label: 'Unpaid', cls: 'bg-red-100 text-red-700' },
  REFUNDED: { label: 'Refunded', cls: 'bg-stone-200 text-stone-700' }, VOID: { label: 'Void', cls: 'bg-stone-200 text-stone-700' },
}
const REFERENCE: Record<Tender, string> = { CASH: '', UPI: 'UPI reference', CARD: 'Last 4 digits or slip number', BANK_TRANSFER: 'NEFT or RTGS reference', CHEQUE: 'Cheque number and bank' }
const at = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

const upiUri = (vpa: string, name: string, paise: number, note: string) => `upi://pay?${new URLSearchParams({ pa: vpa, pn: name, am: (paise / 100).toFixed(2), cu: 'INR', tn: note })}`

/** A payment in words. One that used a deposit says so: no money moved that day. */
export const paymentText = (p: InvoicePayment) => p.reversesId ? 'Cheque came back unpaid'
  : p.kind === 'ADVANCE' ? (p.method === 'ADVANCE' ? 'Deposit used' : `Deposit used (was recorded as ${inWords(p.method)})`)
    : `${methodLabel(p.method)}${p.chequeStatus === 'PENDING' ? ', not cleared yet' : p.chequeStatus === 'BOUNCED' ? ', came back unpaid' : ''}`

/** Refund form: how much, how it goes back, and why. */
function RefundForm({ inv, onDone, onCancel }: { inv: InvoiceDetail; onDone: (d: InvoiceDetail) => void; onCancel: () => void }) {
  const refundable = inv.paidPaise - inv.refundedPaise
  const [amount, setAmount] = useState(String(refundable / 100))
  const [reason, setReason] = useState('')
  const paise = paiseOf(amount)
  const refund = useMoney<InvoiceDetail>({
    scope: `refund:${inv.id}`, label: `Refund of ${rupees(paise)} on ${inv.invoiceNo}`, path: `/invoices/${inv.id}/refunds`, onSuccess: onDone,
    body: () => ({ amountPaise: paise, reason: reason.trim(), ...(how.method === 'ADVANCE' ? { to: 'ADVANCE' } : { to: 'MONEY', method: how.method }), ...how.fields }),
  })
  const how = useRefundHow(paidWays(inv), paise, refund.error)
  return (
    <div className="space-y-3 rounded-2xl bg-red-50 p-4">
      <Hold m={refund} className="space-y-3">
        <Field label={`Refund (₹, up to ${rupees(refundable)})`}><input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
        <RefundHowFields h={how} />
        <Field label="Reason"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Test was not done" /></Field>
        {!['ADVANCE', 'CASH'].includes(how.method) && <p className="text-xs text-red-800">This records the refund. Send the money itself from your {how.method === 'CARD' ? 'card machine' : how.method === 'UPI' ? 'UPI app or payment company' : 'bank'}.</p>}
        <div className="flex gap-2"><Button className="flex-1" disabled={reason.trim().length < 3 || paise <= 0 || paise > refundable || !how.ready} onClick={() => refund.send()}>{refund.isPending ? 'Saving…' : `Refund ${rupees(paise)}`}</Button><Button variant="ghost" onClick={onCancel}>Cancel</Button></div>
      </Hold>
      <MoneyNotice m={refund} />
    </div>
  )
}

/** Voiding cannot be undone, so it asks for a reason, and for the medicines to be back when some were given out on the bill. */
function VoidForm({ inv, onDone, onCancel }: { inv: InvoiceDetail; onDone: (d: InvoiceDetail & { returnedToStock: { medicine: string; qty: number }[] }) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const [back, setBack] = useState(false)
  const kill = useMoney<InvoiceDetail & { returnedToStock: { medicine: string; qty: number }[] }>({ scope: `void:${inv.id}`, label: `Voiding ${inv.invoiceNo}`, path: `/invoices/${inv.id}/void`, body: () => ({ reason: reason.trim(), medicinesReturned: back || undefined }), onSuccess: onDone })
  const out = kill.error instanceof ApiError && kill.error.code === 'MEDICINES_OUT' ? (kill.error.body!['medicines'] as { medicine: string; batchNo: string; qty: number; expired: boolean }[]) : null
  return (
    <div className="space-y-3 rounded-2xl bg-red-50 p-4 text-sm">
      <p className="font-semibold text-red-800">Void {inv.invoiceNo} for {rupees(inv.totalPaise)}? This cannot be undone. The number stays used.{inv.taxPaise > 0 ? ' The bill carries GST, so a credit note for the full amount is issued with it.' : ''}</p>
      <Hold m={kill} className="space-y-3">
        <Field label="Why the bill is voided"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Billed to the wrong patient" /></Field>
        {(out || back) && (
          <div className="space-y-2 rounded-xl bg-white p-3 ring-1 ring-red-200">
            {out && <><p>These medicines were given out on this bill:</p><ul className="space-y-0.5">{out.map((o) => <li key={o.medicine + o.batchNo}><b>{o.medicine} × {o.qty}</b> <span className="text-xs text-muted">batch {o.batchNo}{o.expired ? ', expired since' : ''}</span></li>)}</ul></>}
            <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={back} onChange={(e) => setBack(e.target.checked)} /><span>They are back in the pharmacy. Put them back into stock.</span></label>
            <p className="text-xs text-muted">If the patient keeps them, do not void the bill.</p>
          </div>
        )}
        <div className="flex gap-2"><Button className="flex-1 !bg-red-700 hover:!bg-red-800" disabled={reason.trim().length < 3 || (!!out && !back)} onClick={() => kill.send()}>{kill.isPending ? 'Saving…' : 'Void this bill'}</Button><Button variant="ghost" onClick={onCancel}>Keep it</Button></div>
      </Hold>
      <MoneyNotice m={kill} hide={!!out} />
    </div>
  )
}

export default function InvoiceModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { can, canStart } = useAuth()
  const [toCompany, setToCompany] = useState(false)
  const q = useQuery({ queryKey: ['invoice', invoiceId], queryFn: () => api<InvoiceDetail>(`/invoices/${invoiceId}`) })
  const inv = q.data
  const patientId = inv?.patient?.id
  const { data: deposits } = useQuery({ queryKey: ['patient-advances', patientId], queryFn: () => api<{ advances: PatientAdvance[]; availableBalancePaise: number }>(`/patients/${patientId}/advances`), enabled: !!patientId })
  const onDeposit = deposits?.availableBalancePaise ?? 0

  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<Tender>('CASH')
  const [reference, setReference] = useState('')
  const [mode, setMode] = useState<null | 'refund' | 'void'>(null)
  const [done, setDone] = useState<string | null>(null)
  const paper = useMutation({ mutationFn: (f: () => Promise<void>) => f() })

  const refresh = (d: InvoiceDetail) => {
    qc.setQueryData(['invoice', invoiceId], { ...inv, ...d })
    for (const k of ['invoice', 'invoices', 'today', 'appointments', 'collections', 'advances', 'advance', 'patient', 'patient-advances', 'cheques', 'medicines', 'pos-sales', 'ipd', 'lab-orders']) void qc.invalidateQueries({ queryKey: [k] })
    setAmount(''); setReference(''); setMode(null)
  }
  const pay = useMoney<InvoiceDetail, { amountPaise: number; method: Tender | 'ADVANCE'; reference?: string }>({
    scope: `pay:${invoiceId}`, label: (v) => `Payment of ${rupees(v.amountPaise)} on ${inv?.invoiceNo ?? 'a bill'}`, path: `/invoices/${invoiceId}/payments`, body: (v) => v, onSuccess: (d) => { refresh(d); setDone('Payment recorded.') },
  })
  const payLink = useMoney<{ url: string; smsAsked: boolean; smsQueued: boolean }, boolean>({ scope: `link:${invoiceId}`, label: 'Payment link', path: `/invoices/${invoiceId}/payment-link`, body: (sendSms) => ({ sendSms }) })
  const link = payLink.data

  if (!inv) return <Modal title="Bill" onClose={onClose}><Load q={q} what="This bill">{() => null}</Load></Modal>
  // The patient is only ever asked for their own part.
  const { company, claim, credits, patientDuePaise: balance } = inv.payers
  const open = balance > 0
  const mayTake = open && can('billing:write')
  const canVoid = can('billing:close') && inv.paidPaise === 0 && inv.status !== 'VOID'
  const canRefund = can('billing:refund') && inv.paidPaise - inv.refundedPaise > 0 && inv.status !== 'VOID'
  const entered = paiseOf(amount)
  const seller = inv.seller, showTax = seller?.status === 'REGISTERED', stateTax = stateTaxName(seller?.stateCode)
  const h = inv.hospital
  const status = BILL_STATUS[inv.status]
  const send = (amountPaise: number) => { setDone(null); pay.send({ amountPaise, method, reference: reference.trim() || undefined }) }

  return (
    <Modal title={`${inv.title} ${inv.invoiceNo}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        {seller && (
          <div className="border-b border-line pb-3"><p className="font-bold">{seller.name}</p>{seller.address && <p className="text-xs text-muted">{seller.address}</p>}<p className="text-xs text-muted">{[seller.phone, seller.gstin && `GSTIN ${seller.gstin}`].filter(Boolean).join(' · ')}</p>{seller.statement && <p className="mt-1 text-xs font-semibold">{seller.statement}</p>}</div>
        )}
        {seller?.status === 'NOT_SET' && inv.status !== 'VOID' && <Notice>No GSTIN was set when this bill was made, so it is a plain receipt without GST.</Notice>}
        <div className="flex items-start justify-between">
          <div>
            <p className="font-semibold">{inv.patient?.fullName ?? inv.customerName ?? 'Walk-in customer'}</p>
            <p className="text-xs text-muted">{inv.patient ? `${inv.patient.patientNo}${inv.patient.phone ? ` · ${inv.patient.phone}` : ''}` : inv.customerPhone ?? ''}</p>
            {(inv.customerAddress || inv.customerGstin) && <p className="text-xs text-muted">{[inv.customerAddress, inv.customerGstin && `GSTIN ${inv.customerGstin}`].filter(Boolean).join(' · ')}</p>}
            <p className="text-xs text-muted">{at(inv.createdAt)}</p>
          </div>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${status.cls}`}>{status.label}</span>
        </div>
        <table className="w-full">
          <tbody className="divide-y divide-line">
            {inv.lines.map((l) => (
              <tr key={l.id}><td className="py-2">{l.description}{l.quantity > 1 && <span className="text-muted"> × {l.quantity}</span>}{showTax && <span className={`block text-xs ${l.taxCategory === 'UNSPECIFIED' ? 'text-amber-700' : 'text-muted'}`}>{l.taxCategory === 'UNSPECIFIED' ? 'GST not decided' : taxText(l)}{l.hsnSac ? ` · ${l.hsnSac}` : ''}</span>}</td><td className="py-2 text-right align-top">{rupees(l.amountPaise)}</td></tr>
            ))}
          </tbody>
        </table>
        <div className="space-y-1 border-t border-line pt-3">
          {inv.discountPaise > 0 && <div className="flex justify-between gap-3 text-muted"><span>Discount{inv.discountReason ? `: ${inv.discountReason}` : ''}</span><span className="shrink-0 whitespace-nowrap">−{rupees(inv.discountPaise)}</span></div>}
          {inv.note && <p className="text-xs text-muted">{inv.note}</p>}
          <div className="flex justify-between text-base font-bold"><span>Total</span><span>{rupees(inv.totalPaise)}</span></div>
          {inv.taxBreakup.length > 0 && (
            <div className="rounded-xl bg-surface p-3 text-xs text-muted">
              <p className="mb-1 font-semibold text-ink">GST included in the total</p>
              {inv.taxBreakup.map((t) => <p key={t.gstPercent} className="flex justify-between gap-3"><span>{t.gstPercent}% on {rupees(t.taxablePaise)}</span><span>{t.igstPaise > 0 ? `IGST ${rupees(t.igstPaise)}` : `CGST ${rupees(t.cgstPaise)} + ${stateTax} ${rupees(t.sgstPaise)}`}</span></p>)}
            </div>
          )}
          <div className="flex justify-between text-muted"><span>Paid</span><span>{rupees(inv.paidPaise)}</span></div>
          {credits.map((c) => <div key={c.id} className="flex justify-between gap-3 text-muted"><span>{c.kind === 'TDS' ? 'Tax deducted by the payer' : c.kind === 'RETURN' ? 'Medicines returned, taken off the bill' : 'Written off'}{c.reference ? `, ${c.reference}` : ''}</span><span className="shrink-0 whitespace-nowrap">−{rupees(c.amountPaise)}</span></div>)}
          {inv.refundedPaise > 0 && <div className="flex justify-between text-muted"><span>Refunded</span><span>−{rupees(inv.refundedPaise)}</span></div>}
          {company && company.duePaise > 0 && <div className="flex justify-between text-muted"><span>{company.name} to pay{company.statement ? `, on ${company.statement.no}` : ''}</span><span className="shrink-0 whitespace-nowrap">{rupees(company.duePaise)}</span></div>}
          {open && <div className="flex justify-between font-semibold text-red-600"><span>{company ? 'Patient to pay' : 'Balance due'}</span><span>{rupees(balance)}</span></div>}
        </div>
        {inv.status === 'VOID' && <p className="rounded-xl bg-stone-100 px-3 py-2 text-xs text-stone-700">Voided{inv.voidedAt ? ` on ${at(inv.voidedAt)}` : ''}{inv.voidReason ? `: ${inv.voidReason}` : '.'}</p>}
        {(inv.payments.length > 0 || inv.refunds.length > 0) && (
          <div className="space-y-1.5 text-xs">
            <p className="font-semibold text-muted">Payments</p>
            {inv.payments.map((p) => { const from = inv.allocations.filter((x) => x.paymentId === p.id).map((x) => x.advance.receiptNo); return <p key={p.id} className="flex justify-between gap-3"><span>{at(p.receivedAt)} · {paymentText(p)}{from.length ? ` (${from.join(', ')})` : p.reference && p.kind !== 'ADVANCE' ? ` · ${p.reference}` : ''}</span><span className={`shrink-0 ${p.amountPaise < 0 ? 'text-red-700' : ''}`}>{p.amountPaise < 0 ? '−' : ''}{rupees(Math.abs(p.amountPaise))}</span></p> })}
            {inv.refunds.map((r) => <p key={r.id} className="flex justify-between gap-3 text-red-700"><span>{at(r.createdAt)} · {r.kind === 'TO_ADVANCE' ? 'Returned onto the deposit' : `Refunded by ${inWords(r.method)}`} · {r.reason}{r.otherMethodReason ? ` (${r.otherMethodReason})` : ''}</span><span className="shrink-0">−{rupees(r.amountPaise)}</span></p>)}
          </div>
        )}
        {inv.creditNotes.length > 0 && (
          <div className="rounded-xl bg-surface p-3">
            <p className="mb-1 text-xs font-semibold">Credit notes</p>
            {inv.creditNotes.map((n) => (
              <div key={n.id} className="flex items-center gap-2 text-xs"><span className="mr-auto"><b>{n.noteNo}</b> · {fmtDate(n.createdAt)} · {n.reason}{!n.withinTime && <span className="block text-amber-700">After 30 November: the GST can no longer be reduced.</span>}</span><span className="shrink-0 whitespace-nowrap">−{rupees(n.totalPaise)}</span>
                <button className="rounded-full p-2 text-brand-700 hover:bg-white focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Open credit note ${n.noteNo}`} onClick={() => paper.mutate(() => openFile(`/credit-notes/${n.id}/pdf`))}><FileDown size={15} /></button></div>
            ))}
          </div>
        )}
        {open && h.upiVpa && <div className="flex items-center gap-3 rounded-xl bg-surface p-3 print:hidden"><QRCodeSVG value={upiUri(h.upiVpa, h.legalName || 'Hospital', balance, inv.invoiceNo)} size={84} /><p className="text-xs text-muted">Scan with any UPI app to pay <b className="text-ink">{rupees(balance)}</b> to {h.upiVpa}. Then record the payment below with the UPI reference.</p></div>}
      </div>

      {(claim || company) && <p className="mt-3 rounded-xl bg-surface p-3 text-sm ring-1 ring-line print:hidden">{claim ? <>On claim {can('insurance:read') ? <Link className="font-semibold text-brand-700 hover:underline" to={`/insurance/claims/${claim.id}`} onClick={onClose}>{claim.claimNo}</Link> : claim.claimNo} with {claim.payer}{claim.payTo === 'PATIENT' ? ', which pays the patient' : claim.expectedPaise > 0 ? `, which is expected to pay ${rupees(claim.expectedPaise)}` : ''}.</> : company && <>{rupees(company.sharePaise)} of this bill is on {can('insurance:read') ? <Link className="font-semibold text-brand-700 hover:underline" to={`/insurance/companies/${company.accountId}`} onClick={onClose}>{company.name}&rsquo;s account</Link> : `${company.name}'s account`}{company.receivedPaise ? `, ${rupees(company.receivedPaise)} received` : ''}.</>}</p>}
      {open && !company && !claim && inv.patient && can('billing:write') && can('insurance:read') && canStart('insurance') && <button className="mt-3 text-sm font-semibold text-brand-700 hover:underline print:hidden" onClick={() => setToCompany(true)}>Bill this to a company</button>}
      {toCompany && inv.patient && <CompanyBillModal invoiceId={invoiceId} patientId={inv.patient.id} openPaise={balance} onClose={() => setToCompany(false)} />}
      {mayTake && mode === null && (
        <div className="mt-5 space-y-3 print:hidden">
          <Hold m={pay} className="space-y-3">
            {onDeposit > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-brand-50 p-3 text-sm ring-1 ring-brand-200">
                <Wallet className="shrink-0 text-brand-700" size={18} /><p className="min-w-0 flex-1"><b>{rupees(onDeposit)}</b> is unused on this patient's deposits.</p>
                <Button type="button" className="!py-2" onClick={() => { setDone(null); pay.send({ amountPaise: Math.min(balance, onDeposit), method: 'ADVANCE' }) }}>Use {rupees(Math.min(balance, onDeposit))}</Button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)"><input className={inputCls} inputMode="decimal" placeholder={`up to ${balance / 100}`} value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
              <Field label="Paid by"><Select value={method} onChange={setMethod} options={TENDERS} ariaLabel="Paid by" /></Field>
            </div>
            {method !== 'CASH' && <Field label={REFERENCE[method]}><input className={inputCls} maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
            {method === 'CHEQUE' && <p className="text-xs text-muted">The bill is marked paid now. Mark the cheque under Billing, Cheques when the bank answers.</p>}
            <div className="flex flex-wrap gap-2">
              <Button className="flex-1" disabled={!(entered > 0 && entered <= balance)} onClick={() => send(entered)}>{pay.isPending ? 'Saving…' : `Take ${amount ? rupees(entered) : 'payment'}`}</Button>
              <Button variant="ghost" onClick={() => send(balance)}>Take all, {rupees(balance)}</Button>
            </div>
            {entered > balance && <p className="text-xs text-red-600">Only {rupees(balance)} is due.</p>}
          </Hold>
          <MoneyNotice m={pay} />
          {inv.gatewayEnabled && !pay.unsure && (
            <div className="flex gap-2"><Button variant="ghost" className="flex-1" disabled={payLink.isPending} onClick={() => payLink.send(false)}><Link2 size={16} /> Online payment link</Button><Button variant="ghost" disabled={payLink.isPending} onClick={() => payLink.send(true)}>Link by SMS</Button></div>
          )}
          <MoneyNotice m={payLink} />
          {link && <p className="break-all rounded-xl bg-brand-50 p-3 text-xs"><b>Payment link:</b> {link.url}{link.smsQueued ? ' (SMS queued to the patient)' : link.smsAsked && <b className="block text-amber-800">No SMS was sent. Copy the link and pass it on yourself.</b>}<br /><span className="text-muted">The bill updates by itself when the patient pays.</span></p>}
        </div>
      )}
      {done && !pay.unsure && !pay.isPending && !pay.error && <p role="status" className="mt-4 rounded-xl bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-800 print:hidden">{done}</p>}
      {mode === 'refund' && <div className="mt-4 print:hidden"><RefundForm inv={inv} onCancel={() => setMode(null)} onDone={(d) => { refresh(d); setDone('Refund recorded.') }} /></div>}
      {mode === 'void' && <div className="mt-4 print:hidden"><VoidForm inv={inv} onCancel={() => setMode(null)} onDone={(d) => { refresh(d); setDone(d.returnedToStock.length ? `Bill voided. Back in stock: ${d.returnedToStock.map((x) => `${x.medicine} × ${x.qty}`).join(', ')}.` : 'Bill voided.') }} /></div>}
      <div className="mt-2"><Problem error={paper.error} /></div>
      <div className="mt-4 flex flex-wrap gap-2 print:hidden">
        <Button variant="ghost" className="flex-1" disabled={paper.isPending} onClick={() => paper.mutate(() => printPdf(`/invoices/${invoiceId}/pdf`))}><Printer size={16} /> Print A4</Button>
        <Button variant="ghost" disabled={paper.isPending} onClick={() => paper.mutate(() => printPdf(`/invoices/${invoiceId}/pdf?format=thermal`))}><ReceiptText size={16} /> Small receipt</Button>
        <Button variant="ghost" disabled={paper.isPending} onClick={() => paper.mutate(() => openFile(`/invoices/${invoiceId}/pdf`))}><FileDown size={16} /> PDF</Button>
        {canRefund && mode === null && <Button variant="ghost" className="text-red-700" onClick={() => { setDone(null); setMode('refund') }}><Undo2 size={16} /> Refund</Button>}
        {canVoid && mode === null && <Button variant="ghost" className="text-red-700" onClick={() => { setDone(null); setMode('void') }}>Void</Button>}
      </div>
    </Modal>
  )
}
