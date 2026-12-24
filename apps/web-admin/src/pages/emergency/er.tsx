import type { QueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { inputCls } from '../../components/ui'
import type { AllergyStatus } from '../../lib/safety'

// What the emergency screens share: the shapes the server sends, how a level looks, and the readings.

export type ErVitals = Partial<Record<ErReading, number>>
export type ErReading = 'pulse' | 'systolic' | 'diastolic' | 'spo2' | 'respRate' | 'temperatureC' | 'gcs'
export interface Visit {
  id: string; arrivalNo: string; patientLabel: string; patientId: string | null; complaint: string; triage: number; triagedAt: string | null; arrivalMode: string; status: 'WAITING' | 'IN_TREATMENT' | 'OBSERVATION' | 'DISCHARGED' | 'REFERRED' | 'ADMITTED' | 'LWBS' | 'DEATH'
  vitals: ErVitals | null; arrivedAt: string; seenAt: string | null; closedAt: string | null; doctorId: string | null; doctorName: string | null
  patient: { id: string; fullName: string; patientNo: string; allergies: string[]; allergyStatus: AllergyStatus } | null
}
export interface OnBoard extends Visit { waitMinutes: number; breached: boolean }
export interface Board { visits: OnBoard[]; stats: { waiting: number; inTreatment: number; observation: number; breaches: number; arrivalsToday: number; medianDoorToDoctorMinutes: number | null; lwbsToday: number }; targets: Record<number, number> }

/** Five steps, each with its number, its word and its colour, so that none of the three has to be read alone. The colours are fixed: they are the same by day and by night. */
export const LEVEL: Record<number, { name: string; cls: string }> = {
  1: { name: 'Resuscitation', cls: 'bg-[#b91c1c] text-white' }, 2: { name: 'Very urgent', cls: 'bg-[#c2410c] text-white' }, 3: { name: 'Urgent', cls: 'bg-[#fbbf24] text-[#451a03]' }, 4: { name: 'Less urgent', cls: 'bg-[#0369a1] text-white' }, 5: { name: 'Not urgent', cls: 'bg-[#475569] text-white' },
}
export const STATUS: Record<Visit['status'], string> = { WAITING: 'Waiting', IN_TREATMENT: 'Being treated', OBSERVATION: 'Kept for observation', DISCHARGED: 'Sent home', REFERRED: 'Referred to another hospital', ADMITTED: 'Admitted', LWBS: 'Left without being seen', DEATH: 'Died' }
export const MODES = [['WALK_IN', 'Walked in'], ['AMBULANCE', 'By ambulance'], ['POLICE', 'Brought by police'], ['REFERRED', 'Referred by another hospital']] as const
/** Said only when they did not simply walk in, which is also what an arrival nobody asked about is saved as. */
export const cameHow = (m: string) => (m === 'WALK_IN' ? '' : `, ${(MODES.find(([k]) => k === m)?.[1] ?? '').toLowerCase()}`)
export const isOpen = (v: Pick<Visit, 'status'>) => ['WAITING', 'IN_TREATMENT', 'OBSERVATION'].includes(v.status)
export const refreshEr = (qc: QueryClient) => { for (const k of ['er', 'ipd', 'unbilled', 'invoices', 'care-charges']) void qc.invalidateQueries({ queryKey: [k] }) }

const READINGS: { key: ErReading; label: string; unit: string; min: number; max: number }[] = [
  { key: 'pulse', label: 'Pulse', unit: 'a minute', min: 0, max: 300 }, { key: 'systolic', label: 'Upper BP', unit: 'mmHg', min: 0, max: 320 }, { key: 'diastolic', label: 'Lower BP', unit: 'mmHg', min: 0, max: 220 }, { key: 'spo2', label: 'SpO₂', unit: '%', min: 0, max: 100 },
  { key: 'respRate', label: 'Breathing', unit: 'a minute', min: 0, max: 90 }, { key: 'temperatureC', label: 'Temperature', unit: '°C', min: 30, max: 45 }, { key: 'gcs', label: 'GCS', unit: '3 to 15', min: 3, max: 15 },
]
export function readingsLine(v: ErVitals | null | undefined): string {
  if (!v) return ''
  return [v.systolic !== undefined || v.diastolic !== undefined ? `BP ${v.systolic ?? '-'}/${v.diastolic ?? '-'}` : '', v.pulse !== undefined ? `Pulse ${v.pulse}` : '', v.respRate !== undefined ? `Breathing ${v.respRate}` : '', v.spo2 !== undefined ? `SpO₂ ${v.spo2}%` : '', v.temperatureC !== undefined ? `${v.temperatureC} °C` : '', v.gcs !== undefined ? `GCS ${v.gcs}` : ''].filter(Boolean).join(' · ')
}
export type Typed = Partial<Record<ErReading, string>>
/** What was typed, as numbers, and what is wrong with it. Zero is a real reading here: a patient may arrive without a pulse. */
export function readTyped(t: Typed) {
  const values: ErVitals = {}, errors: Typed = {}
  for (const r of READINGS) {
    const s = t[r.key]?.trim()
    if (!s) continue
    const n = Number(s)
    if (!Number.isFinite(n) || n < r.min || n > r.max) errors[r.key] = `${r.min} to ${r.max}`
    else if (r.key !== 'temperatureC' && !Number.isInteger(n)) errors[r.key] = 'Whole number'
    else values[r.key] = n
  }
  if (values.systolic && values.diastolic && values.systolic <= values.diastolic) errors.systolic = 'Above the lower one'
  return { values, errors, any: Object.keys(values).length > 0, bad: Object.keys(errors).length > 0 }
}
export function ReadingBoxes({ value, onChange }: { value: Typed; onChange: (t: Typed) => void }) {
  const { errors } = readTyped(value)
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{READINGS.map((r) => (
      <label key={r.key} className="text-sm font-medium">{r.label}<input inputMode="decimal" aria-invalid={!!errors[r.key]} className={clsx(inputCls, 'mt-1 text-center font-semibold tabular-nums', errors[r.key] && 'border-red-600')} value={value[r.key] ?? ''} onChange={(e) => onChange({ ...value, [r.key]: e.target.value.replace(',', '.').replace(/[^\d.]/g, '') })} /><span className={clsx('mt-0.5 block text-xs font-normal', errors[r.key] ? 'text-red-600' : 'text-muted')}>{errors[r.key] ?? r.unit}</span></label>))}</div>
  )
}

export function LevelPicker({ value, onChange }: { value: number | null; onChange: (l: number) => void }) {
  return (
    <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label="How urgent, 1 is the sickest">{[1, 2, 3, 4, 5].map((l) => (
      <button key={l} type="button" role="radio" aria-checked={value === l} onClick={() => onChange(l)} className={clsx('min-h-20 rounded-xl px-1 py-2 text-center outline-none transition focus-visible:ring-4 focus-visible:ring-brand-300', value === null || value === l ? LEVEL[l]!.cls : 'bg-white text-ink ring-1 ring-line hover:bg-surface', value === l && 'ring-4 ring-ink ring-offset-2 ring-offset-white dark:ring-offset-[var(--color-card)]')}>
        <span className={clsx('mx-auto grid size-8 place-items-center rounded-lg text-2xl font-bold', value !== null && value !== l && LEVEL[l]!.cls)}>{l}</span><span className="block text-xs font-medium">{LEVEL[l]!.name}</span>
      </button>))}</div>
  )
}
/** The level as it hangs on the board. */
export const LevelTile = ({ level, big }: { level: number; big?: boolean }) => <span role="img" aria-label={`Level ${level}, ${LEVEL[level]!.name.toLowerCase()}`} className={clsx('grid shrink-0 place-content-center rounded-2xl text-center font-bold leading-none', big ? 'size-20 text-5xl' : 'size-14 text-3xl', LEVEL[level]!.cls)}>{level}</span>
