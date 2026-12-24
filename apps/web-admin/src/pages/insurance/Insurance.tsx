import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Loading, LoadError, Pill, Tabs } from '../../components/States'
import { Button, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { fmtDay, STAGES, STATUS_LABEL, STATUS_TONE, type ClaimRow, type Payer, type Stage } from '../../lib/payers'
import Companies from './Companies'
import NewClaim from './NewClaim'
import Payers from './Payers'
import Payments from './Payments'

interface PayerStat { id: string; name: string; creditDays: number; claims: number; receivablePaise: number; overduePaise: number; withPayerPaise: number; ageing: { d30: number; d60: number; d90: number; older: number }; rejectionPct: number; avgPreauthHours: number | null; avgDaysToDecide: number | null; avgDaysToSettle: number | null }
interface Summary { openClaims: number; receivablePaise: number; overduePaise: number; settledPaise: number; tdsPaise: number; disallowedPaise: number; undecidedPaise: number; unmatchedPaise: number; overdueQueries: number; stages: Partial<Record<Stage, number>>; payers: PayerStat[] }
type Tab = 'work' | 'payments' | 'companies' | 'ageing' | 'payers'
const TABS: { key: Tab; label: string }[] = [{ key: 'work', label: 'Claims' }, { key: 'payments', label: 'Payments' }, { key: 'companies', label: 'Companies' }, { key: 'ageing', label: 'What insurers owe' }, { key: 'payers', label: 'Insurers and TPAs' }]
const nil = (v: number) => (v ? rupees(v) : '-')

function Worklist({ counts, stage, setStage }: { counts?: Partial<Record<Stage, number>>; stage: Stage | 'all'; setStage: (s: Stage | 'all') => void }) {
  const go = useNavigate()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [payerId, setPayerId] = useState('')
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t) }, [q])
  const payers = useQuery({ queryKey: ['payers'], queryFn: () => api<Payer[]>('/insurance/payers') })
  const list = useQuery({ queryKey: ['claims', stage, dq, payerId], queryFn: () => api<ClaimRow[]>(`/insurance/claims?${new URLSearchParams({ ...(stage === 'all' ? {} : { stage }), ...(dq ? { q: dq } : {}), ...(payerId ? { payerId } : {}) })}`) })
  const s = STAGES.find((x) => x.key === stage)
  return (
    <div className="grid gap-5 lg:grid-cols-[15rem_1fr]">
      <nav aria-label="Claims by step" className="flex flex-wrap gap-1.5 lg:flex-col lg:flex-nowrap">
        {[...STAGES, { key: 'all' as const, label: 'All claims', alert: false }].map((x) => {
          const n = x.key === 'all' ? undefined : counts?.[x.key] ?? 0
          return <button key={x.key} aria-current={stage === x.key} onClick={() => setStage(x.key)} className={clsx('flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium outline-none transition focus-visible:ring-4 focus-visible:ring-brand-100', stage === x.key ? 'bg-brand-700 text-white' : 'hover:bg-surface')}><span className="flex-1 whitespace-nowrap">{x.label}</span>{n !== undefined && <span className={clsx('rounded-full px-2 py-0.5 text-xs font-semibold', stage === x.key ? 'bg-white/20' : n > 0 && x.alert ? 'bg-amber-100 text-amber-800' : 'bg-surface text-muted ring-1 ring-line')}>{n}</span>}</button>
        })}
      </nav>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap gap-2"><input aria-label="Search claims" className={`${inputCls} max-w-xs`} placeholder="Claim number, patient" value={q} onChange={(e) => setQ(e.target.value)} /><div className="w-56"><Select ariaLabel="Insurer" value={payerId} onChange={setPayerId} options={[{ value: '', label: 'Every insurer' }, ...(payers.data ?? []).filter((p) => p.kind !== 'CORPORATE').map((p) => ({ value: p.id, label: p.name }))]} /></div></div>
        {list.isLoading ? <Loading rows={5} /> : list.error ? <LoadError what="Claims" error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <Empty>{dq || payerId ? 'No claim matches.' : s?.empty ?? 'No claim has been raised yet.'}</Empty> : (
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[700px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Claim', 'Patient', 'Insurer', 'Where it stands', 'Amount', 'Age'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{list.data.map((c) => (
              <tr key={c.id} className="cursor-pointer hover:bg-surface/60" onClick={() => go(`/insurance/claims/${c.id}`)}>
                <td className="px-4 py-3"><button className="font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-300" onClick={(e) => { e.stopPropagation(); go(`/insurance/claims/${c.id}`) }}>{c.claimNo}</button><p className="text-xs text-muted">{c.kind === 'CASHLESS' ? 'Cashless' : 'Reimbursement'}</p></td>
                <td className="px-4 py-3">{c.patient.fullName}<p className="text-xs text-muted">{c.patient.patientNo}</p></td>
                <td className="px-4 py-3">{c.payer.name}</td>
                <td className="px-4 py-3"><Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill>{c.query && <p className={clsx('mt-1 max-w-56 truncate text-xs', c.query.overdue ? 'font-semibold text-red-600' : 'text-muted')} title={c.query.question}>{c.query.dueOn ? `${c.query.overdue ? 'Was due' : 'Due'} ${fmtDay(c.query.dueOn)}: ` : ''}{c.query.question}</p>}{c.undecidedPaise > 0 && <p className="mt-1 text-xs text-amber-800">{rupees(c.undecidedPaise)} to decide</p>}</td>
                <td className="px-4 py-3 font-semibold">{rupees(c.outstandingPaise || c.claimedPaise || c.preauthRequestedPaise)}<p className="text-xs font-normal text-muted">{c.outstandingPaise ? 'due to you' : c.claimedPaise ? 'claimed' : 'asked'}</p></td>
                <td className="px-4 py-3 text-muted">{c.ageDays === 0 ? 'Today' : `${c.ageDays} day${c.ageDays > 1 ? 's' : ''}`}</td>
              </tr>))}</tbody></table></div>
        )}
      </div>
    </div>
  )
}

function Ageing({ rows }: { rows: PayerStat[] }) {
  if (!rows.length) return <Empty>Once claims are raised, this shows what each insurer owes and how quickly they pay.</Empty>
  return (
    <div className="space-y-6">
      <section><h2 className="mb-2 text-sm font-semibold">Approved and not yet paid, by days since the claim was sent</h2>
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[760px] text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Insurer', 'Up to 30', '31 to 60', '61 to 90', 'Over 90', 'Total owed', 'Past credit days', 'Being decided'].map((h, i) => <th key={h} className={clsx('px-4 py-3', i ? 'text-right' : 'text-left')}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line text-right">{rows.map((p) => <tr key={p.id}><td className="px-4 py-3 text-left font-semibold">{p.name}<p className="text-xs font-normal text-muted">pays in {p.creditDays} days</p></td><td className="px-4">{nil(p.ageing.d30)}</td><td className="px-4">{nil(p.ageing.d60)}</td><td className="px-4">{nil(p.ageing.d90)}</td><td className="px-4">{nil(p.ageing.older)}</td><td className="px-4 font-bold">{nil(p.receivablePaise)}</td><td className={clsx('px-4', p.overduePaise > 0 && 'font-semibold text-red-600')}>{nil(p.overduePaise)}</td><td className="px-4 text-muted">{nil(p.withPayerPaise)}</td></tr>)}</tbody></table></div></section>
      <section><h2 className="mb-2 text-sm font-semibold">How quickly they answer</h2>
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[640px] text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Insurer', 'Claims', 'Pre-auth answer', 'Claim decision', 'Money in full', 'Rejected'].map((h, i) => <th key={h} className={clsx('px-4 py-3', i ? 'text-right' : 'text-left')}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line text-right">{rows.map((p) => <tr key={p.id}><td className="px-4 py-3 text-left font-semibold">{p.name}</td><td className="px-4">{p.claims}</td><td className="px-4">{p.avgPreauthHours === null ? '-' : `${p.avgPreauthHours} hours`}</td><td className="px-4">{p.avgDaysToDecide === null ? '-' : `${p.avgDaysToDecide} days`}</td><td className="px-4">{p.avgDaysToSettle === null ? '-' : `${p.avgDaysToSettle} days`}</td><td className="px-4">{p.rejectionPct}%</td></tr>)}</tbody></table></div><p className="mt-1 text-xs text-muted">Averages, from the times recorded here.</p></section>
    </div>
  )
}

export default function Insurance() {
  const { can, canStart } = useAuth()
  const [params, setParams] = useSearchParams()
  const [adding, setAdding] = useState(false)
  const tab = TABS.find((t) => t.key === params.get('tab'))?.key ?? 'work'
  const stage = STAGES.find((x) => x.key === params.get('stage'))?.key
  const s = useQuery({ queryKey: ['ins-summary'], queryFn: () => api<Summary>('/insurance/summary') })
  const first = STAGES.find((x) => x.alert && (s.data?.stages[x.key] ?? 0) > 0)?.key ?? STAGES.find((x) => (s.data?.stages[x.key] ?? 0) > 0)?.key ?? 'preauth'
  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-center gap-3"><div className="mr-auto"><h1 className="text-2xl font-bold tracking-tight">Insurance and company credit</h1><p className="text-sm text-muted">Pre-authorisations, claims, company bills and what is owed to you.</p></div>
        {can('insurance:write') && canStart('insurance') && <Button onClick={() => setAdding(true)}><Plus size={16} /> New claim</Button>}</div>
      {s.isLoading ? <Loading rows={1} /> : s.error ? <LoadError what="The summary" error={s.error} onRetry={() => void s.refetch()} /> : s.data && <div className="grid grid-cols-2 gap-3 xl:grid-cols-4"><Kpi label="Insurers owe you" value={rupees(s.data.receivablePaise)} tone="good" sub={`${s.data.openClaims} claims open`} /><Kpi label="Past their credit days" value={rupees(s.data.overduePaise)} tone={s.data.overduePaise ? 'alert' : 'plain'} /><Kpi label="Refused, to decide" value={rupees(s.data.undecidedPaise)} tone={s.data.undecidedPaise ? 'alert' : 'plain'} sub="patient, write-off or appeal" /><Kpi label="Received, not matched" value={rupees(s.data.unmatchedPaise)} tone={s.data.unmatchedPaise ? 'alert' : 'plain'} sub={`${rupees(s.data.settledPaise)} matched so far`} /></div>}
      {!!s.data?.overdueQueries && <button onClick={() => setParams({ stage: 'queries' })} className="w-full rounded-2xl bg-amber-50 px-4 py-3 text-left text-sm font-semibold text-amber-900 ring-1 ring-amber-200 outline-none focus-visible:ring-4 focus-visible:ring-amber-300">{s.data.overdueQueries} insurer {s.data.overdueQueries > 1 ? 'queries are' : 'query is'} past the reply date. Answer now.</button>}
      <Tabs value={tab} onChange={(t) => setParams(t === 'work' ? {} : { tab: t })} tabs={TABS} />
      {tab === 'work' && (stage || !s.isLoading) && <Worklist counts={s.data?.stages} stage={params.get('stage') === 'all' ? 'all' : stage ?? first} setStage={(x) => setParams({ stage: x })} />}
      {tab === 'payments' && <Payments />}
      {tab === 'companies' && <Companies />}
      {tab === 'ageing' && s.data && <Ageing rows={s.data.payers} />}
      {tab === 'payers' && <Payers />}
      {adding && <NewClaim onClose={() => setAdding(false)} />}
    </div>
  )
}
