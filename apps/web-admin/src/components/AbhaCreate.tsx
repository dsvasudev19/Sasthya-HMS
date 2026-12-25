import { useMutation, useQuery } from '@tanstack/react-query'
import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api'
import type { PatientRow } from '../lib/types'
import { Steps, useSession, type Session } from './AbhaSteps'
import { LoadError, Loading, Problem } from './States'
import { Button, Field, inputCls } from './ui'

/** Creates an ABHA from Aadhaar. The consent text is the National Health Authority's own and is shown as it is. The number is hidden while it is typed and forgotten once it is sent. */
export default function AbhaCreate({ patient, live, onDone }: { patient: PatientRow; live: boolean; onDone: () => void }) {
  const { session, setSession, restart } = useSession()
  const consent = useQuery({ queryKey: ['abha-consent'], staleTime: 3_600_000, queryFn: () => api<{ version: string; title: string; text: string }>('/abdm/abha/consent') })
  const [aadhaar, setAadhaar] = useState('')
  const [show, setShow] = useState(false)
  const [mobile, setMobile] = useState(patient.phone ?? '')
  const [agreed, setAgreed] = useState(false)
  const send = useMutation({
    mutationFn: () => api<Session>('/abdm/abha/sessions', { method: 'POST', body: JSON.stringify({ method: 'AADHAAR', value: aadhaar, mobile, agreed, consentVersion: consent.data!.version, patientId: patient.id }) }),
    onSuccess: setSession, onSettled: () => { setAadhaar(''); setShow(false) },
  })
  if (session) return <Steps session={session} setSession={setSession} restart={() => { restart(); send.reset(); setAgreed(false) }} patient={patient} live={live} onDone={onDone} />
  if (consent.isLoading) return <Loading />
  if (consent.error || !consent.data) return <LoadError error={consent.error} retry={() => void consent.refetch()} what="The consent text" />
  return (
    <form className="space-y-4" autoComplete="off" onSubmit={(e) => { e.preventDefault(); send.mutate() }}>
      <section aria-label="Consent">
        <h3 className="mb-1.5 text-sm font-medium">{consent.data.title} <span className="font-normal text-muted">(National Health Authority, version {consent.data.version})</span></h3>
        <div tabIndex={0} className="max-h-44 overflow-y-auto rounded-xl bg-surface p-3 text-sm leading-relaxed ring-1 ring-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{consent.data.text}</div>
        <label className="mt-3 flex items-start gap-3 text-sm"><input type="checkbox" className="mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> <span>I have read this to the patient, or they have read it themselves, and they agree.</span></label>
      </section>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Aadhaar number">
          <span className="relative block">
            <input className={`${inputCls} pr-11 tracking-widest`} type={show ? 'text' : 'password'} inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={14} disabled={!agreed} value={aadhaar} placeholder={agreed ? '12 digits' : 'After the patient agrees'} onChange={(e) => setAadhaar(e.target.value.replace(/\D/g, '').slice(0, 12))} />
            <button type="button" disabled={!agreed} onClick={() => setShow(!show)} aria-label={show ? 'Hide the number' : 'Show the number'} className="absolute inset-y-0 right-0 grid w-11 place-items-center text-muted hover:text-ink disabled:opacity-40">{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
          </span>
        </Field>
        <Field label="Mobile number for the ABHA"><input className={inputCls} inputMode="numeric" value={mobile} placeholder="10 digits" onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 10))} /></Field>
      </div>
      <p className="text-xs text-muted">The Aadhaar number goes to ABDM encrypted. It is not saved here, and nobody can look it up later.</p>
      <Problem error={send.error} />
      <Button type="submit" disabled={!agreed || aadhaar.length !== 12 || mobile.length !== 10 || send.isPending}>{send.isPending ? 'Sending…' : 'Send a code to the Aadhaar mobile'}</Button>
    </form>
  )
}
