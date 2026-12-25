import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Empty, Table } from '@hms/ui-web'
import { useState } from 'react'
import { useAuth } from '../../auth'
import Select from '../../components/Select'
import { Load } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useDebounced, usePaged } from '../../lib/paged'

type Status = 'REQUESTED' | 'READY' | 'DECLINED' | 'COLLECTED' | 'CANCELLED'
interface Order { id: string; items: { name: string; dose: string | null; frequency: string | null; durationDays: number | null }[]; note: string | null; status: Status; answer: string | null; createdAt: string; patientName: string; patientNo: string; phone: string | null }
const LABEL: Record<Status, string> = { REQUESTED: 'Waiting', READY: 'Ready to collect', DECLINED: 'Declined', COLLECTED: 'Collected', CANCELLED: 'Cancelled by patient' }

/** Medicines patients asked for in the app. Nothing is sold here: the bill is made at the counter when they come. */
export default function AppOrders() {
  const { can } = useAuth(), qc = useQueryClient()
  const [status, setStatus] = useState<Status | ''>('REQUESTED'), [search, setSearch] = useState(''), [answers, setAnswers] = useState<Record<string, string>>({})
  const q = usePaged<Order, { waiting: number }>(['app-orders'], '/pharmacy/patient-orders', { status, q: useDebounced(search) }, { refetchInterval: 30_000 })
  const act = useMutation({ mutationFn: (v: { id: string; status: 'READY' | 'DECLINED' | 'COLLECTED' }) => api(`/pharmacy/patient-orders/${v.id}`, { method: 'POST', body: JSON.stringify({ status: v.status, answer: answers[v.id]?.trim() || undefined }) }), onSettled: () => qc.invalidateQueries({ queryKey: ['app-orders'] }) })
  return (
    <div className="space-y-4">
      <div><h1 className="text-xl font-bold">Orders from the app</h1><p className="text-sm text-muted">Check the prescription, keep the medicines ready, and bill them at the counter when the patient comes.</p></div>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Status" className="w-52"><Select value={status} onChange={setStatus} ariaLabel="Status" options={[{ value: '', label: 'All' }, ...Object.entries(LABEL).map(([value, label]) => ({ value: value as Status, label }))]} /></Field>
        <div className="w-64"><Field label="Patient"><input type="search" className={inputCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, number or phone" /></Field></div>
      </div>
      {act.error && <p role="alert" className="text-sm text-red-600">{act.error.message}</p>}
      <Load q={q} what="Orders">{(r) => (
        <>
          <Table label="Orders from the patient app" minWidth={700} dense head={['Asked', 'Patient', 'Medicines', 'Status', '']} empty={r.total ? undefined : <Empty>No orders here.</Empty>}>
            {r.rows.map((o) => (
              <tr key={o.id} className="[&_td]:!align-top">
                <td className="whitespace-nowrap">{fmtDate(o.createdAt)}</td>
                <td>{o.patientName}<span className="block text-xs text-muted">{[o.patientNo, o.phone].filter(Boolean).join(' · ')}</span></td>
                <td>{o.items.map((i, n) => <span key={n} className="block">{[i.name, i.dose, i.frequency, i.durationDays ? `${i.durationDays} days` : null].filter(Boolean).join(', ')}</span>)}{o.note && <span className="block text-xs text-muted">“{o.note}”</span>}</td>
                <td>{LABEL[o.status]}{o.answer && <span className="block text-xs text-muted">{o.answer}</span>}</td>
                <td>{can('pharmacy:write') && (o.status === 'REQUESTED' ? (
                  <div className="ml-auto flex w-44 flex-col items-end gap-2">
                    <input className={inputCls} aria-label={`Answer to ${o.patientName}`} maxLength={300} placeholder="Note to patient" title="Needed to decline" value={answers[o.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [o.id]: e.target.value })} />
                    <span className="flex gap-2"><Button variant="ghost" disabled={act.isPending || !answers[o.id]?.trim()} onClick={() => act.mutate({ id: o.id, status: 'DECLINED' })}>Decline</Button><Button disabled={act.isPending} onClick={() => act.mutate({ id: o.id, status: 'READY' })}>Ready</Button></span>
                  </div>
                ) : o.status === 'READY' ? <Button variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ id: o.id, status: 'COLLECTED' })}>Collected</Button> : null)}</td>
              </tr>
            ))}
          </Table>
          {q.pager}
        </>
      )}</Load>
    </div>
  )
}
