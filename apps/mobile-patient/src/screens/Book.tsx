import { useEffect, useMemo, useState } from 'react'
import { Linking } from 'react-native'
import { addDays, clock, day, istToday, useAction, useData } from '@hms/mobile-core'
import { Button, Calendar, Card, Chip, Chips, Empty, Field, Heading, Muted, Note, Row, Screen, T } from '@hms/ui-native'
import { calendarWords, drName, rupees, Show, useGo, useKey } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { Branch, Doctor, Visit } from '../types'

export interface Free { time: string; doctorId: string; doctorName?: string | null }
const MAX_AHEAD = 60, LOOK = 14
/** Where the hospital publishes the free times of one doctor, or of anyone at the branch. */
const freePath = (tenantId: string, branchId: string, doctorId: string | null, date: string) => `/public/hospitals/${tenantId}/${doctorId ? `doctors/${doctorId}/` : ''}slots?date=${date}&branchId=${branchId}`
type Answer = ({ time: string } & ({ available: boolean } | { doctorId: string; doctorName: string | null }))[]
const readFree = (a: Answer, doctorId: string | null): Free[] => a.flatMap((s) => ('available' in s ? (s.available && doctorId ? [{ time: s.time, doctorId }] : []) : [{ time: s.time, doctorId: s.doctorId }]))

export function SlotPicker({ tenantId, branchId, doctorId, value, onChange }: { tenantId: string; branchId: string; doctorId: string | null; value: Free | null; onChange: (s: Free | null) => void }) {
  const { t, err, lang } = useMe(), today = istToday(core.client.now())
  const [date, setDate] = useState(today), [none, setNone] = useState(false), act = useAction()
  const path = freePath(tenantId, branchId, doctorId, date), d = useData<Answer>(core, path, { save: false }), free = useMemo(() => (d.data ? readFree(d.data, doctorId) : null), [d.data, doctorId])
  useEffect(() => { onChange(null); setNone(false) }, [path])
  const first = () => act.run(async () => { for (let i = 0; i < LOOK; i++) { const x = addDays(today, i); if (readFree(await api<Answer>(freePath(tenantId, branchId, doctorId, x)), doctorId).length) return setDate(x) } setNone(true) })
  // With "any doctor" one time may be free with several: one button per time, and whoever is first in the list takes it.
  const times = useMemo(() => { const seen = new Set<string>(); return (free ?? []).filter((s) => !seen.has(s.time) && !!seen.add(s.time)) }, [free])
  const hour = (s: Free) => new Date(Date.parse(s.time) + 5.5 * 3_600_000).getUTCHours()
  const parts = [[t('morning'), times.filter((s) => hour(s) < 12)], [t('afternoon'), times.filter((s) => hour(s) >= 12 && hour(s) < 17)], [t('evening'), times.filter((s) => hour(s) >= 17)]] as const
  return (
    <>
      <Heading>{t('whichDay')}</Heading>
      <Card><Calendar key={date.slice(0, 7)} value={date} min={today} max={addDays(today, MAX_AHEAD)} onChange={setDate} words={calendarWords(lang, t('back'), t('next'))} /></Card>
      <Heading>{t('whichTime')}</Heading>
      <T bold>{day(`${date}T12:00:00+05:30`, lang)}</T>
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      {d.error ? <Note tone="bad" action={{ label: t('tryAgain'), onPress: () => void d.reload() }}>{err(d.error)}</Note> : free === null ? <Muted>{t('loading')}</Muted> : !times.length ? <><Muted>{none ? t('noneSoon') : t('noTimes')}</Muted>{!none ? <Button small kind="ghost" title={t('firstFree')} loading={!!act.busy} onPress={() => void first()} /> : null}</>
        : parts.filter(([, l]) => l.length).map(([label, l]) => <Card key={label}><T size="small" bold>{label}</T><Row>{l.map((s) => <Chip key={s.time} label={clock(s.time, lang)} selected={value?.time === s.time} onPress={() => onChange(s)} />)}</Row></Card>)}
    </>
  )
}
export const CallButton = ({ phone }: { phone: string | null | undefined }) => { const { t } = useMe(); return phone ? <Button kind="ghost" icon="call" title={t('call', { phone })} onPress={() => void Linking.openURL(`tel:${phone}`)} /> : null }

export default function Book({ tenantId: start }: { tenantId?: string }) {
  const { me, t, err, lang } = useMe(), nav = useGo(), act = useAction(), key = useKey()
  const [tid, setTid] = useState(start ?? me.hospitals[0]?.tenantId ?? ''), h = me.hospitals.find((x) => x.tenantId === tid)
  const [who, setWho] = useState<string | null>(null), [branch, setBranch] = useState<string | null>(null), [how, setHow] = useState<'IN_PERSON' | 'TELE'>('IN_PERSON'), [doc, setDoc] = useState<string | 'any' | null>(null), [slot, setSlot] = useState<Free | null>(null), [reason, setReason] = useState(''), [made, setMade] = useState<Visit | null>(null)
  const branches = useData<Branch[]>(core, tid ? `/public/hospitals/${tid}/branches` : null), at = branches.data?.find((b) => b.id === branch) ?? branches.data?.find((b) => b.isMain) ?? branches.data?.[0]
  const doctors = useData<Doctor[]>(core, tid && at ? `/public/hospitals/${tid}/doctors?branchId=${at.id}` : null)
  // Another choice is another booking: a new id, so that only a repeat of the very same one counts as a repeat.
  useEffect(() => { key.renew(); act.clear() }, [tid, who, at?.id, how, doc, slot?.time])
  useEffect(() => { setDoc(null); setSlot(null) }, [tid, at?.id])
  if (!h) return <Screen><Empty icon="business-outline" title={t('noHospital')} action={{ label: t('chooseHospital'), onPress: () => nav.open({ at: 'hospitals' }) }}>{t('noHospitalSub')}</Empty></Screen>
  if (made) return <Screen><Empty icon="checkmark-circle-outline" title={t('booked')}>{`${day(made.scheduledAt, lang)}, ${clock(made.scheduledAt, lang)}`}</Empty>{made.tokenNo !== null && how === 'IN_PERSON' ? <T center bold>{t('tokenNo', { n: made.tokenNo })}</T> : null}<Button title={t('done')} onPress={() => { nav.back(true); nav.go('visits') }} /></Screen>
  const chosen = doctors.data?.find((d) => d.id === doc), anyone = doctors.data?.some((d) => d.hasSchedule), fee = how === 'TELE' ? chosen?.feeTelePaise : chosen?.feeInPersonPaise
  const book = () => act.run(async () => { const v = await post<Visit>('/patient/appointments', { tenantId: tid, branchId: at!.id, doctorId: slot!.doctorId, scheduledAt: slot!.time, channel: how, reason: reason.trim() || undefined, patientId: who ?? h.patientId }, key.get()); key.renew(); setMade(v) })
  return (
    <Screen foot={h.takes.bookings ? <>{act.error ? <Note tone="bad">{act.error.unreachable ? t('bookMaybe') : err(act.error)}</Note> : null}<Button title={slot ? t('confirmBook', { when: `${day(slot.time, lang)}, ${clock(slot.time, lang)}` }) : t('pickTime')} disabled={!slot} loading={!!act.busy} onPress={() => void book()} /></> : undefined}>
      {me.hospitals.length > 1 ? <Chips label={t('where')} value={tid} onChange={(v) => { setTid(v); setWho(null); setBranch(null); setHow('IN_PERSON') }} options={me.hospitals.map((x) => ({ value: x.tenantId, label: x.name }))} /> : <T bold>{h.name}</T>}
      {!h.takes.bookings ? <><Note tone="warn">{t('notTaking', { hospital: h.name })}</Note><CallButton phone={h.phone} /></> : (
        <>
          {h.people.length > 1 ? <Chips label={t('forWhom')} value={who ?? h.patientId} onChange={setWho} options={h.people.map((p) => ({ value: p.id, label: p.relation === 'SELF' ? t('you') : p.name }))} /> : null}
          <Show d={branches}>{(l) => (l.length > 1 ? <Chips label={t('branch')} value={at?.id ?? null} onChange={setBranch} options={l.map((b) => ({ value: b.id, label: b.name }))} /> : null)}</Show>
          {h.takes.video ? <Chips label={t('how')} value={how} onChange={setHow} options={[{ value: 'IN_PERSON', label: t('inPerson') }, { value: 'TELE', label: t('video') }]} /> : null}
          <Show d={doctors}>{(l) => <Chips label={t('doctor')} value={doc} onChange={setDoc} options={[...(anyone && l.length > 1 ? [{ value: 'any', label: t('anyDoctor') }] : []), ...l.map((d) => ({ value: d.id, label: [drName(d.name, lang), d.specialty].filter(Boolean).join(', ') }))]} />}</Show>
          {fee ? <Muted>{t('fee', { fee: rupees(fee) })}</Muted> : null}
          {chosen && !chosen.hasSchedule ? <><Note tone="info">{t('callToBook')}</Note><CallButton phone={at?.phone ?? h.phone} /></> : at && doc ? <SlotPicker tenantId={tid} branchId={at.id} doctorId={doc === 'any' ? null : doc} value={slot} onChange={setSlot} /> : null}
          {slot ? <Field label={t('reason')} maxLength={300} value={reason} onChangeText={(x) => { setReason(x); key.renew() }} /> : null}
          <Muted>{t('reasonHint')}</Muted>
        </>
      )}
    </Screen>
  )
}
