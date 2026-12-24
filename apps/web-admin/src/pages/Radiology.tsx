import { useQuery } from '@tanstack/react-query'
import { MODALITIES } from '@hms/contracts'
import clsx from 'clsx'
import { Images, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import ScanAlerts from '../components/ScanAlerts'
import { ScanOrderModal } from '../components/ScanOrder'
import { Empty, LoadError, Loading, Pill, Tabs } from '../components/States'
import { Button, numCls, PageHeader, rowCls, SearchBox, Table, Toolbar } from '../components/ui'
import Choice from '../components/Choice'
import Select from '../components/Select'
import { Kpi } from '../components/charts'
import { api } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { SCAN_STATUS, URGENCY, type Scan, type ScanStatus } from '../lib/imaging'
import { when } from '../lib/lab'
import OrderModal from './radiology/OrderModal'
import Schedule from './radiology/Schedule'
import Setup from './radiology/Setup'
import Studies from './radiology/Studies'

const TABS = [['work', 'Work list'], ['schedule', 'Schedule'], ['alerts', 'Alerts'], ['numbers', 'Numbers'], ['studies', 'Scans and prices'], ['setup', 'Rooms and settings']] as const
type Tab = (typeof TABS)[number][0]
interface Stats { waiting: Record<string, number>; openCritical: number; period: { days: number; ordered: number; performed: number; released: number; cancelled: number; amended: number; medianReportHours: number | null; withinTargetPct: number | null; late: number }; byModality: { modality: keyof typeof MODALITIES; ordered: number; performed: number; medianReportHours: number | null }[] }
const tile = 'rounded-2xl p-4 text-left shadow-sm ring-1 outline-none focus-visible:ring-4 focus-visible:ring-brand-200'

function Numbers() {
  const [days, setDays] = useState('30')
  const { data: s, error, refetch } = useQuery({ queryKey: ['scan-stats', days], queryFn: () => api<Stats>(`/radiology/stats?days=${days}`) })
  const rows = s ? [['Ordered', s.period.ordered], ['Done', s.period.performed], ['Released', s.period.released], ['Cancelled', s.period.cancelled], ['Amended after release', s.period.amended], ['Median time from scan to report', s.period.medianReportHours === null ? '-' : `${s.period.medianReportHours} h`], ['Reported within the expected time', s.period.withinTargetPct === null ? '-' : `${s.period.withinTargetPct}%`], ['Later than expected', s.period.late]] as [string, string | number][] : []
  return (
    <div className="space-y-4"><div className="w-fit"><Choice label="How far back" value={days} onChange={(d) => d && setDays(d)} options={[7, 30, 90].map((d) => ({ value: String(d), label: `${d} days` }))} /></div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The numbers" /> : !s ? <Loading /> : <><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{rows.map(([k, v]) => <Kpi key={k} label={k} value={v} />)}</div>
        {s.byModality.length > 0 && <Table label="By kind of scan" minWidth={480} head={['Kind', { label: 'Ordered', right: true }, { label: 'Done', right: true }, { label: 'Median time to report', right: true }]}>{s.byModality.map((m) => <tr key={m.modality}><td className="font-semibold">{MODALITIES[m.modality]}</td><td className={numCls}>{m.ordered}</td><td className={numCls}>{m.performed}</td><td className={numCls}>{m.medianReportHours === null ? '-' : `${m.medianReportHours} h`}</td></tr>)}</Table>}</>}
    </div>
  )
}

export default function Radiology() {
  const [params, setParams] = useSearchParams(), { can } = useAuth()
  const findings = can('clinical:read', 'radiology:write', 'radiology:report', 'radiology:verify')
  const tabs = TABS.filter(([k]) => (k === 'alerts' ? findings : k === 'setup' ? can('settings:write', 'radiology:catalogue') : k === 'numbers' ? findings : true))
  const tab = tabs.find(([k]) => k === params.get('tab'))?.[0] ?? 'work', setTab = (t: Tab) => setParams(t === 'work' ? {} : { tab: t }, { replace: true })
  const [status, setStatus] = useState<'' | ScanStatus>(''), [find, setFind] = useState(''), [q, setQ] = useState(''), [open, setOpen] = useState<string | null>(null), [adding, setAdding] = useState(false), [recent, setRecent] = useState<'open' | 'recent'>('open')
  useEffect(() => { const t = setTimeout(() => setQ(find.trim()), 250); return () => clearTimeout(t) }, [find])
  useEffect(() => { const id = params.get('order'); if (id) { setParams({}, { replace: true }); setOpen(id) } }, [params, setParams])
  const { data, error, refetch } = useQuery({ queryKey: ['scans', status, q], queryFn: () => api<Scan[]>(`/radiology/orders?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) })}`), refetchInterval: 20_000, enabled: tab === 'work' })
  const { data: stats } = useQuery({ queryKey: ['scan-stats', 30], queryFn: () => api<Stats>('/radiology/stats?days=30'), refetchInterval: 30_000 })
  const tiles: [ScanStatus, string][] = [['ORDERED', 'Waiting for a slot'], ['SCHEDULED', 'Booked'], ['ARRIVED', 'Patient is here'], ['PERFORMED', 'To report'], ['REPORTED', 'To verify']]
  return (
    <div className="pb-6">
      <PageHeader title="Radiology" sub="Scans that were ordered, the slots, the reports, and critical findings until someone answers.">{can('radiology:order', 'radiology:schedule') && <Button onClick={() => setAdding(true)}><Plus size={16} /> New scan order</Button>}</PageHeader>
      <div className="mb-5"><Tabs value={tab} onChange={setTab} tabs={tabs.map(([key, label]) => ({ key, label, ...(key === 'alerts' && stats?.openCritical ? { count: stats.openCritical, alert: true } : {}) }))} /></div>
      {tab === 'schedule' ? <Schedule onOpen={setOpen} /> : tab === 'studies' ? <Studies /> : tab === 'setup' ? <Setup /> : tab === 'numbers' ? <Numbers /> : tab === 'alerts' ? (
        <div className="space-y-4"><div className="w-fit"><Choice label="Which alerts" value={recent} onChange={(v) => v && setRecent(v)} options={[{ value: 'open', label: 'Waiting' }, { value: 'recent', label: 'Last 7 days' }]} /></div><ScanAlerts full view={recent} onOpen={setOpen} /></div>
      ) : (
        <>
          {stats && <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{tiles.map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(status === k ? '' : k)} className={clsx(tile, status === k ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-white ring-line hover:bg-surface')}><span className="block text-xs font-medium text-muted">{l}</span><span className="block text-2xl font-bold">{stats.waiting[k] ?? 0}</span></button>)}{findings && <button type="button" onClick={() => setTab('alerts')} className={clsx(tile, stats.openCritical ? 'bg-red-50 ring-red-300 hover:bg-red-100' : 'bg-white ring-line hover:bg-surface')}><span className={clsx('block text-xs font-medium', stats.openCritical ? 'text-red-700' : 'text-muted')}>Critical, not acknowledged</span><span className={clsx('block text-2xl font-bold', stats.openCritical && 'text-red-600')}>{stats.openCritical}</span></button>}</div>}
          <div className="mb-4 empty:hidden"><ScanAlerts onOpen={setOpen} /></div>
          <Toolbar><SearchBox label="Search scans" value={find} onChange={setFind} placeholder="Patient, number or accession" className="w-72" /><Select className="!w-48" ariaLabel="Which scans" value={status} onChange={setStatus} options={[{ value: '', label: 'All scans' }, ...tiles.map(([value, label]) => ({ value, label })), { value: 'RELEASED', label: 'Released' }, { value: 'CANCELLED', label: 'Cancelled' }]} /></Toolbar>
          {error ? <LoadError error={error} retry={() => void refetch()} what="The scans" /> : !data ? <Loading /> : data.length === 0 ? <Empty>{q || status ? 'No scans match.' : 'No scans yet.'}</Empty> : (
            <Table label="Scans" minWidth={700} head={['Scan', 'Patient', 'When', 'Bill', 'Status']}>{data.map((o) => <tr key={o.id} className={rowCls} onClick={() => setOpen(o.id)}>
                <td><button type="button" className="text-left font-semibold outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(o.id) }}>{o.studyName}{o.laterality ? `, ${o.laterality.toLowerCase()}` : ''}</button><div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">{o.accessionNo}{o.files > 0 && <span className="inline-flex items-center gap-1"><Images size={12} />{o.files}</span>}{o.urgency !== 'ROUTINE' && <b className="text-red-600">{URGENCY[o.urgency]}</b>}</div></td>
                <td>{o.patient.fullName}<div className="text-xs text-muted">{o.patient.patientNo}</div></td>
                <td>{o.slotStart && ['SCHEDULED', 'ARRIVED'].includes(o.status) ? <>{when(o.slotStart)}<div className="text-xs text-muted">{o.room?.name}</div></> : <span className="text-muted">Ordered {fmtDate(o.createdAt)}</span>}</td>
                <td>{o.invoice ? o.invoice.status === 'PAID' ? <span className="text-brand-700">Paid</span> : o.invoice.status === 'VOID' ? <span className="text-muted">Cancelled</span> : <span className="font-semibold text-red-600">{rupees(o.invoice.totalPaise - o.invoice.paidPaise)} due</span> : <span className="text-muted">{o.admissionId ? 'On the stay' : 'Not billed'}</span>}</td>
                <td><Pill className={SCAN_STATUS[o.status][1]}>{SCAN_STATUS[o.status][0]}</Pill>{o.reportVersion > 1 && <span className="ml-2 text-xs font-semibold text-red-700">Amended</span>}</td></tr>)}</Table>)}
        </>
      )}
      {open && <OrderModal key={open} id={open} onClose={() => setOpen(null)} />}{adding && <ScanOrderModal onClose={() => setAdding(false)} />}
    </div>
  )
}
