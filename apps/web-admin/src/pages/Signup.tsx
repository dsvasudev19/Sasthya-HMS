import { CodeInput, PASSWORD_HINT, PasswordInput, useLoad } from '@hms/ui-web'
import { HeartPulse } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useAuth, type Me } from '../auth'
import Select from '../components/Select'
import { Button, Field, inputCls } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'

type Code = 'PAY_PER_PATIENT' | 'STARTER' | 'UNLIMITED'
interface Offer { pricePaise: number; monthlyPaise: number; months: number; billing: 'MONTHLY' | 'UPFRONT'; openUntil: string | null }
interface PlanInfo { code: Code; label: string; monthlyPaise: number; perPatientPaise: number; seats: number; offer: Offer | null }
interface Plans { gstPercent: number; trialDays: number; plans: PlanInfo[] }
const HAS: Record<Code, string> = { PAY_PER_PATIENT: 'Registration, visits and billing', STARTER: 'Pharmacy, lab and messages', UNLIMITED: 'Every module' }
const perMonth = (p: PlanInfo) => `${rupees(p.monthlyPaise)} a month`
const first = (o: Offer) => (o.months === 1 ? 'the first month' : `the first ${o.months} months`)
const price = (p: PlanInfo) => p.offer ? (p.offer.billing === 'UPFRONT' ? `${rupees(p.offer.pricePaise)} for ${first(p.offer)}, then ${perMonth(p)}` : `${rupees(p.offer.monthlyPaise)} a month for ${first(p.offer)}, then ${perMonth(p)}`) : p.monthlyPaise ? perMonth(p) : `${rupees(p.perPatientPaise)} for each new patient, once`
const gives = (p: PlanInfo) => `${HAS[p.code]}. ${p.seats >= 1000 ? 'Any number of staff.' : `Up to ${p.seats} staff.`}`
/** One short line in the list; the whole of it is under the box once the plan is chosen. */
const hint = (p: PlanInfo) => (p.offer ? price(p).replace(/ a month$/, '') : price(p))

export default function Signup() {
  const { me, apply, completeMfa } = useAuth()
  const opt = useLoad(() => api<{ codes: boolean; emailCodes: boolean }>('/auth/options'))
  const plans = useLoad(() => api<Plans>('/public/plans'))
  const withEmail = !!opt.data?.emailCodes // an address nobody can confirm is not asked for
  const [challenge, setChallenge] = useState<string | null>(null)
  const [second, setSecond] = useState('')
  const [f, setF] = useState({ hospitalName: '', kind: 'HOSPITAL' as 'HOSPITAL' | 'CLINIC' | 'PHARMACY', ownerName: '', email: '', phone: '', planCode: 'STARTER' as Code, code: '', emailCode: '', password: '' })
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = plans.data?.plans.find((p) => p.code === f.planCode), offer = chosen?.offer, gst = plans.data?.gstPercent
  if (me) return <Navigate to="/" replace />

  const sendCode = async () => {
    setBusy(true); setError('')
    try {
      const r = await api<{ devCode?: string }>('/patient/otp/request', { method: 'POST', body: JSON.stringify({ phone: f.phone }) })
      if (withEmail && f.email) await api('/auth/signup/email-code', { method: 'POST', body: JSON.stringify({ email: f.email }) })
      setSent(true)
      if (r.devCode) setF((x) => ({ ...x, code: r.devCode! })) // development only
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!sent) return sendCode()
    setBusy(true); setError('')
    try {
      if (challenge) return await completeMfa(challenge, second)
      const r = await api<(Me & { token: string }) | { mfaRequired: true; challenge: string }>('/signup', { method: 'POST', body: JSON.stringify({ ...f, email: withEmail && f.email ? f.email : undefined, emailCode: withEmail && f.email && f.emailCode ? f.emailCode : undefined }) })
      if ('mfaRequired' in r) setChallenge(r.challenge); else apply(r)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  const ready = !!plans.data && f.hospitalName.length >= 3 && f.ownerName.length >= 2 && (!f.email || f.email.includes('@')) && f.phone.length === 10

  return (
    <div className="h-full min-h-screen overflow-auto bg-gradient-to-br from-[#0b1a33] via-[#10294f] to-[#0d4a4b] p-4">
      <form onSubmit={submit} className="mx-auto my-6 w-full max-w-md space-y-4 rounded-2xl bg-white p-8 shadow-2xl ring-1 ring-white/10">
        <div className="flex items-center gap-2 text-2xl"><HeartPulse className="text-brand-800" size={28} strokeWidth={2.5} /><span className="font-bold tracking-tight text-ink">Swasthya</span></div>
        <div><h1 className="text-xl font-semibold">Start your free {plans.data?.trialDays ?? 30}-day trial</h1><p className="mt-1 text-sm text-muted">Every feature unlocked. No card needed.</p></div>
        <Field label="Hospital or clinic name"><input className={inputCls} value={f.hospitalName} onChange={(e) => setF({ ...f, hospitalName: e.target.value })} disabled={sent} autoFocus /></Field>
        <Field label="We are a"><Select value={f.kind} onChange={(v) => setF({ ...f, kind: v })} disabled={sent} options={[{ value: 'HOSPITAL', label: 'Hospital (several staff)' }, { value: 'CLINIC', label: 'Clinic (a doctor on their own)' }, { value: 'PHARMACY', label: 'Medical store / pharmacy only' }]} /></Field>
        <Field label="Your name"><input className={inputCls} value={f.ownerName} onChange={(e) => setF({ ...f, ownerName: e.target.value })} disabled={sent} /></Field>
        {withEmail && <Field label="Your email (optional, to sign in with as well)"><input className={inputCls} type="email" autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value.trim() })} disabled={sent} /></Field>}
        <Field label="Your mobile number (you sign in with this)"><input className={inputCls} inputMode="numeric" maxLength={10} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, '') })} disabled={sent} /></Field>
        {plans.data ? (
          <Field label="Plan after the trial" hint={chosen && (
            <>{gives(chosen)} {price(chosen)}.{offer && ` ${offer.months === 1 ? 'That month begins' : `The ${offer.months} months begin`} when the free trial ends${offer.billing === 'UPFRONT' ? ', with one invoice for all of it' : ''}.`}{offer?.openUntil && ` For hospitals that sign up or choose this plan by ${fmtDate(offer.openUntil)}.`} {gst ? `Prices are before ${gst}% GST. ` : ''}You can change the plan during the trial.</>
          )}><Select value={f.planCode} onChange={(v) => setF({ ...f, planCode: v })} disabled={sent} options={plans.data.plans.map((p) => ({ value: p.code, label: p.label, hint: hint(p) }))} /></Field>
        ) : plans.error ? <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">The plans could not be loaded.<button type="button" className="font-semibold underline underline-offset-2" onClick={plans.reload}>Try again</button></p> : <p role="status" className="text-sm text-muted">Loading the plans…</p>}
        {sent && (
          <>
            <Field label="Code sent to your phone"><input className={inputCls} inputMode="numeric" maxLength={6} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} /></Field>
            {withEmail && f.email && <Field label="Code sent to your email (leave it empty to add the email later)"><input className={inputCls} inputMode="numeric" maxLength={6} value={f.emailCode} onChange={(e) => setF({ ...f, emailCode: e.target.value.replace(/\D/g, '') })} /></Field>}
            <Field label="Choose a password"><PasswordInput autoComplete="new-password" minLength={8} maxLength={128} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
            <p className="text-xs text-muted">{PASSWORD_HINT} If you already have a Swasthya account, type its password.</p>
          </>
        )}
        {challenge && <Field label="Code from your authenticator app"><CodeInput recovery autoFocus value={second} onChange={setSecond} /></Field>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button type="submit" className="w-full" disabled={!ready || busy || (challenge ? second.length < 6 : sent && (f.code.length !== 6 || f.password.length < 8))}>{busy ? 'Please wait…' : challenge ? 'Finish signing in' : sent ? 'Create my hospital' : 'Send verification code'}</Button>
        <p className="text-center text-sm text-muted">Already registered? <Link to="/login" className="font-semibold text-brand-700 hover:underline">Sign in</Link></p>
      </form>
    </div>
  )
}
