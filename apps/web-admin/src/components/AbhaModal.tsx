import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth'
import type { LinkState } from '../lib/abdm'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import type { PatientRow } from '../lib/types'
import AbhaCheck from './AbhaCheck'
import AbhaCreate from './AbhaCreate'
import AbhaStatus, { formatAbha } from './AbhaStatus'
import { useAsk } from './Ask'
import { LoadError, Loading } from './States'
import { Button, Field, inputCls, Modal } from './ui'

type Way = 'check' | 'create' | 'type'
/**
 * The patient's ABHA. With ABDM set up it can be checked or created with a one-time code; without it the desk can only write down what the patient says, and the screen
 * says that this is all it is.
 */
export default function AbhaModal({ patient, onClose }: { patient: PatientRow; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const state = useQuery({ queryKey: ['patient-abdm', patient.id], queryFn: () => api<LinkState>(`/patients/${patient.id}/abdm`) })
  const [chosen, setWay] = useState<Way | null>(null)
  const done = () => {
    for (const queryKey of [['patient', patient.id], ['patient-history'], ['patient-abdm', patient.id], ['patients']]) void qc.invalidateQueries({ queryKey })
    onClose()
  }
  const connected = !!state.data?.connected && can('abdm:abha')
  const way = connected ? (chosen ?? 'check') : 'type'
  return (
    <Modal title="ABHA (health ID)" onClose={onClose} size={connected ? 'lg' : 'md'}>
      {state.isLoading ? <Loading /> : state.error || !state.data ? <LoadError error={state.error} retry={() => void state.refetch()} what="The ABHA details" /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">{patient.fullName} · {patient.patientNo}{(patient.abhaNumber || patient.abhaAddress) && <AbhaStatus status={patient.abhaStatus} />}</div>
          {connected && (state.data.confirms === 'TEST' || state.data.confirms === 'SANDBOX') && (
            <p className="flex flex-wrap items-center gap-2 text-sm"><AbhaStatus status={state.data.confirms} /> {state.data.confirms === 'TEST' ? 'A stand-in on this computer answers, not ABDM. Use made-up people only.' : 'Only ABDM test accounts work here. Do not use it for real patients.'}</p>
          )}
          {connected && (
            <div role="tablist" aria-label="How" className="flex flex-wrap gap-1 rounded-full bg-surface p-1 ring-1 ring-line sm:w-fit">
              {([['check', 'Check an ABHA'], ['create', 'Create with Aadhaar'], ['type', 'Just write it down']] as const).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={way === k} onClick={() => setWay(k)} className={clsx('rounded-full px-4 py-2 text-sm font-medium', way === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}>{label}</button>
              ))}
            </div>
          )}
          {way === 'check' ? <AbhaCheck patient={patient} live={state.data.live} onDone={done} /> : way === 'create' ? <AbhaCreate patient={patient} live={state.data.live} onDone={done} /> : <WriteDown patient={patient} connected={connected} onDone={done} />}
        </div>
      )}
    </Modal>
  )
}

/** Records the ABHA a patient shows or tells the desk. Nothing is checked. */
function WriteDown({ patient, connected, onDone }: { patient: PatientRow; connected: boolean; onDone: () => void }) {
  const ask = useAsk()
  const has = !!(patient.abhaNumber || patient.abhaAddress)
  const confirmed = has && patient.abhaStatus !== 'UNVERIFIED'
  const [number, setNumber] = useState(patient.abhaNumber ? formatAbha(patient.abhaNumber) : '')
  const [address, setAddress] = useState(patient.abhaAddress ?? '')
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  const save = useMutation({ mutationFn: () => api(`/patients/${patient.id}/abha`, { method: 'PUT', body: JSON.stringify({ abhaNumber: number, abhaAddress: address.trim() || null }) }), onSuccess: onDone })
  const remove = useMutation({ mutationFn: () => api(`/patients/${patient.id}/abha`, { method: 'DELETE' }), onSuccess: onDone })
  const error = (save.error ?? remove.error) as Error | null
  const busy = save.isPending || remove.isPending
  const submit = async () => {
    if (confirmed && (await ask({ title: 'Replace the checked ABHA?', body: 'What you type is saved as not verified, and linking of this patient’s visits stops until the new one is checked.', yes: 'Replace it' })) === null) return
    save.mutate()
  }
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <div className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
        <p>Copy the number from the patient&apos;s ABHA card or app. It is saved as given and marked not verified, so confirm the name and date of birth before relying on it.</p>
        {has && patient.abhaCapturedAt && <p className="mt-1 text-xs">Recorded on {fmtDate(patient.abhaCapturedAt)}</p>}
      </div>
      <Field label="ABHA number (14 digits)"><input ref={first} className={inputCls} inputMode="numeric" placeholder="12-3456-7890-1234" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
      <Field label="ABHA address (optional)"><input className={inputCls} placeholder="name@abdm" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      {error && <p role="alert" className="text-sm text-red-600">{error.message}</p>}
      <div className="flex gap-2">
        {has && <Button type="button" variant="ghost" disabled={busy} onClick={() => { void ask({ title: 'Remove the ABHA from this patient?', yes: 'Remove', danger: true }).then((v) => v !== null && remove.mutate()) }}>{remove.isPending ? 'Removing…' : 'Remove'}</Button>}
        <Button type="submit" className="flex-1" disabled={!/^\d{14}$/.test(number.replace(/[\s-]/g, '')) || busy}>{save.isPending ? 'Saving…' : 'Save as not verified'}</Button>
      </div>
      {!connected && <p className="text-xs text-muted">Your hospital is not connected to ABDM, so an ABHA cannot be checked or created here. An administrator can see what is needed under Settings, ABDM. Until then a patient can create one with the Government&apos;s ABHA app or website.</p>}
    </form>
  )
}
