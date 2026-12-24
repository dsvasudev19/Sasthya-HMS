export function ageOf(dob: string | null | undefined): number | null {
  if (!dob) return null
  const d = new Date(dob)
  const now = new Date()
  let age = now.getFullYear() - d.getFullYear()
  if (now < new Date(now.getFullYear(), d.getMonth(), d.getDate())) age--
  return age
}

/** "42 y", "7 mo", "12 d", or "~42 y" when the date of birth was worked out from an age. Null when nothing is known. */
export function ageText(p: { dateOfBirth: string | null; dobEstimated?: boolean } | null | undefined): string | null {
  const years = ageOf(p?.dateOfBirth)
  if (years === null) return null
  const about = p!.dobEstimated ? '~' : ''
  if (years >= 2) return `${about}${years} y`
  const born = new Date(p!.dateOfBirth!), now = new Date()
  const months = (now.getFullYear() - born.getFullYear()) * 12 + now.getMonth() - born.getMonth() - (now.getDate() < born.getDate() ? 1 : 0)
  return months >= 1 ? `${about}${months} mo` : `${about}${Math.max(0, Math.floor((now.getTime() - born.getTime()) / 86_400_000))} d`
}

export const fmtDob = (dob: string | null | undefined) =>
  dob ? new Date(dob).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'DOB not set'

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

export { initials } from '@hms/ui-web'

/** Whole rupees stay short; an amount with paise always shows both digits. */
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'

/** Who somebody is to the person who added them in the patient app: "their child". */
export const RELATION: Record<string, string> = { SPOUSE: 'husband or wife', CHILD: 'child', PARENT: 'parent', SIBLING: 'brother or sister', OTHER: 'relative' }

/** Where a bill came from, in words. */
export const BILL_SOURCE: Record<string, string> = { CONSULTATION: 'Consultations', IPD: 'Inpatient stays', ER: 'Emergency', OT: 'Day-care surgery', PHARMACY: 'Pharmacy', LAB: 'Laboratory', RADIOLOGY: 'Radiology', PACKAGE: 'Packages', HEALTH_CARD: 'Health cards', MANUAL: 'Services and other' }

const short = (n: number, unit: string) => `₹${(Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1)).replace(/\.0$/, '')}${unit}`
/** For the numbers beside a chart, where a full amount does not fit: "₹2.5 L", "₹40 K". */
export const shortRupees = (paise: number) => { const r = paise / 100, a = Math.abs(r); return a >= 10_000_000 ? short(r / 10_000_000, ' Cr') : a >= 100_000 ? short(r / 100_000, ' L') : a >= 1000 ? short(r / 1000, ' K') : `₹${Math.round(r)}` }
