import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, CloudOff, HeartPulse, ShieldAlert } from 'lucide-react'
import { useParams } from 'react-router-dom'
import { Button } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { fmtDate, fmtTime } from '../lib/format'

interface Result { valid: boolean; rxNo?: string; hospital?: string; doctor?: string | null; issuedAt?: string; version?: number; correctedAt?: string | null; patient?: string; items?: { name: string; dose: string | null; frequency: string | null; durationDays: number | null; quantity: number }[] }

/** Public page behind the QR code on every signed prescription: a pharmacist or insurer can confirm it is genuine without logging in. */
export default function VerifyRx() {
  const { tenantId, code } = useParams()
  const { data, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ['verify-rx', tenantId, code], queryFn: () => api<Result>(`/public/rx/${tenantId}/${code}`), retry: 1 })
  // Only the hospital's own answer can call a paper false. No connection, or a busy server, says nothing about it.
  const unsure = error && !(error instanceof ApiError && [400, 404].includes(error.status))
  return (
    <div className="grid min-h-screen place-items-center bg-gradient-to-br from-[#0b1a33] via-[#10294f] to-[#0d4a4b] p-4">
      <div className="w-full max-w-md rounded-card bg-white p-7 shadow-xl ring-1 ring-line">
        <p className="mb-5 flex items-center gap-2 text-lg font-semibold text-brand-900"><HeartPulse size={22} /> Swasthya</p>
        {isLoading ? <p role="status" className="text-sm text-muted">Checking…</p> : unsure ? (
          <div role="alert" className="space-y-3"><p className="flex items-center gap-2 text-lg font-semibold text-amber-800"><CloudOff size={24} /> Could not be checked</p><p className="text-sm">There was no answer from the hospital's system. This says nothing about the prescription. Try again in a moment.</p><Button type="button" disabled={isFetching} onClick={() => void refetch()}>{isFetching ? 'Checking…' : 'Try again'}</Button></div>
        ) : data?.valid ? (
          <div className="space-y-4">
            <p className="flex items-center gap-2 text-lg font-semibold text-brand-800"><BadgeCheck size={24} /> Genuine prescription</p>
            {!!data.version && data.version > 1 && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">The doctor corrected this prescription{data.correctedAt ? ` on ${fmtDate(data.correctedAt)} at ${fmtTime(data.correctedAt)}` : ''}. The list below is the corrected one, version {data.version}. An earlier print-out may differ.</p>}
            <dl className="space-y-1 text-sm"><div className="flex justify-between"><dt className="text-muted">Number</dt><dd className="font-semibold">{data.rxNo}</dd></div><div className="flex justify-between"><dt className="text-muted">Hospital</dt><dd className="font-semibold">{data.hospital}</dd></div><div className="flex justify-between"><dt className="text-muted">Doctor</dt><dd className="font-semibold">{data.doctor ? `Dr ${data.doctor.replace(/^Dr\.?\s+/i, '')}` : '-'}</dd></div><div className="flex justify-between"><dt className="text-muted">Issued</dt><dd className="font-semibold">{fmtDate(data.issuedAt)}</dd></div><div className="flex justify-between"><dt className="text-muted">Patient</dt><dd className="font-semibold">{data.patient}</dd></div></dl>
            <ul className="space-y-1.5 rounded-2xl bg-surface p-4 text-sm">{data.items?.map((i, k) => <li key={k}><b>{i.name}</b><span className="text-muted"> · {[i.dose, i.frequency, i.durationDays ? `${i.durationDays} days` : null, `qty ${i.quantity}`].filter(Boolean).join(' · ')}</span></li>)}</ul>
            <p className="text-xs text-muted">Compare these medicines with the paper. If they differ, do not dispense.</p>
          </div>
        ) : <p className="flex items-center gap-2 text-lg font-semibold text-red-700"><ShieldAlert size={24} /> Not a valid prescription</p>}
        {!isLoading && !unsure && !data?.valid && <p className="mt-2 text-sm">This hospital has no signed prescription with this code. Do not dispense from it. Ask the patient or the hospital.</p>}
      </div>
    </div>
  )
}
