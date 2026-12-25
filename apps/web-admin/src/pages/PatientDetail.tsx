import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarPlus, Combine, IdCard, Pencil, Receipt, Star, UserCheck } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth'
import AppointmentsTable from '../components/AppointmentsTable'
import { ArrivalModal } from '../components/Arrival'
import PatientAllergies from '../components/AllergyEditor'
import AbdmLinks from '../components/AbdmLinks'
import AbhaModal from '../components/AbhaModal'
import AppAccess from '../components/AppAccess'
import AbhaStatus, { formatAbha } from '../components/AbhaStatus'
import InvoiceModal, { BILL_STATUS } from '../components/InvoiceModal'
import NewAppointmentModal from '../components/NewAppointmentModal'
import Select from '../components/Select'
import WhatsappAgreement from '../components/WhatsappAgreement'
import NewInvoiceModal from '../components/NewInvoiceModal'
import PatientRecord from '../components/PatientRecord'
import EditPatientModal from '../components/EditPatientModal'
import { DuplicateBanner, MergeModal } from '../components/MergePatients'
import { Empty, Load, LoadError, Loading, Pill, Problem, Tabs } from '../components/States'
import ButtonLink from '../components/ButtonLink'
import PatientPackages from '../components/PatientPackages'
import Policies from '../components/Policies'
import { useAsk } from '../components/Ask'
import { Avatar, Button, RowMenu, rowCls, Table, toast } from '../components/ui'
import { api, printPdf } from '../lib/api'
import { ageText, fmtDate, fmtDob, rupees } from '../lib/format'
import { dueOf } from '../lib/money'
import { usePaged } from '../lib/paged'
import { GENDER } from '../lib/patient'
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
  /** How many there are in all; `appointments` and `invoices` carry only the newest. */
  visitsTotal: number
  billsTotal: number
  /** On top of that, what companies owe on this patient's bills. */
  companyDuePaise: number
  sees: { visits: boolean; bills: boolean }
  /** This record was a duplicate and was joined into another one. Only its name and number come back. */
  mergedInto?: { id: string; patientNo: string; fullName: string }
}


function Visits({ patientId }: { patientId: string }) {
  const list = usePaged<AppointmentRow>(['patient', patientId, 'visits'], `/patients/${patientId}/visits`)
  if (!list.rows) return <Load q={list} what="The visits" />
  return <><AppointmentsTable rows={list.rows} dates />{list.pager}</>
}

function Bills({ patientId, onOpen }: { patientId: string; onOpen: (id: string) => void }) {
  const list = usePaged<Omit<InvoiceRow, 'patient'>>(['patient', patientId, 'bills'], `/patients/${patientId}/bills`)
  if (!list.rows) return <Load q={list} what="The bills" />
  return (
    <>
      <Table label="Bills" minWidth={560} head={['Bill', 'Date', { label: 'Total', right: true }, { label: 'Paid', right: true }, { label: 'Due', right: true }, 'Status']} empty={list.total === 0 && <Empty>No bill has been made for this patient.</Empty>}>
        {list.rows.map((i) => (
          <tr key={i.id} className={rowCls} onClick={() => onOpen(i.id)}>
            <td><button type="button" className="rounded font-semibold outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200" onClick={(e) => { e.stopPropagation(); onOpen(i.id) }}>{i.invoiceNo}</button></td><td className="text-muted">{fmtDate(i.createdAt)}</td>
            <td className="text-right tabular-nums">{rupees(i.totalPaise)}</td><td className="text-right tabular-nums text-muted">{rupees(i.paidPaise)}</td><td className="text-right font-semibold tabular-nums">{dueOf(i) > 0 ? rupees(dueOf(i)) : '-'}</td>
            <td><Pill className={BILL_STATUS[i.status].cls}>{BILL_STATUS[i.status].label}</Pill></td>
          </tr>
        ))}
      </Table>
      {list.pager}
    </>
  )
}

export default function PatientDetail() {
  const { id } = useParams()
  const { can, canStart, hasFeature, isReadOnly } = useAuth()
  const clinical = can('clinical:read'), ask = useAsk()
  const [chosen, setTab] = useState<'visits' | 'bills' | 'packages' | 'insurance' | 'record' | null>(null)
  const [booking, setBooking] = useState(false), [arriving, setArriving] = useState(false)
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
      <ButtonLink to={`/patients/${p.mergedInto.id}`}>Open {p.mergedInto.patientNo}</ButtonLink>
    </div>
  )
  const age = ageText(p)
  const tabs: { key: NonNullable<typeof chosen>; label: string; count?: number }[] = [
    ...(p.sees.visits ? [{ key: 'visits' as const, label: 'Visits', count: p.visitsTotal }] : []), ...(p.sees.bills ? [{ key: 'bills' as const, label: 'Bills', count: p.billsTotal }] : []), ...(can('billing:read') ? [{ key: 'packages' as const, label: 'Packages' }] : []),
    ...(can('insurance:read') && (hasFeature('insurance') || isReadOnly('insurance')) ? [{ key: 'insurance' as const, label: 'Insurance' }] : []), ...(clinical ? [{ key: 'record' as const, label: 'Medical record' }] : []),
  ]
  const tab = tabs.some((t) => t.key === chosen) ? chosen : tabs[0]?.key
  const cov = p.coverage
  // For whoever sees patients: the visit that is going on now matters more than starting another.
  const here = can('clinical:write') ? p.appointments.find((a) => a.status === 'IN_PROGRESS' || a.status === 'CHECKED_IN') : undefined

  return (
    <div className="space-y-5 pb-6">
      <Link to="/patients" className="inline-flex items-center gap-1 rounded text-sm font-medium text-muted outline-none hover:text-ink focus-visible:ring-4 focus-visible:ring-brand-200"><ArrowLeft size={16} /> All patients</Link>

      <div className="flex flex-wrap items-center gap-5 rounded-2xl border border-line bg-white p-5 shadow-sm">
        <Avatar name={p.fullName} className="size-14 text-lg" />
        <div className="min-w-60 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{p.fullName}</h1>
          <p className="mt-1 text-sm text-muted">{[p.patientNo, p.phone, p.gender ? GENDER[p.gender] : null, age ? `${age.replace('~', 'about ')}${p.dateOfBirth && !p.dobEstimated ? `, born ${fmtDob(p.dateOfBirth)}` : ''}` : 'age not recorded', p.bloodGroup ? `blood group ${p.bloodGroup}` : null].filter(Boolean).join(' · ')}</p>
          {!!p.formerNos?.length && <p className="mt-0.5 text-xs text-muted">Earlier {p.formerNos.length === 1 ? 'number' : 'numbers'}: {p.formerNos.join(', ')}</p>}
          {!!p.outstandingPaise && p.outstandingPaise > 0 && <p className="mt-1 text-sm font-semibold text-amber-700">{rupees(p.outstandingPaise)} still to be paid</p>}
          {can('cards:read') && cov?.subscriptionId && <p className="mt-1 text-sm text-muted">Health card: {cov.remaining.inPerson} of {cov.limits.inPerson} visits left, until {fmtDate(cov.endsAt)}</p>}
          {p.companyDuePaise > 0 && <p className="mt-1 text-sm text-muted">{rupees(p.companyDuePaise)} more is for their company to pay</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('billing:write') && <Button variant="ghost" onClick={() => setBilling(true)}><Receipt size={16} /> New bill</Button>}
          {can('appointments:write') && <Button variant="ghost" disabled={!canStart()} onClick={() => setBooking(true)}><CalendarPlus size={16} /> Book</Button>}
          {here && <ButtonLink to={`/consult/${here.id}`}>Open the visit</ButtonLink>}
          {can('appointments:write') && !here && <Button disabled={!canStart()} onClick={() => setArriving(true)}><UserCheck size={16} /> Check in</Button>}
          <RowMenu label={`More for ${p.fullName}`} items={[
            can('patients:write') && { label: 'Correct their details', icon: <Pencil size={16} />, onSelect: () => setEditing(true) },
            { label: 'Print the patient card', icon: <IdCard size={16} />, disabled: card.isPending, onSelect: () => card.mutate() },
            can('messages:write') && hasFeature('feedback') && !!p.phone && { label: 'Ask for feedback', icon: <Star size={16} />, onSelect: () => void ask({ title: `Ask ${p.fullName} how it went?`, body: `A text with a link goes to ${p.phone}. They can give a mark and write a comment.`, yes: 'Send the link', run: () => api('/feedback/requests', { method: 'POST', body: JSON.stringify({ patientId: p.id }) }) }).then((v) => v !== null && toast('The link is on its way')) },
            can('patients:merge') && { label: 'Join a duplicate record', icon: <Combine size={16} />, onSelect: () => setJoining(true) },
          ]} />
        </div>
      </div>
      <Problem error={card.error ?? prefs.error} />
      <DuplicateBanner patient={p} />

      {tab !== 'record' && <PatientAllergies patientId={p.id} canEdit={can('vitals:write')} />}

      <div>
        {tabs.length > 0 && tab && <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={tabs} /></div>}
        {tab === 'record' ? (
          <PatientRecord patientId={p.id} />
        ) : tab === 'packages' ? <PatientPackages patientId={p.id} /> : tab === 'insurance' ? <Policies patientId={p.id} /> : tab === 'visits' ? <Visits patientId={p.id} /> : tab === 'bills' && <Bills patientId={p.id} onOpen={setOpen} />}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {can('cards:read') && <div className="rounded-2xl border border-line bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Health card</h2>
          {cov ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
              <span className="text-lg font-bold tracking-wide">{cov.cardNo}</span>
              <span className="text-muted">{cov.planName}</span>
              {cov.subscriptionId ? (
                <>
                  <span>Valid until <b>{fmtDate(cov.endsAt)}</b></span>
                  <span><b>{cov.remaining.inPerson}</b> of {cov.limits.inPerson} visits left</span>
                  <span><b>{cov.remaining.tele}</b> of {cov.limits.tele} video visits left</span>
                </>
              ) : <span className="font-semibold text-amber-700">The plan has ended</span>}
            </div>
          ) : <p className="mt-2 text-sm text-muted">No health card. {can('cards:write') ? 'Issue one from the Health cards page.' : 'The front desk can issue one.'}</p>}
        </div>}

        {p.abhaStatus !== undefined && <div className="rounded-2xl border border-line bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">ABHA number</h2>
            {can('patients:write') && <button onClick={() => setAbhaOpen(true)} className="text-xs font-semibold text-brand-700 hover:underline">{p.abhaNumber || p.abhaAddress ? 'Change' : 'Record ABHA'}</button>}
          </div>
          {p.abhaNumber || p.abhaAddress ? (
            <div className="mt-2 space-y-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">{p.abhaNumber && <span className="text-lg font-bold tracking-wide">{formatAbha(p.abhaNumber)}</span>}<AbhaStatus status={p.abhaStatus} /></div>
              {p.abhaAddress && <p className="text-muted">{p.abhaAddress}</p>}
              {hasFeature('abdm') && p.abhaStatus !== 'UNVERIFIED' && <AbdmLinks patientId={p.id} />}
            </div>
          ) : <p className="mt-2 text-sm text-muted">None recorded.</p>}
        </div>}
      </div>

      {p.phone && can('patients:write') && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl border border-line bg-white px-5 py-3 text-sm shadow-sm">
          <span className="font-semibold">Messages</span>
          <div className="flex items-center gap-2">Language
            <span className="w-36"><Select ariaLabel="Language for messages" value={p.language as 'en' | 'hi'} onChange={(v) => prefs.mutate({ language: v })} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]} className="!py-1.5" /></span>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-brand-700" disabled={prefs.isPending} checked={!p.reminderOptOut} onChange={(e) => prefs.mutate({ reminderOptOut: !e.target.checked })} /> Send reminders</label>
          {hasFeature('messaging') && <WhatsappAgreement patientId={p.id} />}
        </div>
      )}
      {can('patients:write') && <AppAccess patientId={p.id} name={p.fullName} />}
      {arriving && <ArrivalModal who={{ kind: 'known', patientId: p.id }} onClose={() => { setArriving(false); void qc.invalidateQueries({ queryKey: ['patient', id] }) }} />}
      {booking && <NewAppointmentModal initialPatient={p} onClose={() => setBooking(false)} />}
      {billing && <NewInvoiceModal initialPatient={p} onClose={() => setBilling(false)} onCreated={(i) => { setBilling(false); setOpen(i) }} />}
      {open && <InvoiceModal invoiceId={open} onClose={() => setOpen(null)} />}
      {editing && <EditPatientModal patient={p} onClose={() => setEditing(false)} />}
      {joining && <MergeModal patient={p} onClose={() => setJoining(false)} />}
      {abhaOpen && <AbhaModal patient={p} onClose={() => setAbhaOpen(false)} />}
    </div>
  )
}
