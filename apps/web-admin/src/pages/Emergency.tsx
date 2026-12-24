import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { istDate } from '@hms/contracts'
import clsx from 'clsx'
import { BedDouble, CheckCircle2, ChevronRight, HeartPulse, IndianRupee, Scale, Siren, Stethoscope, UserCheck } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { useAsk } from '../components/Ask'
import { CareChargesModal, ChargeDecision, decisionBody, undecided, type CareCharges, type Decision } from '../components/Charges'
import { LoadError, Loading, Problem } from '../components/States'
import { Kpi } from '../components/charts'
import NewPatientModal from '../components/NewPatientModal'
import Diagnoses from '../components/Diagnoses'
import PatientSearch from '../components/PatientSearch'
import PatientScans from '../components/ScanOrder'
import { AllergyLine } from '../components/Safety'
import Select from '../components/Select'
import { Button, Field, inputCls, Modal } from '../components/ui'
import { api } from '../lib/api'
import { ER_INTERVENTION_PRESETS } from '../lib/ipdTemplates'
import { rupees } from '../lib/format'
import type { AllergyStatus } from '../lib/safety'
import type { PatientRow } from '../lib/types'
import { MlcForm } from './records/Mlc'

interface Visit {
  id: string
  arrivalNo: string
  patientLabel: string
  patientId: string | null
  complaint: string
  triage: number
  arrivalMode: string
  status: string
  vitals: Record<string, number> | null
  arrivedAt: string
  doctorName: string | null
  waitMinutes: number
  breached: boolean
  notes: string | null
  patient: { id: string; fullName: string; patientNo: string; allergies: string[]; allergyStatus: AllergyStatus } | null
}

interface Board {
  visits: Visit[]
  stats: {
    waiting: number
    inTreatment: number
    observation: number
    breaches: number
    arrivalsToday: number
    medianDoorToDoctorMinutes: number | null
    lwbsToday: number
  }
  targets: Record<number, number>
}

interface Ward {
  id: string
  name: string
  dailyRatePaise: number
  active: boolean
  beds: { id: string; code: string; status: string; active: boolean }[]
}

interface Doctor {
  id: string
  name: string | null
}

const LEVEL = {
  1: ['Resuscitation', 'bg-red-600 text-white border-red-700'],
  2: ['Emergent', 'bg-orange-500 text-white border-orange-600'],
  3: ['Urgent', 'bg-amber-400 text-amber-950 border-amber-500'],
  4: ['Less urgent', 'bg-sky-500 text-white border-sky-600'],
  5: ['Non-urgent', 'bg-slate-400 text-white border-slate-500'],
} as Record<number, [string, string]>

const VITALS = [
  ['pulse', 'Pulse', '/min'],
  ['systolic', 'BP sys', 'mmHg'],
  ['diastolic', 'BP dia', 'mmHg'],
  ['spo2', 'SpO₂', '%'],
  ['respRate', 'Resp', '/min'],
  ['temperatureC', 'Temp', '°C'],
  ['gcs', 'GCS', '/15'],
] as const

function RegisterModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [f, setF] = useState({ label: '', complaint: '', triage: 3, mode: 'WALK_IN' })
  const [v, setV] = useState<Record<string, string>>({})
  const reg = useMutation({
    mutationFn: () =>
      api('/er/visits', {
        method: 'POST',
        body: JSON.stringify({
          patientId: patient?.id,
          patientLabel: patient ? undefined : f.label,
          complaint: f.complaint,
          triage: f.triage,
          arrivalMode: f.mode,
          vitals: Object.fromEntries(Object.entries(v).filter(([, x]) => x).map(([k, x]) => [k, Number(x)])),
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['er'] })
      onClose()
    },
  })

  return (
    <Modal title="Register an emergency arrival" onClose={onClose} size="lg">
      <div className="space-y-4">
        <Field label="Patient (leave empty if unidentified)">
          <PatientSearch value={patient} onChange={setPatient} />
        </Field>
        {!patient && (
          <Field label="How to recognise them">
            <input className={inputCls} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Unknown man, about 40, blue shirt" />
          </Field>
        )}
        <Field label="What is wrong">
          <input className={inputCls} autoFocus value={f.complaint} onChange={(e) => setF({ ...f, complaint: e.target.value })} placeholder="Severe chest pain, road accident" />
        </Field>
        <div>
          <p className="mb-1.5 text-sm font-semibold">How urgent (1 is the sickest)</p>
          <div className="grid grid-cols-5 gap-2">
            {[1, 2, 3, 4, 5].map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setF({ ...f, triage: l })}
                className={clsx(
                  'rounded-2xl p-3 text-center text-xs font-bold border-2 transition',
                  f.triage === l ? `${LEVEL[l]![1]} ring-2 ring-slate-900 shadow-md` : 'bg-surface border-line text-slate-700 hover:bg-slate-100'
                )}
              >
                <span className="block text-xl font-black">{l}</span>
                {LEVEL[l]![0]}
              </button>
            ))}
          </div>
        </div>
        <Field label="How they came">
          <Select
            value={f.mode}
            onChange={(mode) => setF({ ...f, mode })}
            options={[
              { value: 'WALK_IN', label: 'Walk-in' },
              { value: 'AMBULANCE', label: 'Ambulance' },
              { value: 'POLICE', label: 'Brought by Police' },
              { value: 'REFERRED', label: 'Referred from another hospital' },
            ]}
          />
        </Field>
        {can('er:treat') && <div>
          <p className="mb-1 text-xs font-semibold text-muted uppercase">Readings on arrival</p>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
            {VITALS.map(([k, l, u]) => (
              <label key={k} className="text-xs font-semibold text-muted">
                {l} <span className="opacity-60">({u})</span>
                <input
                  className={`${inputCls} mt-1 !px-2 !py-2 text-center text-sm font-bold`}
                  inputMode="decimal"
                  value={v[k] ?? ''}
                  onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.]/g, '') })}
                />
              </label>
            ))}
          </div>
        </div>}
        {reg.error && <p className="text-sm text-red-600">{(reg.error as Error).message}</p>}
        <Button className="w-full font-bold" disabled={f.complaint.trim().length < 2 || (!patient && f.label.trim().length < 2) || reg.isPending} onClick={() => reg.mutate()}>
          Register arrival
        </Button>
      </div>
    </Modal>
  )
}

function ErAdmitModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const nav = useNavigate()
  const [patient, setPatient] = useState<PatientRow | null>(
    v.patient ? { id: v.patient.id, fullName: v.patient.fullName, patientNo: v.patient.patientNo, phone: null, dateOfBirth: null, gender: null, createdAt: '' } : null
  )
  const [bedId, setBedId] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [provisional, setProvisional] = useState(v.complaint)
  const [expected, setExpected] = useState('')
  const [admittedAdmId, setAdmittedAdmId] = useState<string | null>(null)
  const [registering, setRegistering] = useState(false)

  const wardsQuery = useQuery({ queryKey: ['ipd', 'overview-admit'], queryFn: () => api<{ wards: Ward[] }>('/ipd/overview') })
  const doctorsQuery = useQuery({ queryKey: ['doctors'], queryFn: () => api<Doctor[]>('/doctors') })

  const availableBeds = (wardsQuery.data?.wards ?? [])
    .filter((w) => w.active)
    .flatMap((w) =>
      w.beds
        .filter((b) => b.active && b.status === 'AVAILABLE')
        .map((b) => ({ value: b.id, label: `${w.name} · Bed ${b.code} (${rupees(w.dailyRatePaise)}/day)` }))
    )

  const admitToIpd = useMutation({
    mutationFn: async () => {
      const targetPatientId = patient?.id ?? v.patientId
      if (!targetPatientId) throw new Error('Patient record is required before admission to IPD')
      
      // An arrival that was unidentified gets its patient first, so the visit and the admission are about the same person.
      if (!v.patientId) await api(`/er/visits/${v.id}`, { method: 'PATCH', body: JSON.stringify({ patientId: targetPatientId }) })

      // Step 1: Create IPD Admission
      const adm = await api<{ id: string }>('/ipd/admissions', {
        method: 'POST',
        body: JSON.stringify({
          patientId: targetPatientId,
          bedId,
          doctorId,
          reason: `Admitted from Emergency: ${v.complaint}`,
          provisionalDiagnosis: provisional || undefined,
          expectedDischargeOn: expected || undefined,
        }),
      })

      // Step 2: Close ER visit as ADMITTED linking the admission
      await api(`/er/visits/${v.id}/act`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'admit',
          admissionId: adm.id,
          notes: `Transferred and admitted to Inpatient Bed`,
        }),
      })

      return adm
    },
    onSuccess: (adm) => {
      qc.invalidateQueries({ queryKey: ['er'] })
      qc.invalidateQueries({ queryKey: ['ipd'] })
      setAdmittedAdmId(adm.id)
    },
  })

  if (admittedAdmId) {
    return (
      <Modal title="Admitted to the ward" onClose={onClose}>
        <div className="space-y-4 text-center py-2">
          <div className="mx-auto grid size-14 place-items-center rounded-full bg-emerald-100 text-emerald-700">
            <CheckCircle2 size={32} />
          </div>
          <div>
            <h3 className="text-lg font-bold text-ink">{patient?.fullName ?? v.patientLabel}</h3>
            <p className="text-sm text-muted mt-1">Admitted. The emergency visit is closed and its charges have moved to the inpatient bill.</p>
          </div>
          <div className="flex gap-2 pt-2">
            <Button className="flex-1 font-bold" onClick={() => nav(`/ipd/${admittedAdmId}`)}>
              Open the care chart <ChevronRight size={16} />
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Back to emergency
            </Button>
          </div>
        </div>
      </Modal>
    )
  }

  // Registering from here links the new record to the visit; the form then carries on with it.
  if (registering) return <NewPatientModal erVisitId={v.id} onClose={() => setRegistering(false)} onCreated={(p) => { setPatient(p); qc.invalidateQueries({ queryKey: ['er'] }) }} />

  const ok = (patient?.id || v.patientId) && bedId && doctorId && provisional.trim().length >= 3

  return (
    <Modal title={`Admit ${v.patientLabel} to a ward`} onClose={onClose} size="lg">
      <div className="space-y-4">
        {!v.patientId && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">This arrival has no patient record yet</p>
            <p className="text-xs text-amber-800 mt-0.5 mb-2">Find or register the patient first, so that the visit and the stay are about the same person.</p>
            <PatientSearch value={patient} onChange={setPatient} />
            {!patient && can('patients:write') && <button type="button" className="mt-2 rounded-lg text-sm font-semibold underline hover:text-amber-950" onClick={() => setRegistering(true)}>No record yet? Register this patient</button>}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Bed">
            <Select value={bedId} onChange={setBedId} placeholder="Choose a free bed" options={availableBeds} />
          </Field>
          <Field label="Doctor in charge">
            <Select value={doctorId} onChange={setDoctorId} placeholder="Choose a doctor" options={(doctorsQuery.data ?? []).map((d) => ({ value: d.id, label: d.name ?? 'Doctor' }))} />
          </Field>
        </div>

        <Field label="Provisional diagnosis">
          <input className={inputCls} value={provisional} onChange={(e) => setProvisional(e.target.value)} placeholder="Acute coronary syndrome" />
        </Field>

        <Field label="Expected discharge (optional)">
          <input type="date" className={inputCls} value={expected} min={istDate()} onChange={(e) => setExpected(e.target.value)} />
        </Field>

        {admitToIpd.error && <p className="text-sm text-red-600">{(admitToIpd.error as Error).message}</p>}

        <Button className="w-full font-bold" disabled={!ok || admitToIpd.isPending} onClick={() => admitToIpd.mutate()}>
          {admitToIpd.isPending ? 'Admitting…' : 'Admit to this bed'}
        </Button>
      </div>
    </Modal>
  )
}

function ErTreatmentModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const qc = useQueryClient()
  const [noteText, setNoteText] = useState(v.notes ?? '')
  const [vitals, setVitals] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(v.vitals ?? {}).map(([k, val]) => [k, String(val)]))
  )
  const [triage, setTriage] = useState(v.triage)

  const save = useMutation({
    mutationFn: () =>
      api(`/er/visits/${v.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          triage,
          notes: noteText.trim() || undefined,
          vitals: Object.fromEntries(Object.entries(vitals).filter(([, x]) => x).map(([k, x]) => [k, Number(x)])),
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['er'] })
      onClose()
    },
  })

  return (
    <Modal title={`Treatment and readings: ${v.patientLabel}`} onClose={onClose} size="lg">
      <div className="space-y-4">
        <div>
          <p className="mb-1 text-xs font-semibold text-muted uppercase">Quick entries</p>
          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-1 border border-line rounded-xl bg-surface">
            {ER_INTERVENTION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setNoteText((cur) => (cur ? `${cur}\n• ${preset}` : `• ${preset}`))}
                className="rounded-lg border border-line bg-white px-2.5 py-1 text-xs text-left text-slate-700 hover:border-brand-500 hover:bg-brand-50 transition"
              >
                + {preset}
              </button>
            ))}
          </div>
        </div>

        <Field label="Treatment notes">
          <textarea
            className={`${inputCls} min-h-24`}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="What was done, medicines given, how the patient responded"
          />
        </Field>

        <div>
          <p className="mb-1 text-xs font-semibold text-muted uppercase">Readings now</p>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
            {VITALS.map(([k, l, u]) => (
              <label key={k} className="text-xs font-semibold text-muted">
                {l} <span className="opacity-60">({u})</span>
                <input
                  className={`${inputCls} mt-1 !px-2 !py-2 text-center text-sm font-bold`}
                  inputMode="decimal"
                  value={vitals[k] ?? ''}
                  onChange={(e) => setVitals({ ...vitals, [k]: e.target.value.replace(/[^\d.]/g, '') })}
                />
              </label>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-1 text-xs font-semibold text-muted uppercase">How urgent</p>
          <div className="grid grid-cols-5 gap-2">
            {[1, 2, 3, 4, 5].map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setTriage(l)}
                className={clsx(
                  'rounded-xl p-2 text-center text-xs font-bold border transition',
                  triage === l ? `${LEVEL[l]![1]} ring-2 ring-slate-900 shadow-sm` : 'bg-surface border-line text-slate-700 hover:bg-slate-100'
                )}
              >
                <span className="block text-base font-black">{l}</span>
                {LEVEL[l]![0]}
              </button>
            ))}
          </div>
        </div>

        {save.error && <p className="text-sm text-red-600">{(save.error as Error).message}</p>}

        <Button className="w-full font-bold" disabled={save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      </div>
    </Modal>
  )
}

function ErIdentifyModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const [patient, setPatient] = useState<PatientRow | null>(null)
  const [registering, setRegistering] = useState(false)
  const link = useMutation({
    mutationFn: () =>
      api(`/er/visits/${v.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ patientId: patient!.id }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['er'] })
      onClose()
    },
  })

  if (registering) return <NewPatientModal erVisitId={v.id} onClose={onClose} onCreated={() => qc.invalidateQueries({ queryKey: ['er'] })} />
  return (
    <Modal title={`Who is this: ${v.patientLabel}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-muted">Find their record to link it to this arrival.</p>
        <Field label="Patient">
          <PatientSearch value={patient} onChange={setPatient} autoFocus />
        </Field>
        {link.error && <p className="text-sm text-red-600">{(link.error as Error).message}</p>}
        <Button className="w-full font-bold" disabled={!patient || link.isPending} onClick={() => link.mutate()}>
          Link this record
        </Button>
        {can('patients:write') && <Button variant="ghost" className="w-full" onClick={() => setRegistering(true)}>No record yet? Register this patient</Button>}
      </div>
    </Modal>
  )
}

/** Whoever is at the screen records which doctor is taking the patient. A doctor's own name is already chosen. */
function StartModal({ v, onClose }: { v: Visit; onClose: () => void }) {
  const { me } = useAuth()
  const qc = useQueryClient()
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<Doctor[]>('/doctors') })
  const [doctorId, setDoctorId] = useState(me?.user.roles.includes('DOCTOR') ? me.user.id : '')
  const go = useMutation({ mutationFn: () => api(`/er/visits/${v.id}/act`, { method: 'POST', body: JSON.stringify({ action: 'see', doctorId }) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['er'] }); onClose() } })
  return (
    <Modal title={`Start treating ${v.patientLabel}`} onClose={onClose}>
      <div className="space-y-4">
        <Field label="Doctor seeing the patient"><Select value={doctorId} onChange={setDoctorId} placeholder="Choose the doctor" ariaLabel="Doctor seeing the patient" options={(doctors.data ?? []).map((d) => ({ value: d.id, label: d.name ?? 'Doctor' }))} /></Field>
        <Problem error={go.error ?? doctors.error} />
        <Button className="w-full" disabled={!doctorId || go.isPending} onClick={() => go.mutate()}>Start treatment</Button>
      </div>
    </Modal>
  )
}

const LEAVE = {
  discharge: { title: 'Send home', note: 'Advice given (optional)', yes: 'Discharge', first: 'Home after treatment' },
  refer: { title: 'Refer to another hospital', note: 'Where to, and why', yes: 'Refer', first: 'District Hospital, needs a CT scan' },
  death: { title: 'Record a death', note: 'Time and circumstances', yes: 'Record the death', first: 'Declared at 4.15 pm' },
} as const
type Leaving = keyof typeof LEAVE

/** The patient leaves emergency. Going home needs an answer about charges; being sent on or a death is never held up for one. */
function LeaveModal({ v, how, onClose }: { v: Visit; how: Leaving; onClose: () => void }) {
  const qc = useQueryClient()
  const t = LEAVE[how]
  const [notes, setNotes] = useState('')
  const [decision, setDecision] = useState<Decision>(undecided)
  const already = useQuery({ queryKey: ['care-charges', `/er/visits/${v.id}`], queryFn: () => api<CareCharges>(`/er/visits/${v.id}/charges`), enabled: how !== 'death' })
  const go = useMutation({
    mutationFn: () => api(`/er/visits/${v.id}/act`, { method: 'POST', body: JSON.stringify({ action: how, notes: notes.trim() || undefined, ...(how === 'death' ? {} : decisionBody(decision)) }) }),
    onSuccess: () => { for (const k of ['er', 'invoices', 'unbilled', 'care-charges']) void qc.invalidateQueries({ queryKey: [k] }); onClose() },
  })
  const ready = (how === 'discharge' || notes.trim().length >= 3) && (!decision.none || decision.reason.trim().length >= 3)
  return (
    <Modal title={`${t.title}: ${v.patientLabel}`} onClose={onClose} size={how === 'death' ? 'md' : 'lg'}>
      <div className="space-y-4">
        <Field label={t.note}><textarea className={inputCls} rows={2} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t.first} maxLength={1000} /></Field>
        {how !== 'death' && (already.isLoading ? <Loading>Loading the charges…</Loading> : <ChargeDecision value={decision} onChange={setDecision} already={already.data} first={['EMERGENCY', 'PROCEDURE']} hint="Registration and the doctor's fee are added by themselves, once they have a price." />)}
        {how !== 'death' && <p className="text-xs text-muted">One bill is made for the visit. It can be paid at the desk afterwards.</p>}
        <Problem error={go.error} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Go back</Button><Button disabled={!ready || go.isPending} className={how === 'death' ? '!bg-red-600 hover:!bg-red-700' : undefined} onClick={() => go.mutate()}>{go.isPending ? 'Saving…' : t.yes}</Button></div>
      </div>
    </Modal>
  )
}

export default function Emergency() {
  const { can, hasFeature } = useAuth()
  const qc = useQueryClient()
  const [reg, setReg] = useState(false)
  const [admittingVisit, setAdmittingVisit] = useState<Visit | null>(null)
  const [treatingVisit, setTreatingVisit] = useState<Visit | null>(null)
  const [identifyingVisit, setIdentifyingVisit] = useState<Visit | null>(null)
  const [starting, setStarting] = useState<Visit | null>(null)
  const [charging, setCharging] = useState<Visit | null>(null)
  const [leaving, setLeaving] = useState<{ v: Visit; how: Leaving } | null>(null)
  const [scans, setScans] = useState<Visit | null>(null), [mlc, setMlc] = useState<Visit | null>(null)
  const ask = useAsk()

  const { data: b, error, refetch } = useQuery<Board>({
    queryKey: ['er', 'board'],
    queryFn: () => api<Board>('/er/board'),
    refetchInterval: 10_000,
  })

  const act = useMutation({
    mutationFn: ({ id, action, notes }: { id: string; action: string; notes?: string }) =>
      api(`/er/visits/${id}/act`, { method: 'POST', body: JSON.stringify({ action, notes }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['er'] }),
    onError: (e) => void ask({ title: 'That did not work', body: (e as Error).message, yes: 'All right' }),
  })

  if (!b) return error ? <LoadError error={error} retry={() => void refetch()} what="The emergency board" /> : <Loading />
  const w = can('er:write'), treats = can('er:treat'), decides = treats && can('clinical:write'), admits = w && can('ipd:write') && hasFeature('ipd')

  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h1 className="text-2xl font-bold tracking-tight">Emergency</h1>
          <p className="text-sm text-muted">Sickest first. Updates by itself every 10 seconds.</p>
        </div>
        {w && (
          <Button onClick={() => setReg(true)} className="bg-red-600 hover:bg-red-700 text-white font-bold shadow-sm">
            <Siren size={16} /> New arrival
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Waiting for a doctor" value={b.stats.waiting} tone={b.stats.breaches ? 'alert' : 'plain'} sub={b.stats.breaches ? `${b.stats.breaches} waited too long` : undefined} />
        <Kpi label="In treatment" value={b.stats.inTreatment} tone="plain" />
        <Kpi label="Observation" value={b.stats.observation} tone="plain" />
        <Kpi label="Arrivals today" value={b.stats.arrivalsToday} sub={`${b.stats.lwbsToday} left unseen`} />
        <Kpi label="Usual wait for a doctor" value={b.stats.medianDoorToDoctorMinutes !== null ? `${b.stats.medianDoorToDoctorMinutes} min` : '-'} tone="good" />
      </div>

      {b.visits.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-line bg-surface p-12 text-center">
          <Siren className="size-10 text-muted mx-auto mb-2 opacity-50" />
          <p className="font-semibold text-slate-700">Nobody in emergency</p>
          <p className="text-xs text-muted mt-0.5">New arrivals appear here, sickest first.</p>
        </div>
      ) : (
        <ul className="space-y-3 px-1 py-0.5">
          {b.visits.map((v) => {
            const isCrit = v.triage === 1
            return (
              <li
                key={v.id}
                className={clsx(
                  'flex flex-wrap items-start gap-4 rounded-3xl p-5 ring-2 transition',
                  isCrit
                    ? 'border-2 border-red-500 bg-red-50/70 ring-red-400 shadow-lg shadow-red-100'
                    : v.breached
                      ? 'bg-amber-50/70 ring-amber-300'
                      : 'bg-white ring-line shadow-xs'
                )}
              >
                <div
                  className={clsx(
                    'grid size-16 shrink-0 place-items-center rounded-2xl text-3xl font-black border-2 shadow-sm',
                    LEVEL[v.triage]![1]
                  )}
                  title={`Level ${v.triage}: ${LEVEL[v.triage]![0]}`}
                >
                  {v.triage}
                </div>

                <div className="min-w-0 flex-1 text-sm space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-base font-bold text-ink">{v.patientLabel}</p>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-mono font-semibold text-slate-600">
                      {v.arrivalNo}
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-muted">
                      {v.arrivalMode.toLowerCase().replace('_', ' ')}
                    </span>
                    {isCrit && (
                      <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold text-white">
                        Resuscitation
                      </span>
                    )}
                    {!v.patientId && w && (
                      <button
                        onClick={() => setIdentifyingVisit(v)}
                        className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 hover:bg-amber-200"
                      >
                        <UserCheck size={12} /> Link patient record
                      </button>
                    )}
                  </div>

                  <p className="font-medium text-slate-800">{v.complaint}</p>

                  {v.patient ? <AllergyLine className="text-xs" status={v.patient.allergyStatus} allergies={v.patient.allergies} /> : <p className="text-xs font-semibold text-amber-700">Allergies unknown: no patient record linked</p>}

                  {v.vitals && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1 rounded-xl bg-surface/80 px-3 py-1.5 text-xs font-medium text-slate-700">
                      {VITALS.filter(([k]) => v.vitals![k] !== undefined).map(([k, l, u]) => (
                        <span key={k}>
                          <span className="text-muted">{l}:</span> <b>{v.vitals![k]}</b> <span className="text-xs text-muted">{u}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {v.notes && (
                    <div className="mt-1.5 rounded-xl border border-line bg-surface p-2.5 text-xs whitespace-pre-wrap text-slate-700">
                      <span className="font-semibold text-muted block mb-0.5 uppercase tracking-wide text-xs">Treatment notes</span>
                      {v.notes}
                    </div>
                  )}

                  <p className={clsx('text-xs font-semibold pt-1', v.breached ? 'text-red-600 font-bold' : 'text-muted')}>
                    {v.status === 'WAITING'
                      ? `Waiting ${v.waitMinutes} min (target: ${b.targets[v.triage] === 0 ? 'at once' : `${b.targets[v.triage]} min`})`
                      : `Status: ${v.status.replace('_', ' ').toLowerCase()}${v.doctorName ? ` · Dr ${v.doctorName.replace(/^Dr\.?\s+/i, '')}` : ''}`}
                  </p>
                </div>

                {(treats || admits || can('billing:write')) && (
                  <div className="flex w-full flex-wrap items-center gap-2 self-start pt-1 lg:w-auto lg:max-w-md lg:justify-end">
                    {v.status === 'WAITING' && treats && (
                      <>
                        <Button onClick={() => setStarting(v)}>Start treatment</Button>
                        <Button variant="ghost" onClick={() => void ask({ title: `${v.patientLabel} left without being seen?`, body: 'The visit is closed. No bill is made.', yes: 'Yes, they left' }).then((x) => x !== null && act.mutate({ id: v.id, action: 'lwbs' }))}>Left unseen</Button>
                      </>
                    )}
                    {treats && <Button variant="ghost" onClick={() => setTreatingVisit(v)}><HeartPulse size={14} /> Notes and readings</Button>}
                    {v.patient && can('clinical:read') && <Button variant="ghost" onClick={() => setScans(v)}><Stethoscope size={14} /> Diagnosis and scans</Button>}
                    {can('records:mlc') && hasFeature('records') && <Button variant="ghost" onClick={() => setMlc(v)}><Scale size={14} /> Medico-legal</Button>}
                    {v.status === 'IN_TREATMENT' && treats && <Button variant="ghost" onClick={() => act.mutate({ id: v.id, action: 'observe' })}>Keep for observation</Button>}
                    {v.status !== 'WAITING' && (
                      <>
                        {(treats || can('billing:write')) && <Button variant="ghost" onClick={() => setCharging(v)}><IndianRupee size={14} /> Charges</Button>}
                        {admits && <Button variant={decides ? 'ghost' : 'primary'} onClick={() => setAdmittingVisit(v)}><BedDouble size={14} /> Admit</Button>}
                        {decides && <Button variant="ghost" onClick={() => setLeaving({ v, how: 'refer' })}>Refer</Button>}
                        {decides && <Button variant="ghost" onClick={() => setLeaving({ v, how: 'death' })}>Death</Button>}
                        {decides && <Button onClick={() => setLeaving({ v, how: 'discharge' })}>Discharge</Button>}
                      </>
                    )}
                    {v.status !== 'WAITING' && treats && !decides && <p className="w-full text-xs text-muted lg:text-right">A doctor discharges or refers.</p>}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {reg && <RegisterModal onClose={() => setReg(false)} />}
      {admittingVisit && <ErAdmitModal v={admittingVisit} onClose={() => setAdmittingVisit(null)} />}
      {treatingVisit && <ErTreatmentModal v={treatingVisit} onClose={() => setTreatingVisit(null)} />}
      {starting && <StartModal v={starting} onClose={() => setStarting(null)} />}
      {charging && <CareChargesModal base={`/er/visits/${charging.id}`} title={charging.patientLabel} first={['EMERGENCY', 'PROCEDURE']} onClose={() => setCharging(null)} />}
      {leaving && <LeaveModal v={leaving.v} how={leaving.how} onClose={() => setLeaving(null)} />}
      {scans && <Modal title={scans.patientLabel} onClose={() => setScans(null)} size="lg"><div className="space-y-4"><Diagnoses path={`/er/visits/${scans.id}/diagnoses`} canEdit={can('clinical:write')} />{hasFeature('radiology') && <PatientScans patient={scans.patient!} from={{ erVisitId: scans.id }} canOrder />}</div></Modal>}
      {mlc && <MlcForm from={{ patient: mlc.patient, erVisitId: mlc.id, label: mlc.patientLabel }} onClose={() => setMlc(null)} />}
      {identifyingVisit && <ErIdentifyModal v={identifyingVisit} onClose={() => setIdentifyingVisit(null)} />}
    </div>
  )
}
