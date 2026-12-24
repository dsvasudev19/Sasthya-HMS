import { z } from "zod";
import { CODE_SYSTEMS, type CodeSystem } from "./diagnosisCodes";

const system = z.enum(Object.keys(CODE_SYSTEMS) as [CodeSystem, ...CodeSystem[]]);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-04-30").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, "That date does not exist");
const text = (min: number, max: number, message?: string) => z.string().trim().min(min, message).max(max);
/** A code goes with its system and version, or there is none of the three. */
const coded = { system: system.optional(), version: z.string().trim().max(60).optional(), code: z.string().trim().toUpperCase().max(20).optional() };
const whole = [(v: { system?: string; version?: string; code?: string }) => !!v.code === !!v.system && !!v.code === !!v.version, { message: "A code needs its system and version", path: ["code"] as PropertyKey[] }] as const;

export const diagnosisInput = z.object({ ...coded, text: text(2, 300), role: z.enum(["PRINCIPAL", "SECONDARY"]).default("SECONDARY"), stage: z.enum(["PROVISIONAL", "FINAL"]).default("PROVISIONAL"), certainty: z.enum(["SUSPECTED", "CONFIRMED", "RULED_OUT"]).default("CONFIRMED") }).refine(...whole);
export type DiagnosisInput = z.infer<typeof diagnosisInput>;
export const diagnosesInput = z.object({
  diagnoses: z.array(diagnosisInput).max(30),
  /** The ids that were on screen, so that one person's change does not undo another's. */
  basedOn: z.array(z.string().uuid()).max(60),
  /** Needed once the record is locked. */
  reason: z.string().trim().max(300).optional(),
});
export const procedureInput = z.object({ ...coded, text: text(2, 300), doneOn: ymd, surgeryId: z.string().uuid().optional() }).refine(...whole);
export const proceduresInput = z.object({ procedures: z.array(procedureInput).max(30), basedOn: z.array(z.string().uuid()).max(60), reason: z.string().trim().max(300).optional() });
export const favouriteInput = z.object({ system, version: z.string().trim().min(1).max(60), code: z.string().trim().toUpperCase().min(1).max(20), title: text(2, 400) });

/** What the system can see for itself about a line of the checklist. Anything else is ticked by hand. */
export const AUTO_CHECKS = { SUMMARY: "The discharge summary was written", FINAL_CODED: "The final diagnosis is coded", PROCEDURES_CODED: "Operations are in the coded record", CONSENT_FILED: "A consent form is in the documents", SURGERY_NOTES: "Every operation has its outcome recorded", TESTS_REPORTED: "Every test and scan ordered has its report", DEATH_ENTERED: "The death is in the register" } as const;
export type AutoCheck = keyof typeof AUTO_CHECKS;
const checklistItem = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, "Use small letters, digits and _"),
  label: text(3, 120),
  auto: z.enum(Object.keys(AUTO_CHECKS) as [AutoCheck, ...AutoCheck[]]).nullable().default(null),
  when: z.enum(["ALWAYS", "SURGERY", "DEATH", "MLC"]).default("ALWAYS"),
});
export type ChecklistItem = z.infer<typeof checklistItem>;
export const recordSettingsPatch = z.object({
  checklist: z.array(checklistItem).min(1).max(40).refine((l) => new Set(l.map((x) => x.key)).size === l.length, "Two lines have the same key").optional(),
  /** Years a finished file is kept after discharge. Null: the hospital has not decided. */
  retentionYears: z.number().int().min(3, "The rules of the medical council ask for at least 3 years").max(100).nullable().optional(),
  deficiencyDays: z.number().int().min(1).max(60).optional(),
  printCodes: z.boolean().optional(),
});
/**
 * The product's own starting point, not a quotation from any standard: a hospital edits it to what its accreditation body and lawyer ask for.
 */
export const DEFAULT_CHECKLIST: ChecklistItem[] = [
  { key: "summary", label: "Discharge summary, signed", auto: "SUMMARY", when: "ALWAYS" },
  { key: "final_coded", label: "Final diagnosis coded", auto: "FINAL_CODED", when: "ALWAYS" },
  { key: "consent", label: "Consent for admission and treatment", auto: "CONSENT_FILED", when: "ALWAYS" },
  { key: "notes", label: "Doctors' and nurses' notes signed", auto: null, when: "ALWAYS" },
  { key: "investigations", label: "Reports of every investigation", auto: "TESTS_REPORTED", when: "ALWAYS" },
  { key: "surgery_consent", label: "Consent for surgery and anaesthesia", auto: null, when: "SURGERY" },
  { key: "surgery_notes", label: "Operation notes", auto: "SURGERY_NOTES", when: "SURGERY" },
  { key: "anaesthesia_notes", label: "Anaesthesia record", auto: null, when: "SURGERY" },
  { key: "procedures_coded", label: "Operations in the coded record", auto: "PROCEDURES_CODED", when: "SURGERY" },
  { key: "death_register", label: "Entry in the death register", auto: "DEATH_ENTERED", when: "DEATH" },
  { key: "death_summary", label: "Death summary and cause of death certificate", auto: null, when: "DEATH" },
  { key: "mlc_papers", label: "Medico-legal papers and police intimation", auto: null, when: "MLC" },
];
export const checklistMarkInput = z.object({ itemKey: z.string().max(40), state: z.enum(["PRESENT", "MISSING", "NOT_NEEDED"]), note: z.string().trim().max(300).optional() }).refine((v) => v.state !== "NOT_NEEDED" || (v.note ?? "").length >= 3, { message: "Say why it is not needed", path: ["note"] });
export const deficiencyInput = z.object({ itemKey: z.string().max(40), doctorId: z.string().uuid() });
export const movementInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("RECEIVED"), location: text(1, 80).optional() }),
  z.object({ kind: z.literal("SHELVED"), location: text(1, 80, "Say where the file is kept") }),
  z.object({ kind: z.literal("ISSUED"), toWhom: text(2, 120, "Say who takes the file"), purpose: text(3, 200, "Say what it is needed for"), dueBack: ymd.optional() }),
  z.object({ kind: z.literal("RETURNED"), location: text(1, 80).optional() }),
]);
export const holdInput = z.object({ reason: text(3, 300, "Say why the file is held") });
export const reasonInput = z.object({ reason: text(3, 300, "Give the reason") });
export const amendmentInput = z.object({ text: text(3, 4000, "Write what is added"), reason: text(3, 300, "Say why it comes late") });

export const MLC_NATURE = { ROAD_ACCIDENT: "Road accident", ASSAULT: "Assault", BURNS: "Burns", POISONING: "Poisoning", FALL: "Fall", SEXUAL_OFFENCE: "Sexual offence", BROUGHT_DEAD: "Brought dead", OTHER: "Other" } as const;
const nature = z.enum(Object.keys(MLC_NATURE) as [keyof typeof MLC_NATURE, ...(keyof typeof MLC_NATURE)[]]);
const police = { policeStation: z.string().trim().max(120).optional(), intimatedAt: z.coerce.date().optional(), intimationMode: z.string().trim().max(80).optional(), policeOfficer: z.string().trim().max(120).optional(), policeRef: z.string().trim().max(120).optional() };
const mlcFacts = { nature, history: text(5, 2000, "Write what is said to have happened, and who said it"), broughtBy: z.string().trim().max(200).optional(), marks: z.string().trim().max(500).optional(), injuries: z.string().trim().max(4000).optional() };
export const mlcInput = z.object({ patientId: z.string().uuid().optional(), admissionId: z.string().uuid().optional(), erVisitId: z.string().uuid().optional(), examinedAt: z.coerce.date(), examinedBy: z.string().uuid().optional(), ...mlcFacts, ...police })
  .refine((v) => v.patientId || v.erVisitId || v.admissionId, "Choose the patient, the stay or the emergency visit");
export const mlcPatch = z.object({ ...mlcFacts, ...police }).partial().extend({ reason: text(3, 300, "Say why the entry is changed") });

const birthFields = {
  babyId: z.string().uuid().nullable().optional(), bornAt: z.coerce.date(), sex: z.enum(["FEMALE", "MALE", "OTHER", "UNDETERMINED"]), outcome: z.enum(["LIVE", "STILL"]),
  weightGrams: z.number().int().min(200).max(8000).nullable().optional(), gestationWeeks: z.number().int().min(16).max(46).nullable().optional(), deliveryMode: z.enum(["NORMAL", "ASSISTED", "CAESAREAN"]),
  birthOrder: z.number().int().min(1).max(9), fatherName: z.string().trim().max(120).nullable().optional(), attendedBy: text(2, 120), reportedOn: ymd.nullable().optional(), registrarRef: z.string().trim().max(60).nullable().optional(),
};
export const birthInput = z.object({ ...birthFields, motherId: z.string().uuid(), admissionId: z.string().uuid().optional(), outcome: birthFields.outcome.default("LIVE"), birthOrder: birthFields.birthOrder.default(1) });
export const birthPatch = z.object(birthFields).partial().extend({ reason: text(3, 300, "Say why the entry is changed") });
const deathFields = {
  diedAt: z.coerce.date(), immediateCause: text(3, 300, "Write the immediate cause of death"), antecedentCause: z.string().trim().max(300).nullable().optional(), underlyingCause: z.string().trim().max(300).nullable().optional(), otherConditions: z.string().trim().max(500).nullable().optional(),
  manner: z.enum(["NATURAL", "ACCIDENT", "SUICIDE", "HOMICIDE", "PENDING"]), bodyGivenTo: z.string().trim().max(200).nullable().optional(), bodyGivenAt: z.coerce.date().nullable().optional(), reportedOn: ymd.nullable().optional(), registrarRef: z.string().trim().max(60).nullable().optional(),
};
export const deathInput = z.object({ ...deathFields, patientId: z.string().uuid(), admissionId: z.string().uuid().optional(), erVisitId: z.string().uuid().optional(), certifiedBy: z.string().uuid().optional() });
export const deathPatch = z.object(deathFields).partial().extend({ reason: text(3, 300, "Say why the entry is changed") });

export const releaseRequestInput = z.object({
  patientId: z.string().uuid(), admissionId: z.string().uuid().optional(), requestedBy: text(2, 120), relation: z.string().trim().max(60).optional(),
  authority: z.enum(["PATIENT", "AUTHORISED_PERSON", "COURT", "POLICE", "INSURER", "OTHER"]), authorityRef: z.string().trim().max(200).optional(), idProof: z.string().trim().max(60).optional(), asked: text(3, 500, "Say what is asked for"),
}).refine((v) => v.authority === "PATIENT" || (v.authorityRef ?? "").length >= 3, { message: "Say what gives them the right: the patient's written consent, the court order or the letter", path: ["authorityRef"] })
  .refine((v) => !/\d{8,}/.test((v.idProof ?? "").replace(/[\s-]/g, "")), { message: "Write only which proof was seen, not its number", path: ["idProof"] });
export const releaseDecisionInput = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("RELEASED"), given: text(3, 500, "Say what was given"), givenTo: text(2, 120), copies: z.number().int().min(1).max(500) }),
  z.object({ decision: z.literal("REFUSED"), refusal: text(3, 300, "Say why") }),
]);
