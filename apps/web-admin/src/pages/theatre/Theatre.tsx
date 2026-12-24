import { CHECKLIST } from '@hms/clinical-safety/surgery'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import { Load, LoadError, Notice, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, PageHeader, RowMenu, toast, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import { dr, post } from '../ipd/care'
import Booking from './Booking'
import { dayAfter, PHASES, refreshOt, today, where, type Day } from './ot'
import SurgeryPage from './SurgeryPage'

interface Use { completed: number; cancelled: number; postponed: number; avgDurationHours: number | null; avgStartDelayMinutes: number | null; onTimeStartPct: number | null; byTheatre: { id: string; name: string; surgeries: number; hoursUsed: number; utilisationPct: number }[] }

function NewRoom({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), [name, setName] = useState(''), save = useMutation({ mutationFn: () => post('/ot/theatres', { name }), onSuccess: () => { refreshOt(qc); toast(`${name.trim()} is ready`); onClose() } })
  return <Modal title="Add a theatre" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim().length >= 2 && !save.isPending) save.mutate() }}><Field label="Name"><input autoFocus className={inputCls} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="OT 1" /></Field><Problem error={save.error} /><div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={name.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : 'Add'}</Button></div></form></Modal>
}
/** How the last thirty days went, for whoever runs the theatres. */
function UseModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['ot', 'use'], queryFn: () => api<Use>('/ot/utilisation') }), u = q.data
  return (
    <Modal title="The last 30 days" onClose={onClose} size="lg">{!u ? <Load q={q} what="The figures" /> : <div className="space-y-4 text-sm">
      <div className="grid gap-3 sm:grid-cols-3"><Kpi label="Operations done" value={u.completed} sub={`${u.cancelled} cancelled, ${u.postponed} postponed`} /><Kpi label="Average length" value={u.avgDurationHours !== null ? `${u.avgDurationHours} h` : '-'} /><Kpi label="Started on time" value={u.onTimeStartPct !== null ? `${u.onTimeStartPct}%` : '-'} sub={u.avgStartDelayMinutes !== null ? `${Math.abs(u.avgStartDelayMinutes)} min ${u.avgStartDelayMinutes >= 0 ? 'late' : 'early'} on average` : 'Within 15 minutes'} /></div>
      <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{u.byTheatre.map((t) => <li key={t.id} className="flex justify-between gap-3 px-4 py-3"><b>{t.name}</b><span className="text-muted">{t.surgeries} operations, {t.hoursUsed} hours, {t.utilisationPct}% of a 10-hour day</span></li>)}</ul></div>}</Modal>
  )
}

export default function Theatre() {
  const { can, canStart, branchId } = useAuth(), [params, setParams] = useSearchParams(), date = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date')! : today(), id = params.get('surgery')
  const setDate = (d: string) => d && setParams(d === today() ? {} : { date: d })
  const [open, setOpen] = useState<'book' | 'room' | 'use' | null>(null), manage = can('ot:manage') && canStart('ot')
  const q = useQuery({ queryKey: ['ot', 'day', date, branchId], queryFn: () => api<Day>(`/ot/schedule?date=${date}`), refetchInterval: 30_000, placeholderData: (d) => d }), d = q.data
  if (id) return <SurgeryPage key={id} id={id} rooms={d?.theatres ?? []} />
  if (!d) return <Load q={q} what="The theatre list" />
  const live = d.surgeries.filter((s) => s.status !== 'CANCELLED' && s.status !== 'POSTPONED'), label = date === today() ? 'today' : date === dayAfter(today(), 1) ? 'tomorrow' : 'that day'
  return (
    <div className="pb-6">
      <PageHeader title="Operation theatre" sub="The list by theatre and time, with the safety checklist for each operation.">
        {can('ot:write') && <Button onClick={() => setOpen('book')} disabled={!d.theatres.length}><Plus size={16} /> Book an operation</Button>}
        <RowMenu label="Theatres and figures" items={[{ label: 'The last 30 days', hint: 'Length, delays, use', onSelect: () => setOpen('use') }, manage && { label: 'Add a theatre', onSelect: () => setOpen('room') }]} />
      </PageHeader>
      {q.error && <div className="mb-4"><LoadError error={q.error} retry={() => void q.refetch()} what="The newest list" /></div>}
      <Toolbar>
        <Button variant="ghost" aria-label="The day before" className="!px-3" onClick={() => setDate(dayAfter(date, -1))}><ChevronLeft size={18} /></Button><input type="date" aria-label="Day" className={`${inputCls} !w-44`} value={date} onChange={(e) => setDate(e.target.value)} /><Button variant="ghost" aria-label="The day after" className="!px-3" onClick={() => setDate(dayAfter(date, 1))}><ChevronRight size={18} /></Button>
        {date !== today() && <Button variant="quiet" onClick={() => setDate(today())}>Back to today</Button>}
        <span className="ml-auto text-sm text-muted">{live.length ? `${live.length} ${live.length === 1 ? 'operation' : 'operations'} ${label}, ${live.filter((s) => s.status === 'COMPLETED').length} done` : `Nothing booked ${label}`}</span>
      </Toolbar>
      {!d.theatres.length ? <div className="rounded-2xl bg-surface p-12 text-center text-sm"><p className="font-semibold">No theatres yet</p><p className="mt-1 text-muted">{manage ? 'Add the first theatre, then book operations in it.' : 'Ask your administrator to add the theatres.'}</p>{manage && <Button className="mt-4" onClick={() => setOpen('room')}><Plus size={16} /> Add a theatre</Button>}</div> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{d.theatres.map((t) => {
          const list = d.surgeries.filter((s) => s.theatreId === t.id)
          return (
            <section key={t.id} aria-label={t.name} className="rounded-2xl ring-1 ring-line"><h2 className="border-b border-line px-4 py-3 font-semibold">{t.name}</h2>
              {!!d.equipmentDown?.some((x) => x.theatreId === t.id) && <div className="p-3"><Notice title="Out of order here" items={d.equipmentDown.filter((x) => x.theatreId === t.id).map((x) => `${x.name} (${x.assetNo})${x.statusNote ? `: ${x.statusNote}` : ''}`)} /></div>}
              {!list.length ? <p className="px-4 py-10 text-center text-sm text-muted">Free all day</p> : <ol className="divide-y divide-line">{list.map((s) => {
                const off = s.status === 'CANCELLED' || s.status === 'POSTPONED', st = where(s), late = st === 'Late to start'
                return (
                  <li key={s.id}><Link to={`/theatre?surgery=${s.id}`} className={clsx('block px-4 py-3.5 text-sm outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-200', off && 'text-muted')}>
                    <span className="flex items-center gap-2"><span className="mr-auto text-base font-semibold tabular-nums">{fmtTime(s.scheduledStart)} to {fmtTime(s.scheduledEnd)}</span><Pill className={s.status === 'IN_PROGRESS' ? 'bg-brand-800 text-white' : late ? 'bg-amber-100 text-amber-900' : s.arrivedAt && !s.leftAt ? 'bg-sky-100 text-sky-800' : 'bg-surface text-muted ring-1 ring-line'}>{st}</Pill></span>
                    <span className="mt-1 block text-[15px] font-medium">{s.procedure}</span><span className="block text-muted">{s.patient.fullName}{s.bed ? `, ${s.bed}` : ', not admitted'} · {dr(s.surgeon)}</span>
                    {s.patient.allergies.length > 0 && !off && <span className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-red-700"><AlertTriangle size={13} /> Allergic to {s.patient.allergies.join(', ')}</span>}
                    {!off && <span className="mt-2 flex flex-wrap gap-1.5">{PHASES.map((p) => <span key={p} className={clsx('rounded-md px-2 py-0.5 text-xs font-medium ring-1', s.stops.includes(p) ? 'bg-brand-50 text-brand-800 ring-brand-200' : 'text-muted ring-line')}>{CHECKLIST[p].title}{s.stops.includes(p) ? ' done' : ''}</span>)}</span>}
                  </Link></li>)
              })}</ol>}
            </section>)
        })}</div>)}
      {open === 'book' && <Booking date={date} rooms={d.theatres} onClose={() => setOpen(null)} />}{open === 'room' && <NewRoom onClose={() => setOpen(null)} />}{open === 'use' && <UseModal onClose={() => setOpen(null)} />}
    </div>
  )
}
