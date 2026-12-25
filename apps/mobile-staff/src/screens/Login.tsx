import { useEffect, useState } from 'react'
import { useAction } from '@hms/mobile-core'
import { Button, Field, LinkRow, Muted, Note, Screen, Title } from '@hms/ui-native'
import { inviteToken } from '../access'
import { post } from '../core'
import { contact, useSession } from '../session'
import type { HospitalChoice } from '../types'
import Join from './Join'
import { Brand, CodeStep, NewPassword, passwordReady } from './SignInParts'

type At = { at: 'in' } | { at: 'choose'; list: HospitalChoice[] } | { at: 'code'; challenge: string } | { at: 'forgot' } | { at: 'invite'; token: string | null }

export default function Login({ invite, onInviteDone }: { invite: string | null; onInviteDone: () => void }) {
  const { signIn, notice } = useSession()
  const [at, setAt] = useState<At>({ at: 'in' })
  const [who, setWho] = useState(''), [password, setPassword] = useState(''), [see, setSee] = useState(false)
  const act = useAction()
  useEffect(() => { if (invite) setAt({ at: 'invite', token: invite }) }, [invite])
  const back = () => { act.clear(); setPassword(''); setAt({ at: 'in' }); onInviteDone() }
  const go = (tenantId?: string) => act.run(async () => {
    const step = await signIn(who, password, tenantId)
    if (step && 'choose' in step) setAt({ at: 'choose', list: step.choose })
    else if (step) setAt({ at: 'code', challenge: step.challenge })
  })

  if (at.at === 'code') return <CodeStep challenge={at.challenge} onBack={back} />
  if (at.at === 'forgot') return <Forgot start={who} onDone={back} />
  if (at.at === 'invite') return at.token ? <Join key={at.token} token={at.token} onLeave={back} /> : <PasteInvite onToken={(token) => setAt({ at: 'invite', token })} onLeave={back} />
  if (at.at === 'choose') return (
    <Screen>
      <Brand><Title>Where are you working today?</Title><Muted>You work at more than one hospital. Their patients and records stay apart.</Muted></Brand>
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      {at.list.map((c) => <LinkRow key={c.tenantId} icon="business" title={c.name} sub={c.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ')} onPress={() => void go(c.tenantId)} />)}
      <Button title="Back" kind="quiet" onPress={back} />
    </Screen>
  )
  return (
    <Screen>
      <Brand><Title>Sign in</Title><Muted>With the mobile number or email your hospital has for you.</Muted></Brand>
      {notice ? <Note tone="info">{notice}</Note> : null}
      <Field label="Mobile number or email" autoCapitalize="none" autoCorrect={false} autoComplete="username" keyboardType="email-address" textContentType="username" value={who} onChangeText={setWho} />
      <Field label="Password" secureTextEntry={!see} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password" value={password} onChangeText={setPassword} onSubmitEditing={() => { if (who.trim() && password) void go() }} />
      <Button small kind="quiet" icon={see ? 'eye-off' : 'eye'} title={see ? 'Hide password' : 'Show password'} onPress={() => setSee(!see)} />
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Button title="Sign in" loading={!!act.busy} disabled={!who.trim() || !password} onPress={() => void go()} />
      <Button title="Forgot password?" kind="quiet" onPress={() => { act.clear(); setAt({ at: 'forgot' }) }} />
      <Button title="I have an invitation" kind="quiet" onPress={() => { act.clear(); setAt({ at: 'invite', token: null }) }} />
    </Screen>
  )
}

function Forgot({ start, onDone }: { start: string; onDone: () => void }) {
  const act = useAction()
  const [who, setWho] = useState(start), [sent, setSent] = useState(false), [code, setCode] = useState(''), [a, setA] = useState(''), [b, setB] = useState(''), [done, setDone] = useState(false)
  const send = () => act.run(async () => { await post('/auth/password/forgot', contact(who)); setSent(true) })
  const save = () => act.run(async () => { await post('/auth/password/forgot/confirm', { ...contact(who), code, newPassword: a }); setDone(true) })
  if (done) return <Screen><Brand><Title>Password changed</Title></Brand><Note tone="good">Every phone and computer you were signed in on has been signed out. Sign in with the new password.</Note><Button title="Go to sign in" onPress={onDone} /></Screen>
  return (
    <Screen>
      <Brand><Title>Choose a new password</Title><Muted>{sent ? `If ${who.trim()} has an account, a 6-digit code is on its way. It works for a few minutes.` : 'We send a code to the mobile number or email you sign in with.'}</Muted></Brand>
      {!sent ? <Field label="Mobile number or email" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" value={who} onChangeText={setWho} /> : (
        <>
          <Field label="6-digit code" keyboardType="number-pad" autoComplete="one-time-code" maxLength={6} value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ''))} />
          <NewPassword value={a} again={b} onChange={setA} onAgain={setB} />
        </>
      )}
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      {sent ? <Button title="Save new password" loading={act.busy === 'x'} disabled={code.length !== 6 || !passwordReady(a, b)} onPress={() => void save()} /> : null}
      <Button title={sent ? 'Send the code again' : 'Send me a code'} kind={sent ? 'ghost' : 'primary'} disabled={!who.trim()} loading={!sent && !!act.busy} onPress={() => void send()} />
      <Muted>No code? Your hospital's administrator can give you a link to choose a new password.</Muted>
      <Button title="Back to sign in" kind="quiet" onPress={onDone} />
    </Screen>
  )
}

function PasteInvite({ onToken, onLeave }: { onToken: (t: string) => void; onLeave: () => void }) {
  const [text, setText] = useState('')
  const token = inviteToken(text)
  return (
    <Screen>
      <Brand><Title>Your invitation</Title><Muted>Open the link from your hospital's message on this phone, or paste it here.</Muted></Brand>
      <Field label="Invitation link" autoCapitalize="none" autoCorrect={false} multiline value={text} onChangeText={setText} error={text.trim().length > 10 && !token ? 'That is not a whole invitation link. Copy all of it, to the very end.' : null} />
      <Button title="Continue" disabled={!token} onPress={() => token && onToken(token)} />
      <Button title="Back to sign in" kind="quiet" onPress={onLeave} />
    </Screen>
  )
}
