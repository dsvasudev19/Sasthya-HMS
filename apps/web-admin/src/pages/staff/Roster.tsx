import { Empty, Load, Problem, toast, Toolbar } from '@hms/ui-web'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth'
import { useAsk } from '../../components/Ask'
import Select from '../../components/Select'
import { Button, Field, inputCls, Modal } from '../../components/ui'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useRoles } from '../settings/Roles'
import { addDays, clock, iso, LEAVE, SHIFT } from './shared'

interface Shift { id: string; identityId: string; date: string; startTime: string; endTime: string; kind: string }
interface Data { from: string; days: number; people: { id: string; name: string | null; roles: string[] }[]; shifts: Shift[]; leave: { identityId: string; from: string; to: string; kind: string }[] }
const dayName = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
const USUAL: Record<string, [string, string]> = { DAY: ['09:00', '17:00'], EVENING: ['14:00', '21:00'], NIGHT: ['21:00', '07:00'], ON_CALL: ['18:00', '08:00'] }

function AddShift({ who, date, week, onClose }: { who: { id: string; name: string | null }; date: string; week: string[]; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ kind: 'DAY', startTime: '09:00', endTime: '17:00' })
  const [days, setDays] = useState([date])
  const add = useMutation({
    mutationFn: async () => {
      const failed: string[] = []
      for (const d of [...days].sort()) await api('/roster/shifts', { method: 'POST', body: JSON.stringify({ identityId: who.id, date: d, ...f }) }).catch((e: Error) => failed.push(`${dayName(d)}: ${e.message}`))
      void qc.invalidateQueries({ queryKey: ['roster'] })
      if (failed.length) { setDays(days.filter((d) => failed.some((x) => x.startsWith(dayName(d))))); throw new Error(failed.join('. ')) }
    },
    onSuccess: () => { toast(days.length > 1 ? `${days.length} shifts added` : 'Shift added'); onClose() },
  })
  return (
    <Modal title={`Add a shift for ${who.name ?? 'this person'}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate() }}>
        <Field label="Kind of shift"><Select value={f.kind} ariaLabel="Kind of shift" onChange={(kind) => setF({ kind, startTime: USUAL[kind]![0], endTime: USUAL[kind]![1] })} options={Object.entries(SHIFT).map(([value, label]) => ({ value, label }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts"><input type="time" required className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
          <Field label="Ends" hint={f.endTime <= f.startTime ? 'The next morning' : undefined}><input type="time" required className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        </div>
        <Field label="On these days" group><div className="flex flex-wrap gap-1.5">{week.map((d) => { const on = days.includes(d); return <button key={d} type="button" aria-pressed={on} onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])} className={clsx('rounded-full border px-3 py-1.5 text-xs font-semibold', on ? 'border-brand-800 bg-brand-800 text-white' : 'border-line bg-white')}>{dayName(d)}</button> })}</div></Field>
        <Problem error={add.error} />
        <Button type="submit" className="w-full" disabled={!days.length || add.isPending}>{add.isPending ? 'Adding…' : days.length > 1 ? `Add ${days.length} shifts` : 'Add the shift'}</Button>
      </form>
    </Modal>
  )
}

/** My own shifts, for someone who is not shown everybody's. */
function Mine() {
  const q = useQuery({ queryKey: ['roster-me'], queryFn: () => api<{ shifts: (Shift & { branch: string | null })[] }>('/roster/me') })
  return <Load q={q} what="Your shifts">{(d) => d.shifts.length === 0 ? <Empty>You have no shifts in the next two weeks.</Empty> : <ul className="max-w-xl divide-y divide-line rounded-2xl text-sm ring-1 ring-line">{d.shifts.map((s) => <li key={s.id} className="flex justify-between gap-3 px-4 py-3"><span className="font-semibold">{dayName(s.date)}</span><span className="text-muted">{clock(s.startTime)} to {clock(s.endTime)} · {SHIFT[s.kind]}{s.branch && ` · ${s.branch}`}</span></li>)}</ul>}</Load>
}

export default function Roster() {
  const { can } = useAuth()
  return can('roster:read') ? <Week /> : <Mine />
}

function Week() {
  const { can } = useAuth()
  const ask = useAsk(), qc = useQueryClient()
  const edits = can('roster:manage')
  const [from, setFrom] = useState(iso(new Date()))
  const [adding, setAdding] = useState<{ who: Data['people'][number]; date: string } | null>(null)
  const { data: roles } = useRoles(can('team:manage'))
  const q = useQuery({ queryKey: ['roster', from], queryFn: () => api<Data>(`/roster?from=${from}&days=7`), placeholderData: (p) => p })
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i))
  const remove = (s: Shift, name: string | null) => void ask({ title: 'Take this shift off the roster?', body: `${name ?? 'This person'}, ${dayName(s.date)}, ${clock(s.startTime)} to ${clock(s.endTime)}.`, yes: 'Take it off', danger: true, run: () => api(`/roster/shifts/${s.id}`, { method: 'DELETE' }) }).then((v) => { if (v !== null) { void qc.invalidateQueries({ queryKey: ['roster'] }); toast('Shift taken off the roster') } })
  return (
    <div>
      <Toolbar>
        <Button variant="ghost" className="!px-2.5" aria-label="The week before" onClick={() => setFrom(addDays(from, -7))}><ChevronLeft size={16} /></Button>
        <input type="date" aria-label="First day shown" className={`${inputCls} !w-auto`} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <Button variant="ghost" className="!px-2.5" aria-label="The week after" onClick={() => setFrom(addDays(from, 7))}><ChevronRight size={16} /></Button>
        {from !== iso(new Date()) && <Button variant="ghost" onClick={() => setFrom(iso(new Date()))}>From today</Button>}
        <span className="text-sm text-muted">{fmtDate(days[0])} to {fmtDate(days[6])}</span>
      </Toolbar>
      <Load q={q} what="The roster">{(d) => (
        <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
          <table aria-label="Roster" className="w-full min-w-[900px] text-left text-sm">
            <thead className="bg-surface text-xs font-semibold text-muted"><tr><th scope="col" className="sticky left-0 z-[1] bg-surface px-4 py-3">Person</th>{days.map((x) => <th key={x} scope="col" className={clsx('px-2 py-3', x === iso(new Date()) && 'text-brand-700')}>{dayName(x)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {d.people.map((p) => (
                <tr key={p.id}>
                  <th scope="row" className="sticky left-0 z-[1] bg-white px-4 py-2.5 text-left font-semibold">{p.name ?? 'No name'}<span className="block text-xs font-normal text-muted">{p.roles.map((r) => roles?.find((x) => x.key === r)?.name ?? r.charAt(0) + r.slice(1).toLowerCase().replace(/_/g, ' ')).join(', ')}</span></th>
                  {days.map((x) => {
                    const shifts = d.shifts.filter((s) => s.identityId === p.id && s.date === x), off = d.leave.find((l) => l.identityId === p.id && l.from <= x && l.to >= x)
                    return (
                      <td key={x} className={clsx('px-1.5 py-1.5 align-top', off && 'bg-sky-50')}>
                        {off && <span className="block px-1 py-1 text-xs font-semibold text-sky-800">{LEAVE[off.kind]} leave</span>}
                        {shifts.map((s) => <div key={s.id} className="mb-1 flex items-start gap-1 rounded-lg bg-brand-50 px-2 py-1 text-xs text-brand-800"><span className="flex-1">{clock(s.startTime)} – {clock(s.endTime)}{s.kind !== 'DAY' && <span className="block">{SHIFT[s.kind]}</span>}</span>{edits && <button type="button" aria-label={`Take off ${p.name}'s shift on ${dayName(x)}`} onClick={() => remove(s, p.name)} className="rounded p-0.5 outline-none hover:text-red-600 focus-visible:ring-2 focus-visible:ring-brand-400"><X size={13} /></button>}</div>)}
                        {edits && !off && <button type="button" aria-label={`Add a shift for ${p.name} on ${dayName(x)}`} onClick={() => setAdding({ who: p, date: x })} className={clsx('grid w-full place-items-center rounded-lg py-1.5 text-muted outline-none hover:bg-surface hover:text-ink focus-visible:ring-2 focus-visible:ring-brand-400', shifts.length > 0 && 'py-0.5')}><Plus size={14} /></button>}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}</Load>
      {adding && <AddShift {...adding} week={days} onClose={() => setAdding(null)} />}
    </div>
  )
}
