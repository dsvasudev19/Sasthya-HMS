import { z } from "zod";
import { GST_STATES, gstinProblem, isHsn } from "@hms/billing-core/gst";

export const genderSchema = z.enum(["FEMALE", "MALE", "OTHER"]);

export const createPatientInput = z.object({
  fullName: z.string().trim().min(2).max(120),
  gender: genderSchema.optional(),
  dateOfBirth: z.coerce.date().optional(),
  phone: z
    .string()
    .regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number")
    .optional(),
  /** Registering someone who arrived unidentified in the emergency department: links the new record to that visit. */
  erVisitId: z.string().uuid().optional(),
});
export type CreatePatientInput = z.infer<typeof createPatientInput>;

export const patientDto = z.object({
  id: z.string().uuid(),
  patientNo: z.string(),
  fullName: z.string(),
  gender: genderSchema.nullable(),
  dateOfBirth: z.coerce.date().nullable(),
  phone: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type PatientDto = z.infer<typeof patientDto>;

export const loginInput = z.object({
  email: z.string().trim().email("Enter a valid email address").toLowerCase().optional(),
  phone: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number").optional(),
  password: z.string().min(1).max(128),
  tenantId: z.string().uuid().optional(),
}).refine((d) => !!d.email || !!d.phone, { message: "Email or phone is required" });
export type LoginInput = z.infer<typeof loginInput>;

export const appointmentStatusSchema = z.enum(["SCHEDULED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"]);
export type AppointmentStatus = z.infer<typeof appointmentStatusSchema>;

export const createAppointmentInput = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid().optional(),
  scheduledAt: z.coerce.date(),
  channel: z.enum(["IN_PERSON", "TELE"]).default("IN_PERSON"),
  reason: z.string().trim().max(300).optional(),
});
export type CreateAppointmentInput = z.infer<typeof createAppointmentInput>;

export const updateAppointmentStatusInput = z.object({ status: appointmentStatusSchema });

const phone = z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number");
export const otpRequestInput = z.object({ phone });
export const otpVerifyInput = z.object({ phone, code: z.string().regex(/^\d{6}$/) });

export const paymentMethodSchema = z.enum(["CASH", "UPI", "CARD", "INSURANCE", "CHEQUE", "BANK_TRANSFER"]);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

export const issueCardInput = z.object({
  planId: z.string().uuid(),
  ownerPatientId: z.string().uuid(),
  memberPatientIds: z.array(z.string().uuid()).max(4).default([]), // other members, besides the owner
  paymentMethod: paymentMethodSchema,
});
export const renewCardInput = z.object({ paymentMethod: paymentMethodSchema });
export const addMemberInput = z.object({ patientId: z.string().uuid() });

export const joinHospitalInput = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  gender: genderSchema.optional(),
  dateOfBirth: z.coerce.date().optional(),
});
export const patientBookingInput = z.object({
  tenantId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  doctorId: z.string().uuid().optional(),
  scheduledAt: z.coerce.date(),
  channel: z.enum(["IN_PERSON", "TELE"]).default("IN_PERSON"),
  reason: z.string().trim().max(300).optional(),
});

// ── GST ──
export const taxCategorySchema = z.enum(["TAXABLE", "NIL", "EXEMPT", "UNSPECIFIED"]);
/** Whether the rate is one in force is checked against the dated rules in the database; this is only the shape. */
const gstRate = z.number().int().min(0).max(100);
export const hsnSchema = z.string().trim().refine(isHsn, "An HSN or SAC code has 4, 6 or 8 digits");
export const gstinSchema = z.string().trim().toUpperCase().superRefine((v, ctx) => { const problem = gstinProblem(v); if (problem) ctx.addIssue({ code: "custom", message: problem }); });
const stateCode = z.string().refine((v) => v in GST_STATES, "Choose a State");
/** An empty box clears the field. */
const clearable = <T extends z.ZodType>(t: T) => t.or(z.literal("").transform(() => null)).nullable().optional();
const taxChoice = { taxCategory: taxCategorySchema.optional(), gstPercent: gstRate.optional() };
/** Who the bill is made out to, when it is a business, a large bill, or someone who asks for the details to be printed. */
const billedTo = { customerGstin: gstinSchema.optional(), customerAddress: z.string().trim().max(300).optional(), customerState: stateCode.optional() };

const paise = z.number().int().min(0).max(100_000_000);
export const lineKindSchema = z.enum(["CONSULTATION", "CARD_ISSUE", "CARD_PLAN", "SERVICE", "MEDICINE", "LAB", "OTHER"]);

export const createInvoiceInput = z.object({
  patientId: z.string().uuid(),
  appointmentId: z.string().uuid().optional(),
  lines: z
    .array(z.object({ kind: lineKindSchema.default("SERVICE"), description: z.string().trim().min(1).max(200), quantity: z.number().int().min(1).max(1000).default(1), unitPaise: paise,
      // From the price list: its tax treatment comes with it. Otherwise say it here, or leave it for the accountant.
      feeItemId: z.string().uuid().optional(), ...taxChoice, hsnSac: hsnSchema.optional() }))
    .min(1)
    .max(30),
  ...billedTo,
  discountPaise: paise.default(0),
  note: z.string().trim().max(300).optional(),
  // Optional immediate payment: omit amountPaise to pay the full total.
  payment: z.object({ method: paymentMethodSchema, amountPaise: paise.min(1).optional(), reference: z.string().trim().max(80).optional() }).optional(),
});
export const paymentInput = z.object({ amountPaise: paise.min(1), method: paymentMethodSchema, reference: z.string().trim().max(80).optional() });
export const closingInput = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), countedCashPaise: paise, notes: z.string().trim().max(300).optional() });
export const updateFeeInput = z.object({ pricePaise: paise.optional(), name: z.string().trim().min(2).max(120).optional(), active: z.boolean().optional(), ...taxChoice, sacCode: clearable(hsnSchema) });
export const createFeeInput = z.object({ name: z.string().trim().min(2).max(120), kind: z.enum(["SERVICE", "OTHER"]).default("SERVICE"), pricePaise: paise, taxCategory: taxCategorySchema, gstPercent: gstRate.default(0), sacCode: hsnSchema.optional() });
export const patientAdvanceInput = z.object({
  patientId: z.string().uuid(),
  amountPaise: paise.min(1),
  method: paymentMethodSchema,
  reference: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(300).optional(),
});

// ── clinical ──
const num = (min: number, max: number) => z.number().min(min).max(max);
export const vitalsSchema = z.object({
  bpSystolic: num(40, 300).optional(),
  bpDiastolic: num(20, 200).optional(),
  pulse: num(20, 250).optional(),
  tempC: num(30, 45).optional(),
  spo2: num(30, 100).optional(),
  weightKg: num(0.3, 400).optional(),
  heightCm: num(20, 260).optional(),
});
export type Vitals = z.infer<typeof vitalsSchema>;

export const prescriptionItemInput = z.object({
  medicineId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  dose: z.string().trim().max(60).optional(),
  frequency: z.string().trim().max(60).optional(),
  durationDays: z.number().int().min(1).max(365).optional(),
  instructions: z.string().trim().max(160).optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
});
export const consultationInput = z.object({
  complaints: z.string().trim().max(2000).optional(),
  vitals: vitalsSchema.optional(),
  diagnosis: z.string().trim().max(1000).optional(),
  advice: z.string().trim().max(2000).optional(),
  followUpOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  items: z.array(prescriptionItemInput).max(30).optional(),
});

// ── prescription safety ──
/** The alerts someone has read and is going ahead with. A STOP needs its reason; whether that is good enough is decided with the alert. */
export const safetyAcknowledgements = z.array(z.object({ key: z.string().min(1).max(400), reason: z.string().trim().max(500).optional() })).max(200).default([]);
export const consultationCompleteInput = z.object({ overrides: safetyAcknowledgements });
export const safetyCheckInput = z.object({ items: z.array(z.object({ medicineId: z.string().uuid().optional(), name: z.string().trim().min(1).max(120) })).max(30) });
export const posSafetyCheckInput = z.object({ patientId: z.string().uuid().optional(), consultationId: z.string().uuid().optional(), items: z.array(z.object({ medicineId: z.string().uuid() })).max(60) });
export const allergiesInput = z.object({
  status: z.enum(["NOT_RECORDED", "NONE_KNOWN", "RECORDED"]),
  allergies: z.array(z.object({
    text: z.string().trim().min(1).max(60),
    reaction: z.string().trim().max(120).nullish().transform((v) => v || null),
    severity: z.enum(["MILD", "MODERATE", "SEVERE"]).nullish().transform((v) => v ?? null),
  })).max(30).default([]),
  // The list the editor started from, so that one person's change never silently drops what another just added.
  basedOn: z.array(z.string().max(60)).max(60),
}).refine((v) => (v.status === "RECORDED") === (v.allergies.length > 0), { message: "List at least one allergy, or choose \"No known allergies\"", path: ["allergies"] });
export const interactionRuleInput = z.object({
  a: z.string().trim().min(2).max(80),
  b: z.string().trim().min(2).max(80),
  severity: z.enum(["CONTRAINDICATED", "SERIOUS", "CAUTION"]),
  advice: z.string().trim().min(5).max(500),
  source: z.string().trim().min(5).max(300),
});
export const interactionRulePatch = interactionRuleInput.partial().extend({ active: z.boolean().optional() });

// ── pharmacy ──
export const medicineFormSchema = z.enum(["TABLET", "CAPSULE", "SYRUP", "INJECTION", "OINTMENT", "DROPS", "OTHER"]);
export const scheduleClassSchema = z.enum(["NONE", "H", "H1", "X"]);
const medicineFields = z.object({
  name: z.string().trim().min(2).max(120),
  genericName: z.string().trim().max(120).optional(),
  form: medicineFormSchema,
  strength: z.string().trim().max(40).optional(),
  unitLabel: z.string().trim().min(1).max(20),
  packSize: z.number().int().min(1).max(10_000),
  packLabel: z.string().trim().min(1).max(20),
  pricePaise: z.number().int().min(0).max(10_000_000),
  reorderLevel: z.number().int().min(0).max(100_000),
  // No default: a medicine without a rate is saved as "not chosen" and waits in the tax worklist.
  ...taxChoice,
  barcode: z.string().trim().min(3).max(40).optional(),
  manufacturer: z.string().trim().max(80).optional(),
  hsnCode: hsnSchema.optional(),
  rack: z.string().trim().max(30).optional(),
  scheduleClass: scheduleClassSchema.optional(),
  /** Older screens and files only say yes or no. Yes means "H or H1, not said which". */
  scheduleDrug: z.boolean().optional(),
});
export const medicineInput = medicineFields.extend({
  form: medicineFormSchema.default("TABLET"), unitLabel: medicineFields.shape.unitLabel.default("tablet"), packSize: medicineFields.shape.packSize.default(1),
  packLabel: medicineFields.shape.packLabel.default("strip"), reorderLevel: medicineFields.shape.reorderLevel.default(10),
});
export const documentKindSchema = z.enum(["PRESCRIPTION_SCAN", "LAB_REPORT", "IMAGING", "DISCHARGE_SUMMARY", "ID_PROOF", "CONSENT", "INSURANCE", "OTHER"]);
export const documentFieldsInput = z.object({
  kind: documentKindSchema.default("OTHER"),
  title: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  appointmentId: z.string().uuid().optional(),
  visibleToPatient: z.enum(["true", "false"]).default("true"),
});
// Ayushman Bharat Digital Mission health ID, as typed or scanned (spaces and dashes are tolerated). Only the shape is checked:
// NHA publishes no check-digit rule we could cite, so a well-formed number is still an unverified one.
const abhaNumberField = z.string().trim().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\d{14}$/, "An ABHA number has 14 digits"));
const abhaAddressField = z.string().trim().toLowerCase().regex(/^[a-z0-9._]{4,30}@(abdm|sbx)$/, "An ABHA address looks like name@abdm");
export const clinicalProfileInput = z.object({
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).nullable().optional(),
  allergies: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  chronicConditions: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  clinicalNotes: z.string().trim().max(2000).nullable().optional(),
  abhaNumber: abhaNumberField.nullable().optional().or(z.literal("").transform(() => null)),
  abhaAddress: abhaAddressField.nullable().optional().or(z.literal("").transform(() => null)),
});
/** Recording an ABHA from the patient page: the number is the point, the address is optional. */
export const abhaInput = z.object({
  abhaNumber: abhaNumberField,
  abhaAddress: abhaAddressField.nullable().optional().or(z.literal("").transform(() => null)),
});
export const taskInput = z.object({
  title: z.string().trim().min(2).max(160),
  details: z.string().trim().max(1000).optional(),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).default("NORMAL"),
  dueAt: z.coerce.date().nullable().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  patientId: z.string().uuid().nullable().optional(),
});
export const taskPatch = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  details: z.string().trim().max(1000).nullable().optional(),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
  dueAt: z.coerce.date().nullable().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  status: z.enum(["OPEN", "DONE", "CANCELLED"]).optional(),
});
export const medicineImportRow = z.object({
  name: z.string().trim().min(2).max(120),
  strength: z.string().trim().max(40).optional(),
  genericName: z.string().trim().max(120).optional(),
  form: medicineFormSchema.optional(),
  unitLabel: z.string().trim().min(1).max(20).optional(),
  packSize: z.number().int().min(1).max(10_000).optional(),
  pricePaise: z.number().int().min(0).max(10_000_000),
  ...taxChoice,
  barcode: z.string().trim().min(3).max(40).optional(),
  manufacturer: z.string().trim().max(80).optional(),
  hsnCode: hsnSchema.optional(),
  rack: z.string().trim().max(30).optional(),
  reorderLevel: z.number().int().min(0).max(100_000).optional(),
  scheduleClass: scheduleClassSchema.optional(),
  scheduleDrug: z.boolean().optional(),
  // Opening stock, all three or none.
  batchNo: z.string().trim().min(1).max(40).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  qty: z.number().int().min(1).max(1_000_000).optional(),
  costPaise: z.number().int().min(0).max(10_000_000).optional(),
});
export const medicineImportInput = z.object({ rows: z.array(z.record(z.string(), z.unknown())).min(1).max(500), dryRun: z.boolean().default(false) });
export const collectDuesInput = z.object({ amountPaise: z.number().int().min(1).max(100_000_000), method: z.enum(["CASH", "UPI", "CARD"]), reference: z.string().trim().max(80).optional() });
// Only what is sent changes. (Built from the fields without defaults: a default here would quietly reset everything left out.)
export const medicinePatch = medicineFields.partial().extend({ active: z.boolean().optional() });
/** The worklist: one tax treatment for several medicines, chosen by a person. */
export const medicineTaxInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), ...taxChoice, hsnCode: hsnSchema.optional(), scheduleClass: scheduleClassSchema.optional() })
  .refine((v) => v.taxCategory !== undefined || v.gstPercent !== undefined || v.hsnCode !== undefined || v.scheduleClass !== undefined, "Choose what to change");
export const receiptInput = z.object({
  medicineId: z.string().uuid(),
  batchNo: z.string().trim().min(1).max(40),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  qty: z.number().int().min(1).max(1_000_000),
  costPaise: z.number().int().min(0).max(10_000_000).optional(),
});
export const adjustmentInput = z.object({
  batchId: z.string().uuid(),
  qtyDelta: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, "Quantity cannot be zero"),
  reason: z.enum(["DAMAGE", "EXPIRED", "COUNT_CORRECTION"]),
  note: z.string().trim().max(200).optional(),
});
/** Rule 65 of the Drugs Rules 1945. Needed when a Schedule H, H1 or X medicine is sold against a prescription from outside this hospital. */
const prescribedBy = { prescriber: z.string().trim().max(100).optional(), prescriberAddress: z.string().trim().max(300).optional(), prescriberRegNo: z.string().trim().max(40).optional() };
export const dispenseInput = z.object({
  patientId: z.string().uuid(),
  consultationId: z.string().uuid().optional(),
  items: z.array(z.object({ medicineId: z.string().uuid(), qty: z.number().int().min(1).max(10_000) })).min(1).max(30),
  payment: z.object({ method: paymentMethodSchema }).optional(),
  acknowledgements: safetyAcknowledgements,
  ...prescribedBy,
});

// ── lab ──
// Stored with three decimal places. A finer value is refused, never rounded without telling anyone.
const decimal = z.number().min(-999_999_999).max(999_999_999).refine((v) => Number(v.toFixed(3)) === v, "Use at most 3 decimal places");
const labTestFields = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,20}$/),
  name: z.string().trim().min(2).max(120),
  department: z.string().trim().max(60).optional(),
  sampleType: z.enum(["BLOOD", "URINE", "STOOL", "SWAB", "OTHER"]),
  method: z.string().trim().max(60).optional(),
  pricePaise: z.number().int().min(0).max(10_000_000),
  unit: z.string().trim().max(20).optional(),
  refLow: decimal.optional().nullable(),
  refHigh: decimal.optional().nullable(),
  critLow: decimal.optional().nullable(),
  critHigh: decimal.optional().nullable(),
  turnaroundHours: z.number().int().min(1).max(168),
});
export const labTestInput = labTestFields.extend({ sampleType: labTestFields.shape.sampleType.default("BLOOD"), turnaroundHours: labTestFields.shape.turnaroundHours.default(4) });
// Built from the fields without their defaults: changing a price must not reset the sample type.
export const labTestPatch = labTestFields.partial().extend({ active: z.boolean().optional() });

export interface LabLimits { refLow?: number | null; refHigh?: number | null; critLow?: number | null; critHigh?: number | null }
/** Why a set of limits cannot be right, or null. A critical limit inside the normal range would mark healthy values as critical. */
export function labLimitsProblem(l: LabLimits): string | null {
  const has = (v: number | null | undefined): v is number => v !== null && v !== undefined;
  if (has(l.refLow) && has(l.refHigh) && l.refLow > l.refHigh) return "The low end of the reference range is above its high end";
  if (has(l.critLow) && has(l.critHigh) && l.critLow >= l.critHigh) return "The critical low limit must be below the critical high limit";
  if (has(l.critLow) && has(l.refLow) && l.critLow > l.refLow) return "The critical low limit is above the low end of the reference range";
  if (has(l.critHigh) && has(l.refHigh) && l.critHigh < l.refHigh) return "The critical high limit is below the high end of the reference range";
  if (has(l.critLow) && has(l.refHigh) && l.critLow >= l.refHigh) return "The critical low limit is above the reference range";
  if (has(l.critHigh) && has(l.refLow) && l.critHigh <= l.refLow) return "The critical high limit is below the reference range";
  return null;
}
/** Optional limits per sex and age band. Ages are completed units and both ends count. */
export const labTestRangesInput = z.object({
  ranges: z.array(z.object({
    sex: genderSchema.nullable().optional(),
    ageUnit: z.enum(["DAYS", "MONTHS", "YEARS"]).default("YEARS"),
    ageFrom: z.number().int().min(0).max(50_000).nullable().optional(),
    ageTo: z.number().int().min(0).max(50_000).nullable().optional(),
    refLow: decimal.nullable().optional(), refHigh: decimal.nullable().optional(), critLow: decimal.nullable().optional(), critHigh: decimal.nullable().optional(),
  })).max(30),
});
export const labOrderInput = z.object({ testIds: z.array(z.string().uuid()).min(1).max(20), sampleBarcode: z.string().trim().max(40).optional(), clinicalNotes: z.string().trim().max(500).optional() });
export const walkInLabOrderInput = labOrderInput.extend({ patientId: z.string().uuid(), payment: z.object({ method: paymentMethodSchema }).optional() });
export const sampleRejectInput = z.object({ reason: z.string().trim().min(3).max(300) });
const labResultRow = z.object({
  itemId: z.string().uuid(), resultValue: decimal.optional(), resultText: z.string().trim().max(200).optional(), notes: z.string().trim().max(300).optional(),
  /** The revision the person was looking at. Needed to change a value that is already there. */
  expectedRevision: z.number().int().min(0).optional(),
  /** Why an existing value is changed. */
  reason: z.string().trim().max(300).optional(),
});
export type LabResultRow = z.infer<typeof labResultRow>;
export const labResultsInput = z.object({
  results: z.array(labResultRow).min(1).max(30),
  /** One reason for every correction in this save; a row's own reason wins. */
  reason: z.string().trim().max(300).optional(),
});
export const labAmendInput = z.object({ results: z.array(labResultRow.omit({ reason: true })).min(1).max(30), reason: z.string().trim().min(3, "Say why the report is amended").max(300) });
export const releaseInput = z.object({
  force: z.boolean().default(false),
  /** The revision of each result as the verifier saw it, so nobody releases a value that changed under them. */
  seen: z.array(z.object({ itemId: z.string().uuid(), revision: z.number().int().min(0) })).max(30).optional(),
});
export const labCancelInput = z.object({ reason: z.string().trim().max(300).optional() });
export const labAckInput = z.object({ action: z.string().trim().min(3, "Say what you did").max(500) });
export const labPhoneInput = z.object({
  informedName: z.string().trim().min(2, "Name the person you told").max(120),
  informedAt: z.coerce.date(),
  readBack: z.boolean(),
  note: z.string().trim().max(500).optional(),
});
export const labSettingsPatch = z.object({ allowSameVerifier: z.boolean().optional(), criticalEscalateMinutes: z.number().int().min(5).max(1440).optional() });

// ── messaging ──
export const messagingSettingsInput = z.object({
  appointmentConfirmed: z.boolean(),
  appointmentReminder: z.boolean(),
  followUpReminder: z.boolean(),
  cardExpiry: z.boolean(),
  reportReady: z.boolean(),
});
export const manualMessageInput = z.object({ patientId: z.string().uuid(), text: z.string().trim().min(2).max(500) });
export const languageSchema = z.enum(["en", "hi"]);
export const patientPatchInput = z.object({ language: languageSchema.optional(), reminderOptOut: z.boolean().optional() });

// ── accounts, team, subscription ──
export const roleSchema = z.enum(["OWNER", "ADMIN", "DOCTOR", "NURSE", "RECEPTIONIST", "PHARMACIST", "LAB_TECH"]);
export const planCodeSchema = z.enum(["PAY_PER_PATIENT", "STARTER", "UNLIMITED"]);
const passwordRule = z.string().min(8).max(128).regex(/[A-Za-z]/, "Use letters and numbers").regex(/\d/, "Use letters and numbers");

export const signupInput = z.object({
  hospitalName: z.string().trim().min(3).max(100),
  kind: z.enum(["HOSPITAL", "CLINIC", "PHARMACY"]),
  ownerName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().toLowerCase().optional(),
  phone: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number"),
  code: z.string().regex(/^\d{6}$/),
  password: passwordRule,
  planCode: planCodeSchema.default("STARTER"),
  client: z.enum(["web", "mobile"]).optional(),
});
const roleKey = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,30}$/);
export const teamAddInput = z.object({
  email: z.string().trim().email("Enter a valid email address").toLowerCase().optional(),
  phone: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number").optional(),
  fullName: z.string().trim().min(2).max(100),
  roles: z.array(roleKey).min(1).max(4),
  branchIds: z.array(z.string().uuid()).max(100).optional(),
}).refine((d) => !!d.email || !!d.phone, { message: "Email or phone is required" });
export const teamUpdateInput = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  email: z.string().trim().email("Enter a valid email address").toLowerCase().optional().nullable(),
  phone: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number").optional().nullable(),
});
export const teamRolesInput = z.object({ roles: z.array(roleKey).min(1).max(4) });
export const subscriptionPlanInput = z.object({ planCode: planCodeSchema });
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const platformTenantPatch = z.object({
  planCode: planCodeSchema.optional(),
  status: z.enum(["TRIAL", "ACTIVE", "SUSPENDED", "CLOSED"]).optional(),
  suspendedReason: z.string().trim().max(200).optional(),
  extendTrialDays: z.number().int().min(1).max(365).optional(),
  // More time for an overdue invoice: required when a hospital that still owes is switched back on. The day is included.
  graceUntil: ymd.optional(),
  graceReason: z.string().trim().min(3).max(200).optional(),
  // Closing: how long the organization admin can still download the records, and a deliberate yes when patients are still in the hospital's care.
  handoverUntil: ymd.optional(),
  closeWithPatients: z.boolean().optional(),
});
export const generateInvoicesInput = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), tenantIds: z.array(z.string().uuid()).max(500).optional() });
export const enforceInput = z.object({ tenantIds: z.array(z.string().uuid()).max(500).optional() });
export const payPlatformInvoiceInput = z.object({ paymentRef: z.string().trim().min(2).max(80) });

// ── refunds, profile, payment links ──
export const refundInput = z.object({ amountPaise: z.number().int().min(1).max(100_000_000), method: paymentMethodSchema, reason: z.string().trim().min(3).max(200) });
export const profileInput = z.object({
  legalName: z.string().trim().min(2).max(120),
  address: z.string().trim().max(300).optional().default(""),
  phone: z.string().trim().max(20).optional().default(""),
  gstin: gstinSchema.optional().or(z.literal("")).default(""),
  upiVpa: z.string().trim().regex(/^[\w.\-]{2,}@[A-Za-z]{2,}$/, "Enter a UPI id like name@bank").optional().or(z.literal("")).default(""),
  // Printed on pharmacy bills; a medical store must show it.
  drugLicence: z.string().trim().max(80).optional().default(""),
  // Everything below is left as it is when a form does not send it.
  /** REGISTERED needs the GSTIN. UNREGISTERED and COMPOSITION never charge tax. */
  gstStatus: z.enum(["REGISTERED", "COMPOSITION", "UNREGISTERED"]).optional(),
  stateCode: stateCode.optional(),
  /** Digits of HSN the hospital must print: 4 up to Rs 5 crore turnover, 6 above it. */
  hsnDigits: z.union([z.literal(4), z.literal(6)]).optional(),
  eInvoiceDeclaration: z.boolean().optional(),
  pharmacistName: z.string().trim().max(100).optional(),
  pharmacistRegNo: z.string().trim().max(40).optional(),
  /** Medicines sold to someone admitted that day: like any counter sale, or exempt as part of the treatment. */
  inpatientMedicines: z.enum(["TAXED", "EXEMPT"]).optional(),
  /** Tax on selling health cards and their plans. */
  cardTax: z.object({ taxCategory: taxCategorySchema, gstPercent: gstRate, hsnSac: hsnSchema.or(z.literal("")) }).optional(),
}).superRefine((v, ctx) => {
  if (v.gstStatus === "UNREGISTERED" && v.gstin) ctx.addIssue({ code: "custom", path: ["gstStatus"], message: "A hospital with a GSTIN is registered" });
  if ((v.gstStatus === "REGISTERED" || v.gstStatus === "COMPOSITION") && !v.gstin) ctx.addIssue({ code: "custom", path: ["gstin"], message: "Enter the GSTIN" });
  if (v.gstin && v.stateCode && v.gstin.slice(0, 2) !== v.stateCode) ctx.addIssue({ code: "custom", path: ["stateCode"], message: "The State does not match the GSTIN" });
});

// ── branches, doctors, access control ──
export const branchInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, "2 to 8 letters or digits"),
  name: z.string().trim().min(2).max(100),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(20).optional(),
  /** Only when the branch has its own registration, for example in another State. */
  gstin: clearable(gstinSchema),
  drugLicence: clearable(z.string().trim().max(80)),
  /** Starts the numbers of this branch's bills, e.g. SUN in SUN-T2627-00042. */
  invoiceSeries: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,3}$/, "1 to 3 letters or digits").optional(),
});
export const branchPatch = branchInput.partial().extend({ active: z.boolean().optional() });
export const staffBranchesInput = z.object({ branchIds: z.array(z.string().uuid()).max(100) });

export const doctorProfileInput = z.object({
  displayName: z.string().trim().min(2).max(100),
  specialty: z.string().trim().max(80).optional(),
  qualification: z.string().trim().max(120).optional(),
  registrationNo: z.string().trim().max(40).optional(),
  feeInPersonPaise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  feeTelePaise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  active: z.boolean().default(true),
});
export const doctorScheduleInput = z.object({
  branchId: z.string().uuid(),
  slots: z.array(z.object({ weekday: z.number().int().min(0).max(6), startMinute: z.number().int().min(0).max(1439), endMinute: z.number().int().min(1).max(1440) }).refine((s) => s.startMinute < s.endMinute, "Start must be before end")).max(60),
});
export const doctorLeaveInput = z.object({ fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().max(200).optional() });

export const roleInput = z.object({
  key: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "Letters, digits and underscores"),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string().min(1).max(60)).max(100),
});
export const rolePatch = z.object({ name: z.string().trim().min(2).max(60).optional(), description: z.string().trim().max(200).optional(), permissions: z.array(z.string().min(1).max(60)).max(100).optional() });
export const conditionSchema = z.object({
  attr: z.enum(["amountPaise", "discountPercent", "quantity", "hour", "weekday", "roles", "branchCode"]),
  op: z.enum(["eq", "ne", "gt", "gte", "lt", "lte", "in", "notIn", "containsAny", "notContainsAny"]),
  value: z.union([z.number(), z.string(), z.array(z.union([z.string(), z.number()]))]),
});
export const policyInput = z.object({
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().max(300).optional(),
  enabled: z.boolean().default(true),
  permission: z.string().trim().min(1).max(60),
  appliesToRoles: z.array(z.string().max(40)).max(20).default([]),
  exceptRoles: z.array(z.string().max(40)).max(20).default([]),
  match: z.enum(["ALL", "ANY"]).default("ALL"),
  conditions: z.array(conditionSchema).max(10),
  validFrom: z.coerce.date().nullable().optional(),
  validUntil: z.coerce.date().nullable().optional(),
  message: z.string().trim().min(3).max(200),
});
export const policySimulateInput = z.object({ permission: z.string().min(1).max(60), roles: z.array(z.string()).max(10), attrs: z.record(z.string(), z.union([z.number(), z.string(), z.array(z.string())])).default({}), at: z.coerce.date().optional() });
export const overrideInput = z.object({
  permission: z.string().trim().min(1).max(60),
  effect: z.enum(["GRANT", "REVOKE"]),
  reason: z.string().trim().min(3).max(200),
  expiresAt: z.coerce.date().nullable().optional(),
});
export const auditQuery = z.object({
  action: z.string().trim().max(60).optional(),
  actor: z.string().uuid().optional(),
  entity: z.string().trim().max(40).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(60),
  before: z.string().datetime().optional(),
});

// ── pharmacy POS, purchasing, returns, transfers ──
const money = z.number().int().min(0).max(100_000_000);
export const posSaleInput = z.object({
  patientId: z.string().uuid().optional(),
  customerName: z.string().trim().max(100).optional(),
  customerPhone: z.string().trim().max(15).optional(),
  ...prescribedBy,
  ...billedTo,
  consultationId: z.string().uuid().optional(),
  items: z.array(z.object({ medicineId: z.string().uuid(), qty: z.number().int().min(1).max(10_000) })).min(1).max(60),
  discountPercent: z.number().min(0).max(100).optional(),
  discountPaise: money.optional(),
  acknowledgements: safetyAcknowledgements,
  payments: z.array(z.object({ method: paymentMethodSchema, amountPaise: money.min(1), reference: z.string().trim().max(80).optional() })).max(4).default([]),
});
export const shiftOpenInput = z.object({ openingCashPaise: money });
export const shiftCloseInput = z.object({ countedCashPaise: money, notes: z.string().trim().max(300).optional() });
export const saleReturnInput = z.object({
  dispenseId: z.string().uuid(),
  items: z.array(z.object({ dispenseLineId: z.string().uuid(), qty: z.number().int().min(1).max(10_000) })).min(1).max(60),
  reason: z.string().trim().min(3).max(200),
  refundMethod: paymentMethodSchema,
});
export const supplierInput = z.object({ name: z.string().trim().min(2).max(100), phone: z.string().trim().max(20).optional(), gstin: gstinSchema.optional(), address: z.string().trim().max(300).optional() });
export const supplierPatch = supplierInput.partial().extend({ active: z.boolean().optional() });
export const purchaseOrderInput = z.object({
  supplierId: z.string().uuid(),
  notes: z.string().trim().max(300).optional(),
  lines: z.array(z.object({ medicineId: z.string().uuid(), qty: z.number().int().min(1).max(1_000_000), costPaise: money })).min(1).max(100),
  placeOrder: z.boolean().default(false),
});
export const goodsReceiptInput = z.object({
  supplierId: z.string().uuid(),
  poId: z.string().uuid().optional(),
  billNo: z.string().trim().max(40).optional(),
  billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lines: z.array(z.object({ medicineId: z.string().uuid(), batchNo: z.string().trim().min(1).max(40), expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), qty: z.number().int().min(1).max(1_000_000), costPaise: money,
    // As printed on the supplier's bill; the cost per unit includes the tax.
    gstPercent: gstRate.optional(), hsnCode: hsnSchema.optional() })).min(1).max(100),
  payment: z.object({ method: paymentMethodSchema, amountPaise: money.min(1), reference: z.string().trim().max(80).optional() }).optional(),
});
export const supplierPaymentInput = z.object({ amountPaise: money.min(1), method: paymentMethodSchema, reference: z.string().trim().max(80).optional(), grnId: z.string().uuid().optional() });
export const transferInput = z.object({ toBranchId: z.string().uuid(), items: z.array(z.object({ batchId: z.string().uuid(), qty: z.number().int().min(1).max(1_000_000) })).min(1).max(60), note: z.string().trim().max(200).optional() });

// ── GST rules and the operator's own details ──
export const gstRuleInput = z.object({
  kind: z.enum(["GOODS_RATE", "SERVICE_RATE", "ROOM_RENT", "NIL_MEDICINE"]),
  label: z.string().trim().min(2).max(200),
  ratePercent: z.number().int().min(1).max(100).optional(),
  thresholdPaise: paise.optional(),
  exemptWardKinds: z.array(z.string().trim().max(20)).max(10).default([]),
  effectiveFrom: ymd,
  effectiveTo: ymd.optional(),
  source: z.string().trim().min(10, "Name the notification, with its number and date").max(500),
  sourceUrl: z.string().trim().url().max(500).optional(),
}).superRefine((v, ctx) => {
  if ((v.kind === "NIL_MEDICINE") === (v.ratePercent !== undefined)) ctx.addIssue({ code: "custom", path: ["ratePercent"], message: v.kind === "NIL_MEDICINE" ? "An exempt medicine has no rate" : "Enter the rate" });
  if ((v.kind === "ROOM_RENT") !== (v.thresholdPaise !== undefined)) ctx.addIssue({ code: "custom", path: ["thresholdPaise"], message: v.kind === "ROOM_RENT" ? "Enter the limit per day" : "Only the room rule has a limit" });
  if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) ctx.addIssue({ code: "custom", path: ["effectiveTo"], message: "The last day is before the first" });
});
export const gstRuleEndInput = z.object({ effectiveTo: ymd });
export const operatorProfileInput = z.object({
  legalName: z.string().trim().min(3).max(150), address: z.string().trim().min(5).max(300), stateCode,
  gstin: clearable(gstinSchema), sacCode: clearable(hsnSchema), gstPercent: z.number().int().min(1).max(100).nullable().optional(),
  email: clearable(z.string().trim().email().max(120)), phone: clearable(z.string().trim().max(20)), invoiceSeries: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,3}$/, "1 to 3 letters or digits").default("SWA"),
}).superRefine((v, ctx) => {
  if (v.gstin && v.gstin.slice(0, 2) !== v.stateCode) ctx.addIssue({ code: "custom", path: ["stateCode"], message: "The State does not match the GSTIN" });
  if (!!v.gstin !== !!v.gstPercent) ctx.addIssue({ code: "custom", path: ["gstPercent"], message: v.gstin ? "Enter the GST rate" : "Without a GSTIN no GST can be charged" });
  if (v.gstin && !v.sacCode) ctx.addIssue({ code: "custom", path: ["sacCode"], message: "Enter the service code (SAC)" });
});
