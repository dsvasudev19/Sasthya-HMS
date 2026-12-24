import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import type { PatientRow } from '../lib/types'
import PatientFields, { birthOf, emptyPatient, patientProblems, type PatientForm } from './PatientFields'
import { Problem } from './States'
import { Button, Modal, toast } from './ui'

/** Corrects who the patient is. Only what was changed is sent, so a birthday that was an estimate stays one until someone gives the real date. */
export default function EditPatientModal({ patient: p, onClose }: { patient: PatientRow; onClose: () => void }) {
  const qc = useQueryClient()
  const start: PatientForm = { ...emptyPatient, know: 'date', fullName: p.fullName, phone: p.phone ?? '', gender: p.gender ?? '', dateOfBirth: p.dateOfBirth && !p.dobEstimated ? p.dateOfBirth.slice(0, 10) : '' }
  const [f, setF] = useState(start)
  const birth = JSON.stringify(birthOf(f)) === JSON.stringify(birthOf(start)) ? {} : birthOf(f)
  const change = { ...(f.fullName.trim() !== p.fullName ? { fullName: f.fullName } : {}), ...(f.phone !== (p.phone ?? '') ? { phone: f.phone || null } : {}), ...(f.gender !== (p.gender ?? '') ? { gender: f.gender || null } : {}), ...birth }
  const save = useMutation({
    mutationFn: () => api(`/patients/${p.id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    onSuccess: () => { for (const k of ['patient', 'patients', 'patient-duplicates']) void qc.invalidateQueries({ queryKey: [k] }); toast('Patient details saved'); onClose() },
  })
  const problem = Object.keys(patientProblems(f)).length > 0
  return (
    <Modal title="Edit patient details" onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!problem) save.mutate() }} className="space-y-4">
        <PatientFields f={f} set={setF} autoFocus show />
        {p.dobEstimated && <p className="text-xs text-muted">The date of birth on record is an estimate. Enter the real one if you have it.</p>}
        <Problem error={save.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending || problem || Object.keys(change).length === 0}>{save.isPending ? 'Saving…' : 'Save changes'}</Button></div>
      </form>
    </Modal>
  )
}
