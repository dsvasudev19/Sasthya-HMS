import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Camera, ClipboardList, FileText, FlaskConical, HeartPulse, Pencil, Pill, Printer, Radiation, Stethoscope, Trash2, Video } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsk } from './Ask'
import { useAuth } from '../auth'
import { extraText, type ExtraValue } from '@hms/contracts'
import { api, openFile } from '../lib/api'
import { fmtDate } from '../lib/format'
import { SCAN_STATUS, type ScanStatus } from '../lib/imaging'
import { usePaged } from '../lib/paged'
import AbhaStatus, { formatAbha } from './AbhaStatus'
import PatientAllergies from './AllergyEditor'
import DocThumb from './DocThumb'
import DocumentViewer, { KIND_LABEL, type DocRow } from './DocumentViewer'
import OutsideRecords, { OutsideLine, OutsideViewer } from './OutsideRecords'
import ScanModal from './ScanModal'
import { LoadError, Loading, Pill as Tag, Problem, Tabs } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

interface Item { name: string; dose?: string | null; frequency?: string | null; durationDays?: number | null; instructions?: string | null; quantity?: number; qty?: number }
type Ev =
  | { type: 'VISIT'; at: string; id: string; completed: boolean; channel: 'IN_PERSON' | 'TELE'; branch: string; doctor: string | null; complaints: string | null; findings: string | null; extra?: ExtraValue[] | null; version: number; diagnosis: string | null; advice: string | null; vitals: Record<string, number> | null; followUpOn: string | null; rxNo: string | null; items: Item[] }
  | { type: 'LAB'; at: string; id: string; orderNo: string; status: string; version: number; amendments: { version: number; at: string; reason: string; changes: { testName: string; from: string; to: string }[] }[]; items: { testName: string; result: string | null; unit: string | null; refRange: string | null; flag: string | null }[] }
  | { type: 'IMAGING'; at: string; id: string; accessionNo: string; study: string; status: ScanStatus; version: number; impression: string | null; critical: boolean; images: number }
  | { type: 'DISPENSE'; at: string; id: string; items: { name: string; qty: number }[] }
  | ({ type: 'DOCUMENT'; at: string } & DocRow)
  | { type: 'EXTERNAL'; at: string; id: string; title: string | null; hiType: string | null; source: string; receivedAt: string; eraseAt: string }
interface History {
  patient: { id: string; fullName: string; bloodGroup: string | null; allergies: string[]; chronicConditions: string[]; clinicalNotes: string | null; abhaNumber: string | null; abhaAddress: string | null; abhaStatus: string | null }
  vitals: ({ at: string } & Record<string, number | string>)[]
  problems: { code: string | null; text: string; certainty: string; first: string; last: string; times: number; where: string }[]
  counts: { visits: number; labs: number; documents: number; outside: number }
}

const FLAG_CLS: Record<string, string> = { LOW: 'text-amber-700', HIGH: 'text-amber-700', CRITICAL_LOW: 'font-bold text-red-600', CRITICAL_HIGH: 'font-bold text-red-600', NORMAL: 'text-brand-700' }
const LAB: Record<string, string> = { ORDERED: 'Sample not taken yet', COLLECTED: 'In the lab', RESULTED: 'Being checked', RELEASED: 'Report ready', CANCELLED: 'Cancelled' }
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']

function Spark({ label, unit, points, color = '#17915c', second }: { label: string; unit: string; points: { at: string; v: number }[]; color?: string; second?: { at: string; v: number }[] }) {
  if (points.length === 0) return null
  const all = [...points, ...(second ?? [])].map((p) => p.v)
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1
  const W = 240, H = 56
  const x = (i: number, n: number) => (n === 1 ? W / 2 : (i / (n - 1)) * (W - 12) + 6)
  const y = (v: number) => H - 8 - ((v - lo) / span) * (H - 16)
  const path = (pts: { v: number }[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i, pts.length).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')
  const last = points[points.length - 1]!, prev = points[points.length - 2]
  const delta = prev ? last.v - prev.v : 0
  return (
    <div className="rounded-2xl bg-surface p-4 ring-1 ring-line">
      <div className="flex items-baseline justify-between"><p className="text-xs font-semibold text-muted">{label}</p>
        <p className="text-sm font-bold">{second ? `${last.v}/${second[second.length - 1]?.v}` : last.v}<span className="ml-1 text-xs font-medium text-muted">{unit}</span>{prev && delta !== 0 && !second && <span className={clsx('ml-2 text-xs font-semibold', delta > 0 ? 'text-amber-700' : 'text-brand-700')}>{delta > 0 ? '▲' : '▼'} {Math.abs(Math.round(delta * 10) / 10)}</span>}</p></div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 h-14 w-full" role="img" aria-label={`${label} over time`}>
        <path d={path(points)} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {second && <path d={path(second)} fill="none" stroke="#9ca3af" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {points.map((p, i) => <circle key={i} cx={x(i, points.length)} cy={y(p.v)} r="3" fill={color}><title>{`${fmtDate(p.at)}: ${p.v}`}</title></circle>)}
      </svg>
      <p className="text-xs text-muted">{fmtDate(points[0]!.at)} to {fmtDate(last.at)}</p>
    </div>
  )
}

function ProfileModal({ h, onClose }: { h: History['patient']; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ bloodGroup: h.bloodGroup ?? '', conditions: h.chronicConditions.join(', '), notes: h.clinicalNotes ?? '', abha: h.abhaNumber ?? '', abhaAddress: h.abhaAddress ?? '' })
  const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
  const save = useMutation({
    mutationFn: () => api(`/patients/${h.id}/clinical-profile`, { method: 'PUT', body: JSON.stringify({ bloodGroup: f.bloodGroup || null, chronicConditions: list(f.conditions), clinicalNotes: f.notes.trim() || null, ...(f.abha === (h.abhaNumber ?? '') ? {} : { abhaNumber: f.abha.trim() || null }), ...(f.abhaAddress === (h.abhaAddress ?? '') ? {} : { abhaAddress: f.abhaAddress.trim() || null }) }) }), // an ABHA left alone is not sent, so it keeps its history and nobody else's change is undone
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['patient-history'] }); void qc.invalidateQueries({ queryKey: ['patient'] }); toast('Saved'); onClose() },
  })
  return (
    <Modal title="Conditions, blood group and ABHA" onClose={onClose}>
      <div className="space-y-4">
        <Field label="Blood group" group><div className="flex flex-wrap gap-1.5">{BLOOD.map((b) => <button key={b} type="button" aria-pressed={f.bloodGroup === b} onClick={() => setF({ ...f, bloodGroup: f.bloodGroup === b ? '' : b })} className={clsx('h-10 min-w-12 rounded-xl px-3 text-sm font-semibold outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', f.bloodGroup === b ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{b}</button>)}</div></Field>
        <Field label="Long-term conditions"><input className={inputCls} value={f.conditions} onChange={(e) => setF({ ...f, conditions: e.target.value })} placeholder="Type 2 diabetes, hypertension" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="ABHA number (not verified)"><input className={inputCls} inputMode="numeric" value={f.abha} onChange={(e) => setF({ ...f, abha: e.target.value })} placeholder="12-3456-7890-1234" /></Field>
          <Field label="ABHA address"><input className={inputCls} value={f.abhaAddress} onChange={(e) => setF({ ...f, abhaAddress: e.target.value })} placeholder="name@abdm" /></Field>
        </div>
        <Field label="Notes for every doctor"><textarea className={`${inputCls} min-h-20`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </div>
    </Modal>
  )
}

function Medicines({ items }: { items: Item[] }) {
  if (!items.length) return null
  return <ul className="mt-2 space-y-0.5 text-xs">{items.map((i, k) => <li key={k} className="flex gap-2"><Pill size={12} className="mt-0.5 shrink-0 text-brand-700" /><span><b>{i.name}</b>{[i.dose, i.frequency, i.durationDays ? `${i.durationDays} days` : null].filter(Boolean).length > 0 && <span className="text-muted"> · {[i.dose, i.frequency, i.durationDays ? `${i.durationDays} days` : null].filter(Boolean).join(' · ')}</span>}{i.instructions && <span className="text-muted"> ({i.instructions})</span>}</span></li>)}</ul>
}

/**
 * A patient's entire record on one screen: allergies up top, then every visit, prescription, lab result, medicine and scanned
 * paper in order, with vitals charted across visits. Shown beside every consultation so the doctor never starts from nothing.
 */
export default function PatientRecord({ patientId, excludeAppointmentId, className }: { patientId: string; excludeAppointmentId?: string; className?: string }) {
  const ask = useAsk()
  const { can, hasFeature, isReadOnly } = useAuth(), keepsRecords = hasFeature('records') || isReadOnly('records'), abdm = hasFeature('abdm') || isReadOnly('abdm')
  const qc = useQueryClient()
  const [tab, setTab] = useState<'timeline' | 'vitals' | 'files' | 'outside'>('timeline')
  const [viewing, setViewing] = useState<DocRow | null>(null)
  const [scanning, setScanning] = useState(false)
  const [editing, setEditing] = useState(false)
  const [outside, setOutside] = useState<string | null>(null)
  const list = usePaged<Ev, History>(['patient-history', patientId], `/patients/${patientId}/history`, { exclude: excludeAppointmentId }), { data: h, isLoading, error, refetch } = list
  const files = usePaged<DocRow>(['patient-docs', patientId], `/patients/${patientId}/documents`, {}, { enabled: tab === 'files' && can('documents:read') })
  const remove = useMutation({ mutationFn: (v: { id: string; reason: string }) => api(`/documents/${v.id}`, { method: 'DELETE', body: JSON.stringify({ reason: v.reason }) }), onSuccess: () => { for (const k of ['patient-history', 'patient-docs', 'documents']) void qc.invalidateQueries({ queryKey: [k] }); toast('Hidden from the record') } })
  const rx = useMutation({ mutationFn: (visit: string) => openFile(`/consultations/${visit}/prescription.pdf`) })
  if (isLoading) return <Loading>Loading the record…</Loading>
  if (error || !h) return <LoadError error={error} retry={() => void refetch()} what="The record" />
  const docs = files.rows ?? []
  const p = h.patient
  const series = (k: string) => h.vitals.filter((v) => typeof v[k] === 'number').map((v) => ({ at: v.at as string, v: v[k] as number }))
  const canDocs = can('documents:write')

  return (
    <div className={clsx('space-y-4', className)}>
      <PatientAllergies patientId={patientId} canEdit={can('vitals:write')} />
      <section className="rounded-2xl bg-surface p-4 ring-1 ring-line">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 text-sm">
            <p className="mt-0.5 text-xs text-muted">{[p.bloodGroup && `Blood group ${p.bloodGroup}`, p.chronicConditions.length ? p.chronicConditions.join(', ') : 'No long-term conditions recorded'].filter(Boolean).join(' · ')}</p>
            {p.clinicalNotes && <p className="mt-1 text-xs">{p.clinicalNotes}</p>}
            {(p.abhaNumber || p.abhaAddress) && <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">ABHA {[p.abhaNumber && formatAbha(p.abhaNumber), p.abhaAddress].filter(Boolean).join(' · ')}<AbhaStatus status={p.abhaStatus} /></p>}
          </div>
          {can('clinical:write') && <button onClick={() => setEditing(true)} className="rounded-full p-2 text-muted hover:bg-white hover:text-ink" aria-label="Edit conditions, blood group and ABHA"><Pencil size={15} /></button>}
        </div>
      </section>

      {keepsRecords && h.problems.length > 0 && <section className="rounded-2xl p-4 ring-1 ring-line"><h3 className="mb-1.5 text-sm font-semibold">Problems</h3><ul className="space-y-1 text-xs">{h.problems.slice(0, 12).map((x) => <li key={`${x.code}${x.text}`} className="flex gap-2"><span className="min-w-0 flex-1">{x.code && <span className="mr-1.5 font-mono font-bold text-brand-700">{x.code}</span>}{x.text}{x.certainty === 'SUSPECTED' && <span className="text-amber-700"> (suspected)</span>}</span><span className="shrink-0 text-muted">{fmtDate(x.last)}{x.times > 1 ? `, ${x.times}×` : ''}</span></li>)}</ul></section>}

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'timeline', label: 'History', count: h.counts.visits }, { key: 'vitals', label: 'Vitals' }, { key: 'files', label: 'Files', count: h.counts.documents }, ...(abdm ? [{ key: 'outside' as const, label: 'Other hospitals', count: h.counts.outside }] : [])]} /></div>
        {canDocs && <Button variant="ghost" size="sm" onClick={() => setScanning(true)}><Camera size={15} /> Add a paper</Button>}
      </div>

      {tab === 'timeline' && (
        <div><ol className="space-y-3">
          {h.rows.map((e) => {
            if (e.type === 'VISIT') return (
              <li key={`v${e.id}`} className="rounded-2xl p-4 ring-1 ring-line">
                <div className="flex flex-wrap items-center gap-2 text-sm"><Stethoscope size={15} className="text-brand-700" /><b>{fmtDate(e.at)}</b>
                  {e.channel === 'TELE' && <Tag className="bg-sky-50 text-sky-700"><Video size={12} className="mr-1 inline" aria-hidden />Video</Tag>}
                  {!e.completed && <Tag className="bg-amber-100 text-amber-800">Not signed</Tag>}
                  <span className="text-xs text-muted">{e.doctor ? `Dr ${e.doctor.replace(/^Dr\.?\s+/i, '')}` : ''} · {e.branch}</span>
                  <button onClick={() => rx.mutate(e.id)} className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline" title="Print or save the prescription"><Printer size={13} />{e.rxNo ? `Prescription ${e.rxNo}` : 'Draft prescription'}</button></div>
                {e.complaints && <p className="mt-2 text-xs text-muted">Complaints: {e.complaints}</p>}
                {!!e.extra?.length && <p className="mt-1 text-xs text-muted">{e.extra.map((x) => `${x.label}: ${extraText(x)}`).join(' · ')}</p>}
                {e.findings && <p className="mt-1 whitespace-pre-line text-xs text-muted">Findings: {e.findings}</p>}
                {e.version > 1 && <p className="mt-1 text-xs font-semibold text-amber-800">Corrected after signing. This is version {e.version}.</p>}
                {e.diagnosis && <p className="mt-1 text-sm font-semibold">{e.diagnosis}</p>}
                <Medicines items={e.items} />
                {e.advice && <p className="mt-2 text-xs text-muted">Advice: {e.advice}</p>}
                {e.followUpOn && <p className="mt-1 text-xs font-semibold text-brand-700">Follow-up {fmtDate(e.followUpOn)}</p>}
              </li>
            )
            if (e.type === 'LAB') return (
              <li key={`l${e.id}`} className="rounded-2xl p-4 ring-1 ring-line">
                <div className="flex items-center gap-2 text-sm"><FlaskConical size={15} className="text-sky-700" /><b>{fmtDate(e.at)}</b><span className="text-xs text-muted">Lab {e.orderNo}</span><span className="ml-auto"><Tag className="bg-surface ring-1 ring-line">{e.status !== 'RELEASED' && e.items.some((i) => i.result !== null) ? 'Not checked yet' : e.version > 1 ? `Corrected, version ${e.version}` : LAB[e.status] ?? 'In the lab'}</Tag></span></div>
                <ul className="mt-2 space-y-0.5 text-xs">{e.items.map((i, k) => <li key={k} className="flex justify-between gap-3"><span>{i.testName}</span><span className={i.flag ? FLAG_CLS[i.flag] : 'text-muted'}>{i.result ?? 'waiting'} {i.unit ?? ''}{i.result !== null && !i.flag && <span className="ml-1 text-muted">(no range to compare with)</span>}</span></li>)}</ul>
                {e.amendments.map((a) => <p key={a.version} className="mt-2 text-xs text-red-700">Version {a.version}, {fmtDate(a.at)}: {a.changes.map((c) => `${c.testName} was ${c.from}, corrected to ${c.to}`).join('; ')}. Reason: {a.reason}</p>)}
              </li>
            )
            if (e.type === 'IMAGING') return (
              <li key={`s${e.id}`} className="rounded-2xl p-4 ring-1 ring-line">
                <div className="flex flex-wrap items-center gap-2 text-sm"><Radiation size={15} className="text-violet-700" /><b>{fmtDate(e.at)}</b><Link to={`/radiology?order=${e.id}`} className="font-semibold text-brand-700 hover:underline">{e.study}</Link><span className="text-xs text-muted">{e.accessionNo}{e.images ? `, ${e.images} image${e.images > 1 ? 's' : ''}` : ''}</span><span className="ml-auto rounded-full bg-surface px-2 py-0.5 text-xs font-semibold ring-1 ring-line">{e.version > 1 ? `Amended, version ${e.version}` : SCAN_STATUS[e.status][0]}</span></div>
                {e.impression && <p className={clsx('mt-2 whitespace-pre-wrap text-xs', e.critical && 'font-semibold text-red-700')}>{e.impression}</p>}
              </li>
            )
            if (e.type === 'DISPENSE') return (
              <li key={`d${e.id}`} className="rounded-2xl bg-surface p-4 text-sm ring-1 ring-line"><div className="flex items-center gap-2"><Pill size={15} className="text-brand-700" /><b>{fmtDate(e.at)}</b><span className="text-xs text-muted">Bought at the pharmacy</span></div><p className="mt-1 text-xs text-muted">{e.items.map((i) => `${i.name} × ${i.qty}`).join(', ')}</p></li>
            )
            if (e.type === 'EXTERNAL') return <li key={`x${e.id}`} className="overflow-hidden rounded-2xl ring-1 ring-violet-200"><OutsideLine r={{ ...e, recordDate: e.at }} open={() => setOutside(e.id)} /></li>
            return (
              <li key={`f${e.id}`}><button onClick={() => setViewing(e)} className="flex w-full items-center gap-3 rounded-2xl p-4 text-left ring-1 ring-line hover:bg-brand-50"><FileText size={16} className="text-amber-700" /><span className="min-w-0 flex-1"><b className="block truncate text-sm">{e.title}</b><span className="text-xs text-muted">{fmtDate(e.at)} · {KIND_LABEL[e.kind]}{e.fromPatient ? ' · sent by the patient' : e.uploadedByName ? ` · ${e.uploadedByName}` : ''}</span></span></button></li>
            )
          })}
          {h.total === 0 && <li className="rounded-2xl bg-surface py-10 text-center text-sm text-muted"><ClipboardList className="mx-auto mb-2" size={22} />Nothing on record yet.</li>}
        </ol>{list.pager}</div>
      )}

      {tab === 'vitals' && (
        h.vitals.length === 0 ? <p className="rounded-2xl bg-surface py-10 text-center text-sm text-muted"><HeartPulse className="mx-auto mb-2" size={22} />No vitals have been taken yet.</p> : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Spark label="Blood pressure" unit="mmHg" points={series('bpSystolic')} second={series('bpDiastolic')} />
            <Spark label="Pulse" unit="/min" points={series('pulse')} color="#e11d48" />
            <Spark label="Weight" unit="kg" points={series('weightKg')} color="#0369a1" />
            <Spark label="SpO₂" unit="%" points={series('spo2')} color="#7c3aed" />
            <Spark label="Temperature" unit="°C" points={series('tempC')} color="#d97706" />
          </div>
        )
      )}

      {tab === 'files' && (files.isLoading && can('documents:read') ? <Loading /> : files.error ? <LoadError error={files.error} retry={() => void files.refetch()} what="The files" /> :
        <div><ul className="grid gap-3">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-2xl p-3 ring-1 ring-line">
              <button onClick={() => setViewing(d)} className="flex min-w-0 flex-1 items-center gap-3 text-left"><DocThumb id={d.id} mimeType={d.mimeType} className="size-14" /><span className="min-w-0"><b className="block truncate text-sm">{d.title}</b><span className="text-xs text-muted">{KIND_LABEL[d.kind]} · {fmtDate(d.createdAt)}</span></span></button>
              {canDocs && <button className="rounded-full p-2 text-muted hover:bg-red-50 hover:text-red-600" aria-label={`Hide ${d.title}`} onClick={() => void ask({ title: `Hide “${d.title}” from the record?`, body: 'The file is kept, and an administrator can still find it.', yes: 'Hide it', danger: true, input: { label: 'Why?', placeholder: 'Belongs to another patient' } }).then((reason) => reason && remove.mutate({ id: d.id, reason }))}><Trash2 size={15} /></button>}
            </li>
          ))}
          {docs.length === 0 && <li className="rounded-2xl bg-surface py-10 text-center text-sm text-muted sm:col-span-2">No files yet. Scan the paper prescription a patient brings, or upload outside reports.</li>}
        </ul>{files.pager}</div>
      )}
      {tab === 'outside' && <OutsideRecords patientId={patientId} />}
      <Problem error={remove.error ?? rx.error} />

      {outside && <OutsideViewer id={outside} onClose={() => setOutside(null)} />}
      {viewing && <DocumentViewer doc={viewing} onClose={() => setViewing(null)} />}
      {scanning && <ScanModal patientId={patientId} appointmentId={excludeAppointmentId} onClose={() => setScanning(false)} />}
      {editing && <ProfileModal h={p} onClose={() => setEditing(false)} />}
    </div>
  )
}
