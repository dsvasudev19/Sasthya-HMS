import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { alertsIn, toAcknowledgements, unanswered, type Answers, type SafetyResult } from '../lib/safety'
import { AlertAnswers, AllergyLine, SafetyScope } from './Safety'

/**
 * The counter's safety check: compares what is in the cart with the linked patient's allergies, shows what the doctor wrote, and collects
 * the pharmacist's answers. `ready` is false while something still needs one. The server checks again when the sale is made.
 */
export function useSaleSafety({ patientId, consultationId, medicineIds, sale }: { patientId?: string; consultationId?: string; medicineIds: string[]; sale: { error: unknown; reset: () => void } }) {
  const [answers, setAnswers] = useState<Answers>({})
  const ids = [...medicineIds].sort().join(',')
  const check = useQuery({
    queryKey: ['pos-safety', patientId ?? null, consultationId ?? null, ids],
    queryFn: () => api<SafetyResult>('/pos/safety-check', { method: 'POST', body: JSON.stringify({ patientId, consultationId, items: ids.split(',').map((medicineId) => ({ medicineId })) }) }),
    enabled: ids !== '', staleTime: 0,
  })
  // Something recorded in the last few seconds: the refusal knows more than the panel did, until the cart or the patient changes.
  const refused = alertsIn(sale.error)
  const drop = useRef(sale.reset)
  drop.current = sale.reset
  useEffect(() => { drop.current() }, [patientId, consultationId, ids])
  const result: SafetyResult | undefined = refused ? { ...refused, prescriber: check.data?.prescriber } : check.data
  const alerts = result?.alerts ?? []
  return {
    result, loading: check.isLoading, failed: !!check.error && !refused, answers,
    answer: (key: string, value: string | undefined) => setAnswers((x) => { const next = { ...x }; if (value === undefined) delete next[key]; else next[key] = value; return next }),
    clear: () => setAnswers({}),
    // A check that did not answer leaves the decision to the server, which refuses the sale if it cannot check either.
    ready: ids === '' || (!check.isLoading && unanswered(alerts, answers).length === 0),
    acknowledgements: toAcknowledgements(alerts, answers),
  }
}

export function SaleSafetyPanel({ safety }: { safety: ReturnType<typeof useSaleSafety> }) {
  const r = safety.result
  if (safety.loading) return <p className="rounded-xl bg-white px-4 py-3 text-xs text-muted ring-1 ring-line">Checking allergies…</p>
  if (safety.failed) return <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800 ring-1 ring-amber-200">The safety check is not answering. Do not take this as “no allergies”. It runs again when you charge.</p>
  if (!r) return null
  return (
    <section aria-label="Safety check" className="space-y-3 rounded-xl bg-white p-3 text-sm ring-1 ring-line">
      {r.allergy && <AllergyLine className="text-xs" status={r.allergy.status} allergies={r.allergy.allergies.map((a) => { const said = [a.reaction, a.severity?.toLowerCase()].filter(Boolean).join(', '); return said ? `${a.text} (${said})` : a.text })} />}
      {r.alerts.length > 0 && <AlertAnswers alerts={r.alerts} answers={safety.answers} onAnswer={safety.answer} prescriber={r.prescriber} checkLabel="I have checked this with the patient or the doctor" />}
      <SafetyScope rules={r.rules} />
    </section>
  )
}
