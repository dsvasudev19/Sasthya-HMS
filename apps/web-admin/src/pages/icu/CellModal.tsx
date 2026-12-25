import { whyNot, type FieldDef } from '@hms/clinical-safety/icu'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import Select from '../../components/Select'
import { Problem } from '../../components/States'
import { Button, Field, inputCls, Modal, toast } from '../../components/ui'
import { numeric, post, refreshStay, when, type Cell, type Corrected, type FluidRow } from './shared'

export type Opened = { label: string; field?: FieldDef; cells?: Cell[]; fluids?: FluidRow[] }
interface One { id: string; text: string; at: string; writtenAt: string | null; by: string | null; device?: string | null; note?: string | null; corrected: Corrected | null; limit?: string | null; cell?: Cell }

/** Every entry of one hour: who, when, what it was before. A mistake is corrected here, beside the original. */
export function CellModal({ id, opened, mayWrite, onClose }: { id: string; opened: Opened; mayWrite: boolean; onClose: () => void }) {
  const f = opened.field, qc = useQueryClient(), [fix, setFix] = useState<One | null>(null), [value, setValue] = useState(''), [out, setOut] = useState(false), [reason, setReason] = useState('')
  const say = (c: Cell) => (c.choice ? f?.choices?.find((x) => x.value === c.choice)?.label ?? c.choice : `${c.value}${f?.unit ? ` ${f.unit}` : ''}`)
  const list: One[] = opened.cells ? opened.cells.map((c) => ({ ...c, text: say(c), cell: c })) : (opened.fluids ?? []).map((x) => ({ ...x, text: `${x.ml} ml` }))
  const bad = out || value === '' ? null : f ? whyNot(f.key, f.choices ? value : Number(value)) : /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 10_000 ? null : 'Whole ml, up to 10,000'
  const save = useMutation({
    mutationFn: () => (fix!.cell ? post(`/icu/admissions/${id}/readings/correct`, { source: fix!.cell.source, id: fix!.id, field: fix!.cell.field, value: out ? null : f!.choices ? value : Number(value), reason: reason.trim() }) : post(`/ipd/fluids/${fix!.id}/correct`, { ml: out ? 0 : Number(value), reason: reason.trim() })),
    onSuccess: () => { refreshStay(qc); toast(out ? 'Taken out. Both entries stay on record' : 'Corrected. Both entries stay on record'); onClose() }, onError: () => refreshStay(qc),
  })
  const ready = !!fix && (out || value !== '') && !bad && reason.trim().length >= 3
  return (
    <Modal title={opened.label} onClose={onClose}>
      {!fix ? (
        <ul className="divide-y divide-line text-sm">{list.map((x) => (
          <li key={x.id} className="flex items-start gap-3 py-3">
            <div className="min-w-0 flex-1"><p className="text-lg font-semibold">{x.text}{x.limit && <span className="ml-2 text-sm font-medium text-red-700">{x.limit === 'LOW' ? 'Below' : 'Above'} the limit</span>}</p>
              <p>{when(x.at)}, by {x.by ?? 'a colleague'}{x.device ? `, from ${x.device}` : ''}</p>{x.note && <p className="text-muted">{x.note}</p>}
              {x.writtenAt && <p className="text-amber-800">Written down later, at {when(x.writtenAt)}</p>}{x.corrected && <p className="text-amber-800">Was {x.corrected.was}, written by {x.corrected.by ?? 'a colleague'}. {x.corrected.reason}</p>}</div>
            {mayWrite && <Button size="sm" variant="ghost" onClick={() => { setFix(x); setValue(''); setOut(false); setReason('') }}>Correct</Button>}
          </li>))}</ul>
      ) : (
        <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) save.mutate() }}>
          <p>Now <b>{fix.text}</b>, {when(fix.at)}. It stays on record beside the right one.</p>
          {!out && <Field label={`Right value${f?.unit ? `, ${f.unit}` : f ? '' : ', ml'}`} error={bad} group={!!f?.choices}>{f?.choices ? <Select value={value} onChange={setValue} ariaLabel="Right value" placeholder="Choose" options={f.choices.map((c) => ({ value: c.value, label: /^\d$/.test(c.value) ? `${c.value}, ${c.label.toLowerCase()}` : c.label }))} /> : <input className={`${inputCls} !w-36`} autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(numeric(e.target.value))} />}</Field>}
          <label className="flex min-h-11 items-center gap-2.5"><input type="checkbox" className="size-4 accent-brand-700" checked={out} onChange={(e) => setOut(e.target.checked)} /> Take it out: it should not have been written at all</label>
          <Field label="What was wrong?" required><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Typed 22 instead of 2.2" /></Field>
          <Problem error={save.error} />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setFix(null)}>Back</Button><Button type="submit" disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : out ? 'Take it out' : 'Save the correction'}</Button></div>
        </form>
      )}
    </Modal>
  )
}
