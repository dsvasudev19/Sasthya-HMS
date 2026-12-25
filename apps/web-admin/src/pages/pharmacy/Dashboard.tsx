import { Empty, Kpi, numCls, PageHeader, Panel, Table } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import { ShoppingCart } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Load } from '../../components/States'
import { Button } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtTime, rupees } from '../../lib/format'
import type { PendingRx } from '../../lib/types'

interface Dash {
  salesPaise: number; salesCount: number; returnsPaise: number; returnsCount: number
  lowStock: number; expiringSoon: number; expired: number; waitingPrescriptions: number; shiftOpen: boolean
  topItems: { medicineId: string; name: string; qty: number; amountPaise: number }[]
}
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default function Dashboard() {
  const nav = useNavigate()
  const { can, hasFeature, branch, branchId } = useAuth()
  const q = useQuery({ queryKey: ['pharmacy-dashboard', branchId], queryFn: () => api<Dash>('/pharmacy/dashboard'), refetchInterval: 60_000 })
  const rx = useQuery({ queryKey: ['pharmacy-rx'], queryFn: () => api<PendingRx[]>('/pharmacy/prescriptions'), enabled: can('pharmacy:pos') })
  const buys = can('pharmacy:purchase') && hasFeature('pharmacy')
  return (
    <div>
      <PageHeader title="Pharmacy today" sub={branchId === 'all' ? 'All branches' : branch?.name}>
        {can('pharmacy:pos') && <Button onClick={() => nav('/pharmacy/pos')}><ShoppingCart size={16} /> {q.data?.shiftOpen ? 'Go to the counter' : 'Open the counter'}</Button>}
      </PageHeader>
      <Load q={q} what="The pharmacy’s figures">{(d) => {
        const todo = [
          { n: d.expired, text: `${count(d.expired, 'batch', 'batches')} on the shelf ${d.expired === 1 ? 'has' : 'have'} expired`, sub: 'Take them off the shelf and write them off.', to: '/pharmacy/inventory?view=expiry', act: 'Write off', bad: true },
          { n: d.lowStock, text: `${count(d.lowStock, 'medicine')} at or below the reorder level`, sub: 'Order before the counter has to say no.', to: buys ? '/pharmacy/purchases' : '/pharmacy/inventory?view=low', act: buys ? 'Order' : 'See the list' },
          { n: d.expiringSoon, text: `${count(d.expiringSoon, 'batch', 'batches')} ${d.expiringSoon === 1 ? 'expires' : 'expire'} within 60 days`, sub: 'Sell them first or send them where they move faster.', to: '/pharmacy/inventory?view=expiry', act: 'See the list' },
        ].filter((x) => x.n > 0)
        return (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Sold today" value={rupees(d.salesPaise)} sub={count(d.salesCount, 'bill')} onClick={can('pharmacy:reports') && hasFeature('pharmacy') ? () => nav('/pharmacy/reports') : undefined} />
              <Kpi label="Returned today" value={rupees(d.returnsPaise)} sub={d.returnsCount ? `${count(d.returnsCount, 'return')}, ${rupees(d.salesPaise - d.returnsPaise)} after returns` : 'no returns'} onClick={can('pharmacy:returns') ? () => nav('/pharmacy/returns?tab=history') : undefined} />
              <Kpi label="Prescriptions waiting" value={d.waitingPrescriptions} tone={d.waitingPrescriptions ? 'warn' : 'plain'} sub="signed, not yet given out" onClick={can('pharmacy:pos') ? () => nav('/pharmacy/pos?show=rx') : undefined} />
              <Kpi label="Your counter" value={d.shiftOpen ? 'Open' : 'Closed'} sub={d.shiftOpen ? 'close it when you count the drawer' : 'open a shift to sell'} onClick={can('pharmacy:pos') ? () => nav('/pharmacy/pos') : undefined} />
            </div>
            <div className="mt-5 grid items-start gap-5 xl:grid-cols-2">
              <Panel title="Needs doing">
                {todo.length === 0 ? <p className="py-4 text-sm text-muted">Nothing is expired or running low.</p> : (
                  <ul className="-my-3 divide-y divide-line">
                    {todo.map((t) => <li key={t.text} className="flex items-center gap-3 py-3"><span className={`size-2 shrink-0 rounded-full ${t.bad ? 'bg-red-600' : 'bg-amber-500'}`} aria-hidden /><div className="min-w-0 flex-1 text-sm"><p className="font-medium">{t.text}</p><p className="text-xs text-muted">{t.sub}</p></div><Button size="sm" variant="ghost" onClick={() => nav(t.to)}>{t.act}</Button></li>)}
                  </ul>
                )}
              </Panel>
              {can('pharmacy:pos') && (
                <Panel title="Waiting at the counter" action={d.waitingPrescriptions > 5 && <Link className="text-xs font-semibold text-brand-700 hover:underline" to="/pharmacy/pos?show=rx">All {d.waitingPrescriptions}</Link>}>
                  <Load q={rx} what="The prescriptions">{(list) => list.length === 0 ? <p className="py-4 text-sm text-muted">No prescriptions are waiting.</p> : (
                    <ul className="-my-3 divide-y divide-line">
                      {list.slice(0, 5).map((r) => <li key={r.id} className="flex items-center gap-3 py-3 text-sm"><div className="min-w-0 flex-1"><p className="truncate font-medium">{r.patient.fullName} <span className="text-xs font-normal text-muted">since {fmtTime(r.completedAt)}</span></p><p className="truncate text-xs text-muted">{r.items.map((i) => i.name).join(', ')}</p></div><Button size="sm" variant="ghost" onClick={() => nav(`/pharmacy/pos?rx=${r.id}`)}>Give out</Button></li>)}
                    </ul>
                  )}</Load>
                </Panel>
              )}
            </div>
            <h2 className="mb-2 mt-6 text-sm font-semibold">Best sellers today</h2>
            <Table label="Best sellers today" minWidth={420} head={['Medicine', { label: 'Units', right: true }, { label: 'Sold for', right: true }]} empty={d.topItems.length ? undefined : <Empty>No sales yet today.</Empty>}>
              {d.topItems.map((t) => <tr key={t.medicineId}><td className="font-medium">{t.name}</td><td className={numCls}>{t.qty}</td><td className={numCls}>{rupees(t.amountPaise)}</td></tr>)}
            </Table>
          </>
        )
      }}</Load>
    </div>
  )
}
