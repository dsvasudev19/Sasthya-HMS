import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RULES, type Rule } from '@hms/clinical-safety/qc'
import clsx from 'clsx'
import { Download, Plus, Printer, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import { chartColor } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Load, Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { api, openFile, downloadFile } from '../../lib/api'
import { usePaged } from '../../lib/paged'
import { when } from '../../lib/lab'
import type { LabTest } from '../../lib/types'

type Outcome = 'OK' | 'WARNING' | 'REJECTED'
interface Target { id: string; testId: string; testName: string; unit: string | null; machineId: string | null; machine: string | null; mean: number; sd: number; last: { value: number; outcome: Outcome; measuredAt: string } | null }
interface Control { id: string; name: string; level: string; lot: string; label: string | null; expiresOn: string; expired: boolean; targets: Target[] }
interface Group { testId: string; machineId: string | null; machine: string | null; testName: string; unit: string | null; state: 'OK' | 'FAILED' | 'MISSING'; words: string }
interface Data { machines: { id: string; name: string }[]; groups: Group[]; controls: Control[]; needAction: { id: string; value: number; unit: string | null; rules: Rule[]; measuredAt: string; testId: string; machineId: string | null; testName: string; control: string; machine: string | null }[] }
interface Point { id: string; targetId: string; controlId: string; control: string; lot: string; mean: number; sd: number; value: number; measuredAt: string; outcome: Outcome; rules: Rule[]; enteredBy: string | null; byMachine: boolean; action: string | null; actionBy: string | null; withdrawn: { reason: string; by: string | null } | null }
const send = <T,>(method: string, path: string, body: unknown = {}) => api<T>(path, { method, body: JSON.stringify(body) })
const STATE = { OK: ['Passed', 'bg-brand-50 text-brand-800'], FAILED: ['Failed', 'bg-red-50 text-red-700'], MISSING: ['Missing', 'bg-amber-50 text-amber-800'] } as const
const OUT = { OK: ['Passed', 'text-brand-700'], WARNING: ['Warning', 'text-amber-800'], REJECTED: ['Failed', 'font-semibold text-red-700'] } as const
const num = (s: string) => s.replace(/[^\d.-]/g, ''), keyOf = (g: { testId: string; machineId: string | null }) => `${g.testId}:${g.machineId ?? ''}`
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const Head = ({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) => <div className="mb-3 flex flex-wrap items-start gap-3"><div className="mr-auto max-w-2xl"><h2 className="font-semibold">{title}</h2>{sub && <p className="text-muted">{sub}</p>}</div>{children}</div>
const fresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['lab-qc', 'lab-bench']) void qc.invalidateQueries({ queryKey: [k] }) }

/** The day's controls, their charts, what was done about a failed one, and the month on paper. */
export default function QualityControl() {
  const q = useQuery({ queryKey: ['lab-qc'], queryFn: () => api<Data>('/lab/qc'), refetchInterval: 60_000 })
  return <Load q={q} what="Quality control">{(d) => <Page d={d} />}</Load>
}

function Page({ d }: { d: Data }) {
  const { can } = useAuth(), qc = useQueryClient(), ask = useAsk(), enter = can('lab:write', 'lab:qc'), manage = can('lab:qc')
  const [at, setAt] = useState<string>(''), [entering, setEntering] = useState(false), chosen = d.groups.find((g) => keyOf(g) === at) ?? d.groups.find((g) => g.state === 'FAILED') ?? d.groups[0]
  const answer = (id: string, what: string, rules: Rule[]) => ask({ title: `What was done about ${what}?`, body: <p>{rules.map((r) => `${r}: ${RULES[r]}`).join('. ')}.</p>, yes: 'Write it down', input: { label: 'What was done', placeholder: 'Probe cleaned, calibrated, control measured again', long: true, max: 500 }, run: (action) => send('POST', `/lab/qc/results/${id}/action`, { action }) }).then((r) => { if (r !== null) fresh(qc) })
  return (
    <div className="space-y-8 text-sm">
      {d.needAction.length > 0 && (
        <section className="rounded-2xl bg-red-50 p-4 ring-1 ring-red-200">
          <h2 className="font-semibold text-red-800">Failed controls that nobody has answered</h2>
          <ul className="mt-2 space-y-2">{d.needAction.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="mr-auto"><b className="font-semibold">{r.testName}</b>{r.machine && `, ${r.machine}`}: {r.control} was {r.value} {r.unit}, {when(r.measuredAt)} ({r.rules.join(', ')})</span>{enter && <Button size="sm" variant="ghost" onClick={() => void answer(r.id, `${r.testName}, ${r.control}`, r.rules)}>Write what was done</Button>}</li>)}</ul>
          <p className="mt-2 text-red-800">Then measure the control again. Only a passed one clears the test.</p>
        </section>
      )}
      <section>
        <Head title="Controls now" sub="One line for each test and machine that has a control material.">{enter && d.controls.some((c) => c.targets.length && !c.expired) && <Button onClick={() => setEntering(true)}><Plus size={16} /> Enter controls</Button>}</Head>
        <Table label="Controls now" dense minWidth={620} head={['Test', 'Measured', 'State', { label: '', sr: 'Chart', right: true }]} empty={!d.groups.length && <Empty>No control has a mean and SD yet. {manage ? 'Add your control material below, then its targets.' : 'Ask your pathologist to set them up.'}</Empty>}>
          {d.groups.map((g) => <tr key={keyOf(g)}><td><b className="font-semibold">{g.testName}</b>{g.unit && <span className="text-muted"> ({g.unit})</span>}</td><td>{g.machine ?? 'By hand'}</td><td><Pill className={STATE[g.state][1]}>{STATE[g.state][0]}</Pill>{g.words && <span className="ml-2 text-muted">{g.words}</span>}</td><td className="text-right"><Button size="sm" variant="quiet" aria-pressed={chosen && keyOf(chosen) === keyOf(g)} aria-label={`Chart of ${g.testName}, ${g.machine ?? 'by hand'}`} onClick={() => setAt(keyOf(g))}>{chosen && keyOf(chosen) === keyOf(g) ? 'Shown below' : 'Chart'}</Button></td></tr>)}
        </Table>
      </section>
      {chosen && <Chart key={keyOf(chosen)} g={chosen} manage={manage} answer={enter ? answer : undefined} />}
      <Materials d={d} manage={manage} />
      <Month />
      <Notes d={d} enter={enter} />
      {entering && <Enter d={d} onClose={() => setEntering(false)} />}
    </div>
  )
}

function Enter({ d, onClose }: { d: Data; onClose: () => void }) {
  const qc = useQueryClient(), [v, setV] = useState<Record<string, string>>({}), rows = d.controls.filter((c) => !c.expired).flatMap((c) => c.targets.map((t) => ({ c, t }))).sort((a, b) => `${a.t.testName}${a.t.machine}${a.c.level}`.localeCompare(`${b.t.testName}${b.t.machine}${b.c.level}`))
  const entries = Object.entries(v).filter(([, x]) => x.trim() !== '').map(([targetId, x]) => ({ targetId, value: Number(x) })), bad = entries.some((e) => !Number.isFinite(e.value) || Number(e.value.toFixed(4)) !== e.value)
  const save = useMutation({ mutationFn: () => send<{ results: { id: string; testName: string; control: string; outcome: Outcome; rules: Rule[] }[] }>('POST', '/lab/qc/results', { entries }), onSuccess: () => fresh(qc) })
  if (save.data) {
    const off = save.data.results.filter((r) => r.outcome !== 'OK')
    return <Modal title={off.some((r) => r.outcome === 'REJECTED') ? 'A control failed' : 'Controls saved'} onClose={onClose} dirty={false}><div className="space-y-4 text-sm">{off.length ? <ul className="space-y-2">{off.map((r) => <li key={r.id}><b className="font-semibold">{r.testName}, {r.control}</b>: <span className={OUT[r.outcome][1]}>{OUT[r.outcome][0]}</span>. {r.rules.map((x) => `${x}: ${RULES[x]}`).join('. ')}.</li>)}</ul> : <p>All {save.data.results.length} passed.</p>}{off.some((r) => r.outcome === 'REJECTED') && <p>Find the cause, write down what was done, and measure the control again.</p>}<div className="flex justify-end"><Button autoFocus onClick={onClose}>Done</Button></div></div></Modal>
  }
  return (
    <Modal title="Enter controls" onClose={onClose} size="lg" dirty={entries.length > 0}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (entries.length && !bad && !save.isPending) save.mutate() }}>
        <p className="text-muted">Type what was measured. Leave the others empty.</p>
        <div className="divide-y divide-line rounded-xl ring-1 ring-line">{rows.map(({ c, t }, i) => { const x = v[t.id] ?? '', z = x.trim() !== '' && Number.isFinite(Number(x)) ? (Number(x) - t.mean) / t.sd : null; return (
          <div key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5"><label htmlFor={`q-${t.id}`} className="min-w-48 flex-1"><b className="font-semibold">{t.testName}</b><span className="block text-xs text-muted">{c.name} {c.level}, lot {c.lot}{t.machine ? `, ${t.machine}` : ''}</span></label><input id={`q-${t.id}`} className={`${inputCls} !w-28 tabular-nums`} inputMode="decimal" autoFocus={i === 0} autoComplete="off" value={x} onChange={(e) => setV({ ...v, [t.id]: num(e.target.value) })} /><span className="w-14 text-muted">{t.unit}</span><span className={clsx('w-40 text-xs', z !== null && Math.abs(z) > 3 ? 'font-semibold text-red-700' : z !== null && Math.abs(z) > 2 ? 'font-medium text-amber-800' : 'text-muted')}>{z === null ? `Mean ${t.mean}, SD ${t.sd}` : `${z > 0 ? '+' : ''}${z.toFixed(1)} SD from the mean`}</span></div>
        ) })}</div>
        {bad && <p className="text-red-600">Use plain numbers with at most 4 digits after the point.</p>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!entries.length || bad || save.isPending}>{save.isPending ? 'Saving…' : entries.length ? `Save ${entries.length}` : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

const SHAPE = ['Circle', 'Diamond', 'Triangle'] as const
const mark = (shape: number, x: number, y: number, r: number) => shape % 3 === 0 ? `M${x - r},${y}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0` : shape % 3 === 1 ? `M${x},${y - r * 1.3}L${x + r * 1.3},${y}L${x},${y + r * 1.3}L${x - r * 1.3},${y}Z` : `M${x},${y - r * 1.2}L${x + r * 1.2},${y + r}L${x - r * 1.2},${y + r}Z`

/** Levey-Jennings: every value in SD from its own mean, so that all levels stand on one chart. */
function Chart({ g, manage, answer }: { g: Group; manage: boolean; answer?: (id: string, what: string, rules: Rule[]) => Promise<void> }) {
  const [days, setDays] = useState('30'), [pick, setPick] = useState<string | null>(null), qc = useQueryClient(), ask = useAsk()
  const q = useQuery({ queryKey: ['lab-qc', 'chart', keyOf(g), days], queryFn: () => api<{ more: boolean; results: Point[] }>(`/lab/qc/results?testId=${g.testId}${g.machineId ? `&machineId=${g.machineId}` : ''}&days=${days}`) })
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(640)
  useLayoutEffect(() => { const el = box.current; if (!el) return; const see = () => setW(Math.max(260, el.clientWidth)); see(); const o = new ResizeObserver(see); o.observe(el); return () => o.disconnect() }, [])
  const list = q.data?.results ?? [], live = list.filter((p) => !p.withdrawn), names = [...new Set(live.map((p) => p.controlId))], H = 250, L = 52, x = (i: number) => L + 12 + (live.length < 2 ? (w - L - 24) / 2 : (i / (live.length - 1)) * (w - L - 28)), z = (p: Point) => (p.value - p.mean) / p.sd, y = (s: number) => 14 + ((4 - Math.max(-4, Math.min(4, s))) / 8) * (H - 44)
  const withdraw = (p: Point) => ask({ title: 'Take this value out?', body: `${p.control}: ${p.value} ${g.unit ?? ''}, ${when(p.measuredAt)}. Only for a typing mistake or a wrong tube. A control that failed stays, with what was done about it. The value stays in the list and on the month's paper.`, yes: 'Take it out', danger: true, input: { label: 'Why?' }, run: (reason) => send('POST', `/lab/qc/results/${p.id}/withdraw`, { reason }) }).then((r) => { if (r !== null) fresh(qc) })
  return (
    <section>
      <Head title={`${g.testName}, ${g.machine ?? 'by hand'}`} sub="Levey-Jennings chart: how many SD each value lies from its mean, in the order measured."><Select className="!w-40" value={days} onChange={setDays} ariaLabel="How far back" options={[{ value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last year' }]} /></Head>
      <div ref={box} className="rounded-2xl p-3 ring-1 ring-line">
        <Load q={q} what="The chart">{() => !live.length ? <Empty>No control was measured in this time.</Empty> : (<>
          <svg width={w - 24} height={H} viewBox={`0 0 ${w} ${H}`} className="block max-w-full" role="img" aria-label={`Levey-Jennings chart of ${g.testName}. The same values are in the table below.`}>
            <rect x={L} y={y(2)} width={w - L - 8} height={y(-2) - y(2)} fill="var(--color-surface)" />
            {[3, 2, 1, 0, -1, -2, -3].map((s) => <g key={s}><line x1={L} x2={w - 8} y1={y(s)} y2={y(s)} stroke={Math.abs(s) === 3 ? 'var(--color-red-600)' : Math.abs(s) === 2 ? 'var(--color-amber-600)' : s === 0 ? 'var(--color-muted)' : 'var(--color-line)'} strokeWidth={s === 0 ? 1.5 : 1} strokeDasharray={Math.abs(s) === 2 ? '6 4' : undefined} /><text x={L - 8} y={y(s) + 4} textAnchor="end" fontSize="12" fill="var(--color-muted)">{s === 0 ? 'Mean' : `${s > 0 ? '+' : '−'}${Math.abs(s)} SD`}</text></g>)}
            {names.map((n, k) => <path key={n} d={live.flatMap((p, i) => (p.controlId === n ? [`${x(i).toFixed(1)},${y(z(p)).toFixed(1)}`] : [])).map((s, i) => `${i ? 'L' : 'M'}${s}`).join(' ')} fill="none" stroke={chartColor(k)} strokeWidth="1.5" strokeOpacity="0.55" />)}
            {live.map((p, i) => { const k = names.indexOf(p.controlId), bad = p.outcome === 'REJECTED'; return <g key={p.id} onMouseEnter={() => setPick(p.id)} onMouseLeave={() => setPick(null)}><circle cx={x(i)} cy={y(z(p))} r="12" fill="transparent" />{bad && <rect x={x(i) - 8} y={y(z(p)) - 8} width="16" height="16" fill="none" stroke="var(--color-red-600)" strokeWidth="2" />}<path d={mark(k, x(i), y(z(p)), pick === p.id ? 6 : 4.5)} fill={chartColor(k)} /></g> })}
            <text x={L + 4} y={H - 8} fontSize="12" fill="var(--color-muted)">{when(live[0]!.measuredAt)}</text>{live.length > 1 && <text x={w - 8} y={H - 8} textAnchor="end" fontSize="12" fill="var(--color-muted)">{when(live[live.length - 1]!.measuredAt)}</text>}
          </svg>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">{names.map((n, k) => <span key={n} className="inline-flex items-center gap-1.5"><svg width="12" height="12" aria-hidden><path d={mark(k, 6, 6, 4)} fill={chartColor(k)} /></svg>{live.find((p) => p.controlId === n)!.control}, lot {live.find((p) => p.controlId === n)!.lot}<span className="sr-only">, {SHAPE[k % 3]}</span></span>)}<span className="inline-flex items-center gap-1.5"><span className="size-3 border-2 border-red-600" />Failed</span></div>
        </>)}</Load>
      </div>
      {list.length > 0 && <div className="mt-3 max-h-80 overflow-y-auto"><Table label={`Values of ${g.testName}`} dense minWidth={720} head={['Measured', 'Control', { label: 'Value', right: true }, { label: 'SD off', right: true }, 'Result', { label: '', sr: 'Actions' }]}>
        {[...list].reverse().map((p) => <tr key={p.id} className={clsx(p.withdrawn && 'text-muted', pick === p.id && 'bg-surface')}><td className="whitespace-nowrap">{when(p.measuredAt)}<span className="block text-xs text-muted">{p.byMachine ? 'by the analyser' : p.enteredBy ?? 'unknown'}</span></td><td>{p.control}<span className="block text-xs text-muted">lot {p.lot}, mean {p.mean}, SD {p.sd}</span></td><td className={clsx('text-right tabular-nums', p.withdrawn && 'line-through')}>{p.value} {g.unit}</td><td className="text-right tabular-nums">{z(p).toFixed(1)}</td><td>{p.withdrawn ? `Taken out: ${p.withdrawn.reason} (${p.withdrawn.by ?? 'unknown'})` : <><span className={OUT[p.outcome][1]}>{OUT[p.outcome][0]}</span>{p.rules.length > 0 && <span title={p.rules.map((r) => RULES[r]).join('. ')}> {p.rules.join(', ')}</span>}{p.action && <span className="block text-xs text-muted">{p.action} ({p.actionBy ?? 'unknown'})</span>}</>}</td><td className="text-right">{!p.withdrawn && (manage || (answer && p.outcome === 'REJECTED' && !p.action)) && <RowMenu label={`Actions for ${p.control}, ${when(p.measuredAt)}`} items={[!!answer && p.outcome === 'REJECTED' && !p.action && { label: 'Write what was done', onSelect: () => void answer(p.id, `${g.testName}, ${p.control}`, p.rules) }, manage && { label: 'Take the value out', danger: true, hint: 'Typed wrong or a wrong tube', onSelect: () => void withdraw(p) }]} />}</td></tr>)}
      </Table>{q.data?.more && <p className="p-2 text-muted">The newest 1,000 values are shown.</p>}</div>}
    </section>
  )
}

function Materials({ d, manage }: { d: Data; manage: boolean }) {
  const qc = useQueryClient(), ask = useAsk(), [edit, setEdit] = useState<Control | true | null>(null), [targets, setTargets] = useState<Control | null>(null)
  return (
    <section>
      <Head title="Control materials" sub="Means and SDs are your laboratory's own, or from the leaflet of the lot until you have them. None are supplied.">{manage && <Button variant="ghost" onClick={() => setEdit(true)}><Plus size={16} /> Add a material</Button>}</Head>
      <Table label="Control materials" minWidth={640} head={['Material', 'Lot', 'Expires', 'Tests', { label: '', sr: 'Actions' }]} empty={!d.controls.length && <Empty>No control material yet.</Empty>}>
        {d.controls.map((c) => <tr key={c.id}><td><b className="font-semibold">{c.name} {c.level}</b>{c.label && <span className="block text-xs text-muted">Label {c.label}</span>}</td><td>{c.lot}</td><td className={clsx(c.expired && 'font-semibold text-red-700')}>{day(c.expiresOn)}{c.expired && ', expired'}</td><td>{c.targets.length ? [...new Set(c.targets.map((t) => t.testName))].join(', ') : <span className="text-amber-800">No mean and SD yet</span>}</td><td className="text-right">{manage && <RowMenu label={`Actions for ${c.name} ${c.level}`} items={[{ label: 'Means and SDs', onSelect: () => setTargets(c) }, { label: 'Change', onSelect: () => setEdit(c) }, { label: 'Stop using it', danger: true, onSelect: () => void ask({ title: `Stop using ${c.name} ${c.level}, lot ${c.lot}?`, body: 'Its values stay on the charts and papers. A new lot is added as a new material.', yes: 'Stop using it', danger: true, run: () => send('PATCH', `/lab/qc/controls/${c.id}`, { ended: true }) }).then((r) => { if (r !== null) fresh(qc) }) }]} />}</td></tr>)}
      </Table>
      {edit && <MaterialModal c={edit === true ? undefined : edit} onClose={() => setEdit(null)} />}
      {targets && <Targets c={targets} d={d} onClose={() => setTargets(null)} />}
    </section>
  )
}

function MaterialModal({ c, onClose }: { c?: Control; onClose: () => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ name: c?.name ?? '', level: c?.level ?? '', lot: c?.lot ?? '', expiresOn: c?.expiresOn ?? '', label: c?.label ?? '' }), ready = f.name.trim().length >= 2 && f.level.trim() && f.lot.trim() && f.expiresOn
  const save = useMutation({ mutationFn: () => (c ? send('PATCH', `/lab/qc/controls/${c.id}`, { name: f.name.trim(), expiresOn: f.expiresOn, label: f.label.trim() || null }) : send('POST', '/lab/qc/controls', { ...f, label: f.label.trim() || null })), onSuccess: () => { fresh(qc); toast('Saved'); onClose() } })
  const text = (k: keyof typeof f, label: string, hint?: string, off = false) => <Field label={label} hint={hint}><input className={inputCls} disabled={off} maxLength={40} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  return <Modal title={c ? `Change ${c.name} ${c.level}` : 'Add a control material'} onClose={onClose}><form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}><div className="grid gap-3 sm:grid-cols-2">{text('name', 'Name')}{text('level', 'Level', 'Such as 1, 2, normal, high', !!c)}{text('lot', 'Lot', c ? 'A new lot is a new material' : undefined, !!c)}<Field label="Expires on"><input type="date" className={inputCls} value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field></div>{text('label', 'Label on its tube (optional)', 'What an analyser reads. Its values are then taken as controls, never as a patient.')}<Problem error={save.error} /><div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div></form></Modal>
}

function Targets({ c, d, onClose }: { c: Control; d: Data; onClose: () => void }) {
  const qc = useQueryClient(), tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<LabTest[]>('/lab/tests') }), [rows, setRows] = useState(c.targets.map((t) => ({ testId: t.testId, machineId: t.machineId ?? '', mean: String(t.mean), sd: String(t.sd) })))
  const set = (i: number, p: Partial<(typeof rows)[number]>) => setRows((l) => l.map((r, j) => (j === i ? { ...r, ...p } : r))), full = rows.filter((r) => r.testId), ready = full.every((r) => r.mean !== '' && Number.isFinite(Number(r.mean)) && Number(r.sd) > 0)
  const save = useMutation({ mutationFn: () => send('PUT', `/lab/qc/controls/${c.id}/targets`, { targets: full.map((r) => ({ testId: r.testId, machineId: r.machineId || null, mean: Number(r.mean), sd: Number(r.sd) })) }), onSuccess: () => { fresh(qc); toast('Saved'); onClose() } })
  return (
    <Modal title={`${c.name} ${c.level}, lot ${c.lot}`} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <p className="text-muted">In the unit of the test. A changed mean or SD starts the counting of the rules again; values judged before keep what they were judged by.</p>
        <Load q={tests} what="The tests">{(all) => <div className="space-y-2">{rows.map((r, i) => { const t = all.find((x) => x.id === r.testId), n = t?.name ?? `row ${i + 1}`; return <div key={i} className="flex flex-wrap items-center gap-2"><Select className="!w-auto min-w-40 flex-1" value={r.testId} onChange={(testId) => set(i, { testId })} ariaLabel="Test" options={[{ value: '', label: 'Choose a test' }, ...all.map((x) => ({ value: x.id, label: x.name, hint: x.unit ?? undefined }))]} />{d.machines.length > 0 && <Select className="!w-40" value={r.machineId} onChange={(machineId) => set(i, { machineId })} ariaLabel={`Measured on, ${n}`} options={[{ value: '', label: 'By hand' }, ...d.machines.map((m) => ({ value: m.id, label: m.name }))]} />}<input className={`${inputCls} !w-20`} inputMode="decimal" placeholder="Mean" aria-label={`Mean, ${n}`} value={r.mean} onChange={(e) => set(i, { mean: num(e.target.value) })} /><input className={`${inputCls} !w-20`} inputMode="decimal" placeholder="SD" aria-label={`SD, ${n}`} value={r.sd} onChange={(e) => set(i, { sd: num(e.target.value) })} /><button type="button" aria-label={`Remove ${n}`} className="grid size-10 place-items-center rounded-lg text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200" onClick={() => setRows((l) => l.filter((_, j) => j !== i))}><X size={16} /></button></div> })}</div>}</Load>
        <Button type="button" size="sm" variant="ghost" onClick={() => setRows((l) => [...l, { testId: '', machineId: '', mean: '', sd: '' }])}><Plus size={14} /> Add a test</Button>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}

function Month() {
  const now = new Date(Date.now() + 19_800_000), [m, setM] = useState(now.toISOString().slice(0, 7)), get = useMutation({ mutationFn: (what: 'pdf' | 'csv') => (what === 'pdf' ? openFile(`/lab/qc/report.pdf?month=${m}`) : downloadFile(`/lab/qc/export.csv?month=${m}`, `quality-control-${m}.csv`)) })
  const months = Array.from({ length: 24 }, (_, i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)); return { value: d.toISOString().slice(0, 7), label: d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) } })
  return <section><Head title="The month on paper" sub="Mean, SD and CV of every control, its chart, each failure with what was done, and the notes." /><div className="flex flex-wrap items-center gap-2"><Select className="!w-52" value={m} onChange={setM} ariaLabel="Month" options={months} /><Button variant="ghost" disabled={get.isPending} onClick={() => get.mutate('pdf')}><Printer size={16} /> Open the report</Button><Button variant="ghost" disabled={get.isPending} onClick={() => get.mutate('csv')}><Download size={16} /> Spreadsheet</Button></div><div className="mt-2 empty:hidden"><Problem error={get.error} /></div></section>
}

function Notes({ d, enter }: { d: Data; enter: boolean }) {
  const qc = useQueryClient(), q = usePaged<{ id: string; text: string; machine: string | null; at: string; by: string | null }>(['lab-qc', 'notes'], '/lab/qc/notes', {}, { size: 10 }), [text, setText] = useState(''), [machineId, setMachine] = useState('')
  const save = useMutation({ mutationFn: () => send('POST', '/lab/qc/notes', { text: text.trim(), machineId: machineId || null }), onSuccess: () => { setText(''); fresh(qc); toast('Written down') } })
  return (
    <section>
      <Head title="Notes on the machines" sub="Service, new reagent, calibration, in a sentence. They stand on the month's paper." />
      {enter && <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3 && !save.isPending) save.mutate() }}>{d.machines.length > 0 && <Select className="!w-48" value={machineId} onChange={setMachine} ariaLabel="About which machine" options={[{ value: '', label: 'The laboratory' }, ...d.machines.map((m) => ({ value: m.id, label: m.name }))]} />}<input className={`${inputCls} min-w-56 flex-1`} aria-label="Note" placeholder="What was done" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /><Button type="submit" variant="ghost" disabled={text.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : 'Write it down'}</Button></form>}
      <Problem error={save.error} />
      <Load q={q} what="The notes">{({ rows: l }) => (l.length ? <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{l.map((n) => <li key={n.id} className="px-4 py-2.5"><span>{n.text}</span><span className="block text-xs text-muted">{[n.machine, n.by, when(n.at)].filter(Boolean).join(' · ')}</span></li>)}</ul> : <p className="text-muted">Nothing written down yet.</p>)}</Load>
      {q.pager}
    </section>
  )
}
