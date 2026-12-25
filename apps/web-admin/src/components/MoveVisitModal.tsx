import { useMutation, useQueryClient } from '@tanstack/react-query'
import { addDaysTo, BOOKING_MAX_DAYS, istDate } from '@hms/contracts'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { istYmd } from '../lib/calendar'
import { drName, useDoctors } from '../lib/doctors'
import { fmtDate, fmtTime } from '../lib/format'
import { VISIT_KEYS } from '../lib/today'
import type { AppointmentRow, Status } from '../lib/types'
import Select from './Select'
import SlotPicker from './SlotPicker'
import { Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

const ANY = 'any'
const local = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }

export interface Movable { id: string; scheduledAt: string; status: Status; tokenNo: number | null; doctorId?: string | null; doctor: { id: string; fullName: string | null } | null; patient: { fullName: string } }
/** Another time, another doctor, or both. What it is now stays in view, and nothing changes until the button that says the new time is pressed. */
export default function MoveVisitModal({ visit: v, to, onClose }: { visit: Movable; /** Where it was dropped on the calendar. */ to?: { doctorId: string | null; at: string }; onClose: () => void }) {
  const qc = useQueryClient(), { can } = useAuth(), { doctors } = useDoctors()
  const waiting = v.status !== 'SCHEDULED', now = v.doctorId ?? v.doctor?.id ?? null
  const [doctorId, setDoctorId] = useState<string>((to ? to.doctorId : now) ?? (waiting ? '' : ANY))
  const [at, setAt] = useState<string | null>(to?.at ?? v.scheduledAt), [date, setDate] = useState(istYmd(to?.at ?? v.scheduledAt)), [outside, setOutside] = useState(false)
  const doc = doctors.find((d) => d.id === doctorId), scheduled = !waiting && !!doc?.branchIds.length && !outside
  const picked = doctorId === ANY ? null : doctorId || null, sameTime = at === v.scheduledAt, changed = !!at && (!sameTime || picked !== now)
  const save = useMutation({
    mutationFn: () => api<AppointmentRow>(`/appointments/${v.id}/move`, { method: 'POST', body: JSON.stringify({ ...(sameTime ? {} : { scheduledAt: at }), ...(picked !== now ? { doctorId: picked } : {}) }) }),
    onSuccess: (a) => { for (const k of VISIT_KEYS) void qc.invalidateQueries({ queryKey: [k] }); toast(waiting ? `${v.patient.fullName} is now waiting for ${drName(a.doctor?.fullName)}` : `Moved to ${fmtDate(a.scheduledAt)}, ${fmtTime(a.scheduledAt)}. Token ${a.tokenNo}.`); onClose() },
  })
  return (
    <Modal title={waiting ? 'Give to a doctor' : 'Change the appointment'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (changed) save.mutate() }}>
        <p className="rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line"><b>{v.patient.fullName}</b>, now {fmtDate(v.scheduledAt)}, {fmtTime(v.scheduledAt)}, {now ? drName(v.doctor?.fullName) : 'any available doctor'}, token {v.tokenNo}</p>
        <Field label="Doctor" group><Select ariaLabel="Doctor" value={doctorId} placeholder="Choose a doctor" onChange={(d) => { setDoctorId(d); if (d !== now) setAt(waiting ? v.scheduledAt : null); else setAt(v.scheduledAt) }} options={[...doctors.map((d) => ({ value: d.id, label: drName(d.name), hint: d.specialty ?? undefined })), ...(waiting ? [] : [{ value: ANY, label: 'Any available doctor' }])]} /></Field>
        {!waiting && (scheduled ? <SlotPicker doctorId={doctorId} doctorName={drName(doc!.name)} date={date} onDate={setDate} value={sameTime ? null : at} onChange={setAt} />
          : <Field label="Date and time"><input type="datetime-local" className={inputCls} value={at ? local(at) : ''} min={`${istDate()}T00:00`} max={`${addDaysTo(istDate(), BOOKING_MAX_DAYS)}T23:59`} onChange={(e) => setAt(e.target.value ? new Date(e.target.value).toISOString() : null)} /></Field>)}
        {!waiting && !!doc?.branchIds.length && can('appointments:override_slot') && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={outside} onChange={(e) => { setOutside(e.target.checked); setAt(at ?? v.scheduledAt) }} /> Outside this doctor’s hours</label>}
        {!waiting && <p className="text-xs text-muted">The token stays the same on the same day. If your hospital sends booking confirmations, the patient is told the new time.</p>}
        <Problem error={save.error} />
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Leave as it is</Button><Button type="submit" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : waiting ? 'Give to this doctor' : changed && at && !sameTime ? `Move to ${fmtDate(at)}, ${fmtTime(at)}` : 'Save the change'}</Button></div>
      </form>
    </Modal>
  )
}
