import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import type { PatientRow } from '../lib/types'
import PatientFields, { birthOf, emptyPatient, patientProblem, type PatientForm } from './PatientFields'
import { Problem } from './States'
import { Button, Modal } from './ui'

/** Corrects who the patient is. Only what was changed is sent, so a birthday that was an estimate stays one until someone gives the real date. */
export default function EditPatientModal({ patient: p, onClose }: { patient: PatientRow; onClose: () => void }) {
  const qc = useQueryClient()
  const start: PatientForm = { ...emptyPatient, fullName: p.fullName, phone: p.phone ?? '', gender: p.gender ?? '', dateOfBirth: p.dateOfBirth && !p.dobEstimated ? p.dateOfBirth.slice(0, 10) : '' }
  const [f, setF] = useState(start)
  const birth = JSON.stringify(birthOf(f)) === JSON.stringify(birthOf(start)) ? {} : birthOf(f)
  const change = { ...(f.fullName.trim() !== p.fullName ? { fullName: f.fullName } : {}), ...(f.phone !== (p.phone ?? '') ? { phone: f.phone || null } : {}), ...(f.gender !== (p.gender ?? '') ? { gender: f.gender || null } : {}), ...birth }
  const save = useMutation({
    mutationFn: () => api(`/patients/${p.id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    onSuccess: () => { for (const k of ['patient', 'patients', 'patient-duplicates']) qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  const problem = patientProblem(f)
  return (
    <Modal title="Edit patient details" onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!problem) save.mutate() }} className="space-y-4">
        <PatientFields f={f} set={setF} autoFocus />
        {p.dobEstimated && <p className="text-xs text-muted">The date of birth on record is an estimate. Enter the real one if you have it.</p>}
        {problem && <p className="text-sm text-red-600">{problem}</p>}
        <Problem error={save.error} />
        <Button type="submit" className="w-full" disabled={save.isPending || !!problem || Object.keys(change).length === 0}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>
      </form>
    </Modal>
  )
}
