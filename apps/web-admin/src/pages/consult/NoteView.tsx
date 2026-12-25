import { extraText } from '@hms/contracts'
import { ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { fmtDate } from '../../lib/format'
import type { NoteVersion } from '../../lib/types'
import { VITALS, vitalsText } from '../../lib/visitDraft'
import { MedicineList } from './Medicines'

const Line = ({ label, children }: { label: string; children: ReactNode }) => <div className="grid gap-x-4 @lg:grid-cols-[7rem_minmax(0,1fr)]"><dt className="text-xs leading-5 text-muted @lg:leading-6">{label}</dt><dd className="min-w-0 whitespace-pre-line break-words text-sm @lg:leading-6">{children}</dd></div>
export const vitalsLine = (v: NoteVersion['vitals']) => { const t = vitalsText(v); return VITALS.filter((x) => t[x.key]).map((x) => `${x.label} ${t[x.key]} ${x.unit}`).join(' · ') }

/** One version of a note, to read. Parts nobody filled in are left out. */
export function NoteView({ n, only }: { n: NoteVersion; /** Just these parts, to show what a correction replaced. */ only?: string[] }) {
  const on = (k: string) => !only || only.includes(k), v = vitalsLine(n.vitals)
  const said = (k: 'complaints' | 'findings' | 'diagnosis' | 'advice', label: string) => on(k) && (n[k]?.trim() || only) && <Line label={label}>{n[k]?.trim() || <span className="text-muted">Empty</span>}</Line>
  return (
    <dl className="@container space-y-2">
      {on('vitals') && (v || only) && <Line label="Vitals">{v || <span className="text-muted">None</span>}</Line>}
      {said('complaints', 'Complaints')}{said('findings', 'Findings')}{on('extra') && (!!n.extra?.length || only) && <Line label="Speciality">{n.extra?.length ? n.extra.map((e) => <span key={e.id} className="mr-4 inline-block"><span className="text-muted">{e.label}</span> {extraText(e)}</span>) : <span className="text-muted">None</span>}</Line>}{said('diagnosis', 'Diagnosis')}
      {on('items') && <Line label="Medicines"><MedicineList items={n.items} /></Line>}
      {said('advice', 'Advice')}
      {on('followUpOn') && (n.followUpOn || only) && <Line label="Follow-up">{n.followUpOn ? fmtDate(n.followUpOn) : <span className="text-muted">None</span>}</Line>}
    </dl>
  )
}

/** Shows its content on request, with a real button to press. */
export function Fold({ title, children, open: first = false }: { title: ReactNode; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(first)
  return <div><button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-start gap-1.5 rounded-lg py-1 text-left text-sm outline-none focus-visible:ring-4 focus-visible:ring-brand-200"><ChevronRight size={15} className={`mt-0.5 shrink-0 text-muted transition ${open ? 'rotate-90' : ''}`} /><span className="min-w-0 flex-1">{title}</span></button>{open && <div className="pb-1 pl-5 pt-1">{children}</div>}</div>
}
