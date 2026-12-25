import { longDate, useData } from '@hms/mobile-core'
import { View } from 'react-native'
import { Button, Card, Fact, Gradient, IconBadge, LinkRow, Note, Row, Screen, T, Tag, type Icon, type Tone } from '../ui'
import { drName, Leaf, PersonPick, Show, useGo, useOpenFile } from '../bits'
import { core } from '../core'
import { useMe } from '../session'
import type { Stay } from '../types'
import { useState } from 'react'

export default function Stays() {
  const { me, t, lang } = useMe(), nav = useGo(), [who, setWho] = useState<string | null>(null)
  const d = useData<Stay[]>(core, `/patient/admissions${who ? `?patientId=${who}` : ''}`)
  return (
    <Screen onRefresh={d.reload}>
      <PersonPick all value={who} onChange={setWho} hospitals={me.hospitals} />
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'bed-outline', title: t('noStays') }}>{(l) => (
        <>{l.map((s) => <LinkRow key={s.id} lead={<Leaf at={s.admittedAt} tone={s.status === 'ADMITTED' ? 'warn' : 'brand'} />} badge={s.status === 'ADMITTED' ? <IconBadge size="sm" tone="warn" icon="bed" /> : null} title={`${longDate(s.admittedAt, lang)}, ${s.hospital.name}`} sub={[s.patient && s.patient.relation !== 'SELF' ? s.patient.name : null, s.status === 'ADMITTED' ? t('inHospital') : s.dischargedAt ? t('leftOn', { date: longDate(s.dischargedAt, lang) }) : null].filter(Boolean).join(' · ')} onPress={() => nav.open({ at: 'stayDetail', stay: s })} />)}</>
      )}</Show>
    </Screen>
  )
}

/** One part of the summary, with its own picture; nothing where the hospital wrote nothing. */
function Part({ icon, title, text, tone }: { icon: Icon; title: string; text?: string | null; tone?: Tone }) {
  return text ? <Card tone={tone}><Row className="!flex-nowrap"><IconBadge size="sm" tone={tone ?? 'brand'} icon={icon} /><T bold className="flex-1">{title}</T></Row><T>{text}</T></Card> : null
}
export function StayPage({ stay }: { stay: Stay }) {
  const { t, lang } = useMe(), nav = useGo(), file = useOpenFile()
  const d = useData<Stay[]>(core, '/patient/admissions'), s = d.data?.find((x) => x.id === stay.id) ?? stay, w = s.summary
  return (
    <Screen onRefresh={d.reload}>
      <Gradient className="rounded-3xl">
        <View className="gap-2 p-5">
          <Tag tone={s.status === 'ADMITTED' ? 'warn' : 'good'} label={s.status === 'ADMITTED' ? t('inHospital') : t('discharged')} />
          <T size="big" bold color="white" role="header">{longDate(s.admittedAt, lang)}</T>
          <T size="small" color="faint">{[s.admissionNo, s.hospital.name].filter(Boolean).join(' · ')}</T>
        </View>
      </Gradient>
      <Card className="!gap-3.5">
        <Fact icon="clipboard" label={t('admittedFor')} value={s.reason} />
        <Fact icon="person" label={t('doctor')} value={drName(s.doctor, lang)} />
        <Fact icon="bed" value={s.ward} />
        <Fact icon="home" label={t(s.dischargedAt ? 'dischargedOn' : 'expectedHome')} value={s.dischargedAt ? longDate(s.dischargedAt, lang) : s.expectedDischargeOn ? longDate(s.expectedDischargeOn, lang) : null} />
      </Card>
      {w ? (
        <>
          <Part icon="pulse" title={t('diagnosis')} text={w.diagnosis} /><Part icon="reader" title={t('whatHappened')} text={w.course} /><Part icon="bandage" title={t('treatmentGiven')} text={w.treatment} />
          <Part icon="body" title={t('conditionLeaving')} text={w.condition} />
          <Part icon="medkit" title={t('takeHome')} text={[...(w.takeHome ?? []).map((m) => [m.name, m.dose, m.howOften, m.days ? t('days', { n: m.days }) : null, m.instructions].filter(Boolean).join(', ')), w.medicines].filter(Boolean).join('\n')} />
          <Part icon="bulb" tone="info" title={t('advice')} text={w.advice} /><Part icon="warning" tone="bad" title={t('warningSigns')} text={w.warningSigns} />
          {w.followUpOn ? <Card tone="brand"><Row className="!flex-nowrap"><IconBadge icon="calendar" /><T bold className="flex-1">{t('followUp', { date: longDate(w.followUpOn, lang) })}</T></Row></Card> : null}
        </>
      ) : s.status === 'ADMITTED' ? <Note tone="info" icon="hourglass">{t('summaryLater')}</Note> : null}
      {w ? <Button icon="document-text" title={t('summaryPdf')} onPress={() => file.open(`/patient/discharge-summaries/${s.hospital.id}/${s.id}`)} /> : null}
      {s.invoiceId ? <Button kind="ghost" icon="receipt" title={t('finalBill')} onPress={() => nav.go('bills')} /> : <Button kind="ghost" icon="receipt" title={t('billSoFar')} onPress={() => file.open(`/patient/stay-bills/${s.hospital.id}/${s.id}`)} />}
    </Screen>
  )
}
