import { useState } from 'react'
import { View } from 'react-native'
import { ago, stamp, useAction, useData, useWaiting, WARD_VITALS } from '@hms/mobile-core'
import { Button, Card, Chips, Empty, Field, Heading, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { about, dr, Head, Late, PendingNote, ReadingsRow, readingsText, Show, useGo, useGuard, useKey, usePending, VitalsForm } from '../bits'
import { core, post } from '../core'
import { useMe } from '../session'
import type { Chart, Inpatient, Readings, WardScore } from '../types'

export function Ward() {
  const nav = useGo(), { me } = useMe(), d = useData<Inpatient[]>(core, '/ipd/admissions', { every: 60_000 }), { entries } = useWaiting(core)
  const all = d.data ?? [], own = all.some((a) => a.doctorId === me.user.id)
  const [ward, setWard] = useState<string>(own ? 'mine' : 'all'), [find, setFind] = useState('')
  const wards = [...new Set(all.map((a) => a.ward ?? 'No bed yet'))].sort()
  const q = find.trim().toLowerCase()
  const list = all.filter((a) => (q ? `${a.patient.fullName} ${a.admissionNo} ${a.bedCode ?? ''}`.toLowerCase().includes(q) : ward === 'all' || (ward === 'mine' ? a.doctorId === me.user.id : (a.ward ?? 'No bed yet') === ward)))
    .sort((a, b) => (a.ward ?? '').localeCompare(b.ward ?? '') || (a.bedCode ?? '').localeCompare(b.bedCode ?? '', 'en', { numeric: true }))
  return (
    <Screen onRefresh={d.reload}>
      <Field label="Find in the wards" placeholder="Name, bed or admission number" value={find} onChangeText={setFind} autoCorrect={false} />
      {!q && (wards.length > 1 || own) ? <Chips value={ward} onChange={setWard} options={[...(own ? [{ value: 'mine', label: 'Under me' }] : []), { value: 'all', label: 'All wards' }, ...wards.map((w) => ({ value: w, label: w }))]} /> : null}
      <Show d={d} isEmpty={() => !list.length} empty={{ icon: 'bed-outline', title: q ? 'Nobody in the wards matches' : 'Nobody is in bed here' }}>{() => (
        <>{list.map((a) => {
          const waiting = entries.filter((e) => e.path === `/ipd/admissions/${a.id}/notes`).length
          return (
            <Card key={a.id} onPress={() => nav.open({ at: 'admission', id: a.id })} label={`Bed ${a.bedCode ?? 'none'}, ${a.patient.fullName}`}>
              <Row between style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <View style={{ minWidth: 62 }}><T bold color="brandText">{a.bedCode ?? '-'}</T><T size="tiny" color="muted">{a.ward ?? 'No bed'}</T></View>
                <View style={{ flex: 1 }}><T bold>{a.patient.fullName}</T><Muted>{about(a.patient)}</Muted><Muted>{[a.reason, dr(a.doctorName)].filter(Boolean).join(' · ')}</Muted></View>
                {waiting ? <Tag tone="warn" label={`${waiting} not sent`} /> : null}
              </Row>
              {a.patient.allergies?.length ? <T size="small" color="red" bold>{`Allergic to: ${a.patient.allergies.join(', ')}`}</T> : null}
            </Card>
          )
        })}</>
      )}</Show>
    </Screen>
  )
}

/** The early-warning score of a set, when there is one. "5 or more" means that something was not measured. */
const scoreLine = (s?: WardScore | null) => (!s || s.why === 'UNDER_16' || s.why === 'PREGNANT' ? null : s.total !== null ? `Early-warning score ${s.total}` : s.atLeast ? `Early-warning score ${s.atLeast} or more, not complete` : 'Score not complete')
const KIND = { NOTE: 'Nursing note', VITALS: 'Vitals', ROUND: "Doctor's round", ORDER: "Doctor's order" } as const
type Kind = keyof typeof KIND
export function Admission({ id }: { id: string }) {
  const nav = useGo(), { can } = useMe(), d = useData<Chart>(core, `/ipd/admissions/${id}`), path = `/ipd/admissions/${id}/notes`, pending = usePending(path), act = useAction(), key = useKey()
  const [form, setForm] = useState<Kind | null>(null), [text, setText] = useState(''), [said, setSaid] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null), [only, setOnly] = useState<'ALL' | Kind>('ALL')
  const guard = useGuard(!!form && form !== 'VITALS' && !!text.trim() && !act.busy)
  const open = (k: Kind) => { act.clear(); setSaid(null); setText(''); setForm(k) }
  const save = (kind: Kind, who: string, vitals?: Readings) => act.run(async () => {
    const body = kind === 'VITALS' ? { kind, vitals } : { kind, text: text.trim() }
    if (kind === 'VITALS' || kind === 'NOTE') {
      const r = await core.submit({ kind: 'ward-note', method: 'POST', path, body, title: KIND[kind], who })
      setSaid(r.state === 'sent' ? { tone: 'good', text: `${KIND[kind]} saved.` } : { tone: 'warn', text: 'No connection. It is kept on this phone with its time, and goes by itself.' })
    } else {
      // A doctor's order is only worth something once the ward can read it, so it is never left waiting on a phone.
      await post(path, body, key.get()); key.renew(); setSaid({ tone: 'good', text: `${KIND[kind]} saved.` })
    }
    setForm(null); setText(''); await d.reload()
  })
  return (
    <Screen onRefresh={d.reload}>
      <Show d={d}>{(a) => {
        const last = a.notes.filter((n) => n.kind === 'VITALS' && n.vitals).sort((x, y) => Date.parse(y.recordedAt) - Date.parse(x.recordedAt))[0]
        const notes = a.notes.filter((n) => only === 'ALL' || n.kind === only).sort((x, y) => Date.parse(y.recordedAt) - Date.parse(x.recordedAt)), now = core.client.now(), openStay = a.status === 'ADMITTED'
        return (
          <>
            <Head p={a.patient} sub={[a.bed ? `${a.bed.ward}, bed ${a.bed.code}` : null, dr(a.doctorName), a.admissionNo].filter(Boolean).join(' · ')} onAllergies={can('vitals:write') ? () => nav.open({ at: 'allergies', id: a.patient.id }) : undefined} />
            <Card><T bold>{a.provisionalDiagnosis ?? a.reason}</T>{a.provisionalDiagnosis ? <Muted>{a.reason}</Muted> : null}<Muted>{`In since ${stamp(a.admittedAt, now)}`}</Muted></Card>
            {!openStay ? <Note tone="info">{`This stay is over${a.dischargedAt ? ` since ${stamp(a.dischargedAt, now)}` : ''}. Nothing new can be written.`}</Note> : null}
            {said && (said.tone === 'good' || pending.length) ? <Note tone={said.tone}>{said.text}</Note> : null}
            <PendingNote entries={said?.tone === 'warn' ? pending.filter((e) => e.state === 'refused') : pending} />
            {last?.vitals ? <Card><Row between><Heading>Last vitals</Heading><Muted>{`${stamp(last.recordedAt, now)}, ${ago(last.recordedAt, now)} ago`}</Muted></Row><ReadingsRow fields={WARD_VITALS} values={last.vitals} />{scoreLine(last.score) ? <Tag tone={last.score!.level >= 4 ? 'bad' : last.score!.level >= 2 ? 'warn' : 'plain'} label={scoreLine(last.score)!} /> : null}</Card> : a.may.readNotes ? <Muted>No vitals recorded in this stay yet.</Muted> : null}
            {form ? (
              <Card>
                <Heading>{form === 'VITALS' ? 'New vitals' : `New ${KIND[form].charAt(0).toLowerCase()}${KIND[form].slice(1)}`}</Heading>
                {form === 'VITALS' ? <VitalsForm fields={WARD_VITALS} bedside busy={!!act.busy} error={act.error?.message} onSave={(v) => void save('VITALS', a.patient.fullName, v)} onCancel={() => setForm(null)} /> : (
                  <>
                    <Field label={KIND[form]} multiline maxLength={2000} autoFocus value={text} onChangeText={setText} hint={form === 'ORDER' ? 'Medicines are prescribed in the web app, where allergies and interactions are checked.' : undefined} />
                    {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
                    <Button title="Save" loading={!!act.busy} disabled={!text.trim()} onPress={() => void save(form, a.patient.fullName)} /><Button title="Cancel" kind="quiet" onPress={() => { setText(''); setForm(null) }} />
                  </>
                )}
              </Card>
            ) : openStay ? <Row>
              {a.may.nursingNotes ? <Button small icon="pulse" title="Vitals" onPress={() => open('VITALS')} /> : null}
              {a.may.nursingNotes || a.may.doctorNotes ? <Button small kind="ghost" title="Note" onPress={() => open('NOTE')} /> : null}
              {a.may.doctorNotes ? <><Button small kind="ghost" title="Round" onPress={() => open('ROUND')} /><Button small kind="ghost" title="Order" onPress={() => open('ORDER')} /></> : null}
            </Row> : null}
            <Button kind="ghost" icon="person" title="Open the patient's record" onPress={() => nav.open({ at: 'patient', id: a.patient.id })} />
            {a.may.readNotes ? (
              <>
                <Heading>Chart</Heading>
                <Chips value={only} onChange={setOnly} options={[{ value: 'ALL', label: 'All' }, { value: 'VITALS', label: 'Vitals' }, { value: 'NOTE', label: 'Nursing' }, { value: 'ROUND', label: 'Rounds' }, { value: 'ORDER', label: 'Orders' }]} />
                {pending.map((e) => <Card key={e.id} tone="warn"><Row between><T bold>{e.title}</T><Tag tone="warn" label={e.state === 'refused' ? 'Not accepted' : 'Not sent yet'} /></Row><Muted>{stamp(e.at, now)}</Muted><T>{e.body['vitals'] ? readingsText(WARD_VITALS, e.body['vitals'] as Readings) : String(e.body['text'] ?? '')}</T></Card>)}
                {notes.map((n) => <Card key={n.id}><Row between><T bold>{KIND[n.kind]}</T><Row>{n.sentLate ? <Late /> : null}<Muted>{stamp(n.recordedAt, now)}</Muted></Row></Row>{n.vitals ? <ReadingsRow fields={WARD_VITALS} values={n.vitals} /> : null}{n.text ? <T>{n.text}</T> : null}<Muted>{n.author ?? 'Unknown'}</Muted></Card>)}
                {!notes.length && !pending.length ? <Empty icon="document-text-outline" title="Nothing written here yet" /> : null}
              </>
            ) : <Muted>The chart is for doctors and nurses.</Muted>}
          </>
        )
      }}</Show>
      {guard}
    </Screen>
  )
}
