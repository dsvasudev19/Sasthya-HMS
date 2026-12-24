import { useMutation, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { Load, Problem } from '../../components/States'
import { Button, numCls, Table } from '../../components/ui'
import { api, downloadFile } from '../../lib/api'

interface RecordSet { key: string; label: string; rows: number }

/** The hospital's own records as spreadsheets, one per kind. They belong to the hospital, so this works on every plan and while the account is suspended or being closed. */
export default function Records() {
  const q = useQuery({ queryKey: ['patient-data'], queryFn: () => api<{ sets: RecordSet[] }>('/exports/patient-data') })
  const get = useMutation({ mutationFn: (s: RecordSet) => downloadFile(`/exports/patient-data/${s.key}`, `${s.key}.csv`) })
  return (
    <div className="max-w-3xl space-y-4">
      <div className="space-y-1 text-sm text-muted">
        <p>Every record this hospital holds, as spreadsheets to keep or to move to another system. The id columns link the sheets to each other. Scanned files are not in them: open those under Documents.</p>
        <p>The sheets hold patients' private details, so store them safely. Each download is written to the audit trail.</p>
      </div>
      <Problem error={get.error} />
      <Load q={q} what="The list of records">{({ sets }) => (
        <Table label="Records" minWidth={420} dense head={['Record', { label: 'Rows', right: true }, { label: '', sr: 'Download' }]}>
          {sets.map((s) => {
            const busy = get.isPending && get.variables.key === s.key
            return <tr key={s.key}><td className="font-medium">{s.label}</td><td className={numCls}>{s.rows.toLocaleString('en-IN')}</td><td className="text-right"><Button variant="ghost" size="sm" disabled={s.rows === 0 || get.isPending} onClick={() => get.mutate(s)} aria-label={`Download ${s.label}`}><Download size={14} /> {busy ? 'Preparing…' : 'Download'}</Button></td></tr>
          })}
        </Table>
      )}</Load>
    </div>
  )
}
