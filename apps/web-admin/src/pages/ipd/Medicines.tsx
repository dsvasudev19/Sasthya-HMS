import { FREQUENCIES, sayWhen } from '@hms/clinical-safety/doses'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Pill as PillIcon, Plus, Printer, UsersRound, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import MedicineSearch from '../../components/MedicineSearch'
import { AlertAnswers, AllergyLine, SafetyScope } from '../../components/Safety'
import Select from '../../components/Select'
import { Load, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, toast } from '../../components/ui'
import { useAsk } from '../../components/Ask'
import { api, ApiError, openFile } from '../../lib/api'
import { fmtDate, fmtTime } from '../../lib/format'
import { alertsIn, toAcknowledgements, unanswered, type Answers, type SafetyAlert, type SafetyResult } from '../../lib/safety'
import { dr, how, inWords, localInput, minutesFrom, post, refreshStay, when, type Adm } from './care'

export interface DoseRow { id: string; dueAt: string | null; outcome: 'GIVEN' | 'WITHHELD' | 'REFUSED' | 'NOT_DONE'; at: string; dose: string | null; reason: string | null; by: string | null; second: string | null; corrected: { why: string; was: string | null; wasAt: string | null; wasBy: string | null } | null }
export interface OrderRow {
  id: string; medicineId: string | null; name: string; dose: string; route: string; kind: 'REGULAR' | 'PRN' | 'ONCE'; times: string[]; everyDays: number; when: string; startAt: string; stopAt: string | null; prnReason: string | null; prnMaxPerDay: number | null; prnGapMinutes: number | null; instructions: string | null; secondCheck: boolean
  orderedBy: string | null; writtenBy: string | null; createdAt: string; replacesId: string | null; stopped: { at: string; by: string | null; reason: string } | null; active: boolean; overrides: { title: string; level: string; reason: string | null }[]
  slots: { dueAt: string; dose: DoseRow | null; state: 'DONE' | 'NEXT' | 'DUE' | 'LATE' }[]; doses: DoseRow[]; lastGiven: { at: string; by: string | null } | null; givenInDay: number; nextAllowedAt: string | null
}
interface Chart { day: string; orders: OrderRow[]; issued: { medicineId: string; qty: number; lastAt: string }[]; doseLateMinutes: number; open: boolean; may: { order: boolean; give: boolean } }

export const ROUTES = ['By mouth', 'IV', 'IM', 'Under the skin', 'Under the tongue', 'Inhaled', 'Nebulised', 'On the skin', 'Eye', 'Ear', 'Nose', 'Rectal', 'Vaginal', 'By feeding tube', 'Other']
const CODES = [['TOLERATED_BEFORE', 'Tolerated it before'], ['RECORD_IS_WRONG', 'The allergy record is wrong'], ['NO_ALTERNATIVE', 'No safer choice'], ['BENEFIT_OUTWEIGHS', 'Benefit outweighs the risk'], ['DOSE_INTENDED', 'Both are intended'], ['OTHER', 'Other']] as const

/** The alerts on one medicine, each with a kind of reason and the doctor's own words. The same check a prescription passes. */
export function useSafety(check: (() => Promise<SafetyResult>) | null, key: string) {
  const [answers, setAnswers] = useState<Answers>({}), [codes, setCodes] = useState<Record<string, string>>({}), [fresh, setFresh] = useState<SafetyResult | null>(null)
  const q = useQuery({ queryKey: ['safety-check', 'ward', key], queryFn: () => check!(), enabled: !!check, staleTime: 15_000, retry: false })
  const result = fresh ?? q.data ?? null, alerts: SafetyAlert[] = result?.alerts ?? []
  useEffect(() => { setFresh(null) }, [key])
  const left = unanswered(alerts, answers), stops = alerts.filter((a) => a.level === 'STOP')
  const noCode = stops.some((a) => !codes[a.key])
  return {
    result, alerts, loading: q.isFetching && !result, error: q.error, retry: () => void q.refetch(), ready: !!result && !left.length && !noCode, stops: stops.length,
    body: toAcknowledgements(alerts, answers).map((x) => (codes[x.key] ? { ...x, code: codes[x.key] } : x)),
    /** What the server found that the check on screen had not. */ take: (e: unknown) => { const r = alertsIn(e) ?? (e instanceof ApiError && e.code === 'DOCTOR_NEEDED' ? (e.body as unknown as SafetyResult) : null); if (r) setFresh(r) },
    panel: alerts.length > 0 && (
      <div className="space-y-2">
        <AlertAnswers alerts={alerts} answers={answers} onAnswer={(k, v) => setAnswers((x) => { const n = { ...x }; if (v === undefined) delete n[k]; else n[k] = v; return n })} />
        {stops.map((a) => <div key={a.key} role="group" aria-label={`Kind of reason for ${a.title}`} className="flex flex-wrap gap-1.5">{CODES.map(([c, l]) => <button key={c} type="button" aria-pressed={codes[a.key] === c} onClick={() => setCodes({ ...codes, [a.key]: c })} className={clsx('min-h-9 rounded-lg px-3 text-xs font-medium ring-1', codes[a.key] === c ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{l}</button>)}</div>)}
        {stops.length > 0 && <p className="text-xs text-muted">For a red alert choose the kind of reason and write it in your own words. Both stay with the order.</p>}
      </div>
    ),
  }
}

/** A medicine from the pharmacy's list, or any other by name. */
export function MedicineField({ value, onChange, autoFocus }: { value: { medicineId?: string; name: string } | null; onChange: (v: { medicineId?: string; name: string } | null) => void; autoFocus?: boolean }) {
  if (value) return <div className="flex min-h-11 items-center gap-3 rounded-xl bg-brand-50 px-4 py-2.5 text-sm ring-1 ring-brand-200"><PillIcon size={16} className="text-brand-700" /><span className="min-w-0 flex-1 font-semibold">{value.name}{!value.medicineId && <span className="block text-xs font-normal text-muted">Not in the pharmacy's list</span>}</span><button type="button" aria-label="Choose another medicine" className="rounded-lg p-1.5 text-muted hover:text-ink" onClick={() => onChange(null)}><X size={16} /></button></div>
  return <MedicineSearch autoFocus={autoFocus} placeholder="Name of the medicine" onPick={(m) => onChange({ medicineId: m.id, name: [m.name, m.strength].filter(Boolean).join(' ') })} onFreeText={(name) => onChange({ name })} />
}

function OrderModal({ a, change, onClose }: { a: Adm; change?: OrderRow; onClose: () => void }) {
  const qc = useQueryClient()
  const [med, setMed] = useState<{ medicineId?: string; name: string } | null>(change ? { medicineId: change.medicineId ?? undefined, name: change.name } : null)
  const [f, setF] = useState({ dose: change?.dose ?? '', route: change?.route ?? 'By mouth', kind: change?.kind ?? ('REGULAR' as OrderRow['kind']), times: change?.times ?? [], everyDays: String(change?.everyDays ?? 1), days: '', prnReason: change?.prnReason ?? '', prnMax: String(change?.prnMaxPerDay ?? ''), prnGap: change?.prnGapMinutes ? String(change.prnGapMinutes / 60) : '', instructions: change?.instructions ?? '', second: change?.secondCheck ?? false, start: '' })
  const [time, setTime] = useState(''), [reason, setReason] = useState(''), [key] = useState(() => crypto.randomUUID())
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const safety = useSafety(med ? () => post<SafetyResult>(`/ipd/admissions/${a.id}/medicines/check`, { ...med, replacesId: change?.id }) : null, `${a.id}:${med?.medicineId ?? ''}:${med?.name ?? ''}:${change?.id ?? ''}`)
  const body = () => ({
    ...med, dose: f.dose.trim(), route: f.route, kind: f.kind, times: f.kind === 'REGULAR' ? f.times : [], everyDays: f.kind === 'REGULAR' ? Number(f.everyDays) || 1 : 1, ...(f.days && f.kind !== 'ONCE' ? { days: Number(f.days) } : {}), ...(f.start ? { startAt: new Date(f.start).toISOString() } : {}),
    ...(f.kind === 'PRN' ? { prnReason: f.prnReason.trim(), prnMaxPerDay: Number(f.prnMax), ...(Number(f.prnGap) ? { prnGapMinutes: Math.round(Number(f.prnGap) * 60) } : {}) } : {}), ...(f.instructions.trim() ? { instructions: f.instructions.trim() } : {}), secondCheck: f.second, overrides: safety.body,
  })
  const save = useMutation({ mutationFn: () => (change ? post(`/ipd/medicines/${change.id}/change`, { ...body(), reason }) : post(`/ipd/admissions/${a.id}/medicines`, body(), key)), onSuccess: () => { refreshStay(qc); toast(change ? 'Order changed' : `${med!.name} ordered`); onClose() }, onError: safety.take })
  const missing = !med ? 'Choose a medicine' : !f.dose.trim() ? 'Enter the dose' : f.kind === 'REGULAR' && !f.times.length ? 'Choose the times' : f.kind === 'PRN' && f.prnReason.trim().length < 3 ? 'Say what it is for' : f.kind === 'PRN' && !Number(f.prnMax) ? 'Set the most in 24 hours' : change && reason.trim().length < 3 ? 'Say why it changes' : !safety.ready ? (safety.loading ? 'Checking allergies…' : 'Answer the safety alerts') : null
  const chip = (on: boolean) => clsx('min-h-10 rounded-lg px-3 text-sm font-medium ring-1', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')
  const addTime = () => { if (/^\d\d:\d\d$/.test(time) && !f.times.includes(time)) set({ times: [...f.times, time].sort() }); setTime('') }
  const freq = FREQUENCIES.find((x) => x.times.join() === [...f.times].sort().join())
  return (
    <Modal title={change ? `Change ${change.name}` : `Order a medicine for ${a.patient.fullName}`} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!missing && !save.isPending) save.mutate() }}>
        <AllergyLine status={a.patient.allergyStatus} allergies={a.patient.allergies} />
        <Field label="Medicine" group><MedicineField value={med} onChange={setMed} autoFocus /></Field>
        {med && safety.loading && <p role="status" className="text-xs text-muted">Checking allergies and what is already running…</p>}
        {safety.error && <Problem error={safety.error} retry={safety.retry} />}
        {safety.panel}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Dose" hint="As it is given: 500 mg, 2 tablets, 500 ml at 75 ml an hour"><input className={inputCls} maxLength={60} value={f.dose} onChange={(e) => set({ dose: e.target.value })} /></Field>
          <Field label="How" group><Select value={f.route} onChange={(route) => set({ route })} ariaLabel="How it is given" options={ROUTES.map((r) => ({ value: r, label: r }))} /></Field>
        </div>
        <Field label="When" group><div className="flex flex-wrap gap-2">{([['REGULAR', 'Regular'], ['PRN', 'When needed'], ['ONCE', 'One dose only']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={f.kind === k} className={chip(f.kind === k)} onClick={() => set({ kind: k })}>{l}</button>)}</div></Field>
        {f.kind === 'REGULAR' && (
          <div className="space-y-3 rounded-xl bg-surface p-3.5">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="How often">{FREQUENCIES.map((x) => <button key={x.code} type="button" aria-pressed={freq?.code === x.code} title={x.code} className={clsx(chip(freq?.code === x.code), '!min-h-9 !text-xs')} onClick={() => set({ times: x.times })}>{x.label}</button>)}</div>
            <div className="flex flex-wrap items-center gap-2">
              {f.times.map((t) => <span key={t} className="inline-flex items-center gap-1 rounded-lg bg-white py-1.5 pl-3 pr-1.5 font-semibold tabular-nums ring-1 ring-line">{t}<button type="button" aria-label={`Remove ${t}`} className="rounded p-1 text-muted hover:text-ink" onClick={() => set({ times: f.times.filter((x) => x !== t) })}><X size={13} /></button></span>)}
              <input type="time" aria-label="Add a time" className={clsx(inputCls, '!w-32')} value={time} onChange={(e) => setTime(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTime() } }} /><Button type="button" size="sm" variant="ghost" disabled={!time} onClick={addTime}>Add this time</Button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:max-w-sm"><Field label="Every … days"><input className={inputCls} inputMode="numeric" value={f.everyDays} onChange={(e) => set({ everyDays: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field><Field label="For … days"><input className={inputCls} inputMode="numeric" placeholder="Until stopped" value={f.days} onChange={(e) => set({ days: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field></div>
            {f.times.length > 0 && <p className="font-medium">{sayWhen({ kind: 'REGULAR', times: f.times, everyDays: Number(f.everyDays) || 1 })}</p>}
          </div>
        )}
        {f.kind === 'PRN' && <div className="grid gap-3 rounded-xl bg-surface p-3.5 sm:grid-cols-3"><Field label="For what"><input className={inputCls} maxLength={120} value={f.prnReason} onChange={(e) => set({ prnReason: e.target.value })} placeholder="Pain, fever above 38.5" /></Field><Field label="At most, in 24 hours"><input className={inputCls} inputMode="numeric" value={f.prnMax} onChange={(e) => set({ prnMax: e.target.value.replace(/\D/g, '').slice(0, 2) })} placeholder="4" /></Field><Field label="Hours between doses"><input className={inputCls} inputMode="decimal" value={f.prnGap} onChange={(e) => set({ prnGap: e.target.value.replace(/[^\d.]/g, '').slice(0, 4) })} placeholder="6" /></Field></div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Instructions for the nurse"><input className={inputCls} maxLength={300} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="After food, over 30 minutes" /></Field>
          <Field label="Start" hint={f.start ? undefined : 'Empty: from now'}><input type="datetime-local" className={inputCls} value={f.start} onChange={(e) => set({ start: e.target.value })} /></Field>
        </div>
        <label className="flex min-h-11 items-center gap-2.5"><input type="checkbox" className="size-4 accent-brand-700" checked={f.second} onChange={(e) => set({ second: e.target.checked })} /> A second person must check every dose</label>
        {change && <Field label="Why does it change?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Changed to tablets, drinking well" /></Field>}
        {safety.result && <SafetyScope rules={safety.result.rules} />}
        {!alertsIn(save.error) && <Problem error={save.error} />}
        <div className="flex items-center justify-end gap-3">{missing && med && <span className="text-xs text-muted">{missing}</span>}<Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!!missing || save.isPending}>{save.isPending ? 'Saving…' : change ? 'Change the order' : 'Order'}</Button></div>
      </form>
    </Modal>
  )
}

/** Somebody else types their own password here. It is sent once and kept nowhere. */
export function SecondPerson({ forWhat, onDone }: { forWhat: { orderId: string } | { erVisitId: string }; onDone: (token: string, name: string) => void }) {
  const people = useQuery({ queryKey: ['ipd', 'second-people'], queryFn: () => api<{ id: string; name: string | null }[]>('/ipd/second-people'), staleTime: 60_000 })
  const [who, setWho] = useState(''), [password, setPassword] = useState('')
  const go = useMutation({ mutationFn: () => post<{ second: string }>('/ipd/second-check', { ...forWhat, staffId: who, password }), onSuccess: (r) => { setPassword(''); onDone(r.second, people.data?.find((p) => p.id === who)?.name ?? '') }, onError: () => setPassword('') })
  return (
    <div className="space-y-3 rounded-xl bg-amber-50 p-3.5 text-sm text-amber-900 ring-1 ring-amber-200">
      <p className="flex items-center gap-2 font-semibold"><UsersRound size={16} /> A second person checks this dose</p><p className="text-xs">They read the medicine, the dose and the patient's name with you, then sign with their own password.</p>
      <div className="grid gap-2 sm:grid-cols-2"><Select value={who} onChange={setWho} ariaLabel="Second person" placeholder="Who is checking?" options={(people.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Colleague' }))} /><input type="password" autoComplete="off" aria-label="Their password" placeholder="Their password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (who && password) go.mutate() } }} /></div><Button type="button" className="w-full" disabled={!who || !password || go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Checking…' : 'Sign as the second person'}</Button>
      <Problem error={go.error ?? people.error} />
    </div>
  )
}

export interface ToGive { orderId: string; name: string; dose: string; route: string; instructions: string | null; secondCheck: boolean; dueAt: string | null; kind?: string }
/** One dose at the bedside: given, or not and why. */
export function GiveModal({ who, bed, allergies, t, onClose }: { who: string; bed?: string | null; allergies: { status: Adm['patient']['allergyStatus']; list: string[] }; t: ToGive; onClose: () => void }) {
  const qc = useQueryClient()
  const [outcome, setOutcome] = useState<'GIVEN' | 'WITHHELD' | 'REFUSED'>('GIVEN'), [dose, setDose] = useState(t.dose), [reason, setReason] = useState(''), [at, setAt] = useState<string | null>(null), [second, setSecond] = useState<{ token: string; name: string } | null>(null), [early, setEarly] = useState(false)
  const [key] = useState(() => crypto.randomUUID())
  const save = useMutation({
    mutationFn: () => post(`/ipd/medicines/${t.orderId}/doses`, { outcome, ...(t.dueAt ? { dueAt: t.dueAt } : {}), ...(at ? { at: new Date(at).toISOString() } : {}), ...(outcome === 'GIVEN' && dose.trim() !== t.dose ? { dose: dose.trim() } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(second && outcome === 'GIVEN' ? { second: second.token } : {}) }, key),
    onSuccess: () => { refreshStay(qc); toast(outcome === 'GIVEN' ? `${t.name} given to ${who}` : 'Written down'); onClose() },
    onError: (e) => { if (e instanceof ApiError && e.code === 'TOO_EARLY') setEarly(true); if (e instanceof ApiError && ['DOSE_RECORDED', 'ORDER_STOPPED', 'NEW_ALLERGY'].includes(e.code ?? '')) refreshStay(qc) },
  })
  const need = outcome !== 'GIVEN' || early || (outcome === 'GIVEN' && dose.trim() !== t.dose), ready = (!need || reason.trim().length >= 3) && (outcome !== 'GIVEN' || (!!dose.trim() && (!t.secondCheck || !!second)))
  return (
    <Modal title={`${who}${bed ? `, bed ${bed}` : ''}`} onClose={onClose} dirty={outcome !== 'GIVEN' || !!reason}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <div className="rounded-xl bg-surface p-4"><p className="text-lg font-semibold">{t.name}</p><p className="text-base">{t.dose}, {how(t.route)}{t.dueAt ? `, due ${when(t.dueAt)}` : ''}</p>{t.instructions && <p className="mt-1 font-medium text-amber-800">{t.instructions}</p>}</div>
        <AllergyLine status={allergies.status} allergies={allergies.list} />
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="What happened">{([['GIVEN', 'Given'], ['WITHHELD', 'Held back'], ['REFUSED', 'Refused']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={outcome === k} onClick={() => setOutcome(k)} className={clsx('min-h-12 rounded-xl font-semibold ring-1', outcome === k ? (k === 'GIVEN' ? 'bg-brand-700 text-white ring-brand-700' : 'bg-amber-400 text-amber-950 ring-amber-500 dark:text-black') : 'bg-white ring-line hover:bg-surface')}>{l}</button>)}</div>
        {outcome === 'GIVEN' && <div className="grid gap-3 sm:grid-cols-2"><Field label="Dose given"><input className={inputCls} maxLength={60} value={dose} onChange={(e) => setDose(e.target.value)} /></Field><Field label="Time">{at === null ? <button type="button" className="min-h-11 font-semibold text-brand-700" onClick={() => setAt(localInput())}>Now. Change it</button> : <input type="datetime-local" className={inputCls} value={at} max={localInput()} onChange={(e) => setAt(e.target.value)} />}</Field></div>}
        {need && <Field label={outcome === 'GIVEN' ? (early ? 'Why is it given early?' : 'Why a different dose?') : 'Why was it not given?'} required><input className={inputCls} autoFocus maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={outcome === 'REFUSED' ? 'Says it upsets the stomach' : outcome === 'WITHHELD' ? 'BP 90/60, told Dr Rao' : ''} /></Field>}
        {outcome === 'GIVEN' && t.secondCheck && (second ? <p className="flex items-center gap-2 font-semibold text-brand-700"><Check size={16} /> Checked by {second.name}</p> : <SecondPerson forWhat={{ orderId: t.orderId }} onDone={(token, name) => setSecond({ token, name })} />)}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : outcome === 'GIVEN' ? 'Record as given' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

const OUT = { GIVEN: 'Given', WITHHELD: 'Held back', REFUSED: 'Refused', NOT_DONE: 'Not done' } as const
const SLOT = { DONE: 'bg-brand-50 text-brand-800 ring-brand-200', NEXT: 'bg-white text-muted ring-line', DUE: 'bg-amber-100 text-amber-900 ring-amber-300', LATE: 'bg-red-50 text-red-700 ring-red-300' } as const
function OrderCard({ a, o, c, today, onGive, onChange }: { a: Adm; o: OrderRow; c: Chart; today: boolean; onGive: (dueAt: string | null) => void; onChange: () => void }) {
  const qc = useQueryClient(), ask = useAsk(), [more, setMore] = useState(false)
  const issued = c.issued.find((i) => i.medicineId === o.medicineId)
  const stop = () => void ask({ title: `Stop ${o.name}?`, body: 'It leaves the list of medicines to give at once. What was given stays on the chart.', yes: 'Stop it', danger: true, input: { label: 'Why?', placeholder: 'Course finished, reaction, changed to tablets' }, run: (reason) => post(`/ipd/medicines/${o.id}/stop`, { reason }) }).then((x) => { if (x !== null) { refreshStay(qc); toast(`${o.name} stopped`) } })
  const undo = (d: DoseRow) => void ask({ title: 'Mark this entry as not done?', body: `${OUT[d.outcome]}, ${when(d.at)}, by ${d.by}. For an entry made by mistake. The dose can then be recorded again, and both entries stay.`, yes: 'Mark as not done', danger: true, input: { label: 'What was wrong?', placeholder: 'Pressed for the wrong patient' }, run: (why) => post(`/ipd/doses/${d.id}/correct`, { outcome: 'NOT_DONE', why }) }).then((x) => { if (x !== null) { refreshStay(qc); toast('Marked as not done') } })
  const wait = o.nextAllowedAt && minutesFrom(o.nextAllowedAt) < 0 ? o.nextAllowedAt : null
  return (
    <li className={clsx('px-4 py-3.5', !o.active && 'bg-surface/60')}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60 text-sm">
          <p className="text-base font-semibold">{o.name} <span className="font-normal">{o.dose}, {how(o.route)}</span></p>
          <p className="text-muted">{o.when}{o.stopAt && !o.stopped ? `, until ${fmtDate(o.stopAt)}` : ''}</p>
          {o.instructions && <p className="font-medium text-amber-800">{o.instructions}</p>}
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted"><span>{dr(o.orderedBy)}, {when(o.createdAt)}</span>{o.secondCheck && <Pill className="!py-0.5 bg-amber-100 text-amber-900">Second person checks</Pill>}{issued && <span>Pharmacy gave {issued.qty}, last {fmtDate(issued.lastAt)}</span>}</p>
          {o.overrides.filter((x) => x.level === 'STOP').map((x) => <p key={x.title} className="mt-1 flex items-start gap-1.5 text-xs text-red-700"><AlertTriangle size={13} className="mt-0.5 shrink-0" />{x.title}. Went ahead: {x.reason}</p>)}
          {o.stopped && <p className="mt-1 text-sm font-medium">Stopped {when(o.stopped.at)} by {o.stopped.by}: {o.stopped.reason}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {o.slots.map((s) => {
            const press = c.may.give && s.state !== 'DONE' && !o.stopped && today
            const inner = <><span className="tabular-nums">{fmtTime(s.dueAt)}</span><span className="block text-xs font-medium">{s.dose && s.state === 'DONE' ? `${OUT[s.dose.outcome]}${s.dose.outcome === 'GIVEN' ? ` ${fmtTime(s.dose.at)}` : ''}` : s.state === 'LATE' ? `${inWords(minutesFrom(s.dueAt))} late` : s.state === 'DUE' ? 'Give now' : press ? 'Give early' : 'Later'}</span></>
            const cls = clsx('min-h-12 min-w-24 rounded-xl px-3 py-1.5 text-center text-sm font-semibold ring-1', s.state === 'DONE' && s.dose?.outcome !== 'GIVEN' ? 'bg-amber-50 text-amber-900 ring-amber-300' : SLOT[s.state])
            return press ? <button key={s.dueAt} className={clsx(cls, 'hover:shadow')} onClick={() => onGive(s.dueAt)}>{inner}</button> : <span key={s.dueAt} title={s.dose ? `${s.dose.by}${s.dose.reason ? `: ${s.dose.reason}` : ''}` : undefined} className={cls}>{inner}</span>
          })}
          {o.kind === 'REGULAR' && !o.slots.length && <span className="text-xs text-muted">Nothing due this day</span>}
          {o.kind === 'PRN' && <span className="text-right text-xs text-muted">{o.givenInDay} of {o.prnMaxPerDay} in 24 hours{o.lastGiven && <span className="block">Last {when(o.lastGiven.at)}</span>}</span>}
          {o.kind === 'PRN' && o.active && c.may.give && today && (wait ? <span className="rounded-xl bg-surface px-3 py-2 text-sm font-medium text-muted ring-1 ring-line">Not before {when(wait)}</span> : <Button onClick={() => onGive(null)}>Give</Button>)}
          {(c.may.order && o.active) || o.doses.length > 0 ? <RowMenu label={`Actions for ${o.name}`} items={[c.may.order && o.active && { label: 'Change the order', onSelect: onChange }, c.may.order && o.active && { label: 'Stop it', danger: true, onSelect: stop }, o.doses.length > 0 && { label: more ? 'Hide the doses' : 'Show who gave what', onSelect: () => setMore(!more) }]} /> : null}
        </div>
      </div>
      {more && <ul className="mt-3 divide-y divide-line rounded-xl bg-surface text-sm">{o.doses.map((d) => <li key={d.id} className="flex flex-wrap items-center gap-x-3 px-3 py-2"><span className="w-28 text-muted">{when(d.at)}</span><b>{OUT[d.outcome]}</b><span>{d.dose}</span><span className="text-muted">{d.by}{d.second ? `, checked by ${d.second}` : ''}{d.reason ? `. ${d.reason}` : ''}</span>{d.corrected && <span className="text-xs text-amber-800">Before: {d.corrected.was ? OUT[d.corrected.was as keyof typeof OUT].toLowerCase() : ''} by {d.corrected.wasBy}. {d.corrected.why}</span>}{c.may.give && a.status === 'ADMITTED' && d.outcome !== 'NOT_DONE' && <button className="ml-auto text-xs font-semibold text-red-700 underline underline-offset-2" onClick={() => undo(d)}>Entered by mistake</button>}</li>)}</ul>}
    </li>
  )
}

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
export default function Medicines({ a }: { a: Adm }) {
  const [day, setDay] = useState<string | null>(null), [ordering, setOrdering] = useState<true | OrderRow | null>(null), [giving, setGiving] = useState<ToGive | null>(null), [old, setOld] = useState(false)
  const q = useQuery({ queryKey: ['ipd', 'medicines', a.id, day], queryFn: () => api<Chart>(`/ipd/admissions/${a.id}/medicines${day ? `?day=${day}` : ''}`), refetchInterval: 60_000, placeholderData: (d) => d })
  const pdf = useMutation({ mutationFn: () => openFile(`/ipd/admissions/${a.id}/medicine-chart.pdf`) })
  if (!q.data) return <Load q={q} what="The medicine chart" />
  const c = q.data, real = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10), today = c.day === real
  const seen = (o: OrderRow) => o.active || (!today && (o.slots.length > 0 || o.doses.length > 0)), live = c.orders.filter(seen), past = c.orders.filter((o) => !seen(o))
  const group = (title: string, list: OrderRow[]) => list.length > 0 && <section><h3 className="mb-1.5 text-xs font-semibold text-muted">{title}</h3><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{list.map((o) => <OrderCard key={o.id} a={a} o={o} c={c} today={today} onChange={() => setOrdering(o)} onGive={(dueAt) => setGiving({ orderId: o.id, name: o.name, dose: o.dose, route: o.route, instructions: o.instructions, secondCheck: o.secondCheck, dueAt })} />)}</ul></section>
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex items-center gap-1"><button aria-label="The day before" className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink" onClick={() => setDay(shift(c.day, -1))}><ChevronLeft size={18} /></button><span className="min-w-28 text-center text-sm font-semibold">{today ? 'Today' : fmtDate(c.day)}</span><button aria-label="The day after" disabled={c.day >= shift(real, 1)} className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-30" onClick={() => setDay(shift(c.day, 1))}><ChevronRight size={18} /></button>{!today && <Button size="sm" variant="quiet" onClick={() => setDay(null)}>Back to today</Button>}</div>
        <Button variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><Printer size={15} /> Print the chart</Button>
        {c.may.order && <Button onClick={() => setOrdering(true)}><Plus size={16} /> Order a medicine</Button>}
      </div>
      <Problem error={pdf.error} />
      {!live.length && <div className="rounded-2xl bg-surface px-6 py-10 text-center text-sm"><p className="font-semibold">No medicines {today ? 'running' : 'on this day'}</p><p className="mt-1 text-muted">{c.may.order ? 'What you order here is checked against allergies and appears on the ward’s list when it is due.' : 'The doctor orders them here. They then appear on the ward’s list when they are due.'}</p></div>}
      {group('Regular', live.filter((o) => o.kind === 'REGULAR'))}{group('One dose only', live.filter((o) => o.kind === 'ONCE'))}{group('When needed', live.filter((o) => o.kind === 'PRN'))}
      {past.length > 0 && <div><button className="text-sm font-semibold text-brand-700" aria-expanded={old} onClick={() => setOld(!old)}>{old ? 'Hide' : 'Show'} {past.length} stopped or finished</button>{old && <div className="mt-2">{group('Stopped or finished', past)}</div>}</div>}
      {a.may.medicines && !c.may.order && today && <p className="text-xs text-muted">A dose counts as late {c.doseLateMinutes} minutes after its time. Giving a dose adds nothing to the bill; the pharmacy bills what it hands over.</p>}
      {ordering && <OrderModal a={a} change={ordering === true ? undefined : ordering} onClose={() => setOrdering(null)} />}
      {giving && <GiveModal who={a.patient.fullName} bed={a.bed?.code} allergies={{ status: a.patient.allergyStatus, list: a.patient.allergies }} t={giving} onClose={() => setGiving(null)} />}
    </div>
  )
}
