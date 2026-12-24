import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Droplet } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../../auth'
import PatientSearch from '../../../components/PatientSearch'
import Select from '../../../components/Select'
import { Problem } from '../../../components/States'
import { Field, inputCls } from '../../../components/ui'
import { api } from '../../../lib/api'
import { useMoney } from '../../../lib/money'
import type { PatientRow } from '../../../lib/types'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from '../../../components/ui'
import { Check, Choose, FormModal, opts } from '../kit'

export interface Centre { kind: 'STORAGE' | 'LICENSED'; name: string; licenceNo: string | null; licenceValidUntil: string | null; motherCentre: string | null; sampleHours: number; fees: Record<string, string> }
export interface Setup { centre: Centre | null; lists: { components: Record<string, string>; tests: Record<string, string>; deferrals: Record<string, { label: string; days: number | null }>; symptoms: Record<string, Record<string, string>>; nature: Record<string, string>; outcome: Record<string, string>; imputability: Record<string, string>; registers: Record<string, string> } }
export const useSetup = () => { const { branchId } = useAuth(); return useQuery({ queryKey: ['blood', 'setup', branchId], queryFn: () => api<Setup>('/blood/setup'), staleTime: 60_000 }) }
export interface Person { id: string; name: string | null; roles: string[] }
export const useStaff = () => useQuery({ queryKey: ['staff-directory'], queryFn: () => api<Person[]>('/staff-directory'), staleTime: 300_000 })

export const groupOf = (abo: string | null, rh: string | null) => (abo && rh ? `${abo}${rh === 'POS' ? '+' : '-'}` : 'Not known')
/** Said aloud, so that nobody hears "O" and has to guess the rest. */
const spoken = (abo: string, rh: string) => `Group ${abo}, Rh ${rh === 'POS' ? 'positive' : 'negative'}`
export function Group({ abo, rh, big }: { abo: string | null; rh: string | null; big?: boolean }) {
  if (!abo || !rh) return <span className="text-muted">Not known</span>
  return <span role="img" aria-label={spoken(abo, rh)} className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-lg font-bold tabular-nums ring-1', rh === 'NEG' ? 'bg-slate-950 text-white ring-slate-500' : 'bg-white text-ink ring-line', big ? 'px-3 py-1.5 text-xl' : 'px-2 py-0.5 text-sm')}>{big && <Droplet size={16} className="text-red-500" />}{abo}{rh === 'POS' ? '+' : '−'}</span>
}
export function GroupPick({ abo, rh, onAbo, onRh }: { abo: string; rh: string; onAbo: (v: string) => void; onRh: (v: string) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="ABO group" group required><Choose label="ABO group" value={abo} onChange={onAbo} options={['O', 'A', 'B', 'AB'].map((v) => ({ value: v, label: v }))} /></Field>
      <Field label="Rh" group required><Choose label="Rh" value={rh} onChange={onRh} options={[{ value: 'POS', label: 'Positive' }, { value: 'NEG', label: 'Negative' }]} /></Field>
    </div>
  )
}

export const UNIT_STATUS: Record<string, [string, string]> = { QUARANTINE: ['In quarantine', 'bg-amber-100 text-amber-800'], AVAILABLE: ['Ready', 'bg-emerald-100 text-emerald-800'], RESERVED: ['Kept for a patient', 'bg-sky-100 text-sky-800'], ISSUED: ['With the patient', 'bg-violet-100 text-violet-800'], TRANSFUSED: ['Given', 'bg-slate-100 text-slate-700'], DISCARDED: ['Discarded', 'bg-slate-100 text-slate-700'] }
export const ISSUE_STATUS: Record<string, [string, string]> = { ISSUED: ['Sent to the ward', 'bg-sky-100 text-sky-800'], RUNNING: ['Running', 'bg-violet-100 text-violet-800'], DONE: ['Finished', 'bg-emerald-100 text-emerald-800'], STOPPED: ['Stopped', 'bg-red-100 text-red-700'], RETURNED: ['Came back unused', 'bg-slate-100 text-slate-700'] }
export const DONATION_STATUS: Record<string, [string, string]> = { COLLECTED: ['Waiting for tests', 'bg-amber-100 text-amber-800'], CLEARED: ['Tests clear', 'bg-emerald-100 text-emerald-800'], REACTIVE: ['Reactive', 'bg-red-100 text-red-700'], HELD: ['Held back', 'bg-slate-200 text-slate-800'], SUPPLIER: ['Tested by the supplier', 'bg-slate-100 text-slate-700'] }
export const URGENCY: Record<string, [string, string]> = { EMERGENCY: ['Emergency', 'bg-red-600 text-white'], URGENT: ['Urgent', 'bg-amber-100 text-amber-800'], ROUTINE: ['Routine', 'bg-slate-100 text-slate-700'] }
export const REQUEST_STATUS: Record<string, [string, string]> = { OPEN: ['Open', 'bg-sky-100 text-sky-800'], DONE: ['All sent', 'bg-emerald-100 text-emerald-800'], CANCELLED: ['Cancelled', 'bg-slate-100 text-slate-700'] }

export interface Charge { where: 'STAY' | 'ER' | 'BILL' | 'NONE'; amountPaise: number; unpriced: string[] }
export const chargeSaid = (c: Charge | null) => (!c ? '' : c.unpriced.length ? ` ${c.unpriced.join(', ')} has no price, so nothing was charged.` : c.where === 'STAY' ? ' The charge is on the inpatient bill.' : c.where === 'ER' ? ' The charge is on the emergency visit.' : c.where === 'BILL' ? ' A bill was made.' : '')

/** A doctor asks for blood, from the blood bank page or from a patient's stay. */
export function AskForBlood({ patient, onClose }: { patient?: { id: string; fullName: string }; onClose: () => void }) {
  const qc = useQueryClient(), setup = useSetup()
  const [who, setWho] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ component: 'RED_CELLS', quantity: '1', urgency: 'ROUTINE', indication: '', neededBy: '', consent: false })
  const patientId = patient?.id ?? who?.id
  const send = useMoney<{ requestNo: string }>({
    scope: `blood-request:${patient?.id ?? 'new'}`, label: 'Request for blood', path: '/blood/requests',
    body: () => ({ patientId, component: f.component, quantity: Number(f.quantity), urgency: f.urgency, indication: f.indication.trim(), consent: f.consent, ...(f.neededBy ? { neededBy: new Date(f.neededBy).toISOString() } : {}) }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['blood'] }); toast(`Request ${r.requestNo} sent to the blood bank`); onClose() },
  })
  const ready = !!patientId && Number(f.quantity) >= 1 && f.indication.trim().length >= 3 && (f.consent || f.urgency === 'EMERGENCY')
  return (
    <FormModal title={patient ? `Ask for blood for ${patient.fullName}` : 'Ask for blood'} size="lg" onClose={onClose} onSubmit={() => (send.unsure ? send.retry() : send.send())} save={send} ready={ready || send.unsure} action={send.unsure ? 'Send it again' : 'Send the request'}>
      {!patient && <Field label="Patient" required><PatientSearch value={who} onChange={setWho} autoFocus /></Field>}
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field label="What is needed"><Select value={f.component} onChange={(component) => setF({ ...f, component })} options={opts(setup.data?.lists.components ?? { RED_CELLS: 'Packed red cells' })} /></Field>
        <Field label="Units"><input className={inputCls} inputMode="numeric" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
      </div>
      <Field label="How soon" group><Choose label="How soon" value={f.urgency} onChange={(urgency) => setF({ ...f, urgency })} options={[{ value: 'ROUTINE', label: 'Routine' }, { value: 'URGENT', label: 'Urgent' }, { value: 'EMERGENCY', label: 'Emergency' }]} /></Field>
      <Field label="Why it is needed" required hint="With the latest haemoglobin or platelet count."><input className={inputCls} value={f.indication} onChange={(e) => setF({ ...f, indication: e.target.value })} placeholder="Haemoglobin 5.8, breathless" maxLength={300} /></Field>
      <Field label="Needed by" hint="Leave it empty for as soon as possible."><input type="datetime-local" className={inputCls} value={f.neededBy} onChange={(e) => setF({ ...f, neededBy: e.target.value })} /></Field>
      <Check checked={f.consent} onChange={(consent) => setF({ ...f, consent })}>The patient or the family has agreed to the transfusion, and it is written in the notes.{f.urgency === 'EMERGENCY' && <span className="block text-xs text-muted">In an emergency the request can go without it.</span>}</Check>
      {send.unsure && <Problem error={new Error('No answer came back, so it is not certain that the request was saved. Send it again: it will not be made twice.')} />}
    </FormModal>
  )
}
