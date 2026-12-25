import type { Status } from './types'

/** One of today's visits as GET /workspace gives it: the bill only for people who see bills, and only whether vitals were taken. */
export interface Visit {
  id: string; scheduledAt: string; checkedInAt: string | null; calledAt: string | null; tokenNo: number | null; channel: 'IN_PERSON' | 'TELE'; status: Extract<Status, 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS'>; reason: string | null; doctorId: string | null; feeWaived: boolean
  patient: { id: string; fullName: string; patientNo: string; phone: string | null; gender: string | null; dateOfBirth: string | null; dobEstimated?: boolean }
  doctor: { id: string; fullName: string | null } | null
  tele: { status: string; patientJoinedAt: string | null } | null
  invoice?: { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number; creditedPaise: number } | null
  vitalsTaken: boolean
}
export interface DeskDoctor { id: string; name: string; specialty: string | null; room: string | null; onLeave: boolean; hours: [number, number][]; hasHours: boolean; feePaise: number; waiting: number }
interface Named { id: string; fullName: string; patientNo: string }
export interface Work {
  date: string; now: string
  visits?: { counts: { expected: number; waiting: number; inRoom: number; seen: number; notComing: number }; more: number; visits: Visit[] }
  doctors?: DeskDoctor[]
  anyDoctorFeePaise?: number
  unsigned?: { id: string; scheduledAt: string; patient: Named }[]
  lab?: { collect: number; enter: number; verify: number; critical: number | null; orders: { id: string; orderNo: string; status: 'ORDERED' | 'COLLECTED' | 'RESULTED'; createdAt: string; collectedAt: string | null; patient: Named; tests: string[] }[] }
  pharmacy?: { prescriptions: number; next: { id: string; rxNo: string | null; completedAt: string; patient: Named; doctor: { fullName: string | null } | null; medicines: number }[]; low: number; soon: number; expired: number; shiftSince: string | null; counter: boolean }
  beds?: { admitted: number; free: number }
  emergency?: { waiting: number; inCare: number }
}

export type View = 'doctor' | 'manage' | 'desk' | 'nurse' | 'lab' | 'pharmacy' | 'insurance' | 'general'
export const VIEW_LABEL: Record<View, string> = { doctor: 'My patients', manage: 'The hospital', desk: 'Front desk', nurse: 'Nursing', lab: 'Laboratory', pharmacy: 'Pharmacy', insurance: 'Insurance', general: 'Today' }

/**
 * What somebody sees first. It follows what their roles let them do rather than the role's name, so a role that a hospital made for itself gets the right
 * screen too. Someone with two kinds of work, such as an owner who also sees patients, gets both, the patients first.
 */
export function viewsFor(o: { roles: readonly string[]; can: (...p: string[]) => boolean; has: (feature: string) => boolean }): View[] {
  const manages = o.can('team:manage', 'executive:read'), doctor = o.roles.includes('DOCTOR') || (o.can('clinical:write') && !manages), out: View[] = []
  if (doctor) out.push('doctor')
  if (manages) out.push('manage')
  else {
    if (!doctor && o.can('appointments:write')) out.push('desk')
    if (!doctor && o.can('vitals:write')) out.push('nurse')
    if (!doctor && o.can('lab:write', 'lab:verify') && o.has('lab')) out.push('lab')
    if (o.can('pharmacy:pos', 'pharmacy:write') && o.has('pharmacy')) out.push('pharmacy')
    if (!out.includes('desk') && !doctor && o.can('insurance:write') && o.has('insurance')) out.push('insurance')
  }
  return out.length ? out : ['general']
}

/** A change in percent, or nothing when the earlier figure is too small to compare with: one visit yesterday and six today is not "up 500%". */
export const changePct = (now: number, before: number, least = 10): number | undefined => (before < least ? undefined : Math.round(((now - before) / before) * 100))

/** "8 min", "1 h 20 min". Under a minute is "under a minute"; from two days on, whole days. */
export function waited(since: string | Date, now: number): string {
  const m = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000))
  return m < 1 ? 'under a minute' : m >= 2880 ? `${Math.floor(m / 1440)} days` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** The patients one doctor would call, in the order they would be called: their own, then those who were not booked with anyone. */
export const lineFor = (visits: readonly Visit[], doctorId: string) => {
  const here = visits.filter((v) => v.status === 'CHECKED_IN' && v.channel === 'IN_PERSON')
  return [...here.filter((v) => v.doctorId === doctorId), ...here.filter((v) => !v.doctorId)]
}

/** The doctor to suggest for someone at the desk: the one they are booked with or saw last, or the only one there is. Never one who is on leave, and no guess when there is a choice to make. */
export function suggestDoctor(doctors: readonly DeskDoctor[], known: { booked?: string | null; last?: string | null }): string | undefined {
  const here = doctors.filter((d) => !d.onLeave)
  return [known.booked, known.last].find((id): id is string => !!id && here.some((d) => d.id === id)) ?? (here.length === 1 ? here[0]!.id : undefined)
}
