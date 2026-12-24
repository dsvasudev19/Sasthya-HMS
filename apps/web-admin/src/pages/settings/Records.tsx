import { useMutation, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, downloadFile } from '../../lib/api'
import { Button } from '../../components/ui'

interface RecordSet { key: string; label: string; rows: number }

/** The hospital's own records as spreadsheets, one per kind. They belong to the hospital, so this works on every plan and while the account is suspended or being closed. */
export default function Records() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['patient-data'], queryFn: () => api<{ sets: RecordSet[] }>('/exports/patient-data') })
  const get = useMutation({ mutationFn: (s: RecordSet) => downloadFile(`/exports/patient-data/${s.key}`, `${s.key}.csv`) })
  if (isLoading) return <p className="py-16 text-center text-sm text-muted">Counting your records…</p>
  if (error || !data) return <div className="space-y-3 text-sm"><p className="text-red-600">{error?.message ?? 'Could not load the list.'}</p><Button variant="ghost" onClick={() => void refetch()}>Try again</Button></div>
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-muted">Every record this hospital holds, as spreadsheets you can keep or move to another system. The id columns link the sheets to each other. These files contain patients' private details: store them safely. Each download is written to the audit trail.</p>
      <p className="text-sm text-muted">Scanned files themselves are not in the spreadsheets. Open them from the patient's record or the Documents page.</p>
      {get.error && <p role="alert" className="text-sm text-red-600">{get.error.message}</p>}
      <ul className="divide-y divide-line rounded-2xl ring-1 ring-line">
        {data.sets.map((s) => {
          const busy = get.isPending && get.variables.key === s.key
          return (
            <li key={s.key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1 font-semibold">{s.label}</span>
              <span className="tabular-nums text-muted">{s.rows.toLocaleString('en-IN')} row{s.rows === 1 ? '' : 's'}</span>
              <Button variant="ghost" className="!px-3 !py-2" disabled={s.rows === 0 || get.isPending} onClick={() => get.mutate(s)} aria-label={`Download ${s.label}`}><Download size={15} /> {busy ? 'Preparing…' : 'Download'}</Button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
