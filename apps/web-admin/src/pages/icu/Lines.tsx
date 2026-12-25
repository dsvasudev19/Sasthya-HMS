import { LINES, VENTILATION, type LineKind, type VentKind } from '@hms/clinical-safety/icu'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, RowMenu, Table, toast } from '../../components/ui'
import { rupees } from '../../lib/format'
import { localInput } from '../ipd/care'
import { post, refreshStay, when, type Stay } from './shared'
import TimeField, { timeBody } from './TimeField'

/** Breathing support, and everything that goes into the patient, with the days it has been there. */
export default function Lines({ v }: { v: Stay }) {
  const qc = useQueryClient(), ask = useAsk(), [add, setAdd] = useState(false), [vent, setVent] = useState<'start' | 'end' | null>(null)
  const now = v.ventilation.find((x) => !x.endedAt && !x.withdrawn), inside = v.lines.filter((l) => !l.removedAt && !l.withdrawn), out = v.lines.filter((l) => l.removedAt || l.withdrawn), was = v.ventilation.filter((x) => x.endedAt || x.withdrawn)
  const done = (words: string) => (x: string | null) => { if (x !== null) { refreshStay(qc); toast(words) } }
  const mistake = (path: string, what: string) => void ask({ title: `Take out ${what}?`, body: 'For something written down by mistake or for another patient. It stays on record with your name and the reason.', yes: 'Take it out', danger: true, input: { label: 'What was wrong?' }, run: (reason) => post(path, { reason }) }).then(done('Taken out'))
  return (
    <div className="space-y-6 text-sm">
      <section><div className="mb-2 flex flex-wrap items-center gap-3"><h2 className="mr-auto font-semibold">Breathing support</h2>{v.may.chart && now && <Button size="sm" variant="ghost" onClick={() => setVent('end')}>It was stopped</Button>}{v.may.chart && v.here && <Button size="sm" variant="ghost" onClick={() => setVent('start')}>{now ? 'Change to another' : 'Start'}</Button>}</div>
        {now ? <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl p-4 ring-1 ring-line"><p className="mr-auto text-base font-semibold">{now.label}</p><p>Day {now.day}, since {when(now.startedAt)}</p><p className="text-muted">{now.by}</p>{v.may.chart && <RowMenu label="Actions for breathing support" items={[{ label: 'Written down by mistake', danger: true, onSelect: () => mistake(`/icu/ventilation/${now.id}/withdraw`, now.label.toLowerCase()) }]} />}</div> : <p className="rounded-2xl bg-surface px-4 py-6 text-center text-muted">None is recorded. The SOFA score counts a low blood oxygen fully only while a ventilator is recorded here.</p>}
        {was.length > 0 && <ul className="mt-2 divide-y divide-line text-muted">{was.map((x) => <li key={x.id} className="py-1.5">{x.label}, {when(x.startedAt)}{x.endedAt ? ` to ${when(x.endedAt)}` : ''}{x.withdrawn ? `. Taken out by ${x.withdrawn.by}: ${x.withdrawn.reason}` : x.endNote ? `. ${x.endNote}` : ''}</li>)}</ul>}
        {v.ventCharge.map((c) => <p key={c.description} className="mt-2 text-xs text-muted">On the running bill: {c.description}, {c.quantity} × {rupees(c.unitPaise)}{c.status === 'WAIVED' ? ', not charged' : ''}. It is counted by itself, so nobody adds it by hand.</p>)}
      </section>
      <section><div className="mb-2 flex items-center gap-3"><h2 className="mr-auto font-semibold">Lines and tubes in place</h2>{v.may.chart && <Button size="sm" variant="ghost" onClick={() => setAdd(true)}><Plus size={14} /> Add one</Button>}</div>
        <Table label="Lines and tubes in place" minWidth={640} head={['What', 'Where', 'Days in place', 'Put in', { label: '', sr: 'Actions' }]} empty={!inside.length && <p className="py-8 text-center text-muted">Nothing is written down.</p>}>{inside.map((l) => <tr key={l.id}><td className="font-semibold">{l.label}{l.detail && <span className="block text-xs font-normal text-muted">{l.detail}</span>}</td><td>{l.site}</td><td className="font-semibold tabular-nums">Day {l.day}</td><td>{when(l.insertedAt)}<span className="block text-xs text-muted">{l.elsewhere ? 'Before this hospital' : l.by}</span></td><td className="text-right">{v.may.chart && <span className="inline-flex items-center"><Button size="sm" variant="quiet" onClick={() => void ask({ title: `${l.label} is out?`, body: `${l.site}, day ${l.day}.`, yes: 'It is out', input: { label: 'Why was it taken out?', placeholder: 'No longer needed, blocked, signs of infection' }, run: (why) => post(`/icu/lines/${l.id}/remove`, { why }) }).then(done(`${l.label} is out`))}>It is out</Button><RowMenu label={`Actions for ${l.label}`} items={[{ label: 'Written down by mistake', danger: true, onSelect: () => mistake(`/icu/lines/${l.id}/withdraw`, l.label.toLowerCase()) }]} /></span>}</td></tr>)}</Table>
        <p className="mt-2 text-xs text-muted">The day it was put in is day 1. Days go by the calendar.</p>
        {out.length > 0 && <ul className="mt-3 divide-y divide-line text-muted">{out.map((l) => <li key={l.id} className="py-1.5">{l.label}, {l.site}: {l.withdrawn ? `taken out of the record by ${l.withdrawn.by}. ${l.withdrawn.reason}` : `day ${l.day} when it came out, ${when(l.removedAt!)}, ${l.removedBy}. ${l.removedWhy}`}</li>)}</ul>}
      </section>
      {add && <AddLine v={v} onClose={() => setAdd(false)} />}
      {vent && <Vent v={v} end={vent === 'end' ? now : undefined} onClose={() => setVent(null)} />}
    </div>
  )
}

function AddLine({ v, onClose }: { v: Stay; onClose: () => void }) {
  const qc = useQueryClient(), [f, setF] = useState({ kind: '' as LineKind | '', site: '', detail: '', elsewhere: false }), [at, setAt] = useState<string | null>(null), [key] = useState(() => crypto.randomUUID())
  const save = useMutation({ mutationFn: () => post(`/icu/admissions/${v.id}/lines`, { kind: f.kind, site: f.site.trim(), ...(f.detail.trim() ? { detail: f.detail.trim() } : {}), elsewhere: f.elsewhere, ...timeBody('insertedAt', at) }, key), onSuccess: () => { refreshStay(qc); toast(`${LINES[f.kind as LineKind]} added`); onClose() } })
  const ready = !!f.kind && f.site.trim().length >= 2
  return (
    <Modal title="Add a line or tube" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        <Field label="What" group><Select value={f.kind} onChange={(kind) => setF({ ...f, kind })} ariaLabel="What" placeholder="Choose" options={(Object.keys(LINES) as LineKind[]).map((k) => ({ value: k, label: LINES[k] }))} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Where"><input className={inputCls} maxLength={80} value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} placeholder="Right side of the neck" /></Field><Field label="Size, depth, lumens"><input className={inputCls} maxLength={120} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} placeholder="7.5, 22 cm at the lips" /></Field></div>
        <label className="flex min-h-11 items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-brand-700" checked={f.elsewhere} onChange={(e) => { setF({ ...f, elsewhere: e.target.checked }); if (e.target.checked && !at) setAt(localInput()) }} /> It was already there when the patient arrived</label>
        <TimeField key={String(f.elsewhere)} value={at} onChange={setAt} label="Put in" />
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Add'}</Button></div>
      </form>
    </Modal>
  )
}

function Vent({ v, end, onClose }: { v: Stay; end?: { id: string; label: string }; onClose: () => void }) {
  const qc = useQueryClient(), [kind, setKind] = useState<VentKind | ''>(''), [note, setNote] = useState(''), [at, setAt] = useState<string | null>(null), [key] = useState(() => crypto.randomUUID())
  const save = useMutation({ mutationFn: () => (end ? post(`/icu/ventilation/${end.id}/end`, { note: note.trim(), ...timeBody('at', at) }) : post(`/icu/admissions/${v.id}/ventilation`, { kind, ...timeBody('at', at) }, key)), onSuccess: () => { refreshStay(qc); toast(end ? `${end.label} has ended` : `${VENTILATION[kind as VentKind]} started`); onClose() } })
  const ready = end ? note.trim().length >= 3 : !!kind
  return (
    <Modal title={end ? `${end.label} was stopped` : 'Breathing support'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        {end ? <Field label="What happened?"><input className={inputCls} autoFocus maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Extubated, on oxygen by mask" /></Field> : <Field label="Which" group><Select value={kind} onChange={setKind} ariaLabel="Which" placeholder="Choose" options={(Object.keys(VENTILATION) as VentKind[]).map((k) => ({ value: k, label: VENTILATION[k] }))} /></Field>}
        <TimeField value={at} onChange={setAt} label={end ? 'Stopped' : 'Started'} />
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}
