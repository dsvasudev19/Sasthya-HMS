import { useEffect, useMemo, useState } from 'react'
import { Linking, View } from 'react-native'
import { addDays, clock, day, istToday, useAction, useData } from '@hms/mobile-core'
import { Button, Busy, Calendar, Card, Chip, Chips, Choice, Empty, Fact, Field, Heading, IconBadge, LinkRow, Muted, Note, Result, Row, Screen, Segmented, T, type Icon } from '../ui'
import { calendarWords, drName, rupees, Show, specialist, useBookingPay, useGo, useKey } from '../bits'
import { DoctorCard, PlaceCard } from '../cards'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { BookPick, Branch, Doctor, Free, Hospital, Visit } from '../types'

export type { Free }
const MAX_AHEAD = 60, LOOK = 14
/** Where the hospital publishes the free times of one doctor, or of anyone at the branch. */
const freePath = (tenantId: string, branchId: string, doctorId: string | null, date: string) => `/public/hospitals/${tenantId}/${doctorId ? `doctors/${doctorId}/` : ''}slots?date=${date}&branchId=${branchId}`
type Answer = ({ time: string } & ({ available: boolean } | { doctorId: string; doctorName: string | null }))[]
const readFree = (a: Answer, doctorId: string | null): Free[] => a.flatMap((s) => ('available' in s ? (s.available && doctorId ? [{ time: s.time, doctorId }] : []) : [{ time: s.time, doctorId: s.doctorId }]))

export function SlotPicker({ tenantId, branchId, doctorId, value, onChange }: { tenantId: string; branchId: string; doctorId: string | null; value: Free | null; onChange: (s: Free | null) => void }) {
  const { t, err, lang } = useMe(), today = istToday(core.client.now())
  const [date, setDate] = useState(today), [none, setNone] = useState(false), act = useAction()
  // Once a day is tapped the month folds away, so that its times are in sight without scrolling.
  const [choosing, setChoosing] = useState(true)
  const path = freePath(tenantId, branchId, doctorId, date), d = useData<Answer>(core, path, { save: false }), free = useMemo(() => (d.data ? readFree(d.data, doctorId) : null), [d.data, doctorId])
  useEffect(() => { onChange(null); setNone(false) }, [path])
  const first = () => act.run(async () => { for (let i = 0; i < LOOK; i++) { const x = addDays(today, i); if (readFree(await api<Answer>(freePath(tenantId, branchId, doctorId, x)), doctorId).length) return setDate(x) } setNone(true) })
  // With "any doctor" one time may be free with several: one button per time, and whoever is first in the list takes it.
  const times = useMemo(() => { const seen = new Set<string>(); return (free ?? []).filter((s) => !seen.has(s.time) && !!seen.add(s.time)) }, [free])
  const hour = (s: Free) => new Date(Date.parse(s.time) + 5.5 * 3_600_000).getUTCHours()
  const parts: [string, Icon, Free[]][] = [[t('morning'), 'partly-sunny', times.filter((s) => hour(s) < 12)], [t('afternoon'), 'sunny', times.filter((s) => hour(s) >= 12 && hour(s) < 17)], [t('evening'), 'moon', times.filter((s) => hour(s) >= 17)]]
  return (
    <>
      <Heading>{t('whichDay')}</Heading>
      {choosing
        ? <Card><Calendar value={date} min={today} max={addDays(today, MAX_AHEAD)} words={{ ...calendarWords(lang, t('prevMonth'), t('nextMonth')), month: t('pickMonth'), year: t('pickYear') }} onChange={(x) => { setDate(x); setChoosing(false) }} /></Card>
        : <LinkRow icon="calendar" title={day(`${date}T12:00:00+05:30`, lang)} sub={t('changeDay')} onPress={() => setChoosing(true)} />}
      <Heading>{t('whichTime')}</Heading>
      {choosing ? <T bold>{day(`${date}T12:00:00+05:30`, lang)}</T> : null}
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      {d.error ? <Note tone="bad" action={{ label: t('tryAgain'), onPress: () => void d.reload() }}>{err(d.error)}</Note> : free === null ? <Busy label={t('loading')} /> : !times.length ? <><Muted>{none ? t('noneSoon') : t('noTimes')}</Muted>{!none ? <Button small kind="ghost" title={t('firstFree')} loading={!!act.busy} onPress={() => void first()} /> : null}</>
        : parts.filter(([, , l]) => l.length).map(([label, icon, l]) => <Card key={label}><Row><IconBadge size="sm" tone="warn" icon={icon} /><T bold>{label}</T></Row><Row>{l.map((s) => <Chip key={s.time} label={clock(s.time, lang)} selected={value?.time === s.time} onPress={() => onChange(s)} />)}</Row></Card>)}
    </>
  )
}
export const CallButton = ({ phone }: { phone: string | null | undefined }) => { const { t } = useMe(); return phone ? <Button kind="ghost" icon="call" title={t('call', { phone })} onPress={() => void Linking.openURL(`tel:${phone}`)} /> : null }

/** Where one is in the four screens of a booking. */
const Step = ({ n }: { n: number }) => {
  const { t } = useMe()
  return <View accessible accessibilityLabel={t('stepOf', { n, total: 4 })} className="flex-row items-center gap-1.5">{[1, 2, 3, 4].map((i) => <View key={i} className={`h-1.5 flex-1 rounded-full ${i <= n ? 'bg-brand' : 'bg-line'}`} />)}</View>
}

/** Step 1: which hospital. Choosing one goes on. */
export default function Book() {
  const { me, t } = useMe(), nav = useGo()
  if (!me.hospitals.length) return <Screen><Empty icon="business-outline" title={t('noHospital')} action={{ label: t('chooseHospital'), onPress: () => nav.open({ at: 'hospitals' }) }}>{t('noHospitalSub')}</Empty></Screen>
  return (
    <Screen>
      <Step n={1} />
      <Heading>{t('where')}</Heading>
      {me.hospitals.map((h) => <AtHospital key={h.tenantId} h={h} />)}
    </Screen>
  )
}
function AtHospital({ h }: { h: Hospital }) {
  const { t } = useMe(), nav = useGo()
  const branches = useData<Branch[]>(core, `/public/hospitals/${h.tenantId}/branches`), main = branches.data?.find((b) => b.isMain) ?? branches.data?.[0]
  return (
    <>
      <PlaceCard name={h.name} address={main?.address} url={main?.photoUrl} selected={false} onPress={() => nav.open({ at: 'bookDoctor', tid: h.tenantId })} />
      {!h.takes.bookings ? <><Note tone="warn">{t('notTaking', { hospital: h.name })}</Note><CallButton phone={h.phone} /></> : null}
    </>
  )
}

/** Step 2: which doctor, at which branch, and in what way. */
export function BookDoctor({ tid }: { tid: string }) {
  const { me, t } = useMe(), nav = useGo(), h = me.hospitals.find((x) => x.tenantId === tid)
  const [branch, setBranch] = useState<string | null>(null), [how, setHow] = useState<'IN_PERSON' | 'TELE'>('IN_PERSON')
  const branches = useData<Branch[]>(core, `/public/hospitals/${tid}/branches`), at = branches.data?.find((b) => b.id === branch) ?? branches.data?.find((b) => b.isMain) ?? branches.data?.[0]
  const doctors = useData<Doctor[]>(core, at ? `/public/hospitals/${tid}/doctors?branchId=${at.id}` : null)
  if (!h) return <Screen><Empty icon="business-outline" title={t('noHospital')} /></Screen>
  if (!h.takes.bookings) return <Screen><Note tone="warn">{t('notTaking', { hospital: h.name })}</Note><CallButton phone={h.phone} /></Screen>
  const next = (doctor: Doctor | null) => { if (at) nav.open({ at: 'bookTime', pick: { tid, branch: at, how, doctor } }) }
  return (
    <Screen>
      <Step n={2} />
      <Show d={branches}>{(l) => (l.length > 1 ? <Chips label={t('branch')} value={at?.id ?? null} onChange={setBranch} options={l.map((b) => ({ value: b.id, label: b.name }))} /> : null)}</Show>
      {h.takes.video ? <><Heading>{t('how')}</Heading><Segmented value={how} onChange={setHow} options={[{ value: 'IN_PERSON', label: t('inPerson'), icon: 'business' }, { value: 'TELE', label: t('video'), icon: 'videocam' }]} /></> : null}
      <Heading>{t('doctor')}</Heading>
      <Show d={doctors}>{(l) => (
        <View className="gap-2.5">
          {l.some((d) => d.hasSchedule) && l.length > 1 ? <Choice lead={<IconBadge icon="people" />} title={t('anyDoctor')} onPress={() => next(null)} /> : null}
          {l.map((d) => <DoctorCard key={d.id} doctor={d} fee={how === 'TELE' ? d.feeTelePaise : d.feeInPersonPaise} selected={false} onPress={() => next(d)} />)}
        </View>
      )}</Show>
    </Screen>
  )
}

/** Step 3: which day and time. */
export function BookTime({ pick }: { pick: BookPick }) {
  const { me, t, lang } = useMe(), nav = useGo(), [slot, setSlot] = useState<Free | null>(null)
  if (pick.doctor && !pick.doctor.hasSchedule) return <Screen><Note tone="info">{t('callToBook')}</Note><CallButton phone={pick.branch.phone ?? me.hospitals.find((x) => x.tenantId === pick.tid)?.phone} /></Screen>
  return (
    <Screen foot={<Button title={slot ? t('next') : t('pickTime')} disabled={!slot} onPress={() => nav.open({ at: 'bookConfirm', pick, slot: slot! })} />}>
      <Step n={3} />
      {slot ? <Note tone="good" icon="time">{`${day(slot.time, lang)}, ${clock(slot.time, lang)}`}</Note> : null}
      <SlotPicker tenantId={pick.tid} branchId={pick.branch.id} doctorId={pick.doctor?.id ?? null} value={slot} onChange={setSlot} />
    </Screen>
  )
}

/** Step 4: what is about to be booked, for whom, and what it costs. */
export function BookConfirm({ pick, slot }: { pick: BookPick; slot: Free }) {
  const { me, t, err, lang } = useMe(), nav = useGo(), act = useAction(), key = useKey(), h = me.hospitals.find((x) => x.tenantId === pick.tid)
  const [who, setWho] = useState<string | null>(null), [reason, setReason] = useState('')
  const cover = useData<{ card: { planName: string; inPerson: number; tele: number } | null }>(core, `/patient/hospitals/${pick.tid}/cover?patientId=${who ?? h?.patientId}`, { save: false })
  if (!h) return <Screen><Empty icon="business-outline" title={t('noHospital')} /></Screen>
  const d = pick.doctor, tele = pick.how === 'TELE', fee = tele ? d?.feeTelePaise : d?.feeInPersonPaise
  const card = cover.data?.card, left = card ? (tele ? card.tele : card.inPerson) : 0, now = left > 0 ? 0 : (tele ? d?.bookingTelePaise : d?.bookingInPersonPaise) ?? 0
  const book = () => act.run(async () => {
    const visit = await post<Visit>('/patient/appointments', { tenantId: pick.tid, branchId: pick.branch.id, doctorId: slot.doctorId, scheduledAt: slot.time, channel: pick.how, reason: reason.trim() || undefined, patientId: who ?? h.patientId }, key.get())
    // The booking screens are done with: going back from the confirmation must not offer to book it again.
    nav.go(nav.tab); nav.go('visits', { at: 'booked', visit, tid: pick.tid })
  })
  return (
    <Screen foot={<>{act.error ? <Note tone="bad">{act.error.unreachable ? t('bookMaybe') : err(act.error)}</Note> : null}<Button title={now > 0 ? t('continuePay', { amount: rupees(now) }) : t('confirmBook', { when: `${day(slot.time, lang)}, ${clock(slot.time, lang)}` })} loading={!!act.busy} onPress={() => void book()} /></>}>
      <Step n={4} />
      <Card className="!gap-3">
        <Fact icon="person" label={t('doctor')} value={[drName(d?.name ?? slot.doctorName, lang) ?? t('anyDoctor'), specialist(d?.specialty, t)].filter(Boolean).join(' · ')} />
        <Fact icon="calendar" label={t('whichDay')} value={day(slot.time, lang)} />
        <Fact icon="time" label={t('whichTime')} value={clock(slot.time, lang)} />
        <Fact icon={tele ? 'videocam' : 'business'} label={t('where')} value={[h.name, pick.branch.name].join(' · ')} />
      </Card>
      {left > 0 ? <Note tone="good" icon="card">{t('freeWithCard', { plan: card!.planName, n: left })}</Note> : null}
      {fee && left <= 0 ? <Card><Row between><Muted>{t('consultFee')}</Muted><T bold>{rupees(fee)}</T></Row>{now > 0 ? <><Row between><Muted>{t('bookingCharge')}</Muted><T bold color="brandText">{rupees(now)}</T></Row><Row between><Muted>{t('atHospital')}</Muted><T bold>{rupees(fee - now)}</T></Row><Muted>{t('bookingNote')}</Muted></> : null}</Card> : null}
      {h.people.length > 1 ? <Chips label={t('forWhom')} value={who ?? h.patientId} onChange={(v) => { setWho(v); key.renew() }} options={h.people.map((p) => ({ value: p.id, label: p.relation === 'SELF' ? t('you') : p.name }))} /> : null}
      <Field label={t('reason')} icon="chatbox-ellipses-outline" maxLength={300} value={reason} onChangeText={(x) => { setReason(x); key.renew() }} />
      <Note tone="warn" icon="medkit">{t('reasonHint')}</Note>
    </Screen>
  )
}

/** After booking. Where there is a booking charge, the visit is not booked until it is paid; the time is only held. */
export function Booked({ visit, tid }: { visit: Visit; tid: string }) {
  const { me, t, err, lang } = useMe(), nav = useGo(), h = me.hospitals.find((x) => x.tenantId === tid), pay = useBookingPay(tid, visit.id)
  // The list of visits says what can be paid; the answer to booking does not.
  const coming = useData<Visit[]>(core, '/patient/appointments?view=upcoming', { save: false }), now = coming.data?.find((v) => v.id === visit.id), booking = now?.booking
  const unpaid = (now?.status ?? visit.status) === 'PENDING_PAYMENT', holdUntil = now?.holdUntil ?? visit.payment?.holdUntil
  return (
    <Screen>
      <Result mood={unpaid ? 'warn' : 'good'} title={unpaid ? t('payToConfirm') : t('booked')} text={unpaid && holdUntil ? t('holdNote', { time: clock(holdUntil, lang) }) : undefined}>
        <Card className="!gap-3">
          <Fact icon="calendar" label={t('whichDay')} value={day(visit.scheduledAt, lang)} />
          <Fact icon="time" label={t('whichTime')} value={clock(visit.scheduledAt, lang)} />
          <Fact icon="business" label={t('where')} value={h?.name} />
          {!unpaid && visit.tokenNo !== null && visit.channel === 'IN_PERSON' ? <View className="items-center rounded-2xl bg-brandSoft py-3"><T size="big" bold color="brandText">{t('tokenNo', { n: visit.tokenNo })}</T></View> : null}
        </Card>
        {pay.error ? <Note tone="bad">{err(pay.error)}</Note> : null}
        {booking?.chargePaise ? <><Button icon="lock-closed" title={t('payBooking', { amount: rupees(booking.chargePaise) })} loading={pay.busy} onPress={pay.start} /><Muted>{t('bookingNote')}</Muted><Button kind="quiet" title={t('payLater')} onPress={() => nav.go('visits')} /></> : <Button title={t('done')} onPress={() => nav.go('visits')} />}
      </Result>
    </Screen>
  )
}
