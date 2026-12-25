import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import clsx from 'clsx'
import { Ban, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Kpi } from '../../components/charts'
import { AllergyLine } from '../../components/Safety'
import Select from '../../components/Select'
import { Empty, Load, Notice, Pill, Problem, Tabs } from '../../components/States'
import { Button, Field, inputCls, Modal, PageHeader, RowMenu, Table, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import type { AllergyStatus } from '../../lib/safety'
import { Choose, filled, fmtDate, fmtWhen, FormModal, toIso, useSave, useTab } from './kit'

interface Meal { key: string; label: string; time: string }
interface DietType { id: string; code: string; name: string; description: string | null; active: boolean }
interface Setup { types: DietType[]; meals: Meal[] }
interface Tray { admissionId: string; ward: string; bed: string; patient: string; patientNo: string; kind: 'DIET' | 'NBM' | 'NONE'; diet: string | null; restrictions: string[]; instructions: string | null; allergies: string[]; allergyStatus: AllergyStatus; expectedEnd: string | null; serving: { status: string; note: string | null } | null }
interface Round { date: string; meal: Meal; meals: Meal[]; wards: string[]; trays: Tray[]; kitchen: { diet: string; trays: number; wards: Record<string, number>; special: number }[]; toCook: number; nbm: number; noOrder: number; done: number }
const SERVED: Record<string, [string, string]> = { DELIVERED: ['Given', 'bg-emerald-100 text-emerald-800'], REFUSED: ['Refused', 'bg-amber-100 text-amber-800'], HELD: ['Not given', 'bg-slate-100 text-slate-700'] }
const useDietSetup = () => useQuery({ queryKey: ['diet', 'setup'], queryFn: () => api<Setup>('/diet/setup'), staleTime: 60_000 })
const clock = (t: string) => new Date(`2000-01-01T${t}:00`).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

export default function Diet() {
  const { can } = useAuth(), [tab, setTab] = useTab(can('diet:write') ? (['round', 'setup'] as const) : (['round'] as const))
  return (
    <div className="pb-6">
      <PageHeader title="Diet" sub="What each inpatient may eat, and what the kitchen has to send." />
      {can('diet:write') && <div className="mb-5"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'round', label: 'Meal round' }, { key: 'setup', label: 'Diets and meal times' }]} /></div>}
      {tab === 'round' ? <RoundTab /> : <SetupTab />}
    </div>
  )
}

function RoundTab() {
  const { can } = useAuth(), ask = useAsk(), qc = useQueryClient()
  const [f, setF] = useState({ date: istDate(), meal: '' }), [ward, setWard] = useState(''), [open, setOpen] = useState<Tray | null>(null)
  const q = useQuery({ queryKey: ['diet', 'round', f, ward], queryFn: () => api<Round>(`/diet/round?${new URLSearchParams(filled({ ...f, ward }) as Record<string, string>)}`), placeholderData: keepPreviousData, refetchInterval: 30_000 })
  const serve = useSave<{ t: Tray; status: string; note?: string }>({ path: ({ t }) => `/diet/admissions/${t.admissionId}/servings`, body: ({ status, note }) => ({ date: q.data!.date, meal: q.data!.meal.key, status, note }), keys: ['diet'] })
  const why = (t: Tray, status: 'REFUSED' | 'HELD') => ask({ title: status === 'REFUSED' ? `${t.patient} did not eat` : `Tray not given to ${t.patient}`, yes: 'Save', input: { label: 'Why', placeholder: status === 'REFUSED' ? 'No appetite, nausea' : 'Asleep, away for a test' }, run: async (note) => { await api(`/diet/admissions/${t.admissionId}/servings`, { method: 'POST', body: JSON.stringify({ date: q.data!.date, meal: q.data!.meal.key, status, note }) }); await qc.invalidateQueries({ queryKey: ['diet'] }) } })
  return (
    <Load q={q} what="The meal round">{(r) => {
      const wards = r.wards, list = r.trays, may = can('diet:serve') && r.date <= istDate()
      return (
        <div className="space-y-6">
          <Toolbar>
            <div className="w-56"><Select ariaLabel="Meal" value={r.meal.key} onChange={(meal) => setF({ ...f, meal })} options={r.meals.map((m) => ({ value: m.key, label: m.label, hint: clock(m.time) }))} /></div>
            <input type="date" aria-label="Day" className={`${inputCls} !w-40`} value={f.date} onChange={(e) => e.target.value && setF({ ...f, date: e.target.value })} />
          </Toolbar>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label={`Trays for ${r.meal.label.toLowerCase()}`} value={r.toCook} sub={`${r.done} recorded`} />
            <Kpi label="Nothing by mouth" value={r.nbm} sub="No tray for these patients" />
            <Kpi label="No diet ordered" value={r.noOrder} tone={r.noOrder ? 'warn' : 'plain'} sub={r.noOrder ? 'Ask the ward before sending' : 'Every patient has an order'} />
            <Kpi label="With special instructions" value={r.kitchen.reduce((a, k) => a + k.special, 0)} sub="Restrictions, allergies or notes" />
          </div>
          {r.kitchen.length > 0 && <section><h2 className="mb-3 text-lg font-semibold">To cook</h2><Table label="Trays by diet and ward" dense minWidth={420} head={['Diet', ...wards.map((w) => ({ label: w, right: true })), { label: 'Trays', right: true }]}>{r.kitchen.map((k) => <tr key={k.diet}><th scope="row" className="px-3 py-2 text-left font-medium">{k.diet}</th>{wards.map((w) => <td key={w} className="text-right tabular-nums text-muted">{k.wards[w] ?? 0}</td>)}<td className="text-right text-base font-semibold tabular-nums">{k.trays}</td></tr>)}</Table></section>}
          <section>
            <div className="mb-3 flex flex-wrap items-center gap-3"><h2 className="mr-auto text-lg font-semibold">By bed</h2>{wards.length > 1 && <div className="w-48"><Select ariaLabel="Ward" value={ward} onChange={setWard} options={[{ value: '', label: 'All wards' }, ...wards.map((w) => ({ value: w, label: w }))]} /></div>}</div>
            <Problem error={serve.error} />
            <Table label="Trays by bed" minWidth={740} head={['Bed', 'Patient', 'Diet', 'Take care', 'Meal', { label: '', sr: 'Actions' }]} empty={!list.length && <Empty>Nobody is admitted.</Empty>}>
              {list.map((t) => (
                <tr key={t.admissionId} className={clsx(t.kind === 'NBM' && 'bg-red-50/60')}>
                  <td className="whitespace-nowrap font-semibold">{t.bed || '-'}<span className="block text-xs font-normal text-muted">{t.ward}</span></td>
                  <td>{can('diet:read') ? <button className="font-medium text-brand-700 hover:underline" onClick={() => setOpen(t)}>{t.patient}</button> : <span className="font-medium">{t.patient}</span>}<span className="block text-xs text-muted">{t.patientNo}</span></td>
                  <td>{t.kind === 'NBM' ? <Nbm /> : t.kind === 'NONE' ? <span className="font-medium text-amber-800">No diet ordered</span> : <span className="font-medium">{t.diet}</span>}{t.expectedEnd && <span className="block text-xs text-muted">until {fmtWhen(t.expectedEnd)}</span>}</td>
                  <td className="max-w-72">{t.allergies.length > 0 && <AllergyLine className="text-sm" allergies={t.allergies} status={t.allergyStatus} />}{t.restrictions.length > 0 && <span className="block">{t.restrictions.join(', ')}</span>}{t.instructions && <span className="block text-xs text-muted">{t.instructions}</span>}</td>
                  <td>{t.serving ? <><Pill className={SERVED[t.serving.status]![1]}>{SERVED[t.serving.status]![0]}</Pill>{t.serving.note && <span className="mt-1 block text-xs text-muted">{t.serving.note}</span>}</> : <span className="text-muted">-</span>}</td>
                  <td className="text-right">{may && t.kind !== 'NONE' && <div className="flex items-center justify-end gap-1">{t.kind === 'DIET' && t.serving?.status !== 'DELIVERED' && <Button size="sm" variant="ghost" disabled={serve.isPending} onClick={() => serve.mutate({ t, status: 'DELIVERED' })}>Given</Button>}<RowMenu label={`Meal of ${t.patient}`} items={[t.kind === 'DIET' && { label: 'Refused, or left on the plate', onSelect: () => void why(t, 'REFUSED') }, { label: 'Not given', onSelect: () => void why(t, 'HELD') }]} /></div>}</td>
                </tr>))}
            </Table>
          </section>
          {open && <Modal title={`Diet of ${open.patient}`} size="lg" onClose={() => setOpen(null)}><DietPanel admissionId={open.admissionId} /></Modal>}
        </div>
      )
    }}</Load>
  )
}

export const Nbm = ({ until }: { until?: string | null }) => <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-red-600 px-2 py-0.5 text-xs font-bold text-white"><Ban size={12} /> Nil by mouth{until ? ` until ${fmtWhen(until)}` : ''}</span>

// ── one patient ──
interface Order { id: string; kind: 'DIET' | 'NBM'; diet: string | null; restrictions: string[]; instructions: string | null; startsAt: string; expectedEnd: string | null; stoppedAt: string | null; stopReason: string | null; state: 'NOW' | 'PLANNED' | 'ENDED'; orderedByName: string | null; stoppedByName: string | null }
interface One { patient: { fullName: string; allergies: string[]; allergyStatus: AllergyStatus; chronicConditions: string[] }; status: string; orders: Order[]; notes: { id: string; text: string; createdAt: string; authorName: string | null }[]; servings: { id: string; servedOn: string; meal: string; dietName: string; status: string; note: string | null }[] }
const what = (o: Order) => (o.kind === 'NBM' ? 'Nil by mouth' : o.diet)
/** A patient's diet: on the round and on the page of their stay. */
export function DietPanel({ admissionId }: { admissionId: string }) {
  const { can } = useAuth(), ask = useAsk(), qc = useQueryClient(), [ordering, setOrdering] = useState<'DIET' | 'NBM' | null>(null), [note, setNote] = useState('')
  const setup = useDietSetup(), q = useQuery({ queryKey: ['diet', 'one', admissionId], queryFn: () => api<One>(`/diet/admissions/${admissionId}`) })
  const add = useSave({ path: `/diet/admissions/${admissionId}/notes`, body: () => ({ text: note.trim() }), keys: ['diet'], done: () => setNote('') })
  const stop = (o: Order) => ask({ title: `Stop: ${what(o)}?`, body: 'The kitchen sends nothing until another diet is ordered.', yes: 'Stop it', input: { label: 'Why' }, run: async (reason) => { await api(`/diet/orders/${o.id}/stop`, { method: 'POST', body: JSON.stringify({ reason }) }); await qc.invalidateQueries({ queryKey: ['diet'] }) } })
  const meals = Object.fromEntries((setup.data?.meals ?? []).map((m) => [m.key, m.label]))
  return (
    <Load q={q} what="The diet">{(d) => {
      const now = d.orders.find((o) => o.state === 'NOW'), next = d.orders.filter((o) => o.state === 'PLANNED'), old = d.orders.filter((o) => o.state === 'ENDED' && o.stopReason !== 'Replaced before it started'), write = can('diet:write') && d.status === 'ADMITTED'
      return (
        <div className="space-y-5 text-sm">
          {ordering && <OrderForm admissionId={admissionId} kind={ordering} one={d} onClose={() => setOrdering(null)} />}
          <div className={clsx('rounded-2xl p-4 ring-1', now?.kind === 'NBM' ? 'bg-red-50 ring-red-200' : now ? 'ring-line' : 'bg-amber-50 ring-amber-200')}>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1"><p className="text-lg font-semibold">{now ? what(now) : 'No diet ordered'}</p>{now && <p className="text-muted">Since {fmtWhen(now.startsAt)}, {now.orderedByName}{now.expectedEnd ? `. Expected until ${fmtWhen(now.expectedEnd)}` : ''}</p>}{!!now?.restrictions.length && <p className="mt-1">{now.restrictions.join(', ')}</p>}{now?.instructions && <p className="mt-1">{now.instructions}</p>}</div>
              {write && now && <Button size="sm" variant="quiet" onClick={() => void stop(now)}>Stop</Button>}
            </div>
            <div className="mt-2"><AllergyLine className="text-sm" allergies={d.patient.allergies} status={d.patient.allergyStatus} /></div>
            {d.patient.chronicConditions.length > 0 && <p className="mt-1 text-muted">Long-term conditions: {d.patient.chronicConditions.join(', ')}</p>}
          </div>
          {next.map((o) => <div key={o.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-sky-50 px-4 py-3 text-sky-900 ring-1 ring-sky-200"><span className="flex-1">From {fmtWhen(o.startsAt)}: <span className="font-semibold">{what(o)}</span>{o.instructions ? `, ${o.instructions}` : ''}</span>{write && <Button size="sm" variant="quiet" onClick={() => void stop(o)}>Cancel it</Button>}</div>)}
          {write && <div className="flex flex-wrap gap-2"><Button size="sm" variant="ghost" onClick={() => setOrdering('DIET')}>{now?.kind === 'DIET' ? 'Change the diet' : 'Order a diet'}</Button>{now?.kind !== 'NBM' && <Button size="sm" variant="ghost" onClick={() => setOrdering('NBM')}><Ban size={14} /> Nil by mouth</Button>}</div>}
          <div className="grid gap-5 lg:grid-cols-2">
            <div><h3 className="mb-2 font-semibold">Diet notes</h3>
              {write && <form className="mb-3 space-y-2" onSubmit={(e) => { e.preventDefault(); add.mutate() }}><textarea aria-label="New diet note" rows={2} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Intake, tolerance, advice given" maxLength={2000} /><Problem error={add.error} />{note.trim().length > 2 && <Button size="sm" type="submit" disabled={add.isPending}>Add the note</Button>}</form>}
              {d.notes.length === 0 ? <p className="text-muted">No notes.</p> : <ul className="space-y-3">{d.notes.map((n) => <li key={n.id}><p className="whitespace-pre-wrap">{n.text}</p><p className="text-xs text-muted">{n.authorName}, {fmtWhen(n.createdAt)}</p></li>)}</ul>}</div>
            <div><h3 className="mb-2 font-semibold">Meals</h3>{d.servings.length === 0 ? <p className="text-muted">Nothing recorded yet.</p> : <ul className="space-y-2">{d.servings.slice(0, 12).map((s) => <li key={s.id} className="flex flex-wrap items-center gap-2"><Pill className={SERVED[s.status]![1]}>{SERVED[s.status]![0]}</Pill><span>{meals[s.meal] ?? 'Meal'}, {fmtDate(s.servedOn)}</span>{s.note && <span className="text-xs text-muted">{s.note}</span>}</li>)}</ul>}
              {old.length > 0 && <><h3 className="mb-2 mt-5 font-semibold">Earlier orders</h3><ul className="space-y-2">{old.map((o) => <li key={o.id}>{what(o)}<span className="block text-xs text-muted">{fmtWhen(o.startsAt)} to {fmtWhen(o.stoppedAt)}{o.stopReason && o.stopReason !== 'Changed' ? `, ${o.stopReason}` : ''}</span></li>)}</ul></>}</div>
          </div>
        </div>
      )
    }}</Load>
  )
}

const COMMON = ['No salt', 'No sugar', 'Vegetarian', 'Jain', 'No onion or garlic', 'Egg allowed', 'No milk', 'Fluids limited']
function OrderForm({ admissionId, kind, one, onClose }: { admissionId: string; kind: 'DIET' | 'NBM'; one: One; onClose: () => void }) {
  const setup = useDietSetup(), now = one.orders.find((o) => o.state === 'NOW' && o.kind === 'DIET'), types = (setup.data?.types ?? []).filter((t) => t.active)
  const [f, setF] = useState({ dietTypeId: '', restrictions: now?.restrictions ?? [] as string[], instructions: '', from: 'NOW', startsAt: '', expectedEnd: '' })
  const save = useSave({ path: `/diet/admissions/${admissionId}/orders`, body: () => ({ kind, ...filled({ dietTypeId: f.dietTypeId, instructions: f.instructions.trim(), startsAt: f.from === 'LATER' && f.startsAt ? toIso(f.startsAt) : '', expectedEnd: f.expectedEnd ? toIso(f.expectedEnd) : '' }), ...(kind === 'DIET' ? { restrictions: f.restrictions } : {}) }), keys: ['diet'], said: kind === 'NBM' ? 'Nil by mouth ordered. The kitchen will not send a tray' : 'Diet ordered', done: onClose })
  const flip = (r: string) => setF({ ...f, restrictions: f.restrictions.includes(r) ? f.restrictions.filter((x) => x !== r) : [...f.restrictions, r] })
  return (
    <FormModal title={kind === 'NBM' ? `Nil by mouth: ${one.patient.fullName}` : `Diet for ${one.patient.fullName}`} onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={(kind === 'NBM' ? f.instructions.trim().length > 2 : !!f.dietTypeId) && (f.from === 'NOW' || !!f.startsAt)} action={kind === 'NBM' ? 'Order nil by mouth' : 'Order the diet'}>
      <AllergyLine className="text-sm" allergies={one.patient.allergies} status={one.patient.allergyStatus} />
      {kind === 'DIET' && <>
        <Field label="Diet" required><Select value={f.dietTypeId} onChange={(dietTypeId) => setF({ ...f, dietTypeId })} placeholder="Choose" options={types.map((t) => ({ value: t.id, label: t.name, hint: t.description ?? undefined }))} /></Field>
        {setup.data && types.length === 0 && <Notice>No diets are on the list yet. Add them under Diets and meal times.</Notice>}
        <Field label="Restrictions" group><div className="flex flex-wrap gap-2">{[...COMMON, ...f.restrictions.filter((r) => !COMMON.includes(r))].map((r) => <button key={r} type="button" aria-pressed={f.restrictions.includes(r)} onClick={() => flip(r)} className={clsx('min-h-10 rounded-full px-3.5 text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', f.restrictions.includes(r) ? 'bg-brand-700 font-semibold text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{r}</button>)}</div></Field>
      </>}
      <Field label={kind === 'NBM' ? 'Why' : 'Instructions for the kitchen'} required={kind === 'NBM'}><input className={inputCls} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder={kind === 'NBM' ? 'Operation at 8 am' : 'Small helpings, six times a day'} maxLength={500} /></Field>
      <Field label="From" group><Choose label="From" value={f.from} onChange={(from) => setF({ ...f, from })} options={[{ value: 'NOW', label: 'Now' }, { value: 'LATER', label: 'Later' }]} /></Field>
      <div className={clsx('grid gap-3', f.from === 'LATER' && 'sm:grid-cols-2')}>{f.from === 'LATER' && <Field label="Starts at" required><input type="datetime-local" className={inputCls} value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>}<Field label="Expected until" hint="A reminder only. It stays in force until somebody changes it."><input type="datetime-local" className={inputCls} value={f.expectedEnd} onChange={(e) => setF({ ...f, expectedEnd: e.target.value })} /></Field></div>
    </FormModal>
  )
}

// ── set-up ──
function SetupTab() { const q = useDietSetup(); return <Load q={q} what="The diets">{(s) => <SetupForm s={s} />}</Load> }
function SetupForm({ s }: { s: Setup }) {
  const [name, setName] = useState(''), [description, setDescription] = useState(''), [meals, setMeals] = useState(s.meals)
  const add = useSave<object>({ path: '/diet/types', body: (v) => v, keys: ['diet'], done: () => { setName(''); setDescription('') } }), flip = useSave<DietType>({ path: (t) => `/diet/types/${t.id}`, method: 'PATCH', body: (t) => ({ active: !t.active }), keys: ['diet'] })
  const save = useSave({ path: '/diet/meals', method: 'PUT', body: () => ({ meals: meals.map((m, i) => ({ ...m, key: m.key || `MEAL_${i + 1}_${m.time.replace(':', '')}` })) }), keys: ['diet'], said: 'Meal times saved' })
  const changed = JSON.stringify(meals) !== JSON.stringify(s.meals)
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <section><h2 className="mb-3 text-lg font-semibold">Diets</h2>
        <Problem error={add.error ?? flip.error} />
        <Table label="Diets" minWidth={360} head={['Diet', { label: '', sr: 'Actions' }]} empty={!s.types.length && <Empty action={<Button onClick={() => add.mutate({ common: true })} disabled={add.isPending}>Start with the usual ten</Button>}>No diets yet.</Empty>}>
          {s.types.map((t) => <tr key={t.id}><td className={clsx(!t.active && 'text-muted')}><span className="font-medium">{t.name}</span>{!t.active && ' (not in use)'}{t.description && <span className="block text-xs text-muted">{t.description}</span>}</td><td className="text-right"><Button size="sm" variant="quiet" disabled={flip.isPending} onClick={() => flip.mutate(t)}>{t.active ? 'Stop using' : 'Use again'}</Button></td></tr>)}
        </Table>
        <form className="mt-4 space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); add.mutate(filled({ name: name.trim(), description: description.trim() })) }}><Field label="Add a diet"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Post-operative day 1" maxLength={60} /></Field>{name.trim().length > 1 && <Field label="What is in it" hint="Written by your dietitian."><input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} /></Field>}<Button type="submit" size="sm" variant="ghost" disabled={name.trim().length < 2 || add.isPending}>Add</Button></form>
      </section>
      <section><h2 className="mb-3 text-lg font-semibold">Meal times</h2>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
          {meals.map((m, i) => <div key={i} className="flex items-center gap-2"><input aria-label={`Meal ${i + 1}, name`} className={inputCls} value={m.label} onChange={(e) => setMeals(meals.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} maxLength={40} /><input type="time" aria-label={`${m.label || `Meal ${i + 1}`}, time`} className={`${inputCls} !w-36`} value={m.time} onChange={(e) => setMeals(meals.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} /><button type="button" aria-label={`Remove ${m.label || 'this meal'}`} disabled={meals.length === 1} onClick={() => setMeals(meals.filter((_, j) => j !== i))} className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-40"><Trash2 size={16} /></button></div>)}
          <Problem error={save.error} />
          <div className="flex flex-wrap gap-2">{meals.length < 8 && <Button type="button" variant="ghost" onClick={() => setMeals([...meals, { key: '', label: '', time: '22:00' }])}>Add a meal</Button>}{changed && <Button type="submit" disabled={save.isPending || meals.some((m) => m.label.trim().length < 2 || !m.time)}>Save the meal times</Button>}</div>
        </form>
      </section>
    </div>
  )
}
