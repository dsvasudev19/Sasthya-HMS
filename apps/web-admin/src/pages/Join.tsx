import { AuthCard, CodeInput, isSignInFirst, NewPassword, passwordReady, PasswordInput, Problem, useAct, useLoad } from '@hms/ui-web'
import clsx from 'clsx'
import { useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Button, Field, inputCls } from '../components/ui'
import { api } from '../lib/api'

interface Invite { hospital: string; name: string; roles: string[]; expiresAt: string; contacts: string[]; codeTo: { channel: 'PHONE' | 'EMAIL'; to: string }[] }
const post = <T,>(path: string, body: object) => api<T>(path, { method: 'POST', body: JSON.stringify(body) })
/** The cookie is set by now. Loading the app afresh leaves nothing of whoever used this browser before. */
const enter = () => window.location.assign('/')

/** Accepting an invitation. The page asks which of the two you are; it cannot tell, because saying so would tell anyone who holds the link. */
export default function Join() {
  const token = useLocation().hash.slice(1)
  const link = useLoad(() => post<Invite>('/auth/invites/view', { token }))
  const [mode, setMode] = useState<'new' | 'have'>('new')
  const [notice, setNotice] = useState('')
  if (link.error) return <AuthCard title="This invitation cannot be used"><Problem error={link.error} /><Link to="/login" className="block text-center text-sm font-semibold text-brand-700 hover:underline">Go to sign in</Link></AuthCard>
  if (!link.data) return <AuthCard title="Your invitation"><p role="status" className="text-sm text-muted">Checking the link…</p></AuthCard>
  const i = link.data
  return (
    <AuthCard wide title={`Join ${i.hospital}`} sub={<>{i.name}, you are invited as <b>{i.roles.join(' and ')}</b>, for {i.contacts.join(' and ')}.</>}>
      <div role="radiogroup" aria-label="Do you already use Swasthya?" className="grid grid-cols-2 gap-2">
        {([['new', 'I am new here'], ['have', 'I already use Swasthya']] as const).map(([k, label]) => (
          <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => { setMode(k); setNotice('') }} className={clsx('rounded-xl px-3 py-2.5 text-sm font-semibold ring-1 transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200', mode === k ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-surface')}>{label}</button>
        ))}
      </div>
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
