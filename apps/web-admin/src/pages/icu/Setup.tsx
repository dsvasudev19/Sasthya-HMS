import { FIELD, LIMIT_FIELDS, LINES, VENTILATION, type Limit, type LineKind, type VentKind } from '@hms/clinical-safety/icu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Load, Notice, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { rupees } from '../../lib/format'
import { put } from '../ipd/care'
import { numeric, post, refreshStay, when, type Scale } from './shared'

interface Settings { everyMinutes: number; lateMinutes: number; againMinutes: number; limits: Limit[]; sedation: Scale | null; labTests: Partial<Record<LabKind, string>>; ventilatorFees: Partial<Record<VentKind, { feeItemId: string; per: 'DAY' | 'HOUR' }>> }
type LabKind = 'platelets' | 'bilirubin' | 'creatinine'
interface Bundle { id: string; name: string; items: string[]; onlyWith: string[]; active: boolean }
interface Data { settings: Settings; bundles: Bundle[]; beds: { id: string; code: string; ward: string; byWard: boolean; intensive: boolean; taken: boolean }[]; fees: { id: string; name: string; pricePaise: number }[]; tests: { id: string; name: string; unit: string | null; fits: LabKind[] }[] }
interface Device { id: string; name: string; kind: string; mapping: Record<string, { field: string; unit?: string }>; keepMinutes: number; lastSeenAt: string | null; problem: string | null; problemAt: string | null; bed: { id: string; name: string } | null }
interface Devices { devices: Device[]; fields: { key: string; label: string; unit: string; units: string[] }[]; address: string }
const patch = (path: string, body: unknown) => api(path, { method: 'PATCH', body: JSON.stringify(body) })
const Section = ({ title, sub, action, children }: { title: string; sub?: string; action?: React.ReactNode; children: React.ReactNode }) => <section><div className="mb-3 flex flex-wrap items-start gap-3"><div className="mr-auto max-w-2xl"><h2 className="font-semibold">{title}</h2>{sub && <p className="text-muted">{sub}</p>}</div>{action}</div>{children}</section>

export default function Setup() {
  const q = useQuery({ queryKey: ['ipd', 'icu-settings'], queryFn: () => api<Data>('/icu/settings') })
  return q.data ? <div className="space-y-10 text-sm"><Beds d={q.data} /><Rules key={JSON.stringify(q.data.settings)} d={q.data} /><Bundles d={q.data} /><DeviceList d={q.data} /></div> : <Load q={q} what="The set-up" />
}

function Beds({ d }: { d: Data }) {
  const qc = useQueryClient(), other = d.beds.filter((b) => !b.byWard), wards = [...new Set(d.beds.filter((b) => b.byWard).map((b) => b.ward))]
  const set = useMutation({ mutationFn: (b: Data['beds'][number]) => put(`/icu/beds/${b.id}`, { intensive: !b.intensive }), onSuccess: (_r, b) => { refreshStay(qc); toast(`Bed ${b.code} is ${b.intensive ? 'an ordinary bed' : 'intensive care'} now`) }, onError: (e) => toast(e.message, 'bad') })
  return (
    <Section title="Intensive care beds" sub="Every bed of a ward of the type ICU or NICU is one. Mark single beds of other wards here. A marked bed keeps the price of its ward.">
      {wards.length > 0 && <p className="mb-3">By their ward: {wards.map((w) => `${w} (${d.beds.filter((b) => b.ward === w).length} beds)`).join(', ')}</p>}
      {other.length > 0 && <div className="flex flex-wrap gap-2">{other.map((b) => <button key={b.id} type="button" aria-pressed={b.intensive} disabled={b.taken || set.isPending} title={b.taken ? 'A patient is in this bed' : undefined} className={`min-h-10 rounded-lg px-3 font-medium ring-1 disabled:cursor-not-allowed ${b.intensive ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line enabled:hover:bg-surface'} ${b.taken ? 'text-muted' : ''}`} onClick={() => set.mutate(b)}>{b.ward}, {b.code}{b.taken ? ' (taken)' : ''}</button>)}</div>}
    </Section>
  )
}

function Rules({ d }: { d: Data }) {
  const qc = useQueryClient(), [f, setF] = useState(d.settings), [scale, setScale] = useState({ name: d.settings.sedation?.name ?? '', low: String(d.settings.sedation?.low ?? ''), high: String(d.settings.sedation?.high ?? '') }), [limits, setLimits] = useState(d.settings.limits.map((l) => ({ field: l.field, low: String(l.low ?? ''), high: String(l.high ?? ''), urgent: !!l.urgent })))
  const num = (s: string) => (s === '' ? undefined : Number(s)), min = (k: 'everyMinutes' | 'lateMinutes' | 'againMinutes', label: string, hint: string) => <Field label={label} hint={hint}><input className={inputCls} inputMode="numeric" value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: Number(e.target.value.replace(/\D/g, '').slice(0, 4)) })} /></Field>
  const body = (): Settings => ({ ...f, sedation: scale.name.trim() ? { name: scale.name.trim(), low: Number(scale.low), high: Number(scale.high) } : null, limits: limits.map((l) => ({ field: l.field, ...(l.low !== '' ? { low: num(l.low) } : {}), ...(l.high !== '' ? { high: num(l.high) } : {}), ...(l.urgent ? { urgent: true } : {}) })) })
  const save = useMutation({ mutationFn: () => put('/icu/settings', body()), onSuccess: () => { refreshStay(qc); toast('Saved') } }), row = (i: number, p: Partial<(typeof limits)[number]>) => setLimits((x) => x.map((l, j) => (j === i ? { ...l, ...p } : l)))
  return (
    <Section title="Rules" sub="Starting points for your own policy. None of them comes from a standard.">
      <form className="space-y-6 rounded-2xl p-5 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-3">{min('everyMinutes', 'Minutes between entries', 'The board marks a chart that is a quarter of an hour over this')}{min('lateMinutes', 'Late after (minutes)', 'An entry made later than this shows both times')}{min('againMinutes', 'Quiet after an answer (minutes)', 'Then the same limit alerts again')}</div>
        <div><h3 className="font-semibold">Alert limits for every patient</h3><p className="mb-2 text-muted">They hold until a doctor sets others for a patient. None are supplied: agree them with your intensivist.</p>
          <div className="space-y-2">{limits.map((l, i) => <div key={i} className="flex flex-wrap items-center gap-2"><Select className="!w-64" value={l.field} onChange={(field) => row(i, { field })} ariaLabel="Reading" options={LIMIT_FIELDS.filter((x) => x.key === l.field || !limits.some((y) => y.field === x.key)).map((x) => ({ value: x.key, label: `${x.label}${x.unit ? `, ${x.unit}` : ''}` }))} /><input className={`${inputCls} !w-24`} inputMode="decimal" aria-label={`${FIELD.get(l.field)?.label}: below`} placeholder="below" value={l.low} onChange={(e) => row(i, { low: numeric(e.target.value) })} /><input className={`${inputCls} !w-24`} inputMode="decimal" aria-label={`${FIELD.get(l.field)?.label}: above`} placeholder="above" value={l.high} onChange={(e) => row(i, { high: numeric(e.target.value) })} /><label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand-700" checked={l.urgent} onChange={(e) => row(i, { urgent: e.target.checked })} /> Tell everyone at once</label><button type="button" aria-label="Remove this limit" className="grid size-10 place-items-center rounded-lg text-muted hover:text-ink" onClick={() => setLimits((x) => x.filter((_, j) => j !== i))}><X size={16} /></button></div>)}</div>
          <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setLimits((x) => [...x, { field: LIMIT_FIELDS.find((y) => !x.some((l) => l.field === y.key))!.key, low: '', high: '', urgent: false }])}><Plus size={14} /> Add a limit</Button></div>
        <div><h3 className="font-semibold">Sedation scale</h3><p className="mb-2 text-muted">Name the scale your hospital uses and has the right to use. Swasthya supplies none. Empty: no row on the chart.</p><div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]"><Field label="Name"><input className={inputCls} maxLength={40} value={scale.name} onChange={(e) => setScale({ ...scale, name: e.target.value })} /></Field><Field label="Lowest"><input className={inputCls} inputMode="numeric" value={scale.low} onChange={(e) => setScale({ ...scale, low: numeric(e.target.value) })} /></Field><Field label="Highest"><input className={inputCls} inputMode="numeric" value={scale.high} onChange={(e) => setScale({ ...scale, high: numeric(e.target.value) })} /></Field></div></div>
        <div><h3 className="font-semibold">Laboratory tests for the SOFA score</h3><p className="mb-2 text-muted">Released results of these tests are read by the score. Without one, the value is typed on the chart. Only tests with a number in a known unit are listed.</p><div className="grid gap-3 sm:grid-cols-3">{(['platelets', 'bilirubin', 'creatinine'] as const).map((k) => <Field key={k} label={FIELD.get(k)!.label} group><Select value={f.labTests[k] ?? ''} onChange={(v) => setF({ ...f, labTests: { ...f.labTests, [k]: v || undefined } })} ariaLabel={FIELD.get(k)!.label} options={[{ value: '', label: 'Typed on the chart' }, ...d.tests.filter((t) => t.fits.includes(k)).map((t) => ({ value: t.id, label: t.name, hint: t.unit ?? undefined }))]} /></Field>)}</div></div>
        <div><h3 className="font-semibold">Charge for a ventilator</h3><p className="mb-2 text-muted">From your price list. While one is recorded on the chart it counts on the patient’s running bill by itself. The day in the bed is charged by the ward’s own price.</p><div className="space-y-2">{(Object.keys(VENTILATION) as VentKind[]).map((k) => { const x = f.ventilatorFees[k]; return <div key={k} className="flex flex-wrap items-center gap-2"><span className="w-52">{VENTILATION[k]}</span><Select className="!w-72" value={x?.feeItemId ?? ''} onChange={(v) => setF({ ...f, ventilatorFees: { ...f.ventilatorFees, [k]: v ? { feeItemId: v, per: x?.per ?? 'DAY' } : undefined } })} ariaLabel={`Charge for: ${VENTILATION[k]}`} options={[{ value: '', label: 'Not charged by itself' }, ...d.fees.map((y) => ({ value: y.id, label: y.name, hint: rupees(y.pricePaise) }))]} />{x && <Select className="!w-36" value={x.per} onChange={(per) => setF({ ...f, ventilatorFees: { ...f.ventilatorFees, [k]: { ...x, per } } })} ariaLabel="Counted by" options={[{ value: 'DAY', label: 'Per 24 hours' }, { value: 'HOUR', label: 'Per hour' }]} />}</div> })}</div></div>
        <Problem error={save.error} />
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save the rules'}</Button>
      </form>
    </Section>
  )
}

function Bundles({ d }: { d: Data }) {
  const qc = useQueryClient(), [open, setOpen] = useState<Bundle | true | null>(null)
  const off = useMutation({ mutationFn: (b: Bundle) => patch(`/icu/bundles/${b.id}`, { active: !b.active }), onSuccess: () => refreshStay(qc), onError: (e) => toast(e.message, 'bad') })
  return (
    <Section title="Care checklists" sub="Written by your own team and gone through once a shift. None are supplied." action={<Button variant="ghost" onClick={() => setOpen(true)}><Plus size={16} /> Add a checklist</Button>}>
      {!d.bundles.length ? <p className="rounded-2xl bg-surface px-4 py-8 text-center text-muted">No checklist yet.</p> : <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{d.bundles.map((b) => <li key={b.id} className="flex items-center gap-3 px-4 py-3"><div className="mr-auto min-w-0"><p className="font-semibold">{b.name} {!b.active && <Pill className="bg-surface text-muted ring-1 ring-line">Not used</Pill>}</p><p className="text-muted">{b.items.join('. ')}</p>{b.onlyWith.length > 0 && <p className="text-xs text-muted">Only with: {b.onlyWith.map((k) => (k === 'VENTILATED' ? 'breathing support' : LINES[k as LineKind].toLowerCase())).join(', ')}</p>}</div><RowMenu label={`Actions for ${b.name}`} items={[{ label: 'Change', onSelect: () => setOpen(b) }, { label: b.active ? 'Stop using it' : 'Use it again', onSelect: () => off.mutate(b) }]} /></li>)}</ul>}
      {open && <BundleModal b={open === true ? undefined : open} onClose={() => setOpen(null)} />}
    </Section>
  )
}
function BundleModal({ b, onClose }: { b?: Bundle; onClose: () => void }) {
  const qc = useQueryClient(), [name, setName] = useState(b?.name ?? ''), [items, setItems] = useState(b?.items.join('\n') ?? ''), [only, setOnly] = useState(b?.onlyWith ?? []), list = items.split('\n').map((x) => x.trim()).filter(Boolean)
  const save = useMutation({ mutationFn: () => (b ? patch(`/icu/bundles/${b.id}`, { name, items: list, onlyWith: only }) : post('/icu/bundles', { name, items: list, onlyWith: only })), onSuccess: () => { refreshStay(qc); toast(`${name} saved`); onClose() } }), ready = name.trim().length >= 2 && list.length > 0
  return (
    <Modal title={b ? `Change ${b.name}` : 'New checklist'} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="Name"><input className={inputCls} autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Items, one on each line" hint={b ? 'What was already signed keeps the words it had.' : undefined}><textarea rows={6} className={inputCls} value={items} onChange={(e) => setItems(e.target.value)} /></Field>
        <Field label="Only for patients who have" group hint="Choose none for everyone"><div className="flex flex-wrap gap-2">{['VENTILATED', ...Object.keys(LINES)].map((k) => <button key={k} type="button" aria-pressed={only.includes(k)} className={`min-h-9 rounded-lg px-3 text-xs font-medium ring-1 ${only.includes(k) ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface'}`} onClick={() => setOnly((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]))}>{k === 'VENTILATED' ? 'Breathing support' : LINES[k as LineKind]}</button>)}</div></Field>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

function DeviceList({ d }: { d: Data }) {
  const qc = useQueryClient(), ask = useAsk(), q = useQuery({ queryKey: ['ipd', 'icu-devices'], queryFn: () => api<Devices>('/icu/devices') }), [open, setOpen] = useState<Device | true | null>(null), [key, setKey] = useState<{ name: string; key: string } | null>(null)
  const move = useMutation({ mutationFn: (x: { id: string; bedId: string | null }) => post(`/icu/devices/${x.id}/bed`, { bedId: x.bedId }), onSuccess: () => { refreshStay(qc); toast('Moved') }, onError: (e) => toast(e.message, 'bad') })
  return (
    <Section title="Monitors and ventilators" sub="A gateway on your network sends their readings here, as JSON or HL7 version 2. A nurse accepts them before they count." action={<Button variant="ghost" onClick={() => setOpen(true)}><Plus size={16} /> Add a device</Button>}>
      <Notice title="Not tried with a real monitor yet">It was tested with a stand-in sender only. Try each device with your supplier, beside the bed and without a patient, before anybody relies on it.</Notice>
      <div className="mt-3">{!q.data ? <Load q={q} what="The devices" /> : (
        <Table label="Devices" minWidth={760} head={['Device', 'Bed', 'Last heard', { label: '', sr: 'Actions' }]} empty={!q.data.devices.length && <p className="py-8 text-center text-muted">No device yet. The chart works without any.</p>}>{q.data.devices.map((x) => <tr key={x.id}><td><span className="font-semibold">{x.name}</span><span className="block text-xs text-muted">Keeps one reading every {x.keepMinutes} minutes</span>{x.problem && <span className="block max-w-md text-xs font-medium text-red-700">{x.problemAt && `${when(x.problemAt)}: `}{x.problem}</span>}</td><td><Select className="!w-56" value={x.bed?.id ?? ''} onChange={(bedId) => move.mutate({ id: x.id, bedId: bedId || null })} ariaLabel={`Bed of ${x.name}`} options={[{ value: '', label: 'At no bed' }, ...d.beds.filter((b) => b.intensive).map((b) => ({ value: b.id, label: `${b.ward}, ${b.code}` }))]} /></td><td>{x.lastSeenAt ? when(x.lastSeenAt) : 'Never'}</td><td className="text-right"><RowMenu label={`Actions for ${x.name}`} items={[{ label: 'Change', onSelect: () => setOpen(x) }, { label: 'New key', hint: 'The old one stops at once', onSelect: () => void ask({ title: `New key for ${x.name}?`, body: 'The gateway stops sending until it has the new key.', yes: 'Make a new key', run: async () => { const r = await post<{ key: string }>(`/icu/devices/${x.id}/key`, {}); setKey({ name: x.name, key: r.key }) } }) }, { label: 'Take it away', danger: true, onSelect: () => void ask({ title: `Take ${x.name} away?`, body: 'Its key stops working. What was accepted stays on the charts.', yes: 'Take it away', danger: true, run: () => api(`/icu/devices/${x.id}`, { method: 'DELETE' }) }).then((r) => { if (r !== null) refreshStay(qc) }) }]} /></td></tr>)}</Table>)}</div>
      {q.data && open && <DeviceModal fields={q.data.fields} x={open === true ? undefined : open} onClose={() => setOpen(null)} onKey={(name, k) => setKey({ name, key: k })} />}
      {key && q.data && <Modal title={`Key for ${key.name}`} onClose={() => setKey(null)} dirty={false}><div className="space-y-4 text-sm"><p>Copy it into the gateway now. It is shown once: only a fingerprint of it is kept.</p><p className="break-all rounded-xl bg-surface p-3 font-mono text-xs">Device {key.key}</p><p className="text-muted">Address: <span className="break-all font-mono text-xs">{window.location.origin}/api{q.data.address}</span></p><div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => void navigator.clipboard.writeText(`Device ${key.key}`).then(() => toast('Copied'))}><Copy size={15} /> Copy</Button><Button onClick={() => setKey(null)}>Done</Button></div></div></Modal>}
    </Section>
  )
}
function DeviceModal({ x, fields, onClose, onKey }: { x?: Device; fields: Devices['fields']; onClose: () => void; onKey: (name: string, key: string) => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ name: x?.name ?? '', kind: x?.kind ?? 'MONITOR', keepMinutes: String(x?.keepMinutes ?? 15) }), [map, setMap] = useState(Object.entries(x?.mapping ?? {}).map(([code, m]) => ({ code, field: m.field, unit: m.unit ?? '' }))), row = (i: number, p: Partial<(typeof map)[number]>) => setMap((l) => l.map((y, j) => (j === i ? { ...y, ...p } : y)))
  const body = () => ({ name: f.name.trim(), kind: f.kind, keepMinutes: Number(f.keepMinutes), mapping: Object.fromEntries(map.filter((m) => m.code.trim()).map((m) => [m.code.trim(), { field: m.field, ...(m.unit ? { unit: m.unit } : {}) }])) })
  const save = useMutation({ mutationFn: async () => (x ? (await patch(`/icu/devices/${x.id}`, body()), null) : post<{ key: string }>('/icu/devices', body())), onSuccess: (r) => { refreshStay(qc); toast(`${f.name} saved`); onClose(); if (r) onKey(f.name, r.key) } })
  return (
    <Modal title={x ? `Change ${x.name}` : 'Add a device'} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (f.name.trim().length >= 2 && !save.isPending) save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Name"><input className={inputCls} autoFocus maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Monitor 1" /></Field><Field label="What it is" group><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} ariaLabel="What it is" options={[{ value: 'MONITOR', label: 'Monitor' }, { value: 'VENTILATOR', label: 'Ventilator' }, { value: 'OTHER', label: 'Other' }]} /></Field><Field label="Keep one reading every" group><Select value={f.keepMinutes} onChange={(keepMinutes) => setF({ ...f, keepMinutes })} ariaLabel="Keep one reading every" options={['1', '5', '15', '30', '60'].map((m) => ({ value: m, label: m === '1' ? '1 minute' : `${m} minutes` }))} /></Field></div>
        <div><h3 className="font-semibold">Codes the device uses</h3><p className="mb-2 text-muted">From its manual or your gateway supplier. A code that is not here is left out, never guessed. The unit is only needed where the device sends none.</p>
          <div className="space-y-2">{map.map((m, i) => <div key={i} className="flex flex-wrap items-center gap-2"><input className={`${inputCls} !w-52 font-mono`} aria-label="Code" placeholder="Code" maxLength={80} value={m.code} onChange={(e) => row(i, { code: e.target.value })} /><Select className="!w-60" value={m.field} onChange={(field) => row(i, { field, unit: '' })} ariaLabel="Is the reading" options={fields.map((y) => ({ value: y.key, label: y.label }))} /><Select className="!w-36" value={m.unit} onChange={(unit) => row(i, { unit })} ariaLabel="Unit, if none is sent" options={[{ value: '', label: 'As sent' }, ...(fields.find((y) => y.key === m.field)?.units ?? []).map((u) => ({ value: u, label: u }))]} /><button type="button" aria-label="Remove this code" className="grid size-10 place-items-center rounded-lg text-muted hover:text-ink" onClick={() => setMap((l) => l.filter((_, j) => j !== i))}><X size={16} /></button></div>)}</div>
          <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setMap((l) => [...l, { code: '', field: fields[0]!.key, unit: '' }])}><Plus size={14} /> Add a code</Button></div>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={f.name.trim().length < 2 || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}
