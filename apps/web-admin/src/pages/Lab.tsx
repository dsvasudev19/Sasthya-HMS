import { keepPreviousData, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, ScanLine } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { Kpi } from '../components/charts'
import LabAlerts from '../components/LabAlerts'
import Select from '../components/Select'
import { Empty, LoadError, Loading, Pill, Tabs } from '../components/States'
import { Button, numCls, PageHeader, rowCls, SearchBox, Table, toast, Toolbar } from '../components/ui'
import { api } from '../lib/api'
import { rupees } from '../lib/format'
import { isCritical, timing, when } from '../lib/lab'
import { dueOf } from '../lib/money'
import { useOlder } from '../lib/older'
import { useScan, useScanner } from '../lib/scan'
import type { LabOrder } from '../lib/types'
import Catalog from './lab/Catalog'
import Machines, { type MachineList } from './lab/Machines'
import NewOrderModal from './lab/NewOrderModal'
import OrderModal from './lab/OrderModal'
import QualityControl from './lab/QualityControl'
import Rules from './lab/Rules'
import { ORDER_STATUS, STATUS_WORD } from './lab/status'

type Status = LabOrder['status']
type Tab = 'collect' | 'result' | 'verify' | 'orders' | 'alerts' | 'qc' | 'machines' | 'catalog' | 'rules'
const WORK: Partial<Record<Tab, { status: Status; act: string; none: string }>> = {
  collect: { status: 'ORDERED', act: 'Take sample', none: 'Nobody is waiting to give a sample.' },
  result: { status: 'COLLECTED', act: 'Enter results', none: 'No sample is waiting for its results.' },
  verify: { status: 'RESULTED', act: 'Check', none: 'No report is waiting to be checked.' },
}
interface Stats { ordered: number; collected: number; resulted: number; critical: number; late: number; releasedToday: number; releasedWeek: number; onTimeWeek: number }
const SAMPLE: Record<string, string> = { BLOOD: 'Blood', URINE: 'Urine', STOOL: 'Stool', SWAB: 'Swab', OTHER: 'Other' }
const samples = (o: LabOrder) => [...new Set(o.items.map((i) => (i.test ? SAMPLE[i.test.sampleType] ?? i.test.sampleType : null)).filter(Boolean))].join(', ')

function Orders({ tab, onOpen }: { tab: Tab; onOpen: (id: string) => void }) {
  const { can } = useAuth()
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<Status | ''>('')
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t) }, [text])
  const work = WORK[tab], at = work ? work.status : only
  // Looking for one order looks everywhere, so that nobody has to know first how far it has come.
  const params = new URLSearchParams(q ? { q } : at ? { status: at } : {}).toString()
  const { data, isLoading, error, refetch, older } = useOlder<LabOrder>(['lab-orders', params], `/lab/orders${params ? `?${params}` : ''}`, work && !q ? 300 : 100, { refetchInterval: 10_000 })
  const now = Date.now()
  // Work waits in the order it came; what is late comes first.
  const rows = work && !q ? [...(data ?? [])].sort((a, b) => Number(timing(b, now).late) - Number(timing(a, now).late) || (a.collectedAt ?? a.createdAt).localeCompare(b.collectedAt ?? b.createdAt)) : data ?? []
  const act = (o: LabOrder) => (o.status === 'ORDERED' && can('lab:write') ? 'Take sample' : o.status === 'COLLECTED' && can('lab:write') ? 'Enter results' : o.status === 'RESULTED' && can('lab:verify') ? 'Check' : 'Open')
  return (
    <>
      <Toolbar>
        <SearchBox value={text} onChange={setText} label="Find an order" placeholder="Patient, order number or tube label" className="w-full sm:w-80" />
        {tab === 'orders' && !q && <div className="w-44"><Select ariaLabel="Status" value={only} onChange={setOnly} options={[{ value: '', label: 'Every status' }, ...(Object.keys(STATUS_WORD) as Status[]).map((s) => ({ value: s, label: STATUS_WORD[s] }))]} /></div>}
        {q && <p className="text-sm text-muted">Showing matches from every status.</p>}
      </Toolbar>
      <Table label="Lab orders" dense minWidth={690} head={['Patient', 'Tests', 'Order', 'Time', 'Bill', ...(work && !q ? [] : ['Status']), { label: '', sr: 'Action', right: true }]}
        empty={error && !data ? <LoadError error={error} retry={() => void refetch()} what="The orders" /> : isLoading ? <Loading /> : rows.length === 0 ? <Empty>{q ? `Nothing here matches “${q}”.` : work?.none ?? 'No lab orders here.'}</Empty> : undefined}>
        {rows.map((o) => {
          const t = timing(o, now), a = act(o)
          return (
            <tr key={o.id} className={rowCls} onClick={() => onOpen(o.id)}>
              <td className="min-w-32"><button type="button" className="rounded text-left font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200" onClick={(e) => { e.stopPropagation(); onOpen(o.id) }}>{o.patient.fullName}</button><span className="block whitespace-nowrap text-xs text-muted">{o.patient.patientNo}</span></td>
              <td className="min-w-40 max-w-72">{o.items.map((i) => i.testName).join(', ')}{o.items.some((i) => isCritical(i.flag)) && <Pill className="ml-2 bg-red-50 text-red-700">Critical</Pill>}<span className="block text-xs text-muted">{samples(o)}{o.rejectionReason && o.status === 'ORDERED' && <span className="font-medium text-red-700"> · New sample needed: {o.rejectionReason}</span>}</span></td>
              <td className="whitespace-nowrap">{o.orderNo}<span className="block text-xs text-muted">{o.sampleBarcode ? `Tube ${o.sampleBarcode}` : when(o.createdAt)}</span></td>
              <td className={clsx('whitespace-nowrap', t.late ? 'font-semibold text-red-700' : 'text-muted')}>{t.text}</td>
              <td className={clsx(numCls, '!text-left')}>{!o.invoice ? <span className="text-muted">Inpatient bill</span> : o.invoice.status === 'PAID' ? <span className="text-muted">Paid</span> : o.invoice.status === 'VOID' ? <span className="text-muted">Void</span> : <span className="font-medium text-amber-800">{rupees(dueOf(o.invoice))} due</span>}</td>
              {!(work && !q) && <td><Pill className={ORDER_STATUS[o.status]}>{STATUS_WORD[o.status]}</Pill>{o.reportVersion > 1 && <span className="mt-0.5 block text-xs font-semibold text-red-700">Corrected</span>}</td>}
              <td className="text-right"><Button type="button" size="sm" variant={a === 'Open' ? 'quiet' : 'ghost'} aria-label={`${a}: ${o.patient.fullName}, ${o.orderNo}`} onClick={(e) => { e.stopPropagation(); onOpen(o.id) }}>{a}</Button></td>
            </tr>
          )
        })}
      </Table>
      {older}
    </>
  )
}

export default function Lab() {
  const [params, setParams] = useSearchParams()
  const { can, me } = useAuth()
  const { openCamera } = useScan()
  // The front desk follows orders and hands over reports; the values and the alerts about them are not part of its work.
  const results = can('clinical:read', 'lab:write', 'lab:verify'), canWrite = can('lab:write'), canVerify = can('lab:verify')
  const stats = useQuery({ queryKey: ['lab-stats'], queryFn: () => api<Stats>('/lab/stats'), refetchInterval: 10_000, placeholderData: keepPreviousData })
  const s = stats.data, analysers = !!me?.tenant && [...me.tenant.features, ...me.tenant.readOnlyFeatures].includes('lab_machines') && can('lab:machines', 'lab:write', 'lab:verify')
  const machines = useQuery({ queryKey: ['lab-machines'], queryFn: () => api<MachineList>('/lab/machines'), enabled: analysers, refetchInterval: 30_000 })
  const tabs: { key: Tab; label: string; count?: number; alert?: boolean }[] = [
    { key: 'collect', label: 'To collect', count: s?.ordered }, { key: 'result', label: 'To result', count: s?.collected }, { key: 'verify', label: 'To verify', count: s?.resulted }, { key: 'orders', label: 'All orders' },
    ...(results ? [{ key: 'alerts' as const, label: 'Critical and corrected', count: s?.critical, alert: true }] : []), ...(can('lab:write', 'lab:verify', 'lab:qc') ? [{ key: 'qc' as const, label: 'Quality control' }] : []), ...(analysers ? [{ key: 'machines' as const, label: 'Analysers', count: machines.data?.exceptions, alert: true }] : []), { key: 'catalog', label: 'Tests and prices' }, { key: 'rules', label: 'Rules' },
  ]
  const usual: Tab = canWrite ? 'collect' : canVerify ? 'verify' : 'orders'
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? usual
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true })
  const [alertView, setAlertView] = useState<'open' | 'recent'>('open')
  const [adding, setAdding] = useState(false)
  const openId = params.get('order')
  const open = useCallback((id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('order', id); else n.delete('order'); return n }, { replace: true }), [setParams])

  // A label scanned on this page opens its own order. Nothing is marked as collected until a person has looked at the name.
  useScanner(async (code) => {
    if (openId) return false
    const r = await api<{ kind: string; title: string; message: string; order?: { id: string } }>('/scan', { method: 'POST', body: JSON.stringify({ code, action: 'look' }) }).catch((e: Error) => ({ kind: 'ERROR', title: 'Not found', message: e.message, order: undefined }))
    if (r.order) open(r.order.id); else toast(`${r.title}. ${r.message}`, 'bad')
    return true
  })

  return (
    <div>
      <PageHeader title="Laboratory" sub={canWrite ? 'Scan a label to open its order.' : canVerify ? 'Check results and release reports.' : 'Follow orders and give out finished reports.'}>
        {canWrite && <Button variant="ghost" onClick={() => openCamera()}><ScanLine size={16} /> Scan a label</Button>}
        {canWrite && <Button onClick={() => setAdding(true)}><Plus size={16} /> New order</Button>}
      </PageHeader>
      {s && !['catalog', 'rules', 'qc', 'machines'].includes(tab) && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {results && <Kpi label="Critical, nobody told yet" value={s.critical} tone={s.critical ? 'alert' : 'plain'} sub={s.critical ? 'Tell the doctor now' : 'None waiting'} onClick={() => { setAlertView('open'); setTab('alerts') }} />}
          <Kpi label="Late" value={s.late} tone={s.late ? 'warn' : 'plain'} sub="Past the time the test should take" onClick={() => setTab(tab === 'result' ? 'verify' : 'result')} />
          <Kpi label="Reports given out today" value={s.releasedToday} />
          <Kpi label="On time, last 7 days" value={s.releasedWeek ? `${Math.round((s.onTimeWeek / s.releasedWeek) * 100)}%` : '-'} sub={s.releasedWeek ? `${s.onTimeWeek} of ${s.releasedWeek} reports` : 'No reports yet'} />
        </div>
      )}
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={tabs} /></div>
      {tab === 'qc' ? <QualityControl /> : tab === 'machines' ? <Machines onOpen={open} /> : tab === 'catalog' ? <Catalog /> : tab === 'rules' ? <Rules /> : tab === 'alerts' ? (
        <div className="space-y-4">
          <div className="w-52"><Select ariaLabel="Which alerts" value={alertView} onChange={setAlertView} options={[{ value: 'open', label: 'Still waiting' }, { value: 'recent', label: 'The last 7 days' }]} /></div>
          <LabAlerts full view={alertView} onOpenOrder={open} />
        </div>
      ) : <Orders key={tab} tab={tab} onOpen={open} />}
      {openId && <OrderModal key={openId} id={openId} onClose={() => open(null)} />}
      {adding && <NewOrderModal onClose={() => setAdding(false)} onMade={open} />}
    </div>
  )
}
