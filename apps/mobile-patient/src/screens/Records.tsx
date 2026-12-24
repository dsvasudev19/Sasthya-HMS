import { useState } from 'react'
import { View } from 'react-native'
import { ApiError, longDate, pickFile, useAction, useWaiting, type Picked } from '@hms/mobile-core'
import { Button, Card, Chips, Field, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { drName, More, PersonPick, Show, useGo, useGuard, useOpenFile, usePages } from '../bits'
import { core } from '../core'
import { useMe } from '../session'
import type { Flag, Paper, Report, Rx, ScanReport } from '../types'

const flagKey = (f: Flag | null) => (f === null || f === 'NORMAL' ? null : ({ LOW: 'low', HIGH: 'high', CRITICAL_LOW: 'veryLow', CRITICAL_HIGH: 'veryHigh', ABNORMAL: 'unusual' } as const)[f] ?? 'unusual')
export default function Records() {
  const { me, t, err, lang } = useMe(), nav = useGo(), [kind, setKind] = useState<'rx' | 'lab' | 'scan' | 'papers'>('rx'), [who, setWho] = useState<string | null>(null), file = useOpenFile()
  const of = who ? `patientId=${who}` : ''
  const rx = usePages<Rx>(`/patient/records?only=visits${of && `&${of}`}`, (a) => a.consultations as Rx[], (r) => r.date), lab = usePages<Report>(`/patient/records?only=labs${of && `&${of}`}`, (a) => a.labReports as Report[], (r) => r.date), scans = usePages<ScanReport>(`/patient/records?only=scans${of && `&${of}`}`, (a) => (a.scanReports ?? []) as ScanReport[], (r) => r.date), papers = usePages<Paper>(`/patient/documents${of && `?${of}`}`, (a) => a as Paper[], (r) => r.createdAt)
  const name = (p: { relation: string; name: string } | null) => (p && p.relation !== 'SELF' ? p.name : null)
  return (
    <Screen onRefresh={async () => { await Promise.all([rx.d.reload(), lab.d.reload(), scans.d.reload(), papers.d.reload()]) }}>
      <Chips value={kind} onChange={setKind} options={[{ value: 'rx', label: t('prescriptions') }, { value: 'lab', label: t('labReports') }, ...(scans.all.length || kind === 'scan' ? [{ value: 'scan' as const, label: t('scanReports') }] : []), { value: 'papers', label: t('papers') }]} />
      <PersonPick all value={who} onChange={setWho} hospitals={me.hospitals} />
      {file.error ? <Note tone="bad">{err(file.error)}</Note> : null}
      {kind === 'rx' ? <Show d={rx.d} isEmpty={() => !rx.all.length} empty={{ icon: 'medical-outline', title: t('noRx') }}>{() => (
        <>{rx.all.map((r) => (
          <Card key={r.id}>
            <T bold>{longDate(r.date, lang)}</T><Muted>{[name(r.patient), drName(r.doctor, lang), r.hospital.name].filter(Boolean).join(' · ')}</Muted>
            {r.diagnosis ? <T>{r.diagnosis}</T> : null}
            {r.items.map((i) => <View key={i.id}><T bold size="small">{[i.name, i.dose].filter(Boolean).join(', ')}</T><Muted>{[i.frequency, i.durationDays ? t('days', { n: i.durationDays }) : null, i.instructions].filter(Boolean).join(' · ')}</Muted></View>)}
            {r.advice ? <><T size="small" color="muted">{t('advice')}</T><T>{r.advice}</T></> : null}
            {r.followUpOn ? <T bold>{t('followUp', { date: longDate(r.followUpOn, lang) })}</T> : null}
            <Button small kind="ghost" icon="document-text" title={t('openPdf')} loading={file.busy === r.id} onPress={() => void file.open(`/patient/prescriptions/${r.hospital.id}/${r.id}`, r.id)} />
          </Card>
        ))}<More p={rx} /></>
      )}</Show> : null}
      {kind === 'lab' ? <Show d={lab.d} isEmpty={() => !lab.all.length} empty={{ icon: 'flask-outline', title: t('noLab'), text: t('noLabSub') }}>{() => (
        <><Muted>{t('askDoctor')}</Muted>{lab.all.map((r) => (
          <Card key={r.id}>
            <Row between><T bold>{longDate(r.date, lang)}</T>{r.version > 1 ? <Tag tone="warn" label={t('corrected')} /> : null}</Row><Muted>{[name(r.patient), r.orderNo, r.hospital.name].filter(Boolean).join(' · ')}</Muted>
            {r.items.map((i) => { const f = flagKey(i.flag); return <View key={i.id}><T bold size="small">{`${i.testName}: ${i.resultText ?? i.resultValue ?? '-'}${i.unit ? ` ${i.unit}` : ''}`}</T>{f ? <T size="small" color="red">{t(f)}</T> : null}{i.refRange ? <Muted>{t('range', { range: i.refRange })}</Muted> : null}{i.notes ? <Muted>{i.notes}</Muted> : null}</View> })}
            {r.amendments.map((a) => <Note key={a.version} tone="warn"><T size="small" bold>{t('correctedOn', { date: longDate(a.date, lang), reason: a.reason })}</T>{a.changes.map((c) => <T key={c.itemId} size="small">{t('changedFrom', { test: c.testName, from: c.from, to: c.to })}</T>)}</Note>)}
            <Button small kind="ghost" icon="document-text" title={t('openPdf')} loading={file.busy === r.id} onPress={() => void file.open(`/patient/lab-reports/${r.hospital.id}/${r.id}`, r.id)} />
          </Card>
        ))}<More p={lab} /></>
      )}</Show> : null}
      {kind === 'scan' ? <><Muted>{t('askDoctor')}</Muted>{scans.all.map((r) => (
        <Card key={r.id}>
          <Row between><T bold>{r.study}</T>{r.version > 1 ? <Tag tone="warn" label={t('corrected')} /> : null}</Row><Muted>{[longDate(r.date, lang), name(r.patient), r.accessionNo, r.hospital.name].filter(Boolean).join(' · ')}</Muted>
          {r.amendedBecause ? <Note tone="warn">{t('scanCorrected', { reason: r.amendedBecause })}</Note> : null}
          <T>{r.impression}</T>
          <Button small kind="ghost" icon="document-text" title={t('openPdf')} loading={file.busy === r.id} onPress={() => void file.open(`/patient/scans/${r.hospital.id}/${r.id}`, r.id)} />
        </Card>
      ))}<More p={scans} /></> : null}
      {kind === 'papers' ? (
        <>
          {me.hospitals.some((h) => h.takes.files) ? <Button kind="ghost" icon="cloud-upload" title={t('upload')} onPress={() => nav.open({ at: 'upload' })} /> : null}
          <Show d={papers.d} isEmpty={() => !papers.all.length} empty={{ icon: 'folder-open-outline', title: t('noPapers') }}>{() => (
            <>{papers.all.map((p) => <Card key={p.id}><Row between><T bold>{p.title}</T>{p.fromPatient ? <Tag label={t('sentByYou')} /> : null}</Row><Muted>{[longDate(p.createdAt, lang), name(p.patient), p.hospital.name].filter(Boolean).join(' · ')}</Muted>{p.note ? <Muted>{p.note}</Muted> : null}<Button small kind="ghost" title={t('open')} loading={file.busy === p.id} onPress={() => void file.open(`/patient/documents/${p.hospital.id}/${p.id}`, p.id)} /></Card>)}<More p={papers} /></>
          )}</Show>
        </>
      ) : null}
      <Muted>{t('linkHint')}</Muted>
    </Screen>
  )
}

const KINDS = ['LAB_REPORT', 'PRESCRIPTION_SCAN', 'IMAGING', 'DISCHARGE_SUMMARY', 'INSURANCE', 'OTHER'] as const
/** An old report from elsewhere. Sealed on the phone first, so that a poor connection only delays it. */
export function Upload() {
  const { me, t, err } = useMe(), act = useAction(), { entries } = useWaiting(core)
  const takers = me.hospitals.filter((h) => h.takes.files)
  const [tid, setTid] = useState(takers[0]?.tenantId ?? ''), h = takers.find((x) => x.tenantId === tid), [who, setWho] = useState<string | null>(null), [file, setFile] = useState<Picked | null>(null), [kind, setKind] = useState<(typeof KINDS)[number]>('LAB_REPORT'), [title, setTitle] = useState(''), [said, setSaid] = useState<'fileSent' | 'fileWaits' | null>(null)
  const guard = useGuard(!!file && !act.busy)
  const pick = () => act.run(async () => { const f = await pickFile(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']); if (!f) return; if (f.size > 10 * 1024 * 1024) throw new ApiError(413, t('fileBig')); setSaid(null); setFile(f) }, 'pick')
  const send = () => act.run(async () => {
    const words = title.trim() || t(`k${kind}`), bytes = await file!.bytes()
    const r = await core.submit({ kind: 'document', method: 'POST', path: `/patient/documents/${tid}?patientId=${who ?? h!.patientId}`, body: { kind, title: words }, title: words, who: h!.people.find((p) => p.id === (who ?? h!.patientId))?.name ?? '', file: { bytes, name: file!.name, type: file!.type } })
    setFile(null); setTitle(''); setSaid(r.state === 'sent' ? 'fileSent' : 'fileWaits')
  }, 'send')
  const waiting = entries.filter((e) => e.state === 'waiting').length
  return (
    <Screen>
      {!h ? <Note tone="info">{t('noFiles')}</Note> : (
        <>
          <Muted>{t('uploadSub')}</Muted>
          {said && !(said === 'fileWaits' && !waiting) ? <Note tone={said === 'fileSent' ? 'good' : 'warn'}>{t(said)}</Note> : waiting ? <Note tone="warn" icon="cloud-upload">{t('waitingFiles', { n: waiting })}</Note> : null}
          {entries.filter((e) => e.state === 'refused').map((e) => <Note key={e.id} tone="bad" action={{ label: t('remove'), onPress: () => void core.outbox.discard(e.id) }}>{t('refusedFile', { title: e.title, why: e.error ? err(new ApiError(e.error.status || 400, e.error.message, e.error.body)) : '' })}</Note>)}
          {takers.length > 1 ? <Chips label={t('where')} value={tid} onChange={(v) => { setTid(v); setWho(null) }} options={takers.map((x) => ({ value: x.tenantId, label: x.name }))} /> : <T bold>{h.name}</T>}
          {h.people.length > 1 ? <Chips label={t('forWhom')} value={who ?? h.patientId} onChange={setWho} options={h.people.map((p) => ({ value: p.id, label: p.relation === 'SELF' ? t('you') : p.name }))} /> : null}
          {file ? <Card><T bold>{file.name}</T><Button small kind="quiet" title={t('otherFile')} onPress={() => void pick()} /></Card> : <Button icon="folder-open" title={t('chooseFile')} loading={act.busy === 'pick'} onPress={() => void pick()} />}
          {file ? (
            <>
              <Chips label={t('whatIsIt')} value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k, label: t(`k${k}`) }))} />
              <Field label={t('titleOptional')} maxLength={120} value={title} onChangeText={setTitle} />
            </>
          ) : null}
          {act.error ? <Note tone="bad">{act.error.status === 413 ? t('fileBig') : err(act.error)}</Note> : null}
          {file ? <Button title={t('send')} icon="cloud-upload" loading={act.busy === 'send'} onPress={() => void send()} /> : null}
        </>
      )}
      {guard}
    </Screen>
  )
}
