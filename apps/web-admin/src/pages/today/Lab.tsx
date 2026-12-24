import { AlertTriangle, ClipboardCheck, FlaskConical, TestTube } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import ButtonLink from '../../components/ButtonLink'
import { Kpi, Panel } from '../../components/charts'
import { Load, Tabs } from '../../components/States'
import { useNow, useWork } from '../../lib/today'
import { waited } from '../../lib/workspace'
import { Columns, Figures, More, Rows } from './parts'

const STEP = { ORDERED: { tab: 'Samples to take', act: 'Take the sample', since: 'Ordered' }, COLLECTED: { tab: 'Results to enter', act: 'Enter the results', since: 'Sample taken' }, RESULTED: { tab: 'To check and release', act: 'Check and release', since: 'Ordered' } } as const
type Step = keyof typeof STEP

/** The laboratory's worklist: each order at the step it is waiting at, the longest wait first. A person sees the steps that are theirs to do. */
export default function LabToday() {
  const { can } = useAuth(), work = useWork(), now = useNow(work.data?.now), nav = useNavigate()
  const steps: Step[] = [...(can('lab:write') ? ['ORDERED', 'COLLECTED'] as const : []), ...(can('lab:verify') ? ['RESULTED'] as const : [])]
  const [step, setStep] = useState<Step | null>(null)
  return (
    <Columns>
      <Load q={work} what="The laboratory’s work">{(w) => {
        const l = w.lab!, n = { ORDERED: l.collect, COLLECTED: l.enter, RESULTED: l.verify }
        const at = step ?? steps.find((s) => n[s] > 0) ?? steps[0]!, rows = l.orders.filter((o) => o.status === at)
        return (
          <>
            <Figures>
              <Kpi label="Samples to take" value={l.collect} icon={<TestTube size={16} />} sub="patients waiting" />
              <Kpi label="Results to enter" value={l.enter} icon={<FlaskConical size={16} />} sub="samples in the lab" />
              <Kpi label="To check and release" value={l.verify} icon={<ClipboardCheck size={16} />} tone={can('lab:verify') && l.verify ? 'warn' : 'plain'} sub="reports not yet out" />
              {l.critical !== null && <Kpi label="Critical results" value={l.critical} icon={<AlertTriangle size={16} />} tone={l.critical ? 'alert' : 'plain'} sub="nobody has confirmed them" onClick={() => nav('/lab?tab=alerts')} />}
            </Figures>
            <Panel title={steps.length === 1 ? STEP[at].tab : undefined} action={steps.length === 1 ? <More to="/lab">All orders</More> : undefined}>
              {steps.length > 1 && <div className="-mt-2 mb-2"><Tabs value={at} onChange={setStep} tabs={steps.map((s) => ({ key: s, label: STEP[s].tab, count: n[s] }))} /></div>}
              <Rows n={rows.length} empty={at === 'ORDERED' ? 'No sample is waiting to be taken.' : at === 'COLLECTED' ? 'No sample is waiting for results.' : 'No report is waiting to be checked.'}>{rows.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                  <span className="min-w-48 flex-1"><Link to={`/lab?order=${o.id}`} className="rounded text-sm font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{o.patient.fullName}</Link><span className="ml-2 text-xs text-muted">{o.orderNo}</span><span className="block text-xs text-muted">{o.tests.slice(0, 3).join(', ')}{o.tests.length > 3 ? ` and ${o.tests.length - 3} more` : ''}</span></span>
                  <span className="text-xs text-muted">{STEP[at].since} {waited((at === 'COLLECTED' && o.collectedAt) || o.createdAt, now).replace(/^(?!just now)(.*)$/, '$1 ago')}</span>
                  <ButtonLink to={`/lab?order=${o.id}`} size="sm">{STEP[at].act}</ButtonLink>
                </li>
              ))}</Rows>
              {n[at] > rows.length && <p className="border-t border-line pt-3 text-xs text-muted">{n[at] - rows.length} more. <More to="/lab">All orders</More></p>}
            </Panel>
          </>
        )
      }}</Load>
    </Columns>
  )
}
