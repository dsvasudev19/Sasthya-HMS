import { useQuery } from '@tanstack/react-query'
import { IndianRupee, UserPlus, Users, Wallet } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Bars, Kpi, Panel } from '../../components/charts'
import { Empty, Load } from '../../components/States'
import { Table } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { useNow, useWork } from '../../lib/today'
import { changePct, waited } from '../../lib/workspace'
import { Columns, Figures, More } from './parts'

interface Overview {
  visits?: { total: number; cancelled: number; completed: number; waiting: number; inConsultation: number; scheduled: number; yesterday: number }
  visitsWeek?: { day: string; n: number }[]; newPatientsToday?: number; totalPatients?: number
  money?: { collectedPaise: number; collectedYesterdayPaise: number; billedPaise: number; bills: number; outstandingPaise: number; unpaidBills: number }
  collectionsWeek?: { day: string; paise: number }[]
}
const day = (d: string) => new Date(`${d}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' })
const delta = (v: number | undefined, good?: 'up' | 'down') => (v === undefined ? undefined : { value: v, good })

/** For whoever runs the hospital: is the day going well, is the money coming in, and what is stuck. */
export default function ManageToday() {
  const { branchId, can } = useAuth(), nav = useNavigate(), work = useWork(), now = useNow(work.data?.now)
  const q = useQuery({ queryKey: ['overview', branchId], queryFn: () => api<Overview>('/analytics/overview'), refetchInterval: 60_000 })
  return (
      <Columns>
        <Load q={q} what="Today’s figures">{(d) => {
          const v = d.visits, m = d.money, booked = v ? v.total - v.cancelled : 0
          return (
            <>
              <Figures>
                {v && <Kpi label="Patients today" value={booked} icon={<Users size={16} />} sub={`${v.completed} seen, ${v.waiting} waiting`} delta={delta(changePct(booked, v.yesterday))} onClick={() => nav('/appointments')} />}
                {d.newPatientsToday !== undefined && <Kpi label="New patients today" value={d.newPatientsToday} icon={<UserPlus size={16} />} sub={`${(d.totalPatients ?? 0).toLocaleString('en-IN')} registered`} onClick={() => nav('/patients')} />}
                {m && <Kpi label="Collected today" value={rupees(m.collectedPaise)} icon={<IndianRupee size={16} />} sub={`${rupees(m.billedPaise)} billed`} delta={delta(changePct(m.collectedPaise, m.collectedYesterdayPaise, 100_000))} onClick={() => nav('/billing')} />}
                {m && <Kpi label="Still to collect" value={rupees(m.outstandingPaise)} icon={<Wallet size={16} />} tone={m.outstandingPaise > 0 ? 'warn' : 'plain'} sub={`${m.unpaidBills} unpaid bill${m.unpaidBills === 1 ? '' : 's'}`} onClick={() => nav('/billing')} />}
              </Figures>
              <div className="grid gap-5 lg:grid-cols-2">
                {d.collectionsWeek && <Panel title="Collected, last 7 days">{d.collectionsWeek.some((x) => x.paise > 0) ? <Bars items={d.collectionsWeek.map((x) => ({ label: day(x.day), value: x.paise / 100 }))} highlight={6} format={(n) => rupees(n * 100)} short={(n) => (n < 1000 ? rupees(Math.round(n) * 100) : `₹${n.toLocaleString('en-IN', { notation: 'compact', maximumFractionDigits: n < 10_000 ? 1 : 0 })}`)} /> : <Empty>No money taken in the last 7 days.</Empty>}</Panel>}
                {d.visitsWeek && <Panel title="Visits, last 7 days">{d.visitsWeek.some((x) => x.n > 0) ? <Bars items={d.visitsWeek.map((x) => ({ label: day(x.day), value: x.n }))} highlight={6} /> : <Empty>No visits in the last 7 days.</Empty>}</Panel>}
              </div>
            </>
          )
        }}</Load>
        {can('appointments:read') && <Panel title="Doctors today" action={<More to="/appointments">Appointments</More>}>
          <Load q={work} what="Today’s doctors">{(w) => {
            const visits = w.visits?.visits ?? []
            return (
              <Table label="Doctors today" minWidth={480} head={['Doctor', { label: 'Waiting', right: true }, 'Longest wait', 'Now']} empty={(w.doctors ?? []).length === 0 && <Empty>No doctor is set up yet.</Empty>}>
                {(w.doctors ?? []).map((d) => {
                  const line = visits.filter((x) => x.doctorId === d.id && x.status === 'CHECKED_IN' && x.channel === 'IN_PERSON'), longest = line.map((x) => x.checkedInAt).filter((x): x is string => !!x).sort()[0], inside = visits.filter((x) => x.doctorId === d.id && x.status === 'IN_PROGRESS')
                  return <tr key={d.id}><td><span className="font-medium">{d.name}</span><span className="block text-xs text-muted">{d.specialty ?? 'General'}</span></td><td className="text-right tabular-nums">{line.length || '-'}</td><td className="text-muted">{longest ? waited(longest, now) : '-'}</td><td className="text-muted">{d.onLeave ? 'On leave' : inside.length ? `With token ${inside.map((x) => x.tokenNo).join(', ')}` : 'Free'}</td></tr>
                })}
              </Table>
            )
          }}</Load>
        </Panel>}
      </Columns>
  )
}
