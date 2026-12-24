import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { useAuth } from '../auth'
import type { LinkState } from '../lib/abdm'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import { useAsk } from './Ask'
import { LoadError, Loading, Problem } from './States'
import { Button, Modal } from './ui'

const STATE: Record<string, [string, string]> = { LINKED: ['Linked', 'bg-brand-100 text-brand-700'], SENT: ['Sent, waiting', 'bg-sky-100 text-sky-800'], WAITING: ['Not linked yet', 'bg-surface text-muted ring-1 ring-line'], FAILED: ['Not linked', 'bg-amber-100 text-amber-800'] }

/** Whether this patient's visits are linked to their ABHA. Nothing is shown while the hospital is not live, because nothing can be linked. */
export default function AbdmLinks({ patientId }: { patientId: string }) {
  const { can } = useAuth()
  const ask = useAsk()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const { data: s, error, isLoading, refetch } = useQuery({ queryKey: ['patient-abdm', patientId], queryFn: () => api<LinkState>(`/patients/${patientId}/abdm`), refetchInterval: (q) => (q.state.data?.ready && q.state.data.counts.waiting ? 5000 : false) })
  const put = (r: LinkState) => qc.setQueryData(['patient-abdm', patientId], r)
  const link = useMutation({ mutationFn: (agreed: boolean) => api<LinkState>(`/patients/${patientId}/abdm/link`, { method: 'POST', body: JSON.stringify(agreed ? { agreed } : {}) }), onSuccess: put })
  const stop = useMutation({ mutationFn: () => api<LinkState>(`/patients/${patientId}/abdm/stop`, { method: 'POST' }), onSuccess: put })
  if (isLoading) return <Loading />
  if (error) return <LoadError error={error} retry={() => void refetch()} what="The link with ABDM" />
  if (!s?.ready) return null
  const act = can('abdm:abha'), { linked, waiting, failed } = s.counts
  const agree = () => void ask({ title: 'Has the patient agreed?', body: 'They will see in their health app that they came here and when. Nobody can open a record without their consent.', yes: 'Yes, they agreed' }).then((v) => { if (v !== null) link.mutate(true) })
  return (
    <div className="mt-3 border-t border-line pt-3 text-sm">
      {!s.agreedAt ? (
        <div className="flex flex-wrap items-center gap-3"><span className="flex-1 text-muted">Visits are not linked to this ABHA. The patient has not been asked.</span>{act && <Button variant="ghost" className="!px-3 !py-2 text-xs" disabled={link.isPending} onClick={agree}>{link.isPending ? 'Linking…' : 'Ask and link'}</Button>}</div>
      ) : (
        <div className="space-y-2">
          <p>{linked + waiting + failed === 0 ? 'Agreed. There is no signed record to link yet.' : <><b>{linked}</b> of {linked + waiting + failed} records linked{waiting ? `, ${waiting} on the way` : ''}{failed ? `, ${failed} not linked` : ''}.</>}</p>
          {s.problem && <p className="text-amber-800">ABDM did not allow linking: {s.problem}.{s.retryAfter ? ` It is tried again after ${fmtDate(s.retryAfter)}.` : ''}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold">
            {s.records.length > 0 && <button type="button" className="text-brand-700 hover:underline" onClick={() => setOpen(true)}>Show the list</button>}
            {act && (failed > 0 || waiting > 0) && !s.retryAfter && <button type="button" className="text-brand-700 hover:underline" disabled={link.isPending} onClick={() => link.mutate(false)}>{link.isPending ? 'Trying…' : 'Try again now'}</button>}
            {act && <button type="button" className="text-red-600 hover:underline" disabled={stop.isPending} onClick={() => void ask({ title: 'Stop linking this patient’s visits?', body: 'New visits will not be linked. Those already linked stay in the patient’s health app until they remove them there.', yes: 'Stop linking', danger: true }).then((v) => { if (v !== null) stop.mutate() })}>Stop linking</button>}
          </div>
        </div>
      )}
      <Problem error={link.error ?? stop.error} />
      {open && (
        <Modal title="Records and the patient’s ABHA" onClose={() => setOpen(false)} size="lg">
          <p className="mb-3 text-sm text-muted">This is all that ABDM is told: the kind of record and the day.</p>
          <ul className="divide-y divide-line rounded-xl text-sm ring-1 ring-line">
            {s.records.map((r) => { const [label, tone] = STATE[r.status] ?? STATE.WAITING!; return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"><span className="min-w-0 flex-1"><b className="block font-medium">{r.display}</b><span className="text-xs text-muted">{r.linkedAt ? `Linked ${fmtDate(r.linkedAt)}${r.linkedVia === 'PATIENT' ? ' by the patient' : ''}` : ''}{r.error ? `${r.linkedAt ? ' · ' : ''}${r.error}` : ''}</span></span><span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-semibold', tone)}>{label}</span></li>
            ) })}
          </ul>
        </Modal>
      )}
    </div>
  )
}
