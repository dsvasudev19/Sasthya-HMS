import { useState } from 'react'
import { clock, day, longDate, stamp, useAction, useData } from '@hms/mobile-core'
import { Button, Card, Chip, Chips, Confirm, Empty, Field, Heading, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import type { ApiError } from '@hms/mobile-core'
import { drName, More, openPage, PersonPick, Show, useGo, usePages } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Status, Visit } from '../types'
import { CallButton, SlotPicker, type Free } from './Book'

export const statusTone = (s: Status) => ({ SCHEDULED: 'info', CHECKED_IN: 'warn', IN_PROGRESS: 'good', COMPLETED: 'good', CANCELLED: 'plain', NO_SHOW: 'plain' } as const)[s]
function Line({ v }: { v: Visit }) {
  const nav = useGo(), { t, lang } = useMe()
  return (
    <Card onPress={() => nav.open({ at: 'visit', visit: v })} label={`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}, ${t(`st${v.status}`)}`}>
      <Row between><T bold>{`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`}</T><Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} /></Row>
      <Muted>{[v.patient?.relation !== 'SELF' ? v.patient?.name : null, drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.channel === 'TELE' ? t('video') : null, v.hospital.name].filter(Boolean).join(' · ')}</Muted>
    </Card>
  )
}
export default function Visits() {
  const { me, t } = useMe(), nav = useGo(), [view, setView] = useState<'upcoming' | 'past'>('upcoming'), [who, setWho] = useState<string | null>(null)
  const of = who ? `&patientId=${who}` : ''
  const next = useData<Visit[]>(core, `/patient/appointments?view=upcoming${of}`, { every: 30_000 }), past = usePages<Visit>(`/patient/appointments?view=past${of}`, (a) => a as Visit[], (v) => v.scheduledAt)
  return (
    <Screen onRefresh={async () => { await Promise.all([next.reload(), past.d.reload()]) }} foot={<Button icon="calendar" title={t('book')} onPress={() => nav.open({ at: 'book' })} />}>
      <Chips value={view} onChange={setView} options={[{ value: 'upcoming', label: t('coming') }, { value: 'past', label: t('past') }]} />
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

export function VisitPage({ visit }: { visit: Visit }) {
  const { me, t, err, lang } = useMe(), nav = useGo(), act = useAction()
  const d = useData<Visit[]>(core, '/patient/appointments?view=recent', { every: 20_000 }), v = d.data?.find((x) => x.id === visit.id) ?? visit
  const [sure, setSure] = useState(false), [said, setSaid] = useState<{ tone: 'good' | 'warn'; text: string }[]>([]), [rate, setRate] = useState(false)
  const h = me.hospitals.find((x) => x.tenantId === v.hospital.id), now = core.client.now(), at = `/patient/appointments/${v.hospital.id}/${v.id}`
  const open = ['SCHEDULED', 'CHECKED_IN', 'IN_PROGRESS'].includes(v.status), video = v.channel === 'TELE' && open, canJoin = video && v.joinFrom && v.joinUntil && now >= Date.parse(v.joinFrom) && now <= Date.parse(v.joinUntil)
  const cancel = () => act.run(async () => { const r = await post<{ refundAtHospital: boolean }>(`${at}/cancel`); setSure(false); setSaid([{ tone: 'good', text: t('cancelled') }, ...(r.refundAtHospital ? [{ tone: 'warn' as const, text: t('refund') }] : [])]); await d.reload() }, 'cancel')
  const join = () => act.run(async () => { const r = await post<{ url: string; doctorPresent: boolean }>(`${at}/tele/join`); await openPage(r.url); if (!r.doctorPresent) setSaid([{ tone: 'good', text: t('joinWaiting') }]) }, 'join')
  const feedback = (score: number, comment?: string) => act.run(async () => { try { await post(`${at}/feedback`, { score, comment }); setSaid([{ tone: 'good', text: t('thanks') }]) } catch (e) { if ((e as ApiError).code !== 'ALREADY') throw e; setSaid([{ tone: 'good', text: t('thanked') }]) } setRate(false) }, 'rate')
  return (
    <Screen onRefresh={d.reload}>
      <Row between><T size="head" bold role="header">{`${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`}</T><Tag tone={statusTone(v.status)} label={t(`st${v.status}`)} /></Row>
      {said.map((x) => <Note key={x.text} tone={x.tone}>{x.text}</Note>)}
      <Card>
        <T bold>{drName(v.doctor?.fullName, lang) ?? t('anyDoctor')}</T>
        <Muted>{[v.hospital.name, v.branch && v.branch.name !== v.hospital.name ? v.branch.name : null].filter(Boolean).join(', ')}</Muted>
        {v.branch?.address && v.channel === 'IN_PERSON' ? <Muted>{v.branch.address}</Muted> : null}
        {v.patient && v.patient.relation !== 'SELF' ? <Muted>{`${t('forWhom')}: ${v.patient.name}`}</Muted> : null}
        {v.tokenNo !== null && v.channel === 'IN_PERSON' && open ? <T bold>{t('tokenNo', { n: v.tokenNo })}</T> : null}
        {v.reason ? <T>{v.reason}</T> : null}
        {v.feeWaived ? <Muted>{t('coveredByCard')}</Muted> : null}
      </Card>
      {act.error && !sure && !rate ? <Note tone="bad">{err(act.error)}</Note> : null}
      {canJoin ? <><Button icon="videocam" title={t('joinVideo')} loading={act.busy === 'join'} onPress={() => void join()} /><Muted>{t('joinHint')}</Muted></> : video && v.joinFrom && now < Date.parse(v.joinFrom) ? <Note tone="info">{t('joinFrom', { time: stamp(v.joinFrom, now, lang) })}</Note> : null}
      {v.canMove && h?.takes.bookings ? <Button kind="ghost" icon="time" title={t('move')} onPress={() => nav.open({ at: 'move', visit: v })} /> : null}
      <CallButton phone={v.branch?.phone ?? h?.phone} />
      {v.canCancel ? <Button kind="quiet" title={t('cancelVisit')} onPress={() => { act.clear(); setSure(true) }} /> : null}
      {v.status === 'COMPLETED' && h?.takes.feedback && !said.length ? (rate ? <Card><Heading>{t('howWas')}</Heading><Score busy={act.busy === 'rate'} error={act.error} onSend={(s, c) => void feedback(s, c)} /></Card> : <Button kind="ghost" icon="chatbubble-ellipses" title={t('howWas')} onPress={() => { act.clear(); setRate(true) }} />) : null}
      {sure ? <Confirm title={t('cancelAsk')} yes={t('cancelYes')} no={t('keepIt')} danger busy={act.busy === 'cancel'} error={act.error ? err(act.error) : null} onYes={() => void cancel()} onNo={() => setSure(false)}>{`${longDate(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}`}</Confirm> : null}
    </Screen>
  )
}

/** Moving a visit keeps its doctor, its bill and its place in the records. */
export function Move({ visit: v }: { visit: Visit }) {
  const { t, err, lang } = useMe(), nav = useGo(), act = useAction(), [slot, setSlot] = useState<Free | null>(null), [ok, setOk] = useState<Free | null>(null)
  const move = () => act.run(async () => { await post(`/patient/appointments/${v.hospital.id}/${v.id}/reschedule`, { scheduledAt: slot!.time, ...(v.doctorId ? {} : { doctorId: slot!.doctorId }) }); setOk(slot) })
  if (ok) return <Screen><Empty icon="checkmark-circle-outline" title={t('moved')}>{`${day(ok.time, lang)}, ${clock(ok.time, lang)}`}</Empty><Button title={t('done')} onPress={() => { nav.back(true); nav.go('visits') }} /></Screen>
  return (
    <Screen foot={<>{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button title={slot ? t('moveTo', { when: `${day(slot.time, lang)}, ${clock(slot.time, lang)}` }) : t('pickTime')} disabled={!slot} loading={!!act.busy} onPress={() => void move()} /></>}>
      <T bold>{[drName(v.doctor?.fullName, lang) ?? t('anyDoctor'), v.hospital.name].join(', ')}</T>
      <Muted>{t('moveSub', { when: `${day(v.scheduledAt, lang)}, ${clock(v.scheduledAt, lang)}` })}</Muted>
      <SlotPicker tenantId={v.hospital.id} branchId={v.branchId} doctorId={v.doctorId} value={slot} onChange={setSlot} />
    </Screen>
  )
}
