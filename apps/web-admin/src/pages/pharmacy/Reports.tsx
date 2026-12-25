import { Empty, Kpi, LineChart, numCls, PageHeader, Panel, Table, Tabs, Toolbar } from '@hms/ui-web'
import { istDate } from '@hms/contracts'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import Period, { usePeriod } from '../../components/Period'
import Select from '../../components/Select'
import { Load, Problem } from '../../components/States'
import { Button } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees, shortRupees } from '../../lib/format'
import { methodLabel } from '../../lib/money'
import { usePaged } from '../../lib/paged'
import { everyDay } from '../../lib/period'
import Registers from './Registers'
import { csv } from './shared'

interface Sales { bills: number; totalPaise: number; taxPaise: number; returnsPaise: number; returnsCount: number; netPaise: number; byDay: { day: string; totalPaise: number; bills: number }[]; byMethod: { method: string; totalPaise: number }[]; topItems: { medicineId: string; name: string; qty: number; revenuePaise: number; marginPaise: number | null }[]; marginPaise: number; marginPercent: number | null; marginCoversPercent: number }
interface Stocked { medicineId: string; name: string; qty: number; costValuePaise: number; sellingValuePaise: number; costUnknown: boolean }
interface StockValue { unknown: number; costValuePaise: number; sellingValuePaise: number }
interface Expiry { id: string; medicine: string; branch: string; batchNo: string; expiryDate: string; qtyOnHand: number; expired: boolean; atRiskPaise: number }
const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

function SalesReport() {
  const period = usePeriod(), { from, to } = period
  const { branchId } = useAuth()
  const q = useQuery({ queryKey: ['rep-sales', from, to, branchId], queryFn: () => api<Sales>(`/pharmacy/reports/sales?from=${from}&to=${to}`), placeholderData: (d) => d })
  return (
    <>
      <Toolbar><Period p={period} />{q.data && <Button variant="ghost" className="ml-auto" onClick={() => csv(`pharmacy-sales-${from}-to-${to}.csv`, [['Day', 'Bills', 'Sales'], ...q.data!.byDay.map((d) => [d.day, d.bills, d.totalPaise / 100])])}><Download size={16} /> CSV</Button>}</Toolbar>
      <Load q={q} what="The sales">{(s) => {
        const days = everyDay(from, to), on = new Map(s.byDay.map((d) => [d.day, d]))
        return (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Sales after returns" value={rupees(s.netPaise)} sub={`${s.bills} ${s.bills === 1 ? 'bill' : 'bills'}`} />
              <Kpi label="Returns" value={rupees(s.returnsPaise)} sub={`${s.returnsCount} ${s.returnsCount === 1 ? 'return' : 'returns'}`} />
              <Kpi label="GST in the sales" value={rupees(s.taxPaise)} sub="before returns" />
              <Kpi label="Margin" value={s.marginPercent === null ? 'Not known' : rupees(s.marginPaise)} sub={s.marginPercent === null ? 'no cost is noted on what was sold' : `${s.marginPercent}% of sales${s.marginCoversPercent < 100 ? `, where the cost is known (${s.marginCoversPercent}%)` : ''}`} />
            </div>
            <Panel title="Sales by day">{s.bills === 0 ? <Empty>No sales in these dates.</Empty> : <LineChart labels={days.map(shortDay)} series={[{ name: 'Sales', values: days.map((d) => (on.get(d)?.totalPaise ?? 0)) }]} format={rupees} axis={shortRupees} />}</Panel>
            <div className="grid items-start gap-5 xl:grid-cols-[1fr_320px]">
              <div><h2 className="mb-2 text-sm font-semibold">Best sellers</h2>
                <Table label="Best sellers" minWidth={520} head={['Medicine', { label: 'Units', right: true }, { label: 'Sold for', right: true }, { label: 'Margin', right: true }]} empty={s.topItems.length ? undefined : <Empty>Nothing was sold in these dates.</Empty>}>{s.topItems.map((t) => <tr key={t.medicineId}><td className="font-medium">{t.name}</td><td className={numCls}>{t.qty}</td><td className={numCls}>{rupees(t.revenuePaise)}</td><td className={`${numCls} text-muted`}>{t.marginPaise === null ? '-' : rupees(t.marginPaise)}</td></tr>)}</Table>
                {s.topItems.length >= 15 && <p className="mt-1.5 text-xs text-muted">The 15 that brought in the most.</p>}</div>
              <Panel title="How it was paid">{s.byMethod.length === 0 ? <p className="text-sm text-muted">Nothing was paid in these dates.</p> : <ul className="space-y-2 text-sm">{s.byMethod.map((m) => <li key={m.method} className="flex justify-between"><span>{methodLabel(m.method)}</span><b className="tabular-nums">{rupees(m.totalPaise)}</b></li>)}</ul>}</Panel>
            </div>
          </div>
        )
      }}</Load>
    </>
  )
}

function StockReport() {
  const q = usePaged<Stocked, StockValue>(['rep-stock'], '/pharmacy/reports/stock-value')
  // The spreadsheet holds every medicine, not only the page on screen.
  const file = useMutation({
    mutationFn: async () => {
      const all = await api<{ items: Stocked[] }>('/pharmacy/reports/stock-value')
      csv('stock-value.csv', [['Medicine', 'Units', 'At cost', 'At MRP'], ...all.items.map((i) => [i.name, i.qty, i.costValuePaise / 100, i.sellingValuePaise / 100])])
    },
  })
  return (
    <Load q={q} what="The stock value">{(d) => (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Kpi label="Stock at cost" value={rupees(d.costValuePaise)} sub={d.unknown ? `the cost of ${d.unknown} ${d.unknown === 1 ? 'medicine is' : 'medicines is'} not fully known` : `${d.total} medicines, in date`} /><Kpi label="Stock at MRP" value={rupees(d.sellingValuePaise)} sub="what it would sell for" /></div>
        <Toolbar><Button variant="ghost" className="ml-auto" disabled={!d.total || file.isPending} onClick={() => file.mutate()}><Download size={16} /> CSV</Button></Toolbar>
        <Problem error={file.error} />
        <Table label="Stock value" minWidth={520} head={['Medicine', { label: 'Units', right: true }, { label: 'At cost', right: true }, { label: 'At MRP', right: true }]} empty={d.total ? undefined : <Empty>No stock in date.</Empty>}>{d.rows.map((i) => <tr key={i.medicineId}><td className="font-medium">{i.name}</td><td className={numCls}>{i.qty}</td><td className={numCls}>{i.costUnknown ? <span className="text-muted">{i.costValuePaise ? `over ${rupees(i.costValuePaise)}` : 'not known'}</span> : rupees(i.costValuePaise)}</td><td className={numCls}>{rupees(i.sellingValuePaise)}</td></tr>)}</Table>
        {q.pager}
      </div>
    )}</Load>
  )
}

function ExpiryReport() {
  const nav = useNavigate()
  const { can } = useAuth()
  const [days, setDays] = useState<'30' | '60' | '90' | '180'>('90')
  const q = usePaged<Expiry, { atRiskPaise: number; expiredPaise: number }>(['rep-exp'], '/pharmacy/reports/expiry', { days })
  return (
    <>
      <Toolbar><div className="w-56"><Select value={days} onChange={setDays} ariaLabel="How far ahead" options={(['30', '60', '90', '180'] as const).map((d) => ({ value: d, label: `Expires within ${d} days` }))} /></div>{can('pharmacy:read') && <Button variant="ghost" className="ml-auto" onClick={() => nav('/pharmacy/inventory?view=expiry')}>Write off or send away</Button>}</Toolbar>
      <Load q={q} what="The expiry list">{(d) => (
        <>
          <p className="mb-3 text-sm text-muted">{d.total ? <>These batches cost <b className="text-ink">{rupees(d.atRiskPaise)}</b>, of which <b className="text-ink">{rupees(d.expiredPaise)}</b> has already expired.</> : ''}</p>
          <Table label="Batches that expire" head={['Medicine', 'Branch', 'Batch', 'Expiry', { label: 'Units', right: true }, { label: 'Cost', right: true }]} empty={d.total ? undefined : <Empty>Nothing expires within {days} days.</Empty>}>{d.rows.map((b) => <tr key={b.id}><td className="font-medium">{b.medicine}</td><td className="text-muted">{b.branch}</td><td>{b.batchNo}</td><td className={b.expired ? 'font-semibold text-red-700' : ''}>{fmtDate(b.expiryDate)}{b.expired && ', expired'}</td><td className={numCls}>{b.qtyOnHand}</td><td className={numCls}>{rupees(b.atRiskPaise)}</td></tr>)}</Table>
          {q.pager}
        </>
      )}</Load>
    </>
  )
}

type Tab = 'sales' | 'stock' | 'expiry' | 'registers'
export default function Reports() {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab'), tab: Tab = asked === 'stock' || asked === 'expiry' || asked === 'registers' ? asked : 'sales'
  const today = istDate()
  return (
    <div>
      <PageHeader title="Pharmacy reports" sub="For the branch you are viewing." />
      <div className="mb-4"><Tabs value={tab} onChange={(t) => setParams(t === 'sales' ? {} : { tab: t })} tabs={[{ key: 'sales', label: 'Sales' }, { key: 'stock', label: 'Stock value' }, { key: 'expiry', label: 'Expiry' }, { key: 'registers', label: 'Drug registers' }]} /></div>
      {tab === 'sales' ? <SalesReport /> : tab === 'stock' ? <StockReport /> : tab === 'expiry' ? <ExpiryReport /> : <Registers from={`${today.slice(0, 8)}01`} to={today} />}
    </div>
  )
}
