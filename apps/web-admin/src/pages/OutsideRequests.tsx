import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { RequestRow, type RecordRequest } from '../components/OutsideRecords'
import { Empty, LoadError, Loading, Tabs } from '../components/States'
import { PageHeader } from '../components/ui'
import { api, ApiError } from '../lib/api'

/** Every request for records from other hospitals: the doctor's own, or all of them. */
export default function OutsideRequests() {
  const [mine, setMine] = useState(true)
  const { data = [], isLoading, error, refetch } = useQuery({ queryKey: ['record-requests', 'list', mine], queryFn: () => api<RecordRequest[]>(`/abdm/consent-requests?mine=${mine}`), refetchInterval: 15_000, retry: false })
  return (
    <div className="max-w-4xl pb-6">
      <PageHeader title="Outside records" sub="What was asked for from other hospitals through ABDM, and what the patients decided." />
      <div className="mb-4"><Tabs value={mine ? 'mine' : 'all'} onChange={(v) => setMine(v === 'mine')} tabs={[{ key: 'mine', label: 'My requests' }, { key: 'all', label: 'Everyone’s' }]} /></div>
      {error instanceof ApiError && error.status === 409 ? <Empty>This hospital is not connected to ABDM, so there are no requests.</Empty> : error ? <LoadError error={error} retry={() => void refetch()} what="The requests" /> : isLoading ? <Loading /> : data.length === 0 ? <Empty>Nothing asked for yet. Open a patient, then “Other hospitals” in their record.</Empty> : <ul className="divide-y divide-line rounded-2xl ring-1 ring-inset ring-line">{data.map((r) => <RequestRow key={r.id} r={r} showPatient />)}</ul>}
    </div>
  )
}
