import { Bars, Donut, Empty, Kpi, LineChart, numCls, PageHeader, Panel, RankBars, Table, Tabs, Toolbar } from '@hms/ui-web'
import { addDaysTo } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useMemo } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import Period, { usePeriod } from '../components/Period'
import { Load } from '../components/States'
import { Button } from '../components/ui'
import { canOpen } from '../lib/access'
import { api } from '../lib/api'
import { BILL_SOURCE, rupees, shortRupees } from '../lib/format'
import { methodLabel } from '../lib/money'
import { csv } from './pharmacy/shared'

interface Report {
  from: string; to: string; days: number; branches: string[]
  visits: { total: number; booked: number; byStatus: Record<string, number>; byChannel: Record<string, number>; noShowRate: number; perDay: { day: string; booked: number; completed: number }[]; byHour: { hour: number; n: number }[]; byWeekday: { weekday: number; n: number }[]; byDoctor: { doctorId: string | null; name: string; total: number; completed: number; tele: number }[] }
  patients: { total: number; newInRange: number; newPerDay: { day: string; n: number }[]; seen: number; returning: number; returningRate: number; ageBands: { band: string; n: number }[]; gender: { gender: string; n: number }[] }
  clinical: { topDiagnoses: { name: string; n: number }[]; topMedicines: { name: string; n: number }[] }
  lab: { orders: number; byStatus: Record<string, number>; turnaroundHours: number | null; topTests: { name: string; n: number; abnormal: number }[] }
  money?: {
    billedPaise: number; bills: number; collectedPaise: number; refundedPaise: number; discountPaise: number; discountedBills: number; voidedBills: number; creditedPaise: number; creditNotes: number; settledPercent: number | null
    series: { day: string; billed: number; collected: number }[]; bySource: { source: string; totalPaise: number; bills: number }[]; byDoctor: { doctorId: string | null; name: string | null; billedPaise: number; bills: number; visits: number }[]; byMethod: { method: string; totalPaise: number }[]; byBranch: { code: string; billedPaise: number; bills: number }[]
    outstanding: { under7Paise: number; under30Paise: number; over30Paise: number; companiesPaise: number }
  }
}
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const GENDER: Record<string, string> = { FEMALE: 'Female', MALE: 'Male', OTHER: 'Other' }
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const n = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString('en-IN')} ${v === 1 ? one : many}`
type Size = 'day' | 'week' | 'month'

/** Adds a daily series up into weeks or months, so that a long range stays readable. */
function bucket<T extends { day: string }>(rows: T[], pick: (r: T) => number[], size: Size) {
  const m = new Map<string, number[]>()
  for (const r of rows) {
    const key = size === 'day' ? r.day : size === 'month' ? r.day.slice(0, 7) : addDaysTo(r.day, -((new Date(`${r.day}T00:00:00Z`).getUTCDay() + 6) % 7))
    const cur = m.get(key) ?? pick(r).map(() => 0)
    pick(r).forEach((x, i) => { cur[i] = (cur[i] ?? 0) + x })
    m.set(key, cur)
  }
  return [...m.entries()].map(([k, v]) => ({ label: size === 'month' ? new Date(`${k}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : size === 'week' ? `Week of ${day(k)}` : day(k), day: k, v }))
}

type Tab = 'money' | 'visits' | 'clinical' | 'lab'
export default function Reports() {
  const { can, branchId, branch } = useAuth()
  const period = usePeriod('30'), { from, to } = period
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ['report', from, to, branchId], queryFn: () => api<Report>(`/analytics/report?from=${from}&to=${to}`), placeholderData: (d) => d })
  const r = q.data
  const tabs = ([['money', 'Money', can('billing:read')], ['visits', 'Visits and patients', true], ['clinical', 'Diagnoses and medicines', can('clinical:read')], ['lab', 'Laboratory', can('lab:read')]] as [Tab, string, boolean][]).filter((t) => t[2]).map(([key, label]) => ({ key, label }))
  const asked = params.get('tab') as Tab | null, tab = tabs.find((t) => t.key === asked)?.key ?? tabs[0]!.key
  const exportCsv = () => {
    if (!r) return
    csv(`report-${r.from}-to-${r.to}.csv`, [['Day', 'Visits booked', 'Visits done', 'New patients', ...(r.money ? ['Billed (₹)', 'Received (₹)'] : [])],
      ...r.visits.perDay.map((d, i) => [d.day, d.booked, d.completed, r.patients.newPerDay[i]?.n ?? 0, ...(r.money ? [r.money.series[i]!.billed / 100, r.money.series[i]!.collected / 100] : [])])])
  }
  const size: Size = !r ? 'day' : r.days > 150 ? 'month' : r.days > 45 ? 'week' : 'day'
  return (
    <div className="pb-6">
      <PageHeader title="Reports" sub={branchId === 'all' ? 'All branches' : branch?.name}>
        {canOpen('/exports', can) && <Link to="/exports" className="text-sm font-semibold text-brand-700 hover:underline">Registers and GST</Link>}
        <Button variant="ghost" onClick={exportCsv} disabled={!r}><Download size={16} /> CSV, day by day</Button>
      </PageHeader>
      <Toolbar><Period p={period} />{q.isFetching && r && <span role="status" className="text-sm text-muted">Updating…</span>}</Toolbar>
      <div className="mb-5"><Tabs value={tab} onChange={(t) => setParams((old) => { const x = new URLSearchParams(old); if (t === tabs[0]!.key) x.delete('tab'); else x.set('tab', t); return x })} tabs={tabs} /></div>
      <Load q={q} what="The report">{(d) => tab === 'money' && d.money ? <Money r={d} m={d.money} size={size} /> : tab === 'clinical' ? <Clinical r={d} /> : tab === 'lab' ? <Lab r={d} /> : <Visits r={d} size={size} />}</Load>
    </div>
  )
}

function Money({ r, m, size }: { r: Report; m: NonNullable<Report['money']>; size: Size }) {
  const nav = useNavigate()
  const { can } = useAuth()
  const line = useMemo(() => bucket(m.series, (x) => [x.billed, x.collected], size), [m, size])
  const dates = `from=${r.from}&to=${r.to}`, owed = m.outstanding, list = canOpen('/exports', can) ? `/exports?report=COLLECTIONS&${dates}` : null
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Billed" value={rupees(m.billedPaise)} sub={n(m.bills, 'bill')} onClick={() => nav(`/billing?status=BILLED&${dates}`)} />
        <Kpi label="Received" value={rupees(m.collectedPaise)} sub={m.refundedPaise ? `${rupees(m.refundedPaise)} given back` : 'deposits included'} onClick={list ? () => nav(list) : undefined} />
        <Kpi label="Of these bills, paid by now" value={m.settledPercent === null ? '-' : `${m.settledPercent}%`} sub="after credit notes" onClick={() => nav(`/billing?${dates}`)} />
        <Kpi label="Discounts given" value={rupees(m.discountPaise)} sub={`${n(m.discountedBills, 'bill')}, ${n(m.voidedBills, 'bill')} cancelled`} onClick={() => nav(`/billing?status=BILLED&${dates}&discounted=1`)} />
      </div>
      <Panel title={`Billed and received by ${size}`}>
        <LineChart labels={line.map((x) => x.label)} series={[{ name: 'Billed', values: line.map((x) => x.v[0]!) }, { name: 'Received', values: line.map((x) => x.v[1]!) }]} format={rupees} axis={shortRupees} height={230} onPick={size === 'day' ? (i) => nav(`/billing?tab=collections&date=${line[i]!.day}`) : undefined} />
        <p className="mt-2 text-xs text-muted">Received counts all money that came in, also for older bills and as deposits.{size === 'day' && ' Press a day to see its money.'}</p>
      </Panel>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="min-w-0"><h2 className="mb-2 text-sm font-semibold">Billed by department</h2><Table label="Billed by department" minWidth={360} head={['Department', { label: 'Bills', right: true }, { label: 'Billed', right: true }, { label: 'Share', right: true }]} empty={m.bySource.length ? undefined : <Empty>Nothing was billed in these dates.</Empty>}>
          {m.bySource.map((s) => <tr key={s.source}><td className="font-medium">{BILL_SOURCE[s.source] ?? s.source}</td><td className={`${numCls} text-muted`}>{s.bills}</td><td className={numCls}>{rupees(s.totalPaise)}</td><td className={`${numCls} text-muted`}>{m.billedPaise ? Math.round((s.totalPaise / m.billedPaise) * 100) : 0}%</td></tr>)}</Table></div>
        <div className="min-w-0"><h2 className="mb-2 text-sm font-semibold">Billed by doctor</h2><Table label="Billed by doctor" minWidth={360} head={['Doctor', { label: 'Visits done', right: true }, { label: 'Bills', right: true }, { label: 'Billed', right: true }]} empty={m.byDoctor.length ? undefined : <Empty>Nothing was billed in these dates.</Empty>}>
          {[...m.byDoctor.filter((d) => d.doctorId), ...m.byDoctor.filter((d) => !d.doctorId)].map((d) => <tr key={d.doctorId ?? 'none'}><td className="font-medium">{d.doctorId ? <Link className="text-brand-700 hover:underline" to={`/billing?status=BILLED&${dates}&doctorId=${d.doctorId}&doctor=${encodeURIComponent(d.name ?? '')}`}>{d.name}</Link> : <span className="text-muted">No doctor on the bill</span>}</td><td className={`${numCls} text-muted`}>{d.doctorId ? d.visits : ''}</td><td className={`${numCls} text-muted`}>{d.bills}</td><td className={numCls}>{rupees(d.billedPaise)}</td></tr>)}</Table></div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="How the money came"><Donut items={m.byMethod.filter((x) => x.totalPaise > 0).map((x) => ({ label: methodLabel(x.method), value: x.totalPaise }))} format={rupees} /></Panel>
        <Panel title="Still owed today, on all bills"><RankBars items={[{ label: 'Up to a week old', value: owed.under7Paise }, { label: '1 to 4 weeks old', value: owed.under30Paise }, { label: 'Over 30 days old', value: owed.over30Paise }, ...(owed.companiesPaise ? [{ label: 'Companies', value: owed.companiesPaise }] : [])]} format={rupees} /></Panel>
        {m.byBranch.length > 1 && <Panel title="Billed by branch"><RankBars items={m.byBranch.map((b) => ({ label: b.code, value: b.billedPaise, sub: n(b.bills, 'bill') }))} format={rupees} /></Panel>}
      </div>
    </div>
  )
}

function Visits({ r, size }: { r: Report; size: Size }) {
  const v = r.visits, p = r.patients
  const visits = useMemo(() => bucket(v.perDay, (x) => [x.booked, x.completed], size), [v, size]), fresh = useMemo(() => bucket(p.newPerDay, (x) => [x.n], size), [p, size])
  // From the first to the last hour in which anybody came, so an early or a late clinic is not cut off.
  const used = v.byHour.filter((h) => h.n > 0).map((h) => h.hour), hours = used.length ? v.byHour.filter((h) => h.hour >= Math.min(...used) && h.hour <= Math.max(...used)) : []
  const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Visits" value={v.booked} sub={`${v.byStatus['COMPLETED'] ?? 0} done, ${v.byStatus['CANCELLED'] ?? 0} cancelled`} />
        <Kpi label="No-shows" value={v.byStatus['NO_SHOW'] ?? 0} sub={`${v.noShowRate}% of the visits whose time has passed`} />
        <Kpi label="Video visits" value={v.byChannel['TELE'] ?? 0} sub={v.booked ? `${Math.round(((v.byChannel['TELE'] ?? 0) / v.booked) * 100)}% of visits` : undefined} />
        <Kpi label="New patients" value={p.newInRange} sub={p.seen ? `${p.returning} of ${p.seen} seen had been here before` : undefined} />
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Panel title={`Visits by ${size}`}><LineChart labels={visits.map((x) => x.label)} series={[{ name: 'Booked', values: visits.map((x) => x.v[0]!) }, { name: 'Done', values: visits.map((x) => x.v[1]!) }]} /></Panel>
        <Panel title={`New patients by ${size}`}><LineChart labels={fresh.map((x) => x.label)} series={[{ name: 'New patients', values: fresh.map((x) => x.v[0]!) }]} height={218} /></Panel>
        <Panel title="Visits by hour of the day">{hours.length ? <Bars items={hours.map((h) => ({ label: hours.length > 12 ? String(h.hour) : hour(h.hour), value: h.n }))} /> : <Empty>No visits in these dates.</Empty>}</Panel>
        <Panel title="Visits by weekday">{hours.length ? <Bars items={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ label: WD[d]!, value: v.byWeekday.find((w) => w.weekday === d)?.n ?? 0 }))} /> : <Empty>No visits in these dates.</Empty>}</Panel>
        <Panel title="Patients by age"><Bars items={p.ageBands.map((a) => ({ label: a.band === 'Unknown' ? 'Not known' : a.band.replace('-', ' to '), value: a.n }))} /></Panel>
        <Panel title="Patients by gender"><Donut items={p.gender.map((g) => ({ label: GENDER[g.gender] ?? g.gender, value: g.n }))} /></Panel>
      </div>
      <div><h2 className="mb-2 text-sm font-semibold">Visits by doctor</h2>
        <Table label="Visits by doctor" minWidth={480} head={['Doctor', { label: 'Booked', right: true }, { label: 'Done', right: true }, { label: 'By video', right: true }]} empty={v.byDoctor.length ? undefined : <Empty>No visits in these dates.</Empty>}>{v.byDoctor.map((d) => <tr key={d.doctorId ?? 'none'}><td className="font-medium">{d.name}</td><td className={numCls}>{d.total}</td><td className={numCls}>{d.completed}</td><td className={numCls}>{d.tele}</td></tr>)}</Table></div>
    </div>
  )
}

const Clinical = ({ r }: { r: Report }) => (
  <div className="grid items-start gap-5 lg:grid-cols-2">
    <Panel title="Diagnoses written most often"><RankBars items={r.clinical.topDiagnoses.map((d) => ({ label: d.name, value: d.n }))} empty="No diagnosis was signed in these dates." /></Panel>
    <Panel title="Medicines prescribed most often"><RankBars items={r.clinical.topMedicines.map((d) => ({ label: d.name, value: d.n }))} empty="No medicine was prescribed in these dates." /></Panel>
  </div>
)
const Lab = ({ r }: { r: Report }) => (
  <div className="space-y-5">
    <div className="grid gap-3 sm:grid-cols-3"><Kpi label="Orders" value={r.lab.orders} /><Kpi label="Reports released" value={r.lab.byStatus['RELEASED'] ?? 0} /><Kpi label="Average time to a report" value={r.lab.turnaroundHours === null ? '-' : n(r.lab.turnaroundHours, 'hour')} sub="from order to release" /></div>
    <Panel title="Tests ordered most often"><RankBars items={r.lab.topTests.map((t) => ({ label: t.name, value: t.n, sub: t.abnormal ? `${t.abnormal} outside the range` : undefined }))} empty="No test was ordered in these dates." /></Panel>
  </div>
)
