import { Button, ConfirmModal, Field, inputCls, Load, Modal, Notice, Pill, Problem, Select, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { PLAN } from '../lib/words'

export type Billing = 'MONTHLY' | 'UPFRONT'
export interface Terms { planCode: string; pricePaise: number; listPaise: number; monthlyPaise: number; months: number; billing: Billing; words: string }
/** The lower price one hospital was promised. */
export interface PriceView extends Terms {
  id: string; state: 'WAITING' | 'RUNNING' | 'OVER' | 'STOPPED'; startsOn: string; endsOn: string; endedOn: string | null; endedReason: string | null; source: string; reason: string; grantedAt: string; offer: string; givenBy: string | null
  decide: 'STOPPED' | 'NO_INVOICE' | null; termInvoice: { invoiceNo: string; status: 'DUE' | 'PAID' } | null; unusedPaise: number; reviewNote: string | null; reviewedAt: string | null; canResume: boolean
}
export interface OfferView extends Terms { id: string; name: string; percentOff: number | null; openFrom: string; openUntil: string | null; active: boolean; openToday: boolean; confirmedAt: string | null; updatedBy: string | null; updatedAt: string; hospitals: { waiting: number; running: number; over: number } }
export interface OffersPage { offers: OfferView[]; hospitals: (PriceView & { tenant: { id: string; name: string; status: string } })[] }

export const PRICE_STATE = { WAITING: { label: 'On trial', cls: 'bg-sky-100 text-sky-800' }, RUNNING: { label: 'Running', cls: 'bg-brand-100 text-brand-800' }, OVER: { label: 'Over', cls: 'bg-surface text-muted ring-1 ring-line' }, STOPPED: { label: 'Ended early', cls: 'bg-surface text-muted ring-1 ring-line' } } as const
export const firstMonths = (n: number) => (n === 1 ? 'the first month' : `the first ${n} months`)
const forMonths = (n: number) => (n === 1 ? 'one month' : `${n} months`)
/** "₹10,000 a month for 12 months" or "₹1,20,000 for 12 months, in one invoice". */
export const termsText = (t: Terms) => (t.billing === 'UPFRONT' ? `${rupees(t.pricePaise)} for ${forMonths(t.months)}, in one invoice` : `${rupees(t.monthlyPaise)} a month for ${forMonths(t.months)}`)
export const priceDates = (p: PriceView) => p.state === 'WAITING' ? `${fmtDate(p.startsOn)} to ${fmtDate(p.endsOn)}, if the trial ends as planned` : p.state === 'STOPPED' ? `ended ${fmtDate(p.endedOn)}` : `${fmtDate(p.startsOn)} to ${fmtDate(p.endsOn)}`
export const refreshPrices = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['offers', 'hospital', 'hospitals', 'overview', 'p-invoices', 'feature-catalog', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) }

const Choice = ({ on, onPick, title, note }: { on: boolean; onPick: () => void; title: string; note: string }) => <button type="button" aria-pressed={on} onClick={onPick} className={clsx('min-h-11 rounded-xl px-4 py-3 text-left outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-brand-50 ring-2 ring-brand-600' : 'ring-line hover:bg-surface')}><span className="block text-sm font-semibold">{title}</span><span className="block text-xs font-normal text-muted">{note}</span></button>
export function BillingChoice({ value, onChange, price, months, when = 'when the trial ends' }: { value: Billing; onChange: (b: Billing) => void; /** Paise for the whole period, when it is known. */ price: number | null; months: number; when?: string }) {
  return (
    <Field label="How it is billed" group><div className="grid gap-2 sm:grid-cols-2">
      <Choice on={value === 'MONTHLY'} onPick={() => onChange('MONTHLY')} title="Monthly" note={price && months ? `An invoice of ${rupees(Math.round(price / months))} each month` : 'An invoice each month'} />
      <Choice on={value === 'UPFRONT'} onPick={() => onChange('UPFRONT')} title="In one payment" note={`${price ? `One invoice of ${rupees(price)}` : 'One invoice'} ${when}`} />
    </div></Field>
  )
}
export function UntilChoice({ value, onChange, min, error }: { value: string | null; onChange: (v: string | null) => void; min: string; error?: string }) {
  return (
    <Field label="Until when new hospitals get it" group error={error}><div className="grid gap-2 sm:grid-cols-2">
      <Choice on={value === null} onPick={() => onChange(null)} title="No last day" note="Until we switch it off" />
      <Choice on={value !== null} onPick={() => onChange(value ?? '')} title="Up to a date" note={value ? `The last day is ${fmtDate(value)}` : 'Choose the last day'} />
    </div>{value !== null && <input type="date" aria-label="Last day" required min={min} className={`${inputCls} mt-2 !w-48`} value={value} onChange={(e) => onChange(e.target.value)} />}</Field>
  )
}

/** An operator promises a price to one hospital, on the plan it is on. */
function GivePrice({ id, name, planCode, onTrial, onClose }: { id: string; name: string; planCode: string; onTrial: boolean; onClose: () => void }) {
  const qc = useQueryClient(), q = useQuery({ queryKey: ['offers'], queryFn: () => api<OffersPage>('/platform/offers') })
  const mine = (q.data?.offers ?? []).filter((o) => o.planCode === planCode)
  const [pick, setPick] = useState(''), [way, setWay] = useState<Billing | null>(null), [reason, setReason] = useState('')
  const offer = mine.find((o) => o.id === pick) ?? mine[0], billing = way ?? offer?.billing ?? 'MONTHLY'
  const save = useMutation({ mutationFn: () => api(`/platform/tenants/${id}/plan-price`, { method: 'POST', body: JSON.stringify({ offerId: offer!.id, billing, reason }) }), onSuccess: () => { toast('The lower price is recorded'); refreshPrices(qc); onClose() } })
  return (
    <Modal title="Give a lower price" onClose={onClose} dirty={!!reason || !!way}>
      <Load q={q} what="The offers">{() => !offer ? <p className="text-sm">There is no offer on the {PLAN[planCode]} plan. Add one on the Offers page first, or change the plan of this hospital.</p> : (
        <form className="space-y-4 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (reason.trim().length >= 3 && !save.isPending) save.mutate() }}>
          <Field label="Offer"><Select value={offer.id} onChange={(v) => { setPick(v); setWay(null) }} ariaLabel="Offer" options={mine.map((o) => ({ value: o.id, label: `${o.name}, ${rupees(o.pricePaise)} for ${forMonths(o.months)}` }))} /></Field>
          <BillingChoice value={billing} onChange={setWay} price={offer.pricePaise} months={offer.months} when={onTrial ? undefined : 'today'} />
          <p>{onTrial ? `It starts when the free trial of ${name} ends.` : `It starts today, and this whole month is charged at the lower price.`} The normal price is {rupees(Math.round(offer.listPaise / offer.months))} a month. What you record here stays as it is, whatever happens to the offer later.</p>
          <Field label="Reason (the hospital sees it in its audit trail)" required><input className={inputCls} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Agreed with their director" /></Field>
          <Problem error={save.error} />
          <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={reason.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : 'Give this price'}</Button></div>
        </form>
      )}</Load>
    </Modal>
  )
}

/** The lower price of a hospital: what it is, until when, and what an operator can do about it. */
export function HospitalPrice({ d }: { d: { id: string; name: string; planCode: string; status: string; trialEndsAt: string | null; planPrices: PriceView[] } }) {
  const qc = useQueryClient(), [act, setAct] = useState<{ what: 'give' } | { what: 'stop' | 'resume' | 'settle' | 'invoice'; p: PriceView } | null>(null)
  const live = d.planPrices.find((p) => p.state === 'WAITING' || p.state === 'RUNNING'), past = d.planPrices.filter((p) => p !== live), closed = d.status === 'CLOSED'
  const send = (p: PriceView, what: string, body: object, done: string) => api(`/platform/plan-prices/${p.id}/${what}`, { method: 'POST', body: JSON.stringify(body) }).then(() => { toast(done); refreshPrices(qc) })
  const SEEN = 'Reason (the hospital sees it in its audit trail)', p = act && 'p' in act ? act.p : null
  return (
    <div className="space-y-3 py-3.5 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-60 flex-1"><p className="font-medium">{live ? <>Lower price: {termsText(live)} <Pill className={`ml-1 ${PRICE_STATE[live.state].cls}`}>{live.state === 'WAITING' ? 'Starts after the trial' : 'Running'}</Pill></> : 'Lower price: none'}</p>
          <p className="text-xs text-muted">{live ? <>{live.offer}, {priceDates(live)}, then {rupees(Math.round(live.listPaise / live.months))} a month. {live.givenBy && (live.source === 'OPERATOR' || live.source === 'ONBOARD') ? `Given by ${live.givenBy} on` : 'Theirs since'} {fmtDate(live.grantedAt)}: {live.reason}{live.termInvoice && `. Invoice ${live.termInvoice.invoiceNo}, ${live.termInvoice.status === 'PAID' ? 'paid' : 'to be paid'}`}</> : `They pay the normal price of the ${PLAN[d.planCode]} plan.`}</p></div>
        {!closed && (live ? <Button variant="ghost" onClick={() => setAct({ what: 'stop', p: live })}>End the lower price</Button> : d.planCode !== 'PAY_PER_PATIENT' && <Button variant="ghost" onClick={() => setAct({ what: 'give' })}>Give a lower price</Button>)}
      </div>
      {live?.decide === 'NO_INVOICE' && <Notice title="The invoice for the period paid ahead was cancelled">Nothing is charged for {fmtDate(live.startsOn)} to {fmtDate(live.endsOn)} until a new one is made. <button type="button" className="font-semibold underline" onClick={() => setAct({ what: 'invoice', p: live })}>Make a new invoice</button></Notice>}
      {past.map((x) => (
        <div key={x.id}>
          <p className="text-xs text-muted"><b className="font-medium text-ink">{PRICE_STATE[x.state].label}:</b> {termsText(x)}, {x.state === 'STOPPED' ? <>ended {fmtDate(x.endedOn)}: {x.endedReason}</> : priceDates(x)}{x.reviewNote && <>. Decided on {fmtDate(x.reviewedAt)}: “{x.reviewNote}”</>}{x.canResume && !closed && !live && x.planCode === d.planCode && <> <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => setAct({ what: 'resume', p: x })}>Let it go on</button></>}</p>
          {x.decide === 'STOPPED' && <div className="mt-2"><Notice title={x.termInvoice?.status === 'PAID' ? `Paid ahead until ${fmtDate(x.endsOn)}, but it ended on ${fmtDate(x.endedOn)}` : 'It ended while its invoice was still to be paid'}>
            {x.termInvoice?.status === 'PAID' ? `Nothing was returned. For the days not used, ${rupees(x.unusedPaise)} of ${rupees(x.pricePaise)} would be the part, before GST.` : `Invoice ${x.termInvoice?.invoiceNo ?? ''} is still open. Take the payment or cancel the invoice.`} <button type="button" className="font-semibold underline" onClick={() => setAct({ what: 'settle', p: x })}>Record what was decided</button></Notice></div>}
        </div>
      ))}
      {act?.what === 'give' && <GivePrice id={d.id} name={d.name} planCode={d.planCode} onTrial={!!d.trialEndsAt && new Date(d.trialEndsAt) > new Date()} onClose={() => setAct(null)} />}
      {act?.what === 'stop' && p && <ConfirmModal title="End the lower price?" action="End it" danger reason={SEEN} onClose={() => setAct(null)} onConfirm={(reason) => send(p, 'stop', { reason }, 'The lower price has ended')}><p>{d.name} pays the normal price, {rupees(Math.round(p.listPaise / p.months))} a month, from this month on.</p>{p.billing === 'UPFRONT' && p.state === 'RUNNING' && <p>What they paid ahead is not returned by itself. You are asked to record what was decided.</p>}</ConfirmModal>}
      {act?.what === 'resume' && p && <ConfirmModal title="Let the lower price go on?" action="Let it go on" reason={SEEN} onClose={() => setAct(null)} onConfirm={(reason) => send(p, 'resume', { reason }, 'The lower price applies again')}><p>For a change made by mistake. It still ends on {fmtDate(p.endsOn)}. Invoices already made stay as they are.</p></ConfirmModal>}
      {act?.what === 'invoice' && p && <ConfirmModal title="Make a new invoice?" action="Make the invoice" reason="Reason (kept in the audit)" onClose={() => setAct(null)} onConfirm={(reason) => send(p, 'invoice', { reason }, 'The invoice is made')}><p>{rupees(p.pricePaise)} before GST, for {fmtDate(p.startsOn)} to {fmtDate(p.endsOn)}, with the name and address on record now.</p></ConfirmModal>}
      {act?.what === 'settle' && p && <ConfirmModal title="What was decided?" action="Record it" reason={{ label: 'What was decided, and the reference of any payment', max: 300, long: true }} onClose={() => setAct(null)} onConfirm={(note) => send(p, 'settle', { note }, 'Recorded')}><p>This keeps a note and moves no money. If the invoice carried GST and money goes back, give the hospital a credit note from your own accounts. The lower price cannot go on after this.</p></ConfirmModal>}
    </div>
  )
}
