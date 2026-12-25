import { fmtDob } from './format'

/** What the server says about ABDM, and the words the screens use for it. */
export type HiType = 'OPConsultation' | 'Prescription' | 'DiagnosticReport' | 'DischargeSummary' | 'ImmunizationRecord' | 'HealthDocumentRecord' | 'WellnessRecord'
export const HI: Record<string, string> = {
  OPConsultation: 'Outpatient visits', Prescription: 'Prescriptions', DiagnosticReport: 'Test reports', DischargeSummary: 'Discharge summaries', ImmunizationRecord: 'Vaccinations', HealthDocumentRecord: 'Scanned papers', WellnessRecord: 'Vital signs',
}
export const HI_ONE: Record<string, string> = {
  OPConsultation: 'Outpatient visit', Prescription: 'Prescription', DiagnosticReport: 'Test report', DischargeSummary: 'Discharge summary', ImmunizationRecord: 'Vaccination record', HealthDocumentRecord: 'Scanned paper', WellnessRecord: 'Vital signs',
}
export interface LinkState {
  /** The hospital has saved credentials of its own. */
  connected: boolean
  /** What a confirmed ABHA is worth here: VERIFIED only from the real service. */
  confirms: 'VERIFIED' | 'SANDBOX' | 'TEST' | null
  live: boolean
  ready: boolean
  agreedAt: string | null
  address: string | null
  problem: string | null
  retryAfter: string | null
  counts: { linked: number; waiting: number; failed: number }
  records: { id: string; display: string; hiType: string; status: string; error: string | null; linkedAt: string | null; linkedVia: string | null }[]
}
export interface Profile {
  number: string | null
  address: string | null
  name: string
  gender: 'MALE' | 'FEMALE' | 'OTHER' | null
  birth: { year: number | null; month: number | null; day: number | null }
  mobile: string | null
  state: string | null
  district: string | null
  pincode: string | null
}
export const birthText = (b: Profile['birth']) => (!b.year ? 'Not given' : isoBirth(b) ? fmtDob(isoBirth(b)) : b.month ? `${String(b.month).padStart(2, '0')}/${b.year}` : String(b.year))
export const isoBirth = (b: Profile['birth']) => (b.year && b.month && b.day ? `${b.year}-${String(b.month).padStart(2, '0')}-${String(b.day).padStart(2, '0')}` : '')
export const lower = (s: string | null | undefined) => (s ? s[0]! + s.slice(1).toLowerCase() : '')
