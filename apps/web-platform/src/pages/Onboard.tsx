import { Button, CopyBox, Field, inputCls, Load, PageHeader, Problem, Select, useLeaveWarning } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AddressFields, addressProblems, BLANK_ORG, EMAIL, orgBody, orgProblems, RegistrationFields, type Org } from '../components/OrgFields'
import { firstMonths, type Terms } from '../components/Price'
import { ApiError, api } from '../lib/api'
import { draft } from '../lib/drafts'
import { fmtDate, many, rupees, ymd } from '../lib/format'
import { AGREEMENT, KIND } from '../lib/words'

export interface PlanInfo { /** The offer that is open for new hospitals today. */ offer: (Terms & { openUntil: string | null }) | null; code: 'PAY_PER_PATIENT' | 'STARTER' | 'UNLIMITED'; label: string; features: string[]; monthlyPaise: number; perPatientPaise: number; seats: number | null }
export interface Catalog { catalog: { key: string; label: string; description: string; group: string }[]; plans: PlanInfo[] }
export const planPrice = (p: PlanInfo) => (p.monthlyPaise ? `${rupees(p.monthlyPaise)} a month` : `${rupees(p.perPatientPaise)} for each new patient, once`)
export const offerText = (p: PlanInfo) => p.offer && (p.offer.billing === 'UPFRONT' ? `${rupees(p.offer.pricePaise)} for ${firstMonths(p.offer.months)}, in one invoice` : `${rupees(p.offer.monthlyPaise)} a month for ${firstMonths(p.offer.months)}`)
interface Result { tenant: { id: string; name: string }; owner: { name: string; email?: string; phone?: string; inviteLink: string; expiresAt: string; delivery: { sent: boolean; to: string[] } } }
type AgKind = 'MSA' | 'DPA' | 'ORDER_FORM'
interface Ag { on: boolean; version: string; signedByName: string; signedByTitle: string; signedByEmail: string; signedAt: string; effectiveFrom: string; termMonths: string; autoRenew: boolean; documentRef: string }
const blankAg = (on: boolean): Ag => ({ on, version: '', signedByName: '', signedByTitle: '', signedByEmail: '', signedAt: ymd(), effectiveFrom: ymd(), termMonths: '12', autoRenew: true, documentRef: '' })
const blank = () => ({
  kind: 'HOSPITAL', name: '', org: BLANK_ORG as Org, adminName: '', adminDesignation: '', adminPhone: '', adminEmail: '',
  planCode: 'STARTER' as PlanInfo['code'], status: 'TRIAL' as 'TRIAL' | 'ACTIVE', trialDays: '30', branchName: '', note: '', maxSeats: '', maxBranches: '', flip: {} as Record<string, boolean>,
  ag: { MSA: blankAg(true), DPA: blankAg(true), ORDER_FORM: blankAg(false) } as Record<AgKind, Ag>, attest: false,
})
type Form = ReturnType<typeof blank>
const ABOUT: Record<AgKind, string> = { MSA: 'Always needed: the service, its price and how it ends.', DPA: 'How patient data is held and protected.', ORDER_FORM: 'Terms agreed only for this account.' }
const STEPS = ['The hospital', 'Address and contacts', 'Organization admin', 'Plan', 'Modules and limits', 'Agreements', 'Check and create']
const SAYS = ['Who they are, and the registrations that allow them to operate.', 'Where they are and who to write to.', 'The person who will run this account for them.', 'What they pay, and how the account starts.', 'What this hospital can use, and how much of it.', 'The signed papers. An account cannot be created without a master services agreement.', 'Read it through once before the account is created.']
const KEY = 'onboard'

function problems(f: Form, step: number): Record<string, string> {
  const e: Record<string, string> = {}
  if (step === 0) { if (f.name.trim().length < 3) e.name = 'Enter the name people know it by'; Object.assign(e, orgProblems(f.org, f.kind)) }
  if (step === 1) Object.assign(e, addressProblems(f.org))
  if (step === 2) {
    if (f.adminName.trim().length < 2) e.adminName = 'Enter their full name'
    if (!/^[6-9]\d{9}$/.test(f.adminPhone)) e.adminPhone = 'Enter a 10-digit Indian mobile number'
    if (!EMAIL.test(f.adminEmail)) e.adminEmail = 'Enter their official email address'
  }
  if (step === 3 && f.status === 'TRIAL' && !(Number(f.trialDays) >= 1 && Number(f.trialDays) <= 365)) e.trialDays = 'Between 1 and 365 days'
  if (step === 5) {
    for (const k of Object.keys(f.ag) as AgKind[]) {
      const a = f.ag[k]; if (!a.on) continue
      if (!a.version.trim()) e[`${k}.version`] = 'Enter the version, as printed on the paper'
      if (a.signedByName.trim().length < 2) e[`${k}.signedByName`] = 'Enter who signed'
      if (a.signedByTitle.trim().length < 2) e[`${k}.signedByTitle`] = 'Enter their position'
      if (!EMAIL.test(a.signedByEmail)) e[`${k}.signedByEmail`] = 'Enter their email address'
      if (!(Number(a.termMonths) >= 1 && Number(a.termMonths) <= 120)) e[`${k}.termMonths`] = 'Between 1 and 120 months'
    }
    if (!f.attest) e.attest = 'Confirm that the signed copies are on file'
  }
  return e
}
const stepOf = (e: unknown) => { const p = ((e as { body?: { issues?: { path?: string[] }[] } } | null)?.body?.issues?.[0]?.path ?? []).map(String); return p[0] === 'profile' ? (['legalName', 'entityType', 'registrationNo', 'drugLicenceNo', 'gstin', 'pan', 'bedCount'].includes(p[1] ?? '') ? 0 : 1) : p[0] === 'owner' ? 2 : p[0] === 'agreements' ? 5 : p[0] === 'name' ? 0 : p[0] ? 3 : null }

export default function Onboard() {
  const nav = useNavigate(), qc = useQueryClient(), top = useRef<HTMLHeadingElement>(null)
  const cat = useQuery({ queryKey: ['feature-catalog'], queryFn: () => api<Catalog>('/platform/features') })
  const operator = useQuery({ queryKey: ['operator-profile'], queryFn: () => api<{ profile: { gstPercent: number | null } | null }>('/platform/operator-profile') })
  const [kept] = useState(() => draft.read<{ f: Form; step: number; done: number }>(KEY))
  const [f, setF] = useState<Form>(() => kept?.f ?? blank()), [step, setStep] = useState(kept?.step ?? 0), [done, setDone] = useState(kept?.done ?? 0), [shown, setShown] = useState(false), [result, setResult] = useState<Result | null>(null)
  const touched = JSON.stringify(f) !== JSON.stringify(blank())
  useLeaveWarning(touched && !result)
  useEffect(() => { draft.write(KEY, result ? null : { f, step, done }) }, [f, step, done, result])
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p })), setOrg = (p: Partial<Org>) => setF((x) => ({ ...x, org: { ...x.org, ...p } }))
  const all = problems(f, step), err = shown ? all : {}
  const planOn = (key: string) => (cat.data?.plans.find((p) => p.code === f.planCode)?.features ?? []).includes(key) || (f.kind === 'PHARMACY' && key === 'pharmacy')
  const on = (key: string) => f.flip[key] ?? planOn(key)
  const show = (i: number) => { setShown(false); setStep(i); requestAnimationFrame(() => { top.current?.focus(); top.current?.scrollIntoView({ block: 'nearest' }) }) }
  const next = () => { setShown(true); if (Object.keys(all).length === 0) { setDone(Math.max(done, step + 1)); show(step + 1) } }
  const create = useMutation({
    mutationFn: () => api<Result>('/platform/tenants', { method: 'POST', body: JSON.stringify({
      name: f.name, kind: f.kind, planCode: f.planCode, status: f.status, trialDays: Number(f.trialDays) || 30, branchName: f.branchName || undefined, note: f.note || undefined,
      owner: { name: f.adminName, email: f.adminEmail, phone: f.adminPhone || undefined },
      profile: { ...orgBody(f.org), adminDesignation: f.adminDesignation, adminEmail: f.adminEmail },
      agreements: (Object.entries(f.ag) as [AgKind, Ag][]).filter(([, a]) => a.on).map(([kind, { on: _, ...a }]) => ({ ...a, kind, termMonths: Number(a.termMonths) })),
      features: Object.entries(f.flip).filter(([k, v]) => v !== planOn(k)).map(([feature, enabled]) => ({ feature, enabled })),
      limits: f.maxSeats || f.maxBranches ? { maxSeats: f.maxSeats ? Number(f.maxSeats) : null, maxBranches: f.maxBranches ? Number(f.maxBranches) : null } : undefined,
    }) }),
    onSuccess: (r) => { setResult(r); for (const k of ['hospitals', 'overview', 'audit']) void qc.invalidateQueries({ queryKey: [k] }) },
  })

  if (result) return (
    <div className="max-w-xl text-sm">
      <PageHeader title={`${result.tenant.name} is set up`} sub="One step is left: their organization admin has to accept the invitation." />
      <div className="space-y-4 rounded-2xl p-5 ring-1 ring-line">
        <p><b>{result.owner.name}</b><span className="block text-muted">{[result.owner.phone, result.owner.email].filter(Boolean).join(' · ')}</span></p>
        <p>{result.owner.delivery.sent ? `The invitation was sent to ${result.owner.delivery.to.join(' and ')}. You can also pass the link on yourself.` : 'Messages are not connected, so the invitation was not sent. Pass this link on yourself, only to them.'}</p>
        <CopyBox label={`Works once, until ${fmtDate(result.owner.expiresAt)}. Shown only now; a new one can be made on the hospital’s People tab.`} value={result.owner.inviteLink} />
      </div>
      <p className="mt-4 text-muted">They choose their own password, or use the one they have. Nobody can sign in to the hospital until they accept.</p>
      <Button className="mt-5" onClick={() => nav(`/hospitals/${result.tenant.id}`)}>Open {result.tenant.name}</Button>
    </div>
  )

  const txt = (k: 'name' | 'adminName' | 'adminDesignation' | 'adminPhone' | 'adminEmail' | 'trialDays' | 'branchName' | 'note' | 'maxSeats' | 'maxBranches', o: { digits?: boolean; max?: number; ph?: string } = {}) => <input className={inputCls} value={f[k]} maxLength={o.max ?? 100} placeholder={o.ph} inputMode={o.digits ? 'numeric' : undefined} onChange={(e) => set({ [k]: o.digits ? e.target.value.replace(/\D/g, '') : e.target.value })} />
  const sum = (title: string, i: number, rows: [string, string | undefined | false][]) => (
    <section className="rounded-2xl p-5 ring-1 ring-line"><div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">{title}</h3><Button type="button" size="sm" variant="ghost" aria-label={`Change ${title.toLowerCase()}`} onClick={() => show(i)}>Change</Button></div>
      <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">{rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="shrink-0 text-muted">{k}</dt><dd className="min-w-0 break-words text-right font-medium">{v}</dd></div>)}</dl></section>
  )
  return (
    <div>
      <PageHeader back={<Link to="/hospitals" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Hospitals</Link>} title="Set up a hospital" sub="What you have typed stays here until you finish, as long as this tab is open." />
      <div className="grid gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="Steps" className="lg:sticky lg:top-0 lg:self-start">
          <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col">
            {STEPS.map((s, i) => { const ok = i < done && i !== step; return (
              <li key={s} className="shrink-0"><button type="button" disabled={i > done} onClick={() => show(i)} aria-current={i === step ? 'step' : undefined} className={clsx('flex min-h-11 w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 text-left text-sm outline-none focus-visible:ring-4 focus-visible:ring-brand-200', i === step ? 'bg-brand-50 font-semibold text-brand-800' : i <= done ? 'hover:bg-surface' : 'text-muted')}>
                <span className={clsx('grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold', ok || i === step ? 'bg-brand-700 text-white' : 'bg-surface text-muted ring-1 ring-line')}>{ok ? <Check size={13} aria-label="done" /> : i + 1}</span><span className={i === step ? '' : 'max-lg:sr-only'}>{s}</span></button></li>
            ) })}
          </ol>
        </nav>
        <form className="max-w-3xl" noValidate onSubmit={(e) => { e.preventDefault(); if (step < 6) next(); else if (!create.isPending) create.mutate() }}>
          <h2 ref={top} tabIndex={-1} className="text-lg font-semibold outline-none">{STEPS[step]}</h2>
          <p className="mb-5 text-sm text-muted">{SAYS[step]}</p>
          {step === 0 && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="What it is"><Select value={f.kind} onChange={(kind) => set({ kind })} ariaLabel="What it is" options={[{ value: 'HOSPITAL', label: 'Hospital' }, { value: 'CLINIC', label: 'Clinic or practice' }, { value: 'PHARMACY', label: 'Pharmacy on its own' }]} /></Field>
              <Field label="Name" required error={err.name} hint="As staff and patients know it">{txt('name', { ph: 'Sunrise Hospital' })}</Field>
              <RegistrationFields f={f.org} set={setOrg} err={err} kind={f.kind} />
            </div>
          )}
          {step === 1 && <div className="grid gap-5 sm:grid-cols-2"><AddressFields f={f.org} set={setOrg} err={err} /></div>}
          {step === 2 && (
            <div className="space-y-6">
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Full name" required error={err.adminName}>{txt('adminName')}</Field>
                <Field label="Position" hint="For example Director or Medical Superintendent">{txt('adminDesignation', { max: 60 })}</Field>
                <Field label="Mobile number" required error={err.adminPhone} hint="They sign in with it">{txt('adminPhone', { digits: true, max: 10 })}</Field>
                <Field label="Official email" required error={err.adminEmail}>{txt('adminEmail', { max: 120 })}</Field>
              </div>
              <p className="rounded-2xl bg-surface p-4 text-sm text-muted ring-1 ring-line">They decide who works there, what each role may do, and which branch each person sees. They cannot use a module you switch off, go over the staff limit, or see any other hospital. They get an invitation and choose their own password.</p>
            </div>
          )}
          {step === 3 && (
            <div className="space-y-5">
              <Load q={cat} what="The plans">{(c) => <Field label="Plan" group><div className="grid gap-3 sm:grid-cols-3">{c.plans.map((p) => (
                <button key={p.code} type="button" aria-pressed={f.planCode === p.code} onClick={() => set({ planCode: p.code })} className={clsx('rounded-xl p-4 text-left outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', f.planCode === p.code ? 'bg-brand-50 ring-2 ring-brand-600' : 'ring-line hover:bg-surface')}><span className="block font-semibold">{p.label}</span>{p.offer ? <><span className="block text-sm">{offerText(p)}</span><span className="block text-xs font-normal text-muted">then {planPrice(p)}</span></> : <span className="block text-sm">{planPrice(p)}</span>}<span className="mt-1 block text-xs font-normal text-muted">{p.seats === null ? 'No limit on staff' : `Up to ${many(p.seats, 'staff account')}`}</span></button>))}</div></Field>}</Load>
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="The account starts" hint={f.status === 'TRIAL' ? 'Every module is open during a trial. When it ends the account is billed on the plan above.' : 'Billed on the plan above from this month.'}><Select value={f.status} onChange={(status) => set({ status })} ariaLabel="The account starts" options={[{ value: 'TRIAL', label: 'With a free trial' }, { value: 'ACTIVE', label: 'As a paying account' }]} /></Field>
                {f.status === 'TRIAL' && <Field label="Days of trial" required error={err.trialDays}>{txt('trialDays', { digits: true, max: 3 })}</Field>}
                <Field label="Name of the first branch" hint="Empty means Main branch">{txt('branchName')}</Field>
                <Field label="Note for ourselves" hint="The hospital does not see it">{txt('note', { max: 300 })}</Field>
              </div>
              {cat.data?.plans.find((p) => p.code === f.planCode)?.offer && <p className="text-sm">The lower price is written down with the hospital when you create it{f.status === 'TRIAL' ? ', and starts when the trial ends' : ' and starts today'}.</p>}
              {operator.data && <p className="text-xs text-muted">{operator.data.profile?.gstPercent ? `Prices are before ${operator.data.profile.gstPercent}% GST.` : 'No GST is added to our invoices until our own GSTIN is entered.'}</p>}
            </div>
          )}
          {step === 4 && (
            <div className="space-y-6">
              <Load q={cat} what="The modules">{(c) => <ul className="grid gap-2 sm:grid-cols-2">{c.catalog.map((m) => { const v = on(m.key), changed = v !== planOn(m.key); return (
                <li key={m.key}><label className={clsx('flex h-full items-start gap-3 rounded-xl p-3 ring-1', v ? 'bg-brand-50 ring-brand-200' : 'ring-line')}><input type="checkbox" className="mt-1" checked={v} onChange={() => set({ flip: { ...f.flip, [m.key]: !v } })} /><span><span className="block text-sm font-medium">{m.label}</span><span className="block text-xs text-muted">{m.description}</span>{changed && <span className="block text-xs text-amber-700">{v ? 'Not in the plan, given to this hospital' : 'In the plan, held back for this hospital'}</span>}</span></label></li>) })}</ul>}</Load>
              <div className="grid gap-5 sm:grid-cols-2"><Field label="Staff accounts allowed" hint="Empty follows the plan">{txt('maxSeats', { digits: true, max: 5 })}</Field><Field label="Branches allowed" hint="Empty means no limit">{txt('maxBranches', { digits: true, max: 3 })}</Field></div>
            </div>
          )}
          {step === 5 && (
            <div className="space-y-5">
              {(Object.keys(f.ag) as AgKind[]).map((k) => { const a = f.ag[k], up = (p: Partial<Ag>) => set({ ag: { ...f.ag, [k]: { ...a, ...p } } }), e = (x: string) => err[`${k}.${x}`], t = (x: 'version' | 'signedByName' | 'signedByTitle' | 'signedByEmail' | 'documentRef', max: number, ph?: string) => <input className={inputCls} maxLength={max} placeholder={ph} value={a[x]} onChange={(v) => up({ [x]: v.target.value })} />; return (
                <section key={k} className="rounded-2xl p-5 ring-1 ring-line">
                  <div className="flex items-start justify-between gap-4"><div><h3 className="font-semibold">{AGREEMENT[k]}</h3><p className="text-xs text-muted">{ABOUT[k]}</p></div>{k !== 'MSA' && <label className="flex shrink-0 items-center gap-2 text-sm"><input type="checkbox" checked={a.on} onChange={(x) => up({ on: x.target.checked })} /> Signed</label>}</div>
                  {a.on && (
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <Field label="Signed by" required error={e('signedByName')}>{t('signedByName', 100)}</Field><Field label="Their position" required error={e('signedByTitle')}>{t('signedByTitle', 80)}</Field>
                      <Field label="Their email" required error={e('signedByEmail')}>{t('signedByEmail', 120)}</Field><Field label="Version" required error={e('version')}>{t('version', 30, '2026.1')}</Field>
                      <Field label="Signed on"><input type="date" max={ymd()} className={inputCls} value={a.signedAt} onChange={(x) => x.target.value && up({ signedAt: x.target.value })} /></Field><Field label="Starts on"><input type="date" className={inputCls} value={a.effectiveFrom} onChange={(x) => x.target.value && up({ effectiveFrom: x.target.value })} /></Field>
                      <Field label="Months it lasts" required error={e('termMonths')}><input className={inputCls} inputMode="numeric" maxLength={3} value={a.termMonths} onChange={(x) => up({ termMonths: x.target.value.replace(/\D/g, '') })} /></Field><Field label="Where the paper is kept" hint="File number or e-signature number">{t('documentRef', 120)}</Field>
                      <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={a.autoRenew} onChange={(x) => up({ autoRenew: x.target.checked })} /> It renews by itself at the end</label>
                    </div>)}
                </section>) })}
              <div><label className="flex items-start gap-3 rounded-2xl bg-surface p-4 text-sm ring-1 ring-line"><input type="checkbox" className="mt-1" checked={f.attest} onChange={(e) => set({ attest: e.target.checked })} /><span>I confirm that signed copies are on file, and that the person who signed may do so for this hospital.</span></label>{err.attest && <p role="alert" className="mt-1 text-xs text-red-600">{err.attest}</p>}</div>
              <p className="text-xs text-muted">An agreement cannot be changed or deleted once the account exists. A renewal is added as a new one.</p>
            </div>
          )}
          {step === 6 && (
            <div className="space-y-4">
              {sum('The hospital', 0, [['Name', f.name], ['Registered name', f.org.legalName], ['What it is', KIND[f.kind]], [f.kind === 'PHARMACY' ? 'Drug licence' : 'Registration', f.kind === 'PHARMACY' ? f.org.drugLicenceNo : f.org.registrationNo], ['GSTIN', f.org.gstin || 'Not given'], ['PAN', f.org.pan]])}
              {sum('Address and contacts', 1, [['Address', [f.org.addressLine1, f.org.addressLine2, f.org.city, f.org.state, f.org.pincode].filter(Boolean).join(', ')], ['Email', f.org.contactEmail], ['Our invoices go to', f.org.billingEmail || f.adminEmail]])}
              {sum('Organization admin', 2, [['Name', f.adminName], ['Position', f.adminDesignation], ['Mobile', f.adminPhone], ['Email', f.adminEmail]])}
              {sum('Plan', 3, [['Plan', cat.data?.plans.find((p) => p.code === f.planCode)?.label], ['Lower price', ((p) => p && offerText(p))(cat.data?.plans.find((p) => p.code === f.planCode)) || undefined], ['Starts', f.status === 'TRIAL' ? `with ${many(Number(f.trialDays), 'day')} of trial` : 'as a paying account']])}
              {sum('Modules and limits', 4, [['Modules on', String(cat.data?.catalog.filter((c) => on(c.key)).length ?? 0)], ['Different from the plan', (cat.data?.catalog ?? []).filter((c) => on(c.key) !== planOn(c.key)).map((c) => `${c.label} ${on(c.key) ? 'on' : 'off'}`).join(', ')], ['Staff accounts', f.maxSeats || 'As in the plan'], ['Branches', f.maxBranches || 'No limit']])}
              {sum('Agreements', 5, (Object.entries(f.ag) as [AgKind, Ag][]).filter(([, a]) => a.on).map(([k, a]) => [AGREEMENT[k]!, `${a.signedByName}, ${many(Number(a.termMonths), 'month')}`]))}
              <Problem error={create.error} />
              {create.error instanceof ApiError && stepOf(create.error) !== null && <Button type="button" size="sm" variant="ghost" onClick={() => show(stepOf(create.error)!)}>Go to “{STEPS[stepOf(create.error)!]}”</Button>}
            </div>
          )}
          <div className="mt-8 flex justify-between gap-2 border-t border-line pt-5">
            <Button type="button" variant="ghost" onClick={() => (step === 0 ? nav('/hospitals') : show(step - 1))}>{step === 0 ? 'Back to the list' : 'Back'}</Button>
            <Button type="submit" disabled={create.isPending}>{step < 6 ? 'Continue' : create.isPending ? 'Creating…' : 'Create the account'}</Button>
          </div>
        </form>
      </div>
    </div>
  )
}
