import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Eye, Keyboard } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { AllergyEditor } from '../components/AllergyEditor'
import LabAlerts from '../components/LabAlerts'
import ScanAlerts from '../components/ScanAlerts'
import PatientScans from '../components/ScanOrder'
import NewAppointmentModal from '../components/NewAppointmentModal'
import ScanModal from '../components/ScanModal'
import { Load, Notice, Problem } from '../components/States'
import TeleCall from '../components/TeleCall'
import { Button, toast, useLeaveWarning } from '../components/ui'
import { api, openFile, printPdf } from '../lib/api'
import { when } from '../lib/lab'
import { alertsIn, type ReasonedAnswers } from '../lib/safety'
import type { Consultation as Note, ConsultationBundle } from '../lib/types'
import { extraProblem, type FieldDef, followUpProblem, toNote, useVisitDraft, visitDraft, VITALS, vitalProblem, vitalsOut, vitalsText } from '../lib/visitDraft'
import Amend from './consult/Amend'
import NoteEditor, { Part, VitalBoxes } from './consult/NoteEditor'
import { NoteView } from './consult/NoteView'
import PatientBar from './consult/PatientBar'
import SaveState, { ClashDialog } from './consult/SaveState'
import SidePanel, { useRecord } from './consult/SidePanel'
import Signed from './consult/Signed'
import SignDialog from './consult/SignDialog'
import Tests from './consult/Tests'
import { useSafety } from './consult/useSafety'

const bundleKey = (id: string) => ['consult', id]
const KEYS: [string, string][] = [['Alt C', 'Complaints'], ['Alt T', 'Templates'], ['Alt G', 'Diagnosis'], ['Alt R', "Repeat the last visit's medicines"], ['Alt M', 'Add a medicine'], ['Alt L', 'Lab tests'], ['Ctrl Enter', 'Check and sign, then sign and print']]

/** The draft on screen, with everything that acts on it. */
function Writing({ b, onSigned }: { b: ConsultationBundle; onSigned: () => void }) {
  const { hasFeature, can, me } = useAuth()
  const qc = useQueryClient()
  const id = b.appointment.id, d = visitDraft(id), s = useVisitDraft(d)
  const [signing, setSigning] = useState(false)
  const [missing, setMissing] = useState(false)
  const [answers, setAnswers] = useState<ReasonedAnswers>({})
  const [allergies, setAllergies] = useState(false)
  const [booking, setBooking] = useState(false)
  const [keys, setKeys] = useState(false)
  const [waitingTests, setWaitingTests] = useState(0)
  const focus = { complaints: useRef<HTMLTextAreaElement>(null), diagnosis: useRef<HTMLInputElement>(null), medicine: useRef<HTMLInputElement>(null), templates: useRef<HTMLButtonElement>(null) }
  const refs = useMemo(() => focus, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Before the first paint, so that the boxes are never shown empty and never belong to another visit.
  useState(() => { d.load(b.consultation, { complaints: b.appointment.reason ?? '' }) })
  useEffect(() => { d.load(b.consultation) }, [d, b.consultation])
  useEffect(() => d.enter(), [d])
  // The doctor can start typing at once. The reason given at booking is selected, so typing replaces it and Tab keeps it.
  useEffect(() => { const el = refs.complaints.current; if (!el || !matchMedia('(pointer: fine)').matches || document.activeElement !== document.body) return; el.focus({ preventScroll: true }); if (d.state.status === 'clean' && !b.consultation?.complaints) el.select(); else el.setSelectionRange(el.value.length, el.value.length) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // The first saved word starts the visit: the badge, the queue and the next screen should say so.
  useEffect(() => { if (s.savedAt && b.appointment.status === 'CHECKED_IN') for (const k of ['consult', 'today', 'appointments']) void qc.invalidateQueries({ queryKey: [k] }) }, [s.savedAt, b.appointment.status, qc])
  const safety = useSafety(id, s.note.items, true)

  const sign = useMutation({
    mutationFn: async (v: { overrides: object[]; print: boolean }) => {
      if (!(await d.flush())) throw new Error(d.state.status === 'conflict' ? 'This note was changed on another screen. Settle that first.' : 'Your last words are not saved yet, so nothing was signed. Check the connection and try again.')
      const c = await api<Note>(`/appointments/${id}/consultation/complete`, { method: 'POST', body: JSON.stringify({ overrides: v.overrides, expectedRev: d.rev }) })
      if (v.print) void printPdf(`/consultations/${c.id}/prescription.pdf`).catch(() => toast('Signed, but the print-out could not be opened. Use “Print prescription”.', 'bad'))
      return c
    },
    onSuccess: () => { toast(`Signed for ${b.appointment.patient.fullName}`); setSigning(false); onSigned() },
    onError: () => void qc.invalidateQueries({ queryKey: bundleKey(id) }),
  })
  const preview = useMutation({ mutationFn: async () => { if (!(await d.flush())) throw new Error('The last changes are not saved yet, so the preview would be out of date.'); const c = await qc.fetchQuery({ queryKey: bundleKey(id), queryFn: () => api<ConsultationBundle>(`/appointments/${id}/consultation`) }); if (!c.consultation) throw new Error('Write something first.'); await openFile(`/consultations/${c.consultation.id}/prescription.pdf`) } })

  // The server decides at the moment of signing. What it refused with is what has to be answered.
  const refused = alertsIn(sign.error)
  const review = () => {
    if (!s.note.diagnosis.trim() && !refs.diagnosis.current?.value.trim()) { setMissing(true); refs.diagnosis.current?.focus(); return }
    if (waitingTests) { toast(`${waitingTests === 1 ? 'One lab test is' : `${waitingTests} lab tests are`} chosen but not ordered. Order or remove ${waitingTests === 1 ? 'it' : 'them'} before you sign.`, 'bad'); document.querySelector<HTMLElement>('section[aria-label="Lab tests"] input')?.focus(); return }
    const odd = VITALS.find((v) => vitalProblem(v.key, s.note.vitals[v.key]))
    const wrong = (qc.getQueryData<FieldDef[]>(['visit-fields']) ?? []).find((f) => extraProblem(f, s.note.extra[f.id]))
    if (wrong) { toast(`Check “${wrong.label}” before you sign.`, 'bad'); return }
    if (odd || followUpProblem(s.note.followUpOn)) { toast(odd ? `Check the ${odd.label.toLowerCase()} reading before you sign.` : 'Check the follow-up date before you sign.', 'bad'); return }
    ;(document.activeElement as HTMLElement | null)?.blur() // a box commits what stands in it when it is left
    setMissing(false); sign.reset(); setSigning(true); void d.flush()
  }
  const go = useRef(review)
  go.current = review
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !document.querySelector('[role=dialog]')) { e.preventDefault(); go.current() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <NoteEditor note={s.note} set={(p) => d.set(p)} patientId={b.appointment.patient.id} specialty={b.specialty} history={b.history} alerts={safety.result?.alerts ?? []} rules={safety.result?.rules} safetyDown={safety.down} missing={missing} focus={refs}
        onBook={can('appointments:write') ? () => setBooking(true) : undefined} booked={b.nextVisit && `${when(b.nextVisit.scheduledAt)}`}
        tests={can('lab:order') && hasFeature('lab') ? <Tests appointmentId={id} c={b.consultation} locked={false} onPicked={setWaitingTests} /> : undefined} />
      <div className="sticky -bottom-2 z-10 -mx-1 mt-5 flex flex-wrap items-center gap-2 border-t border-line bg-white px-1 pb-5 pt-3">
        <div className="mr-auto min-w-0"><SaveState d={d} /></div>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-expanded={keys} onClick={() => setKeys(!keys)} className="hidden items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200 md:flex"><Keyboard size={16} /> Keys</button>
          <Button type="button" variant="ghost" disabled={preview.isPending} onClick={() => preview.mutate()}><Eye size={16} /> {preview.isPending ? 'Opening…' : 'Preview'}</Button>
          <Button type="button" onClick={review}>Check and sign <kbd className="ml-1 hidden rounded ring-1 ring-white/40 px-1.5 text-xs font-normal sm:inline">Ctrl ↵</kbd></Button>
        </div>
        {keys && <dl className="flex w-full flex-wrap gap-x-5 gap-y-1 text-xs text-muted">{KEYS.map(([k, v]) => <div key={k} className="flex items-center gap-1.5"><dt><kbd className="rounded bg-surface px-1.5 py-0.5 ring-1 ring-line">{k}</kbd></dt><dd>{v}</dd></div>)}</dl>}
      </div>
      <Problem error={preview.error} />
      {s.status === 'conflict' && <ClashDialog d={d} />}
      {signing && s.status !== 'conflict' && !allergies && <SignDialog patient={b.appointment.patient} note={s.note} safety={refused ?? safety.result} checking={!refused && safety.checking} answers={answers} setAnswers={setAnswers} busy={sign.isPending} error={refused ? null : sign.error} onSign={(overrides, print) => sign.mutate({ overrides, print })} onAllergies={() => setAllergies(true)} onClose={() => { setSigning(false); sign.reset() }} />}
      {allergies && <AllergyEditor patientId={b.appointment.patient.id} onClose={() => { setAllergies(false); sign.reset() }} />}
      {booking && <NewAppointmentModal initialPatient={b.appointment.patient} initialChannel={b.appointment.channel} initialDoctorId={b.appointment.doctor?.id ?? me?.user.id ?? ''} initialWhen={new Date(`${s.note.followUpOn}T10:00:00`)} onClose={() => { setBooking(false); void qc.invalidateQueries({ queryKey: bundleKey(id) }) }} />}
    </>
  )
}

/** For a nurse, or anyone who measures but does not prescribe: the readings, and the note to read. */
function Measuring({ b }: { b: ConsultationBundle }) {
  const qc = useQueryClient()
  const base = useMemo(() => vitalsText(b.consultation?.vitals), [b.consultation?.vitals])
  const [v, setV] = useState(base)
  const seen = useRef(base)
  // Readings somebody else saves meanwhile fill the boxes nobody touched here.
  useEffect(() => { setV((now) => { const next = { ...now }; for (const { key } of VITALS) if ((now[key] ?? '') === (seen.current[key] ?? '')) { if (base[key]) next[key] = base[key]; else delete next[key] } return next }); seen.current = base }, [base])
  const out = vitalsOut(v, base), cleared = Object.values(out).includes(null), odd = VITALS.some((x) => vitalProblem(x.key, v[x.key]))
  useLeaveWarning(Object.keys(out).length > 0)
  const save = useMutation({ mutationFn: () => api(`/appointments/${b.appointment.id}/vitals`, { method: 'PUT', body: JSON.stringify(out) }), onSuccess: () => { toast('Vitals saved'); void qc.invalidateQueries({ queryKey: bundleKey(b.appointment.id) }) } })
  const c = b.consultation, written = c && (c.complaints || c.findings || c.diagnosis || c.advice || c.items.length > 0 || c.extra?.length)
  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <Part title="Vitals"><VitalBoxes vitals={v} onChange={setV} last={b.history.find((h) => h.vitals && Object.keys(h.vitals).length > 0)} /></Part>
      <div className="flex flex-wrap items-center gap-3"><Button type="submit" disabled={!Object.keys(out).length || odd || cleared || save.isPending}>{save.isPending ? 'Saving…' : 'Save vitals'}</Button>{cleared && <p className="text-sm text-amber-800">Only the doctor can empty a reading that was saved. Type the right one instead.</p>}{!Object.keys(out).length && c?.vitalsAt && <p className="text-sm text-muted">Saved {when(c.vitalsAt)}{c.vitalsByName ? ` by ${c.vitalsByName}` : ''}</p>}</div>
      <Problem error={save.error} />
      {written ? <Part title="The doctor's note, not signed yet"><NoteView n={{ ...c, vitals: null }} /></Part> : <p className="text-sm text-muted">The doctor has not written anything yet.</p>}
    </form>
  )
}

function Visit({ b }: { b: ConsultationBundle }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const { appointment: a, consultation: c } = b, p = a.patient
  const [scanning, setScanning] = useState(false)
  const [amending, setAmending] = useState(false)
  const [allergies, setAllergies] = useState(false)
  const [booking, setBooking] = useState(false)
  const [fresh, setFresh] = useState(false)
  const [wide, setWide] = useState(false)
  const record = useRecord(p.id, a.id)
  const again = () => { for (const k of ['consult', 'today', 'overview', 'appointments', 'tele', 'tele-schedule', 'patient-history']) void qc.invalidateQueries({ queryKey: [k] }) }
  const doctor = can('clinical:write'), here = ['CHECKED_IN', 'IN_PROGRESS'].includes(a.status), signed = !!c?.completedAt, tele = a.channel === 'TELE'
  const checkIn = useMutation({ mutationFn: () => api(`/appointments/${a.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'CHECKED_IN' }) }), onSuccess: again })
  const onScan = can('documents:write') ? () => setScanning(true) : undefined
  const mainPart = signed && c ? (
    amending ? <Amend key={c.noteVersion} b={b} c={c} onDone={() => { setAmending(false); again() }} onCancel={() => setAmending(false)} onAllergies={() => setAllergies(true)} />
      : <Signed b={b} c={c} fresh={fresh} onAmend={() => setAmending(true)} onBook={can('appointments:write') ? () => setBooking(true) : undefined}>{can('lab:read') && <Tests appointmentId={a.id} c={c} locked />}</Signed>
  ) : !here ? (
    <div className="space-y-4">
      {a.status === 'SCHEDULED' ? <Notice title={tele ? 'This video visit has not started' : 'The patient has not been checked in'}><p>{tele ? 'Start the call to begin writing.' : 'The visit starts when the front desk checks the patient in.'}</p>{!tele && can('appointments:write') && <Button size="sm" className="mt-2" disabled={checkIn.isPending} onClick={() => checkIn.mutate()}>{checkIn.isPending ? 'Checking in…' : 'Check in now'}</Button>}</Notice> : <Notice>This visit was closed without a signed note{a.status === 'CANCELLED' ? ', because it was cancelled' : a.status === 'NO_SHOW' ? ', because the patient did not come' : ''}.</Notice>}
      <Problem error={checkIn.error} />
      {c && <NoteView n={toView(c)} />}
    </div>
  ) : doctor ? <Writing b={b} onSigned={() => { setFresh(true); again() }} /> : can('vitals:write') ? <Measuring b={b} /> : c ? <NoteView n={c} /> : <p className="text-sm text-muted">The doctor has not written anything yet.</p>
  return (
    <div>
      <PatientBar b={b} conditions={record.data?.patient.chronicConditions ?? []} onScan={onScan} />
      <div className={clsx('grid gap-x-7 gap-y-8', wide && tele ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : 'xl:grid-cols-[minmax(0,1fr)_21.5rem]')}>
        {/* One call on the page, whatever its width: above the note on a tablet, beside it on a desk. */}
        {tele && <div className="min-w-0 xl:sticky xl:top-28 xl:z-10 xl:col-start-2 xl:row-start-1 xl:self-start"><TeleCall appointmentId={a.id} locked={signed} wide={wide} onWide={() => setWide(!wide)} /></div>}
        <div className={clsx('min-w-0 space-y-5 xl:col-start-1 xl:row-start-1', tele && 'xl:row-span-2')}>
          {can('lab:read') && <div className="empty:hidden"><LabAlerts patientId={p.id} /></div>}
          <div className="empty:hidden"><ScanAlerts patientId={p.id} /></div>
          {mainPart}
          {here || signed ? <PatientScans patient={{ id: p.id, fullName: p.fullName }} from={{ appointmentId: a.id }} canOrder={here && doctor && !signed} /> : null}
        </div>
        <aside aria-label="Patient record" className={clsx('min-w-0 xl:col-start-2', tele && 'xl:row-start-2')}><SidePanel q={record} patientId={p.id} exclude={a.id} onScan={onScan} /></aside>
      </div>
      {scanning && <ScanModal patientId={p.id} patientName={p.fullName} appointmentId={a.id} onClose={() => setScanning(false)} />}
      {allergies && <AllergyEditor patientId={p.id} onClose={() => setAllergies(false)} />}
      {booking && <NewAppointmentModal initialPatient={p} initialChannel={a.channel} initialDoctorId={c?.doctorId ?? a.doctor?.id ?? ''} initialWhen={c?.followUpOn && c.followUpOn.slice(0, 10) >= new Date().toISOString().slice(0, 10) ? new Date(`${c.followUpOn.slice(0, 10)}T10:00:00`) : undefined} onClose={() => { setBooking(false); again() }} />}
    </div>
  )
}
const toView = (c: Note) => ({ ...c, items: toNote(c).items })

/** One visit from the first complaint to the printed prescription. Each visit gets a page of its own, so nothing of one patient can be left on another's. */
export default function Consultation() {
  const { appointmentId } = useParams()
  const id = appointmentId!
  const q = useQuery({ queryKey: bundleKey(id), queryFn: () => api<ConsultationBundle>(`/appointments/${id}/consultation`), refetchInterval: 30_000 })
  return <Load key={id} q={q} what="This visit">{(b) => <><p className="sr-only"><Link to="/">Back to Today</Link></p><Visit key={b.appointment.id} b={b} /></>}</Load>
}
