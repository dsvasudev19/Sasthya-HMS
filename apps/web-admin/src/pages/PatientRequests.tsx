import { useQueryClient } from '@tanstack/react-query'
import { useAct } from '@hms/ui-web'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import PatientSearch from '../components/PatientSearch'
import { Empty, Load, Notice, Pill, Problem, Tabs } from '../components/States'
import { Button, Field, inputCls, Modal, PageHeader, toast } from '../components/ui'
import { api } from '../lib/api'
import { ageText, fmtDate, RELATION } from '../lib/format'
import { when } from '../lib/lab'
import { usePaged } from '../lib/paged'
import type { PatientRow } from '../lib/types'

type Kind = 'FAMILY_LINK' | 'DATA_COPY' | 'CORRECTION' | 'CLOSE_ACCOUNT'
interface Request {
  id: string; kind: Kind; title: string; note: string | null; relation: string | null; memberName: string | null; memberPatientNo: string | null; status: 'OPEN' | 'DONE' | 'REFUSED'; answer: string | null; createdAt: string; decidedAt: string | null; decidedByName: string | null
  patient: PatientRow; linked: { id: string; fullName: string; patientNo: string } | null; signedInWith: string | null; candidates: PatientRow[]
}
/** What to do before pressing Done, since the button itself only tells the patient. */
const HOW: Record<Kind, { check: string; yes: string }> = {
  FAMILY_LINK: { check: 'Speak to that person, or for a child their parent or guardian, before you agree: the one who asks will see all their visits, reports and bills.', yes: 'Add to the family' },
  DATA_COPY: { check: 'Give the copy first, to the patient in person or to an address you have checked. Then mark it done and say how it was given.', yes: 'The copy was given' },
  CORRECTION: { check: 'Check it with the patient’s papers and correct the record first. A doctor decides about anything medical.', yes: 'The record is corrected' },
  CLOSE_ACCOUNT: { check: 'This ends the patient’s access through the app and their family links here. The medical record itself stays, as the law requires.', yes: 'Close their app access' },
}
const about = (p: PatientRow) => [p.patientNo, ageText(p), p.gender ? p.gender.charAt(0) + p.gender.slice(1).toLowerCase() : null, p.phone].filter(Boolean).join(' · ')

/** What patients ask for in their app. A person answers every one of them, and the patient reads the answer there. */
export default function PatientRequests() {
  const [view, setView] = useState<'open' | 'answered'>('open'), [on, setOn] = useState<{ r: Request; approve: boolean } | null>(null)
  const list = usePaged<Request>(['patient-requests', view], '/patient-requests', { view })
  return (
    <div className="space-y-5 pb-6">
      <PageHeader title="Patient requests" sub="Asked in the patient app. The patient reads your answer there." />
      <Tabs value={view} onChange={setView} tabs={[{ key: 'open', label: 'Waiting', count: view === 'open' ? list.data?.total : undefined, alert: true }, { key: 'answered', label: 'Answered' }]} />
      <Load q={list} what="The requests">{({ rows }) => rows.length === 0 ? <Empty>{view === 'open' ? 'Nothing is waiting for an answer.' : 'No requests have been answered yet.'}</Empty> : (
        <ul className="space-y-3">{rows.map((r) => (
          <li key={r.id} className="rounded-2xl border border-line bg-white p-5 text-sm shadow-sm">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <div className="min-w-60 flex-1 space-y-1">
                <p className="font-semibold">{r.title}{r.kind === 'FAMILY_LINK' && <>: {r.memberName}, their {RELATION[r.relation ?? 'OTHER']}</>}</p>
                <p className="text-muted">From <Link to={`/patients/${r.patient.id}`} className="font-semibold text-brand-700 hover:underline">{r.patient.fullName}</Link>, {about(r.patient)}</p>
                <p className="text-xs text-muted">{when(r.createdAt)}{r.signedInWith ? `, signed in with ${r.signedInWith}` : ''}{r.memberPatientNo ? `. They gave the patient number ${r.memberPatientNo}` : ''}</p>
                {r.note && <p className="whitespace-pre-wrap rounded-xl bg-surface p-3 ring-1 ring-line">{r.note}</p>}
                {r.status !== 'OPEN' && <p>{r.linked && <>Added <Link to={`/patients/${r.linked.id}`} className="font-semibold text-brand-700 hover:underline">{r.linked.fullName}</Link>. </>}{r.answer && <>Answer: {r.answer} </>}<span className="text-xs text-muted">{r.decidedByName ?? 'Unknown'}, {r.decidedAt ? when(r.decidedAt) : ''}</span></p>}
              </div>
              {r.status === 'OPEN' ? <div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setOn({ r, approve: false })}>Refuse</Button><Button onClick={() => setOn({ r, approve: true })}>Answer</Button></div>
                : <Pill className={r.status === 'DONE' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'}>{r.status === 'DONE' ? 'Done' : 'Refused'}</Pill>}
            </div>
          </li>
        ))}</ul>
      )}</Load>
      {list.pager}
      {on && <Answer {...on} onClose={() => setOn(null)} />}
    </div>
  )
}

function Answer({ r, approve, onClose }: { r: Request; approve: boolean; onClose: () => void }) {
  const qc = useQueryClient(), act = useAct(), family = approve && r.kind === 'FAMILY_LINK'
  const [who, setWho] = useState<PatientRow | null>(null), [sure, setSure] = useState(false), [answer, setAnswer] = useState('')
  const save = () => act.run(async () => {
    await api(`/patient-requests/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ approve, answer: answer.trim() || undefined, ...(family ? { patientId: who?.id } : {}) }) })
    for (const k of ['patient-requests', 'inbox', 'app-access']) void qc.invalidateQueries({ queryKey: [k] })
    toast(approve ? 'Answered. The patient has been told.' : 'Refused. The patient has been told.'); onClose()
  })
  return (
    <Modal title={approve ? r.title : `Refuse: ${r.title.charAt(0).toLowerCase()}${r.title.slice(1)}`} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <p className="text-muted">For {r.patient.fullName}, {r.patient.patientNo}.</p>
        {approve && <Notice>{HOW[r.kind].check}</Notice>}
        {family && (
          <Field label={`Which record is ${r.memberName}?`}>
            {!who && r.candidates.length > 0 && <div className="mb-2 space-y-1.5">{r.candidates.map((c) => <button key={c.id} type="button" onClick={() => { setWho(c); setSure(false) }} className="block w-full rounded-xl px-4 py-2.5 text-left ring-1 ring-line outline-none hover:bg-brand-50 focus-visible:ring-4 focus-visible:ring-brand-100"><b className="block">{c.fullName}</b><span className="text-xs text-muted">{about(c)}</span></button>)}</div>}
            <PatientSearch value={who} onChange={(p) => { setWho(p); setSure(false) }} exclude={[r.patient.id]} allowCreate={false} />
          </Field>
        )}
        {family && who && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4 accent-brand-700" checked={sure} onChange={(e) => setSure(e.target.checked)} />{who.fullName}{who.dateOfBirth && !who.dobEstimated ? `, born ${fmtDate(who.dateOfBirth)},` : ''} or their guardian has agreed to this</label>}
        <Field label={approve ? 'Message to the patient (optional)' : 'Why? The patient reads this.'}><textarea className={`${inputCls} min-h-20`} maxLength={500} value={answer} onChange={(e) => setAnswer(e.target.value)} autoFocus={!approve} /></Field>
        <Problem error={act.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" disabled={act.busy || (family && (!who || !sure)) || (!approve && answer.trim().length < 5)} variant={!approve || r.kind === 'CLOSE_ACCOUNT' ? 'danger' : 'primary'}>{act.busy ? 'Please wait…' : approve ? HOW[r.kind].yes : 'Refuse'}</Button></div>
      </form>
    </Modal>
  )
}
