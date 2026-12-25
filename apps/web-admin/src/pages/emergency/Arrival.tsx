import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAuth } from '../../auth'
import NewPatientModal from '../../components/NewPatientModal'
import PatientSearch from '../../components/PatientSearch'
import { AllergyLine } from '../../components/Safety'
import Select from '../../components/Select'
import { Notice, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import type { PatientRow } from '../../lib/types'
import { post } from '../ipd/care'
import { LEVEL, LevelPicker, MODES, readTyped, ReadingBoxes, refreshEr, type Typed, type Visit } from './er'

const patch = <T = Visit,>(id: string, body: unknown) => api<T>(`/er/visits/${id}`, { method: 'PATCH', body: JSON.stringify(body) })

/** Someone carried in: on the board with one press, at level 1, and named later. */
export function useUnknown() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (key: string) => post<Visit>('/er/visits', { unknown: true }, key), onSuccess: (v) => { refreshEr(qc); toast(`Unknown patient is on the board as ${v.arrivalNo}, level 1`) }, onError: (e) => toast(`The patient was not added. ${e.message}`, 'bad') })
}

export function ArrivalModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), { can } = useAuth()
  const [patient, setPatient] = useState<PatientRow | null>(null), [f, setF] = useState({ label: '', complaint: '', triage: null as number | null, mode: 'WALK_IN' }), [t, setT] = useState<Typed>({}), [key] = useState(() => crypto.randomUUID())
  const r = readTyped(t), missing = !patient && f.label.trim().length < 2 ? 'Choose the patient, or describe them' : f.complaint.trim().length < 2 ? 'Say what is wrong' : !f.triage ? 'Choose how urgent it is' : r.bad ? 'Check the readings' : null
  const save = useMutation({ mutationFn: () => post<Visit>('/er/visits', { ...(patient ? { patientId: patient.id } : { patientLabel: f.label.trim() }), complaint: f.complaint.trim(), triage: f.triage, arrivalMode: f.mode, ...(r.any ? { vitals: r.values } : {}) }, key), onSuccess: (v) => { refreshEr(qc); toast(`${v.patientLabel} is on the board`); onClose() } })
  return (
    <Modal title="New arrival" onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!missing && !save.isPending) save.mutate() }}>
        <Field label="Patient" group><PatientSearch value={patient} onChange={setPatient} autoFocus placeholder="Name, phone or patient number" /></Field>
        {patient?.allergies && <AllergyLine className="text-sm" status={patient.allergyStatus} allergies={patient.allergies} />}
        {!patient && <Field label="Not found, or cannot say? Describe them"><input className={inputCls} maxLength={120} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Man, about 40, blue shirt" /></Field>}
        <div className="grid gap-3 sm:grid-cols-[1fr_15rem]"><Field label="What is wrong"><input className={inputCls} maxLength={300} value={f.complaint} onChange={(e) => setF({ ...f, complaint: e.target.value })} placeholder="Severe chest pain, road accident" /></Field><Field label="How they came" group><Select value={f.mode} onChange={(mode) => setF({ ...f, mode })} ariaLabel="How they came" options={MODES.map(([value, label]) => ({ value: value as string, label }))} /></Field></div>
        <Field label="How urgent" group hint={can('er:treat') ? '1 is the sickest.' : '1 is the sickest. How it looks to you; a nurse or doctor confirms it.'}><LevelPicker value={f.triage} onChange={(triage) => setF({ ...f, triage })} /></Field>
        {can('er:treat') && <Field label="Readings, if you have them" group><ReadingBoxes value={t} onChange={setT} /></Field>}
        <Problem error={save.error} />
        <div className="flex items-center justify-end gap-3">{missing && <span className="text-xs text-muted">{missing}</span>}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!!missing || save.isPending}>{save.isPending ? 'Saving…' : 'Put on the board'}</Button></div>
      </form>
    </Modal>
  )
}

/** A nurse or doctor looks and settles how urgent it is, for the first time or again. */
export function TriageModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const qc = useQueryClient(), { can } = useAuth(), first = !v.triagedAt, vague = v.complaint === 'Not known yet'
  const [level, setLevel] = useState<number | null>(first ? null : v.triage), [complaint, setComplaint] = useState(vague ? '' : v.complaint), [label, setLabel] = useState(v.patientLabel), [t, setT] = useState<Typed>({})
  const r = readTyped(t)
  const save = useMutation({ mutationFn: () => patch(v.id, { triage: level, ...(complaint.trim() && complaint.trim() !== v.complaint ? { complaint: complaint.trim() } : {}), ...(!v.patientId && can('er:write') && label.trim() && label.trim() !== v.patientLabel ? { patientLabel: label.trim() } : {}), ...(r.any ? { vitals: r.values } : {}) }), onSuccess: () => { refreshEr(qc); toast(`${label.trim() || v.patientLabel} is at level ${level}`); onClose() } })
  return (
    <Modal title={first ? `Triage ${v.patientLabel}` : `How urgent is ${v.patientLabel} now?`} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (level && !r.bad && !save.isPending) save.mutate() }}>
        <Field label="How urgent" group hint={first && !vague ? `1 is the sickest. The desk thought: ${v.triage}, ${LEVEL[v.triage]!.name.toLowerCase()}.` : '1 is the sickest.'}><LevelPicker value={level} onChange={setLevel} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="What is wrong"><input className={inputCls} maxLength={300} value={complaint} onChange={(e) => setComplaint(e.target.value)} placeholder="What you see and what they say" /></Field>{!v.patientId && can('er:write') && <Field label="How to recognise them"><input className={inputCls} maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>}</div>
        <Field label="Readings" group><ReadingBoxes value={t} onChange={setT} /></Field>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!level || r.bad || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

/** Gives an unknown arrival their own record. What was already given is checked against the allergies in it. */
export function IdentifyModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { can } = useAuth(), qc = useQueryClient(), [patient, setPatient] = useState<PatientRow | null>(null), [registering, setRegistering] = useState(false)
  const link = useMutation({ mutationFn: () => patch<Visit & { warnings: string[] }>(v.id, { patientId: patient!.id }), onSuccess: (r) => { refreshEr(qc); toast(`This is ${patient!.fullName}`); if (!r.warnings.length) onClose() } })
  if (registering) return <NewPatientModal erVisitId={v.id} onClose={onClose} onCreated={() => refreshEr(qc)} />
  if (link.data?.warnings.length) return (
    <Modal title="Look at this before you go on" onClose={onClose}><div className="space-y-4 text-sm"><Notice tone="red" title={`${patient!.fullName} was already given something they may be allergic to`} items={link.data.warnings} /><p>Tell the doctor now, and watch the patient for a reaction.</p><Button className="w-full" onClick={onClose}>I have seen this</Button></div></Modal>
  )
  return (
    <Modal title={`Who is ${v.patientLabel}?`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (patient && !link.isPending) link.mutate() }}>
        <Field label="Find their record" group hint="Everything written so far moves with them. Their allergies are checked against what was given."><PatientSearch value={patient} onChange={setPatient} autoFocus allowCreate={false} /></Field>
        <Problem error={link.error} />
        <div className="flex flex-wrap justify-end gap-2">{can('patients:write') && <Button type="button" variant="quiet" className="mr-auto" onClick={() => setRegistering(true)}>No record yet? Register them</Button>}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!patient || link.isPending}>{link.isPending ? 'Saving…' : 'This is them'}</Button></div>
      </form>
    </Modal>
  )
}
