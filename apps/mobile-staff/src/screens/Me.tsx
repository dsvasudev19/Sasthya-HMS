import { useEffect, useState } from 'react'
import { useAction, useData, useWaiting, type Core } from '@hms/mobile-core'
import { Button, Card, Chips, Confirm, Heading, LinkRow, Muted, Note, Screen, T, Toggle } from '@hms/ui-native'
import { pageFor } from '../access'
import { plural, Show, useGo } from '../bits'
import { core } from '../core'
import { useMe } from '../session'
import type { Inbox } from '../types'

/** What needs attention now. The same list as the bell in the web app, asked for afresh, so it is right even where notifications do not arrive. */
export function Alerts() {
  const nav = useGo(), { me } = useMe(), d = useData<Inbox>(core, '/inbox', { every: 60_000 })
  return (
    <Screen onRefresh={d.reload}>
      <AskPush />
      <Show d={d} isEmpty={(x) => !x.alerts.length} empty={{ icon: 'checkmark-circle-outline', title: 'Nothing needs you right now' }}>{(x) => (
        <>{x.alerts.map((a) => {
          const page = pageFor(a.href, me), icon = a.severity === 'critical' ? 'alert-circle' : a.severity === 'warning' ? 'warning' : 'information-circle'
          return page ? <LinkRow key={a.key} icon={icon} title={a.title} sub={a.detail} tone={a.severity === 'critical' ? 'bad' : undefined} onPress={() => nav.open(page)} />
            : <Card key={a.key} tone={a.severity === 'critical' ? 'bad' : undefined}><T bold>{a.title}</T><Muted>{a.detail}</Muted><Muted>Open the web app for this.</Muted></Card>
        })}</>
      )}</Show>
    </Screen>
  )
}
type PushState = Awaited<ReturnType<Core['push']['status']>>
function AskPush() {
  const { me } = useMe(), [s, setS] = useState<PushState | null>(null), act = useAction()
  useEffect(() => { void core.push.status().then(setS) }, [])
  if (s !== 'not-asked' || me.services?.push === false) return null
  return <Note tone="info" action={{ label: 'Turn on notifications', onPress: () => void act.run(async () => { await core.push.register(true); setS(await core.push.status()) }) }}>This phone can tell you about critical results and new tasks. Messages never name the patient on a locked screen.</Note>
}

export function Me({ lock }: { lock: { state: { on: boolean; possible: boolean } | null; change: (on: boolean) => Promise<void> } }) {
  const nav = useGo(), { me, branch, switchBranch, signOut } = useMe(), { entries } = useWaiting(core), act = useAction()
  const [leaving, setLeaving] = useState(false), [push, setPush] = useState<PushState | null>(null)
  useEffect(() => { void core.push.status().then(setPush) }, [])
  return (
    <Screen>
      <Card>
        <T size="sub" bold>{me.user.name ?? 'No name'}</T>
        <Muted>{me.user.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ')}</Muted>
        <T>{me.tenant.name}</T>
        {me.user.signInAs ? <Muted>{`Signs in as ${me.user.signInAs}`}</Muted> : null}
      </Card>
      {me.branches.length > 1 ? <Card><Chips label="Branch you are working at" value={branch?.id ?? null} options={me.branches.map((b) => ({ value: b.id, label: b.name }))} onChange={(id) => void switchBranch(id)} /><Muted>Lists show this branch only.</Muted></Card> : null}
      <LinkRow icon="cloud-upload" title="Waiting to be sent" sub={entries.length ? plural(entries.length, 'entry', 'entries') : 'Everything has been sent'} onPress={() => nav.open({ at: 'waiting' })} />
      <Heading>Safety</Heading>
      <Card>
        <Toggle label="Lock this app" sub={lock.state?.possible ? 'Ask for the fingerprint, face or phone PIN when it has been out of sight for a minute' : 'Set a screen lock on this phone first'} value={!!lock.state?.on} disabled={!lock.state?.possible} onChange={(v) => void lock.change(v)} />
      </Card>
      <LinkRow icon="shield-checkmark" title="Two-step sign-in" sub={me.security?.mfaEnabled ? 'On' : 'Off'} onPress={() => nav.open({ at: 'second-step' })} />
      <LinkRow icon="phone-portrait" title="Signed-in phones and computers" sub="End the sign-in on a lost phone" onPress={() => nav.open({ at: 'phones' })} />
      <LinkRow icon="key" title="Change password" onPress={() => nav.open({ at: 'password' })} />
      {me.services?.push === false ? <Note tone="info">Notifications are not connected for this hospital, so this phone stays silent. Open the Alerts tab to see critical results and new tasks.</Note> : push === 'off' ? <Note tone="info">Notifications are switched off for this app in the phone settings. The Alerts tab shows everything all the same.</Note> : push === 'not-asked' ? <Button small kind="ghost" title="Turn on notifications" onPress={() => void core.push.register(true).then(async () => setPush(await core.push.status()))} /> : null}
      <Button title="Sign out" kind="ghost" icon="log-out" onPress={() => setLeaving(true)} />
      <Muted>{`Working at another of your hospitals? Sign out, then sign in again and choose it.${me.idleMinutes ? ` Left unused for ${me.idleMinutes >= 120 ? `${Math.round(me.idleMinutes / 60)} hours` : `${me.idleMinutes} minutes`}, you are signed out by itself.` : ''}`}</Muted>
      {leaving ? <Confirm title="Sign out?" yes={entries.length ? 'Sign out anyway' : 'Sign out'} no="Stay" danger={entries.length > 0} busy={!!act.busy} onYes={() => void act.run(signOut)} onNo={() => setLeaving(false)}>{entries.length ? `${plural(entries.length, 'entry has', 'entries have')} not been sent. ${entries.length === 1 ? 'It stays' : 'They stay'} locked on this phone and only ${entries.length === 1 ? 'goes' : 'go'} when you sign in here again, within 24 hours.` : 'Lists saved on this phone are removed.'}</Confirm> : null}
    </Screen>
  )
}
