import { Video } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth'
import { drName } from '../lib/doctors'
import { fmtDate, fmtTime, rupees } from '../lib/format'
import { dueOf } from '../lib/money'
import type { AppointmentRow } from '../lib/types'
import { useVisitActions } from '../lib/visitActions'
import { Empty, Pill } from './States'
import { Button, RowMenu, StatusBadge, Table } from './ui'

/** A list of visits: one day of the calendar, or the visits of one patient, where the patient's name would only repeat itself. */
export default function AppointmentsTable({ rows, dates, empty }: { rows: AppointmentRow[]; /** For the visits of one patient, over many days. */ dates?: boolean; empty?: ReactNode }) {
  const { can } = useAuth()
  const { actions, dialogs, openBill } = useVisitActions()
  const bills = can('billing:read')
  return (
    <>
      <Table label="Visits" minWidth={760} head={[{ label: 'Token', className: 'w-16' }, { label: dates ? 'Date and time' : 'Time' }, ...(dates ? [] : ['Patient']), 'Doctor', 'Reason', 'Status', ...(bills ? [{ label: 'Bill', right: true }] : []), { label: '', sr: 'Actions', className: 'w-14' }]}
        empty={rows.length === 0 && <Empty>{empty ?? 'No visits here.'}</Empty>}>
        {rows.map((a) => {
          const due = a.invoice ? dueOf(a.invoice) : 0
          return (
            <tr key={a.id} className="hover:bg-surface/60">
              <td className="font-semibold tabular-nums">{a.tokenNo ?? '-'}</td>
              <td className="whitespace-nowrap"><span className="inline-flex items-center gap-1.5">{dates ? `${fmtDate(a.scheduledAt)}, ` : ''}{fmtTime(a.scheduledAt)}{a.channel === 'TELE' && <span className="text-sky-700" title="Video visit"><Video size={14} aria-label="Video visit" /></span>}</span></td>
              {!dates && <td><Link to={`/patients/${a.patient.id}`} className="rounded font-medium outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{a.patient.fullName}</Link><div className="text-xs text-muted">{a.patient.patientNo}</div></td>}
              <td className="min-w-32 text-muted">{a.doctor ? drName(a.doctor.fullName) : 'Any available doctor'}</td>
              <td className="min-w-32 max-w-56 truncate text-muted" title={a.reason ?? undefined}>{a.reason ?? '-'}</td>
              <td><StatusBadge status={a.status} /></td>
              {bills && <td className="text-right">{a.invoice && a.invoice.status !== 'VOID' && (
                a.feeWaived ? <Pill className="bg-surface text-muted ring-1 ring-line">Card</Pill>
                  : due > 0 ? <Button size="sm" variant="ghost" onClick={() => openBill(a.invoice!.id)}>{can('billing:write') ? 'Take' : 'Due'} {rupees(due)}</Button>
                    : <button type="button" onClick={() => openBill(a.invoice!.id)} className="rounded text-sm font-medium text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">{a.invoice.status === 'REFUNDED' ? 'Refunded' : `Paid ${rupees(a.invoice.paidPaise)}`}</button>
              )}</td>}
              <td className="text-right"><RowMenu items={actions(a)} label={`Actions for ${dates ? `the visit on ${fmtDate(a.scheduledAt)}` : a.patient.fullName}`} /></td>
            </tr>
          )
        })}
      </Table>
      {dialogs}
    </>
  )
}
