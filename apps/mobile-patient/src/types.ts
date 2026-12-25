export interface Place { id: string; name: string }
export interface Doctor { photoUrl?: string | null; id: string; name: string | null; specialty: string | null; qualification: string | null; feeInPersonPaise: number | null; bookingInPersonPaise?: number; bookingTelePaise?: number; feeTelePaise: number | null; hasSchedule: boolean }
export interface Branch { photoUrl?: string | null; id: string; code: string; name: string; address: string | null; phone: string | null; isMain: boolean }
export type Relation = 'SELF' | 'SPOUSE' | 'CHILD' | 'PARENT' | 'SIBLING' | 'OTHER'
export interface Who { id: string; name: string; relation: Relation }
export interface Member extends Who { patientNo: string; via: 'SELF' | 'PHONE' | 'HOSPITAL' | 'REGISTERED' }
export interface Hospital { tenantId: string; name: string; phone: string | null; patientId: string; patientNo: string; takes: { bookings: boolean; files: boolean; video: boolean; feedback: boolean; payments: boolean; medicines?: boolean }; people: Member[] }
export interface Me { identity: { id: string; phone: string | null; name: string | null }; hospitals: Hospital[]; language: 'en' | 'hi' | 'te' | null; reminderOptOut: boolean; /** False where the hospital's system cannot send notifications to phones. */ notifications?: boolean; google?: boolean; renewSession: boolean }
export interface Listed { patientId: string; name: string; askYear: boolean }

export type Status = 'PENDING_PAYMENT' | 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
export interface Visit {
  id: string; branchId: string; doctorId: string | null; scheduledAt: string; tokenNo: number | null; channel: 'IN_PERSON' | 'TELE'; status: Status; reason: string | null; feeWaived: boolean; ahead: number | null; holdUntil?: string | null; payment?: { holdUntil: string } | null
  hospital: Place; patient: Who | null; doctor: { id: string; fullName: string | null } | null; branch: { name: string; address: string | null; phone: string | null } | null
  /** What can be paid now to go with the booking, or what already was. */
  booking?: { chargePaise: number; paidPaise: number; laterPaise: number; invoiceId: string | null } | null
  canCancel: boolean; canMove: boolean; joinFrom: string | null; joinUntil: string | null
}
export interface Bill {
  source?: string; id: string; invoiceNo: string; status: 'UNPAID' | 'PARTIAL' | 'PAID' | 'REFUNDED' | 'VOID'; totalPaise: number; paidPaise: number; duePaise: number; /** Returned medicines, taken off the bill. */ creditedPaise: number; discountPaise: number; note: string | null; createdAt: string; hospital: Place; patient: Who | null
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
export interface PatientCard { hospital: Place; patient: Who | null; cardNo: string; status: string; planName: string; type: 'INDIVIDUAL' | 'FAMILY'; members: string[]; coverage: { subscriptionId: string | null; endsAt: string | null; remaining: { inPerson: number; tele: number }; limits: { inPerson: number; tele: number } } | null; /** Bought in the app and not paid: the bill that starts it. */ payBillId: string | null }
export interface CardPlan { id: string; name: string; type: 'INDIVIDUAL' | 'FAMILY'; issueFeePaise: number; planPricePaise: number; durationMonths: number; maxMembers: number; inPersonVisits: number; teleVisits: number }
/** What one hospital sells, and who of yours it could be for. The first of them is you. */
export interface CardShop { hospital: Place; plans: CardPlan[]; people: (Who & { hasCard: boolean })[] }
export interface Ask { token: string; createdAt: string; hospital: Place; patient: Who | null }
export interface Request { id: string; kind: 'FAMILY_LINK' | 'DATA_COPY' | 'CORRECTION' | 'CLOSE_ACCOUNT'; note: string | null; memberName: string | null; status: 'OPEN' | 'DONE' | 'REFUSED' | 'WITHDRAWN'; answer: string | null; createdAt: string; decidedAt: string | null; hospital: Place }
export interface Phone { id: string; current: boolean; device: string | null; signedInAt: string; lastUsedAt: string }

export interface Stay {
  id: string; admissionNo: string; status: 'ADMITTED' | 'DISCHARGED' | 'CANCELLED'; admittedAt: string; dischargedAt: string | null; expectedDischargeOn: string | null; reason: string; ward: string | null; doctor: string | null; invoiceId: string | null; hospital: Place; patient: Who | null
  summary: { diagnosis: string; course?: string; treatment?: string; condition?: string; advice?: string; medicines?: string; followUpOn?: string; warningSigns?: string; takeHome?: { name: string; dose: string; howOften: string; days?: number; instructions?: string }[] } | null
}
export interface MedicineOrder { id: string; consultationId: string; items: { name: string; dose: string | null; frequency: string | null; durationDays: number | null }[]; note: string | null; status: 'REQUESTED' | 'READY' | 'DECLINED' | 'COLLECTED' | 'CANCELLED'; answer: string | null; createdAt: string; hospital: Place; patient: Who | null }

export interface Free { time: string; doctorId: string; doctorName?: string | null }
/** The choices made so far on the way to a booking. */
export interface BookPick { tid: string; branch: Branch; how: 'IN_PERSON' | 'TELE'; /** Null: any doctor. */ doctor: Doctor | null }
export type Page =
  | { at: 'stays' } | { at: 'stayDetail'; stay: Stay } | { at: 'orders' } | { at: 'order'; rx: Rx }
  | { at: 'hospitals' } | { at: 'book' } | { at: 'bookDoctor'; tid: string } | { at: 'bookTime'; pick: BookPick } | { at: 'bookConfirm'; pick: BookPick; slot: Free } | { at: 'booked'; visit: Visit; tid: string } | { at: 'visit'; visit: Visit } | { at: 'move'; visit: Visit } | { at: 'bill'; bill: Bill; /** Offer this part first: the booking charge of a visit just booked. */ part?: number } | { at: 'cards' } | { at: 'cardPlan'; shop: CardShop; plan: CardPlan } | { at: 'family' } | { at: 'upload' }
  | { at: 'phones' } | { at: 'deleteAccount' } | { at: 'requests' } | { at: 'privacy' } | { at: 'file'; path: string }
export type Tab = 'home' | 'visits' | 'records' | 'bills' | 'me'
