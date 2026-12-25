export interface Branch { id: string; code: string; name: string }
export interface Tenant { id: string; name: string; status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED'; trialEndsAt: string | null; suspendedReason: string | null; handoverUntil: string | null; features: string[]; readOnlyFeatures: string[] }
export interface Me {
  /** What this person may do, resolved by the server from their roles, personal exceptions and the hospital's settings. */
  permissions: string[]
  user: { id: string; name: string | null; role: string; roles: string[]; signInAs?: string | null }
  tenant: Tenant
  branches: Branch[]
  /** What this installation is connected to. */
  services?: { push: boolean; video: boolean }
  mustChangePassword?: boolean
  security?: { mfaEnabled: boolean; mfaRequired: boolean }
  idleMinutes?: number
}
export interface HospitalChoice { tenantId: string; name: string; roles: string[] }

export interface Person { id: string; fullName: string; patientNo: string; gender?: string | null; dateOfBirth?: string | null; dobEstimated?: boolean; phone?: string | null; allergies?: string[]; allergyStatus?: string | null }
export type Status = 'PENDING_PAYMENT' | 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'
export interface Appt {
  id: string; scheduledAt: string; tokenNo: number | null; channel: 'IN_PERSON' | 'TELE'; status: Status; reason: string | null; feeWaived: boolean
  patient: Person
  doctor: { id: string; fullName: string | null } | null
  invoice?: { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number } | null
}
export interface Today { total: number; completed: number; appointments: Appt[] }
export type Readings = Record<string, number>
/** Read off the patient rather than typed. Without both, a set at the bedside has no complete early-warning score. */
export interface Bedside { oxygen?: boolean; acvpu?: 'A' | 'C' | 'V' | 'P' | 'U' }
export interface WardScore { total: number | null; atLeast: number; level: 0 | 1 | 2 | 3 | 4; why: string | null }
export interface Consult { vitals: Readings | null; vitalsAt: string | null; completedAt: string | null }

export interface Inpatient { id: string; admissionNo: string; status: string; admittedAt: string; dischargedAt: string | null; reason: string; expectedDischargeOn: string | null; patient: Person; doctorId: string; doctorName: string | null; ward: string | null; bedCode: string | null }
export interface WardNote { id: string; kind: 'NOTE' | 'VITALS' | 'ROUND' | 'ORDER'; text: string | null; vitals: Readings | null; score?: WardScore | null; recordedAt: string; sentLate: boolean; createdAt: string; author: string | null }
export interface Chart { id: string; admissionNo: string; status: string; admittedAt: string; dischargedAt: string | null; reason: string; provisionalDiagnosis: string | null; expectedDischargeOn: string | null; doctorName: string | null; patient: Person; bed: { id: string; code: string; ward: string } | null; may: { readNotes: boolean; nursingNotes: boolean; doctorNotes: boolean }; notes: WardNote[] }

export interface ErVisit { id: string; arrivalNo: string; patientId: string | null; patientLabel: string; complaint: string; triage: number; arrivalMode: string; status: string; arrivedAt: string; seenAt: string | null; vitals: Readings | null; notes: string | null; doctorName?: string | null; waitMinutes?: number; breached?: boolean; patient?: Person | null }
export interface ErBoard { visits: ErVisit[]; stats: { waiting: number; inTreatment: number; observation: number; breaches: number }; targets: Record<string, number> }

export interface LabValue { value: string | null; flag: string | null; reason?: string | null }
export interface LabAlert {
  id: string; kind: 'CRITICAL' | 'AMENDED'; status: 'OPEN' | 'ACKNOWLEDGED' | 'SUPERSEDED'; raisedAt: string; mine: boolean; escalated: boolean; escalateMinutes: number; noDoctor: boolean
  patient: Person; order: { id: string; orderNo: string }; branchName: string; testName: string; value: string | null; flag: string | null; refRange: string | null; reason: string | null; withdrawn: boolean
  previous: LabValue | null; current: LabValue | null; doctorName: string | null; admissionDoctorName: string | null
  acknowledged: { at: string; byName: string | null; via: string; action: string | null; informedName: string | null; informedAt: string | null } | null
  canAcknowledge: boolean; canRecordCall: boolean
}
export interface LabOrder { id: string; orderNo: string; status: string; createdAt: string; collectedAt: string | null; sampleBarcode: string | null; rejectionReason: string | null; clinicalNotes: string | null; patient: Person; items: { id: string; testName: string; sampleType?: string | null }[] }

export interface Task { id: string; title: string; details: string | null; priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'; status: 'OPEN' | 'DONE' | 'CANCELLED'; dueAt: string | null; overdue: boolean; assignedTo: string | null; assigneeName: string | null; creatorName: string | null; createdBy: string; patient: { id: string; fullName: string; patientNo: string } | null }
export interface InboxAlert { key: string; severity: 'critical' | 'warning' | 'info'; title: string; detail: string; href: string; count?: number }
export interface Inbox { alerts: InboxAlert[]; count: number }
export interface Shift { id: string; date: string; startTime: string; endTime: string; kind: string; branch: string | null }
export interface Leave { id: string; fromDate: string; toDate: string; kind: string; reason: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' }
export interface Doctor { id: string; name: string | null; specialty: string | null; hasProfile: boolean }
export interface ScanResult {
  kind: string; outcome: 'DONE' | 'INFO' | 'CHOOSE' | 'NEEDS_BOOKING' | 'DENIED' | 'NOT_FOUND'; tone: 'success' | 'info' | 'warning' | 'error'; title: string; message: string
  patient?: { id: string; fullName: string; patientNo: string }; choices?: { id: string; label: string; sub?: string }[]; facts?: { label: string; value: string }[]; order?: { id: string; orderNo: string; status: string }
}

/** Where a screen is. Kept as plain data, so that a notification can only ever open one of these. */
export type Page =
  | { at: 'queue' } | { at: 'visit'; id: string } | { at: 'patient'; id: string } | { at: 'allergies'; id: string } | { at: 'file'; id: string; title: string }
  | { at: 'ward' } | { at: 'admission'; id: string } | { at: 'emergency' } | { at: 'arrival' } | { at: 'casualty'; id: string }
  | { at: 'lab-alerts' } | { at: 'samples' } | { at: 'tasks' } | { at: 'shifts' } | { at: 'waiting' }
  | { at: 'pages'; patientId: string; name: string; appointmentId?: string }
  | { at: 'phones' } | { at: 'second-step' } | { at: 'password' }
export type Tab = 'today' | 'patients' | 'scan' | 'alerts' | 'me'
