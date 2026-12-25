import { useMutation, useQueryClient } from '@tanstack/react-query'
import { UserCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '../lib/api'
import { ageText } from '../lib/format'
import type { PatientRow } from '../lib/types'
import PatientFields, { birthOf, emptyPatient, patientProblems, type PatientForm } from './PatientFields'
import { Problem } from './States'
import { Avatar, Button, Modal, toast } from './ui'

export const describe = (p: PatientRow) => [p.patientNo, p.phone, ageText(p), p.gender ? p.gender[0] + p.gender.slice(1).toLowerCase() : null].filter(Boolean).join(' · ')

export default function NewPatientModal({ initialName = '', initial, erVisitId, onClose, onCreated }: { initialName?: string; /** Filled in from somewhere else, for the desk to check. */ initial?: PatientForm; /** Gives an unidentified emergency arrival a record and links it to that visit. */ erVisitId?: string; onClose: () => void; onCreated?: (p: PatientRow) => void }) {
  const qc = useQueryClient(), nav = useNavigate()
  const digits = /^\d+$/.test(initialName)
  const [f, setF] = useState<PatientForm>(initial ?? { ...emptyPatient, fullName: digits ? '' : initialName, phone: digits ? initialName.slice(0, 10) : '' })
  const create = useMutation({
    mutationFn: (notDuplicate: boolean) => api<PatientRow>('/patients', { method: 'POST', body: JSON.stringify({ fullName: f.fullName, phone: f.phone || undefined, gender: f.gender || undefined, ...birthOf(f), erVisitId, notDuplicate }) }),
    // On its own, registering leads to the record that was made.
    onSuccess: (p) => { for (const k of ['patients', 'setup', 'overview']) void qc.invalidateQueries({ queryKey: [k] }); toast(`${p.fullName} registered as ${p.patientNo}`); onClose(); if (onCreated) onCreated(p); else if (!erVisitId) nav(`/patients/${p.id}`) },
  })
  // The person at the desk already found this patient: use the record that is there.
  const link = useMutation({
    mutationFn: async (p: PatientRow) => { if (erVisitId) await api(`/er/visits/${erVisitId}`, { method: 'PATCH', body: JSON.stringify({ patientId: p.id }) }); return p },
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['patients'] }); onCreated?.(p); onClose() },
  })
  const [tried, setTried] = useState(false)
  const problem = Object.keys(patientProblems(f)).length > 0
  const similar = create.error instanceof ApiError && create.error.code === 'POSSIBLE_DUPLICATE' ? (create.error.body!.patients as PatientRow[]) : null
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); setTried(true); if (!problem) create.mutate(false) }

  if (similar) {
    return (
      <Modal title="Already registered?" onClose={onClose} size="lg">
        <div className="space-y-4">
          <p className="text-sm text-muted">{(create.error as Error).message}</p>
          <ul className="space-y-2">
            {similar.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-xl p-3 ring-1 ring-line">
                <Avatar name={p.fullName} className="size-9 text-xs" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{p.fullName}</span><span className="block text-xs text-muted">{describe(p)}</span></span>
                <Button type="button" className="!px-3 !py-2 text-xs" disabled={link.isPending} onClick={() => (onCreated || erVisitId ? link.mutate(p) : (onClose(), nav(`/patients/${p.id}`)))}><UserCheck size={14} /> {onCreated || erVisitId ? 'Use this record' : 'Open this record'}</Button>
              </li>
            ))}
          </ul>
          <Problem error={link.error} />
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="ghost" onClick={() => create.reset()}>Go back</Button>
            <Button type="button" variant="ghost" disabled={create.isPending} onClick={() => create.mutate(true)}>Someone else: register {f.fullName}</Button>
          </div>
        </div>
      </Modal>
    )
  }
  return (
    <Modal title="Register a patient" onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-4">
        <PatientFields f={f} set={setF} autoFocus show={tried} />
        <Problem error={create.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Register patient'}</Button></div>
      </form>
    </Modal>
  )
}
