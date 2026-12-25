import { z } from "zod";
import { istDate, ymdSchema } from "./dates";

// ── incidents ──

/**
 * How much a patient was harmed. The five steps carry the names NHS England uses in "Policy guidance on recording patient safety events and levels of
 * harm" (PRN00444): no physical harm, low, moderate, severe, fatal. The explanations are our own short words, not theirs; a hospital can put its own
 * words in their place, the steps stay.
 */
export const HARM = {
  NONE: { label: "No harm", hint: "Nobody was hurt, or it was noticed in time" },
  LOW: { label: "Low harm", hint: "Extra watching or a small treatment" },
  MODERATE: { label: "Moderate harm", hint: "More treatment or a longer stay, but no lasting harm" },
  SEVERE: { label: "Severe harm", hint: "Lasting harm, or treatment needed to save life" },
  DEATH: { label: "Death", hint: "The event may have contributed to a death" },
} as const;
export type Harm = keyof typeof HARM;
export const HARM_LEVELS = Object.keys(HARM) as Harm[];
export const HARM_SOURCE = "NHS England, Policy guidance on recording patient safety events and levels of harm (names of the levels only)";

export const INCIDENT_KINDS = {
  MEDICINE: "Medicine error", FALL: "Fall", IDENTITY: "Wrong patient or mixed-up record", TEST: "Sample, test or report", PROCEDURE: "Operation, procedure or anaesthesia", INFECTION: "Infection caught in the hospital", SKIN: "Pressure sore or skin injury",
  BLOOD: "Blood transfusion", DEVICE: "Device or equipment", SHARPS: "Needle-stick or sharps injury", WASTE: "Accident with waste", BEHAVIOUR: "Violence, abuse or security", FACILITY: "Fire, electricity, gas or building", OTHER: "Something else",
} as const;
export type IncidentKind = keyof typeof INCIDENT_KINDS;
/** Records another module already keeps of such an event. */
export const INCIDENT_SOURCES = { BLOOD_REACTION: { label: "Transfusion reaction", kind: "BLOOD" }, DEVICE_EVENT: { label: "Device incident", kind: "DEVICE" }, WASTE_ACCIDENT: { label: "Accident with waste", kind: "WASTE" } } as const;
export type IncidentSource = keyof typeof INCIDENT_SOURCES;

const words = (min: number, max: number, say = "Write a few words") => z.string().trim().min(min, say).max(max);
const harm = z.enum(HARM_LEVELS as [Harm, ...Harm[]]);
const source = z.object({ sourceKind: z.enum(Object.keys(INCIDENT_SOURCES) as [IncidentSource, ...IncidentSource[]]), sourceId: z.string().uuid() });

export const incidentInput = z.object({
  kind: z.enum(Object.keys(INCIDENT_KINDS) as [IncidentKind, ...IncidentKind[]]), happenedAt: z.coerce.date(), area: words(2, 80, "Say where"), description: words(5, 4000, "Say what happened"), harm,
  nearMiss: z.boolean().default(false), actionTaken: z.string().trim().max(1000).optional(), patientId: z.string().uuid().optional(), anonymous: z.boolean().default(false),
}).refine((i) => !(i.kind === "SHARPS" && i.patientId), { message: "Do not name anybody on a needle-stick report", path: ["patientId"] })
  .refine((i) => !(i.nearMiss && i.harm !== "NONE"), { message: "If somebody was harmed it did reach them", path: ["harm"] });
export const takeUpInput = source.extend({ harm, note: words(3, 1000).optional() });
export const triageInput = z.object({ harm, ownerId: z.string().uuid(), note: words(3, 2000), link: source.optional() });
export const incidentNoteInput = z.object({ text: words(3, 4000), /** This is the cause that was found, not only a note. */ cause: z.boolean().default(false) });
export const qualityActionInput = z.object({ title: words(3, 200, "Say what has to be done"), assignedTo: z.string().uuid(), dueOn: ymdSchema.refine((d) => d >= istDate(), "The day has already passed") });
export const incidentCloseInput = z.object({ note: words(5, 2000, "Say what was decided") });

// ── documents, audits and meetings ──
export const QUALITY_DOCUMENT_KINDS = { POLICY: "Policy", SOP: "Procedure (SOP)", FORM: "Form or checklist", OTHER: "Other" } as const;
const docKind = z.enum(Object.keys(QUALITY_DOCUMENT_KINDS) as [keyof typeof QUALITY_DOCUMENT_KINDS, ...(keyof typeof QUALITY_DOCUMENT_KINDS)[]]);
export const qualityDocumentInput = z.object({ code: words(1, 30, "Give it a number").transform((s) => s.toUpperCase()), title: words(3, 160, "Give it a title"), kind: docKind, department: z.string().trim().max(80).optional(), reviewOn: ymdSchema.optional(), mustRead: z.boolean().default(false) });
export const qualityDocumentPatch = z.object({ title: words(3, 160).optional(), department: z.string().trim().max(80).nullable().optional(), reviewOn: ymdSchema.nullable().optional(), mustRead: z.boolean().optional(), retired: z.boolean().optional() });
export const qualityMeetingInput = z.object({ kind: z.enum(["AUDIT", "COMMITTEE"]), title: words(3, 160, "Give it a title"), heldOn: ymdSchema.refine((d) => d <= istDate(), "The day is in the future"), present: z.string().trim().max(1000).optional(), notes: words(3, 20_000, "Write what was found or decided") });
export const qualitySettingsInput = z.object({ /** The hospital's own words for a level of harm. Empty: ours. */ harmWords: z.partialRecord(harm, z.string().trim().max(120)).default({}), /** Minutes in which an early-warning alert and a critical result should be answered. */ alertMinutes: z.number().int().min(1).max(1440).nullable().default(null), criticalMinutes: z.number().int().min(1).max(1440).nullable().default(null) });
export type QualitySettings = z.infer<typeof qualitySettingsInput>;

// ── fields a hospital adds to the visit note ──
export const VISIT_FIELD_KINDS = { NUMBER: "Number", CHOICE: "Choice from a list", TEXT: "Words", DATE: "Date" } as const;
export type VisitFieldKind = keyof typeof VISIT_FIELD_KINDS;
const limit = z.number().min(-1_000_000).max(1_000_000).nullable();
const fieldParts = { specialty: words(2, 60, "Choose a speciality"), label: words(1, 60, "Give the field a name"), unit: z.string().trim().max(20).nullable().default(null), options: z.array(words(1, 80)).max(30).default([]), min: limit.default(null), max: limit.default(null), position: z.number().int().min(0).max(999).default(0) };
const sane = (f: { kind: VisitFieldKind; options: string[]; min: number | null; max: number | null }, ctx: z.RefinementCtx) => {
  if (f.kind === "CHOICE" && new Set(f.options).size < 2) ctx.addIssue({ code: "custom", path: ["options"], message: "A list needs at least two different answers" });
  if (f.min !== null && f.max !== null && f.min >= f.max) ctx.addIssue({ code: "custom", path: ["max"], message: "The highest value must be above the lowest" });
};
export const visitFieldInput = z.object({ ...fieldParts, kind: z.enum(Object.keys(VISIT_FIELD_KINDS) as [VisitFieldKind, ...VisitFieldKind[]]) }).superRefine(sane)
  .transform((f) => ({ ...f, options: f.kind === "CHOICE" ? [...new Set(f.options)] : [], ...(f.kind === "NUMBER" ? {} : { unit: null, min: null, max: null }) }));
export const visitFieldPatch = z.object({ label: fieldParts.label.optional(), unit: z.string().trim().max(20).nullable().optional(), options: z.array(words(1, 80)).max(30).optional(), min: limit.optional(), max: limit.optional(), position: z.number().int().min(0).max(999).optional(), active: z.boolean().optional() });
/** One such field as it stands in a note, with the name and unit it had when it was written. */
export interface ExtraValue { id: string; label: string; kind: VisitFieldKind; unit: string | null; value: string | number }
export const extraText = (e: ExtraValue) => `${e.kind === "DATE" ? String(e.value).split("-").reverse().join("-") : e.value}${e.unit ? ` ${e.unit}` : ""}`;

// ── government schemes ──
export const schemePackageRow = z.object({ code: words(1, 40, "The code is missing"), name: words(2, 300, "The name is missing"), specialty: z.string().trim().max(120).optional(), ratePaise: z.number().int().min(1, "The rate is missing").max(1_000_000_000) });
/** The hospital's own list. `replace`: packages that are not in it any more are switched off. */
export const schemeImportInput = z.object({ rows: z.array(schemePackageRow).min(1, "There are no rows").max(5000, "At most 5,000 rows at a time"), replace: z.boolean().default(false) });
/** Beneficiary numbers differ by scheme and State; only the shape is checked. */
export const beneficiaryId = z.string().trim().regex(/^[A-Za-z0-9/-]{5,40}$/, "Enter the number on the card, letters and digits only");
