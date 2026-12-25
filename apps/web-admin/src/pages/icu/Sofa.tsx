import { SYSTEMS } from '@hms/clinical-safety/sofa'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import Select from '../../components/Select'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, Table, numCls, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { localInput } from '../ipd/care'
import { post, refreshStay, when, type Part, type Score, type Stay } from './shared'

const name = (k: string) => SYSTEMS.find((s) => s.key === k)?.label ?? k
function Parts({ parts, extra }: { parts: Part[]; extra?: (p: Part) => React.ReactNode }) {
  return <Table label="The six parts of the score" minWidth={560} head={['Organ', 'What it was made from', { label: 'Points', right: true }]}>{parts.map((p) => <tr key={p.system}><td className="font-semibold">{name(p.system)}</td><td>{p.used || (p.missing ? '' : 'Nothing')}{p.missing && <span className="block font-medium text-amber-800">Missing: {p.missing}</span>}{p.assumed && <span className="block text-amber-800">A doctor’s own points: {p.assumed.reason}</span>}{p.note && <span className="block text-xs text-muted">{p.note}</span>}{extra?.(p)}</td><td className={`${numCls} text-base font-semibold`}>{p.points ?? (p.atLeast ? `${p.atLeast} or more` : '?')}</td></tr>)}</Table>
}
/** The SOFA score of the 24 hours before a time. What is missing is named; nothing is filled in by itself. */
export default function Sofa({ v }: { v: Stay }) {
  const qc = useQueryClient(), [to, setTo] = useState<string | null>(null), [own, setOwn] = useState<Record<string, { points: string; reason: string }>>({}), [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['ipd', 'icu-sofa', v.id, to], queryFn: () => api<Score>(`/icu/admissions/${v.id}/sofa${to ? `?to=${encodeURIComponent(new Date(to).toISOString())}` : ''}`), retry: false })
  const s = q.data, mine = s ? s.parts.filter((p) => p.points === null && own[p.system]?.points !== undefined && own[p.system]!.points !== '') : [], pts = (p: Part) => (mine.includes(p) ? Math.max(Number(own[p.system]!.points), p.atLeast) : p.atLeast), sum = s ? s.parts.reduce((n, p) => n + pts(p), 0) : 0, whole = s ? s.parts.every((p) => p.points !== null || mine.includes(p)) : false
  const save = useMutation({ mutationFn: () => post(`/icu/admissions/${v.id}/sofa`, { to: s!.to, seen: sum, assumed: mine.map((p) => ({ system: p.system, points: Number(own[p.system]!.points), reason: own[p.system]!.reason.trim() })) }), onSuccess: () => { refreshStay(qc); toast('The score is kept as you see it'); setOwn({}) }, onError: () => void q.refetch() })
  const said = mine.every((p) => own[p.system]!.reason.trim().length >= 3)
  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap items-end gap-4"><Field label="24 hours up to" className="w-60"><input type="datetime-local" className={inputCls} max={localInput()} value={to ?? localInput(s ? new Date(s.to) : new Date())} onChange={(e) => { setTo(e.target.value || null); setOwn({}) }} /></Field>{to && <Button variant="ghost" onClick={() => { setTo(null); setOwn({}) }}>Up to now</Button>}</div>
      {!s ? <Load q={q} what="The score" /> : <>
        <div className="flex flex-wrap items-center gap-4 rounded-2xl p-4 ring-1 ring-line"><p className="text-3xl font-semibold tabular-nums">{whole ? sum : `${sum} or more`}<span className="text-base font-normal text-muted"> of 24</span></p><p className="mr-auto max-w-xl text-muted">{whole ? '' : `Not complete: ${s.parts.filter((p) => p.points === null && !mine.includes(p)).map((p) => name(p.system).toLowerCase()).join(', ')} missing. `}From {when(s.from)} to {when(s.to)}. It describes how far organs are failing. It decides nothing.</p>{v.may.decide && <Button disabled={save.isPending || !said} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Keep this score'}</Button>}</div>
        <Problem error={save.error} />
        <Parts parts={s.parts} extra={(p) => p.points === null && v.may.decide && <span className="mt-1.5 flex flex-wrap items-center gap-2"><Select className="!w-56" value={own[p.system]?.points ?? ''} onChange={(points) => setOwn((o) => ({ ...o, [p.system]: { reason: o[p.system]?.reason ?? '', points } }))} ariaLabel={`Your own points for ${name(p.system)}`} options={[{ value: '', label: 'Leave it missing' }, ...[0, 1, 2, 3, 4].filter((n) => n >= p.atLeast).map((n) => ({ value: String(n), label: `I count it as ${n}` }))]} />{own[p.system]?.points && <input className={`${inputCls} !w-72 !py-2`} aria-label={`Why, for ${name(p.system)}`} placeholder="Why? Coma score 15 before the sedation" maxLength={300} value={own[p.system]!.reason} onChange={(e) => setOwn((o) => ({ ...o, [p.system]: { points: o[p.system]!.points, reason: e.target.value } }))} />}</span>} />
        <p className="text-xs text-muted">{s.credit}</p>
      </>}
      {v.scores.length > 0 && <section><h2 className="mb-2 font-semibold">Kept scores</h2><ul className="divide-y divide-line rounded-2xl ring-1 ring-line">{v.scores.map((x) => <li key={x.id} className="px-4 py-2.5"><button className="flex w-full flex-wrap items-center gap-x-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-400" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}><b className="w-20 text-base tabular-nums">{x.total ?? `${x.atLeast}+`}</b><span className="mr-auto">24 hours up to {when(x.to)}</span><span className="text-muted">{x.by}</span><span className="font-semibold text-brand-700">{open === x.id ? 'Hide' : 'Show'}</span></button>{open === x.id && <div className="mt-3"><Parts parts={x.parts} /></div>}</li>)}</ul></section>}
    </div>
  )
}
