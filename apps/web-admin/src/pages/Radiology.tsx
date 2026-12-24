import { useQuery } from '@tanstack/react-query'
import { MODALITIES } from '@hms/contracts'
import clsx from 'clsx'
import { Images, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import ScanAlerts from '../components/ScanAlerts'
import { ScanOrderModal } from '../components/ScanOrder'
import { Empty, LoadError, Loading } from '../components/States'
import { Button, inputCls } from '../components/ui'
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
const tile = 'rounded-2xl p-3.5 text-left ring-1 outline-none focus-visible:ring-4 focus-visible:ring-brand-200'

function Numbers() {
  const [days, setDays] = useState(30)
  const { data: s, error, refetch } = useQuery({ queryKey: ['scan-stats', days], queryFn: () => api<Stats>(`/radiology/stats?days=${days}`) })
  const rows = s ? [['Ordered', s.period.ordered], ['Done', s.period.performed], ['Released', s.period.released], ['Cancelled', s.period.cancelled], ['Amended after release', s.period.amended], ['Median time from scan to report', s.period.medianReportHours === null ? '-' : `${s.period.medianReportHours} h`], ['Reported within the expected time', s.period.withinTargetPct === null ? '-' : `${s.period.withinTargetPct}%`], ['Later than expected', s.period.late]] as [string, string | number][] : []
  return (
    <div className="space-y-4"><div className="flex gap-2">{[7, 30, 90].map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', days === d ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{d} days</button>)}</div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The numbers" /> : !s ? <Loading /> : <><dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{rows.map(([k, v]) => <div key={k} className="rounded-2xl bg-surface p-3.5 ring-1 ring-line"><dt className="text-xs font-medium text-muted">{k}</dt><dd className="text-2xl font-bold">{v}</dd></div>)}</dl>
        {s.byModality.length > 0 && <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[480px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Kind', 'Ordered', 'Done', 'Median time to report'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{s.byModality.map((m) => <tr key={m.modality}><td className="px-4 py-3 font-semibold">{MODALITIES[m.modality]}</td><td className="px-4 py-3">{m.ordered}</td><td className="px-4 py-3">{m.performed}</td><td className="px-4 py-3">{m.medianReportHours === null ? '-' : `${m.medianReportHours} h`}</td></tr>)}</tbody></table></div>}</>}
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
    <div className="px-px">
      <div className="mb-6 flex flex-wrap items-center gap-4"><h1 className="text-3xl font-semibold tracking-tight">Radiology</h1>{can('radiology:order', 'radiology:schedule') && <Button className="ml-auto" onClick={() => setAdding(true)}><Plus size={18} /> New scan order</Button>}
        <div className="flex w-full flex-wrap gap-1 rounded-2xl bg-surface p-1 ring-1 ring-line sm:w-fit" role="tablist">{tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx('rounded-xl px-4 py-2 text-sm font-medium outline-none focus-visible:ring-4 focus-visible:ring-brand-200', tab === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}>{label}</button>)}</div></div>
      {tab === 'schedule' ? <Schedule onOpen={setOpen} /> : tab === 'studies' ? <Studies /> : tab === 'setup' ? <Setup /> : tab === 'numbers' ? <Numbers /> : tab === 'alerts' ? (
        <div className="space-y-4"><div className="flex gap-2">{([['open', 'Waiting'], ['recent', 'Last 7 days']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={recent === k} onClick={() => setRecent(k)} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', recent === k ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{l}</button>)}</div><ScanAlerts full view={recent} onOpen={setOpen} /></div>
      ) : (
        <>
          {stats && <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{tiles.map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(status === k ? '' : k)} className={clsx(tile, status === k ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-surface ring-line hover:bg-white')}><span className="block text-xs font-medium text-muted">{l}</span><span className="block text-2xl font-bold">{stats.waiting[k] ?? 0}</span></button>)}{findings && <button type="button" onClick={() => setTab('alerts')} className={clsx(tile, stats.openCritical ? 'bg-red-50 ring-red-300 hover:bg-red-100' : 'bg-surface ring-line hover:bg-white')}><span className={clsx('block text-xs font-medium', stats.openCritical ? 'text-red-700' : 'text-muted')}>Critical, not acknowledged</span><span className={clsx('block text-2xl font-bold', stats.openCritical && 'text-red-600')}>{stats.openCritical}</span></button>}</div>}
          <div className="mb-4 empty:hidden"><ScanAlerts onOpen={setOpen} /></div>
          <div className="mb-4 flex flex-wrap items-center gap-2"><input aria-label="Search" className={`${inputCls} max-w-xs`} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Patient, number or accession" />{([['', 'All'], ['RELEASED', 'Released'], ['CANCELLED', 'Cancelled']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={status === v} onClick={() => setStatus(v)} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', status === v ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{l}</button>)}</div>
          {error ? <LoadError error={error} retry={() => void refetch()} what="The scans" /> : !data ? <Loading /> : data.length === 0 ? <Empty>{q || status ? 'No scans match.' : 'No scans yet.'}</Empty> : (
            <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[700px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Scan', 'Patient', 'When', 'Bill', 'Status'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{data.map((o) => <tr key={o.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(o.id)}>
                <td className="px-4 py-3"><button type="button" className="text-left font-semibold outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(o.id) }}>{o.studyName}{o.laterality ? `, ${o.laterality.toLowerCase()}` : ''}</button><div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">{o.accessionNo}{o.files > 0 && <span className="inline-flex items-center gap-1"><Images size={12} />{o.files}</span>}{o.urgency !== 'ROUTINE' && <b className="text-red-600">{URGENCY[o.urgency]}</b>}</div></td>
                <td className="px-4 py-3">{o.patient.fullName}<div className="text-xs text-muted">{o.patient.patientNo}</div></td>
                <td className="px-4 py-3">{o.slotStart && ['SCHEDULED', 'ARRIVED'].includes(o.status) ? <>{when(o.slotStart)}<div className="text-xs text-muted">{o.room?.name}</div></> : <span className="text-muted">Ordered {fmtDate(o.createdAt)}</span>}</td>
                <td className="px-4 py-3">{o.invoice ? o.invoice.status === 'PAID' ? <span className="text-brand-700">Paid</span> : o.invoice.status === 'VOID' ? <span className="text-muted">Cancelled</span> : <span className="font-semibold text-red-600">{rupees(o.invoice.totalPaise - o.invoice.paidPaise)} due</span> : <span className="text-muted">{o.admissionId ? 'On the stay' : 'Not billed'}</span>}</td>
                <td className="px-4 py-3"><span className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${SCAN_STATUS[o.status][1]}`}>{SCAN_STATUS[o.status][0]}</span>{o.reportVersion > 1 && <span className="ml-2 text-xs font-semibold text-red-700">Amended</span>}</td></tr>)}</tbody></table></div>)}
        </>
      )}
      {open && <OrderModal key={open} id={open} onClose={() => setOpen(null)} />}{adding && <ScanOrderModal onClose={() => setAdding(false)} />}
    </div>
  )
}
