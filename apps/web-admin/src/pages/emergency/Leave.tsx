import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { ChargeDecision, decisionBody, undecided, type CareCharges, type Decision } from '../../components/Charges'
import NewPatientModal from '../../components/NewPatientModal'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import type { PatientRow } from '../../lib/types'
import { newStay, StayFields, stayBody } from '../ipd/Admit'
import { useOverview } from '../ipd/wards'
import { dr, post } from '../ipd/care'
import { refreshEr, type Visit } from './er'

/** Whoever is at the screen records which doctor is taking the patient. A doctor's own name is already chosen. */
export function StartModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { me } = useAuth(), qc = useQueryClient(), doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null }[]>('/doctors') })
  const [doctorId, setDoctorId] = useState(me?.user.roles.includes('DOCTOR') ? me.user.id : '')
  const go = useMutation({ mutationFn: () => post(`/er/visits/${v.id}/act`, { action: 'see', doctorId }), onSuccess: () => { refreshEr(qc); toast(`Treatment of ${v.patientLabel} has started`); onClose() } })
  return (
    <Modal title={`Start treating ${v.patientLabel}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (doctorId && !go.isPending) go.mutate() }}>
        <Field label="Doctor seeing the patient" group><Select value={doctorId} onChange={setDoctorId} placeholder="Choose the doctor" ariaLabel="Doctor seeing the patient" options={(doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ? dr(d.name) : 'Doctor' }))} /></Field>
        <Problem error={go.error ?? doctors.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!doctorId || go.isPending}>{go.isPending ? 'Saving…' : 'Start treatment'}</Button></div>
      </form>
    </Modal>
  )
}

const LEAVE = {
  discharge: { title: 'Send home', note: 'Advice given', yes: 'Send home', first: 'Rest, paracetamol if the fever returns, come back if there is vomiting' },
  refer: { title: 'Refer to another hospital', note: 'Where to, and why', yes: 'Refer', first: 'District Hospital, needs a CT scan. Sent with a nurse at 4:10 pm' },
  death: { title: 'Record a death', note: 'Time and circumstances', yes: 'Record the death', first: 'Declared at 4:15 pm after 40 minutes of resuscitation' },
} as const
export type Leaving = keyof typeof LEAVE

/** The patient leaves emergency. Going home needs an answer about charges; being sent on or a death is never held up for one. */
export function LeaveModal({ v, how, onClose }: { v: Visit; how: Leaving; onClose: () => void }) {
  const qc = useQueryClient(), t = LEAVE[how], [notes, setNotes] = useState(''), [decision, setDecision] = useState<Decision>(undecided)
  const already = useQuery({ queryKey: ['care-charges', `/er/visits/${v.id}`], queryFn: () => api<CareCharges>(`/er/visits/${v.id}/charges`), enabled: how !== 'death' })
  const go = useMutation({ mutationFn: () => post(`/er/visits/${v.id}/act`, { action: how, notes: notes.trim() || undefined, ...(how === 'death' ? {} : decisionBody(decision)) }), onSuccess: () => { refreshEr(qc); toast(how === 'discharge' ? `${v.patientLabel} has gone home` : how === 'refer' ? `${v.patientLabel} has been referred` : 'The death is recorded'); onClose() } })
  const ready = (how === 'discharge' || notes.trim().length >= 3) && (!decision.none || decision.reason.trim().length >= 3)
  return (
    <Modal title={`${t.title}: ${v.patientLabel}`} onClose={onClose} size={how === 'death' ? 'md' : 'lg'}>
      <div className="space-y-4">
        <Field label={t.note} required={how !== 'discharge'}><textarea className={inputCls} rows={2} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t.first} maxLength={1000} /></Field>
        {how !== 'death' && (already.data ? <ChargeDecision value={decision} onChange={setDecision} already={already.data} first={['EMERGENCY', 'PROCEDURE']} hint="Registration and the doctor's fee are added by themselves, once they have a price." /> : <Load q={already} what="The charges" />)}
        {how !== 'death' && <p className="text-xs text-muted">One bill is made for the visit. It can be paid at the desk afterwards.</p>}
        <Problem error={go.error} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Go back</Button><Button disabled={!ready || go.isPending} variant={how === 'death' ? 'danger' : 'primary'} onClick={() => go.mutate()}>{go.isPending ? 'Saving…' : t.yes}</Button></div>
      </div>
    </Modal>
  )
}

/** Bed, stay and the end of the emergency visit in one step: either all of it happens or none. */
export function AdmitFromEr({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { can } = useAuth(), qc = useQueryClient(), nav = useNavigate(), beds = useOverview()
  const [patient, setPatient] = useState<PatientRow | null>(null), [registering, setRegistering] = useState(false), [f, setF] = useState(() => newStay({ doctorId: v.doctorId ?? '', provisionalDiagnosis: v.complaint === 'Not known yet' ? '' : v.complaint }))
  const known = useQuery({ queryKey: ['patient', v.patientId, 'row'], queryFn: () => api<PatientRow>(`/patients/${v.patientId}`), enabled: !!v.patientId })
  const who = patient ?? known.data ?? null
  const go = useMutation({ mutationFn: () => post<{ id: string }>(`/er/visits/${v.id}/admit`, { ...(v.patientId ? {} : { patientId: patient?.id }), ...stayBody(f) }), onSuccess: (a) => { refreshEr(qc); toast(`${who?.fullName ?? v.patientLabel} is admitted. The emergency charges moved to the inpatient bill`); nav(`/ipd/${a.id}`) }, onError: () => void beds.refetch() })
  if (registering) return <NewPatientModal erVisitId={v.id} onClose={() => setRegistering(false)} onCreated={(p) => { setPatient(p); refreshEr(qc) }} />
  const missing = !v.patientId && !patient ? 'Say who the patient is' : !f.bedId ? 'Choose a bed' : !f.doctorId ? 'Choose the doctor' : null
  return (
    <Modal title={`Admit ${v.patientLabel}`} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!missing && !go.isPending) go.mutate() }}>
        {!v.patientId && <div className="space-y-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-300"><p className="font-semibold">This patient has no record yet</p><p>A bed needs a name. Find them, or register them now, even as “Unknown man, 24 Dec”.</p><PatientSearch value={patient} onChange={setPatient} allowCreate={false} />{!patient && can('patients:write') && <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setRegistering(true)}>Register this patient</button>}</div>}
        <StayFields f={f} set={(p) => setF((x) => ({ ...x, ...p }))} person={who} wards={beds.data?.wards} />
        <Problem error={go.error ?? beds.error} />
        <div className="flex items-center justify-end gap-3">{missing && <span className="text-xs text-muted">{missing}</span>}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!!missing || go.isPending}>{go.isPending ? 'Admitting…' : 'Admit'}</Button></div>
      </form>
    </Modal>
  )
}
