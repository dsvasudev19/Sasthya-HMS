import { Kpi, LineChart, numCls, PageHeader, Panel, Problem, Table } from '@hms/ui-web'
import { istDate } from '@hms/contracts'
import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, BellRing, ChevronRight, Eye, Printer } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import EveningSummary from '../components/EveningSummary'
import Select from '../components/Select'
import { Load } from '../components/States'
import { Button } from '../components/ui'
import { canOpen } from '../lib/access'
import { api, openFile } from '../lib/api'
import { BILL_SOURCE, fmtDate, rupees, shortRupees } from '../lib/format'

interface Overview {
  asOf: string; month: string; from: string; to: string; running: boolean; comparedWith: { from: string; to: string }
  kpis: { billedPaise: number; bills: number; billedChangePct: number | null; collectedPaise: number; collectedChangePct: number | null; refundedPaise: number; settledPercent: number | null; collectionTargetPercent: number | null; visits: number; completedVisits: number; visitsChangePct: number | null; noShows: number; noShowPercent: number | null; newPatients: number; newPatientsChangePct: number | null }
  dues: { bills: number; patientsPaise: number; companiesPaise: number; overMonth: { bills: number; paise: number } }
  stock: { valuePaise: number; expiringPaise: number; expiringBatches: number; expiredPaise: number; expiredBatches: number; batchesWithoutCost: number }
  inpatient: { beds: number; occupied: number; occupancyPercent: number | null; averageStayDays: number | null; admitted: number; discharged: number; pastExpectedDischarge: number; outcomes: Record<string, number> }
  revenueBySource: { source: string; billedPaise: number; bills: number }[]; doctors: { doctorId: string | null; name: string | null; billedPaise: number; bills: number; visits: number }[]; branches: { code: string; name: string; billedPaise: number; bills: number }[]
  trend: { day: string; billedPaise: number; receivedPaise: number }[]
  control: { discountPaise: number; discountedBills: number; discountPercent: number | null; voidedBills: number; creditedPaise: number; creditNotes: number; closings: number; cashMismatches: { date: string; branch: string; variancePaise: number }[] }
  insurance: { openClaims: number; receivablePaise: number; overduePaise: number }
  ot: { theatres: number; completed: number; cancelled: number }
  er: { visits: number; medianDoorToDoctorMinutes: number | null; leftUnseen: number }
  feedback: { responses90d: number; nps: number | null }
  workforce: { rosteredToday: number; absentToday: number }
  insights: { level: 'watch' | 'act'; title: string; detail: string; href?: string }[]
}
const OUTCOME: Record<string, string> = { RECOVERED: 'recovered', REFERRED: 'referred', LAMA: 'left against advice', ABSCONDED: 'left without telling', DEATH: 'died' }
const delta = (v: number | null, good?: 'up' | 'down') => (v === null ? undefined : { value: v, good })
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const monthName = (m: string, year = true) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', ...(year ? { year: 'numeric' } : {}) })
const lastMonths = () => { const [y, m] = istDate().split('-').map(Number) as [number, number]; return Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)) }
const n = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString('en-IN')} ${v === 1 ? one : many}`

/** A figure and what is behind it. The words are a link when there is a list to open. */
function Line({ label, sub, value, to, strong }: { label: string; sub?: ReactNode; value: ReactNode; to?: string | false; strong?: boolean }) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
      <span className="min-w-0">{to ? <Link to={to} className="font-medium text-brand-700 hover:underline">{label}</Link> : <span className="font-medium">{label}</span>}{sub && <span className="block text-xs text-muted">{sub}</span>}</span>
      <span className={clsx('shrink-0 text-right tabular-nums', strong ? 'font-semibold text-red-700' : 'font-semibold')}>{value}</span>
    </li>
  )
}
const Lines = ({ children }: { children: ReactNode }) => <ul className="-my-2.5 divide-y divide-line">{children}</ul>

/** The owner's page: one month, what came in and what is owed, who and what it came from, and what needs a decision. Every figure opens the list it was added up from. */
export default function Executive() {
  const { can, branchId, branch } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const month = params.get('month') ?? istDate().slice(0, 7)
  const q = useQuery({ queryKey: ['executive', month, branchId], queryFn: () => api<Overview>(`/analytics/executive?month=${month}`), refetchInterval: 300_000, placeholderData: (d) => d })
  const print = useMutation({ mutationFn: () => openFile(`/analytics/monthly.pdf?month=${month}`) })
  const bills = can('billing:read'), [evening, setEvening] = useState(false)
  const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
  const Bar = ({ v, of }: { v: number; of: number }) => <span className="mt-1.5 block h-1 rounded-full bg-surface"><span className="block h-1 rounded-full bg-brand-500" style={{ width: `${share(v, of)}%` }} /></span>
  return (
    <div className="space-y-5 pb-6">
      <PageHeader title="Overview" sub={`${branchId === 'all' ? 'All branches' : branch?.name ?? ''}${q.data ? `, ${q.data.running ? `${day(q.data.from)} to today` : monthName(q.data.month)}` : ''}`}>
        <div className="w-48"><Select value={month} onChange={(m) => setParams(m === istDate().slice(0, 7) ? {} : { month: m })} ariaLabel="Month" options={lastMonths().map((m, i) => ({ value: m, label: i === 0 ? 'This month so far' : monthName(m) }))} /></div>
        <Button variant="ghost" disabled={print.isPending} onClick={() => print.mutate()}><Printer size={16} /> {print.isPending ? 'Preparing…' : 'Print summary'}</Button>
        {bills && <Button variant="ghost" onClick={() => setEvening(true)}><BellRing size={16} /> Evening summary</Button>}
      </PageHeader>
      <Problem error={print.error} />
      {evening && <EveningSummary onClose={() => setEvening(false)} />}
      <Load q={q} what="The overview">{(e) => {
        const k = e.kpis, ip = e.inpatient, dates = `from=${e.from}&to=${e.to}`, before = e.running ? `than ${day(e.comparedWith.from)} to ${day(e.comparedWith.to)}` : `than ${monthName(e.comparedWith.from.slice(0, 7), false)}`
        const received = canOpen('/exports', can) ? `/exports?report=COLLECTIONS&${dates}` : null
        const extra = [
          e.insurance.openClaims > 0 && <Line key="i" label="Insurance claims" to={canOpen('/insurance', can) && '/insurance'} sub={`${n(e.insurance.openClaims, 'claim')} open`} value={`${rupees(e.insurance.receivablePaise)} to come`} />,
          e.er.visits > 0 && <Line key="e" label="Emergency" to={canOpen('/emergency', can) && '/emergency'} sub={[e.er.medianDoorToDoctorMinutes !== null && `half were seen within ${n(e.er.medianDoorToDoctorMinutes, 'minute')}`, e.er.leftUnseen > 0 && `${e.er.leftUnseen} left without being seen`].filter(Boolean).join(', ')} value={n(e.er.visits, 'arrival')} />,
          e.ot.theatres > 0 && <Line key="o" label="Operation theatre" to={canOpen('/theatre', can) && '/theatre'} sub={e.ot.cancelled ? `${e.ot.cancelled} cancelled` : undefined} value={n(e.ot.completed, 'operation')} />,
          e.workforce.rosteredToday > 0 && <Line key="w" label="On duty today" to={canOpen('/staff', can) && '/staff?tab=duty'} sub={e.workforce.absentToday ? `${e.workforce.absentToday} not signed in` : undefined} value={`${e.workforce.rosteredToday - e.workforce.absentToday} of ${e.workforce.rosteredToday}`} />,
          e.feedback.responses90d > 0 && <Line key="f" label="Patient feedback" to={canOpen('/feedback', can) && '/feedback'} sub={`${n(e.feedback.responses90d, 'answer')} in 90 days`} value={e.feedback.nps === null ? 'too few to score' : `NPS ${e.feedback.nps}`} />,
        ].filter(Boolean)
        return (
          <div className="space-y-5">
            {e.insights.length > 0 && (
              <section aria-label="Needs a decision" className="divide-y divide-line rounded-2xl ring-1 ring-line">
                {e.insights.map((i) => {
                  const inside = <><span className="mt-0.5 shrink-0">{i.level === 'act' ? <AlertTriangle size={18} className="text-red-600" /> : <Eye size={18} className="text-amber-600" />}</span><span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{i.title}</span><span className="block text-sm text-muted">{i.detail}</span></span></>
                  return i.href && canOpen(i.href.split('?')[0]!, can) ? <Link key={i.title} to={i.href} className="flex items-start gap-3 px-4 py-3 outline-none first:rounded-t-2xl last:rounded-b-2xl hover:bg-surface focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-200">{inside}<ChevronRight size={18} className="mt-0.5 shrink-0 text-muted" /></Link> : <div key={i.title} className="flex items-start gap-3 px-4 py-3">{inside}</div>
                })}
              </section>
            )}

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Billed" value={rupees(k.billedPaise)} delta={delta(k.billedChangePct)} sub={k.billedChangePct === null ? n(k.bills, 'bill') : before} onClick={bills ? () => nav(`/billing?status=BILLED&${dates}`) : undefined} />
              <Kpi label="Received" value={rupees(k.collectedPaise)} delta={delta(k.collectedChangePct)} sub={k.collectedChangePct === null ? (k.refundedPaise ? `${rupees(k.refundedPaise)} given back` : 'deposits included') : before} onClick={received ? () => nav(received) : undefined} />
              <Kpi label="Patients owe today" value={rupees(e.dues.patientsPaise)} sub={`${n(e.dues.bills, 'bill')}${e.dues.companiesPaise ? `, companies ${rupees(e.dues.companiesPaise)}` : ''}`} onClick={bills ? () => nav('/billing') : undefined} />
              <Kpi label="Visits" value={k.visits.toLocaleString('en-IN')} delta={delta(k.visitsChangePct)} sub={[k.visitsChangePct !== null && before, `${n(k.noShows, 'no-show')}${k.noShowPercent ? ` (${k.noShowPercent}%)` : ''}`].filter(Boolean).join(', ')} onClick={canOpen('/reports', can) ? () => nav(`/reports?tab=visits&period=custom&${dates}`) : undefined} />
            </div>

            <Panel title={e.running ? 'Billed and received, last 30 days' : 'Billed and received'}>
              <LineChart labels={e.trend.map((t) => day(t.day))} series={[{ name: 'Billed', values: e.trend.map((t) => t.billedPaise) }, { name: 'Received', values: e.trend.map((t) => t.receivedPaise) }]} format={rupees} axis={shortRupees} height={210} onPick={bills ? (i) => nav(`/billing?tab=collections&date=${e.trend[i]!.day}`) : undefined} />
              <p className="mt-2 text-xs text-muted">Received counts all money that came in that day, also for older bills and as deposits.{k.settledPercent !== null && ` Of the bills made ${e.running ? 'this month' : `in ${monthName(e.month, false)}`}, ${k.settledPercent}% is paid by now${k.collectionTargetPercent === null ? '' : `; your target is ${k.collectionTargetPercent}%`}.`}{bills && ' Press a day to see its money.'}</p>
            </Panel>

            <div className="grid items-start gap-5 xl:grid-cols-2">
              <div className="min-w-0"><h2 className="mb-2 text-sm font-semibold">Income by department</h2>
                <Table label="Income by department" minWidth={380} head={['Department', { label: 'Bills', right: true }, { label: 'Billed', right: true }]} empty={e.revenueBySource.length ? undefined : <p className="py-8 text-center text-sm text-muted">Nothing was billed.</p>}>
                  {e.revenueBySource.map((s) => <tr key={s.source}><td className="w-1/2 font-medium">{BILL_SOURCE[s.source] ?? s.source}<Bar v={s.billedPaise} of={k.billedPaise} /></td><td className={`${numCls} text-muted`}>{s.bills}</td><td className={`${numCls} font-medium`}>{rupees(s.billedPaise)}<span className="block text-xs font-normal text-muted">{share(s.billedPaise, k.billedPaise)}%</span></td></tr>)}
                </Table></div>
              <div className="min-w-0"><h2 className="mb-2 text-sm font-semibold">Income by doctor</h2>
                <Table label="Income by doctor" minWidth={380} head={['Doctor', { label: 'Visits done', right: true }, { label: 'Billed', right: true }]} empty={e.doctors.length ? undefined : <p className="py-8 text-center text-sm text-muted">Nothing was billed.</p>}>
                  {[...e.doctors.filter((d) => d.doctorId).slice(0, 10), ...e.doctors.filter((d) => !d.doctorId)].map((d) => <tr key={d.doctorId ?? 'none'}><td className="w-1/2 font-medium">{d.doctorId ? bills ? <Link className="text-brand-700 hover:underline" to={`/billing?status=BILLED&${dates}&doctorId=${d.doctorId}&doctor=${encodeURIComponent(d.name ?? '')}`}>{d.name}</Link> : d.name : <span className="text-muted">No doctor on the bill</span>}<Bar v={d.billedPaise} of={k.billedPaise} /></td><td className={`${numCls} text-muted`}>{d.doctorId ? d.visits : ''}</td><td className={`${numCls} font-medium`}>{rupees(d.billedPaise)}<span className="block text-xs font-normal text-muted">{n(d.bills, 'bill')}</span></td></tr>)}
                </Table>
                <p className="mt-1.5 text-xs text-muted">Bills of each doctor’s own visits and admissions. Medicines and tests sold apart have no doctor on them.</p></div>
            </div>

            {e.branches.length > 1 && <Panel title="Branches"><Lines>{e.branches.map((b) => <Line key={b.code} label={b.name} sub={n(b.bills, 'bill')} value={rupees(b.billedPaise)} />)}</Lines></Panel>}

            <div className="grid items-start gap-5 lg:grid-cols-2 xl:grid-cols-3">
              <Panel title="Money control"><Lines>
                <Line label="Discounts given" to={bills && `/billing?status=BILLED&${dates}&discounted=1`} sub={e.control.discountedBills ? `on ${n(e.control.discountedBills, 'bill')}${e.control.discountPercent ? `, ${e.control.discountPercent}% of the price` : ''}` : undefined} value={rupees(e.control.discountPaise)} />
                <Line label="Credit notes" to={bills && '/billing?tab=notes'} sub={n(e.control.creditNotes, 'note')} value={rupees(e.control.creditedPaise)} />
                <Line label="Given back to patients" value={rupees(k.refundedPaise)} to={received ?? undefined} />
                <Line label="Cancelled bills" to={bills && `/billing?status=VOID&${dates}`} value={e.control.voidedBills} />
                <Line label="Days closed" to={bills && '/billing?tab=collections'} sub={e.control.closings === 0 ? 'no day of this month has been counted and closed' : e.control.cashMismatches.length === 0 ? 'the cash tallied every time' : e.control.cashMismatches.slice(0, 3).map((c) => `${day(String(c.date).slice(0, 10))}: ${rupees(Math.abs(c.variancePaise))} ${c.variancePaise < 0 ? 'short' : 'over'}`).join(', ')} strong={e.control.cashMismatches.length > 0} value={e.control.closings} />
              </Lines></Panel>
              {ip.beds > 0 && <Panel title="Wards"><Lines>
                <Line label="Beds taken now" to={canOpen('/ipd', can) && '/ipd'} value={`${ip.occupied} of ${ip.beds}`} />
                <Line label="Beds used over the month" sub="bed-days used of those there were" value={ip.occupancyPercent === null ? '-' : `${ip.occupancyPercent}%`} />
                <Line label="Admitted" value={ip.admitted} />
                <Line label="Discharged" sub={Object.entries(ip.outcomes).map(([o, v]) => `${v} ${OUTCOME[o] ?? 'other'}`).join(', ') || undefined} value={ip.discharged} />
                <Line label="Average stay" value={ip.averageStayDays === null ? '-' : n(ip.averageStayDays, 'day')} />
              </Lines></Panel>}
              {(e.stock.valuePaise > 0 || e.stock.batchesWithoutCost > 0) && <Panel title="Pharmacy stock today"><Lines>
                <Line label="Stock at cost" to={can('pharmacy:reports') && '/pharmacy/reports?tab=stock'} sub={e.stock.batchesWithoutCost ? `${n(e.stock.batchesWithoutCost, 'batch', 'batches')} without a cost not counted` : undefined} value={rupees(e.stock.valuePaise)} />
                <Line label="Expires within 60 days" to={can('pharmacy:read') && '/pharmacy/inventory?view=expiry'} sub={n(e.stock.expiringBatches, 'batch', 'batches')} value={rupees(e.stock.expiringPaise)} />
                <Line label="Expired, still on the shelf" to={can('pharmacy:read') && '/pharmacy/inventory?view=expiry'} strong={e.stock.expiredBatches > 0} sub={e.stock.expiredBatches ? n(e.stock.expiredBatches, 'batch', 'batches') : undefined} value={e.stock.expiredBatches ? rupees(e.stock.expiredPaise) : 'none'} />
              </Lines></Panel>}
              {extra.length > 0 && <Panel title="Other departments"><Lines>{extra}</Lines></Panel>}
            </div>
            <p className="text-xs text-muted">As of {fmtDate(new Date().toISOString())}. A change in percent is only shown when there were at least ten to compare with.</p>
          </div>
        )
      }}</Load>
    </div>
  )
}
