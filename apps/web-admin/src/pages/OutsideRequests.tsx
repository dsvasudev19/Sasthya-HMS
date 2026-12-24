import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'
import { RequestRow, type RecordRequest } from '../components/OutsideRecords'
import { Empty, LoadError, Loading } from '../components/States'
import { api, ApiError } from '../lib/api'

/** Every request for records from other hospitals: the doctor's own, or all of them. */
export default function OutsideRequests() {
  const [mine, setMine] = useState(true)
  const { data = [], isLoading, error, refetch } = useQuery({ queryKey: ['record-requests', 'list', mine], queryFn: () => api<RecordRequest[]>(`/abdm/consent-requests?mine=${mine}`), refetchInterval: 15_000, retry: false })
  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Records asked for</h1>
        <div className="ml-auto flex rounded-full bg-surface p-1 ring-1 ring-inset ring-line">{([[true, 'My requests'], [false, 'Everyone’s']] as const).map(([v, label]) => <button key={label} type="button" aria-pressed={mine === v} onClick={() => setMine(v)} className={clsx('rounded-full px-4 py-1.5 text-sm font-medium', mine === v ? 'bg-white text-brand-700 shadow-sm' : 'text-muted hover:text-ink')}>{label}</button>)}</div>
      </div>
      {error instanceof ApiError && error.status === 409 ? <Empty>This hospital is not connected to ABDM, so there are no requests.</Empty> : error ? <LoadError error={error} retry={() => void refetch()} what="The requests" /> : isLoading ? <Loading /> : data.length === 0 ? <Empty>Nothing asked for yet. Open a patient, then “Other hospitals” in their record.</Empty> : <ul className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">{data.map((r) => <RequestRow key={r.id} r={r} showPatient />)}</ul>}
    </div>
  )
}
