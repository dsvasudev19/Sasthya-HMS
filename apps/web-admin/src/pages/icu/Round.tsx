import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useAsk } from '../../components/Ask'
import { Pill, Problem } from '../../components/States'
import { Button, Field, inputCls, toast } from '../../components/ui'
import { fmtDate } from '../../lib/format'
import { post, refreshStay, when, type Stay } from './shared'

const OUTCOME = { MET: ['Met', 'bg-brand-100 text-brand-800'], NOT_MET: ['Not met', 'bg-amber-100 text-amber-900'], DROPPED: ['Dropped', 'bg-surface text-muted ring-1 ring-line'] } as const
/** What the day is for, and the round. The round is an ordinary round note of the stay, so it is in the notes and the discharge as well. */
export default function Round({ v }: { v: Stay }) {
  const qc = useQueryClient(), ask = useAsk(), [goals, setGoals] = useState(''), [note, setNote] = useState(''), [key, setKey] = useState(() => crypto.randomUUID()), list = goals.split('\n').map((x) => x.trim()).filter(Boolean), today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10)
  const add = useMutation({ mutationFn: () => post(`/icu/admissions/${v.id}/goals`, { goals: list }, key), onSuccess: () => { refreshStay(qc); toast(list.length === 1 ? 'Goal added' : `${list.length} goals added`); setGoals(''); setKey(crypto.randomUUID()) } })
  const write = useMutation({ mutationFn: () => post(`/ipd/admissions/${v.id}/notes`, { kind: 'ROUND', text: note.trim() }), onSuccess: () => { refreshStay(qc); toast('Round note saved'); setNote('') } })
  const met = useMutation({ mutationFn: (id: string) => post(`/icu/goals/${id}/close`, { outcome: 'MET' }), onSuccess: () => { refreshStay(qc); toast('Goal met') }, onError: (e) => { refreshStay(qc); toast(e.message, 'bad') } })
  const close = (id: string, outcome: 'NOT_MET' | 'DROPPED', text: string) => void ask({ title: outcome === 'NOT_MET' ? 'This goal was not met?' : 'Drop this goal?', body: text, yes: outcome === 'NOT_MET' ? 'Not met' : 'Drop it', input: { label: 'Why?' }, run: (n) => post(`/icu/goals/${id}/close`, { outcome, note: n }) }).then((x) => { if (x !== null) refreshStay(qc) })
  const days = [...new Set(v.goals.map((g) => g.day))], open = v.goals.some((g) => !g.outcome), may = v.may.chart || v.may.decide
  return (
    <div className="grid gap-6 text-sm lg:grid-cols-2">
      <section className="space-y-4"><h2 className="font-semibold">Goals</h2>
        {v.may.decide && <form className="space-y-3 rounded-2xl bg-surface p-4" onSubmit={(e) => { e.preventDefault(); if (list.length && list.every((x) => x.length >= 3) && list.length <= 12 && !add.isPending) add.mutate() }}><Field label="Goals for today, one on each line"><textarea rows={3} className={inputCls} value={goals} onChange={(e) => setGoals(e.target.value)} placeholder={'MAP above 65 with less noradrenaline\nSit out of bed\nStart feeds'} /></Field><Problem error={add.error} /><Button type="submit" disabled={!list.length || add.isPending}>{add.isPending ? 'Saving…' : 'Add'}</Button></form>}
        {!v.goals.length && <p className="rounded-2xl bg-surface px-4 py-6 text-center text-muted">No goals yet. {v.may.decide ? '' : 'A doctor sets them on the round.'}</p>}
        {days.map((d) => <div key={d}><h3 className="mb-1 text-xs font-semibold text-muted">{d === today ? 'Today' : fmtDate(d)}</h3><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{v.goals.filter((g) => g.day === d).map((g) => <li key={g.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5"><div className="mr-auto min-w-0 basis-48"><p className="font-medium">{g.text}</p><p className="text-xs text-muted">{g.by}{g.closedBy ? `. ${g.closedBy}, ${when(g.closedAt!)}${g.note ? `: ${g.note}` : ''}` : ''}</p></div>{g.outcome ? <Pill className={OUTCOME[g.outcome][1]}>{OUTCOME[g.outcome][0]}</Pill> : may && v.status === 'ADMITTED' && <span className="flex gap-1"><Button size="sm" variant="ghost" disabled={met.isPending} onClick={() => met.mutate(g.id)}>Met</Button><Button size="sm" variant="quiet" onClick={() => close(g.id, 'NOT_MET', g.text)}>Not met</Button><Button size="sm" variant="quiet" onClick={() => close(g.id, 'DROPPED', g.text)}>Drop</Button></span>}</li>)}</ul></div>)}
        {open && <p className="text-xs text-muted">A goal stays open, also on the next day, until somebody closes it.</p>}
      </section>
      <section className="space-y-4"><h2 className="font-semibold">Round</h2>
        {v.may.decide && <form className="space-y-3 rounded-2xl bg-surface p-4" onSubmit={(e) => { e.preventDefault(); if (note.trim() && !write.isPending) write.mutate() }}><Field label="Round note"><textarea rows={6} maxLength={2000} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="By system: breathing, circulation, brain, kidneys and fluids, gut and feeding, infection, lines. Then the plan." /></Field><Problem error={write.error} /><Button type="submit" disabled={!note.trim() || write.isPending}>{write.isPending ? 'Saving…' : 'Save the note'}</Button></form>}
        {!v.rounds.length ? <p className="rounded-2xl bg-surface px-4 py-6 text-center text-muted">No round note yet.</p> : <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{v.rounds.map((r) => <li key={r.id} className="px-4 py-3"><p className="text-xs text-muted">{r.by}, {when(r.at)}</p><p className="mt-0.5 whitespace-pre-line">{r.text}</p></li>)}</ul>}
      </section>
    </div>
  )
}
