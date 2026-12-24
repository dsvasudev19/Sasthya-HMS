import { PageHeader, SearchBox, Table, numCls, rowCls } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Loading, LoadError, Pill, Tabs } from '../../components/States'
import { Button } from '../../components/ui'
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
        <div className="flex flex-wrap gap-2"><SearchBox label="Find a claim" placeholder="Claim number or patient" value={q} onChange={setQ} className="w-72 max-sm:w-full" /><div className="w-56"><Select ariaLabel="Insurer" value={payerId} onChange={setPayerId} options={[{ value: '', label: 'Every insurer' }, ...(payers.data ?? []).filter((p) => p.kind !== 'CORPORATE').map((p) => ({ value: p.id, label: p.name }))]} /></div></div>
        {list.isLoading ? <Loading /> : list.error ? <LoadError what="Claims" error={list.error} retry={() => void list.refetch()} /> : !list.data?.length ? <Empty>{dq || payerId ? 'No claim matches.' : s?.empty ?? 'No claim has been raised yet.'}</Empty> : (
          <Table label="Claims" minWidth={700} head={['Claim', 'Patient', 'Insurer', 'Where it stands', { label: 'Amount', right: true }, { label: 'Age', right: true }]}>{list.data.map((c) => (
              <tr key={c.id} className={rowCls} onClick={() => go(`/insurance/claims/${c.id}`)}>
                <td><button className="font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-300" onClick={(e) => { e.stopPropagation(); go(`/insurance/claims/${c.id}`) }}>{c.claimNo}</button><p className="text-xs text-muted">{c.kind === 'CASHLESS' ? 'Cashless' : 'Reimbursement'}</p></td>
                <td>{c.patient.fullName}<p className="text-xs text-muted">{c.patient.patientNo}</p></td>
                <td>{c.payer.name}</td>
                <td><Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill>{c.query && <p className={clsx('mt-1 max-w-56 truncate text-xs', c.query.overdue ? 'font-semibold text-red-600' : 'text-muted')} title={c.query.question}>{c.query.dueOn ? `${c.query.overdue ? 'Was due' : 'Due'} ${fmtDay(c.query.dueOn)}: ` : ''}{c.query.question}</p>}{c.undecidedPaise > 0 && <p className="mt-1 text-xs text-amber-800">{rupees(c.undecidedPaise)} to decide</p>}</td>
                <td className={`${numCls} font-semibold`}>{rupees(c.outstandingPaise || c.claimedPaise || c.preauthRequestedPaise)}<p className="text-xs font-normal text-muted">{c.outstandingPaise ? 'due to you' : c.claimedPaise ? 'claimed' : 'asked'}</p></td>
                <td className="text-muted">{c.ageDays === 0 ? 'Today' : `${c.ageDays} day${c.ageDays > 1 ? 's' : ''}`}</td>
              </tr>))}</Table>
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
        <Table label="What insurers owe, by age" minWidth={760} head={['Insurer', { label: 'Up to 30', right: true }, { label: '31 to 60', right: true }, { label: '61 to 90', right: true }, { label: 'Over 90', right: true }, { label: 'Total owed', right: true }, { label: 'Past credit days', right: true }, { label: 'Being decided', right: true }]}>{rows.map((p) => <tr key={p.id}><td className="font-medium">{p.name}<p className="text-xs font-normal text-muted">pays in {p.creditDays} days</p></td><td className={numCls}>{nil(p.ageing.d30)}</td><td className={numCls}>{nil(p.ageing.d60)}</td><td className={numCls}>{nil(p.ageing.d90)}</td><td className={numCls}>{nil(p.ageing.older)}</td><td className={`${numCls} font-bold`}>{nil(p.receivablePaise)}</td><td className={clsx(numCls, p.overduePaise > 0 && 'font-semibold text-red-700')}>{nil(p.overduePaise)}</td><td className={`${numCls} text-muted`}>{nil(p.withPayerPaise)}</td></tr>)}</Table></section>
      <section><h2 className="mb-2 text-sm font-semibold">How quickly they answer</h2>
        <Table label="How quickly insurers answer" minWidth={640} head={['Insurer', { label: 'Claims', right: true }, { label: 'Pre-auth answer', right: true }, { label: 'Claim decision', right: true }, { label: 'Money in full', right: true }, { label: 'Rejected', right: true }]}>{rows.map((p) => <tr key={p.id}><td className="font-medium">{p.name}</td><td className={numCls}>{p.claims}</td><td className={numCls}>{p.avgPreauthHours === null ? '-' : `${p.avgPreauthHours} hours`}</td><td className={numCls}>{p.avgDaysToDecide === null ? '-' : `${p.avgDaysToDecide} days`}</td><td className={numCls}>{p.avgDaysToSettle === null ? '-' : `${p.avgDaysToSettle} days`}</td><td className={numCls}>{p.rejectionPct}%</td></tr>)}</Table><p className="mt-1 text-xs text-muted">Averages, from the times recorded here.</p></section>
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
      <PageHeader title="Insurance and company credit" sub="Pre-authorisations, claims, company bills and what is owed to you.">
        {can('insurance:write') && canStart('insurance') && <Button onClick={() => setAdding(true)}><Plus size={16} /> New claim</Button>}</PageHeader>
      {s.isLoading ? <Loading /> : s.error ? <LoadError what="The summary" error={s.error} retry={() => void s.refetch()} /> : s.data && <div className="grid grid-cols-2 gap-3 xl:grid-cols-4"><Kpi label="Insurers owe you" value={rupees(s.data.receivablePaise)} sub={`${s.data.openClaims} ${s.data.openClaims === 1 ? 'claim' : 'claims'} open`} /><Kpi label="Past their credit days" value={rupees(s.data.overduePaise)} tone={s.data.overduePaise ? 'alert' : 'plain'} /><Kpi label="Refused, to decide" value={rupees(s.data.undecidedPaise)} tone={s.data.undecidedPaise ? 'warn' : 'plain'} sub="patient, write-off or appeal" /><Kpi label="Received, not matched" value={rupees(s.data.unmatchedPaise)} tone={s.data.unmatchedPaise ? 'warn' : 'plain'} sub={`${rupees(s.data.settledPaise)} matched so far`} /></div>}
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
