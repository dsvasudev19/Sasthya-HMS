import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check as Tick, Printer } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../../auth'
import { AllergyLine } from '../../../components/Safety'
import { Empty, Load, Notice, Pill, Problem } from '../../../components/States'
import { Button, Field, inputCls, RowMenu } from '../../../components/ui'
import { api, openFile } from '../../../lib/api'
import type { AllergyStatus } from '../../../lib/safety'
import { Check, Choose, filled, fmtAt, fmtDate, fmtWhen, FormModal, localNow, toIso, useSave } from '../kit'
import { Group, ISSUE_STATUS, useSetup } from './shared'

interface Issue { id: string; status: string; component: string; unitAbo: string; unitRh: string; issuedAt: string; issuedByName: string | null; takenBy: string; startedAt: string | null; firstCheckByName: string | null; secondCheckByName: string | null; checkedByMe: boolean; crossmatchId: string | null; unit: { unitNo: string; expiresAt: string }; patient: { id: string; fullName: string; patientNo: string; allergies: string[]; allergyStatus: AllergyStatus }; request: { requestNo: string }; override: { kind: string; reason: string } | null; bloodReactions: { id: string }[] }
type Act = 'check' | 'finish' | 'stop' | 'reaction' | 'return'

export default function Bedside() {
  const { can } = useAuth(), setup = useSetup(), names = setup.data?.lists.components ?? {}
  const [act, setAct] = useState<{ what: Act; x: Issue } | null>(null), [slip, setSlip] = useState<Error | null>(null)
  const q = useQuery({ queryKey: ['blood', 'issues'], queryFn: () => api<Issue[]>('/blood/issues'), refetchInterval: 20_000 })
  const start = useSave<string>({ path: (id) => `/blood/issues/${id}/start`, keys: ['blood'], said: 'Transfusion started. Stay with the patient for the first 15 minutes' })
  const close = () => setAct(null), give = can('blood:transfuse')
  return (
    <div className="space-y-4">
      <Problem error={slip ?? start.error} />
      <Load q={q} what="The bags with patients">{(rows) => rows.length === 0 ? <Empty>No bag is with a patient right now.</Empty> : (
        <ul className="grid gap-4 xl:grid-cols-2">
          {rows.map((x) => { const checks = [x.firstCheckByName, x.secondCheckByName].filter(Boolean) as string[], running = x.status === 'RUNNING'; return (
            <li key={x.id} className={clsx('space-y-4 rounded-2xl p-5 ring-1', running ? 'ring-2 ring-violet-300' : 'ring-line')}>
              <div className="flex flex-wrap items-start gap-3">
                <Group abo={x.unitAbo} rh={x.unitRh} big />
                <div className="min-w-44 flex-1"><p className="text-base font-semibold">{x.patient.fullName}</p><p className="text-sm text-muted">{names[x.component]}, sent {fmtWhen(x.issuedAt)}, good until {fmtDate(x.unit.expiresAt)}</p><AllergyLine className="text-sm" allergies={x.patient.allergies} status={x.patient.allergyStatus} /></div>
                <Pill className={ISSUE_STATUS[x.status]![1]}>{ISSUE_STATUS[x.status]![0]}</Pill>
                <RowMenu label={`Actions for ${x.patient.fullName}`} items={[{ label: 'Print the label', icon: <Printer size={16} />, onSelect: () => { setSlip(null); openFile(`/blood/issues/${x.id}/slip.pdf`).catch(setSlip) } }, x.status === 'ISSUED' && can('blood:bank') && { label: 'Take the bag back unused', onSelect: () => setAct({ what: 'return', x }) }]} />
              </div>
              {x.override && !x.crossmatchId && <Notice title="Not cross-matched">Allowed by a doctor: {x.override.reason}</Notice>}
              {!running && <ol className="grid gap-2 text-sm sm:grid-cols-2">{[0, 1].map((n) => <li key={n} className={clsx('flex items-center gap-2 rounded-xl px-3 py-2', checks[n] ? 'bg-emerald-50 text-emerald-900' : 'bg-surface text-muted')}>{checks[n] ? <Tick size={16} /> : <span className="grid size-5 place-items-center rounded-full text-xs font-semibold ring-1 ring-line">{n + 1}</span>}{checks[n] ? `Checked by ${checks[n]}` : n ? 'Second check, by somebody else' : 'First check'}</li>)}</ol>}
              {running && <p className="text-sm">Started {fmtAt(x.startedAt!)}. Checked by {checks.join(' and ')}.</p>}
              {give && <div className="flex flex-wrap gap-2">
                {!running && checks.length < 2 && (x.checkedByMe ? <p className="text-sm text-muted">You have checked. Another person signs in and does the second check.</p> : <Button className="min-h-11" onClick={() => setAct({ what: 'check', x })}>Check patient and bag</Button>)}
                {!running && checks.length === 2 && <Button className="min-h-11" disabled={start.isPending} onClick={() => start.mutate(x.id)}>Start the transfusion</Button>}
                {running && <><Button className="min-h-11" onClick={() => setAct({ what: 'finish', x })}>Finished</Button><Button className="min-h-11" variant="danger" onClick={() => setAct({ what: 'reaction', x })}>Report a reaction</Button><Button className="min-h-11" variant="ghost" onClick={() => setAct({ what: 'stop', x })}>Stop for another reason</Button></>}
              </div>}
            </li>) })}
        </ul>
      )}</Load>
      {act?.what === 'check' && <CheckModal x={act.x} onClose={close} />}
      {(act?.what === 'finish' || act?.what === 'stop') && <Finish x={act.x} stopped={act.what === 'stop'} onClose={close} />}
      {act?.what === 'reaction' && <Reaction x={act.x} onClose={close} />}
      {act?.what === 'return' && <TakeBack x={act.x} onClose={close} />}
    </div>
  )
}

/** The numbers are read from the wristband and the bag. They are not shown here, so that they cannot be copied from the screen. */
function CheckModal({ x, onClose }: { x: Issue; onClose: () => void }) {
  const [f, setF] = useState({ patientNo: '', unitNo: '' })
  const save = useSave({ path: `/blood/issues/${x.id}/check`, body: () => f, keys: ['blood'], said: 'Both numbers match', done: onClose })
  const wrong = (save.error as { code?: string } | null)?.code === 'BEDSIDE_MISMATCH'
  return (
    <FormModal title={`Check at the bedside: ${x.patient.fullName}`} onClose={onClose} onSubmit={() => save.mutate()} save={wrong ? { isPending: false, error: null } : save} ready={!!f.patientNo.trim() && !!f.unitNo.trim()} action="Compare the numbers">
      {wrong && <Notice tone="red" title="Do not give this blood">{save.error!.message}</Notice>}
      <p className="text-muted">Ask the patient to say their name. Then read both numbers here, from the wristband and from the bag, not from paper or this screen.</p>
      <Field label="Patient number on the wristband" required><input className={inputCls} autoFocus autoComplete="off" value={f.patientNo} onChange={(e) => setF({ ...f, patientNo: e.target.value })} placeholder="Scan or type" /></Field>
      <Field label="Number on the bag" required><input className={inputCls} autoComplete="off" value={f.unitNo} onChange={(e) => setF({ ...f, unitNo: e.target.value })} placeholder="Scan or type" /></Field>
    </FormModal>
  )
}

function Finish({ x, stopped, onClose }: { x: Issue; stopped: boolean; onClose: () => void }) {
  const [f, setF] = useState({ volumeMl: '', note: '' })
  const save = useSave({ path: `/blood/issues/${x.id}/finish`, body: () => ({ volumeMl: Number(f.volumeMl), stopped, ...filled({ note: f.note.trim() }) }), keys: ['blood'], said: stopped ? 'Transfusion stopped' : 'Transfusion finished', done: onClose })
  return (
    <FormModal title={stopped ? `Stop the transfusion for ${x.patient.fullName}` : `Transfusion finished for ${x.patient.fullName}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={f.volumeMl !== '' && (!stopped || f.note.trim().length > 2)} action={stopped ? 'Stop it' : 'Save'} danger={stopped}>
      {stopped && <p className="text-muted">If the patient reacted to the blood, go back and use “Report a reaction” instead.</p>}
      <Field label="How much was given, ml" required><input className={inputCls} autoFocus inputMode="numeric" value={f.volumeMl} onChange={(e) => setF({ ...f, volumeMl: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label={stopped ? 'Why it was stopped' : 'Note'} required={stopped}><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
    </FormModal>
  )
}

function TakeBack({ x, onClose }: { x: Issue; onClose: () => void }) {
  const [f, setF] = useState({ keptCold: '', sealed: '', note: '' })
  const save = useSave<void, { bag: string; charge: string; minutesOut: number }>({ path: `/blood/issues/${x.id}/return`, body: () => ({ keptCold: f.keptCold === 'YES', sealed: f.sealed === 'YES', note: f.note.trim() }), keys: ['blood', 'ipd', 'care-charges', 'invoices'], done: onClose, said: (r) => `${r.bag === 'QUARANTINE' ? 'The bag is in quarantine until somebody releases it again.' : 'The bag is discarded.'}${r.charge === 'ON_A_BILL' ? ' It is already on a bill: refund it from Billing.' : r.charge === 'TAKEN_BACK' ? ' The charge was taken off.' : ''}` })
  const yesNo = [{ value: 'YES', label: 'Yes' }, { value: 'NO', label: 'No' }], bad = f.keptCold === 'NO' || f.sealed === 'NO'
  return (
    <FormModal title={`Take back bag ${x.unit.unitNo}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.keptCold && !!f.sealed && f.note.trim().length > 2} action={bad ? 'Take it back and discard it' : 'Take it back'} danger={bad}>
      <p className="text-muted">Sent {fmtWhen(x.issuedAt)}. Follow your blood bank’s written rule on how long a bag may be out.</p>
      <Field label="Was it kept cold all the time?" group required><Choose label="Kept cold" value={f.keptCold} onChange={(keptCold) => setF({ ...f, keptCold })} options={yesNo} /></Field>
      <Field label="Is the seal unbroken?" group required><Choose label="Seal unbroken" value={f.sealed} onChange={(sealed) => setF({ ...f, sealed })} options={yesNo} /></Field>
      {bad && <Notice tone="red">This bag cannot be used for anybody else. It will be discarded.</Notice>}
      <Field label="Why it came back" required><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Operation put off" maxLength={300} /></Field>
    </FormModal>
  )
}

const SIGNS = [['temperatureC', 'Temperature, °C'], ['pulse', 'Pulse'], ['systolic', 'BP, upper'], ['diastolic', 'BP, lower'], ['respRate', 'Breaths a minute'], ['spo2', 'SpO₂, %']] as const
const nums = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]))
function Reaction({ x, onClose }: { x: Issue; onClose: () => void }) {
  const setup = useSetup()
  const [f, setF] = useState({ onsetAt: localNow(), symptoms: [] as string[], otherSymptom: '', actionTaken: '', volumeMl: '' }), [before, setBefore] = useState<Record<string, string>>({}), [after, setAfter] = useState<Record<string, string>>({}), [sure, setSure] = useState(false)
  const save = useSave({ path: `/blood/issues/${x.id}/reactions`, body: () => ({ onsetAt: toIso(f.onsetAt), symptoms: f.symptoms, actionTaken: f.actionTaken.trim(), vitalsBefore: nums(before), vitalsAfter: nums(after), ...filled({ otherSymptom: f.otherSymptom.trim(), volumeMl: f.volumeMl === '' ? undefined : Number(f.volumeMl) }) }), keys: ['blood', 'inbox'], said: 'Reaction reported to the blood bank. The transfusion is marked as stopped', done: onClose })
  return (
    <FormModal title={`Transfusion reaction: ${x.patient.fullName}`} size="xl" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={sure && (f.symptoms.length > 0 || f.otherSymptom.trim().length > 1) && f.actionTaken.trim().length > 2} action="Stop and report" danger>
      <Check checked={sure} onChange={setSure}><span className="font-semibold">The blood is stopped at the patient, and a doctor has been called.</span> Keep the bag and the tubing for the blood bank.</Check>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="When it began" required><input type="datetime-local" className={inputCls} value={f.onsetAt} onChange={(e) => setF({ ...f, onsetAt: e.target.value })} /></Field><Field label="Given until then, ml"><input className={inputCls} inputMode="numeric" value={f.volumeMl} onChange={(e) => setF({ ...f, volumeMl: e.target.value.replace(/\D/g, '') })} /></Field></div>
      <fieldset className="space-y-3"><legend className="mb-1.5 font-semibold">What was noticed</legend>
        {Object.entries(setup.data?.lists.symptoms ?? {}).map(([part, list]) => <div key={part}><p className="mb-1.5 text-xs text-muted">{part}</p><div className="flex flex-wrap gap-2">{Object.entries(list).map(([k, label]) => { const on = f.symptoms.includes(k); return <button key={k} type="button" aria-pressed={on} onClick={() => setF({ ...f, symptoms: on ? f.symptoms.filter((s) => s !== k) : [...f.symptoms, k] })} className={clsx('min-h-10 rounded-full px-3.5 text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-red-600 font-semibold text-white ring-red-600' : 'bg-white ring-line hover:bg-surface')}>{label}</button> })}</div></div>)}
      </fieldset>
      <Field label="Anything else"><input className={inputCls} value={f.otherSymptom} onChange={(e) => setF({ ...f, otherSymptom: e.target.value })} maxLength={200} /></Field>
      <div className="grid gap-4 lg:grid-cols-2">{([['Before the transfusion', before, setBefore], ['Now', after, setAfter]] as const).map(([title, v, set]) => <fieldset key={title} className="rounded-xl p-4 ring-1 ring-line"><legend className="px-1 font-semibold">{title}</legend><div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{SIGNS.map(([k, label]) => <Field key={k} label={label}><input className={inputCls} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => set({ ...v, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>)}</div></fieldset>)}</div>
      <Field label="What was done" required><textarea rows={2} className={inputCls} value={f.actionTaken} onChange={(e) => setF({ ...f, actionTaken: e.target.value })} placeholder="Line kept open with saline, oxygen, doctor called" maxLength={500} /></Field>
    </FormModal>
  )
}
