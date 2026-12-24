import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { useAsk } from '../../components/Ask'
import { Problem } from '../../components/States'
import { Button, inputCls, RowMenu, toast, useLeaveWarning } from '../../components/ui'
import { DOCTOR_ROUND_HEADS, WARD_ORDER_PRESETS } from '../../lib/ipdTemplates'
import { useTyped } from '../../lib/drafts'
import { post, refreshStay, vitalsLine, when, type Adm, type Note, type Replaced } from './care'

const KIND = { NOTE: 'Nursing note', ROUND: "Doctor's round", ORDER: 'Order', VITALS: 'Observations' } as const
type Written = 'NOTE' | 'ROUND' | 'ORDER'

/** The running notes: rounds, nursing notes and orders that are not medicines. Observations have their own page and are left out here. */
export default function Notes({ a }: { a: Adm }) {
  const qc = useQueryClient(), ask = useAsk(), open = a.status === 'ADMITTED'
  const kinds: Written[] = [...(a.may.nursingNotes || a.may.doctorNotes ? ['NOTE' as const] : []), ...(a.may.doctorNotes ? ['ROUND' as const, 'ORDER' as const] : [])]
  const [kind, setKind] = useState<Written>(a.may.doctorNotes ? 'ROUND' : 'NOTE'), [show, setShow] = useState<'ALL' | Written>('ALL'), [key, setKey] = useState(() => crypto.randomUUID())
  const [fixing, setFixing] = useState<{ n: Note; text: string; reason: string } | null>(null)
  const [text, write] = useTyped(`note:${a.id}:${kind}`, '')
  useLeaveWarning(!!text.trim())
  const save = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/notes`, { kind, text }, key), onSuccess: () => { write(''); setKey(crypto.randomUUID()); refreshStay(qc); toast(`${KIND[kind]} saved`) } })
  const done = useMutation({ mutationFn: (n: Note) => post(`/ipd/admissions/${a.id}/notes`, { kind: 'NOTE', text: `Done: ${n.text}`.slice(0, 2000) }), onSuccess: () => { refreshStay(qc); toast('Noted as done') } })
  const correct = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/notes/${fixing!.n.id}/correct`, { text: fixing!.text, reason: fixing!.reason }), onSuccess: () => { setFixing(null); refreshStay(qc); toast('Corrected. The first version stays in the record') } })
  const mayFix = (n: Note) => a.billStatus !== 'BILLED' && (n.kind === 'NOTE' ? a.may.nursingNotes || a.may.doctorNotes : a.may.doctorNotes)
  const takeOut = (n: Note) => void ask({ title: 'Take this entry out?', body: 'For something written for the wrong patient. It stays in the record, marked as taken out.', yes: 'Take it out', danger: true, input: { label: 'Why?' }, run: (reason) => post(`/ipd/admissions/${a.id}/notes/${n.id}/correct`, { withdraw: true, reason }) }).then((x) => { if (x !== null) { refreshStay(qc); toast('Taken out') } })
  const rows = [...a.notes.filter((n) => n.kind !== 'VITALS').map((n) => ({ n, gone: null as Replaced | null })), ...a.replaced.filter((n) => n.kind !== 'VITALS').map((n) => ({ n: n as Note, gone: n as Replaced | null }))].filter(({ n }) => show === 'ALL' || n.kind === show).sort((x, y) => y.n.recordedAt.localeCompare(x.n.recordedAt))
  const chip = (on: boolean) => clsx('min-h-9 rounded-lg px-3 text-xs font-semibold', on ? 'bg-brand-700 text-white' : 'text-muted hover:bg-surface hover:text-ink')
  return (
    <div className="space-y-5">
      {open && kinds.length > 0 && (
        <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !save.isPending) save.mutate() }}>
          {kinds.length === 1 ? <h2 className="text-sm font-semibold">{KIND[kind]}</h2> : <div className="flex flex-wrap gap-1" role="group" aria-label="Kind of entry">{kinds.map((k) => <button key={k} type="button" disabled={save.isPending} aria-pressed={kind === k} className={chip(kind === k)} onClick={() => setKind(k)}>{KIND[k]}</button>)}</div>}
          {kind === 'ORDER' && <><p className="text-xs text-muted">For care that is not a medicine: monitoring, diet, dressings, tests to arrange. Medicines go under Medicines, where allergies are checked and each dose is recorded.</p><div className="flex flex-wrap gap-1.5">{WARD_ORDER_PRESETS.map((p) => <button key={p} type="button" className="rounded-lg bg-white px-2.5 py-1.5 text-xs ring-1 ring-line hover:bg-surface" onClick={() => write(text ? `${text}\n${p}` : p)}>{p}</button>)}</div></>}
          {kind === 'ROUND' && !text && <button type="button" className="text-xs font-semibold text-brand-700" onClick={() => write(DOCTOR_ROUND_HEADS)}>Start with headings</button>}
          <textarea aria-label={KIND[kind]} className={inputCls} rows={kind === 'ROUND' ? 6 : 3} maxLength={2000} value={text} onChange={(e) => write(e.target.value)} placeholder={kind === 'ORDER' ? 'Blood sugar every 6 hours, low-salt diet' : kind === 'ROUND' ? 'How the patient is, what you found, the plan' : 'What you saw and did'} />
          <Problem error={save.error} />
          <div className="flex justify-end"><Button type="submit" disabled={!text.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
        </form>
      )}
      <div className="flex flex-wrap gap-1" role="group" aria-label="Show">{(['ALL', 'ROUND', 'NOTE', 'ORDER'] as const).map((k) => <button key={k} aria-pressed={show === k} className={chip(show === k)} onClick={() => setShow(k)}>{k === 'ALL' ? 'Everything' : KIND[k]}</button>)}</div>
      <Problem error={done.error} />
      {!rows.length ? <p className="rounded-2xl bg-surface px-6 py-10 text-center text-sm text-muted">Nothing written yet.</p> : (
        <ol className="divide-y divide-line rounded-2xl text-sm ring-1 ring-line">{rows.map(({ n, gone }) => (
          <li key={n.id} className={clsx('px-4 py-3.5', gone && 'bg-surface/60')}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap gap-x-2 text-xs text-muted"><b className="text-ink">{KIND[n.kind]}</b><span title={n.sentLate ? `Reached the hospital at ${when(n.createdAt)}` : undefined}>{n.author}, {when(n.recordedAt)}{n.sentLate ? ', sent later from a phone' : ''}</span></p>
                {fixing?.n.id === n.id ? (
                  <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); correct.mutate() }}><textarea autoFocus aria-label="The entry as it should be" rows={3} maxLength={2000} className={inputCls} value={fixing.text} onChange={(e) => setFixing({ ...fixing, text: e.target.value })} /><input aria-label="What was wrong" className={inputCls} maxLength={300} placeholder="What was wrong?" value={fixing.reason} onChange={(e) => setFixing({ ...fixing, reason: e.target.value })} /><Problem error={correct.error} /><div className="flex gap-2"><Button size="sm" type="submit" disabled={!fixing.text.trim() || fixing.reason.trim().length < 3 || correct.isPending}>Save the correction</Button><Button size="sm" type="button" variant="ghost" onClick={() => setFixing(null)}>Cancel</Button></div></form>
                ) : <p className={clsx('mt-1 whitespace-pre-wrap', gone && 'text-muted line-through')}>{n.text ?? vitalsLine(n.vitals)}</p>}
                {gone && <p className="mt-1 text-xs text-amber-800">{gone.withdrawn ? 'Taken out' : 'Corrected'} by {gone.replacedBy}, {when(gone.replacedAt)}: {gone.why}</p>}
                {n.kind === 'ORDER' && open && a.may.nursingNotes && !gone && <Button size="sm" variant="quiet" className="mt-1 -ml-3" disabled={done.isPending} onClick={() => done.mutate(n)}>Note as done</Button>}
              </div>
              {!gone && mayFix(n) && <RowMenu label={`Actions for the entry of ${when(n.recordedAt)}`} items={[{ label: 'Correct it', onSelect: () => setFixing({ n, text: n.text ?? '', reason: '' }) }, { label: 'Take out: wrong patient', danger: true, onSelect: () => takeOut(n) }]} />}
            </div>
          </li>))}</ol>)}
    </div>
  )
}
