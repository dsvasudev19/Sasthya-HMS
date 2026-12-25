import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import Choice from '../../components/Choice'
import { Empty, LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { usePaged } from '../../lib/paged'
import { when } from '../../lib/lab'
import type { Person } from '../../lib/records'
import type { PatientRow } from '../../lib/types'

const AUTHORITY = { PATIENT: 'The patient', AUTHORISED_PERSON: 'Someone the patient authorised', COURT: 'Court', POLICE: 'Police', INSURER: 'Insurer or TPA', OTHER: 'Other' } as const
type Authority = keyof typeof AUTHORITY
interface Release { id: string; requestNo: string; patient: Person; admission: { admissionNo: string } | null; requestedBy: string; relation: string | null; authority: Authority; authorityRef: string | null; idProof: string | null; asked: string; medicoLegal: boolean; status: 'REQUESTED' | 'RELEASED' | 'REFUSED'; requestedAt: string; dueAt: string; overdue: boolean; takenByName: string | null; given: string | null; givenTo: string | null; copies: number | null; refusal: string | null; decidedByName: string | null; decidedAt: string | null }

function Ask({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(), [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ by: '', relation: '', authority: 'PATIENT' as Authority, ref: '', proof: '', asked: '' }), set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const save = useMutation({ mutationFn: () => api('/records/releases', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, requestedBy: f.by, relation: f.relation || undefined, authority: f.authority, authorityRef: f.ref || undefined, idProof: f.proof || undefined, asked: f.asked }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['records'] }); onClose() } })
  return (
    <Modal title="Someone asks for copies" onClose={onClose} size="lg"><form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4"><Field label="Whose record"><PatientSearch value={patient} onChange={setPatient} allowCreate={false} autoFocus /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Who asks"><input className={inputCls} value={f.by} onChange={set('by')} maxLength={120} /></Field><Field label="Relation to the patient"><input className={inputCls} value={f.relation} onChange={set('relation')} maxLength={60} /></Field><Field label="On whose right"><Select value={f.authority} onChange={(authority) => setF({ ...f, authority })} options={Object.entries(AUTHORITY).map(([value, label]) => ({ value: value as Authority, label }))} /></Field><Field label="Proof of identity seen (the kind, not its number)"><input className={inputCls} value={f.proof} onChange={set('proof')} maxLength={60} placeholder="Voter card" /></Field></div>
      {f.authority !== 'PATIENT' && <Field label="What gives them the right"><input className={inputCls} value={f.ref} onChange={set('ref')} maxLength={200} placeholder="Written consent of 2 Jan, court order number, letter number" /></Field>}<Field label="What is asked for"><textarea className={inputCls} rows={2} value={f.asked} onChange={set('asked')} maxLength={500} /></Field>
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={save.isPending || !patient || f.by.trim().length < 2 || f.asked.trim().length < 3 || (f.authority !== 'PATIENT' && f.ref.trim().length < 3)}>Record the request</Button><p className="text-xs text-muted">The medical council's rules ask for records to be given within 72 hours of the request.</p></form></Modal>
  )
}

function Decide({ r, onClose }: { r: Release; onClose: () => void }) {
  const qc = useQueryClient(), [refuse, setRefuse] = useState(false), [f, setF] = useState({ given: '', givenTo: r.requestedBy, copies: '1', refusal: '' })
  const save = useMutation({ mutationFn: () => api(`/records/releases/${r.id}/decide`, { method: 'POST', body: JSON.stringify(refuse ? { decision: 'REFUSED', refusal: f.refusal } : { decision: 'RELEASED', given: f.given, givenTo: f.givenTo, copies: Number(f.copies) }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['records'] }); onClose() } })
  return (
    <Modal title={r.requestNo} onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4 text-sm"><div className="rounded-xl bg-surface p-3"><p><b>{r.requestedBy}</b>{r.relation ? ` (${r.relation})` : ''} asks for: {r.asked}</p><p className="mt-1 text-muted">{r.patient.fullName}, {r.patient.patientNo}. {AUTHORITY[r.authority]}{r.authorityRef ? `: ${r.authorityRef}` : ''}{r.idProof ? `. Seen: ${r.idProof}` : ''}</p>{r.medicoLegal && <p className="mt-1 font-semibold text-red-700">Medico-legal record. Ask the hospital's lawyer if unsure.</p>}</div>
      <Choice label="What was decided" value={refuse ? 'no' : 'yes'} onChange={(v) => setRefuse(v === 'no')} options={[{ value: 'yes', label: 'Give copies' }, { value: 'no', label: 'Refuse' }]} />
      {refuse ? <Field label="Why?"><input className={inputCls} value={f.refusal} onChange={(e) => setF({ ...f, refusal: e.target.value })} maxLength={300} /></Field> : <><Field label="What was given"><textarea className={inputCls} rows={2} value={f.given} onChange={(e) => setF({ ...f, given: e.target.value })} maxLength={500} placeholder="Discharge summary and lab reports, 12 pages" /></Field><div className="grid gap-3 sm:grid-cols-2"><Field label="Handed to"><input className={inputCls} value={f.givenTo} onChange={(e) => setF({ ...f, givenTo: e.target.value })} maxLength={120} /></Field><Field label="Number of sets"><input className={inputCls} inputMode="numeric" value={f.copies} onChange={(e) => setF({ ...f, copies: e.target.value.replace(/\D/g, '') })} /></Field></div></>}
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={save.isPending || (refuse ? f.refusal.trim().length < 3 : f.given.trim().length < 3 || f.givenTo.trim().length < 2 || !Number(f.copies))}>{refuse ? 'Record the refusal' : 'Record that copies were given'}</Button></form></Modal>
  )
}

export default function Copies() {
  const { can } = useAuth(), manage = can('records:manage'), [view, setView] = useState<'REQUESTED' | 'ALL'>('REQUESTED'), [adding, setAdding] = useState(false), [open, setOpen] = useState<Release | null>(null)
  const list = usePaged<Release>(['records', 'releases'], '/records/releases', view === 'REQUESTED' ? { status: 'REQUESTED' } : { from: '2000-01-01' }), { rows: data, error, refetch } = list
  return (
    <div className="space-y-4"><div className="flex flex-wrap items-center gap-2"><Choice label="Which requests" value={view} onChange={(v) => v && setView(v)} options={[{ value: 'REQUESTED', label: 'Waiting' }, { value: 'ALL', label: 'All requests' }]} />{manage && <Button className="ml-auto" onClick={() => setAdding(true)}><Plus size={16} /> New request</Button>}</div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The requests" /> : !data ? <Loading /> : data.length === 0 ? <Empty>{view === 'REQUESTED' ? 'Nobody is waiting for copies.' : 'No requests yet.'}</Empty> : <ul className="space-y-3">{data.map((r) => <li key={r.id} className="flex flex-wrap items-start gap-3 rounded-2xl p-4 text-sm ring-1 ring-line"><div className="min-w-0 flex-1"><p><b>{r.requestNo}</b> {r.patient.fullName}, {r.patient.patientNo}</p><p>{r.requestedBy}{r.relation ? ` (${r.relation})` : ''}, {AUTHORITY[r.authority].toLowerCase()}{r.authorityRef ? `, ${r.authorityRef}` : ''}: {r.asked}</p><p className="mt-0.5 text-xs text-muted">Asked {when(r.requestedAt)}, taken by {r.takenByName ?? 'unknown'}.{r.status === 'RELEASED' ? ` ${r.copies} set${r.copies === 1 ? '' : 's'} given to ${r.givenTo} by ${r.decidedByName ?? 'unknown'}, ${when(r.decidedAt!)}: ${r.given}` : r.status === 'REFUSED' ? ` Refused by ${r.decidedByName ?? 'unknown'}: ${r.refusal}` : ''}</p></div>
        <div className="flex flex-col items-end gap-2">{r.medicoLegal && <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-700">Medico-legal</span>}{r.status === 'REQUESTED' ? <><span className={clsx('text-xs', r.overdue ? 'font-semibold text-red-600' : 'text-muted')}>{r.overdue ? 'Overdue since' : 'Due'} {when(r.dueAt)}</span>{manage && <Button className="!py-2" onClick={() => setOpen(r)}>Settle</Button>}</> : <span className={clsx('rounded-full px-3 py-1 text-xs font-semibold', r.status === 'RELEASED' ? 'bg-brand-100 text-brand-700' : 'bg-stone-200 text-stone-600')}>{r.status === 'RELEASED' ? 'Given' : 'Refused'}</span>}</div></li>)}</ul>}
      {list.pager}
      {adding && <Ask onClose={() => setAdding(false)} />}{open && <Decide r={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
