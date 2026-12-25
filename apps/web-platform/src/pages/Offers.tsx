import { Button, ConfirmModal, Empty, Fact, Field, fieldError, inputCls, Load, Modal, MoneyInput, Notice, numCls, PageHeader, Panel, Pill, Problem, restOf, RowMenu, Select, Table, toast, toPaise } from '@hms/ui-web'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { BillingChoice, firstMonths, PRICE_STATE, priceDates, refreshPrices, termsText, UntilChoice, type Billing, type OffersPage, type OfferView } from '../components/Price'
import { api } from '../lib/api'
import { fmtDate, many, rupees, ymd } from '../lib/format'
import { usePaged } from '../lib/paged'
import { PLAN } from '../lib/words'

const day = (iso: string) => iso.slice(0, 10)
/** What a new hospital reads next to the plan, in the same words as the sign-up page. */
const saidAtSignUp = (o: OfferView, billing: Billing, until: string | null) => `${billing === 'UPFRONT' ? `${rupees(o.pricePaise)} for ${firstMonths(o.months)}` : `${rupees(o.monthlyPaise)} a month for ${firstMonths(o.months)}`}, then ${rupees(Math.round(o.listPaise / o.months))} a month.${until ? ` For hospitals that sign up or choose this plan by ${fmtDate(until)}.` : ''}`

/** Switching on is one press, with the two things that have to be decided in view. */
function SwitchOn({ o, onClose }: { o: OfferView; onClose: () => void }) {
  const qc = useQueryClient(), [billing, setBilling] = useState(o.billing), [until, setUntil] = useState(o.openUntil && day(o.openUntil)), [reason, setReason] = useState(`${o.name} switched on`)
  const from = day(o.openFrom), ready = reason.trim().length >= 3 && until !== ''
  const save = useMutation({ mutationFn: () => api(`/platform/offers/${o.id}/on`, { method: 'POST', body: JSON.stringify({ billing, openFrom: from, openUntil: until, reason }) }), onSuccess: () => { toast(`${o.name} is on`); refreshPrices(qc); onClose() } })
  return (
    <Modal title={`Switch on “${o.name}”`} onClose={onClose} size="lg">
      <form className="space-y-5 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <p>Check these two before new hospitals see the offer. Each hospital keeps the terms of the day it joined, so a later change does not reach it.</p>
        <BillingChoice value={billing} onChange={setBilling} price={o.pricePaise} months={o.months} />
        <UntilChoice value={until} onChange={setUntil} min={from > ymd() ? from : ymd()} error={fieldError(save.error, 'openUntil') ?? undefined} />
        {until !== '' && <div className="rounded-xl bg-surface p-4 ring-1 ring-line"><p className="text-xs text-muted">The sign-up page then says, next to {PLAN[o.planCode]}{from > ymd() ? `, from ${fmtDate(from)}` : ''}:</p><p className="mt-1 font-medium">{saidAtSignUp(o, billing, until)}</p></div>}
        <Field label="Reason (kept in the audit)" required><input className={inputCls} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Problem error={restOf(save.error, 'openUntil')} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Switching on…' : 'Switch it on'}</Button></div>
      </form>
    </Modal>
  )
}

function OfferForm({ o, onClose }: { o: OfferView | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: o?.name ?? '', planCode: o?.planCode ?? 'UNLIMITED', months: String(o?.months ?? 12), by: (o?.percentOff ? 'percent' : 'price') as 'price' | 'percent', price: o && !o.percentOff ? String(o.pricePaise / 100) : '', percent: String(o?.percentOff ?? ''), billing: (o?.billing ?? 'MONTHLY') as Billing, from: o ? day(o.openFrom) : ymd(), until: o?.openUntil ? day(o.openUntil) : null as string | null, reason: '' })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p })), months = Number(f.months)
  const save = useMutation({
    mutationFn: () => api(o ? `/platform/offers/${o.id}` : '/platform/offers', { method: o ? 'PUT' : 'POST', body: JSON.stringify({ name: f.name, planCode: f.planCode, months, billing: f.billing, pricePaise: f.by === 'price' ? toPaise(f.price) : null, percentOff: f.by === 'percent' ? Number(f.percent) : null, openFrom: f.from, openUntil: f.until, reason: f.reason }) }),
    onSuccess: () => { toast(o ? 'Offer changed' : 'Offer added. It is off until you switch it on.'); refreshPrices(qc); onClose() },
  })
  const ready = f.name.trim().length >= 3 && months >= 1 && months <= 36 && (f.by === 'price' ? Number(f.price) > 0 : Number(f.percent) >= 1 && Number(f.percent) <= 99) && !!f.from && f.until !== '' && f.reason.trim().length >= 3
  const e = (k: string) => fieldError(save.error, k)
  return (
    <Modal title={o ? `Change “${o.name}”` : 'Add an offer'} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(x: FormEvent) => { x.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        {o && <p>Hospitals that already have this price keep it as it was. The change is for those that join from now on.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required error={e('name')} hint="For ourselves. Hospitals do not see it"><input className={inputCls} required maxLength={60} value={f.name} onChange={(x) => set({ name: x.target.value })} autoFocus /></Field>
          <Field label="Plan"><Select value={f.planCode} onChange={(planCode) => set({ planCode })} ariaLabel="Plan" options={['STARTER', 'UNLIMITED'].map((p) => ({ value: p, label: PLAN[p]! }))} /></Field>
          <Field label="For how many months" required error={e('months')} hint="From the day the paid plan starts"><input className={inputCls} inputMode="numeric" maxLength={2} value={f.months} onChange={(x) => set({ months: x.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Price" group error={e('pricePaise') ?? e('percentOff')} hint={f.by === 'price' ? 'In rupees for all those months together, before GST' : 'Per cent off the price of the plan'}><div className="flex gap-2"><div className="w-36 shrink-0"><Select value={f.by} onChange={(by) => set({ by })} ariaLabel="Kind of price" options={[{ value: 'price', label: 'An amount' }, { value: 'percent', label: 'Per cent off' }]} /></div>{f.by === 'price' ? <MoneyInput label="Price in rupees for the whole period" value={f.price} onChange={(price) => set({ price })} /> : <input className={inputCls} aria-label="Per cent off" inputMode="numeric" maxLength={2} value={f.percent} onChange={(x) => set({ percent: x.target.value.replace(/\D/g, '') })} />}</div></Field>
        </div>
        <BillingChoice value={f.billing} onChange={(billing) => set({ billing })} price={f.by === 'price' && Number(f.price) > 0 ? toPaise(f.price) : null} months={months} />
        <Field label="Open to new hospitals from" required error={e('openFrom')}><input type="date" required className={`${inputCls} !w-48`} value={f.from} onChange={(x) => set({ from: x.target.value })} /></Field>
        <UntilChoice value={f.until} onChange={(until) => set({ until })} min={f.from} error={e('openUntil') ?? undefined} />
        <Field label="Reason (kept in the audit)" required error={e('reason')}><input className={inputCls} required minLength={3} maxLength={200} value={f.reason} onChange={(x) => set({ reason: x.target.value })} /></Field>
        <Problem error={restOf(save.error, 'name', 'months', 'pricePaise', 'percentOff', 'openFrom', 'openUntil', 'reason')} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : o ? 'Save the change' : 'Add the offer'}</Button></div>
      </form>
    </Modal>
  )
}

function Offer({ o, onAct }: { o: OfferView; onAct: (what: 'on' | 'off' | 'edit', o: OfferView) => void }) {
  const open = !o.confirmedAt ? <Pill className="mt-1 bg-amber-100 text-amber-800">Not confirmed</Pill> : null
  const state = o.openToday ? { label: 'On', cls: 'bg-brand-100 text-brand-800' } : o.active ? { label: day(o.openFrom) > ymd() ? 'On, not open yet' : 'On, but its last day has passed', cls: 'bg-amber-100 text-amber-800' } : { label: 'Off', cls: 'bg-surface text-muted ring-1 ring-line' }
  return (
    <Panel title={<span className="flex flex-wrap items-center gap-2">{o.name} <Pill className={state.cls}>{state.label}</Pill></span>} action={<span className="flex items-center gap-1.5">{o.active ? <Button size="sm" variant="ghost" onClick={() => onAct('off', o)}>Switch it off</Button> : <Button size="sm" onClick={() => onAct('on', o)}>Switch it on</Button>}<RowMenu label={`Actions for ${o.name}`} items={[{ label: 'Change the offer', onSelect: () => onAct('edit', o) }]} /></span>}>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label={`${PLAN[o.planCode]} plan, ${firstMonths(o.months)}`}>{rupees(o.pricePaise)}<span className="block text-xs font-normal text-muted">instead of {rupees(o.listPaise)}, before GST{o.percentOff ? ` (${o.percentOff}% off)` : ''}</span></Fact>
        <Fact label="Billed">{o.billing === 'UPFRONT' ? 'In one payment' : `Monthly, ${rupees(o.monthlyPaise)}`}<span className="block">{open}</span></Fact>
        <Fact label="Open to new hospitals">{o.openUntil ? `${fmtDate(o.openFrom)} to ${fmtDate(o.openUntil)}` : 'No last day'}<span className="block">{open}</span></Fact>
        <Fact label="Hospitals that have it">{o.hospitals.running} running, {o.hospitals.waiting} on trial{o.hospitals.over > 0 && <span className="block text-xs font-normal text-muted">{o.hospitals.over} ended</span>}</Fact>
      </dl>
      {o.updatedBy && <p className="mt-3 text-xs text-muted">Last changed by {o.updatedBy} on {fmtDate(o.updatedAt)}</p>}
    </Panel>
  )
}

/** The lower prices we give new hospitals for their first months, and who has one. */
export default function Offers() {
  const qc = useQueryClient(), q = usePaged<OffersPage['hospitals'][number], { offers: OfferView[]; decide: OffersPage['hospitals'] }>(['offers'], '/platform/offers')
  const [act, setAct] = useState<{ what: 'on' | 'off' | 'edit' | 'new'; o: OfferView | null } | null>(null)
  return (
    <div>
      <PageHeader title="Offers" sub="A lower price on a plan for the first months of a new hospital. It starts when the free trial ends."><Button variant="ghost" onClick={() => setAct({ what: 'new', o: null })}><Plus size={16} /> Add an offer</Button></PageHeader>
      <Load q={q} what="The offers">{(d) => { const decide = d.decide; return (
        <div className="space-y-6">
          {decide.length > 0 && <Notice title={`${many(decide.length, 'hospital')} waiting for a decision`}><ul className="list-disc space-y-0.5 pl-4">{decide.map((p) => <li key={p.id}><Link className="font-semibold underline" to={`/hospitals/${p.tenant.id}`}>{p.tenant.name}</Link>: {p.decide === 'NO_INVOICE' ? 'its invoice for the period paid ahead was cancelled' : p.termInvoice?.status === 'PAID' ? `paid ahead until ${fmtDate(p.endsOn)}, ended on ${fmtDate(p.endedOn)}` : 'ended while its invoice was still to be paid'}</li>)}</ul></Notice>}
          {d.offers.length === 0 ? <Empty>No offer has been added. New hospitals pay the normal price of their plan.</Empty> : d.offers.map((o) => <Offer key={o.id} o={o} onAct={(what, x) => setAct({ what, o: x })} />)}
          <section><h2 className="mb-3 font-semibold">Hospitals with a lower price</h2>
            {d.total === 0 ? <Empty>No hospital has a lower price yet. New hospitals get one by themselves while an offer is on, and you can give one from the page of a hospital.</Empty> : (
              <Table label="Hospitals with a lower price" minWidth={760} head={['Hospital', 'Price', 'From and until', { label: 'Normal price after it', right: true }, 'Now']}>
                {d.rows.map((p) => (
                  <tr key={p.id}><td><Link className="font-semibold text-brand-700 hover:underline" to={`/hospitals/${p.tenant.id}`}>{p.tenant.name}</Link><span className="block text-xs text-muted">{PLAN[p.planCode]}, {p.offer}</span></td>
                    <td>{termsText(p)}</td><td>{priceDates(p)}{p.endedReason && <span className="block text-xs text-muted">{p.endedReason}</span>}</td><td className={numCls}>{rupees(Math.round(p.listPaise / p.months))} a month</td>
                    <td><Pill className={PRICE_STATE[p.state].cls}>{PRICE_STATE[p.state].label}</Pill></td></tr>))}
              </Table>)}
            {q.pager}
          </section>
        </div>
      ) }}</Load>
      {act?.what === 'on' && act.o && <SwitchOn o={act.o} onClose={() => setAct(null)} />}
      {(act?.what === 'edit' || act?.what === 'new') && <OfferForm o={act.o} onClose={() => setAct(null)} />}
      {act?.what === 'off' && act.o && <ConfirmModal title={`Switch off “${act.o.name}”?`} action="Switch it off" reason="Reason (kept in the audit)" onClose={() => setAct(null)} onConfirm={(reason) => api(`/platform/offers/${act.o!.id}/off`, { method: 'POST', body: JSON.stringify({ reason }) }).then(() => { toast(`${act.o!.name} is off`); refreshPrices(qc) })}><p>New hospitals pay the normal price from now on, and the sign-up page stops showing the offer. The {act.o.hospitals.running + act.o.hospitals.waiting} that have it keep their price until its last day.</p></ConfirmModal>}
    </div>
  )
}
