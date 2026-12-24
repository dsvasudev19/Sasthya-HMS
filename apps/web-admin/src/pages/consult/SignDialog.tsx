import { Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AlertReasons, SafetyScope } from '../../components/Safety'
import { Notice } from '../../components/States'
import { Button, Modal } from '../../components/ui'
import { BLANK } from '../../lib/clinicalTemplates'
import { fmtDate } from '../../lib/format'
import { openAlerts, toOverrides, type AllergyInfo, type ReasonedAnswers, type SafetyResult } from '../../lib/safety'
import type { PatientRow } from '../../lib/types'
import { FIELD_LABEL, type Note } from '../../lib/visitDraft'
import { MedicineList } from './Medicines'
import { whoText } from './PatientBar'

const allergyWords = (a: AllergyInfo | null | undefined) => (!a ? null : a.allergies.length ? a.allergies.map((x) => x.text).join(', ') : a.status === 'NONE_KNOWN' ? 'None known' : 'Not asked yet')

/**
 * The last look before a signature: whose prescription this is, what is on it, and whatever still needs an answer. Everything is on one screen, and
 * when nothing needs an answer Enter signs and prints.
 */
export default function SignDialog({ patient, note, safety, checking, answers, setAnswers, busy, error, onSign, onAllergies, onClose, extra }: {
  patient: PatientRow; note: Note; safety?: SafetyResult; checking?: boolean; answers: ReasonedAnswers; setAnswers: (f: (a: ReasonedAnswers) => ReasonedAnswers) => void; busy: boolean; error: Error | null
  onSign: (overrides: ReturnType<typeof toOverrides>, print: boolean) => void; onAllergies: () => void; onClose: () => void; /** For a correction: what is different, and its own words on the button. */ extra?: { title: string; button: string; body: React.ReactNode }
}) {
  const alerts = safety?.alerts ?? [], open = openAlerts(alerts, answers), ready = open.length === 0 && !checking && !busy
  const sign = useRef<HTMLButtonElement>(null), first = useRef<HTMLElement>(null)
  const [printing, setPrinting] = useState(true)
  // The cursor goes to the first thing that needs an answer, or to the button when nothing does.
  const settled = !checking, asked = useRef(false)
  useEffect(() => { if (!settled || asked.current) return; asked.current = true; requestAnimationFrame(() => (first.current ?? sign.current)?.focus()) }, [settled])
  const loose = note.items.filter((i) => !i.dose?.trim() || !i.frequency?.trim())
  const blanks = (['complaints', 'findings', 'advice'] as const).filter((k) => note[k].includes(BLANK))
  const go = (print: boolean) => { if (ready) { setPrinting(print); onSign(toOverrides(alerts, answers), print) } }
  return (
    <Modal title={extra?.title ?? 'Check and sign'} onClose={onClose} size="lg" dirty={false}>
      <div className="space-y-4 text-sm" onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); go(true) } }}>
        <div className="rounded-xl bg-surface px-4 py-3 ring-1 ring-line"><p className="text-lg font-semibold leading-tight">{patient.fullName}</p><p className="text-muted">{whoText(patient)}</p>{safety?.allergy && <p className="mt-1">Allergies: <b className={safety.allergy.allergies.length ? 'text-red-700' : 'font-semibold'}>{allergyWords(safety.allergy)}</b></p>}</div>
        {extra?.body}
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="space-y-3"><div><p className="text-xs text-muted">Diagnosis</p><p className="font-semibold">{note.diagnosis.split('; ').map((d) => <span key={d} className="block">{d}</span>)}</p></div>{note.followUpOn && <div><p className="text-xs text-muted">Follow-up</p><p className="font-semibold">{fmtDate(`${note.followUpOn}T00:00:00`)}</p></div>}</div>
          <div><p className="mb-1 text-xs text-muted">Prescription</p><MedicineList items={note.items} /></div>
        </div>
        {(loose.length > 0 || blanks.length > 0) && <Notice items={[...(loose.length ? [`No dose or no “how often” for ${loose.map((i) => i.name).join(', ')}.`] : []), ...(blanks.length ? [`${blanks.map((k) => FIELD_LABEL[k]).join(' and ')} still ${blanks.length > 1 ? 'have' : 'has'} blanks (${BLANK}) from a template. They would be printed as they are.`] : [])]} />}
        {checking ? <p role="status" className="text-muted">Checking the medicines…</p> : alerts.length > 0 && <>
          <p className="font-semibold">{open.length ? 'The prescription is not signed yet. Change it, or answer these.' : 'Answered. These answers stay with the prescription, and the pharmacist sees them.'}</p>
          <AlertReasons alerts={alerts} answers={answers} onAnswer={(k, v) => setAnswers((x) => { const next = { ...x }; if (v) next[k] = v; else delete next[k]; return next })} onAllergies={onAllergies} firstRef={first} />
        </>}
        {safety && note.items.length > 0 && <SafetyScope rules={safety.rules} />}
        {error && <p role="alert" className="text-red-600">{error.message}</p>}
        <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-white px-6 py-4">
          <Button type="button" variant="ghost" className="mr-auto" onClick={onClose}>Go back and change</Button>
          <Button type="button" variant="ghost" disabled={!ready} onClick={() => go(false)}>{busy && !printing ? 'Signing…' : extra ? extra.button : 'Sign only'}</Button>
          <Button ref={sign} type="button" disabled={!ready} onClick={() => go(true)}><Printer size={16} /> {busy && printing ? 'Signing…' : extra ? `${extra.button} and print` : 'Sign and print'}</Button>
        </div>
      </div>
    </Modal>
  )
}
