import { useState } from 'react'
import { Image, Linking } from 'react-native'
import { stamp, useAction, useData } from '@hms/mobile-core'
import { Button, Card, Confirm, Field, Heading, Muted, Note, Row, Screen, T, Tag, Title } from '@hms/ui-native'
import { Show } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import { NewPassword, passwordReady } from './SignInParts'

/** Forced after a password was given by somebody else, and open to anyone from the Me tab. */
export function ChangePassword({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { enter, signOut } = useMe(), act = useAction()
  const [now, setNow] = useState(''), [a, setA] = useState(''), [b, setB] = useState('')
  const save = () => act.run(async () => { await enter(await post('/auth/change-password', { currentPassword: now, newPassword: a, client: 'mobile' })); onDone?.() })
  return (
    <Screen>
      {forced ? <><Title>Choose your own password</Title><Muted>The one you were given was set by somebody else. Nobody at the hospital will know the new one.</Muted></> : <Muted>All your other phones and computers will be signed out.</Muted>}
      <Field label={forced ? 'The password you were given' : 'Current password'} secureTextEntry autoCapitalize="none" value={now} onChangeText={setNow} />
      <NewPassword value={a} again={b} onChange={setA} onAgain={setB} />
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Button title="Save new password" loading={!!act.busy} disabled={!now || !passwordReady(a, b)} onPress={() => void save()} />
      {forced ? <Button title="Sign out" kind="quiet" onPress={() => void signOut()} /> : null}
    </Screen>
  )
}

/** Turning on codes from an authenticator app. When the hospital asks for it, nothing else opens until it is done. */
export function SecondStep({ forced }: { forced?: boolean }) {
  const { me, refresh, signOut } = useMe(), act = useAction()
  const [set, setSet] = useState<{ secret: string; otpauthUrl: string; qr: string } | null>(null), [code, setCode] = useState(''), [codes, setCodes] = useState<string[] | null>(null)
  const start = () => act.run(async () => setSet(await post('/auth/mfa/setup')))
  const confirm = () => act.run(async () => setCodes((await post<{ recoveryCodes: string[] }>('/auth/mfa/enable', { code })).recoveryCodes))
  if (codes) return (
    <Screen>
      <Title>Write these down now</Title>
      <T>Each code signs you in once if you lose your phone. They are shown only this time. Write them on paper and keep it away from this phone.</T>
      <Card>{codes.map((c) => <T key={c} bold center size="sub">{c}</T>)}</Card>
      <Button title="I have written them down" onPress={() => { setCodes(null); void refresh() }} />
    </Screen>
  )
  if (me.security?.mfaEnabled) return <Screen><Note tone="good">Signing in as you needs your password and a code from your authenticator app.</Note><Muted>To turn it off or move it to a new phone, use Security in the web app.</Muted></Screen>
  return (
    <Screen>
      {forced ? <Title>Set up two-step sign-in</Title> : null}
      <T>{forced ? 'Your hospital asks everyone for a second step at sign-in. It takes about two minutes.' : 'After your password, sign-in will also ask for a code that only your phone shows. A stolen password alone is then useless.'}</T>
      {!set ? <><Muted>You need an authenticator app, such as Google Authenticator or Microsoft Authenticator, from your phone's app store.</Muted>{act.error ? <Note tone="bad">{act.error.message}</Note> : null}<Button title="Start" loading={!!act.busy} onPress={() => void start()} /></> : (
        <>
          <Heading>1. Add Swasthya to the authenticator app</Heading>
          <Button kind="ghost" icon="open-outline" title="Open my authenticator app" onPress={() => void act.run(async () => { try { await Linking.openURL(set.otpauthUrl) } catch { throw new Error('No authenticator app opened. Add the key below by hand instead.') } })} />
          <Muted>Or, in the authenticator app, choose to enter a key by hand and type this one:</Muted>
          <Card><T bold center>{set.secret.replace(/(.{4})/g, '$1 ').trim()}</T></Card>
          <Muted>If the app is on another phone, scan this with it:</Muted>
          <Image source={{ uri: set.qr }} accessibilityLabel="QR code for the authenticator app" style={{ width: 200, height: 200, alignSelf: 'center', backgroundColor: '#fff' }} />
          <Heading>2. Type the code it shows</Heading>
          <Field label="6-digit code" keyboardType="number-pad" maxLength={6} value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ''))} />
          {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
          <Button title="Turn it on" loading={!!act.busy} disabled={code.length !== 6} onPress={() => void confirm()} />
        </>
      )}
      {forced ? <Button title="Sign out" kind="quiet" onPress={() => void signOut()} /> : null}
    </Screen>
  )
}

interface Phone { id: string; current: boolean; device: string; where: string | null; signedInAt: string; lastUsedAt: string }
/** Everywhere this person is signed in, to end the one on a lost phone. */
export function Phones() {
  const d = useData<Phone[]>(core, '/auth/sessions', { save: false }), act = useAction()
  const [end, setEnd] = useState<Phone | 'all' | null>(null)
  const go = () => act.run(async () => { if (end === 'all') await post('/auth/sessions/end', { others: true }); else if (end) await api(`/auth/sessions/${end.id}`, { method: 'DELETE' }); setEnd(null); await d.reload() })
  return (
    <Screen onRefresh={d.reload}>
      <Muted>If one of these is not you, end it and change your password.</Muted>
      <Show d={d}>{(list) => (
        <>
          {list.map((s) => (
            <Card key={s.id}>
              <Row between><T bold>{s.device}</T>{s.current ? <Tag tone="good" label="This phone" /> : null}</Row>
              <Muted>{[s.where, `signed in ${stamp(s.signedInAt)}`, `last used ${stamp(s.lastUsedAt)}`].filter(Boolean).join(' · ')}</Muted>
              {!s.current ? <Button small kind="danger" title="End this sign-in" onPress={() => { act.clear(); setEnd(s) }} /> : null}
            </Card>
          ))}
          {list.length > 1 ? <Button kind="ghost" title="End all the others" onPress={() => { act.clear(); setEnd('all') }} /> : null}
        </>
      )}</Show>
      {end ? <Confirm title={end === 'all' ? 'End all other sign-ins?' : `End the sign-in on ${end.device}?`} yes="End it" no="Keep" danger busy={!!act.busy} error={act.error?.message} onYes={() => void go()} onNo={() => setEnd(null)}>It stops working there at once. Entries that device has not sent yet stay on it until you sign in there again.</Confirm> : null}
    </Screen>
  )
}
