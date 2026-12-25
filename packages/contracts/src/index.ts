import { z } from "zod";
export * from "./dosage";
export * from "./labFlag";
import { addDaysTo, istDate, ymdSchema } from "./dates";
import { GST_STATES, gstinProblem, isHsn } from "@hms/billing-core/gst";

export * from "./imaging";
export * from "./diagnosisCodes";
export * from "./records";

export const genderSchema = z.enum(["FEMALE", "MALE", "OTHER"]);

// ── dates ──
const DAY_MS = 86_400_000;
export * from "./dates";
/** Two dates a person typed, in order. */
export const datesInOrder = <T extends { fromDate: string; toDate: string }>(v: T) => v.toDate >= v.fromDate;

export const OLDEST_AGE = 130;
/** Why a date of birth cannot be right, or null. */
export function birthDateProblem(ymd: string, today = istDate()): string | null {
  if (ymd > today) return "The date of birth is in the future";
  if (Number(today.slice(0, 4)) - Number(ymd.slice(0, 4)) > OLDEST_AGE) return `The date of birth is more than ${OLDEST_AGE} years ago`;
  return null;
}
const birthDate = z.union([z.string(), z.date()]).transform((v) => (typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10))).pipe(ymdSchema)
  .superRefine((d, ctx) => { const problem = birthDateProblem(d); if (problem) ctx.addIssue({ code: "custom", message: problem }); })
  .transform((d) => new Date(`${d}T00:00:00Z`));
/** How old someone is, when they do not know their birthday: an age, or just the year they were born. */
const birthFields = {
  dateOfBirth: birthDate.optional(),
  ageYears: z.number().int().min(0).max(OLDEST_AGE, `An age can be at most ${OLDEST_AGE}`).optional(),
  ageMonths: z.number().int().min(0).max(11).optional(),
  birthYear: z.number().int().min(1850).max(2200).optional(),
};
const oneBirth = (v: { dateOfBirth?: Date; ageYears?: number; ageMonths?: number; birthYear?: number }) => [v.dateOfBirth, v.ageYears ?? v.ageMonths, v.birthYear].filter((x) => x !== undefined).length <= 1;
const ONE_BIRTH = { message: "Give the date of birth, the age or the year of birth, only one of them", path: ["dateOfBirth"] };
/**
 * Turns whichever of those was given into a date and says whether it is an estimate. An age gives the date that makes the person exactly that old
 * today; a year gives the middle of it. Nothing given: nothing to store.
 */
export function readBirth(v: { dateOfBirth?: Date; ageYears?: number; ageMonths?: number; birthYear?: number }, today = istDate()): { dateOfBirth: Date; dobEstimated: boolean } | Record<string, never> {
  if (v.dateOfBirth) return { dateOfBirth: v.dateOfBirth, dobEstimated: false };
  if (v.birthYear !== undefined) { const d = `${v.birthYear}-07-01`; return { dateOfBirth: new Date(`${d > today ? `${v.birthYear}-01-01` : d}T00:00:00Z`), dobEstimated: true }; }
  if (v.ageYears === undefined && v.ageMonths === undefined) return {};
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const month = m - 1 - (v.ageMonths ?? 0), last = new Date(Date.UTC(y - (v.ageYears ?? 0), month + 1, 0)).getUTCDate(); // 31 March less a month is the end of February
  return { dateOfBirth: new Date(Date.UTC(y - (v.ageYears ?? 0), month, Math.min(d, last))), dobEstimated: true };
}
const yearIsPossible = (v: { birthYear?: number }) => v.birthYear === undefined || (v.birthYear <= Number(istDate().slice(0, 4)) && Number(istDate().slice(0, 4)) - v.birthYear <= OLDEST_AGE);
const BIRTH_YEAR = { message: `The year of birth must be within the last ${OLDEST_AGE} years`, path: ["birthYear"] };
const mobile = z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number");

export const createPatientInput = z.object({
  fullName: z.string().trim().min(2).max(120),
  gender: genderSchema.optional(),
  ...birthFields,
  /** Not everyone has a phone. */
  phone: mobile.optional(),
  /** The person at the desk has looked at the similar records and this is someone else. */
  notDuplicate: z.boolean().default(false),
  /** Registering someone who arrived unidentified in the emergency department: links the new record to that visit. */
  erVisitId: z.string().uuid().optional(),
}).refine(oneBirth, ONE_BIRTH).refine(yearIsPossible, BIRTH_YEAR);
export type CreatePatientInput = z.infer<typeof createPatientInput>;

export const patientDto = z.object({
  id: z.string().uuid(),
  patientNo: z.string(),
  fullName: z.string(),
  gender: genderSchema.nullable(),
  dateOfBirth: z.coerce.date().nullable(),
  dobEstimated: z.boolean().default(false),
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

export const appointmentStatusSchema = z.enum(["PENDING_PAYMENT", "SCHEDULED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"]);
export type AppointmentStatus = z.infer<typeof appointmentStatusSchema>;

/** Late by a few minutes is a patient being entered as they stand at the desk, not a visit in the past. */
export const BOOKING_LATE_MINUTES = 15;
export const BOOKING_MAX_DAYS = 365;
/** What is wrong with the time of a new appointment, or null. PAST can be allowed for a visit that has already happened; nothing else can. */
export function bookingTimeProblem(at: Date, now = new Date()): { code: "PAST" | "TOO_FAR"; message: string } | null {
  if (at.getTime() < now.getTime() - BOOKING_LATE_MINUTES * 60_000) return { code: "PAST", message: "That time has already passed. Choose a time from now on." };
  if (at.getTime() > now.getTime() + BOOKING_MAX_DAYS * DAY_MS) return { code: "TOO_FAR", message: "Appointments can be booked up to a year ahead." };
  return null;
}
export const createAppointmentInput = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid().optional(),
  scheduledAt: z.coerce.date(),
  channel: z.enum(["IN_PERSON", "TELE"]).default("IN_PERSON"),
  reason: z.string().trim().max(300).optional(),
  /** Entering a visit that has already happened: why. Needs its own permission. */
  backdateReason: z.string().trim().min(3, "Say why the visit is entered late").max(200).optional(),
});
export type CreateAppointmentInput = z.infer<typeof createAppointmentInput>;

export const updateAppointmentStatusInput = z.object({ status: appointmentStatusSchema.exclude(["PENDING_PAYMENT"]), /** When it was done, if a phone without a connection sends it later. */ recordedAt: z.coerce.date().optional() });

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
export const cardPlanInput = z.object({
  name: z.string().trim().min(3).max(80),
  type: z.enum(["INDIVIDUAL", "FAMILY"]),
  issueFeePaise: z.number().int().min(0).max(10_000_000),
  planPricePaise: z.number().int().min(100).max(100_000_000),
  durationMonths: z.number().int().min(1).max(36),
  maxMembers: z.number().int().min(1).max(5),
  inPersonVisits: z.number().int().min(0).max(200),
  teleVisits: z.number().int().min(0).max(200),
  active: z.boolean().default(true),
});
export const renewCardInput = z.object({ paymentMethod: paymentMethodSchema });
export const addMemberInput = z.object({ patientId: z.string().uuid() });

export const joinHospitalInput = z.object({
  /** When several people are registered under this phone number: which one is signing in. */
  patientId: z.string().uuid().optional(),
  confirmYear: z.number().int().min(1850).max(2200).optional(),
  /** None of the people already registered under this number: make a new record. */
  notListed: z.boolean().optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  gender: genderSchema.optional(),
  ...birthFields,
}).refine(oneBirth, ONE_BIRTH).refine(yearIsPossible, BIRTH_YEAR);
export const patientBookingInput = z.object({
  tenantId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  doctorId: z.string().uuid().optional(),
  scheduledAt: z.coerce.date(),
  channel: z.enum(["IN_PERSON", "TELE"]).default("IN_PERSON"),
  reason: z.string().trim().max(300).optional(),
  /** Who the visit is for: the person signed in, or someone in their family they may act for. */
  patientId: z.string().uuid().optional(),
});
export const patientRescheduleInput = z.object({ scheduledAt: z.coerce.date(), doctorId: z.string().uuid().optional() });

// ── families and requests, from the patient app ──
export const relationSchema = z.enum(["SPOUSE", "CHILD", "PARENT", "SIBLING", "OTHER"]);
export type Relation = z.infer<typeof relationSchema>;
export const familyAddInput = z.object({
  relation: relationSchema,
  /** Someone the hospital already has under this phone number. */
  patientId: z.string().uuid().optional(),
  /** What shows that the person adding them knows them: the year of birth on the hospital's record. */
  confirmYear: z.number().int().min(1850).max(2200).optional(),
  /** Or someone the hospital has never seen: a new record. */
  fullName: z.string().trim().min(2).max(120).optional(),
  gender: genderSchema.optional(),
  ...birthFields,
}).refine((v) => !!v.patientId !== !!v.fullName, { message: "Choose someone from the list, or give the name of a new person" }).refine(oneBirth, ONE_BIRTH).refine(yearIsPossible, BIRTH_YEAR);
export const familyRequestInput = z.object({ relation: relationSchema, fullName: z.string().trim().min(2, "Write their name").max(120), patientNo: z.string().trim().max(30).optional(), note: z.string().trim().max(300).optional() });
export const patientRequestInput = z.object({ kind: z.enum(["DATA_COPY", "CORRECTION", "CLOSE_ACCOUNT"]), note: z.string().trim().max(1000).optional() })
  .refine((v) => v.kind !== "CORRECTION" || (v.note?.length ?? 0) >= 5, { message: "Say what is wrong and what it should be", path: ["note"] });
export const patientRequestDecision = z.object({
  approve: z.boolean(),
  answer: z.string().trim().max(500).optional(),
  /** For a family member: which record it is. */
  patientId: z.string().uuid().optional(),
}).refine((v) => v.approve || (v.answer?.length ?? 0) >= 5, { message: "Say why, so the patient knows what to do", path: ["answer"] });

// ── GST ──
export const taxCategorySchema = z.enum(["TAXABLE", "NIL", "EXEMPT", "UNSPECIFIED"]);
/** Whether the rate is one in force is checked against the dated rules in the database; this is only the shape. */
const gstRate = z.number().int().min(0).max(100);
export const hsnSchema = z.string().trim().refine(isHsn, "An HSN or SAC code has 4, 6 or 8 digits");
export const gstinSchema = z.string().trim().toUpperCase().superRefine((v, ctx) => { const problem = gstinProblem(v); if (problem) ctx.addIssue({ code: "custom", message: problem }); });
const stateCode = z.string().refine((v) => v in GST_STATES, "Choose a State");
/** An empty box clears the field. */
const clearable = <T extends z.ZodType>(t: T) => z.string().trim().length(0).transform(() => null).or(t).nullable().optional();
const taxChoice = { taxCategory: taxCategorySchema.optional(), gstPercent: gstRate.optional() };
/** Who the bill is made out to, when it is a business, a large bill, or someone who asks for the details to be printed. */
const billedTo = { customerGstin: gstinSchema.optional(), customerAddress: z.string().trim().max(300).optional(), customerState: stateCode.optional() };

const paise = z.number().int().min(0).max(100_000_000);
export const lineKindSchema = z.enum(["CONSULTATION", "CARD_ISSUE", "CARD_PLAN", "SERVICE", "MEDICINE", "LAB", "OTHER"]);

/** Goes with any discount: why it is given and, above the giver's ceiling, the approval a second person gave for it. */
export const discountFields = { discountReason: z.string().trim().max(200).optional(), discountApprovalId: z.string().uuid().optional() };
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
  ...discountFields,
  note: z.string().trim().max(300).optional(),
  // Optional immediate payment: omit amountPaise to pay the full total.
  payment: z.object({ method: paymentMethodSchema, amountPaise: paise.min(1).optional(), reference: z.string().trim().max(80).optional() }).optional(),
});
export const paymentInput = z.object({ amountPaise: paise.min(1), method: paymentMethodSchema, reference: z.string().trim().max(80).optional() });
const dayTotal = z.number().int().min(0).max(2_000_000_000);
export const closingInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), countedCashPaise: dayTotal,
  /** What the UPI app, the card machine, the cheques in hand and the bank show. Leave one out when it was not checked. */
  counted: z.object({ UPI: dayTotal, CARD: dayTotal, CHEQUE: dayTotal, BANK_TRANSFER: dayTotal }).partial().optional(),
  /** Counters are still open: their cash so far is included, and the person closing knows it. */
  openShiftsOk: z.boolean().default(false),
  notes: z.string().trim().max(300).optional(),
});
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
/** Vitals as a phone sends them: with the time they were taken when that was earlier, and the nurse's yes to replacing newer ones. */
export const vitalsEntryInput = vitalsSchema.extend({ recordedAt: z.coerce.date().optional(), replaceNewer: z.boolean().optional() })
  .refine((v) => Object.keys(vitalsSchema.shape).some((k) => v[k as keyof Vitals] !== undefined), "Enter at least one reading")
  .refine((v) => v.bpSystolic === undefined || v.bpDiastolic === undefined || v.bpSystolic > v.bpDiastolic, { message: "The upper blood pressure must be higher than the lower one", path: ["bpSystolic"] });

export const prescriptionItemInput = z.object({
  medicineId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  dose: z.string().trim().max(60).optional(),
  frequency: z.string().trim().max(60).optional(),
  durationDays: z.number().int().min(1).max(365).optional(),
  instructions: z.string().trim().max(160).optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
});
/** In a note, an emptied box takes the reading out again: null is "remove", not sent is "leave". */
const vitalsEdit = z.object(Object.fromEntries(Object.entries(vitalsSchema.shape).map(([k, v]) => [k, v.nullable()])) as { [K in keyof typeof vitalsSchema.shape]: z.ZodNullable<(typeof vitalsSchema.shape)[K]> });
const noteFields = {
  complaints: z.string().trim().max(2000).optional(),
  findings: z.string().trim().max(4000).optional(),
  vitals: vitalsEdit.optional(),
  diagnosis: z.string().trim().max(1000).optional(),
  advice: z.string().trim().max(2000).optional(),
  /** Fields the hospital added, by id. Null takes one out again; what is not sent stays. */
  extra: z.record(z.string().uuid(), z.union([z.string().trim().min(1).max(500), z.number(), z.null()])).refine((x) => Object.keys(x).length <= 60, "Too many fields").optional(),
  items: z.array(prescriptionItemInput).max(30).optional(),
};
const followUpSoon = (d: string) => d <= addDaysTo(istDate(), 730);
export const consultationInput = z.object({
  ...noteFields,
  followUpOn: ymdSchema.refine((d) => d >= istDate(), "The follow-up date has already passed").refine(followUpSoon, "The follow-up date is more than two years away").optional().nullable(),
  /** The draft this save started from. With it, a save never writes over what someone else saved in between. */
  expectedRev: z.number().int().min(0).optional(),
});
/** Changes to a signed note. A date that has passed since is still what was advised, so it may stay. */
export const consultationAmendInput = z.object({
  ...noteFields,
  followUpOn: ymdSchema.refine(followUpSoon, "The follow-up date is more than two years away").optional().nullable(),
  reason: z.string().trim().min(5, "Say why the note is corrected").max(300),
  expectedVersion: z.number().int().min(1),
  overrides: z.lazy(() => safetyAcknowledgements),
});

// ── a doctor's own shortcuts ──
const shortcutName = z.string().trim().min(1, "Give it a name").max(60);
export const noteTemplateBody = z.object({ complaints: noteFields.complaints, findings: noteFields.findings, diagnosis: noteFields.diagnosis, advice: noteFields.advice, followUpDays: z.number().int().min(1).max(365).optional() })
  .refine((b) => Object.values(b).some((v) => (typeof v === "string" ? v.length > 0 : v !== undefined)), "The template is empty");
export const medicineSetBody = z.object({ items: z.array(prescriptionItemInput).min(1, "Add at least one medicine").max(30) });
export const shortcutInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("MEDICINE"), name: shortcutName, body: prescriptionItemInput }),
  z.object({ kind: z.literal("SET"), name: shortcutName, body: medicineSetBody }),
  z.object({ kind: z.literal("NOTE"), name: shortcutName, body: noteTemplateBody }),
]);
export type ShortcutKind = z.infer<typeof shortcutInput>["kind"];

// ── prescription safety ──
/** Why someone goes ahead despite an alert. Chosen from this list, with their own words where the reason alone does not say enough. */
export const OVERRIDE_REASONS = {
  TOLERATED: "The patient has taken it before without a reaction",
  NOT_ALLERGY: "The recorded reaction was a side effect, not an allergy",
  BENEFIT: "The benefit outweighs the risk, and the patient will be watched",
  NO_ALTERNATIVE: "No suitable alternative",
  INTENDED: "The combination is intended",
  OTHER: "Another reason",
} as const;
export type OverrideReason = keyof typeof OVERRIDE_REASONS;
export const overrideReasonSchema = z.enum(Object.keys(OVERRIDE_REASONS) as [OverrideReason, ...OverrideReason[]]);
/** The alerts someone has read and is going ahead with. A STOP needs its reason; whether that is good enough is decided with the alert. */
export const safetyAcknowledgements = z.array(z.object({ key: z.string().min(1).max(400), code: overrideReasonSchema.optional(), reason: z.string().trim().max(500).optional() })).max(200).default([]);
export const consultationCompleteInput = z.object({
  overrides: safetyAcknowledgements,
  /** The draft that was on screen, so that nobody signs words they have not seen. */
  expectedRev: z.number().int().min(0).optional(),
});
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
/** A batch in hand has a date in the future, and no medicine is made to last twenty years: a longer date is a typing mistake. */
const expiryDate = ymdSchema.refine((d) => d > istDate(), "This batch is already expired").refine((d) => d <= addDaysTo(istDate(), 20 * 366), "Check the expiry date: it is more than 20 years away");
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
  expiryDate: expiryDate.optional(),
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
  expiryDate,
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
  /** A change from the last result by more than this many per cent is pointed out while results are entered. */
  deltaPercent: z.number().int().min(1).max(1000).optional().nullable(),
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
  /** The value of an analyser that this row was filled in with, as the person saw it. */
  machineResultId: z.string().uuid().optional(),
});
export type LabResultRow = z.infer<typeof labResultRow>;
export const labResultsInput = z.object({
  results: z.array(labResultRow).min(1).max(30),
  /** One reason for every correction in this save; a row's own reason wins. */
  reason: z.string().trim().max(300).optional(),
});
/** A test that another laboratory does for this one. */
export const labOutsideInput = z.object({ itemIds: z.array(z.string().uuid()).min(1).max(60), lab: z.string().trim().min(2, "Write the name of the laboratory").max(100), sentAt: z.coerce.date().optional() });
export const labOutsideBackInput = z.object({ itemIds: z.array(z.string().uuid()).min(1).max(60), documentId: z.string().uuid().optional(), receivedAt: z.coerce.date().optional() });
export const labAmendInput = z.object({ results: z.array(labResultRow.omit({ reason: true, machineResultId: true })).min(1).max(30), reason: z.string().trim().min(3, "Say why the report is amended").max(300) });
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
export const labSettingsPatch = z.object({ allowSameVerifier: z.boolean().optional(), criticalEscalateMinutes: z.number().int().min(5).max(1440).optional(), qcBlocksRelease: z.boolean().optional(), qcValidHours: z.number().int().min(1).max(168).optional(), qcRunMinutes: z.number().int().min(1).max(720).optional() });

// ── messaging ──
export const messagingSettingsInput = z.object({
  appointmentConfirmed: z.boolean(),
  appointmentReminder: z.boolean(),
  followUpReminder: z.boolean(),
  cardExpiry: z.boolean(),
  reportReady: z.boolean(),
  receiptAfterPayment: z.boolean().optional(),
  /** What goes by WhatsApp to patients who agreed to it; the rest goes by SMS. */
  whatsapp: z.array(z.enum(["APPOINTMENT_CONFIRMED", "APPOINTMENT_REMINDER", "FOLLOWUP_REMINDER", "CARD_EXPIRY", "REPORT_READY", "TELE_READY", "PAYMENT_LINK", "FEEDBACK", "BILL_COPY", "PAYMENT_RECEIVED", "RX_COPY", "REPORT_COPY"])).max(12).transform((v) => [...new Set(v)]).optional(),
  /** Reminders due between these times wait for the morning. The same time twice means at any hour. */
  quietFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 21:00").optional(),
  quietTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00").optional(),
});
export const manualMessageInput = z.object({ patientId: z.string().uuid(), text: z.string().trim().min(2).max(500) });
export const languageSchema = z.enum(["en", "hi", "te"]);
export const patientPatchInput = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  gender: genderSchema.nullable().optional(),
  ...birthFields,
  phone: mobile.nullable().optional(),
  language: languageSchema.optional(),
  reminderOptOut: z.boolean().optional(),
}).refine(oneBirth, ONE_BIRTH).refine(yearIsPossible, BIRTH_YEAR);
export const mergeInput = z.object({ retiredId: z.string().uuid(), reason: z.string().trim().min(5, "Say how you know this is the same person").max(300) });

// ── accounts, team, subscription ──
export const roleSchema = z.enum(["OWNER", "ADMIN", "DOCTOR", "NURSE", "RECEPTIONIST", "PHARMACIST", "LAB_TECH"]);
export const planCodeSchema = z.enum(["PAY_PER_PATIENT", "STARTER", "UNLIMITED"]);
// Length only; the server also refuses common and personal passwords (passwordProblem in @hms/auth).
export const passwordRule = z.string().min(8, "Use at least 8 characters").max(128);

export const signupInput = z.object({
  hospitalName: z.string().trim().min(3).max(100),
  kind: z.enum(["HOSPITAL", "CLINIC", "PHARMACY"]),
  ownerName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().toLowerCase().optional(),
  phone: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number"),
  code: z.string().regex(/^\d{6}$/),
  // Sent to the email address. Without it the account is opened on the mobile number alone, and the email can be added later.
  emailCode: z.string().regex(/^\d{6}$/).optional(),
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
  // Only where messages do not work: also make a one-time password for someone who has never used Swasthya.
  oneTimePassword: z.boolean().default(false),
}).refine((d) => !!d.email || !!d.phone, { message: "Enter their mobile number or email" });
/** A hospital changes what it calls a person. How they sign in belongs to them; the email and phone are accepted only when unchanged. */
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
  /** Kept in both audit trails. Suspending and closing cannot be done without one. */
  suspendedReason: z.string().trim().max(200).optional(),
  reason: z.string().trim().max(200).optional(),
  extendTrialDays: z.number().int().min(1).max(365).optional(),
  // More time for an overdue invoice: required when a hospital that still owes is switched back on. The day is included.
  graceUntil: ymd.optional(),
  graceReason: z.string().trim().min(3).max(200).optional(),
  // Closing: how long the organization admin can still download the records, and a deliberate yes when patients are still in the hospital's care.
  handoverUntil: ymd.optional(),
  closeWithPatients: z.boolean().optional(),
});
export const generateInvoicesInput = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), tenantIds: z.array(z.string().uuid()).max(500).optional() });
// ── offers on our own plans ──
const offerBilling = z.enum(["MONTHLY", "UPFRONT"]);
const whyInput = z.string().trim().min(3, "Say why").max(200);
const openDates = { openFrom: ymdSchema, openUntil: ymdSchema.nullable() };
const offerDates = (v: { openFrom: string; openUntil: string | null }, ctx: z.RefinementCtx) => { if (v.openUntil && v.openUntil < v.openFrom) ctx.addIssue({ code: "custom", path: ["openUntil"], message: "The last day is before the first" }); };
/** The price is either an amount for the whole period or a percentage off, never both. */
export const planOfferInput = z.object({
  name: z.string().trim().min(3, "Give the offer a name").max(60), planCode: z.enum(["STARTER", "UNLIMITED"]), months: z.number().int().min(1).max(36), billing: offerBilling,
  pricePaise: z.number().int().min(100).max(1_000_000_000).nullable(), percentOff: z.number().int().min(1).max(99).nullable(), ...openDates, reason: whyInput,
}).superRefine((v, ctx) => {
  if ((v.pricePaise === null) === (v.percentOff === null)) ctx.addIssue({ code: "custom", path: ["pricePaise"], message: "Enter a price or a percentage off" });
  offerDates(v, ctx);
});
/** Switching on is where the way of billing and the last day are decided. */
export const planOfferOnInput = z.object({ billing: offerBilling, ...openDates, reason: whyInput }).superRefine(offerDates);
export const planOfferOffInput = z.object({ reason: whyInput });
export const givePlanPriceInput = z.object({ offerId: z.string().uuid(), billing: offerBilling, reason: whyInput });
export const planPriceReasonInput = z.object({ reason: whyInput });
export const settlePlanPriceInput = z.object({ note: z.string().trim().min(3, "Say what was decided").max(300) });
export const enforceInput = z.object({ tenantIds: z.array(z.string().uuid()).max(500).optional() });
export const payPlatformInvoiceInput = z.object({ paymentRef: z.string().trim().min(2).max(80) });

// ── refunds, profile, payment links ──
/** Paying money back. Which way it goes is always said, never guessed. */
export const refundFields = {
  amountPaise: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(3).max(200),
  /** Why it is not returned the way it was paid (paid by card, returned in cash). */
  otherMethodReason: z.string().trim().max(200).optional(),
  /** The cheque it was paid with has not cleared, and the person refunding knows it. */
  unclearedOk: z.boolean().optional(),
  reference: z.string().trim().max(80).optional(),
};
/** `to` is needed only on a bill paid from a deposit: back onto the deposit, or out as money. */
export const refundInput = z.object({ ...refundFields, method: paymentMethodSchema.optional(), to: z.enum(["MONEY", "ADVANCE"]).optional() })
  .refine((r) => r.to === "ADVANCE" || r.method, { message: "Choose how the money is returned", path: ["method"] });
export const advanceRefundInput = z.object({ ...refundFields, method: paymentMethodSchema });
export const voidInput = z.object({ reason: z.string().trim().max(200).optional(), medicinesReturned: z.boolean().optional() });
export const discountApprovalInput = z.object({
  context: z.enum(["BILL", "POS", "IPD"]), patientId: z.string().uuid().optional(), customerName: z.string().trim().max(100).optional(),
  subtotalPaise: z.number().int().min(0).max(2_000_000_000), discountPaise: z.number().int().min(0).max(2_000_000_000), reason: z.string().trim().min(3).max(200),
}).refine((d) => d.discountPaise <= d.subtotalPaise, { message: "The discount is more than the bill", path: ["discountPaise"] });
export const unmatchedInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("APPLY"), invoiceId: z.string().uuid(), note: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal("DEPOSIT"), patientId: z.string().uuid().optional(), note: z.string().trim().min(3).max(200) }),
  /** The money was sent back from the payment company's own screen; the reference is theirs. */
  z.object({ action: z.literal("REFUNDED"), reference: z.string().trim().min(3).max(80), note: z.string().trim().min(3).max(200) }),
]);
export const chequeInput = z.object({ outcome: z.enum(["CLEARED", "BOUNCED"]), note: z.string().trim().max(200).optional() });
/** Two lakh rupees, in paise. A hospital may set a lower limit; it cannot set a higher one, only switch the block off with a reason. */
export const CASH_LIMIT_PAISE = 20_000_000;
export const moneySettingsInput = z.object({
  cashLimitOn: z.boolean(), cashLimitPaise: z.number().int().min(100_000).max(CASH_LIMIT_PAISE),
  discountCeilings: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/), z.number().min(0).max(100)),
  /** Left as it is when a form does not send it. */
  collectionTargetPercent: z.number().int().min(1).max(100).nullable().optional(),
  reason: z.string().trim().max(300).optional(),
});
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

/** A picture small enough to travel with every bill. Its first bytes must be those of the format it says it is. */
export const logoInput = z.object({ image: z.string().max(280_000, "This picture is too large. Choose one under 200 KB.").regex(/^data:image\/(png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]+={0,2}$/, "Choose a PNG or JPEG picture").nullable() });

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
  /** A picture of the building, shown to patients in the app. */
  photoUrl: clearable(z.string().trim().max(500).regex(/^https:\/\/\S+$/, "A web address that starts with https://")),
});
export const branchPatch = branchInput.partial().extend({ active: z.boolean().optional() });
export const staffBranchesInput = z.object({ branchIds: z.array(z.string().uuid()).max(100) });

export const doctorProfileInput = z.object({
  displayName: z.string().trim().min(2).max(100),
  /** The doctor's picture, shown to patients in the app. */
  photoUrl: clearable(z.string().trim().max(500).regex(/^https:\/\/\S+$/, "A web address that starts with https://")),
  specialty: clearable(z.string().trim().max(80)),
  qualification: clearable(z.string().trim().max(120)),
  registrationNo: clearable(z.string().trim().max(40)),
  /** The doctor's number in the Healthcare Professionals Registry, as typed: 14 digits. ABDM names the doctor by it. */
  hprId: z.string().trim().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^(\d{14})?$/, "An HPR ID has 14 digits")).transform((v) => v || null).nullable().optional(),
  feeInPersonPaise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  feeTelePaise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  active: z.boolean().default(true),
});
export const doctorScheduleInput = z.object({
  branchId: z.string().uuid(),
  slots: z.array(z.object({ weekday: z.number().int().min(0).max(6), startMinute: z.number().int().min(0).max(1439), endMinute: z.number().int().min(1).max(1440) }).refine((s) => s.startMinute < s.endMinute, "Start must be before end")).max(60),
});
const LEAVE_ORDER = { message: "The last day cannot be before the first", path: ["toDate"] };
const leaveIsBounded = (v: { fromDate: string; toDate: string }) => v.toDate <= addDaysTo(v.fromDate, 366) && v.fromDate <= addDaysTo(istDate(), 366);
const LEAVE_BOUNDS = { message: "Leave can start within the next year and last up to a year", path: ["toDate"] };
export const doctorLeaveInput = z.object({ fromDate: ymdSchema, toDate: ymdSchema, reason: z.string().trim().max(200).optional() })
  .refine(datesInOrder, LEAVE_ORDER).refine(leaveIsBounded, LEAVE_BOUNDS).refine((v) => v.toDate >= istDate(), { message: "Those days have already passed", path: ["toDate"] });
/** Sick leave is often entered after the fact, so a month back is accepted. */
export const leaveInput = z.object({ fromDate: ymdSchema, toDate: ymdSchema, kind: z.enum(["CASUAL", "SICK", "EARNED", "OTHER"]), reason: z.string().trim().max(300).optional() })
  .refine(datesInOrder, LEAVE_ORDER).refine(leaveIsBounded, LEAVE_BOUNDS).refine((v) => v.fromDate >= addDaysTo(istDate(), -31), { message: "Leave can be entered up to a month late", path: ["fromDate"] });

export const roleInput = z.object({
  key: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,30}$/, "Letters, digits and underscores"),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string().min(1).max(60)).max(100),
});
export const rolePatch = z.object({ name: z.string().trim().min(2).max(60).optional(), description: z.string().trim().max(200).optional(), permissions: z.array(z.string().min(1).max(60)).max(100).optional() });
export const conditionSchema = z.object({
  attr: z.enum(["amountPaise", "discountPercent", "quantity", "hour", "weekday", "roles", "branchCode", "userId", "date"]),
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
  /** The start of an action, like "access.". Several can be given with commas. */
  action: z.string().trim().max(200).optional(),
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
  ...discountFields,
  acknowledgements: safetyAcknowledgements,
  /** A package this patient bought that pays for medicines up to a limit. */
  packageSaleId: z.string().uuid().optional(),
  payments: z.array(z.object({ method: paymentMethodSchema, amountPaise: money.min(1), reference: z.string().trim().max(80).optional() })).max(4).default([]),
});
export const shiftOpenInput = z.object({ openingCashPaise: money });
export const shiftCloseInput = z.object({ countedCashPaise: money, notes: z.string().trim().max(300).optional() });
export const saleReturnInput = z.object({
  dispenseId: z.string().uuid(),
  items: z.array(z.object({ dispenseLineId: z.string().uuid(), qty: z.number().int().min(1).max(10_000) })).min(1).max(60),
  reason: z.string().trim().min(3).max(200),
  /** ADVANCE puts it back onto the deposit the bill was paid from. */
  refundMethod: z.union([paymentMethodSchema, z.literal("ADVANCE")]),
  otherMethodReason: z.string().trim().max(200).optional(),
  unclearedOk: z.boolean().optional(),
});
export const supplierInput = z.object({ name: z.string().trim().min(2).max(100), phone: z.string().trim().max(20).optional(), gstin: gstinSchema.optional(), address: z.string().trim().max(300).optional() });
// Null takes a detail off again.
export const supplierPatch = supplierInput.partial().extend({ phone: supplierInput.shape.phone.nullable(), gstin: supplierInput.shape.gstin.nullable(), address: supplierInput.shape.address.nullable(), active: z.boolean().optional() });
export const purchaseOrderInput = z.object({
  supplierId: z.string().uuid(),
  notes: z.string().trim().max(300).optional(),
  lines: z.array(z.object({ medicineId: z.string().uuid(), qty: z.number().int().min(1).max(1_000_000), costPaise: money })).min(1).max(100),
  placeOrder: z.boolean().default(false),
}).refine((o) => new Set(o.lines.map((l) => l.medicineId)).size === o.lines.length, { message: "The same medicine is on the order twice. Put the whole quantity on one line.", path: ["lines"] });
export const purchaseCloseInput = z.object({ reason: z.string().trim().min(3, "Say why the rest is not coming").max(200) });
export const goodsReceiptInput = z.object({
  supplierId: z.string().uuid(),
  poId: z.string().uuid().optional(),
  billNo: z.string().trim().max(40).optional(),
  billDate: ymdSchema.refine((d) => d <= istDate(), "The supplier's bill cannot be dated in the future").refine((d) => d >= addDaysTo(istDate(), -366), "The supplier's bill is more than a year old. Check the date.").optional(),
  /** More than was ordered has arrived, within the allowed margin, and the person receiving it has seen that. */
  acceptExtra: z.boolean().default(false),
  /** This supplier's bill number is already in the books, and the person receiving the goods has seen that. */
  acceptSameBill: z.boolean().default(false),
  lines: z.array(z.object({ medicineId: z.string().uuid(), batchNo: z.string().trim().min(1).max(40), expiryDate, qty: z.number().int().min(1).max(1_000_000), costPaise: money,
    /** Given on top of what is billed, such as the 1 of "10 + 1". */
    freeQty: z.number().int().min(0).max(1_000_000).default(0),
    /** Printed on the batch, for one unit. `setPrice` makes it the price the medicine is sold at from now on. */
    mrpPaise: money.min(1).optional(), setPrice: z.boolean().default(false),
    // As printed on the supplier's bill; the cost per unit includes the tax.
    gstPercent: gstRate.optional(), hsnCode: hsnSchema.optional() })).min(1).max(100),
  payment: z.object({ method: paymentMethodSchema, amountPaise: money.min(1), reference: z.string().trim().max(80).optional() }).optional(),
});
/** A bill put aside at the counter. Medicines are named by id only: price and stock are looked up again when it is opened. */
export const heldBillInput = z.object({
  patientId: z.string().uuid().nullable().optional(), consultationId: z.string().uuid().nullable().optional(),
  lines: z.array(z.object({ medicineId: z.string().uuid(), qty: z.number().int().min(1).max(100_000), pack: z.boolean().optional() })).min(1).max(100),
  name: z.string().trim().max(120).default(""), phone: z.string().trim().max(20).default(""), prescriber: z.string().trim().max(120).default(""),
  script: z.object({ address: z.string().trim().max(300), regNo: z.string().trim().max(60) }).optional(),
  buyer: z.object({ open: z.boolean(), gstin: z.string().trim().max(15), address: z.string().trim().max(300), state: z.string().max(2) }).optional(),
  discount: z.string().max(12).default(""), discountMode: z.enum(["PERCENT", "RUPEES"]).default("PERCENT"),
});
export const supplierPaymentInput = z.object({ amountPaise: money.min(1), method: paymentMethodSchema, reference: z.string().trim().max(80).optional(), grnId: z.string().uuid().optional() });
export const transferInput = z.object({ toBranchId: z.string().uuid(), items: z.array(z.object({ batchId: z.string().uuid(), qty: z.number().int().min(1).max(1_000_000) })).min(1).max(60), note: z.string().trim().max(200).optional() });

// ── price list and charges for care ──
export const FEE_CATEGORIES = { CONSULTATION: "Consultation", EMERGENCY: "Emergency", THEATRE: "Operation theatre", WARD: "Ward and nursing", PROCEDURE: "Procedure", CONSUMABLE: "Consumable", OTHER: "Other" } as const;
export type FeeCategory = keyof typeof FEE_CATEGORIES;
const feeCategory = z.enum(Object.keys(FEE_CATEGORIES) as [FeeCategory, ...FeeCategory[]]);
export const feeItemInput = z.object({ name: z.string().trim().min(2).max(120), category: feeCategory.default("OTHER"), pricePaise: paise, ...taxChoice, sacCode: hsnSchema.optional() });
export const feeItemPatch = z.object({ name: z.string().trim().min(2).max(120).optional(), category: feeCategory.optional(), pricePaise: paise.optional(), active: z.boolean().optional(), ...taxChoice, sacCode: clearable(hsnSchema) });
/** One thing done: from the price list, or in words with its own price (which needs the billing permission). */
const chargeLine = z.object({
  feeItemId: z.string().uuid().optional(),
  description: z.string().trim().min(2).max(160).optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
  unitPaise: paise.optional(),
}).refine((l) => !!l.feeItemId || (!!l.description && l.unitPaise !== undefined), "Choose something from the price list, or give a description and a price");
export type ChargeLine = z.infer<typeof chargeLine>;
export const chargesInput = z.object({
  items: z.array(chargeLine).min(1).max(30),
  /** Made up by the screen for each press of Save, so that a retry on a bad connection is not a second charge. */
  requestId: z.string().uuid().optional(),
  ...discountFields,
});
/** For a stay: also the operation they belong to, when it is one. */
export const stayChargesInput = chargesInput.extend({ surgeryId: z.string().uuid().optional() });
export const optionalCharges = z.array(chargeLine).max(30).default([]);
const noChargeReason = z.string().trim().min(3, "Say why there is no charge").max(200);
export const noChargeInput = z.object({ reason: noChargeReason });
export const noChargeField = noChargeReason.optional();
export const chargeQuantityInput = z.object({ quantity: z.number().int().min(1).max(1000) });
export const billCareInput = z.object({ items: optionalCharges, ...discountFields, payment: z.object({ method: paymentMethodSchema, amountPaise: paise.min(1).optional(), reference: z.string().trim().max(80).optional() }).optional() });
export const chargeSettingsInput = z.object({ teleBillAt: z.enum(["BOOKING", "START"]) });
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
export * from "./plant";
export * from "./quality";
