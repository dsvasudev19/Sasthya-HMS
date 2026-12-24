import { AuthCard } from '@hms/ui-web'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, ShieldAlert } from 'lucide-react'
import { useParams } from 'react-router-dom'
import { Loading, LoadError } from '../components/States'
import { Fact } from '../components/ui'
import { api, ApiError } from '../lib/api'
import { drName } from '../lib/doctors'
import { fmtDate } from '../lib/format'

interface Result { valid: boolean; rxNo?: string; hospital?: string; doctor?: string | null; issuedAt?: string; patient?: string; items?: { name: string; dose: string | null; frequency: string | null; durationDays: number | null; quantity: number }[] }

/** The page behind the QR code on every signed prescription: a pharmacist or an insurer can check it without signing in. "Could not check" is never shown as "not genuine". */
export default function VerifyRx() {
  const { tenantId, code } = useParams()
  const q = useQuery({ queryKey: ['verify-rx', tenantId, code], queryFn: () => api<Result>(`/public/rx/${tenantId}/${code}`) })
  const d = q.data, unknown = d?.valid === false || (q.error instanceof ApiError && q.error.status === 400) // an address that no prescription could have
  if (unknown) return (
    <AuthCard title="No such prescription" sub="This code does not belong to any prescription signed here.">
      <p className="flex gap-3 rounded-xl bg-red-50 p-4 text-sm text-red-800 ring-1 ring-red-200"><ShieldAlert size={20} className="shrink-0" />Do not give medicines on this paper alone. Scan the code again, and if it still does not match, call the hospital or doctor named on it.</p>
    </AuthCard>
  )
  if (!d) return <AuthCard title="Checking a prescription">{q.error ? <LoadError error={q.error} what="The prescription" retry={() => void q.refetch()} /> : <Loading>Checking…</Loading>}</AuthCard>
  return (
    <AuthCard wide title="Genuine prescription" sub={<span className="flex items-center gap-1.5 font-medium text-brand-800"><BadgeCheck size={18} /> Signed at {d.hospital}</span>}>
      <dl className="grid grid-cols-2 gap-4"><Fact label="Number">{d.rxNo}</Fact><Fact label="Signed on">{fmtDate(d.issuedAt)}</Fact><Fact label="Doctor">{d.doctor ? drName(d.doctor) : '-'}</Fact><Fact label="Patient (first letters)">{d.patient}</Fact></dl>
      <div><h2 className="mb-2 text-sm font-semibold">Medicines</h2>
        <ul className="divide-y divide-line rounded-xl bg-surface px-4 text-sm ring-1 ring-line">{d.items?.map((i, k) => <li key={k} className="py-2.5"><b>{i.name}</b><span className="block text-muted">{[i.dose, i.frequency, i.durationDays ? `${i.durationDays} day${i.durationDays === 1 ? '' : 's'}` : null, i.quantity ? `quantity ${i.quantity}` : null].filter(Boolean).join(', ')}</span></li>)}{!d.items?.length && <li className="py-2.5 text-muted">No medicines were prescribed.</li>}</ul></div>
      <p className="text-sm text-muted">Compare this list with the paper. If they differ, do not give the medicines.</p>
    </AuthCard>
  )
}
