import { AuthCard, Button, CodeInput, Field, ForgotForm, inputCls, PasswordInput, Problem, useAct } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'

export default function Login() {
  const { me, login, completeMfa } = useAuth()
  const act = useAct()
  const [who, setWho] = useState(''), [password, setPassword] = useState(''), [challenge, setChallenge] = useState<string | null>(null), [code, setCode] = useState(''), [forgot, setForgot] = useState(false)
  if (me) return <Navigate to="/" replace />
  const submit = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { if (challenge) return completeMfa(challenge, code); const r = await login(who, password); if (r) { setPassword(''); setChallenge(r.challenge) } }) }
  if (forgot) return <AuthCard title="Choose a new password" sub="We send a code to the number or email you sign in with."><ForgotForm api={api} onDone={null} /><Button type="button" variant="ghost" className="w-full" onClick={() => setForgot(false)}>Back to sign in</Button></AuthCard>
  return (
    <AuthCard title={challenge ? 'Enter your code' : 'Platform sign in'} sub={challenge ? 'Open your authenticator app and type the 6-digit code, or use a recovery code.' : 'For Swasthya operators only.'}>
      <form onSubmit={submit} className="space-y-5">
        {challenge ? <Field label="Code"><CodeInput recovery autoFocus value={code} onChange={setCode} /></Field> : (
          <>
            <Field label="Email or mobile number"><input className={inputCls} autoComplete="username" value={who} onChange={(e) => setWho(e.target.value)} autoFocus required /></Field>
            <Field label="Password"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          </>
        )}
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy || (!!challenge && code.length < 6)}>{act.busy ? 'Checking…' : challenge ? 'Verify' : 'Sign in'}</Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => { act.clear(); if (challenge) { setChallenge(null); setCode('') } else setForgot(true) }}>{challenge ? 'Back' : 'Forgot password?'}</Button>
      </form>
    </AuthCard>
  )
}
