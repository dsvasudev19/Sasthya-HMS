export interface Place { id: string; name: string }
export interface Doctor { id: string; name: string | null; specialty: string | null; qualification: string | null; feeInPersonPaise: number | null; feeTelePaise: number | null; hasSchedule: boolean }
export interface Branch { id: string; code: string; name: string; address: string | null; phone: string | null; isMain: boolean }
export type Relation = 'SELF' | 'SPOUSE' | 'CHILD' | 'PARENT' | 'SIBLING' | 'OTHER'
export interface Who { id: string; name: string; relation: Relation }
export interface Member extends Who { patientNo: string; via: 'SELF' | 'PHONE' | 'HOSPITAL' | 'REGISTERED' }
export interface Hospital { tenantId: string; name: string; phone: string | null; patientId: string; patientNo: string; takes: { bookings: boolean; files: boolean; video: boolean; feedback: boolean; payments: boolean }; people: Member[] }
export interface Me { identity: { id: string; phone: string | null; name: string | null }; hospitals: Hospital[]; language: 'en' | 'hi' | null; reminderOptOut: boolean; /** False where the hospital's system cannot send notifications to phones. */ notifications?: boolean; renewSession: boolean }
export interface Listed { patientId: string; name: string; askYear: boolean }

export type Status = 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
export interface Visit {
  id: string; branchId: string; doctorId: string | null; scheduledAt: string; tokenNo: number | null; channel: 'IN_PERSON' | 'TELE'; status: Status; reason: string | null; feeWaived: boolean; ahead: number | null
  hospital: Place; patient: Who | null; doctor: { id: string; fullName: string | null } | null; branch: { name: string; address: string | null; phone: string | null } | null
  canCancel: boolean; canMove: boolean; joinFrom: string | null; joinUntil: string | null
}
export interface Bill {
  id: string; invoiceNo: string; status: 'UNPAID' | 'PARTIAL' | 'PAID' | 'REFUNDED' | 'VOID'; totalPaise: number; paidPaise: number; duePaise: number; /** Returned medicines, taken off the bill. */ creditedPaise: number; discountPaise: number; note: string | null; createdAt: string; hospital: Place; patient: Who | null
  lines: { id: string; description: string; amountPaise: number }[]; payments: { id: string; amountPaise: number; method: string; receivedAt: string }[]
}
export interface Rx { id: string; rxNo: string | null; date: string; hospital: Place; patient: Who | null; doctor: string | null; diagnosis: string | null; advice: string | null; followUpOn: string | null; items: { id: string; name: string; dose: string | null; frequency: string | null; durationDays: number | null; instructions: string | null }[] }
export type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL'
export interface Report {
  id: string; orderNo: string; date: string; hospital: Place; patient: Who | null; version: number
  amendments: { version: number; date: string; reason: string; changes: { itemId: string; testName: string; from: string; to: string }[] }[]
  items: { id: string; testName: string; unit: string | null; refRange: string | null; resultValue: string | null; resultText: string | null; flag: Flag | null; notes: string | null }[]
}
/** A released scan report: what the doctor concluded. The whole report is in the PDF. */
export interface ScanReport { id: string; accessionNo: string; study: string; date: string; hospital: Place; patient: Who | null; version: number; impression: string; amendedBecause: string | null }
export interface Paper { id: string; kind: string; title: string; note: string | null; mimeType: string; fromPatient: boolean; createdAt: string; hospital: Place; patient: Who | null }
export interface PatientCard { hospital: Place; patient: Who | null; cardNo: string; status: string; planName: string; type: 'INDIVIDUAL' | 'FAMILY'; members: string[]; coverage: { subscriptionId: string | null; endsAt: string | null; remaining: { inPerson: number; tele: number }; limits: { inPerson: number; tele: number } } | null }
export interface Ask { token: string; createdAt: string; hospital: Place; patient: Who | null }
export interface Request { id: string; kind: 'FAMILY_LINK' | 'DATA_COPY' | 'CORRECTION' | 'CLOSE_ACCOUNT'; note: string | null; memberName: string | null; status: 'OPEN' | 'DONE' | 'REFUSED' | 'WITHDRAWN'; answer: string | null; createdAt: string; decidedAt: string | null; hospital: Place }
export interface Phone { id: string; current: boolean; device: string | null; signedInAt: string; lastUsedAt: string }

export type Page =
  | { at: 'hospitals' } | { at: 'book'; tenantId?: string } | { at: 'visit'; visit: Visit } | { at: 'move'; visit: Visit } | { at: 'bill'; bill: Bill } | { at: 'cards' } | { at: 'family' } | { at: 'upload' }
  | { at: 'phones' } | { at: 'deleteAccount' } | { at: 'requests' } | { at: 'privacy' }
export type Tab = 'home' | 'visits' | 'records' | 'bills' | 'me'
