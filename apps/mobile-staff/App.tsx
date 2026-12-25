import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useState } from 'react'
import { Linking, View } from 'react-native'
import { BUILD_PROBLEM, OnScreen, useAppLock, useData, useOnline } from '@hms/mobile-core'
import { Button, Busy, Empty, IconButton, Note, SafeArea, Screen, TabBar, TopBar, useNav, usePalette } from '@hms/ui-native'
import { closedFor, holds, inviteToken, pageFor } from './src/access'
import { NavCtx } from './src/bits'
import { core } from './src/core'
import { SessionProvider, useMe, useSession } from './src/session'
import type { Inbox, Page, Tab } from './src/types'
import { Arrival, Casualty, Emergency } from './src/screens/Emergency'
import { LabAlerts, Samples } from './src/screens/Lab'
import Login from './src/screens/Login'
import { Alerts, Me } from './src/screens/Me'
import Pages from './src/screens/Pages'
import { AllergyEditor, FileView, Patient, Patients } from './src/screens/Patients'
import { Queue, Visit } from './src/screens/Queue'
import Scan from './src/screens/Scan'
import { ChangePassword, Phones, SecondStep } from './src/screens/Security'
import Today from './src/screens/Today'
import Waiting from './src/screens/Waiting'
import { Admission, Ward } from './src/screens/Ward'
import { Shifts, Tasks } from './src/screens/Work'

const TITLE: Record<Page['at'] | Tab, string> = {
  today: 'Today', patients: 'Patients', scan: 'Scan', alerts: 'Alerts', me: 'Me', queue: 'Queue', visit: 'Visit', patient: 'Patient', allergies: 'Allergies', file: 'Paper', ward: 'Wards', admission: 'Chart', emergency: 'Emergency', arrival: 'New arrival', casualty: 'Emergency visit',
  'lab-alerts': 'Critical lab results', samples: 'Collect samples', tasks: 'Tasks', shifts: 'Shifts and leave', waiting: 'Waiting to be sent', pages: 'Scan papers', phones: 'Signed-in phones', 'second-step': 'Two-step sign-in', password: 'Change password',
}
function Body({ page, tab, lock, onBack }: { page: Page | null; tab: Tab; lock: ReturnType<typeof useAppLock>; onBack: () => void }) {
  if (!page) return tab === 'today' ? <Today /> : tab === 'patients' ? <Patients /> : tab === 'scan' ? <Scan /> : tab === 'alerts' ? <Alerts /> : <Me lock={lock} />
  switch (page.at) {
    case 'queue': return <Queue />
    case 'visit': return <Visit key={page.id} id={page.id} />
    case 'patient': return <Patient key={page.id} id={page.id} />
    case 'allergies': return <AllergyEditor id={page.id} />
    case 'file': return <FileView id={page.id} />
    case 'ward': return <Ward />
    case 'admission': return <Admission key={page.id} id={page.id} />
    case 'emergency': return <Emergency />
    case 'arrival': return <Arrival />
    case 'casualty': return <Casualty key={page.id} id={page.id} />
    case 'lab-alerts': return <LabAlerts />
    case 'samples': return <Samples />
    case 'tasks': return <Tasks />
    case 'shifts': return <Shifts />
    case 'waiting': return <Waiting />
    case 'pages': return <Pages {...page} />
    case 'phones': return <Phones />
    case 'second-step': return <SecondStep />
    case 'password': return <ChangePassword onDone={onBack} />
  }
}

function Inside({ lock }: { lock: ReturnType<typeof useAppLock> }) {
  const { me, branch, has } = useMe(), nav = useNav<Tab, Page>('today'), online = useOnline(core)
  const inbox = useData<Inbox>(core, '/inbox', { every: 60_000 }), closed = closedFor(me.tenant, core.client.now())
  const { go } = nav
  // A notification opens a place this person already has, or the alert list. It never carries an address.
  useEffect(() => core.push.onTap((where) => { const p = pageFor(where, me); if (p) go('today', p); else go('alerts') }), [me, go])
  const tabs = useMemo(() => [
    { key: 'today' as const, label: 'Today', icon: 'home' as const }, ...(holds(me.permissions, 'patients:read') ? [{ key: 'patients' as const, label: 'Patients', icon: 'people' as const }] : []),
    ...(holds(me.permissions, 'patients:read') && has('scan') ? [{ key: 'scan' as const, label: 'Scan', icon: 'qr-code' as const }] : []), { key: 'alerts' as const, label: 'Alerts', icon: 'notifications' as const, badge: inbox.data?.count }, { key: 'me' as const, label: 'Me', icon: 'person' as const },
  ], [me.permissions, has, inbox.data?.count])
  const page = nav.page, title = page?.at === 'file' ? page.title : TITLE[page?.at ?? nav.tab]
  return (
    <NavCtx.Provider value={nav}>
      <TopBar title={title} sub={`${me.tenant.name}${me.branches.length > 1 && branch ? `, ${branch.name}` : ''}`} onBack={page ? () => nav.back() : undefined} right={!online ? <IconButton icon="cloud-offline" label="No connection. Try now" onPress={() => void core.ping()} /> : undefined} />
      {!online ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>{page || nav.tab !== 'today' ? <Note tone="warn" icon="cloud-offline">No connection. You see saved copies.</Note> : <Note tone="warn" icon="cloud-offline" action={{ label: 'Try now', onPress: () => void core.ping() }}>No connection to the hospital. You see saved copies. Vitals, nursing notes, check-ins and scans are kept here and sent later.</Note>}</View> : null}
      {closed && nav.tab === 'today' && !page ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}><Note tone="warn">{closed}</Note></View> : null}
      {/* The screens underneath stay as they were left, so that going back to a list finds the same place in it. */}
      {[null, ...nav.stack].map((p, i, all) => { const top = i === all.length - 1; return <OnScreen.Provider key={`${nav.tab}-${i}-${p?.at ?? ''}`} value={top}><View style={top ? { flex: 1 } : { display: 'none' }} accessibilityElementsHidden={!top} importantForAccessibility={top ? 'auto' : 'no-hide-descendants'}><Body page={p} tab={nav.tab} lock={lock} onBack={() => nav.back(true)} /></View></OnScreen.Provider> })}
      <TabBar tabs={tabs} value={nav.tab} onChange={(t) => nav.go(t)} />
    </NavCtx.Provider>
  )
}

function Shell() {
  const { state, me, branch, refresh, signOut } = useSession(), [invite, setInvite] = useState<string | null>(null)
  const lock = useAppLock(core, { prompt: 'Open Swasthya Staff', cancel: 'Cancel' })
  useEffect(() => { const see = (url?: string | null) => { const t = inviteToken(url ?? null); if (t && url?.includes('/join')) setInvite(t) }; void Linking.getInitialURL().then(see); const s = Linking.addEventListener('url', (e) => see(e.url)); return () => s.remove() }, [])
  if (BUILD_PROBLEM) return <Screen><Empty icon="construct-outline" title="This app was not built correctly">{BUILD_PROBLEM}</Empty></Screen>
  if (state === 'starting' || !lock.state) return <Screen><Busy label="Opening" /></Screen>
  if (state === 'out') return <Login invite={invite} onInviteDone={() => setInvite(null)} />
  if (lock.state.locked) return <Screen><Empty icon="lock-closed-outline" title="Locked" action={{ label: 'Unlock', onPress: () => void lock.open() }}>Use your fingerprint, face or phone PIN.</Empty><Button title="Sign out instead" kind="quiet" onPress={() => void signOut()} /></Screen>
  if (state === 'stuck' || !me) return <Screen><Empty icon="cloud-offline-outline" title="Cannot reach the hospital" action={{ label: 'Try again', onPress: () => void refresh() }}>You are still signed in. Nothing recent is saved on this phone, so it needs a connection to begin.</Empty><Button title="Sign out" kind="quiet" onPress={() => void signOut()} /></Screen>
  if (me.mustChangePassword) return <ChangePassword forced />
  if (me.security?.mfaRequired && !me.security.mfaEnabled) return <SecondStep forced />
  // Another branch is another place: every list starts again there.
  return <><Inside key={`${me.user.id}${me.tenant.id}${branch?.id}`} lock={lock} />{invite ? <InviteWaits onClose={() => setInvite(null)} /> : null}</>
}
function InviteWaits({ onClose }: { onClose: () => void }) {
  return <View style={{ padding: 12 }}><Note tone="info" action={{ label: 'Close', onPress: onClose }}>You opened an invitation. Sign out first, then open the link again to accept it.</Note></View>
}

export default function App() {
  const p = usePalette()
  return <SessionProvider><StatusBar style="auto" /><SafeArea color={p.card}><Shell /></SafeArea></SessionProvider>
}
