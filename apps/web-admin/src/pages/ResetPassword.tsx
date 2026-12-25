import { AuthCard, NewPassword, passwordReady, Problem, useAct, useLoad } from '@hms/ui-web'
import { useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import ButtonLink from '../components/ButtonLink'
import { Button } from '../components/ui'
import { api } from '../lib/api'

/** Opened from a link that a hospital admin or Swasthya support started. The secret is after the #, so it is never sent as part of an address. */
export default function ResetPassword() {
  const token = useLocation().hash.slice(1)
  const link = useLoad(() => api<{ account: string }>('/auth/password/link/view', { method: 'POST', body: JSON.stringify({ token }) }))
  const act = useAct()
  const [f, setF] = useState({ next: '', again: '' })
  const [done, setDone] = useState(false)
  const submit = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await api('/auth/password/link/use', { method: 'POST', body: JSON.stringify({ token, newPassword: f.next }) }); setDone(true) }) }
  const signIn = <ButtonLink to="/login" className="w-full">Go to sign in</ButtonLink>
  if (done) return <AuthCard title="Password changed" sub="Every device was signed out. If you use two-step sign-in, you still need your code.">{signIn}</AuthCard>
  if (link.error) return <AuthCard title="This link cannot be used"><Problem error={link.error} /><p className="text-sm text-muted">A reset link works once and for a short time. Ask the person who sent it for a new one.</p>{signIn}</AuthCard>
  if (!link.data) return <AuthCard title="Choose a new password"><p role="status" className="text-sm text-muted">Checking the link…</p></AuthCard>
  return (
    <AuthCard title="Choose a new password" sub={<>For the account <b>{link.data.account}</b>. Nobody else will see it.</>}>
      <form onSubmit={submit} className="space-y-4">
        <NewPassword value={f.next} again={f.again} onChange={(next, again) => setF({ next, again })} autoFocus />
        <Problem error={act.error} />
        <Button type="submit" className="w-full" disabled={act.busy || !passwordReady(f.next, f.again)}>{act.busy ? 'Saving…' : 'Change my password'}</Button>
      </form>
    </AuthCard>
  )
}
