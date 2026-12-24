import { Bars, Empty, Kpi, Load, numCls, PageHeader, Panel, Pill, Select, Table, Toolbar } from '@hms/ui-web'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { KIND, PLAN } from '../lib/words'

type Eng = 'ACTIVE' | 'LOW' | 'DORMANT' | 'INACTIVE'
interface Row { id: string; name: string; kind: string; status: string; planCode: string; patients: number; visits: number; billedPaise: number; activeStaff7d: number; lastActivityAt: string | null; errors24h: number; engagement: Eng }
interface Fleet { days: number; rows: Row[]; signupsByWeek: { weekEnding: string; signups: number }[]; byKind: Record<string, number>; dormant: number }
const USE: Record<Eng, [string, string]> = { ACTIVE: ['In daily use', 'bg-brand-100 text-brand-800'], LOW: ['Little used', 'bg-amber-100 text-amber-800'], DORMANT: ['Gone quiet', 'bg-red-100 text-red-700'], INACTIVE: ['Read-only or closed', 'bg-surface text-muted ring-1 ring-line'] }
const SORTS = { billedPaise: 'Billed most', visits: 'Most visits', patients: 'Most patients', activeStaff7d: 'Most active staff', errors24h: 'Most errors', name: 'Name' } as const
export const DAYS = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }]

/** Every hospital side by side: who uses the service, who has gone quiet, who is having trouble. */
export default function Analytics() {
  const [params, setParams] = useSearchParams(), set = (k: string, v: string, std: string) => setParams((o) => { const n = new URLSearchParams(o); if (v === std) n.delete(k); else n.set(k, v); return n }, { replace: true })
  const days = params.get('days') ?? '30', eng = (params.get('use') ?? '') as '' | Eng
  const [sort, setSort] = useState<keyof typeof SORTS>('billedPaise')
  const q = useQuery({ queryKey: ['fleet', days], queryFn: () => api<Fleet>(`/platform/analytics?days=${days}`), placeholderData: keepPreviousData })
  return (
    <div>
      <PageHeader title="Usage" sub="Who uses the service every day, who has gone quiet, and who is having trouble." />
      <Toolbar>
        <div className="w-44"><Select value={days} onChange={(v) => set('days', v, '30')} ariaLabel="Dates" options={DAYS} /></div>
        <div className="w-52"><Select value={eng} onChange={(v) => set('use', v, '')} ariaLabel="How much they use it" options={[{ value: '', label: 'Every hospital' }, ...(Object.keys(USE) as Eng[]).map((k) => ({ value: k, label: USE[k][0] }))]} /></div>
        <div className="w-48"><Select value={sort} onChange={setSort} ariaLabel="Order" options={(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((k) => ({ value: k, label: SORTS[k] }))} /></div>
      </Toolbar>
      <Load q={q} what="The usage figures">{(d) => {
        const live = d.rows.filter((r) => r.engagement !== 'INACTIVE'), rows = d.rows.filter((r) => !eng || r.engagement === eng).sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : b[sort] - a[sort])), over = `in ${d.days} days`
        return (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi label="In daily use" value={live.filter((r) => r.engagement === 'ACTIVE').length} sub={`of ${live.length} open accounts`} onClick={() => set('use', 'ACTIVE', '')} />
              <Kpi label="Gone quiet or not started" value={d.dormant} sub="nothing recorded for 14 days" tone={d.dormant ? 'warn' : 'plain'} onClick={() => set('use', 'DORMANT', '')} />
              <Kpi label="Visits" value={live.reduce((a, r) => a + r.visits, 0).toLocaleString('en-IN')} sub={over} />
              <Kpi label="Billed by hospitals" value={rupees(live.reduce((a, r) => a + r.billedPaise, 0))} sub={over} />
            </div>
            {rows.length === 0 ? <Empty>No hospital matches.</Empty> : (
              <Table label="Hospitals by use" minWidth={860} head={['Hospital', 'Use', { label: 'Patients', right: true }, { label: 'Visits', right: true }, { label: 'Billed', right: true }, { label: 'Staff this week', right: true }, { label: 'Errors today', right: true }, 'Last activity']}>
                {rows.map((r) => (
                  <tr key={r.id}><td><Link to={`/hospitals/${r.id}?tab=usage`} className="font-semibold text-brand-700 hover:underline">{r.name}</Link><span className="block text-xs text-muted">{KIND[r.kind] ?? r.kind} · {PLAN[r.planCode]}</span></td>
                    <td>{r.lastActivityAt || r.engagement === 'INACTIVE' ? <Pill className={USE[r.engagement][1]}>{USE[r.engagement][0]}</Pill> : <Pill className="bg-sky-100 text-sky-800">Not started yet</Pill>}</td><td className={numCls}>{r.patients.toLocaleString('en-IN')}</td><td className={numCls}>{r.visits.toLocaleString('en-IN')}</td><td className={numCls}>{rupees(r.billedPaise)}</td><td className={numCls}>{r.activeStaff7d}</td>
                    <td className={numCls}>{r.errors24h > 0 ? <Link className="font-semibold text-red-600 hover:underline" to={`/logs?level=ERROR&tenantId=${r.id}`}>{r.errors24h}</Link> : 0}</td><td className="whitespace-nowrap text-muted">{r.lastActivityAt ? fmtDate(r.lastActivityAt) : 'Never'}</td></tr>
                ))}
              </Table>
            )}
            <div className="grid gap-5 lg:grid-cols-2">
              <Panel title="New hospitals each week"><Bars items={d.signupsByWeek.map((w) => ({ label: new Date(`${w.weekEnding.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'numeric' }), value: w.signups }))} height={140} /></Panel>
              <Panel title="By type"><ul className="divide-y divide-line text-sm">{Object.entries(d.byKind).map(([k, n]) => <li key={k} className="flex justify-between py-2.5"><span>{KIND[k] ?? k}</span><b className="tabular-nums">{n}</b></li>)}</ul></Panel>
            </div>
          </div>
        )
      }}</Load>
    </div>
  )
}
