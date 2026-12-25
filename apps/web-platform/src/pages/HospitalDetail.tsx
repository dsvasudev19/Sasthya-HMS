import { auditWords, AUDIT_GROUPS, Button, ConfirmModal, CopyBox, Empty, Fact, Field, fieldError, inputCls, Kpi, Load, LoadError, Loading, Modal, Notice, numCls, PageHeader, Panel, Pill, Problem, restOf, RowMenu, SearchBox, Select, Table, Tabs, toast, Toolbar, useLeaveWarning } from '@hms/ui-web'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import OrgAnalytics from '../components/OrgAnalytics'
import { AddressFields, addressProblems, BLANK_ORG, orgBody, orgProblems, RegistrationFields, type Org } from '../components/OrgFields'
import { HospitalPrice, type PriceView } from '../components/Price'
import { ApiError, api } from '../lib/api'
import { daysTo, fmtDate, fmtWhen, many, rupees, ymd } from '../lib/format'
import { useDebounced, usePaged } from '../lib/paged'
import { AGREEMENT, ENTITY, KIND, PLAN, roleWord, STATUS, whySuspended, type Status } from '../lib/words'
import { OperatorTrail } from './Audit'
import { InvoiceTable, type Inv } from './Invoices'
import { offerText, planPrice, type Catalog } from './Onboard'

interface Detail { id: string; name: string; kind: string; status: Status; planCode: string; trialEndsAt: string | null; createdAt: string; staff: number; patients: number; suspendedReason: string | null; billingGraceUntil: string | null; billingGraceReason: string | null; handoverUntil: string | null; inCare: { admitted: number; emergency: number }; overdue: { count: number; paise: number; since: string; locksOn: string } | null; usage: { patientsAdded: number; messagesSent: number }; platformInvoices: Inv[]; planPrices: PriceView[] }
interface Feat { key: string; label: string; description: string; group: string; plan: boolean; override: boolean | null; effective: boolean; reason: string | null; setBy: string | null; setAt: string | null }
interface Feats { features: Feat[]; limits: { maxSeats: number | null; maxBranches: number | null; notes: string | null; planSeats: number | null } }
interface User { identityId: string; name: string | null; phone: string | null; email: string | null; paused: boolean; roles: string[]; activeSessions: number; lastSignIn: string | null; mustChangePassword: boolean }

const TABS = [['account', 'Account'], ['details', 'Details and agreements'], ['modules', 'Modules and limits'], ['people', 'People'], ['invoices', 'Invoices'], ['usage', 'Usage'], ['support', 'Support and history']] as const
type Tab = (typeof TABS)[number][0]
const REASON = 'Reason (the hospital sees it in its audit trail)'

type Step = 'plan' | 'trial' | 'on' | 'grace' | 'suspend' | 'close' | 'handover'
/** One change to an account at a time. Each says what it does to the staff and patients of the hospital before it is done. */
function AccountStep({ d, step, onClose }: { d: Detail; step: Step; onClose: () => void }) {
  const qc = useQueryClient()
  const cat = useQuery({ queryKey: ['feature-catalog'], queryFn: () => api<Catalog>('/platform/features'), enabled: step === 'plan' })
  const [reason, setReason] = useState(''), [plan, setPlan] = useState(d.planCode), [days, setDays] = useState('14'), [moved, setMoved] = useState(false)
  const [date, setDate] = useState(ymd({ grace: 7, on: 7, close: 90, handover: 30, plan: 0, trial: 0, suspend: 0 }[step]))
  const here = d.inCare.admitted + d.inCare.emergency, owes = d.overdue && step === 'on', off = d.status === 'SUSPENDED' || d.status === 'CLOSED'
  const body = { plan: { planCode: plan, reason }, trial: { extendTrialDays: Number(days), reason }, on: { status: 'ACTIVE', ...(owes ? { graceUntil: date, graceReason: reason } : { reason }) }, grace: { graceUntil: date, graceReason: reason }, suspend: { status: 'SUSPENDED', suspendedReason: reason }, close: { status: 'CLOSED', reason, handoverUntil: date, ...(here > 0 ? { closeWithPatients: moved } : {}) }, handover: { handoverUntil: date, reason } }[step]
  const save = useMutation({ mutationFn: () => api(`/platform/tenants/${d.id}`, { method: 'PATCH', body: JSON.stringify(body) }), onSuccess: () => { toast({ plan: `${d.name} is on ${PLAN[plan]}`, trial: `Trial longer by ${many(Number(days), 'day')}`, on: `${d.name} can work normally again`, grace: `More time given until ${fmtDate(date)}`, suspend: `${d.name} is read-only`, close: `${d.name} is closed`, handover: `Records can be downloaded until ${fmtDate(date)}` }[step]); for (const k of ['hospital', 'hospitals', 'overview', 'audit', 'tenant-features']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  const say = { plan: ['Change the plan', 'Change the plan'], trial: ['Make the trial longer', 'Make it longer'], on: ['Open the account again', 'Open the account'], grace: ['Give more time to pay', 'Give more time'], suspend: ['Make the account read-only', 'Make it read-only'], close: ['Close the account', 'Close the account'], handover: ['Change the date for the records', 'Save the date'] }[step]
  const ready = reason.trim().length >= 3 && (step !== 'plan' || plan !== d.planCode) && (step !== 'trial' || (Number(days) >= 1 && Number(days) <= 365)) && (step !== 'close' || here === 0 || moved)
  const was = cat.data?.plans.find((p) => p.code === d.planCode), will = cat.data?.plans.find((p) => p.code === plan), label = (k: string) => cat.data?.catalog.find((c) => c.key === k)?.label ?? k
  const running = d.planPrices.find((p) => p.state === 'RUNNING'), ahead = running?.billing === 'UPFRONT' && ' What was paid ahead is not returned by itself. You are asked to record what was decided.'
  const lost = (was?.features ?? []).filter((k) => !will?.features.includes(k)), won = (will?.features ?? []).filter((k) => !was?.features.includes(k))
  return (
    <Modal title={say[0]!} onClose={onClose} dirty={!!reason}>
      <form className="space-y-4 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        {step === 'plan' && <Load q={cat} what="The plans">{(c) => <>
          <Field label="New plan"><Select value={plan} onChange={setPlan} ariaLabel="New plan" options={c.plans.map((p) => ({ value: p.code as string, label: `${p.label}, ${planPrice(p)}` }))} /></Field>
          {plan !== d.planCode && will && <div className="space-y-2 rounded-xl bg-surface p-4 ring-1 ring-line">
            {won.length > 0 && <p><b>They get:</b> {won.map(label).join(', ')}.</p>}
            {lost.length > 0 && <p><b>They can start nothing new in:</b> {lost.map(label).join(', ')}. What is on record there stays readable, and patients already in care can be finished.</p>}
            <p>{will.seats === null ? 'No limit on staff accounts.' : `Up to ${many(will.seats, 'staff account')}. They have ${d.staff} now${d.staff > will.seats ? ', so nobody can be added until some are removed' : ''}.`} Modules you switched on or off for them stay as they are.</p>
            <p>This month is charged on the new plan. An earlier month that has no invoice yet is charged on the plan they had then.</p>
            {running && <p><b>Their {running.words} ends with this change</b>, and coming back does not start it again.{ahead}</p>}
            {!running && will.offer && !d.planPrices.length && !d.platformInvoices.length && <p><b>The open offer applies to them as a new hospital:</b> {offerText(will)}, then {planPrice(will)}.</p>}</div>}</>}</Load>}
        {step === 'trial' && <><p>{d.trialEndsAt && daysTo(d.trialEndsAt) >= 0 ? `The trial ends on ${fmtDate(d.trialEndsAt)}.` : 'The account goes back to a trial, from today.'} Every module stays open until it ends.</p><Field label="More days" required><input className={`${inputCls} !w-28`} inputMode="numeric" maxLength={3} value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></Field></>}
        {step === 'on' && <p>{owes ? <>They still owe <b>{rupees(d.overdue!.paise)}</b>, overdue since {fmtDate(d.overdue!.since)}. The account opens now and stays open up to and including the date below. If it is still unpaid then, it becomes read-only again.</> : 'Staff can sign in and start new work again at once.'}</p>}
        {step === 'grace' && <p>The invoice stays due. The account works normally up to and including this date, then becomes read-only if it is still unpaid.</p>}
        {(owes || step === 'grace') && <Field label="Pay by" required><input type="date" required className={`${inputCls} !w-48`} min={ymd()} max={ymd(30)} value={date} onChange={(e) => setDate(e.target.value)} /></Field>}
        {step === 'suspend' && <p>New registrations, appointments and planned admissions stop at once. Staff can still read everything, take emergencies and finish care that is under way{here > 0 && `, now for ${many(here, 'patient')}`}.</p>}
        {(step === 'close' || step === 'handover') && <><p>{step === 'close' && 'Staff can no longer sign in, and nothing more can be recorded, not even for a patient in a bed. '}Only their organization admin can sign in, to read and download the records, up to and including this date.{step === 'close' && running && ` Their ${running.words} ends.`}{step === 'close' && ahead}</p>
          <Field label="Records available until" required><input type="date" required className={`${inputCls} !w-48`} min={ymd()} max={ymd(365)} value={date} onChange={(e) => setDate(e.target.value)} /></Field></>}
        {step === 'close' && here > 0 && <Notice tone="red" title={`${d.inCare.admitted} admitted and ${d.inCare.emergency} in emergency right now`}><label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={moved} onChange={(e) => setMoved(e.target.checked)} /><span>The hospital has confirmed that their care is now recorded elsewhere. If it has not, make the account read-only instead.</span></label></Notice>}
        <Field label={REASON} required><input className={inputCls} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={{ plan: 'Asked for by their director', trial: 'Staff training is still running', on: 'Payment promised by their accounts team', grace: 'Payment promised by their accounts team', suspend: 'Asked for by the hospital', close: 'Moved to other software', handover: 'Still downloading their records' }[step]} /></Field>
        <Problem error={save.error} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" variant={step === 'close' || step === 'suspend' ? 'danger' : 'primary'} disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : off && step === 'grace' ? 'Open until this date' : say[1]}</Button></div>
      </form>
    </Modal>
  )
}

function AccountTab({ d, go }: { d: Detail; go: (t: Tab) => void }) {
  const [step, setStep] = useState<Step | null>(null), off = d.status === 'SUSPENDED' || d.status === 'CLOSED', why = whySuspended(d.suspendedReason)
  const left = d.trialEndsAt ? daysTo(d.trialEndsAt) : null
  return (
    <div className="space-y-5">
      {d.overdue && <Notice tone={d.status === 'SUSPENDED' ? 'red' : 'amber'} title={`${rupees(d.overdue.paise)} overdue since ${fmtDate(d.overdue.since)}`}>{d.status === 'SUSPENDED' ? 'New work is locked until it is paid, or until you give more time.' : d.status === 'ACTIVE' ? <>New work locks on {fmtDate(d.overdue.locksOn)}.{d.billingGraceUntil && ` More time was given: “${d.billingGraceReason}”`}</> : 'It is still to be paid.'}</Notice>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Patients" value={d.patients.toLocaleString('en-IN')} sub={`${d.usage.patientsAdded.toLocaleString('en-IN')} added this month`} onClick={() => go('usage')} />
        <Kpi label="Staff accounts" value={d.staff} onClick={() => go('people')} />
        <Kpi label="In their care now" value={d.inCare.admitted + d.inCare.emergency} sub={`${d.inCare.admitted} admitted, ${d.inCare.emergency} in emergency`} />
        <Kpi label="Messages this month" value={d.usage.messagesSent.toLocaleString('en-IN')} sub="SMS and WhatsApp" />
      </div>
      <Panel title="The account">
        <div className="divide-y divide-line text-sm">
          <Line title={<>Now: {STATUS[d.status].label.toLowerCase()}</>} note={d.status === 'TRIAL' ? `Every module is open. ${left !== null && left >= 0 ? `The trial ends on ${fmtDate(d.trialEndsAt)}, ${left === 0 ? 'today' : `in ${many(left, 'day')}`}` : 'The trial is over'}, then they are billed on ${PLAN[d.planCode]}.` : d.status === 'SUSPENDED' ? `Staff can read, take emergencies and finish care under way, but start nothing new.${why ? ` Why: ${why}.` : ''}` : d.status === 'CLOSED' ? `Only their organization admin can sign in, to download the records${d.handoverUntil ? ` until ${fmtDate(d.handoverUntil)}` : ''}.` : 'Works normally.'}>
            {off ? <Button onClick={() => setStep('on')}>Open the account again</Button> : <Button variant="ghost" onClick={() => setStep('suspend')}>Make it read-only</Button>}
            {d.status === 'CLOSED' && <Button variant="ghost" onClick={() => setStep('handover')}>Change the date</Button>}
          </Line>
          <Line title={`Plan: ${PLAN[d.planCode]}`} note="The plan decides which modules they have, how many staff, and the monthly fee."><Button variant="ghost" onClick={() => setStep('plan')}>Change the plan</Button></Line>
          <HospitalPrice d={d} />
          {!off && (d.status === 'TRIAL' || !d.platformInvoices.length) && <Line title="Trial" note={d.trialEndsAt ? `${left !== null && left >= 0 ? 'Ends' : 'Ended'} ${fmtDate(d.trialEndsAt)}` : 'This account had no trial'}><Button variant="ghost" onClick={() => setStep('trial')}>Make the trial longer</Button></Line>}
          {!off && d.overdue && <Line title="Payment" note={d.billingGraceUntil ? `More time given until ${fmtDate(d.billingGraceUntil)}` : 'No extra time has been given'}><Button variant="ghost" onClick={() => setStep('grace')}>Give more time to pay</Button><Button variant="ghost" onClick={() => go('invoices')}>Record a payment</Button></Line>}
          {d.status !== 'CLOSED' && <Line title="Close the account" note="For a hospital that has left. Their records stay available to download for a while."><Button variant="ghost" className="text-red-600" onClick={() => setStep('close')}>Close the account</Button></Line>}
        </div>
      </Panel>
      {step && <AccountStep d={d} step={step} onClose={() => setStep(null)} />}
    </div>
  )
}
const Line = ({ title, note, children }: { title: ReactNode; note: string; children: ReactNode }) => <div className="flex flex-wrap items-center gap-3 py-3.5 first:pt-0 last:pb-0"><div className="min-w-60 flex-1"><p className="font-medium">{title}</p><p className="text-xs text-muted">{note}</p></div><div className="flex flex-wrap gap-2">{children}</div></div>

function ModulesTab({ id }: { id: string }) {
  const qc = useQueryClient(), q = useQuery({ queryKey: ['tenant-features', id], queryFn: () => api<Feats>(`/platform/tenants/${id}/features`) })
  const [draft, setDraft] = useState<Record<string, boolean | null>>({}), [asking, setAsking] = useState(false), n = Object.keys(draft).length
  useLeaveWarning(n > 0)
  return (
    <Load q={q} what="The modules">{(d) => { const offNow = d.features.filter((f) => f.key in draft && f.effective && !(draft[f.key] ?? f.plan)); return (
      <div className="space-y-6">
        <Limits key={JSON.stringify(d.limits)} id={id} l={d.limits} />
        {[...new Set(d.features.map((f) => f.group))].map((g) => (
          <Table key={g} label={`${g} modules`} minWidth={620} head={[`${g} modules`, 'Plan', { label: 'This hospital', className: 'w-56' }]}>
            {d.features.filter((f) => f.group === g).map((f) => { const cur = f.key in draft ? draft[f.key]! : f.override; return (
              <tr key={f.key}><td><span className="font-medium">{f.label}</span><span className="block text-xs text-muted">{f.description}</span>{f.override !== null && !(f.key in draft) && <span className="block text-xs text-amber-700">{f.override ? 'Given' : 'Held back'}{f.setBy ? ` by ${f.setBy}` : ''} on {fmtDate(f.setAt)}: {f.reason}</span>}</td>
                <td>{f.plan ? 'Included' : <span className="text-muted">Not included</span>}</td>
                <td><Select value={cur === null ? 'plan' : cur ? 'on' : 'off'} ariaLabel={f.label} onChange={(v) => setDraft((o) => { const x = { ...o }, to = v === 'plan' ? null : v === 'on'; if (to === f.override) delete x[f.key]; else x[f.key] = to; return x })} options={[{ value: 'plan', label: `As in the plan (${f.plan ? 'on' : 'off'})` }, { value: 'on', label: 'On for them' }, { value: 'off', label: 'Off for them' }]} /></td></tr>
            ) })}
          </Table>
        ))}
        {n > 0 && <div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 shadow-lg ring-1 ring-line"><span className="mr-auto text-sm font-semibold">{many(n, 'change')} not saved</span><Button variant="ghost" onClick={() => setDraft({})}>Undo them</Button><Button onClick={() => setAsking(true)}>Save the changes</Button></div>}
        {asking && <ConfirmModal title="Change the modules of this hospital?" action="Save the changes" reason={REASON} onClose={() => setAsking(false)} onConfirm={(reason) => api(`/platform/tenants/${id}/features`, { method: 'PUT', body: JSON.stringify({ changes: Object.entries(draft).map(([feature, enabled]) => ({ feature, enabled })), reason }) }).then(() => { toast('Modules changed'); setDraft({}); for (const k of ['tenant-features', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) })}>
          <ul className="list-disc space-y-1 pl-5">{Object.entries(draft).map(([k, v]) => <li key={k}>{d.features.find((f) => f.key === k)?.label}: {v === null ? 'as in the plan' : v ? 'on' : 'off'}</li>)}</ul>
          {offNow.length > 0 && <p>Nothing new can be started in {offNow.map((f) => f.label).join(', ')}. What is on record stays readable, and care under way can be finished.</p>}</ConfirmModal>}
      </div>
    ) }}</Load>
  )
}

function Limits({ id, l }: { id: string; l: Feats['limits'] }) {
  const qc = useQueryClient(), start = { seats: String(l.maxSeats ?? ''), branches: String(l.maxBranches ?? ''), notes: l.notes ?? '' }, [f, setF] = useState(start), dirty = JSON.stringify(f) !== JSON.stringify(start)
  const save = useMutation({ mutationFn: () => api(`/platform/tenants/${id}/limits`, { method: 'PUT', body: JSON.stringify({ maxSeats: f.seats ? Number(f.seats) : null, maxBranches: f.branches ? Number(f.branches) : null, notes: f.notes || null }) }), onSuccess: () => { toast('Limits saved'); void qc.invalidateQueries({ queryKey: ['tenant-features', id] }) } })
  const digits = (k: 'seats' | 'branches') => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value.replace(/\D/g, '').slice(0, 5) })
  return (
    <Panel title="Limits">
      <form className="grid items-start gap-4 text-sm sm:grid-cols-2 lg:grid-cols-[12rem_12rem_1fr_auto]" onSubmit={(e: FormEvent) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate() }}>
        <Field label="Staff accounts" error={fieldError(save.error, 'maxSeats')} hint={`Empty means ${l.planSeats ? `${l.planSeats}, as in the plan` : 'no limit, as in the plan'}`}><input className={inputCls} inputMode="numeric" value={f.seats} onChange={digits('seats')} /></Field>
        <Field label="Branches" error={fieldError(save.error, 'maxBranches')} hint="Empty means no limit"><input className={inputCls} inputMode="numeric" value={f.branches} onChange={digits('branches')} /></Field>
        <Field label="Note for ourselves" hint="The hospital does not see it"><input className={inputCls} maxLength={300} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Button type="submit" className="sm:mt-6.5" variant="ghost" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save limits'}</Button>
        <div className="sm:col-span-2 lg:col-span-4"><Problem error={restOf(save.error, 'maxSeats', 'maxBranches')} /></div>
      </form>
    </Panel>
  )
}

interface Invite { id: string; name: string; email: string | null; phone: string | null; expiresAt: string; expired: boolean }
interface Handed { title: string; link: string; expiresAt: string; password?: string; sent: string[] }
interface InviteAnswer { invite: Invite; link: string; temporaryPassword?: string; delivery: { to: string[] } }

function PeopleTab({ id }: { id: string }) {
  const qc = useQueryClient()
  const [find, setFind] = useState(''), search = useDebounced(find)
  const users = usePaged<User>(['tenant-users', id], `/platform/tenants/${id}/users`, { q: search }), invites = useQuery({ queryKey: ['tenant-invites', id], queryFn: () => api<Invite[]>(`/platform/tenants/${id}/invites`) })
  const [handed, setHanded] = useState<Handed | null>(null), [asking, setAsking] = useState<{ what: 'reset' | 'second' | 'out'; u: User } | null>(null), [cancelling, setCancelling] = useState<Invite | null>(null), [inviting, setInviting] = useState(false)
  const done = () => { for (const k of ['tenant-users', 'tenant-invites', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) }
  const show = (r: InviteAnswer) => { done(); setInviting(false); setHanded({ title: `Invitation for ${r.invite.name}`, link: r.link, expiresAt: r.invite.expiresAt, password: r.temporaryPassword, sent: r.delivery.to }) }
  const renew = useMutation({ mutationFn: (i: Invite) => api<InviteAnswer>(`/platform/tenants/${id}/invites/${i.id}/renew`, { method: 'POST', body: '{}' }), onSuccess: show })
  const act = (u: User, path: string, body: object = {}) => api<{ link: string; expiresAt: string; delivery: { to: string[] } }>(`/platform/tenants/${id}/users/${u.identityId}/${path}`, { method: 'POST', body: JSON.stringify(body) })
  const name = (u: User) => u.name ?? u.phone ?? u.email ?? 'this person'
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><p className="mr-auto max-w-2xl text-sm text-muted">The hospital manages its own staff. Step in only when nobody there can. Whatever you do here is written in their audit trail as well.</p><Button variant="ghost" onClick={() => setInviting(true)}><Plus size={16} /> Invite an organization admin</Button></div>
      <Problem error={invites.error ?? renew.error} />
      {!!invites.data?.length && <Table label="Invitations not accepted yet" minWidth={520} head={['Invited, not joined yet', 'Link', { label: '', sr: 'Actions' }]}>{invites.data.map((i) => (
        <tr key={i.id}><td><span className="font-medium">{i.name}</span><span className="block text-xs text-muted">Organization admin · {[i.phone, i.email].filter(Boolean).join(' · ')}</span></td><td className={i.expired ? 'text-red-600' : 'text-muted'}>{i.expired ? 'ran out on' : 'works until'} {fmtDate(i.expiresAt)}</td>
          <td className="text-right"><span className="inline-flex gap-1.5"><Button size="sm" variant="ghost" disabled={renew.isPending} onClick={() => renew.mutate(i)}>New link</Button><Button size="sm" variant="ghost" onClick={() => setCancelling(i)}>Cancel</Button></span></td></tr>))}</Table>}
      <Toolbar><SearchBox value={find} onChange={setFind} placeholder="Name, mobile or email" label="Search staff" className="w-72 max-sm:w-full" /></Toolbar>
      <Load q={users} what="The staff list">{({ rows: list, total }) => total === 0 ? <Empty>{search ? 'Nobody matches.' : 'Nobody has joined yet. The organization admin joins by accepting their invitation.'}</Empty> : (
        <Table label="Staff" minWidth={680} head={['Person', 'Roles', { label: 'Signed in on', right: true }, 'Last sign-in', { label: '', sr: 'Actions' }]}>
          {list.map((u) => (
            <tr key={u.identityId}><td><span className="font-medium">{u.name ?? 'No name'}</span><span className="block text-xs text-muted">{u.phone ?? u.email}</span>{u.paused && <Pill className="mt-1 bg-surface text-muted ring-1 ring-line">Access paused</Pill>}{u.mustChangePassword && !u.paused && <span className="block text-xs text-amber-700">Has to choose a new password</span>}</td>
              <td>{u.roles.map(roleWord).join(', ')}</td><td className={numCls}>{many(u.activeSessions, 'device')}</td><td className="whitespace-nowrap text-muted">{u.lastSignIn ? fmtDate(u.lastSignIn) : 'Never'}</td>
              <td className="text-right"><RowMenu label={`Actions for ${name(u)}`} items={[{ label: 'Make a password reset link', onSelect: () => setAsking({ what: 'reset', u }) }, { label: 'Reset two-step sign-in', onSelect: () => setAsking({ what: 'second', u }) }, { label: 'Sign out everywhere', disabled: u.activeSessions === 0, onSelect: () => setAsking({ what: 'out', u }) }]} /></td></tr>
          ))}
        </Table>
      )}</Load>
      {users.pager}
      {asking?.what === 'reset' && <ConfirmModal title={`Password reset link for ${name(asking.u)}`} action="Make a link" reason={REASON} onClose={() => setAsking(null)} onConfirm={async (reason) => { const r = await act(asking.u, 'reset-password', { reason }); done(); setHanded({ title: `Reset link for ${name(asking.u)}`, link: r.link, expiresAt: r.expiresAt, sent: r.delivery.to }) }}><p>Check that it is really them: call back on a number already on file. If their account also opens another hospital, only they can reset it, from the sign-in page.</p></ConfirmModal>}
      {asking?.what === 'second' && <ConfirmModal title={`Reset two-step sign-in for ${name(asking.u)}?`} action="Reset it" danger reason={REASON} onClose={() => setAsking(null)} onConfirm={(reason) => act(asking.u, 'reset-mfa', { reason }).then(() => { toast('Two-step sign-in reset'); done() })}><p>Only for someone who has lost both their phone and their recovery codes. They are signed out everywhere, and only their password protects the account until they set it up again.</p></ConfirmModal>}
      {asking?.what === 'out' && <ConfirmModal title={`Sign ${name(asking.u)} out everywhere?`} action="Sign them out" onClose={() => setAsking(null)} onConfirm={() => act(asking.u, 'sign-out').then(() => { toast(`${name(asking.u)} is signed out`); done() })}><p>Every screen and phone they use for this hospital locks within seconds. They can sign in again with their password.</p></ConfirmModal>}
      {cancelling && <ConfirmModal title={`Cancel the invitation to ${cancelling.name}?`} action="Cancel the invitation" danger onClose={() => setCancelling(null)} onConfirm={() => api(`/platform/tenants/${id}/invites/${cancelling.id}`, { method: 'DELETE' }).then(() => { toast('Invitation cancelled'); done() })}><p>The link they have stops working.</p></ConfirmModal>}
      {inviting && <InviteOwner id={id} onClose={() => setInviting(false)} onDone={show} />}
      {handed && <Modal title={handed.title} onClose={() => setHanded(null)}><div className="space-y-4 text-sm">
        <p>{handed.sent.length ? `Sent to ${handed.sent.join(' and ')}. ` : ''}Pass the link on only to the person themselves.</p>
        <CopyBox label={`Works once, until ${fmtWhen(handed.expiresAt)}. Shown only now.`} value={handed.link} />
        {handed.password && <CopyBox label="Or a one-time password, for someone who has never used Swasthya. Shown only now." value={handed.password} />}
        <Button className="w-full" onClick={() => setHanded(null)}>Done</Button></div></Modal>}
    </div>
  )
}
function InviteOwner({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (r: InviteAnswer) => void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', reason: '' })
  const add = useMutation({ mutationFn: () => api<InviteAnswer>(`/platform/tenants/${id}/invites`, { method: 'POST', body: JSON.stringify({ name: f.name, phone: f.phone || undefined, email: f.email.trim() || undefined, reason: f.reason }) }), onSuccess: onDone })
  const e = (k: string) => fieldError(add.error, k), ready = f.name.trim().length >= 2 && f.reason.trim().length >= 3 && (f.phone.length === 10 || f.email.includes('@'))
  return (
    <Modal title="Invite an organization admin" onClose={onClose} dirty={Object.values(f).some(Boolean)}>
      <form onSubmit={(ev) => { ev.preventDefault(); if (ready && !add.isPending) add.mutate() }} className="space-y-4">
        <p className="text-sm text-muted">They will control the staff, roles and records of this hospital. Have it in writing from the hospital first.</p>
        <Field label="Full name" required error={e('name')}><input className={inputCls} required minLength={2} maxLength={100} value={f.name} onChange={(x) => setF({ ...f, name: x.target.value })} autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Mobile number" error={e('phone')} hint="A mobile number, an email, or both"><input className={inputCls} inputMode="numeric" maxLength={10} value={f.phone} onChange={(x) => setF({ ...f, phone: x.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Email" error={e('email')}><input className={inputCls} type="email" value={f.email} onChange={(x) => setF({ ...f, email: x.target.value })} /></Field></div>
        <Field label={REASON} required error={e('reason')}><input className={inputCls} required minLength={3} maxLength={200} value={f.reason} onChange={(x) => setF({ ...f, reason: x.target.value })} /></Field>
        <Problem error={restOf(add.error, 'name', 'phone', 'email', 'reason')} />
        <Button type="submit" className="w-full" disabled={add.isPending || !ready}>{add.isPending ? 'Inviting…' : 'Make the invitation'}</Button>
      </form>
    </Modal>
  )
}

/** What the hospital's staff have been doing, to answer "who changed this?". It opens for an hour, for a reason both sides can read later. No patient's record can be opened from this console. */
function SupportTab({ d }: { d: Detail }) {
  const qc = useQueryClient(), [reason, setReason] = useState(''), [about, setAbout] = useState('')
  const q = useInfiniteQuery({
    queryKey: ['tenant-activity', d.id, about], initialPageParam: '' as string, retry: false,
    queryFn: ({ pageParam }) => api<{ rows: { id: string; action: string; createdAt: string; actorName: string | null }[]; next: string | null; openUntil: string; reason: string | null }>(`/platform/tenants/${d.id}/activity?${new URLSearchParams({ limit: '60', ...(about ? { action: about } : {}), ...(pageParam ? { before: pageParam } : {}) })}`),
    getNextPageParam: (l) => l.next ?? undefined,
  })
  const open = useMutation({ mutationFn: () => api(`/platform/tenants/${d.id}/support`, { method: 'POST', body: JSON.stringify({ reason }) }), onSuccess: () => { setReason(''); for (const k of ['tenant-activity', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) } })
  const shut = q.error instanceof ApiError && q.error.body?.code === 'SUPPORT_REASON', rows = q.data?.pages.flatMap((p) => p.rows) ?? []
  return (
    <div className="space-y-8">
      <section><h2 className="font-semibold">What their staff have been doing</h2>
        {shut ? (
          <form className="mt-3 max-w-xl space-y-4 rounded-2xl p-5 text-sm ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3 && !open.isPending) open.mutate() }}>
            <p>Say why you need to look. It opens for one hour. {d.name} sees your name and the reason in its own audit trail. You see who did what and when, never a patient’s name or record.</p>
            <Field label={REASON} required><input className={inputCls} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Their administrator asks who changed the price list" /></Field>
            <Problem error={open.error} />
            <Button type="submit" disabled={reason.trim().length < 3 || open.isPending}>{open.isPending ? 'Opening…' : 'Look for one hour'}</Button>
          </form>
        ) : q.isLoading ? <Loading /> : q.error && !rows.length ? <LoadError what="The activity" error={q.error} retry={() => void q.refetch()} /> : (
          <div className="mt-3">
            <Toolbar><div className="w-64"><Select value={about} onChange={setAbout} ariaLabel="About" options={AUDIT_GROUPS} /></div><p className="text-sm text-muted">Open until {fmtWhen(q.data!.pages[0]!.openUntil)}. Reason: “{q.data!.pages[0]!.reason}”</p></Toolbar>
            {rows.length === 0 ? <Empty>Nothing was recorded{about ? ' of this kind' : ' yet'}.</Empty> : <Table label="Activity" minWidth={520} dense head={['When', 'Who', 'What']}>{rows.map((r) => <tr key={r.id}><td className="whitespace-nowrap text-muted">{fmtWhen(r.createdAt)}</td><td>{r.actorName ?? (r.action.startsWith('support.') ? 'Swasthya support' : 'The system')}</td><td className="font-medium">{auditWords(r.action)}</td></tr>)}</Table>}
            {q.hasNextPage && <div className="mt-4 text-center"><Button variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show older entries'}</Button></div>}
          </div>
        )}
      </section>
      <section><h2 className="mb-3 font-semibold">What operators did to this account</h2><OperatorTrail tenantId={d.id} /></section>
    </div>
  )
}

interface Agreement { id: string; kind: string; version: string; signedByName: string; signedByTitle: string; signedByEmail: string; signedAt: string; effectiveFrom: string; termMonths: number; autoRenew: boolean; documentRef: string | null }
interface Prof { profile: Record<string, string | number | null> | null; admins: { identityId: string; name: string | null; phone: string | null }[]; agreements: Agreement[] }
const ends = (a: Agreement) => { const x = new Date(a.effectiveFrom); x.setMonth(x.getMonth() + a.termMonths); return x.toISOString() }

function DetailsTab({ d }: { d: Detail }) {
  const q = useQuery({ queryKey: ['tenant-profile', d.id], queryFn: () => api<Prof>(`/platform/tenants/${d.id}/profile`) }), [open, setOpen] = useState<'edit' | 'agreement' | null>(null)
  return (
    <Load q={q} what="The details">{({ profile: p, admins, agreements }) => { const v = (k: string) => (p?.[k] ? String(p[k]) : '–'); return (
      <div className="space-y-6">
        <Panel title="Registered details" action={<Button size="sm" variant="ghost" onClick={() => setOpen('edit')}>{p ? 'Change' : 'Fill in'}</Button>}>
          {!p ? <Empty>No registered details are on file. This account was made before they were asked for.</Empty> : (
            <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
              <Fact label="Registered name">{v('legalName')}</Fact><Fact label="Kind of organization">{ENTITY[v('entityType')] ?? '–'}</Fact><Fact label={d.kind === 'PHARMACY' ? 'Drug licence' : 'Registration'}>{v(d.kind === 'PHARMACY' ? 'drugLicenceNo' : 'registrationNo')}</Fact><Fact label="GSTIN">{v('gstin')}</Fact>
              <Fact label="PAN">{v('pan')}</Fact><Fact label="Beds">{v('bedCount')}</Fact><Fact label="Address">{['addressLine1', 'addressLine2', 'city', 'state', 'pincode'].map((k) => p[k]).filter(Boolean).join(', ')}</Fact><Fact label="Website">{v('website')}</Fact>
              <Fact label="Official email"><span className="break-all">{v('contactEmail')}</span></Fact><Fact label="Phone">{v('contactPhone')}</Fact><Fact label="Our invoices go to">{[p.billingContact, p.billingEmail].filter(Boolean).join(', ') || 'The organization admin'}</Fact><Fact label="Organization admin">{admins.length ? admins.map((a) => a.name ?? a.phone).join(', ') : 'Not joined yet'}</Fact>
            </dl>)}
        </Panel>
        <section><div className="mb-3 flex flex-wrap items-center gap-3"><div className="mr-auto"><h2 className="font-semibold">Agreements</h2><p className="text-sm text-muted">Never changed or deleted. A renewal is added as a new one.</p></div><Button variant="ghost" onClick={() => setOpen('agreement')}><Plus size={16} /> Record an agreement</Button></div>
          {agreements.length === 0 ? <Empty>No agreement is on file.</Empty> : <Table label="Agreements" minWidth={680} head={['Agreement', 'Signed by', 'Runs', 'Where it is kept']}>{agreements.map((a) => { const n = daysTo(ends(a)); return (
            <tr key={a.id}><td><span className="font-medium">{AGREEMENT[a.kind] ?? 'Agreement'}</span><span className="block text-xs text-muted">version {a.version}</span></td><td>{a.signedByName}, {a.signedByTitle}<span className="block text-xs text-muted">on {fmtDate(a.signedAt)}</span></td>
              <td>{fmtDate(a.effectiveFrom)} to {fmtDate(ends(a))}<span className={`block text-xs ${!a.autoRenew && n < 60 ? 'text-amber-700' : 'text-muted'}`}>{a.autoRenew ? 'then renews by itself' : n < 0 ? 'ended, not renewed' : `ends in ${many(n, 'day')}`}</span></td><td className="break-words text-muted">{a.documentRef || '–'}</td></tr>) })}</Table>}
        </section>
        {open === 'edit' && <EditProfile d={d} p={p} onClose={() => setOpen(null)} />}
        {open === 'agreement' && <AddAgreement id={d.id} onClose={() => setOpen(null)} />}
      </div>
    ) }}</Load>
  )
}
function EditProfile({ d, p, onClose }: { d: Detail; p: Prof['profile']; onClose: () => void }) {
  const qc = useQueryClient(), [start] = useState<Org>(() => Object.fromEntries((Object.keys(BLANK_ORG) as (keyof Org)[]).map((k) => [k, p?.[k] == null ? BLANK_ORG[k] : String(p[k])])) as Org)
  const [f, setF] = useState(start), [tried, setTried] = useState(false), all = { ...orgProblems(f, d.kind), ...addressProblems(f) }, set = (x: Partial<Org>) => setF((o) => ({ ...o, ...x }))
  const save = useMutation({ mutationFn: () => api(`/platform/tenants/${d.id}/profile`, { method: 'PUT', body: JSON.stringify({ ...orgBody(f), adminDesignation: p?.adminDesignation ?? undefined, adminEmail: p?.adminEmail ?? undefined }) }), onSuccess: () => { toast('Details saved'); for (const k of ['tenant-profile', 'audit']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  return (
    <Modal title={`Details of ${d.name}`} size="xl" onClose={onClose} dirty={JSON.stringify(f) !== JSON.stringify(start)}>
      <form noValidate className="space-y-5" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!Object.keys(all).length && !save.isPending) save.mutate() }}>
        <p className="text-sm text-muted">The name, address and GSTIN go on our next invoice to them. Invoices already made keep what they had.</p>
        <div className="grid gap-4 sm:grid-cols-2"><RegistrationFields f={f} set={set} err={tried ? all : {}} kind={d.kind} /><AddressFields f={f} set={set} err={tried ? all : {}} /></div>
        {tried && Object.keys(all).length > 0 && <p role="alert" className="text-sm text-red-600">{many(Object.keys(all).length, 'box', 'boxes')} above still {Object.keys(all).length === 1 ? 'needs' : 'need'} attention.</p>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save details'}</Button>
      </form>
    </Modal>
  )
}
function AddAgreement({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ kind: 'MSA', version: '', signedByName: '', signedByTitle: '', signedByEmail: '', signedAt: ymd(), effectiveFrom: ymd(), termMonths: '12', documentRef: '', autoRenew: true })
  const add = useMutation({ mutationFn: () => api(`/platform/tenants/${id}/agreements`, { method: 'POST', body: JSON.stringify({ ...f, termMonths: Number(f.termMonths) }) }), onSuccess: () => { toast('Agreement recorded'); for (const k of ['tenant-profile', 'audit']) void qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  const e = (k: string) => fieldError(add.error, k), t = (k: 'version' | 'signedByName' | 'signedByTitle' | 'signedByEmail' | 'documentRef', max: number, type?: string) => <input className={inputCls} type={type} maxLength={max} value={f[k]} onChange={(x) => setF({ ...f, [k]: x.target.value })} />
  const ready = f.version.trim() && f.signedByName.trim().length > 1 && f.signedByTitle.trim().length > 1 && f.signedByEmail.includes('@') && Number(f.termMonths) >= 1
  return (
    <Modal title="Record an agreement" size="lg" onClose={onClose} dirty={!!(f.version || f.signedByName)}>
      <form className="space-y-4" onSubmit={(ev) => { ev.preventDefault(); if (ready && !add.isPending) add.mutate() }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Agreement"><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} ariaLabel="Agreement" options={Object.entries(AGREEMENT).map(([value, label]) => ({ value, label }))} /></Field><Field label="Version" required error={e('version')}>{t('version', 30)}</Field>
          <Field label="Signed by" required error={e('signedByName')}>{t('signedByName', 100)}</Field><Field label="Their position" required error={e('signedByTitle')}>{t('signedByTitle', 80)}</Field>
          <Field label="Their email" required error={e('signedByEmail')}>{t('signedByEmail', 120, 'email')}</Field><Field label="Where the paper is kept" hint="File number or e-signature number" error={e('documentRef')}>{t('documentRef', 120)}</Field>
          <Field label="Signed on" required><input type="date" required max={ymd()} className={inputCls} value={f.signedAt} onChange={(x) => setF({ ...f, signedAt: x.target.value })} /></Field><Field label="Starts on" required><input type="date" required className={inputCls} value={f.effectiveFrom} onChange={(x) => setF({ ...f, effectiveFrom: x.target.value })} /></Field>
          <Field label="Months it lasts" required error={e('termMonths')}><input className={inputCls} inputMode="numeric" maxLength={3} value={f.termMonths} onChange={(x) => setF({ ...f, termMonths: x.target.value.replace(/\D/g, '') })} /></Field>
          <label className="flex items-center gap-2 self-end pb-2.5 text-sm"><input type="checkbox" checked={f.autoRenew} onChange={(x) => setF({ ...f, autoRenew: x.target.checked })} /> It renews by itself at the end</label>
        </div>
        <p className="text-xs text-muted">Check it once more: it cannot be changed or deleted afterwards.</p>
        <Problem error={restOf(add.error, 'version', 'signedByName', 'signedByTitle', 'signedByEmail', 'documentRef', 'termMonths')} />
        <Button type="submit" className="w-full" disabled={!ready || add.isPending}>{add.isPending ? 'Saving…' : 'Record the agreement'}</Button>
      </form>
    </Modal>
  )
}

function InvoicesTab({ id, name }: { id: string; name: string }) {
  const q = usePaged<Inv>(['p-invoices', 'hospital', id], '/platform/invoices', { tenantId: id })
  return <><Load q={q} what="The invoices">{({ rows, total }) => total === 0 ? <Empty>No invoice has been made for this hospital yet.</Empty> : <InvoiceTable rows={rows} hospital={name} />}</Load>{q.pager}</>
}

export default function HospitalDetail() {
  const { id = '' } = useParams(), [params, setParams] = useSearchParams()
  const asked = (params.get('tab') ?? '').toLowerCase(), tab = (TABS.find(([k]) => k === asked)?.[0] ?? 'account') as Tab
  const go = (t: Tab) => setParams(t === 'account' ? {} : { tab: t }, { replace: true })
  const q = useQuery({ queryKey: ['hospital', id], queryFn: () => api<Detail>(`/platform/tenants/${id}`) })
  return (
    <Load q={q} what="This hospital">{(d) => (
      <div>
        <PageHeader back={<Link to="/hospitals" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Hospitals</Link>} title={<>{d.name} <Pill className={STATUS[d.status].cls}>{STATUS[d.status].label}</Pill></>} sub={`${KIND[d.kind] ?? d.kind} · ${PLAN[d.planCode]} · joined ${fmtDate(d.createdAt)}`} />
        <div className="mb-5"><Tabs value={tab} onChange={go} tabs={TABS.map(([key, label]) => ({ key, label, ...(key === 'invoices' && d.overdue ? { count: d.overdue.count, alert: true } : {}) }))} /></div>
        {tab === 'account' && <AccountTab d={d} go={go} />}
        {tab === 'details' && <DetailsTab d={d} />}
        {tab === 'modules' && <ModulesTab id={id} />}
        {tab === 'people' && <PeopleTab id={id} />}
        {tab === 'invoices' && <InvoicesTab id={id} name={d.name} />}
        {tab === 'usage' && <OrgAnalytics id={id} />}
        {tab === 'support' && <SupportTab d={d} />}
      </div>
    )}</Load>
  )
}
