import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useAsk } from '../../components/Ask'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, numCls, Table, toast } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { localInput, post, refreshStay, when, type Adm } from './care'

interface Entry { id: string; direction: 'IN' | 'OUT'; kind: string; ml: number; at: string; note: string | null; by: string | null; corrected: { reason: string; was: number } | null }
interface Day { day: string; from: string; to: string; startsAt: number; entries: Entry[]; inMl: number; outMl: number; balanceMl: number; infusedMl?: number; days: { day: string; inMl: number; outMl: number }[] }
const KIND: Record<string, string> = { ORAL: 'By mouth', IV: 'IV fluid', BLOOD: 'Blood or plasma', TUBE_FEED: 'Tube feed', URINE: 'Urine', VOMIT: 'Vomit', DRAIN: 'Drain', STOOL: 'Loose stool', ASPIRATE: 'Aspirate', OTHER: 'Other' }
const KINDS = { IN: ['ORAL', 'IV', 'BLOOD', 'TUBE_FEED', 'OTHER'], OUT: ['URINE', 'VOMIT', 'DRAIN', 'STOOL', 'ASPIRATE', 'OTHER'] } as const
const ml = (n: number) => `${n.toLocaleString('en-IN')} ml`
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-IN')} ml`
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const hour = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`

export default function Fluids({ a }: { a: Adm }) {
  const qc = useQueryClient(), ask = useAsk(), [day, setDay] = useState<string | null>(null)
  const [dir, setDir] = useState<'IN' | 'OUT'>('IN'), [kind, setKind] = useState<string>('ORAL'), [amount, setAmount] = useState(''), [note, setNote] = useState(''), [at, setAt] = useState<string | null>(null), [key, setKey] = useState(() => crypto.randomUUID())
  const q = useQuery({ queryKey: ['ipd', 'fluids', a.id, day], queryFn: () => api<Day>(`/ipd/admissions/${a.id}/fluids${day ? `?day=${day}` : ''}`), placeholderData: (d) => d })
  const n = Number(amount), save = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/fluids`, { direction: dir, kind, ml: n, ...(note.trim() ? { note: note.trim() } : {}), ...(at ? { at: new Date(at).toISOString() } : {}) }, key), onSuccess: () => { refreshStay(qc); toast(`${ml(n)} ${KIND[kind]!.toLowerCase()} added`); setAmount(''); setNote(''); setAt(null); setKey(crypto.randomUUID()) } })
  if (!q.data) return <Load q={q} what="The fluid chart" />
  const d = q.data, record = a.may.nursingNotes && a.status === 'ADMITTED', now = d.to > new Date().toISOString() && d.from <= new Date().toISOString()
  const chip = (on: boolean) => clsx('min-h-10 rounded-lg px-3 text-sm font-medium ring-1', on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')
  const correct = (e: Entry) => void ask({ title: `Correct ${ml(e.ml)} of ${KIND[e.kind]!.toLowerCase()}`, body: 'Write the right number of ml and what was wrong, like “500: one zero too many”. Write 0 to take it out.', yes: 'Correct it', input: { label: 'Right amount, and why', placeholder: '500: one zero too many', min: 5 }, run: async (t) => { const m = /^\s*(\d{1,5})\s*(?:ml)?\s*[:,-]?\s+(.{3,})$/i.exec(t); if (!m) throw new Error('Start with the number of ml, then say what was wrong'); await post(`/ipd/fluids/${e.id}/correct`, { ml: Number(m[1]), reason: m[2] }) } }).then((x) => { if (x !== null) { refreshStay(qc); toast('Corrected') } })
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1"><button aria-label="The day before" className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink" onClick={() => setDay(shift(d.day, -1))}><ChevronLeft size={18} /></button><span className="min-w-28 text-center text-sm font-semibold">{now ? 'Today' : fmtDate(d.day)}</span><button aria-label="The day after" disabled={now} className="rounded-lg p-2.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-30" onClick={() => setDay(shift(d.day, 1))}><ChevronRight size={18} /></button><span className="ml-2 text-xs text-muted">From {hour(d.startsAt)} to {hour(d.startsAt)} the next day</span></div>
      <dl className="grid grid-cols-3 gap-3 text-center">{([['In', ml(d.inMl)], ['Out', ml(d.outMl)], ['Balance', signed(d.balanceMl)]] as const).map(([l, v]) => <div key={l} className="rounded-2xl p-4 ring-1 ring-line"><dt className="text-xs text-muted">{l}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{v}</dd></div>)}</dl>
      {!!d.infusedMl && <p className="text-sm text-muted">{ml(d.infusedMl)} of what went in came from infusions, worked out from their rates on the intensive care chart. Do not write it down again here.</p>}
      {record && now && (
        <form className="space-y-3 rounded-2xl bg-surface p-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (n >= 1 && n <= 10_000 && !save.isPending) save.mutate() }}>
          <div className="flex flex-wrap gap-2" role="group" aria-label="In or out">{([['IN', 'In'], ['OUT', 'Out']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={dir === k} className={clsx(chip(dir === k), 'min-w-20')} onClick={() => { setDir(k); setKind(KINDS[k][0]) }}>{l}</button>)}<span className="mx-1 w-px self-stretch bg-line" />{KINDS[dir].map((k) => <button key={k} type="button" aria-pressed={kind === k} className={chip(kind === k)} onClick={() => setKind(k)}>{KIND[k]}</button>)}</div>
          <div className="flex flex-wrap items-end gap-3"><Field label="Amount (ml)" className="w-32" error={n > 10_000 ? 'More than 10 litres?' : null}><input className={inputCls} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 5))} /></Field><Field label="Note" className="min-w-40 flex-1"><input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ringer lactate" /></Field><Field label="Time" className="w-52">{at === null ? <button type="button" className="min-h-11 font-semibold text-brand-700" onClick={() => setAt(localInput())}>Now. Change it</button> : <input type="datetime-local" className={inputCls} value={at} max={localInput()} onChange={(e) => setAt(e.target.value)} />}</Field><Button type="submit" disabled={!(n >= 1 && n <= 10_000) || save.isPending}>{save.isPending ? 'Saving…' : 'Add'}</Button></div>
          <Problem error={save.error} />
        </form>
      )}
      <Table label="Fluids in and out" dense minWidth={560} head={['Time', 'What', { label: 'In', right: true }, { label: 'Out', right: true }, 'By', { label: '', sr: 'Actions' }]} empty={!d.entries.length && <p className="px-6 py-10 text-center text-sm text-muted">Nothing written down for this day.</p>}>
        {d.entries.map((e) => <tr key={e.id}><td className="whitespace-nowrap">{when(e.at)}</td><td>{KIND[e.kind]}{e.note && <span className="text-muted">, {e.note}</span>}{e.corrected && <span className="block text-xs text-amber-800">Was {ml(e.corrected.was)}. {e.corrected.reason}</span>}</td><td className={numCls}>{e.direction === 'IN' ? ml(e.ml) : ''}</td><td className={numCls}>{e.direction === 'OUT' ? ml(e.ml) : ''}</td><td className="text-muted">{e.by}</td><td className="text-right">{record && <Button size="sm" variant="quiet" onClick={() => correct(e)}>Correct</Button>}</td></tr>)}
      </Table>
      {d.days.length > 1 && <Table label="Balance of the last days" dense minWidth={420} head={['Day', { label: 'In', right: true }, { label: 'Out', right: true }, { label: 'Balance', right: true }]}>{[...d.days].reverse().map((x) => <tr key={x.day}><td>{fmtDate(x.day)}</td><td className={numCls}>{ml(x.inMl)}</td><td className={numCls}>{ml(x.outMl)}</td><td className={clsx(numCls, 'font-semibold')}>{signed(x.inMl - x.outMl)}</td></tr>)}</Table>}
    </div>
  )
}
