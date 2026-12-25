import PayQr from './PayQr'
import SendToPatient from './SendToPatient'
import { stateTaxName } from '@hms/billing-core/gst'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, FileDown, Link2, MessageCircle, Printer, ReceiptText, Share2 } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api, ApiError, openFile, printPdf, shareFile } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { taxText } from '../lib/tax'
import { inWords, methodLabel, onlyAmount, paiseOf, useMoney } from '../lib/money'
import type { InvoiceDetail, InvoicePayment, InvoiceStatus, PatientAdvance } from '../lib/types'
import { CompanyBillModal } from './CompanyShare'
import { Hold, MoneyNotice } from './Money'
import { paidWays, RefundHowFields, useRefundHow } from './RefundHow'
import TakePayment, { type Paid } from './TakePayment'
import { Load, Notice, Pill, Problem } from './States'
import { Button, Field, inputCls, Modal } from './ui'

export const BILL_STATUS: Record<InvoiceStatus, { label: string; cls: string }> = {
  PAID: { label: 'Paid', cls: 'bg-brand-100 text-brand-700' }, PARTIAL: { label: 'Part paid', cls: 'bg-amber-100 text-amber-800' }, UNPAID: { label: 'Unpaid', cls: 'bg-red-100 text-red-700' },
  REFUNDED: { label: 'Refunded', cls: 'bg-slate-200 text-slate-600' }, VOID: { label: 'Cancelled', cls: 'bg-slate-200 text-slate-600' },
}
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
    <div className="space-y-3">
      <div className="text-sm"><h3 className="font-semibold">Give money back</h3>
        <p className="mt-1 text-muted">Received {rupees(inv.paidPaise)}{inv.refundedPaise > 0 ? `, already given back ${rupees(inv.refundedPaise)}` : ''}. The bill goes down by what you give back, so nothing becomes due again.{inv.seller?.status === 'REGISTERED' ? ' A credit note is made with it.' : ''}</p></div>
      <Hold m={refund} className="space-y-3">
        <Field label={`Amount (₹, up to ${rupees(refundable)})`}><input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(onlyAmount(e.target.value))} /></Field>
        <RefundHowFields h={how} />
        <Field label="Reason"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Test was not done" /></Field>
        {!['ADVANCE', 'CASH'].includes(how.method) && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">This records the refund. Send the money itself from your {how.method === 'CARD' ? 'card machine' : how.method === 'UPI' ? 'UPI app or payment company' : 'bank'}.</p>}
        <div className="flex gap-2"><Button variant="danger" className="flex-1" disabled={reason.trim().length < 3 || paise <= 0 || paise > refundable || !how.ready} onClick={() => refund.send()}>{refund.isPending ? 'Saving…' : `Give back ${rupees(paise)}`}</Button><Button variant="ghost" onClick={onCancel}>Cancel</Button></div>
      </Hold>
      <MoneyNotice m={refund} />
    </div>
  )
}

/** Voiding cannot be undone, so it asks for a reason, and for the medicines to be back when some were given out on the bill. */
function VoidForm({ inv, onDone, onCancel }: { inv: InvoiceDetail; onDone: (d: InvoiceDetail & { returnedToStock: { medicine: string; qty: number }[] }) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const [back, setBack] = useState(false)
  const kill = useMoney<InvoiceDetail & { returnedToStock: { medicine: string; qty: number }[] }>({ scope: `void:${inv.id}`, label: `Cancelling ${inv.invoiceNo}`, path: `/invoices/${inv.id}/void`, body: () => ({ reason: reason.trim(), medicinesReturned: back || undefined }), onSuccess: onDone })
  const out = kill.error instanceof ApiError && kill.error.code === 'MEDICINES_OUT' ? (kill.error.body!['medicines'] as { medicine: string; batchNo: string; qty: number; expired: boolean }[]) : null
  return (
    <div className="space-y-3 text-sm">
      <h3 className="font-semibold">Cancel this bill</h3>
      <p className="text-muted">{inv.invoiceNo} for {rupees(inv.totalPaise)}. This cannot be undone, and the number stays used.{inv.taxPaise > 0 ? ' The bill carries GST, so a credit note for the full amount is issued with it.' : ''}</p>
      <Hold m={kill} className="space-y-3">
        <Field label="Why it is cancelled"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Billed to the wrong patient" /></Field>
        {(out || back) && (
          <div className="space-y-2 rounded-xl bg-white p-3 ring-1 ring-red-200">
            {out && <><p>These medicines were given out on this bill:</p><ul className="space-y-0.5">{out.map((o) => <li key={o.medicine + o.batchNo}><b>{o.medicine} × {o.qty}</b> <span className="text-xs text-muted">batch {o.batchNo}{o.expired ? ', expired since' : ''}</span></li>)}</ul></>}
            <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={back} onChange={(e) => setBack(e.target.checked)} /><span>They are back in the pharmacy. Put them back into stock.</span></label>
            <p className="text-xs text-muted">If the patient keeps them, do not cancel the bill.</p>
          </div>
        )}
        <div className="flex gap-2"><Button variant="danger" className="flex-1" disabled={reason.trim().length < 3 || (!!out && !back)} onClick={() => kill.send()}>{kill.isPending ? 'Saving…' : 'Cancel the bill'}</Button><Button variant="ghost" onClick={onCancel}>Keep it</Button></div>
      </Hold>
      <MoneyNotice m={kill} hide={!!out} />
    </div>
  )
}

/** What is sent on WhatsApp: the figures, no treatment. */
const waText = (inv: InvoiceDetail, due: number) => `${inv.seller?.name ?? inv.hospital.legalName}\n${inv.title} ${inv.invoiceNo}, ${fmtDate(inv.createdAt)}\nTotal ${rupees(inv.totalPaise)}, received ${rupees(inv.paidPaise)}${due > 0 ? `, balance ${rupees(due)}` : ''}.${due > 0 && inv.hospital.upiVpa ? `\nPay by UPI to ${inv.hospital.upiVpa}` : ''}`
const Line = ({ label, children, cls }: { label: ReactNode; children: ReactNode; cls?: string }) => <div className={`flex justify-between gap-4 ${cls ?? 'text-muted'}`}><dt>{label}</dt><dd className="shrink-0 whitespace-nowrap tabular-nums">{children}</dd></div>

/** A bill: what is on it on the left, and on the right what can be done about it. */
export default function InvoiceModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { can, canStart } = useAuth()
  const [toCompany, setToCompany] = useState(false)
  const q = useQuery({ queryKey: ['invoice', invoiceId], queryFn: () => api<InvoiceDetail>(`/invoices/${invoiceId}`) })
  const inv = q.data
  const patientId = inv?.patient?.id
  const { data: deposits } = useQuery({ queryKey: ['patient-advances', patientId], queryFn: () => api<{ advances: PatientAdvance[]; availableBalancePaise: number }>(`/patients/${patientId}/advances`), enabled: !!patientId })
  const [mode, setMode] = useState<null | 'refund' | 'void'>(null)
  const [done, setDone] = useState<string | null>(null)
  const paper = useMutation({ mutationFn: (f: () => Promise<void>) => f() })

  const refresh = (d: InvoiceDetail) => {
    qc.setQueryData(['invoice', invoiceId], { ...inv, ...d })
    for (const k of ['invoice', 'invoices', 'dues', 'today', 'appointments', 'collections', 'advances', 'advance', 'patient', 'patient-advances', 'cheques', 'medicines', 'pos-sales', 'ipd', 'lab-orders']) void qc.invalidateQueries({ queryKey: [k] })
    setMode(null)
  }
  const pay = useMoney<InvoiceDetail, Paid[]>({
    scope: `pay:${invoiceId}`, label: (v) => `Payment of ${rupees(v.reduce((a, p) => a + p.amountPaise, 0))} on ${inv?.invoiceNo ?? 'a bill'}`, path: `/invoices/${invoiceId}/payments`, body: (v) => ({ payments: v }),
    onSuccess: (d) => { refresh(d); setDone('Payment saved.') },
  })
  const payLink = useMoney<{ url: string; smsAsked: boolean; smsQueued: boolean }, boolean>({ scope: `link:${invoiceId}`, label: 'Payment link', path: `/invoices/${invoiceId}/payment-link`, body: (sendSms) => ({ sendSms }) })
  const link = payLink.data

  if (!inv) return <Modal title="Bill" onClose={onClose}><Load q={q} what="This bill">{() => null}</Load></Modal>
  // The patient is only ever asked for their own part.
  const { company, claim, credits, patientDuePaise: balance } = inv.payers
  const open = balance > 0, dead = inv.status === 'VOID'
  const mayTake = open && can('billing:write')
  const canVoid = can('billing:close') && inv.paidPaise === 0 && !dead
  const canRefund = can('billing:refund') && inv.paidPaise - inv.refundedPaise > 0 && !dead
  const seller = inv.seller, showTax = seller?.status === 'REGISTERED', stateTax = stateTaxName(seller?.stateCode)
  const h = inv.hospital, phone = inv.patient?.phone ?? inv.customerPhone
  const print = (roll: boolean) => paper.mutate(() => printPdf(`/invoices/${invoiceId}/pdf${roll ? '?format=thermal' : ''}`))
  const who = inv.patient?.fullName ?? inv.customerName ?? 'Walk-in customer'

  return (
    <Modal title={`${inv.title} ${inv.invoiceNo}`} onClose={onClose} size="xl">
      <div className="grid gap-6 text-sm md:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          {seller?.status === 'NOT_SET' && !dead && <Notice>No GSTIN was set when this bill was made, so it is a plain receipt without GST.</Notice>}
          {dead && <Notice title="This bill is cancelled">{inv.voidedAt ? `On ${at(inv.voidedAt)}` : ''}{inv.voidReason ? `: ${inv.voidReason}` : ''}</Notice>}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-base font-semibold">{inv.patient ? <Link className="hover:underline" to={`/patients/${inv.patient.id}`} onClick={onClose}>{who}</Link> : who}</p>
              <p className="text-xs text-muted">{[inv.patient?.patientNo, phone, at(inv.createdAt)].filter(Boolean).join(' · ')}</p>
              {(inv.customerAddress || inv.customerGstin) && <p className="text-xs text-muted">{[inv.customerAddress, inv.customerGstin && `GSTIN ${inv.customerGstin}`].filter(Boolean).join(' · ')}</p>}
            </div>
            <Pill className={BILL_STATUS[inv.status].cls}>{BILL_STATUS[inv.status].label}</Pill>
          </div>
          <div className="max-h-80 overflow-y-auto rounded-xl ring-1 ring-line" tabIndex={inv.lines.length > 8 ? 0 : -1}>
            <table aria-label="Items on this bill" className="w-full">
              <thead className="sticky top-0 bg-surface text-xs font-semibold text-muted"><tr><th scope="col" className="px-3 py-2 text-left">Item</th><th scope="col" className="px-3 py-2 text-right">Quantity</th><th scope="col" className="px-3 py-2 text-right">Amount</th></tr></thead>
              <tbody className="divide-y divide-line">
                {inv.lines.map((l) => (
                  <tr key={l.id}><td className="px-3 py-2">{l.description}{showTax && <span className={`block text-xs ${l.taxCategory === 'UNSPECIFIED' ? 'text-amber-700' : 'text-muted'}`}>{l.taxCategory === 'UNSPECIFIED' ? 'GST not decided' : taxText(l)}{l.hsnSac ? ` · ${l.hsnSac}` : ''}</span>}</td><td className="px-3 py-2 text-right align-top tabular-nums text-muted">{l.quantity}{l.quantity > 1 && <span className="block text-xs">at {rupees(l.unitPaise)}</span>}</td><td className="whitespace-nowrap px-3 py-2 text-right align-top tabular-nums">{rupees(l.amountPaise)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="ml-auto max-w-sm space-y-1.5">
            {inv.discountPaise > 0 && <Line label={`Discount${inv.discountReason ? `: ${inv.discountReason}` : ''}`}>−{rupees(inv.discountPaise)}</Line>}
            <Line label="Total" cls="text-base font-bold">{rupees(inv.totalPaise)}</Line>
            {inv.taxBreakup.map((t) => <Line key={t.gstPercent} label={`Includes ${t.gstPercent}% GST on ${rupees(t.taxablePaise)}`} cls="text-xs text-muted">{t.igstPaise > 0 ? `IGST ${rupees(t.igstPaise)}` : `CGST ${rupees(t.cgstPaise)} + ${stateTax} ${rupees(t.sgstPaise)}`}</Line>)}
            <Line label="Received">{rupees(inv.paidPaise)}</Line>
            {credits.map((c) => <Line key={c.id} label={`${c.kind === 'TDS' ? 'Tax deducted by the payer' : c.kind === 'RETURN' ? 'Medicines returned, taken off the bill' : 'Written off'}${c.reference ? `, ${c.reference}` : ''}`}>−{rupees(c.amountPaise)}</Line>)}
            {inv.refundedPaise > 0 && <Line label="Given back">−{rupees(inv.refundedPaise)}</Line>}
            {company && company.duePaise > 0 && <Line label={`${company.name} to pay${company.statement ? `, on ${company.statement.no}` : ''}`}>{rupees(company.duePaise)}</Line>}
            {open && <Line label={company ? 'Patient to pay' : 'Balance due'} cls="border-t border-line pt-1.5 font-semibold text-red-600">{rupees(balance)}</Line>}
          </dl>
          {inv.note && <p className="text-xs text-muted">{inv.note}</p>}
          {(inv.payments.length > 0 || inv.refunds.length > 0) && (
            <div><h3 className="mb-1.5 text-xs font-semibold text-muted">Money received and given back</h3>
              <ul className="space-y-1.5 text-xs">
                {inv.payments.map((p) => { const from = inv.allocations.filter((x) => x.paymentId === p.id).map((x) => x.advance.receiptNo); return <li key={p.id} className="flex justify-between gap-3"><span>{at(p.receivedAt)} · {paymentText(p)}{from.length ? ` (${from.join(', ')})` : p.reference && p.kind !== 'ADVANCE' ? ` · ${p.reference}` : ''}</span><span className={`shrink-0 tabular-nums ${p.amountPaise < 0 ? 'text-red-700' : ''}`}>{p.amountPaise < 0 ? '−' : ''}{rupees(Math.abs(p.amountPaise))}</span></li> })}
                {inv.refunds.map((r) => <li key={r.id} className="flex justify-between gap-3 text-red-700"><span>{at(r.createdAt)} · {r.kind === 'TO_ADVANCE' ? 'Returned onto the deposit' : `Given back by ${inWords(r.method)}`} · {r.reason}{r.otherMethodReason ? ` (${r.otherMethodReason})` : ''}</span><span className="shrink-0 tabular-nums">−{rupees(r.amountPaise)}</span></li>)}
              </ul></div>
          )}
          {inv.creditNotes.length > 0 && (
            <div><h3 className="mb-1.5 text-xs font-semibold text-muted">Credit notes</h3>
              <ul className="space-y-1">{inv.creditNotes.map((n) => (
                <li key={n.id} className="flex items-center gap-2 text-xs"><span className="mr-auto"><b>{n.noteNo}</b> · {fmtDate(n.createdAt)} · {n.reason}{!n.withinTime && <span className="block text-amber-700">After 30 November: the GST can no longer be reduced.</span>}</span><span className="shrink-0 tabular-nums">−{rupees(n.totalPaise)}</span>
                  <Button size="sm" variant="quiet" aria-label={`Open credit note ${n.noteNo}`} onClick={() => paper.mutate(() => openFile(`/credit-notes/${n.id}/pdf`))}><FileDown size={14} /> PDF</Button></li>
              ))}</ul></div>
          )}
        </div>

        <div className="space-y-5 md:border-l md:border-line md:pl-6">
          {done && !pay.unsure && !pay.isPending && !pay.error && <p role="status" className="flex items-start gap-2 rounded-xl bg-brand-50 px-3 py-2.5 font-semibold text-brand-800"><CheckCircle2 size={17} className="mt-px shrink-0" /> {done}</p>}
          {(claim || company) && <p className="rounded-xl bg-surface p-3 ring-1 ring-line">{claim ? <>On claim {can('insurance:read') ? <Link className="font-semibold text-brand-700 hover:underline" to={`/insurance/claims/${claim.id}`} onClick={onClose}>{claim.claimNo}</Link> : claim.claimNo} with {claim.payer}{claim.payTo === 'PATIENT' ? ', which pays the patient' : claim.expectedPaise > 0 ? `, which is expected to pay ${rupees(claim.expectedPaise)}` : ''}.</> : company && <>{rupees(company.sharePaise)} of this bill is on {can('insurance:read') ? <Link className="font-semibold text-brand-700 hover:underline" to={`/insurance/companies/${company.accountId}`} onClick={onClose}>{company.name}&rsquo;s account</Link> : `${company.name}'s account`}{company.receivedPaise ? `, ${rupees(company.receivedPaise)} received` : ''}.</>}</p>}
          {mayTake && mode === null && (
            <section aria-label="Take a payment" className="space-y-3">
              <Hold m={pay} className="block"><TakePayment key={balance} duePaise={balance} onDepositPaise={deposits?.availableBalancePaise} busy={pay.isPending} onTake={(p) => { setDone(null); pay.send(p) }} /></Hold>
              <MoneyNotice m={pay} />
              {inv.gatewayEnabled && !pay.unsure && <PayQr key={balance} invoiceId={invoiceId} duePaise={balance} onPaid={(n) => setDone(`${rupees(n)} received online.`)} />}
              {h.upiVpa && !inv.gatewayEnabled && !pay.unsure && <details className="rounded-xl ring-1 ring-line"><summary className="cursor-pointer px-3 py-2.5 font-medium">Show a UPI code to scan</summary><div className="flex items-center gap-3 px-3 pb-3"><span className="rounded-lg bg-[#fff] p-1.5"><QRCodeSVG value={upiUri(h.upiVpa, h.legalName || 'Hospital', balance, inv.invoiceNo)} size={104} /></span><p className="text-xs text-muted">For <b className="text-ink">{rupees(balance)}</b> to {h.upiVpa}. When the money has come, choose UPI above and take it.</p></div></details>}
              {inv.gatewayEnabled && !pay.unsure && <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" disabled={payLink.isPending} onClick={() => payLink.send(false)}><Link2 size={14} /> Online payment link</Button><Button size="sm" variant="ghost" disabled={payLink.isPending} onClick={() => payLink.send(true)}>Send it by SMS</Button></div>}
              <MoneyNotice m={payLink} />
              {link && <p className="break-all rounded-xl bg-brand-50 p-3 text-xs"><b>Payment link:</b> {link.url}{link.smsQueued ? ' (SMS queued to the patient)' : link.smsAsked && <b className="block text-amber-800">No SMS was sent. Copy the link and pass it on yourself.</b>}<br /><span className="text-muted">The bill updates by itself when the patient pays.</span></p>}
              {!company && !claim && inv.patient && can('insurance:read') && canStart('insurance') && <Button size="sm" variant="quiet" className="!px-0" onClick={() => setToCompany(true)}>Bill this to a company</Button>}
            </section>
          )}
          {mode === 'refund' && <RefundForm inv={inv} onCancel={() => setMode(null)} onDone={(d) => { refresh(d); setDone('Refund saved.') }} />}
          {mode === 'void' && <VoidForm inv={inv} onCancel={() => setMode(null)} onDone={(d) => { refresh(d); setDone(d.returnedToStock.length ? `Bill cancelled. Back in stock: ${d.returnedToStock.map((x) => `${x.medicine} × ${x.qty}`).join(', ')}.` : 'Bill cancelled.') }} />}
          {mode === null && (
            <section aria-label="Print or send" className={mayTake ? 'border-t border-line pt-4' : ''}>
              <h3 className="mb-2 text-xs font-semibold text-muted">{open ? 'Bill' : 'Receipt'}</h3>
              <div className="grid grid-cols-2 gap-2">
                <Button variant={done && !open ? 'primary' : 'ghost'} disabled={paper.isPending} onClick={() => print(true)}><ReceiptText size={16} /> Small receipt</Button>
                <Button variant="ghost" disabled={paper.isPending} onClick={() => print(false)}><Printer size={16} /> Print A4</Button>
                {phone && /^[6-9]\d{9}$/.test(phone) && !dead && <a className="inline-flex items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold ring-1 ring-line outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200" href={`https://wa.me/91${phone}?text=${encodeURIComponent(waText(inv, balance))}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={16} /> WhatsApp</a>}
                <Button variant="ghost" disabled={paper.isPending} onClick={() => paper.mutate(() => shareFile(`/invoices/${invoiceId}/pdf`, `${inv.invoiceNo}.pdf`))}><Share2 size={16} /> Share PDF</Button>
                <Button variant="ghost" disabled={paper.isPending} onClick={() => paper.mutate(() => openFile(`/invoices/${invoiceId}/pdf`))}><FileDown size={16} /> Open PDF</Button>
                {inv.patient?.phone && !dead && can('billing:write') && <SendToPatient path={`/invoices/${invoiceId}/send`} what={open ? 'bill' : 'receipt'} className="col-span-2" />}
              </div>
              <Problem error={paper.error} />
            </section>
          )}
          {mode === null && (canRefund || canVoid) && <div className="flex flex-wrap gap-2 border-t border-line pt-4">{canRefund && <Button size="sm" variant="ghost" onClick={() => { setDone(null); setMode('refund') }}>Give money back</Button>}{canVoid && <Button size="sm" variant="ghost" className="!text-red-600" onClick={() => { setDone(null); setMode('void') }}>Cancel this bill</Button>}</div>}
        </div>
      </div>
      {toCompany && inv.patient && <CompanyBillModal invoiceId={invoiceId} patientId={inv.patient.id} openPaise={balance} onClose={() => setToCompany(false)} />}
    </Modal>
  )
}
