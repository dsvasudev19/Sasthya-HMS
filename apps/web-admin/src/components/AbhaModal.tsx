import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import type { PatientRow } from '../lib/types'
import { useAsk } from './Ask'
import AbhaStatus, { formatAbha } from './AbhaStatus'
import { Problem } from './States'
import { Button, Field, inputCls, Modal, toast } from './ui'

/** Records the ABHA a patient shows or tells the desk. It cannot create or check one: that needs the national gateway. */
export default function AbhaModal({ patient, onClose }: { patient: PatientRow; onClose: () => void }) {
  const qc = useQueryClient()
  const ask = useAsk()
  const has = !!(patient.abhaNumber || patient.abhaAddress)
  const [number, setNumber] = useState(patient.abhaNumber ? formatAbha(patient.abhaNumber) : '')
  const [address, setAddress] = useState(patient.abhaAddress ?? '')
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['patient', patient.id] })
    void qc.invalidateQueries({ queryKey: ['patient-history'] })
    toast(remove.isPending ? 'ABHA removed' : 'ABHA saved')
    onClose()
  }
  const save = useMutation({ mutationFn: () => api(`/patients/${patient.id}/abha`, { method: 'PUT', body: JSON.stringify({ abhaNumber: number, abhaAddress: address.trim() || null }) }), onSuccess: done })
  const remove = useMutation({ mutationFn: () => api(`/patients/${patient.id}/abha`, { method: 'DELETE' }), onSuccess: done })
  const error = (save.error ?? remove.error) as Error | null
  const busy = save.isPending || remove.isPending
  const digits = number.replace(/[\s-]/g, '')

  return (
    <Modal title="ABHA (health ID)" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
          <div className="flex flex-wrap items-center gap-2 font-semibold">{patient.fullName} · {patient.patientNo}{has && <AbhaStatus status={patient.abhaStatus} />}</div>
          <p className="mt-1">Copy the number from the patient's ABHA card or app. It is saved as given: this system does not check it with the national registry, so confirm the name and date of birth before relying on it.</p>
          {has && patient.abhaCapturedAt && <p className="mt-1 text-xs">Recorded on {fmtDate(patient.abhaCapturedAt)}</p>}
        </div>
        <Field label="ABHA number (14 digits)"><input className={inputCls} inputMode="numeric" placeholder="12-3456-7890-1234" value={number} onChange={(e) => setNumber(e.target.value)} autoFocus /></Field>
        <Field label="ABHA address (optional)"><input className={inputCls} placeholder="name@abdm" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        <Problem error={error} />
        <div className="flex gap-2">
          {has && <Button type="button" variant="ghost" disabled={busy} onClick={() => { void ask({ title: 'Remove the ABHA from this patient?', body: 'The number is taken off the record. It can be entered again later.', yes: 'Remove', danger: true }).then((v) => v !== null && remove.mutate()) }}>{remove.isPending ? 'Removing…' : 'Remove'}</Button>}
          <Button type="submit" className="flex-1" disabled={!/^\d{14}$/.test(digits) || busy}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </div>
        <p className="text-xs text-muted">A patient without an ABHA can create one with the Government's ABHA app or website. It cannot be created here.</p>
      </form>
    </Modal>
  )
}
