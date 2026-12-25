import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { ApiError, useAction, useData } from '@hms/mobile-core'
import { Avatar, Button, Card, Chips, Field, Heading, IconBadge, LinkRow, Muted, Note, Row, Screen, Sheet, T, YearPicker } from '../ui'
import { Show, useGo } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Listed, Place } from '../types'

export const yearOk = (y: string, now: number) => /^\d{4}$/.test(y) && +y >= 1900 && +y <= new Date(now).getUTCFullYear()
export interface NewPerson { fullName: string; gender: 'MALE' | 'FEMALE' | 'OTHER' | null; year: string }
export const personReady = (p: NewPerson, now: number) => p.fullName.trim().length >= 2 && (!p.year || yearOk(p.year, now))
export const personBody = (p: NewPerson) => ({ fullName: p.fullName.trim(), ...(p.gender ? { gender: p.gender } : {}), ...(p.year ? { birthYear: +p.year } : {}) })
export function PersonForm({ value: p, onChange }: { value: NewPerson; onChange: (p: NewPerson) => void }) {
  const { t } = useMe()
  return (
    <>
      <Field label={t('fullName')} autoComplete="off" maxLength={120} value={p.fullName} onChangeText={(fullName) => onChange({ ...p, fullName })} />
      <Chips label={t('gender')} value={p.gender} onChange={(gender) => onChange({ ...p, gender })} options={[{ value: 'FEMALE', label: t('female') }, { value: 'MALE', label: t('male') }, { value: 'OTHER', label: t('otherGender') }]} />
      <YearPicker label={t('birthYear')} back={t('decades')} max={new Date(core.client.now()).getFullYear()} value={p.year} onChange={(year) => onChange({ ...p, year })} />
    </>
  )
}
export function YearForm({ name, busy, error, onSend }: { name: string; busy: boolean; error: ApiError | null; onSend: (year: number) => void }) {
  const { t, err } = useMe(), [year, setYear] = useState('')
  return <><Muted>{t('yearSub', { name })}</Muted><YearPicker label={t('birthYear')} back={t('decades')} max={new Date(core.client.now()).getFullYear()} value={year} onChange={setYear} />{error ? <Note tone="bad">{err(error)}</Note> : null}<Button title={t('next')} loading={busy} disabled={!yearOk(year, core.client.now())} onPress={() => onSend(+year)} /></>
}

type Step = { is: 'pick'; people: Listed[] } | { is: 'year'; person: Listed } | { is: 'new' }
/** Connecting to a hospital. When it knows several people under this number the person says who they are; the app never guesses. */
function Join({ hospital, onClose, onDone }: { hospital: Place; onClose: () => void; onDone: () => void }) {
  const { t, err, refresh, me } = useMe(), act = useAction()
  const [step, setStep] = useState<Step | null>(null), [person, setPerson] = useState<NewPerson>({ fullName: me.identity.name ?? '', gender: null, year: '' })
  const join = (body: object) => act.run(async () => {
    try { await post(`/patient/hospitals/${hospital.id}/join`, body); await refresh(); onDone() } catch (e) {
      const x = e as ApiError, people = x.body?.['people'] as Listed[] | undefined
      if (x.code === 'CHOOSE_PERSON' && people?.length) return setStep({ is: 'pick', people })
      if (x.code === 'CONFIRM_YEAR' && people?.[0]) return setStep({ is: 'year', person: people[0] })
      if (x.code === 'NAME_NEEDED') return setStep({ is: 'new' })
      throw e
    }
  })
  useEffect(() => { void join({}) }, [])
  return (
    <Sheet icon="business" title={step?.is === 'pick' ? t('whoAreYou') : step?.is === 'year' ? t('yearTitle') : t('registerAt', { hospital: hospital.name })} closeLabel={t('close')} onClose={onClose}>
      {!step ? (act.error ? <><Note tone="bad">{err(act.error)}</Note><Button title={t('tryAgain')} onPress={() => void join({})} /></> : <Muted>{t('loading')}</Muted>) : step.is === 'pick' ? (
        <>
          <Muted>{t('whoAreYouSub', { hospital: hospital.name })}</Muted>
          {step.people.map((p) => <LinkRow key={p.patientId} lead={<Avatar name={p.name} />} title={p.name} onPress={() => (p.askYear ? (act.clear(), setStep({ is: 'year', person: p })) : void join({ patientId: p.patientId }))} />)}
          {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
          <Button kind="quiet" title={t('notListed')} onPress={() => { act.clear(); setStep({ is: 'new' }) }} />
        </>
      ) : step.is === 'year' ? <><YearForm name={step.person.name} busy={!!act.busy} error={act.error} onSend={(confirmYear) => void join({ patientId: step.person.patientId, confirmYear })} /><Button kind="quiet" title={t('notListed')} onPress={() => { act.clear(); setStep({ is: 'new' }) }} /></> : (
        <><Muted>{t('registerSub')}</Muted><PersonForm value={person} onChange={setPerson} />{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button title={t('register')} loading={!!act.busy} disabled={!personReady(person, core.client.now())} onPress={() => void join({ ...personBody(person), notListed: true })} /></>
      )}
    </Sheet>
  )
}

export default function Hospitals() {
  const { me, t } = useMe(), nav = useGo(), [q, setQ] = useState(''), [ask, setAsk] = useState(''), [on, setOn] = useState<Place | null>(null)
  useEffect(() => { const x = setTimeout(() => setAsk(q.trim()), 350); return () => clearTimeout(x) }, [q])
  const d = useData<Place[]>(core, `/public/hospitals${ask ? `?q=${encodeURIComponent(ask)}` : ''}`)
  return (
    <Screen onRefresh={d.reload}>
      {me.hospitals.length ? <><Heading>{t('yourHospitals')}</Heading>{me.hospitals.map((h) => <Card key={h.tenantId} tone="brand"><Row className="!flex-nowrap"><IconBadge icon="business" /><View className="flex-1"><T bold>{h.name}</T><Muted>{t('patientNo', { no: h.patientNo })}</Muted></View></Row></Card>)}<Heading>{t('addHospital')}</Heading></> : <Heading>{t('findHospital')}</Heading>}
      <Field icon="search" label={t('hospitalName')} autoCorrect={false} value={q} onChangeText={setQ} />
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'search', title: t('noneFound') }}>{(l) => <>{l.filter((h) => !me.hospitals.some((m) => m.tenantId === h.id)).map((h) => <LinkRow key={h.id} icon="business" title={h.name} onPress={() => setOn(h)} />)}</>}</Show>
      {on ? <Join hospital={on} onClose={() => setOn(null)} onDone={() => { setOn(null); nav.back(true) }} /> : null}
    </Screen>
  )
}
