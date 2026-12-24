import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MLC_NATURE } from '@hms/contracts'
import clsx from 'clsx'
import { Plus, Printer } from 'lucide-react'
import { useState } from 'react'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Empty, LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { localInput } from '../../lib/imaging'
import { when } from '../../lib/lab'
import type { Change, Person } from '../../lib/records'
import type { PatientRow } from '../../lib/types'

type Nature = keyof typeof MLC_NATURE
interface Case { id: string; mlcNo: string; patient: Person | null; patientLabel: string; nature: Nature; examinedAt: string; examinedByName: string | null; policeStation: string | null; intimatedAt: string | null; policeRef: string | null; createdAt: string }
interface Detail extends Case { history: string; broughtBy: string | null; marks: string | null; injuries: string | null; intimationMode: string | null; policeOfficer: string | null; createdByName: string | null; admission: { admissionNo: string } | null; erVisit: { arrivalNo: string } | null; changes: Change[] }
const LABEL: Record<string, string> = { nature: 'Nature', history: 'What happened', broughtBy: 'Brought by', marks: 'Marks', injuries: 'Injuries', policeStation: 'Police station', intimatedAt: 'Police told on', intimationMode: 'How', policeOfficer: 'Officer', policeRef: 'Police reference' }

/** What an entry said before each correction. */
export function History({ changes, label }: { changes: Change[]; label: Record<string, string> }) {
  if (!changes.length) return null
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'empty' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? when(v) : String(v))
  return <details className="text-sm"><summary className="cursor-pointer text-xs font-semibold text-brand-700">Corrections ({changes.length})</summary><ol className="mt-2 space-y-2">{changes.map((c) => <li key={c.id} className="rounded-xl bg-surface p-3 text-xs"><p className="text-muted">{when(c.changedAt)}, {c.changedByName ?? 'unknown'}: {c.reason}</p>{Object.keys(c.after).map((k) => <p key={k}><b>{label[k] ?? k}:</b> was “{show(c.before[k])}”, now “{show(c.after[k])}”</p>)}</li>)}</ol></details>
}

/** Enters a medico-legal case, or corrects one. A correction needs a reason and keeps the old words. */
export function MlcForm({ entry, from, onClose }: { entry?: Detail; from?: { patient?: { id: string; fullName: string } | null; erVisitId?: string; admissionId?: string; label?: string }; onClose: () => void }) {
  const qc = useQueryClient(), [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ nature: entry?.nature ?? ('ROAD_ACCIDENT' as Nature), examinedAt: localInput(entry ? new Date(entry.examinedAt) : undefined), history: entry?.history ?? '', broughtBy: entry?.broughtBy ?? '', marks: entry?.marks ?? '', injuries: entry?.injuries ?? '', policeStation: entry?.policeStation ?? '', intimatedAt: entry?.intimatedAt ? localInput(new Date(entry.intimatedAt)) : '', intimationMode: entry?.intimationMode ?? '', policeOfficer: entry?.policeOfficer ?? '', policeRef: entry?.policeRef ?? '', reason: '' })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const save = useMutation({
    mutationFn: () => {
      const facts = { nature: f.nature, history: f.history, broughtBy: f.broughtBy, marks: f.marks, injuries: f.injuries, policeStation: f.policeStation, intimationMode: f.intimationMode, policeOfficer: f.policeOfficer, policeRef: f.policeRef }
      const told = f.intimatedAt && f.intimatedAt !== (entry?.intimatedAt ? localInput(new Date(entry.intimatedAt)) : '') ? { intimatedAt: new Date(f.intimatedAt).toISOString() } : {}
      if (entry) { const changed = Object.fromEntries(Object.entries(facts).filter(([k, v]) => v !== ((entry as unknown as Record<string, unknown>)[k] ?? ''))); return api(`/records/mlc/${entry.id}`, { method: 'PATCH', body: JSON.stringify({ ...changed, ...told, reason: f.reason }) }) }
      return api('/records/mlc', { method: 'POST', body: JSON.stringify({ ...Object.fromEntries(Object.entries(facts).filter(([, v]) => v)), ...told, examinedAt: new Date(f.examinedAt).toISOString(), patientId: from?.patient?.id ?? patient?.id, erVisitId: from?.erVisitId, admissionId: from?.admissionId }) })
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['records'] }); void qc.invalidateQueries({ queryKey: ['er'] }); onClose() },
  })
  const who = entry ? entry.patient?.fullName ?? entry.patientLabel : from?.patient?.fullName ?? from?.label
  return (
    <Modal title={entry ? `Correct ${entry.mlcNo}` : 'Enter a medico-legal case'} onClose={onClose} size="lg"><form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-4">
      {who ? <p className="rounded-xl bg-surface px-4 py-3 text-sm font-semibold">{who}</p> : <Field label="Patient"><PatientSearch value={patient} onChange={setPatient} autoFocus /></Field>}
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Nature of the case"><Select value={f.nature} onChange={(nature) => setF({ ...f, nature })} options={Object.entries(MLC_NATURE).map(([value, label]) => ({ value: value as Nature, label }))} /></Field>{!entry && <Field label="Examined on"><input type="datetime-local" className={inputCls} value={f.examinedAt} max={localInput()} onChange={set('examinedAt')} /></Field>}</div>
      <Field label="What is said to have happened, and who said it"><textarea className={inputCls} rows={3} value={f.history} onChange={set('history')} maxLength={2000} /></Field><Field label="Injuries and findings"><textarea className={inputCls} rows={4} value={f.injuries} onChange={set('injuries')} maxLength={4000} placeholder="Site, size and kind of each injury" /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Brought by"><input className={inputCls} value={f.broughtBy} onChange={set('broughtBy')} maxLength={200} /></Field><Field label="Marks of identification"><input className={inputCls} value={f.marks} onChange={set('marks')} maxLength={500} /></Field></div>
      <fieldset className="space-y-3 rounded-2xl p-4 ring-1 ring-line"><legend className="px-1 text-sm font-semibold">Telling the police</legend><div className="grid gap-3 sm:grid-cols-2"><Field label="Police station"><input className={inputCls} value={f.policeStation} onChange={set('policeStation')} maxLength={120} /></Field><Field label="Told on"><input type="datetime-local" className={inputCls} value={f.intimatedAt} max={localInput()} onChange={set('intimatedAt')} /></Field><Field label="How"><input className={inputCls} value={f.intimationMode} onChange={set('intimationMode')} maxLength={80} placeholder="Phone, then letter" /></Field><Field label="Officer"><input className={inputCls} value={f.policeOfficer} onChange={set('policeOfficer')} maxLength={120} /></Field><Field label="Police reference"><input className={inputCls} value={f.policeRef} onChange={set('policeRef')} maxLength={120} /></Field></div></fieldset>
      {entry && <Field label="Why is the entry changed?"><input className={inputCls} value={f.reason} onChange={set('reason')} maxLength={300} /></Field>}
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={save.isPending || f.history.trim().length < 5 || (!entry && !who && !patient) || (!!entry && f.reason.trim().length < 3)}>{entry ? 'Save the correction' : 'Enter in the register'}</Button>
    </form></Modal>
  )
}

function View({ id, onClose }: { id: string; onClose: () => void }) {
  const [edit, setEdit] = useState(false), print = useMutation({ mutationFn: () => openFile(`/records/mlc/${id}/extract.pdf`) })
  const { data: c, error, refetch } = useQuery({ queryKey: ['records', 'mlc', id], queryFn: () => api<Detail>(`/records/mlc/${id}`) })
  if (!c) return <Modal title="Medico-legal case" onClose={onClose}>{error ? <LoadError error={error} retry={() => void refetch()} what="This case" /> : <Loading />}</Modal>
  if (edit) return <MlcForm entry={c} onClose={() => setEdit(false)} />
  const facts = [['Person', c.patient ? `${c.patient.fullName} (${c.patient.patientNo})` : c.patientLabel], ['Nature', MLC_NATURE[c.nature]], ['Examined', `${when(c.examinedAt)} by ${c.examinedByName ?? '-'}`], ['Visit or stay', [c.erVisit?.arrivalNo, c.admission?.admissionNo].filter(Boolean).join(', ') || '-'], ['Brought by', c.broughtBy ?? '-'], ['Marks', c.marks ?? '-'], ['Police station', c.policeStation ?? 'Not recorded'], ['Police told', c.intimatedAt ? `${when(c.intimatedAt)}${c.intimationMode ? `, ${c.intimationMode}` : ''}` : 'Not yet'], ['Officer', c.policeOfficer ?? '-'], ['Police reference', c.policeRef ?? '-']]
  return (
    <Modal title={c.mlcNo} onClose={onClose} size="lg"><div className="space-y-4 text-sm"><dl className="grid gap-3 sm:grid-cols-2">{facts.map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-medium">{v}</dd></div>)}</dl><div><p className="text-xs text-muted">What is said to have happened</p><p className="whitespace-pre-wrap">{c.history}</p></div>{c.injuries && <div><p className="text-xs text-muted">Injuries and findings</p><p className="whitespace-pre-wrap">{c.injuries}</p></div>}
      <History changes={c.changes} label={LABEL} /><Problem error={print.error} /><div className="flex flex-wrap gap-2"><Button disabled={print.isPending} onClick={() => print.mutate()}><Printer size={15} /> Print an extract</Button><Button variant="ghost" onClick={() => setEdit(true)}>Correct or add</Button></div><p className="text-xs text-muted">The extract is for the hospital's use. It is not the wound certificate or any other form of the police or a court.</p></div></Modal>
  )
}

export default function Mlc() {
  const [pending, setPending] = useState(false), [find, setFind] = useState(''), [open, setOpen] = useState<string | null>(null), [adding, setAdding] = useState(false)
  const { data, error, refetch } = useQuery({ queryKey: ['records', 'mlc-list', pending], queryFn: () => api<Case[]>(`/records/mlc?${pending ? 'pending=true' : 'from=2000-01-01'}`) })
  const q = find.trim().toLowerCase(), rows = (data ?? []).filter((c) => !q || `${c.mlcNo} ${c.patient?.fullName ?? c.patientLabel} ${c.policeRef ?? ''}`.toLowerCase().includes(q))
  return (
    <div className="space-y-4"><div className="flex flex-wrap items-center gap-2"><input aria-label="Search" className={`${inputCls} max-w-xs`} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, MLC number, police reference" />{([[false, 'All'], [true, 'Police not told']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={pending === v} onClick={() => setPending(v)} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', pending === v ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{l}</button>)}<Button className="ml-auto" onClick={() => setAdding(true)}><Plus size={16} /> Enter a case</Button></div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The register" /> : !data ? <Loading /> : rows.length === 0 ? <Empty>{pending ? 'The police have been told in every case.' : 'No medico-legal cases.'}</Empty> : <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[640px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Number', 'Person', 'Nature', 'Examined', 'Police'].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{rows.map((c) => <tr key={c.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(c.id)}><td className="px-4 py-3"><button type="button" className="font-semibold outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(c.id) }}>{c.mlcNo}</button></td><td className="px-4 py-3">{c.patient?.fullName ?? c.patientLabel}</td><td className="px-4 py-3">{MLC_NATURE[c.nature]}</td><td className="px-4 py-3">{fmtDate(c.examinedAt)}<div className="text-xs text-muted">{c.examinedByName}</div></td><td className="px-4 py-3">{c.intimatedAt ? <>{c.policeStation}<div className="text-xs text-muted">{fmtDate(c.intimatedAt)}</div></> : <span className="font-semibold text-red-600">Not told yet</span>}</td></tr>)}</tbody></table></div>}
      {open && <View id={open} onClose={() => setOpen(null)} />}{adding && <MlcForm onClose={() => setAdding(false)} />}
    </div>
  )
}
