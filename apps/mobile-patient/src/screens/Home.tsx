import { useState } from 'react'
import { View } from 'react-native'
import { clock, day, istToday, useAction, useData, ymd } from '@hms/mobile-core'
import { Button, Card, Empty, Figure, LinkRow, Muted, Note, Row, Screen, Sheet, T, Tag, Heading } from '@hms/ui-native'
import { drName, Show, useGo } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Ask, Bill, Visit } from '../types'
import { Score, statusTone } from './Visits'

/** The visit of today, large enough to read across a waiting room. */
function Live({ v }: { v: Visit }) {
  const nav = useGo(), { t, lang } = useMe()
  const here = v.status === 'CHECKED_IN'
  return (
    <Card tone="brand" onPress={() => nav.open({ at: 'visit', visit: v })} label={`${t('today')}, ${clock(v.scheduledAt, lang)}, ${v.hospital.name}`}>
      <Row between><T bold>{`${t('today')}, ${clock(v.scheduledAt, lang)}`}</T><Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} /></Row>
      <Muted>{[v.patient?.relation !== 'SELF' ? v.patient?.name : null, drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].filter(Boolean).join(' · ')}</Muted>
      {v.channel === 'IN_PERSON' && v.tokenNo !== null ? <Row style={{ gap: 28, marginVertical: 4 }}><Figure value={v.tokenNo} label={t('token')} tone="brandText" />{here && v.ahead !== null ? <Figure value={v.ahead} label={t('ahead')} /> : null}</Row> : null}
      {v.channel === 'IN_PERSON' && !(here && v.ahead !== 0) ? <T size="small" bold>{t(v.status === 'IN_PROGRESS' ? 'turnGo' : here ? 'turnNext' : 'turnCheckIn')}</T> : null}
    </Card>
  )
}

export default function Home() {
  const { me, t, lang, refresh } = useMe(), nav = useGo(), has = me.hospitals.length > 0
  const visits = useData<Visit[]>(core, has ? '/patient/appointments?view=upcoming' : null, { every: 20_000 }), bills = useData<Bill[]>(core, has ? '/patient/invoices?limit=20' : null), asks = useData<Ask[]>(core, has ? '/patient/feedback' : null)
  const [ask, setAsk] = useState<Ask | null>(null), [thanks, setThanks] = useState(false), act = useAction()
  const today = istToday(core.client.now()), live = visits.data?.filter((v) => ymd(v.scheduledAt) === today) ?? [], later = visits.data?.filter((v) => ymd(v.scheduledAt) > today) ?? []
  const unpaid = bills.data?.filter((b) => b.duePaise > 0).length ?? 0
  if (!has) return <Screen onRefresh={refresh}><Empty icon="business-outline" title={t('noHospital')} action={{ label: t('chooseHospital'), onPress: () => nav.open({ at: 'hospitals' }) }}>{t('noHospitalSub')}</Empty></Screen>
  return (
    <Screen onRefresh={async () => { await Promise.all([refresh(), visits.reload(), bills.reload(), asks.reload()]) }}>
      <T size="head" bold role="header">{me.identity.name ? t('hello', { name: me.identity.name }) : t('helloPlain')}</T>
      {thanks ? <Note tone="good">{t('thanks')}</Note> : null}
      <Show d={visits}>{() => (
        <>
          {live.map((v) => <Live key={v.id} v={v} />)}
          <Button title={t('book')} icon="calendar" onPress={() => nav.open({ at: 'book' })} />
          {later.length ? <><Heading>{t('nextVisits')}</Heading>{later.slice(0, 3).map((v) => <LinkRow key={v.id} icon={v.channel === 'TELE' ? 'videocam' : 'calendar'} title={`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`} sub={[v.patient?.relation !== 'SELF' ? v.patient?.name : null, drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].filter(Boolean).join(' · ')} onPress={() => nav.open({ at: 'visit', visit: v })} />)}</> : null}
        </>
      )}</Show>
      {unpaid ? <LinkRow icon="receipt" title={unpaid === 1 ? t('unpaidOne') : t('unpaid', { n: unpaid })} onPress={() => nav.go('bills')} /> : null}
      {asks.data?.map((a) => <LinkRow key={a.token} icon="chatbubble-ellipses" title={t('howWas')} sub={t('howWasSub', { hospital: a.hospital.name })} onPress={() => { act.clear(); setAsk(a) }} />)}
      <View style={{ height: 2 }} />
      <LinkRow icon="card" title={t('cards')} onPress={() => nav.open({ at: 'cards' })} />
      <LinkRow icon="people" title={t('family')} onPress={() => nav.open({ at: 'family' })} />
      {me.hospitals.some((h) => h.takes.files) ? <LinkRow icon="cloud-upload" title={t('upload')} onPress={() => nav.open({ at: 'upload' })} /> : null}
      <LinkRow icon="business" title={t('hospitals')} sub={me.hospitals.map((h) => h.name).join(', ')} onPress={() => nav.open({ at: 'hospitals' })} />
      {ask ? <Sheet title={t('howWas')} closeLabel={t('close')} onClose={() => setAsk(null)}><Score busy={!!act.busy} error={act.error} onSend={(score, comment) => void act.run(async () => { await post(`/public/feedback/${ask.hospital.id}/${ask.token}`, { score, comment }); setAsk(null); setThanks(true); await asks.reload() })} /></Sheet> : null}
    </Screen>
  )
}
