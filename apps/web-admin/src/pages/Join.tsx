import { AuthCard, CodeInput, isSignInFirst, NewPassword, passwordReady, PasswordInput, Problem, useAct, useLoad } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import AuthAside from '../components/AuthAside'
import ButtonLink from '../components/ButtonLink'
import Choice from '../components/Choice'
import { Button, Field, inputCls } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'

interface Invite { hospital: string; name: string; roles: string[]; expiresAt: string; contacts: string[]; codeTo: { channel: 'PHONE' | 'EMAIL'; to: string }[] }
/** The server answered, so trying again would not help. */
const isRefusal = (e: unknown) => ((e as { status?: number }).status ?? 500) < 500
const post = <T,>(path: string, body: object) => api<T>(path, { method: 'POST', body: JSON.stringify(body) })
/** The cookie is set by now. Loading the app afresh leaves nothing of whoever used this browser before. */
const enter = () => window.location.assign('/')

/** Accepting an invitation. The page asks which of the two you are; it cannot tell, because saying so would tell anyone who holds the link. */
export default function Join() {
  const token = useLocation().hash.slice(1)
  const link = useLoad(() => post<Invite>('/auth/invites/view', { token }))
  const [mode, setMode] = useState<'new' | 'have'>('new')
  const [notice, setNotice] = useState('')
  if (link.error) return <AuthCard title="This invitation cannot be used"><Problem error={link.error} retry={isRefusal(link.error) ? undefined : () => void link.reload()} /><p className="text-sm text-muted">Invitations work once and for a few days. Ask the person who invited you to send a new one.</p><ButtonLink to="/login" variant="ghost" className="w-full">Go to sign in</ButtonLink></AuthCard>
  if (!link.data) return <AuthCard title="Your invitation"><p role="status" className="text-sm text-muted">Checking the link…</p></AuthCard>
  const i = link.data
  const aside = (
    <AuthAside title={`Welcome to ${i.hospital}.`} points={[
      { title: 'Make your own sign-in', text: 'Your number or email and a password only you know. Nobody at the hospital can see it.' },
      { title: 'Your first page is your work', text: 'You see the patients, tests, medicines or bills of your role, and nothing else.' },
      { title: 'What you do carries your name', text: 'So never share your sign-in, and lock the screen when you step away.' },
    ]} />
  )
  return (
    <AuthCard wide aside={aside} title={`Join ${i.hospital}`} sub={<>{i.name}, you are invited as <b>{i.roles.join(' and ')}</b>, with {i.contacts.join(' and ')}. The invitation works until {fmtDate(i.expiresAt)}.</>}>
      <Choice label="Do you already use Swasthya?" value={mode} onChange={(k) => { if (k) { setMode(k); setNotice('') } }} options={[{ value: 'new', label: 'I am new here' }, { value: 'have', label: 'I already use Swasthya' }]} />
      {notice && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">{notice}</p>}
      {mode === 'new' ? <NewPerson invite={i} token={token} onHasAccount={(m) => { setMode('have'); setNotice(m) }} /> : <ExistingPerson token={token} />}
    </AuthCard>
  )
}

function NewPerson({ invite, token, onHasAccount }: { invite: Invite; token: string; onHasAccount: (message: string) => void }) {
  const act = useAct()
  const [f, setF] = useState({ fullName: invite.name, next: '', again: '', code: '' })
  const [channel, setChannel] = useState(invite.codeTo[0]?.channel ?? null)
  const [sent, setSent] = useState(false)
  const needsCode = invite.codeTo.length > 0
  const sendCode = () => act.run(async () => { await post('/auth/invites/code', { token, channel }); setSent(true) })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void act.run(async () => {
      try { await post('/auth/invites/accept', { token, fullName: f.fullName, password: f.next, ...(needsCode ? { channel, code: f.code } : {}) }); enter() } catch (err) { if (isSignInFirst(err)) return onHasAccount((err as Error).message); throw err }
    })
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Your name, as it should appear on records"><input className={inputCls} autoComplete="name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} required minLength={2} maxLength={100} /></Field>
      {needsCode && (
        <fieldset className="space-y-3 rounded-xl p-3 ring-1 ring-line">
          <legend className="px-1 text-sm font-medium">Show that this {channel === 'EMAIL' ? 'email' : 'number'} is yours</legend>
          {invite.codeTo.length > 1 && <div className="flex flex-wrap gap-4 text-sm">{invite.codeTo.map((c) => <label key={c.channel} className="flex items-center gap-2"><input type="radio" name="channel" checked={channel === c.channel} onChange={() => { setChannel(c.channel); setSent(false) }} />{c.to}</label>)}</div>}
          <p className="text-xs text-muted">You will sign in with {invite.codeTo.find((c) => c.channel === channel)?.to}.</p>
          {sent && <Field label="6-digit code"><CodeInput value={f.code} onChange={(code) => setF({ ...f, code })} autoFocus /></Field>}
          <Button type="button" variant="ghost" className="w-full" disabled={act.busy} onClick={() => void sendCode()}>{sent ? 'Send it again' : 'Send me a code'}</Button>
        </fieldset>
      )}
      <NewPassword value={f.next} again={f.again} onChange={(next, again) => setF({ ...f, next, again })} />
      <Problem error={act.error} />
      <Button type="submit" className="w-full" disabled={act.busy || f.fullName.trim().length < 2 || !passwordReady(f.next, f.again) || (needsCode && f.code.length !== 6)}>{act.busy ? 'Please wait…' : 'Create my account and join'}</Button>
    </form>
  )
}

function ExistingPerson({ token }: { token: string }) {
  const act = useAct()
  const [who, setWho] = useState(''), [password, setPassword] = useState(''), [challenge, setChallenge] = useState<string | null>(null), [code, setCode] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void act.run(async () => {
      if (challenge) { await post('/auth/login/mfa', { challenge, code }); return enter() }
      const r = await post<{ challenge?: string }>('/auth/invites/join', { token, password, ...(who.includes('@') ? { email: who.trim().toLowerCase() } : { phone: who.trim() }) })
      if (r.challenge) setChallenge(r.challenge); else enter()
    })
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {challenge ? <Field label="Code from your authenticator app"><CodeInput recovery autoFocus value={code} onChange={setCode} /></Field> : (
        <>
          <p className="text-sm text-muted">Sign in with your own password to add this hospital to your account. Your other hospitals are not told, and nothing about them changes.</p>
          <Field label="Mobile number or email"><input className={inputCls} autoComplete="username" value={who} onChange={(e) => setWho(e.target.value)} required /></Field>
          <Field label="Password"><PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
        </>
      )}
      <Problem error={act.error} />
      <Button type="submit" className="w-full" disabled={act.busy || (challenge ? code.length < 6 : !who || !password)}>{act.busy ? 'Checking…' : 'Sign in and join'}</Button>
      <p className="text-center text-sm"><Link to="/forgot" target="_blank" className="font-semibold text-brand-700 hover:underline">Forgot password?</Link></p>
    </form>
  )
}
