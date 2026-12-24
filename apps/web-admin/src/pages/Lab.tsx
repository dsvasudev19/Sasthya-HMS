import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import LabAlerts from '../components/LabAlerts'
import { Button } from '../components/ui'
import { api } from '../lib/api'
import { useOlder } from '../lib/older'
import { fmtDate, rupees } from '../lib/format'
import { dueOf } from '../lib/money'
import { isCritical } from '../lib/lab'
import type { LabOrder } from '../lib/types'
import Catalog from './lab/Catalog'
import NewOrderModal from './lab/NewOrderModal'
import OrderModal from './lab/OrderModal'
import Rules from './lab/Rules'
import { LoadError } from '../components/States'
import { ORDER_STATUS, STATUS_WORD } from './lab/status'

const TABS = [['orders', 'Orders'], ['alerts', 'Alerts'], ['catalog', 'Tests and prices'], ['rules', 'Rules']] as const
type Tab = (typeof TABS)[number][0]

export default function Lab() {
  const [params, setParams] = useSearchParams()
  const { can } = useAuth()
  // The front desk follows orders and hands over reports; the values and the alerts about them are not part of its work.
  const results = can('clinical:read', 'lab:write', 'lab:verify')
  const tabs = TABS.filter(([k]) => k !== 'alerts' || results)
  const tab = tabs.find(([k]) => k === params.get('tab'))?.[0] ?? 'orders'
  const setTab = (t: Tab) => setParams(t === 'orders' ? {} : { tab: t }, { replace: true })
  const [alertView, setAlertView] = useState<'open' | 'recent'>('open')
  const [openError, setOpenError] = useState('')
  const [status, setStatus] = useState<'' | LabOrder['status']>('')
  const [open, setOpen] = useState<LabOrder | null>(null)
  const [adding, setAdding] = useState(false)

  const openOrder = useCallback((id: string) => {
    api<LabOrder>(`/lab/orders/${id}`)
      .then((o) => { setOpenError(''); setOpen(o) })
      .catch((e: Error) => setOpenError(`That order could not be opened: ${e.message}. It may belong to another branch.`))
  }, [])
  useEffect(() => {
    const id = params.get('order')
    if (id) {
      setParams({}, { replace: true })
      openOrder(id)
    }
  }, [params, setParams, openOrder])

  // Matches the server: orders placed at the desk need lab:write. A doctor orders inside the visit.
  const canOrder = can('lab:write')

  const { data = [], isLoading, error, refetch, older } = useOlder<LabOrder>(['lab-orders', status], `/lab/orders${status ? `?status=${status}` : ''}`, 100, { refetchInterval: 20_000 })

  const { data: stats } = useQuery({
    queryKey: ['lab-stats'],
    queryFn: () => api<{ ordered: number; collected: number; resulted: number; released: number; critical: number }>('/lab/stats'),
    refetchInterval: 15_000,
  })

  const chips: { v: '' | LabOrder['status']; label: string }[] = [
    { v: '', label: 'All' },
    { v: 'ORDERED', label: 'To collect' },
    { v: 'COLLECTED', label: 'To result' },
    { v: 'RESULTED', label: 'To verify' },
    { v: 'RELEASED', label: 'Released' },
    { v: 'CANCELLED', label: 'Cancelled' },
  ]

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Laboratory</h1>
        <div className="flex rounded-full bg-surface p-1 ring-1 ring-line">
          {tabs.map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={clsx('rounded-full px-5 py-2 text-sm font-medium', tab === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'orders' && canOrder && (
          <Button className="ml-auto" onClick={() => setAdding(true)}>
            <Plus size={18} /> New order
          </Button>
        )}
      </div>

      {stats && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-2xl bg-surface p-3.5 ring-1 ring-line">
            <p className="text-xs font-medium text-muted">To collect</p>
            <p className="text-2xl font-bold text-ink">{stats.ordered}</p>
          </div>
          <div className="rounded-2xl bg-amber-50/70 p-3.5 ring-1 ring-amber-200">
            <p className="text-xs font-medium text-amber-800">To result</p>
            <p className="text-2xl font-bold text-amber-900">{stats.collected}</p>
          </div>
          <div className="rounded-2xl bg-brand-50/70 p-3.5 ring-1 ring-brand-200">
            <p className="text-xs font-medium text-brand-800">To verify and release</p>
            <p className="text-2xl font-bold text-brand-900">{stats.resulted}</p>
          </div>
          <div className="rounded-2xl bg-emerald-50/70 p-3.5 ring-1 ring-emerald-200">
            <p className="text-xs font-medium text-emerald-800">Released</p>
            <p className="text-2xl font-bold text-emerald-900">{stats.released}</p>
          </div>
          {results && <button type="button" onClick={() => setTab('alerts')} className={clsx('rounded-2xl p-3.5 text-left ring-1 transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200', stats.critical > 0 ? 'bg-red-50 ring-red-300 hover:bg-red-100' : 'bg-surface ring-line hover:bg-white')}>
            <p className={clsx('text-xs font-medium', stats.critical > 0 ? 'text-red-700' : 'text-muted')}>Critical, not acknowledged</p>
            <p className={clsx('text-2xl font-bold', stats.critical > 0 ? 'text-red-600' : 'text-ink')}>{stats.critical}</p>
          </button>}
        </div>
      )}

      {openError && <p role="alert" className="mb-4 text-sm text-red-600">{openError}</p>}

      {tab === 'catalog' ? <Catalog /> : tab === 'rules' ? <Rules /> : tab === 'alerts' ? (
        <div className="space-y-4">
          <div className="flex gap-2">{([['open', 'Waiting'], ['recent', 'Last 7 days']] as const).map(([k, label]) => <button key={k} type="button" onClick={() => setAlertView(k)} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', alertView === k ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{label}</button>)}</div>
          <LabAlerts full view={alertView} onOpenOrder={openOrder} />
        </div>
      ) : (
        <>
          <div className="mb-4 empty:hidden"><LabAlerts onOpenOrder={openOrder} /></div>
          <div className="mb-4 flex flex-wrap gap-2">
            {chips.map((c) => (
              <button
                key={c.v}
                onClick={() => setStatus(c.v)}
                className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', status === c.v ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-surface text-xs font-semibold">
                <tr>
                  {['Order', 'Patient', 'Tests', 'Bill', 'Status'].map((h) => (
                    <th key={h} className="px-4 py-3.5">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.map((o) => (
                  <tr key={o.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(o)}>
                    <td className="px-4 py-3.5 font-semibold">
                      <button className="whitespace-nowrap text-left outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(o) }}>{o.orderNo}</button>
                      <div className="text-xs font-normal text-muted">{fmtDate(o.createdAt)}</div>
                    </td>
                    <td className="px-4 py-3.5">
                      {o.patient.fullName}
                      <div className="text-xs text-muted">{o.patient.patientNo}</div>
                    </td>
                    <td className="px-4 py-3.5 text-muted">
                      {o.items.map((i) => i.testName).join(', ')}
                      {o.items.some((i) => isCritical(i.flag)) && <span className="ml-2 font-bold text-red-600">CRITICAL</span>}
                    </td>
                    <td className="px-4 py-3.5">
                      {o.invoice ? (
                        <span className={o.invoice.status === 'PAID' ? 'text-brand-700' : 'font-semibold text-red-600'}>
                          {o.invoice.status === 'PAID' ? 'Paid' : `${rupees(dueOf(o.invoice))} due`}
                        </span>
                      ) : (
                        <span className="text-muted">On the inpatient bill</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <span className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${ORDER_STATUS[o.status]}`}>{STATUS_WORD[o.status]}</span>
                      {o.reportVersion > 1 && <span className="ml-2 text-xs font-semibold text-red-700">Amended</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {error && <LoadError error={error} retry={() => void refetch()} what="The orders" />}
            {isLoading && <p className="py-10 text-center text-sm text-muted">Loading orders…</p>}
            {!isLoading && !error && data.length === 0 && <p className="py-10 text-center text-sm text-muted">No lab orders here.</p>}
          </div>
          {older}
        </>
      )}

      {open && <OrderModal key={open.id} initial={open} onClose={() => setOpen(null)} />}
      {adding && <NewOrderModal onClose={() => setAdding(false)} />}
    </div>
  )
}
