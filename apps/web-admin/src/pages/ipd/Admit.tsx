import { whyNoScore } from '@hms/clinical-safety/news2'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import type { PatientRow } from '../../lib/types'
import type { Ward } from './wards'
import { dr, post, refreshStay } from './care'

export interface StayForm { bedId: string; doctorId: string; provisionalDiagnosis: string; expectedDischargeOn: string; pregnant: boolean | null }
export const newStay = (p: Partial<StayForm> = {}): StayForm => ({ bedId: '', doctorId: '', provisionalDiagnosis: '', expectedDischargeOn: '', pregnant: null, ...p })
export const stayBody = (f: StayForm) => ({ bedId: f.bedId, doctorId: f.doctorId, provisionalDiagnosis: f.provisionalDiagnosis.trim() || undefined, expectedDischargeOn: f.expectedDischargeOn || undefined, ...(f.pregnant === null ? {} : { pregnant: f.pregnant }) })
type Person = Pick<PatientRow, 'gender' | 'dateOfBirth'> | null

/** Bed, doctor and plan of a new stay. Used from the bed board and from emergency, so both ask the same things. */
export function StayFields({ f, set, person, wards }: { f: StayForm; set: (p: Partial<StayForm>) => void; person: Person; wards: Ward[] | undefined }) {
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null }[]>('/doctors') })
  const free = (wards ?? []).filter((w) => w.active).flatMap((w) => w.beds.filter((b) => b.active && b.status === 'AVAILABLE').map((b) => ({ value: b.id, label: `${w.name}, bed ${b.code}`, hint: `${rupees(w.dailyRatePaise)} a day` })))
  const ask = !!person && whyNoScore({ dateOfBirth: person.dateOfBirth ? new Date(person.dateOfBirth) : null, gender: person.gender, pregnant: null }) === 'ASK_PREGNANCY'
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Bed" group error={wards && !free.length ? 'No bed is free. Free one on the bed board first.' : null}><Select value={f.bedId} onChange={(bedId) => set({ bedId })} ariaLabel="Bed" placeholder="Choose a free bed" options={free} /></Field>
        <Field label="Doctor in charge" group><Select value={f.doctorId} onChange={(doctorId) => set({ doctorId })} ariaLabel="Doctor in charge" placeholder="Choose a doctor" options={(doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ? dr(d.name) : 'Doctor' }))} /></Field>
        <Field label="Provisional diagnosis"><input className={inputCls} maxLength={300} value={f.provisionalDiagnosis} onChange={(e) => set({ provisionalDiagnosis: e.target.value })} /></Field>
        <Field label="Expected to leave"><input type="date" className={inputCls} min={new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)} value={f.expectedDischargeOn} onChange={(e) => set({ expectedDischargeOn: e.target.value })} /></Field>
      </div>
      {ask && <Field label="Is the patient pregnant?" group hint="If you do not know, leave it. The nurse is asked with the first observations."><div className="flex gap-2">{([[false, 'No'], [true, 'Yes']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={f.pregnant === v} className={clsx('min-h-11 rounded-xl px-5 text-sm font-medium ring-1', f.pregnant === v ? 'bg-brand-700 text-white ring-brand-700' : 'ring-line hover:bg-surface')} onClick={() => set({ pregnant: f.pregnant === v ? null : v })}>{l}</button>)}</div></Field>}
      <Problem error={doctors.error} />
    </>
  )
}

export function AdmitModal({ bedId, wards, onClose }: { bedId?: string; wards: Ward[]; onClose: () => void }) {
  const qc = useQueryClient(), nav = useNavigate()
  const [patient, setPatient] = useState<PatientRow | null>(null), [f, setF] = useState(() => newStay({ bedId })), [reason, setReason] = useState('')
  const admit = useMutation({ mutationFn: () => post<{ id: string }>('/ipd/admissions', { patientId: patient!.id, reason: reason.trim(), ...stayBody(f) }), onSuccess: (a) => { refreshStay(qc); toast(`${patient!.fullName} is admitted`); nav(`/ipd/${a.id}`) }, onError: () => refreshStay(qc) })
  const ready = !!patient && !!f.bedId && !!f.doctorId && reason.trim().length >= 3
  return (
    <Modal title="Admit a patient" onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready && !admit.isPending) admit.mutate() }}>
        <Field label="Patient" group><PatientSearch value={patient} onChange={(p) => { setPatient(p); setF({ ...f, pregnant: null }) }} autoFocus /></Field>
        <Field label="Reason for admission"><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Fever and dehydration" /></Field>
        <StayFields f={f} set={(p) => setF((x) => ({ ...x, ...p }))} person={patient} wards={wards} />
        <Problem error={admit.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || admit.isPending}>{admit.isPending ? 'Admitting…' : 'Admit'}</Button></div>
      </form>
    </Modal>
  )
}
