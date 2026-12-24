import { ASSET_CATEGORIES, ASSET_FILE_KINDS, type AssetCategory, istDate, type AssetFileKind } from '@hms/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileText, Pencil, Plus, Printer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Empty, Load, MoneyInput, Notice, Pill, Problem, toPaise } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, PageHeader, RowMenu, Table, toast } from '../../components/ui'
import { api, openFile, printPdf, uploadFile } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { AssetForm } from './AssetForm'
import { FaultForm } from './Equipment'
import { JobModal } from './Job'
import { ASSET_STATUS, JOB_KIND, JOB_STATUS, type Asset, type Job } from './equipment'
import { NumberInput, PILL, Section, span, useSend, when } from './parts'

interface Schedule { id: string; kind: string; title: string; every: number; unit: 'DAY' | 'WEEK' | 'MONTH'; nextDue: string; active: boolean; assignedTo: string | null; assigneeName: string | null; vendor: string | null }
interface Paper { id: string; kind: AssetFileKind; title: string; fileName: string; createdAt: string; uploadedByName: string | null }
interface Condemn { id: string; reason: string; disposal: string; residualPaise: number | null; askedBy: string; askedByName: string | null; askedAt: string; decision: string; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null }
interface Detail extends Asset { downSince: string | null; documents: Paper[]; schedules: Schedule[]; work: Job[]; events: { id: string; action: string; detail: string | null; at: string; byName: string | null }[]; condemnations: Condemn[]; downtimes: { id: string; reason: string; fromAt: string; toAt: string | null }[] }

const EVERY = { DAY: ['day', 'days'], WEEK: ['week', 'weeks'], MONTH: ['month', 'months'] } as const
const EVENT: Record<string, string> = { REGISTERED: 'Added to the register', MOVED: 'Moved', CONTRACT: 'Contract', DOWN: 'Out of order', WORKING: 'Back in use', CONDEMN_ASKED: 'Asked to condemn', CONDEMN_REFUSED: 'Not condemned', CONDEMNED: 'Condemned', FAULT: 'Fault reported', REPORTED_AGAIN: 'Reported again', ASSIGNED: 'Assigned', WORK_STARTED: 'Work started', WAITING_PART: 'Waiting for a part', WORK_DONE: 'Work finished', WORK_CANCELLED: 'Job cancelled' }
const DISPOSAL: Record<string, string> = { SCRAP: 'Scrap', SALE: 'Sell', RETURN: 'Return to the maker', E_WASTE: 'Authorised e-waste recycler', OTHER: 'Other' }

function PlanForm({ asset, plan: p, onClose }: { asset: Asset; plan?: Schedule; onClose: () => void }) {
  const people = useQuery({ queryKey: ['staff-directory'], queryFn: () => api<{ id: string; name: string | null }[]>('/staff-directory') })
  const [f, setF] = useState({ kind: p?.kind ?? 'MAINTENANCE', title: p?.title ?? '', every: String(p?.every ?? 6), unit: p?.unit ?? ('MONTH' as Schedule['unit']), nextDue: p?.nextDue ?? '', assignedTo: p?.assignedTo ?? '', vendor: p?.vendor ?? '' })
  const save = useSend('equipment', { said: 'Plan saved', done: onClose })
  return (
    <Modal title={p ? 'Change the plan' : 'Plan maintenance or calibration'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); const { kind, ...rest } = { ...f, every: Number(f.every), assignedTo: f.assignedTo || null }; save.mutate({ path: p ? `/equipment/schedules/${p.id}` : `/equipment/assets/${asset.id}/schedules`, method: p ? 'PATCH' : 'POST', body: p ? rest : { kind, ...rest } }) }}>
        {!p && <Field label="Kind"><Select ariaLabel="Kind" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={['MAINTENANCE', 'CALIBRATION', 'SAFETY_TEST'].map((k) => ({ value: k, label: JOB_KIND[k]! }))} /></Field>}
        <Field label="What has to be done" required><input className={inputCls} autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Change filters, check leaks" /></Field>
        <Field label="How often" group required><div className="flex items-center gap-2"><span className="text-sm">Every</span><NumberInput label="Number" className="!w-20" value={f.every} onChange={(every) => setF({ ...f, every })} /><div className="w-36"><Select ariaLabel="Unit" value={f.unit} onChange={(unit) => setF({ ...f, unit })} options={(['DAY', 'WEEK', 'MONTH'] as const).map((u) => ({ value: u, label: EVERY[u][Number(f.every) === 1 ? 0 : 1] }))} /></div></div></Field>
        <Field label="Next due" required hint="After that, counted from the day it was done"><input type="date" className={inputCls} value={f.nextDue} onChange={(e) => setF({ ...f, nextDue: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Done by"><Select ariaLabel="Done by" value={f.assignedTo} onChange={(assignedTo) => setF({ ...f, assignedTo })} options={[{ value: '', label: 'Nobody named' }, ...(people.data ?? []).map((x) => ({ value: x.id, label: x.name ?? 'Staff member' }))]} /></Field><Field label="or outside company"><input className={inputCls} value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field></div>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={f.title.trim().length < 3 || !Number(f.every) || !f.nextDue || save.isPending}>{save.isPending ? 'Saving…' : 'Save the plan'}</Button>
      </form>
    </Modal>
  )
}

function PaperForm({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ kind: 'BILL' as AssetFileKind, title: '' })
  const [file, setFile] = useState<File | null>(null)
  const save = useMutation({ mutationFn: () => { const d = new FormData(); d.append('kind', f.kind); if (f.title) d.append('title', f.title); d.append('file', file!); return uploadFile<{ duplicate: boolean }>(`/equipment/assets/${asset.id}/documents`, d) }, onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['equipment'] }); toast(r.duplicate ? 'This file was already here' : 'File added'); onClose() } })
  return (
    <Modal title="Add a file" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="What is it?"><Select ariaLabel="What is it" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={Object.entries(ASSET_FILE_KINDS).map(([value, label]) => ({ value: value as AssetFileKind, label }))} /></Field>
        <Field label="Name (optional)"><input className={inputCls} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="File" hint="PDF, JPEG, PNG or WebP, up to 10 MB" required><input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className={inputCls} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={!file || save.isPending}>{save.isPending ? 'Adding…' : 'Add the file'}</Button>
      </form>
    </Modal>
  )
}

function CondemnForm({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const [f, setF] = useState({ reason: '', disposal: 'SCRAP', residual: '' })
  const save = useSend('equipment', { said: 'Sent for a decision', done: onClose })
  return (
    <Modal title={`Condemn ${asset.name}?`} onClose={onClose}>
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/equipment/assets/${asset.id}/condemn`, body: { reason: f.reason, disposal: f.disposal, residualPaise: f.residual ? toPaise(f.residual) : null } }) }}>
        <p className="text-muted">Somebody else has to approve it. After that it cannot be brought back into use, and its plans and open jobs end.</p>
        <Field label="Why?" required><textarea className={inputCls} rows={2} autoFocus value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="What happens to it"><Select ariaLabel="What happens to it" value={f.disposal} onChange={(disposal) => setF({ ...f, disposal })} options={Object.entries(DISPOSAL).map(([value, label]) => ({ value, label }))} /></Field><Field label="Expected value (₹)"><MoneyInput value={f.residual} onChange={(residual) => setF({ ...f, residual })} /></Field></div>
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Go back</Button><Button type="submit" variant="danger" disabled={f.reason.trim().length < 3 || save.isPending}>Ask to condemn</Button></div>
      </form>
    </Modal>
  )
}

function Body({ a }: { a: Detail }) {
  const { me, can, canStart } = useAuth()
  const ask = useAsk()
  const [open, setOpen] = useState<null | 'edit' | 'plan' | 'file' | 'fault' | 'condemn' | { plan: Schedule } | { job: string }>(null)
  const send = useSend('equipment', { said: 'Saved' }), start = useSend<Job>('equipment', { said: (w) => `${w.workNo} opened`, done: (w) => setOpen({ job: w.id }) })
  const w = can('equipment:write'), gone = a.status === 'CONDEMNED', edits = w && !gone, pending = a.condemnations.find((c) => c.decision === 'PENDING'), today = istDate()
  const [, tick] = useState(0)
  useEffect(() => { if (!a.downSince) return; const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t) }, [a.downSince])
  const openJobs = a.work.filter((x) => !['DONE', 'CANCELLED'].includes(x.status))
  return (
    <div className="pb-6">
      <PageHeader back={<Link to="/equipment?tab=register" className="hover:underline">Equipment register</Link>} title={<>{a.name} <Pill className={PILL[ASSET_STATUS[a.status]!.tone]}>{ASSET_STATUS[a.status]!.label}</Pill></>} sub={[a.assetNo, a.make, a.model].filter(Boolean).join(' · ')}>
        <Button variant="ghost" onClick={() => void printPdf(`/equipment/assets/${a.id}/label.pdf`).catch((e: Error) => toast(e.message, 'bad'))}><Printer size={16} /> Label</Button>
        {edits && <Button variant="ghost" onClick={() => setOpen('edit')}><Pencil size={15} /> Change</Button>}
        {!gone && <Button onClick={() => setOpen('fault')}>Report a fault</Button>}
        {edits && <RowMenu label="More" items={[
          a.status === 'WORKING' ? { label: 'Take out of use', hint: 'Starts the downtime clock', onSelect: () => void ask({ title: `Take ${a.name} out of use?`, yes: 'Take out of use', danger: true, input: { label: 'Why?' }, run: (reason) => send.mutateAsync({ path: `/equipment/assets/${a.id}/status`, body: { status: 'DOWN', reason } }) }) }
            : { label: 'Put back in use', onSelect: () => void ask({ title: `Put ${a.name} back in use?`, body: a.statusNote ? `It is out of order: ${a.statusNote}` : undefined, yes: 'Put back in use', input: { label: 'How do you know it is safe to use?' }, run: (reason) => send.mutateAsync({ path: `/equipment/assets/${a.id}/status`, body: { status: 'WORKING', reason } }) }) },
          !pending && { label: 'Condemn', danger: true, hint: 'Needs approval', onSelect: () => setOpen('condemn') }]} />}
      </PageHeader>
      <div className="space-y-5">
        {a.status === 'DOWN' && <Notice tone="red" title={`Out of order${a.downSince ? ` for ${span(Date.now() - Date.parse(a.downSince))}` : ''}`}>{a.statusNote && <p>{a.statusNote}</p>}{a.stopsTheatre && <p>Operations in {a.theatre?.name} ask for a reason before they start.</p>}</Notice>}
        {gone && <Notice title="Condemned">{a.condemnations.filter((c) => c.decision === 'APPROVED').map((c) => <p key={c.id}>{c.reason}. {DISPOSAL[c.disposal]}. Asked by {c.askedByName}, approved by {c.decidedByName} on {fmtDate(c.decidedAt)}.</p>)}</Notice>}
        {pending && <Notice title="Waiting for a decision to condemn it"><p>{pending.reason}. {DISPOSAL[pending.disposal]}. Asked by {pending.askedByName} on {fmtDate(pending.askedAt)}.</p>{can('equipment:approve') && (pending.askedBy === me?.user.id ? <p>Somebody else has to decide.</p> : <p className="flex gap-2 pt-1.5"><Button size="sm" variant="danger" onClick={() => void ask({ title: `Condemn ${a.name}?`, body: 'It cannot be brought back into use. Its plans and open jobs end.', yes: 'Condemn it', danger: true, run: () => send.mutateAsync({ path: `/equipment/condemnations/${pending.id}/decide`, body: { approve: true } }) })}>Approve</Button><Button size="sm" variant="ghost" onClick={() => void ask({ title: 'Do not condemn it?', yes: 'Refuse', input: { label: 'Why?' }, run: (note) => send.mutateAsync({ path: `/equipment/condemnations/${pending.id}/decide`, body: { approve: false, note } }) })}>Refuse</Button></p>)}</Notice>}
        <section className="rounded-2xl p-4 ring-1 ring-line"><dl className="grid grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-4">
          <Fact label="Category">{ASSET_CATEGORIES[a.category as AssetCategory] ?? a.category}</Fact><Fact label="Place">{[a.department, a.location].filter(Boolean).join(', ') || '-'}</Fact><Fact label="Theatre">{a.theatre?.name ?? '-'}</Fact><Fact label="Serial number">{a.serialNo ?? '-'}</Fact>
          <Fact label="Bought">{[a.purchasedOn && fmtDate(a.purchasedOn), a.supplier].filter(Boolean).join(', ') || '-'}</Fact><Fact label="Price">{a.costPaise === null ? '-' : rupees(a.costPaise)}</Fact><Fact label="Warranty until">{fmtDate(a.warrantyUntil)}{a.warrantyUntil && a.warrantyUntil < today ? ' (ended)' : ''}</Fact>
          <Fact label="Contract">{a.contractKind === 'NONE' ? 'None' : <>{a.contractKind}{a.contractWith ? ` with ${a.contractWith}` : ''}, until {fmtDate(a.contractUntil)}{a.contractPhone ? `. ${a.contractPhone}` : ''}</>}</Fact>
          {a.notes && <div className="col-span-full"><Fact label="Notes">{a.notes}</Fact></div>}
        </dl></section>
        {openJobs.length > 0 && <Section title="Open jobs"><ul className="divide-y divide-line text-sm">{openJobs.map((j) => <li key={j.id} className="flex flex-wrap items-center gap-3 py-2.5"><button className="font-semibold text-brand-700 hover:underline" onClick={() => setOpen({ job: j.id })}>{j.workNo}</button><span className="mr-auto">{j.problem}</span><Pill className={PILL[JOB_STATUS[j.status]!.tone]}>{JOB_STATUS[j.status]!.label}</Pill></li>)}</ul></Section>}
        <Section title="Maintenance and calibration" action={edits && canStart('equipment') && <Button size="sm" variant="ghost" onClick={() => setOpen('plan')}><Plus size={14} /> Add a plan</Button>}>
          <Problem error={start.error} />
          {a.schedules.length === 0 ? <p className="text-sm text-muted">No plan yet. Add how often it has to be serviced or calibrated, and it is listed when it falls due.</p> : (
            <ul className="divide-y divide-line text-sm">{a.schedules.map((s) => (
              <li key={s.id} className={`flex flex-wrap items-center gap-3 py-2.5 ${s.active ? '' : 'text-muted'}`}>
                <div className="mr-auto"><p className="font-medium">{s.title}</p><p className="text-xs text-muted">{JOB_KIND[s.kind]}, every {s.every === 1 ? EVERY[s.unit][0] : `${s.every} ${EVERY[s.unit][1]}`}{s.assigneeName || s.vendor ? ` · ${[s.assigneeName, s.vendor].filter(Boolean).join(', ')}` : ''}</p></div>
                {s.active ? <span className={s.nextDue < today ? 'font-semibold text-red-600' : ''}>Due {fmtDate(s.nextDue)}</span> : <Pill className={PILL.plain}>Stopped</Pill>}
                {edits && s.active && !openJobs.some((j) => (j as Job & { scheduleId?: string }).scheduleId === s.id) && <Button size="sm" variant="ghost" disabled={start.isPending} onClick={() => start.mutate({ path: `/equipment/schedules/${s.id}/work` })}>Start the job</Button>}
                {edits && <RowMenu label={`Actions for ${s.title}`} items={[{ label: 'Change', onSelect: () => setOpen({ plan: s }) }, s.active ? { label: 'Stop this plan', danger: true, onSelect: () => void ask({ title: `Stop “${s.title}”?`, body: 'It is no longer listed as due. You can start it again.', yes: 'Stop the plan', danger: true, run: () => send.mutateAsync({ path: `/equipment/schedules/${s.id}`, method: 'PATCH', body: { active: false } }) }) } : { label: 'Start this plan again', onSelect: () => send.mutate({ path: `/equipment/schedules/${s.id}`, method: 'PATCH', body: { active: true } }) }]} />}
              </li>))}</ul>)}
        </Section>
        <Section title="Files" action={w && <Button size="sm" variant="ghost" onClick={() => setOpen('file')}><Plus size={14} /> Add a file</Button>}>
          {a.documents.length === 0 ? <p className="text-sm text-muted">No files. Bills, contracts, manuals and certificates can be kept here.</p> : <ul className="divide-y divide-line text-sm">{a.documents.map((d) => <li key={d.id} className="flex items-center gap-3 py-2"><FileText size={16} className="shrink-0 text-muted" /><button className="mr-auto text-left font-medium text-brand-700 hover:underline" onClick={() => void openFile(`/equipment/documents/${d.id}/file`).catch((e: Error) => toast(e.message, 'bad'))}>{d.title}<span className="block text-xs font-normal text-muted">{ASSET_FILE_KINDS[d.kind]} · {fmtDate(d.createdAt)}{d.uploadedByName ? ` · ${d.uploadedByName}` : ''}</span></button>{w && <RowMenu label={`Actions for ${d.title}`} items={[{ label: 'Remove', danger: true, onSelect: () => void ask({ title: `Remove ${d.title}?`, yes: 'Remove the file', danger: true, input: { label: 'Why?' }, run: (reason) => send.mutateAsync({ path: `/equipment/documents/${d.id}`, method: 'DELETE', body: { reason } }) }) }]} />}</li>)}</ul>}
        </Section>
        <Section title="Service history">
          <Table label="Service history" minWidth={620} dense head={['Job', 'What for', 'Closed', 'Status']} empty={a.work.length === openJobs.length && <Empty>No finished jobs yet.</Empty>}>
            {a.work.filter((x) => !openJobs.includes(x)).map((j) => <tr key={j.id}><td><button className="font-semibold text-brand-700 hover:underline" onClick={() => setOpen({ job: j.id })}>{j.workNo}</button><p className="text-xs text-muted">{JOB_KIND[j.kind]}</p></td><td>{j.problem}</td><td className="whitespace-nowrap">{fmtDate((j as Job & { closedAt: string }).closedAt)}</td><td><Pill className={PILL[JOB_STATUS[j.status]!.tone]}>{JOB_STATUS[j.status]!.label}</Pill></td></tr>)}
          </Table>
        </Section>
        <Section title="What happened"><ol className="space-y-2 text-sm">{a.events.map((e) => <li key={e.id} className="flex flex-wrap gap-x-3"><span className="w-44 shrink-0 text-muted">{when(e.at)}</span><span className="min-w-0 flex-1"><b className="font-medium">{EVENT[e.action] ?? e.action}</b>{e.detail ? `: ${e.detail}` : ''}{e.byName && <span className="text-muted"> ({e.byName})</span>}</span></li>)}</ol></Section>
      </div>
      {open === 'edit' && <AssetForm asset={a} onClose={() => setOpen(null)} />}
      {open === 'plan' && <PlanForm asset={a} onClose={() => setOpen(null)} />}
      {open === 'file' && <PaperForm asset={a} onClose={() => setOpen(null)} />}
      {open === 'condemn' && <CondemnForm asset={a} onClose={() => setOpen(null)} />}
      {open === 'fault' && <Modal title="Report a fault" onClose={() => setOpen(null)}><FaultForm code={a.assetNo} onDone={() => setOpen(null)} /></Modal>}
      {open && typeof open === 'object' && 'plan' in open && <PlanForm asset={a} plan={open.plan} onClose={() => setOpen(null)} />}
      {open && typeof open === 'object' && 'job' in open && <JobModal id={open.job} onClose={() => setOpen(null)} />}
    </div>
  )
}

export default function AssetPage() {
  const { id } = useParams()
  const q = useQuery({ queryKey: ['equipment', 'asset', id], queryFn: () => api<Detail>(`/equipment/assets/${id}`) })
  return <Load q={q} what="This equipment">{(a) => <Body a={a} />}</Load>
}
