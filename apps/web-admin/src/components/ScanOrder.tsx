import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, Plus, Radiation } from 'lucide-react'
import { useState } from 'react'
import { MODALITIES, type ContrastScreening } from '@hms/contracts'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api, ApiError } from '../lib/api'
import { fmtDate, rupees } from '../lib/format'
import { PREGNANCY_WORD, refreshScans, SCAN_STATUS, URGENCY, type Concern, type Scan, type Study } from '../lib/imaging'
import type { PatientRow } from '../lib/types'
import PatientSearch from './PatientSearch'
import Select from './Select'
import { LoadError, Loading, Problem } from './States'
import { Button, Field, inputCls, Modal } from './ui'

const YES_NO = [['YES', 'Yes'], ['NO', 'No'], ['UNKNOWN', 'Not known']] as const
export function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T | null; onChange: (v: T) => void; options: readonly (readonly [T, string])[] }) {
  return (
    <fieldset><legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-2">{options.map(([v, l]) => <label key={v} className={clsx('cursor-pointer rounded-full px-3.5 py-2 text-xs font-semibold ring-1 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-brand-200', value === v ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white ring-line hover:ring-brand-300')}><input type="radio" className="sr-only" name={label} checked={value === v} onChange={() => onChange(v)} />{l}</label>)}</div>
    </fieldset>
  )
}
export const ConcernList = ({ concerns }: { concerns: Concern[] }) => concerns.length ? <ul className="space-y-2">{concerns.map((c) => <li key={c.code} role={c.needsReason ? 'alert' : undefined} className={clsx('flex gap-2 rounded-xl px-3 py-2.5 text-sm ring-1', c.needsReason ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200')}><AlertTriangle size={16} className="mt-0.5 shrink-0" />{c.text}</li>)}</ul> : null

export interface ScanFrom { appointmentId?: string; admissionId?: string; erVisitId?: string }
/** Orders one scan. The patient is known inside a visit or a stay, and searched for at the desk. */
export function ScanOrderModal({ patient: known, from = {}, onClose }: { patient?: { id: string; fullName: string }; from?: ScanFrom; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [picked, setPicked] = useState<PatientRow | null>(null), patient = known ?? picked
  const [studyId, setStudyId] = useState(''), [find, setFind] = useState('')
  const [f, setF] = useState({ question: '', urgency: 'ROUTINE' as keyof typeof URGENCY, side: '' as '' | 'LEFT' | 'RIGHT' | 'BOTH', referredBy: '', reason: '', pay: 'LATER' as 'LATER' | 'CASH' | 'UPI' | 'CARD' })
  const [pregnancy, setPregnancy] = useState<string | null>(null)
  const [scr, setScr] = useState<Partial<ContrastScreening>>({})
  const studies = useQuery({ queryKey: ['scan-studies'], queryFn: () => api<Study[]>('/radiology/studies') })
  const study = studies.data?.find((s) => s.id === studyId)
  const check = useQuery({ queryKey: ['scan-check', patient?.id, studyId], queryFn: () => api<{ concerns: Concern[]; askPregnancy: boolean; askContrast: boolean; obstetric: boolean; preparation: string | null; pricePaise: number }>(`/radiology/check?patientId=${patient!.id}&studyId=${studyId}`), enabled: !!patient && !!studyId })
  const desk = !known
  const save = useMutation({
    mutationFn: () => api('/radiology/orders', { method: 'POST', body: JSON.stringify({ patientId: patient!.id, studyId, clinicalQuestion: f.question, urgency: f.urgency, laterality: f.side || undefined, referredBy: f.referredBy || undefined, goAheadReason: f.reason || undefined, pregnancy: check.data?.askPregnancy ? pregnancy ?? 'NOT_ASKED' : 'NOT_APPLICABLE', screening: study?.contrast ? scr : undefined, payment: desk && f.pay !== 'LATER' ? { method: f.pay } : undefined, ...from }) }),
    onSuccess: () => { refreshScans(qc); onClose() },
  })
  // The server has the last word. What it found, with the answers just given, takes the place of the first look.
  const refused = save.error instanceof ApiError && save.error.code === 'CONFIRM' ? (save.error.body!.concerns as Concern[]) : null
  const concerns = refused ?? check.data?.concerns.filter((c) => c.code !== 'PREGNANCY_NOT_ASKED') ?? []
  const needsReason = concerns.some((c) => c.needsReason)
  const ready = !!patient && !!study && !!check.data && f.question.trim().length >= 3 && (!study.contrast || (scr.previousReaction && scr.kidneyDisease && scr.metformin)) && (!needsReason || f.reason.trim().length >= 5)
  const list = (studies.data ?? []).filter((s) => { const q = find.trim().toLowerCase(); return !q || `${s.name} ${s.code} ${s.bodyPart ?? ''} ${MODALITIES[s.modality]}`.toLowerCase().includes(q) })
  return (
    <Modal title={known ? `Order a scan for ${known.fullName}` : 'New scan order'} onClose={onClose} size="lg">
      <form onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }} className="space-y-4">
        {desk && <Field label="Patient"><PatientSearch value={picked} onChange={setPicked} autoFocus /></Field>}
        {studies.error ? <LoadError error={studies.error} retry={() => void studies.refetch()} what="The list of scans" /> : studies.isLoading ? <Loading /> : (
          <div>
            <Field label="Scan"><input className={inputCls} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search: chest, CT, knee…" autoFocus={!desk} /></Field>
            <div className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-xl p-1 ring-1 ring-line" role="radiogroup" aria-label="Scan">
              {list.map((s) => <button key={s.id} type="button" role="radio" aria-checked={studyId === s.id} onClick={() => { setStudyId(s.id); save.reset(); setPregnancy(null) }} className={clsx('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand-500', studyId === s.id ? 'bg-brand-800 text-white' : 'hover:bg-surface')}><span className="min-w-0 flex-1"><b className="font-semibold">{s.name}</b><span className={clsx('ml-2 text-xs', studyId === s.id ? 'text-white/80' : 'text-muted')}>{MODALITIES[s.modality]}{s.contrast ? ', with contrast' : ''}</span></span><span className="shrink-0 text-xs font-semibold">{s.pricePaise ? rupees(s.pricePaise) : 'No price set'}</span></button>)}
              {list.length === 0 && <p className="px-3 py-4 text-center text-sm text-muted">{studies.data?.length ? 'No scan matches.' : 'No scans are set up yet. The radiology department adds them under Scans and prices.'}</p>}
            </div>
          </div>
        )}
        {study && patient && (check.error ? <LoadError error={check.error} retry={() => void check.refetch()} what="The safety check" /> : !check.data ? <Loading>Checking allergies…</Loading> : <>
          {check.data.obstetric && <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">Form F has to be filled in before this scan is booked. The sex of the foetus is never told or written down.</p>}
          {check.data.preparation && <p className="rounded-xl bg-surface px-3 py-2.5 text-sm ring-1 ring-line"><b>Tell the patient:</b> {check.data.preparation}</p>}
          {check.data.askPregnancy && !check.data.obstetric && <Choice label="This scan uses radiation. Could the patient be pregnant?" value={pregnancy} onChange={setPregnancy} options={(['NO', 'UNSURE', 'YES', 'NOT_APPLICABLE'] as const).map((v) => [v, PREGNANCY_WORD[v]!] as const)} />}
          {study.contrast && <div className="space-y-3 rounded-2xl p-4 ring-1 ring-line"><p className="text-sm font-semibold">Before contrast is given</p>
            <Choice label="Has contrast ever caused a reaction?" value={scr.previousReaction ?? null} onChange={(previousReaction) => { setScr({ ...scr, previousReaction }); save.reset() }} options={YES_NO} />
            <Choice label="Kidney disease?" value={scr.kidneyDisease ?? null} onChange={(kidneyDisease) => { setScr({ ...scr, kidneyDisease }); save.reset() }} options={YES_NO} />
            <Choice label="Takes metformin?" value={scr.metformin ?? null} onChange={(metformin) => setScr({ ...scr, metformin })} options={YES_NO} />
            <Field label="Last creatinine and its date (if known)"><input className={inputCls} maxLength={60} value={scr.creatinine ?? ''} onChange={(e) => setScr({ ...scr, creatinine: e.target.value || undefined })} placeholder="0.9 mg/dL, 2 Jan" /></Field></div>}
          <ConcernList concerns={concerns} />
          {needsReason && <Field label="Why does the scan go ahead all the same?"><input className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} placeholder="Discussed with the radiologist; benefit outweighs the risk" /></Field>}
        </>)}
        <Field label="What does the doctor want to know?"><textarea className={`${inputCls} min-h-16`} value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} maxLength={1000} placeholder="Fever and cough for 5 days. Pneumonia?" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How soon"><Select value={f.urgency} onChange={(urgency) => setF({ ...f, urgency })} options={Object.entries(URGENCY).map(([value, label]) => ({ value: value as keyof typeof URGENCY, label }))} /></Field>
          <Field label="Side"><Select value={f.side || 'NONE'} onChange={(v) => setF({ ...f, side: v === 'NONE' ? '' : v })} options={[{ value: 'NONE', label: 'Does not apply' }, { value: 'LEFT', label: 'Left' }, { value: 'RIGHT', label: 'Right' }, { value: 'BOTH', label: 'Both' }]} /></Field>
          {desk && <Field label="Doctor who asked for it"><input className={inputCls} value={f.referredBy} onChange={(e) => setF({ ...f, referredBy: e.target.value })} maxLength={160} placeholder="Name and clinic" /></Field>}
          {desk && can('billing:write') && !!study?.pricePaise && <Field label="Payment"><Select value={f.pay} onChange={(pay) => setF({ ...f, pay })} options={[{ value: 'LATER', label: 'Bill it, pay later' }, { value: 'CASH', label: `Cash ${rupees(study.pricePaise)}` }, { value: 'UPI', label: `UPI ${rupees(study.pricePaise)}` }, { value: 'CARD', label: `Card ${rupees(study.pricePaise)}` }]} /></Field>}
        </div>
        {save.error && !refused && <Problem error={save.error} />}
        <Button type="submit" className="w-full" disabled={!ready || save.isPending}>{save.isPending ? 'Ordering…' : 'Order the scan'}</Button>
      </form>
    </Modal>
  )
}

/** The scans of one patient, in a visit, a stay or an emergency visit, with the button to order another. */
export default function PatientScans({ patient, from, canOrder, only }: { patient: { id: string; fullName: string }; from?: ScanFrom; canOrder: boolean; /** Show only those ordered from here. */ only?: (s: Scan) => boolean }) {
  const { can, hasFeature, isReadOnly } = useAuth(), on = (hasFeature('radiology') || isReadOnly('radiology')) && can('radiology:read')
  const [ordering, setOrdering] = useState(false)
  const { data, error, refetch } = useQuery({ queryKey: ['scans', 'patient', patient.id], queryFn: () => api<Scan[]>(`/radiology/orders?patientId=${patient.id}`), enabled: on })
  if (!on) return null
  const rows = (data ?? []).filter(only ?? (() => true))
  return (
    <section className="rounded-2xl p-5 text-sm ring-1 ring-line print:hidden">
      <div className="mb-3 flex items-center justify-between gap-2"><h2 className="flex items-center gap-1.5 text-sm font-semibold"><Radiation size={15} className="text-brand-700" /> Scans</h2>{canOrder && hasFeature('radiology') && can('radiology:order') && <button type="button" onClick={() => setOrdering(true)} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800"><Plus size={14} /> Order a scan</button>}</div>
      {error ? <LoadError error={error} retry={() => void refetch()} what="The scans" /> : !data ? <p className="text-muted">Loading…</p> : rows.length === 0 ? <p className="text-muted">No scans ordered.</p> : <ul className="space-y-2">{rows.map((s) => <li key={s.id}><Link to={`/radiology?order=${s.id}`} className="flex items-center gap-2 rounded-xl bg-surface p-3 hover:bg-brand-50"><span className="min-w-0 flex-1"><b className="block truncate font-semibold">{s.studyName}</b><span className="text-xs text-muted">{s.accessionNo} · {fmtDate(s.createdAt)}</span></span><span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${SCAN_STATUS[s.status][1]}`}>{SCAN_STATUS[s.status][0]}</span></Link></li>)}</ul>}
      {ordering && <ScanOrderModal patient={patient} from={from} onClose={() => setOrdering(false)} />}
    </section>
  )
}
