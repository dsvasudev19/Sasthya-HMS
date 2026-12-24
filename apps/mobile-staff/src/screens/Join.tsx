import { useCallback, useEffect, useState } from 'react'
import { ApiError, useAction } from '@hms/mobile-core'
import { Busy, Button, Chips, Field, Muted, Note, Screen, Title } from '@hms/ui-native'
import { post } from '../core'
import { contact, useSession } from '../session'
import { Brand, CodeStep, NewPassword, passwordReady } from './SignInParts'

interface Invite { hospital: string; name: string; roles: string[]; contacts: string[]; codeTo: { channel: 'PHONE' | 'EMAIL'; to: string }[] }

/** Accepting an invitation. It asks which of the two you are; the server will not say, because that would tell anyone who holds the link. */
export default function Join({ token, onLeave }: { token: string; onLeave: () => void }) {
  const { enter } = useSession()
  const [invite, setInvite] = useState<Invite | null>(null), [bad, setBad] = useState<ApiError | null>(null)
  const [mode, setMode] = useState<'new' | 'have'>('new'), [say, setSay] = useState<string | null>(null)
  const [name, setName] = useState(''), [a, setA] = useState(''), [b, setB] = useState(''), [channel, setChannel] = useState<'PHONE' | 'EMAIL' | null>(null), [sent, setSent] = useState(false), [code, setCode] = useState('')
  const [who, setWho] = useState(''), [password, setPassword] = useState(''), [challenge, setChallenge] = useState<string | null>(null)
  const act = useAction()
  const load = useCallback(() => { setBad(null); post<Invite>('/auth/invites/view', { token }).then((i) => { setInvite(i); setName(i.name); setChannel(i.codeTo[0]?.channel ?? null) }, (e) => setBad(e as ApiError)) }, [token])
  useEffect(load, [load])

  if (challenge) return <CodeStep challenge={challenge} onBack={() => setChallenge(null)} />
  if (bad) return <Screen><Brand><Title>{bad.unreachable ? 'No connection' : 'This invitation cannot be used'}</Title></Brand><Note tone="bad">{bad.message}</Note>{bad.unreachable ? <Button title="Try again" onPress={load} /> : null}<Button title="Go to sign in" kind="ghost" onPress={onLeave} /></Screen>
  if (!invite) return <Screen><Busy label="Checking the invitation" /></Screen>

  const accept = () => act.run(async () => {
    try { await enter(await post('/auth/invites/accept', { token, fullName: name.trim(), password: a, client: 'mobile', ...(invite.codeTo.length ? { channel, code } : {}) })); onLeave() } catch (e) {
      if (e instanceof ApiError && e.code === 'SIGN_IN_TO_ACCEPT') { setMode('have'); setSay(e.message); return }
      throw e
    }
  })
  const join = () => act.run(async () => { const r = await post<{ challenge?: string }>('/auth/invites/join', { token, password, client: 'mobile', ...contact(who) }); if (r.challenge) setChallenge(r.challenge); else { await enter(r); onLeave() } })
  const to = invite.codeTo.find((c) => c.channel === channel)?.to
  return (
    <Screen>
      <Brand><Title>{`Join ${invite.hospital}`}</Title><Muted>{`${invite.name}, you are invited as ${invite.roles.join(' and ')}, for ${invite.contacts.join(' and ')}.`}</Muted></Brand>
      <Chips label="Do you already use Swasthya?" value={mode} options={[{ value: 'new' as const, label: 'I am new here' }, { value: 'have' as const, label: 'I already use it' }]} onChange={(m) => { setMode(m); setSay(null); act.clear() }} />
      {say ? <Note tone="warn">{say}</Note> : null}
      {mode === 'new' ? (
        <>
          <Field label="Your name, as it should appear on records" autoComplete="name" maxLength={100} value={name} onChangeText={setName} />
          {invite.codeTo.length > 1 ? <Chips label="Where should the code go?" value={channel} options={invite.codeTo.map((c) => ({ value: c.channel, label: c.to }))} onChange={(c) => { setChannel(c); setSent(false) }} /> : null}
          {invite.codeTo.length ? <Button small kind="ghost" loading={act.busy === 'code'} title={sent ? `Send the code again to ${to}` : `Send a code to ${to}`} onPress={() => void act.run(async () => { await post('/auth/invites/code', { token, channel }); setSent(true) }, 'code')} /> : null}
          {sent ? <Field label="6-digit code" keyboardType="number-pad" autoComplete="one-time-code" maxLength={6} value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ''))} /> : null}
          <NewPassword value={a} again={b} onChange={setA} onAgain={setB} />
          {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
          <Button title="Create my account and join" loading={act.busy === 'x'} disabled={name.trim().length < 2 || !passwordReady(a, b) || (invite.codeTo.length > 0 && code.length !== 6)} onPress={() => void accept()} />
        </>
      ) : (
        <>
          <Muted>Sign in with your own password to add this hospital. Your other hospitals are not told, and nothing about them changes.</Muted>
          <Field label="Mobile number or email" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" value={who} onChangeText={setWho} />
          <Field label="Password" secureTextEntry autoCapitalize="none" value={password} onChangeText={setPassword} />
          {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
          <Button title="Sign in and join" loading={!!act.busy} disabled={!who.trim() || !password} onPress={() => void join()} />
        </>
      )}
      <Button title="Not now" kind="quiet" onPress={onLeave} />
    </Screen>
  )
}
