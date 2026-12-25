import type { ExtraValue } from '@hms/contracts'
import type { DocType, GstStatus, MedicineTaxIssue, TaxCategory } from '@hms/billing-core/gst'
import type { ScheduleClass } from './tax'
import type { AllergyInfo, AllergyStatus, PrescriberReason } from './safety'

export interface PatientRow {
  id: string
  patientNo: string
  fullName: string
  gender: 'FEMALE' | 'MALE' | 'OTHER' | null
  dateOfBirth: string | null
  /** The date was worked out from an age or a year of birth. */
  dobEstimated?: boolean
  /** Numbers of duplicate records that were joined into this one. */
  formerNos?: string[]
  phone: string | null
  abhaNumber?: string | null
  abhaAddress?: string | null
  /** VERIFIED only when the national service confirmed it. SANDBOX and TEST are not real accounts; everything else is UNVERIFIED. */
  abhaStatus?: string | null
  abhaCapturedAt?: string | null
  allergies?: string[]
  allergyStatus?: AllergyStatus
  createdAt: string
}

export type Status = 'PENDING_PAYMENT' | 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW'

export interface AppointmentRow {
  id: string
  scheduledAt: string
  tokenNo: number | null
  channel: 'IN_PERSON' | 'TELE'
  status: Status
  reason: string | null
  patient: PatientRow
  doctor: { id: string; fullName: string | null } | null
  feeWaived: boolean
  invoice: { id: string; invoiceNo: string; status: InvoiceStatus; totalPaise: number; paidPaise: number; creditedPaise?: number } | null
}

export interface CardPlan {
  id: string
  name: string
  type: 'INDIVIDUAL' | 'FAMILY'
  issueFeePaise: number
  planPricePaise: number
  durationMonths: number
  maxMembers: number
  inPersonVisits: number
  teleVisits: number
}

export interface Coverage {
  cardNo: string
  subscriptionId: string | null
  endsAt: string | null
  remaining: { inPerson: number; tele: number }
  limits: { inPerson: number; tele: number }
}

export interface CardListRow {
  id: string
  cardNo: string
  status: 'ACTIVE' | 'BLOCKED'
  plan: CardPlan
  owner: PatientRow
  members: { id: string }[]
  planEndsAt: string | null
}

export interface CardDetail {
  id: string
  cardNo: string
  status: 'ACTIVE' | 'BLOCKED'
  plan: CardPlan
  owner: PatientRow
  members: { patient: PatientRow; coverage: Coverage | null }[]
  subscriptions: { id: string; startsAt: string; endsAt: string; pricePaise: number; paymentMethod: string }[]
  activeSubscription: { endsAt: string } | null
  amountDuePaise?: number
}

export interface BillSeller { name: string; branch: string; address: string; phone: string; gstin: string; status: GstStatus; stateCode: string | null; drugLicence: string; statement?: string }
export interface CreditNoteRow { id: string; noteNo: string; kind: 'REFUND' | 'RETURN' | 'VOID'; reason: string; totalPaise: number; createdAt: string; withinTime: boolean }
/** What the tax boxes offer today, and how many price list items still need a decision. */
export interface TaxSetup {
  status: GstStatus
  gstin: string
  stateCode: string | null
  sacChoices: { code: string; label: string }[]
  serviceRates: number[]
  goodsRates: number[]
  roomRent: { ratePercent: number; thresholdPaise: number; exemptWardKinds: string[]; source: string; sourceUrl: string | null } | null
  undecidedItems: number
}
export type InvoiceStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'REFUNDED' | 'VOID'
export interface InvoiceRow {
  id: string
  invoiceNo: string
  status: InvoiceStatus
  totalPaise: number
  paidPaise: number
  /** Value of returned medicines taken off what was still owed. */
  creditedPaise: number
  createdAt: string
  customerName?: string | null
  customerPhone?: string | null
  /** Walk-in counter sales have no registered patient. */
  patient: { id: string; fullName: string; patientNo: string } | null
}
export interface InvoiceDetail extends InvoiceRow {
  subtotalPaise: number
  discountPaise: number
  taxPaise: number
  refundedPaise: number
  /** "Tax invoice", "Bill of supply", "Receipt": what the law calls this paper. */
  title: string
  docType: DocType | 'INVOICE'
  /** Who issued it, as on the day of the bill. */
  seller: BillSeller | null
  customerGstin: string | null
  customerAddress: string | null
  placeOfSupply: string | null
  creditNotes: CreditNoteRow[]
  /** Only on the answer to creating a bill: what an accountant should look at. */
  taxWarnings?: string[]
  hospital: { legalName: string; address: string; phone: string; gstin: string; upiVpa: string }
  taxBreakup: { gstPercent: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[]
  gatewayEnabled: boolean
  /** Who else pays. The patient owes patientDuePaise, never the company's part. */
  payers: {
    company: { chargeId: string; accountId: string; name: string; gstin: string | null; sharePaise: number; receivedPaise: number; duePaise: number; statement: { id: string; no: string } | null } | null
    claim: { id: string; claimNo: string; payer: string; status: string; payTo: 'HOSPITAL' | 'PATIENT'; expectedPaise: number } | null
    credits: { id: string; kind: string; amountPaise: number; reason: string; reference: string | null; createdAt: string }[]
    patientDuePaise: number
  }
  refunds: { id: string; amountPaise: number; method: string; /** TO_ADVANCE went back onto the patient's deposit. */ kind: 'PAID_OUT' | 'TO_ADVANCE'; reason: string; otherMethodReason: string | null; createdAt: string }[]
  note: string | null
  discountReason: string | null
  voidReason: string | null
  voidedAt: string | null
  /** Which deposits paid for this bill, and what went back onto them. */
  allocations: { id: string; amountPaise: number; paymentId: string | null; refundId: string | null; advance: { id: string; receiptNo: string; method: string } }[]
  patient: (NonNullable<InvoiceRow['patient']> & { phone: string | null }) | null
  lines: { id: string; description: string; quantity: number; unitPaise: number; amountPaise: number; taxCategory: TaxCategory; gstPercent: number; hsnSac: string | null }[]
  payments: InvoicePayment[]
}
export interface InvoicePayment { id: string; amountPaise: number; method: string; /** ADVANCE used a deposit: no money moved. */ kind: 'RECEIVED' | 'ADVANCE'; reference: string | null; receivedAt: string; chequeStatus: 'PENDING' | 'CLEARED' | 'BOUNCED' | null; reversesId: string | null }
export interface Collections {
  date: string
  collectedPaise: number
  refundedPaise: number
  byMethod: Record<string, number>
  byKind: Record<string, number>
  depositsUsedPaise: number
  paymentCount: number
  invoicesIssued: number
  billedPaise: number
  outstandingPaise: number
  openShifts: number
  closing: Closing | null
  /** The day that money taken now counts for. Null in the combined view. */
  postingTo: string | null
}
export interface Closing {
  id: string
  date: string
  /** PAYMENTS_ONLY: closed before deposits and refunds were part of the count. */
  basis: string
  expectedCashPaise: number
  countedCashPaise: number
  differencePaise: number
  totalCollectedPaise: number
  expected: Record<string, number> | null
  counted: Record<string, number> | null
  openShifts: number
  notes: string | null
  closedAt: string
  closedByName?: string | null
  reopenedAt: string | null
  reopenedByName?: string | null
  reopenReason: string | null
  branch?: { code: string; name: string }
}

export interface PatientAdvance {
  id: string
  receiptNo: string
  patientId: string
  amountPaise: number
  balancePaise: number
  appliedPaise: number
  refundedPaise: number
  chequeStatus: 'PENDING' | 'CLEARED' | 'BOUNCED' | null
  method: string
  reference?: string | null
  notes?: string | null
  createdAt: string
  patient?: { id: string; fullName: string; patientNo: string; phone?: string | null }
}

export interface FeeItem {
  id: string
  code: string
  name: string
  kind: string
  category?: string
  pricePaise: number
  active: boolean
  taxCategory: TaxCategory
  gstPercent: number
  sacCode: string | null
}

export interface Vitals { bpSystolic?: number; bpDiastolic?: number; pulse?: number; tempC?: number; spo2?: number; weightKg?: number; heightCm?: number }
export interface RxItem {
  id?: string
  medicineId?: string | null
  name: string
  dose?: string | null
  frequency?: string | null
  durationDays?: number | null
  instructions?: string | null
  quantity: number
  available?: number | null
}
export type LabFlag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH'
export interface LabLimits { refLow: string | null; refHigh: string | null; critLow: string | null; critHigh: string | null }
export interface LabItem extends LabLimits {
  id: string
  /** The history entry the value came from; 0 when nothing has been entered. Sent back with a change, so nobody overwrites a value they have not seen. */
  revision: number
  rangeLabel: string | null
  resultedBy: string | null
  /** Set when another laboratory does the test. */
  outsideLab: string | null
  outsideSentAt: string | null
  outsideReceivedAt: string | null
  outsideDocumentId: string | null
  testName: string
  unit: string | null
  refRange: string | null
  pricePaise: number
  resultText: string | null
  resultValue: string | null
  flag: LabFlag | null
  notes: string | null
  method?: string | null
  sampleBarcode?: string | null
  resultedAt: string | null
  test?: { turnaroundHours: number | null; sampleType: string }
}
export interface LabOrder {
  id: string
  orderNo: string
  sampleBarcode?: string | null
  clinicalNotes?: string | null
  rejectionReason?: string | null
  status: 'ORDERED' | 'COLLECTED' | 'RESULTED' | 'RELEASED' | 'CANCELLED'
  createdAt: string
  collectedAt: string | null
  releasedAt: string | null
  patient: { id: string; fullName: string; patientNo: string; phone: string | null; dateOfBirth: string | null; gender: string | null }
  invoice: { id: string; invoiceNo: string; status: InvoiceStatus; totalPaise: number; paidPaise: number; creditedPaise?: number } | null
  items: LabItem[]
  /** 0 until released; more than 1 means the report was amended. */
  reportVersion: number
  verification: LabVerification | null
  versions: { version: number; reason: string | null; verification: LabVerification; issuedAt: string }[]
  cancelReason: string | null
  /** The message that told the patient the report is ready, if one was made. Only with one order, not in a list. */
  notice?: { status: string; createdAt: string; sentAt: string | null } | null
}
export interface LabPrevious { itemId: string; value: string | null; numeric: boolean; unit: string | null; flag: LabFlag | null; at: string; orderNo: string }
/** What stands beside the entry form: values of an analyser that nobody has accepted, and what is wrong with the controls. */
export interface LabBench {
  fromMachine: { id: string; itemId: string; machine: string; value: string; rawValue: string; rawUnit: string | null; rawFlags: string | null; note: string | null; observedAt: string | null; receivedAt: string }[]
  deltas: { itemId: string; percent: number }[]
  qc: { itemId: string; testName: string; state: 'FAILED' | 'MISSING'; words: string; holds: boolean }[]; qcBlocksRelease: boolean
}
export type LabVerification = 'SECOND_PERSON' | 'SAME_PERSON' | 'AMENDER' | 'NOT_RECORDED'
export interface LabRange extends LabLimits { id: string; sex: 'MALE' | 'FEMALE' | 'OTHER' | null; ageUnit: 'DAYS' | 'MONTHS' | 'YEARS'; ageFrom: number | null; ageTo: number | null }
export interface LabSettings { allowSameVerifier: boolean; criticalEscalateMinutes: number; qcBlocksRelease: boolean; qcValidHours: number; qcRunMinutes: number; verifiers: { id: string; name: string | null }[] }
interface LabSeen { value: string | null; flag: LabFlag | null; reason: string | null; kind: string; at: string }
export interface LabAlert {
  id: string; kind: 'CRITICAL' | 'CHANGED'; status: 'OPEN' | 'ACKNOWLEDGED' | 'SUPERSEDED'; raisedAt: string; raisedByName: string | null
  mine: boolean; escalated: boolean; escalateMinutes: number; noDoctor: boolean; withdrawn: boolean
  patient: { id: string; fullName: string; patientNo: string }; order: { id: string; orderNo: string; status: LabOrder['status'] }; branchName: string
  testName: string; value: string | null; flag: LabFlag | null; refRange: string | null; reason: string | null; previous: LabSeen | null; current: LabSeen | null
  doctorName: string | null; admissionDoctorName: string | null
  acknowledged: { at: string; byName: string | null; via: 'SCREEN' | 'PHONE'; action: string; informedName: string | null; informedAt: string | null } | null
  supersededAt: string | null; canAcknowledge: boolean; canRecordCall: boolean
}
export interface LabTest extends LabLimits {
  id: string
  code: string
  name: string
  deltaPercent?: number | null
  department?: string | null
  sampleType: string
  method?: string | null
  pricePaise: number
  unit: string | null
  ranges: LabRange[]
  turnaroundHours?: number | null
  active?: boolean
}
export interface NoteVersion { complaints: string | null; findings: string | null; diagnosis: string | null; advice: string | null; followUpOn: string | null; vitals: Vitals | null; items: RxItem[]; /** Fields the hospital added for a speciality. */ extra?: ExtraValue[] | null }
export interface Amendment { version: number; reason: string; changed: string[]; before: NoteVersion & { signedAt: string }; amendedAt: string; amendedByName: string | null }
export interface Consultation extends NoteVersion {
  id: string
  vitalsAt?: string | null
  vitalsByName?: string | null
  completedAt: string | null
  doctorId: string | null
  doctorName?: string | null
  rxNo?: string | null
  /** Counts the saves of a draft; a save names the one it started from. */
  draftRev: number
  savedAt: string | null
  savedBy: string | null
  savedByName?: string | null
  noteVersion: number
  amendments?: Amendment[]
  /** Alerts the doctor went ahead with, and why. */
  overrides?: { id: string; level: string; title: string; reason: string | null }[]
  labOrders: LabOrder[]
}
export interface RunningMedicine { name: string; dose: string | null; frequency: string | null; durationDays: number; rxNo: string | null; until: string }
export interface ConsultationBundle { /** Of the person writing, or of the doctor of the visit. */ specialty?: string | null;
  appointment: AppointmentRow
  consultation: Consultation | null
  /** The last five signed visits, newest first. */
  history: (NoteVersion & { id: string; completedAt: string; doctorName: string | null; rxNo: string | null })[]
  running: RunningMedicine[]
  nextVisit: { id: string; scheduledAt: string; doctor: { fullName: string | null } | null } | null
}
export interface Medicine {
  id: string
  name: string
  genericName: string | null
  form: string
  strength: string | null
  unitLabel: string
  pricePaise: number
  reorderLevel: number
  active: boolean
  onHand: number
  nextExpiry: string | null
  barcode: string | null
  manufacturer: string | null
  hsnCode: string | null
  rack: string | null
  gstPercent: number
  taxCategory: TaxCategory
  scheduleDrug: boolean
  scheduleClass: ScheduleClass
  /** What is still to be settled about this medicine's tax and schedule. */
  taxIssues: MedicineTaxIssue[]
  packSize: number
  packLabel: string
}
export interface Batch { id: string; batchNo: string; expiryDate: string; qtyReceived: number; qtyOnHand: number; costPaise: number | null }
export interface PendingRx {
  id: string
  completedAt: string
  patient: { id: string; fullName: string; patientNo: string }
  doctor: { fullName: string | null } | null
  items: RxItem[]
  allergy: AllergyInfo
  prescriber: PrescriberReason[]
}

export interface MessageRow {
  id: string
  channel: 'SMS' | 'WHATSAPP'
  template: string
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'SKIPPED'
  body: string
  toPhone: string
  attempts: number
  error: string | null
  createdAt: string
  sentAt: string | null
  patient: { id: string; fullName: string; patientNo: string } | null
}
export interface MessagingSettings {
  appointmentConfirmed: boolean
  appointmentReminder: boolean
  followUpReminder: boolean
  cardExpiry: boolean
  reportReady: boolean
  receiptAfterPayment: boolean
  /** What goes by WhatsApp to patients who agreed to it. */
  whatsapp: string[]
  whatsappConnected: boolean
  /** Reminders due between these times wait for the morning. The same time twice means at any hour. */
  quietFrom: string
  quietTo: string
  /** False when the SMS service sends only approved texts, so nothing can be written by hand. */
  freeText: boolean
}
