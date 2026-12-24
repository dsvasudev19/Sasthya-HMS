import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, CalendarPlus, Combine, IdCard, Pencil, Receipt } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import AppointmentsTable from '../components/AppointmentsTable'
import PatientAllergies from '../components/AllergyEditor'
import AbhaModal from '../components/AbhaModal'
import AppAccess from '../components/AppAccess'
import AbhaStatus, { formatAbha } from '../components/AbhaStatus'
import InvoiceModal, { BILL_STATUS } from '../components/InvoiceModal'
import NewAppointmentModal from '../components/NewAppointmentModal'
import Select from '../components/Select'
import NewInvoiceModal from '../components/NewInvoiceModal'
import PatientRecord from '../components/PatientRecord'
import EditPatientModal from '../components/EditPatientModal'
import { DuplicateBanner, MergeModal } from '../components/MergePatients'
import { LoadError, Loading, Problem } from '../components/States'
import PatientPackages from '../components/PatientPackages'
import Policies from '../components/Policies'
import { Avatar, Button } from '../components/ui'
import { api, printPdf } from '../lib/api'
import { ageText, fmtDate, fmtDob, rupees } from '../lib/format'
import { dueOf } from '../lib/money'
import type { AppointmentRow, Coverage, InvoiceRow, PatientRow } from '../lib/types'

interface Detail extends PatientRow {
  language?: string
  reminderOptOut?: boolean
  bloodGroup?: string | null
  coverage: (Coverage & { planName: string }) | null
  appointments: AppointmentRow[]
  invoices: Omit<InvoiceRow, 'patient'>[]
  /** Null for people whose work does not include bills. */
  outstandingPaise: number | null
  /** On top of that, what companies owe on this patient's bills. */
  companyDuePaise: number
  sees: { visits: boolean; bills: boolean }
  /** This record was a duplicate and was joined into another one. Only its name and number come back. */
  mergedInto?: { id: string; patientNo: string; fullName: string }
}


export default function PatientDetail() {
  const { id } = useParams()
  const { can, hasFeature, isReadOnly } = useAuth()
  const clinical = can('clinical:read')
  const [chosen, setTab] = useState<'visits' | 'bills' | 'packages' | 'insurance' | 'record' | null>(null)
  const [booking, setBooking] = useState(false)
  const [billing, setBilling] = useState(false)
  const [abhaOpen, setAbhaOpen] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [joining, setJoining] = useState(false)
  const card = useMutation({ mutationFn: () => printPdf(`/patients/${id}/card.pdf`) })
  const qc = useQueryClient()
  const prefs = useMutation({ mutationFn: (b: { language?: string; reminderOptOut?: boolean }) => api(`/patients/${id}`, { method: 'PATCH', body: JSON.stringify(b) }), onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', id] }) })
  const { data: p, isLoading, error, refetch } = useQuery({ queryKey: ['patient', id], queryFn: () => api<Detail>(`/patients/${id}`) })

  if (isLoading) return <Loading />
  if (error || !p) return <LoadError error={error} retry={() => void refetch()} what="This patient" />
  if (p.mergedInto) return (
    <div className="mx-auto max-w-lg space-y-3 py-14 text-center">
      <h1 className="text-lg font-semibold">{p.patientNo} was a second record of the same patient</h1>
      <p className="text-sm text-muted">Everything on it is now under {p.mergedInto.fullName}, {p.mergedInto.patientNo}.</p>
      <Link to={`/patients/${p.mergedInto.id}`} className="inline-block rounded-xl bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800">Open {p.mergedInto.patientNo}</Link>
    </div>
  )
  const age = ageText(p)
  const tabs = [...(p.sees.visits ? [['visits', `Visits (${p.appointments.length})`]] : []), ...(p.sees.bills ? [['bills', `Bills (${p.invoices.length})`]] : []), ...(can('billing:read') ? [['packages', 'Packages']] : []), ...(can('insurance:read') && (hasFeature('insurance') || isReadOnly('insurance')) ? [['insurance', 'Insurance']] : []), ...(clinical ? [['record', 'Medical record']] : [])] as [NonNullable<typeof chosen>, string][]
  const tab = tabs.some(([k]) => k === chosen) ? chosen : tabs[0]?.[0]
  const cov = p.coverage

  return (
    <div className="space-y-6">
      <Link to="/patients" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink"><ArrowLeft size={16} /> All patients</Link>

      <div className="flex flex-wrap items-center gap-5 rounded-2xl border border-line bg-white p-5 shadow-sm">
        <Avatar name={p.fullName} className="size-16 text-xl" />
        <div className="min-w-72 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{p.fullName}</h1>
          <p className="mt-1 text-sm text-muted">{p.patientNo}{p.phone ? ` · ${p.phone}` : ''}{age ? ` · ${age}` : ''}{p.gender ? ` · ${p.gender.toLowerCase()}` : ''}{p.dateOfBirth && !p.dobEstimated ? ` · born ${fmtDob(p.dateOfBirth)}` : p.dobEstimated ? ' · age is an estimate' : ' · age not recorded'}{p.bloodGroup ? ` · ${p.bloodGroup}` : ''}</p>
          {!!p.formerNos?.length && <p className="mt-0.5 text-xs text-muted">Earlier {p.formerNos.length === 1 ? 'number' : 'numbers'}: {p.formerNos.join(', ')}</p>}
          {!!p.outstandingPaise && p.outstandingPaise > 0 && <p className="mt-1 text-sm font-semibold text-red-600">Outstanding {rupees(p.outstandingPaise)}</p>}
          {p.companyDuePaise > 0 && <p className="mt-1 text-sm text-muted">{rupees(p.companyDuePaise)} more is for their company to pay</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {can('patients:write') && <Button variant="ghost" onClick={() => setEditing(true)}><Pencil size={16} /> Edit</Button>}
          {can('patients:merge') && <Button variant="ghost" onClick={() => setJoining(true)}><Combine size={16} /> Join duplicate</Button>}
          <Button variant="ghost" disabled={card.isPending} onClick={() => card.mutate()}><IdCard size={16} /> Print ID card</Button>
          {can('billing:write') && <Button variant="ghost" onClick={() => setBilling(true)}><Receipt size={16} /> New bill</Button>}
          {can('appointments:write') && <Button onClick={() => setBooking(true)}><CalendarPlus size={16} /> Book appointment</Button>}
        </div>
      </div>
      <Problem error={card.error ?? prefs.error} />
      <DuplicateBanner patient={p} />

      {tab !== 'record' && <PatientAllergies patientId={p.id} canEdit={can('vitals:write')} />}

      <div className="grid gap-4 md:grid-cols-2">
        {can('cards:read') && <div className="rounded-2xl bg-surface p-5 ring-1 ring-line">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Health card</p>
          {cov ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
              <span className="text-lg font-bold tracking-wide">{cov.cardNo}</span>
              <span className="text-muted">{cov.planName}</span>
              {cov.subscriptionId ? (
                <>
                  <span>Valid till <b>{fmtDate(cov.endsAt)}</b></span>
                  <span><b className="text-brand-700">{cov.remaining.inPerson}</b>/{cov.limits.inPerson} in person left</span>
                  <span><b className="text-brand-700">{cov.remaining.tele}</b>/{cov.limits.tele} tele left</span>
                </>
              ) : <span className="font-semibold text-red-600">Plan expired</span>}
            </div>
          ) : <p className="mt-2 text-sm text-muted">No health card. {can('cards:write') ? 'Issue one from the Health cards page.' : 'The front desk can issue one.'}</p>}
        </div>}

        {p.abhaStatus !== undefined && <div className="rounded-2xl bg-surface p-5 ring-1 ring-line">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">ABHA (health ID)</p>
            {can('patients:write') && <button onClick={() => setAbhaOpen(true)} className="text-xs font-semibold text-brand-700 hover:underline">{p.abhaNumber || p.abhaAddress ? 'Change' : 'Record ABHA'}</button>}
          </div>
          {p.abhaNumber || p.abhaAddress ? (
            <div className="mt-2 space-y-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">{p.abhaNumber && <span className="text-lg font-bold tracking-wide">{formatAbha(p.abhaNumber)}</span>}<AbhaStatus status={p.abhaStatus} /></div>
              {p.abhaAddress && <p className="text-muted">{p.abhaAddress}</p>}
            </div>
          ) : <p className="mt-2 text-sm text-muted">None recorded.</p>}
        </div>}
      </div>

      {p.phone && can('patients:write') && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl p-4 text-sm ring-1 ring-line">
          <span className="font-semibold">Messages</span>
          <div className="flex items-center gap-2">Language
            <span className="w-36"><Select value={p.language as 'en' | 'hi'} onChange={(v) => prefs.mutate({ language: v })} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]} className="!py-1.5" /></span>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!p.reminderOptOut} onChange={(e) => prefs.mutate({ reminderOptOut: !e.target.checked })} /> Send reminders</label>
        </div>
      )}
      {can('patients:write') && <AppAccess patientId={p.id} name={p.fullName} />}

      <div>
        {tabs.length > 0 && <div className="mb-4 flex max-w-full overflow-x-auto rounded-full bg-surface p-1 ring-1 ring-line sm:w-fit">
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={clsx('whitespace-nowrap rounded-full px-5 py-2 text-sm font-medium', tab === k ? 'bg-white text-brand-700 shadow-sm' : 'text-muted')}>{label}</button>
          ))}
        </div>}
        {tab === 'record' ? (
          <PatientRecord patientId={p.id} />
        ) : tab === 'packages' ? <PatientPackages patientId={p.id} /> : tab === 'insurance' ? <Policies patientId={p.id} /> : tab === 'visits' ? <AppointmentsTable rows={p.appointments} dates /> : tab === 'bills' && (
          <div className="overflow-x-auto rounded-2xl ring-1 ring-line">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-surface text-xs font-semibold"><tr>{['Bill', 'Date', 'Total', 'Paid', 'Due', 'Status'].map((h) => <th key={h} className="px-4 py-3.5">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {p.invoices.map((i) => (
                  <tr key={i.id} className="cursor-pointer hover:bg-surface/60" onClick={() => setOpen(i.id)}>
                    <td className="px-4 py-3.5 font-semibold"><button className="outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpen(i.id) }}>{i.invoiceNo}</button></td><td className="px-4 py-3.5 text-muted">{fmtDate(i.createdAt)}</td>
                    <td className="px-4 py-3.5">{rupees(i.totalPaise)}</td><td className="px-4 py-3.5 text-muted">{rupees(i.paidPaise)}</td><td className="px-4 py-3.5 font-semibold">{dueOf(i) > 0 ? rupees(dueOf(i)) : '-'}</td>
                    <td className="px-4 py-3.5"><span className={`rounded-full px-3 py-1 text-xs font-semibold ${BILL_STATUS[i.status].cls}`}>{BILL_STATUS[i.status].label}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {p.invoices.length === 0 && <p className="py-10 text-center text-sm text-muted">No bills yet.</p>}
          </div>
        )}
      </div>
      {booking && <NewAppointmentModal initialPatient={p} onClose={() => setBooking(false)} />}
      {billing && <NewInvoiceModal initialPatient={p} onClose={() => setBilling(false)} onCreated={(i) => { setBilling(false); setOpen(i) }} />}
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
      {editing && <EditPatientModal patient={p} onClose={() => setEditing(false)} />}
      {joining && <MergeModal patient={p} onClose={() => setJoining(false)} />}
      {abhaOpen && <AbhaModal patient={p} onClose={() => setAbhaOpen(false)} />}
    </div>
  )
}
