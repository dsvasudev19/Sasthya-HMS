import { Empty, Kpi, Load, Notice, numCls, PageHeader, Panel, Pill, Table } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { daysTo, fmtDate, many, rupees } from '../lib/format'
import { STATUS, type Status } from '../lib/words'

interface Overview {
  tenants: { total: number; trial: number; active: number; suspended: number; closed: number }
  byPlan: Record<string, number>; mrrPaise: number; offers: { hospitals: number; listPaise: number; toDecide: number }; patients: number; month: string; patientsAddedThisMonth: number; messagesThisMonth: number
  outstanding: { count: number; paise: number; overdue: number }
  overdueHospitals: { id: string; name: string; status: Status; bills: number; paise: number; since: string; locksOn: string | null }[]
  trialsEndingSoon: { id: string; name: string; trialEndsAt: string }[]
}

/** What needs a call today, and how the service is doing. Every figure opens the list behind it. */
export default function OverviewPage() {
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/platform/overview') })
  return (
    <div>
      <PageHeader title="Overview" sub="Who to call today, and how the service is doing." />
      <Load q={q} what="The overview">{(d) => (
        <div className="space-y-6">
          {d.offers.toDecide > 0 && <Notice title={`${many(d.offers.toDecide, 'lower price', 'lower prices')} to decide on`}>Money was paid ahead, or an invoice is missing. <Link className="font-semibold underline" to="/offers">Open the offers</Link></Notice>}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Active accounts" value={d.tenants.active} sub={`${d.byPlan['STARTER'] ?? 0} Starter, ${d.byPlan['UNLIMITED'] ?? 0} Unlimited, ${d.byPlan['PAY_PER_PATIENT'] ?? 0} per patient`} onClick={() => nav('/hospitals?status=ACTIVE')} />
            <Kpi label="On trial" value={d.tenants.trial} sub={d.trialsEndingSoon.length ? `${d.trialsEndingSoon.length} ending within a week` : 'none ending within a week'} onClick={() => nav('/hospitals?status=TRIAL')} />
            <Kpi label="Read-only" value={d.tenants.suspended} sub="cannot start new work" tone={d.tenants.suspended ? 'warn' : 'plain'} onClick={() => nav('/hospitals?status=SUSPENDED')} />
            <Kpi label="To be paid to us" value={rupees(d.outstanding.paise)} sub={d.outstanding.overdue ? `${many(d.outstanding.overdue, 'invoice')} overdue` : many(d.outstanding.count, 'invoice')} tone={d.outstanding.overdue ? 'warn' : 'plain'} onClick={() => nav('/invoices')} />
            <Kpi label="Monthly fees" value={rupees(d.mrrPaise)} sub={d.offers.hospitals ? `before GST. ${many(d.offers.hospitals, 'account')} on a lower price; ${rupees(d.offers.listPaise)} at normal prices` : 'active accounts, before GST'} onClick={d.offers.hospitals ? () => nav('/offers') : undefined} />
            <Kpi label="Patients on record" value={d.patients.toLocaleString('en-IN')} sub={`${d.patientsAddedThisMonth.toLocaleString('en-IN')} added this month`} />
            <Kpi label="Messages this month" value={d.messagesThisMonth.toLocaleString('en-IN')} sub="SMS and WhatsApp" />
          </div>
          <div className="grid items-start gap-5 xl:grid-cols-2">
            <Panel title="Overdue payments">
              {d.overdueHospitals.length === 0 ? <Empty>No hospital has an overdue invoice.</Empty> : (
                <Table label="Overdue payments" minWidth={440} dense head={['Hospital', { label: 'Owes', right: true }, 'What happens next']}>
                  {d.overdueHospitals.map((h) => (
                    <tr key={h.id}><td className="px-4 py-3"><Link className="font-semibold text-brand-700 hover:underline" to={`/hospitals/${h.id}`}>{h.name}</Link><span className="block text-xs text-muted">since {fmtDate(h.since)}</span></td>
                      <td className={`${numCls} px-4 py-3`}>{rupees(h.paise)}<span className="block text-xs text-muted">{many(h.bills, 'invoice')}</span></td>
                      <td className="px-4 py-3">{h.locksOn ? <>Read-only from {fmtDate(h.locksOn)}</> : STATUS[h.status] && <Pill className={STATUS[h.status].cls}>{STATUS[h.status].label}</Pill>}</td></tr>
                  ))}
                </Table>
              )}
            </Panel>
            <Panel title="Trials ending within a week">
              {d.trialsEndingSoon.length === 0 ? <Empty>No trial ends within a week.</Empty> : (
                <ul className="divide-y divide-line text-sm">{d.trialsEndingSoon.map((t) => { const n = daysTo(t.trialEndsAt); return <li key={t.id} className="flex items-center justify-between gap-3 py-3"><Link className="font-semibold text-brand-700 hover:underline" to={`/hospitals/${t.id}`}>{t.name}</Link><span className="text-right text-muted">{fmtDate(t.trialEndsAt)}<span className="block text-xs">{n < 0 ? 'over' : n === 0 ? 'today' : `in ${many(n, 'day')}`}</span></span></li> })}</ul>
              )}
            </Panel>
          </div>
        </div>
      )}</Load>
    </div>
  )
}
