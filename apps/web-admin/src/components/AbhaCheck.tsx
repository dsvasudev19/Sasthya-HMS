import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../lib/api'
import type { PatientRow } from '../lib/types'
import { formatAbha } from './AbhaStatus'
import { Steps, useSession, type Session } from './AbhaSteps'
import Select from './Select'
import { Problem } from './States'
import { Button, Field, inputCls } from './ui'

const BY = [{ value: 'MOBILE', label: 'Mobile number' }, { value: 'ABHA_NUMBER', label: 'ABHA number' }, { value: 'ABHA_ADDRESS', label: 'ABHA address' }] as const
type By = (typeof BY)[number]['value']
/** Checks an ABHA the patient already has: ABDM sends them a code, and its answer goes on the record. */
export default function AbhaCheck({ patient, live, onDone }: { patient: PatientRow; live: boolean; onDone: () => void }) {
  const { session, setSession, restart } = useSession()
  const start: Record<By, string> = { MOBILE: patient.phone ?? '', ABHA_NUMBER: patient.abhaNumber ? formatAbha(patient.abhaNumber) : '', ABHA_ADDRESS: patient.abhaAddress ?? '' }
  const [by, setBy] = useState<By>(patient.abhaNumber ? 'ABHA_NUMBER' : patient.abhaAddress ? 'ABHA_ADDRESS' : 'MOBILE')
  const [value, setValue] = useState(start[by])
  const [to, setTo] = useState<'MOBILE' | 'AADHAAR'>('MOBILE')
  const send = useMutation({ mutationFn: () => api<Session>('/abdm/abha/sessions', { method: 'POST', body: JSON.stringify({ method: by === 'MOBILE' ? 'MOBILE' : `${by}_${to}`, value, patientId: patient.id }) }), onSuccess: setSession })
  if (session) return <Steps session={session} setSession={setSession} restart={() => { restart(); send.reset() }} patient={patient} live={live} onDone={onDone} />
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate() }}>
      <p className="text-sm text-muted">ABDM sends the patient a one-time code. With it you see the name and date of birth ABDM has for them.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Find it by"><Select value={by} onChange={(v) => { setBy(v); setValue(start[v]) }} options={[...BY]} ariaLabel="Find it by" /></Field>
        <Field label={BY.find((b) => b.value === by)!.label}><input className={inputCls} inputMode={by === 'ABHA_ADDRESS' ? 'email' : 'numeric'} autoComplete="off" value={value} placeholder={by === 'MOBILE' ? '10 digits' : by === 'ABHA_NUMBER' ? '12-3456-7890-1234' : 'name@abdm'} onChange={(e) => setValue(e.target.value)} /></Field>
      </div>
      {by !== 'MOBILE' && (
        <fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-sm"><legend className="mb-1.5 text-sm font-medium">Send the code to</legend>
          <label className="flex items-center gap-2"><input type="radio" name="to" checked={to === 'MOBILE'} onChange={() => setTo('MOBILE')} /> The mobile number on the ABHA</label>
          <label className="flex items-center gap-2"><input type="radio" name="to" checked={to === 'AADHAAR'} onChange={() => setTo('AADHAAR')} /> The mobile number on their Aadhaar</label>
        </fieldset>
      )}
      <Problem error={send.error} />
      <Button type="submit" disabled={value.trim().length < 6 || send.isPending}>{send.isPending ? 'Sending…' : 'Send the code'}</Button>
    </form>
  )
}
