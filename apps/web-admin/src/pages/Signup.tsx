import { AuthCard, CodeInput, PASSWORD_HINT, PasswordInput, Problem, useAct, useLoad } from '@hms/ui-web'
import clsx from 'clsx'
import { Building2, Pill, Stethoscope } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useAuth, type Me } from '../auth'
import AuthAside from '../components/AuthAside'
import { Button, Field, inputCls } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import { confirmProblems, detailProblems, planLine, type Kind, type Plan, type SignupForm } from '../lib/signup'

const KINDS: { value: Kind; label: string; text: string; icon: typeof Pill }[] = [
  { value: 'CLINIC', label: 'Clinic', text: 'You see patients yourself', icon: Stethoscope },
  { value: 'HOSPITAL', label: 'Hospital', text: 'Several doctors and staff', icon: Building2 },
  { value: 'PHARMACY', label: 'Pharmacy', text: 'A medicine shop only', icon: Pill },
]
const linkCls = 'rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200'
type Options = { emailCodes: boolean; signUp: 'OPEN' | 'CLOSED' | 'NO_CODES'; trialDays: number; warningDays: number; plans: Plan[] }

/** Opening an account in two short steps: who you are, then the code and a password. What was typed stays when a step is refused. */
export default function Signup() {
  const { me, apply, completeMfa } = useAuth()
  const opt = useLoad(() => api<Options>('/auth/options')), act = useAct(), form = useRef<HTMLFormElement>(null)
  const [f, setF] = useState<SignupForm>({ hospitalName: '', kind: 'CLINIC', ownerName: '', email: '', phone: '', planCode: 'STARTER', code: '', emailCode: '', password: '' })
  const [step, setStep] = useState<'details' | 'confirm' | 'second'>('details'), [tried, setTried] = useState(false), [plans, setPlans] = useState(false), [again, setAgain] = useState(false)
  const [challenge, setChallenge] = useState(''), [second, setSecond] = useState('')
  if (me) return <Navigate to="/" replace />

  const days = opt.data?.trialDays, withEmail = !!opt.data?.emailCodes // an address nobody can confirm is not asked for
  const aside = (
    <AuthAside title="See your first patient today." points={[
      { title: 'Confirm your mobile number', text: 'You sign in with it, and it is how you get back in if you forget your password.' },
      { title: f.kind === 'PHARMACY' ? 'Add your shop’s details and stock' : 'Add your details, doctors and fees', text: 'A short list on your first page takes you through it. The details are printed on your bills.' },
      { title: f.kind === 'PHARMACY' ? 'Make your first sale' : 'Check in your first patient', text: f.kind === 'PHARMACY' ? 'Sell at the counter and print the bill.' : 'Token and bill on one screen, then the prescription in the consulting room.' },
    ]} foot="Your records are kept apart from those of every other hospital. Nobody else’s staff can see them." />
  )
  const set = (p: Partial<SignupForm>) => setF((x) => ({ ...x, ...p }))
  const wrong = step === 'details' ? detailProblems(f) : step === 'confirm' ? confirmProblems(f) : {}
  const err = (k: keyof SignupForm) => (tried ? wrong[k] ?? null : null)
  const toWrong = () => { setTried(true); requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()) }

  const sendCode = async () => {
    const r = await api<{ devCode?: string }>('/patient/otp/request', { method: 'POST', body: JSON.stringify({ phone: f.phone }) })
    if (withEmail && f.email) await api('/auth/signup/email-code', { method: 'POST', body: JSON.stringify({ email: f.email }) })
    set({ code: r.devCode ?? '', emailCode: '' }) // devCode only ever comes in development
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (Object.keys(wrong).length) return toWrong()
    setTried(false); setAgain(false)
    void act.run(async () => {
      if (step === 'details') { await sendCode(); return setStep('confirm') }
      if (step === 'second') return completeMfa(challenge, second)
      const r = await api<(Me & { token: string }) | { mfaRequired: true; challenge: string }>('/signup', { method: 'POST', body: JSON.stringify({ ...f, hospitalName: f.hospitalName.trim(), ownerName: f.ownerName.trim(), email: withEmail && f.email ? f.email : undefined, emailCode: withEmail && f.email && f.emailCode ? f.emailCode : undefined }) })
      if ('mfaRequired' in r) { setChallenge(r.challenge); setStep('second') } else apply(r)
    })
  }
  const foot = <p className="border-t border-line pt-4 text-center text-sm text-muted">Already have an account? <Link to="/login" className={linkCls}>Sign in</Link></p>

  if (!opt.data) return <AuthCard aside={aside} title="Start a free trial">{opt.error ? <Problem error={opt.error} retry={() => void opt.reload()} /> : <p role="status" className="text-sm text-muted">Loading…</p>}{foot}</AuthCard>
  if (opt.data.signUp !== 'OPEN') return <AuthCard aside={aside} title="Sign-up is closed for now" sub={opt.data.signUp === 'CLOSED' ? 'New accounts are paused at the moment. Please try again later, or ask Swasthya to open one for you.' : 'A new account needs a code by SMS, and messages are not connected on this installation yet. Swasthya can open the account for you instead.'}>{foot}</AuthCard>

  const chosen = opt.data.plans.find((p) => p.code === f.planCode)!, plan = planLine(chosen)
  return (
    <AuthCard wide aside={aside} title={step === 'details' ? `Try it free for ${days} days` : step === 'confirm' ? 'Confirm it is you' : 'Enter your code'}
      sub={step === 'details' ? 'Every module is open during the trial. No card is needed.' : step === 'confirm' ? <>We sent a 6-digit code to <b>{f.phone}</b>{withEmail && f.email ? <> and another to <b>{f.email}</b></> : null}. It works for 5 minutes.</> : 'This number already has an account with two-step sign-in. Type the code from your authenticator app.'}>
      <form ref={form} onSubmit={submit} noValidate className="space-y-4">
        {step === 'details' && (
          <>
            <Field label="What do you run?" group>
              <div role="radiogroup" aria-label="What do you run?" className="grid gap-2 sm:grid-cols-3">{KINDS.map((k) => { const Icon = k.icon, on = f.kind === k.value; return (
                <button key={k.value} type="button" role="radio" aria-checked={on} onClick={() => set({ kind: k.value })} className={clsx('flex items-center gap-3 rounded-xl border-2 p-3 text-left outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200 sm:block', on ? 'border-brand-600 bg-brand-50' : 'border-line hover:border-brand-300')}><Icon size={18} className={on ? 'text-brand-700' : 'text-muted'} aria-hidden /><span className="sm:mt-1.5 sm:block"><span className="block text-sm font-semibold">{k.label}</span><span className="block text-xs text-muted">{k.text}</span></span></button>
              ) })}</div>
            </Field>
            <Field label={f.kind === 'HOSPITAL' ? 'Name of the hospital' : f.kind === 'CLINIC' ? 'Name of the clinic' : 'Name of the pharmacy'} required error={err('hospitalName')}><input className={inputCls} autoComplete="organization" value={f.hospitalName} maxLength={100} onChange={(e) => set({ hospitalName: e.target.value })} autoFocus aria-invalid={!!err('hospitalName')} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Your name" required error={err('ownerName')}><input className={inputCls} autoComplete="name" value={f.ownerName} maxLength={100} onChange={(e) => set({ ownerName: e.target.value })} aria-invalid={!!err('ownerName')} /></Field>
              <Field label="Your mobile number" required error={err('phone')} hint="You sign in with this."><input className={inputCls} inputMode="numeric" autoComplete="tel-national" value={f.phone} onChange={(e) => set({ phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} aria-invalid={!!err('phone')} /></Field>
            </div>
            {withEmail && <Field label="Your email (optional)" error={err('email')} hint="To sign in with as well."><input className={inputCls} type="email" autoComplete="email" value={f.email} onChange={(e) => set({ email: e.target.value.trim() })} aria-invalid={!!err('email')} /></Field>}
            <div className="rounded-xl bg-surface p-3.5 text-sm ring-1 ring-line">
              <div className="flex items-start justify-between gap-3"><p><span className="text-muted">After the trial:</span> <b>{chosen.label}</b>, {plan.price} before GST</p><button type="button" aria-expanded={plans} onClick={() => setPlans((v) => !v)} className={linkCls}>{plans ? 'Close' : 'Change'}</button></div>
              {plans && <div role="radiogroup" aria-label="Plan after the trial" className="mt-3 space-y-2">{opt.data.plans.map((p) => { const l = planLine(p), on = p.code === f.planCode; return (
                <button key={p.code} type="button" role="radio" aria-checked={on} onClick={() => set({ planCode: p.code })} className={clsx('block w-full rounded-xl border-2 bg-white p-3 text-left outline-none focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'border-brand-600' : 'border-line hover:border-brand-300')}><span className="flex justify-between gap-3 font-semibold"><span>{p.label}</span><span>{l.price}</span></span><span className="mt-0.5 block text-xs text-muted">{l.holds}</span></button>
              ) })}</div>}
              {chosen.offer && <p className="mt-1.5 text-xs text-muted">{chosen.offer.months === 1 ? 'That month begins' : `The ${chosen.offer.months} months begin`} when the free trial ends{chosen.offer.billing === 'UPFRONT' && ', with one invoice for all of it'}.{chosen.offer.openUntil && ` For hospitals that sign up or choose this plan by ${fmtDate(chosen.offer.openUntil)}.`}</p>}
              <p className="mt-1.5 text-xs text-muted">You can change it at any time. A reminder shows {opt.data.warningDays} days before the trial ends.</p>
            </div>
          </>
        )}
        {step === 'confirm' && (
          <>
            <Field label="Code sent to your phone" required error={err('code')}><CodeInput value={f.code} onChange={(code) => set({ code })} autoFocus /></Field>
            {withEmail && f.email && <Field label="Code sent to your email (leave it empty to add the email later)" error={err('emailCode')}><CodeInput value={f.emailCode} onChange={(emailCode) => set({ emailCode })} /></Field>}
            <Field label="Choose a password" required error={err('password')} hint={PASSWORD_HINT}><PasswordInput autoComplete="new-password" maxLength={128} value={f.password} onChange={(e) => set({ password: e.target.value })} aria-invalid={!!err('password')} /></Field>
            <p className="text-xs text-muted">Already use Swasthya at another hospital with this number? Type the password you have now, and this one is added to your account.</p>
          </>
        )}
        {step === 'second' && <Field label="Code from your authenticator app"><CodeInput recovery autoFocus value={second} onChange={setSecond} /></Field>}
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy || (step === 'second' && second.length < 6)}>{act.busy ? 'Please wait…' : step === 'details' ? 'Send me the code' : step === 'confirm' ? 'Open my account' : 'Finish signing in'}</Button>
        {step === 'confirm' && <div className="flex flex-wrap justify-between gap-2 text-sm"><button type="button" className={linkCls} onClick={() => { setStep('details'); act.clear() }}>Change the number or details</button><button type="button" className={linkCls} disabled={act.busy} onClick={() => void act.run(async () => { await sendCode(); setAgain(true) })}>Send the code again</button></div>}
        {again && !act.error && <p role="status" className="text-sm text-muted">A new code is on its way. The earlier one no longer works.</p>}
      </form>
      {foot}
    </AuthCard>
  )
}
