import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, Copy } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import type { PatientRow } from '../lib/types'
import { describe } from './NewPatientModal'
import PatientSearch from './PatientSearch'
import { LoadError, Loading, Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

interface Preview { kept: PatientRow; retired: PatientRow; blockers: string[]; differences: string[]; moves: Record<string, number> }
const MOVES: Record<string, string> = { visits: 'visits', bills: 'bills', labOrders: 'lab orders', documents: 'documents', admissions: 'inpatient stays', emergency: 'emergency visits' }

const Card = ({ title, p }: { title: string; p: PatientRow }) => (
  <div className="min-w-0 flex-1 rounded-xl bg-surface p-3 ring-1 ring-line"><p className="text-xs font-semibold text-muted">{title}</p><p className="truncate font-semibold">{p.fullName}</p><p className="text-xs text-muted">{describe(p)}</p><p className="text-xs text-muted">Registered {fmtDate(p.createdAt)}</p></div>
)

/** Joins a second record of the same person into the one that is open. It cannot be undone from the screen, so both records are laid side by side first. */
export function MergeModal({ patient, initial = null, onClose }: { patient: PatientRow; initial?: PatientRow | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [other, setOther] = useState<PatientRow | null>(initial)
  const [reason, setReason] = useState('')
  const look = useQuery({ queryKey: ['merge', patient.id, other?.id], queryFn: () => api<Preview>(`/patients/${patient.id}/merge/${other!.id}`), enabled: !!other, gcTime: 0 })
  const join = useMutation({ mutationFn: () => api(`/patients/${patient.id}/merge`, { method: 'POST', body: JSON.stringify({ retiredId: other!.id, reason }) }), onSuccess: () => { void qc.invalidateQueries(); toast('The two records are one now'); onClose() } })
  const d = look.data
  const moves = d ? Object.entries(d.moves).filter(([, n]) => n > 0) : []
  return (
    <Modal title="Join a duplicate record" size="lg" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-muted">Everything on the other record moves here, and its number keeps finding this patient. This cannot be undone.</p>
        <Field label="The duplicate record"><PatientSearch value={other} onChange={setOther} exclude={[patient.id]} allowCreate={false} autoFocus={!initial} /></Field>
        {other && look.isLoading && <Loading>Comparing the two records…</Loading>}
        {look.error && <LoadError error={look.error} retry={() => void look.refetch()} what="The comparison" />}
        {d && (
          <>
            <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center"><Card title="This record will be closed" p={d.retired} /><ArrowRight className="hidden shrink-0 text-muted sm:block" size={18} /><Card title="This record stays" p={d.kept} /></div>
            {moves.length > 0 && <p>Moves {moves.map(([k, n]) => `${n} ${MOVES[k] ?? k}`).join(', ')}. Allergies and conditions from both are kept.</p>}
            {d.blockers.length > 0 ? (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-700"><p className="flex items-center gap-2 font-semibold"><AlertTriangle size={16} /> These cannot be joined yet</p><ul className="mt-1 list-disc space-y-1 pl-6">{d.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>
            ) : (
              <>
                {d.differences.length > 0 && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800"><p className="font-semibold">They differ in</p><ul className="mt-1 list-disc space-y-1 pl-6">{d.differences.map((x) => <li key={x}>{x}</li>)}</ul></div>}
                <Field label="How do you know this is the same person?"><input className={inputCls} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Same phone and date of birth, and the patient confirmed it" /></Field>
                <Problem error={join.error} />
                <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Go back</Button><Button variant="danger" disabled={reason.trim().length < 5 || join.isPending} onClick={() => join.mutate()}>{join.isPending ? 'Joining…' : `Join into ${d.kept.patientNo}`}</Button></div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/** Quietly points out another record that looks like the same person. */
export function DuplicateBanner({ patient }: { patient: PatientRow }) {
  const { can } = useAuth()
  const [joining, setJoining] = useState<PatientRow | null>(null)
  const { data } = useQuery({ queryKey: ['patient-duplicates', patient.id], queryFn: () => api<PatientRow[]>(`/patients/${patient.id}/duplicates`) })
  if (!data?.length) return null
  return (
    <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold"><Copy size={16} /> This may be a second record of the same person</p>
      {data.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-3"><Link to={`/patients/${d.id}`} className="rounded font-semibold underline outline-none focus-visible:ring-4 focus-visible:ring-amber-300">{d.fullName}</Link><span>{describe(d)}</span>
          {can('patients:merge') && <Button variant="ghost" size="sm" onClick={() => setJoining(d)}>Compare and join</Button>}</div>
      ))}
      {!can('patients:merge') && <p>Ask your administrator to join them.</p>}
      {joining && <MergeModal patient={patient} initial={joining} onClose={() => setJoining(null)} />}
    </div>
  )
}
