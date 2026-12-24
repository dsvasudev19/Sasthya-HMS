import { Button, Empty, Load, numCls, PageHeader, Pill, SearchBox, Select, Table, Toolbar } from '@hms/ui-web'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type { PriceView } from '../components/Price'
import { api } from '../lib/api'
import { daysTo, fmtDate, many, rupees } from '../lib/format'
import { INVOICE, KIND, PLAN, STATUS, whySuspended, type Status } from '../lib/words'

interface Row { id: string; name: string; kind: string; status: Status; planCode: string; trialEndsAt: string | null; createdAt: string; staff: number; patients: number; suspendedReason: string | null; billingGraceUntil: string | null; handoverUntil: string | null; price: PriceView | null; lastInvoice: { status: keyof typeof INVOICE; totalPaise: number; dueDate: string } | null }
const note = (t: Row) => t.status === 'TRIAL' && t.trialEndsAt ? (daysTo(t.trialEndsAt) >= 0 ? `until ${fmtDate(t.trialEndsAt)}` : `ended ${fmtDate(t.trialEndsAt)}`) : t.status === 'CLOSED' && t.handoverUntil ? `records until ${fmtDate(t.handoverUntil)}` : t.billingGraceUntil ? `more time until ${fmtDate(t.billingGraceUntil)}` : t.status === 'SUSPENDED' ? whySuspended(t.suspendedReason) : null

export default function Hospitals() {
  const nav = useNavigate(), [params, setParams] = useSearchParams()
  const asked = params.get('status') ?? '', status = (asked in STATUS ? asked : '') as '' | Status
  const [q, setQ] = useState('')
  const list = useQuery({ queryKey: ['hospitals', q.trim(), status], queryFn: () => api<Row[]>(`/platform/tenants?${new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(status ? { status } : {}) })}`), placeholderData: keepPreviousData })
  return (
    <div>
      <PageHeader title="Hospitals" sub="Every hospital, clinic and pharmacy that uses Swasthya."><Button onClick={() => nav('/hospitals/new')}><Plus size={16} /> Set up a hospital</Button></PageHeader>
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Name of the hospital" label="Find a hospital" className="w-80 max-sm:w-full" />
        <div className="w-44"><Select value={status} onChange={(v) => setParams(v ? { status: v } : {}, { replace: true })} ariaLabel="Account" options={[{ value: '', label: 'Every account' }, ...(Object.keys(STATUS) as Status[]).map((k) => ({ value: k, label: STATUS[k].label }))]} /></div>
      </Toolbar>
      <Load q={list} what="The list of hospitals">{(rows) => rows.length === 0 ? <Empty>{q || status ? 'No hospital matches.' : 'No hospital has been set up yet.'}</Empty> : (
        <>
          <Table label="Hospitals" minWidth={820} head={['Hospital', 'Account', 'Plan', { label: 'Staff', right: true }, { label: 'Patients', right: true }, 'Last invoice', 'Joined']}>
            {rows.map((t) => { const n = note(t); return (
              <tr key={t.id}>
                <td className="px-4 py-3"><Link to={`/hospitals/${t.id}`} className="font-semibold text-brand-700 hover:underline">{t.name}</Link><span className="block text-xs text-muted">{KIND[t.kind] ?? t.kind}</span></td>
                <td className="px-4 py-3"><Pill className={STATUS[t.status].cls}>{STATUS[t.status].label}</Pill>{n && <span className="mt-1 block max-w-48 text-xs text-muted">{n}</span>}</td>
                <td className="whitespace-nowrap px-4 py-3">{PLAN[t.planCode]}{t.price && t.price.planCode === t.planCode && <span className="block text-xs text-muted">{t.price.words} {t.price.state === 'WAITING' ? 'after the trial' : `until ${fmtDate(t.price.endsOn)}`}</span>}</td>
                <td className={`${numCls} px-4 py-3`}>{t.staff}</td><td className={`${numCls} px-4 py-3`}>{t.patients.toLocaleString('en-IN')}</td>
                <td className="whitespace-nowrap px-4 py-3">{t.lastInvoice ? <>{rupees(t.lastInvoice.totalPaise)}<span className={`block text-xs ${t.lastInvoice.status === 'DUE' && daysTo(t.lastInvoice.dueDate) < 0 ? 'font-semibold text-red-600' : 'text-muted'}`}>{t.lastInvoice.status === 'DUE' ? `${daysTo(t.lastInvoice.dueDate) < 0 ? 'overdue since' : 'due'} ${fmtDate(t.lastInvoice.dueDate)}` : INVOICE[t.lastInvoice.status].label}</span></> : <span className="text-muted">None yet</span>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtDate(t.createdAt)}</td>
              </tr>
            ) })}
          </Table>
          <p className="mt-2 text-xs text-muted">{rows.length === 200 ? 'The newest 200 are shown. Search by name for an older one.' : many(rows.length, 'account')}</p>
        </>
      )}</Load>
    </div>
  )
}
