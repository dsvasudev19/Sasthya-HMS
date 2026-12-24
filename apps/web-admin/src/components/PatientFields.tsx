import { birthDateProblem, istDate, OLDEST_AGE } from '@hms/contracts'
import Choice from './Choice'
import { Field, inputCls } from './ui'

export type Gender = 'FEMALE' | 'MALE' | 'OTHER'
export interface PatientForm { fullName: string; phone: string; gender: '' | Gender; know: 'date' | 'age' | 'year'; dateOfBirth: string; years: string; months: string; birthYear: string }
/** Most people at a desk are asked their age, so that is what the form opens with. */
export const emptyPatient: PatientForm = { fullName: '', phone: '', gender: '', know: 'age', dateOfBirth: '', years: '', months: '', birthYear: '' }

/** What the server is sent about the birth: a date, an age or a year, whichever the person knows. */
export const birthOf = (f: PatientForm) =>
  f.know === 'date' ? (f.dateOfBirth ? { dateOfBirth: f.dateOfBirth } : {})
    : f.know === 'year' ? (f.birthYear ? { birthYear: Number(f.birthYear) } : {})
      : f.years || f.months ? { ageYears: Number(f.years || 0), ...(f.months ? { ageMonths: Number(f.months) } : {}) } : {}

export interface PatientProblems { fullName?: string; phone?: string; birth?: string }
/** What is wrong with each part of the form, in words. */
export function patientProblems(f: PatientForm): PatientProblems {
  const year = Number(istDate().slice(0, 4)), out: PatientProblems = {}
  if (f.fullName.trim().length < 2) out.fullName = 'Enter the patient’s name.'
  if (f.phone && !/^[6-9]\d{9}$/.test(f.phone)) out.phone = 'Enter a 10-digit Indian mobile number, or leave it empty.'
  const birth = f.know === 'date' ? (f.dateOfBirth ? birthDateProblem(f.dateOfBirth) : null)
    : f.know === 'age' ? (Number(f.years) > OLDEST_AGE ? `An age can be at most ${OLDEST_AGE}.` : Number(f.months) > 11 ? 'Months go from 0 to 11. Put whole years in the first box.' : null)
      : f.birthYear && (Number(f.birthYear) > year || Number(f.birthYear) < year - OLDEST_AGE) ? `The year of birth must be between ${year - OLDEST_AGE} and ${year}.` : null
  if (birth) out.birth = birth
  return out
}
/** The first of them, apart from a missing name, or null. */
export const patientProblem = (f: PatientForm): string | null => { const p = patientProblems(f); return p.phone ?? p.birth ?? null }

const digits = (s: string, max: number) => s.replace(/\D/g, '').slice(0, max)

/** Who the patient is, for registering and for correcting. Only the name is required: some people have no phone, and many do not know their birthday. */
export default function PatientFields({ f, set, autoFocus, wide, show }: { f: PatientForm; set: (f: PatientForm) => void; autoFocus?: boolean; /** Laid out for a page rather than a narrow dialog. */ wide?: boolean; /** Say what is missing too, once the person has tried to go on. What is typed wrongly is said at once. */ show?: boolean }) {
  const today = istDate(), p = patientProblems(f)
  const half = 'grid gap-4 sm:grid-cols-2'
  return (
    <>
      <div className={wide ? half : 'space-y-4'}>
        <Field label="Full name" required error={show ? p.fullName : null}><input className={inputCls} required minLength={2} maxLength={120} autoComplete="off" value={f.fullName} onChange={(e) => set({ ...f, fullName: e.target.value })} autoFocus={autoFocus && !f.fullName} aria-invalid={!!(show && p.fullName)} /></Field>
        <Field label="Mobile number (optional)" error={f.phone.length === 10 || show ? p.phone : null}><input className={inputCls} inputMode="numeric" autoComplete="off" value={f.phone} onChange={(e) => set({ ...f, phone: digits(e.target.value, 10) })} autoFocus={autoFocus && !!f.fullName} aria-invalid={!!p.phone && (f.phone.length === 10 || !!show)} /></Field>
      </div>
      <div className={half}>
        <Field label="Gender" group><Choice label="Gender" value={f.gender} onChange={(gender) => set({ ...f, gender })} clearable options={[{ value: 'FEMALE', label: 'Female' }, { value: 'MALE', label: 'Male' }, { value: 'OTHER', label: 'Other' }]} /></Field>
        <Field label={f.know === 'date' ? 'Date of birth' : f.know === 'year' ? 'Year of birth' : 'Age'} group error={p.birth}>
          {f.know === 'date' && <input type="date" aria-label="Date of birth" className={inputCls} value={f.dateOfBirth} min={`${Number(today.slice(0, 4)) - OLDEST_AGE}-01-01`} max={today} onChange={(e) => set({ ...f, dateOfBirth: e.target.value })} />}
          {f.know === 'age' && (
            <div className="grid grid-cols-2 gap-2">
              <span className="flex items-center gap-2 text-sm font-normal text-muted"><input className={inputCls} inputMode="numeric" aria-label="Age in years" value={f.years} onChange={(e) => set({ ...f, years: digits(e.target.value, 3) })} />years</span>
              <span className="flex items-center gap-2 text-sm font-normal text-muted"><input className={inputCls} inputMode="numeric" aria-label="and months, for a small child" value={f.months} onChange={(e) => set({ ...f, months: digits(e.target.value, 2) })} />months</span>
            </div>
          )}
          {f.know === 'year' && <input aria-label="Year of birth" className={inputCls} inputMode="numeric" placeholder="1968" value={f.birthYear} onChange={(e) => set({ ...f, birthYear: digits(e.target.value, 4) })} />}
          <span className="mt-1.5 flex flex-wrap gap-x-3 text-xs">{([['age', 'the age'], ['date', 'a date of birth'], ['year', 'only the year']] as const).filter(([k]) => k !== f.know).map(([k, label]) => <button key={k} type="button" onClick={() => set({ ...f, know: k })} className="rounded font-semibold text-brand-700 outline-none hover:underline focus-visible:ring-4 focus-visible:ring-brand-200">Enter {label}</button>)}</span>
        </Field>
      </div>
    </>
  )
}
