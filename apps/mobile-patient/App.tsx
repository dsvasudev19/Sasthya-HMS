import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { View } from 'react-native'
import { BUILD_PROBLEM, OnScreen, useAppLock, useOnline } from '@hms/mobile-core'
import { Busy, Button, Edges, Empty, IconButton, Note, SafeAreaProvider, Screen, TabBar, TopBar, useNav } from './src/ui'
import { NavCtx } from './src/bits'
import { core } from './src/core'
import { SessionProvider, useMe, useSession } from './src/session'
import type { Page, Tab } from './src/types'
import Bills, { BillPage } from './src/screens/Bills'
import Book, { BookConfirm, BookDoctor, Booked, BookTime } from './src/screens/Book'
import Cards, { CardPlanPage } from './src/screens/Cards'
import Document from './src/screens/Document'
import Family from './src/screens/Family'
import Home from './src/screens/Home'
import Hospitals from './src/screens/Hospitals'
import Login from './src/screens/Login'
import Me, { DeleteAccount, Phones, Privacy, Requests } from './src/screens/Me'
import Orders, { NewOrder } from './src/screens/Orders'
import Records, { Upload } from './src/screens/Records'
import Stays, { StayPage } from './src/screens/Stays'
import Visits, { Move, VisitPage } from './src/screens/Visits'

function Body({ page, tab, lock }: { page: Page | null; tab: Tab; lock: ReturnType<typeof useAppLock> }) {
  if (!page) return tab === 'home' ? <Home /> : tab === 'visits' ? <Visits /> : tab === 'records' ? <Records /> : tab === 'bills' ? <Bills /> : <Me lock={lock} />
  switch (page.at) {
    case 'hospitals': return <Hospitals />
    case 'book': return <Book />
    case 'bookDoctor': return <BookDoctor tid={page.tid} />
    case 'bookTime': return <BookTime pick={page.pick} />
    case 'bookConfirm': return <BookConfirm pick={page.pick} slot={page.slot} />
    case 'booked': return <Booked visit={page.visit} tid={page.tid} />
    case 'visit': return <VisitPage visit={page.visit} />
    case 'move': return <Move visit={page.visit} />
    case 'bill': return <BillPage bill={page.bill} part={page.part} />
    case 'cards': return <Cards />
    case 'cardPlan': return <CardPlanPage shop={page.shop} plan={page.plan} />
    case 'family': return <Family />
    case 'upload': return <Upload />
    case 'phones': return <Phones />
    case 'deleteAccount': return <DeleteAccount />
    case 'requests': return <Requests />
    case 'privacy': return <Privacy />
    case 'file': return <Document path={page.path} />
    case 'stays': return <Stays />
    case 'stayDetail': return <StayPage stay={page.stay} />
    case 'orders': return <Orders />
    case 'order': return <NewOrder rx={page.rx} />
  }
}
/** Where a notification may lead. Anything else opens the first screen. */
const PLACES: Partial<Record<string, Tab>> = { appointments: 'visits', visits: 'visits', records: 'records', bills: 'bills' }

function Inside({ lock }: { lock: ReturnType<typeof useAppLock> }) {
  const { t } = useMe(), nav = useNav<Tab, Page>('home'), online = useOnline(core), { go } = nav
  useEffect(() => core.push.onTap((where) => { if (where === 'requests') go('me', { at: 'requests' }); else if (where === 'orders' || where === 'stays') go('home', { at: where }); else go(PLACES[where] ?? 'home') }), [go])
  const page = nav.page, bare = !page && nav.tab === 'home' && online // the first screen draws its own green top
  return (
    <NavCtx.Provider value={nav}>
      <View className="flex-1 bg-bg">
        <StatusBar style={bare ? 'light' : 'auto'} />
        {!bare ? <TopBar title={t(page?.at ?? nav.tab)} backLabel={t('back')} onBack={page ? () => nav.back() : undefined} right={!online ? <IconButton icon="cloud-offline" label={t('tryAgain')} onPress={() => void core.ping()} /> : undefined} /> : null}
        {!online ? <View className="px-4 pt-1"><Note tone="warn" icon="cloud-offline">{t('offline')}</Note></View> : null}
        {[null, ...nav.stack].map((p, i, all) => { const top = i === all.length - 1; return <OnScreen.Provider key={`${nav.tab}-${i}-${p?.at ?? ''}`} value={top}><View className={top ? 'flex-1' : 'hidden'} accessibilityElementsHidden={!top} importantForAccessibility={top ? 'auto' : 'no-hide-descendants'}><Edges.Provider value={{ top: !p && nav.tab === 'home' && online, bottom: false }}><Body page={p} tab={nav.tab} lock={lock} /></Edges.Provider></View></OnScreen.Provider> })}
        <TabBar value={nav.tab} onChange={(x) => nav.go(x)} tabs={[{ key: 'home', label: t('home'), icon: 'home' }, { key: 'visits', label: t('visits'), icon: 'calendar' }, { key: 'records', label: t('records'), icon: 'document-text' }, { key: 'bills', label: t('bills'), icon: 'receipt' }, { key: 'me', label: t('me'), icon: 'person' }]} />
      </View>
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
  return <SafeAreaProvider><SessionProvider><StatusBar style="auto" /><View className="flex-1 bg-bg"><Shell /></View></SessionProvider></SafeAreaProvider>
}
