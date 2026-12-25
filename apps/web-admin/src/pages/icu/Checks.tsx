import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { fmtDate } from '../../lib/format'
import { post, refreshStay, when, type Answer, type Stay } from './shared'

const SHIFTS = [['MORNING', 'Morning'], ['EVENING', 'Evening'], ['NIGHT', 'Night']] as const, SAY = { DONE: 'Done', NOT_DONE: 'Not done', NOT_NEEDED: 'Not needed' } as const
const shiftNow = () => { const h = new Date().getHours(); return h >= 8 && h < 14 ? 'MORNING' : h >= 14 && h < 20 ? 'EVENING' : 'NIGHT' }
type Check = Stay['checks'][number]
/** The hospital's own care checklists, once a shift. */
export default function Checks({ v }: { v: Stay }) {
  const [open, setOpen] = useState<{ id: string; name: string; items: string[]; was?: Check } | null>(null), day = new Date(Date.now() + 19_800_000 - (shiftNow() === 'NIGHT' ? 12 * 3_600_000 : 0)).toISOString().slice(0, 10)
  return (
    <div className="space-y-6 text-sm">
      {!v.bundles.length ? <p className="rounded-2xl bg-surface px-4 py-8 text-center text-muted">Your hospital has not written any checklist yet. An administrator adds them under Intensive care, Set-up.</p> : <ul className="grid gap-3 md:grid-cols-2">{v.bundles.map((b) => {
        const c = v.checks.find((x) => x.bundleId === b.id && x.shift === shiftNow() && x.shiftDate === day), missed = c?.answers.filter((a) => a.answer === 'NOT_DONE').length
        return <li key={b.id} className={clsx('flex items-start gap-3 rounded-2xl p-4 ring-1 ring-line', !b.applies && 'opacity-80')}><div className="min-w-0 flex-1"><p className="font-semibold">{b.name}</p><p className="text-muted">{!b.applies ? 'Not for this patient now: the line or ventilator it is for is not there' : c ? `Done this shift by ${c.by}, ${when(c.at)}${missed ? `. ${missed} not done` : ''}` : `${b.items.length} ${b.items.length === 1 ? 'item' : 'items'}, not done this shift yet`}</p></div>{v.may.chart && b.applies && <Button size="sm" variant={c ? 'quiet' : 'primary'} onClick={() => setOpen({ id: b.id, name: b.name, items: c ? c.answers.map((a) => a.item) : b.items, was: c })}>{c ? 'Correct' : 'Go through it'}</Button>}</li>
      })}</ul>}
      {v.checks.length > 0 && <section><h2 className="mb-2 font-semibold">Earlier</h2><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{v.checks.map((c) => <li key={c.id} className="px-4 py-3"><p><b>{c.name}</b>, {SHIFTS.find((s) => s[0] === c.shift)?.[1].toLowerCase()} of {fmtDate(c.shiftDate)} <span className="text-muted">by {c.by}</span></p><p className="text-muted">{c.answers.filter((a) => a.answer === 'DONE').length} of {c.answers.length} done{c.answers.filter((a) => a.answer !== 'DONE').map((a) => `. ${a.item}: ${SAY[a.answer].toLowerCase()}${a.note ? `, ${a.note}` : ''}`).join('')}</p>{c.corrected && <p className="text-xs text-amber-800">Corrected: {c.corrected}</p>}</li>)}</ul></section>}
      {open && <Go v={v} {...open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Go({ v, id, name, items, was, onClose }: { v: Stay; id: string; name: string; items: string[]; was?: Check; onClose: () => void }) {
  const qc = useQueryClient(), [a, setA] = useState<Partial<Answer>[]>(() => (was ? was.answers.map((x) => ({ ...x })) : items.map((item) => ({ item })))), [shift, setShift] = useState<string>(was?.shift ?? shiftNow()), [reason, setReason] = useState('')
  const set = (n: number, p: Partial<Answer>) => setA((l) => l.map((x, i) => (i === n ? { ...x, ...p } : x))), ready = a.every((x) => x.answer && (x.answer !== 'NOT_DONE' || (x.note?.trim().length ?? 0) >= 3)) && (!was || reason.trim().length >= 3)
  const save = useMutation({ mutationFn: () => post(`/icu/admissions/${v.id}/checks`, { bundleId: id, shift, answers: a.map((x) => ({ item: x.item, answer: x.answer, ...(x.note?.trim() ? { note: x.note.trim() } : {}) })), ...(was ? { correctsId: was.id, reason: reason.trim() } : {}) }), onSuccess: () => { refreshStay(qc); toast(`${name} is done`); onClose() }, onError: () => refreshStay(qc) })
  const chip = (on: boolean) => clsx('min-h-10 rounded-lg px-3 font-medium ring-1', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')
  return (
    <Modal title={`${name}: ${v.patient.fullName}`} onClose={onClose} size="lg">
      <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
        {!was && <div className="flex flex-wrap gap-2" role="group" aria-label="Shift">{SHIFTS.map(([k, l]) => <button key={k} type="button" aria-pressed={shift === k} className={chip(shift === k)} onClick={() => setShift(k)}>{l}</button>)}</div>}
        <ul className="divide-y divide-line">{a.map((x, n) => <li key={x.item} className="space-y-2 py-3"><p className="font-medium">{x.item}</p><div className="flex flex-wrap gap-2" role="group" aria-label={x.item}>{(Object.keys(SAY) as Answer['answer'][]).map((k) => <button key={k} type="button" aria-pressed={x.answer === k} className={chip(x.answer === k)} onClick={() => set(n, { answer: k })}>{SAY[k]}</button>)}</div>{x.answer && x.answer !== 'DONE' && <input className={inputCls} aria-label={`${x.item}: ${x.answer === 'NOT_DONE' ? 'why not' : 'note'}`} maxLength={200} placeholder={x.answer === 'NOT_DONE' ? 'Why was it not done?' : 'Note, if it helps'} value={x.note ?? ''} onChange={(e) => set(n, { note: e.target.value })} />}</li>)}</ul>
        {was && <Field label="What was wrong?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Modal>
  )
}
