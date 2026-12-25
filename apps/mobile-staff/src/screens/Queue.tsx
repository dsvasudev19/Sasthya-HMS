import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { clock, istToday, stamp, useAction, useData, useWaiting, VISIT_VITALS } from '@hms/mobile-core'
import { Button, Card, Chips, Confirm, Empty, Field, Heading, Muted, Note, Row, Screen, T, Tag } from '@hms/ui-native'
import { closedFor } from '../access'
import { Call, dr, Head, PendingNote, ReadingsRow, rupees, Show, useGo, usePending, VitalsForm } from '../bits'
import { core, patch } from '../core'
import { useMe } from '../session'
import type { Appt, Consult, Status, Today } from '../types'

const STATUS: Record<Status, { label: string; tone: 'info' | 'good' | 'warn' | 'plain' }> = { PENDING_PAYMENT: { label: 'Not paid yet', tone: 'warn' }, SCHEDULED: { label: 'To come', tone: 'plain' }, CHECKED_IN: { label: 'Waiting', tone: 'warn' }, IN_PROGRESS: { label: 'With the doctor', tone: 'info' }, COMPLETED: { label: 'Done', tone: 'good' }, CANCELLED: { label: 'Cancelled', tone: 'plain' }, NO_SHOW: { label: 'Did not come', tone: 'plain' } }
const ORDER: Status[] = ['IN_PROGRESS', 'CHECKED_IN', 'SCHEDULED', 'PENDING_PAYMENT', 'COMPLETED', 'NO_SHOW', 'CANCELLED']
const endOfDay = () => Date.parse(`${istToday(core.client.now())}T23:59:59+05:30`)
const path = '/dashboard/today'

export function Queue() {
  const nav = useGo(), { me } = useMe(), d = useData<Today>(core, path, { every: 20_000 }), { entries } = useWaiting(core)
  const [view, setView] = useState<'now' | 'come' | 'done'>('now'), [find, setFind] = useState(''), [mine, setMine] = useState<boolean | null>(null)
  const all = d.data?.appointments ?? [], own = all.some((a) => a.doctor?.id === me.user.id), onlyMine = mine ?? own
  const list = useMemo(() => {
    const q = find.trim().toLowerCase()
    return all.filter((a) => (q ? `${a.patient.fullName} ${a.patient.patientNo} ${a.tokenNo ?? ''} ${a.patient.phone ?? ''}`.toLowerCase().includes(q) : view === 'now' ? a.status === 'CHECKED_IN' || a.status === 'IN_PROGRESS' : view === 'come' ? a.status === 'SCHEDULED' : ['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.status)) && (!onlyMine || a.doctor?.id === me.user.id))
      .sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status) || Date.parse(x.scheduledAt) - Date.parse(y.scheduledAt))
  }, [all, find, view, onlyMine, me.user.id])
  const count = (...s: Status[]) => all.filter((a) => s.includes(a.status) && (!onlyMine || a.doctor?.id === me.user.id)).length
  return (
    <Screen onRefresh={d.reload}>
      <Field label="Find in today's list" placeholder="Name, token or phone" value={find} onChangeText={setFind} autoCorrect={false} />
      {!find.trim() ? <Chips value={view} onChange={setView} options={[{ value: 'now', label: `Here now ${count('CHECKED_IN', 'IN_PROGRESS')}` }, { value: 'come', label: `To come ${count('SCHEDULED')}` }, { value: 'done', label: `Done ${count('COMPLETED', 'CANCELLED', 'NO_SHOW')}` }]} /> : null}
      {own ? <Chips value={onlyMine ? 'mine' : 'all'} onChange={(v) => setMine(v === 'mine')} options={[{ value: 'mine', label: 'My patients' }, { value: 'all', label: 'Everyone' }]} /> : null}
      <Show d={d}>{() => (list.length ? <>{list.map((a) => {
        const waiting = entries.some((e) => e.kind === 'check-in' && e.path === `/appointments/${a.id}`)
        return (
          <Card key={a.id} onPress={() => nav.open({ at: 'visit', id: a.id })} label={`Token ${a.tokenNo ?? 'none'}, ${a.patient.fullName}, ${waiting ? 'check-in waiting to be sent' : STATUS[a.status].label}`}>
            <Row between style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <T size="head" bold color="brandText">{a.tokenNo ? `#${a.tokenNo}` : '-'}</T>
              <View style={{ flex: 1 }}><T bold>{a.patient.fullName}</T><Muted>{[clock(a.scheduledAt), dr(a.doctor?.fullName) ?? 'Any doctor', a.channel === 'TELE' ? 'video' : null].filter(Boolean).join(' · ')}</Muted></View>
              <Tag label={waiting ? 'Not sent yet' : STATUS[a.status].label} tone={waiting ? 'warn' : STATUS[a.status].tone} />
            </Row>
            {a.patient.allergies?.length ? <T size="small" color="red" bold>{`Allergic to: ${a.patient.allergies.join(', ')}`}</T> : null}
          </Card>
        )
      })}</> : <Empty icon="people-outline" title={find.trim() ? 'Nobody in today\'s list matches' : view === 'now' ? 'Nobody is waiting' : view === 'come' ? 'Nobody else is expected' : 'No finished visits yet'}>{find.trim() ? 'Look under Patients to search the whole hospital.' : undefined}</Empty>)}</Show>
    </Screen>
  )
}

export function Visit({ id }: { id: string }) {
  const nav = useGo(), { me, can, has } = useMe(), d = useData<Today>(core, path, { every: 30_000 })
  const clinical = can('clinical:read'), c = useData<{ consultation: Consult | null }>(core, clinical ? `/appointments/${id}/consultation` : null)
  const mark = usePending(`/appointments/${id}`), readings = usePending(`/appointments/${id}/vitals`)
  const act = useAction()
  const [typing, setTyping] = useState(false), [said, setSaid] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null), [sure, setSure] = useState<'COMPLETED' | 'NO_SHOW' | 'CANCELLED' | null>(null)
  const closed = closedFor(me.tenant, core.client.now())

  const checkIn = (a: Appt) => act.run(async () => {
    const r = await core.submit({ kind: 'check-in', method: 'PATCH', path: `/appointments/${id}`, body: { status: 'CHECKED_IN' }, title: 'Check-in', who: a.patient.fullName, until: endOfDay() })
    if (r.state === 'waiting') return setSaid({ tone: 'warn', text: 'No connection. The arrival is kept on this phone and goes by itself. The bill is made when it arrives.' })
    const v = r.result as Appt, due = v.invoice ? v.invoice.totalPaise - v.invoice.paidPaise : 0
    setSaid({ tone: 'good', text: v.feeWaived ? 'Checked in. Covered by the health card, nothing to collect.' : due > 0 ? `Checked in. Collect ${rupees(due)} at the desk.` : 'Checked in.' })
    await d.reload()
  }, 'in')
  const move = (status: Status) => act.run(async () => { await patch(`/appointments/${id}`, { status }); setSure(null); setSaid({ tone: 'good', text: status === 'IN_PROGRESS' ? 'With the doctor now.' : `Visit marked: ${STATUS[status].label.toLowerCase()}.` }); await d.reload() }, 'move')
  const saveVitals = (a: Appt, v: Record<string, number>) => act.run(async () => {
    const r = await core.submit({ kind: 'visit-vitals', method: 'PUT', path: `/appointments/${id}/vitals`, body: v, title: 'Vitals', who: a.patient.fullName })
    setTyping(false)
    setSaid(r.state === 'sent' ? { tone: 'good', text: 'Vitals saved.' } : { tone: 'warn', text: 'No connection. The vitals are kept on this phone with the time you took them, and go by themselves.' })
    if (r.state === 'sent' && clinical) await c.reload()
  }, 'vitals')

  return (
    <Screen onRefresh={async () => { await d.reload(); await c.reload() }}>
      <Show d={d}>{(day) => {
        const a = day.appointments.find((x) => x.id === id)
        if (!a) return <Empty title="This visit is not in today's list">It may have been moved to another day.</Empty>
        const here = a.status === 'CHECKED_IN' || a.status === 'IN_PROGRESS', sent = mark.find((e) => e.kind === 'check-in'), done = c.data?.consultation, writes = can('appointments:write')
        return (
          <>
            <Head p={a.patient} onAllergies={can('vitals:write') ? () => nav.open({ at: 'allergies', id: a.patient.id }) : undefined} />
            <Row><Tag label={sent ? 'Check-in not sent yet' : STATUS[a.status].label} tone={sent ? 'warn' : STATUS[a.status].tone} /><Muted>{[a.tokenNo ? `Token ${a.tokenNo}` : null, clock(a.scheduledAt), dr(a.doctor?.fullName) ?? 'Any doctor', a.channel === 'TELE' ? 'Video visit' : null].filter(Boolean).join(' · ')}</Muted></Row>
            {a.reason ? <T>{a.reason}</T> : null}
            {a.invoice && a.invoice.totalPaise > a.invoice.paidPaise && a.status !== 'CANCELLED' ? <Muted>{`To collect: ${rupees(a.invoice.totalPaise - a.invoice.paidPaise)}`}</Muted> : a.feeWaived ? <Muted>Covered by the health card</Muted> : null}
            {said && (said.tone === 'good' || mark.length + readings.length) ? <Note tone={said.tone}>{said.text}</Note> : null}
            {said?.tone !== 'warn' ? <PendingNote entries={[...mark, ...readings]} /> : <PendingNote entries={[...mark, ...readings].filter((e) => e.state === 'refused')} />}
            {act.error && !typing && !sure ? <Note tone="bad">{act.error.message}</Note> : null}
            {a.status === 'SCHEDULED' && writes && !sent ? (closed ? <Note tone="warn">{closed}</Note> : <Button title="Check in" icon="log-in" loading={act.busy === 'in'} onPress={() => void checkIn(a)} />) : null}

            {done?.vitals && Object.keys(done.vitals).length ? <Card><Heading>Vitals</Heading><ReadingsRow fields={VISIT_VITALS} values={done.vitals} />{done.vitalsAt ? <Muted>{`Taken ${stamp(done.vitalsAt, core.client.now())}`}</Muted> : null}</Card> : null}
            {here && can('vitals:write') && !done?.completedAt ? (typing ? <Card><Heading>New vitals</Heading><VitalsForm fields={VISIT_VITALS} busy={act.busy === 'vitals'} error={act.error?.message} onSave={(v) => void saveVitals(a, v)} onCancel={() => { act.clear(); setTyping(false) }} /></Card> : <Button title="Record vitals" kind={a.status === 'CHECKED_IN' ? 'primary' : 'ghost'} icon="pulse" onPress={() => { act.clear(); setSaid(null); setTyping(true) }} />) : null}
            {can('documents:write') && has('documents') && (here || a.status === 'SCHEDULED') ? <Button title="Scan a paper" kind="ghost" icon="camera" onPress={() => nav.open({ at: 'pages', patientId: a.patient.id, name: a.patient.fullName, appointmentId: a.id })} /> : null}
            <Button title="Open the patient's record" kind="ghost" icon="person" onPress={() => nav.open({ at: 'patient', id: a.patient.id })} />
            <Call phone={a.patient.phone} name={a.patient.fullName} />
            {writes && a.status === 'CHECKED_IN' ? <Button title="Send in to the doctor" kind="ghost" icon="arrow-forward" loading={act.busy === 'move'} onPress={() => void move('IN_PROGRESS')} /> : null}
            {/* The doctor finishes a visit by signing the note, in the web app. The desk closes only a visit without one; the server checks. */}
            {writes && a.status === 'IN_PROGRESS' && !can('clinical:write') ? <Button title="Close the visit" kind="quiet" onPress={() => { act.clear(); setSure('COMPLETED') }} /> : null}
            {writes && a.status === 'SCHEDULED' && !sent ? <><Button title="Did not come" kind="quiet" onPress={() => { act.clear(); setSure('NO_SHOW') }} /><Button title="Cancel the visit" kind="quiet" onPress={() => { act.clear(); setSure('CANCELLED') }} /></> : null}
            {sure ? <Confirm title={sure === 'COMPLETED' ? 'Close this visit?' : sure === 'NO_SHOW' ? 'Mark as did not come?' : 'Cancel this visit?'} yes={sure === 'COMPLETED' ? 'Close the visit' : sure === 'NO_SHOW' ? 'Did not come' : 'Cancel the visit'} no="Go back" danger busy={act.busy === 'move'} error={act.error?.message} onYes={() => void move(sure)} onNo={() => setSure(null)}>{sure === 'COMPLETED' ? `${a.patient.fullName}'s visit ends without a prescription. Nothing more can be written in it.` : `${a.patient.fullName}, ${clock(a.scheduledAt)}. An unpaid bill for this visit is cancelled too.`}</Confirm> : null}
          </>
        )
      }}</Show>
    </Screen>
  )
}
