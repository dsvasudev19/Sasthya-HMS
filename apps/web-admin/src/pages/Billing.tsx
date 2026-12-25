import { Empty, Kpi, numCls, PageHeader, Pill, rowCls, SearchBox, Table, Tabs, Toolbar } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import InvoiceModal, { BILL_STATUS } from '../components/InvoiceModal'
import { Load } from '../components/States'
import NewInvoiceModal from '../components/NewInvoiceModal'
import Select from '../components/Select'
import { Button } from '../components/ui'
import { api } from '../lib/api'
import { useOlder } from '../lib/older'
import { fmtDate, rupees } from '../lib/format'
import { dueOf, methodLabel } from '../lib/money'
import type { Collections, InvoiceRow } from '../lib/types'
import Cheques from './billing/Cheques'
import CreditNotes from './billing/CreditNotes'
import Day from './billing/Day'
import Deposits from './billing/Deposits'
import Discounts, { useAsks } from './billing/Discounts'
import Unbilled from './billing/Unbilled'
import Unmatched from './billing/Unmatched'

type Bill = InvoiceRow & { patientDuePaise: number }
interface Dues { bills: number; patientsPaise: number; companiesPaise: number; overMonth: { bills: number; paise: number } }
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

/** The desk's own list: what is waiting to be paid, and every bill behind it. */
function Bills({ toBill, onToBill, onDay }: { toBill?: { count: number; pendingPaise: number }; onToBill: () => void; onDay: () => void }) {
  const { can, branchId } = useAuth()
  const [params, setParams] = useSearchParams()
  const status = params.get('status') ?? 'DUE'
  // A figure in a report opens here with the bills it was added up from.
  const narrow = Object.fromEntries((['from', 'to', 'doctorId', 'discounted'] as const).flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []))) as Partial<Record<'from' | 'to' | 'doctorId' | 'discounted', string>>
  const narrowed = Object.keys(narrow).length > 0
  const change = (v: string) => setParams((old) => { const n = new URLSearchParams(old); if (v === 'DUE') n.delete('status'); else n.set('status', v); return n })
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  // A scanned bill barcode arrives as /billing?invoice=<id> and opens straight to payment.
  useEffect(() => { const id = params.get('invoice'); if (id) { setOpen(id); setParams({}, { replace: true }) } }, [params, setParams])
  const find = q.trim()
  // Somebody looking for a bill by name or number wants it whatever its state.
  const bills = useOlder<Bill>(['invoices', status, find, narrow], `/invoices?${new URLSearchParams(find ? { q: find } : { ...(status === 'ALL' ? {} : { status }), ...narrow })}`, 100)
  const dues = useQuery({ queryKey: ['dues', branchId], queryFn: () => api<Dues>('/billing/dues') })
  const day = useQuery({ queryKey: ['collections', today(), branchId], queryFn: () => api<Collections>(`/billing/collections?date=${today()}`) })
  const ways = day.data ? (Object.entries(day.data.byMethod).filter(([, v]) => v !== 0).map(([k, v]) => `${methodLabel(k)} ${rupees(v)}`).join(' · ')) : ''
  return (
    <div>
      <div className="mb-5 grid gap-3 md:grid-cols-3">
        <Kpi label="Care given, not billed yet" value={toBill ? toBill.count : '…'} sub={toBill?.count ? (toBill.pendingPaise > 0 ? `${rupees(toBill.pendingPaise)} noted so far` : 'to be billed or settled') : 'everything is billed'} tone={toBill?.count ? 'warn' : 'plain'} onClick={onToBill} />
        <Kpi label="Patients have to pay" value={dues.data ? rupees(dues.data.patientsPaise) : '…'} sub={dues.data ? `${dues.data.bills} ${dues.data.bills === 1 ? 'bill' : 'bills'}${dues.data.companiesPaise ? `, and companies ${rupees(dues.data.companiesPaise)}` : ''}${dues.data.overMonth.bills ? ` · ${rupees(dues.data.overMonth.paise)} is over a month old` : ''}` : undefined} onClick={() => { setQ(''); setParams({}) }} />
        <Kpi label="Received today" value={day.data ? rupees(day.data.collectedPaise) : '…'} sub={ways || (day.data ? 'nothing yet' : undefined)} onClick={onDay} />
      </div>
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Bill number, patient name or mobile" label="Find a bill" className="w-80 max-sm:w-full" />
        <div className="w-48"><Select value={find ? 'ALL' : status} disabled={!!find} onChange={change} ariaLabel="Which bills" options={[{ value: 'DUE', label: 'To be paid' }, ...(status === 'BILLED' ? [{ value: 'BILLED', label: 'All but cancelled' }] : []), { value: 'PAID', label: 'Paid' }, { value: 'REFUNDED', label: 'Refunded' }, { value: 'VOID', label: 'Cancelled' }, { value: 'ALL', label: 'All bills' }]} /></div>
        {can('billing:write') && <Button className="ml-auto" onClick={() => setAdding(true)}><Plus size={16} /> New bill</Button>}
      </Toolbar>
      {narrowed && !find && <p className="mb-3 flex flex-wrap items-center gap-2 text-sm"><span className="rounded-xl bg-brand-50 px-3 py-1.5 font-medium text-brand-800 ring-1 ring-brand-200">{[narrow.discounted && 'Bills with a discount', narrow.doctorId && `Visits and admissions of ${params.get('doctor') ?? 'one doctor'}`, (narrow.from || narrow.to) && `${narrow.from ? fmtDate(narrow.from) : 'the start'} to ${narrow.to ? fmtDate(narrow.to) : 'today'}`].filter(Boolean).join(', ')}</span><button type="button" className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-400" onClick={() => setParams({})}>Show all bills to be paid</button></p>}
      <Load q={bills} what="The bills">{(data) => (
        <Table label="Bills" minWidth={680} head={['Bill', 'Patient', 'Date', 'Status', { label: 'Total', right: true }, { label: 'Received', right: true, className: 'hidden xl:table-cell' }, { label: 'Due', right: true }, { label: '', sr: 'Actions' }]}
          empty={data.length ? undefined : find ? <Empty>No bill matches “{find}”.</Empty> : status === 'DUE' ? <Empty>Every bill is paid. Choose “All bills” to look at older ones.</Empty> : <Empty>No bills here.</Empty>}>
          {data.map((i) => (
            <tr key={i.id} className={rowCls} onClick={() => setOpen(i.id)}>
              <td className="whitespace-nowrap"><button type="button" className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-400" onClick={(e) => { e.stopPropagation(); setOpen(i.id) }}>{i.invoiceNo}</button></td>
              <td className="min-w-32">{i.patient?.fullName ?? i.customerName ?? 'Walk-in'}{i.patient && <span className="block text-xs text-muted">{i.patient.patientNo}</span>}</td>
              <td className="whitespace-nowrap text-muted">{fmtDate(i.createdAt)}</td>
              <td><Pill className={BILL_STATUS[i.status].cls}>{BILL_STATUS[i.status].label}</Pill></td>
              <td className={numCls}>{rupees(i.totalPaise)}</td><td className={`${numCls} hidden text-muted xl:table-cell`}>{rupees(i.paidPaise)}</td>
              <td className={`${numCls} font-semibold`}>{i.patientDuePaise > 0 ? rupees(i.patientDuePaise) : dueOf(i) > 0 ? <span className="text-xs font-normal text-muted">company to pay</span> : <span className="font-normal text-muted">-</span>}</td>
              <td className="text-right">{can('billing:write') && i.patientDuePaise > 0 && <Button size="sm" variant="ghost" aria-label={`Take payment for ${i.invoiceNo}`} onClick={(e) => { e.stopPropagation(); setOpen(i.id) }}>Take payment</Button>}</td>
            </tr>
          ))}
        </Table>
      )}</Load>
      {bills.older}
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
      {adding && <NewInvoiceModal onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); setOpen(id) }} />}
    </div>
  )
}

type Tab = 'invoices' | 'unbilled' | 'advances' | 'collections' | 'cheques' | 'unmatched' | 'discounts' | 'notes'
type Group = Tab | 'follow'
const FOLLOW: Tab[] = ['cheques', 'unmatched', 'discounts', 'notes']

/** Everything about money in one place. A pharmacy on its own has no hospital billing, so it gets the parts that belong to its counter. */
export default function Billing({ pharmacy = false }: { pharmacy?: boolean }) {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  // The desk makes bills and takes money. Cheques, payments without a bill and discounts are for whoever may settle them.
  const see = can('billing:read'), settles = can('billing:close'), decides = can('billing:discount_approve', 'billing:close')
  const cheques = useQuery({ queryKey: ['cheques', 'count'], queryFn: () => api<{ total: number }>('/billing/cheques?page=1&pageSize=1'), enabled: settles })
  const online = useQuery({ queryKey: ['unmatched', 'count'], queryFn: () => api<{ total: number }>('/billing/unmatched?status=OPEN&page=1&pageSize=1'), enabled: settles })
  const asks = useAsks(decides)
  const waiting = useQuery({ queryKey: ['unbilled', 'count'], queryFn: () => api<{ count: number; pendingPaise: number }>('/billing/unbilled?days=30&page=1&pageSize=1'), enabled: see && !pharmacy })
  const parts: { k: Tab; label: string; show: boolean; n?: number }[] = [
    { k: 'cheques', label: 'Cheques', show: settles, n: cheques.data?.total }, { k: 'unmatched', label: 'Online payments without a bill', show: settles, n: online.data?.total },
    { k: 'discounts', label: 'Discounts', show: decides, n: asks.data?.filter((a) => !a.mine).length }, { k: 'notes', label: 'Credit notes', show: see },
  ]
  const follow = parts.filter((p) => p.show), waitingFor = follow.reduce((a, p) => a + (p.n ?? 0), 0)
  const all: { key: Group; label: string; show: boolean; count?: number; alert?: boolean }[] = [
    { key: 'invoices', label: 'Bills', show: see && !pharmacy }, { key: 'unbilled', label: 'To bill', show: see && !pharmacy, count: waiting.data?.count, alert: true },
    { key: 'advances', label: 'Deposits', show: see && !pharmacy }, { key: 'collections', label: 'Day and closing', show: see },
    { key: 'follow', label: settles ? 'To follow up' : decides ? 'Discounts and credit notes' : 'Credit notes', show: follow.length > 0, count: waitingFor, alert: true },
  ]
  const tabs = all.filter((t) => t.show)
  const asked = params.get('tab') as Group | null
  const inside = follow.find((p) => p.k === asked) ?? follow.find((p) => p.n) ?? follow[0]
  const tab = (asked && FOLLOW.includes(asked as Tab) ? 'follow' : tabs.find((t) => t.key === asked)?.key) ?? tabs[0]?.key
  const go = (k: Group) => setParams(k === tabs[0]!.key ? {} : { tab: k })
  return (
    <div className="pb-6">
      <PageHeader title={pharmacy ? 'Money' : 'Billing'} sub={pharmacy ? 'What came in, day by day, and what is still open.' : 'Bills to make, money to take, and the day’s closing.'} />
      <CashLimitOff />
      {tabs.length === 0 ? <Empty>You do not have access to billing.</Empty> : <div className="mb-5"><Tabs value={tab!} onChange={go} tabs={tabs} /></div>}
      {tab === 'invoices' && <Bills toBill={waiting.data} onToBill={() => go('unbilled')} onDay={() => go('collections')} />}
      {tab === 'unbilled' && <Unbilled />}
      {tab === 'advances' && <Deposits />}
      {tab === 'collections' && <Day />}
      {tab === 'follow' && inside && (
        <>
          {follow.length > 1 && <div role="group" aria-label="What to follow up" className="mb-5 flex flex-wrap gap-1.5">{follow.map((p) => <button key={p.k} type="button" aria-pressed={p === inside} onClick={() => setParams({ tab: p.k })} className={clsx('rounded-full px-3.5 py-1.5 text-sm font-medium outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', p === inside ? 'bg-brand-50 text-brand-800 ring-brand-300' : 'text-muted ring-line hover:text-ink')}>{p.label}{!!p.n && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">{p.n}</span>}</button>)}</div>}
          {inside.k === 'cheques' ? <Cheques /> : inside.k === 'unmatched' ? <Unmatched /> : inside.k === 'discounts' ? <Discounts /> : <CreditNotes />}
        </>
      )}
    </div>
  )
}

/** Shown to everyone who takes money while the block is off, so nobody believes it is still watching. */
function CashLimitOff() {
  const { can } = useAuth()
  const { data } = useQuery({ queryKey: ['settings', 'money'], queryFn: () => api<{ cashLimitOn?: boolean }>('/settings/money') })
  if (data?.cashLimitOn !== false) return null
  return <p role="status" className="mb-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">The ₹2,00,000 cash limit is switched off for this hospital. The system no longer stops cash above it. {can('billing:controls') && <Link to="/settings?tab=money" className="font-semibold underline underline-offset-2">Open money limits</Link>}</p>
}
