import { auditWords, Kpi, LineChart, Load, Panel, RankBars, Select, Toolbar } from '@hms/ui-web'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { fmtDate, many, rupees } from '../lib/format'
import { DAYS } from '../pages/Analytics'

interface A {
  days: number; lastActivityAt: string | null
  totals: { patients: number; newPatients: number; visitsBooked: number; visitsCompleted: number; billedPaise: number; collectedPaise: number; bills: number; labOrders: number; teleSessions: number; documents: number; messagesSent: number; branches: number }
  staff: { accounts: number; activeLast7d: number; topActors: { id: string; name: string; actions: number; lastAt: string }[] }
  series: { visits: { day: string; n: number }[]; billedPaise: { day: string; v: number }[]; activeStaff: { day: string; n: number }[]; signIns: { day: string; n: number }[] }
  topActions: { action: string; n: number }[]; logs: Record<string, number>
}
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const short = (p: number) => { const r = p / 100, f = (n: number, u: string) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}${u}`; return r >= 10_000_000 ? f(r / 10_000_000, ' Cr') : r >= 100_000 ? f(r / 100_000, ' L') : r >= 1000 ? f(r / 1000, ' K') : f(r, '') }

/** How one hospital uses the service: figures only, never a patient. */
export default function OrgAnalytics({ id }: { id: string }) {
  const [days, setDays] = useState('30')
  const q = useQuery({ queryKey: ['tenant-analytics', id, days], queryFn: () => api<A>(`/platform/tenants/${id}/analytics?days=${days}`), placeholderData: keepPreviousData })
  return (
    <div>
      <Toolbar><div className="w-44"><Select value={days} onChange={setDays} ariaLabel="Dates" options={DAYS} /></div>{q.data && <p className="text-sm text-muted">{q.data.lastActivityAt ? `Last activity on ${fmtDate(q.data.lastActivityAt)}` : 'No activity recorded yet'}</p>}</Toolbar>
      <Load q={q} what="The usage figures">{(a) => { const t = a.totals, labels = a.series.visits.map((d) => day(d.day)), problems = (a.logs.ERROR ?? 0) + (a.logs.SECURITY ?? 0); return (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Patients" value={t.patients.toLocaleString('en-IN')} sub={`${t.newPatients.toLocaleString('en-IN')} new`} />
            <Kpi label="Visits" value={t.visitsBooked.toLocaleString('en-IN')} sub={`${t.visitsCompleted.toLocaleString('en-IN')} completed`} />
            <Kpi label="Billed" value={rupees(t.billedPaise)} sub={`${rupees(t.collectedPaise)} collected`} />
            <Kpi label="Staff active this week" value={`${a.staff.activeLast7d} of ${a.staff.accounts}`} sub={many(t.branches, 'branch', 'branches')} tone={a.staff.accounts > 1 && a.staff.activeLast7d === 0 ? 'warn' : 'plain'} />
          </div>
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel title="Visits each day"><LineChart labels={labels} series={[{ name: 'Visits', values: a.series.visits.map((d) => d.n) }]} height={180} /></Panel>
            <Panel title="Billed each day"><LineChart labels={labels} series={[{ name: 'Billed', values: a.series.billedPaise.map((d) => d.v) }]} format={rupees} axis={short} height={180} /></Panel>
            <Panel title="Staff at work each day"><LineChart labels={labels} series={[{ name: 'People who recorded something', values: a.series.activeStaff.map((d) => d.n) }, { name: 'Sign-ins', values: a.series.signIns.map((d) => d.n), dashed: true }]} height={180} /></Panel>
            <Panel title="Which modules they use"><RankBars items={([['Appointments', t.visitsBooked], ['Bills', t.bills], ['Lab orders', t.labOrders], ['Video visits', t.teleSessions], ['Documents', t.documents], ['Messages', t.messagesSent]] as const).map(([label, value]) => ({ label, value }))} /><p className="mt-3 text-xs text-muted">A module that is on but shows nothing here is a good reason to call and offer training.</p></Panel>
            <Panel title="What staff do most"><RankBars items={a.topActions.map((s) => ({ label: auditWords(s.action), value: s.n }))} /></Panel>
            <Panel title="Who uses it most"><RankBars items={a.staff.topActors.map((s) => ({ label: s.name, value: s.actions, sub: `last ${fmtDate(s.lastAt)}` }))} format={(n) => many(n, 'action')} /></Panel>
          </div>
          <p className="text-sm">{problems === 0 ? <span className="text-muted">No errors or security events in these days.</span> : <><b>{many(a.logs.ERROR ?? 0, 'error')}</b> and <b>{many(a.logs.SECURITY ?? 0, 'security event')}</b> in these days. <Link className="font-semibold text-brand-700 hover:underline" to={`/logs?tenantId=${id}`}>See them in the system logs</Link></>}</p>
        </div>
      ) }}</Load>
    </div>
  )
}
