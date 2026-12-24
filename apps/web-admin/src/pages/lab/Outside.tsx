import { istDate } from '@hms/contracts'
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { FileUp } from 'lucide-react'
import { useRef, useState } from 'react'
import { useAuth } from '../../auth'
import { Problem } from '../../components/States'
import { Button, Field, inputCls } from '../../components/ui'
import { api, openFile, uploadWithProgress } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { resultOf } from '../../lib/lab'
import type { LabItem, LabOrder } from '../../lib/types'

const post = (o: LabOrder, path: string, body: object) => api<LabOrder>(`/lab/orders/${o.id}/${path}`, { method: 'POST', body: JSON.stringify(body) })
/** Noon of that day in India, or now for today: the time of day was not asked. */
const at = (day: string) => (day === istDate() ? undefined : new Date(`${day}T12:00:00+05:30`).toISOString())

/** Says which laboratory has the sample. */
export function SendOut({ order, onDone, onClose }: { order: LabOrder; onDone: (o: LabOrder) => void; onClose: () => void }) {
  const open = order.items.filter((i) => resultOf(i) === '' && !i.outsideReceivedAt)
  const [ids, setIds] = useState(open.length === 1 ? [open[0]!.id] : []), [lab, setLab] = useState(open.find((i) => i.outsideLab)?.outsideLab ?? ''), [day, setDay] = useState(istDate())
  const save = useMutation({ mutationFn: () => post(order, 'outside', { itemIds: ids, lab: lab.trim(), sentAt: at(day) }), onSuccess: (o) => { onDone(o); onClose() } })
  return (
    <form className="space-y-3 rounded-2xl p-4 ring-1 ring-line" onSubmit={(e) => { e.preventDefault(); if (ids.length && lab.trim().length > 1 && !save.isPending) save.mutate() }}>
      <h3 className="text-sm font-semibold">Send to an outside laboratory</h3>
      {open.length > 1 && <Field label="Which tests?" group><div className="flex flex-wrap gap-1.5">{open.map((i) => { const on = ids.includes(i.id); return <button key={i.id} type="button" aria-pressed={on} onClick={() => setIds(on ? ids.filter((x) => x !== i.id) : [...ids, i.id])} className={clsx('min-h-9 rounded-lg px-3 text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', on ? 'bg-brand-700 font-semibold text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{i.testName}</button> })}</div></Field>}
      <div className="grid gap-3 sm:grid-cols-[1fr_180px]"><Field label="Laboratory"><input className={inputCls} value={lab} maxLength={100} autoFocus onChange={(e) => setLab(e.target.value)} placeholder="City Reference Laboratory" /></Field><Field label="Sent on"><input type="date" className={inputCls} value={day} max={istDate()} onChange={(e) => setDay(e.target.value)} /></Field></div>
      <Problem error={save.error} />
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ids.length || lab.trim().length < 2 || !day || save.isPending}>{save.isPending ? 'Saving…' : 'Sent out'}</Button></div>
    </form>
  )
}

/** Tests that are with another laboratory: since when, and what came back. The report is kept in the patient's record and opened from here. */
export default function OutsideTests({ order, edit, onDone }: { order: LabOrder; edit: boolean; onDone: (o: LabOrder) => void }) {
  const { can } = useAuth()
  const labs = [...new Set(order.items.flatMap((i) => i.outsideLab ?? []))].map((lab) => [lab, order.items.filter((i) => i.outsideLab === lab)] as const)
  if (!labs.length) return null
  return <div className="space-y-2">{labs.map(([lab, items]) => <One key={lab} lab={lab} items={items} order={order} edit={edit} files={can('documents:write')} reads={can('documents:read')} onDone={onDone} />)}</div>
}
function One({ lab, items, order, edit, files, reads, onDone }: { lab: string; items: LabItem[]; order: LabOrder; edit: boolean; files: boolean; reads: boolean; onDone: (o: LabOrder) => void }) {
  const file = useRef<HTMLInputElement>(null), [share, setShare] = useState(0)
  const waiting = items.filter((i) => !i.outsideReceivedAt), doc = items.find((i) => i.outsideDocumentId)?.outsideDocumentId, came = items.find((i) => i.outsideReceivedAt)?.outsideReceivedAt
  const back = useMutation({
    mutationFn: async (paper: File | null) => {
      let documentId: string | undefined
      if (paper) {
        const f = new FormData()
        f.append('kind', 'LAB_REPORT'); f.append('title', `${lab}: ${waiting.map((i) => i.testName).join(', ')}`.slice(0, 100)); f.append('note', `Report for ${order.orderNo}`); f.append('visibleToPatient', 'false'); f.append('file', paper, paper.name)
        documentId = (await uploadWithProgress<{ id: string }>(`/patients/${order.patient.id}/documents`, f, setShare)).id
      }
      return post(order, 'outside/received', { itemIds: waiting.map((i) => i.id), documentId })
    },
    onSuccess: onDone, onSettled: () => { setShare(0); if (file.current) file.current.value = '' },
  })
  const open = useMutation({ mutationFn: () => openFile(`/documents/${doc}/file`) })
  return (
    <div className="space-y-2 rounded-xl bg-surface p-3 text-sm ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1"><b className="font-semibold">{items.map((i) => i.testName).join(', ')}</b> {waiting.length ? `sent to ${lab} on ${fmtDate(items[0]!.outsideSentAt!)}` : `done at ${lab}`}{came && <span className="text-muted">. Report came on {fmtDate(came)}</span>}</p>
        {doc && reads && <Button type="button" size="sm" variant="ghost" disabled={open.isPending} onClick={() => open.mutate()}>Open their report</Button>}
        {edit && waiting.length > 0 && <>
          {files && <Button type="button" size="sm" disabled={back.isPending} onClick={() => file.current?.click()}><FileUp size={14} /> {back.isPending ? `Sending ${Math.round(share * 100)}%` : 'Add their report'}</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={back.isPending} onClick={() => back.mutate(null)}>Came on paper</Button>
        </>}
        <input ref={file} type="file" className="hidden" aria-label={`Report of ${lab}`} accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) back.mutate(f) }} />
      </div>
      {edit && waiting.length > 0 && <p className="text-xs text-muted">Adding the file fills in “See the report of {lab}”. You can type the values as well, before or after.</p>}
      <Problem error={back.error ?? open.error} />
    </div>
  )
}
