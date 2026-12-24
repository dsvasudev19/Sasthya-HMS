import { useState } from 'react'
import { View } from 'react-native'
import { ago, clock, stamp, useAction, useData } from '@hms/mobile-core'
import { Button, Card, Chips, Field, Heading, LinkRow, Muted, Note, Row, Screen, Sheet, T, Tag, Toggle } from '@hms/ui-native'
import { about, dr, plural, Show, useGo } from '../bits'
import Reader from './Reader'
import { api, core, post } from '../core'
import type { LabAlert, LabOrder, ScanResult } from '../types'
import { flagWord } from './Patients'

const said = (value: string | null, flag: string | null) => (value === null ? 'withdrawn' : `${value}${flagWord(flag) ? ` (${flagWord(flag)})` : ''}`)

/** Critical and corrected results, until somebody says what was done. Never closed by reading them, and never from a saved copy. */
export function LabAlerts() {
  const nav = useGo(), [view, setView] = useState<'open' | 'recent'>('open'), d = useData<LabAlert[]>(core, `/lab/alerts?view=${view}`, { every: 30_000 })
  const [on, setOn] = useState<{ a: LabAlert; how: 'screen' | 'phone' } | null>(null), [done, setDone] = useState<string | null>(null)
  return (
    <Screen onRefresh={d.reload}>
      <Chips value={view} onChange={setView} options={[{ value: 'open', label: 'Open' }, { value: 'recent', label: 'Last 7 days' }]} />
      {done ? <Note tone="good">{done}</Note> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'checkmark-circle-outline', title: view === 'open' ? 'Nothing is waiting' : 'No alerts in the last 7 days' }}>{(list) => (
        <>{list.map((a) => {
          const open = a.status === 'OPEN', crit = a.kind === 'CRITICAL'
          return (
            <Card key={a.id} tone={open ? (crit ? 'bad' : 'warn') : undefined}>
              <Row between><T size="tiny" bold color={open && crit ? 'red' : 'muted'}>{crit ? 'CRITICAL RESULT' : 'RESULT CORRECTED'}</T><Muted>{`${stamp(a.raisedAt, core.client.now())} (${ago(a.raisedAt, core.client.now())})`}</Muted></Row>
              <T size="sub" bold>{`${a.testName}: ${said(a.value, a.flag)}`}</T>
              {a.refRange ? <Muted>{`Usual range ${a.refRange}`}</Muted> : null}
              {a.previous ? <T size="small">{`Before: ${said(a.previous.value, a.previous.flag)}${a.reason ? `. ${a.reason}` : ''}`}</T> : null}
              {a.current ? <T size="small" bold>{`The value now is ${said(a.current.value, a.current.flag)}.`}</T> : null}
              <T bold>{a.patient.fullName}</T>
              <Muted>{[a.patient.patientNo, a.order.orderNo, a.branchName].join(' · ')}</Muted>
              <Muted>{[dr(a.doctorName) && `Ordered by ${dr(a.doctorName)}`, a.admissionDoctorName && a.admissionDoctorName !== a.doctorName && `in bed under ${dr(a.admissionDoctorName)}`].filter(Boolean).join(', ') || 'No doctor on the order'}</Muted>
              <Row>{a.mine ? <Tag tone="info" label="Your patient" /> : null}{open && a.escalated ? <Tag tone="bad" label={`Over ${a.escalateMinutes} min`} /> : null}{a.status === 'SUPERSEDED' ? <Tag label="Replaced by a newer result" /> : null}</Row>
              {a.acknowledged ? <Muted>{a.acknowledged.via === 'PHONE' ? `${a.acknowledged.informedName ?? 'Someone'} was told by phone${a.acknowledged.informedAt ? ` at ${clock(a.acknowledged.informedAt)}` : ''} and read it back. Recorded by ${a.acknowledged.byName ?? 'the laboratory'}.` : `${a.acknowledged.byName ?? 'Someone'}, ${stamp(a.acknowledged.at, core.client.now())}: ${a.acknowledged.action ?? ''}`}</Muted> : null}
              {open && !d.stale ? <>{a.canAcknowledge ? <Button title="Acknowledge" onPress={() => { setDone(null); setOn({ a, how: 'screen' }) }} /> : null}{a.canRecordCall ? <Button kind="ghost" icon="call" title="I told someone by phone" onPress={() => { setDone(null); setOn({ a, how: 'phone' }) }} /> : null}</> : open ? <T size="small" bold>Connect to acknowledge this. Until then the laboratory still sees it as open.</T> : null}
              <Button small kind="quiet" title="Open the patient's record" onPress={() => nav.open({ at: 'patient', id: a.patient.id })} />
            </Card>
          )
        })}</>
      )}</Show>
      {on ? <Answer {...on} onClose={() => setOn(null)} onDone={(words) => { setOn(null); setDone(words); void d.reload() }} /> : null}
    </Screen>
  )
}
const WHEN = [{ value: 0, label: 'Just now' }, { value: 5, label: '5 min ago' }, { value: 10, label: '10 min ago' }, { value: 20, label: '20 min ago' }, { value: 30, label: '30 min ago' }]
function Answer({ a, how, onClose, onDone }: { a: LabAlert; how: 'screen' | 'phone'; onClose: () => void; onDone: (words: string) => void }) {
  const act = useAction(), [text, setText] = useState(''), [name, setName] = useState(''), [back, setBack] = useState(false), [mins, setMins] = useState(0)
  const go = () => act.run(async () => {
    if (how === 'screen') await post(`/lab/alerts/${a.id}/acknowledge`, { action: text.trim() })
    else await post(`/lab/alerts/${a.id}/phone`, { informedName: name.trim(), informedAt: new Date(core.client.now() - mins * 60_000).toISOString(), readBack: back, note: text.trim() || undefined })
    onDone(`${a.testName} for ${a.patient.fullName}: ${how === 'screen' ? 'acknowledged' : 'call recorded'}.`)
  })
  return (
    <Sheet title={how === 'screen' ? 'What did you do about it?' : 'Who did you tell?'} onClose={onClose}>
      <Card tone="bad"><T bold>{`${a.testName}: ${said(a.value, a.flag)}`}</T><T>{`${a.patient.fullName}, ${a.patient.patientNo}`}</T></Card>
      {how === 'screen' ? <Field label="What you did" multiline autoFocus maxLength={500} placeholder="For example: called the patient back, repeat sample sent" value={text} onChangeText={setText} hint="Kept with your name and the time." /> : (
        <>
          <Field label="Name and role" autoFocus maxLength={120} placeholder="For example: Sister Mary, ICU" value={name} onChangeText={setName} />
          <Chips label="When" value={mins} options={WHEN} onChange={setMins} />
          <Toggle label="They read it back correctly" sub="Patient, test and value" value={back} onChange={setBack} />
          <Field label="Note (optional)" maxLength={500} value={text} onChangeText={setText} />
        </>
      )}
      {act.error ? <Note tone="bad">{act.error.unreachable ? 'No answer from the server, so this may not be saved yet. Try again; if it was saved, you will be told so.' : act.error.message}</Note> : null}
      <Button title={how === 'screen' ? 'Acknowledge' : 'Record the call'} loading={!!act.busy} disabled={how === 'screen' ? text.trim().length < 3 : name.trim().length < 2 || !back} onPress={() => void go()} />
    </Sheet>
  )
}

/** Collecting blood and other samples at the bedside: scan the label or pick the order, compare the patient, then mark it. */
export function Samples() {
  const d = useData<LabOrder[]>(core, '/lab/orders?status=ORDERED', { every: 60_000 }), act = useAction()
  const [scan, setScan] = useState<'order' | 'tube' | null>(null), [on, setOn] = useState<LabOrder | null>(null), [same, setSame] = useState(false), [tube, setTube] = useState(''), [say, setSay] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null)
  const pick = (o: LabOrder) => { act.clear(); setSay(null); setSame(false); setTube(o.sampleBarcode ?? ''); setOn(o) }
  const read = (code: string) => act.run(async () => {
    setScan(null)
    const r = await post<ScanResult>('/scan', { code, action: 'look' })
    if (!r.order) return setSay({ tone: 'warn', text: r.message })
    const o = d.data?.find((x) => x.id === r.order!.id) ?? (await api<LabOrder>(`/lab/orders/${r.order.id}`))
    if (o.status !== 'ORDERED') return setSay({ tone: 'warn', text: `${o.orderNo} for ${o.patient.fullName} ${o.status === 'CANCELLED' ? 'was cancelled' : 'has been collected already'}.` })
    pick(o)
  }, 'read')
  const collect = () => act.run(async () => { const o = on!; await post(`/lab/orders/${o.id}/collect`, tube.trim() ? { sampleBarcode: tube.trim() } : {}); setOn(null); setSay({ tone: 'good', text: `${o.orderNo}: sample from ${o.patient.fullName} marked as collected.` }); await d.reload() }, 'collect')
  return (
    <Screen onRefresh={d.reload}>
      {scan === 'order' ? <Reader hint="Point at the barcode on the order or the label" onCode={(c) => void read(c)} onClose={() => setScan(null)} /> : <Button title="Scan the order or label" icon="barcode" loading={act.busy === 'read'} onPress={() => { act.clear(); setSay(null); setScan('order') }} />}
      {say ? <Note tone={say.tone}>{say.text}</Note> : null}
      {act.error && !on ? <Note tone="bad">{act.error.message}</Note> : null}
      <Heading>Waiting to be collected</Heading>
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'eyedrop-outline', title: 'Nothing to collect' }}>{(list) => <>{list.map((o) => <LinkRow key={o.id} title={o.patient.fullName} sub={`${o.orderNo} · ${o.items.map((i) => i.testName).join(', ')} · ${ago(o.createdAt, core.client.now())}`} badge={o.rejectionReason ? 'Again' : undefined} onPress={() => pick(o)} />)}</>}</Show>
      {on ? (
        <Sheet title="Check the patient first" onClose={() => { setOn(null); setScan(null) }}>
          <Card tone="brand"><T size="head" bold>{on.patient.fullName}</T><T>{about(on.patient)}</T></Card>
          <Muted>Ask the patient to say their name and age, and read the wristband. All must match.</Muted>
          {on.rejectionReason ? <Note tone="warn">{`The last sample was sent back: ${on.rejectionReason}`}</Note> : null}
          <View>{on.items.map((i) => <T key={i.id}>{`${i.testName}${i.sampleType ? `, ${i.sampleType.toLowerCase()}` : ''}`}</T>)}<Muted>{`${on.orderNo}, ${plural(on.items.length, 'test')}`}</Muted></View>
          {scan === 'tube' ? <Reader hint="Point at the barcode on the tube" onCode={(c) => { setTube(c.slice(0, 40)); setScan(null) }} onClose={() => setScan(null)} /> : <><Field label="Barcode on the tube (optional)" autoCapitalize="characters" maxLength={40} value={tube} onChangeText={setTube} /><Button small kind="ghost" icon="barcode" title="Scan the tube" onPress={() => setScan('tube')} /></>}
          <Toggle label="Name, age and wristband match" value={same} onChange={setSame} />
          {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
          <Button title="Sample collected" loading={act.busy === 'collect'} disabled={!same} onPress={() => void collect()} />
        </Sheet>
      ) : null}
    </Screen>
  )
}
