import { useMutation } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { Problem } from '../../components/States'
import { Button, Field, inputCls, toast, useLeaveWarning } from '../../components/ui'
import { useAsk } from '../../components/Ask'
import { api, printPdf } from '../../lib/api'
import { alertsIn, type ReasonedAnswers } from '../../lib/safety'
import type { Consultation, ConsultationBundle } from '../../lib/types'
import { changes, extraProblem, FIELD_LABEL, toNote, VITALS, vitalProblem, type NoteField } from '../../lib/visitDraft'
import { useVisitFields } from './ExtraFields'
import NoteEditor from './NoteEditor'
import SignDialog from './SignDialog'
import { useSafety } from './useSafety'

const REASONS = ['Typing mistake', 'Something was left out', 'New information from the patient', 'Wrong medicine or dose']

/** Corrects a signed note. The signed version is kept as it was; this one gets the next number, a reason and the doctor's name. */
export default function Amend({ b, c, onDone, onCancel, onAllergies }: { b: ConsultationBundle; c: Consultation; onDone: () => void; onCancel: () => void; onAllergies: () => void }) {
  const ask = useAsk()
  const base = useMemo(() => toNote(c), [c])
  const [note, setNote] = useState(base)
  const [reason, setReason] = useState('')
  const [checking, setChecking] = useState(false)
  const [answers, setAnswers] = useState<ReasonedAnswers>({})
  const focus = { complaints: useRef<HTMLTextAreaElement>(null), diagnosis: useRef<HTMLInputElement>(null), medicine: useRef<HTMLInputElement>(null), templates: useRef<HTMLButtonElement>(null) }
  const body = changes(note, base), changed = Object.keys(body) as NoteField[], medicines = 'items' in body
  const safety = useSafety(b.appointment.id, note.items, medicines)
  useLeaveWarning(changed.length > 0)
  const save = useMutation({
    mutationFn: async (v: { overrides: object[]; print: boolean }) => { const r = await api<Consultation>(`/appointments/${b.appointment.id}/consultation/amend`, { method: 'POST', body: JSON.stringify({ ...body, reason: reason.trim(), expectedVersion: c.noteVersion, overrides: v.overrides }) }); if (v.print) void printPdf(`/consultations/${r.id}/prescription.pdf`).catch(() => toast('Corrected, but the print-out could not be opened. Use “Print prescription”.', 'bad')); return r },
    onSuccess: (r) => { toast(`Corrected. This is now version ${r.noteVersion}.`); onDone() },
  })
  const fields = useVisitFields()
  const refused = alertsIn(save.error)
  const odd = VITALS.find((v) => vitalProblem(v.key, note.vitals[v.key])) ?? fields.data?.find((f) => extraProblem(f, note.extra[f.id]))
  const leave = async () => { if (!changed.length || (await ask({ title: 'Leave without correcting?', body: 'What you changed here will be lost. The signed note stays as it is.', yes: 'Leave', danger: true })) !== null) onCancel() }
  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
        <p><b className="font-semibold">You are correcting a signed note.</b> Version {c.noteVersion} is kept and stays readable. The new one is marked as corrected, on screen and on paper, with your name, the time and your reason.</p>
        <Field label="Why is it corrected?" required><input autoFocus className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="flex flex-wrap gap-1.5">{REASONS.map((r) => <Button key={r} type="button" size="sm" variant="ghost" onClick={() => setReason(r)}>{r}</Button>)}</div>
      </div>
      <NoteEditor note={note} set={(p) => setNote((n) => ({ ...n, ...p }))} patientId={b.appointment.patient.id} specialty={b.specialty} history={b.history} alerts={medicines ? safety.result?.alerts ?? [] : []} rules={medicines ? safety.result?.rules : undefined} safetyDown={medicines && safety.down} focus={focus} />
      <div className="sticky -bottom-2 z-10 -mx-1 flex flex-wrap items-center gap-3 border-t border-line bg-white px-1 pb-5 pt-3">
        <p className="mr-auto text-sm text-muted">{odd ? <span className="text-red-600">Check the {odd.label.toLowerCase()} reading.</span> : changed.length ? `Changed: ${changed.map((k) => FIELD_LABEL[k].toLowerCase()).join(', ')}` : 'Nothing changed yet'}</p>
        <Button type="button" variant="ghost" onClick={() => void leave()}>Cancel</Button>
        <Button type="button" disabled={!changed.length || reason.trim().length < 5 || !note.diagnosis.trim() || !!odd} onClick={() => { save.reset(); setChecking(true) }}>Check and save the correction</Button>
      </div>
      {!checking && <Problem error={save.error} />}
      {checking && <SignDialog patient={b.appointment.patient} note={note} safety={medicines ? refused ?? safety.result : undefined} checking={medicines && safety.checking && !refused} answers={answers} setAnswers={setAnswers} busy={save.isPending} error={refused ? null : save.error} onSign={(overrides, print) => save.mutate({ overrides, print })} onAllergies={onAllergies} onClose={() => setChecking(false)}
        extra={{ title: 'Check the correction', button: `Save as version ${c.noteVersion + 1}`, body: <p>Changed: <b className="font-semibold">{changed.map((k) => FIELD_LABEL[k].toLowerCase()).join(', ')}</b>. Reason: {reason}</p> }} />}
    </div>
  )
}
