import { useMutation } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../auth'
import { AllergyStrip } from '../../components/AllergyEditor'
import { Pill } from '../../components/States'
import { Avatar, RowMenu, StatusBadge, type MenuItem } from '../../components/ui'
import { downloadFile } from '../../lib/api'
import { ageText } from '../../lib/format'
import type { ConsultationBundle } from '../../lib/types'
import { howText } from './Medicines'
import { shortDay } from './NoteEditor'

export const whoText = (p: ConsultationBundle['appointment']['patient']) => [p.patientNo, ageText(p), p.gender ? p.gender[0] + p.gender.slice(1).toLowerCase() : null].filter(Boolean).join(' · ')
const Cell = ({ label, children }: { label: string; children: ReactNode }) => <div className="min-w-0"><p className="text-xs text-muted">{label}</p>{children}</div>

/** Who this is and what must not be forgotten about them. It stays in view for the whole visit. */
export default function PatientBar({ b, conditions, onScan, children }: { b: ConsultationBundle; conditions: string[]; onScan?: () => void; children?: ReactNode }) {
  const { can } = useAuth()
  const { appointment: a, consultation: c } = b, p = a.patient
  // The same medicine at the same dose on two prescriptions is one medicine to the patient: the one that runs longest is shown.
  const running = b.running.filter((m, i, all) => !all.some((x, j) => j !== i && x.name === m.name && x.dose === m.dose && x.frequency === m.frequency && (x.until > m.until || (x.until === m.until && j < i))))
  const [all, setAll] = useState(false)
  const fhir = useMutation({ mutationFn: () => downloadFile(`/consultations/${c!.id}/fhir`, `${c!.rxNo ?? 'draft-visit'}.fhir.json`) })
  const more: (MenuItem | false)[] = [
    !!onScan && { label: 'Scan or upload a paper', onSelect: onScan },
    !!c && can('abdm:write') && { label: c.completedAt ? 'Download as a FHIR file' : 'Download the draft as a FHIR file', hint: "This visit's record in the HL7 FHIR R4 format", onSelect: () => fhir.mutate() },
  ]
  const shown = all ? running : running.slice(0, 3)
  return (
    <div className="sticky -top-6 z-20 -mx-1 -mt-3 mb-4 border-b border-line bg-white px-1 pb-3 pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Avatar name={p.fullName} className="size-9 text-xs" />
        <div className="mr-auto min-w-0"><h1 className="text-lg font-semibold leading-tight tracking-tight"><Link to={`/patients/${p.id}`} className="hover:underline">{p.fullName}</Link></h1><p className="text-sm text-muted">{whoText(p)}{a.tokenNo ? ` · Token ${a.tokenNo}` : ''}{a.channel === 'TELE' ? ' · Video visit' : ''}</p></div>
        {a.feeWaived && <Pill className="bg-brand-100 text-brand-700">Covered by health card</Pill>}
        <StatusBadge status={a.status} />
        {children}
        <RowMenu label={`More for ${p.fullName}`} items={more} />
      </div>
      <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.6fr)]">
        <Cell label="Allergies"><AllergyStrip patientId={p.id} canEdit={can('vitals:write')} /></Cell>
        <Cell label="Long-term conditions"><p className="text-sm font-medium">{conditions.length ? conditions.join(', ') : <span className="font-normal text-muted">None recorded</span>}</p></Cell>
        <Cell label="Taking now, from visits here">
          {running.length ? <ul className="text-sm leading-snug">{shown.map((m, i) => <li key={i} className="truncate" title={`${m.name}, until ${shortDay(m.until)}`}><span className="font-medium">{m.name}</span><span className="text-muted"> · {howText({ ...m, durationDays: null, quantity: 1 }) || 'no dose written'} · until {shortDay(m.until)}</span></li>)}{running.length > 3 && <li><button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `${running.length - 3} more`}</button></li>}</ul> : <p className="text-sm text-muted">Nothing still running</p>}
        </Cell>
      </div>
      {fhir.error && <p role="alert" className="mt-1 text-sm text-red-600">{fhir.error.message}</p>}
    </div>
  )
}
