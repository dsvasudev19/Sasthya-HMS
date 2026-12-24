import { Empty, Load, Pill, Problem, Table, toast } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { fieldError, restOf } from '../../lib/unsaved'
import { iso, LEAVE } from './shared'

interface Row { id: string; name: string | null; identityId: string; fromDate: string; toDate: string; kind: string; reason: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' }
const STATUS = { PENDING: ['Waiting', 'bg-amber-100 text-amber-800'], APPROVED: ['Approved', 'bg-brand-100 text-brand-700'], REJECTED: ['Declined', 'bg-slate-200 text-slate-600'], CANCELLED: ['Cancelled', 'bg-slate-200 text-slate-600'] } as const

function AskForLeave({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), today = iso(new Date())
  const [f, setF] = useState({ fromDate: today, toDate: today, kind: 'CASUAL', reason: '' })
  const send = useMutation({ mutationFn: () => api('/leave', { method: 'POST', body: JSON.stringify({ ...f, reason: f.reason.trim() || undefined }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['leave'] }); toast('Leave request sent'); onClose() } })
  return (
    <Modal title="Ask for leave" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate() }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day" error={fieldError(send.error, 'fromDate')}><input type="date" required className={inputCls} value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value, toDate: e.target.value > f.toDate ? e.target.value : f.toDate })} /></Field>
          <Field label="Last day" error={fieldError(send.error, 'toDate')}><input type="date" required className={inputCls} value={f.toDate} min={f.fromDate} onChange={(e) => setF({ ...f, toDate: e.target.value })} /></Field>
        </div>
        <Field label="Kind of leave"><Select value={f.kind} ariaLabel="Kind of leave" onChange={(kind) => setF({ ...f, kind })} options={Object.entries(LEAVE).map(([value, label]) => ({ value, label }))} /></Field>
        <Field label="Reason (optional)"><input className={inputCls} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <Problem error={restOf(send.error, 'fromDate', 'toDate')} />
        <Button type="submit" className="w-full" disabled={send.isPending}>{send.isPending ? 'Sending…' : 'Send the request'}</Button>
      </form>
    </Modal>
  )
}

export default function Leave() {
  const { can, me } = useAuth()
  const ask = useAsk(), qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const q = useQuery({ queryKey: ['leave'], queryFn: () => api<Row[]>('/leave') })
  const act = (l: Row, title: string, yes: string, path: string, body: object, done: string, danger = false) => void ask({ title, body: `${LEAVE[l.kind]} leave, ${fmtDate(l.fromDate)}${l.toDate !== l.fromDate ? ` to ${fmtDate(l.toDate)}` : ''}.`, yes, danger, run: () => api(`/leave/${l.id}/${path}`, { method: 'POST', body: JSON.stringify(body) }) }).then((v) => { if (v !== null) { for (const k of ['leave', 'roster', 'att']) void qc.invalidateQueries({ queryKey: [k] }); toast(done) } })
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3"><p className="mr-auto text-sm text-muted">{can('roster:manage') ? 'Requests from everyone. Approved leave shows on the roster, and no shift can be added on those days.' : 'Your leave requests.'}</p><Button onClick={() => setAsking(true)}><Plus size={16} /> Ask for leave</Button></div>
      <Load q={q} what="The leave requests">{(rows) => (
        <Table label="Leave requests" head={['Person', 'Days', 'Kind', 'Reason', 'Status', { label: '', sr: 'Actions' }]} empty={rows.length ? undefined : <Empty>No leave has been asked for.</Empty>}>
          {[...rows].sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING')).map((l) => {
            const mine = l.identityId === me?.user.id
            return (
              <tr key={l.id}>
                <td className="font-semibold">{l.name ?? 'No name'}{mine && <span className="font-normal text-muted"> (you)</span>}</td>
                <td className="whitespace-nowrap">{fmtDate(l.fromDate)}{l.toDate.slice(0, 10) !== l.fromDate.slice(0, 10) && ` to ${fmtDate(l.toDate)}`}</td><td>{LEAVE[l.kind] ?? l.kind}</td><td className="text-muted">{l.reason ?? '-'}</td>
                <td><Pill className={STATUS[l.status][1]}>{STATUS[l.status][0]}</Pill></td>
                <td className="text-right"><span className="inline-flex gap-1.5">
                  {l.status === 'PENDING' && can('roster:manage') && !mine && <><Button size="sm" onClick={() => act(l, `Approve leave for ${l.name}?`, 'Approve', 'decide', { approve: true }, 'Leave approved')}>Approve</Button><Button size="sm" variant="ghost" onClick={() => act(l, `Decline leave for ${l.name}?`, 'Decline', 'decide', { approve: false }, 'Leave declined')}>Decline</Button></>}
                  {mine && (l.status === 'PENDING' || l.status === 'APPROVED') && <Button size="sm" variant="ghost" onClick={() => act(l, 'Cancel your leave?', 'Cancel the leave', 'cancel', {}, 'Leave cancelled', true)}>Cancel</Button>}
                </span></td>
              </tr>
            )
          })}
        </Table>
      )}</Load>
      {asking && <AskForLeave onClose={() => setAsking(false)} />}
    </div>
  )
}
