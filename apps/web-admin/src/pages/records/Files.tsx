import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import clsx from 'clsx'
import { CheckCircle2, CircleDashed, Lock, MinusCircle, Scale } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import CodeSearch from '../../components/CodeSearch'
import Diagnoses from '../../components/Diagnoses'
import Select from '../../components/Select'
import { Empty, LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { drName, when } from '../../lib/lab'
import { day, DISCHARGE, refreshRecords, type CaseFile, type FileDetail } from '../../lib/records'

const VIEWS = [['open', 'To complete'], ['ready', 'Ready to lock'], ['coding', 'To code'], ['out', 'Given out'], ['retention', 'Past the keeping period'], ['locked', 'Locked'], ['all', 'All']] as const
type View = (typeof VIEWS)[number][0]
const post = (path: string, body: object = {}) => api(path, { method: 'POST', body: JSON.stringify(body) })

interface Proc { id?: string; text: string; system: string | null; version: string | null; code: string | null; doneOn: string; surgeryId: string | null }
function Procedures({ f }: { f: FileDetail }) {
  const qc = useQueryClient(), path = `/ipd/admissions/${f.admissionId}/procedures`, canEdit = f.may.code
  const { data, error, refetch } = useQuery({ queryKey: ['procedures', path], queryFn: () => api<Proc[]>(path) })
  const [draft, setDraft] = useState<Proc[] | null>(null), [reason, setReason] = useState('')
  const rows = draft ?? (data ?? []).map((p) => ({ ...p, doneOn: p.doneOn.slice(0, 10) })), left = f.surgeries.filter((s) => s.status === 'COMPLETED' && !rows.some((r) => r.surgeryId === s.id)), last = istDate(new Date(f.dischargedAt ?? Date.now()))
  const save = useMutation({ mutationFn: () => api(path, { method: 'PUT', body: JSON.stringify({ basedOn: (data ?? []).map((p) => p.id), reason: reason || undefined, procedures: rows.map((r) => ({ text: r.text, doneOn: r.doneOn, surgeryId: r.surgeryId ?? undefined, ...(r.code ? { system: r.system, version: r.version, code: r.code } : {}) })) }) }), onSuccess: () => { setDraft(null); setReason(''); refreshRecords(qc) } })
  if (error) return <LoadError error={error} retry={() => void refetch()} what="The procedures" />
  return (
    <div className="space-y-3 text-sm"><p className="font-medium">Procedures done</p>
      {rows.length === 0 && <p className="text-muted">None.</p>}
      <ul className="space-y-2">{rows.map((r, i) => <li key={r.id ?? i} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface p-3"><span className="min-w-0 flex-1">{r.code && <span className="mr-2 font-mono text-xs font-bold text-brand-700">{r.code}</span>}{r.text}</span>{canEdit ? <><input type="date" aria-label={`Date of ${r.text}`} className={`${inputCls} !w-40 !py-1.5`} min={istDate(new Date(f.admittedAt))} max={last} value={r.doneOn} onChange={(e) => setDraft(rows.map((x, j) => (j === i ? { ...x, doneOn: e.target.value } : x)))} /><button type="button" className="text-xs font-semibold text-muted hover:text-red-600" onClick={() => setDraft(rows.filter((_, j) => j !== i))}>Remove</button></> : <span className="text-xs text-muted">{day(r.doneOn)}</span>}</li>)}</ul>
      {canEdit && left.map((s) => <button key={s.id} type="button" className="block text-left text-xs font-semibold text-brand-700 hover:underline" onClick={() => setDraft([...rows, { text: s.procedure, system: null, version: null, code: null, doneOn: istDate(new Date(s.on)), surgeryId: s.id }])}>+ From the theatre: {s.procedure}, {fmtDate(s.on)}</button>)}
      {canEdit && data && <CodeSearch placeholder="Add a procedure" onPick={(c) => setDraft([...rows, { text: c.title, system: c.system, version: c.version, code: c.code, doneOn: last, surgeryId: null }])} onFreeText={(text) => setDraft([...rows, { text, system: null, version: null, code: null, doneOn: last, surgeryId: null }])} />}
      {draft && f.lockedAt && <Field label="The case file is locked. Why is this changed?"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>}
      <Problem error={save.error} />{draft && <div className="flex gap-2"><Button className="!py-2" disabled={save.isPending || (!!f.lockedAt && reason.trim().length < 3)} onClick={() => save.mutate()}>Save the procedures</Button><Button variant="ghost" className="!py-2" onClick={() => { setDraft(null); save.reset() }}>Undo</Button></div>}
    </div>
  )
}

function MoveForm({ f, kind, onDone, onCancel }: { f: FileDetail; kind: 'RECEIVED' | 'SHELVED' | 'ISSUED' | 'RETURNED'; onDone: () => void; onCancel: () => void }) {
  const [v, setV] = useState({ location: f.location ?? '', toWhom: '', purpose: '', dueBack: '' })
  const save = useMutation({ mutationFn: () => post(`/records/files/${f.id}/move`, kind === 'ISSUED' ? { kind, toWhom: v.toWhom, purpose: v.purpose, dueBack: v.dueBack || undefined } : { kind, location: v.location || undefined }), onSuccess: onDone })
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-3 rounded-xl bg-surface p-3">
      {kind === 'ISSUED' ? <div className="grid gap-3 sm:grid-cols-3"><Field label="Given to"><input className={inputCls} autoFocus value={v.toWhom} onChange={(e) => setV({ ...v, toWhom: e.target.value })} maxLength={120} /></Field><Field label="What for"><input className={inputCls} value={v.purpose} onChange={(e) => setV({ ...v, purpose: e.target.value })} maxLength={200} /></Field><Field label="Back by"><input type="date" className={inputCls} min={istDate()} value={v.dueBack} onChange={(e) => setV({ ...v, dueBack: e.target.value })} /></Field></div>
        : <Field label="Where is it kept?"><input className={inputCls} autoFocus value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} maxLength={80} placeholder="Rack 4, shelf B" /></Field>}
      <Problem error={save.error} /><div className="flex gap-2"><Button type="submit" className="!py-2" disabled={save.isPending || (kind === 'ISSUED' ? v.toWhom.trim().length < 2 || v.purpose.trim().length < 3 : kind === 'SHELVED' && !v.location.trim())}>Save</Button><Button type="button" variant="ghost" className="!py-2" onClick={onCancel}>Go back</Button></div>
    </form>
  )
}

export function FileModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient(), ask = useAsk(), { can } = useAuth()
  const { data: f, error, refetch } = useQuery({ queryKey: ['records', 'file', id], queryFn: () => api<FileDetail>(`/records/files/${id}`) })
  const people = useQuery({ queryKey: ['staff-directory'], queryFn: () => api<{ id: string; name: string | null; roles: string[] }[]>('/staff-directory') })
  const [asking, setAsking] = useState<string | null>(null), [doctor, setDoctor] = useState(''), [moving, setMoving] = useState<null | 'RECEIVED' | 'SHELVED' | 'ISSUED' | 'RETURNED'>(null), [late, setLate] = useState<{ text: string; reason: string } | null>(null)
  const done = () => { setAsking(null); setMoving(null); setLate(null); refreshRecords(qc) }
  const act = useMutation({ mutationFn: (v: { path: string; body?: object; method?: string }) => api(v.path, { method: v.method ?? 'POST', body: JSON.stringify(v.body ?? {}) }), onSuccess: done })
  if (!f) return <Modal title="Case file" onClose={onClose} size="xl">{error ? <LoadError error={error} retry={() => void refetch()} what="This case file" /> : <Loading />}</Modal>
  const base = `/records/files/${id}`, open = !f.lockedAt, edit = open && f.may.manage
  const mark = (itemKey: string, state: string, note?: string) => act.mutate({ path: `${base}/items`, method: 'PUT', body: { itemKey, state, note } })
  const ICON = { PRESENT: <CheckCircle2 size={18} className="text-brand-700" />, MISSING: <CircleDashed size={18} className="text-red-600" />, NOT_NEEDED: <MinusCircle size={18} className="text-muted" /> }
  return (
    <Modal title={`Case file ${f.admissionNo}`} onClose={onClose} size="xl">
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-start gap-3 rounded-2xl bg-surface p-4"><div className="min-w-0 flex-1"><p><Link to={`/patients/${f.patient.id}`} className="font-semibold text-brand-700 hover:underline">{f.patient.fullName}</Link> <span className="text-muted">{f.patient.patientNo}</span></p><p className="text-muted">{fmtDate(f.admittedAt)} to {fmtDate(f.dischargedAt)} · {DISCHARGE[f.dischargeType ?? ''] ?? 'Discharged'} · {f.doctorName ? drName(f.doctorName) : '-'}{f.ward ? ` · ${f.ward}` : ''}</p>{f.summary?.diagnosis && <p className="mt-1"><b>Final diagnosis as written:</b> {f.summary.diagnosis}</p>}</div>
          <div className="flex flex-wrap gap-1.5">{f.medicoLegal && <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-700"><Scale size={12} />Medico-legal</span>}{f.holdReason && <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Legal hold</span>}<span className={clsx('inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold', f.lockedAt ? 'bg-brand-800 text-white' : 'bg-amber-100 text-amber-800')}>{f.lockedAt && <Lock size={12} />}{f.lockedAt ? 'Locked' : f.missing ? `${f.missing} missing` : 'Complete'}</span></div></div>
        <Problem error={act.error} />

        <section><h3 className="mb-2 font-semibold">Checklist</h3><ul className="divide-y divide-line rounded-2xl px-4 ring-1 ring-line">{f.items.map((i) => { const d = f.deficiencies.find((x) => !x.resolvedAt && x.itemKey === i.key); return (
          <li key={i.key} className="py-2.5"><div className="flex flex-wrap items-center gap-2.5"><span aria-hidden>{ICON[i.state]}</span><div className="min-w-0 flex-1"><p className="font-medium">{i.label}<span className="sr-only">: {i.state === 'PRESENT' ? 'in the file' : i.state === 'MISSING' ? 'missing' : 'not needed'}</span></p><p className="text-xs text-muted">{i.by === 'SYSTEM' ? 'Seen in the system' : i.by === 'PERSON' && i.markedByName ? `${i.markedByName}, ${when(i.markedAt!)}` : !i.mayTick && i.state === 'MISSING' ? 'Ticks itself once it is done in the system' : ''}{i.note ? ` ${i.note}` : ''}</p>{d && <p className="text-xs font-semibold text-amber-800">Asked {d.doctorName ? drName(d.doctorName) : 'a doctor'}, due {fmtDate(d.dueAt)}{d.reminders ? `, reminded ${d.reminders} time${d.reminders > 1 ? 's' : ''}` : ''}</p>}</div>
            {edit && <div className="flex flex-wrap gap-1.5">{i.state === 'MISSING' ? <>{i.mayTick && <Button variant="ghost" className="!px-3 !py-1.5" disabled={act.isPending} onClick={() => mark(i.key, 'PRESENT')}>It is there</Button>}<Button variant="ghost" className="!px-3 !py-1.5" onClick={() => void ask({ title: `“${i.label}” is not needed?`, yes: 'Mark as not needed', input: { label: 'Why?' } }).then((note) => { if (note) mark(i.key, 'NOT_NEEDED', note) })}>Not needed</Button>{d ? <Button variant="ghost" className="!px-3 !py-1.5" disabled={act.isPending} onClick={() => act.mutate({ path: `/records/deficiencies/${d.id}/remind` })}>Remind</Button> : <Button variant="ghost" className="!px-3 !py-1.5" onClick={() => { setAsking(i.key); setDoctor(f.doctorId) }}>Ask a doctor</Button>}</> : i.by === 'PERSON' && <Button variant="ghost" className="!px-3 !py-1.5" disabled={act.isPending} onClick={() => mark(i.key, 'MISSING')}>Undo</Button>}</div>}</div>
            {asking === i.key && <div className="mt-2 flex flex-wrap items-end gap-2 rounded-xl bg-surface p-3"><div className="min-w-52 flex-1"><Field label="Who has to add it? They get a task."><Select value={doctor} onChange={setDoctor} options={(people.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Unnamed', hint: p.roles.map((r) => r.toLowerCase().replace(/_/g, ' ')).join(', ') }))} /></Field></div><Button className="!py-2.5" disabled={!doctor || act.isPending} onClick={() => act.mutate({ path: `${base}/deficiencies`, body: { itemKey: i.key, doctorId: doctor } })}>Send the task</Button><Button variant="ghost" className="!py-2.5" onClick={() => setAsking(null)}>Go back</Button></div>}
          </li>) })}</ul>
          {edit && <div className="mt-3 flex flex-wrap items-center gap-3"><Button disabled={f.missing > 0 || act.isPending} onClick={() => void ask({ title: 'Lock this case file?', body: 'It cannot be opened again. Anything added later is a late entry with a name, a time and a reason.', yes: 'Lock the file' }).then((v) => { if (v !== null) act.mutate({ path: `${base}/lock` }) })}><Lock size={15} /> Lock the file</Button>{f.missing > 0 && <span className="text-muted">Possible once nothing is missing.</span>}</div>}{f.lockedAt && <p className="mt-2 text-xs text-muted">Locked by {f.lockedByName ?? 'unknown'}, {when(f.lockedAt)}.</p>}</section>

        {can('clinical:read') && <div className="grid gap-5 lg:grid-cols-2"><section className="rounded-2xl p-4 ring-1 ring-line"><Diagnoses path={`/ipd/admissions/${f.admissionId}/diagnoses`} stage="FINAL" title="Final diagnosis, coded" canEdit={f.may.code} locked={!!f.lockedAt} /></section><section className="rounded-2xl p-4 ring-1 ring-line"><Procedures f={f} /></section></div>}

        <section className="rounded-2xl p-4 ring-1 ring-line"><h3 className="mb-2 font-semibold">The paper file</h3>
          <p>{f.heldBy ? <>With <b>{f.heldBy}</b>{f.dueBack ? `, due back ${day(f.dueBack)}` : ''}.</> : f.receivedAt ? <>In medical records{f.location ? <>, <b>{f.location}</b></> : ''}.</> : 'Not received from the ward yet.'}{f.keepUntil ? ` To be kept until ${day(f.keepUntil)}.` : ''}</p>{f.holdReason && <p className="mt-1 font-semibold text-amber-800">Held by {f.holdByName ?? 'unknown'}: {f.holdReason}. It must be kept whatever the period says.</p>}
          {f.may.manage && !moving && <div className="mt-3 flex flex-wrap gap-2">{!f.receivedAt ? <Button variant="ghost" className="!py-2" onClick={() => setMoving('RECEIVED')}>Received from the ward</Button> : f.heldBy ? <Button variant="ghost" className="!py-2" onClick={() => setMoving('RETURNED')}>It came back</Button> : <><Button variant="ghost" className="!py-2" onClick={() => setMoving('ISSUED')}>Give it out</Button><Button variant="ghost" className="!py-2" onClick={() => setMoving('SHELVED')}>Change its place</Button></>}
            <Button variant="ghost" className="ml-auto !py-2" onClick={() => void ask(f.holdAt ? { title: 'End the legal hold?', body: 'After this the file can fall under the keeping period again.', yes: 'End the hold', danger: true, input: { label: 'Why?' } } : { title: 'Hold this file for a legal matter?', yes: 'Hold the file', input: { label: 'What for?', placeholder: 'Court case, inquiry, insurance dispute' } }).then((reason) => { if (reason) act.mutate({ path: `${base}/${f.holdAt ? 'unhold' : 'hold'}`, body: { reason } }) })}>{f.holdAt ? 'End the legal hold' : 'Legal hold'}</Button></div>}
          {moving && <div className="mt-3"><MoveForm f={f} kind={moving} onDone={done} onCancel={() => setMoving(null)} /></div>}
          {f.movements.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-xs font-semibold text-brand-700">Where it has been ({f.movements.length})</summary><ul className="mt-1.5 space-y-1 text-xs">{f.movements.map((m) => <li key={m.id}>{when(m.movedAt)}: {{ RECEIVED: 'received', SHELVED: 'placed', ISSUED: 'given out', RETURNED: 'came back' }[m.kind]}{m.toWhom ? ` ${m.kind === 'RETURNED' ? 'from' : 'to'} ${m.toWhom}` : ''}{m.purpose ? ` for ${m.purpose}` : ''}{m.location ? `, ${m.location}` : ''} ({m.movedByName ?? 'unknown'})</li>)}</ul></details>}</section>

        {f.lockedAt && <section className="rounded-2xl p-4 ring-1 ring-line"><h3 className="mb-2 font-semibold">Late entries</h3>{f.amendments.length === 0 && <p className="text-muted">None.</p>}<ol className="space-y-2">{f.amendments.map((a) => <li key={a.id} className="rounded-xl bg-surface p-3"><p className="whitespace-pre-wrap">{a.text}</p><p className="mt-1 text-xs text-muted">{a.writtenByName ?? 'unknown'}, {when(a.createdAt)}. Why late: {a.reason}</p></li>)}</ol>
          {f.may.amend && (late ? <div className="mt-3 space-y-3"><Field label="What is added"><textarea className={inputCls} rows={3} autoFocus value={late.text} onChange={(e) => setLate({ ...late, text: e.target.value })} maxLength={4000} /></Field><Field label="Why does it come late?"><input className={inputCls} value={late.reason} onChange={(e) => setLate({ ...late, reason: e.target.value })} maxLength={300} /></Field><div className="flex gap-2"><Button className="!py-2" disabled={late.text.trim().length < 3 || late.reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ path: `${base}/amend`, body: late })}>Add the late entry</Button><Button variant="ghost" className="!py-2" onClick={() => setLate(null)}>Go back</Button></div></div> : <Button variant="ghost" className="mt-3 !py-2" onClick={() => setLate({ text: '', reason: '' })}>Add a late entry</Button>)}</section>}
      </div>
    </Modal>
  )
}

export default function Files({ onOpen }: { onOpen: (id: string) => void }) {
  const [view, setView] = useState<View>('open'), [find, setFind] = useState(''), [q, setQ] = useState(''), [page, setPage] = useState(0)
  useEffect(() => { const t = setTimeout(() => { setQ(find.trim()); setPage(0) }, 250); return () => clearTimeout(t) }, [find])
  const { data, error, refetch } = useQuery({ queryKey: ['records', 'files', view, q, page], queryFn: () => api<{ files: CaseFile[]; more: boolean; counts: Record<string, number> }>(`/records/files?${new URLSearchParams({ view, page: String(page), ...(q ? { q } : {}) })}`) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2"><input aria-label="Search" className={`${inputCls} max-w-xs`} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Patient, admission number or shelf" />{VIEWS.map(([k, l]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => { setView(k); setPage(0) }} className={clsx('rounded-full px-4 py-2 text-sm font-medium ring-1', view === k ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-muted ring-line')}>{l}{data?.counts[k] ? ` (${data.counts[k]})` : ''}</button>)}</div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The case files" /> : !data ? <Loading /> : data.files.length === 0 ? <Empty>{view === 'open' ? 'Every case file is complete and locked.' : view === 'retention' && !data.counts.retention ? 'Nothing here. The keeping period is set under Set-up.' : 'No case files here.'}</Empty> : (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-surface text-xs font-semibold"><tr>{['Stay', 'Patient', 'Discharged', 'File', 'Paper file'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{data.files.map((f) => (
          <tr key={f.id} className="cursor-pointer hover:bg-surface/60" onClick={() => onOpen(f.id)}><td className="px-4 py-3"><button type="button" className="font-semibold outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); onOpen(f.id) }}>{f.admissionNo}</button><div className="text-xs text-muted">{f.doctorName ? drName(f.doctorName) : '-'}</div></td><td className="px-4 py-3">{f.patient.fullName}{f.medicoLegal && <Scale size={13} className="ml-1.5 inline text-red-600" aria-label="Medico-legal" />}<div className="text-xs text-muted">{f.patient.patientNo}</div></td><td className="px-4 py-3">{fmtDate(f.dischargedAt)}<div className="text-xs text-muted">{DISCHARGE[f.dischargeType ?? ''] ?? ''}</div></td>
            <td className="px-4 py-3"><span className={clsx('whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold', f.lockedAt ? 'bg-brand-800 text-white' : f.missing ? 'bg-amber-100 text-amber-800' : 'bg-brand-100 text-brand-700')}>{f.lockedAt ? 'Locked' : f.missing ? `${f.missing} missing` : 'Complete'}</span><div className="mt-1 text-xs text-muted">{[!f.coded && 'not coded', f.openDeficiencies && `${f.openDeficiencies} asked for`, f.holdReason && 'legal hold'].filter(Boolean).join(', ')}</div></td><td className="px-4 py-3">{f.heldBy ? <span className={clsx(f.dueBack && f.dueBack.slice(0, 10) < istDate() && 'font-semibold text-red-600')}>With {f.heldBy}{f.dueBack && f.dueBack.slice(0, 10) < istDate() ? ', overdue' : ''}</span> : f.receivedAt ? f.location ?? 'Received' : <span className="text-muted">Not received</span>}</td></tr>))}</tbody></table></div>)}
      {data && (page > 0 || data.more) && <div className="flex gap-2"><Button variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Earlier page</Button><Button variant="ghost" disabled={!data.more} onClick={() => setPage(page + 1)}>Next page</Button></div>}
    </div>
  )
}

/** What each doctor still owes, the most overdue first. */
export function Missing({ onOpen }: { onOpen: (id: string) => void }) {
  const qc = useQueryClient(), { can } = useAuth()
  interface G { doctorId: string; doctorName: string | null; overdue: number; items: { id: string; fileId: string; label: string; patient: { fullName: string }; admissionNo: string; dueAt: string; overdue: boolean; reminders: number }[] }
  const { data, error, refetch } = useQuery({ queryKey: ['records', 'missing'], queryFn: () => api<G[]>('/records/deficiencies') })
  const remind = useMutation({ mutationFn: (id: string) => post(`/records/deficiencies/${id}/remind`), onSuccess: () => refreshRecords(qc) })
  if (error) return <LoadError error={error} retry={() => void refetch()} what="The list" />
  if (!data) return <Loading />
  if (!data.length) return <Empty>Nothing is waiting with a doctor.</Empty>
  return <div className="space-y-4"><Problem error={remind.error} />{data.map((g) => <section key={g.doctorId} className="rounded-2xl p-4 text-sm ring-1 ring-line"><h2 className="mb-2 font-semibold">{g.doctorName ? drName(g.doctorName) : 'Unknown'} <span className="font-normal text-muted">{g.items.length} open{g.overdue ? `, ${g.overdue} overdue` : ''}</span></h2><ul className="divide-y divide-line">{g.items.map((i) => <li key={i.id} className="flex flex-wrap items-center gap-3 py-2"><span className="min-w-0 flex-1"><button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => onOpen(i.fileId)}>{i.admissionNo}</button> {i.patient.fullName}: {i.label}</span><span className={clsx('text-xs', i.overdue ? 'font-semibold text-red-600' : 'text-muted')}>due {fmtDate(i.dueAt)}{i.reminders ? `, reminded ${i.reminders}×` : ''}</span>{can('records:manage') && <Button variant="ghost" className="!px-3 !py-1.5" disabled={remind.isPending} onClick={() => remind.mutate(i.id)}>Remind</Button>}</li>)}</ul></section>)}</div>
}
