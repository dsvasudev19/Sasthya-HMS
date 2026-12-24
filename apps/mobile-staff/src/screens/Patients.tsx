import { useEffect, useState } from 'react'
import { Image, useWindowDimensions, View } from 'react-native'
import { ApiError, dataUri, longDate, stamp, useAction, useData, VISIT_VITALS } from '@hms/mobile-core'
import { Busy, Button, Card, Chips, Empty, Field, Heading, LinkRow, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { about, Call, dr, Head, plural, ReadingsRow, rupees, Show, useGo, useGuard } from '../bits'
import { api, core } from '../core'
import { useMe } from '../session'
import type { Appt, Inpatient, Person, Readings } from '../types'

/** Searching asks the server; without a connection the last answers to the same words are shown. */
export function Patients() {
  const nav = useGo(), [q, setQ] = useState(''), [ask, setAsk] = useState('')
  useEffect(() => { const t = setTimeout(() => setAsk(q.trim()), 350); return () => clearTimeout(t) }, [q])
  const d = useData<Person[]>(core, `/patients${ask ? `?q=${encodeURIComponent(ask)}` : ''}`)
  return (
    <Screen onRefresh={d.reload}>
      <Field label="Find a patient" placeholder="Name, patient number or phone" value={q} onChangeText={setQ} autoCorrect={false} />
      {!ask ? <Muted>Registered most recently</Muted> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'search', title: ask ? 'Nobody found' : 'No patients yet', text: ask ? 'Try part of the name, or the phone number. New patients are registered at the desk.' : undefined }}>{(list) => (
        <>{list.map((p) => (
          <Card key={p.id} onPress={() => nav.open({ at: 'patient', id: p.id })} label={`${p.fullName}, ${about(p)}`}>
            <T bold>{p.fullName}</T><Muted>{[about(p), p.phone].filter(Boolean).join(' · ')}</Muted>
            {p.allergies?.length ? <T size="small" color="red" bold>{`Allergic to: ${p.allergies.join(', ')}`}</T> : null}
          </Card>
        ))}</>
      )}</Show>
    </Screen>
  )
}

interface Full extends Person { bloodGroup?: string | null; chronicConditions?: string[] | null; clinicalNotes?: string | null; mergedInto?: { id: string; patientNo: string; fullName: string }; appointments?: Appt[]; outstandingPaise?: number | null }
type Event = { type: string; at: string; id: string; doctor?: string | null; diagnosis?: string | null; complaints?: string | null; advice?: string | null; vitals?: Readings | null; completed?: boolean; branch?: string; orderNo?: string; status?: string; version?: number; items?: { id?: string; name?: string; dose?: string | null; frequency?: string | null; durationDays?: number | null; instructions?: string | null; testName?: string; result?: string | null; unit?: string | null; refRange?: string | null; flag?: string | null; qty?: number }[]; title?: string; mimeType?: string; uploadedByName?: string | null }
const FLAG: Record<string, string> = { LOW: 'low', HIGH: 'high', CRITICAL_LOW: 'critically low', CRITICAL_HIGH: 'critically high', ABNORMAL: 'abnormal' }
export const flagWord = (f: string | null | undefined) => (f && f !== 'NORMAL' ? FLAG[f] ?? f.toLowerCase().replace(/_/g, ' ') : null)

export function Patient({ id }: { id: string }) {
  const nav = useGo(), { can, has } = useMe()
  const d = useData<Full>(core, `/patients/${id}`), clinical = can('clinical:read')
  const beds = useData<Inpatient[]>(core, can('ipd:read') && has('ipd') ? `/ipd/admissions?patientId=${id}` : null)
  const h = useData<{ events: Event[] }>(core, clinical ? `/patients/${id}/history` : null)
  const [kind, setKind] = useState<'VISIT' | 'LAB' | 'DOCUMENT'>('VISIT')
  return (
    <Screen onRefresh={async () => { await Promise.all([d.reload(), h.reload(), beds.reload()]) }}>
      <Show d={d}>{(p) => p.mergedInto ? <Empty title="This record was joined with another" action={{ label: `Open ${p.mergedInto.patientNo}`, onPress: () => { nav.back(true); nav.open({ at: 'patient', id: p.mergedInto!.id }) } }}>{`${p.patientNo} is now ${p.mergedInto.fullName}, ${p.mergedInto.patientNo}.`}</Empty> : (
        <>
          <Head p={p} sub={p.bloodGroup ? `Blood group ${p.bloodGroup}` : null} onAllergies={can('vitals:write') ? () => nav.open({ at: 'allergies', id }) : undefined} />
          {p.chronicConditions?.length ? <Card><T size="small" color="muted">Long-term conditions</T><T bold>{p.chronicConditions.join(', ')}</T></Card> : null}
          {p.clinicalNotes ? <Card><T size="small" color="muted">Note on the record</T><T>{p.clinicalNotes}</T></Card> : null}
          {beds.data?.map((a) => <LinkRow key={a.id} icon="bed" title={`In ${a.ward ?? 'the ward'}, bed ${a.bedCode ?? '-'}`} sub={[a.admissionNo, dr(a.doctorName)].filter(Boolean).join(' · ')} onPress={() => nav.open({ at: 'admission', id: a.id })} />)}
          {p.outstandingPaise ? <Muted>{`Unpaid bills: ${rupees(p.outstandingPaise)}`}</Muted> : null}
          <Row><Call phone={p.phone} name={p.fullName} />{can('documents:write') && has('documents') ? <Button small kind="ghost" icon="camera" title="Scan a paper" onPress={() => nav.open({ at: 'pages', patientId: id, name: p.fullName })} /> : null}</Row>
          {clinical ? (
            <>
              <Heading>What happened before</Heading>
              <Chips value={kind} onChange={setKind} options={[{ value: 'VISIT', label: 'Visits' }, { value: 'LAB', label: 'Lab' }, { value: 'DOCUMENT', label: 'Papers' }]} />
              <Show d={h}>{(x) => <History events={x.events.filter((e) => e.type === kind)} kind={kind} />}</Show>
            </>
          ) : p.appointments?.length ? <><Heading>Visits</Heading>{p.appointments.slice(0, 10).map((a) => <Card key={a.id}><T bold>{stamp(a.scheduledAt)}</T><Muted>{[dr(a.doctor?.fullName) ?? 'Any doctor', a.status.toLowerCase().replace('_', ' ')].join(' · ')}</Muted></Card>)}</> : null}
        </>
      )}</Show>
    </Screen>
  )
}
function History({ events, kind }: { events: Event[]; kind: string }) {
  const nav = useGo(), [n, setN] = useState(10)
  if (!events.length) return <Muted>{kind === 'VISIT' ? 'No earlier visits here.' : kind === 'LAB' ? 'No lab orders here.' : 'No papers in the record.'}</Muted>
  return (
    <>
      {events.slice(0, n).map((e) => (
        <Card key={e.id}>
          {e.type === 'VISIT' ? (
            <>
              <Row between><T bold>{longDate(e.at)}</T>{!e.completed ? <Tag tone="warn" label="Not signed" /> : null}</Row>
              <Muted>{[dr(e.doctor), e.branch].filter(Boolean).join(' · ')}</Muted>
              {e.diagnosis || e.complaints ? <T>{e.diagnosis || e.complaints}</T> : null}
              {e.vitals ? <ReadingsRow fields={VISIT_VITALS} values={e.vitals} /> : null}
              {e.items?.map((m, i) => <T key={i} size="small">{[`${m.name}${m.dose ? ` ${m.dose}` : ''}`, m.frequency, m.durationDays ? plural(m.durationDays, 'day') : null, m.instructions].filter(Boolean).join(', ')}</T>)}
              {e.advice ? <Muted>{e.advice}</Muted> : null}
            </>
          ) : e.type === 'LAB' ? (
            <>
              <Row between><T bold>{`${longDate(e.at)} · ${e.orderNo}`}</T><Tag tone={e.status === 'RELEASED' ? 'good' : 'warn'} label={e.status === 'RELEASED' ? ((e.version ?? 1) > 1 ? 'Corrected report' : 'Final') : 'Not released yet'} /></Row>
              {e.items?.map((t) => { const f = flagWord(t.flag); return <View key={t.id}><T size="small" bold color={f ? 'red' : 'ink'}>{`${t.testName}: ${t.result ?? 'no result yet'}${t.unit && t.result ? ` ${t.unit}` : ''}${f ? ` (${f})` : ''}`}</T>{t.refRange ? <T size="tiny" color="muted">{`Usual range ${t.refRange}`}</T> : null}</View> })}
            </>
          ) : (
            <><T bold>{e.title}</T><Muted>{[longDate(e.at), e.uploadedByName].filter(Boolean).join(' · ')}</Muted>{e.mimeType?.startsWith('image/') ? <Button small kind="ghost" title="Open" onPress={() => nav.open({ at: 'file', id: e.id, title: e.title ?? 'Paper' })} /> : <Muted>PDF: open it in the web app.</Muted>}</>
          )}
        </Card>
      ))}
      {events.length > n ? <Button kind="ghost" title={`Show more (${events.length - n})`} onPress={() => setN(n + 20)} /> : null}
    </>
  )
}

/** A scanned page, fetched with the person's own sign-in and kept only while it is on the screen. */
export function FileView({ id }: { id: string }) {
  const { width } = useWindowDimensions(), [src, setSrc] = useState<string | null>(null), [ratio, setRatio] = useState(1.4), act = useAction()
  const load = () => act.run(async () => { const f = await core.client.file(`/documents/${id}/file`); if (!f.type.startsWith('image/')) throw new ApiError(415, 'This kind of file opens in the web app.'); setSrc(dataUri(f.type, f.bytes)) })
  useEffect(() => { void load() }, [id])
  const w = Math.min(width, 720)
  return <Screen padded={false}>{act.error ? <Empty icon="alert-circle-outline" title="This paper could not be opened" action={{ label: 'Try again', onPress: () => void load() }}>{act.error.message}</Empty> : !src ? <Busy label="Opening the paper" /> : <Image source={{ uri: src }} accessibilityLabel="Scanned paper" resizeMode="contain" onLoad={(e) => { const s = (e.nativeEvent as { source?: { width: number; height: number } }).source; if (s?.width) setRatio(s.height / s.width) }} style={{ width: w, height: w * ratio }} />}</Screen>
}

interface AllergyView { status: 'NOT_RECORDED' | 'NONE_KNOWN' | 'RECORDED'; allergies: { text: string; reaction: string | null; severity: 'MILD' | 'MODERATE' | 'SEVERE' | null; note?: string | null }[] }
/** Asking about allergies is part of taking the vitals. Needs a connection: what is written here decides what is safe to give right now. */
export function AllergyEditor({ id }: { id: string }) {
  const nav = useGo(), d = useData<AllergyView>(core, `/patients/${id}/allergies`), act = useAction()
  const [add, setAdd] = useState({ text: '', reaction: '', severity: null as 'MILD' | 'MODERATE' | 'SEVERE' | null })
  const guard = useGuard(!!add.text.trim() && !act.busy)
  const save = (status: AllergyView['status'], list: AllergyView['allergies']) => act.run(async () => {
    await api(`/patients/${id}/allergies`, { method: 'PUT', body: JSON.stringify({ status, allergies: list.map(({ text, reaction, severity }) => ({ text, reaction, severity })), basedOn: d.data!.allergies.map((a) => a.text) }) })
    setAdd({ text: '', reaction: '', severity: null }); await d.reload()
  })
  return (
    <Screen onRefresh={d.reload}>
      <Muted>Ask about medicines, food, latex and dressings. The prescription check uses this list.</Muted>
      <Show d={d}>{(v) => (
        <>
          {v.status === 'NONE_KNOWN' ? <Note tone="good">Asked, and none known.</Note> : v.status === 'NOT_RECORDED' ? <Note tone="warn">Nobody has recorded an answer yet.</Note> : null}
          {v.allergies.map((a) => <Card key={a.text} tone="bad"><T bold color="red">{a.text}</T><Muted>{[a.reaction, a.severity?.toLowerCase()].filter(Boolean).join(' · ') || 'Reaction not written down'}</Muted>{a.note ? <Muted>{a.note}</Muted> : null}</Card>)}
          {d.stale ? <Note tone="info">Allergies can be changed when the phone is connected.</Note> : (
            <>
              <Heading>Add an allergy</Heading>
              <Field label="Allergic to" placeholder="For example, penicillin" maxLength={60} value={add.text} onChangeText={(text) => setAdd({ ...add, text })} />
              <Field label="What happens (optional)" placeholder="For example, rash" maxLength={120} value={add.reaction} onChangeText={(reaction) => setAdd({ ...add, reaction })} />
              <Chips label="How bad (optional)" value={add.severity} onChange={(severity) => setAdd({ ...add, severity })} options={[{ value: 'MILD', label: 'Mild' }, { value: 'MODERATE', label: 'Moderate' }, { value: 'SEVERE', label: 'Severe' }]} />
              {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
              <Button title="Add to the record" loading={!!act.busy} disabled={!add.text.trim()} onPress={() => void save('RECORDED', [...v.allergies, { text: add.text.trim(), reaction: add.reaction.trim() || null, severity: add.severity }])} />
              {v.status === 'NOT_RECORDED' ? <Button kind="ghost" title="Asked: no known allergies" onPress={() => void save('NONE_KNOWN', [])} /> : null}
              <Button kind="quiet" title="Done" onPress={() => nav.back()} />
              <Muted>A wrong entry is taken off in the web app, where the reason can be written down.</Muted>
            </>
          )}
        </>
      )}</Show>
      {guard}
    </Screen>
  )
}
