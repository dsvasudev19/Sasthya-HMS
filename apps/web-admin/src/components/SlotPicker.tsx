import { useQuery } from '@tanstack/react-query'
import { addDaysTo, BOOKING_MAX_DAYS, istDate } from '@hms/contracts'
import clsx from 'clsx'
import { CalendarX2 } from 'lucide-react'
import { useEffect } from 'react'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { istMinutes } from '../lib/calendar'
import { fmtDate, fmtTime } from '../lib/format'
import { useAct } from '@hms/ui-web'
import { Loading, LoadError, Problem } from './States'
import { Button, Field, inputCls } from './ui'

interface Slot { time: string; available: boolean }
const PARTS = [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1440]] as const
const slotsOf = (doctorId: string, date: string) => api<Slot[]>(`/doctors/${doctorId}/slots?date=${date}`)

/** One of a doctor's free times. Times that are taken stay visible but cannot be pressed; a day without any offers the next one that has some. */
export default function SlotPicker({ doctorId, doctorName, date, onDate, value, onChange }: { doctorId: string; doctorName: string; date: string; onDate: (d: string) => void; value: string | null; onChange: (iso: string | null) => void }) {
  const { branchId } = useAuth()
  const next = useAct()
  const q = useQuery({ queryKey: ['slots', doctorId, date, branchId], queryFn: () => slotsOf(doctorId, date) })
  const free = q.data?.filter((s) => s.available).length ?? 0, today = istDate()
  useEffect(() => { if (value && q.data && !q.data.some((s) => s.time === value && s.available)) onChange(null) }, [q.data, value, onChange])
  const findNext = () => next.run(async () => {
    for (let d = 1; d <= 30; d++) { const day = addDaysTo(date, d); if ((await slotsOf(doctorId, day)).some((s) => s.available)) return onDate(day) }
    throw new Error(`${doctorName} has no free time in the next 30 days.`)
  })
  return (
    <div className="space-y-3">
      <Field label="Day"><input type="date" className={inputCls} value={date} min={today} max={addDaysTo(today, BOOKING_MAX_DAYS)} onChange={(e) => { if (e.target.value) { onDate(e.target.value); onChange(null) } }} /></Field>
      <div role="group" aria-label="Free times" className="space-y-3">
        {q.isLoading && <Loading>Looking for free times…</Loading>}
        {q.error && <LoadError error={q.error} retry={() => void q.refetch()} what="The free times" />}
        {q.data && free === 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface px-4 py-3 text-sm ring-1 ring-line"><CalendarX2 size={17} className="shrink-0 text-muted" /><p className="min-w-0 flex-1">{q.data.length ? `No free time left on ${fmtDate(date)}.` : `${doctorName} does not see patients on ${fmtDate(date)}.`}</p><Button type="button" size="sm" variant="ghost" disabled={next.busy} onClick={() => void findNext()}>{next.busy ? 'Looking…' : 'Next free day'}</Button></div>
        )}
        <Problem error={next.error} />
        {free > 0 && PARTS.map(([label, from, to]) => {
          const items = q.data!.filter((s) => { const m = istMinutes(s.time); return m >= from && m < to })
          return items.length === 0 ? null : (
            <div key={label}><p className="mb-1.5 text-xs font-semibold text-muted">{label}</p>
              <div className="flex flex-wrap gap-1.5">{items.map((s) => <button type="button" key={s.time} disabled={!s.available} aria-pressed={value === s.time} onClick={() => onChange(s.time)} className={clsx('min-w-[5.25rem] rounded-lg border px-2.5 py-2 text-sm font-medium tabular-nums outline-none transition focus-visible:ring-4 focus-visible:ring-brand-200', value === s.time ? 'border-brand-700 bg-brand-700 text-white' : s.available ? 'border-line bg-white hover:border-brand-400 hover:bg-brand-50' : 'cursor-not-allowed border-line bg-surface text-slate-400 line-through')}>{fmtTime(s.time)}</button>)}</div></div>
          )
        })}
      </div>
    </div>
  )
}
