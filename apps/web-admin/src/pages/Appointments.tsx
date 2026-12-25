import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Plus, Video } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useAuth } from '../auth'
import AppointmentsTable from '../components/AppointmentsTable'
import Choice from '../components/Choice'
import NewAppointmentModal from '../components/NewAppointmentModal'
import { Empty, Load, LoadError } from '../components/States'
import { Button, inputCls, PageHeader, RowMenu, Toolbar } from '../components/ui'
import { api } from '../lib/api'
import { atMinute, dayHours, istMinutes, istYmd, shiftDay, sideBySide } from '../lib/calendar'
import { fmtTime } from '../lib/format'
import type { AppointmentRow, Status } from '../lib/types'
import { useVisitActions } from '../lib/visitActions'

interface Column { id: string; name: string; specialty: string | null; room: string | null; slotMinutes: number; keepsHours: boolean; onLeave: boolean; hours: [number, number][]; slots: { time: string; available: boolean }[] }
/** Tall enough that a quarter of an hour holds a name and a time. */
const PX = 2.4
const TONE: Record<Status, string> = {
  PENDING_PAYMENT: 'border-l-orange-400 bg-orange-50 text-orange-900 ring-orange-200',
  SCHEDULED: 'border-l-sky-500 bg-sky-50 text-sky-900 ring-sky-200', CHECKED_IN: 'border-l-amber-500 bg-amber-50 text-amber-900 ring-amber-200', IN_PROGRESS: 'border-l-brand-600 bg-brand-100 text-brand-900 ring-brand-200',
  COMPLETED: 'border-l-slate-300 bg-slate-50 text-slate-600 ring-line', CANCELLED: 'border-l-slate-300 bg-white text-muted ring-line line-through', NO_SHOW: 'border-l-slate-300 bg-white text-muted ring-line line-through',
}
const LEGEND: [Status, string][] = [['PENDING_PAYMENT', 'Awaiting payment'], ['SCHEDULED', 'Scheduled'], ['CHECKED_IN', 'Waiting'], ['IN_PROGRESS', 'With the doctor'], ['COMPLETED', 'Seen']]
const clock = (m: number) => { const h = Math.floor(m / 60) % 24; return `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}` }

/** One day, one column for each doctor. The day is as long as the doctors' hours and the visits in it; a free time is pressed to book it, a visit to see what can be done with it. */
function DayCalendar({ date, rows, columns, onBook }: { date: string; rows: AppointmentRow[]; columns: Column[]; onBook: (doctorId: string, at: Date) => void }) {
  const { can, canStart } = useAuth()
  const { actions, dialogs } = useVisitActions()
  const scroller = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t) }, [])
  const shown = rows.filter((r) => r.status !== 'CANCELLED' && r.status !== 'NO_SHOW')
  const cols = useMemo(() => {
    const busy = new Set(shown.map((r) => r.doctor?.id ?? ''))
    // Someone who has left, or whose role changed, still has their visits in view.
    const gone = [...new Map(shown.filter((r) => r.doctor && !columns.some((c) => c.id === r.doctor!.id)).map((r) => [r.doctor!.id, r.doctor!.fullName])).entries()].map(([id, name]): Column => ({ id, name: name ? `Dr ${name.replace(/^Dr\.?\s+/i, '')}` : 'Doctor', specialty: null, room: null, slotMinutes: 15, keepsHours: false, onLeave: false, hours: [], slots: [] }))
    const list = [...columns.filter((c) => c.hours.length > 0 || busy.has(c.id) || !c.keepsHours), ...gone]
    return busy.has('') ? [...list, { id: '', name: 'Any available doctor', specialty: 'Given to a doctor when called', room: null, slotMinutes: 15, keepsHours: false, onLeave: false, hours: [], slots: [] }] : list
  }, [columns, shown])
  const spans = shown.map((r) => { const start = istMinutes(r.scheduledAt), c = cols.find((x) => x.id === (r.doctor?.id ?? '')); return { id: r.id, row: r, col: r.doctor?.id ?? '', start, end: start + Math.max(15, c?.slotMinutes ?? 15) } })
  const { from, to } = dayHours(cols.flatMap((c) => c.hours), spans), height = (to - from) * PX
  const isToday = date === istYmd(now), minute = istMinutes(now)
  // Opens at the time that matters: now for today, otherwise the first visit of the day.
  const first = spans.length ? Math.min(...spans.map((s) => s.start)) : from
  useLayoutEffect(() => { scroller.current?.scrollTo({ top: Math.max(0, ((isToday && minute > from && minute < to ? minute : first) - from) * PX - 90) }) }, [date]) // eslint-disable-line react-hooks/exhaustive-deps
  if (cols.length === 0) return <div className="rounded-2xl ring-1 ring-line"><Empty>No doctor has hours or visits on this day. {can('doctors:manage') ? 'Weekly hours are set under Settings, Doctors.' : ''}</Empty></div>
  const books = can('appointments:write') && canStart()
  const hours = Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from + i * 60)
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-sm">
      <div ref={scroller} className="max-h-[calc(100vh-17rem)] min-h-80 overflow-auto" tabIndex={0} role="region" aria-label="Day calendar">
        <div className="grid min-w-fit" style={{ gridTemplateColumns: `4rem repeat(${cols.length}, minmax(13rem, 1fr))` }}>
          <div className="sticky left-0 top-0 z-30 border-b border-line bg-white" />
          {cols.map((c) => <div key={c.id || 'any'} className="sticky top-0 z-20 border-b border-l border-line bg-white px-3 py-2.5"><h2 className="truncate text-sm font-semibold">{c.name}</h2><p className="truncate text-xs text-muted">{c.onLeave ? <span className="font-medium text-amber-700">On leave</span> : [c.specialty, c.room].filter(Boolean).join(', ') || 'General'}</p></div>)}
          <div className="sticky left-0 z-10 bg-white" style={{ height }} aria-hidden>{hours.slice(0, -1).map((h) => <span key={h} className="absolute right-2 whitespace-nowrap text-xs text-muted" style={{ top: (h - from) * PX + 2 }}>{clock(h)}</span>)}</div>
          {cols.map((c) => {
            const mine = spans.filter((s) => s.col === c.id), place = sideBySide(mine)
            return (
              <div key={c.id || 'any'} className={clsx('relative border-l border-line', c.keepsHours && 'bg-surface/70')} style={{ height }}>
                {c.hours.map(([a, b], i) => <div key={i} className="absolute inset-x-0 bg-white" style={{ top: (a - from) * PX, height: (b - a) * PX }} />)}
                {hours.map((h) => <div key={h} className="absolute inset-x-0 border-t border-line/70" style={{ top: (h - from) * PX }} />)}
                {books && c.slots.filter((s) => s.available).map((s) => { const m = istMinutes(s.time); return (
                  <button key={s.time} type="button" onClick={() => onBook(c.id, new Date(s.time))} aria-label={`Book ${c.name} at ${fmtTime(s.time)}`} className="group absolute inset-x-1 rounded-md border border-dashed border-transparent text-left text-xs font-medium text-brand-700 outline-none hover:border-brand-400 hover:bg-brand-50 focus-visible:border-brand-500 focus-visible:bg-brand-50 focus-visible:ring-2 focus-visible:ring-brand-300" style={{ top: (m - from) * PX + 1, height: c.slotMinutes * PX - 2 }}>
                    <span className="px-2 text-muted group-hover:text-brand-700 group-focus-visible:text-brand-700">+ {fmtTime(s.time)}</span>
                  </button>
                ) })}
                {mine.map((s) => { const at = place.get(s.id)!, w = 100 / at.lanes, r = s.row; return (
                  <div key={s.id} className={clsx('absolute z-[1] flex overflow-hidden rounded-lg border-l-4 pl-2 shadow-sm ring-1 ring-inset focus-within:z-[2]', TONE[r.status])} style={{ top: (s.start - from) * PX + 1, height: Math.max(27, (s.end - s.start) * PX - 2), left: `calc(${at.lane * w}% + 3px)`, width: `calc(${w}% - 6px)` }} title={`${r.patient.fullName}, ${fmtTime(r.scheduledAt)}, token ${r.tokenNo}${r.reason ? `, ${r.reason}` : ''}`}>
                    <div className="min-w-0 flex-1 self-center py-0.5 leading-tight"><p className="flex items-center gap-1 text-xs font-semibold">{r.channel === 'TELE' && <Video size={12} className="shrink-0" aria-label="Video visit" />}<span className="truncate">{r.patient.fullName}</span></p>{s.end - s.start >= 15 && at.lanes < 4 && <p className="truncate text-xs opacity-85">{fmtTime(r.scheduledAt)} · token {r.tokenNo}{r.reason && at.lanes === 1 ? ` · ${r.reason}` : ''}</p>}</div>
                    <div className="self-center [&>button]:!min-h-0 [&>button]:p-1 [&>button]:text-current"><RowMenu items={actions(r)} label={`${r.patient.fullName}, ${fmtTime(r.scheduledAt)}: what to do`} /></div>
                  </div>
                ) })}
                {isToday && minute >= from && minute <= to && <div className="pointer-events-none absolute inset-x-0 z-[3] border-t-2 border-red-500" style={{ top: (minute - from) * PX }} />}
              </div>
            )
          })}
        </div>
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-xs text-muted">{LEGEND.map(([k, l]) => <span key={k} className="inline-flex items-center gap-1.5"><span className={clsx('h-3 w-3.5 rounded-sm border-l-4 ring-1 ring-inset', TONE[k])} />{l}</span>)}{cols.some((c) => c.keepsHours) && <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3.5 rounded-sm bg-surface ring-1 ring-line" />Outside hours</span>}</p>
      {dialogs}
    </div>
  )
}

const readView = (): 'calendar' | 'list' => { try { return localStorage.getItem('hms.appt.view') === 'list' ? 'list' : 'calendar' } catch { return 'calendar' } }
export default function Appointments() {
  const today = istYmd()
  const [date, setDate] = useState(today), [view, setView] = useState(readView), [adding, setAdding] = useState<null | { doctorId?: string; at?: Date }>(null)
  const { branchId, can, canStart } = useAuth()
  const visits = useQuery({ queryKey: ['appointments', date, branchId], queryFn: () => api<AppointmentRow[]>(`/appointments?date=${date}`), refetchInterval: 20_000, refetchOnWindowFocus: true })
  const day = useQuery({ queryKey: ['calendar', date, branchId], queryFn: () => api<{ doctors: Column[] }>(`/calendar?date=${date}`), refetchInterval: 20_000, enabled: view === 'calendar' })
  const change = (v: 'calendar' | 'list' | '') => { if (!v) return; setView(v); try { localStorage.setItem('hms.appt.view', v) } catch { /* private mode */ } }
  const rows = visits.data ?? [], live = rows.filter((a) => a.status !== 'CANCELLED' && a.status !== 'NO_SHOW').length, off = rows.length - live
  const stale = (visits.error && visits.data) || (day.error && day.data)
  const step = (e: KeyboardEvent) => { if (e.target !== e.currentTarget) return; if (e.key === 'ArrowLeft') setDate(shiftDay(date, -1)); else if (e.key === 'ArrowRight') setDate(shiftDay(date, 1)) }
  const nav = 'rounded-xl p-2.5 text-ink outline-none ring-1 ring-line hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200'
  return (
    <div className="pb-4">
      <PageHeader title="Appointments" sub="Who is booked, with which doctor, and where there is still room.">
        {can('appointments:write') && <Button onClick={() => setAdding({})} disabled={!canStart()}><Plus size={16} /> Book an appointment</Button>}
      </PageHeader>
      <Toolbar>
        <div role="group" aria-label="Day" className="flex items-center gap-1.5" onKeyDown={step}>
          <button type="button" onClick={() => setDate(shiftDay(date, -1))} className={nav} aria-label="Previous day"><ChevronLeft size={16} /></button>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${inputCls} !w-40 !py-2`} aria-label="Day" />
          <button type="button" onClick={() => setDate(shiftDay(date, 1))} className={nav} aria-label="Next day"><ChevronRight size={16} /></button>
          {date !== today && <Button variant="quiet" onClick={() => setDate(today)}>Today</Button>}
        </div>
        <p className="mr-auto text-sm" aria-live="polite"><b>{new Date(`${date}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}</b><span className="text-muted">{visits.data ? ` · ${live} booked${off ? `, ${off} cancelled or not come` : ''}` : ''}</span></p>
        <span className={clsx('text-xs', stale ? 'font-medium text-amber-700' : 'text-muted')}>{stale ? `No connection. As it was at ${fmtTime(new Date(visits.dataUpdatedAt).toISOString())}` : visits.dataUpdatedAt ? `Updated ${fmtTime(new Date(visits.dataUpdatedAt).toISOString())}` : ''}</span>
        <Choice label="Show as" value={view} onChange={change} options={[{ value: 'calendar', label: 'Calendar' }, { value: 'list', label: 'List' }]} />
      </Toolbar>
      <Load q={visits} what="The day’s appointments">{(list) => view === 'list' ? <AppointmentsTable rows={list} empty={date === today ? 'Nobody is booked for today yet.' : 'Nobody is booked on this day.'} />
        : day.data ? <DayCalendar date={date} rows={list} columns={day.data.doctors} onBook={(doctorId, at) => setAdding({ doctorId, at })} /> : day.error ? <LoadError error={day.error} retry={() => void day.refetch()} what="The doctors’ hours" /> : <Load q={day} what="The doctors’ hours" />}</Load>
      {adding && <NewAppointmentModal initialDoctorId={adding.doctorId} initialWhen={adding.at ?? (date > today ? atMinute(date, 540) : undefined)} onClose={() => setAdding(null)} />}
    </div>
  )
}
