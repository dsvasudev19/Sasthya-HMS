import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LogIn, LogOut } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { Empty, Kpi, Load, Pill, Problem, Table, toast, Toolbar } from '@hms/ui-web'
import { Button, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import { clock, iso } from './shared'

interface Att {
  date: string
  summary: Record<string, number>
  rows: { identityId: string; name: string | null; shift: string | null; checkInAt: string | null; checkOutAt: string | null; state: string; lateMinutes: number }[]
}
const STATE: Record<string, { label: string; cls: string }> = {
  PRESENT: { label: 'On time', cls: 'bg-brand-100 text-brand-700' }, LATE: { label: 'Late', cls: 'bg-amber-100 text-amber-800' }, ABSENT: { label: 'Not signed in', cls: 'bg-red-100 text-red-700' },
  EXPECTED: { label: 'Not due yet', cls: 'bg-slate-100 text-slate-600' }, LEAVE: { label: 'On leave', cls: 'bg-sky-100 text-sky-700' }, UNROSTERED: { label: 'Not on the roster', cls: 'bg-slate-100 text-slate-600' },
}

/** Start and end of my own duty today. */
function MyDuty() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['att-me'], queryFn: () => api<{ checkedIn: boolean; checkInAt: string | null; checkOutAt: string | null }>('/attendance/me') })
  const punch = useMutation({ mutationFn: () => api<{ checkedIn: boolean }>('/attendance/punch', { method: 'POST', body: '{}' }), onSuccess: (r) => { for (const k of ['att-me', 'att']) void qc.invalidateQueries({ queryKey: [k] }); toast(r.checkedIn ? 'You are on duty' : 'You have ended duty for today') } })
  const d = q.data
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface p-4 text-sm ring-1 ring-line">
      <div className="mr-auto"><h2 className="font-semibold">Your duty today</h2>
        <p className="text-muted">{!d ? 'Loading…' : d.checkOutAt ? `Ended at ${fmtTime(d.checkOutAt)}, started at ${fmtTime(d.checkInAt!)}` : d.checkedIn ? `On duty since ${fmtTime(d.checkInAt!)}` : 'Not started'}</p></div>
      <Problem error={q.error ?? punch.error} />
      {d && !d.checkOutAt && <Button variant={d.checkedIn ? 'ghost' : 'primary'} disabled={punch.isPending} onClick={() => punch.mutate()}>{d.checkedIn ? <><LogOut size={15} /> End duty</> : <><LogIn size={15} /> Start duty</>}</Button>}
    </section>
  )
}

function Everyone() {
  const [date, setDate] = useState(iso(new Date()))
  const q = useQuery({ queryKey: ['att', date], queryFn: () => api<Att>(`/attendance?date=${date}`), refetchInterval: 60_000 })
  return (
    <div className="space-y-4">
      <Toolbar><input type="date" aria-label="Day" className={`${inputCls} !w-auto`} value={date} max={iso(new Date())} onChange={(e) => e.target.value && setDate(e.target.value)} /></Toolbar>
      <Load q={q} what="The duty list">{(d) => (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {(['PRESENT', 'LATE', 'ABSENT', 'EXPECTED', 'LEAVE'] as const).map((k) => <Kpi key={k} label={STATE[k]!.label} value={d.summary[k] ?? 0} tone={k === 'ABSENT' && d.summary[k] ? 'warn' : 'plain'} />)}
          </div>
          <Table label="Duty and attendance" head={['Person', 'Shift', 'Started', 'Ended', 'Status']} empty={d.rows.length ? undefined : <Empty>Nobody is on the roster for this day. Add shifts under Roster.</Empty>}>
            {d.rows.map((r) => (
              <tr key={r.identityId}>
                <td className="font-semibold">{r.name ?? 'No name'}</td><td className="text-muted">{r.shift ? r.shift.split('-').map(clock).join(' to ') : '-'}</td>
                <td>{r.checkInAt ? fmtTime(r.checkInAt) : '-'}{r.lateMinutes > 15 && <span className="ml-1 text-xs text-amber-700">({r.lateMinutes} min late)</span>}</td><td>{r.checkOutAt ? fmtTime(r.checkOutAt) : '-'}</td>
                <td><Pill className={STATE[r.state]?.cls}>{STATE[r.state]?.label ?? r.state}</Pill></td>
              </tr>
            ))}
          </Table>
        </>
      )}</Load>
    </div>
  )
}

export default function Duty() {
  const { can } = useAuth()
  return <div className="space-y-5"><MyDuty />{can('roster:read') && <Everyone />}</div>
}
