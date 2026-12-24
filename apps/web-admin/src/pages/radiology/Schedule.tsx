import { useQuery } from '@tanstack/react-query'
import { istDate, MODALITIES } from '@hms/contracts'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Empty, LoadError, Loading } from '../../components/States'
import { inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import { SCAN_STATUS, type Room, type Scan } from '../../lib/imaging'

const move = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10)
/** The day of every machine, one column each. */
export default function Schedule({ onOpen }: { onOpen: (id: string) => void }) {
  const [date, setDate] = useState(istDate())
  const { data, error, refetch } = useQuery({ queryKey: ['scan-schedule', date], queryFn: () => api<{ rooms: Room[]; bookings: Scan[] }>(`/radiology/schedule?date=${date}`), refetchInterval: 30_000 })
  const nav = 'rounded-xl p-2.5 ring-1 ring-line outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200'
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2"><button type="button" className={nav} aria-label="Day before" onClick={() => setDate(move(date, -1))}><ChevronLeft size={16} /></button><input type="date" aria-label="Day" className={`${inputCls} !w-44`} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /><button type="button" className={nav} aria-label="Day after" onClick={() => setDate(move(date, 1))}><ChevronRight size={16} /></button></div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The schedule" /> : !data ? <Loading /> : data.rooms.length === 0 ? <Empty>No rooms are set up in this branch. Add them under Rooms and settings.</Empty> : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{data.rooms.map((r) => { const rows = data.bookings.filter((b) => b.room?.id === r.id); return (
          <section key={r.id} className="rounded-2xl p-4 ring-1 ring-line"><h2 className="text-sm font-semibold">{r.name}</h2><p className="mb-3 text-xs text-muted">{MODALITIES[r.modality]}, {rows.length} booked</p>
            <ol className="space-y-2">{rows.map((b) => <li key={b.id}><button type="button" onClick={() => onOpen(b.id)} className="w-full rounded-xl bg-surface p-3 text-left text-sm outline-none hover:bg-brand-50 focus-visible:ring-4 focus-visible:ring-brand-200"><span className="flex items-center justify-between gap-2"><b className="whitespace-nowrap">{fmtTime(b.slotStart!)} to {fmtTime(b.slotEnd!)}</b><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${SCAN_STATUS[b.status][1]}`}>{SCAN_STATUS[b.status][0]}</span></span><span className="mt-1 block">{b.patient.fullName}</span><span className="block text-xs text-muted">{b.studyName}</span></button></li>)}{rows.length === 0 && <li className="py-3 text-sm text-muted">Free all day.</li>}</ol>
          </section>) })}</div>)}
    </div>
  )
}
