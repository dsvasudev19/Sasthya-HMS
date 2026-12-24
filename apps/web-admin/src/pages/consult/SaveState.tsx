import { AlertTriangle, Check, CloudOff, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { Button, Modal } from '../../components/ui'
import { fmtTime } from '../../lib/format'
import { FIELD_LABEL, useVisitDraft, VITALS, vitalProblem, type NoteField, type VisitDraft } from '../../lib/visitDraft'
import { MedicineList } from './Medicines'

const time = (iso: string) => (new Date(iso).toDateString() === new Date().toDateString() ? fmtTime(iso) : `${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${fmtTime(iso)}`)

/** Whether what is on screen is safe on the server. Always in the same place, and never green when it is not true. */
export default function SaveState({ d }: { d: VisitDraft }) {
  const s = useVisitDraft(d)
  const odd = VITALS.filter((v) => vitalProblem(v.key, s.note.vitals[v.key])).map((v) => v.label)
  if (s.status === 'failed') return <p role="alert" className="flex flex-wrap items-center gap-2 text-sm font-medium text-red-700"><CloudOff size={16} /> Not saved{s.problem ? `: ${s.problem}` : '. The connection is down. Your words are kept on this screen and sent as soon as it is back.'} <Button type="button" size="sm" variant="ghost" onClick={() => d.again()}>Try now</Button></p>
  if (s.status === 'refused') return <p role="alert" className="flex flex-wrap items-center gap-2 text-sm font-medium text-red-700"><AlertTriangle size={16} /> Not saved: {s.problem} <Button type="button" size="sm" variant="ghost" onClick={() => d.again()}>Try again</Button></p>
  return (
    <p role="status" className="flex items-center gap-1.5 text-sm text-muted">
      {s.status === 'saving' || (s.status === 'dirty' && !d.settled) ? <><Loader2 size={15} className="animate-spin" /> Saving…</> : s.savedAt ? <><Check size={15} className="text-brand-700" /> Saved {time(s.savedAt)}</> : 'Saves by itself as you write'}
      {odd.length > 0 && <span className="text-amber-800"> · {odd.join(' and ')} not saved, check the number</span>}
    </p>
  )
}

const words = (n: { [k in NoteField]: unknown }, f: NoteField) => (f === 'vitals' ? Object.entries(n.vitals as object).filter(([, v]) => v).map(([k, v]) => `${VITALS.find((x) => x.key === k)?.label} ${v}`).join(', ') : (n[f] as string))

/** Two people, or two tabs, changed the same part of one note. Both texts are shown; nothing is chosen for the doctor. */
export function ClashDialog({ d }: { d: VisitDraft }) {
  const s = useVisitDraft(d)
  const [pick, setPick] = useState<Partial<Record<NoteField, 'mine' | 'theirs' | 'both'>>>({})
  const c = s.clash
  if (!c) return null
  const done = c.fields.every((f) => pick[f])
  return (
    <Modal title="This note was also changed somewhere else" onClose={() => undefined} size="lg" dirty={false}>
      <div className="space-y-4 text-sm">
        <p>{c.by} saved this visit{c.at ? ` at ${time(c.at)}` : ''}, on another screen. Choose what stays. Everything else has been brought together.</p>
        {c.fields.map((f) => (
          <fieldset key={f} className="space-y-2"><legend className="font-semibold">{FIELD_LABEL[f]}</legend>
            <div className="grid gap-2 sm:grid-cols-2">{([['mine', 'Yours, on this screen', s.note], ['theirs', `Saved by ${c.by}`, c.theirs]] as const).map(([k, label, n]) => (
              <button key={k} type="button" aria-pressed={pick[f] === k} onClick={() => setPick({ ...pick, [f]: k })} className={`rounded-xl p-3 text-left outline-none ring-1 transition focus-visible:ring-4 focus-visible:ring-brand-200 ${pick[f] === k ? 'bg-brand-50 ring-2 ring-brand-600' : 'ring-line hover:bg-surface'}`}><span className="mb-1 flex justify-between gap-2 text-xs text-muted">{label}{pick[f] === k && <span className="flex items-center gap-1 font-semibold text-brand-700"><Check size={13} /> Stays</span>}</span>{f === 'items' ? <MedicineList items={n.items} /> : <span className="whitespace-pre-line break-words">{words(n, f) || <span className="text-muted">Empty</span>}</span>}</button>
            ))}</div>
            {(['complaints', 'findings', 'advice'] as NoteField[]).includes(f) && <Button type="button" size="sm" variant={pick[f] === 'both' ? 'primary' : 'ghost'} onClick={() => setPick({ ...pick, [f]: 'both' })}>Keep both, one under the other</Button>}
          </fieldset>
        ))}
        <Button type="button" className="w-full" disabled={!done} onClick={() => { d.settle(pick); setPick({}) }}>Keep what I chose</Button>
      </div>
    </Modal>
  )
}
