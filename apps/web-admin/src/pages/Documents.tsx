import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Camera } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import DocThumb from '../components/DocThumb'
import DocumentViewer, { KIND_LABEL, KIND_OPTIONS, type DocRow } from '../components/DocumentViewer'
import PatientSearch from '../components/PatientSearch'
import ScanModal from '../components/ScanModal'
import Select from '../components/Select'
import { Empty, LoadError, Loading, Problem, Tabs } from '../components/States'
import { Button, Modal, PageHeader, rowCls, SearchBox, Table, toast, Toolbar } from '../components/ui'
import { api } from '../lib/api'
import { fmtDate } from '../lib/format'
import { useOlder } from '../lib/older'
import type { PatientRow } from '../lib/types'

type Row = DocRow & { patient: { id: string; fullName: string; patientNo: string } }
type Removed = Row & { removedAt: string; removedByName: string | null; removedReason: string | null }
const by = (d: Row) => (d.fromPatient ? 'Sent by the patient' : d.uploadedByName ?? '')
const nameBtn = 'rounded text-left font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200'

function File({ d, onOpen }: { d: Row; onOpen: () => void }) {
  return <div className="flex items-center gap-3"><DocThumb id={d.id} mimeType={d.mimeType} className="size-11" /><div className="min-w-0"><button type="button" className={nameBtn} onClick={(e) => { e.stopPropagation(); onOpen() }}>{d.title}</button><span className="block text-xs text-muted">{KIND_LABEL[d.kind] ?? d.kind}</span></div></div>
}
const Who = ({ d }: { d: Row }) => <><Link to={`/patients/${d.patient.id}`} onClick={(e) => e.stopPropagation()} className="font-medium hover:underline">{d.patient.fullName}</Link><span className="block text-xs text-muted">{d.patient.patientNo}</span></>

function Kept({ onOpen }: { onOpen: (d: Row) => void }) {
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t) }, [text])
  const { data, isLoading, error, refetch, older } = useOlder<Row>(['documents', q, kind], `/documents?${new URLSearchParams({ ...(q ? { q } : {}), ...(kind ? { kind } : {}) })}`, 100)
  return (
    <>
      <Toolbar><SearchBox value={text} onChange={setText} label="Find a file" placeholder="Patient, title or file name" className="w-full sm:w-80" /><div className="w-52"><Select ariaLabel="Kind of file" value={kind} onChange={setKind} options={[{ value: '', label: 'Every kind' }, ...KIND_OPTIONS]} /></div></Toolbar>
      <Table label="Files in patients' records" minWidth={680} head={['File', 'Patient', 'Added', 'Who can see it']} empty={error && !data ? <LoadError error={error} retry={() => void refetch()} what="The files" /> : isLoading ? <Loading /> : !data?.length ? <Empty>{q || kind ? 'No file matches.' : 'No files yet. Scan a prescription or upload a report to start.'}</Empty> : undefined}>
        {data?.map((d) => (
          <tr key={d.id} className={rowCls} onClick={() => onOpen(d)}>
            <td><File d={d} onOpen={() => onOpen(d)} /></td><td><Who d={d} /></td>
            <td className="whitespace-nowrap">{fmtDate(d.createdAt)}<span className="block text-xs text-muted">{by(d)}</span></td>
            <td className="text-muted">{d.visibleToPatient ? 'Hospital and patient' : 'Hospital only'}</td>
          </tr>
        ))}
      </Table>
      {older}
    </>
  )
}

/** Files taken out of records, for whoever answers for them. */
function TakenOut({ onOpen }: { onOpen: (d: Row) => void }) {
  const qc = useQueryClient()
  const { data, isLoading, error, refetch, older } = useOlder<Removed>(['documents-removed'], '/documents/removed', 100)
  const back = useMutation({ mutationFn: (d: Removed) => api(`/documents/${d.id}/restore`, { method: 'POST', body: '{}' }), onSuccess: (_, d) => { toast(`“${d.title}” is back in ${d.patient.fullName}'s record`); for (const k of ['documents', 'documents-removed', 'patient-docs', 'patient-history']) void qc.invalidateQueries({ queryKey: [k] }) } })
  return (
    <div className="space-y-3">
      <Problem error={back.error} />
      <Table label="Files taken out of records" minWidth={760} head={['File', 'Patient', 'Taken out', 'Why', { label: '', sr: 'Action' }]} empty={error && !data ? <LoadError error={error} retry={() => void refetch()} what="The files" /> : isLoading ? <Loading /> : !data?.length ? <Empty>No file has been taken out of a record.</Empty> : undefined}>
        {data?.map((d) => (
          <tr key={d.id} className={rowCls} onClick={() => onOpen(d)}>
            <td><File d={d} onOpen={() => onOpen(d)} /></td><td><Who d={d} /></td>
            <td className="whitespace-nowrap">{fmtDate(d.removedAt)}<span className="block text-xs text-muted">{d.removedByName}</span></td><td>{d.removedReason ?? <span className="text-muted">Not written down</span>}</td>
            <td className="text-right"><Button size="sm" variant="ghost" disabled={back.isPending} onClick={(e) => { e.stopPropagation(); back.mutate(d) }}>{back.isPending && back.variables.id === d.id ? 'Putting back…' : 'Put back'}</Button></td>
          </tr>
        ))}
      </Table>
      {older}
    </div>
  )
}

export default function Documents() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'kept' | 'removed'>('kept')
  const [viewing, setViewing] = useState<Row | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [patient, setPatient] = useState<PatientRow | null>(null)
  return (
    <div>
      <PageHeader title="Documents" sub="Scanned prescriptions, outside reports and other files in your patients' records.">
        {can('documents:write') && <Button onClick={() => setChoosing(true)}><Camera size={16} /> Scan or upload</Button>}
      </PageHeader>
      {can('audit:read') && <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'kept', label: 'In records' }, { key: 'removed', label: 'Taken out' }]} /></div>}
      {tab === 'removed' ? <TakenOut onOpen={setViewing} /> : <Kept onOpen={setViewing} />}
      {choosing && !patient && <Modal title="Whose record is it for?" onClose={() => setChoosing(false)}><PatientSearch value={null} onChange={(p) => p && setPatient(p)} autoFocus /></Modal>}
      {choosing && patient && <ScanModal patientId={patient.id} patientName={patient.fullName} onClose={() => { setChoosing(false); setPatient(null) }} />}
      {viewing && <DocumentViewer key={viewing.id} doc={viewing} manage={tab === 'kept'} onClose={() => setViewing(null)} link={<Link to={`/patients/${viewing.patient.id}`} className="text-sm font-semibold text-brand-700 hover:underline">{viewing.patient.fullName}'s record</Link>} />}
    </div>
  )
}
