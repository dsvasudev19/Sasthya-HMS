import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'
import { Load, Problem } from '../../components/States'
import { Button, Field, inputCls, toast, useLeaveWarning } from '../../components/ui'
import Select from '../../components/Select'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useTyped } from '../../lib/drafts'
import { post, refreshStay, when, type Adm } from './care'

interface Row { id: string; shift: Shift; shiftDate: string; situation: string; watchFor: string | null; toDo: string | null; createdAt: string; by: string | null; mine: boolean; taken: { at: string; by: string | null } | null }
type Shift = 'MORNING' | 'EVENING' | 'NIGHT'
const SHIFT: Record<Shift, string> = { MORNING: 'Morning shift', EVENING: 'Evening shift', NIGHT: 'Night shift' }
const ending = (): Shift => { const h = new Date().getHours(); return h >= 5 && h < 11 ? 'NIGHT' : h >= 11 && h < 17 ? 'MORNING' : 'EVENING' }
const empty = { situation: '', watchFor: '', toDo: '' }

/** What the next shift has to know about this patient, and who took it over. */
export default function Handover({ a }: { a: Adm }) {
  const qc = useQueryClient(), q = useQuery({ queryKey: ['ipd', 'handovers', a.id], queryFn: () => api<Row[]>(`/ipd/admissions/${a.id}/handovers`) })
  const [f, setF] = useTyped(`handover:${a.id}`, empty), [shift, setShift] = useState<Shift>(ending), [key, setKey] = useState(() => crypto.randomUUID())
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  useLeaveWarning(!!(f.situation || f.watchFor || f.toDo))
  const save = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/handovers`, { shift, situation: f.situation.trim(), ...(f.watchFor.trim() ? { watchFor: f.watchFor.trim() } : {}), ...(f.toDo.trim() ? { toDo: f.toDo.trim() } : {}) }, key), onSuccess: () => { setF(empty); setKey(crypto.randomUUID()); refreshStay(qc); toast('Handover saved') } })
  const take = useMutation({ mutationFn: (id: string) => post(`/ipd/handovers/${id}/take`, {}), onSuccess: () => { refreshStay(qc); toast('You have taken over') }, onError: () => refreshStay(qc) })
  if (!q.data) return <Load q={q} what="The handovers" />
  const box = (k: keyof typeof f, label: string, placeholder: string, rows = 2) => <Field label={label}><textarea className={inputCls} rows={rows} maxLength={k === 'situation' ? 1500 : 1000} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} placeholder={placeholder} /></Field>
  return (
    <div className="space-y-5">
      {a.may.nursingNotes && a.status === 'ADMITTED' && (
        <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (f.situation.trim().length >= 3) save.mutate() }}>
          <div className="flex flex-wrap items-center gap-3"><h2 className="mr-auto text-sm font-semibold">Hand over to the next shift</h2><Select className="!w-44" value={shift} onChange={setShift} ariaLabel="Shift that is ending" options={(Object.keys(SHIFT) as Shift[]).map((k) => ({ value: k, label: SHIFT[k] }))} /></div>
          {box('situation', 'How the patient is', 'Fever settling, slept 5 hours, eating half portions', 3)}
          <div className="grid gap-3 sm:grid-cols-2">{box('watchFor', 'Watch for', 'Urine under 30 ml an hour, bleeding at the wound')}{box('toDo', 'Still to do', 'Dressing at 10 am, blood sugar before lunch')}</div>
          <Problem error={save.error} />
          <div className="flex justify-end"><Button type="submit" disabled={f.situation.trim().length < 3 || save.isPending}>{save.isPending ? 'Saving…' : 'Save the handover'}</Button></div>
        </form>
      )}
      <Problem error={take.error} />
      {!q.data.length ? <p className="rounded-2xl bg-surface px-6 py-10 text-center text-sm text-muted">No handovers yet. Write one at the end of each shift; the next nurse takes it over here.</p> : (
        <ol className="divide-y divide-line rounded-2xl text-sm ring-1 ring-line">{q.data.map((r) => (
          <li key={r.id} className="px-4 py-3.5">
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted"><b className="text-ink">{SHIFT[r.shift]}, {fmtDate(r.shiftDate)}</b><span>{r.by}, {when(r.createdAt)}</span></p>
            <p className="mt-1 whitespace-pre-wrap">{r.situation}</p>{r.watchFor && <p className="mt-1 whitespace-pre-wrap"><b>Watch for:</b> {r.watchFor}</p>}{r.toDo && <p className="mt-1 whitespace-pre-wrap"><b>Still to do:</b> {r.toDo}</p>}
            {r.taken ? <p className="mt-2 flex items-center gap-1.5 text-xs text-brand-700"><Check size={14} /> Taken over by {r.taken.by}, {when(r.taken.at)}</p> : a.may.nursingNotes && !r.mine && a.status === 'ADMITTED' ? <Button size="sm" variant="ghost" className="mt-2" disabled={take.isPending} onClick={() => take.mutate(r.id)}>I have taken over</Button> : <p className="mt-2 text-xs text-amber-800">Nobody has taken this over yet</p>}
          </li>))}</ol>)}
    </div>
  )
}
