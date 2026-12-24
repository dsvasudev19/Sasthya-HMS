import { FIELD } from '@hms/clinical-safety/icu'
import { news2, NO_SCORE, PARAMETERS, RESPONSE, whyNoScore, type Level, type Parameter, type Points } from '@hms/clinical-safety/news2'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Settings2 } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { useAsk } from '../../components/Ask'
import { api } from '../../lib/api'
import { ACVPU, acvpuLabel, dueText, DUE_TONE, every, inside, inWords, LEVEL, localInput, minutesFrom, post, READING, refreshStay, ScoreBox, vitalsLine, when, type Adm, type AlertInfo, type PlanInfo, type Score, type Vitals, type Watch } from './care'
import Trend from './Trend'

interface Set { id: string; at: string; vitals: Vitals; score: Score | null; by: string | null; corrected: { reason: string; was: Vitals; wasBy: string | null } | null }
interface Obs {
  sets: Set[]; watch: Watch; plans: PlanInfo[]; alerts: (AlertInfo & { status: string; acknowledged: { at: string; by: string | null; action: string } | null })[]
  settings: { everyMinutes: { urgent: number } }; credit: string; may: { plan: boolean; record: boolean }
}
export const useObservations = (id: string, days = 3, enabled = true) => useQuery({ queryKey: ['ipd', 'observations', id, days], queryFn: () => api<Obs>(`/ipd/admissions/${id}/observations?days=${days}`), refetchInterval: 60_000, placeholderData: (d) => d, enabled })

type Key = 'respRate' | 'spo2' | 'oxygenLitres' | 'systolic' | 'diastolic' | 'pulse' | 'temperatureC' | 'painScore' | 'glucose'
/** The limits only catch slips of the finger. `odd` asks "is that right?" and lets it through. */
const BOX: Record<Key, { label: string; unit: string; min: number; max: number; whole?: boolean; odd: [number, number] }> = {
  respRate: { label: 'Breathing rate', unit: 'a minute', min: 4, max: 80, whole: true, odd: [8, 40] }, spo2: { label: 'SpO₂', unit: '%', min: 50, max: 100, whole: true, odd: [80, 100] }, oxygenLitres: { label: 'How much oxygen', unit: 'litres a minute', min: 0.1, max: 80, odd: [0.1, 60] },
  systolic: { label: 'Upper BP', unit: 'mmHg', min: 40, max: 300, whole: true, odd: [70, 220] }, diastolic: { label: 'Lower BP', unit: 'mmHg', min: 20, max: 200, whole: true, odd: [30, 130] }, pulse: { label: 'Pulse', unit: 'a minute', min: 20, max: 250, whole: true, odd: [40, 180] },
  temperatureC: { label: 'Temperature', unit: '°C', min: 30, max: 45, odd: [34, 41] }, painScore: { label: 'Pain', unit: '0 to 10', min: 0, max: 10, whole: true, odd: [0, 10] }, glucose: { label: 'Blood sugar', unit: 'mg/dl', min: 10, max: 1000, whole: true, odd: [60, 400] },
}
const fahrenheit = (n: number) => (n >= 86 && n <= 113 ? Math.round(((n - 32) * 50) / 9) / 10 : null)
type Typed = Partial<Record<Key, string>>
function read(t: Typed) {
  const values: Partial<Record<Key, number>> = {}, errors: Partial<Record<Key, string>> = {}, odd: string[] = []
  let celsius: number | null = null
  for (const k of Object.keys(BOX) as Key[]) {
    const s = t[k]?.trim().replace(',', '.')
    if (!s) continue
    const n = Number(s), b = BOX[k]
    if (!/^\d+(\.\d+)?$/.test(s)) { errors[k] = 'Enter a number'; continue }
    if (k === 'temperatureC' && n > b.max) { celsius = fahrenheit(n); errors[k] = celsius !== null ? `${n} °F is ${celsius} °C` : `Between ${b.min} and ${b.max}`; continue }
    if (n < b.min || n > b.max) { errors[k] = `Between ${b.min} and ${b.max}`; continue }
    if (b.whole && !Number.isInteger(n)) { errors[k] = 'Whole number'; continue }
    if (n < b.odd[0] || n > b.odd[1]) odd.push(`${b.label} ${n}`)
    values[k] = n
  }
  if (values.systolic !== undefined && values.diastolic !== undefined && values.systolic <= values.diastolic) errors.systolic = 'Must be above the lower one'
  return { values, errors, odd, celsius }
}

/** Entry in the order a nurse works: breathing first, consciousness last. The score beside it is a preview; the server works it out again. */
export function ReadingsModal({ a, plan, fix, onClose }: { a: Adm; plan: PlanInfo | null; /** An earlier set that was entered wrongly. */ fix?: Set; onClose: () => void }) {
  const qc = useQueryClient()
  const first = fix?.vitals
  const [t, setT] = useState<Typed>(() => (first ? Object.fromEntries((Object.keys(BOX) as Key[]).filter((k) => first[k] !== undefined).map((k) => [k, String(first[k])])) : {}))
  const [oxygen, setOxygen] = useState<boolean | undefined>(first?.oxygen)
  const [acvpu, setAcvpu] = useState<Vitals['acvpu']>(first?.acvpu)
  const [pregnant, setPregnant] = useState<boolean | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [sure, setSure] = useState(false)
  const [key] = useState(() => crypto.randomUUID())
  const r = read(t), known = pregnant ?? plan?.pregnant ?? null, born = a.patient.dateOfBirth ? new Date(a.patient.dateOfBirth) : null
  const why = whyNoScore({ dateOfBirth: born, gender: a.patient.gender, pregnant: known }), asks = !fix && whyNoScore({ dateOfBirth: born, gender: a.patient.gender, pregnant: plan?.pregnant ?? null }) === 'ASK_PREGNANCY'
  const vitals: Vitals = { ...r.values, ...(oxygen !== undefined ? { oxygen } : {}), ...(acvpu ? { acvpu } : {}) }
  if (!oxygen) delete vitals.oxygenLitres
  const s = news2(vitals, plan?.spo2Scale === 2 ? 2 : 1), none = why === 'UNDER_16' || why === 'PREGNANT'
  const preview: Score = { ...s, total: why ? null : s.total, why, outside: [], ...(none ? { level: 0 as Level } : {}) }
  const count = Object.keys(vitals).length, bad = Object.keys(r.errors).length > 0
  const save = useMutation({
    mutationFn: () => (fix ? post(`/ipd/admissions/${a.id}/notes/${fix.id}/correct`, { vitals, reason }) : post(`/ipd/admissions/${a.id}/notes`, { kind: 'VITALS', vitals, ...(asks && pregnant !== null ? { pregnant } : {}), ...(at ? { recordedAt: new Date(at).toISOString() } : {}) }, key)),
    onSuccess: () => { refreshStay(qc); toast(fix ? 'Readings corrected' : 'Observations saved'); onClose() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); if (!count || bad || save.isPending || (fix && reason.trim().length < 3)) return; if (r.odd.length && !sure) { setSure(true); return } save.mutate() }
  const box = (k: Key, auto = false) => (
    <Field label={BOX[k].label} error={r.errors[k]} hint={BOX[k].unit}>
      <input className={clsx(inputCls, '!py-3 text-center text-base font-semibold tabular-nums', r.errors[k] && 'border-red-600')} inputMode="decimal" autoFocus={auto} aria-invalid={!!r.errors[k]} value={t[k] ?? ''} onChange={(e) => { setSure(false); setT({ ...t, [k]: e.target.value.replace(/[^\d.,]/g, '') }) }} />
    </Field>
  )
  const choice = (on: boolean) => clsx('min-h-11 rounded-xl px-3.5 py-2 text-sm font-medium ring-1 transition', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-surface')
  return (
    <Modal title={`${fix ? 'Correct the readings of' : 'Observations for'} ${a.patient.fullName}`} onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {box('respRate', true)}{box('spo2')}
          <Field label="Breathing" group className="col-span-2"><div className="flex flex-wrap gap-2">{([[false, 'Room air'], [true, 'Extra oxygen']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={oxygen === v} className={choice(oxygen === v)} onClick={() => setOxygen(v)}>{l}</button>)}{oxygen && <input aria-label="Litres of oxygen a minute" aria-invalid={!!r.errors.oxygenLitres} title={r.errors.oxygenLitres} className={clsx(inputCls, '!w-24 text-center font-semibold', r.errors.oxygenLitres && 'border-red-600')} inputMode="decimal" placeholder="litres" value={t.oxygenLitres ?? ''} onChange={(e) => setT({ ...t, oxygenLitres: e.target.value.replace(/[^\d.,]/g, '') })} />}</div>{r.errors.oxygenLitres && <p role="alert" className="mt-1 text-xs font-normal text-red-600">{r.errors.oxygenLitres} litres a minute</p>}</Field>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{box('systolic')}{box('diastolic')}{box('pulse')}{box('temperatureC')}</div>
        {r.celsius !== null && <button type="button" className="text-sm font-semibold text-brand-700 underline underline-offset-2" onClick={() => setT({ ...t, temperatureC: String(r.celsius) })}>Use {r.celsius} °C</button>}
        <Field label="Consciousness" group><div className="flex flex-wrap gap-2">{ACVPU.map((c) => <button key={c.value} type="button" aria-pressed={acvpu === c.value} className={choice(acvpu === c.value)} onClick={() => setAcvpu(c.value)}>{c.label}</button>)}</div></Field>
        {asks && <Field label="Is the patient pregnant?" group hint="The early-warning score is not used in pregnancy. Asked once for this stay."><div className="flex gap-2">{([[false, 'No'], [true, 'Yes']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={pregnant === v} className={choice(pregnant === v)} onClick={() => setPregnant(v)}>{l}</button>)}</div></Field>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{box('painScore')}{box('glucose')}
          {!fix && <Field label="Taken" className="col-span-2" hint={at ? 'Up to 24 hours back' : undefined}>{at === null ? <button type="button" className="min-h-11 text-sm font-semibold text-brand-700" onClick={() => setAt(localInput())}>Just now. Change the time</button> : <input type="datetime-local" className={inputCls} value={at} max={localInput()} onChange={(e) => setAt(e.target.value)} />}</Field>}
        </div>
        <div aria-live="polite" className="flex items-center gap-4 rounded-xl bg-surface p-4">
          <ScoreBox score={count ? preview : null} size="lg" />
          <div className="min-w-0 text-sm">
            {none ? <p className="font-medium">{NO_SCORE[why]}</p> : s.missing.length === 7 ? <p className="text-muted">The early-warning score appears as you enter the readings.</p> : <>
              <p className="font-semibold">{s.missing.length || why ? (s.atLeast ? `At least ${s.atLeast}: not complete` : 'Not complete yet') : `${s.level === 0 ? 'Score 0, routine' : `Score ${s.total}: ${LEVEL[s.level].toLowerCase()}`}`}</p>
              {s.missing.length > 0 && <p className="text-muted">Still to measure: {s.missing.map((m) => inside(PARAMETERS.find((p) => p.key === m)!.label)).join(', ')}.</p>}
              {why && <p className="text-muted">{NO_SCORE[why]}</p>}
              {(s.level >= 2 || (!s.missing.length && !why)) && <p className="text-muted">{RESPONSE[s.level].who}</p>}
            </>}
          </div>
        </div>
        {fix && <Field label="What was wrong?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Typed 80 instead of 118" /></Field>}
        {sure && <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">{r.odd.join(', ')}. Is that right? Check it once more, then save again.</p>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!count || bad || save.isPending || (!!fix && reason.trim().length < 3)}>{save.isPending ? 'Saving…' : sure ? 'Yes, save it' : fix ? 'Save the correction' : 'Save observations'}</Button></div>
      </form>
    </Modal>
  )
}

/** "MAP 58 mmHg, below 65". */
export const crossedText = (c: { field: string; side: 'LOW' | 'HIGH'; value: number; limit: number }) => { const f = FIELD.get(c.field); return `${f?.label ?? c.field} ${c.value}${f?.unit ? ` ${f.unit}` : ''}, ${c.side === 'LOW' ? 'below' : 'above'} ${c.limit}` }

/** Someone has to come. It stays here until a person writes what they did. */
export function AlertBar({ a, alert, points }: { a: { may: Pick<Adm['may'], 'nursingNotes' | 'doctorNotes'> }; alert: AlertInfo; points?: Score['points'] }) {
  const qc = useQueryClient(), [open, setOpen] = useState(false), [text, setText] = useState('')
  const go = useMutation({ mutationFn: () => post(`/ipd/alerts/${alert.id}/acknowledge`, { action: text }), onSuccess: () => { refreshStay(qc); toast('Written down with your name and the time') }, onError: () => refreshStay(qc) })
  const red = PARAMETERS.filter((p) => points?.[p.key] === 3).map((p) => inside(p.label)), hot = alert.level === 4 || alert.overdue
  const may = a.may.nursingNotes || a.may.doctorNotes
  return (
    <section aria-label={alert.kind === 'LIMIT' ? 'Limit alert' : 'Early-warning alert'} className={clsx('rounded-2xl p-4 text-sm ring-1', hot ? 'bg-red-50 text-red-900 ring-red-300' : 'bg-amber-50 text-amber-900 ring-amber-300')}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-72">
          {alert.kind === 'LIMIT' ? <>
            <p className="text-base font-semibold">{(alert.crossed ?? []).map(crossedText).join('. ')}</p>
            <p className="mt-0.5">Outside the limit set for this patient. See the patient, then say what you did.</p>
          </> : <>
            <p className="text-base font-semibold">Early-warning score {alert.complete ? '' : 'at least '}{alert.score}: this patient needs to be seen{alert.level === 4 ? ' now' : ''}</p>
            <p className="mt-0.5">{RESPONSE[alert.level].who}{red.length ? ` Scoring 3: ${red.join(', ')}.` : ''}</p>
          </>}
          <p className="mt-1 text-xs">Raised {inWords(minutesFrom(alert.since))} ago.{alert.reminders ? ` Nobody has answered. Everyone on the ward has been told ${alert.reminders === 1 ? 'again' : `${alert.reminders} more times`}.` : ''}</p>
        </div>
        {may && !open && <Button variant={hot ? 'danger' : 'primary'} onClick={() => setOpen(true)}>Say what you did</Button>}
      </div>
      {open && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) go.mutate() }}>
          <Field label="What did you do, and who has been told?"><textarea autoFocus rows={2} className={inputCls} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Seen at the bedside with Dr Rao. Fluids started, blood gas sent, observations every 30 minutes" /></Field>
          <Problem error={go.error} />
          <div className="flex gap-2"><Button type="submit" disabled={text.trim().length < 3 || go.isPending}>{go.isPending ? 'Saving…' : 'Save'}</Button><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Not yet</Button></div>
        </form>
      )}
    </section>
  )
}

/** How this patient is watched: the oxygen scale, pregnancy, and an interval that a doctor chose. */
function PlanModal({ a, w, may, onClose }: { a: Adm; w: Watch; may: boolean; onClose: () => void }) {
  const qc = useQueryClient(), p = w.plan
  const [scale, setScale] = useState<1 | 2>(p?.spo2Scale ?? 1), [preg, setPreg] = useState<boolean | null>(p?.pregnant ?? null), [gap, setGap] = useState(p?.intervalMinutes ? String(p.intervalMinutes) : ''), [reason, setReason] = useState('')
  const gapChanged = (gap ? Number(gap) : null) !== (p?.intervalMinutes ?? null), scaleChanged = scale !== (p?.spo2Scale ?? 1), clinical = gapChanged || scaleChanged, pregChanged = preg !== (p?.pregnant ?? null)
  const save = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/plan`, { ...(scaleChanged ? { spo2Scale: scale } : {}), ...(pregChanged ? { pregnant: preg } : {}), ...(gapChanged ? { intervalMinutes: gap ? Number(gap) : null } : {}), ...(clinical ? { reason } : {}) }), onSuccess: () => { refreshStay(qc); toast('Saved. It counts from the next set of readings'); onClose() } })
  const female = a.patient.gender !== 'MALE', opt = (on: boolean) => clsx('w-full rounded-xl p-3.5 text-left text-sm ring-1', on ? 'bg-brand-50 ring-2 ring-brand-600' : 'ring-line hover:bg-surface')
  return (
    <Modal title="How this patient is watched" onClose={onClose} size="lg">
      <form className="space-y-5 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Oxygen saturation scale" group>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" aria-pressed={scale === 1} disabled={!may} className={opt(scale === 1)} onClick={() => setScale(1)}><b>Scale 1</b><span className="mt-0.5 block text-muted">For almost everyone. 96% and above scores 0.</span></button>
            <button type="button" aria-pressed={scale === 2} disabled={!may} className={opt(scale === 2)} onClick={() => setScale(2)}><b>Scale 2</b><span className="mt-0.5 block text-muted">Only for confirmed hypercapnic respiratory failure with a prescribed target of 88 to 92%. Too much oxygen then scores as well.</span></button>
          </div>
        </Field>
        {female && <Field label="Pregnant" group hint="The early-warning score is not used in pregnancy."><div className="flex gap-2">{([[false, 'No'], [true, 'Yes']] as const).map(([v, l]) => <button key={l} type="button" aria-pressed={preg === v} className={clsx('min-h-11 rounded-xl px-4 font-medium ring-1', preg === v ? 'bg-brand-700 text-white ring-brand-700' : 'ring-line')} onClick={() => setPreg(v)}>{l}</button>)}</div></Field>}
        <Field label="Observations every (minutes)" hint="Leave empty to follow the score. Your interval stops counting as soon as the patient scores at a higher level than now."><input disabled={!may} inputMode="numeric" className={clsx(inputCls, '!w-32')} value={gap} onChange={(e) => setGap(e.target.value.replace(/\D/g, '').slice(0, 3))} /></Field>
        {clinical && <Field label="Reason" required hint="Kept in the record with your name."><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={scaleChanged ? 'COPD, hypercapnic on blood gas today' : 'Reviewed at 4 pm, plan written, stable since'} /></Field>}
        {!may && <p className="text-muted">A doctor sets the scale and the interval.</p>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending || !(clinical || pregChanged) || (clinical && reason.trim().length < 3) || (!!gap && (Number(gap) < 5 || Number(gap) > 720))}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

const CELL: Record<Points, string> = { 0: '', 1: 'bg-yellow-100 text-yellow-950', 2: 'bg-orange-300 text-orange-950', 3: 'bg-[#b91c1c] text-white font-bold' }
export default function Observations({ a }: { a: Adm }) {
  const [days, setDays] = useState(3), [planning, setPlanning] = useState(false), [fix, setFix] = useState<Set | null>(null)
  const q = useObservations(a.id, days), qc = useQueryClient(), ask = useAsk()
  const newest = useMemo(() => [...(q.data?.sets ?? [])].reverse(), [q.data])
  if (!q.data) return <Load q={q} what="The observations" />
  const d = q.data, w = d.watch, latest = w.latest, s = latest?.score, open = a.status === 'ADMITTED'
  const none = s?.why === 'UNDER_16' || s?.why === 'PREGNANT'
  const cell = (r: Set, k: Parameter, text: string | number | undefined) => <td key={k} className="!p-1 text-center"><span className={clsx('inline-block min-w-11 rounded-md px-1.5 py-1 tabular-nums', text === undefined ? 'text-muted' : CELL[r.score?.points[k] ?? 0], r.score?.outside.some((o) => o.reading === k) && 'font-semibold ring-2 ring-amber-500')}>{text ?? '–'}</span></td>
  const takeOut = (r: Set) => void ask({ title: 'Take these readings out?', body: `${vitalsLine(r.vitals)}, ${when(r.at)}. For readings of another patient. They stay in the record, marked as taken out.`, yes: 'Take them out', danger: true, input: { label: 'Why?', placeholder: 'Readings of bed 4' }, run: (reason) => post(`/ipd/admissions/${a.id}/notes/${r.id}/correct`, { withdraw: true, reason }) }).then((x) => { if (x !== null) { refreshStay(qc); toast('Taken out') } })
  return (
    <div className="space-y-5">
      <section className="flex flex-wrap items-center gap-4 rounded-2xl p-4 ring-1 ring-line">
        <ScoreBox score={s} size="lg" />
        <div className="min-w-0 flex-1 basis-64 text-sm">
          {!latest ? <p className="font-semibold">No observations yet</p> : none ? <p className="font-semibold">{NO_SCORE[s!.why!]}</p> : <p className="font-semibold">{!s ? 'Last readings' : s.total !== null ? LEVEL[s.level] : s.why ? NO_SCORE[s.why] : `Not complete: ${s.missing.map((m) => inside(PARAMETERS.find((p) => p.key === m)!.label)).join(', ')} missing`}</p>}
          {latest && <p className="text-muted">{when(latest.at)}: {vitalsLine(latest.vitals)}</p>}
          {none && s!.outside.length > 0 && <p className="font-medium text-amber-800">Outside your hospital's range: {s!.outside.map((o) => `${inside(READING[o.reading])} ${o.side === 'LOW' ? 'low' : 'high'}`).join(', ')}</p>}
          {open && w.due && <p className={clsx('mt-0.5', DUE_TONE[w.due.state])}>{dueText(w.due)}{w.due.everyMinutes ? <span className="font-normal text-muted">{w.due.continuous ? '. Continuous monitoring; chart ' : ', '}{every(w.due.everyMinutes)}{w.due.planned ? `, set by ${d.plans[0]?.by ?? 'a doctor'}` : ''}</span> : null}</p>}
          {w.plan?.spo2Scale === 2 && <p className="font-medium text-ink">SpO₂ scale 2, target 88 to 92%{d.plans.find((p) => p.spo2Scale === 2)?.by ? `, set by ${d.plans.find((p) => p.spo2Scale === 2)!.by}` : ''}</p>}
        </div>
        {open && (d.may.record || d.may.plan) && <Button variant="ghost" onClick={() => setPlanning(true)}><Settings2 size={15} /> Scale and interval</Button>}
      </section>
      {d.sets.length > 0 && <Trend sets={d.sets} noScore={none} days={days} onDays={setDays} />}
      <section>
        <Table label="Observations" dense minWidth={900} head={['Time', { label: 'Score', className: 'text-center' }, ...PARAMETERS.map((p) => ({ label: p.label, className: 'text-center' })), { label: 'Pain', className: 'text-center' }, 'By', { label: '', sr: 'Actions' }]} empty={!newest.length && <p className="px-6 py-10 text-center text-sm text-muted">No observations in the last {days} days. {d.may.record && open ? 'Record the first set to see the score and the trend here.' : ''}</p>}>
          {newest.slice(0, 200).map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">{when(r.at)}</td><td className="text-center"><ScoreBox score={r.score} size="sm" /></td>
              {cell(r, 'respRate', r.vitals.respRate)}{cell(r, 'spo2', r.vitals.spo2 === undefined ? undefined : `${r.vitals.spo2}%`)}{cell(r, 'oxygen', r.vitals.oxygen === undefined ? undefined : r.vitals.oxygen ? `O₂${r.vitals.oxygenLitres ? ` ${r.vitals.oxygenLitres} L` : ''}` : 'Air')}
              {cell(r, 'systolic', r.vitals.systolic === undefined ? undefined : `${r.vitals.systolic}/${r.vitals.diastolic ?? '-'}`)}{cell(r, 'pulse', r.vitals.pulse)}{cell(r, 'acvpu', r.vitals.acvpu && acvpuLabel(r.vitals.acvpu))}{cell(r, 'temperatureC', r.vitals.temperatureC)}
              <td className="text-center tabular-nums">{r.vitals.painScore ?? '–'}</td>
              <td className="text-muted">{r.by}{r.score?.scale === 2 && <span className="block text-xs">Scale 2</span>}{r.corrected && <span className="block text-xs text-amber-800" title={`Was: ${vitalsLine(r.corrected.was)}`}>Corrected: {r.corrected.reason}</span>}</td>
              <td className="w-10">{d.may.record && a.billStatus !== 'BILLED' && <RowMenu label={`Actions for ${when(r.at)}`} items={[{ label: 'Correct a reading', onSelect: () => setFix(r) }, { label: 'Take out: wrong patient', danger: true, onSelect: () => takeOut(r) }]} />}</td>
            </tr>
          ))}
        </Table>
      </section>
      {d.alerts.some((x) => x.acknowledged) && (
        <section><h2 className="mb-2 text-sm font-semibold">Who came, and what they did</h2><ul className="divide-y divide-line rounded-2xl text-sm ring-1 ring-line">{d.alerts.filter((x) => x.acknowledged).map((x) => <li key={x.id} className="flex gap-3 px-4 py-3"><span className="w-24 shrink-0 text-muted">{when(x.since)}</span><span className="min-w-0"><b>Score {x.complete ? '' : 'at least '}{x.score}.</b> {x.acknowledged!.action}<span className="block text-xs text-muted">{x.acknowledged!.by}, {inWords((new Date(x.acknowledged!.at).getTime() - new Date(x.since).getTime()) / 60_000)} after it was raised</span></span></li>)}</ul></section>
      )}
      <p className="text-xs text-muted">The score supports the people at the bedside and decides nothing. Call for help whenever you are worried, whatever it says. {d.credit}</p>
      {planning && <PlanModal a={a} w={w} may={d.may.plan} onClose={() => setPlanning(false)} />}
      {fix && <ReadingsModal a={a} plan={w.plan} fix={fix} onClose={() => setFix(null)} />}
    </div>
  )
}
