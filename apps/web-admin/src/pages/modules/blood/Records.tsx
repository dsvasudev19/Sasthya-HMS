import { useQuery } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../../auth'
import Select from '../../../components/Select'
import { Empty, Load, Notice, Pill, Problem } from '../../../components/States'
import { Button, Fact, Field, inputCls, Modal, rowCls, Table, Toolbar } from '../../../components/ui'
import { api, downloadFile } from '../../../lib/api'
import { usePaged } from '../../../lib/paged'
import { rupees } from '../../../lib/format'
import { filled, fmtDate, fmtWhen, FormModal, opts, useSave, Choose } from '../kit'
import { Group, useSetup, type Setup } from './shared'

// ── reactions ──
interface Reaction { id: string; onsetAt: string; symptoms: string[]; otherSymptom: string | null; actionTaken: string; vitalsBefore: Record<string, number>; vitalsAfter: Record<string, number>; notedAt: string; notedByName: string | null; nature: string | null; outcome: string | null; imputability: string | null; clericalCheck: string | null; investigations: Record<string, string> | null; reviewNote: string | null; reviewedAt: string | null; reviewedByName: string | null; reportedOn: string | null; programmeRef: string | null; patient: { id: string; fullName: string; patientNo: string }; issue: { component: string; startedAt: string | null; volumeMl: number | null; unit: { unitNo: string; abo: string; rh: string } } }
const SIGN: Record<string, string> = { temperatureC: 'Temp', pulse: 'Pulse', systolic: 'BP upper', diastolic: 'BP lower', respRate: 'Breaths', spo2: 'SpO₂' }
const signs = (v: Record<string, number>) => Object.entries(v).map(([k, n]) => `${SIGN[k] ?? k} ${n}`).join(', ') || 'Not taken'
export function Reactions() {
  const setup = useSetup(), lists = setup.data?.lists, [open, setOpen] = useState<Reaction | null>(null)
  const q = usePaged<Reaction>(['blood', 'reactions'], '/blood/reactions')
  const words = Object.assign({}, ...Object.values(lists?.symptoms ?? {})) as Record<string, string>, noticed = (r: Reaction) => [...r.symptoms.map((s) => words[s] ?? s), r.otherSymptom].filter(Boolean).join(', ')
  return (
    <>
      <Load q={q} what="The reactions">{({ rows }) => (
        <Table label="Transfusion reactions" minWidth={740} head={['Patient', 'Bag', 'Began', 'Noticed', 'State']} empty={!rows.length && <Empty>No reaction has been reported.</Empty>}>
          {rows.map((r) => <tr key={r.id} className={rowCls} onClick={() => setOpen(r)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(r) }}>{r.patient.fullName}</button><span className="block text-xs text-muted">{r.patient.patientNo}</span></td><td>{r.issue.unit.unitNo} <Group abo={r.issue.unit.abo} rh={r.issue.unit.rh} /><span className="block text-xs text-muted">{lists?.components[r.issue.component]}</span></td><td className="whitespace-nowrap">{fmtWhen(r.onsetAt)}</td><td className="max-w-72">{noticed(r)}</td><td>{r.reviewedAt ? <><Pill className="bg-emerald-100 text-emerald-800">Reviewed</Pill><span className="mt-1 block text-xs text-muted">{lists?.nature[r.nature!]}</span></> : <Pill className="bg-amber-100 text-amber-800">To review</Pill>}</td></tr>)}
        </Table>
      )}</Load>
      {q.pager}
      {open && lists && <Review r={open} noticed={noticed(open)} lists={lists} onClose={() => setOpen(null)} />}
    </>
  )
}
const WORKUP = ['Repeat group, before and after', 'Repeat cross-match', 'Direct antiglobulin test', 'Antibody screen', 'Haemolysis in plasma or urine', 'Culture of the bag', 'Culture of the patient’s blood']
function Review({ r, noticed, lists, onClose }: { r: Reaction; noticed: string; lists: Setup['lists']; onClose: () => void }) {
  const { can } = useAuth()
  const [f, setF] = useState({ nature: r.nature ?? '', outcome: r.outcome ?? '', imputability: r.imputability ?? '', clericalCheck: r.clericalCheck ?? '', note: r.reviewNote ?? '', reportedOn: r.reportedOn ?? '', programmeRef: r.programmeRef ?? '' }), [w, setW] = useState<Record<string, string>>(r.investigations ?? {})
  const save = useSave({ path: `/blood/reactions/${r.id}/review`, body: () => ({ ...filled(f), investigations: filled(w) }), keys: ['blood', 'inbox'], said: 'Review saved', done: onClose })
  const facts = <dl className="grid grid-cols-2 gap-4 rounded-xl bg-surface p-4 sm:grid-cols-3"><Fact label="Bag">{r.issue.unit.unitNo}, {lists.components[r.issue.component]}</Fact><Fact label="Began">{fmtWhen(r.onsetAt)}{r.issue.volumeMl !== null ? ` after ${r.issue.volumeMl} ml` : ''}</Fact><Fact label="Reported by">{r.notedByName}, {fmtWhen(r.notedAt)}</Fact><Fact label="Noticed">{noticed}</Fact><Fact label="Before">{signs(r.vitalsBefore)}</Fact><Fact label="After">{signs(r.vitalsAfter)}</Fact><div className="col-span-full"><Fact label="What was done">{r.actionTaken}</Fact></div></dl>
  if (!can('blood:release')) return <Modal title={`Reaction: ${r.patient.fullName}`} size="lg" onClose={onClose}>{facts}{r.reviewedAt && <p className="mt-4 text-sm">{lists.nature[r.nature!]}. {lists.outcome[r.outcome!]}. Reviewed by {r.reviewedByName}.</p>}</Modal>
  return (
    <FormModal title={`Reaction: ${r.patient.fullName}`} size="xl" onClose={onClose} onSubmit={() => save.mutate()} save={save} ready={!!f.nature && !!f.outcome && !!f.imputability && f.clericalCheck.trim().length > 1} action="Save the review">
      {facts}
      <Field label="Check of names, numbers and papers" required><input className={inputCls} value={f.clericalCheck} onChange={(e) => setF({ ...f, clericalCheck: e.target.value })} placeholder="No error found" maxLength={300} /></Field>
      <fieldset><legend className="mb-2 font-semibold">Investigations</legend><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{WORKUP.map((k) => <Field key={k} label={k}><input className={inputCls} value={w[k] ?? ''} onChange={(e) => setW({ ...w, [k]: e.target.value })} maxLength={200} /></Field>)}</div></fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Kind of reaction" required><Select value={f.nature} onChange={(nature) => setF({ ...f, nature })} placeholder="Choose" options={opts(lists.nature)} /></Field>
        <Field label="Outcome" required><Select value={f.outcome} onChange={(outcome) => setF({ ...f, outcome })} placeholder="Choose" options={opts(lists.outcome)} /></Field>
        <Field label="Caused by the transfusion?" required><Select value={f.imputability} onChange={(imputability) => setF({ ...f, imputability })} placeholder="Choose" options={opts(lists.imputability)} /></Field>
        <Field label="Reported to the haemovigilance programme on"><input type="date" className={inputCls} value={f.reportedOn} onChange={(e) => setF({ ...f, reportedOn: e.target.value })} /></Field>
        <Field label="Their reference"><input className={inputCls} value={f.programmeRef} onChange={(e) => setF({ ...f, programmeRef: e.target.value })} maxLength={60} /></Field>
      </div>
      <Field label="Advice for later transfusions"><textarea rows={2} className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} /></Field>
    </FormModal>
  )
}

// ── registers ──
export function Registers() {
  const { can } = useAuth(), setup = useSetup(), names = Object.fromEntries(Object.entries(setup.data?.lists.registers ?? {}).filter(([k]) => k !== 'master' || can('blood:results')))
  const [f, setF] = useState({ name: 'issues', from: `${istDate().slice(0, 7)}-01`, to: istDate() }), [bad, setBad] = useState<Error | null>(null), [busy, setBusy] = useState(false)
  const url = `/blood/registers/${f.name}?from=${f.from}&to=${f.to}`
  const q = usePaged<(string | number | null)[], { header: string[] }>(['blood', 'register', f.name], `/blood/registers/${f.name}`, { from: f.from, to: f.to }, { enabled: !!f.from && !!f.to })
  return (
    <div>
      <Toolbar>
        <div className="w-72"><Select ariaLabel="Register" value={f.name} onChange={(name) => setF({ ...f, name })} options={opts(names)} /></div>
        <label className="flex items-center gap-2 text-sm text-muted">From <input type="date" className={`${inputCls} !w-40`} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="flex items-center gap-2 text-sm text-muted">to <input type="date" className={`${inputCls} !w-40`} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <Button variant="ghost" disabled={busy || !q.data?.rows.length} onClick={() => { setBusy(true); setBad(null); downloadFile(`${url}&format=csv`, `blood-${f.name}-${f.from}-${f.to}.csv`).catch(setBad).finally(() => setBusy(false)) }}><Download size={16} /> Download</Button>
      </Toolbar>
      <Problem error={bad} />
      <Load q={q} what="This register">{(t) => <Table label={names[f.name] ?? 'Register'} dense minWidth={t.header.length * 120} head={t.header} empty={!t.rows.length && <Empty>Nothing in these days.</Empty>}>{t.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="whitespace-nowrap">{c ?? ''}</td>)}</tr>)}</Table>}</Load>
      {q.pager}
    </div>
  )
}

// ── set-up ──
export interface PriceItem { id: string; name: string; pricePaise: number; active: boolean }
export const usePrices = () => useQuery({ queryKey: ['price-list'], queryFn: () => api<{ items: PriceItem[] }>('/price-list') })
export const priceOptions = (items: PriceItem[] | undefined, none = 'No charge') => [{ value: '', label: none }, ...(items ?? []).filter((i) => i.active).map((i) => ({ value: i.id, label: i.name, hint: rupees(i.pricePaise) }))]
export function CentreForm({ setup }: { setup: Setup }) {
  const c = setup.centre, prices = usePrices()
  const [f, setF] = useState({ kind: c?.kind ?? 'STORAGE' as string, name: c?.name ?? '', licenceNo: c?.licenceNo ?? '', licenceValidUntil: c?.licenceValidUntil ?? '', motherCentre: c?.motherCentre ?? '', sampleHours: String(c?.sampleHours ?? 72) }), [fees, setFees] = useState<Record<string, string>>(c?.fees ?? {})
  const save = useSave({ path: '/blood/setup', method: 'PUT', body: () => ({ ...filled(f), sampleHours: Number(f.sampleHours), fees: filled(fees) }), keys: ['blood'], said: 'Saved' })
  const licensed = f.kind === 'LICENSED'
  return (
    <form className="max-w-3xl space-y-5 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <Field label="What this hospital has" group><Choose label="What this hospital has" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'STORAGE', label: 'A storage centre' }, { value: 'LICENSED', label: 'A licensed blood centre' }]} /></Field>
      <p className="text-muted">{licensed ? 'It may take blood from donors, test it and make components. Without a valid licence that is not allowed.' : 'It keeps blood that a licensed centre has collected and tested, and gives it to its own patients.'}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} /></Field>
        <Field label={licensed ? 'Supplier, when you run short' : 'Licensed centre that supplies you'} required={!licensed}><input className={inputCls} value={f.motherCentre} onChange={(e) => setF({ ...f, motherCentre: e.target.value })} maxLength={120} /></Field>
        <Field label={licensed ? 'Licence number' : 'Approval number'} required={licensed}><input className={inputCls} value={f.licenceNo} onChange={(e) => setF({ ...f, licenceNo: e.target.value })} maxLength={60} /></Field>
        <Field label="Valid until"><input type="date" className={inputCls} value={f.licenceValidUntil} onChange={(e) => setF({ ...f, licenceValidUntil: e.target.value })} /></Field>
        <Field label="A patient’s sample can be used for, hours" hint="72 at the most. Your medical officer decides."><input className={inputCls} inputMode="numeric" value={f.sampleHours} onChange={(e) => setF({ ...f, sampleHours: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      <fieldset><legend className="mb-1 font-semibold">What a unit costs</legend><p className="mb-3 text-muted">Items from the price list. The charge is made when a bag is sent, and taken off when it comes back unused.</p><div className="grid gap-3 sm:grid-cols-2">{Object.entries(setup.lists.components).map(([k, label]) => <Field key={k} label={label}><Select value={fees[k] ?? ''} onChange={(v) => setFees({ ...fees, [k]: v })} options={priceOptions(prices.data?.items)} /></Field>)}</div></fieldset>
      {prices.error && <Notice>The price list could not be loaded, so charges cannot be chosen now.</Notice>}
      <Problem error={save.error} />
      <div className="flex items-center gap-3"><Button type="submit" disabled={save.isPending || f.name.trim().length < 2}>{save.isPending ? 'Please wait…' : 'Save'}</Button>{c?.licenceValidUntil && c.licenceValidUntil < istDate() && <span className="font-medium text-red-700">The licence ended on {fmtDate(c.licenceValidUntil)}.</span>}</div>
    </form>
  )
}
