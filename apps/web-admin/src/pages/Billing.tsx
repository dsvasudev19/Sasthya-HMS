import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, Search } from 'lucide-react'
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
import { dueOf } from '../lib/money'
import type { InvoiceRow } from '../lib/types'
import Cheques from './billing/Cheques'
import CreditNotes from './billing/CreditNotes'
import Day from './billing/Day'
import Deposits from './billing/Deposits'
import Discounts, { useAsks } from './billing/Discounts'
import Unbilled from './billing/Unbilled'
import Unmatched from './billing/Unmatched'

function Invoices() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  // A scanned bill barcode arrives as /billing?invoice=<id> and opens straight to payment.
  useEffect(() => { const id = params.get('invoice'); if (id) { setOpen(id); setParams({}, { replace: true }) } }, [params, setParams])
  const bills = useOlder<InvoiceRow>(['invoices', status, q], `/invoices?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) })}`, 100)
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="w-44"><Select value={status} onChange={setStatus} ariaLabel="Which bills" options={[{ value: '', label: 'All bills' }, { value: 'UNPAID', label: 'Unpaid' }, { value: 'PARTIAL', label: 'Part paid' }, { value: 'PAID', label: 'Paid' }, { value: 'REFUNDED', label: 'Refunded' }, { value: 'VOID', label: 'Void' }]} /></div>
        <div className="ml-auto flex min-w-60 items-center gap-2 rounded-full bg-surface px-4 py-2.5 ring-1 ring-line">
          <Search size={16} className="text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Bill or credit note number, or patient" aria-label="Search bills" className="w-full bg-transparent text-sm outline-none" />
        </div>
        {can('billing:write') && <Button onClick={() => setAdding(true)}><Plus size={18} /> New bill</Button>}
      </div>
      <Load q={bills} what="The bills">{(data) => <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold"><tr>{['Bill', 'Patient', 'Date', 'Total', 'Paid', 'Due', 'Status'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {data.map((i) => (
              <tr key={i.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(i.id)}>
                <td className="whitespace-nowrap px-4 py-3.5 font-semibold"><button className="focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(i.id) }}>{i.invoiceNo}</button></td>
                <td className="px-4 py-3.5">{i.patient?.fullName ?? i.customerName ?? 'Walk-in'}</td>
                <td className="px-4 py-3.5 text-muted">{fmtDate(i.createdAt)}</td>
                <td className="px-4 py-3.5">{rupees(i.totalPaise)}</td>
                <td className="px-4 py-3.5 text-muted">{rupees(i.paidPaise)}</td>
                <td className="px-4 py-3.5 font-semibold">{dueOf(i) > 0 ? rupees(dueOf(i)) : <span className="font-normal text-muted">-</span>}</td>
                <td className="px-4 py-3.5"><span className={`rounded-full px-3 py-1 text-xs font-semibold ${BILL_STATUS[i.status].cls}`}>{BILL_STATUS[i.status].label}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.length === 0 && <p className="py-10 text-center text-sm text-muted">No bills found.</p>}
      </div>}</Load>
      {bills.older}
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
      {adding && <NewInvoiceModal onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); setOpen(id) }} />}
    </div>
  )
}

type Tab = 'invoices' | 'unbilled' | 'notes' | 'advances' | 'collections' | 'cheques' | 'unmatched' | 'discounts'

/** Everything about money in one place. A pharmacy on its own has no hospital billing, so it gets the parts that belong to its counter. */
export default function Billing({ pharmacy = false }: { pharmacy?: boolean }) {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const see = can('billing:read'), decides = can('billing:discount_approve', 'billing:close')
  const cheques = useQuery({ queryKey: ['cheques'], queryFn: () => api<unknown[]>('/billing/cheques'), enabled: see })
  const online = useQuery({ queryKey: ['unmatched', 'OPEN'], queryFn: () => api<unknown[]>('/billing/unmatched?status=OPEN'), enabled: see })
  const asks = useAsks(decides)
  const waiting = useQuery({ queryKey: ['unbilled', '30'], queryFn: () => api<{ count: number }>('/billing/unbilled?days=30'), enabled: see && !pharmacy })
  const all: { k: Tab; label: string; show: boolean; n?: number }[] = [
    { k: 'invoices', label: 'Bills', show: see && !pharmacy }, { k: 'unbilled', label: 'Care given, not billed', show: see && !pharmacy, n: waiting.data?.count }, { k: 'notes', label: 'Credit notes', show: see },
    { k: 'advances', label: 'Deposits', show: see && !pharmacy }, { k: 'collections', label: 'Day and closing', show: see },
    { k: 'cheques', label: 'Cheques', show: see && (!pharmacy || !!cheques.data?.length), n: cheques.data?.length }, { k: 'unmatched', label: 'Online, no bill', show: see && (!pharmacy || !!online.data?.length), n: online.data?.length }, { k: 'discounts', label: 'Discounts', show: decides, n: asks.data?.filter((a) => !a.mine).length },
  ]
  const tabs = all.filter((t) => t.show)
  const tab = tabs.find((t) => t.k === params.get('tab'))?.k ?? tabs[0]?.k
  return (
    <div className="pb-6">
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">{pharmacy ? 'Money' : 'Billing'}</h1>
        <div role="tablist" aria-label="Billing" className="flex flex-wrap rounded-2xl bg-surface p-1 ring-1 ring-line">
          {tabs.map((t) => (
            <button key={t.k} role="tab" aria-selected={tab === t.k} onClick={() => setParams(t.k === tabs[0]!.k ? {} : { tab: t.k })} className={clsx('rounded-xl px-4 py-2 text-sm font-medium', tab === t.k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}>{t.label}{!!t.n && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">{t.n}</span>}</button>
          ))}
        </div>
      </div>
      <CashLimitOff />
      {tab === 'invoices' ? <Invoices /> : tab === 'unbilled' ? <Unbilled /> : tab === 'notes' ? <CreditNotes /> : tab === 'advances' ? <Deposits /> : tab === 'collections' ? <Day /> : tab === 'cheques' ? <Cheques /> : tab === 'unmatched' ? <Unmatched /> : tab === 'discounts' ? <Discounts /> : <p className="text-sm text-muted">You do not have access to billing.</p>}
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
