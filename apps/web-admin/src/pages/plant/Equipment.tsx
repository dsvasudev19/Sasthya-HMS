import { ASSET_CATEGORIES, type AssetCategory } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { Plus, Wrench } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { Kpi } from '../../components/charts'
import Select from '../../components/Select'
import { Empty, Load, LoadError, Loading, Notice, Pill, Problem, Tabs } from '../../components/States'
import { Button, Field, inputCls, Modal, numCls, PageHeader, rowCls, SearchBox, Table, Toolbar } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { useOlder } from '../../lib/older'
import { AssetForm } from './AssetForm'
import Incidents from './Incidents'
import { JobModal } from './Job'
import { ASSET_STATUS, JOB_KIND, JOB_STATUS, type Asset, type Job, type Overview } from './equipment'
import { CodeField, DownloadButton, PILL, useSend } from './parts'

interface Looked { assetNo: string; name: string; make: string | null; model: string | null; department: string | null; location: string | null; status: string; openFault: { workNo: string; reportedAt: string } | null }

/** For everyone on the staff: scan the label, say what is wrong, done. */
export function FaultForm({ onDone, code: given = '' }: { onDone?: () => void; code?: string }) {
  const [code, setCode] = useState(given)
  const [asked, setAsked] = useState(given)
  const [f, setF] = useState({ problem: '', unusable: '' as '' | 'yes' | 'no', urgent: false })
  const [sent, setSent] = useState<{ workNo: string; again: boolean; asset: { name: string } } | null>(null)
  const found = useQuery({ queryKey: ['equipment', 'lookup', asked], queryFn: () => api<Looked>(`/equipment/lookup?code=${encodeURIComponent(asked)}`), enabled: asked.trim().length >= 2 })
  const send = useSend<{ workNo: string; again: boolean; asset: { name: string } }>('equipment', { done: (r) => { setSent(r); setCode(''); setAsked(''); setF({ problem: '', unusable: '', urgent: false }) } })
  const a = asked && asked === code ? found.data : undefined
  if (sent) return (
    <div role="status" className="space-y-4 rounded-2xl bg-emerald-50 p-5 text-sm text-emerald-900 ring-1 ring-emerald-200">
      <p className="text-base font-semibold">{sent.again ? `Added to the report that was already open, ${sent.workNo}` : `Reported as ${sent.workNo}`}</p>
      <p>{sent.asset.name}: the people who look after equipment can see it now.</p>
      <div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setSent(null)}>Report another</Button>{onDone && <Button onClick={onDone}>Done</Button>}</div>
    </div>
  )
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (a && f.unusable) send.mutate({ path: '/equipment/faults', body: { code: a.assetNo, problem: f.problem, unusable: f.unusable === 'yes', urgent: f.urgent } }) }}>
      <CodeField label="Number on the equipment label" value={code} onChange={setCode} onCode={setAsked} autoFocus={!given} hint="Scan the barcode, or type the number (such as EQ-00012) and press Find" />
      {code.trim().length >= 2 && asked !== code && <Button type="button" variant="ghost" onClick={() => setAsked(code)}>Find</Button>}
      {asked === code && found.isFetching && <p role="status" className="text-sm text-muted">Looking…</p>}
      {asked === code && !found.isFetching && found.error && <Problem error={found.error} />}
      {a && (
        <>
          <div className="rounded-xl bg-surface p-4 text-sm ring-1 ring-line"><p className="font-semibold">{a.name}</p><p className="text-muted">{[a.make, a.model, a.department, a.location].filter(Boolean).join(' · ') || a.assetNo}</p>{a.openFault && <p className="mt-1.5 font-medium text-amber-800">Already reported ({a.openFault.workNo}, {fmtDate(a.openFault.reportedAt)}). What you write is added to that report.</p>}</div>
          <Field label="What is wrong?" required><textarea className={inputCls} rows={3} value={f.problem} onChange={(e) => setF({ ...f, problem: e.target.value })} placeholder="No suction, although the motor runs" /></Field>
          <Field label="Can it still be used safely?" group required>
            <div className="flex flex-wrap gap-2">{([['no', 'Yes, it can be used'], ['yes', 'No, take it out of use']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={f.unusable === v} onClick={() => setF({ ...f, unusable: v })} className={`rounded-xl px-4 py-2.5 text-sm font-semibold outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${f.unusable === v ? (v === 'yes' ? 'bg-red-600 text-white ring-red-600' : 'bg-brand-700 text-white ring-brand-700') : 'bg-white ring-line hover:bg-surface'}`}>{l}</button>)}</div>
          </Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.urgent} onChange={(e) => setF({ ...f, urgent: e.target.checked })} /> A patient needs it now</label>
          <Problem error={send.error} />
          <Button type="submit" disabled={f.problem.trim().length < 3 || !f.unusable || send.isPending || a.status === 'CONDEMNED'}>{send.isPending ? 'Sending…' : 'Report the fault'}</Button>
          {a.status === 'CONDEMNED' && <p className="text-sm text-muted">This equipment has been condemned, so nothing can be reported on it.</p>}
        </>
      )}
    </form>
  )
}

function Jobs({ overview }: { overview?: Overview }) {
  const [show, setShow] = useState<'open' | 'closed'>('open')
  const [open, setOpen] = useState<string | null>(null)
  const q = useOlder<Job>(['equipment', 'work', show], `/equipment/work?show=${show}`, 200)
  return (
    <>
      <Toolbar><Select className="!w-52" ariaLabel="Which jobs" value={show} onChange={setShow} options={[{ value: 'open', label: 'Open jobs' }, { value: 'closed', label: 'Finished and cancelled' }]} />{!!overview?.urgentWork && show === 'open' && <Pill className={PILL.bad}>{overview.urgentWork} urgent</Pill>}</Toolbar>
      {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The jobs" /> : (
        <Table label="Jobs" minWidth={820} head={['Job', 'Equipment', 'What for', 'Reported', 'With', { label: 'Status' }]} empty={!q.data?.length && <Empty>{show === 'open' ? 'No open jobs. Breakdowns that anyone reports, and planned maintenance that has been started, appear here.' : 'No finished jobs yet.'}</Empty>}>
          {q.data?.map((w) => (
            <tr key={w.id} className={rowCls} onClick={() => setOpen(w.id)}>
              <td><button className="font-semibold text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(w.id) }}>{w.workNo}</button><p className="text-xs text-muted">{JOB_KIND[w.kind]}</p></td>
              <td><p className="font-medium">{w.asset.name}</p><p className="text-xs text-muted">{[w.asset.assetNo, w.asset.department, w.asset.location].filter(Boolean).join(' · ')}</p></td>
              <td className="max-w-72"><p className="line-clamp-2">{w.problem}</p>{w.urgent && show === 'open' && <Pill className={PILL.bad}>Urgent</Pill>}</td>
              <td className="whitespace-nowrap">{fmtDate(w.reportedAt)}<p className="text-xs text-muted">{w.reportedByName}</p></td>
              <td>{w.assigneeName ?? w.vendor ?? <span className="text-muted">Nobody yet</span>}</td>
              <td><Pill className={PILL[JOB_STATUS[w.status]!.tone]}>{JOB_STATUS[w.status]!.label}</Pill></td>
            </tr>))}
        </Table>)}
      {q.older}
      {open && <JobModal id={open} onClose={() => setOpen(null)} />}
    </>
  )
}

function Register() {
  const { can, canStart } = useAuth()
  const nav = useNavigate()
  const [f, setF] = useState({ q: '', status: '', category: '' })
  const [adding, setAdding] = useState(false)
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString()
  const q = useOlder<Asset>(['equipment', 'assets', query], `/equipment/assets?${query}`, 200)
  const add = can('equipment:write') && canStart('equipment')
  return (
    <>
      <Toolbar>
        <SearchBox label="Search equipment" placeholder="Name, number, make, serial, place" value={f.q} onChange={(v) => setF({ ...f, q: v })} className="flex-1" />
        <Select className="!w-44" ariaLabel="Status" value={f.status} onChange={(status) => setF({ ...f, status })} options={[{ value: '', label: 'Any status' }, ...Object.entries(ASSET_STATUS).map(([value, s]) => ({ value, label: s.label }))]} />
        <Select className="!w-56" ariaLabel="Category" value={f.category} onChange={(category) => setF({ ...f, category })} options={[{ value: '', label: 'All categories' }, ...Object.entries(ASSET_CATEGORIES).map(([value, label]) => ({ value, label }))]} />
        <DownloadButton path={`/equipment/export/register?${query}`} name="equipment-register.csv">Spreadsheet</DownloadButton>
        {add && <Button variant="ghost" onClick={() => setAdding(true)}><Plus size={16} /> Add equipment</Button>}
      </Toolbar>
      {q.isLoading ? <Loading /> : q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The register" /> : (
        <Table label="Equipment register" minWidth={820} head={['Equipment', 'Category', 'Place', 'Next due', 'Contract until', 'Status']} empty={!q.data?.length && <Empty action={add && !query ? <Button onClick={() => setAdding(true)}><Plus size={16} /> Add equipment</Button> : undefined}>{query ? 'Nothing matches.' : 'No equipment yet. Add each machine once, print its label and stick it on: from then on anyone can report a fault by scanning it.'}</Empty>}>
          {q.data?.map((a) => (
            <tr key={a.id} className={rowCls} onClick={() => nav(`/equipment/${a.id}`)}>
              <td><Link to={`/equipment/${a.id}`} className="font-semibold text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>{a.name}</Link><p className="text-xs text-muted">{[a.assetNo, a.make, a.model].filter(Boolean).join(' · ')}</p></td>
              <td>{ASSET_CATEGORIES[a.category as AssetCategory] ?? a.category}</td>
              <td>{[a.department, a.location].filter(Boolean).join(', ') || '-'}{a.theatre && <p className="text-xs text-muted">{a.theatre.name}</p>}</td>
              <td className={a.nextDue && a.nextDue < new Date().toISOString().slice(0, 10) ? 'font-semibold text-red-600' : ''}>{fmtDate(a.nextDue)}</td>
              <td>{a.contractKind === 'NONE' ? '-' : <>{fmtDate(a.contractUntil)}<p className="text-xs text-muted">{a.contractKind}</p></>}</td>
              <td><Pill className={PILL[ASSET_STATUS[a.status]!.tone]}>{ASSET_STATUS[a.status]!.label}</Pill></td>
            </tr>))}
        </Table>)}
      {q.older}
      {adding && <AssetForm onClose={() => setAdding(false)} onSaved={(a) => nav(`/equipment/${a.id}`)} />}
    </>
  )
}

interface Due { schedules: { id: string; title: string; kind: string; nextDue: string; overdue: boolean; assigneeName: string | null; vendor: string | null; work: { id: string; workNo: string } | null; asset: { id: string; assetNo: string; name: string; department: string | null; location: string | null } }[]; ending: { id: string; assetNo: string; name: string; contractKind: string; contractWith: string | null; contractPhone: string | null; contractUntil: string | null; warrantyUntil: string | null }[]; today: string }
function DueList() {
  const { can } = useAuth()
  const [within, setWithin] = useState('30')
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['equipment', 'due', within], queryFn: () => api<Due>(`/equipment/due?within=${within}`) })
  const start = useSend<{ id: string; workNo: string }>('equipment', { said: (w) => `${w.workNo} opened`, done: (w) => setOpen(w.id) })
  return (
    <>
      <Toolbar><Select className="!w-56" ariaLabel="How far ahead" value={within} onChange={setWithin} options={[{ value: '0', label: 'Late or due today' }, { value: '7', label: 'Up to 7 days ahead' }, { value: '30', label: 'Up to 30 days ahead' }, { value: '90', label: 'Up to 90 days ahead' }]} /></Toolbar>
      <Problem error={start.error} />
      <Load q={q} what="What is due">{(d) => (
        <div className="space-y-6">
          <Table label="Maintenance and calibration due" minWidth={760} head={['Due', 'Equipment', 'What', 'Who', { label: '', sr: 'Action' }]} empty={d.schedules.length === 0 && <Empty>Nothing is due in this time. Plans are made on each machine's own page.</Empty>}>
            {d.schedules.map((s) => (
              <tr key={s.id}>
                <td className="whitespace-nowrap">{fmtDate(s.nextDue)}{s.overdue && <p><Pill className={PILL.bad}>{Math.round((Date.parse(d.today) - Date.parse(s.nextDue)) / 86_400_000)} days late</Pill></p>}</td>
                <td><Link to={`/equipment/${s.asset.id}`} className="font-semibold text-brand-700 hover:underline">{s.asset.name}</Link><p className="text-xs text-muted">{[s.asset.assetNo, s.asset.department, s.asset.location].filter(Boolean).join(' · ')}</p></td>
                <td>{s.title}<p className="text-xs text-muted">{JOB_KIND[s.kind]}</p></td><td>{s.assigneeName ?? s.vendor ?? <span className="text-muted">Nobody named</span>}</td>
                <td className="text-right">{s.work ? <Button size="sm" variant="quiet" onClick={() => setOpen(s.work!.id)}>Open {s.work.workNo}</Button> : can('equipment:write') && <Button size="sm" variant="ghost" disabled={start.isPending} onClick={() => start.mutate({ path: `/equipment/schedules/${s.id}/work` })}><Wrench size={13} /> Start the job</Button>}</td>
              </tr>))}
          </Table>
          <div><h2 className="mb-2 font-semibold">Contracts and warranties ending within 60 days</h2>
            <Table label="Contracts and warranties ending" minWidth={680} head={['Equipment', 'What ends', 'On', 'With']} empty={d.ending.length === 0 && <Empty>None.</Empty>}>
              {d.ending.flatMap((a) => [...(a.contractKind !== 'NONE' && a.contractUntil && Date.parse(a.contractUntil) <= Date.parse(d.today) + 60 * 86_400_000 ? [{ a, what: a.contractKind, on: a.contractUntil, who: [a.contractWith, a.contractPhone].filter(Boolean).join(', ') }] : []), ...(a.warrantyUntil && a.warrantyUntil >= d.today && Date.parse(a.warrantyUntil) <= Date.parse(d.today) + 60 * 86_400_000 ? [{ a, what: 'Warranty', on: a.warrantyUntil, who: '' }] : [])]).map((x) => (
                <tr key={x.a.id + x.what}><td><Link to={`/equipment/${x.a.id}`} className="font-semibold text-brand-700 hover:underline">{x.a.name}</Link> <span className="text-xs text-muted">{x.a.assetNo}</span></td><td>{x.what}</td><td className="whitespace-nowrap">{fmtDate(x.on)} {x.on < d.today && <Pill className={PILL.bad}>Ended</Pill>}</td><td>{x.who || '-'}</td></tr>))}
            </Table></div>
        </div>)}</Load>
      {open && <JobModal id={open} onClose={() => setOpen(null)} />}
    </>
  )
}

interface ReportRow { id: string; assetNo: string; name: string; category: string; status: string; countedHours: number; downHours: number; uptimePct: number | null; breakdowns: number; planned: number; labourPaise: number; partsPaise: number; contractPaise: number; totalPaise: number }
function Report() {
  const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)
  const [f, setF] = useState({ from: new Date(Date.now() + 19_800_000 - 89 * 86_400_000).toISOString().slice(0, 10), to: today })
  const q = useQuery({ queryKey: ['equipment', 'report', f], queryFn: () => api<{ rows: ReportRow[] }>(`/equipment/report?from=${f.from}&to=${f.to}`), enabled: !!f.from && !!f.to })
  const sort = (r: ReportRow[]) => [...r].sort((a, b) => (a.uptimePct ?? 101) - (b.uptimePct ?? 101) || b.totalPaise - a.totalPaise)
  return (
    <>
      <Toolbar>
        <label className="flex items-center gap-2 text-sm">From <input type="date" className={`${inputCls} !w-40`} max={f.to} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="flex items-center gap-2 text-sm">to <input type="date" className={`${inputCls} !w-40`} max={today} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <DownloadButton path={`/equipment/export/uptime?from=${f.from}&to=${f.to}`} name={`equipment-uptime-${f.from}-to-${f.to}.csv`}>Uptime and cost</DownloadButton>
        <DownloadButton path={`/equipment/export/service?from=${f.from}&to=${f.to}`} name={`equipment-service-${f.from}-to-${f.to}.csv`}>Service history</DownloadButton>
      </Toolbar>
      <Load q={q} what="The report">{({ rows }) => {
        const counted = rows.reduce((s, r) => s + r.countedHours, 0), down = rows.reduce((s, r) => s + r.downHours, 0)
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Uptime, all equipment" value={counted >= 1 ? `${(((counted - down) / counted) * 100).toFixed(1)}%` : '-'} /><Kpi label="Breakdowns reported" value={rows.reduce((s, r) => s + r.breakdowns, 0)} /><Kpi label="Planned jobs done" value={rows.reduce((s, r) => s + r.planned, 0)} /><Kpi label="Spent" value={rupees(rows.reduce((s, r) => s + r.totalPaise, 0))} sub="labour, parts and contracts" /></div>
            <Table label="Uptime and cost" minWidth={860} head={['Equipment', { label: 'Uptime', right: true }, { label: 'Hours out of order', right: true }, { label: 'Breakdowns', right: true }, { label: 'Labour and parts', right: true }, { label: 'Contract share', right: true }, { label: 'Total', right: true }]} empty={rows.length === 0 && <Empty>No equipment in the register yet.</Empty>}>
              {sort(rows).map((r) => <tr key={r.id}><td><Link to={`/equipment/${r.id}`} className="font-semibold text-brand-700 hover:underline">{r.name}</Link> <span className="text-xs text-muted">{r.assetNo}</span></td><td className={numCls}>{r.uptimePct === null ? '-' : `${r.uptimePct}%`}</td><td className={numCls}>{r.downHours.toLocaleString('en-IN')}</td><td className={numCls}>{r.breakdowns}</td><td className={numCls}>{rupees(r.labourPaise + r.partsPaise)}</td><td className={numCls}>{rupees(r.contractPaise)}</td><td className={numCls}>{rupees(r.totalPaise)}</td></tr>)}
            </Table>
            <p className="text-xs text-muted">A machine counts from the day it was installed, or entered here when that is not known, until it is condemned. The price of a contract is spread evenly over its length.</p>
          </div>)
      }}</Load>
    </>
  )
}

interface Ask { id: string; reason: string; askedAt: string; askedByName: string | null; mine: boolean; asset: { id: string; assetNo: string; name: string } }
function Condemning() {
  const { can } = useAuth()
  const q = useQuery({ queryKey: ['equipment', 'condemnations'], queryFn: () => api<Ask[]>('/equipment/condemnations') })
  if (!q.data?.length) return null
  return <div className="mb-4"><Notice title="Waiting for a decision to condemn">{q.data.map((c) => <p key={c.id}><Link className="font-semibold underline" to={`/equipment/${c.asset.id}`}>{c.asset.name} ({c.asset.assetNo})</Link>: {c.reason}. Asked by {c.askedByName}{can('equipment:approve') ? (c.mine ? '. Somebody else has to decide.' : '. Open it to decide.') : '.'}</p>)}</Notice></div>
}

type Tab = 'jobs' | 'due' | 'register' | 'incidents' | 'report'
export default function Equipment() {
  const { can, canStart, isReadOnly } = useAuth()
  const [params, setParams] = useSearchParams()
  const [reporting, setReporting] = useState(false)
  const reads = can('equipment:read')
  const o = useQuery({ queryKey: ['equipment', 'overview'], queryFn: () => api<Overview>('/equipment/overview'), enabled: reads, refetchInterval: 60_000 })
  const tabs = [...(reads ? [{ key: 'jobs' as Tab, label: 'Jobs', count: o.data?.openWork, alert: !!o.data?.urgentWork }, { key: 'due' as Tab, label: 'Due', count: o.data?.overdue, alert: true }, { key: 'register' as Tab, label: 'Register' }] : []), ...(can('equipment:incidents') ? [{ key: 'incidents' as Tab, label: 'Device incidents' }] : []), ...(reads ? [{ key: 'report' as Tab, label: 'Uptime and cost' }] : [])]
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? tabs[0]?.key
  const on = !isReadOnly('equipment') && canStart('equipment')
  return (
    <div className="pb-6">
      <PageHeader title="Equipment" sub="Report a fault by scanning the label. Repairs, maintenance and calibration are followed here.">{reads && <Button onClick={() => setReporting(true)} disabled={!on}><Wrench size={16} /> Report a fault</Button>}</PageHeader>
      {!reads && <section className="mb-6 max-w-xl rounded-2xl p-5 ring-1 ring-line"><h2 className="mb-4 font-semibold">Report a fault</h2><FaultForm /></section>}
      {reads && <Condemning />}
      {reads && o.data && <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Working" value={o.data.working} /><Kpi label="Out of order" value={o.data.down} tone={o.data.down ? 'alert' : 'plain'} /><Kpi label="Maintenance late" value={o.data.overdue} tone={o.data.overdue ? 'alert' : 'plain'} /><Kpi label="Due in 30 days" value={o.data.dueSoon} /></div>}
      {tabs.length > 0 && tab && <><Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={tabs} /><div className="pt-4">{tab === 'jobs' ? <Jobs overview={o.data} /> : tab === 'due' ? <DueList /> : tab === 'register' ? <Register /> : tab === 'incidents' ? <Incidents /> : <Report />}</div></>}
      {reporting && <Modal title="Report a fault" onClose={() => setReporting(false)}><FaultForm onDone={() => setReporting(false)} /></Modal>}
    </div>
  )
}
