import { AuthCard, CodeInput, PasswordInput, Problem, useAct } from '@hms/ui-web'
import { ClipboardList, Receipt, ScanLine } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useAuth, type HospitalChoice } from '../auth'
import AuthAside from '../components/AuthAside'
import { Button, Field, inputCls } from '../components/ui'
import { session } from '../lib/api'

const linkCls = 'rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200'
const aside = (
  <AuthAside title="The hospital’s day, in one place." points={[
    { icon: <ScanLine size={18} />, title: 'Front desk', text: 'Register, give a token and take the fee on one screen.' },
    { icon: <ClipboardList size={18} />, title: 'Doctors and nurses', text: 'The line of patients, their history and allergies, and the prescription, on one page.' },
    { icon: <Receipt size={18} />, title: 'Billing, pharmacy and laboratory', text: 'Every charge, medicine and test is kept with the patient’s record.' },
  ]} />
)

export default function Login() {
  const { me, loading, login, completeMfa } = useAuth()
  const [who, setWho] = useState(''), [password, setPassword] = useState('')
  const [choices, setChoices] = useState<HospitalChoice[] | null>(null)
  const [challenge, setChallenge] = useState<string | null>(null), [code, setCode] = useState('')
  const act = useAct()
  if (me) return <Navigate to="/" replace />

  const go = (tenantId?: string) => act.run(async () => { const r = await login(who, password, tenantId); if (r && 'challenge' in r) setChallenge(r.challenge); else setChoices(r) })
  const submit = (e: FormEvent) => { e.preventDefault(); void (challenge ? act.run(() => completeMfa(challenge, code)) : go()) }

  if (challenge) return (
    <AuthCard aside={aside} title="Enter your code" sub="Open your authenticator app and type the 6-digit code. If you have lost your phone, use one of your recovery codes.">
      <form onSubmit={submit} className="space-y-5">
        <Field label="Code"><CodeInput recovery autoFocus value={code} onChange={setCode} /></Field>
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy || code.length < 6}>{act.busy ? 'Checking…' : 'Sign in'}</Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => { setChallenge(null); setCode(''); act.clear() }}>Back</Button>
      </form>
    </AuthCard>
  )
  if (choices) return (
    <AuthCard aside={aside} title="Choose a hospital" sub="Your account belongs to more than one.">
      <div className="space-y-2">
        {choices.map((c, i) => (
          <button type="button" key={c.tenantId} autoFocus={i === 0} disabled={act.busy} onClick={() => void go(c.tenantId)} className="w-full rounded-2xl border-2 border-line p-4 text-left outline-none transition hover:border-brand-300 focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-60">
            <p className="font-semibold">{c.name}</p><p className="text-xs text-muted">{c.roles.map((r) => { const w = r.toLowerCase().replace(/_/g, ' '); return w[0]!.toUpperCase() + w.slice(1) }).join(', ')}</p>
          </button>
        ))}
      </div>
      <Problem error={act.error} />
      <Button type="button" variant="ghost" className="w-full" onClick={() => setChoices(null)}>Back</Button>
    </AuthCard>
  )
  return (
    <AuthCard aside={aside} title="Sign in" sub="Use the mobile number or email of your own account.">
      {!loading && session.wasIdle() && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200"><b>You were signed out because the screen was left unused.</b> This keeps patient records private.</p>}
      <form onSubmit={submit} className="space-y-5">
        <Field label="Mobile number or email"><input className={inputCls} autoComplete="username" value={who} onChange={(e) => setWho(e.target.value)} autoFocus required /></Field>
        <div className="space-y-1.5"><Field label="Password"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <p className="text-right text-sm"><Link to="/forgot" className={linkCls}>Forgot your password?</Link></p></div>
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy}>{act.busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
      <p className="border-t border-line pt-4 text-center text-sm text-muted">New hospital, clinic or pharmacy? <Link to="/signup" className={linkCls}>Start a free trial</Link></p>
    </AuthCard>
  )
}
