import { istDate, WASTE_ACCIDENTS, WASTE_CATEGORIES, WASTE_COLOURS, type WasteCategory, type WasteColour } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Plus, Printer } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem, Tabs } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, numCls, PageHeader, RowMenu, Table, toast, Toolbar } from '../../components/ui'
import { api, printPdf } from '../../lib/api'
import { usePaged } from '../../lib/paged'
import { fmtDate, fmtTime } from '../../lib/format'
import { useOlder } from '../../lib/older'
import { CodeField, DownloadButton, kg, localNow, NumberInput, PILL, useSend, when } from './parts'

const COLOURS = Object.keys(WASTE_COLOURS) as WasteColour[], HAZARD = COLOURS.filter((c) => c !== 'GENERAL')
/** The bag's own colour, always with its name beside it. */
const DOT: Record<WasteColour, string> = { YELLOW: 'bg-yellow-400 ring-yellow-600', RED: 'bg-red-600 ring-red-700', WHITE: 'bg-white ring-slate-400', BLUE: 'bg-blue-600 ring-blue-700', GENERAL: 'bg-slate-600 ring-slate-700' }
const Colour = ({ c, children }: { c: WasteColour; children?: React.ReactNode }) => <span className="inline-flex items-center gap-2 whitespace-nowrap"><span aria-hidden className={clsx('size-3.5 shrink-0 rounded-full ring-1', DOT[c])} />{children ?? WASTE_COLOURS[c]}</span>
type Totals = Record<WasteColour, { bags: number; grams: number }>
interface Bag { id: string; bagNo: string; category: WasteCategory; colour: WasteColour; area: string; grams: number; collectedAt: string; late: boolean; handoverId: string | null; handover?: { handoverNo: string } | null; voidedAt: string | null; voidReason: string | null; recordedByName?: string | null }
const sum = (t: Totals, cs = HAZARD) => cs.reduce((n, c) => n + t[c].grams, 0)

function BagForm({ onClose, lastArea }: { onClose: () => void; lastArea: string }) {
  const [f, setF] = useState({ category: '' as WasteCategory | '', area: lastArea, weight: '', bagNo: '', at: '' })
  const [last, setLast] = useState<Bag | null>(null)
  const save = useSend<Bag>('waste', { said: (b) => `${b.bagNo}, ${kg(b.grams)} entered`, done: (b) => { setLast(b); setF({ ...f, weight: '', bagNo: '' }) } })
  const c = f.category ? WASTE_CATEGORIES[f.category] : null
  return (
    <Modal title="Weigh a bag" onClose={onClose} dirty={!!f.weight}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/waste/bags', body: { category: f.category, area: f.area, grams: Math.round(Number(f.weight) * 1000), bagNo: f.bagNo, ...(f.at ? { collectedAt: new Date(f.at).toISOString() } : {}) } }) }}>
      <Field label="What is in it" required hint={c?.bag}><Select ariaLabel="What is in it" value={f.category} onChange={(category) => setF({ ...f, category })} placeholder="Choose" options={(Object.keys(WASTE_CATEGORIES) as WasteCategory[]).map((k) => ({ value: k, label: WASTE_CATEGORIES[k].label, hint: WASTE_COLOURS[WASTE_CATEGORIES[k].colour] }))} /></Field>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="From" required><input className={inputCls} value={f.area} placeholder="Ward 2" onChange={(e) => setF({ ...f, area: e.target.value })} /></Field><Field label="Weight (kg)" required><NumberInput decimals={3} value={f.weight} onChange={(weight) => setF({ ...f, weight })} /></Field></div>
      <CodeField label="Barcode on the bag" value={f.bagNo} onChange={(bagNo) => setF({ ...f, bagNo })} hint="Scan a pre-printed one. Leave it empty to get a number and print a label." />
      <Field label="Collected at" hint="Leave it empty for now"><input type="datetime-local" className={inputCls} max={localNow()} value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
      <Problem error={save.error} />
      {last && !save.error && <p role="status" className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200"><span className="mr-auto">Entered: {last.bagNo}, {kg(last.grams)}</span><Button type="button" size="sm" variant="ghost" onClick={() => void printPdf(`/waste/bags/${last.id}/label.pdf`).catch((e: Error) => toast(e.message, 'bad'))}><Printer size={14} /> Print its label</Button></p>}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Done</Button><Button type="submit" disabled={!f.category || f.area.trim().length < 2 || !Number(f.weight) || save.isPending}>{save.isPending ? 'Saving…' : 'Enter the bag'}</Button></div>
    </form></Modal>
  )
}

const BagRow = ({ b, w }: { b: Bag; w: boolean }) => {
  const ask = useAsk(), send = useSend('waste', { said: 'Struck out' })
  return (
    <tr className={b.voidedAt ? 'text-muted' : ''}>
      <td><p className={clsx('whitespace-nowrap font-semibold', b.voidedAt && 'line-through')}>{b.bagNo}</p>{b.voidedAt && <p className="text-xs">Struck out: {b.voidReason}</p>}</td><td><Colour c={b.colour} /><p className="text-xs text-muted">{WASTE_CATEGORIES[b.category].label}</p></td><td className="min-w-20">{b.area}</td><td className={numCls}>{kg(b.grams)}</td>
      <td className="whitespace-nowrap">{fmtDate(b.collectedAt)}, {fmtTime(b.collectedAt)}{b.recordedByName && <p className="text-xs text-muted">{b.recordedByName}</p>}</td>
      <td>{b.voidedAt ? '-' : b.handover ? <Pill className={PILL.good}>Gone, {b.handover.handoverNo}</Pill> : b.late ? <Pill className={PILL.bad}>Over 48 hours</Pill> : b.colour === 'GENERAL' ? '-' : <Pill className={PILL.warn}>In the store</Pill>}</td>
      <td className="text-right">{!b.voidedAt && <RowMenu label={`Actions for ${b.bagNo}`} items={[{ label: 'Print the label', icon: <Printer size={15} />, onSelect: () => void printPdf(`/waste/bags/${b.id}/label.pdf`).catch((e: Error) => toast(e.message, 'bad')) }, w && !b.handoverId && { label: 'Strike out a wrong entry', danger: true, onSelect: () => void ask({ title: `Strike out ${b.bagNo}?`, body: 'It stays in the register, crossed out, and is no longer counted. Enter the right one again.', yes: 'Strike it out', danger: true, input: { label: 'Why?' }, run: (reason) => send.mutateAsync({ path: `/waste/bags/${b.id}/strike-out`, body: { reason } }) }) }]} />}</td>
    </tr>)
}
const HEAD = ['Bag', 'Waste', 'From', { label: 'Weight', right: true }, 'Collected', 'Status', { label: '', sr: 'Actions' }]

function Totals5({ t }: { t: Totals }) {
  return <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{COLOURS.map((c) => <div key={c} className="rounded-2xl border border-line p-3"><dt className="text-xs text-muted"><Colour c={c} /></dt><dd className="mt-1 text-lg font-bold tabular-nums">{kg(t[c].grams)}</dd><dd className="text-xs text-muted">{t[c].bags} bag{t[c].bags === 1 ? '' : 's'}</dd></div>)}</dl>
}

function Day() {
  const { can } = useAuth()
  const [date, setDate] = useState(istDate())
  const q = usePaged<Bag, { totals: Totals }>(['waste', 'day', date], '/waste/bags', { date }, { enabled: !!date })
  return (
    <><Toolbar><label className="flex items-center gap-2 text-sm">Day <input type="date" className={`${inputCls} !w-44`} max={istDate()} value={date} onChange={(e) => setDate(e.target.value)} /></label><span className="mr-auto" /><DownloadButton path={`/waste/export/register?from=${date.slice(0, 8)}01&to=${date}`} name={`waste-register-to-${date}.csv`}>Register, month to this day</DownloadButton></Toolbar>
      <Load q={q} what="The register">{(d) => <><Totals5 t={d.totals} /><Table label={`Waste on ${fmtDate(date)}`} minWidth={820} head={HEAD} empty={d.rows.length === 0 && <Empty>No waste entered for this day. Weigh each bag as it is collected.</Empty>}>{d.rows.map((b) => <BagRow key={b.id} b={b} w={can('waste:write')} />)}</Table></>}</Load>{q.pager}</>
  )
}

function HandOver({ bags, onClose }: { bags: Bag[]; onClose: () => void }) {
  const set = useQuery({ queryKey: ['waste', 'settings'], queryFn: () => api<{ facility?: string }>('/waste/settings') })
  const [f, setF] = useState({ kind: 'FACILITY', facility: null as string | null, vehicleNo: '', collectedBy: '', receiptNo: '', theirs: '', note: '' })
  const [off, setOff] = useState<string[]>([])
  const facility = f.facility ?? set.data?.facility ?? '', going = bags.filter((b) => !off.includes(b.id)), total = going.reduce((n, b) => n + b.grams, 0), theirs = Math.round(Number(f.theirs) * 1000)
  const save = useSend<{ handoverNo: string }>('waste', { said: (r) => `Handed over as ${r.handoverNo}`, done: onClose })
  return (
    <Modal title="Hand over waste" onClose={onClose} size="lg"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/waste/handovers', body: { bagIds: going.map((b) => b.id), kind: f.kind, facility, vehicleNo: f.vehicleNo, collectedBy: f.collectedBy, receiptNo: f.receiptNo, facilityGrams: theirs || null, note: f.note } }) }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Where it goes"><Select ariaLabel="Where it goes" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'FACILITY', label: 'Common treatment facility' }, { value: 'OWN_TREATMENT', label: "The hospital's own treatment" }]} /></Field><Field label={f.kind === 'FACILITY' ? 'Name of the facility' : 'Treated how and where'} required><input className={inputCls} value={facility} onChange={(e) => setF({ ...f, facility: e.target.value })} /></Field>
        {f.kind === 'FACILITY' && <><Field label="Vehicle number"><input className={inputCls} value={f.vehicleNo} onChange={(e) => setF({ ...f, vehicleNo: e.target.value })} /></Field><Field label="Collected by"><input className={inputCls} value={f.collectedBy} onChange={(e) => setF({ ...f, collectedBy: e.target.value })} /></Field><Field label="Receipt number"><input className={inputCls} value={f.receiptNo} onChange={(e) => setF({ ...f, receiptNo: e.target.value })} /></Field><Field label="Weight on their scale (kg)" hint={theirs && Math.abs(theirs - total) > total * 0.05 ? <span className="font-semibold text-amber-800">Differs from yours by {kg(Math.abs(theirs - total))}. Weigh again or note why.</span> : undefined}><NumberInput decimals={3} value={f.theirs} onChange={(v) => setF({ ...f, theirs: v })} /></Field></>}
      </div>
      <Field label="Note"><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      <Field label={`Bags going (${going.length}, ${kg(total)})`} group><ul className="max-h-60 space-y-1 overflow-y-auto rounded-xl p-2 ring-1 ring-line">{bags.map((b) => <li key={b.id}><label className="flex items-center gap-3 rounded-lg px-2 py-2 font-normal hover:bg-surface"><input type="checkbox" className="size-4" checked={!off.includes(b.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== b.id) : [...off, b.id])} /><Colour c={b.colour}>{b.bagNo}</Colour><span className="mr-auto text-muted">{b.area}</span><span className="tabular-nums">{kg(b.grams)}</span></label></li>)}</ul></Field>
      <p className="text-sm text-muted">Once handed over, these bags can no longer be changed.</p><Problem error={save.error} />
      <Button type="submit" className="w-full" disabled={going.length === 0 || facility.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : `Hand over ${going.length} bag${going.length === 1 ? '' : 's'}`}</Button>
    </form></Modal>
  )
}
function Store() {
  const { can } = useAuth()
  const [giving, setGiving] = useState(false)
  const w = can('waste:write'), q = useQuery({ queryKey: ['waste', 'waiting'], queryFn: () => api<{ totals: Totals; late: number; bags: Bag[] }>('/waste/waiting') })
  const past = useOlder<{ id: string; createdAt: string; handoverNo: string; kind: string; facility: string; vehicleNo: string | null; receiptNo: string | null; handedAt: string; bags: number; grams: number; facilityGrams: number | null; handedByName: string | null }>(['waste', 'handovers'], '/waste/handovers', 100)
  return (
    <Load q={q} what="The storeroom">{(d) => { const bags = d.bags.filter((b) => b.colour !== 'GENERAL'); return (
      <div className="space-y-6">
        {d.late > 0 && <Notice tone="red" title={`${d.late} bag${d.late === 1 ? ' has' : 's have'} been here over 48 hours`}><p>Untreated anatomical, soiled and laboratory waste may not be stored longer. If it cannot go, protect people from it and tell the State Pollution Control Board why.</p></Notice>}
        <div><div className="mb-3 flex flex-wrap items-center gap-3"><h2 className="mr-auto font-semibold">Waiting to go: {bags.length} bag{bags.length === 1 ? '' : 's'}, {kg(sum(d.totals))}</h2>{w && bags.length > 0 && <Button variant="ghost" onClick={() => setGiving(true)}>Hand over</Button>}</div><Table label="Bags in the store" minWidth={820} head={HEAD} empty={bags.length === 0 && <Empty>Nothing is waiting. Bags appear here once they are weighed.</Empty>}>{bags.map((b) => <BagRow key={b.id} b={b} w={w} />)}</Table></div>
        <div><h2 className="mb-3 font-semibold">Handed over</h2>{past.isLoading ? <Loading /> : past.error ? <LoadError error={past.error} retry={() => void past.refetch()} what="The hand-overs" /> : <Table label="Hand-overs" minWidth={760} head={['Number', 'When', 'To', 'Receipt', { label: 'Bags', right: true }, { label: 'Weight', right: true }, { label: 'Their weight', right: true }]} empty={!past.data?.length && <Empty>No hand-overs yet.</Empty>}>{past.data?.map((h) => <tr key={h.id}><td className="whitespace-nowrap font-semibold">{h.handoverNo}</td><td className="whitespace-nowrap">{when(h.handedAt)}<p className="text-xs text-muted">{h.handedByName}</p></td><td>{h.facility}{h.vehicleNo && <p className="text-xs text-muted">{h.vehicleNo}</p>}</td><td>{h.receiptNo ?? '-'}</td><td className={numCls}>{h.bags}</td><td className={numCls}>{kg(h.grams)}</td><td className={clsx(numCls, h.facilityGrams !== null && Math.abs(h.facilityGrams - h.grams) > h.grams * 0.05 && 'font-semibold text-amber-800')}>{h.facilityGrams === null ? '-' : kg(h.facilityGrams)}</td></tr>)}</Table>}{past.older}</div>
        {giving && <HandOver bags={bags} onClose={() => setGiving(false)} />}
      </div>) }}</Load>
  )
}

interface Accident { id: string; createdAt: string; accidentNo: string; happenedAt: string; major: boolean; kind: keyof typeof WASTE_ACCIDENTS; colour: WasteColour | null; area: string; affected: number; deaths: number; sequence: string; effects: string | null; emergencySteps: string | null; prevention: string | null; authorityToldAt: string | null; authorityReference: string | null; reportBy: string | null }
function AccidentForm({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ kind: 'SPILL' as keyof typeof WASTE_ACCIDENTS, happenedAt: localNow(), colour: '', area: '', affected: '0', deaths: '0', sequence: '', effects: '', emergencySteps: '', prevention: '', major: false })
  const save = useSend<Accident>('waste', { said: (a) => `Recorded as ${a.accidentNo}`, done: onClose }), always = WASTE_ACCIDENTS[f.kind].major || Number(f.deaths) > 0
  const long = (k: 'effects' | 'emergencySteps' | 'prevention', label: string) => <Field label={label}><textarea className={inputCls} rows={2} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  return (
    <Modal title="Record an accident with waste" onClose={onClose} size="lg"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/waste/accidents', body: { ...f, happenedAt: new Date(f.happenedAt).toISOString(), colour: f.colour || null, affected: Number(f.affected || 0), deaths: Number(f.deaths || 0) } }) }}>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="What happened"><Select ariaLabel="What happened" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={Object.entries(WASTE_ACCIDENTS).map(([value, a]) => ({ value: value as keyof typeof WASTE_ACCIDENTS, label: a.label, hint: a.major ? 'Major' : undefined }))} /></Field><Field label="When" required><input type="datetime-local" max={localNow()} className={inputCls} value={f.happenedAt} onChange={(e) => setF({ ...f, happenedAt: e.target.value })} /></Field><Field label="Where" required><input className={inputCls} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></Field><Field label="Waste involved"><Select ariaLabel="Waste involved" value={f.colour} onChange={(colour) => setF({ ...f, colour })} options={[{ value: '', label: 'Not known' }, ...HAZARD.map((c) => ({ value: c as string, label: WASTE_COLOURS[c] }))]} /></Field><Field label="People affected"><NumberInput value={f.affected} onChange={(affected) => setF({ ...f, affected })} /></Field><Field label="Of them, died"><NumberInput value={f.deaths} onChange={(deaths) => setF({ ...f, deaths })} /></Field></div>
      <Field label="How it happened" required hint="Count people, do not name them. Who was hurt belongs in the staff health file."><textarea className={inputCls} rows={3} value={f.sequence} onChange={(e) => setF({ ...f, sequence: e.target.value })} /></Field>
      {long('effects', 'Effect on people and surroundings')}{long('emergencySteps', 'What was done at once')}{long('prevention', 'What prevents it happening again')}
      {always ? <Notice title="This counts as a major accident"><p>Report it in writing to the State Pollution Control Board within 24 hours, in Form I. A task is made for you.</p></Notice> : <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.major} onChange={(e) => setF({ ...f, major: e.target.checked })} /> Treat it as a major accident</label>}
      <Problem error={save.error} /><Button type="submit" className="w-full" disabled={f.area.trim().length < 2 || f.sequence.trim().length < 5 || !f.happenedAt || save.isPending}>{save.isPending ? 'Saving…' : 'Record the accident'}</Button>
    </form></Modal>
  )
}
function AccidentView({ a, onClose }: { a: Accident; onClose: () => void }) {
  const { can } = useAuth()
  const [f, setF] = useState({ effects: a.effects ?? '', emergencySteps: a.emergencySteps ?? '', prevention: a.prevention ?? '', told: a.authorityToldAt ? localNow(new Date(a.authorityToldAt)) : '', reference: a.authorityReference ?? '' })
  const save = useSend('waste', { said: 'Saved', done: onClose }), w = can('waste:write')
  return (
    <Modal title={`Accident ${a.accidentNo}`} onClose={onClose} size="lg"><form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/waste/accidents/${a.id}`, method: 'PATCH', body: { effects: f.effects, emergencySteps: f.emergencySteps, prevention: f.prevention, authorityToldAt: f.told ? new Date(f.told).toISOString() : null, authorityReference: f.reference } }) }}>
      <dl className="grid gap-3 sm:grid-cols-3"><Fact label="What">{WASTE_ACCIDENTS[a.kind].label}{a.major ? ' (major)' : ''}</Fact><Fact label="When">{when(a.happenedAt)}</Fact><Fact label="Where">{a.area}</Fact><Fact label="Waste">{a.colour ? <Colour c={a.colour} /> : 'Not known'}</Fact><Fact label="People affected">{a.affected}</Fact><Fact label="Died">{a.deaths}</Fact></dl><p className="whitespace-pre-wrap rounded-xl bg-surface p-3">{a.sequence}</p>
      <fieldset disabled={!w} className="space-y-4">{(['effects', 'emergencySteps', 'prevention'] as const).map((k) => <Field key={k} label={{ effects: 'Effect on people and surroundings', emergencySteps: 'What was done at once', prevention: 'What prevents it happening again' }[k]}><textarea className={inputCls} rows={2} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Board told on" hint={a.reportBy ? <span className="font-semibold text-red-600">Due by {when(a.reportBy)}</span> : undefined}><input type="datetime-local" max={localNow()} className={inputCls} value={f.told} onChange={(e) => setF({ ...f, told: e.target.value })} /></Field><Field label="Reference"><input className={inputCls} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field></div></fieldset>
      <Problem error={save.error} />{w && <Button type="submit" className="w-full" disabled={save.isPending}>Save</Button>}
    </form></Modal>
  )
}
function Accidents() {
  const { can, canStart } = useAuth()
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<Accident | null>(null)
  const [n, setN] = useState({ month: istDate().slice(0, 7), area: '', count: '' })
  const q = useOlder<Accident>(['waste', 'accidents'], '/waste/accidents', 200), needles = useQuery({ queryKey: ['waste', 'needles', n.month.slice(0, 4)], queryFn: () => api<{ year: number; total: number; rows: { id: string; month: string; area: string; count: number }[] }>(`/waste/needle-sticks?year=${n.month.slice(0, 4) || istDate().slice(0, 4)}`) })
  const put = useSend('waste', { said: 'Saved', done: () => setN({ ...n, area: '', count: '' }) }), w = can('waste:write') && canStart('waste')
  return (
    <div className="space-y-8">
      <div><div className="mb-3 flex flex-wrap items-center gap-3"><h2 className="mr-auto font-semibold">Accidents while handling waste</h2>{w && <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Record an accident</Button>}</div>
        {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The accidents" /> : <Table label="Accidents" minWidth={720} head={['Number', 'When', 'What', 'Where', { label: 'Affected', right: true }, 'State board']} empty={!q.data?.length && <Empty>No accidents recorded. Record small ones too: the annual report asks for all of them.</Empty>}>{q.data?.map((a) => <tr key={a.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(a)}><td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(a) }}>{a.accidentNo}</button></td><td className="whitespace-nowrap">{when(a.happenedAt)}</td><td>{WASTE_ACCIDENTS[a.kind].label} {a.major && <Pill className={PILL.bad}>Major</Pill>}</td><td>{a.area}</td><td className={numCls}>{a.affected}</td><td>{a.authorityToldAt ? `Told ${fmtDate(a.authorityToldAt)}` : a.reportBy ? <span className="font-semibold text-red-600">Tell by {when(a.reportBy)}</span> : 'With the annual report'}</td></tr>)}</Table>}{q.older}</div>
      <div><h2 className="mb-1 font-semibold">Needle-stick and sharps injuries</h2><p className="mb-3 text-sm text-muted">Only the number for each month and area. Who was hurt, tests and treatment belong in the staff health file.</p>
        {w && <form className="mb-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); put.mutate({ path: '/waste/needle-sticks', method: 'PUT', body: { month: n.month, area: n.area, count: Number(n.count) } }) }}><Field label="Month" className="w-44"><input type="month" className={inputCls} max={istDate().slice(0, 7)} value={n.month} onChange={(e) => setN({ ...n, month: e.target.value })} /></Field><Field label="Area" className="w-52"><input className={inputCls} value={n.area} onChange={(e) => setN({ ...n, area: e.target.value })} /></Field><Field label="Injuries" className="w-28"><NumberInput value={n.count} onChange={(count) => setN({ ...n, count })} /></Field><Button type="submit" variant="ghost" disabled={!n.month || n.area.trim().length < 2 || n.count === '' || put.isPending}>Save the number</Button></form>}<Problem error={put.error} />
        <Load q={needles} what="The numbers">{(d) => <Table label="Needle-stick injuries" minWidth={420} head={['Month', 'Area', { label: 'Injuries', right: true }]} empty={d.rows.length === 0 && <Empty>No numbers for {d.year}. Enter 0 for a month without injuries.</Empty>}>{d.rows.map((r) => <tr key={r.id}><td>{new Date(`${r.month}-15`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</td><td>{r.area}</td><td className={numCls}>{r.count}</td></tr>)}{d.rows.length > 0 && <tr className="bg-surface font-semibold"><td colSpan={2}>{d.year}</td><td className={numCls}>{d.total}</td></tr>}</Table>}</Load></div>
      {adding && <AccidentForm onClose={() => setAdding(false)} />}{open && <AccidentView a={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Reports() {
  const [month, setMonth] = useState(istDate().slice(0, 7)), [by, setBy] = useState<'days' | 'areas'>('days')
  const q = useQuery({ queryKey: ['waste', 'summary', month], queryFn: () => api<{ totals: Totals; notHandedOver: number; days: { date: string; totals: Totals }[]; areas: { area: string; totals: Totals }[] }>(`/waste/summary?month=${month}`), enabled: !!month })
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  return (
    <><Toolbar><label className="flex items-center gap-2 text-sm">Month <input type="month" className={`${inputCls} !w-44`} max={istDate().slice(0, 7)} value={month} onChange={(e) => setMonth(e.target.value)} /></label><Select className="!w-40" ariaLabel="Show by" value={by} onChange={setBy} options={[{ value: 'days', label: 'By day' }, { value: 'areas', label: 'By area' }]} /><span className="mr-auto" />{month && <><DownloadButton path={`/waste/export/register?from=${month}-01&to=${last}`} name={`waste-register-${month}.csv`}>Register</DownloadButton><DownloadButton path={`/waste/export/handovers?from=${month}-01&to=${last}`} name={`waste-handovers-${month}.csv`}>Hand-overs</DownloadButton></>}</Toolbar>
      <Load q={q} what="The month">{(d) => <><Totals5 t={d.totals} />{d.notHandedOver > 0 && <p className="mb-3 text-sm font-medium text-amber-800">{d.notHandedOver} bag{d.notHandedOver === 1 ? '' : 's'} of this month not handed over yet</p>}<Table label="Weight by colour" minWidth={680} dense head={[by === 'days' ? 'Day' : 'Area', ...COLOURS.map((c) => ({ label: <Colour c={c} />, right: true })), { label: 'Biomedical', right: true }]} empty={d.days.length === 0 && <Empty>No waste entered in this month.</Empty>}>{(by === 'days' ? d.days.map((x) => ({ key: x.date, name: fmtDate(x.date), t: x.totals })) : d.areas.map((x) => ({ key: x.area, name: x.area, t: x.totals }))).map((x) => <tr key={x.key}><td className="whitespace-nowrap">{x.name}</td>{COLOURS.map((c) => <td key={c} className={numCls}>{x.t[c].grams ? kg(x.t[c].grams) : '-'}</td>)}<td className={clsx(numCls, 'font-semibold')}>{kg(sum(x.t))}</td></tr>)}</Table></>}</Load></>
  )
}

interface Annual { year: number; dueBy: string; monthsCounted: number; firstEntry: string | null; settings: { facility?: string | null; authorisationNo?: string | null; authorisedUntil?: string | null; beds?: number | null }; waste: { colour: WasteColour; label: string; bags: number; grams: number; monthlyAverageGrams: number }[]; accidents: { total: number; major: number; affected: number; deaths: number }; needleSticks: number }
function SettingsForm({ now, onClose }: { now: Annual['settings']; onClose: () => void }) {
  const [f, setF] = useState({ facility: now.facility ?? '', authorisationNo: now.authorisationNo ?? '', authorisedUntil: now.authorisedUntil ?? '', beds: now.beds === null || now.beds === undefined ? '' : String(now.beds) })
  const save = useSend('waste', { said: 'Saved', done: onClose })
  return <Modal title="Authorisation and facility" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: '/waste/settings', method: 'PUT', body: { ...f, beds: f.beds ? Number(f.beds) : null } }) }}><Field label="Authorisation number of the State board"><input className={inputCls} value={f.authorisationNo} onChange={(e) => setF({ ...f, authorisationNo: e.target.value })} /></Field><Field label="Valid until"><input type="date" className={inputCls} value={f.authorisedUntil} onChange={(e) => setF({ ...f, authorisedUntil: e.target.value })} /></Field><Field label="Beds"><NumberInput value={f.beds} onChange={(beds) => setF({ ...f, beds })} /></Field><Field label="Common treatment facility" hint="Filled in for you at each hand-over"><input className={inputCls} value={f.facility} onChange={(e) => setF({ ...f, facility: e.target.value })} /></Field><Problem error={save.error} /><Button type="submit" className="w-full" disabled={save.isPending}>Save</Button></form></Modal>
}
function AnnualReport() {
  const { can } = useAuth()
  const now = Number(istDate().slice(0, 4))
  const [year, setYear] = useState(String(now)), [editing, setEditing] = useState(false)
  const q = useQuery({ queryKey: ['waste', 'annual', year], queryFn: () => api<Annual>(`/waste/annual?year=${year}`) })
  return (
    <><Toolbar><Select className="!w-32" ariaLabel="Year" value={year} onChange={setYear} options={Array.from({ length: 6 }, (_, i) => String(now - i)).map((y) => ({ value: y, label: y }))} /><span className="mr-auto" />{can('waste:write') && <Button variant="ghost" onClick={() => setEditing(true)}>Authorisation and facility</Button>}<DownloadButton path={`/waste/export/annual?year=${year}`} name={`biomedical-waste-${year}.csv`}>Figures</DownloadButton></Toolbar>
      <Load q={q} what="The annual figures">{(d) => <div className="space-y-6">
        <Notice title={`For Form IV, due ${fmtDate(d.dueBy)}`}><p>These are items 4 and 8 of the annual report to the State Pollution Control Board, added up from your register{d.firstEntry ? `, which starts on ${fmtDate(d.firstEntry)}` : ''}. The rest of the form (licence, treatment equipment, training, the committee, emissions, liquid waste) is for the hospital to fill in, sign and send.</p></Notice>
        <div className="grid gap-6 lg:grid-cols-2"><Table label="Waste in the year" minWidth={420} head={['Waste', { label: 'In the year', right: true }, { label: `Monthly average (${d.monthsCounted} month${d.monthsCounted === 1 ? '' : 's'})`, right: true }]}>{d.waste.map((w) => <tr key={w.colour}><td><Colour c={w.colour} /></td><td className={numCls}>{kg(w.grams)}</td><td className={numCls}>{kg(w.monthlyAverageGrams)}</td></tr>)}</Table>
          <dl className="grid grid-cols-2 content-start gap-4 rounded-2xl p-4 ring-1 ring-line"><Fact label="Accidents">{d.accidents.total}, of which {d.accidents.major} major</Fact><Fact label="People affected">{d.accidents.affected}</Fact><Fact label="Deaths">{d.accidents.deaths}</Fact><Fact label="Needle-stick injuries, counted separately">{d.needleSticks}</Fact><Fact label="Authorisation">{d.settings.authorisationNo || 'Not entered'}{d.settings.authorisedUntil ? `, until ${fmtDate(d.settings.authorisedUntil)}` : ''}</Fact><Fact label="Facility">{d.settings.facility || 'Not entered'}</Fact></dl></div>
        {editing && <SettingsForm now={d.settings} onClose={() => setEditing(false)} />}</div>}</Load></>
  )
}

type Tab = 'day' | 'store' | 'accidents' | 'month' | 'annual'
export default function Waste() {
  const { can, canStart } = useAuth()
  const [params, setParams] = useSearchParams()
  const [adding, setAdding] = useState(false)
  const w = useQuery({ queryKey: ['waste', 'waiting'], queryFn: () => api<{ totals: Totals; late: number; bags: Bag[] }>('/waste/waiting') }), today = useQuery({ queryKey: ['waste', 'day', istDate()], queryFn: () => api<{ totals: Totals; bags: Bag[] }>(`/waste/bags?date=${istDate()}`) })
  const waiting = w.data?.bags.filter((b) => b.colour !== 'GENERAL') ?? []
  const tabs = [{ key: 'day' as Tab, label: 'Daily register' }, { key: 'store' as Tab, label: 'Store and hand-over', count: w.data?.late, alert: true }, { key: 'accidents' as Tab, label: 'Accidents' }, { key: 'month' as Tab, label: 'Month' }, { key: 'annual' as Tab, label: 'Annual report' }]
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? 'day'
  return (
    <div className="pb-6">
      <PageHeader title="Biomedical waste" sub="Weigh each bag, hand it over within 48 hours, and have the figures ready for the State board.">{can('waste:write') && canStart('waste') && <Button onClick={() => setAdding(true)}><Plus size={16} /> Weigh a bag</Button>}</PageHeader>
      {w.data && today.data && <div className="mb-5 grid grid-cols-3 gap-3"><Kpi label="Biomedical waste today" value={kg(sum(today.data.totals))} /><Kpi label="Waiting to go" value={kg(sum(w.data.totals))} sub={`${waiting.length} bag${waiting.length === 1 ? '' : 's'}`} /><Kpi label="Kept over 48 hours" value={w.data.late} tone={w.data.late ? 'alert' : 'plain'} sub="anatomical, soiled and laboratory waste" /></div>}
      <Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={tabs} /><div className="pt-4">{tab === 'day' ? <Day /> : tab === 'store' ? <Store /> : tab === 'accidents' ? <Accidents /> : tab === 'month' ? <Reports /> : <AnnualReport />}</div>
      {adding && <BagForm onClose={() => setAdding(false)} lastArea={today.data?.bags[0]?.area ?? ''} />}
    </div>
  )
}
