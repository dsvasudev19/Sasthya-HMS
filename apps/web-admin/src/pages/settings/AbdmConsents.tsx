import { useInfiniteQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Empty, LoadError, Loading } from '../../components/States'
import { Button } from '../../components/ui'
import { HI } from '../../lib/abdm'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'

interface Consent {
  id: string; role: 'HIP' | 'HIU'; consentId: string; status: string; purpose: string; hiTypes: string[]; from: string; to: string; until: string; endedAt: string | null; createdAt: string; patient: { id: string; fullName: string; patientNo: string } | null; other: string | null; requester: string | null; signature: string; held: number
  transfers: { id: string; at: string; status: string; error: string | null; done: number; total: number }[]
}
const SAYS: Record<string, string> = { GRANTED: 'In force', REVOKED: 'Withdrawn by the patient', EXPIRED: 'Ended', DENIED: 'Refused', REQUESTED: 'Asked' }

/** Who was allowed to see what, and what moved because of it. */
export default function AbdmConsents() {
  const [role, setRole] = useState<'HIP' | 'HIU'>('HIP')
  const q = useInfiniteQuery({ queryKey: ['abdm-consents', role], initialPageParam: '', queryFn: ({ pageParam }) => api<{ more: boolean; items: Consent[] }>(`/abdm/consents?role=${role}${pageParam ? `&cursor=${pageParam}` : ''}`), getNextPageParam: (p) => (p.more ? p.items.at(-1)?.id : undefined) })
  const rows = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-3"><h3 className="text-base font-semibold">Consents</h3>
        <div className="flex rounded-full bg-surface p-1 ring-1 ring-inset ring-line">{([['HIP', 'Our records going out'], ['HIU', 'Records coming in']] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={role === k} onClick={() => setRole(k)} className={clsx('rounded-full px-4 py-1.5 text-sm font-medium', role === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}>{label}</button>)}</div></div>
      {q.error ? <LoadError error={q.error} retry={() => void q.refetch()} what="The consents" /> : q.isLoading ? <Loading /> : rows.length === 0 ? <Empty>{role === 'HIP' ? 'No patient has agreed to share records from here yet.' : 'No records have been received from other hospitals yet.'}</Empty> : (
        <ul className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">
          {rows.map((c) => (
            <li key={c.id} className="space-y-1 px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="min-w-0 flex-1">{c.patient ? <Link to={`/patients/${c.patient.id}`} className="font-semibold hover:underline">{c.patient.fullName}</Link> : <b>Unknown patient</b>} <span className="text-muted">{role === 'HIP' ? 'to' : 'from'} {c.other ?? 'not named'}{c.requester ? `, asked by ${c.requester}` : ''}</span></span>
                <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-semibold', c.status === 'GRANTED' ? 'bg-brand-100 text-brand-700' : 'bg-surface text-muted ring-1 ring-line')}>{SAYS[c.status] ?? c.status}</span></div>
              <p className="text-xs text-muted">{c.hiTypes.map((t) => HI[t] ?? t).join(', ') || 'No kinds named'} · {c.purpose} · until {fmtDate(c.until)}{c.signature === 'VALID' ? ' · signature confirmed' : ' · signature not checked'}{c.held ? ` · ${c.held} held here` : ''}</p>
              {c.transfers.map((t) => <p key={t.id} className="text-xs text-muted">{fmtDate(t.at)}: {t.status === 'WAITING' || t.status === 'RUNNING' ? 'on the way' : `${t.done} of ${t.total} ${role === 'HIP' ? 'sent' : 'received'}`}{t.error ? `. ${t.error}` : ''}</p>)}
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && <Button variant="ghost" className="mt-3" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show earlier ones'}</Button>}
    </section>
  )
}
