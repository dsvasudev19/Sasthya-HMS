import { useQuery } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../../auth'
import { Empty, Load, Notice, Tabs } from '../../../components/States'
import { Button, Field, inputCls, numCls, PageHeader, rowCls, Table } from '../../../components/ui'
import { api } from '../../../lib/api'
import { rupees } from '../../../lib/format'
import { fmtDate, FormModal, useSave, useTab } from '../kit'
import People from './People'
import Rates, { useRates } from './Rates'
import { month, RunPill } from './shared'

interface RunRow { id: string; period: string; kind: 'MONTHLY' | 'FINAL'; status: string; people: number; name: string | null; netPaise: number; paidOn: string | null; sentBackReason: string | null; cancelReason: string | null }
export default function Payroll() {
  const { can, canStart } = useAuth(), [tab, setTab] = useTab(['runs', 'people', 'rates'] as const), [open, setOpen] = useState(false), rates = useRates()
  const none = rates.data && !rates.data.rules.length
  return (
    <div className="pb-6">
      <PageHeader title="Payroll" sub="Prepared by one person, approved by another, then fixed.">{tab === 'runs' && can('payroll:write') && canStart('payroll') && !none && <Button onClick={() => setOpen(true)}><Plus size={16} /> Start a month</Button>}</PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'runs', label: 'Months' }, { key: 'people', label: 'People and salaries' }, { key: 'rates', label: 'Pay parts and rates' }]} />
      <div className="mt-5 space-y-5">
        {none && tab !== 'rates' && <Notice title="Start with the rates">Your accountant checks the pay parts, provident fund, ESI, profession tax and income tax figures once, before the first payroll. <button className="font-semibold underline underline-offset-2" onClick={() => setTab('rates')}>Check the rates</button></Notice>}
        {tab === 'runs' ? <Runs /> : tab === 'people' ? <People /> : <Rates />}
      </div>
      {open && <StartMonth onClose={() => setOpen(false)} />}
    </div>
  )
}

function Runs() {
  const go = useNavigate(), q = useQuery({ queryKey: ['payroll', 'runs'], queryFn: () => api<RunRow[]>('/payroll/runs') })
  return <Load q={q} what="The payrolls">{(rows) => (
    <Table label="Payrolls" minWidth={680} head={['Month', 'State', { label: 'People', right: true }, { label: 'Net pay', right: true }, 'Paid on']} empty={!rows.length && <Empty>No payroll yet.</Empty>}>
      {rows.map((r) => <tr key={r.id} className={rowCls} onClick={() => go(`/payroll/runs/${r.id}`)}><td><Link to={`/payroll/runs/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-brand-700 hover:underline">{month(r.period)}</Link>{r.kind === 'FINAL' && <span className="block text-xs text-muted">Final settlement, {r.name}</span>}</td><td><RunPill status={r.status} />{(r.status === 'DRAFT' ? r.sentBackReason : r.cancelReason) && <span className="mt-1 block max-w-64 text-xs text-muted">{r.status === 'DRAFT' ? `Sent back: ${r.sentBackReason}` : r.cancelReason}</span>}</td><td className={numCls}>{r.people}</td><td className={numCls}>{rupees(r.netPaise)}</td><td>{r.paidOn ? fmtDate(r.paidOn) : '-'}</td></tr>)}
    </Table>
  )}</Load>
}

function StartMonth({ onClose }: { onClose: () => void }) {
  const go = useNavigate(), now = istDate().slice(0, 7), [period, setPeriod] = useState(now)
  const save = useSave<void, { id: string }>({ path: '/payroll/runs', body: () => ({ period }), keys: ['payroll'], done: (r) => go(`/payroll/runs/${r.id}`) })
  return (
    <FormModal title="Start a month" dirty={false} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={/^\d{4}-\d{2}$/.test(period)} action="Work it out">
      <Field label="Month" hint="Days are taken from attendance, the roster and approved leave. You can correct them before anybody approves."><input type="month" className={inputCls} max={now} value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
      {period === now && <Notice>This month is not over. Days still to come count as paid, so work it out again at the end.</Notice>}
    </FormModal>
  )
}
