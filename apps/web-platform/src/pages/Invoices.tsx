import { Button, ConfirmModal, Empty, Field, inputCls, Load, Modal, Notice, numCls, PageHeader, Pill, Problem, RowMenu, Select, Table, Tabs, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useOlder } from '../lib/older'
import { api, openFile } from '../lib/api'
import { daysTo, fmtDate, fmtMonth, many, rupees, ymd } from '../lib/format'
import { INVOICE } from '../lib/words'

export interface Inv { id: string; invoiceNo: string; kind: 'MONTH' | 'TERM'; periodStart: string; periodEnd: string; docType: string; gstPercent: number | null; igstPaise: number; subtotalPaise: number; gstPaise: number; totalPaise: number; status: keyof typeof INVOICE; dueDate: string; paidAt: string | null; paymentRef: string | null; tenant?: { id: string; name: string }; lines: { description: string; quantity: number; amountPaise: number }[] }
/** The month, or both dates of a period paid ahead. */
export const invoicePeriod = (i: Inv) => (i.kind === 'TERM' ? `${fmtDate(i.periodStart)} to ${fmtDate(i.periodEnd)}` : fmtMonth(i.periodStart))
const lastMonths = Array.from({ length: 12 }, (_, i) => { const d = new Date(`${ymd().slice(0, 7)}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i - 1); return d.toISOString().slice(0, 7) })
const refreshAll = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['p-invoices', 'offers', 'overview', 'hospitals', 'hospital', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) }

function RecordPayment({ i, name, onClose }: { i: Inv; name: string; onClose: () => void }) {
  const qc = useQueryClient(), [ref, setRef] = useState('')
  const pay = useMutation({ mutationFn: () => api<{ reactivated?: number }>(`/platform/invoices/${i.id}/pay`, { method: 'POST', body: JSON.stringify({ paymentRef: ref.trim() }) }), onSuccess: (r) => { toast(r.reactivated ? `Payment recorded. ${name} can work normally again.` : `Payment of ${rupees(i.totalPaise)} recorded`); refreshAll(qc); onClose() } })
  return (
    <Modal title={`Payment for ${i.invoiceNo}`} onClose={onClose} dirty={!!ref}>
      <form className="space-y-4 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ref.trim().length >= 2 && !pay.isPending) pay.mutate() }}>
        <p>{name} pays <b>{rupees(i.totalPaise)}</b>, the whole invoice. Record it once the money is in our account. A read-only account opens again as soon as nothing is overdue.</p>
        <Field label="Payment reference" required hint="The UTR of the transfer, or the UPI reference"><input className={inputCls} required minLength={2} maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} autoFocus /></Field>
        <Problem error={pay.error} />
        <Button type="submit" className="w-full" disabled={ref.trim().length < 2 || pay.isPending}>{pay.isPending ? 'Saving…' : `Record ${rupees(i.totalPaise)}`}</Button>
      </form>
    </Modal>
  )
}

function Details({ i, name, onClose }: { i: Inv; name: string; onClose: () => void }) {
  const row = (l: string, v: string, strong = false) => <div className={`flex justify-between gap-4 ${strong ? 'text-base font-semibold' : 'text-muted'}`}><span>{l}</span><span className="tabular-nums">{v}</span></div>
  return (
    <Modal title={`${i.docType === 'TAX_INVOICE' ? 'Tax invoice' : 'Invoice'} ${i.invoiceNo}`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p><b>{name}</b> · {invoicePeriod(i)} · <Pill className={INVOICE[i.status].cls}>{INVOICE[i.status].label}</Pill></p>
        <ul className="divide-y divide-line">{i.lines.map((l, k) => <li key={k} className="flex justify-between gap-4 py-2"><span>{l.description}{l.quantity > 1 && <span className="text-muted"> × {l.quantity.toLocaleString('en-IN')}</span>}</span><span className="tabular-nums">{rupees(l.amountPaise)}</span></li>)}</ul>
        <div className="space-y-1 border-t border-line pt-3">{row('Before GST', rupees(i.subtotalPaise))}{i.gstPaise > 0 ? row(`${i.igstPaise > 0 ? 'IGST' : 'GST'}${i.gstPercent ? ` at ${i.gstPercent}%` : ''}`, rupees(i.gstPaise)) : <p className="text-muted">No GST on this invoice.</p>}{row('Total', rupees(i.totalPaise), true)}</div>
        <p className="text-muted">{i.status === 'PAID' ? `Paid on ${fmtDate(i.paidAt)}, reference ${i.paymentRef}` : i.status === 'DUE' ? `To be paid by ${fmtDate(i.dueDate)}` : 'Cancelled. Nothing is owed on it.'}</p>
      </div>
    </Modal>
  )
}

/** The invoices we send, for every hospital or for one, with what can be done to each. */
export function InvoiceTable({ rows, hospital }: { rows: Inv[]; hospital?: string }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState<{ what: 'see' | 'pay' | 'void'; i: Inv } | null>(null)
  const pdf = useMutation({ mutationFn: (id: string) => openFile(`/platform/invoices/${id}/pdf`) })
  const name = (i: Inv) => i.tenant?.name ?? hospital ?? ''
  const late = (i: Inv) => i.status === 'DUE' && daysTo(i.dueDate) < 0
  return (
    <>
      <Problem error={pdf.error} />
      <Table label="Invoices" minWidth={hospital ? 620 : 780} head={['Invoice', ...(hospital ? [] : ['Hospital']), 'For', { label: 'Total', right: true }, 'Payment', { label: '', sr: 'Actions' }]}>
        {rows.map((i) => (
          <tr key={i.id}>
            <td><button type="button" className="whitespace-nowrap font-semibold text-brand-700 hover:underline" onClick={() => setOpen({ what: 'see', i })}>{i.invoiceNo}</button></td>
            {!hospital && <td>{i.tenant && <Link className="hover:underline" to={`/hospitals/${i.tenant.id}`}>{i.tenant.name}</Link>}</td>}
            <td className="whitespace-nowrap">{invoicePeriod(i)}</td><td className={`${numCls} font-semibold`}>{rupees(i.totalPaise)}</td>
            <td><Pill className={late(i) ? 'bg-red-100 text-red-700' : INVOICE[i.status].cls}>{late(i) ? 'Overdue' : INVOICE[i.status].label}</Pill><span className="mt-1 block text-xs text-muted">{i.status === 'PAID' ? `${fmtDate(i.paidAt)} · ${i.paymentRef}` : i.status === 'DUE' ? `by ${fmtDate(i.dueDate)}` : ''}</span></td>
            <td className="text-right"><span className="inline-flex items-center gap-1">{i.status === 'DUE' && <Button size="sm" variant="ghost" onClick={() => setOpen({ what: 'pay', i })}>Record payment</Button>}
              <RowMenu label={`Actions for ${i.invoiceNo}`} items={[{ label: 'See what it is for', onSelect: () => setOpen({ what: 'see', i }) }, { label: 'Open the PDF', disabled: pdf.isPending, onSelect: () => pdf.mutate(i.id) }, i.status === 'DUE' && { label: 'Cancel this invoice', danger: true, onSelect: () => setOpen({ what: 'void', i }) }]} /></span></td>
          </tr>
        ))}
      </Table>
      {open?.what === 'see' && <Details i={open.i} name={name(open.i)} onClose={() => setOpen(null)} />}
      {open?.what === 'pay' && <RecordPayment i={open.i} name={name(open.i)} onClose={() => setOpen(null)} />}
      {open?.what === 'void' && <ConfirmModal title={`Cancel ${open.i.invoiceNo}?`} action="Cancel the invoice" danger reason="Reason (kept in the audit)" onClose={() => setOpen(null)} onConfirm={(reason) => api(`/platform/invoices/${open.i.id}/void`, { method: 'POST', body: JSON.stringify({ reason }) }).then(() => { toast(`${open.i.invoiceNo} cancelled`); refreshAll(qc) })}><p>{name(open.i)} no longer owes {rupees(open.i.totalPaise)}. This cannot be undone.</p>{open.i.kind === 'TERM' && <p>It is the invoice for a period paid ahead. Nothing else is charged for that period, so make a new one on the page of the hospital if they still have to pay.</p>}{open.i.gstPaise > 0 && <p>It carries GST, so give the hospital a credit note from your own accounts.</p>}</ConfirmModal>}
    </>
  )
}

export default function Invoices() {
  const qc = useQueryClient(), [params, setParams] = useSearchParams()
  const tab = (['PAID', 'VOID', 'ALL'].includes(params.get('status') ?? '') ? params.get('status') : 'DUE') as Inv['status'] | 'ALL'
  const [month, setMonth] = useState(lastMonths[0]!), [asking, setAsking] = useState<'make' | 'check' | null>(null)
  const q = useOlder<Inv>(['p-invoices', tab], `/platform/invoices${tab === 'ALL' ? '' : `?status=${tab}`}`, (last) => ({ after: last.id }))
  const operator = useQuery({ queryKey: ['operator-profile'], queryFn: () => api<{ profile: { gstin: string | null } | null }>('/platform/operator-profile') })
  const [did, setDid] = useState<string | null>(null)
  return (
    <div>
      <PageHeader title="Invoices" sub="What hospitals pay us each month. Invoices are made on the first, and overdue accounts are checked every hour.">
        <RowMenu label="More" items={[{ label: 'Make the invoices of a month now', onSelect: () => setAsking('make') }, { label: 'Check trials and overdue accounts now', onSelect: () => setAsking('check') }]} />
      </PageHeader>
      {operator.data && !operator.data.profile?.gstin && <div className="mb-4"><Notice title="Our own GSTIN is not set">Our invoices carry no GST and are not tax invoices. If we are registered for GST, <Link className="font-semibold underline" to="/tax">enter the GSTIN</Link> before the next invoices are made.</Notice></div>}
      {did && <p role="status" className="mb-4 rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-800">{did}</p>}
      <div className="mb-4"><Tabs value={tab} onChange={(t) => setParams(t === 'DUE' ? {} : { status: t }, { replace: true })} tabs={[{ key: 'DUE', label: 'To be paid' }, { key: 'PAID', label: 'Paid' }, { key: 'VOID', label: 'Cancelled' }, { key: 'ALL', label: 'All' }]} /></div>
      <Load q={q} what="The invoices">{(rows) => { const late = rows.filter((i) => i.status === 'DUE' && daysTo(i.dueDate) < 0); return (
        <>
          {tab === 'DUE' && rows.length > 0 && <Toolbar><p className="text-sm"><b>{rupees(rows.reduce((a, i) => a + i.totalPaise, 0))}</b> on {many(rows.length, 'invoice')}{late.length > 0 && <span className="text-red-600">, {rupees(late.reduce((a, i) => a + i.totalPaise, 0))} of it overdue</span>}</p></Toolbar>}
          {rows.length === 0 ? <Empty>{tab === 'DUE' ? 'Every invoice has been paid.' : 'There are no invoices here.'}</Empty> : <InvoiceTable rows={[...rows].sort((a, b) => (tab === 'DUE' ? a.dueDate.localeCompare(b.dueDate) : 0))} />}
          {q.more && <p className="mt-2 text-xs text-muted">The newest {rows.length} are shown and counted.</p>}
          {q.older}
        </>
      ) }}</Load>
      {asking === 'make' && <ConfirmModal title="Make the invoices of a month" action="Make the invoices" onClose={() => setAsking(null)} onConfirm={() => api<{ created: number }>('/platform/invoices/generate', { method: 'POST', body: JSON.stringify({ month }) }).then((r) => { setDid(r.created ? `${many(r.created, 'invoice')} made for ${fmtMonth(month)}.` : `Every hospital already has its invoice for ${fmtMonth(month)}, or owes nothing for it.`); refreshAll(qc) })}>
        <p>This happens by itself on the first of the month. Use it only when that did not run. A hospital that already has an invoice for the month does not get a second one.</p>
        <Field label="Month"><Select value={month} onChange={setMonth} ariaLabel="Month" options={lastMonths.map((m) => ({ value: m, label: fmtMonth(m) }))} /></Field></ConfirmModal>}
      {asking === 'check' && <ConfirmModal title="Check trials and overdue accounts now?" action="Check now" onClose={() => setAsking(null)} onConfirm={() => api<{ suspended: number; reactivated: number; trialsEnded: number }>('/platform/enforce', { method: 'POST', body: '{}' }).then((r) => { setDid(`${many(r.trialsEnded, 'trial')} ended, ${many(r.suspended, 'account')} made read-only, ${many(r.reactivated, 'account')} opened again.`); refreshAll(qc) })}>
        <p>This happens by itself every hour. Trials that are over become paid accounts, accounts with an invoice more than 7 days overdue become read-only, and accounts that owe nothing open again.</p></ConfirmModal>}
    </div>
  )
}
