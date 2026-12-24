import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CalendarPlus, CheckCircle2, PenLine, Printer, Share2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import SendToPatient from '../../components/SendToPatient'
import { Pill, Problem } from '../../components/States'
import { Button } from '../../components/ui'
import { api, printPdf } from '../../lib/api'
import { drName, when } from '../../lib/lab'
import { sharePdf } from '../../lib/share'
import type { AppointmentRow, Consultation, ConsultationBundle } from '../../lib/types'
import { FIELD_LABEL, type NoteField } from '../../lib/visitDraft'
import { Fold, NoteView } from './NoteView'

/** The next patient waiting for this doctor, or for any doctor, in the order they came. */
function NextPatient({ focus }: { focus: boolean }) {
  const { me, can } = useAuth()
  const nav = useNavigate(), qc = useQueryClient(), btn = useRef<HTMLButtonElement>(null)
  const q = useQuery({ queryKey: ['today', 'next'], queryFn: () => api<{ appointments: AppointmentRow[] }>('/dashboard/today'), staleTime: 0 })
  const next = q.data?.appointments.filter((a) => a.status === 'CHECKED_IN' && (!a.doctor || a.doctor.id === me?.user.id)).sort((a, b) => Number(!a.doctor) - Number(!b.doctor) || (a.tokenNo ?? 1e9) - (b.tokenNo ?? 1e9) || a.scheduledAt.localeCompare(b.scheduledAt))[0]
  const call = useMutation({
    mutationFn: async () => { if (can('appointments:write')) await api(`/appointments/${next!.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'IN_PROGRESS' }) }) },
    onSuccess: () => { for (const k of ['overview', 'today', 'appointments']) void qc.invalidateQueries({ queryKey: [k] }); nav(`/consult/${next!.id}`) },
    onError: () => void q.refetch(),
  })
  useEffect(() => { if (focus && next) btn.current?.focus() }, [focus, next])
  if (!q.data) return null
  return next ? <><Button ref={btn} disabled={call.isPending} onClick={() => call.mutate()}>Call next: {next.tokenNo ? `token ${next.tokenNo}, ` : ''}{next.patient.fullName} <ArrowRight size={16} /></Button><Problem error={call.error} /></> : <p className="text-sm text-muted">Nobody else is waiting for you.</p>
}

const changedText = (keys: string[]) => keys.map((k) => FIELD_LABEL[k as NoteField]?.toLowerCase() ?? k).join(', ')

/** A signed visit: what was written, to read, with every version it has had. */
export default function Signed({ b, c, fresh, onAmend, onBook, children }: { b: ConsultationBundle; c: Consultation; /** Signed a moment ago on this screen. */ fresh: boolean; onAmend: () => void; onBook?: () => void; children?: React.ReactNode }) {
  const { me, can } = useAuth()
  const pdf = `/consultations/${c.id}/prescription.pdf`
  const print = useMutation({ mutationFn: (version?: number) => printPdf(version ? `${pdf}?version=${version}` : pdf) })
  const share = useMutation({ mutationFn: () => sharePdf(pdf, `${c.rxNo ?? 'prescription'}.pdf`, `Prescription ${c.rxNo ?? ''}`) })
  const mine = c.doctorId === me?.user.id && can('clinical:write'), corrections = c.amendments ?? []
  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-2xl bg-surface p-4 ring-1 ring-line">
        <div className="flex flex-wrap items-center gap-2"><CheckCircle2 size={18} className="text-brand-700" /><p className="mr-auto text-sm"><b className="font-semibold">{c.noteVersion > 1 ? `Signed and corrected, version ${c.noteVersion}` : 'Signed'}</b> {when(c.completedAt!)}{c.doctorName ? ` by ${drName(c.doctorName)}` : ''}{c.rxNo ? ` · ${c.rxNo}` : ''}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {fresh && can('clinical:write') && <NextPatient focus={fresh} />}
          <Button variant="ghost" disabled={print.isPending} onClick={() => print.mutate(undefined)}><Printer size={16} /> {print.isPending ? 'Preparing…' : 'Print prescription'}</Button>
          <Button variant="ghost" disabled={share.isPending} onClick={() => share.mutate()}><Share2 size={16} /> Share</Button>
          {can('clinical:write') && <SendToPatient path={`/consultations/${c.id}/send`} what="prescription" />}
          {onBook && <Button variant="ghost" onClick={onBook}><CalendarPlus size={16} /> {b.nextVisit ? 'Book another visit' : 'Book the follow-up'}</Button>}
          {mine && <Button variant="ghost" onClick={onAmend}><PenLine size={16} /> Correct this note</Button>}
        </div>
        {b.nextVisit && <p className="text-sm text-muted">Next visit booked: {when(b.nextVisit.scheduledAt)}{b.nextVisit.doctor?.fullName ? ` with ${drName(b.nextVisit.doctor.fullName)}` : ''}.</p>}
        <Problem error={print.error ?? share.error} />
      </div>
      <NoteView n={c} />
      {!!c.overrides?.length && <div className="space-y-1 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200"><p className="font-semibold">Safety notes given when signing</p>{[...new Set(c.overrides.map((o) => `${o.title}. ${o.reason ? `Reason: ${o.reason}` : 'Checked by the doctor.'}`))].map((x) => <p key={x}>{x}</p>)}</div>}
      {children}
      {corrections.length > 0 && (
        <section aria-label="Earlier versions" className="space-y-2"><h2 className="text-sm font-semibold">Corrections</h2>
          {[...corrections].reverse().map((a) => (
            <div key={a.version} className="rounded-xl px-3 py-2 ring-1 ring-line">
              <Fold title={<><Pill className="mr-2 bg-surface text-ink ring-1 ring-line">Version {a.version}</Pill>{when(a.amendedAt)}{a.amendedByName ? `, ${drName(a.amendedByName)}` : ''}. Changed: {changedText(a.changed)}.<span className="block text-muted">Reason: {a.reason}</span></>}>
                <p className="mb-2 mt-1 text-xs font-semibold text-muted">Version {a.version - 1}, as it was signed or corrected before</p><NoteView n={a.before} />
                <Button size="sm" variant="quiet" className="mt-2 !px-1" disabled={print.isPending} onClick={() => print.mutate(a.version - 1)}><Printer size={13} /> Print version {a.version - 1}, marked as replaced</Button>
              </Fold>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
