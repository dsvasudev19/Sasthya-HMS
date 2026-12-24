import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { Kpi, Panel } from '../../components/charts'
import { Load } from '../../components/States'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { STAGES, type Stage } from '../../lib/payers'
import { Columns, Figures } from './parts'

/** The insurance desk: every claim at the step it is waiting at. */
export default function InsuranceToday() {
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['ins-summary'], queryFn: () => api<{ openClaims: number; receivablePaise: number; overduePaise: number; overdueQueries: number; stages: Partial<Record<Stage, number>> }>('/insurance/summary'), refetchInterval: 60_000 })
  return (
    <Columns>
      <Load q={q} what="The claims">{(s) => (
        <>
          <Figures>
            <Kpi label="Open claims" value={s.openClaims} /><Kpi label="Replies past their date" value={s.overdueQueries} tone={s.overdueQueries ? 'alert' : 'plain'} onClick={() => nav('/insurance?stage=queries')} />
            <Kpi label="Insurers owe" value={rupees(s.receivablePaise)} /><Kpi label="Overdue" value={rupees(s.overduePaise)} tone={s.overduePaise ? 'warn' : 'plain'} />
          </Figures>
          <Panel title="Claims by step"><ul className="-my-1 divide-y divide-line">{STAGES.filter((x) => x.key !== 'done').map((x) => { const n = s.stages[x.key] ?? 0; return (
            <li key={x.key}><Link to={`/insurance?stage=${x.key}`} className="flex items-center gap-3 rounded-lg px-2 py-3 text-sm outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><span className="flex-1 font-medium">{x.label}</span><b className={x.alert && n ? 'text-amber-700' : n ? '' : 'font-normal text-muted'}>{n}</b><ChevronRight size={15} className="text-muted" /></Link></li>
          ) })}</ul></Panel>
        </>
      )}</Load>
    </Columns>
  )
}
