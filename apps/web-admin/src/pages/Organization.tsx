import { Kpi, numCls, PageHeader, Table, Toolbar } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import Period, { usePeriod } from '../components/Period'
import { Load } from '../components/States'
import { api } from '../lib/api'
import { rupees } from '../lib/format'

interface Row { id: string; code: string; name: string; visits: number; noShowPercent: number | null; bills: number | null; billedPaise: number | null; collectedPaise: number | null; duePaise: number | null }

/** Branches side by side, for a group with more than one. People are under Staff, and the branches themselves are set up under Settings. */
export default function Organization() {
  const { me, can, setBranchId } = useAuth(), nav = useNavigate(), period = usePeriod('month'), { from, to } = period
  const several = (me?.branches.length ?? 0) > 1
  const q = useQuery({ queryKey: ['organization', from, to], queryFn: () => api<{ branches: Row[] }>(`/analytics/organization?from=${from}&to=${to}`), enabled: several })
  if (me && !several) return <Navigate to="/staff" replace />
  const open = (id: string, path: string) => { setBranchId(id); nav(path) }
  return (
    <div className="pb-6">
      <PageHeader title="Branches" sub="How each branch is doing, side by side." />
      <Toolbar><Period p={period} /></Toolbar>
      <Load q={q} what="The branches">{({ branches }) => { const money = branches.every((b) => b.billedPaise !== null), sum = (k: 'visits' | 'billedPaise' | 'collectedPaise' | 'duePaise') => branches.reduce((a, b) => a + (b[k] ?? 0), 0); return (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Visits" value={sum('visits')} sub={`in ${branches.length} branches`} />
            {money && <><Kpi label="Billed" value={rupees(sum('billedPaise'))} sub="in these dates" /><Kpi label="Collected" value={rupees(sum('collectedPaise'))} sub="less money given back" /><Kpi label="Still owed" value={rupees(sum('duePaise'))} sub="today, on every open bill" /></>}
          </div>
          <Table label="Branches" minWidth={money ? 660 : 420} dense head={['Branch', { label: 'Visits', right: true }, { label: 'No-shows', right: true }, ...(money ? [{ label: 'Billed', right: true }, { label: 'Collected', right: true }, { label: 'Owed today', right: true }] : [])]}>
            {branches.map((b) => (
              <tr key={b.id}>
                <td className="px-4 py-3">{can('reports:read') ? <button type="button" className="text-left font-semibold text-brand-700 hover:underline" onClick={() => open(b.id, `/reports?period=custom&from=${from}&to=${to}`)}>{b.name}</button> : <span className="font-semibold">{b.name}</span>}<span className="block text-xs text-muted">{b.code}</span></td>
                <td className={numCls}>{b.visits}</td><td className={numCls}>{b.noShowPercent === null ? '–' : `${b.noShowPercent}%`}</td>
                {money && <><td className={numCls}>{rupees(b.billedPaise!)}</td><td className={numCls}>{rupees(b.collectedPaise!)}</td><td className={numCls}>{rupees(b.duePaise!)}</td></>}
              </tr>
            ))}
          </Table>
          <p className="mt-2 text-xs text-muted">Choose a branch to open its report. That also switches you to the branch.</p>
        </>
      ) }}</Load>
    </div>
  )
}
