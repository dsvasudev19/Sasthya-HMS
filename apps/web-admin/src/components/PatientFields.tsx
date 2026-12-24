import { birthDateProblem, istDate, OLDEST_AGE } from '@hms/contracts'
import clsx from 'clsx'
import Select from './Select'
import { Field, inputCls } from './ui'

export type Gender = 'FEMALE' | 'MALE' | 'OTHER'
export interface PatientForm { fullName: string; phone: string; gender: '' | Gender; know: 'date' | 'age' | 'year'; dateOfBirth: string; years: string; months: string; birthYear: string }
export const emptyPatient: PatientForm = { fullName: '', phone: '', gender: '', know: 'date', dateOfBirth: '', years: '', months: '', birthYear: '' }

/** What the server is sent about the birth: a date, an age or a year, whichever the person knows. */
export const birthOf = (f: PatientForm) =>
  f.know === 'date' ? (f.dateOfBirth ? { dateOfBirth: f.dateOfBirth } : {})
    : f.know === 'year' ? (f.birthYear ? { birthYear: Number(f.birthYear) } : {})
      : f.years || f.months ? { ageYears: Number(f.years || 0), ...(f.months ? { ageMonths: Number(f.months) } : {}) } : {}

/** What is wrong with the form, in words, or null. */
export function patientProblem(f: PatientForm): string | null {
  const year = Number(istDate().slice(0, 4))
  if (f.phone && !/^[6-9]\d{9}$/.test(f.phone)) return 'Enter a 10-digit Indian mobile number, or leave it empty.'
  if (f.know === 'date' && f.dateOfBirth) return birthDateProblem(f.dateOfBirth)
  if (f.know === 'age' && Number(f.years) > OLDEST_AGE) return `An age can be at most ${OLDEST_AGE}.`
  if (f.know === 'age' && Number(f.months) > 11) return 'Months go from 0 to 11. Put whole years in the first box.'
  if (f.know === 'year' && f.birthYear && (Number(f.birthYear) > year || Number(f.birthYear) < year - OLDEST_AGE)) return `The year of birth must be between ${year - OLDEST_AGE} and ${year}.`
  return null
}

const digits = (s: string, max: number) => s.replace(/\D/g, '').slice(0, max)

/** Who the patient is, for registering and for correcting. Only the name is required: some people have no phone, and many do not know their birthday. */
export default function PatientFields({ f, set, autoFocus }: { f: PatientForm; set: (f: PatientForm) => void; autoFocus?: boolean }) {
  const today = istDate()
  return (
    <>
      <Field label="Full name"><input className={inputCls} required minLength={2} maxLength={120} value={f.fullName} onChange={(e) => set({ ...f, fullName: e.target.value })} autoFocus={autoFocus} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Mobile number (if they have one)"><input className={inputCls} inputMode="numeric" value={f.phone} onChange={(e) => set({ ...f, phone: digits(e.target.value, 10) })} /></Field>
        <Field label="Gender"><Select value={f.gender} onChange={(v) => set({ ...f, gender: v })} placeholder="Not set" ariaLabel="Gender" options={[{ value: 'FEMALE', label: 'Female' }, { value: 'MALE', label: 'Male' }, { value: 'OTHER', label: 'Other' }]} /></Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-ink">Birth</legend>
        <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="What the patient knows">
          {([['date', 'Date of birth'], ['age', 'Age only'], ['year', 'Year only']] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={f.know === k} onClick={() => set({ ...f, know: k })} className={clsx('rounded-full border px-3 py-1.5 text-xs font-semibold outline-none focus-visible:ring-4 focus-visible:ring-brand-200', f.know === k ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white hover:bg-surface')}>{label}</button>
          ))}
        </div>
        {f.know === 'date' && <input type="date" aria-label="Date of birth" className={inputCls} value={f.dateOfBirth} min={`${Number(today.slice(0, 4)) - OLDEST_AGE}-01-01`} max={today} onChange={(e) => set({ ...f, dateOfBirth: e.target.value })} />}
        {f.know === 'age' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="flex items-center gap-2 text-sm"><input className={inputCls} inputMode="numeric" value={f.years} onChange={(e) => set({ ...f, years: digits(e.target.value, 3) })} />years</label>
            <label className="flex items-center gap-2 text-sm"><input className={inputCls} inputMode="numeric" value={f.months} onChange={(e) => set({ ...f, months: digits(e.target.value, 2) })} />months</label>
          </div>
        )}
        {f.know === 'year' && <input aria-label="Year of birth" className={inputCls} inputMode="numeric" placeholder="1968" value={f.birthYear} onChange={(e) => set({ ...f, birthYear: digits(e.target.value, 4) })} />}
        {f.know !== 'date' && <p className="mt-1.5 text-xs text-muted">Shown as an estimate, like ~42 y, until the date of birth is known.</p>}
      </fieldset>
    </>
  )
}
