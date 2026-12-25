import type { Phase } from '@hms/clinical-safety/surgery'
import type { QueryClient } from '@tanstack/react-query'
import type { AllergyStatus } from '../../lib/safety'

export interface Room { id: string; name: string }
export interface Surgery {
  id: string; theatreId: string; procedure: string; status: 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'POSTPONED'; scheduledStart: string; scheduledEnd: string; arrivedAt: string | null; startedAt: string | null; endedAt: string | null; leftAt: string | null
  anaesthesia: string | null; outcome: string | null; notes: string | null; admissionId: string | null; surgeonId: string; anaesthetistId: string | null; surgeon: string | null; anaesthetist: string | null; stops: Phase[]
  patient: { id: string; fullName: string; patientNo: string; gender?: string | null; dateOfBirth?: string | null; allergies: string[]; allergyStatus: AllergyStatus }
}
/** A machine a theatre cannot do without that is out of order. */
export interface Down { id: string; assetNo: string; name: string; theatreId: string; statusNote: string | null }
export interface Day { theatres: Room[]; surgeries: (Surgery & { bed: string | null })[]; /** Filled where the hospital keeps its equipment here. */ equipmentDown?: Down[] }
export const PHASES: Phase[] = ['SIGN_IN', 'TIME_OUT', 'SIGN_OUT']
export const refreshOt = (qc: QueryClient) => { for (const k of ['ot', 'ipd', 'invoices', 'unbilled', 'care-charges']) void qc.invalidateQueries({ queryKey: [k] }) }

const ymd = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
export const today = () => ymd(new Date())
export const dayAfter = (s: string, n: number) => ymd(new Date(new Date(`${s}T00:00:00`).getTime() + n * 86_400_000))
/** Where the patient is now, in a few words. */
export function where(s: Surgery): string {
  if (s.status === 'CANCELLED') return 'Cancelled'
  if (s.status === 'POSTPONED') return 'Postponed'
  if (s.status === 'COMPLETED') return s.leftAt ? 'Finished' : 'Finished, still in the theatre'
  if (s.status === 'IN_PROGRESS') return 'Operation under way'
  return s.arrivedAt ? 'Patient in the theatre' : new Date(s.scheduledStart) < new Date() ? 'Late to start' : 'Planned'
}
