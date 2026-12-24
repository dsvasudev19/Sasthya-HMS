import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import clsx from 'clsx'
import { AlertTriangle, Building2, FileText, Inbox, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { HI, HI_ONE, lower } from '../lib/abdm'
import { api, openFile } from '../lib/api'
import { fmtDate } from '../lib/format'
import Select from './Select'
import { LoadError, Loading, Problem } from './States'
import { Button, Field, inputCls, Modal } from './ui'

export interface RecordRequest {
  id: string; status: string; purpose: string; hiTypes: string[]; from: string; to: string; eraseAt: string; error: string | null; createdAt: string; updatedAt: string; by: string | null
  patient: { id: string; fullName: string; patientNo: string }
  hospitals: { id: string; name: string; status: string; until: string; held: number; transfer: { status: string; error: string | null; at: string } | null }[]
}
interface Requests { live: boolean; canReceive: boolean; confirmed: boolean; address: string | null; items: RecordRequest[] }
interface Brief { id: string; hiType: string | null; title: string | null; recordDate: string | null; source: string; receivedAt: string; eraseAt: string; erasedAt: string | null; erasedWhy: string | null; issues: number }
interface Full extends Brief { problems: string[]; patientId: string; authors: string[]; hospital: string | null; patient: { name: string | null; gender: string | null; birthDate: string | null }; sections: { title: string; lines: string[] }[]; files: { n: number; title: string; type: string | null }[] }

const STATUS: Record<string, [string, string]> = {
  SENDING: ['Sending', 'bg-sky-100 text-sky-800'], REQUESTED: ['Waiting for the patient', 'bg-amber-100 text-amber-800'], GRANTED: ['Agreed', 'bg-brand-100 text-brand-700'], DENIED: ['Patient said no', 'bg-red-100 text-red-700'],
  REVOKED: ['Consent withdrawn', 'bg-red-100 text-red-700'], EXPIRED: ['Ended', 'bg-surface text-muted ring-1 ring-line'], FAILED: ['Not sent', 'bg-red-100 text-red-700'],
}
const moving = (r: RecordRequest) => r.status === 'SENDING' || r.status === 'REQUESTED' || (r.status === 'GRANTED' && (r.hospitals.length === 0 || r.hospitals.some((h) => h.transfer && ['WAITING', 'RUNNING'].includes(h.transfer.status))))

export function RequestRow({ r, showPatient }: { r: RecordRequest; showPatient?: boolean }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [label, tone] = STATUS[r.status] ?? [r.status, 'bg-surface']
  const refresh = () => { for (const queryKey of [['record-requests'], ['outside-records'], ['patient-history']]) void qc.invalidateQueries({ queryKey }) }
  const check = useMutation({ mutationFn: () => api(`/abdm/consent-requests/${r.id}/refresh`, { method: 'POST' }), onSuccess: () => setTimeout(refresh, 1500) })
  const again = useMutation({ mutationFn: (id: string) => api(`/abdm/consents/${id}/fetch`, { method: 'POST' }), onSuccess: () => setTimeout(refresh, 1500) })
  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">{showPatient && <Link to={`/patients/${r.patient.id}`} className="block font-semibold hover:underline">{r.patient.fullName} <span className="font-normal text-muted">{r.patient.patientNo}</span></Link>}
          <span className={clsx(showPatient ? 'text-xs text-muted' : 'font-medium')}>{r.hiTypes.map((t) => HI[t] ?? t).join(', ')}</span>
          <span className="block text-xs text-muted">{fmtDate(r.from)} to {fmtDate(r.to)} · asked {fmtDate(r.createdAt)}{r.by ? ` by ${r.by}` : ''} · kept until {fmtDate(r.eraseAt)}</span></span>
        <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-semibold', tone)}>{label}</span>
        {r.status === 'REQUESTED' && can('abdm:external') && <button type="button" onClick={() => check.mutate()} disabled={check.isPending} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"><RefreshCw size={12} />Check now</button>}
      </div>
      {r.error && <p className="text-xs text-red-700">{r.error}</p>}
      {r.hospitals.length > 0 && <ul className="space-y-1 text-xs">{r.hospitals.map((h) => (
        <li key={h.id} className="flex flex-wrap items-center gap-2"><Building2 size={13} className="text-muted" /><b>{h.name}</b>
          <span className="text-muted">{h.status !== 'GRANTED' ? lower(STATUS[h.status]?.[0] ?? h.status) : h.held ? `${h.held} ${h.held === 1 ? 'record' : 'records'} received` : h.transfer?.status === 'FAILED' ? h.transfer.error ?? 'nothing could be received' : h.transfer?.status === 'DONE' ? 'nothing sent' : 'on the way'}{h.held > 0 && h.transfer?.status === 'PARTLY' ? ', some are missing' : ''}</span>
          {h.status === 'GRANTED' && h.transfer && ['DONE', 'PARTLY', 'FAILED'].includes(h.transfer.status) && can('abdm:external') && <button type="button" className="font-semibold text-brand-700 hover:underline" disabled={again.isPending} onClick={() => again.mutate(h.id)}>Ask this hospital again</button>}
        </li>))}</ul>}
      <Problem error={check.error ?? again.error} />
    </li>
  )
}

/** Records from other hospitals, kept apart from our own: what was asked for, what the patient decided, and what came. */
export default function OutsideRecords({ patientId }: { patientId: string }) {
  const { can } = useAuth()
  const [asking, setAsking] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['record-requests', patientId], queryFn: () => api<Requests>(`/patients/${patientId}/consent-requests`), refetchInterval: (x) => (x.state.data?.items.some(moving) ? 5000 : false) })
  const recs = useQuery({ queryKey: ['outside-records', patientId], queryFn: () => api<Brief[]>(`/patients/${patientId}/external-records`) })
  // The list, the history and the count on the tab are other answers: ask for them again when the requests say that a record arrived or was erased.
  const qc = useQueryClient(), total = q.data?.items.flatMap((r) => r.hospitals).reduce((n, h) => n + h.held, 0), before = useRef<number>(undefined)
  useEffect(() => {
    if (before.current !== undefined && total !== before.current) for (const queryKey of [['outside-records', patientId], ['patient-history']]) void qc.invalidateQueries({ queryKey })
    before.current = total
  }, [total, patientId, qc])
  if (q.isLoading || recs.isLoading) return <Loading>Loading records from other hospitals…</Loading>
  if (q.error || recs.error || !q.data || !recs.data) return <LoadError error={q.error ?? recs.error} retry={() => { void q.refetch(); void recs.refetch() }} what="Records from other hospitals" />
  const held = recs.data.filter((r) => !r.erasedAt), gone = recs.data.length - held.length
  const why = !q.data.live ? 'This hospital is not connected to ABDM, so records cannot be asked for. Settings, ABDM shows what is needed.' : !q.data.canReceive ? 'This system has no public address yet, so records cannot be received.' : !q.data.confirmed ? 'Check the patient’s ABHA address first. The request goes to their health app at that address.' : null
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">{why ?? `The request goes to the patient’s health app (${q.data.address}). They decide what to share and can take it back.`}</p>
        {can('abdm:external') && <Button disabled={!!why} onClick={() => setAsking(true)}>Ask for records</Button>}
      </div>
      {held.length > 0 && <ul className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">{held.map((r) => <li key={r.id}><OutsideLine r={r} open={() => setOpen(r.id)} /></li>)}</ul>}
      {held.length === 0 && <div className="rounded-2xl bg-surface py-8 text-center text-sm text-muted"><Inbox className="mx-auto mb-2" size={22} />No records from other hospitals.</div>}
      {gone > 0 && <p className="text-xs text-muted">{gone} earlier {gone === 1 ? 'record was' : 'records were'} erased when the patient&apos;s consent ended.</p>}
      {q.data.items.length > 0 && <section><h3 className="mb-2 text-sm font-semibold">Requests</h3><ul className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">{q.data.items.map((r) => <RequestRow key={r.id} r={r} />)}</ul></section>}
      {can('abdm:external') && q.data.live && <Link to="/outside-records" className="inline-block text-sm font-semibold text-brand-700 hover:underline">All my requests</Link>}
      {asking && <AskModal patientId={patientId} onClose={() => setAsking(false)} />}
      {open && <OutsideViewer id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

const Outside = ({ source }: { source: string }) => <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800"><Building2 size={11} />From {source}</span>
/** One received record in a list. Always says where it came from. */
export function OutsideLine({ r, open }: { r: { title: string | null; hiType: string | null; recordDate: string | null; source: string; eraseAt: string; issues?: number }; open: () => void }) {
  return (
    <button type="button" onClick={open} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left text-sm hover:bg-violet-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <FileText size={16} className="shrink-0 text-violet-700" /><span className="min-w-0 flex-1"><b className="block truncate">{r.title ?? HI_ONE[r.hiType ?? ''] ?? 'Record'}</b><span className="text-xs text-muted">{r.recordDate ? fmtDate(r.recordDate) : 'No date given'} · kept until {fmtDate(r.eraseAt)}</span></span><Outside source={r.source} />
    </button>
  )
}

export function OutsideViewer({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: r, isLoading, error, refetch } = useQuery({ queryKey: ['outside-record', id], queryFn: () => api<Full>(`/abdm/external-records/${id}`), gcTime: 0, retry: false })
  const file = useMutation({ mutationFn: (n: number) => openFile(`/abdm/external-records/${id}/files/${n}`) })
  return (
    <Modal title={r?.title ?? 'Record from another hospital'} onClose={onClose} size="lg">
      {isLoading ? <Loading /> : error || !r ? <LoadError error={error} retry={() => void refetch()} what="The record" /> : (
        <div className="space-y-5 text-sm">
          <div className="rounded-xl bg-violet-50 p-4 text-violet-900 ring-1 ring-violet-200">
            <Outside source={r.hospital && r.hospital !== r.source ? `${r.hospital} (${r.source})` : r.source} />
            <p className="mt-2">Written elsewhere{r.authors.length ? ` by ${r.authors.join(', ')}` : ''}{r.recordDate ? ` on ${fmtDate(r.recordDate)}` : ''}. You can read it; it is not part of this hospital&apos;s record. It is erased on {fmtDate(r.eraseAt)}, or at once if the patient takes their consent back.</p>
            <p className="mt-1 text-xs">Patient named in it: {[r.patient.name, r.patient.gender, r.patient.birthDate && `born ${r.patient.birthDate}`].filter(Boolean).join(', ') || 'nobody'}</p>
          </div>
          {r.problems.length > 0 && <details className="rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200" open={/another ABHA/.test(r.problems[0]!)}><summary className="flex cursor-pointer items-center gap-2 font-semibold"><AlertTriangle size={15} />{/another ABHA/.test(r.problems[0]!) ? 'This may be somebody else’s record' : 'This record does not fully follow the ABDM standard'}</summary><ul className="mt-2 list-disc space-y-1 pl-5 text-xs">{r.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></details>}
          {r.sections.map((s, i) => <section key={i}><h3 className="mb-1 font-semibold">{s.title}</h3><ul className="space-y-0.5">{s.lines.map((l, k) => <li key={k}>{l}</li>)}</ul></section>)}
          {r.files.length > 0 && <section><h3 className="mb-1 font-semibold">Files</h3><ul className="space-y-1">{r.files.map((f) => <li key={f.n}>{f.type ? <button type="button" className="font-semibold text-brand-700 hover:underline" disabled={file.isPending} onClick={() => file.mutate(f.n)}>{f.title}</button> : <span>{f.title} <span className="text-xs text-muted">(this kind of file cannot be shown safely)</span></span>}</li>)}</ul></section>}
          {r.sections.length === 0 && r.files.length === 0 && <p className="text-muted">The record holds nothing that can be shown.</p>}
          <Problem error={file.error} />
        </div>
      )}
    </Modal>
  )
}

const shift = (days: number) => istDate(new Date(Date.now() + days * 86_400_000))
function AskModal({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ purpose: 'CAREMGT' as 'CAREMGT' | 'BTG', hiTypes: Object.keys(HI), from: shift(-365), to: istDate(), eraseOn: shift(30) })
  const toggle = (k: string) => setF({ ...f, hiTypes: f.hiTypes.includes(k) ? f.hiTypes.filter((x) => x !== k) : [...f.hiTypes, k] })
  const send = useMutation({ mutationFn: () => api(`/patients/${patientId}/consent-requests`, { method: 'POST', body: JSON.stringify(f) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['record-requests'] }); onClose() } })
  return (
    <Modal title="Ask the patient for their records" onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate() }}>
        <p className="text-sm text-muted">Ask only for what you need for this patient&apos;s care. Your name and registration number go with the request.</p>
        <Field label="What for"><Select value={f.purpose} onChange={(purpose) => setF({ ...f, purpose })} ariaLabel="What for" options={[{ value: 'CAREMGT', label: 'Treating this patient' }, { value: 'BTG', label: 'Emergency', hint: 'The patient still has to agree in their app' }]} /></Field>
        <fieldset><legend className="mb-1.5 text-sm font-medium">Kinds of record</legend><div className="grid gap-2 text-sm sm:grid-cols-2">{Object.entries(HI).map(([k, label]) => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={f.hiTypes.includes(k)} onChange={() => toggle(k)} /> {label}</label>)}</div></fieldset>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Records from"><input type="date" className={inputCls} value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Until"><input type="date" className={inputCls} value={f.to} max={istDate()} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          <Field label="Erase them here on"><input type="date" className={inputCls} value={f.eraseOn} min={shift(1)} max={shift(364)} onChange={(e) => setF({ ...f, eraseOn: e.target.value })} /></Field>
        </div>
        <Problem error={send.error} />
        <Button type="submit" className="w-full" disabled={send.isPending || !f.hiTypes.length || !f.from || !f.to || !f.eraseOn}>{send.isPending ? 'Sending…' : 'Send the request'}</Button>
      </form>
    </Modal>
  )
}
