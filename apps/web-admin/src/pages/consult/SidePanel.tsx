import clsx from 'clsx'
import { Camera, Printer } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from '../../auth'
import DocThumb from '../../components/DocThumb'
import DocumentViewer, { KIND_LABEL, type DocRow } from '../../components/DocumentViewer'
import { Load, Pill, Problem, Tabs } from '../../components/States'
import { Button } from '../../components/ui'
import { openFile } from '../../lib/api'
import { drName, FLAG_CLS, FLAG_LABEL } from '../../lib/lab'
import { usePaged } from '../../lib/paged'
import type { Amendment, LabFlag, NoteVersion, Vitals, LabOrder } from '../../lib/types'
import { VITALS, vitalsText } from '../../lib/visitDraft'
import { shortDay } from './NoteEditor'
import { ORDER_STATUS, STAND } from '../lab/status'
import { Fold, NoteView } from './NoteView'

type Visit = NoteVersion & { type: 'VISIT'; at: string; id: string; completed: boolean; channel: 'IN_PERSON' | 'TELE'; doctor: string | null; branch: string; rxNo: string | null; version: number; amendments: { version: number; at: string; by: string | null; reason: string; before: Amendment['before'] }[] }
type Lab = { type: 'LAB'; at: string; id: string; orderNo: string; status: LabOrder['status']; version: number; items: { id: string; testName: string; result: string | null; unit: string | null; refRange: string | null; flag: LabFlag | null }[] }
type Event = Visit | Lab | { type: 'DISPENSE'; at: string; id: string; items: { name: string; qty: number }[] } | ({ type: 'DOCUMENT'; at: string } & DocRow)
export interface RecordData { patient: { chronicConditions: string[]; clinicalNotes: string | null; bloodGroup: string | null }; vitals: ({ at: string } & Vitals)[]; counts: { visits: number; labs: number; documents: number } }
/** The visits, a page at a time, with what the tabs beside them show of the whole record. */
export const useRecord = (patientId: string, exclude: string) => usePaged<Event, RecordData>(['patient-history', patientId, 'visits'], `/patients/${patientId}/history`, { exclude, only: 'visits' }, { size: 10 })

/** What is already known about the patient, beside the note: earlier visits, results, readings and papers. */
export default function SidePanel({ q, patientId, exclude, onScan }: { q: ReturnType<typeof useRecord>; patientId: string; /** The visit being written now. */ exclude: string; onScan?: () => void }) {
  const { can } = useAuth()
  const [tab, setTab] = useState<'visits' | 'results' | 'vitals' | 'files'>('visits')
  const [viewing, setViewing] = useState<DocRow | null>(null)
  const [failed, setFailed] = useState<Error | null>(null)
  const results = usePaged<Lab>(['patient-history', patientId, 'labs'], `/patients/${patientId}/history`, { exclude, only: 'labs' }, { size: 10, enabled: tab === 'results' })
  const files = usePaged<DocRow>(['patient-docs', patientId], `/patients/${patientId}/documents`, {}, { size: 10, enabled: tab === 'files' && can('documents:read') })
  const visits = q.rows ?? [], labs = results.rows ?? [], papers = files.rows ?? []
  const print = (id: string) => { setFailed(null); openFile(`/consultations/${id}/prescription.pdf`).catch(setFailed) }
  const none = (text: string) => <p className="py-6 text-center text-sm text-muted">{text}</p>
  return (
    <div className="space-y-3">
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'visits', label: 'Visits', count: q.data?.counts.visits }, { key: 'results', label: 'Results', count: q.data?.counts.labs }, { key: 'vitals', label: 'Vitals' }, { key: 'files', label: 'Files' }]} />
      <Load q={q} what="The patient's record">{(d) => (
        <>
          {tab === 'visits' && d.patient.clinicalNotes && <p className="rounded-xl bg-surface px-3 py-2 text-sm ring-1 ring-line"><b className="font-semibold">For every doctor: </b>{d.patient.clinicalNotes}</p>}
          {tab === 'visits' && (visits.length ? (
            <ol className="divide-y divide-line">{visits.map((e, i) => e.type === 'DISPENSE' ? <li key={e.id} className="py-2 text-sm text-muted">{shortDay(e.at)} · Bought at the pharmacy: {e.items.map((x) => `${x.name} × ${x.qty}`).join(', ')}</li> : e.type === 'VISIT' && (
              <li key={e.id} className="py-1.5">
                <Fold open={q.page === 1 && i === visits.findIndex((x) => x.type === 'VISIT')} title={<><b className="font-semibold">{shortDay(e.at)}</b>{e.diagnosis && <> · {e.diagnosis}</>}<span className="block text-xs text-muted">{[e.doctor && drName(e.doctor), e.channel === 'TELE' && 'video visit', !e.completed && 'not signed'].filter(Boolean).join(' · ')}{e.version > 1 && <span className="ml-1.5 font-semibold text-amber-700">Corrected</span>}</span></>}>
                  <NoteView n={e} />
                  {e.amendments.map((a) => <Fold key={a.version} title={<span className="text-xs text-muted">Corrected {shortDay(a.at)}{a.by ? ` by ${drName(a.by)}` : ''}: {a.reason}. See version {a.version - 1}</span>}><NoteView n={a.before} /></Fold>)}
                  {e.completed && <Button size="sm" variant="quiet" className="mt-1 !px-1" onClick={() => print(e.id)}><Printer size={13} /> Prescription {e.rxNo}</Button>}
                </Fold>
              </li>
            ))}</ol>
          ) : none("This is the patient's first visit here."))}
          {tab === 'visits' && q.pager}
          {tab === 'results' && (!results.rows ? <Load q={results} what="The results" /> : labs.length ? (
            <ol className="divide-y divide-line">{labs.map((o) => (
              <li key={o.id} className="py-2 text-sm"><p className="flex flex-wrap items-center gap-2"><b className="font-semibold">{shortDay(o.at)}</b><span className="text-xs text-muted">{o.orderNo}</span>{o.version > 1 && <Pill className="bg-red-50 text-red-700">Corrected</Pill>}{o.status !== 'RELEASED' && <Pill className={ORDER_STATUS[o.status]}>{o.items.some((x) => x.result !== null) ? 'Not verified yet' : STAND[o.status]}</Pill>}</p>
                <ul className="mt-0.5">{o.items.map((x) => <li key={x.id} className="flex justify-between gap-3"><span className="min-w-0">{x.testName}{x.refRange && <span className="block text-xs text-muted">normal {x.refRange}</span>}</span><span className={clsx('shrink-0 text-right tabular-nums', x.flag && FLAG_CLS[x.flag], x.result === null && 'text-muted')}>{x.result === null ? 'waiting' : `${x.result} ${x.unit ?? ''}`}{x.flag && x.flag !== 'NORMAL' && <span className="block text-xs">{FLAG_LABEL[x.flag]}</span>}</span></li>)}</ul></li>
            ))}</ol>
          ) : none('No test results on record here.'))}
          {tab === 'results' && results.pager}
          {tab === 'vitals' && (d.vitals.length ? (
            <div className="overflow-x-auto"><table className="w-full text-sm" aria-label="Vitals of earlier visits"><thead className="text-xs text-muted"><tr><th scope="col" className="py-1 text-left font-medium">Visit</th>{VITALS.filter((v) => v.key !== 'heightCm').map((v) => <th key={v.key} scope="col" className="px-1 py-1 text-right font-medium">{v.label}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{[...d.vitals].reverse().slice(0, 12).map((v, i) => { const t = vitalsText(v); return <tr key={i}><td className="whitespace-nowrap py-1.5">{shortDay(v.at)}</td>{VITALS.filter((x) => x.key !== 'heightCm').map((x) => <td key={x.key} className="whitespace-nowrap px-1 py-1.5 text-right tabular-nums">{t[x.key] ?? <span className="text-muted">-</span>}</td>)}</tr> })}</tbody></table></div>
          ) : none('No earlier readings. They are listed here from the second visit.'))}
          {tab === 'files' && <>
            {can('documents:read') && !files.rows ? <Load q={files} what="The files" /> : papers.length ? <ul className="space-y-1.5">{papers.map((p) => <li key={p.id}><button type="button" onClick={() => setViewing(p)} className="flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left outline-none hover:bg-surface focus-visible:ring-4 focus-visible:ring-brand-200"><DocThumb id={p.id} mimeType={p.mimeType} className="size-11" /><span className="min-w-0"><b className="block truncate text-sm font-semibold">{p.title}</b><span className="text-xs text-muted">{KIND_LABEL[p.kind]} · {shortDay(p.createdAt)}{p.fromPatient ? ' · sent by the patient' : ''}</span></span></button></li>)}</ul> : none(can('documents:read') ? 'No files yet. Scan the papers the patient brings.' : 'Your role does not include files.')}
            {files.pager}
            {onScan && <Button size="sm" variant="ghost" className="mt-2" onClick={onScan}><Camera size={14} /> Scan or upload</Button>}
          </>}
        </>
      )}</Load>
      <Problem error={failed} />
      {viewing && <DocumentViewer manage doc={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}
