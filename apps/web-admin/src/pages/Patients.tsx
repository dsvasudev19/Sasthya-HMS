import { useQuery } from '@tanstack/react-query'
import { Plus, Search, Upload } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import NewPatientModal from '../components/NewPatientModal'
import SharedProfiles from '../components/SharedProfiles'
import PatientImport from '../components/PatientImport'
import { Empty, LoadError, Loading } from '../components/States'
import { useAuth } from '../auth'
import { Button } from '../components/ui'
import { api } from '../lib/api'
import { ageText } from '../lib/format'
import type { PatientRow } from '../lib/types'

export default function Patients() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const { can } = useAuth()
  const nav = useNavigate()
  const { data = [], isLoading, error, refetch } = useQuery({ queryKey: ['patients', q], queryFn: () => api<PatientRow[]>(`/patients?q=${encodeURIComponent(q)}`) })
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Patients</h1>
        <div className="ml-auto flex min-w-64 items-center gap-2 rounded-full bg-surface px-4 py-2.5 ring-1 ring-line">
          <Search size={16} className="text-muted" />
          <input value={q} onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {})} placeholder="Name, phone or number" aria-label="Search patients" className="w-full bg-transparent text-sm outline-none" />
        </div>
        {can('patients:write') && <Button variant="ghost" onClick={() => setImporting(true)}><Upload size={16} /> Import</Button>}
        {can('patients:write') && <Button onClick={() => setAdding(true)}><Plus size={18} /> Register patient</Button>}
      </div>
      <SharedProfiles />
      {error ? <LoadError error={error} retry={() => void refetch()} what="The patient list" /> : <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-surface text-xs font-semibold"><tr>{['Number', 'Name', 'Age', 'Gender', 'Phone'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {data.map((p) => (
              <tr key={p.id} className="cursor-pointer hover:bg-surface/60" onClick={() => nav(`/patients/${p.id}`)}>
                <td className="px-4 py-3.5 text-muted">{p.patientNo}{!!p.formerNos?.length && <span className="block text-xs">was {p.formerNos.join(', ')}</span>}</td>
                <td className="px-4 py-3.5 font-medium"><Link to={`/patients/${p.id}`} onClick={(e) => e.stopPropagation()} className="outline-none focus-visible:underline">{p.fullName}</Link></td>
                <td className="px-4 py-3.5 text-muted">{ageText(p) ?? '-'}</td>
                <td className="px-4 py-3.5 capitalize text-muted">{p.gender?.toLowerCase() ?? '-'}</td>
                <td className="px-4 py-3.5 text-muted">{p.phone ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {isLoading && <Loading />}
        {!isLoading && !error && data.length === 0 && <Empty>{q ? `No patient matches "${q}".` : 'No patients registered yet.'}</Empty>}
      </div>}
      {importing && <PatientImport onClose={() => setImporting(false)} />}
      {adding && <NewPatientModal onClose={() => setAdding(false)} />}
    </div>
  )
}
