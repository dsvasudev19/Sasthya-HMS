import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MODALITIES } from '@hms/contracts'
import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, Download, FileText } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsk } from '../../components/Ask'
import { AllergyLine } from '../../components/Safety'
import ScanAlerts from '../../components/ScanAlerts'
import { Choice, ConcernList } from '../../components/ScanOrder'
import Select from '../../components/Select'
import { LoadError, Loading, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api, ApiError, downloadFile, openFile } from '../../lib/api'
import { ageText, fmtTime, rupees } from '../../lib/format'
import { localInput, PREGNANCY_WORD, refreshScans, SCAN_STATUS, URGENCY, VERIFIED, type Concern, type ReportRow, type Room, type ScanDetail } from '../../lib/imaging'
import { drName, when } from '../../lib/lab'
import FormF from './FormF'
import Images from './Images'

const post = (path: string, body: object = {}) => api(path, { method: 'POST', body: JSON.stringify(body) })
const DOSE = [['ctdiVolMgy', 'CTDIvol (mGy)'], ['dlpMgyCm', 'DLP (mGy·cm)'], ['dapGyCm2', 'Dose-area product (Gy·cm²)'], ['fluoroSeconds', 'Screening time (s)'], ['exposures', 'Exposures']] as const

function Book({ o, onDone }: { o: ScanDetail; onDone: () => void }) {
  const [room, setRoom] = useState(o.room?.id ?? ''), [start, setStart] = useState(o.slotStart ? localInput(new Date(o.slotStart)) : ''), [minutes, setMinutes] = useState(String(o.study.durationMinutes))
  const rooms = useQuery({ queryKey: ['scan-rooms'], queryFn: () => api<Room[]>('/radiology/rooms') })
  const day = start.slice(0, 10)
  const booked = useQuery({ queryKey: ['scan-schedule', day], queryFn: () => api<{ bookings: { id: string; accessionNo: string; slotStart: string; slotEnd: string; room: { id: string } | null }[] }>(`/radiology/schedule?date=${day}`), enabled: !!room && !!day })
  const save = useMutation({ mutationFn: () => post(`/radiology/orders/${o.id}/schedule`, { roomId: room, start: new Date(start).toISOString(), minutes: Number(minutes) }), onSuccess: onDone, onError: () => void booked.refetch() })
  const fits = (rooms.data ?? []).filter((r) => r.active && r.modality === o.modality), taken = (booked.data?.bookings ?? []).filter((b) => b.room?.id === room && b.id !== o.id)
  if (rooms.error) return <LoadError error={rooms.error} retry={() => void rooms.refetch()} what="The rooms" />
  if (rooms.data && !fits.length) return <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">This branch has no room for {MODALITIES[o.modality]}. Add one under Rooms and settings, or do the scan without a slot.</p>
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3"><Field label="Room"><Select value={room} onChange={setRoom} options={fits.map((r) => ({ value: r.id, label: r.name }))} placeholder="Choose a room" /></Field><Field label="Time"><input type="datetime-local" className={inputCls} value={start} min={localInput()} onChange={(e) => setStart(e.target.value)} /></Field><Field label="Minutes"><input className={inputCls} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))} /></Field></div>
      {room && day && <p className="text-xs text-muted">{booked.isLoading ? 'Looking at the day…' : taken.length ? `Taken that day: ${taken.map((b) => `${fmtTime(b.slotStart)} to ${fmtTime(b.slotEnd)}`).join(', ')}` : 'Nothing else is booked in this room that day.'}</p>}
      <Problem error={save.error} /><Button type="submit" disabled={!room || !start || !Number(minutes) || save.isPending}>{save.isPending ? 'Booking…' : o.slotStart ? 'Move the slot' : 'Book the slot'}</Button>
    </form>
  )
}

function Perform({ o, onDone }: { o: ScanDetail; onDone: () => void }) {
  const ask0 = o.ionising && !o.obstetric && o.patient.gender !== 'MALE' && ['NOT_ASKED', 'UNSURE'].includes(o.pregnancy)
  const [pregnancy, setPregnancy] = useState<string | null>(null), [contrast, setContrast] = useState(''), [dose, setDose] = useState<Record<string, string>>({}), [note, setNote] = useState(''), [reason, setReason] = useState('')
  const save = useMutation({ mutationFn: () => post(`/radiology/orders/${o.id}/perform`, { pregnancy: pregnancy ?? undefined, contrastGiven: contrast || undefined, dose: Object.keys(dose).some((k) => dose[k]) ? Object.fromEntries(Object.entries(dose).filter(([, v]) => v).map(([k, v]) => [k, Number(v)])) : undefined, note: note || undefined, goAheadReason: reason || undefined }), onSuccess: onDone })
  const refused = save.error instanceof ApiError && save.error.code === 'CONFIRM' ? (save.error.body!.concerns as Concern[]) : null
  const concerns = refused ?? o.concerns.filter((c) => c.code !== 'PREGNANCY_NOT_ASKED'), needs = concerns.some((c) => c.needsReason)
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-3">
      {ask0 && <Choice label="Could the patient be pregnant? Ask before the scan." value={pregnancy} onChange={(v) => { setPregnancy(v); save.reset() }} options={(['NO', 'UNSURE', 'YES', 'NOT_APPLICABLE'] as const).map((v) => [v, PREGNANCY_WORD[v]!] as const)} />}
      <ConcernList concerns={concerns} />
      {needs && <Field label="Why does it go ahead all the same?"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>}
      {o.contrast && <Field label="Contrast given: name, amount, route"><input className={inputCls} value={contrast} onChange={(e) => setContrast(e.target.value)} maxLength={200} placeholder="Iohexol 350, 60 ml IV. Leave empty if none was given." /></Field>}
      {o.ionising && <details><summary className="cursor-pointer text-sm font-semibold text-brand-700">Radiation dose</summary><div className="mt-2 grid gap-3 sm:grid-cols-3">{DOSE.map(([k, l]) => <Field key={k} label={l}><input className={inputCls} inputMode="decimal" value={dose[k] ?? ''} onChange={(e) => setDose({ ...dose, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>)}</div></details>}
      <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      {!refused && <Problem error={save.error} />}
      <Button type="submit" disabled={(ask0 && !pregnancy) || (needs && reason.trim().length < 5) || save.isPending}>{save.isPending ? 'Saving…' : 'The scan is done'}</Button>
    </form>
  )
}

function Editor({ o, last, amend, onDone, onCancel }: { o: ScanDetail; last: ReportRow | undefined; amend: boolean; onDone: () => void; onCancel?: () => void }) {
  const [f, setF] = useState({ technique: last?.technique ?? '', findings: last?.findings ?? o.study.template ?? '', impression: last?.impression ?? '', critical: last?.critical ?? false, criticalText: last?.criticalText ?? '', reason: '' })
  // The version that was on screen when writing began. If someone else saves meanwhile, the server refuses this one instead of losing theirs.
  const [seen] = useState(o.revision)
  const body = { technique: f.technique || undefined, findings: f.findings, impression: f.impression, critical: f.critical, criticalText: f.critical ? f.criticalText : undefined }
  const save = useMutation({ mutationFn: (stage: 'DRAFT' | 'PRELIMINARY') => amend ? post(`/radiology/orders/${o.id}/amend`, { ...body, reason: f.reason, expectedRevision: seen }) : api(`/radiology/orders/${o.id}/report`, { method: 'PUT', body: JSON.stringify({ ...body, stage, expectedRevision: seen }) }), onSuccess: onDone })
  // A heading with nothing after it, and no text on the line below.
  const blank = f.findings.split('\n').flatMap((l, i, all) => (/^[^:]{2,40}:\s*$/.test(l) && (!all[i + 1]?.trim() || /^[^:]{2,40}:/.test(all[i + 1]!)) ? [l.trim().slice(0, -1)] : []))
  const ready = f.findings.trim().length >= 3 && f.impression.trim().length >= 3 && (!f.critical || f.criticalText.trim().length >= 3) && (!amend || f.reason.trim().length >= 3)
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate('PRELIMINARY') }} className="space-y-3">
      <Field label="Technique (optional)"><input className={inputCls} value={f.technique} onChange={(e) => setF({ ...f, technique: e.target.value })} maxLength={2000} /></Field>
      <Field label="Findings"><textarea className={`${inputCls} min-h-44`} value={f.findings} onChange={(e) => setF({ ...f, findings: e.target.value })} maxLength={10_000} /></Field>
      {blank.length > 0 && <p className="text-xs text-amber-800">Nothing written under: {blank.join(', ')}</p>}
      <Field label="Impression"><textarea className={`${inputCls} min-h-20`} value={f.impression} onChange={(e) => setF({ ...f, impression: e.target.value })} maxLength={3000} /></Field>
      <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-red-600" checked={f.critical} onChange={(e) => setF({ ...f, critical: e.target.checked })} />Critical finding: the doctor has to be told now</label>
      {f.critical && <Field label="What is critical, in one line"><input className={inputCls} value={f.criticalText} onChange={(e) => setF({ ...f, criticalText: e.target.value })} maxLength={500} placeholder="Tension pneumothorax, left" /></Field>}
      {o.obstetric && <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">Never write the sex of the foetus. A text with such a word is not saved. This check catches slips; you remain responsible for what you write.</p>}
      {amend && <Field label="Why is the report amended? This is printed on it."><input className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} /></Field>}
      <Problem error={save.error} />
      <div className="flex flex-wrap gap-2">{amend ? <><Button type="submit" disabled={!ready || save.isPending}>Issue the amended report</Button><Button type="button" variant="ghost" onClick={onCancel}>Go back</Button></> : <><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Send for verification'}</Button>{o.status === 'PERFORMED' && <Button type="button" variant="ghost" disabled={!ready || save.isPending} onClick={() => save.mutate('DRAFT')}>Save a draft</Button>}{onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Go back</Button>}</>}</div>
    </form>
  )
}

const KIND = { DRAFT: 'Draft', PRELIMINARY: 'Preliminary', FINAL: 'Released', AMENDMENT: 'Amended' } as const
function Report({ o, onDone }: { o: ScanDetail; onDone: () => void }) {
  const [mode, setMode] = useState<null | 'edit' | 'amend'>(null)
  const last = o.reports[o.reports.length - 1], older = o.reports.slice(0, -1).reverse()
  const [force, setForce] = useState(false)
  const release = useMutation({ mutationFn: () => post(`/radiology/orders/${o.id}/release`, { revision: o.revision, force: force || undefined }), onSuccess: onDone, onError: (e) => { if (e instanceof ApiError && e.code === 'UNPAID') setForce(false) } })
  const unpaid = release.error instanceof ApiError && release.error.code === 'UNPAID'
  const print = useMutation({ mutationFn: () => openFile(`/radiology/orders/${o.id}/report.pdf`) })
  const writable = o.may.report && ['PERFORMED', 'REPORTED'].includes(o.status)
  const done = () => { setMode(null); onDone() }
  if (mode || (!last && writable)) return <section className="rounded-2xl p-4 ring-1 ring-line"><h3 className="mb-3 text-sm font-semibold">{mode === 'amend' ? 'Amend the released report' : 'Report'}</h3><Editor o={o} last={last} amend={mode === 'amend'} onDone={done} onCancel={mode ? () => setMode(null) : undefined} /></section>
  if (!last) return o.status === 'PERFORMED' ? <p className="rounded-2xl bg-surface p-4 text-sm text-muted">The scan is done. A radiologist has to write the report.</p> : null
  return (
    <section className="space-y-3 rounded-2xl p-4 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto font-semibold">Report <span className={clsx('ml-1 rounded-full px-2.5 py-0.5 text-xs font-semibold', o.status === 'RELEASED' ? 'bg-brand-800 text-white' : 'bg-amber-100 text-amber-800')}>{o.status === 'RELEASED' ? (o.reportVersion > 1 ? `Amended, version ${o.reportVersion}` : 'Released') : KIND[last.kind]}</span></h3>
        <Button variant="ghost" className="!py-2" disabled={print.isPending} onClick={() => print.mutate()}><FileText size={15} /> {o.status === 'RELEASED' ? 'Print' : 'Preview'}</Button>{writable && <Button variant="ghost" className="!py-2" onClick={() => setMode('edit')}>Change</Button>}{o.may.verify && o.status === 'RELEASED' && <Button variant="ghost" className="!py-2" onClick={() => setMode('amend')}>Amend</Button>}</div>
      {last.critical && <p className="flex gap-2 rounded-xl bg-red-50 px-3 py-2.5 font-semibold text-red-800 ring-1 ring-red-200"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{last.criticalText}</p>}
      {last.technique && <p><b>Technique.</b> {last.technique}</p>}<div><b>Findings</b><p className="whitespace-pre-wrap">{last.findings}</p></div><div><b>Impression</b><p className="whitespace-pre-wrap font-medium">{last.impression}</p></div>
      <p className="text-xs text-muted">Written by {last.writtenByName ?? 'unknown'}, {when(last.createdAt)}.{o.status === 'RELEASED' && last.issuedByName ? ` Released by ${last.issuedByName}. ${VERIFIED[o.verification ?? ''] ?? ''}` : ''}{last.reason ? ` Reason for the change: ${last.reason}` : ''}</p>
      {o.status === 'REPORTED' && o.may.verify && <div className="space-y-2 border-t border-line pt-3"><p>{o.allowSameVerifier ? 'Read the report and the images, then release it.' : 'Someone other than the writer reads the report and the images, then releases it.'}</p><Problem error={release.error} />{unpaid && o.may.override && <label className="flex items-center gap-2.5 font-medium"><input type="checkbox" className="size-4 accent-brand-700" checked={force} onChange={(e) => setForce(e.target.checked)} />Release it before the bill is paid. This is recorded.</label>}<Button disabled={release.isPending || (unpaid && !force)} onClick={() => release.mutate()}><CheckCircle2 size={16} /> {release.isPending ? 'Releasing…' : 'Verify and release'}</Button></div>}
      <Problem error={print.error} />
      {older.length > 0 && <details><summary className="cursor-pointer text-xs font-semibold text-brand-700">Earlier versions ({older.length})</summary><ol className="mt-2 space-y-2">{older.map((r) => <li key={r.id} className="rounded-xl bg-surface p-3 text-xs"><b>{KIND[r.kind]}{r.reportVersion ? `, version ${r.reportVersion}` : ''}</b>, {r.writtenByName ?? 'unknown'}, {when(r.createdAt)}<p className="mt-1 whitespace-pre-wrap">{r.findings}</p><p className="mt-1 whitespace-pre-wrap font-semibold">{r.impression}</p></li>)}</ol></details>}
    </section>
  )
}

/** One scan from the order to the released report. */
export default function OrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient(), ask = useAsk()
  const { data: o, error, refetch } = useQuery({ queryKey: ['scan', id], queryFn: () => api<ScanDetail>(`/radiology/orders/${id}`) })
  const [doing, setDoing] = useState<null | 'book' | 'perform'>(null)
  const done = () => { setDoing(null); refreshScans(qc) }
  const arrive = useMutation({ mutationFn: () => post(`/radiology/orders/${id}/arrive`), onSuccess: done })
  const cancel = useMutation({ mutationFn: (reason: string) => post(`/radiology/orders/${id}/cancel`, { reason }), onSuccess: done })
  const fhir = useMutation({ mutationFn: () => downloadFile(`/radiology/orders/${id}/fhir`, `${o!.accessionNo}.fhir.json`) })
  useEffect(() => { setDoing(null) }, [o?.status])
  if (!o) return <Modal title="Scan" onClose={onClose} size="xl">{error ? <LoadError error={error} retry={() => void refetch()} what="This scan" /> : <Loading />}</Modal>
  const waiting = ['ORDERED', 'SCHEDULED', 'ARRIVED'].includes(o.status), facts = [
    ['Ordered', `${when(o.createdAt)}${o.orderedByName ? ` by ${o.orderedByName}` : ''}`], ['Asked for by', o.referredBy ?? (o.askedByName ? drName(o.askedByName) : 'Not given')], ['Slot', o.slotStart ? `${when(o.slotStart)}, ${o.room?.name ?? ''}` : 'None'], ['Done', o.performedAt ? `${when(o.performedAt)}${o.performedByName ? ` by ${o.performedByName}` : ''}` : 'Not yet'],
    ['Bill', o.invoice ? (o.invoice.status === 'PAID' ? `${o.invoice.invoiceNo}, paid` : o.invoice.status === 'VOID' ? 'Cancelled' : `${o.invoice.invoiceNo}, ${rupees(o.invoice.totalPaise - o.invoice.paidPaise)} due`) : o.onStay ? 'On the inpatient bill' : o.pricePaise ? 'When it is done' : 'No price set: on the list of care not billed'],
    ...(o.may.findings && o.ionising && o.patient.gender !== 'MALE' ? [['Pregnancy', PREGNANCY_WORD[o.pregnancy] ?? o.pregnancy]] : []), ...(o.contrastGiven ? [['Contrast given', o.contrastGiven]] : []), ...(o.dose && Object.keys(o.dose).length ? [['Dose', DOSE.filter(([k]) => o.dose![k] !== undefined).map(([k, l]) => `${l}: ${o.dose![k]}`).join(', ')]] : []),
  ] as [string, string][]
  return (
    <Modal title={`${o.studyName}${o.laterality ? `, ${o.laterality.toLowerCase()}` : ''}`} onClose={onClose} size="xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-start gap-3 rounded-2xl bg-surface p-4 text-sm">
          <div className="min-w-0 flex-1"><p><Link to={`/patients/${o.patient.id}`} className="font-semibold text-brand-700 hover:underline">{o.patient.fullName}</Link> <span className="text-muted">{[o.patient.patientNo, ageText(o.patient), o.patient.gender?.toLowerCase()].filter(Boolean).join(' · ')}</span></p><AllergyLine className="mt-1 text-sm" status={o.patient.allergyStatus} allergies={o.patient.allergies} />{o.clinicalQuestion && <p className="mt-1.5"><b>Question:</b> {o.clinicalQuestion}</p>}</div>
          <div className="flex flex-col items-end gap-1.5"><span className={`rounded-full px-3 py-1 text-xs font-semibold ${SCAN_STATUS[o.status][1]}`}>{SCAN_STATUS[o.status][0]}</span><span className="text-xs text-muted">{o.accessionNo} · {MODALITIES[o.modality]}</span>{o.urgency !== 'ROUTINE' && <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-semibold text-white">{URGENCY[o.urgency]}</span>}</div>
        </div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">{facts.map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
        {o.status === 'CANCELLED' && <p className="rounded-xl bg-surface p-3 text-sm">Cancelled{o.cancelledByName ? ` by ${o.cancelledByName}` : ''}: {o.cancelReason}</p>}
        {o.may.findings && ['ordered', 'performed'].map((k) => o.screening?.[k as 'ordered']?.reason).filter(Boolean).map((r) => <p key={r} className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">Went ahead because: {r}</p>)}
        {o.may.findings && !waiting && <ScanAlerts patientId={o.patient.id} />}
        {o.obstetric && (o.may.findings || o.may.schedule) && <FormF key={o.formF?.revision ?? 0} o={o} />}

        {waiting && <section className="space-y-3 rounded-2xl p-4 ring-1 ring-line">
          {o.study.preparation && <p className="text-sm"><b>Preparation:</b> {o.study.preparation}</p>}
          {doing === null && <div className="flex flex-wrap gap-2">
            {o.may.perform && <Button onClick={() => setDoing('perform')}>Do the scan</Button>}
            {(o.may.schedule || o.may.perform) && o.status !== 'ARRIVED' && <><Button variant="ghost" onClick={() => setDoing('book')}>{o.slotStart ? 'Move the slot' : 'Give a slot'}</Button><Button variant="ghost" disabled={arrive.isPending} onClick={() => arrive.mutate()}>The patient is here</Button></>}
            {o.may.cancel && <Button variant="ghost" className="ml-auto !text-red-700" onClick={() => void ask({ title: 'Cancel this scan?', body: 'An unpaid bill for it is cancelled too.', yes: 'Cancel the scan', danger: true, input: { label: 'Why?' } }).then((r) => { if (r) cancel.mutate(r) })}>Cancel the scan</Button>}
          </div>}
          {doing === 'book' && <Book o={o} onDone={done} />}{doing === 'perform' && <Perform o={o} onDone={done} />}{doing && <button type="button" className="text-sm font-semibold text-muted hover:text-ink" onClick={() => setDoing(null)}>Go back</button>}
          <Problem error={arrive.error ?? cancel.error} />
        </section>}
        {o.may.findings ? <><Report key={o.revision} o={o} onDone={done} />{!['ORDERED', 'SCHEDULED'].includes(o.status) && <Images o={o} />}</> : o.status === 'RELEASED' ? <Button variant="ghost" onClick={() => void openFile(`/radiology/orders/${o.id}/report.pdf`)}><FileText size={15} /> Print the report</Button> : null}
        {o.may.fhir && o.status === 'RELEASED' && <div className="flex justify-end"><button type="button" disabled={fhir.isPending} onClick={() => fhir.mutate()} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"><Download size={13} /> Export FHIR file</button></div>}
        <Problem error={fhir.error} />
      </div>
    </Modal>
  )
}
