import { useQuery } from '@tanstack/react-query'
import { CalendarPlus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import NewAppointmentModal from '../components/NewAppointmentModal'
import { Empty, Load, Notice, Pill } from '../components/States'
import { Button, PageHeader, Table } from '../components/ui'
import { api } from '../lib/api'
import { fmtTime } from '../lib/format'
import { drName } from '../lib/lab'
import { usePaged } from '../lib/paged'

interface Row {
  id: string; scheduledAt: string; status: string; canJoin: boolean; reason: string | null
  patient: { id: string; fullName: string; patientNo: string }
  doctor: { id: string; fullName: string | null } | null
  tele: { status: 'WAITING' | 'LIVE' | 'ENDED' | 'MISSED'; patientJoinedAt: string | null } | null
}

const dayLabel = (iso: string) => {
  const d = new Date(iso), t = new Date()
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()) / 86_400_000)
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })
}
const waits = (r: Row) => !!r.tele?.patientJoinedAt && r.tele.status === 'WAITING'

/** Who is booked for a visit from home, who is already waiting, and the way into the consultation. */
export default function Tele() {
  const nav = useNavigate()
  const { can } = useAuth()
  const [booking, setBooking] = useState(false)
  const list = usePaged<Row, { waiting: number }>(['tele-schedule'], '/tele/schedule', {}, { refetchInterval: 8000 })
  const service = useQuery({ queryKey: ['tele-service'], queryFn: () => api<{ video: 'NONE' | 'OPEN' | 'SIGNED' }>('/tele/service'), staleTime: 300_000 })
  const none = service.data?.video === 'NONE', care = can('clinical:read', 'vitals:write')
  const waiting = list.data?.waiting ?? 0
  return (
    <div>
      <PageHeader title="Video visits" sub="Today and the next seven days.">
        {!none && can('appointments:write') && <Button onClick={() => setBooking(true)}><CalendarPlus size={16} /> Book a video visit</Button>}
      </PageHeader>
      <div className="space-y-5">
        {none && <Notice title="Video is not set up for this hospital yet"><p>A visit that is already booked can be done by phone: open it, ring the patient and write the note as usual. New video visits can be booked once whoever looks after this system connects a video server.</p></Notice>}
        {service.data?.video === 'OPEN' && <Notice title="The video service in use is a public one"><p>Anyone who has a visit's link can enter its room. It is fine for trying things out. For real patients, connect the hospital's own video server.</p></Notice>}
        {waiting > 0 && <p role="status" className="text-sm font-semibold text-amber-800">{waiting === 1 ? 'One patient is waiting now.' : `${waiting} patients are waiting now.`}</p>}
        <Load q={list} what="The video visits">{({ rows }) => rows.length === 0 ? <Empty>No video visits are booked for today or the next seven days.</Empty> : [...new Set(rows.map((r) => dayLabel(r.scheduledAt)))].map((day) => (
          <section key={day}>
            <h2 className="mb-2 text-sm font-semibold">{day}</h2>
            <Table label={`Video visits, ${day}`} minWidth={680} head={['Time', 'Patient', 'Doctor', 'Reason', 'State', { label: '', sr: 'Action' }]}>
              {rows.filter((r) => dayLabel(r.scheduledAt) === day).map((r) => {
                const live = r.tele?.status === 'LIVE', wait = waits(r)
                return (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap font-medium tabular-nums">{fmtTime(r.scheduledAt)}</td>
                    <td><Link to={`/patients/${r.patient.id}`} className="font-semibold hover:underline">{r.patient.fullName}</Link><span className="block text-xs text-muted">{r.patient.patientNo}</span></td>
                    <td>{r.doctor?.fullName ? drName(r.doctor.fullName) : <span className="text-muted">Any doctor</span>}</td>
                    <td className="max-w-60 text-muted">{r.reason}</td>
                    <td>{live ? <Pill className="bg-brand-100 text-brand-700">On call</Pill> : wait ? <Pill className="bg-amber-100 text-amber-800">Patient is waiting</Pill> : r.tele?.status === 'ENDED' ? <span className="text-muted">Call ended, not signed</span> : <span className="text-muted">{r.canJoin ? 'Can start now' : new Date(r.scheduledAt) < new Date() ? 'Its time has passed' : 'Opens 15 minutes before'}</span>}</td>
                    <td className="text-right">{care && <Button size="sm" variant={wait || live ? 'primary' : 'ghost'} onClick={() => nav(`/consult/${r.id}`)}>{live ? 'Back to the call' : 'Open the visit'}</Button>}</td>
                  </tr>
                )
              })}
            </Table>
          </section>
        ))}</Load>
        {list.pager}
      </div>
      {booking && <NewAppointmentModal initialChannel="TELE" onClose={() => setBooking(false)} />}
    </div>
  )
}
