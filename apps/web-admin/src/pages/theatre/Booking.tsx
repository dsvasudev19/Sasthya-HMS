import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Notice, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import type { PatientRow } from '../../lib/types'
import { dr, localInput, post } from '../ipd/care'
import { refreshOt, type Day, type Room, type Surgery } from './ot'

/** Books an operation, or changes one that has not started. The day's list for the theatre is beside the form, so a clash is seen before it is refused. */
export default function Booking({ date, rooms, change, onClose }: { date: string; rooms: Room[]; change?: Surgery; onClose: () => void }) {
  const qc = useQueryClient(), from = change ? localInput(new Date(change.scheduledStart)) : null, to = change ? localInput(new Date(change.scheduledEnd)) : null
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ theatreId: change?.theatreId ?? rooms[0]?.id ?? '', procedure: change?.procedure ?? '', surgeonId: change?.surgeonId ?? '', anaesthetistId: change?.anaesthetistId ?? '', date: from?.slice(0, 10) ?? date, start: from?.slice(11) ?? '09:00', end: to?.slice(11) ?? '10:00', notes: '' })
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null }[]>('/doctors') }), day = useQuery({ queryKey: ['ot', 'day', f.date], queryFn: () => api<Day>(`/ot/schedule?date=${f.date}`), enabled: !!f.date })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p })), start = new Date(`${f.date}T${f.start}:00`), end = new Date(`${f.date}T${f.end}:00`)
  if (end <= start) end.setDate(end.getDate() + 1)
  const list = (day.data?.surgeries ?? []).filter((s) => s.id !== change?.id && (s.status === 'SCHEDULED' || s.status === 'IN_PROGRESS')), hits = list.filter((s) => new Date(s.scheduledStart) < end && new Date(s.scheduledEnd) > start)
  const busy = (id: string) => !!id && hits.some((s) => s.surgeonId === id || s.anaesthetistId === id)
  const clash = hits.filter((s) => s.theatreId === f.theatreId).map((s) => `${rooms.find((r) => r.id === f.theatreId)?.name} has ${s.procedure} from ${fmtTime(s.scheduledStart)} to ${fmtTime(s.scheduledEnd)}`)
  if (busy(f.surgeonId)) clash.push('The surgeon has another operation at that time')
  if (busy(f.anaesthetistId)) clash.push('The anaesthetist has another operation at that time')
  const hours = (end.getTime() - start.getTime()) / 3_600_000, opts = (doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ? dr(d.name) : 'Doctor' }))
  const ready = (!!patient || !!change) && !!f.theatreId && !!f.surgeonId && f.procedure.trim().length >= 3 && !!f.date && hours <= 16 && !clash.length
  const save = useMutation({
    mutationFn: () => { const body = { theatreId: f.theatreId, procedure: f.procedure.trim(), surgeonId: f.surgeonId, anaesthetistId: f.anaesthetistId || undefined, start: start.toISOString(), end: end.toISOString() }; return change ? api(`/ot/surgeries/${change.id}`, { method: 'PATCH', body: JSON.stringify(body) }) : post('/ot/surgeries', { ...body, patientId: patient!.id, notes: f.notes.trim() || undefined }) },
    onSuccess: () => { refreshOt(qc); toast(`${change ? 'Changed' : 'Booked'}: ${f.procedure.trim()}, ${fmtDate(start.toISOString())} at ${fmtTime(start.toISOString())}`); onClose() }, onError: () => refreshOt(qc),
  })
  const mine = list.filter((s) => s.theatreId === f.theatreId)
  return (
    <Modal title={change ? `Change the booking of ${change.patient.fullName}` : 'Book an operation'} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        {!change && <Field label="Patient" group><PatientSearch value={patient} onChange={setPatient} autoFocus /></Field>}
        <Field label="Operation"><input className={inputCls} maxLength={200} value={f.procedure} onChange={(e) => set({ procedure: e.target.value })} placeholder="Laparoscopic cholecystectomy" /></Field>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Field label="Theatre" group><Select value={f.theatreId} onChange={(theatreId) => set({ theatreId })} ariaLabel="Theatre" options={rooms.map((t) => ({ value: t.id, label: t.name }))} /></Field><Field label="Day"><input type="date" className={inputCls} value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field><Field label="From"><input type="time" className={inputCls} value={f.start} onChange={(e) => set({ start: e.target.value })} /></Field><Field label="To" error={hours > 16 ? 'More than 16 hours' : null} hint={f.end <= f.start ? 'The next day' : undefined}><input type="time" className={inputCls} value={f.end} onChange={(e) => set({ end: e.target.value })} /></Field></div>
        {clash.length > 0 ? <Notice title="This time is taken" items={clash} /> : <p className="text-sm text-muted">{!day.data ? 'Looking at the list for that day…' : mine.length ? `Already in this theatre that day: ${mine.map((s) => `${fmtTime(s.scheduledStart)} to ${fmtTime(s.scheduledEnd)}`).join(', ')}.` : 'This theatre is free all that day.'}</p>}
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Surgeon" group><Select value={f.surgeonId} onChange={(surgeonId) => set({ surgeonId })} placeholder="Choose the surgeon" ariaLabel="Surgeon" options={opts.filter((o) => o.value !== f.anaesthetistId)} /></Field><Field label="Anaesthetist" group><Select value={f.anaesthetistId} onChange={(anaesthetistId) => set({ anaesthetistId })} placeholder="Not chosen yet" ariaLabel="Anaesthetist" options={opts.filter((o) => o.value !== f.surgeonId)} /></Field></div>
        {!change && <Field label="Notes for the team"><textarea className={inputCls} rows={2} maxLength={1000} value={f.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Left side. Two units of blood arranged." /></Field>}
        <Problem error={save.error ?? doctors.error ?? (day.error instanceof ApiError ? day.error : null)} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : change ? 'Save the change' : 'Book'}</Button></div>
      </form>
    </Modal>
  )
}
