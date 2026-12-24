import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, Phone, RefreshCw } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { drName, FLAG_LABEL, isCritical, refreshLab, when } from '../lib/lab'
import type { LabAlert, LabFlag } from '../lib/types'
import { Button, Field, inputCls } from './ui'

const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const flagged = (value: string | null, flag: LabFlag | null) => (value === null ? 'withdrawn' : `${value}${flag && flag !== 'NORMAL' ? ` (${FLAG_LABEL[flag].toLowerCase()})` : ''}`)

/** What you did about it. The words are kept with your name and the time. */
export function AcknowledgeForm({ alert, onDone, onCancel, base = '/lab', example }: { alert: { id: string; kind: string }; onDone: () => void; onCancel: () => void; base?: string; example?: string }) {
  const [action, setAction] = useState('')
  const save = useMutation({ mutationFn: () => api(`${base}/alerts/${alert.id}/acknowledge`, { method: 'POST', body: JSON.stringify({ action }) }), onSuccess: onDone })
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-xl bg-white p-3 ring-1 ring-line">
      <Field label="What did you do about it?"><textarea className={`${inputCls} min-h-16`} value={action} onChange={(e) => setAction(e.target.value)} maxLength={500} autoFocus placeholder={example ?? (alert.kind === 'CRITICAL' ? 'Called the patient in, repeat sample sent' : 'Checked the treatment, no change needed')} /></Field>
      {save.error && <p role="alert" className="text-sm text-red-600">{save.error.message}</p>}
      <div className="flex gap-2"><Button type="submit" disabled={action.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : 'Acknowledge'}</Button><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>
  )
}

export function PhoneForm({ alert, onDone, onCancel, base = '/lab', what = 'test and value' }: { alert: { id: string }; onDone: () => void; onCancel: () => void; base?: string; what?: string }) {
  const [f, setF] = useState({ name: '', at: localNow(), readBack: false, note: '' })
  const save = useMutation({
    mutationFn: () => api(`${base}/alerts/${alert.id}/phone`, { method: 'POST', body: JSON.stringify({ informedName: f.name, informedAt: new Date(f.at).toISOString(), readBack: f.readBack, note: f.note.trim() || undefined }) }),
    onSuccess: onDone,
  })
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-xl bg-white p-3 ring-1 ring-line">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Who did you tell?"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoFocus placeholder="Name and role" /></Field>
        <Field label="When?"><input type="datetime-local" className={inputCls} value={f.at} max={localNow()} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
      </div>
      <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={f.readBack} onChange={(e) => setF({ ...f, readBack: e.target.checked })} />They read the patient, {what} back to me correctly</label>
      <Field label="Note (optional)"><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} /></Field>
      {save.error && <p role="alert" className="text-sm text-red-600">{save.error.message}</p>}
      <div className="flex gap-2"><Button type="submit" disabled={f.name.trim().length < 2 || !f.at || !f.readBack || save.isPending}>{save.isPending ? 'Saving…' : 'Record the call'}</Button><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>
  )
}

function AlertCard({ a, showPatient, onOpenOrder }: { a: LabAlert; showPatient: boolean; onOpenOrder?: (orderId: string) => void }) {
  const qc = useQueryClient()
  const [form, setForm] = useState<null | 'ack' | 'phone'>(null)
  const open = a.status === 'OPEN'
  const critical = a.kind === 'CRITICAL'
  const settled = () => refreshLab(qc)
  const who = [a.doctorName && `ordered by ${drName(a.doctorName)}`, a.admissionDoctorName && a.admissionDoctorName !== a.doctorName && `admitted under ${drName(a.admissionDoctorName)}`].filter(Boolean).join(', ')
  return (
    <li className={clsx('rounded-2xl p-4 text-sm ring-1', !open ? 'bg-surface ring-line' : critical ? 'bg-red-50 ring-red-300' : 'bg-amber-50 ring-amber-300')}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        {open ? <AlertTriangle size={18} className={clsx('mt-0.5 shrink-0', critical ? 'text-red-600' : 'text-amber-700')} /> : <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-muted" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {a.testName}: <span className={clsx(isCritical(a.flag) && 'text-red-700')}>{flagged(a.value, a.flag)}</span>
            {a.refRange && <span className="ml-2 text-xs font-normal text-muted">reference {a.refRange}</span>}
          </p>
          {a.previous && <p className="mt-0.5">{critical ? 'Before this' : a.withdrawn ? 'The value withdrawn was' : 'Corrected from'} <b>{flagged(a.previous.value, a.previous.flag)}</b>{a.reason ? `. ${a.reason}` : ''}</p>}
          {!open && a.current && <p className="mt-0.5">The value now is <b>{flagged(a.current.value, a.current.flag)}</b>.</p>}
          <p className="mt-1 text-xs text-muted">
            {showPatient && <><Link to={`/patients/${a.patient.id}`} className="font-semibold text-brand-700 hover:underline">{a.patient.fullName}</Link> · {a.patient.patientNo} · </>}
            {onOpenOrder ? <button type="button" onClick={() => onOpenOrder(a.order.id)} className="font-semibold text-brand-700 hover:underline">{a.order.orderNo}</button> : a.order.orderNo} · {a.branchName} · {when(a.raisedAt)}{who ? ` · ${who}` : ''}
          </p>
        </div>
        {open && a.escalated && <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-semibold text-white">Over {a.escalateMinutes} min</span>}
        {open && a.noDoctor && <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-red-700 ring-1 ring-red-200">No doctor on the order</span>}
        {a.status === 'SUPERSEDED' && <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-muted ring-1 ring-line">Superseded</span>}
      </div>
      {a.acknowledged && (
        <p className="mt-2 text-xs">
          {a.acknowledged.via === 'PHONE'
            ? <>Informed <b>{a.acknowledged.informedName}</b> by phone at {a.acknowledged.informedAt ? when(a.acknowledged.informedAt) : '-'}, read back. Recorded by {a.acknowledged.byName ?? 'unknown'}. {a.acknowledged.action}</>
            : <>Acknowledged by <b>{a.acknowledged.byName ?? 'unknown'}</b>, {when(a.acknowledged.at)}: {a.acknowledged.action}</>}
        </p>
      )}
      {open && !form && (a.canAcknowledge || a.canRecordCall) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {a.canAcknowledge && <Button className="!py-2" onClick={() => setForm('ack')}>Acknowledge</Button>}
          {a.canRecordCall && <Button variant="ghost" className="!py-2" onClick={() => setForm('phone')}><Phone size={15} /> Told someone by phone</Button>}
        </div>
      )}
      {open && form === 'ack' && <AcknowledgeForm alert={a} onDone={settled} onCancel={() => setForm(null)} />}
      {open && form === 'phone' && <PhoneForm alert={a} onDone={settled} onCancel={() => setForm(null)} />}
    </li>
  )
}

interface Props { patientId?: string; orderId?: string; mine?: boolean; view?: 'open' | 'recent'; full?: boolean; onOpenOrder?: (orderId: string) => void }

/**
 * Critical and corrected results that someone has to answer for. Inside a chart it shows one patient's and takes no room when
 * there is nothing; on the laboratory page it is the full list. If it cannot load it always says so: silence would read as "none".
 */
export default function LabAlerts(props: Props) {
  const { can } = useAuth()
  // Results belong to the laboratory and to those who treat the patient. For anyone else there is nothing to show and nothing to ask the server.
  return can('clinical:read', 'lab:write', 'lab:verify') ? <Alerts {...props} /> : null
}

function Alerts({ patientId, orderId, mine, view = 'open', full, onOpenOrder }: Props) {
  const query = new URLSearchParams({ view, ...(patientId ? { patientId } : {}), ...(mine ? { mine: 'true' } : {}) }).toString()
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['lab-alerts', query], queryFn: () => api<LabAlert[]>(`/lab/alerts?${query}`), refetchInterval: 30_000 })
  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800 ring-1 ring-red-200">
      <AlertTriangle size={16} /><span className="flex-1">Critical lab results could not be loaded. Ask the laboratory directly until this works. ({error.message})</span>
      <Button variant="ghost" className="!py-2" onClick={() => void refetch()}><RefreshCw size={14} /> Try again</Button>
    </div>
  )
  if (isLoading || !data) return full ? <p className="py-10 text-center text-sm text-muted">Loading alerts…</p> : null
  const rows = data.filter((a) => !orderId || a.order.id === orderId).sort((a, b) => Number(b.status === 'OPEN') - Number(a.status === 'OPEN') || Number(b.kind === 'CRITICAL') - Number(a.kind === 'CRITICAL'))
  if (rows.length === 0) return full ? <p className="rounded-2xl bg-surface py-10 text-center text-sm text-muted"><CheckCircle2 className="mx-auto mb-2" size={22} />{view === 'open' ? 'No critical or corrected results are waiting for anyone.' : 'No critical or corrected results in the last week.'}</p> : null
  return <ul className="space-y-3" aria-label="Critical and corrected lab results">{rows.map((a) => <AlertCard key={a.id} a={a} showPatient={!patientId} onOpenOrder={onOpenOrder} />)}</ul>
}
