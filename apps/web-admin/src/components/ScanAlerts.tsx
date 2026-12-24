import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, Phone, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { refreshScans, type ScanAlert } from '../lib/imaging'
import { drName, when } from '../lib/lab'
import { AcknowledgeForm, PhoneForm } from './LabAlerts'
import { Button } from './ui'

function Row({ a, showPatient, onOpen }: { a: ScanAlert; showPatient: boolean; onOpen?: (id: string) => void }) {
  const qc = useQueryClient()
  const [form, setForm] = useState<null | 'ack' | 'phone'>(null)
  const open = a.status === 'OPEN', critical = a.kind === 'CRITICAL', done = () => refreshScans(qc)
  const who = [a.doctorName && `ordered by ${drName(a.doctorName)}`, a.admissionDoctorName && a.admissionDoctorName !== a.doctorName && `admitted under ${drName(a.admissionDoctorName)}`].filter(Boolean).join(', ')
  return (
    <li className={clsx('rounded-2xl p-4 text-sm ring-1', !open ? 'bg-surface ring-line' : critical ? 'bg-red-50 ring-red-300' : 'bg-amber-50 ring-amber-300')}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        {open ? <AlertTriangle size={18} className={clsx('mt-0.5 shrink-0', critical ? 'text-red-600' : 'text-amber-700')} /> : <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-muted" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{critical ? 'Critical finding' : 'Report corrected'}, {a.order.studyName}: <span className={clsx(critical && 'text-red-700')}>{a.finding}</span></p>
          {a.reason && <p className="mt-0.5">Why it changed: {a.reason}</p>}
          <p className="mt-1 text-xs text-muted">{showPatient && <><Link to={`/patients/${a.patient.id}`} className="font-semibold text-brand-700 hover:underline">{a.patient.fullName}</Link> · {a.patient.patientNo} · </>}{onOpen ? <button type="button" onClick={() => onOpen(a.order.id)} className="font-semibold text-brand-700 hover:underline">{a.order.accessionNo}</button> : a.order.accessionNo} · {a.branchName} · {when(a.raisedAt)}{who ? ` · ${who}` : ''}</p>
        </div>
        {open && a.escalated && <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-semibold text-white">Over {a.escalateMinutes} min</span>}
        {open && a.noDoctor && <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-red-700 ring-1 ring-red-200">No doctor on the order</span>}
        {a.status === 'SUPERSEDED' && <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-muted ring-1 ring-line">Superseded</span>}
      </div>
      {a.acknowledged && <p className="mt-2 text-xs">{a.acknowledged.via === 'PHONE' ? <>Informed <b>{a.acknowledged.informedName}</b> by phone at {a.acknowledged.informedAt ? when(a.acknowledged.informedAt) : '-'}, read back. Recorded by {a.acknowledged.byName ?? 'unknown'}. {a.acknowledged.action}</> : <>Acknowledged by <b>{a.acknowledged.byName ?? 'unknown'}</b>, {when(a.acknowledged.at)}: {a.acknowledged.action}</>}</p>}
      {open && !form && (a.canAcknowledge || a.canRecordCall) && <div className="mt-3 flex flex-wrap gap-2">{a.canAcknowledge && <Button className="!py-2" onClick={() => setForm('ack')}>Acknowledge</Button>}{a.canRecordCall && <Button variant="ghost" className="!py-2" onClick={() => setForm('phone')}><Phone size={15} /> Told someone by phone</Button>}</div>}
      {open && form === 'ack' && <AcknowledgeForm alert={a} base="/radiology" example="Called the patient in, surgeon informed" onDone={done} onCancel={() => setForm(null)} />}
      {open && form === 'phone' && <PhoneForm alert={a} base="/radiology" what="scan and finding" onDone={done} onCancel={() => setForm(null)} />}
    </li>
  )
}

/** Critical findings and corrected scan reports someone has to answer for. Shows nothing when there is nothing, and always says so when it cannot load. */
export default function ScanAlerts({ patientId, view = 'open', full, onOpen }: { patientId?: string; view?: 'open' | 'recent'; full?: boolean; onOpen?: (id: string) => void }) {
  const { can, hasFeature, isReadOnly } = useAuth()
  const allowed = (hasFeature('radiology') || isReadOnly('radiology')) && can('clinical:read', 'radiology:write', 'radiology:report', 'radiology:verify'), q = new URLSearchParams({ view, ...(patientId ? { patientId } : {}) }).toString()
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['scan-alerts', q], queryFn: () => api<ScanAlert[]>(`/radiology/alerts?${q}`), refetchInterval: 30_000, enabled: allowed })
  if (!allowed) return null
  if (error) return <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800 ring-1 ring-red-200"><AlertTriangle size={16} /><span className="flex-1">Critical scan findings could not be loaded. Ask the radiology department directly until this works. ({error.message})</span><Button variant="ghost" className="!py-2" onClick={() => void refetch()}><RefreshCw size={14} /> Try again</Button></div>
  if (isLoading || !data) return full ? <p className="py-10 text-center text-sm text-muted">Loading alerts…</p> : null
  if (!data.length) return full ? <p className="rounded-2xl bg-surface py-10 text-center text-sm text-muted"><CheckCircle2 className="mx-auto mb-2" size={22} />{view === 'open' ? 'No critical findings or corrected reports are waiting for anyone.' : 'No critical findings or corrected reports in the last week.'}</p> : null
  const rows = [...data].sort((a, b) => Number(b.status === 'OPEN') - Number(a.status === 'OPEN') || Number(b.kind === 'CRITICAL') - Number(a.kind === 'CRITICAL'))
  return <ul className="space-y-3" aria-label="Critical findings and corrected scan reports">{rows.map((a) => <Row key={a.id} a={a} showPatient={!patientId} onOpen={onOpen} />)}</ul>
}
