import { addDaysTo, HARM, HARM_LEVELS, INCIDENT_KINDS, istDate, type Harm, type IncidentKind } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Kpi, LineChart, RankBars } from '../../components/charts'
import { useAuth } from '../../auth'
import PatientSearch from '../../components/PatientSearch'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, rowCls, Table, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { usePaged } from '../../lib/paged'
import { fmtDate } from '../../lib/format'
import { useOlder } from '../../lib/older'
import type { PatientRow } from '../../lib/types'
import { localNow, PILL, Section, useSend, when } from '../plant/parts'

export interface Row { id: string; createdAt: string; incidentNo: string; kind: IncidentKind; nearMiss: boolean; happenedAt: string; area: string; harm: Harm; status: 'REPORTED' | 'OPEN' | 'CLOSED'; anonymous: boolean; ownerName?: string | null; openActions?: number; lateActions?: number }
interface Settings { harmWords: Partial<Record<Harm, string>>; alertMinutes: number | null; criticalMinutes: number | null; source: string }
export const useQualitySettings = () => useQuery({ queryKey: ['quality', 'settings'], queryFn: () => api<Settings>('/quality/settings'), staleTime: 300_000 })
/** The hospital's words for a level of harm, or ours. */
export const useHarm = () => { const s = useQualitySettings().data?.harmWords ?? {}; return (h: Harm) => s[h] || HARM[h].label }
const STATUS = { REPORTED: ['New', PILL.warn], OPEN: ['Being looked into', PILL.info], CLOSED: ['Closed', PILL.good] } as const
const Status = ({ s }: { s: Row['status'] }) => <Pill className={STATUS[s][1]}>{STATUS[s][0]}</Pill>
const HarmPill = ({ h, near }: { h: Harm; near?: boolean }) => { const say = useHarm(); return <Pill className={h === 'SEVERE' || h === 'DEATH' ? PILL.bad : h === 'MODERATE' ? PILL.warn : PILL.plain}>{near ? 'Near miss' : say(h)}</Pill> }
export interface Person { id: string; name: string | null; roles: string[] }
export const usePeople = (on = true) => useQuery({ queryKey: ['staff-directory'], queryFn: () => api<Person[]>('/staff-directory'), enabled: on })
export const PersonSelect = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => { const q = usePeople(); return <Select ariaLabel={label} value={value} onChange={onChange} placeholder={q.isLoading ? 'Loading…' : 'Choose a person'} options={(q.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Without a name' }))} /> }

function HarmChoice({ value, onChange, disabled }: { value: Harm | ''; onChange: (h: Harm) => void; disabled?: boolean }) {
  const say = useHarm()
  return <div role="radiogroup" aria-label="Harm" className="grid gap-2 sm:grid-cols-2">{HARM_LEVELS.map((h) => <button key={h} type="button" role="radio" aria-checked={value === h} disabled={disabled && h !== 'NONE'} onClick={() => onChange(h)} className={`rounded-xl px-3 py-2 text-left text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-40 ${value === h ? 'bg-brand-50 ring-brand-500' : 'ring-line hover:bg-surface'}`}><b className="block font-semibold">{say(h)}</b><span className="text-xs text-muted">{HARM[h].hint}</span></button>)}</div>
}

/** What, where, when and how bad: the rest is for whoever looks into it. */
export function ReportForm({ onClose }: { onClose: () => void }) {
  const { can, hasFeature } = useAuth()
  const [f, setF] = useState({ kind: '' as IncidentKind | '', at: localNow(), area: '', description: '', actionTaken: '', harm: '' as Harm | '', nearMiss: false, anonymous: false }), [patient, setPatient] = useState<PatientRow | null>(null), [sent, setSent] = useState<{ incidentNo: string; anonymous: boolean } | null>(null)
  const save = useSend<{ incidentNo: string; anonymous: boolean }>('quality', { done: setSent })
  // Where the event has a paper of its own in another module, that comes first; the quality team sees it there.
  const there = f.kind === 'BLOOD' && hasFeature('blood_bank') ? 'the ward records a transfusion reaction on the bag, under Blood bank' : f.kind === 'DEVICE' && hasFeature('equipment') ? 'harm caused by a device is recorded under Equipment, Incidents' : f.kind === 'WASTE' && hasFeature('waste') ? 'accidents with waste are recorded under Biomedical waste, Accidents' : null
  if (sent) return <Modal title="Thank you" onClose={onClose} dirty={false}><div className="space-y-4 text-sm"><p>The report is in, as <b className="font-semibold">{sent.incidentNo}</b>. {sent.anonymous ? 'It does not say who sent it, so write the number down if you want to ask about it.' : 'You can see how far it is under My reports.'}</p><Button className="w-full" onClick={onClose}>Done</Button></div></Modal>
  return (
    <Modal title="Report an incident" onClose={onClose} size="lg" dirty={!!(f.kind || f.description || f.area)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/quality/incidents', body: { kind: f.kind, happenedAt: new Date(f.at).toISOString(), area: f.area, description: f.description, harm: f.harm, nearMiss: f.nearMiss, anonymous: f.anonymous, ...(f.actionTaken.trim() ? { actionTaken: f.actionTaken } : {}), ...(patient && f.kind !== 'SHARPS' ? { patientId: patient.id } : {}) } }) }}>
      <p className="text-sm text-muted">This is to make care safer, not to blame. If a patient needs help now, see to that first.</p>
      <div className="grid gap-3 sm:grid-cols-3"><Field label="What kind" required><Select ariaLabel="What kind" value={f.kind} placeholder="Choose" onChange={(kind) => setF({ ...f, kind })} options={(Object.keys(INCIDENT_KINDS) as IncidentKind[]).map((value) => ({ value, label: INCIDENT_KINDS[value] }))} /></Field>
        <Field label="Where" required><input className={inputCls} maxLength={80} placeholder="Ward 2, bathroom" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></Field><Field label="When" required><input type="datetime-local" className={inputCls} max={localNow()} value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field></div>
      {there && <Notice title="Is it written down there already?"><p>In this hospital {there}. If it is there, you need not report it again: the quality team sees it.</p></Notice>}
      <Field label="What happened" required hint={f.kind === 'SHARPS' ? 'Do not name who was hurt. Tests and treatment belong in the staff health file.' : 'Facts in the order they happened. Colleagues need not be named.'}><textarea className={inputCls} rows={4} maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.nearMiss} onChange={(e) => setF({ ...f, nearMiss: e.target.checked, harm: e.target.checked ? 'NONE' : f.harm })} />A near miss: it was caught before it reached anybody</label>
      <Field label="Harm" required group><HarmChoice value={f.harm} disabled={f.nearMiss} onChange={(harm) => setF({ ...f, harm })} /></Field>
      <Field label="What was done at once"><input className={inputCls} maxLength={1000} value={f.actionTaken} onChange={(e) => setF({ ...f, actionTaken: e.target.value })} /></Field>
      {f.kind !== 'SHARPS' && can('patients:read') && <Field label="Patient, if there was one"><PatientSearch value={patient} onChange={setPatient} /></Field>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.anonymous} onChange={(e) => setF({ ...f, anonymous: e.target.checked })} /><span>Send without my name<span className="block text-xs text-muted">Neither the report nor the audit trail keeps who sent it. Nobody can then ask you back.</span></span></label>
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={!f.kind || !f.harm || f.area.trim().length < 2 || f.description.trim().length < 5 || !f.at || save.isPending}>{save.isPending ? 'Sending…' : 'Send the report'}</Button>
    </form></Modal>
  )
}

const Rows = ({ rows, label, empty, onOpen, owner }: { rows: Row[]; label: string; empty: string; onOpen: (id: string) => void; owner?: boolean }) => (
  <Table label={label} minWidth={owner ? 820 : 640} head={['Number', 'What', 'Where', 'When', 'Harm', 'Status', ...(owner ? ['Looked into by'] : [])]} empty={rows.length === 0 && <Empty>{empty}</Empty>}>{rows.map((r) => (
    <tr key={r.id} className={rowCls} onClick={() => onOpen(r.id)}><td><button type="button" className="whitespace-nowrap font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-300" onClick={(e) => { e.stopPropagation(); onOpen(r.id) }}>{r.incidentNo}</button></td><td>{INCIDENT_KINDS[r.kind]}</td><td>{r.area}</td><td className="whitespace-nowrap">{when(r.happenedAt)}</td><td><HarmPill h={r.harm} near={r.nearMiss} /></td><td><Status s={r.status} />{!!r.openActions && <p className={`mt-1 text-xs ${r.lateActions ? 'font-semibold text-red-600' : 'text-muted'}`}>{r.openActions} action{r.openActions === 1 ? '' : 's'} open{r.lateActions ? `, ${r.lateActions} late` : ''}</p>}</td>{owner && <td>{r.ownerName ?? '-'}</td>}</tr>))}</Table>
)

export function Mine({ onOpen }: { onOpen: (id: string) => void }) {
  const q = usePaged<Row, { toLookInto: Row[] }>(['quality', 'mine'], '/quality/incidents/mine')
  return <Load q={q} what="Your reports">{(d) => <div className="space-y-6">
    {d.toLookInto.length > 0 && <section><h2 className="mb-2 font-semibold">For you to look into</h2><Rows label="For you to look into" rows={d.toLookInto} empty="" onOpen={onOpen} /></section>}
    <section><h2 className="mb-2 font-semibold">Reported by you</h2><Rows label="Reported by you" rows={d.rows} empty="Nothing under your name. Anybody on the staff can report what went wrong or nearly did; it takes a minute." onOpen={onOpen} />{q.pager}</section>
  </div>}</Load>
}

interface There { sourceKind: string; sourceId: string; ref: string; label: string; happenedAt: string; area: string; href: string }
function TakeUp({ r, onClose }: { r: There; onClose: () => void }) {
  const [harm, setHarm] = useState<Harm | ''>(''), save = useSend<Row>('quality', { said: (x) => `Taken up as ${x.incidentNo}`, done: onClose })
  return <Modal title={`${r.label} ${r.ref}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/quality/incidents/take-up', body: { sourceKind: r.sourceKind, sourceId: r.sourceId, harm } }) }}><p className="text-sm text-muted">What happened stays written where it is and is linked from here. Only the harm is asked.</p><Field label="Harm" required group><HarmChoice value={harm} onChange={setHarm} /></Field><Problem error={save.error} /><Button type="submit" className="w-full" disabled={!harm || save.isPending}>{save.isPending ? 'Saving…' : 'Take it up'}</Button></form></Modal>
}
function Elsewhere() {
  const { can } = useAuth(), q = useQuery({ queryKey: ['quality', 'elsewhere'], queryFn: () => api<There[]>('/quality/incidents/elsewhere') }), [take, setTake] = useState<There | null>(null)
  if (!q.data?.length) return q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="Records of other modules" /> : null
  return (
    <Section title="Recorded in other modules, not taken up here"><ul className="divide-y divide-line text-sm">{q.data.map((r) => <li key={r.sourceId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"><span className="mr-auto"><Link to={r.href} className="font-semibold text-brand-700 hover:underline">{r.label} {r.ref}</Link><span className="text-muted"> · {fmtDate(r.happenedAt)}</span></span>{can('quality:write') && <Button size="sm" variant="ghost" onClick={() => setTake(r)}>Take up</Button>}</li>)}</ul>{take && <TakeUp r={take} onClose={() => setTake(null)} />}</Section>
  )
}

interface Moves { counts: Partial<Record<Row['status'], number>>; months: { month: string; total: number; harmed: number; nearMisses: number }[]; kinds: Partial<Record<IncidentKind, number>>; harm: Partial<Record<Harm, number>>; areas: { area: string; count: number }[]; needleSticks: { month: string; count: number }[] | null }
function Trends() {
  const q = useQuery({ queryKey: ['quality', 'moves'], queryFn: () => api<Moves>('/quality/incidents/summary?months=12') }), say = useHarm(), label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })
  return <Load q={q} what="The last twelve months">{(d) => { const all = d.months.reduce((a, m) => a + m.total, 0); return all === 0 ? <Empty>No incident in the last twelve months. That can also mean that nobody reports them.</Empty> : (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="By month"><LineChart labels={d.months.map((m) => label(m.month))} series={[{ name: 'Reported', values: d.months.map((m) => m.total) }, { name: 'With harm', values: d.months.map((m) => m.harmed), dashed: true }]} height={180} area={false} /><p className="text-xs text-muted">The solid line is all incidents, the broken one those with harm.{d.needleSticks && ` Needle-stick injuries in the waste register: ${d.needleSticks.reduce((a, s) => a + s.count, 0)}.`}</p></Section>
      <Section title="What"><RankBars items={(Object.entries(d.kinds) as [IncidentKind, number][]).sort((a, b) => b[1] - a[1]).map(([k, value]) => ({ label: INCIDENT_KINDS[k], value }))} /></Section>
      <Section title="Harm"><RankBars items={HARM_LEVELS.filter((h) => d.harm[h]).map((h) => ({ label: say(h), value: d.harm[h]! }))} /></Section>
      <Section title="Where"><RankBars items={d.areas.map((a) => ({ label: a.area, value: a.count }))} /></Section>
    </div>) }}</Load>
}

export function Incidents({ onOpen }: { onOpen: (id: string) => void }) {
  const { can } = useAuth(), [params, setParams] = useSearchParams(), [view, setView] = useState<'list' | 'trends'>('list'), [setting, setSetting] = useState(false), say = useHarm()
  const status = params.get('status') ?? 'ALL', kind = params.get('kind') ?? '', harm = params.get('harm') ?? '', put = (k: string, v: string) => { const p = new URLSearchParams(params); p.set('tab', 'incidents'); if (v && v !== 'ALL') p.set(k, v); else p.delete(k); setParams(p, { replace: true }) }
  const counts = useQuery({ queryKey: ['quality', 'moves'], queryFn: () => api<Moves>('/quality/incidents/summary?months=12') })
  const qs = new URLSearchParams({ status, ...(kind ? { kind } : {}), ...(harm ? { harm } : {}) }), q = useOlder<Row>(['quality', 'incidents', qs.toString()], `/quality/incidents?${qs}`, 100)
  const c = counts.data?.counts
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-3">{([['REPORTED', 'New, nobody looks into it yet'], ['OPEN', 'Being looked into'], ['CLOSED', 'Closed']] as const).map(([k, l]) => <Kpi key={k} label={l} value={c ? c[k] ?? 0 : '…'} tone={k === 'REPORTED' && c?.REPORTED ? 'warn' : 'plain'} onClick={() => { setView('list'); put('status', k) }} />)}</div>
      <Toolbar>
        <Select className="!w-44" ariaLabel="Status" value={status} onChange={(v) => put('status', v)} options={[{ value: 'ALL', label: 'Every status' }, { value: 'REPORTED', label: 'New' }, { value: 'OPEN', label: 'Being looked into' }, { value: 'CLOSED', label: 'Closed' }]} />
        <Select className="!w-56" ariaLabel="Kind" value={kind} onChange={(v) => put('kind', v)} options={[{ value: '', label: 'Every kind' }, ...(Object.keys(INCIDENT_KINDS) as IncidentKind[]).map((value) => ({ value, label: INCIDENT_KINDS[value] }))]} />
        <Select className="!w-44" ariaLabel="Harm" value={harm} onChange={(v) => put('harm', v)} options={[{ value: '', label: 'Any harm' }, ...HARM_LEVELS.map((value) => ({ value, label: say(value) }))]} />
        <span className="mr-auto" /><Button variant="ghost" onClick={() => setView(view === 'list' ? 'trends' : 'list')}>{view === 'list' ? 'Trends' : 'Back to the list'}</Button>{can('quality:write') && <Button variant="ghost" onClick={() => setSetting(true)}>Settings</Button>}
      </Toolbar>
      {view === 'trends' ? <Trends /> : <><Elsewhere />{q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The incidents" /> : <><Rows label="Incidents" rows={q.data ?? []} empty="No incident here." onOpen={onOpen} owner />{q.older}</>}</>}
      {setting && <SettingsForm onClose={() => setSetting(false)} />}
    </div>
  )
}

export function SettingsForm({ onClose }: { onClose: () => void }) {
  const q = useQualitySettings()
  return <Modal title="Words and times" onClose={onClose} size="lg"><Load q={q} what="The settings">{(s) => <SettingsBody s={s} onClose={onClose} />}</Load></Modal>
}
function SettingsBody({ s, onClose }: { s: Settings; onClose: () => void }) {
  const [w, setW] = useState(s.harmWords), [alert, setAlert] = useState(s.alertMinutes?.toString() ?? ''), save = useSend('quality', { said: 'Saved', done: onClose })
  return <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/quality/settings', method: 'PUT', body: { harmWords: Object.fromEntries(Object.entries(w).filter(([, v]) => v?.trim())), alertMinutes: alert ? Number(alert) : null, criticalMinutes: null } }) }}>
    <p className="text-sm text-muted">The five levels of harm stay; you can put your hospital's own words in their place. Names of the levels: {s.source}.</p>
    <div className="grid gap-3 sm:grid-cols-2">{HARM_LEVELS.map((h) => <Field key={h} label={HARM[h].label}><input className={inputCls} maxLength={120} placeholder={HARM[h].label} value={w[h] ?? ''} onChange={(e) => setW({ ...w, [h]: e.target.value })} /></Field>)}</div>
    <Field label="An early-warning alert should be answered within (minutes)" hint="For the indicator. Empty: the ward's reminder interval."><input className={inputCls} inputMode="numeric" value={alert} onChange={(e) => setAlert(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
    <Problem error={save.error} /><Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></form>
}

export interface Action { id: string; taskId: string; title: string; status: 'OPEN' | 'DONE' | 'CANCELLED'; dueAt: string | null; assignedTo: string | null; late: boolean }
export const Actions = ({ rows }: { rows: Action[] }) => rows.length === 0 ? <p className="text-sm text-muted">No actions yet.</p> : <ul className="divide-y divide-line rounded-xl text-sm ring-1 ring-line">{rows.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"><span className="mr-auto min-w-40">{a.title}<span className="block text-xs text-muted">{a.assignedTo ?? 'Nobody'}{a.dueAt && `, by ${fmtDate(a.dueAt)}`}</span></span><Pill className={a.status === 'DONE' ? PILL.good : a.status === 'CANCELLED' ? PILL.plain : a.late ? PILL.bad : PILL.info}>{a.status === 'DONE' ? 'Done' : a.status === 'CANCELLED' ? 'Dropped' : a.late ? 'Late' : 'To do'}</Pill></li>)}</ul>
export function ActionForm({ path, onDone }: { path: string; onDone: () => void }) {
  const [f, setF] = useState({ title: '', assignedTo: '', dueOn: addDaysTo(istDate(), 7) }), save = useSend('quality', { said: 'Action given out as a task', done: onDone })
  return <form className="space-y-3 rounded-xl bg-surface p-3 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); save.mutate({ path, body: f }) }}>
    <Field label="What has to be done" required hint="The person sees only this sentence in Tasks, not the incident."><input autoFocus className={inputCls} maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <div className="grid gap-3 sm:grid-cols-2"><Field label="Who" required><PersonSelect label="Who" value={f.assignedTo} onChange={(assignedTo) => setF({ ...f, assignedTo })} /></Field><Field label="By" required><input type="date" className={inputCls} min={istDate()} value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} /></Field></div>
    <Problem error={save.error} /><div className="flex justify-end gap-2"><Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button><Button type="submit" size="sm" disabled={f.title.trim().length < 3 || !f.assignedTo || !f.dueOn || save.isPending}>{save.isPending ? 'Saving…' : 'Give it out'}</Button></div></form>
}

interface Whole extends Row {
  description: string; actionTaken: string | null; reportedHarm: Harm; whole: boolean; mine: boolean; patient?: { id: string; fullName: string; patientNo: string } | null; reportedByName?: string | null; ownerId?: string | null; triagedByName?: string | null; cause?: string | null; closedByName?: string | null; closedAt?: string | null
  source?: { label: string; href: string } | null; notes?: { id: string; kind: keyof typeof NOTE; text: string; at: string; by: string | null }[]; actions?: Action[]; mayWrite?: boolean; mayTriage?: boolean; mayReopen?: boolean; closing?: { stop: string | null } | null
}
const NOTE = { TRIAGE: 'Given to somebody', NOTE: 'Note', CAUSE: 'Cause', ACTION: 'Action', CLOSED: 'Closed', REOPENED: 'Reopened' }

/** One incident from the report to the end. */
export function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['quality', 'incident', id], queryFn: () => api<Whole>(`/quality/incidents/${id}`) })
  return <Modal title={q.data ? `${q.data.incidentNo}: ${INCIDENT_KINDS[q.data.kind]}` : 'Incident'} onClose={onClose} size="xl"><Load q={q} what="The incident">{(d) => <Body d={d} />}</Load></Modal>
}
function Body({ d }: { d: Whole }) {
  const say = useHarm(), at = `/quality/incidents/${d.id}`
  const [act, setAct] = useState<'triage' | 'note' | 'cause' | 'action' | 'close' | 'reopen' | null>(null), [text, setText] = useState(''), [harm, setHarm] = useState<Harm>(d.harm), [owner, setOwner] = useState(d.ownerId ?? '')
  const save = useSend('quality', { said: 'Saved', done: () => { setAct(null); setText('') } }), start = (a: typeof act) => { save.reset(); setText(a === 'cause' ? d.cause ?? '' : ''); setAct(a) }
  const send = () => save.mutate(act === 'triage' ? { path: `${at}/triage`, body: { harm, ownerId: owner, note: text } } : act === 'close' || act === 'reopen' ? { path: `${at}/${act}`, body: { note: text } } : { path: `${at}/notes`, body: { text, cause: act === 'cause' } })
  const ask = { triage: 'What to look at', note: 'Note', cause: 'The cause that was found', close: 'What was decided', reopen: 'Why it is opened again', action: '' }
  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap gap-2"><Status s={d.status} /><HarmPill h={d.harm} near={d.nearMiss} />{d.anonymous && d.whole && <Pill className={PILL.plain}>Without a name</Pill>}</div>
      <p className="whitespace-pre-line rounded-xl bg-surface p-3 ring-1 ring-line">{d.description}</p>
      <dl className="grid gap-3 sm:grid-cols-3"><Fact label="When">{when(d.happenedAt)}</Fact><Fact label="Where">{d.area}</Fact><Fact label="Reported">{when(d.createdAt)}{d.reportedByName && `, ${d.reportedByName}`}</Fact>{d.actionTaken && <Fact label="Done at once">{d.actionTaken}</Fact>}{d.harm !== d.reportedHarm && <Fact label="Harm as reported">{say(d.reportedHarm)}</Fact>}
        {d.patient && <Fact label="Patient"><Link className="font-semibold text-brand-700 hover:underline" to={`/patients/${d.patient.id}`}>{d.patient.fullName}</Link>, {d.patient.patientNo}</Fact>}{d.source && <Fact label="Written down in"><Link className="font-semibold text-brand-700 hover:underline" to={d.source.href}>{d.source.label}</Link></Fact>}{d.ownerName && <Fact label="Looked into by">{d.ownerName}</Fact>}{d.closedByName && <Fact label="Closed by">{d.closedByName}, {when(d.closedAt)}</Fact>}</dl>
      {!d.whole ? <p className="text-muted">You reported this. What is found is seen only by those who look into it.</p> : <>
        {d.cause && <div><h3 className="mb-1 font-semibold">Cause</h3><p className="whitespace-pre-line">{d.cause}</p></div>}
        <div><h3 className="mb-1.5 font-semibold">Actions</h3><Actions rows={d.actions ?? []} /></div>
        {act === 'action' ? <ActionForm path={`${at}/actions`} onDone={() => setAct(null)} /> : act ? (
          <form className="space-y-3 rounded-xl bg-surface p-3 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); send() }}>
            {act === 'triage' && <><Field label="Who looks into it" required><PersonSelect label="Who looks into it" value={owner} onChange={setOwner} /></Field><Field label="Harm" group><HarmChoice value={harm} onChange={setHarm} /></Field></>}
            <Field label={ask[act]} required><textarea autoFocus className={inputCls} rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Problem error={save.error} /><div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setAct(null)}>Cancel</Button><Button type="submit" disabled={text.trim().length < (act === 'close' || act === 'reopen' ? 5 : 3) || (act === 'triage' && !owner) || save.isPending}>{save.isPending ? 'Saving…' : act === 'close' ? 'Close the incident' : act === 'reopen' ? 'Open it again' : 'Save'}</Button></div>
          </form>
        ) : <div className="flex flex-wrap gap-2">
          {d.mayTriage && <Button variant={d.status === 'REPORTED' ? 'primary' : 'ghost'} onClick={() => start('triage')}>{d.status === 'REPORTED' ? 'Say who looks into it' : 'Give it to somebody else'}</Button>}
          {d.mayWrite && d.status === 'OPEN' && <><Button variant="ghost" onClick={() => start('note')}>Add a note</Button><Button variant="ghost" onClick={() => start('cause')}>{d.cause ? 'Change the cause' : 'Write the cause'}</Button><Button variant="ghost" onClick={() => start('action')}>Add an action</Button></>}
          {d.closing && !d.closing.stop && <Button onClick={() => start('close')}>Close it</Button>}{d.mayReopen && <Button variant="ghost" onClick={() => start('reopen')}>Open it again</Button>}
        </div>}
        {d.closing?.stop && <p className="text-muted">You cannot close it: {d.closing.stop.charAt(0).toLowerCase()}{d.closing.stop.slice(1)}</p>}
        <div><h3 className="mb-1.5 font-semibold">What was done</h3>{d.notes?.length ? <ol className="space-y-3 border-l-2 border-line pl-4">{d.notes.map((n) => <li key={n.id}><p className="font-medium">{NOTE[n.kind]}</p><p className="whitespace-pre-line">{n.text}</p><p className="text-xs text-muted">{n.by}, {when(n.at)}</p></li>)}</ol> : <p className="text-muted">Nothing yet.</p>}</div>
      </>}
    </div>
  )
}
