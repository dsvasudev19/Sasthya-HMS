import type { useQueryClient } from '@tanstack/react-query'
import type { ContrastScreening, Modality } from '@hms/contracts'
import type { AllergyStatus } from './safety'

export type ScanStatus = 'ORDERED' | 'SCHEDULED' | 'ARRIVED' | 'PERFORMED' | 'REPORTED' | 'RELEASED' | 'CANCELLED'
export interface Study { id: string; code: string; name: string; modality: Modality; bodyPart: string | null; pricePaise: number; preparation: string | null; contrast: boolean; obstetric: boolean; durationMinutes: number; turnaroundHours: number; template: string | null; branchId: string | null; active: boolean }
export interface Room { id: string; name: string; modality: Modality; aeTitle: string | null; active: boolean }
export interface Concern { code: string; text: string; needsReason: boolean }
export interface Scan {
  id: string; accessionNo: string; studyName: string; modality: Modality; bodyPart: string | null; laterality: string | null; contrast: boolean; obstetric: boolean; pricePaise: number; status: ScanStatus; urgency: 'ROUTINE' | 'URGENT' | 'STAT'; clinicalQuestion: string | null; pregnancy: string
  createdAt: string; slotStart: string | null; slotEnd: string | null; arrivedAt: string | null; performedAt: string | null; releasedAt: string | null; referredBy: string | null; revision: number; reportVersion: number; verification: string | null; cancelReason: string | null; contrastGiven: string | null; dose: Record<string, number> | null; performNote: string | null
  admissionId: string | null; erVisitId: string | null; consultationId: string | null; studyUid: string; files: number
  patient: { id: string; fullName: string; patientNo: string; phone: string | null; dateOfBirth: string | null; dobEstimated: boolean; gender: string | null; allergies: string[]; allergyStatus: AllergyStatus }
  study: { preparation: string | null; durationMinutes: number; turnaroundHours: number; template?: string | null }
  room: { id: string; name: string } | null
  invoice: { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number } | null
}
export interface ReportRow { id: string; revision: number; kind: 'DRAFT' | 'PRELIMINARY' | 'FINAL' | 'AMENDMENT'; reportVersion: number | null; technique: string | null; findings: string; impression: string; critical: boolean; criticalText: string | null; reason: string | null; writtenByName: string | null; issuedByName: string | null; createdAt: string }
export interface ImageRow {
  id: string; kind: 'DICOM' | 'IMAGE' | 'PDF'; fileName: string; mimeType: string; sizeBytes: number; source: string; studyUid: string | null; seriesUid: string | null; seriesNo: number | null; seriesText: string | null; instanceNo: number | null; modality: string | null; frames: number | null; header: { patientId: string | null; name: string | null } | null
  mismatch: Mismatch[] | null; mismatchReason: string | null; uploadedByName: string | null; createdAt: string; removedAt: string | null; removedByName: string | null; removeReason: string | null
}
export interface Mismatch { what: string; image: string; order: string }
export interface ScanDetail extends Scan {
  orderedByName: string | null; askedByName: string | null; performedByName: string | null; releasedByName: string | null; cancelledByName: string | null; onStay: boolean; ionising: boolean; concerns: Concern[]; reports: ReportRow[]; images: ImageRow[]
  screening: { answers?: ContrastScreening | null; ordered?: { reason: string | null }; performed?: { reason: string | null } } | null
  formF: { revision: number; centreRegNo: string; data: Record<string, unknown>; declaredAt: string | null; doctorDeclaredAt: string | null; doctorDeclaredByName: string | null; savedAt: string; savedByName: string | null } | null
  registration: { regNo: string; validUntil: string } | null; pacs: { viewer: string | null } | null; maxFileMb: number; allowSameVerifier: boolean
  may: { schedule: boolean; perform: boolean; report: boolean; verify: boolean; cancel: boolean; override: boolean; findings: boolean; fhir: boolean }
}
export interface ScanAlert {
  id: string; kind: 'CRITICAL' | 'CHANGED'; status: string; raisedAt: string; mine: boolean; escalated: boolean; escalateMinutes: number; noDoctor: boolean; branchName: string; finding: string | null; critical: boolean; reason: string | null; doctorName: string | null; admissionDoctorName: string | null
  patient: { id: string; fullName: string; patientNo: string }; order: { id: string; accessionNo: string; studyName: string }
  acknowledged: { at: string; byName: string | null; via: string; action: string | null; informedName: string | null; informedAt: string | null } | null; canAcknowledge: boolean; canRecordCall: boolean
}

export const SCAN_STATUS: Record<ScanStatus, [string, string]> = {
  ORDERED: ['Ordered', 'bg-sky-100 text-sky-700'], SCHEDULED: ['Booked', 'bg-sky-100 text-sky-700'], ARRIVED: ['Patient is here', 'bg-amber-100 text-amber-700'], PERFORMED: ['To report', 'bg-amber-100 text-amber-700'],
  REPORTED: ['To verify', 'bg-brand-100 text-brand-700'], RELEASED: ['Released', 'bg-brand-800 text-white'], CANCELLED: ['Cancelled', 'bg-stone-200 text-stone-600'],
}
export const URGENCY = { ROUTINE: 'Routine', URGENT: 'Urgent', STAT: 'Immediate' } as const
export const PREGNANCY_WORD: Record<string, string> = { NOT_ASKED: 'Not asked yet', NOT_APPLICABLE: 'Does not apply', NO: 'Not pregnant', UNSURE: 'May be pregnant', YES: 'Pregnant' }
export const MISMATCH_WORD: Record<string, string> = { accession: 'Accession number', patientId: 'Patient number', name: 'Name', birthDate: 'Date of birth', sex: 'Sex', modality: 'Kind of scan', unidentified: 'Nothing in the image says who it is' }
export const VERIFIED: Record<string, string> = { SECOND_PERSON: 'Checked by a second person', SAME_PERSON: 'Written and verified by the same person, as this hospital allows', AMENDER: 'Corrected and issued by the same person' }

export const refreshScans = (qc: ReturnType<typeof useQueryClient>) => { for (const k of ['scans', 'scan', 'scan-stats', 'scan-schedule', 'scan-alerts', 'patient-history', 'inbox', 'invoices', 'unbilled', 'ipd']) void qc.invalidateQueries({ queryKey: [k] }) }
/** What goes in a date and time box, in this computer's time. */
export const localInput = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
