import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, IndianRupee, Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../auth'
import { Kpi } from '../components/charts'
import PatientSearch from '../components/PatientSearch'
import SurgerySupplies from '../components/SurgerySupplies'
import Select from '../components/Select'
import { Button, Field, inputCls, Modal } from '../components/ui'
import { CareChargesModal, ChargeDecision, decisionBody, undecided, type CareCharges, type Decision } from '../components/Charges'
import { LoadError, Loading, Notice } from '../components/States'
import { useAsk } from '../components/Ask'
import { api, type ApiError } from '../lib/api'
import type { PatientRow } from '../lib/types'

interface Theatre { id: string; name: string }
interface Surgery { id: string; theatreId: string; procedure: string; status: string; scheduledStart: string; scheduledEnd: string; startedAt: string | null; endedAt: string | null; anaesthesia: string | null; outcome: string | null; notes: string | null; patient: { id: string; fullName: string; patientNo: string }; surgeon: string | null; anaesthetist: string | null }
interface Down { id: string; assetNo: string; name: string; theatreId: string; statusNote: string | null }
interface Day { theatres: Theatre[]; surgeries: Surgery[]; /** Machines a theatre cannot do without that are out of order, when the hospital keeps its equipment here. */ equipmentDown?: Down[] }
interface Util { completed: number; cancelled: number; postponed: number; avgDurationHours: number | null; avgStartDelayMinutes: number | null; onTimeStartPct: number | null; byTheatre: { id: string; name: string; surgeries: number; hoursUsed: number; utilisationPct: number }[] }
const TONE: Record<string, string> = { SCHEDULED: 'border-sky-300 bg-sky-50', IN_PROGRESS: 'border-amber-400 bg-amber-50', COMPLETED: 'border-emerald-300 bg-emerald-50', CANCELLED: 'border-slate-300 bg-slate-100 text-slate-500 line-through', POSTPONED: 'border-slate-300 bg-slate-100' }
const hm = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const ymd = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
const addD = (s: string, n: number) => ymd(new Date(new Date(`${s}T00:00:00`).getTime() + n * 86_400_000))

function Book({ date, theatres, onClose }: { date: string; theatres: Theatre[]; onClose: () => void }) {
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ theatreId: theatres[0]?.id ?? '', procedure: '', surgeonId: '', anaesthetistId: '', start: '09:00', end: '11:00', notes: '' })
  const { data: doctors = [] } = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ id: string; name: string | null }[]>('/doctors') })
  const book = useMutation({
    mutationFn: () => api('/ot/surgeries', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, theatreId: f.theatreId, procedure: f.procedure, surgeonId: f.surgeonId, anaesthetistId: f.anaesthetistId || undefined, start: new Date(`${date}T${f.start}:00`).toISOString(), end: new Date(`${date}T${f.end}:00`).toISOString(), notes: f.notes || undefined }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ot'] }); onClose() },
  })
  const opts = doctors.map((d) => ({ value: d.id, label: d.name ?? 'Doctor' }))
  return (
    <Modal title="Book a surgery" onClose={onClose}>
      <div className="space-y-4">
        <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus /></Field>
        <Field label="Procedure"><input className={inputCls} value={f.procedure} onChange={(e) => setF({ ...f, procedure: e.target.value })} placeholder="Laparoscopic cholecystectomy" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Theatre"><Select value={f.theatreId} onChange={(theatreId) => setF({ ...f, theatreId })} options={theatres.map((t) => ({ value: t.id, label: t.name }))} /></Field>
          <div className="grid grid-cols-2 gap-2"><Field label="From"><input type="time" className={inputCls} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field><Field label="To"><input type="time" className={inputCls} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field></div>
          <Field label="Surgeon"><Select value={f.surgeonId} onChange={(surgeonId) => setF({ ...f, surgeonId })} placeholder="Choose" options={opts} /></Field>
          <Field label="Anaesthetist"><Select value={f.anaesthetistId} onChange={(anaesthetistId) => setF({ ...f, anaesthetistId })} placeholder="Optional" options={[{ value: '', label: 'None yet' }, ...opts]} /></Field>
        </div>
        {book.error && <p className="text-sm text-red-600">{(book.error as Error).message}</p>}
        <Button className="w-full" disabled={!patient || !f.theatreId || !f.surgeonId || f.procedure.trim().length < 3 || book.isPending} onClick={() => book.mutate()}>Book</Button>
      </div>
    </Modal>
  )
}

function SurgeryModal({ s, onClose }: { s: Surgery; onClose: () => void }) {
  const qc = useQueryClient()
  const { can, hasFeature, isReadOnly } = useAuth()
  const ask = useAsk()
  const [text, setText] = useState('')
  const [anaesthesia, setAnaesthesia] = useState(s.anaesthesia ?? '')
  const [decision, setDecision] = useState<Decision>(undecided)
  const [charging, setCharging] = useState(false)
  const supplies = (hasFeature('cssd') || isReadOnly('cssd')) && can('cssd:use', 'cssd:read', 'ot:read')
  const base = `/ot/surgeries/${s.id}`, running = s.status === 'IN_PROGRESS'
  const already = useQuery({ queryKey: ['care-charges', base], queryFn: () => api<CareCharges>(`${base}/charges`), enabled: running && can('ot:write') })
  const act = useMutation({ mutationFn: ({ action, equipmentReason }: { action: string; equipmentReason?: string }) => api(`/ot/surgeries/${s.id}/act`, { method: 'POST', body: JSON.stringify({ action, equipmentReason, anaesthesia: anaesthesia || undefined, ...(action === 'complete' ? { outcome: text, ...decisionBody(decision) } : { notes: text || undefined }) }) }), onSuccess: () => { for (const k of ['ot', 'ipd', 'invoices', 'unbilled', 'care-charges']) qc.invalidateQueries({ queryKey: [k] }); onClose() } })
  const open = ['SCHEDULED', 'POSTPONED'].includes(s.status)
  // Something the theatre cannot do without is out of order: an emergency can go ahead, with the reason on record.
  const start = () => act.mutateAsync({ action: 'start' }).catch((e: ApiError) => { if (e.code === 'EQUIPMENT_DOWN') { act.reset(); void ask({ title: 'Equipment is out of order', body: e.message, yes: 'Start all the same', danger: true, input: { label: 'Why can it go ahead?', max: 300 }, run: (equipmentReason) => act.mutateAsync({ action: 'start', equipmentReason }) }) } })
  return (
    <Modal title={s.procedure} onClose={onClose} size={supplies || (running && can('ot:write')) ? 'lg' : 'md'}>
      <div className="space-y-4 text-sm">
        <p><span className="font-semibold">{s.patient.fullName}</span> · {s.patient.patientNo}<br /><span className="text-muted">{hm(s.scheduledStart)} to {hm(s.scheduledEnd)} · Surgeon {s.surgeon}{s.anaesthetist ? ` · Anaesthetist ${s.anaesthetist}` : ''}</span></p>
        {s.outcome && <p className="rounded-xl bg-surface p-3">{s.outcome}</p>}
        {s.notes && <p className="whitespace-pre-wrap text-xs text-muted">{s.notes}</p>}
        {can('ot:write') && (open || s.status === 'IN_PROGRESS') && (
          <div className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
            <Field label="Anaesthesia"><input className={inputCls} value={anaesthesia} onChange={(e) => setAnaesthesia(e.target.value)} placeholder="General, spinal, local" /></Field>
            <Field label={s.status === 'IN_PROGRESS' ? 'Outcome (needed to complete)' : 'Reason (needed to cancel or postpone)'}><textarea className={inputCls} rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            {running && !already.isLoading && <ChargeDecision value={decision} onChange={setDecision} already={already.data} first={['THEATRE', 'CONSUMABLE']} optional="If you leave this empty, the billing desk is reminded that the operation has no charges." />}
            {act.error && <p className="text-red-600">{(act.error as Error).message}</p>}
            <div className="flex flex-wrap gap-2">
              {s.status === 'SCHEDULED' && <Button onClick={() => void start()}>Start surgery</Button>}
              {s.status === 'IN_PROGRESS' && <Button disabled={!text.trim() || act.isPending || (decision.none && decision.reason.trim().length < 3)} onClick={() => act.mutate({ action: 'complete' })}>Complete</Button>}
              {open && <><Button variant="ghost" disabled={!text.trim()} onClick={() => act.mutate({ action: 'postpone' })}>Postpone</Button><Button variant="ghost" disabled={!text.trim()} onClick={() => act.mutate({ action: 'cancel' })}>Cancel</Button></>}
            </div>
          </div>)}
        {supplies && <SurgerySupplies surgeryId={s.id} status={s.status} />}
        {(running || s.status === 'COMPLETED') && can('ot:write', 'billing:write') && <Button variant="ghost" onClick={() => setCharging(true)}><IndianRupee size={14} /> {s.status === 'COMPLETED' ? 'Charges' : 'Note charges now'}</Button>}
        {charging && <CareChargesModal base={base} title={s.procedure} first={['THEATRE', 'CONSUMABLE']} onClose={() => setCharging(false)} />}
      </div>
    </Modal>
  )
}

export default function Theatre() {
  const { can, canStart } = useAuth()
  const qc = useQueryClient()
  const [date, setDate] = useState(ymd(new Date()))
  const [booking, setBooking] = useState(false)
  const [open, setOpen] = useState<Surgery | null>(null)
  const [name, setName] = useState('')
  const { data: d, error, refetch } = useQuery({ queryKey: ['ot', 'day', date], queryFn: () => api<Day>(`/ot/schedule?date=${date}`), refetchInterval: 30_000 })
  const { data: u } = useQuery({ queryKey: ['ot', 'util'], queryFn: () => api<Util>('/ot/utilisation') })
  const add = useMutation({ mutationFn: () => api('/ot/theatres', { method: 'POST', body: JSON.stringify({ name }) }), onSuccess: () => { setName(''); qc.invalidateQueries({ queryKey: ['ot'] }) } })
  if (!d) return error ? <LoadError error={error} retry={() => void refetch()} what="The theatre list" /> : <Loading />
  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto"><h1 className="text-2xl font-bold tracking-tight">Operation theatres</h1><p className="text-sm text-muted">A booking that clashes on theatre, surgeon or anaesthetist is refused.</p></div>
        <div className="flex items-center gap-1"><button aria-label="Previous day" className="rounded-full p-2 hover:bg-surface" onClick={() => setDate(addD(date, -1))}><ChevronLeft size={18} /></button><input type="date" className={`${inputCls} !w-40`} value={date} onChange={(e) => setDate(e.target.value)} /><button aria-label="Next day" className="rounded-full p-2 hover:bg-surface" onClick={() => setDate(addD(date, 1))}><ChevronRight size={18} /></button></div>
        {can('ot:write') && <Button onClick={() => setBooking(true)} disabled={d.theatres.length === 0}><Plus size={16} /> Book surgery</Button>}
      </div>
      {u && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Surgeries, 30 days" value={u.completed} sub={`${u.cancelled} cancelled · ${u.postponed} postponed`} /><Kpi label="Average duration" value={u.avgDurationHours !== null ? `${u.avgDurationHours} h` : '-'} /><Kpi label="Started on time" value={u.onTimeStartPct !== null ? `${u.onTimeStartPct}%` : '-'} sub={u.avgStartDelayMinutes !== null ? `${u.avgStartDelayMinutes} min late on average` : undefined} tone={u.onTimeStartPct !== null && u.onTimeStartPct < 60 ? 'warn' : 'plain'} /><Kpi label="Busiest theatre" value={u.byTheatre.length ? `${Math.max(...u.byTheatre.map((t) => t.utilisationPct))}%` : '-'} sub="of a 10-hour day" /></div>}
      {d.theatres.length === 0 ? (
        <div className="max-w-md space-y-3 rounded-2xl bg-surface p-6 ring-1 ring-line"><p className="font-semibold">No theatres yet</p>{can('ot:manage') && canStart('ot') ? <div className="flex gap-2"><input className={inputCls} placeholder="OT 1" value={name} onChange={(e) => setName(e.target.value)} /><Button disabled={name.trim().length < 2} onClick={() => add.mutate()}>Add</Button></div> : <p className="text-sm text-muted">Ask an administrator to add the theatres.</p>}</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {d.theatres.map((t) => (
            <section key={t.id} className="rounded-2xl p-4 ring-1 ring-line">
              <h2 className="mb-3 font-semibold">{t.name}</h2>
              {!!d.equipmentDown?.some((x) => x.theatreId === t.id) && <div className="mb-3"><Notice title="Out of order here" items={d.equipmentDown.filter((x) => x.theatreId === t.id).map((x) => `${x.name} (${x.assetNo})${x.statusNote ? `: ${x.statusNote}` : ''}`)} /></div>}
              <ul className="space-y-2">{d.surgeries.filter((s) => s.theatreId === t.id).map((s) => (
                <li key={s.id}><button onClick={() => setOpen(s)} className={clsx('w-full rounded-xl border p-3 text-left text-sm', TONE[s.status])}><span className="flex justify-between font-semibold"><span>{hm(s.scheduledStart)}-{hm(s.scheduledEnd)}</span><span className="text-xs">{s.status.replace('_', ' ').toLowerCase()}</span></span><span className="block truncate">{s.procedure}</span><span className="block text-xs text-muted">{s.patient.fullName} · {s.surgeon}</span></button></li>))}
                {d.surgeries.filter((s) => s.theatreId === t.id).length === 0 && <li className="py-4 text-center text-sm text-muted">Free all day</li>}</ul>
            </section>))}
          {can('ot:manage') && canStart('ot') && <section className="flex items-center gap-2 rounded-2xl p-4 ring-1 ring-dashed ring-line"><input className={inputCls} placeholder="Add a theatre" value={name} onChange={(e) => setName(e.target.value)} /><Button variant="ghost" disabled={name.trim().length < 2} onClick={() => add.mutate()}>Add</Button></section>}
        </div>)}
      {booking && <Book date={date} theatres={d.theatres} onClose={() => setBooking(false)} />}
      {open && <SurgeryModal s={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
