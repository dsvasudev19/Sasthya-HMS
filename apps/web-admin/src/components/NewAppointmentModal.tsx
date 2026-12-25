import { useMutation, useQueryClient } from '@tanstack/react-query'
import { addDaysTo, BOOKING_LATE_MINUTES, BOOKING_MAX_DAYS, istDate } from '@hms/contracts'
import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { drName, useDoctors } from '../lib/doctors'
import { fmtDate, fmtTime } from '../lib/format'
import { VISIT_KEYS } from '../lib/today'
import type { AppointmentRow, PatientRow } from '../lib/types'
import Choice from './Choice'
import PatientSearch from './PatientSearch'
import Select from './Select'
import SlotPicker from './SlotPicker'
import { Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

const ANY = 'any'
const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const dateOf = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

/**
 * Books an appointment. A doctor who keeps a schedule is booked into one of their free times; anyone else, or staff allowed to book outside the schedule, can type
 * any time. Someone who is at the desk now is checked in from the front desk instead, which needs no time.
 */
export default function NewAppointmentModal({ onClose, initialPatient = null, initialChannel = 'IN_PERSON', initialDoctorId = '', initialWhen }: { onClose: () => void; initialPatient?: PatientRow | null; initialChannel?: 'IN_PERSON' | 'TELE'; initialDoctorId?: string; initialWhen?: Date }) {
  const qc = useQueryClient()
  const { can, hasFeature, me } = useAuth()
  const { doctors, ...list } = useDoctors()
  const [patient, setPatient] = useState<PatientRow | null>(initialPatient)
  const [doctorId, setDoctorId] = useState(initialDoctorId || (initialWhen ? ANY : ''))
  const [date, setDate] = useState(initialWhen ? dateOf(initialWhen) : istDate())
  const [slot, setSlot] = useState<string | null>(initialWhen ? initialWhen.toISOString() : null)
  const [free, setFree] = useState(initialWhen ? `${dateOf(initialWhen)}T${initialWhen.toTimeString().slice(0, 5)}` : localNow())
  const [outside, setOutside] = useState(false)
  const [channel, setChannel] = useState<'IN_PERSON' | 'TELE'>(initialChannel)
  const [reason, setReason] = useState(''), [late, setLate] = useState(''), [tried, setTried] = useState(false)
  // With one doctor there is nothing to choose.
  useEffect(() => { if (!doctorId && doctors.length === 1) setDoctorId(doctors[0]!.id) }, [doctors, doctorId])

  const doc = doctors.find((d) => d.id === doctorId)
  const scheduled = !!doc && doc.branchIds.length > 0 && !outside
  const when = scheduled ? slot : free ? new Date(free).toISOString() : null
  const lastDay = addDaysTo(istDate(), BOOKING_MAX_DAYS)
  const past = !scheduled && !!when && new Date(when).getTime() < Date.now() - BOOKING_LATE_MINUTES * 60_000
  const mayBackdate = can('appointments:backdate')
  const missing = { patient: patient ? null : 'Choose the patient, or register a new one.', doctor: doctorId ? null : 'Choose a doctor, or any available doctor.', when: when ? null : 'Choose a time.', past: past && (!mayBackdate || late.trim().length < 3) ? (mayBackdate ? 'Say why the visit is entered late.' : 'That time has already passed. Choose a time from now on.') : null }
  const create = useMutation({
    mutationFn: () => api<AppointmentRow>('/appointments', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, doctorId: doctorId === ANY ? undefined : doctorId, scheduledAt: when, channel, reason: reason.trim() || undefined, ...(past ? { backdateReason: late.trim() } : {}) }) }),
    onSuccess: (a) => { for (const k of [...VISIT_KEYS, 'setup']) void qc.invalidateQueries({ queryKey: [k] }); toast(`Booked for ${fmtDate(a.scheduledAt)}, ${fmtTime(a.scheduledAt)}. Token ${a.tokenNo}.`); onClose() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); setTried(true); if (!Object.values(missing).some(Boolean)) create.mutate() }
  const say = (m: string | null) => (tried ? m : null)
  return (
    <Modal title="Book an appointment" onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Patient" group required error={say(missing.patient)}><PatientSearch value={patient} onChange={setPatient} autoFocus={!initialPatient} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Doctor" group required error={say(missing.doctor)}>
            <Select ariaLabel="Doctor" value={doctorId} onChange={(v) => { setDoctorId(v); setSlot(null) }} placeholder={list.isLoading ? 'Loading…' : 'Choose a doctor'} options={[...doctors.map((d) => ({ value: d.id, label: drName(d.name), hint: d.specialty ?? (d.branchIds.length ? undefined : 'No fixed hours') })), { value: ANY, label: 'Any available doctor', hint: 'Whoever is free first' }]} />
          </Field>
          {(hasFeature('tele') && me?.services?.video !== false) || channel === 'TELE' ? <Field label="Kind of visit" group><Choice label="Kind of visit" value={channel} onChange={(v) => v && setChannel(v)} options={[{ value: 'IN_PERSON', label: 'In person' }, { value: 'TELE', label: 'Video' }]} /></Field> : null}
        </div>
        <Problem error={list.error} retry={() => void list.refetch()} />
        {scheduled ? <><SlotPicker doctorId={doctorId} doctorName={drName(doc.name)} date={date} onDate={setDate} value={slot} onChange={setSlot} />{say(missing.when) && <p role="alert" className="text-xs text-red-600">{missing.when}</p>}</>
          : <Field label="Date and time" required error={say(missing.when) ?? (past && !mayBackdate ? missing.past : null)}><input type="datetime-local" className={inputCls} value={free} min={mayBackdate ? undefined : `${istDate()}T00:00`} max={`${lastDay}T23:59`} onChange={(e) => setFree(e.target.value)} /></Field>}
        {past && mayBackdate && <Field label="That time has passed. Why is this visit entered late?" required error={say(missing.past)}><input className={inputCls} value={late} onChange={(e) => setLate(e.target.value)} maxLength={200} placeholder="Power cut, patient was seen from the paper register" /></Field>}
        {!!doc?.branchIds.length && can('appointments:override_slot') && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={outside} onChange={(e) => setOutside(e.target.checked)} /> Book outside this doctor’s hours</label>}
        <Field label="Reason for the visit (optional)"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Fever, follow-up, dressing" /></Field>
        <Problem error={create.error} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={create.isPending}>{create.isPending ? 'Booking…' : when && doctorId ? `Book for ${date === istDate() || !scheduled ? '' : `${fmtDate(when)}, `}${fmtTime(when)}` : 'Book'}</Button></div>
      </form>
    </Modal>
  )
}
