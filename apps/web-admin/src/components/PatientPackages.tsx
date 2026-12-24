import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { FlaskConical, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { useMoney } from '../lib/money'
import { KIND_LABEL, PAY_METHODS, SALE_STATE, type CarePackage, type Sale, type SaleDetail, type SaleItem } from '../lib/packages'
import { fmtDay, fmtWhen } from '../lib/payers'
import type { InvoiceDetail } from '../lib/types'
import InvoiceModal from './InvoiceModal'
import { Hold, MoneyModal, MoneyNotice } from './Money'
import { paidWays, RefundHowFields, useRefundHow } from './RefundHow'
import Select from './Select'
import { ConfirmModal, Empty, Load, Loading, LoadError, MoneyInput, Pill, toPaise } from './States'
import { Button, Field, inputCls, Modal } from './ui'

const useRefresh = () => { const qc = useQueryClient(); return () => { for (const k of ['packages', 'package-sales', 'package-sale', 'patient-packages', 'stay-packages', 'patient', 'invoices', 'invoice', 'lab', 'ipd', 'package-report']) void qc.invalidateQueries({ queryKey: [k] }) } }

export function Progress({ sale }: { sale: Pick<Sale, 'progressPct'> }) {
  return <div role="progressbar" aria-label="Used so far" aria-valuenow={sale.progressPct} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-stone-200"><div className="h-full rounded-full bg-brand-600 transition-[width] duration-300" style={{ width: `${sale.progressPct}%` }} /></div>
}
const usedText = (i: SaleItem) => (i.kind === 'MEDICINE' ? `${rupees(i.usedPaise)} of ${rupees(i.limitPaise ?? 0)}` : `${i.usedQty} of ${i.quantity}`)
/** What a package holds, in one line of words. */
export const contents = (items: { kind: string; label: string; quantity: number }[]) => items.map((i) => (i.kind === 'MEDICINE' || i.quantity === 1 ? i.label : i.kind === 'ROOM_DAY' ? `${i.label.replace(', days', '')} ${i.quantity} days` : `${i.label} × ${i.quantity}`)).join(', ')

function SellModal({ patientId, admitted, onClose, onSold }: { patientId: string; admitted: boolean; onClose: () => void; onSold: (id: string) => void }) {
  const refresh = useRefresh()
  const { hasFeature } = useAuth()
  const q = useQuery({ queryKey: ['packages', 'on-sale'], queryFn: () => api<CarePackage[]>('/packages') })
  const [f, setF] = useState({ id: '', billing: 'NOW' as 'NOW' | 'AT_DISCHARGE', method: '', amount: '', reference: '', tests: true })
  const p = q.data?.find((x) => x.id === f.id)
  const hasTests = !!p?.items.some((i) => i.kind === 'LAB_TEST') && hasFeature('lab')
  const later = f.billing === 'AT_DISCHARGE', paise = f.method === 'NONE' ? 0 : later || f.amount ? toPaise(f.amount) : p?.pricePaise ?? 0
  const sell = useMoney<Sale>({
    scope: `package-sale:${patientId}`, label: `Sale of ${p?.name ?? 'a package'}`, path: `/patients/${patientId}/packages`,
    body: () => {
      const money = paise > 0 ? { method: f.method, amountPaise: paise, reference: f.reference.trim() || undefined } : undefined
      return { packageId: f.id, billing: f.billing, ...(later ? { deposit: money } : { payment: money }), orderTests: hasTests && f.tests }
    }, onSuccess: (s) => { refresh(); onSold(s.id) },
  })
  const over = !later && !!p && paise > p.pricePaise
  return (
    <Modal title="Sell a package" onClose={onClose}>
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="Packages" error={q.error} retry={() => void q.refetch()} /> : !q.data?.length ? <Empty>No package is on sale at this branch. Someone who manages packages can add one.</Empty> : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); sell.send() }}>
          <Hold m={sell} className="space-y-4">
          <Field label="Package"><Select ariaLabel="Package" value={f.id} onChange={(id) => { const n = q.data.find((x) => x.id === id); setF({ ...f, id, billing: n?.kind === 'PROCEDURE' ? 'AT_DISCHARGE' : 'NOW', amount: '', tests: n?.kind === 'CHECKUP' }) }} placeholder="Choose a package" options={q.data.map((x) => ({ value: x.id, label: `${x.name} · ${rupees(x.pricePaise)}`, hint: KIND_LABEL[x.kind] }))} /></Field>
          {p && (
            <>
              <div className="space-y-1.5 rounded-xl bg-surface p-3 text-sm ring-1 ring-line"><p>{contents(p.items)}.</p><p className="text-muted">Good for {p.validDays} days. {p.cancelFeePercent ? `If cancelled, ${p.cancelFeePercent}% of the price and whatever was used is kept.` : 'If cancelled, only what was used is charged.'}</p>{p.terms && <p className="text-muted">{p.terms}</p>}</div>
              <Field label="Bill it"><Select ariaLabel="Bill it" value={f.billing} onChange={(billing) => setF({ ...f, billing, amount: '' })} options={[{ value: 'NOW', label: 'Now' }, { value: 'AT_DISCHARGE', label: 'With the inpatient bill', hint: admitted ? undefined : 'When the patient is discharged' }]} /></Field>
              <div className="grid gap-3 sm:grid-cols-2"><Field label={later ? 'Deposit (₹)' : 'Collect now (₹)'}><MoneyInput value={f.amount} disabled={f.method === 'NONE'} onChange={(amount) => setF({ ...f, amount })} placeholder={later ? 'None' : String(p.pricePaise / 100)} /></Field><Field label="Paid by"><Select ariaLabel="Paid by" placeholder="Choose" value={f.method} onChange={(method) => setF({ ...f, method })} options={[...PAY_METHODS, ...(later ? [] : [{ value: 'NONE', label: 'Pay later' }])]} /></Field></div>
              {f.method && f.method !== 'CASH' && f.method !== 'NONE' && paise > 0 && <Field label="Payment reference"><input className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>}
              {over && <p role="alert" className="text-sm text-red-600">That is more than the price.</p>}
              {hasTests && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.tests} onChange={(e) => setF({ ...f, tests: e.target.checked })} />Send its tests to the lab now</label>}
            </>
          )}
          <Button type="submit" className="w-full" disabled={!p || over || (paise > 0 && !f.method)}>{sell.isPending ? 'Saving…' : !p ? 'Choose the package' : paise > 0 && !f.method ? 'Choose how they pay' : later ? (paise ? `Sell and take ${rupees(paise)} deposit` : 'Sell, bill at discharge') : paise ? `Sell and collect ${rupees(paise)}` : 'Sell, pay later'}</Button>
          </Hold>
          <MoneyNotice m={sell} />
        </form>
      )}
    </Modal>
  )
}

function CancelModal({ s, onClose }: { s: SaleDetail; onClose: () => void }) {
  const refresh = useRefresh()
  const { can } = useAuth()
  const [waive, setWaive] = useState(false)
  const invoice = useQuery({ queryKey: ['invoice', s.invoice?.id], queryFn: () => api<InvoiceDetail>(`/invoices/${s.invoice!.id}`), enabled: !!s.invoice && s.invoice.paidPaise > 0 })
  const paid = s.invoice?.paidPaise ?? 0, t = s.cancelTerms, keep = waive ? Math.min(s.pricePaise, t.usedPaise) : t.keepPaise, refund = waive ? Math.max(0, t.refundPaise + t.keepPaise - keep) : t.refundPaise
  const go = useMoney<unknown, string>({
    scope: `package-cancel:${s.id}`, label: `Cancelling ${s.saleNo}`, path: `/package-sales/${s.id}/cancel`, onSuccess: () => { refresh(); onClose() },
    body: (reason) => ({ reason, waiveFee: waive, ...(refund > 0 ? { ...(how.method === 'ADVANCE' ? { to: 'ADVANCE' } : { to: 'MONEY', method: how.method }), ...how.fields } : {}) }),
  })
  const how = useRefundHow(invoice.data && paidWays(invoice.data), refund, go.error)
  return (
    <MoneyModal m={go} title={`Cancel ${s.name}?`} action={refund ? `Cancel and refund ${rupees(refund)}` : 'Cancel package'} ready={refund === 0 || (!!invoice.data && how.ready)} onSend={go.send} onClose={onClose}>
      <dl className="space-y-1 rounded-xl bg-surface p-3 text-sm ring-1 ring-line">{([['Paid', paid], ['Used so far, at list price', t.usedPaise], [`Cancellation fee${waive ? ', waived' : ''}`, waive ? 0 : t.feePaise]] as const).map(([l, v]) => <div key={l} className="flex justify-between text-muted"><dt>{l}</dt><dd>{rupees(v)}</dd></div>)}<div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>{paid ? 'To hand back' : 'To be billed'}</dt><dd>{rupees(paid ? refund : keep)}</dd></div></dl>
      {t.feePaise > 0 && can('packages:manage') && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={waive} onChange={(e) => setWaive(e.target.checked)} />Waive the cancellation fee</label>}
      {refund > 0 && <Load q={invoice} what="The bill of this package">{() => <RefundHowFields h={how} />}</Load>}
    </MoneyModal>
  )
}

function UseModal({ s, item, onClose }: { s: SaleDetail; item: SaleItem; onClose: () => void }) {
  const refresh = useRefresh()
  const [qty, setQty] = useState('1')
  const [note, setNote] = useState('')
  const n = Number(qty || 0), left = item.left ?? 0
  const go = useMoney({ scope: `package-use:${s.id}`, label: `Use of ${item.label}`, path: `/package-sales/${s.id}/uses`, body: () => ({ itemId: item.id, quantity: n, note: note.trim() || undefined }), onSuccess: () => { refresh(); onClose() } })
  return (
    <Modal title={`${item.label} was done`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.send() }}>
        <Hold m={go} className="space-y-4">
        <Field label={`How many (${left} left)`}><input className={inputCls} inputMode="numeric" autoFocus value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
        {n > left && <p role="alert" className="text-sm text-red-600">Only {left} left in this package. Bill the rest as an extra.</p>}
        <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Button type="submit" className="w-full" disabled={n < 1 || n > left}>{go.isPending ? 'Saving…' : 'Mark as used'}</Button>
        </Hold>
        <MoneyNotice m={go} />
      </form>
    </Modal>
  )
}

/** One package a patient bought: what is used, what is left, and every use with who recorded it. */
export function SaleModal({ id, onClose, admissionId }: { id: string; onClose: () => void; admissionId?: string }) {
  const refresh = useRefresh()
  const { can, hasFeature } = useAuth()
  const q = useQuery({ queryKey: ['package-sale', id], queryFn: () => api<SaleDetail>(`/package-sales/${id}`) })
  const [using, setUsing] = useState<SaleItem | null>(null)
  const [cancel, setCancel] = useState(false)
  const [finish, setFinish] = useState(false)
  const [undo, setUndo] = useState<{ id: string; label: string } | null>(null)
  const [bill, setBill] = useState(false)
  const act = useMoney<unknown, { path: string; body?: object }>({ scope: `package:${id}`, label: 'Change to a package', path: (x) => `/package-sales/${id}/${x.path}`, body: (x) => x.body ?? {}, onSuccess: () => { refresh(); setUndo(null) } })
  const complete = useMutation({ mutationFn: () => api(`/package-sales/${id}/complete`, { method: 'POST' }), onSuccess: refresh })
  const s = q.data
  if (!s) return <Modal title="Package" onClose={onClose}>{q.error ? <LoadError what="This package" error={q.error} retry={() => void q.refetch()} /> : <Loading />}</Modal>
  if (using) return <UseModal s={s} item={using} onClose={() => setUsing(null)} />
  if (cancel) return <CancelModal s={s} onClose={() => setCancel(false)} />
  if (bill && s.invoice) return <InvoiceModal invoiceId={s.invoice.id} onClose={() => { setBill(false); refresh() }} />
  const unused = s.items.filter((i) => (i.left ?? 0) > 0 || i.leftPaise > 0)
  if (finish) return <ConfirmModal title={`Finish ${s.name}?`} action="Finish package" onConfirm={() => complete.mutateAsync()} onClose={() => setFinish(false)}>{unused.length ? <p>Not used: {unused.map((i) => (i.left === null ? `medicines worth ${rupees(i.leftPaise)}` : `${i.label} (${i.left})`)).join(', ')}. It cannot be used after this, and is not refunded.</p> : <p>Everything in it was used.</p>}</ConfirmModal>
  if (undo) return <MoneyModal m={act} title={`Take back ${undo.label}?`} action="Take back" onSend={(reason) => act.send({ path: `uses/${undo.id}/reverse`, body: { reason } })} onClose={() => { act.reset(); setUndo(null) }}><p className="text-muted">It goes back into the package.</p></MoneyModal>
  const write = can('billing:write'), live = s.state === 'ACTIVE', open = live || s.state === 'EXPIRED', tests = s.items.filter((i) => i.kind === 'LAB_TEST' && (i.left ?? 0) > 0)
  return (
    <Modal title={s.name} onClose={onClose} size="lg">
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2"><Pill className={SALE_STATE[s.state].cls}>{SALE_STATE[s.state].label}</Pill><span className="text-muted">{s.saleNo} · <Link className="text-brand-700 hover:underline" to={`/patients/${s.patient.id}`}>{s.patient.fullName}</Link> · sold {fmtDate(s.soldAt)}{s.soldByName ? ` by ${s.soldByName}` : ''} · {s.state === 'EXPIRED' ? 'ended' : 'good until'} {fmtDay(s.expiresOn)}</span></div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{([['Price', rupees(s.pricePaise)], ['Used, at list price', rupees(s.usedPaise)], ['Extras on the stay', rupees(s.extrasPaise)], ['Bill', s.invoice ? `${s.invoice.invoiceNo}` : 'At discharge']] as const).map(([l, v]) => <div key={l} className="rounded-xl bg-surface p-3"><p className="text-xs text-muted">{l}</p>{l === 'Bill' && s.invoice ? <button className="font-bold text-brand-700 hover:underline" onClick={() => setBill(true)}>{v}</button> : <p className="font-bold">{v}</p>}</div>)}</div>
        {s.admission && <p className="text-muted">Used for admission <Link className="text-brand-700 hover:underline" to={`/ipd/${s.admission.id}`}>{s.admission.admissionNo}</Link>.</p>}
        <div><div className="mb-1 flex justify-between text-xs text-muted"><span>Used so far</span><span>{s.progressPct}%</span></div><Progress sale={s} /></div>
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{s.items.map((i) => <li key={i.id} className="flex items-center gap-3 px-4 py-2.5"><span className="mr-auto">{i.label}</span><span className={clsx((i.left === 0 || (i.left === null && i.leftPaise === 0)) && 'text-muted')}>{usedText(i)}</span>{write && live && i.kind === 'FEE' && (i.left ?? 0) > 0 && <Button variant="ghost" className="!py-1.5" onClick={() => setUsing(i)}>Mark used</Button>}</li>)}</ul>
        {live && <p className="text-xs text-muted">Tests, consultations and room days are counted by themselves when they are ordered, billed or discharged. Medicines are counted when the package is chosen at the pharmacy counter.</p>}
        {s.closeReason && <p className="text-muted">Cancelled{s.closedByName ? ` by ${s.closedByName}` : ''}: {s.closeReason}{s.refundPaise ? `. ${rupees(s.refundPaise)} refunded` : ''}.</p>}
        <div><h3 className="mb-1.5 font-semibold">What was used</h3>{!s.uses.length ? <p className="text-muted">Nothing yet.</p> : <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-2xl ring-1 ring-line">{s.uses.map((u) => <li key={u.id} className={clsx('flex flex-wrap items-center gap-x-3 px-4 py-2.5', u.reversedAt && 'text-muted')}><span className="mr-auto"><span className={clsx(u.reversedAt && 'line-through')}>{u.label}{u.quantity > 1 ? ` × ${u.quantity}` : ''}</span><span className="block text-xs text-muted">{[fmtWhen(u.usedAt), u.by, u.on?.kind === 'VISIT' ? `visit on ${fmtDay(u.on.ref)}` : u.on?.ref, u.note, u.reversedAt ? `taken back: ${u.reverseReason}` : ''].filter(Boolean).join(' · ')}</span></span><span>{rupees(u.valuePaise)}</span>{write && live && u.byHand && <Button variant="ghost" className="!py-1.5" onClick={() => setUndo(u)}>Take back</Button>}</li>)}</ul>}</div>
        <MoneyNotice m={act} />
        {write && open && <div className="flex flex-wrap gap-2">
          {live && tests.length > 0 && hasFeature('lab') && <Button variant="ghost" disabled={act.isPending || act.unsure} onClick={() => act.send({ path: 'lab-orders', body: { testIds: tests.map((t) => t.labTestId) } })}><FlaskConical size={15} /> Send {tests.length === 1 ? 'the test' : `${tests.length} tests`} to the lab</Button>}
          {live && admissionId && !s.admission && <Button variant="ghost" disabled={act.isPending || act.unsure} onClick={() => act.send({ path: 'admission', body: { admissionId } })}>Use for this admission</Button>}
          {!s.invoice && <Button variant="ghost" disabled={act.isPending || act.unsure} onClick={() => act.send({ path: 'bill' })}>Bill {rupees(s.pricePaise)} now</Button>}
          {s.invoice && <Button variant="ghost" onClick={() => setFinish(true)}>Finish</Button>}
          <Button variant="ghost" className="!text-red-600" onClick={() => setCancel(true)}>Cancel package</Button>
        </div>}
      </div>
    </Modal>
  )
}

export default function PatientPackages({ patientId, admissionId }: { patientId: string; admissionId?: string }) {
  const { can, canStart } = useAuth()
  const [selling, setSelling] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['patient-packages', patientId], queryFn: () => api<Sale[]>(`/patients/${patientId}/packages`) })
  // On an admission, only what belongs to this stay or could still be used on it.
  const rows = (q.data ?? []).filter((s) => !admissionId || s.admission?.id === admissionId || (s.state === 'ACTIVE' && !s.admission))
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3"><h2 className="mr-auto text-sm font-semibold">Packages</h2>{can('billing:write') && canStart() && <Button variant="ghost" className={clsx(admissionId && '!py-1.5')} onClick={() => setSelling(true)}><Plus size={15} /> Sell a package</Button>}</div>
      {q.isLoading ? <Loading /> : q.error ? <LoadError what="Packages" error={q.error} retry={() => void q.refetch()} /> : !rows.length ? (admissionId ? <p className="text-sm text-muted">No package on this stay.</p> : <Empty>This patient has not bought a package.</Empty>) : (
        <ul className={clsx('grid gap-3', !admissionId && 'lg:grid-cols-2')}>{rows.map((s) => (
          <li key={s.id}><button className="block w-full space-y-2 rounded-2xl p-4 text-left text-sm outline-none ring-1 ring-line transition-colors hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200" onClick={() => setOpen(s.id)}>
            <span className="flex flex-wrap items-center gap-2"><span className="mr-auto font-semibold">{s.name}</span><Pill className={SALE_STATE[s.state].cls}>{SALE_STATE[s.state].label}</Pill></span>
            <Progress sale={s} />
            <span className="block text-muted">{s.items.map((i) => `${i.label} ${usedText(i)}`).slice(0, 4).join(' · ')}{s.items.length > 4 ? ` · ${s.items.length - 4} more` : ''}</span>
            <span className="block text-xs text-muted">{rupees(s.pricePaise)} · {s.invoice ? s.invoice.invoiceNo : 'to be billed at discharge'} · until {fmtDay(s.expiresOn)}{admissionId && !s.admission ? ' · not used on this stay yet' : ''}</span>
          </button></li>
        ))}</ul>
      )}
      {selling && <SellModal patientId={patientId} admitted={!!admissionId} onClose={() => setSelling(false)} onSold={(id) => { setSelling(false); setOpen(id) }} />}
      {open && <SaleModal id={open} admissionId={admissionId} onClose={() => setOpen(null)} />}
    </div>
  )
}
