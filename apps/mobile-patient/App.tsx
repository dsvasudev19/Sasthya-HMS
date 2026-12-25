import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { View } from 'react-native'
import { BUILD_PROBLEM, OnScreen, useAppLock, useOnline } from '@hms/mobile-core'
import { Busy, Button, Empty, IconButton, Note, SafeArea, Screen, TabBar, TopBar, useNav, usePalette } from '@hms/ui-native'
import { NavCtx } from './src/bits'
import { core } from './src/core'
import { SessionProvider, useMe, useSession } from './src/session'
import type { Page, Tab } from './src/types'
import Bills, { BillPage } from './src/screens/Bills'
import Book from './src/screens/Book'
import Cards from './src/screens/Cards'
import Family from './src/screens/Family'
import Home from './src/screens/Home'
import Hospitals from './src/screens/Hospitals'
import Login from './src/screens/Login'
import Me, { DeleteAccount, Phones, Privacy, Requests } from './src/screens/Me'
import Records, { Upload } from './src/screens/Records'
import Visits, { Move, VisitPage } from './src/screens/Visits'

function Body({ page, tab, lock }: { page: Page | null; tab: Tab; lock: ReturnType<typeof useAppLock> }) {
  if (!page) return tab === 'home' ? <Home /> : tab === 'visits' ? <Visits /> : tab === 'records' ? <Records /> : tab === 'bills' ? <Bills /> : <Me lock={lock} />
  switch (page.at) {
    case 'hospitals': return <Hospitals />
    case 'book': return <Book tenantId={page.tenantId} />
    case 'visit': return <VisitPage visit={page.visit} />
    case 'move': return <Move visit={page.visit} />
    case 'bill': return <BillPage bill={page.bill} />
    case 'cards': return <Cards />
    case 'family': return <Family />
    case 'upload': return <Upload />
    case 'phones': return <Phones />
    case 'deleteAccount': return <DeleteAccount />
    case 'requests': return <Requests />
    case 'privacy': return <Privacy />
  }
}
/** Where a notification may lead. Anything else opens the first screen. */
const PLACES: Partial<Record<string, Tab>> = { appointments: 'visits', visits: 'visits', records: 'records', bills: 'bills' }

function Inside({ lock }: { lock: ReturnType<typeof useAppLock> }) {
  const { t } = useMe(), nav = useNav<Tab, Page>('home'), online = useOnline(core), { go } = nav
  useEffect(() => core.push.onTap((where) => { if (where === 'requests') go('me', { at: 'requests' }); else go(PLACES[where] ?? 'home') }), [go])
  const page = nav.page
  return (
    <NavCtx.Provider value={nav}>
      <TopBar title={t(page?.at ?? nav.tab)} backLabel={t('back')} onBack={page ? () => nav.back() : undefined} right={!online ? <IconButton icon="cloud-offline" label={t('tryAgain')} onPress={() => void core.ping()} /> : undefined} />
      {!online ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}><Note tone="warn" icon="cloud-offline">{t('offline')}</Note></View> : null}
      {[null, ...nav.stack].map((p, i, all) => { const top = i === all.length - 1; return <OnScreen.Provider key={`${nav.tab}-${i}-${p?.at ?? ''}`} value={top}><View style={top ? { flex: 1 } : { display: 'none' }} accessibilityElementsHidden={!top} importantForAccessibility={top ? 'auto' : 'no-hide-descendants'}><Body page={p} tab={nav.tab} lock={lock} /></View></OnScreen.Provider> })}
      <TabBar value={nav.tab} onChange={(x) => nav.go(x)} tabs={[{ key: 'home', label: t('home'), icon: 'home' }, { key: 'visits', label: t('visits'), icon: 'calendar' }, { key: 'records', label: t('records'), icon: 'document-text' }, { key: 'bills', label: t('bills'), icon: 'receipt' }, { key: 'me', label: t('me'), icon: 'person' }]} />
    </NavCtx.Provider>
  )
}
function Shell() {
  const { state, me, t, refresh, signOut } = useSession(), lock = useAppLock(core, { prompt: t('lockPrompt'), cancel: t('cancel') })
  if (BUILD_PROBLEM) return <Screen><Empty icon="construct-outline" title={t('builtWrong')}>{BUILD_PROBLEM}</Empty></Screen>
  if (state === 'starting' || !lock.state) return <Screen><Busy label={t('opening')} /></Screen>
  if (state === 'out') return <Login />
  if (lock.state.locked) return <Screen><Empty icon="lock-closed-outline" title={t('locked')} action={{ label: t('unlock'), onPress: () => void lock.open() }}>{t('lockedSub')}</Empty><Button kind="quiet" title={t('signOut')} onPress={() => void signOut()} /></Screen>
  if (state === 'stuck' || !me) return <Screen><Empty icon="cloud-offline-outline" title={t('stuck')} action={{ label: t('tryAgain'), onPress: () => void refresh() }}>{t('stuckSub')}</Empty><Button kind="quiet" title={t('signOut')} onPress={() => void signOut()} /></Screen>
  return <Inside key={me.identity.id} lock={lock} />
}
export default function App() {
  const p = usePalette()
  return <SessionProvider><StatusBar style="auto" /><SafeArea color={p.card}><Shell /></SafeArea></SessionProvider>
}
