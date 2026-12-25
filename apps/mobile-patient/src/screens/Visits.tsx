import { useState } from 'react'
import { clock, day, longDate, stamp, useAction, useData } from '@hms/mobile-core'
import { View } from 'react-native'
import { Avatar, Button, Card, Chip, Confirm, Divider, Fact, Field, Gradient, Heading, Muted, Note, Result, Row, Screen, Segmented, T, Tag } from '../ui'
import type { ApiError } from '@hms/mobile-core'
import { drName, Leaf, More, openPage, PersonPick, rupees, useBookingPay, Show, useGo, usePages } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { Bill, Status, Visit } from '../types'
import { CallButton, SlotPicker, type Free } from './Book'

export const statusTone = (s: Status) => ({ PENDING_PAYMENT: 'warn', SCHEDULED: 'info', CHECKED_IN: 'warn', IN_PROGRESS: 'good', COMPLETED: 'good', CANCELLED: 'plain', NO_SHOW: 'plain' } as const)[s]
function Line({ v }: { v: Visit }) {
  const nav = useGo(), { t, lang } = useMe(), doctor = drName(v.doctor?.fullName, lang) ?? t('anyDoctor')
  return (
    <Card onPress={() => nav.open({ at: 'visit', visit: v })} label={`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}, ${t(`st${v.status}`)}`}>
      <View className="flex-row items-center gap-3">
        <Leaf at={v.scheduledAt} tone={v.status === 'CANCELLED' || v.status === 'NO_SHOW' ? 'plain' : 'brand'} />
        <View className="flex-1">
          <T bold>{doctor}</T>
          <Muted>{[clock(v.scheduledAt, lang), v.channel === 'TELE' ? t('video') : t('inPerson')].join(' · ')}</Muted>
          <Muted>{[v.patient?.relation !== 'SELF' ? v.patient?.name : null, v.hospital.name].filter(Boolean).join(' · ')}</Muted>
        </View>
      </View>
      <Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} />
    </Card>
  )
}
export default function Visits() {
  const { me, t } = useMe(), nav = useGo(), [view, setView] = useState<'upcoming' | 'past'>('upcoming'), [who, setWho] = useState<string | null>(null)
  const of = who ? `&patientId=${who}` : ''
  const next = useData<Visit[]>(core, `/patient/appointments?view=upcoming${of}`, { every: 30_000 }), past = usePages<Visit>(`/patient/appointments?view=past${of}`, (a) => a as Visit[], (v) => v.scheduledAt)
  const book = { label: t('book'), onPress: () => nav.open({ at: 'book' }) }
  return (
    <Screen onRefresh={async () => { await Promise.all([next.reload(), past.d.reload()]) }} foot={<Button icon="add" title={t('book')} onPress={book.onPress} />}>
      <Segmented value={view} onChange={setView} options={[{ value: 'upcoming', label: t('coming'), icon: 'calendar' }, { value: 'past', label: t('past'), icon: 'time' }]} />
      <PersonPick all value={who} onChange={setWho} hospitals={me.hospitals} />
      {view === 'upcoming' ? <Show d={next} isEmpty={(l) => !l.length} empty={{ icon: 'calendar-outline', title: t('noVisits') }}>{(l) => <>{l.map((v) => <Line key={v.id} v={v} />)}</>}</Show>
        : <Show d={past.d} isEmpty={() => !past.all.length} empty={{ icon: 'time-outline', title: t('noPast') }}>{() => <>{past.all.map((v) => <Line key={v.id} v={v} />)}<More p={past} /></>}</Show>}
    </Screen>
  )
}

/** Eleven numbers and a few words. The same question the hospital's message asks. */
export function Score({ busy, error, onSend }: { busy: boolean; error: ApiError | null; onSend: (score: number, comment?: string) => void }) {
  const { t, err } = useMe(), [n, setN] = useState<number | null>(null), [words, setWords] = useState('')
  return <><T>{t('score')}</T><Row>{Array.from({ length: 11 }, (_, i) => <Chip key={i} label={String(i)} selected={n === i} onPress={() => setN(i)} />)}</Row><Field label={t('comment')} multiline maxLength={1000} value={words} onChangeText={setWords} />{error ? <Note tone="bad">{err(error)}</Note> : null}<Button title={t('sendFeedback')} loading={busy} disabled={n === null} onPress={() => onSend(n!, words.trim() || undefined)} /></>
}

/** What has been paid to go with the booking, or can be. */
function BookingMoney({ visit: v }: { visit: Visit }) {
  const { t, err, lang } = useMe(), nav = useGo(), pay = useBookingPay(v.hospital.id, v.id), b = v.booking!, open = useAction()
  const bill = () => void open.run(async () => nav.open({ at: 'bill', bill: await api<Bill>(`/patient/invoices/${v.hospital.id}/${b.invoiceId}`) }))
  return (
    <Card>
      <Row between><Muted>{t('bookingCharge')}</Muted><T bold color="brandText">{rupees(b.paidPaise || b.chargePaise)}</T></Row>
      <Row between><Muted>{t('atHospital')}</Muted><T bold>{rupees(b.laterPaise)}</T></Row>
      {v.holdUntil ? <Note tone="warn" icon="time">{t('holdNote', { time: clock(v.holdUntil, lang) })}</Note> : null}
      {pay.error || open.error ? <Note tone="bad">{err((pay.error ?? open.error)!)}</Note> : null}
      {b.paidPaise ? <Button small kind="ghost" icon="receipt" title={t('viewBill')} loading={!!open.busy} onPress={bill} /> : <Button small icon="lock-closed" title={t('payBooking', { amount: rupees(b.chargePaise) })} loading={pay.busy} onPress={pay.start} />}
    </Card>
  )
}

export function VisitPage({ visit }: { visit: Visit }) {
  const { me, t, err, lang } = useMe(), nav = useGo(), act = useAction()
  const d = useData<Visit[]>(core, '/patient/appointments?view=recent', { every: 20_000 }), v = d.data?.find((x) => x.id === visit.id) ?? visit
  const [sure, setSure] = useState(false), [said, setSaid] = useState<{ tone: 'good' | 'warn'; text: string }[]>([]), [rate, setRate] = useState(false)
  const h = me.hospitals.find((x) => x.tenantId === v.hospital.id), now = core.client.now(), at = `/patient/appointments/${v.hospital.id}/${v.id}`
  const open = ['SCHEDULED', 'CHECKED_IN', 'IN_PROGRESS'].includes(v.status), video = v.channel === 'TELE' && open, canJoin = video && v.joinFrom && v.joinUntil && now >= Date.parse(v.joinFrom) && now <= Date.parse(v.joinUntil)
  const cancel = () => act.run(async () => { const r = await post<{ refundAtHospital: boolean }>(`${at}/cancel`); setSure(false); setSaid([{ tone: 'good', text: t('cancelled') }, ...(r.refundAtHospital ? [{ tone: 'warn' as const, text: t('refund') }] : [])]); await d.reload() }, 'cancel')
  const join = () => act.run(async () => { const r = await post<{ url: string; doctorPresent: boolean }>(`${at}/tele/join`); await openPage(r.url); if (!r.doctorPresent) setSaid([{ tone: 'good', text: t('joinWaiting') }]) }, 'join')
  const feedback = (score: number, comment?: string) => act.run(async () => { try { await post(`${at}/feedback`, { score, comment }); setSaid([{ tone: 'good', text: t('thanks') }]) } catch (e) { if ((e as ApiError).code !== 'ALREADY') throw e; setSaid([{ tone: 'good', text: t('thanked') }]) } setRate(false) }, 'rate')
  const doctor = drName(v.doctor?.fullName, lang) ?? t('anyDoctor')
  return (
    <Screen onRefresh={d.reload}>
      <Gradient className="rounded-3xl">
        <View className="gap-2 p-5">
          <Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} />
          <T size="big" bold color="white" role="header">{`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`}</T>
          <T color="faint">{v.channel === 'TELE' ? t('video') : t('inPerson')}</T>
          {v.tokenNo !== null && v.channel === 'IN_PERSON' && open ? <View className="self-start rounded-2xl bg-white/15 px-4 py-2"><T size="head" bold color="white">{t('tokenNo', { n: v.tokenNo })}</T></View> : null}
        </View>
      </Gradient>
      {said.map((x) => <Note key={x.text} tone={x.tone}>{x.text}</Note>)}
      <Card className="!gap-3.5">
        <View className="flex-row items-center gap-3"><Avatar name={doctor} /><View className="flex-1"><T size="sub" bold>{doctor}</T><Muted>{v.hospital.name}</Muted></View></View>
        <Divider />
        <Fact icon="business" label={t('branch')} value={v.branch && v.branch.name !== v.hospital.name ? v.branch.name : null} />
        <Fact icon="location" value={v.branch?.address && v.channel === 'IN_PERSON' ? v.branch.address : null} />
        <Fact icon="person" label={t('forWhom')} value={v.patient && v.patient.relation !== 'SELF' ? v.patient.name : null} />
        <Fact icon="chatbox-ellipses" value={v.reason} />
        <Fact icon="card" value={v.feeWaived ? t('coveredByCard') : null} />
      </Card>
      {act.error && !sure && !rate ? <Note tone="bad">{err(act.error)}</Note> : null}
      {canJoin ? <><Button icon="videocam" title={t('joinVideo')} loading={act.busy === 'join'} onPress={() => void join()} /><Muted>{t('joinHint')}</Muted></> : video && v.joinFrom && now < Date.parse(v.joinFrom) ? <Note tone="info" icon="videocam">{t('joinFrom', { time: stamp(v.joinFrom, now, lang) })}</Note> : null}
      {v.booking ? <BookingMoney visit={v} /> : null}
      {v.canMove && h?.takes.bookings ? <Button kind="ghost" icon="time" title={t('move')} onPress={() => nav.open({ at: 'move', visit: v })} /> : null}
      <CallButton phone={v.branch?.phone ?? h?.phone} />
      {v.status === 'COMPLETED' && h?.takes.feedback && !said.length ? (rate ? <Card><Heading>{t('howWas')}</Heading><Score busy={act.busy === 'rate'} error={act.error} onSend={(s, c) => void feedback(s, c)} /></Card> : <Button kind="ghost" icon="star" title={t('howWas')} onPress={() => { act.clear(); setRate(true) }} />) : null}
      {v.canCancel ? <Button kind="danger" icon="close" title={t('cancelVisit')} onPress={() => { act.clear(); setSure(true) }} /> : null}
      {sure ? <Confirm icon="calendar" title={t('cancelAsk')} yes={t('cancelYes')} no={t('keepIt')} danger busy={act.busy === 'cancel'} error={act.error ? err(act.error) : null} onYes={() => void cancel()} onNo={() => setSure(false)}>{`${longDate(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`}</Confirm> : null}
    </Screen>
  )
}

/** Moving a visit keeps its doctor, its bill and its place in the records. */
export function Move({ visit: v }: { visit: Visit }) {
  const { t, err, lang } = useMe(), nav = useGo(), act = useAction(), [slot, setSlot] = useState<Free | null>(null), [ok, setOk] = useState<Free | null>(null)
  const move = () => act.run(async () => { await post(`/patient/appointments/${v.hospital.id}/${v.id}/reschedule`, { scheduledAt: slot!.time, ...(v.doctorId ? {} : { doctorId: slot!.doctorId }) }); setOk(slot) })
  if (ok) return <Screen><Result title={t('moved')} text={`${day(ok.time, lang)}, ${clock(ok.time, lang)}`}><Button title={t('done')} onPress={() => { nav.back(true); nav.go('visits') }} /></Result></Screen>
  return (
    <Screen foot={<>{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button title={slot ? t('moveTo', { when: `${day(slot.time, lang)}, ${clock(slot.time, lang)}` }) : t('pickTime')} disabled={!slot} loading={!!act.busy} onPress={() => void move()} /></>}>
      <T bold>{[drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].join(', ')}</T>
      <Muted>{t('moveSub', { when: `${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}` })}</Muted>
      <SlotPicker tenantId={v.hospital.id} branchId={v.branchId} doctorId={v.doctorId} value={slot} onChange={setSlot} />
    </Screen>
  )
}
