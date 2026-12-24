import { istDate } from '@hms/contracts'
import { useQuery } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Load, MoneyInput, Pill, Problem, toPaise } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate, rupees } from '../../lib/format'
import { ASSET_STATUS, JOB_KIND, JOB_STATUS, type Job, type Part } from './equipment'
import { NumberInput, PILL, span, useSend, when } from './parts'

interface Full extends Job {
  parts: Part[]; partsPaise: number; labourPaise: number; downMinutes: number; actionTaken: string | null; result: string | null; certificateNo: string | null; closeReason: string | null; closedAt: string | null; closedByName: string | null; startedAt: string | null
  asset: Job['asset'] & { make: string | null; model: string | null; serialNo: string | null; contractKind: string; contractWith: string | null; contractPhone: string | null; contractUntil: string | null; warrantyUntil: string | null }
}

function Body({ w }: { w: Full }) {
  const { can } = useAuth()
  const ask = useAsk()
  const people = useQuery({ queryKey: ['staff-directory'], queryFn: () => api<{ id: string; name: string | null }[]>('/staff-directory'), enabled: can('equipment:write') })
  const act = useSend('equipment', { said: 'Saved' }), base = `/equipment/work/${w.id}`
  const [who, setWho] = useState({ assignedTo: w.assignedTo ?? '', vendor: w.vendor ?? '' })
  const [part, setPart] = useState({ name: '', quantity: '1', price: '' })
  const [end, setEnd] = useState({ actionTaken: '', result: '' as '' | 'PASSED' | 'FAILED', certificateNo: '', labour: '' })
  const open = !['DONE', 'CANCELLED'].includes(w.status), edits = open && can('equipment:write'), planned = w.kind !== 'BREAKDOWN', today = istDate()
  const covered = (w.asset.warrantyUntil ?? '') >= today ? `Under warranty until ${fmtDate(w.asset.warrantyUntil)}` : w.asset.contractKind !== 'NONE' && (w.asset.contractUntil ?? '') >= today ? `${w.asset.contractKind} with ${w.asset.contractWith ?? 'the vendor'} until ${fmtDate(w.asset.contractUntil)}${w.asset.contractPhone ? `. Call ${w.asset.contractPhone}` : ''}` : 'No warranty or contract'
  const addPart = useSend('equipment', { done: () => setPart({ name: '', quantity: '1', price: '' }) })
  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap items-center gap-2"><Pill className={PILL[JOB_STATUS[w.status]!.tone]}>{JOB_STATUS[w.status]!.label}</Pill><Pill className={PILL.plain}>{JOB_KIND[w.kind]}</Pill>{w.urgent && open && <Pill className={PILL.bad}>Urgent</Pill>}<Pill className={PILL[ASSET_STATUS[w.asset.status]!.tone]}>{ASSET_STATUS[w.asset.status]!.label}</Pill></div>
      <div className="rounded-xl bg-surface p-4 ring-1 ring-line"><p><Link to={`/equipment/${w.asset.id}`} className="font-semibold text-brand-700 hover:underline">{w.asset.name}</Link> <span className="text-muted">{[w.asset.assetNo, w.asset.make, w.asset.model, w.asset.serialNo && `serial ${w.asset.serialNo}`].filter(Boolean).join(' · ')}</span></p><p className="mt-2 whitespace-pre-wrap">{w.problem}</p></div>
      <dl className="grid gap-3 sm:grid-cols-3"><Fact label="Reported">{when(w.reportedAt)}{w.reportedByName ? `, ${w.reportedByName}` : ''}</Fact><Fact label="Place">{[w.asset.department, w.asset.location].filter(Boolean).join(', ') || '-'}</Fact><Fact label="Time out of order">{w.downMinutes ? span(w.downMinutes * 60_000) : 'None counted on this job'}</Fact><div className="sm:col-span-3"><Fact label="Cover">{covered}</Fact></div></dl>
      {edits && (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Done by" className="min-w-52 flex-1"><Select ariaLabel="Done by" value={who.assignedTo} onChange={(assignedTo) => setWho({ ...who, assignedTo })} options={[{ value: '', label: 'Nobody yet' }, ...(people.data ?? []).map((p) => ({ value: p.id, label: p.name ?? 'Staff member' }))]} /></Field>
          <Field label="or outside company" className="min-w-52 flex-1"><input className={inputCls} value={who.vendor} onChange={(e) => setWho({ ...who, vendor: e.target.value })} /></Field>
          <Button variant="ghost" disabled={act.isPending || (who.assignedTo === (w.assignedTo ?? '') && who.vendor === (w.vendor ?? ''))} onClick={() => act.mutate({ path: `${base}/act`, body: { action: 'assign', assignedTo: who.assignedTo || null, vendor: who.vendor } })}>Assign</Button>
        </div>)}
      {!edits && <Fact label="Done by">{[w.assigneeName, w.vendor].filter(Boolean).join(', ') || '-'}</Fact>}
      <div>
        <h3 className="mb-2 font-semibold">Parts fitted {w.partsPaise > 0 && <span className="font-normal text-muted">{rupees(w.partsPaise)}</span>}</h3>
        {w.parts.length === 0 && <p className="text-muted">None.</p>}
        <ul className="divide-y divide-line">{w.parts.map((p) => <li key={p.id} className="flex items-center gap-3 py-2"><span className="mr-auto">{p.quantity} × {p.name}</span><span className="tabular-nums">{rupees(p.quantity * p.unitPaise)}</span>{edits && <button type="button" aria-label={`Remove ${p.name}`} className="rounded-lg p-2 text-muted outline-none hover:text-red-600 focus-visible:ring-4 focus-visible:ring-brand-200" onClick={() => void ask({ title: `Remove ${p.name}?`, yes: 'Remove the part', danger: true, run: () => act.mutateAsync({ path: `${base}/parts/${p.id}`, method: 'DELETE' }) })}><Trash2 size={15} /></button>}</li>)}</ul>
        {edits && <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); addPart.mutate({ path: `${base}/parts`, body: { name: part.name, quantity: Number(part.quantity || 1), unitPaise: toPaise(part.price) } }) }}><Field label="Part" className="min-w-40 flex-1"><input className={inputCls} value={part.name} onChange={(e) => setPart({ ...part, name: e.target.value })} /></Field><Field label="How many" className="w-24"><NumberInput value={part.quantity} onChange={(quantity) => setPart({ ...part, quantity })} /></Field><Field label="Price each (₹)" className="w-32"><MoneyInput value={part.price} onChange={(price) => setPart({ ...part, price })} /></Field><Button type="submit" variant="ghost" disabled={part.name.trim().length < 2 || !Number(part.quantity) || part.price === '' || addPart.isPending}>Add</Button></form>}
        <Problem error={addPart.error} />
      </div>
      {!open && <dl className="grid gap-3 rounded-xl bg-surface p-4 ring-1 ring-line sm:grid-cols-2">{w.status === 'DONE' ? <><div className="sm:col-span-2"><Fact label="What was done">{w.actionTaken}</Fact></div>{w.result && <Fact label="Result">{w.result === 'PASSED' ? 'Passed' : 'Failed'}</Fact>}{w.certificateNo && <Fact label="Certificate">{w.certificateNo}</Fact>}<Fact label="Labour">{rupees(w.labourPaise)}</Fact></> : <Fact label="Cancelled because">{w.closeReason}</Fact>}<Fact label="Closed">{when(w.closedAt)}{w.closedByName ? `, ${w.closedByName}` : ''}</Fact></dl>}
      {edits && (
        <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: `${base}/act`, body: { action: 'complete', actionTaken: end.actionTaken, result: planned ? end.result || undefined : undefined, certificateNo: end.certificateNo, labourPaise: toPaise(end.labour) } }) }}>
          <h3 className="font-semibold">Finish the job</h3>
          <Field label="What was done?" required><textarea className={inputCls} rows={2} value={end.actionTaken} onChange={(e) => setEnd({ ...end, actionTaken: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-3">
            {planned && <Field label="Result" group required><div className="flex gap-2">{(['PASSED', 'FAILED'] as const).map((r) => <button key={r} type="button" aria-pressed={end.result === r} onClick={() => setEnd({ ...end, result: r })} className={`rounded-xl px-3.5 py-2.5 text-sm font-semibold outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200 ${end.result === r ? (r === 'PASSED' ? 'bg-brand-700 text-white ring-brand-700' : 'bg-red-600 text-white ring-red-600') : 'bg-white ring-line hover:bg-surface'}`}>{r === 'PASSED' ? 'Passed' : 'Failed'}</button>)}</div></Field>}
            {planned && <Field label="Certificate number"><input className={inputCls} value={end.certificateNo} onChange={(e) => setEnd({ ...end, certificateNo: e.target.value })} /></Field>}
            <Field label="Labour (₹)"><MoneyInput value={end.labour} onChange={(labour) => setEnd({ ...end, labour })} /></Field>
          </div>
          {end.result === 'FAILED' && <p className="text-amber-800">It will be marked out of order and stay due until it passes.</p>}
          <Problem error={act.error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={end.actionTaken.trim().length < 3 || (planned && !end.result) || act.isPending}>{act.isPending ? 'Saving…' : 'Finish'}</Button>
            {w.status === 'OPEN' && <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ path: `${base}/act`, body: { action: 'start' } })}>Mark as started</Button>}
            {w.status !== 'WAITING_PART' ? <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ path: `${base}/act`, body: { action: 'wait' } })}>Waiting for a part</Button> : <Button type="button" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ path: `${base}/act`, body: { action: 'start' } })}>Part has come</Button>}
            <Button type="button" variant="quiet" className="!text-red-600" onClick={() => void ask({ title: `Cancel ${w.workNo}?`, body: 'The equipment keeps the status it has now.', yes: 'Cancel the job', danger: true, input: { label: 'Why?' }, run: (reason) => act.mutateAsync({ path: `${base}/act`, body: { action: 'cancel', reason } }) })}>Cancel the job</Button>
          </div>
        </form>)}
    </div>
  )
}

export function JobModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['equipment', 'job', id], queryFn: () => api<Full>(`/equipment/work/${id}`) })
  return <Modal title={q.data ? `Job ${q.data.workNo}` : 'Job'} onClose={onClose} size="lg"><Load q={q} what="This job">{(w) => <Body key={w.status + w.asset.status} w={w} />}</Load></Modal>
}
