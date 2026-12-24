import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, FileText, HeartPulse, ReceiptText } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../auth'
import ButtonLink from '../../components/ButtonLink'
import { RunningCharges } from '../../components/Charges'
import LabAlerts from '../../components/LabAlerts'
import PatientPackages from '../../components/PatientPackages'
import PatientRecord from '../../components/PatientRecord'
import { AllergyLine } from '../../components/Safety'
import Diagnoses from '../../components/Diagnoses'
import ScanAlerts from '../../components/ScanAlerts'
import PatientScans from '../../components/ScanOrder'
import Select from '../../components/Select'
import { Load, Pill, Problem, Tabs } from '../../components/States'
import { Button, Fact, Field, inputCls, Modal, PageHeader, RowMenu, toast } from '../../components/ui'
import { api, openFile } from '../../lib/api'
import { ageText, fmtDate, fmtTime, rupees } from '../../lib/format'
import type { PatientRow } from '../../lib/types'
import NewClaim from '../insurance/NewClaim'
import OnStay from '../modules/OnStay'
import AccountPanel, { FinalBillModal } from './Account'
import { dayNo, dr, dueText, DUE_TONE, how, inWords, LEVEL, minutesFrom, post, refreshStay, ScoreBox, vitalsLine, when, type Adm } from './care'
import Discharge, { outcomeName } from './Discharge'
import Fluids from './Fluids'
import Handover from './Handover'
import Medicines, { GiveModal, type OrderRow, type ToGive } from './Medicines'
import Notes from './Notes'
import Observations, { AlertBar, ReadingsModal, useObservations } from './Observations'

interface Ward { id: string; name: string; dailyRatePaise: number; active: boolean; beds: { id: string; code: string; status: string; active: boolean }[] }

function TransferModal({ a, onClose }: { a: Adm; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['ipd', 'overview-pick'], queryFn: () => api<{ wards: Ward[] }>('/ipd/overview') })
  const [bedId, setBedId] = useState(''), [reason, setReason] = useState('')
  const opts = (q.data?.wards ?? []).filter((w) => w.active).flatMap((w) => w.beds.filter((b) => b.active && b.status === 'AVAILABLE').map((b) => ({ value: b.id, label: `${w.name}, bed ${b.code}`, hint: `${rupees(w.dailyRatePaise)} a day` })))
  const go = useMutation({ mutationFn: () => post(`/ipd/admissions/${a.id}/transfer`, { bedId, reason }), onSuccess: () => { refreshStay(qc); toast(`Moved to ${opts.find((o) => o.value === bedId)?.label ?? 'the new bed'}. The old bed is waiting to be cleaned`); onClose() }, onError: () => void q.refetch() })
  const ready = !!bedId && reason.trim().length >= 3 && !go.isPending
  return (
    <Modal title={`Move ${a.patient.fullName} to another bed`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) go.mutate() }}>
        {a.bed && <p className="text-sm text-muted">Now in {a.bed.ward}, bed {a.bed.code}. The new bed's price counts from today.</p>}
        <Field label="New bed" group><Select value={bedId} onChange={setBedId} ariaLabel="New bed" placeholder={q.data && !opts.length ? 'No bed is free' : 'Choose a free bed'} options={opts} /></Field>
        <Field label="Reason"><input className={inputCls} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Needs closer watching" /></Field>
        <Problem error={go.error ?? q.error} />
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready}>{go.isPending ? 'Moving…' : 'Move patient'}</Button></div>
      </form>
    </Modal>
  )
}

const Card = ({ title, go, children }: { title: string; go?: { label: string; open: () => void }; children: React.ReactNode }) => (
  <section className="rounded-2xl p-4 text-sm ring-1 ring-line"><div className="mb-2 flex items-center gap-3"><h2 className="mr-auto font-semibold">{title}</h2>{go && <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={go.open}>{go.label}</button>}</div>{children}</section>
)

type Tab = 'overview' | 'observations' | 'medicines' | 'fluids' | 'notes' | 'handover' | 'discharge' | 'record'
/** What the patient came in with, and what it turned out to be, with their codes: medical records codes the stay by the final one. */
function CodedDiagnoses({ id, open }: { id: string; open: boolean }) {
  const { can, hasFeature, isReadOnly } = useAuth(), [stage, setStage] = useState<'PROVISIONAL' | 'FINAL'>(open ? 'PROVISIONAL' : 'FINAL')
  if (!hasFeature('records') && !isReadOnly('records')) return null
  return (
    <Card title="Coded diagnoses">
      <div className="mb-3 flex gap-2" role="group" aria-label="Which diagnoses">{([['PROVISIONAL', 'On admission'], ['FINAL', 'Final']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={stage === k} onClick={() => setStage(k)} className={clsx('min-h-9 rounded-lg px-3 text-sm outline-none ring-1 focus-visible:ring-4 focus-visible:ring-brand-200', stage === k ? 'bg-brand-700 font-semibold text-white ring-brand-700' : 'bg-white ring-line hover:bg-surface')}>{l}</button>)}</div>
      <Diagnoses key={stage} path={`/ipd/admissions/${id}/diagnoses`} stage={stage} title={stage === 'FINAL' ? 'Final diagnosis' : 'Diagnosis on admission'} canEdit={hasFeature('records') && can('clinical:write', 'records:code')} />
    </Card>
  )
}

export default function AdmissionDetail() {
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: ['ipd', 'admission', id], queryFn: () => api<Adm>(`/ipd/admissions/${id}`), refetchInterval: 60_000 })
  return q.data ? <Stay a={q.data} /> : <Load q={q} what="This stay" />
}

function Stay({ a }: { a: Adm }) {
  const { can, canStart } = useAuth(), [params, setParams] = useSearchParams()
  const [mode, setMode] = useState<null | 'transfer' | 'bill' | 'claim' | 'readings'>(null), [giving, setGiving] = useState<ToGive | null>(null)
  const open = a.status === 'ADMITTED', clinical = a.may.readNotes
  const obs = useObservations(a.id, 3, clinical), chart = useQuery({ queryKey: ['ipd', 'medicines', a.id, null], queryFn: () => api<{ orders: OrderRow[]; may: { give: boolean } }>(`/ipd/admissions/${a.id}/medicines`), enabled: clinical, refetchInterval: 60_000 })
  const pdf = useMutation({ mutationFn: () => openFile(`/ipd/admissions/${a.id}/summary.pdf`) })
  const w = obs.data?.watch, latest = w?.latest, due = open ? (chart.data?.orders ?? []).flatMap((o) => o.slots.filter((s) => s.state === 'DUE' || s.state === 'LATE').map((s) => ({ o, s }))).sort((x, y) => x.s.dueAt.localeCompare(y.s.dueAt)) : []
  const tabs = ([['overview', 'Overview'], ['observations', 'Observations'], ['medicines', 'Medicines'], ['fluids', 'Fluids'], ['notes', 'Notes'], ['handover', 'Handover'], ['discharge', 'Discharge'], ['record', 'Medical record']] as [Tab, string][]).map(([key, label]) => ({ key, label, ...(key === 'medicines' && due.length ? { count: due.length, alert: true } : {}) }))
  const asked = params.get('tab') as Tab | null, tab: Tab = clinical && tabs.some((t) => t.key === asked) ? asked! : 'overview'
  const setTab = (t: Tab) => { setParams(t === 'overview' ? {} : { tab: t }, { replace: true }) }
  const age = ageText(a.patient), sex = a.patient.gender ? a.patient.gender.toLowerCase() : null
  const lastNote = a.notes.find((n) => n.kind !== 'VITALS')
  return (
    <div className="pb-6">
      <PageHeader back={<Link to="/ipd" className="inline-flex items-center gap-1.5 hover:text-ink"><ArrowLeft size={15} /> Inpatients</Link>}
        title={<>{a.patient.fullName} <Pill className={open ? 'bg-sky-100 text-sky-800' : 'bg-surface text-muted ring-1 ring-line'}>{open ? `Day ${dayNo(a.admittedAt)}` : `${outcomeName(a.dischargeType) || 'Discharged'}, ${fmtDate(a.dischargedAt)}`}</Pill></>}
        sub={[[age, sex].filter(Boolean).join(', '), a.patient.patientNo, a.admissionNo].filter(Boolean).join(' · ')}>
        {a.intensive && can('icu:read') && clinical && <ButtonLink to={`/icu/${a.id}`} variant="ghost">Intensive care chart</ButtonLink>}
        {open && a.may.nursingNotes && <Button onClick={() => setMode('readings')}><HeartPulse size={16} /> Record observations</Button>}
        {!open && a.may.summaryPdf && tab !== 'discharge' && <Button variant="ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><FileText size={15} /> {pdf.isPending ? 'Opening…' : 'Discharge summary'}</Button>}
        {!open && a.invoiceId && can('billing:read') && <Link to={`/billing?invoice=${a.invoiceId}`} className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold ring-1 ring-line hover:bg-surface"><ReceiptText size={15} /> Final bill</Link>}
        <RowMenu label="More actions" items={[open && can('ipd:write') && { label: 'Move to another bed', onSelect: () => setMode('transfer') }, open && can('ipd:discharge') && clinical && { label: 'Prepare the discharge', onSelect: () => setTab('discharge') }, can('insurance:write') && canStart('insurance') && { label: 'Start an insurance claim', onSelect: () => setMode('claim') }]} />
      </PageHeader>
      <div className="space-y-4">
        <Problem error={pdf.error} />
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-surface px-4 py-3 md:grid-cols-4"><Fact label="Bed">{a.bed ? `${a.bed.ward}, ${a.bed.code}` : 'None'}</Fact><Fact label="Doctor">{dr(a.doctorName)}</Fact><Fact label="Admitted">{fmtDate(a.admittedAt)}, {fmtTime(a.admittedAt)}</Fact>{open ? <Fact label="Expected to leave">{a.expectedDischargeOn ? fmtDate(a.expectedDischargeOn) : 'Not set'}</Fact> : <Fact label="Left">{a.dischargedAt ? `${fmtDate(a.dischargedAt)}, ${fmtTime(a.dischargedAt)}` : '-'}</Fact>}</dl>
        <AllergyLine className="text-sm" status={a.patient.allergyStatus} allergies={a.patient.allergies} />
        <OnStay admissionId={a.id} patient={a.patient} open={open} />
        {open && w?.alert && <AlertBar a={a} alert={w.alert} points={latest?.score?.points} />}
        {clinical && obs.error && !obs.data && <Problem error={obs.error} retry={() => void obs.refetch()} />}
        {can('lab:read') && <LabAlerts patientId={a.patient.id} />}
        <ScanAlerts patientId={a.patient.id} />
        {clinical && <Tabs value={tab} onChange={setTab} tabs={tabs} />}
        {tab === 'observations' && <Observations a={a} />}
        {tab === 'medicines' && <Medicines a={a} />}
        {tab === 'fluids' && <Fluids a={a} />}
        {tab === 'notes' && <Notes a={a} />}
        {tab === 'handover' && <Handover a={a} />}
        {tab === 'discharge' && <Discharge a={a} openAccount={() => setTab('overview')} onBill={() => setMode('bill')} />}
        {tab === 'record' && <PatientRecord patientId={a.patient.id} />}
        {tab === 'overview' && (
          <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
            <div className="space-y-4">
              <Card title="Why admitted"><p>{a.reason}</p>{a.provisionalDiagnosis && <p className="mt-1 text-muted">Provisional diagnosis: {a.provisionalDiagnosis}</p>}{a.summary && <p className="mt-1 font-medium">Final diagnosis: {a.summary.diagnosis}</p>}{a.emergency && can('er:read') && <p className="mt-2"><Link className="font-semibold text-brand-700 hover:underline" to={`/emergency?visit=${a.emergency.id}`}>Came through emergency, {a.emergency.arrivalNo}</Link></p>}</Card>
              {clinical && <Card title="Observations" go={{ label: 'Trend and all readings', open: () => setTab('observations') }}>
                {!w ? <Load q={obs} what="The observations" /> : <div className="flex items-center gap-4"><ScoreBox score={latest?.score} size="lg" /><div className="min-w-0"><p className="font-semibold">{!latest ? 'No observations yet' : latest.score && latest.score.total !== null ? LEVEL[latest.score.level] : 'Last readings'}</p>{latest && <p className="text-muted">{when(latest.at)}: {vitalsLine(latest.vitals)}</p>}{open && <p className={DUE_TONE[w.due.state]}>{dueText(w.due)}</p>}</div></div>}
              </Card>}
              {clinical && open && <Card title="Medicines due now" go={{ label: 'Whole chart', open: () => setTab('medicines') }}>
                {!chart.data ? <Load q={chart} what="The medicine chart" /> : !due.length ? <p className="text-muted">{chart.data.orders.some((o) => o.active) ? 'Nothing is due at this moment.' : 'No medicines are ordered.'}</p> : (
                  <ul className="divide-y divide-line">{due.map(({ o, s }) => <li key={`${o.id}-${s.dueAt}`} className="flex flex-wrap items-center gap-3 py-2 first:pt-0 last:pb-0"><span className={clsx('w-20 shrink-0 font-semibold tabular-nums', s.state === 'LATE' ? 'text-red-700' : 'text-amber-800')}>{fmtTime(s.dueAt)}</span><span className="min-w-0 flex-1"><b>{o.name}</b> {o.dose}, {how(o.route)}{s.state === 'LATE' && <span className="text-red-700"> · {inWords(minutesFrom(s.dueAt))} late</span>}</span>{chart.data.may.give && <Button size="sm" variant="ghost" onClick={() => setGiving({ orderId: o.id, name: o.name, dose: o.dose, route: o.route, instructions: o.instructions, secondCheck: o.secondCheck, dueAt: s.dueAt })}>Give</Button>}</li>)}</ul>)}
              </Card>}
              {clinical && <Card title="Latest note" go={{ label: 'All notes', open: () => setTab('notes') }}>{lastNote ? <><p className="line-clamp-6 whitespace-pre-wrap">{lastNote.text}</p><p className="mt-1 text-xs text-muted">{lastNote.author}, {when(lastNote.recordedAt)}</p></> : <p className="text-muted">Nothing written yet.</p>}</Card>}
              {clinical && <CodedDiagnoses id={a.id} open={open} />}
              <PatientScans patient={{ id: a.patient.id, fullName: a.patient.fullName }} from={{ admissionId: a.id }} canOrder={open} only={(x) => x.admissionId === a.id} />
            </div>
            <aside className="space-y-4">
              {can('billing:read') ? <AccountPanel stay={a} /> : <RunningCharges admissionId={a.id} open={open} />}
              {can('billing:read') && <section className="rounded-2xl p-4 ring-1 ring-line"><PatientPackages patientId={a.patient.id} admissionId={a.id} /></section>}
              {a.stays.length > 1 && <Card title="Beds during this stay"><ul className="space-y-1.5">{a.stays.map((s) => <li key={s.id} className="flex justify-between gap-3"><span>{s.ward}, {s.bed}</span><span className="text-right text-muted">{when(s.fromAt)}{s.toAt ? ` to ${when(s.toAt)}` : ', now'}</span></li>)}</ul></Card>}
            </aside>
          </div>
        )}
      </div>
      {mode === 'readings' && <ReadingsModal a={a} plan={w?.plan ?? null} onClose={() => setMode(null)} />}
      {giving && <GiveModal who={a.patient.fullName} bed={a.bed?.code} allergies={{ status: a.patient.allergyStatus, list: a.patient.allergies }} t={giving} onClose={() => setGiving(null)} />}
      {mode === 'claim' && <NewClaim initialPatient={a.patient as unknown as PatientRow} admissionId={a.id} onClose={() => setMode(null)} />}
      {mode === 'transfer' && <TransferModal a={a} onClose={() => setMode(null)} />}
      {mode === 'bill' && <FinalBillModal stay={a} onClose={() => setMode(null)} />}
    </div>
  )
}
