import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { stamp, TRIAGE_VITALS, useAction, useData } from '@hms/mobile-core'
import { Button, Card, Chips, Field, Figure, Heading, LinkRow, Muted, Note, Row, Screen, Sheet, T, Tag } from '@hms/ui-native'
import { about, Allergies, dr, Head, ReadingsRow, seeing, Show, useGo, useGuard, useKey, VitalsForm } from '../bits'
import { core, patch, post } from '../core'
import { useMe } from '../session'
import type { Doctor, ErBoard, ErVisit, Person, Readings } from '../types'

// Five levels, 1 the most urgent. Always written out: colour alone is lost on a colour-blind nurse and on a phone in the sun.
const LEVEL: Record<number, { word: string; tone: 'bad' | 'warn' | 'info' | 'plain' }> = { 1: { word: 'Level 1, at once', tone: 'bad' }, 2: { word: 'Level 2, very urgent', tone: 'bad' }, 3: { word: 'Level 3, urgent', tone: 'warn' }, 4: { word: 'Level 4, less urgent', tone: 'info' }, 5: { word: 'Level 5, can wait', tone: 'plain' } }
const levels = [1, 2, 3, 4, 5].map((n) => ({ value: n, label: LEVEL[n]!.word }))
const STATE: Record<string, string> = { WAITING: 'Waiting', IN_TREATMENT: 'In treatment', OBSERVATION: 'Under observation' }

export function Emergency() {
  const nav = useGo(), { can } = useMe(), d = useData<ErBoard>(core, '/er/board', { every: 20_000 })
  return (
    <Screen onRefresh={d.reload} foot={can('er:write') ? <Button title="Register an arrival" icon="add" onPress={() => nav.open({ at: 'arrival' })} /> : undefined}>
      <Show d={d} isEmpty={(b) => !b.visits.length} empty={{ icon: 'medkit-outline', title: 'Nobody is in emergency' }}>{(b) => (
        <>
          <Card><Row between><Figure value={b.stats.waiting} label="Waiting" /><Figure value={b.stats.inTreatment} label="In treatment" /><Figure value={b.stats.observation} label="Observed" />{b.stats.breaches ? <Figure value={b.stats.breaches} label="Too long" tone="red" /> : null}</Row></Card>
          {b.visits.map((v) => (
            <Card key={v.id} tone={v.triage <= 2 && v.status === 'WAITING' ? 'bad' : undefined} onPress={() => nav.open({ at: 'casualty', id: v.id })} label={`${LEVEL[v.triage]!.word}, ${v.patientLabel}, ${v.complaint}`}>
              <Row between><Tag tone={LEVEL[v.triage]!.tone} label={LEVEL[v.triage]!.word} /><Muted>{STATE[v.status] ?? v.status}</Muted></Row>
              <T bold>{v.patientLabel}</T><T size="small">{v.complaint}</T>
              <Row><Muted>{v.status === 'WAITING' ? `Waiting ${v.waitMinutes} min` : [dr(v.doctorName), `waited ${v.waitMinutes} min`].filter(Boolean).join(', ')}</Muted>{v.breached ? <Tag tone="bad" label={`Over ${b.targets[v.triage]} min`} /> : null}</Row>
              {v.patient?.allergies?.length ? <T size="small" color="red" bold>{`Allergic to: ${v.patient.allergies.join(', ')}`}</T> : null}
            </Card>
          ))}
        </>
      )}</Show>
    </Screen>
  )
}

export function Casualty({ id }: { id: string }) {
  const nav = useGo(), { me, can } = useMe(), d = useData<ErVisit>(core, `/er/visits/${id}`, { every: 30_000 }), act = useAction()
  const treats = can('er:treat'), isDoctor = me.user.roles.includes('DOCTOR')
  const [form, setForm] = useState<'level' | 'vitals' | 'notes' | 'doctor' | null>(null), [notes, setNotes] = useState(''), [said, setSaid] = useState<string | null>(null)
  const doctors = useData<Doctor[]>(core, form === 'doctor' && can('appointments:read') ? '/doctors' : null)
  const guard = useGuard(form === 'notes' && notes !== (d.data?.notes ?? '') && !act.busy)
  const open = (f: typeof form) => { act.clear(); setSaid(null); setForm(f) }
  const change = (body: object, words: string) => act.run(async () => { await patch(`/er/visits/${id}`, body); setForm(null); setSaid(words); await d.reload() })
  const step = (action: 'see' | 'observe', doctorId?: string) => act.run(async () => { await post(`/er/visits/${id}/act`, { action, doctorId }); setForm(null); setSaid(action === 'see' ? 'Marked as seen.' : 'Now under observation.'); await d.reload() })
  return (
    <Screen onRefresh={d.reload}>
      <Show d={d}>{(v) => {
        const live = ['WAITING', 'IN_TREATMENT', 'OBSERVATION'].includes(v.status), now = core.client.now(), clinical = treats || can('clinical:read')
        return (
          <>
            {v.patient ? <Head p={{ ...v.patient, gender: null }} sub={v.arrivalNo} onAllergies={can('vitals:write') ? () => nav.open({ at: 'allergies', id: v.patient!.id }) : undefined} /> : <View style={{ gap: 8 }}><View><T size="head" bold role="header">{v.patientLabel}</T><Muted>{v.arrivalNo}</Muted></View><Note tone="warn">No patient record is linked, so allergies are not known. The desk links it once the person is identified.</Note></View>}
            <Row><Tag tone={LEVEL[v.triage]!.tone} label={LEVEL[v.triage]!.word} /><Muted>{[STATE[v.status] ?? v.status.toLowerCase(), `arrived ${stamp(v.arrivedAt, now)}`, dr(v.doctorName)].filter(Boolean).join(' · ')}</Muted></Row>
            <T bold>{v.complaint}</T>
            {said ? <Note tone="good">{said}</Note> : null}
            {act.error && !form ? <Note tone="bad">{act.error.message}</Note> : null}
            {clinical ? <Card><Heading>Readings</Heading>{v.vitals && Object.keys(v.vitals).length ? <ReadingsRow fields={TRIAGE_VITALS} values={v.vitals} /> : <Muted>None recorded yet.</Muted>}</Card> : null}
            {clinical && v.notes ? <Card><Heading>Notes</Heading><T>{v.notes}</T></Card> : null}
            {live && treats ? (
              <>
                <Row><Button small title="Record readings" icon="pulse" onPress={() => open('vitals')} /><Button small kind="ghost" title="Change level" onPress={() => open('level')} /><Button small kind="ghost" title="Write notes" onPress={() => { setNotes(v.notes ?? ''); open('notes') }} /></Row>
                {v.status === 'WAITING' ? <Button kind="ghost" title={isDoctor ? 'I am seeing this patient' : 'A doctor is seeing this patient'} loading={!!act.busy && !form} onPress={() => (isDoctor ? void step('see') : open('doctor'))} /> : null}
                {v.status !== 'OBSERVATION' ? <Button kind="ghost" title="Keep under observation" loading={!!act.busy && !form} onPress={() => void step('observe')} /> : null}
                <Muted>Admitting, referring and sending home are done in the web app, with the charges.</Muted>
              </>
            ) : null}
            {v.patient ? <Button kind="ghost" icon="person" title="Open the patient's record" onPress={() => nav.open({ at: 'patient', id: v.patient!.id })} /> : null}
            {form === 'level' ? <Sheet title="Triage level" onClose={() => setForm(null)}><Chips value={v.triage} options={levels} onChange={(triage) => void change({ triage }, 'Level changed.')} />{act.error ? <Note tone="bad">{act.error.message}</Note> : null}</Sheet> : null}
            {/* What was measured before stays, unless the same reading is taken again. */}
            {form === 'vitals' ? <Sheet title="Readings" onClose={() => setForm(null)}><VitalsForm fields={TRIAGE_VITALS} busy={!!act.busy} error={act.error?.message} onSave={(x: Readings) => void change({ vitals: { ...(v.vitals ?? {}), ...x } }, 'Readings saved.')} /></Sheet> : null}
            {form === 'notes' ? <Sheet title="Notes" onClose={() => setForm(null)}><Field label="Notes" multiline maxLength={1000} value={notes} onChangeText={setNotes} />{act.error ? <Note tone="bad">{act.error.message}</Note> : null}<Button title="Save" loading={!!act.busy} disabled={notes === (v.notes ?? '')} onPress={() => void change({ notes }, 'Notes saved.')} /></Sheet> : null}
            {form === 'doctor' ? <Sheet title="Who is seeing the patient?" onClose={() => setForm(null)}>{act.error ? <Note tone="bad">{act.error.message}</Note> : null}<Show d={doctors} isEmpty={(l) => !l.length} empty={{ title: 'No doctors are listed at this branch' }}>{(l) => <>{seeing(l).map((x) => <LinkRow key={x.id} title={dr(x.name) ?? 'Doctor'} sub={x.specialty ?? undefined} onPress={() => void step('see', x.id)} />)}</>}</Show></Sheet> : null}
          </>
        )
      }}</Show>
      {guard}
    </Screen>
  )
}

/** Fast first: a name or a description, what is wrong, and how urgent. Everything else can follow while the patient is being treated. */
export function Arrival() {
  const nav = useGo(), { can } = useMe(), act = useAction(), key = useKey()
  const [who, setWho] = useState(''), [ask, setAsk] = useState(''), [linked, setLinked] = useState<Person | null>(null), [complaint, setComplaint] = useState(''), [triage, setTriage] = useState<number | null>(null), [mode, setMode] = useState<'WALK_IN' | 'AMBULANCE' | 'POLICE' | 'REFERRED'>('WALK_IN')
  useEffect(() => { const t = setTimeout(() => setAsk(who.trim()), 400); return () => clearTimeout(t) }, [who])
  const found = useData<Person[]>(core, !linked && ask.length >= 3 && can('patients:read') ? `/patients?q=${encodeURIComponent(ask)}` : null, { save: false })
  const guard = useGuard((!!complaint.trim() || !!who.trim()) && !act.busy)
  const save = () => act.run(async () => { const v = await post<ErVisit>('/er/visits', { ...(linked ? { patientId: linked.id } : { patientLabel: who.trim() }), complaint: complaint.trim(), triage, arrivalMode: mode }, key.get()); key.renew(); nav.guard.current = null; nav.back(true); nav.open({ at: 'casualty', id: v.id }) })
  // A different patient or complaint is a different arrival, even straight after a lost answer.
  const changed = () => { key.renew(); act.clear() }
  return (
    <Screen foot={<Button title="Register" loading={!!act.busy} disabled={(!linked && who.trim().length < 2) || complaint.trim().length < 2 || !triage} onPress={() => void save()} />}>
      {linked ? <Card><T bold>{linked.fullName}</T><Muted>{about(linked)}</Muted><Allergies p={linked} /><Button small kind="ghost" title="Not this person" onPress={() => { setLinked(null); changed() }} /></Card> : (
        <>
          <Field label="Name, or what they look like" placeholder="For example: man, about 40, blue shirt" maxLength={120} value={who} onChangeText={(t) => { setWho(t); changed() }} hint="Type a name, number or phone to find an earlier record." />
          {found.data?.slice(0, 4).map((p) => <LinkRow key={p.id} icon="person" title={p.fullName} sub={[about(p), p.phone].filter(Boolean).join(' · ')} onPress={() => { setLinked(p); changed() }} />)}
        </>
      )}
      <Field label="What is wrong" placeholder="For example: chest pain since morning" maxLength={300} value={complaint} onChangeText={(t) => { setComplaint(t); changed() }} />
      <Chips label="How urgent" value={triage} onChange={(t) => { setTriage(t); changed() }} options={levels} />
      <Chips label="How they came" value={mode} onChange={setMode} options={[{ value: 'WALK_IN', label: 'On their own' }, { value: 'AMBULANCE', label: 'Ambulance' }, { value: 'POLICE', label: 'Police' }, { value: 'REFERRED', label: 'Referred' }]} />
      {act.error ? <Note tone="bad">{act.error.unreachable ? 'No answer from the server. Press Register again: it will not be registered twice. If it still fails, use the paper register.' : act.error.message}</Note> : null}
      {guard}
    </Screen>
  )
}
