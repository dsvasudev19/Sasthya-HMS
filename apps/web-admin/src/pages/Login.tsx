import { AuthCard, CodeInput, PasswordInput, Problem, useAct } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useAuth, type HospitalChoice } from '../auth'
import { Button, Field, inputCls } from '../components/ui'
import { session } from '../lib/api'

export default function Login() {
  const { me, loading, login, completeMfa } = useAuth()
  const [who, setWho] = useState('')
  const [password, setPassword] = useState('')
  const [choices, setChoices] = useState<HospitalChoice[] | null>(null)
  const [challenge, setChallenge] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const act = useAct()
  if (me) return <Navigate to="/" replace />

  const go = (tenantId?: string) => act.run(async () => { const r = await login(who, password, tenantId); if (r && 'challenge' in r) setChallenge(r.challenge); else setChoices(r) })
  const submit = (e: FormEvent) => { e.preventDefault(); void (challenge ? act.run(() => completeMfa(challenge, code)) : go()) }

  if (challenge) return (
    <AuthCard title="Enter your code" sub="Open your authenticator app and type the 6-digit code. Lost your phone? Use one of your recovery codes.">
      <form onSubmit={submit} className="space-y-5">
        <Field label="Code"><CodeInput recovery autoFocus value={code} onChange={setCode} /></Field>
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy || code.length < 6}>{act.busy ? 'Checking…' : 'Verify'}</Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => { setChallenge(null); setCode(''); act.clear() }}>Back</Button>
      </form>
    </AuthCard>
  )
  if (choices) return (
    <AuthCard title="Choose a hospital" sub="Your account belongs to more than one hospital.">
      <div className="space-y-2">
        {choices.map((c) => (
          <button type="button" key={c.tenantId} disabled={act.busy} onClick={() => void go(c.tenantId)} className="w-full rounded-2xl border-2 border-line p-4 text-left transition hover:border-brand-300 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200">
            <p className="font-semibold">{c.name}</p><p className="text-xs capitalize text-muted">{c.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ')}</p>
          </button>
        ))}
      </div>
      <Problem error={act.error} />
      <Button type="button" variant="ghost" className="w-full" onClick={() => setChoices(null)}>Back</Button>
    </AuthCard>
  )
  return (
    <AuthCard title="Sign in to your hospital" sub="Use the mobile number or email on your own account.">
      {!loading && session.wasIdle() && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 ring-1 ring-amber-200"><b>You were signed out because the screen was left unused.</b> This keeps patient records private.</p>}
      <form onSubmit={submit} className="space-y-5">
        <Field label="Mobile number or email"><input className={inputCls} autoComplete="username" value={who} onChange={(e) => setWho(e.target.value)} autoFocus required /></Field>
        <div className="space-y-1.5"><Field label="Password"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <p className="text-right"><Link to="/forgot" className="text-sm font-semibold text-brand-700 hover:underline">Forgot password?</Link></p></div>
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy}>{act.busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
      <p className="text-center text-sm text-muted">New hospital or clinic? <Link to="/signup" className="font-semibold text-brand-700 hover:underline">Start a free 30-day trial</Link></p>
    </AuthCard>
  )
}
