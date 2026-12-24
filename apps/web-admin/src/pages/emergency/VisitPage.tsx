import Diagnoses from '../../components/Diagnoses'
import ScanAlerts from '../../components/ScanAlerts'
import PatientScans from '../../components/ScanOrder'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, ArrowLeft, HeartPulse, IdCard, Pill as PillIcon, StickyNote } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { AllergyLine, SafetyScope } from '../../components/Safety'
import Select from '../../components/Select'
import { Load, Problem } from '../../components/States'
import { Button, Fact, Field, inputCls, PageHeader, RowMenu, toast, useLeaveWarning } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { ER_ACTION_PRESETS } from '../../lib/ipdTemplates'
import { alertsIn, type SafetyResult } from '../../lib/safety'
import { useTyped } from '../../lib/drafts'
import { dr, how, localInput, post, useDoctors, when } from '../ipd/care'
import { MedicineField, ROUTES, SecondPerson, useSafety } from '../ipd/Medicines'
import { cameHow, isOpen, LevelTile, readingsLine, readTyped, ReadingBoxes, refreshEr, STATUS, type ErVitals, type Typed, type Visit } from './er'
import type { Doing } from './Emergency'

interface Entry { id: string; kind: 'NOTE' | 'READINGS' | 'TRIAGE' | 'IDENTITY'; text: string | null; vitals: ErVitals | null; at: string; by: string | null; wentAhead: string | null; withdrawn: { by: string | null; reason: string } | null }
interface Given { id: string; name: string; dose: string; route: string; at: string; outcome: string | null; by: string | null; second: string | null; withdrawn: { by: string | null; reason: string } | null; orderedBy: string | null; instructions: string | null; wentAhead: string[] }
interface Detail extends Visit { triagedByName: string | null; notes: string | null; entries: Entry[]; medicines: Given[]; admission: { id: string; admissionNo: string } | null }

const at = (t: string | null) => (t === null ? {} : { at: new Date(t).toISOString() })
const TimeBox = ({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) => value === null ? <button type="button" className="min-h-11 text-sm font-semibold text-brand-700" onClick={() => onChange(localInput())}>Now. Change the time</button> : <input type="datetime-local" aria-label="When" className={clsx(inputCls, '!w-56')} value={value} max={localInput()} onChange={(e) => onChange(e.target.value)} />

function NoteForm({ v }: { v: Visit }) {
  const qc = useQueryClient(), [text, setText] = useTyped(`er-note:${v.id}`, ''), [t, setT] = useState<string | null>(null), [key, setKey] = useState(() => crypto.randomUUID()), safety = useSafety(null, `er-note:${v.id}:${text}`)
  useLeaveWarning(!!text.trim())
  const save = useMutation({ mutationFn: () => post(`/er/visits/${v.id}/entries`, { text: text.trim(), ...at(t), overrides: safety.body }, key), onSuccess: () => { setText(''); setT(null); setKey(crypto.randomUUID()); refreshEr(qc); toast('Written in the log') }, onError: safety.take })
  const held = safety.alerts.length > 0 && !safety.ready, ready = text.trim().length >= 2 && !held && !save.isPending
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
      <div className="flex flex-wrap gap-1.5">{ER_ACTION_PRESETS.map((p) => <button key={p} type="button" className="min-h-9 rounded-lg bg-white px-3 text-xs font-medium ring-1 ring-line hover:bg-surface" onClick={() => setText(text.trim() ? `${text.trimEnd()}\n${p}` : p)}>{p}</button>)}</div>
      <textarea aria-label="What was done" className={inputCls} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="What you found and did, and how the patient responded" />
      {safety.panel}
      {!alertsIn(save.error) && <Problem error={save.error} />}
      <div className="flex flex-wrap items-center justify-between gap-2"><TimeBox value={t} onChange={setT} /><Button type="submit" disabled={!ready}>{save.isPending ? 'Saving…' : 'Add to the log'}</Button></div>
    </form>
  )
}
function ReadingsForm({ v, onDone }: { v: Visit; onDone: () => void }) {
  const qc = useQueryClient(), [t, setT] = useState<Typed>({}), [w, setW] = useState<string | null>(null), [key] = useState(() => crypto.randomUUID()), r = readTyped(t), ready = r.any && !r.bad
  const save = useMutation({ mutationFn: () => post(`/er/visits/${v.id}/entries`, { vitals: r.values, ...at(w) }, key), onSuccess: () => { refreshEr(qc); toast('Readings saved'); onDone() } })
  return <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}><ReadingBoxes value={t} onChange={setT} /><Problem error={save.error} /><div className="flex flex-wrap items-center justify-between gap-2"><TimeBox value={w} onChange={setW} /><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save the readings'}</Button></div></form>
}
/** Ordered and given in one step, after the same allergy check as a prescription. */
function MedicineForm({ v, onDone }: { v: Visit; onDone: () => void }) {
  const { can, me } = useAuth(), qc = useQueryClient(), doctor = can('clinical:write') && !!me?.user.roles.includes('DOCTOR')
  const [med, setMed] = useState<{ medicineId?: string; name: string } | null>(null), [f, setF] = useState({ dose: '', route: 'IV', by: doctor ? '' : (v.doctorId ?? ''), instructions: '' }), [w, setW] = useState<string | null>(null), [second, setSecond] = useState<{ token: string; name: string } | null>(null), [key] = useState(() => crypto.randomUUID())
  const doctors = useDoctors(!doctor)
  const safety = useSafety(med ? () => post<SafetyResult & { secondCheck: string }>(`/er/visits/${v.id}/medicines/check`, med) : null, `er:${v.id}:${med?.medicineId ?? ''}:${med?.name ?? ''}`)
  const save = useMutation({ mutationFn: () => post(`/er/visits/${v.id}/medicines`, { ...med, dose: f.dose.trim(), route: f.route, ...(doctor ? {} : { orderedBy: f.by }), ...(f.instructions.trim() ? { instructions: f.instructions.trim() } : {}), ...at(w), overrides: safety.body, ...(second ? { second: second.token } : {}) }, key), onSuccess: () => { refreshEr(qc); toast(`${med!.name} recorded as given`); onDone() }, onError: (e) => { safety.take(e); if (e instanceof ApiError && e.code === 'SECOND_CHECK') setSecond(null) } })
  const wants = (save.error instanceof ApiError && save.error.code === 'SECOND_CHECK') || (safety.result as { secondCheck?: string } | null)?.secondCheck === 'ALL'
  const missing = !med ? 'Choose the medicine' : !f.dose.trim() ? 'Enter the dose' : !doctor && !f.by ? 'Choose the doctor who ordered it' : safety.stops && !doctor ? 'A doctor has to answer the red alert' : !safety.ready ? (safety.loading ? 'Checking allergies…' : 'Answer the safety alerts') : wants && !second ? 'A second person has to check' : null
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!missing && !save.isPending) save.mutate() }}>
      <Field label="Medicine" group><MedicineField value={med} onChange={(m) => { setMed(m); setSecond(null); save.reset() }} autoFocus /></Field>
      {med && safety.loading && <p role="status" className="text-xs text-muted">Checking allergies…</p>}
      <Problem error={safety.error} retry={safety.retry} />
      {safety.panel}
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Dose given"><input className={inputCls} maxLength={60} value={f.dose} onChange={(e) => setF({ ...f, dose: e.target.value })} placeholder="1 g in 100 ml" /></Field><Field label="How" group><Select value={f.route} onChange={(route) => setF({ ...f, route })} ariaLabel="How it was given" options={ROUTES.map((r) => ({ value: r, label: r }))} /></Field>
        {!doctor && <Field label="Ordered by" group><Select value={f.by} onChange={(by) => setF({ ...f, by })} ariaLabel="Ordered by" placeholder="Choose the doctor" options={doctors.options} /></Field>}<Field label="Note"><input className={inputCls} maxLength={300} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="Over 30 minutes" /></Field></div>
      {wants && med && (second ? <p className="text-sm font-semibold text-brand-700">Checked by {second.name}</p> : <SecondPerson forWhat={{ erVisitId: v.id }} onDone={(token, name) => { setSecond({ token, name }); save.reset() }} />)}
      {safety.result && <SafetyScope rules={safety.result.rules} />}
      {!alertsIn(save.error) && !(save.error instanceof ApiError && ['SECOND_CHECK', 'DOCTOR_NEEDED'].includes(save.error.code ?? '')) && <Problem error={save.error} />}
      <div className="flex flex-wrap items-center gap-2"><TimeBox value={w} onChange={setW} /><span className="ml-auto text-xs text-muted">{med && missing}</span><Button type="submit" disabled={!!missing || save.isPending}>{save.isPending ? 'Saving…' : 'Record as given'}</Button></div>
    </form>
  )
}

const ICON = { NOTE: StickyNote, READINGS: HeartPulse, TRIAGE: AlertTriangle, IDENTITY: IdCard, MEDICINE: PillIcon } as const
function Log({ d }: { d: Detail }) {
  const { can } = useAuth(), ask = useAsk(), qc = useQueryClient(), may = can('er:treat') && isOpen(d)
  const rows = [...d.entries.map((e) => ({ at: e.at, id: e.id, e, m: null as Given | null })), ...d.medicines.map((m) => ({ at: m.at, id: m.id, e: null as Entry | null, m }))].sort((x, y) => y.at.localeCompare(x.at))
  const takeOut = (e: Entry) => void ask({ title: 'Take this entry out?', body: 'For something written by mistake or for another patient. It stays in the record, marked as taken out.', yes: 'Take it out', danger: true, input: { label: 'What was wrong?', placeholder: 'Readings of the patient in bay 2' }, run: (reason) => post(`/er/entries/${e.id}/withdraw`, { reason }) }).then((x) => { if (x !== null) { refreshEr(qc); toast('Taken out') } })
  const notGiven = (m: Given) => void ask({ title: `${m.name} was not given?`, body: 'For something recorded by mistake or for another patient. Both entries stay in the record.', yes: 'It was not given', danger: true, input: { label: 'What was wrong?', placeholder: 'It was for the patient in bay 2' }, run: (reason) => post(`/er/medicines/${m.id}/not-given`, { reason }) }).then((x) => { if (x !== null) { refreshEr(qc); toast('Marked as not given') } })
  if (!rows.length) return <p className="rounded-2xl bg-surface px-6 py-10 text-center text-sm text-muted">{d.notes ?? 'Nothing written yet. Notes, readings and medicines appear here with the time and the name.'}</p>
  return (
    <ol className="divide-y divide-line rounded-2xl text-sm ring-1 ring-line">{rows.map(({ id, at: t, e, m }) => {
      const I = ICON[m ? 'MEDICINE' : e!.kind], gone = e?.withdrawn ?? m?.withdrawn
      return (
        <li key={id} className="flex gap-3 px-4 py-3">
          <span className="w-16 shrink-0 pt-0.5 text-xs font-semibold tabular-nums text-muted">{fmtTime(t)}</span><I size={16} className="mt-0.5 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0 flex-1">
            {m ? <p className={clsx(gone && 'text-muted line-through')}><b>{m.name}</b> {m.dose}, {how(m.route)}{m.instructions ? `. ${m.instructions}` : ''}</p> : <div className={clsx(gone && 'text-muted line-through')}>{e!.text && <p className="whitespace-pre-wrap">{e!.text}</p>}{e!.vitals && <p className="font-medium tabular-nums">{readingsLine(e!.vitals)}</p>}</div>}
            <p className="mt-0.5 text-xs text-muted">{m ? <>{m.by}{m.second ? `, checked by ${m.second}` : ''}{m.orderedBy && m.orderedBy !== m.by ? `, ordered by ${dr(m.orderedBy)}` : ''}</> : e!.by}</p>
            {e?.kind === 'IDENTITY' && e.wentAhead ? <p className="mt-1 rounded-lg bg-red-50 px-3 py-2 font-medium text-red-800 ring-1 ring-red-200">Given before the record was found: {e.wentAhead}</p> : [...(m?.wentAhead ?? []), ...(e?.wentAhead ? [e.wentAhead] : [])].map((x) => <p key={x} className="mt-1 text-xs text-amber-800">Went ahead. {x}</p>)}
            {gone && <p className="mt-0.5 text-xs text-amber-800">{m ? 'Not given. Corrected' : 'Taken out'} by {gone.by}: {gone.reason}</p>}
          </div>
          {may && m && !gone && <RowMenu label={`Actions for ${m.name}, ${fmtTime(t)}`} items={[{ label: 'It was not given', danger: true, onSelect: () => notGiven(m) }]} />}
          {may && e && !gone && (e.kind === 'NOTE' || e.kind === 'READINGS') && <RowMenu label={`Actions for the entry of ${fmtTime(t)}`} items={[{ label: 'Take out: entered by mistake', danger: true, onSelect: () => takeOut(e) }]} />}
        </li>)
    })}</ol>
  )
}

/** One emergency patient: who, how urgent, what was done, and what comes next. */
export default function VisitPage({ id, doing }: { id: string; doing: (v: Visit) => Doing }) {
  const { can, hasFeature, isReadOnly } = useAuth(), q = useQuery({ queryKey: ['er', 'visit', id], queryFn: () => api<Detail>(`/er/visits/${id}`), refetchInterval: 20_000 }), [form, setForm] = useState<'note' | 'readings' | 'medicine'>('note')
  const back = <Link to="/emergency" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Emergency board</Link>
  if (!q.data) return <div><div className="mb-3 text-sm text-muted">{back}</div><Load q={q} what="This visit" /></div>
  const d = q.data, open = isOpen(d), treats = can('er:treat'), sees = treats || can('clinical:read'), act = doing(d)
  const tab = (on: boolean) => clsx('inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold sm:flex-none sm:px-5', on ? 'bg-brand-700 text-white' : 'bg-white ring-1 ring-line hover:bg-surface')
  return (
    <div className="pb-6">
      <PageHeader back={back} title={<><LevelTile level={d.triage} /><span>{d.patientLabel}</span></>} sub={`${d.complaint} · ${d.arrivalNo}`}>{act.main && <Button onClick={act.main.run}>{act.main.label}</Button>}{act.second && <Button variant="ghost" onClick={act.second.run}>{act.second.label}</Button>}<RowMenu label={`More actions for ${d.patientLabel}`} items={act.more} /></PageHeader>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-surface px-4 py-3 md:grid-cols-4"><Fact label="Now">{STATUS[d.status]}{d.closedAt ? `, ${when(d.closedAt)}` : ''}</Fact><Fact label="Arrived">{when(d.arrivedAt)}{cameHow(d.arrivalMode)}</Fact><Fact label="Doctor">{d.doctorName ? dr(d.doctorName) : 'Nobody yet'}</Fact><Fact label="Triage">{d.triagedAt ? `${fmtTime(d.triagedAt)}${d.triagedByName ? `, ${d.triagedByName}` : ''}` : 'Not confirmed yet'}</Fact></dl>
        {d.patient ? <div className="flex flex-wrap items-center gap-x-4 text-sm"><AllergyLine status={d.patient.allergyStatus} allergies={d.patient.allergies} />{can('patients:read') && <Link to={`/patients/${d.patient.id}`} className="font-semibold text-brand-700 hover:underline">Patient record {d.patient.patientNo}</Link>}</div> : <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-800"><AlertTriangle size={14} /> Allergies not known: this patient has no record yet</p>}
        {d.admission && <p className="text-sm">Admitted as <Link className="font-semibold text-brand-700 hover:underline" to={`/ipd/${d.admission.id}`}>{d.admission.admissionNo}</Link></p>}
        {!sees ? <p className="rounded-2xl bg-surface p-8 text-center text-sm text-muted">What is done for the patient is part of the medical record, which your role does not include.</p> : (
          <div className={clsx('grid gap-5', open && treats && 'xl:grid-cols-2')}>
            {open && treats && <section aria-label="Add to the treatment log" className="self-start rounded-2xl p-4 ring-1 ring-line"><div className="mb-4 flex gap-2" role="group" aria-label="What to add"><button aria-pressed={form === 'note'} className={tab(form === 'note')} onClick={() => setForm('note')}><StickyNote size={15} /> Note</button><button aria-pressed={form === 'readings'} className={tab(form === 'readings')} onClick={() => setForm('readings')}><HeartPulse size={15} /> Readings</button><button aria-pressed={form === 'medicine'} className={tab(form === 'medicine')} onClick={() => setForm('medicine')}><PillIcon size={15} /> Medicine</button></div>
              {form === 'note' ? <NoteForm v={d} /> : form === 'readings' ? <ReadingsForm v={d} onDone={() => setForm('note')} /> : <MedicineForm v={d} onDone={() => setForm('note')} />}</section>}
            <section aria-label="Treatment log" className="min-w-0"><h2 className="mb-2 text-sm font-semibold">Treatment log{open ? '' : `, ${fmtDate(d.arrivedAt)}`}</h2><Log d={d} /></section>
          </div>
        )}
        {d.patient && <ScanAlerts patientId={d.patient.id} />}
        {d.patient && can('clinical:read') && (hasFeature('records') || isReadOnly('records')) && <section className="rounded-2xl p-4 ring-1 ring-line"><Diagnoses path={`/er/visits/${d.id}/diagnoses`} title="Diagnosis" canEdit={can('clinical:write') && hasFeature('records')} /></section>}
        {d.patient && <PatientScans patient={{ id: d.patient.id, fullName: d.patientLabel }} from={{ erVisitId: d.id }} canOrder={open} only={(x) => x.erVisitId === d.id} />}
      </div>
    </div>
  )
}
