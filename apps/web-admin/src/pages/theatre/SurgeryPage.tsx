import { CHECKLIST, CHECKLIST_CREDIT, unanswered, type Phase } from '@hms/clinical-safety/surgery'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Check } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { CareChargesModal, ChargeDecision, decisionBody, undecided, type CareCharges, type Decision } from '../../components/Charges'
import SurgerySupplies from '../../components/SurgerySupplies'
import { AllergyLine } from '../../components/Safety'
import { Load, Problem } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, PageHeader, RowMenu, toast, useLeaveWarning } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { useTyped } from '../../lib/drafts'
import { dr, localInput, post, when } from '../ipd/care'
import Booking from './Booking'
import { refreshOt, where, type Room, type Surgery } from './ot'

interface Done { id: string; phase: Phase; answers: Record<string, string>; note: string | null; at: string; by: string | null; corrected: string | null }
interface Detail extends Omit<Surgery, 'stops'> { theatre: { name: string }; checks: Done[]; stops: Phase[] }

/** One stop, read out loud and answered item by item. Nothing is ticked beforehand. */
function StopForm({ s, phase, fix, onClose }: { s: Detail; phase: Phase; fix?: Done; onClose: () => void }) {
  const qc = useQueryClient(), stop = CHECKLIST[phase], [kept, setKept] = useTyped<{ answers: Record<string, string>; note: string } | null>(`checklist:${s.id}:${fix?.id ?? phase}`, null), [reason, setReason] = useState('')
  const f = kept ?? { answers: fix?.answers ?? {}, note: fix?.note ?? '' }, left = stop.items.filter((i) => (i.options ? !f.answers[i.key] : f.answers[i.key] !== 'YES')).length
  const save = useMutation({ mutationFn: () => post(`/ot/surgeries/${s.id}/checks`, { phase, answers: f.answers, ...(f.note.trim() ? { note: f.note.trim() } : {}), ...(fix ? { correctsId: fix.id, reason } : {}) }), onSuccess: () => { setKept(null); refreshOt(qc); toast(`${stop.title} is done`); onClose() }, onError: () => refreshOt(qc) })
  const set = (k: string, v: string) => setKept({ ...f, answers: { ...f.answers, [k]: v } }), pick = (on: boolean, care?: boolean) => clsx('min-h-11 rounded-xl px-4 text-left text-sm font-medium ring-1', on ? (care ? 'bg-amber-400 text-amber-950 ring-amber-500 dark:text-black' : 'bg-brand-700 text-white ring-brand-700') : 'bg-white ring-line hover:bg-surface')
  return (
    <Modal title={fix ? `Correct “${stop.title}”` : stop.title} onClose={onClose} size="lg" dirty={false}>
      <form onSubmit={(e) => { e.preventDefault(); if (!left && !save.isPending && (!fix || reason.trim().length >= 3)) save.mutate() }} className="space-y-4">
        <div className="text-sm"><p className="font-semibold">{s.patient.fullName}, {s.procedure}</p><p className="text-muted">{stop.when}. {stop.who} together, out loud.</p></div>
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{stop.items.map((i) => {
          const v = f.answers[i.key]
          return <li key={i.key} className="flex flex-wrap items-center gap-3 px-4 py-3" role="group" aria-label={i.ask}><div className="min-w-0 flex-1 basis-64 text-[15px]">{i.ask}{i.key === 'allergy' && <AllergyLine className="mt-1 text-sm" status={s.patient.allergyStatus} allergies={s.patient.allergies} />}</div>
            <div className="flex flex-wrap gap-2">{(i.options ?? [{ value: 'YES', label: 'Done' }]).map((o) => <button key={o.value} type="button" aria-pressed={v === o.value} className={pick(v === o.value, 'care' in o ? o.care : false)} onClick={() => set(i.key, !i.options && v === 'YES' ? '' : o.value)}>{v === o.value && <Check size={15} className="mr-1.5 inline" />}{o.label}</button>)}</div></li>
        })}</ul>
        <Field label="Anything to write down?"><textarea rows={2} maxLength={1000} className={inputCls} value={f.note} onChange={(e) => setKept({ ...f, note: e.target.value })} placeholder={phase === 'SIGN_OUT' ? 'Watch for bleeding, start fluids at 6 pm' : ''} /></Field>
        {fix && <Field label="What was wrong?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        <Problem error={save.error} />
        <div className="flex items-center justify-end gap-3"><span className="mr-auto text-xs text-muted">{left ? `${left} still to answer. What you ticked stays if you close this.` : 'Everything is answered.'}</span><Button type="button" variant="ghost" onClick={onClose}>Close</Button><Button type="submit" disabled={!!left || !!unanswered(phase, f.answers) || save.isPending || (!!fix && reason.trim().length < 3)}>{save.isPending ? 'Saving…' : fix ? 'Save the correction' : `${stop.title} is done`}</Button></div>
        <p className="text-xs text-muted">{CHECKLIST_CREDIT}</p>
      </form>
    </Modal>
  )
}

function CompleteModal({ s, onClose }: { s: Detail; onClose: () => void }) {
  const qc = useQueryClient(), base = `/ot/surgeries/${s.id}`, [f, setF] = useTyped(`operation:${s.id}`, { outcome: '', anaesthesia: s.anaesthesia ?? '' }), [decision, setDecision] = useState<Decision>(undecided), [at, setAt] = useState<string | null>(null)
  const already = useQuery({ queryKey: ['care-charges', base], queryFn: () => api<CareCharges>(`${base}/charges`) })
  useLeaveWarning(!!f.outcome)
  const save = useMutation({ mutationFn: () => post(`${base}/act`, { action: 'complete', outcome: f.outcome.trim(), anaesthesia: f.anaesthesia.trim() || undefined, ...(at ? { at: new Date(at).toISOString() } : {}), ...decisionBody(decision) }), onSuccess: () => { refreshOt(qc); toast('The operation is recorded'); onClose() } })
  const ready = f.outcome.trim().length >= 3 && (!decision.none || decision.reason.trim().length >= 3)
  return (
    <Modal title={`The operation is over: ${s.patient.fullName}`} onClose={onClose} size="lg">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="What was done and found" required><textarea autoFocus className={inputCls} rows={4} maxLength={2000} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} placeholder="Gall bladder removed, four ports, no bleeding. Sent for histology." /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Anaesthesia"><input className={inputCls} maxLength={200} value={f.anaesthesia} onChange={(e) => setF({ ...f, anaesthesia: e.target.value })} placeholder="General, spinal, local" /></Field><Field label="Ended at">{at === null ? <button type="button" className="min-h-11 font-semibold text-brand-700" onClick={() => setAt(localInput())}>Now. Change the time</button> : <input type="datetime-local" className={inputCls} value={at} max={localInput()} onChange={(e) => setAt(e.target.value)} />}</Field></div>
        {already.data ? <ChargeDecision value={decision} onChange={setDecision} already={already.data} first={['THEATRE', 'CONSUMABLE']} hint="Theatre, surgeon, and what was used: implants, sutures, dressings." optional="If you leave this empty, the billing desk is reminded that the operation has no charges." /> : <Load q={already} what="The charges" />}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

function Step({ title, state, detail, children }: { title: string; state: 'done' | 'now' | 'later' | 'skipped'; detail?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3.5 px-4 py-3.5" aria-current={state === 'now' ? 'step' : undefined}>
      <span className={clsx('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold', state === 'done' ? 'bg-brand-700 text-white' : state === 'now' ? 'ring-2 ring-brand-600' : state === 'skipped' ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300' : 'ring-1 ring-line')}>{state === 'done' ? <Check size={14} aria-label="Done" /> : state === 'skipped' ? '!' : ''}</span>
      <div className="min-w-0 flex-1 text-sm"><p className={clsx('font-semibold', state === 'later' && 'font-medium text-muted')}>{title}</p>{detail && <div className="text-muted">{detail}</div>}{children && <div className="mt-2 flex flex-wrap items-center gap-2">{children}</div>}</div>
    </li>
  )
}

const BLOCKED: Record<string, { key: 'checklistReason' | 'equipmentReason'; title: string; yes: string; label: string; placeholder: string }> = {
  CHECKLIST_OPEN: { key: 'checklistReason', title: 'The safety checklist is not finished', yes: 'Go on without it', label: 'Why?', placeholder: 'Bleeding, no time to wait' },
  EQUIPMENT_DOWN: { key: 'equipmentReason', title: 'Equipment is out of order', yes: 'Start all the same', label: 'Why can it go ahead?', placeholder: 'Emergency, using the spare from OT 2' },
}

/** One operation from the door to the recovery room: the three stops of the checklist, the four times, what was done and what it cost. */
export default function SurgeryPage({ id, rooms }: { id: string; rooms: Room[] }) {
  const { can, hasFeature, isReadOnly } = useAuth(), supplies = hasFeature('cssd') || isReadOnly('cssd'), qc = useQueryClient(), ask = useAsk(), q = useQuery({ queryKey: ['ot', 'surgery', id], queryFn: () => api<Detail>(`/ot/surgeries/${id}`), refetchInterval: 20_000 })
  const [open, setOpen] = useState<{ phase: Phase; fix?: Done } | 'complete' | 'charges' | 'change' | null>(null), [at, setAt] = useState<string | null>(null), [note, setNote] = useTyped(`ot-note:${id}`, '')
  const act = useMutation({ mutationFn: (b: { action: string; checklistReason?: string; equipmentReason?: string; notes?: string }) => post(`/ot/surgeries/${id}/act`, { ...b, ...(at && b.action !== 'note' ? { at: new Date(at).toISOString() } : {}) }), onSuccess: () => { setAt(null); refreshOt(qc) } })
  // Two things can stand in the way, and both can: each is asked about once, and the reasons stay on record.
  const go = (action: string, said: string, reasons: { checklistReason?: string; equipmentReason?: string } = {}) => act.mutate({ action, ...reasons }, { onSuccess: () => toast(said), onError: (e) => {
    refreshOt(qc)
    const way = e instanceof ApiError ? BLOCKED[e.code ?? ''] : undefined
    if (way && !reasons[way.key]) { act.reset(); void ask({ title: way.title, body: e.message, yes: way.yes, danger: true, input: { label: way.label, placeholder: way.placeholder } }).then((why) => { if (why) go(action, said, { ...reasons, [way.key]: why }) }) }
  } })
  const back = <Link to="/theatre" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Theatre list</Link>
  if (!q.data) return <div><div className="mb-3 text-sm text-muted">{back}</div><Load q={q} what="This operation" /></div>
  const s = q.data, w = can('ot:write'), checks = w || can('vitals:write'), planned = s.status === 'SCHEDULED', running = s.status === 'IN_PROGRESS', over = s.status === 'COMPLETED', closed = s.status === 'CANCELLED' || s.status === 'POSTPONED'
  const did = (p: Phase) => s.checks.find((c) => c.phase === p), began = running || over
  const end = (action: 'cancel' | 'postpone') => void ask({ title: action === 'cancel' ? 'Cancel this operation?' : 'Postpone this operation?', body: action === 'cancel' ? 'It comes off the list. The booking and your reason stay on record.' : 'The time becomes free. Give it a new time later with “Change the booking”.', yes: action === 'cancel' ? 'Cancel the operation' : 'Postpone it', danger: action === 'cancel', input: { label: 'Why?', placeholder: 'Fever this morning' }, run: (notes) => post(`/ot/surgeries/${id}/act`, { action, notes }) }).then((x) => { if (x !== null) { refreshOt(qc); toast(action === 'cancel' ? 'Cancelled' : 'Postponed') } })
  const stopStep = (p: Phase, isNow: boolean, passed: boolean) => {
    const c = did(p), t = CHECKLIST[p], care = c ? t.items.filter((i) => i.options?.some((o) => o.care && o.value === c.answers[i.key])) : []
    return (
      <Step key={p} title={`${t.title}: ${t.when.toLowerCase()}`} state={c ? 'done' : passed ? 'skipped' : isNow ? 'now' : 'later'} detail={c ? <>{fmtTime(c.at)}, {c.by}{c.corrected ? `. Corrected: ${c.corrected}` : ''}{care.length > 0 && <span className="block font-medium text-amber-800">{care.map((i) => `${i.ask}: ${i.options!.find((o) => o.value === c.answers[i.key])!.label.toLowerCase()}`).join('. ')}</span>}{c.note && <span className="block text-ink">{c.note}</span>}</> : passed ? 'Not done. The reason is in the notes.' : undefined}>
        {!c && isNow && checks && <Button size="sm" className="min-h-10" onClick={() => setOpen({ phase: p })}>Go through it</Button>}
        {c && checks && !s.leftAt && <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setOpen({ phase: p, fix: c })}>Correct an answer</button>}
      </Step>
    )
  }
  const clock = <>{at === null ? <button type="button" className="min-h-10 text-xs font-semibold text-brand-700" onClick={() => setAt(localInput())}>It was earlier</button> : <input type="datetime-local" aria-label="When it happened" className={clsx(inputCls, '!w-56')} value={at} max={localInput()} onChange={(e) => setAt(e.target.value)} />}</>
  const now = planned ? (!s.arrivedAt ? 'arrive' : !did('SIGN_IN') ? 'SIGN_IN' : !did('TIME_OUT') ? 'TIME_OUT' : 'start') : running ? 'complete' : over && !s.leftAt ? (did('SIGN_OUT') ? 'leave' : 'SIGN_OUT') : null
  return (
    <div className="pb-6">
      <PageHeader back={back} title={s.procedure} sub={`${s.patient.fullName}, ${s.patient.patientNo} · ${s.theatre.name}`}>
        {(running || over) && can('ot:write', 'billing:write') && <Button variant="ghost" onClick={() => setOpen('charges')}>Charges and consumables</Button>}
        {w && !began && <RowMenu label="Actions for this booking" items={[s.status !== 'CANCELLED' && { label: 'Change the booking', hint: 'Time, theatre, surgeon', onSelect: () => setOpen('change') }, planned && { label: 'Postpone', onSelect: () => end('postpone') }, s.status !== 'CANCELLED' && { label: 'Cancel the operation', danger: true, onSelect: () => end('cancel') }]} />}
      </PageHeader>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-surface px-4 py-3 md:grid-cols-4"><Fact label="Now">{where({ ...s })}</Fact><Fact label="Booked">{fmtDate(s.scheduledStart)}, {fmtTime(s.scheduledStart)} to {fmtTime(s.scheduledEnd)}</Fact><Fact label="Surgeon">{dr(s.surgeon)}</Fact><Fact label="Anaesthetist">{s.anaesthetist ? dr(s.anaesthetist) : 'Not chosen'}{s.anaesthesia ? `, ${s.anaesthesia.toLowerCase()}` : ''}</Fact></dl>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"><AllergyLine status={s.patient.allergyStatus} allergies={s.patient.allergies} />{s.admissionId && can('ipd:read') && <Link className="font-semibold text-brand-700 hover:underline" to={`/ipd/${s.admissionId}`}>Inpatient page</Link>}</div>
        <Problem error={act.error} />
        <div className="grid gap-5 lg:grid-cols-2">
          <section aria-label="Steps" className="self-start rounded-2xl ring-1 ring-line">
            {closed ? <p className="p-5 text-sm">{s.status === 'CANCELLED' ? 'This operation was cancelled.' : 'This operation was postponed. Give it a new time with “Change the booking”.'}</p> : (
              <ol className="divide-y divide-line">
                <Step title="Patient in the theatre" state={s.arrivedAt ? 'done' : began ? 'skipped' : now === 'arrive' ? 'now' : 'later'} detail={s.arrivedAt ? when(s.arrivedAt) : undefined}>{now === 'arrive' && w && <><Button size="sm" className="min-h-10" disabled={act.isPending} onClick={() => go('arrive', 'Patient is in the theatre')}>The patient is here</Button>{clock}</>}</Step>
                {stopStep('SIGN_IN', planned, began)}{stopStep('TIME_OUT', planned && !!did('SIGN_IN'), began)}
                <Step title="Operation starts" state={s.startedAt ? 'done' : now === 'start' ? 'now' : 'later'} detail={s.startedAt ? when(s.startedAt) : undefined}>{planned && w && <><Button size="sm" className="min-h-10" variant={now === 'start' ? 'primary' : 'ghost'} disabled={act.isPending} onClick={() => go('start', 'The operation has started')}>Start the operation</Button>{now === 'start' && clock}</>}</Step>
                {stopStep('SIGN_OUT', began, !!s.leftAt)}
                <Step title="Operation ends" state={s.endedAt ? 'done' : running ? 'now' : 'later'} detail={s.endedAt ? when(s.endedAt) : undefined}>{running && w && <Button size="sm" className="min-h-10" onClick={() => setOpen('complete')}>The operation is over</Button>}</Step>
                <Step title="Patient leaves the theatre" state={s.leftAt ? 'done' : now === 'leave' ? 'now' : 'later'} detail={s.leftAt ? when(s.leftAt) : undefined}>{over && !s.leftAt && w && <><Button size="sm" className="min-h-10" variant={now === 'leave' ? 'primary' : 'ghost'} disabled={act.isPending} onClick={() => go('leave', 'The patient has left the theatre')}>The patient has left</Button>{now === 'leave' && clock}</>}</Step>
              </ol>)}
            <p className="border-t border-line px-4 py-3 text-xs text-muted">{CHECKLIST_CREDIT}</p>
          </section>
          <div className="space-y-5 text-sm">
            {supplies && <SurgerySupplies surgeryId={s.id} status={s.status} />}
            {s.outcome && <section><h2 className="mb-1.5 font-semibold">What was done</h2><p className="whitespace-pre-wrap rounded-2xl p-4 ring-1 ring-line">{s.outcome}</p></section>}
            <section><h2 className="mb-1.5 font-semibold">Notes</h2><p className={clsx('whitespace-pre-wrap rounded-2xl p-4 ring-1 ring-line', !s.notes && 'text-muted')}>{s.notes ?? 'No notes yet.'}</p>
              {w && !closed && <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) act.mutate({ action: 'note', notes: note.trim() }, { onSuccess: () => { setNote(''); toast('Note added') } }) }}><textarea aria-label="Add a note" className={inputCls} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Position, tourniquet times, blood given, anything the ward has to know" /><Button type="submit" size="sm" variant="ghost" className="min-h-10" disabled={!note.trim() || act.isPending}>Add the note</Button></form>}</section>
          </div>
        </div>
      </div>
      {open && typeof open === 'object' && <StopForm s={s} phase={open.phase} fix={open.fix} onClose={() => setOpen(null)} />}
      {open === 'complete' && <CompleteModal s={s} onClose={() => setOpen(null)} />}
      {open === 'charges' && <CareChargesModal base={`/ot/surgeries/${s.id}`} title={s.procedure} first={['THEATRE', 'CONSUMABLE']} onClose={() => setOpen(null)} />}
      {open === 'change' && <Booking date="" rooms={rooms} change={s} onClose={() => setOpen(null)} />}
    </div>
  )
}
