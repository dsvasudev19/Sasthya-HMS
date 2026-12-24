import { toast } from '@hms/ui-web'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, FileText, Megaphone, Printer, Stethoscope, UserCheck, UserX, XCircle } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { ArrivalModal } from '../components/Arrival'
import { useAsk } from '../components/Ask'
import InvoiceModal from '../components/InvoiceModal'
import MoveVisitModal from '../components/MoveVisitModal'
import type { MenuItem } from '../components/ui'
import { api, ApiError, printPdf } from './api'
import { istYmd } from './calendar'
import { useCalling, VISIT_KEYS } from './today'
import type { AppointmentRow } from './types'

/** What can be done with a visit in its present state, by this person. The table, the calendar and the patient's page all offer the same. */
export function useVisitActions(): { actions: (a: AppointmentRow) => MenuItem[]; dialogs: ReactNode; openBill: (id: string) => void } {
  const { can, canStart } = useAuth(), ask = useAsk(), qc = useQueryClient(), nav = useNavigate(), calling = useCalling()
  const [arriving, setArriving] = useState<AppointmentRow | null>(null), [moving, setMoving] = useState<AppointmentRow | null>(null), [bill, setBill] = useState<string | null>(null)
  const refresh = () => { for (const k of [...VISIT_KEYS, 'invoices']) void qc.invalidateQueries({ queryKey: [k] }) }
  const desk = can('appointments:write'), reads = can('clinical:read', 'vitals:write', 'clinical:write')
  const close = (a: AppointmentRow, status: 'CANCELLED' | 'NO_SHOW' | 'COMPLETED') => ask({
    title: status === 'CANCELLED' ? `Cancel the visit of ${a.patient.fullName}?` : status === 'NO_SHOW' ? `${a.patient.fullName} did not come?` : `Close the visit of ${a.patient.fullName}?`,
    body: status === 'CANCELLED' ? (a.invoice && a.invoice.status !== 'VOID' && a.invoice.paidPaise > 0 ? 'The fee has been paid. The bill opens next, so the money can be given back.' : 'An unpaid bill for it is cancelled as well, and a free visit goes back on the health card.') : status === 'NO_SHOW' ? 'The visit is closed. If they come later, check them in as a walk-in.' : 'For a patient who was seen without a note in the system. A visit with a started note is closed by the doctor.',
    yes: status === 'CANCELLED' ? 'Cancel the visit' : status === 'NO_SHOW' ? 'Mark as not come' : 'Close the visit', danger: status === 'CANCELLED',
    run: async () => {
      const r = await api<{ refundDue?: boolean }>(`/appointments/${a.id}`, { method: 'PATCH', body: JSON.stringify({ status }) })
      refresh()
      if (r.refundDue && a.invoice && can('billing:read')) setBill(a.invoice.id); else toast(status === 'CANCELLED' ? 'Visit cancelled' : status === 'NO_SHOW' ? 'Marked as not come' : 'Visit closed')
    },
  })
  const call = (a: AppointmentRow, anyDoctor = false) => calling.mutate({ id: a.id, anyDoctor }, { onError: (e) => {
    if (e instanceof ApiError && e.code === 'OTHER_DOCTOR') void ask({ title: 'Call another doctor’s patient?', body: `${e.message} The visit stays with that doctor; you are only calling the patient in.`, yes: 'Call them in' }).then((v) => { if (v !== null) call(a, true) })
  } })
  const actions = (a: AppointmentRow): MenuItem[] => {
    const open = a.status === 'SCHEDULED' || a.status === 'CHECKED_IN' || a.status === 'IN_PROGRESS', here = a.status === 'CHECKED_IN' || a.status === 'IN_PROGRESS', person = a.channel === 'IN_PERSON', day = istYmd(new Date(a.scheduledAt)), today = istYmd()
    const list: (MenuItem | false)[] = [
      a.status === 'SCHEDULED' && person && desk && day === today && { label: 'Check in', icon: <UserCheck size={16} />, disabled: !canStart(), onSelect: () => setArriving(a) },
      here && person && (desk || reads) && { label: a.status === 'CHECKED_IN' ? 'Call in' : 'Call again', icon: <Megaphone size={16} />, onSelect: () => call(a) },
      reads && (here || a.status === 'COMPLETED' || (!person && a.status === 'SCHEDULED')) && { label: a.status === 'COMPLETED' ? 'View the consultation' : 'Open the consultation', icon: <Stethoscope size={16} />, onSelect: () => nav(`/consult/${a.id}`) },
      { label: 'Open the patient’s page', icon: <FileText size={16} />, onSelect: () => nav(`/patients/${a.patient.id}`) },
      open && { label: 'Print the token slip', icon: <Printer size={16} />, onSelect: () => void printPdf(`/appointments/${a.id}/slip.pdf`).catch((e: Error) => toast(e.message, 'bad')) },
      desk && (a.status === 'SCHEDULED' || (a.status === 'CHECKED_IN' && !a.doctor)) && { label: a.status === 'SCHEDULED' ? 'Change time or doctor' : 'Give to a doctor', icon: <ArrowRightLeft size={16} />, onSelect: () => setMoving(a) },
      // Someone who consults closes a visit by signing the note, so this is only for the desk.
      desk && !reads && a.status === 'IN_PROGRESS' && { label: 'Close the visit', icon: <UserCheck size={16} />, onSelect: () => void close(a, 'COMPLETED') },
      desk && a.status === 'SCHEDULED' && day <= today && { label: 'Did not come', icon: <UserX size={16} />, onSelect: () => void close(a, 'NO_SHOW') },
      desk && (a.status === 'SCHEDULED' || a.status === 'CHECKED_IN') && { label: 'Cancel the visit', icon: <XCircle size={16} />, danger: true, onSelect: () => void close(a, 'CANCELLED') },
    ]
    return list.filter(Boolean) as MenuItem[]
  }
  return {
    actions, openBill: setBill,
    dialogs: <>
      {arriving && <ArrivalModal who={{ kind: 'known', patientId: arriving.patient.id, appointmentId: arriving.id }} onClose={() => { setArriving(null); refresh() }} />}
      {moving && <MoveVisitModal visit={moving} onClose={() => setMoving(null)} />}
      {bill && <InvoiceModal invoiceId={bill} onClose={() => { setBill(null); refresh() }} />}
    </>,
  }
}
