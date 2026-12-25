import Ionicons from '@expo/vector-icons/Ionicons'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { clock, day, istToday, useAction, useData, ymd } from '@hms/mobile-core'
import { Care } from '../art'
import { Avatar, Card, Empty, Figure, Heading, Hero, IconBadge, LinkRow, Muted, Note, Row, Screen, Sheet, T, Tag, type Icon, usePalette, type Tone } from '../ui'
import { drName, Leaf, rupees, Show, useGo } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Ask, Bill, MedicineOrder, Visit } from '../types'
import { Score, statusTone } from './Visits'

/** The visit of today, large enough to read across a waiting room. */
function Live({ v }: { v: Visit }) {
  const nav = useGo(), { t, lang } = useMe()
  const here = v.status === 'CHECKED_IN'
  return (
    <Card tone="brand" onPress={() => nav.open({ at: 'visit', visit: v })} label={`${t('today')}, ${clock(v.scheduledAt, lang)}, ${v.hospital.name}`}>
      <View className="flex-row items-center gap-3">
        <IconBadge icon={v.channel === 'TELE' ? 'videocam' : 'medkit'} />
        <View className="flex-1"><T size="sub" bold>{`${t('today')}, ${clock(v.scheduledAt, lang)}`}</T><Muted>{[v.patient?.relation !== 'SELF' ? v.patient?.name : null, drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].filter(Boolean).join(' · ')}</Muted></View>
      </View>
      <Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} />
      {v.channel === 'IN_PERSON' && v.tokenNo !== null ? <View className="flex-row gap-2.5"><Figure value={v.tokenNo} label={t('token')} />{here && v.ahead !== null ? <Figure value={v.ahead} label={t('ahead')} /> : null}</View> : null}
      {v.channel === 'IN_PERSON' && !(here && v.ahead !== 0) ? <T size="small" bold>{t(v.status === 'IN_PROGRESS' ? 'turnGo' : here ? 'turnNext' : 'turnCheckIn')}</T> : null}
    </Card>
  )
}

/** A number on the green top that leads to what it counts. */
function Stat({ icon, value, label, onPress }: { icon: Icon; value: string | number; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} onPress={onPress} className="flex-1 gap-1 rounded-2xl border border-white/15 bg-white/10 p-3 active:bg-white/20">
      <Ionicons name={icon} size={18} color="#ffffff" />
      <Text maxFontSizeMultiplier={1.2} numberOfLines={1} adjustsFontSizeToFit className="text-[21px] font-extrabold text-white">{value}</Text>
      <Text maxFontSizeMultiplier={1.2} numberOfLines={2} className="text-[11px] font-semibold text-white/80">{label}</Text>
    </Pressable>
  )
}

/** One of the shortcuts: a picture, a word under it, and a count when something waits. */
function Shortcut({ icon, label, tone, badge, onPress }: { icon: Icon; label: string; tone: Tone; badge?: number; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={badge ? `${label}, ${badge}` : label} onPress={onPress} className="w-1/4 items-center gap-1.5 px-1 py-2 active:opacity-70">
      <View>
        <IconBadge icon={icon} tone={tone} size="lg" />
        {badge ? <View className="absolute -right-1.5 -top-1.5 h-6 min-w-[24px] items-center justify-center rounded-full border-2 border-card bg-solidRed px-1"><Text allowFontScaling={false} className="text-[11px] font-extrabold text-card">{badge > 99 ? '99+' : badge}</Text></View> : null}
      </View>
      <Text maxFontSizeMultiplier={1.2} numberOfLines={2} className="text-center text-[12px] font-bold text-ink">{label}</Text>
    </Pressable>
  )
}

export default function Home() {
  const p = usePalette(), { me, t, lang, refresh } = useMe(), nav = useGo(), has = me.hospitals.length > 0
  const visits = useData<Visit[]>(core, has ? '/patient/appointments?view=upcoming' : null, { every: 20_000 }), bills = useData<Bill[]>(core, has ? '/patient/invoices?limit=20' : null), asks = useData<Ask[]>(core, has ? '/patient/feedback' : null)
  const orders = useData<MedicineOrder[]>(core, has ? '/patient/pharmacy-orders' : null), ready = orders.data?.filter((o) => o.status === 'READY').length ?? 0
  const [push, setPush] = useState<string | null>(null)
  useEffect(() => { void core.push.status().then(setPush) }, [])
  const [ask, setAsk] = useState<Ask | null>(null), [thanks, setThanks] = useState(false), act = useAction()
  const today = istToday(core.client.now()), live = visits.data?.filter((v) => ymd(v.scheduledAt) === today) ?? [], later = visits.data?.filter((v) => ymd(v.scheduledAt) > today) ?? []
  const unpaid = bills.data?.filter((b) => b.duePaise > 0) ?? [], due = unpaid.reduce((a, b) => a + b.duePaise, 0)
  const name = me.identity.name
  const header = (
    <Hero>
      <View className="flex-row items-center gap-3">
        <Avatar light name={name ?? me.hospitals[0]?.people[0]?.name ?? 'S'} />
        <View className="flex-1">
          <T size="head" bold color="white" role="header">{name ? t('hello', { name }) : t('helloPlain')}</T>
          <T size="small" color="faint" numberOfLines={1}>{me.hospitals.map((h) => h.name).join(' · ') || t('tagline')}</T>
        </View>
      </View>
      {has ? (
        <View className="mt-5 flex-row gap-2.5">
          <Stat icon="calendar" value={visits.data?.length ?? '–'} label={t('nextVisits')} onPress={() => nav.go('visits')} />
          <Stat icon="wallet" value={bills.data ? rupees(due) : '–'} label={t('due')} onPress={() => nav.go('bills')} />
          <Stat icon="bag-check" value={orders.data ? ready : '–'} label={t('mREADY')} onPress={() => nav.open({ at: 'orders' })} />
        </View>
      ) : <View className="items-center pt-4"><Care width={230} /></View>}
    </Hero>
  )
  if (!has) return <Screen header={header} onRefresh={refresh}><Empty icon="business-outline" title={t('noHospital')} action={{ label: t('chooseHospital'), onPress: () => nav.open({ at: 'hospitals' }) }}>{t('noHospitalSub')}</Empty></Screen>
  return (
    <Screen header={header} onRefresh={async () => { await Promise.all([refresh(), visits.reload(), bills.reload(), asks.reload()]) }}>
      {thanks ? <Note tone="good">{t('thanks')}</Note> : null}
      {live.map((v) => <Live key={v.id} v={v} />)}
      <Pressable accessibilityRole="button" accessibilityLabel={t('book')} onPress={() => nav.open({ at: 'book' })} className="flex-row items-center gap-3 overflow-hidden rounded-3xl bg-brandSoft p-4 active:opacity-90">
        <View className="h-12 w-12 items-center justify-center rounded-2xl bg-brand"><Ionicons name="add" size={28} color="#ffffff" /></View>
        <View className="flex-1"><T size="sub" bold>{t('book')}</T><Muted>{t('doctor')}{' · '}{t('video')}</Muted></View>
        <View className="h-10 w-10 items-center justify-center rounded-2xl bg-card"><Ionicons name="arrow-forward" size={18} color={p.brandText} /></View>
      </Pressable>
      <Heading>{t('quickActions')}</Heading>
      <Card>
        <View className="flex-row flex-wrap">
          <Shortcut icon="document-text" tone="info" label={t('records')} onPress={() => nav.go('records')} />
          <Shortcut icon="receipt" tone="warn" label={t('bills')} badge={unpaid.length || undefined} onPress={() => nav.go('bills')} />
          <Shortcut icon="medkit" tone="good" label={t('orders')} badge={ready || undefined} onPress={() => nav.open({ at: 'orders' })} />
          <Shortcut icon="bed" tone="bad" label={t('stays')} onPress={() => nav.open({ at: 'stays' })} />
          <Shortcut icon="people" tone="brand" label={t('family')} onPress={() => nav.open({ at: 'family' })} />
          <Shortcut icon="card" tone="info" label={t('cards')} onPress={() => nav.open({ at: 'cards' })} />
          {me.hospitals.some((h) => h.takes.files) ? <Shortcut icon="cloud-upload" tone="good" label={t('upload')} onPress={() => nav.open({ at: 'upload' })} /> : null}
          <Shortcut icon="business" tone="plain" label={t('hospitals')} onPress={() => nav.open({ at: 'hospitals' })} />
        </View>
      </Card>
      {unpaid.length ? <LinkRow icon="receipt" tone="warn" title={unpaid.length === 1 ? t('unpaidOne') : t('unpaid', { n: unpaid.length })} sub={rupees(due)} onPress={() => nav.go('bills')} /> : null}
      {asks.data?.map((a) => <LinkRow key={a.token} icon="star" tone="warn" title={t('howWas')} sub={t('howWasSub', { hospital: a.hospital.name })} onPress={() => { act.clear(); setAsk(a) }} />)}
      {push === 'not-asked' && me.notifications !== false ? <LinkRow icon="notifications" tone="info" title={t('pushOn')} onPress={() => void core.push.register(true).then(async () => setPush(await core.push.status()))} /> : null}
      <Show d={visits}>{() => (later.length ? (
        <>
          <Heading action={{ label: t('more'), onPress: () => nav.go('visits') }}>{t('nextVisits')}</Heading>
          {later.slice(0, 3).map((v) => <LinkRow key={v.id} lead={<Leaf at={v.scheduledAt} />} title={`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`} sub={[v.patient?.relation !== 'SELF' ? v.patient?.name : null, drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].filter(Boolean).join(' · ')} onPress={() => nav.open({ at: 'visit', visit: v })} />)}
        </>
      ) : null)}</Show>
      {ask ? <Sheet icon="star" title={t('howWas')} closeLabel={t('close')} onClose={() => setAsk(null)}><Score busy={!!act.busy} error={act.error} onSend={(score, comment) => void act.run(async () => { await post(`/public/feedback/${ask.hospital.id}/${ask.token}`, { score, comment }); setAsk(null); setThanks(true); await asks.reload() })} /></Sheet> : null}
    </Screen>
  )
}
