import { ConfirmModal, Empty, Fact, Kpi, Load, numCls, Pill, Problem, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ExternalLink, FileDown } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { listModules, type ModuleUse } from '../../components/AccountNotices'
import { Button } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { usePaged } from '../../lib/paged'
import { fmtDate, rupees } from '../../lib/format'

interface Amount { paise: number; gstPaise: number; totalPaise: number }
type Billing = 'MONTHLY' | 'UPFRONT'
interface Terms { pricePaise: number; monthlyPaise: number; months: number; billing: Billing; words: string }
/** The lower price this hospital was promised for its first months. */
export interface Price { state: 'WAITING' | 'RUNNING'; planCode: string; startsOn: string; endsOn: string; months: number; words: string; billing: Billing; whole: Amount; month: Amount; after: Amount }
interface Subscription {
  plan: { code: string; label: string; monthlyPaise: number; perPatientPaise: number; seats: number | null; messageQuota: number }
  status: string
  trialDaysLeft: number | null
  effectivePlan: string
  seats: { used: number; limit: number | null }
  price: Price | null
  usage: { month: string; /** The whole month is free trial. */ free: boolean; patientsAdded: number; messagesSent: number; estimate: { subtotalPaise: number; gstPaise: number; totalPaise: number } }
  onlinePayments: boolean
  /** GST on the subscription, or null when Swasthya's operator is not registered. */
  gstPercent: number | null
  invoices: { id: string; invoiceNo: string; kind: 'MONTH' | 'TERM'; periodStart: string; periodEnd: string; totalPaise: number; status: 'DUE' | 'PAID' | 'VOID'; dueDate: string }[]
  plans: { code: string; label: string; monthlyPaise: number; perPatientPaise: number; seats: number | null; messageQuota: number; features: string[]; offer: Terms | null; wouldLock: ModuleUse[] }[]
}

const STATUS: Record<string, string> = { ACTIVE: 'Active', SUSPENDED: 'Suspended', CLOSED: 'Closed' }
/** What a plan adds, in the words of the menu. */
const ADDS: Record<string, string> = { pharmacy: 'Pharmacy', lab: 'Laboratory', multi_branch: 'Several branches', ipd: 'Inpatients', emergency: 'Emergency', ot: 'Operation theatre', insurance: 'Insurance and company billing', workforce: 'Duty, roster, leave and doctor payouts' }
type Plan = Subscription['plans'][number]
const listPrice = (p: Plan) => (p.monthlyPaise ? `${rupees(p.monthlyPaise)} a month` : `${rupees(p.perPatientPaise)} for each new patient`)
const inMonths = (n: number) => (n === 1 ? 'the first month' : `the first ${n} months`)
/** The price now, and what follows when it is only for the first months. */
const price = (p: Plan) => !p.offer ? listPrice(p) : p.offer.billing === 'UPFRONT' ? `${rupees(p.offer.pricePaise)} for ${inMonths(p.offer.months)}, in one invoice, then ${listPrice(p)}` : `${rupees(p.offer.monthlyPaise)} a month for ${inMonths(p.offer.months)}, then ${listPrice(p)}`
const upfirst = (s: string) => s[0]!.toUpperCase() + s.slice(1)

/** What it pays today, until when, and what comes after. */
function PriceNow({ p, gst }: { p: Price; gst: number | null }) {
  const row = (a: Amount, per = '') => <>{rupees(a.paise)}{per}{gst ? <span className="block text-xs font-normal text-muted">{rupees(a.totalPaise)} with {gst}% GST</span> : null}</>
  return (
    <section className="rounded-2xl bg-brand-50 p-5 ring-1 ring-brand-200">
      <h2 className="font-semibold">{upfirst(p.words)}</h2>
      <p className="mt-1 text-sm text-muted">{p.state === 'WAITING' ? 'It starts when your free trial ends. ' : ''}{p.billing === 'UPFRONT' ? 'You pay it in one invoice for the whole period. Until it ends, monthly invoices are only for messages above the number included.' : `You pay it monthly. As on every plan, the month in which it starts is charged whole, so after ${p.months} monthly invoices it is paid in full until the last day.`}</p>
      <dl className="mt-4 grid gap-4 sm:grid-cols-3">
        <Fact label={p.state === 'WAITING' ? 'You will pay' : p.billing === 'UPFRONT' ? 'For the whole period' : 'You pay'}>{p.billing === 'UPFRONT' ? row(p.whole, ` for ${p.months} months`) : row(p.month, ' a month')}</Fact>
        <Fact label={p.state === 'WAITING' ? 'From and until' : 'Until'}>{p.state === 'WAITING' ? `${fmtDate(p.startsOn)} to ${fmtDate(p.endsOn)}` : fmtDate(p.endsOn)}</Fact>
        <Fact label={`Normal price after ${fmtDate(p.endsOn)}`}>{row(p.after, ' a month')}</Fact>
      </dl>
    </section>
  )
}

function Plans({ s, canChange }: { s: Subscription; canChange: boolean }) {
  const qc = useQueryClient()
  const change = (p: Plan) => api<{ given: Terms | null }>('/subscription/plan', { method: 'POST', body: JSON.stringify({ planCode: p.code }) }).then((r) => { for (const k of ['subscription', 'account-notices']) void qc.invalidateQueries({ queryKey: [k] }); window.dispatchEvent(new Event('hms:refresh-me')); toast(`You are now on the ${p.label} plan${r.given ? `, at the ${r.given.words}` : ''}`) })
  const [asking, setAsking] = useState<Plan | null>(null), running = s.price?.state === 'RUNNING' ? s.price : null
  return (
    <section>
      <h2 className="mb-3 font-semibold">Plans</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {s.plans.map((p) => {
          const current = p.code === s.plan.code
          return (
            <div key={p.code} className={clsx('flex flex-col rounded-2xl p-5 ring-1', current ? 'bg-brand-50 ring-brand-400' : 'ring-line')}>
              <p className="font-semibold">{p.label}{current && <Pill className="ml-2 bg-brand-100 text-brand-800">Your plan</Pill>}</p>
              <p className="mt-2 text-xl font-bold tracking-tight">{rupees(p.offer ? (p.offer.billing === 'UPFRONT' ? p.offer.pricePaise : p.offer.monthlyPaise) : p.monthlyPaise || p.perPatientPaise)}<span className="text-sm font-medium text-muted">{p.offer?.billing === 'UPFRONT' ? ` for ${inMonths(p.offer.months)}` : p.monthlyPaise ? ' a month' : ' for each new patient'}</span></p>
              {p.offer && <p className="text-sm text-muted">{current && running ? `Until ${fmtDate(running.endsOn)}, then` : p.offer.billing === 'UPFRONT' ? 'In one invoice, then' : `For ${inMonths(p.offer.months)}, then`} {listPrice(p)}</p>}
              <ul className="mt-3 flex-1 list-disc space-y-1 pl-4 text-sm text-muted">
                <li>{p.seats === null ? 'No limit on staff' : `Up to ${p.seats} staff`}</li>
                <li>Registration, appointments, consultations, billing, health cards</li>
                {p.features.filter((f) => ADDS[f]).map((f) => <li key={f}>{ADDS[f]}</li>)}
                {p.features.includes('messaging') && <li>Text messages to patients, {p.messageQuota.toLocaleString('en-IN')} a month included</li>}
              </ul>
              {p.wouldLock.length > 0 && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">{current && s.status !== 'TRIAL' ? 'Read only for you now' : 'Would become read only for you'}: {listModules(p.wouldLock)}</p>}
              {!current && canChange && <Button className="mt-4 w-full" variant="ghost" onClick={() => setAsking(p)}>Change to {p.label}</Button>}
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-xs text-muted">{s.gstPercent ? `Prices are before ${s.gstPercent}% GST.` : 'No GST is charged on these prices.'}{!canChange && ' Only the organization admin can change the plan.'} Text messages need an SMS service, video visits a video server, and card or UPI payment links a payment gateway account, each connected to this installation.</p>
      {asking && (
        <ConfirmModal title={`Change to ${asking.label}?`} action="Change the plan" onConfirm={() => change(asking)} onClose={() => setAsking(null)}>
          <p>You pay {running?.billing === 'UPFRONT' ? `${rupees(running.whole.paise)} for ${running.months} months` : running ? `${rupees(running.month.paise)} a month` : price(s.plans.find((p) => p.code === s.plan.code)!)} now and would pay <b className="text-ink">{price(asking)}</b>{s.gstPercent ? `, before ${s.gstPercent}% GST` : ''}. The change applies at once. The invoice for a month is worked out on the plan you are on at the end of that month.</p>
          {running && <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200"><b>Your {running.words} ends with this change.</b> If you come back to {s.plan.label} later, you pay {rupees(running.after.paise)} a month.{running.billing === 'UPFRONT' && ' What you paid ahead is not returned by itself. Speak to Swasthya support before you change.'}</p>}
          {s.price?.state === 'WAITING' && <p>Your {s.price.words} on {s.plan.label} is kept while the free trial runs. It is lost if you are on another plan on the day the trial ends.</p>}
          {asking.wouldLock.length > 0 && <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">{asking.label} does not include modules you use: <b>{listModules(asking.wouldLock)}</b>. Their records stay open and care under way can be finished, but nothing new can be started there.</p>}
        </ConfirmModal>
      )}
    </section>
  )
}

/** What the hospital pays Swasthya: the plan, this month so far, and the invoices. */
export default function Plan() {
  const { can } = useAuth()
  const q = useQuery({ queryKey: ['subscription'], queryFn: () => api<Subscription>('/subscription') })
  const invoices = usePaged<Subscription['invoices'][number]>(['subscription'], '/subscription', {}, { size: 12 })
  const pay = useMutation({ mutationFn: (id: string) => api<{ url: string }>(`/subscription/invoices/${id}/pay-link`, { method: 'POST', body: '{}' }), onSuccess: (r) => { window.open(r.url, '_blank', 'noopener') } })
  const pdf = useMutation({ mutationFn: (id: string) => openFile(`/subscription/invoices/${id}/pdf`) })
  const manages = can('subscription:manage')
  const period = (i: Subscription['invoices'][number]) => (i.kind === 'TERM' ? `${fmtDate(i.periodStart)} to ${fmtDate(i.periodEnd)}` : month(i.periodStart.slice(0, 7)))
  const month = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  return (
    <Load q={q} what="Your plan">{(s) => (
      <div className="space-y-8">
        <div className="grid gap-3 sm:grid-cols-3">
          <Kpi label="Account" value={s.status === 'TRIAL' ? `Free trial, ${s.trialDaysLeft} ${s.trialDaysLeft === 1 ? 'day' : 'days'} left` : STATUS[s.status] ?? s.status} sub={`${s.plan.label} plan${s.status === 'TRIAL' ? ' after the trial' : ''}`} />
          <Kpi label="Staff accounts" value={s.seats.used} sub={s.seats.limit === null ? 'no limit' : `of ${s.seats.limit.toLocaleString('en-IN')}`} />
          <Kpi label={`${month(s.usage.month)} so far${s.gstPercent ? ', with GST' : ''}`} value={rupees(s.usage.estimate.totalPaise)} sub={s.usage.free ? 'nothing to pay during the free trial' : `${s.usage.patientsAdded} new ${s.usage.patientsAdded === 1 ? 'patient' : 'patients'} · ${s.usage.messagesSent.toLocaleString('en-IN')}${s.plan.messageQuota ? ` of ${s.plan.messageQuota.toLocaleString('en-IN')}` : ''} messages`} />
        </div>
        {s.price && <PriceNow p={s.price} gst={s.gstPercent} />}
        <Plans s={s} canChange={manages} />
        <section>
          <h2 className="mb-3 font-semibold">Invoices from Swasthya</h2>
          <Table label="Invoices from Swasthya" minWidth={600} head={['Invoice', 'For', 'Pay by', 'Status', { label: 'Total', right: true }, { label: '', sr: 'Actions' }]} empty={invoices.total ? undefined : <Empty>{invoices.rows ? 'No invoices yet. The first one comes in the month after your trial ends.' : 'Loading…'}</Empty>}>
            {(invoices.rows ?? []).map((i) => (
              <tr key={i.id}>
                <td className="font-semibold">{i.invoiceNo}</td><td>{period(i)}</td><td className="text-muted">{fmtDate(i.dueDate)}</td>
                <td><Pill className={i.status === 'PAID' ? 'bg-brand-100 text-brand-700' : i.status === 'DUE' ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-600'}>{{ PAID: 'Paid', DUE: 'Due', VOID: 'Cancelled' }[i.status]}</Pill></td>
                <td className={`${numCls} font-semibold`}>{rupees(i.totalPaise)}</td>
                <td className="text-right"><span className="inline-flex gap-1.5">{i.status === 'DUE' && manages && s.onlinePayments && <Button size="sm" disabled={pay.isPending} onClick={() => pay.mutate(i.id)}><ExternalLink size={14} /> Pay online</Button>}<Button size="sm" variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate(i.id)}><FileDown size={14} /> PDF</Button></span></td>
              </tr>
            ))}
          </Table>
          {invoices.pager}
          <Problem error={invoices.error ?? pay.error ?? pdf.error} />
          <p className="mt-2 text-xs text-muted">{s.onlinePayments ? 'Pay online with UPI, card or net banking. An account that was locked is opened again as soon as the payment arrives.' : 'Pay by UPI or bank transfer and send the reference to Swasthya support. An account that was locked is opened again as soon as the payment is recorded.'}</p>
        </section>
      </div>
    )}</Load>
  )
}
