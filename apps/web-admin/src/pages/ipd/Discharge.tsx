import DiagnosisBox from '../../components/DiagnosisBox'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, Circle, FileText, LogOut, Plus, ReceiptText, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../../auth'
import { Hold, MoneyNotice } from '../../components/Money'
import Select from '../../components/Select'
import { Load, Notice, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, useLeaveWarning } from '../../components/ui'
import { api, ApiError, openFile } from '../../lib/api'
import { fmtDate, fmtTime, rupees } from '../../lib/format'
import { useMoney } from '../../lib/money'
import type { SafetyResult } from '../../lib/safety'
import { useTyped } from '../../lib/drafts'
import { useAccount } from './Account'
import { inside, post, put, refreshStay, vitalsLine, when, type Adm, type Score, type Vitals } from './care'
import { MedicineField, useSafety, type OrderRow } from './Medicines'

export const OUTCOMES = [['RECOVERED', 'Went home'], ['REFERRED', 'Referred to another hospital'], ['LAMA', 'Left against medical advice'], ['ABSCONDED', 'Left without telling anyone'], ['DEATH', 'Died']] as const
type Outcome = (typeof OUTCOMES)[number][0]
export const outcomeName = (t: string | null | undefined) => OUTCOMES.find(([k]) => k === t)?.[1] ?? ''
interface Home { medicineId?: string; name: string; dose: string; howOften: string; days: string; instructions: string }
interface Draft { type: Outcome; diagnosis: string; course: string; treatment: string; condition: string; advice: string; warningSigns: string; followUpOn: string; followUpWith: string; takeHome: Home[]; noMedicines: boolean }
interface Plan { draft: Partial<Draft> | null; version: number; draftBy: string | null; draftAt: string | null; wardChecks: Record<string, boolean>; wardBy: string | null; wardAt: string | null; lastReadings: { at: string; vitals: Vitals; score: Score | null } | null; may: { draft: boolean; ward: boolean } }
const TEXTS = ['diagnosis', 'course', 'treatment', 'condition', 'advice', 'warningSigns', 'followUpOn', 'followUpWith'] as const
/** The draft with every field present and in one order, whatever an older or newer screen saved. */
const whole = (d: Partial<Draft> | null, a: Adm): Draft => ({
  type: OUTCOMES.some(([k]) => k === d?.type) ? d!.type! : 'RECOVERED', ...(Object.fromEntries(TEXTS.map((k) => [k, typeof d?.[k] === 'string' ? d[k] : k === 'diagnosis' ? (a.provisionalDiagnosis ?? '') : ''])) as Record<(typeof TEXTS)[number], string>),
  takeHome: (Array.isArray(d?.takeHome) ? d.takeHome : []).map((m) => ({ ...(m.medicineId ? { medicineId: m.medicineId } : {}), name: m.name ?? '', dose: m.dose ?? '', howOften: m.howOften ?? '', days: String(m.days ?? ''), instructions: m.instructions ?? '' })), noMedicines: !!d?.noMedicines,
})
const same = (x: Draft, y: Draft) => JSON.stringify(x) === JSON.stringify(y)
export const usePlan = (id: string, enabled = true) => useQuery({ queryKey: ['ipd', 'discharge-plan', id], queryFn: () => api<Plan>(`/ipd/admissions/${id}/discharge-plan`), enabled })

/** Keeps the draft on the server while it is written. Two people writing at once are told, and choose. */
function useDraft(a: Adm, plan: Plan) {
  const qc = useQueryClient(), server = whole(plan.draft, a)
  const [typed, setTyped] = useTyped<{ f: Draft; version: number } | null>(`discharge:${a.id}`, null)
  const f = typed?.f ?? server, [state, setState] = useState<{ busy?: boolean; error?: Error; clash?: { version: number; draft: Draft; who: string } }>({})
  const now = useRef({ typed, busy: false }); now.current.typed = typed
  const save = async () => {
    const t = now.current.typed
    if (!t || now.current.busy) return
    now.current.busy = true; setState({ busy: true })
    const settle = (version: number, draftAt = new Date().toISOString()) => {
      qc.setQueryData<Plan>(['ipd', 'discharge-plan', a.id], (p) => p && { ...p, draft: t.f, version, draftAt, draftBy: 'You' })
      const later = now.current.typed
      setTyped(later && !same(later.f, t.f) ? { f: later.f, version } : null)
      setState({})
    }
    try { settle((await put<{ version: number }>(`/ipd/admissions/${a.id}/discharge-plan`, { version: t.version, draft: { ...t.f } })).version) }
    catch (e) {
      const b = e instanceof ApiError && e.code === 'DRAFT_CHANGED' ? (e.body as unknown as { version: number; draft: Partial<Draft> }) : null
      if (b && same(whole(b.draft, a), t.f)) settle(b.version)
      else if (b) setState({ clash: { version: b.version, draft: whole(b.draft, a), who: (e as Error).message } })
      else setState({ error: e as Error })
    } finally { now.current.busy = false }
  }
  const run = useRef(save); run.current = save
  // A second after the last key, and again on its own when the line comes back.
  useEffect(() => { if (!typed || state.clash) return; const t = setTimeout(() => void run.current(), state.error ? 8000 : 900); return () => clearTimeout(t) }, [typed, state.clash, state.error, state.busy])
  useEffect(() => () => void run.current(), [])
  useLeaveWarning(!!typed)
  return {
    f, set: (p: Partial<Draft>) => setTyped({ f: { ...f, ...p }, version: typed?.version ?? plan.version }), state, waiting: !!typed, retry: () => void save(),
    forget: () => { now.current.typed = null; setTyped(null) },
    theirs: () => { const c = state.clash!; qc.setQueryData<Plan>(['ipd', 'discharge-plan', a.id], (p) => p && { ...p, draft: c.draft, version: c.version }); setTyped(null); setState({}) },
    mine: () => { setTyped({ f, version: state.clash!.version }); setState({}) },
  }
}

function Part({ n, title, done, note, children }: { n: number; title: string; done: boolean; note: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-2xl ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <span className={clsx('grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold', done ? 'bg-brand-700 text-white' : 'bg-surface text-muted ring-1 ring-line')}>{done ? <Check size={15} aria-label="Done" /> : n}</span>
        <h2 className="font-semibold">{title}</h2><span className={clsx('ml-auto text-right text-xs', done ? 'text-muted' : 'font-medium text-amber-800')}>{note}</span>
      </div>
      <div className="space-y-4 p-4 text-sm">{children}</div>
    </section>
  )
}

const WARD = [['medicines', 'Medicines handed over and explained'], ['lines', 'IV lines, tubes and catheters taken out'], ['papers', 'Reports, X-rays and papers returned'], ['belongings', 'Belongings checked with the family']] as const
function WardPart({ a, plan, n }: { a: Adm; plan: Plan; n: number }) {
  const qc = useQueryClient(), key = ['ipd', 'discharge-plan', a.id], [mine, setMine] = useState<Record<string, boolean>>({}), checks = { ...plan.wardChecks, ...mine }
  const drop = (k: string) => setMine((x) => { const n = { ...x }; delete n[k]; return n })
  const save = useMutation({ mutationFn: ({ k, on }: { k: string; on: boolean }) => put(`/ipd/admissions/${a.id}/ward-checks`, { checks: { [k]: on } }), scope: { id: `ward-checks:${a.id}` }, onSettled: async (_r, _e, { k }) => { await qc.invalidateQueries({ queryKey: key }); drop(k); refreshStay(qc) } })
  const left = WARD.filter(([k]) => !checks[k]).length
  return (
    <Part n={n} title="Ward clearance" done={!left} note={left ? `${left} still to do` : `Cleared${plan.wardBy ? ` by ${plan.wardBy}` : ''}`}>
      <ul className="grid gap-x-6 sm:grid-cols-2">{WARD.map(([k, l]) => <li key={k}><label className={clsx('flex min-h-11 items-center gap-3', !plan.may.ward && 'cursor-default')}><input type="checkbox" className="size-5 accent-brand-700" disabled={!plan.may.ward} checked={!!checks[k]} onChange={(e) => { setMine({ ...mine, [k]: e.target.checked }); save.mutate({ k, on: e.target.checked }) }} />{l}</label></li>)}</ul>
      {plan.wardAt && <p className="text-xs text-muted">Last changed{plan.wardBy ? ` by ${plan.wardBy}` : ''}, {when(plan.wardAt)}</p>}
      <Problem error={save.error} />
    </Part>
  )
}

/** What is left to pay, for whoever may see bills; the rest are told who settles it. It never stops a patient from leaving. */
function DuesPart({ a, openAccount, n }: { a: Adm; openAccount: () => void; n: number }) {
  const q = useAccount(a.id), x = q.data
  if (!x) return <Part n={n} title="Dues" done={false} note=""><Load q={q} what="The account" /></Part>
  const open = x.theatreUnpriced.length
  return (
    <Part n={n} title="Dues" done={!open && x.toPayPaise === 0} note={open ? `${open} ${open === 1 ? 'operation' : 'operations'} without a charge` : x.toPayPaise ? `${rupees(x.toPayPaise)} to pay` : 'Covered'}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{([['This stay so far', rupees(x.stayPaise)], ['Other bills', rupees(x.otherPaise)], ['Deposits', rupees(x.depositPaise)], x.toReturnPaise ? ['To give back', rupees(x.toReturnPaise)] : ['To pay', rupees(x.toPayPaise)]] as const).map(([l, v]) => <div key={l}><dt className="text-xs text-muted">{l}</dt><dd className="mt-0.5 font-semibold tabular-nums">{v}</dd></div>)}</dl>
      <p className="text-muted">The final bill is raised after the discharge, so nothing done today is missed. <button type="button" className="font-semibold text-brand-700 underline underline-offset-2" onClick={openAccount}>Open the account</button></p>
    </Part>
  )
}

const OFTEN = ['Once a day', 'Twice a day', 'Three times a day', 'Four times a day', 'At bedtime', 'When needed']
function HomeMedicines({ a, f, set, safety }: { a: Adm; f: Draft; set: (p: Partial<Draft>) => void; safety: ReturnType<typeof useSafety> }) {
  const chart = useQuery({ queryKey: ['ipd', 'medicines', a.id, null], queryFn: () => api<{ orders: OrderRow[] }>(`/ipd/admissions/${a.id}/medicines`) })
  const edit = (i: number, p: Partial<Home>) => set({ takeHome: f.takeHome.map((m, j) => (j === i ? { ...m, ...p } : m)) })
  const add = (m: Partial<Home> & { name: string }) => set({ takeHome: [...f.takeHome, { dose: '', howOften: '', days: '', instructions: '', ...m }], noMedicines: false })
  const had = (chart.data?.orders ?? []).filter((o) => o.active && o.kind !== 'ONCE' && !f.takeHome.some((m) => m.name === o.name))
  return (
    <>
      {f.takeHome.length > 0 && <ol className="space-y-3">{f.takeHome.map((m, i) => (
        <li key={`${m.name}-${i}`} className="rounded-xl bg-surface p-3.5">
          <div className="mb-2 flex items-start gap-2"><p className="min-w-0 flex-1 font-semibold">{i + 1}. {m.name}</p><button type="button" aria-label={`Remove ${m.name}`} className="rounded-lg p-1.5 text-muted hover:bg-white hover:text-ink" onClick={() => set({ takeHome: f.takeHome.filter((_, j) => j !== i) })}><X size={16} /></button></div>
          <div className="grid gap-2.5 sm:grid-cols-[1fr_1.4fr_5rem]">
            <Field label="Dose"><input className={inputCls} maxLength={60} value={m.dose} placeholder="1 tablet" onChange={(e) => edit(i, { dose: e.target.value })} /></Field>
            <Field label="How often"><input className={inputCls} maxLength={80} list="how-often" value={m.howOften} placeholder="Twice a day after food" onChange={(e) => edit(i, { howOften: e.target.value })} /></Field>
            <Field label="Days"><input className={inputCls} inputMode="numeric" value={m.days} onChange={(e) => edit(i, { days: e.target.value.replace(/\D/g, '').slice(0, 3) })} /></Field>
          </div>
          <input aria-label={`Instructions for ${m.name}`} className={clsx(inputCls, 'mt-2.5')} maxLength={200} placeholder="Instructions, if any" value={m.instructions} onChange={(e) => edit(i, { instructions: e.target.value })} />
        </li>))}</ol>}
      <datalist id="how-often">{OFTEN.map((o) => <option key={o} value={o} />)}</datalist>
      {safety.panel}
      {!!safety.error && <Problem error={safety.error} retry={safety.retry} />}
      {!f.noMedicines && <Field label={f.takeHome.length ? 'Add another' : 'Add a medicine'} group><MedicineField value={null} onChange={(m) => m && add(m)} /></Field>}
      {!f.noMedicines && had.length > 0 && <div><p className="mb-1.5 text-xs text-muted">Running on the ward. Press to continue it at home:</p><div className="flex flex-wrap gap-1.5">{had.map((o) => <button key={o.id} type="button" className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-white px-3 text-xs font-medium ring-1 ring-line hover:bg-surface" onClick={() => add({ ...(o.medicineId ? { medicineId: o.medicineId } : {}), name: o.name, dose: o.dose })}><Plus size={13} /> {o.name}</button>)}</div></div>}
      {f.takeHome.length === 0 && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand-700" checked={f.noMedicines} onChange={(e) => set({ noMedicines: e.target.checked })} /> No medicines to take home</label>}
    </>
  )
}

function Writing({ a, plan, openAccount, onDone }: { a: Adm; plan: Plan; openAccount: () => void; onDone: (billStatus: string) => void }) {
  const { can } = useAuth()
  const qc = useQueryClient(), d = useDraft(a, plan), { f, set } = d
  const [sure, setSure] = useState(false), dead = f.type === 'DEATH', home = !dead && f.takeHome.length > 0
  const names = f.takeHome.map((m) => ({ ...(m.medicineId ? { medicineId: m.medicineId } : {}), name: m.name }))
  const safety = useSafety(home ? () => post<SafetyResult>(`/ipd/admissions/${a.id}/take-home/check`, { items: names }) : null, `home:${a.id}:${JSON.stringify(names)}`)
  const go = useMoney<{ admission: { billStatus: string } }>({
    scope: `discharge:${a.id}`, label: `Discharge of ${a.patient.fullName}`, path: `/ipd/admissions/${a.id}/discharge`,
    body: () => ({
      type: f.type, billLater: true, overrides: home ? safety.body : [],
      summary: {
        diagnosis: f.diagnosis.trim(), ...Object.fromEntries((dead ? (['course', 'treatment'] as const) : TEXTS.filter((k) => k !== 'diagnosis')).filter((k) => f[k].trim()).map((k) => [k, f[k].trim()])),
        ...(home ? { takeHome: f.takeHome.map((m) => ({ ...(m.medicineId ? { medicineId: m.medicineId } : {}), name: m.name, dose: m.dose.trim(), howOften: m.howOften.trim(), ...(Number(m.days) ? { days: Number(m.days) } : {}), ...(m.instructions.trim() ? { instructions: m.instructions.trim() } : {}) })) } : {}), ...(!dead && f.noMedicines && !home ? { noMedicines: true } : {}),
      },
    }),
    onSuccess: (r) => { d.forget(); onDone(r.admission.billStatus); refreshStay(qc) },
  })
  useEffect(() => { if (go.error) { safety.take(go.error); setSure(false) } }, [go.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const planned = f.type === 'RECOVERED' || f.type === 'REFERRED'
  const homeOk = f.takeHome.every((m) => m.dose.trim() && m.howOften.trim()), homeDone = home ? homeOk && safety.ready : f.noMedicines
  const written = f.diagnosis.trim().length >= 3 && !!f.course.trim() && !!f.treatment.trim() && (dead || (!!f.condition.trim() && !!f.advice.trim()))
  const stop = f.diagnosis.trim().length < 3 ? 'Write the final diagnosis' : home && !homeOk ? 'Say the dose and how often for each medicine' : home && !safety.ready ? (safety.loading ? 'Checking allergies…' : 'Answer the safety alerts') : planned && !homeDone ? 'List the medicines to take home, or tick that there are none' : d.state.clash ? 'Choose which draft to keep' : null
  const wardLeft = WARD.filter(([k]) => !plan.wardChecks[k]).map(([, l]) => inside(l)), days = f.followUpOn && f.followUpOn < new Date().toISOString().slice(0, 10)
  const area = (k: 'course' | 'treatment' | 'condition' | 'advice' | 'warningSigns', label: string, rows: number, placeholder: string, max: number, hint?: ReactNode) => <Field label={label} hint={hint}><textarea className={inputCls} rows={rows} maxLength={max} value={f[k]} placeholder={placeholder} onChange={(e) => set({ [k]: e.target.value })} /></Field>
  const last = plan.lastReadings
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm"><p role="status" className="text-muted">{d.state.busy ? 'Saving the draft…' : d.state.error ? <span className="text-red-700">The draft is not saved yet: {d.state.error.message} It is tried again by itself. <button className="font-semibold underline underline-offset-2" onClick={d.retry}>Try now</button></span> : d.waiting ? 'Writing…' : plan.draftAt ? `Draft saved ${fmtTime(plan.draftAt)}${plan.draftBy && plan.draftBy !== 'You' ? ` by ${plan.draftBy}` : ''}. You can leave and come back.` : 'What you write is saved as a draft while you type.'}</p></div>
      {d.state.clash && <Notice title={`${d.state.clash.who}.`}><p>Only one version can stay.</p><div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="ghost" onClick={d.theirs}>Use theirs</Button><Button size="sm" variant="ghost" onClick={d.mine}>Keep mine</Button></div></Notice>}
      <Hold m={go} className="space-y-4">
        <Part n={1} title="Summary" done={written} note={written ? 'Written' : 'For the patient and the next doctor'}>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Outcome" group><Select value={f.type} onChange={(type) => set({ type })} ariaLabel="Outcome" options={OUTCOMES.map(([value, label]) => ({ value, label }))} /></Field><Field label="Final diagnosis" required group><DiagnosisBox label="Final diagnosis" max={300} value={f.diagnosis} onChange={(diagnosis) => set({ diagnosis })} last={a.provisionalDiagnosis} /></Field></div>
          {area('course', 'Course in hospital', 4, 'Why the patient came, what was found, how it went', 3000)}
          {area('treatment', dead ? 'Treatment given' : 'Treatment and procedures', 3, 'IV fluids, antibiotics for 3 days, appendix removed on 22 Dec', 3000)}
          {!dead && <>
            {area('condition', 'Condition when leaving', 2, 'No fever for 24 hours, eating well, walking', 300, last && <>Last readings, {when(last.at)}: {vitalsLine(last.vitals)}. {!f.condition.includes(vitalsLine(last.vitals)) && <button type="button" className="font-semibold text-brand-700" onClick={() => set({ condition: `${f.condition.trim()}${f.condition.trim() ? '. ' : ''}${vitalsLine(last.vitals)}`.slice(0, 300) })}>Add them</button>}</>)}
            {area('advice', 'Advice', 2, 'Rest for a week, plenty of water, keep the wound dry', 2000)}
            {area('warningSigns', 'Come back at once if', 2, 'Fever above 38.5 °C, vomiting, bleeding, more pain', 1000)}
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Follow-up on" error={days ? 'This date has passed' : null}><input type="date" className={inputCls} value={f.followUpOn} onChange={(e) => set({ followUpOn: e.target.value })} /></Field><Field label="With"><input className={inputCls} maxLength={120} value={f.followUpWith} placeholder="Doctor or department" onChange={(e) => set({ followUpWith: e.target.value })} /></Field></div>
          </>}
        </Part>
        {!dead && <Part n={2} title="Medicines to take home" done={homeDone} note={home ? `${f.takeHome.length} ${f.takeHome.length === 1 ? 'medicine' : 'medicines'}${safety.stops ? ', safety alert to answer' : ''}` : f.noMedicines ? 'None' : 'Not listed yet'}><HomeMedicines a={a} f={f} set={set} safety={safety} /></Part>}
      </Hold>
      {can('billing:read') ? <DuesPart a={a} openAccount={openAccount} n={dead ? 2 : 3} /> : <Part n={dead ? 2 : 3} title="Dues" done={false} note="With the billing desk"><p className="text-muted">The billing desk raises the final bill after the discharge. It is told as soon as you press Discharge.</p></Part>}
      <WardPart a={a} plan={plan} n={dead ? 3 : 4} />
      <div className="rounded-2xl bg-surface p-4 text-sm">
        {sure ? (
          <div role="alertdialog" aria-label="Discharge now?" className="space-y-3">
            <p className="font-semibold">{dead ? `Record the death of ${a.patient.fullName}?` : `Discharge ${a.patient.fullName}: ${outcomeName(f.type).toLowerCase()}?`}</p>
            <ul className="list-disc space-y-1 pl-5"><li>The summary is signed with your name and can no longer be changed.</li><li>All medicine orders stop, and bed {a.bed?.code} is marked for cleaning.</li>{!!wardLeft.length && <li className="text-amber-800">Not ticked by the ward yet: {wardLeft.join('; ')}.</li>}</ul>
            <div className="flex flex-wrap gap-2"><Button disabled={go.isPending || go.unsure} onClick={() => go.send()}>{go.isPending ? 'Saving…' : dead ? 'Yes, record it' : 'Yes, discharge'}</Button><Button variant="ghost" disabled={go.isPending} onClick={() => setSure(false)}>Go back</Button></div>
          </div>
        ) : <div className="flex flex-wrap items-center gap-3"><p className={clsx('mr-auto', stop ? 'text-amber-800' : 'text-muted')}>{stop ?? 'You see everything once more before it is final.'}</p><Button disabled={!!stop} onClick={() => setSure(true)}><LogOut size={15} /> {dead ? 'Record the death' : 'Discharge'}</Button></div>}
        <div className="mt-3 empty:hidden"><MoneyNotice m={go} hide={go.error instanceof ApiError && go.error.code === 'SAFETY_ALERTS'} /></div>
      </div>
    </div>
  )
}

const HEADS: [string, string][] = [['diagnosis', 'Final diagnosis'], ['course', 'Course in hospital'], ['treatment', 'Treatment and procedures'], ['condition', 'Condition when leaving'], ['medicines', 'Medicines to take at home'], ['advice', 'Advice'], ['warningSigns', 'Come back at once if']]
/** The signed summary as it was given to the patient. */
function Signed({ a }: { a: Adm }) {
  const pdf = useMutation({ mutationFn: () => openFile(`/ipd/admissions/${a.id}/summary.pdf`) }), s = a.summary as (Record<string, unknown> & { takeHome?: (Omit<Home, 'days'> & { days?: number })[]; noMedicines?: boolean; followUpOn?: string; followUpWith?: string }) | null
  return (
    <section className="rounded-2xl ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3"><div className="mr-auto"><h2 className="font-semibold">Discharge summary</h2><p className="text-xs text-muted">{outcomeName(a.dischargeType)}, {fmtDate(a.dischargedAt)}</p></div>{a.may.summaryPdf && <Button variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><FileText size={15} /> {pdf.isPending ? 'Opening…' : 'Print the summary'}</Button>}</div>
      <div className="space-y-4 p-4 text-sm">
        <Problem error={pdf.error} />
        {!s ? <p className="text-muted">What the doctor wrote is part of the medical record, which your role does not include.</p> : <>
          {HEADS.filter(([k]) => typeof s[k] === 'string' && s[k]).map(([k, l]) => <div key={k}><h3 className="text-xs font-semibold text-muted">{l}</h3><p className="mt-0.5 whitespace-pre-wrap">{s[k] as string}</p></div>)}
          {(s.takeHome?.length || s.noMedicines) && <div><h3 className="text-xs font-semibold text-muted">Medicines to take home</h3>{s.takeHome?.length ? <ol className="mt-1 list-decimal space-y-1 pl-5">{s.takeHome.map((m, i) => <li key={i}><b>{m.name}</b>: {m.dose}, {m.howOften}{m.days ? `, for ${m.days} ${m.days === 1 ? 'day' : 'days'}` : ''}{m.instructions ? `. ${m.instructions}` : ''}</li>)}</ol> : <p>None</p>}</div>}
          {s.followUpOn && <div><h3 className="text-xs font-semibold text-muted">Follow-up</h3><p>{fmtDate(s.followUpOn)}{s.followUpWith ? ` with ${s.followUpWith}` : ''}</p></div>}
        </>}
      </div>
    </section>
  )
}

/** Going home, as one list that the doctor, the ward and the desk work through together. */
export default function Discharge({ a, openAccount, onBill }: { a: Adm; openAccount: () => void; onBill: () => void }) {
  const { can } = useAuth(), open = a.status === 'ADMITTED'
  const q = usePlan(a.id, open && a.may.readNotes), [done, setDone] = useState<string | null>(null)
  const pdf = useMutation({ mutationFn: () => openFile(`/ipd/admissions/${a.id}/summary.pdf`) })
  const after = done !== null && (
    <Modal title="Discharged" onClose={() => setDone(null)}>
      <div className="space-y-4 text-sm"><p>{a.patient.fullName} has been discharged. The bed is waiting to be cleaned.{done === 'PENDING' ? (can('billing:write') ? ' The final bill has not been raised yet.' : ' The billing desk now prepares the final bill.') : ''}</p>
        <Problem error={pdf.error} />
        <div className="flex flex-wrap gap-2">{can('billing:write') && done === 'PENDING' && <Button onClick={() => { setDone(null); onBill() }}><ReceiptText size={15} /> Prepare the final bill</Button>}{a.may.summaryPdf && <Button variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><FileText size={15} /> Print the summary</Button>}<Button variant="ghost" onClick={() => setDone(null)}>Close</Button></div></div>
    </Modal>
  )
  if (!open) return <><Signed a={a} />{after}</>
  if (!q.data) return <Load q={q} what="The discharge list" />
  const p = q.data, f = whole(p.draft, a)
  if (p.may.draft) return <><Writing a={a} plan={p} openAccount={openAccount} onDone={setDone} />{after}</>
  return (
    <div className="space-y-4">
      <Part n={1} title="Summary and medicines" done={false} note={p.draftAt ? `Being written by ${p.draftBy ?? 'the doctor'}` : 'The doctor has not started'}>
        {p.draftAt ? <ul className="space-y-1.5">{([[!!f.diagnosis && !!f.course, 'Summary'], [f.takeHome.length > 0 || f.noMedicines, f.takeHome.length ? `Medicines to take home: ${f.takeHome.map((m) => m.name).join(', ')}` : 'Medicines to take home']] as const).map(([ok, l]) => <li key={l} className="flex items-start gap-2">{ok ? <Check size={16} className="mt-0.5 shrink-0 text-brand-700" /> : <Circle size={16} className="mt-0.5 shrink-0 text-muted" />}{l}</li>)}</ul> : <p className="text-muted">A doctor writes the summary and discharges the patient. You can already clear the ward's part below.</p>}
      </Part>
      {can('billing:read') && <DuesPart a={a} openAccount={openAccount} n={2} />}
      <WardPart a={a} plan={p} n={can('billing:read') ? 3 : 2} />
    </div>
  )
}
