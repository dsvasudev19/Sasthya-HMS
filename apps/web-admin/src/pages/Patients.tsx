import { FileUp, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import NewPatientModal from '../components/NewPatientModal'
import SharedProfiles from '../components/SharedProfiles'
import PatientImport from '../components/PatientImport'
import { Empty, LoadError, Loading } from '../components/States'
import { Button, PageHeader, rowCls, SearchBox, Table, Toolbar } from '../components/ui'
import { ageText } from '../lib/format'
import { useOlder } from '../lib/older'
import { GENDER } from '../lib/patient'
import type { PatientRow } from '../lib/types'

export default function Patients() {
  const [params, setParams] = useSearchParams(), saved = params.get('q') ?? ''
  const [text, setText] = useState(saved), [adding, setAdding] = useState(false), [importing, setImporting] = useState(false)
  const { can, hasFeature, canStart } = useAuth(), nav = useNavigate()
  // The search stays in the address, so that Back from a patient returns to the same list.
  useEffect(() => { const t = setTimeout(() => { if (text.trim() !== saved) setParams(text.trim() ? { q: text.trim() } : {}, { replace: true }) }, 200); return () => clearTimeout(t) }, [text, saved, setParams])
  const { data = [], isLoading, error, refetch, older } = useOlder<PatientRow>(['patients', saved], saved ? `/patients?q=${encodeURIComponent(saved)}` : '/patients', 50)
  const registers = can('patients:write')
  return (
    <div className="pb-6">
      <PageHeader title="Patients" sub="Everyone registered here, the newest first.">
        {registers && hasFeature('imports') && <Button variant="ghost" onClick={() => setImporting(true)}><FileUp size={16} /> Bring in a list</Button>}
        {registers && <Button onClick={() => setAdding(true)} disabled={!canStart()}><Plus size={16} /> Register a patient</Button>}
      </PageHeader>
      <Toolbar><SearchBox value={text} onChange={setText} label="Search patients by name, phone or number" placeholder="Name, phone or patient number" className="w-full sm:w-96" autoFocus /></Toolbar>
      <SharedProfiles />
      {error ? <LoadError error={error} retry={() => void refetch()} what="The patient list" /> : (
        <Table label="Patients" minWidth={620} head={['Name', 'Number', 'Age', 'Gender', 'Phone']}
          empty={isLoading ? <Loading /> : data.length === 0 && (saved ? <Empty action={registers && <Button variant="ghost" onClick={() => setAdding(true)}>Register “{saved}”</Button>}>No patient matches “{saved}”.</Empty> : <Empty>No patient is registered yet.</Empty>)}>
          {data.map((p) => (
            <tr key={p.id} className={rowCls} onClick={() => nav(`/patients/${p.id}`)}>
              <td><Link to={`/patients/${p.id}`} onClick={(e) => e.stopPropagation()} className="rounded font-medium outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{p.fullName}</Link></td>
              <td className="text-muted">{p.patientNo}{!!p.formerNos?.length && <span className="block text-xs">earlier {p.formerNos.join(', ')}</span>}</td>
              <td className="text-muted">{ageText(p) ?? '-'}</td>
              <td className="text-muted">{p.gender ? GENDER[p.gender] : '-'}</td>
              <td className="tabular-nums text-muted">{p.phone ?? '-'}</td>
            </tr>
          ))}
        </Table>
      )}
      {older}
      {importing && <PatientImport onClose={() => setImporting(false)} />}
      {adding && <NewPatientModal initialName={saved && !/^[\d+ -]+$/.test(saved) ? saved : undefined} onClose={() => setAdding(false)} />}
    </div>
  )
}
