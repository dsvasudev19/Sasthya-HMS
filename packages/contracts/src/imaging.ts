import { z } from "zod";

/** DICOM modality codes (PS3.3, C.7.3.1.1.1) that a hospital here is likely to have. BMD is the code for bone densitometry. */
export const MODALITIES = { CR: "X-ray (CR)", DX: "X-ray (digital)", US: "Ultrasound", CT: "CT", MR: "MRI", MG: "Mammography", XA: "Angiography", RF: "Fluoroscopy", PT: "PET", NM: "Nuclear medicine", BMD: "Bone density", OT: "Other" } as const;
export type Modality = keyof typeof MODALITIES;
const modality = z.enum(Object.keys(MODALITIES) as [Modality, ...Modality[]]);
/** The ones that use X-rays or a radioactive substance, where a pregnancy has to be asked about first. */
export const IONISING: Modality[] = ["CR", "DX", "CT", "MG", "XA", "RF", "PT", "NM", "BMD"];

const studyFields = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,20}$/, "Use 2 to 20 capital letters, digits or _"),
  name: z.string().trim().min(2).max(120),
  modality,
  bodyPart: z.string().trim().max(60).nullable().optional(),
  pricePaise: z.number().int().min(0).max(100_000_000),
  preparation: z.string().trim().max(1000).nullable().optional(),
  contrast: z.boolean(),
  obstetric: z.boolean(),
  durationMinutes: z.number().int().min(5).max(480),
  turnaroundHours: z.number().int().min(1).max(720),
  template: z.string().trim().max(5000).nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
});
export const imagingStudyInput = studyFields.extend({ contrast: z.boolean().default(false), obstetric: z.boolean().default(false), durationMinutes: studyFields.shape.durationMinutes.default(15), turnaroundHours: studyFields.shape.turnaroundHours.default(24) });
export const imagingStudyPatch = studyFields.omit({ code: true }).partial().extend({ active: z.boolean().optional() });
/** DICOM allows 16 characters in an AE title and treats a backslash as a separator (PS3.5, 6.2). */
const aeTitle = z.string().trim().max(16).regex(/^[\x20-\x5B\x5D-\x7E]*$/, "An AE title is up to 16 plain characters").nullable().optional();
export const imagingRoomInput = z.object({ name: z.string().trim().min(2).max(60), modality, aeTitle });
export const imagingRoomPatch = imagingRoomInput.partial().extend({ active: z.boolean().optional() });

export const PREGNANCY = ["NOT_ASKED", "NOT_APPLICABLE", "NO", "UNSURE", "YES"] as const;
/** What is asked before contrast is given. "Unknown" is an answer too: it shows as something to settle, never as a no. */
export const contrastScreening = z.object({
  previousReaction: z.enum(["YES", "NO", "UNKNOWN"]),
  kidneyDisease: z.enum(["YES", "NO", "UNKNOWN"]),
  creatinine: z.string().trim().max(60).optional(),
  metformin: z.enum(["YES", "NO", "UNKNOWN"]),
});
export type ContrastScreening = z.infer<typeof contrastScreening>;
export const imagingOrderInput = z.object({
  studyId: z.string().uuid(),
  laterality: z.enum(["LEFT", "RIGHT", "BOTH"]).optional(),
  clinicalQuestion: z.string().trim().min(3, "Say what the doctor wants to know").max(1000),
  urgency: z.enum(["ROUTINE", "URGENT", "STAT"]).default("ROUTINE"),
  pregnancy: z.enum(PREGNANCY).default("NOT_ASKED"),
  screening: contrastScreening.optional(),
  referredBy: z.string().trim().max(160).optional(),
  /** Why the examination goes ahead although something above speaks against it. */
  goAheadReason: z.string().trim().max(500).optional(),
});
export const walkInImagingOrderInput = imagingOrderInput.extend({ patientId: z.string().uuid(), payment: z.object({ method: z.enum(["CASH", "UPI", "CARD"]) }).optional() });
export const imagingSlotInput = z.object({ roomId: z.string().uuid(), start: z.coerce.date(), minutes: z.number().int().min(5).max(480).optional() });
export const imagingPerformInput = z.object({
  pregnancy: z.enum(PREGNANCY).optional(),
  contrastGiven: z.string().trim().max(200).optional(),
  dose: z.object({ ctdiVolMgy: z.number().min(0).max(100_000).optional(), dlpMgyCm: z.number().min(0).max(1_000_000).optional(), dapGyCm2: z.number().min(0).max(1_000_000).optional(), fluoroSeconds: z.number().min(0).max(100_000).optional(), exposures: z.number().int().min(0).max(1000).optional() }).optional(),
  note: z.string().trim().max(500).optional(),
  goAheadReason: z.string().trim().max(500).optional(),
});
const reportText = {
  technique: z.string().trim().max(2000).optional(),
  findings: z.string().trim().min(3, "Write the findings").max(10_000),
  impression: z.string().trim().min(3, "Write the impression").max(3000),
  critical: z.boolean().default(false),
  criticalText: z.string().trim().max(500).optional(),
};
const criticalNeedsText = [(v: { critical: boolean; criticalText?: string }) => !v.critical || (v.criticalText ?? "").length >= 3, { message: "Say what is critical, in one line", path: ["criticalText"] as PropertyKey[] }] as const;
export const imagingReportInput = z.object({ ...reportText, stage: z.enum(["DRAFT", "PRELIMINARY"]), expectedRevision: z.number().int().min(0) }).refine(...criticalNeedsText);
export const imagingReleaseInput = z.object({ revision: z.number().int().min(1), force: z.boolean().default(false) });
export const imagingAmendInput = z.object({ ...reportText, reason: z.string().trim().min(3, "Say why the report is amended").max(300), expectedRevision: z.number().int().min(1) }).refine(...criticalNeedsText);
export const imagingCancelInput = z.object({ reason: z.string().trim().min(3, "Say why it is cancelled").max(300) });

export const imagingSettingsPatch = z.object({
  allowSameVerifier: z.boolean().optional(),
  criticalEscalateMinutes: z.number().int().min(5).max(1440).optional(),
  billAt: z.enum(["ORDER", "PERFORMED"]).optional(),
  maxFileMb: z.number().int().min(1).max(4096).optional(),
  /** The registration of this branch under the PC-PNDT Act. Null takes it away. */
  pcpndt: z.object({ regNo: z.string().trim().min(3).max(60), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable().optional(),
});
const baseUrl = z.string().trim().max(300).refine((u) => { try { const x = new URL(u); return ["https:", "http:"].includes(x.protocol) && !x.username && !x.password && !x.search && !x.hash; } catch { return false; } }, "Enter the full address, like https://pacs.example.org/dicom-web").transform((u) => u.replace(/\/+$/, ""));
export const pacsInput = z.object({
  enabled: z.boolean(),
  baseUrl,
  auth: z.enum(["NONE", "BEARER", "BASIC"]).default("NONE"),
  /** The token, or "name:password" for BASIC. Left out to keep the one that is stored. */
  secret: z.string().min(1).max(2000).optional(),
  /** Where the hospital's own viewer opens a study: {study} is replaced by the Study Instance UID. */
  viewerUrl: z.string().trim().max(300).refine((u) => u.includes("{study}") && /^https?:\/\//.test(u), "The viewer address must contain {study}").nullable().optional(),
});

// ───────────── ultrasound of a pregnancy ─────────────

/**
 * Form F, section B, item 10: the reasons for which an ultrasound of a pregnancy may be done, in the order and with the numbers of the form as amended
 * in 2014 (notified on 31 January 2014). Shortened labels read from the form published by the Directorate of Family Welfare, Assam
 * (https://dhsfw.assam.gov.in/sites/default/files/swf_utility_folder/departments/dirfw_lipl_in_oid_5/how_do_i/level_1/FORM_F_1.pdf, 24 Dec 2026).
 * The hospital's lawyer and radiologist must compare them with the form their Appropriate Authority uses before relying on them.
 */
export const FORM_F_INDICATIONS: readonly string[] = [
  "To diagnose intra-uterine or ectopic pregnancy and confirm viability",
  "Estimation of gestational age (dating)",
  "Detection of number of fetuses and their chorionicity",
  "Suspected pregnancy with IUCD in place, or after contraceptive or MTP failure",
  "Vaginal bleeding or leaking",
  "Follow-up of cases of abortion",
  "Assessment of cervical canal and diameter of internal os",
  "Discrepancy between uterine size and period of amenorrhoea",
  "Any suspected adnexal or uterine pathology or abnormality",
  "Detection of chromosomal abnormalities, fetal structural defects and other abnormalities, and their follow-up",
  "To evaluate fetal presentation and position",
  "Assessment of liquor amnii",
  "Preterm labour or preterm premature rupture of membranes",
  "Evaluation of placental position, thickness, grading and abnormalities",
  "Evaluation of umbilical cord: presentation, insertion, nuchal encirclement, number of vessels and true knot",
  "Evaluation of previous Caesarean section scars",
  "Evaluation of fetal growth parameters, fetal weight and fetal well-being",
  "Colour flow mapping and duplex Doppler studies",
  "Ultrasound-guided procedures such as MTP or external cephalic version, and their follow-up",
  "Adjunct to diagnostic and therapeutic invasive interventions",
  "Observation of intra-partum events",
  "Medical or surgical conditions complicating pregnancy",
  "Research or scientific studies in recognised institutions",
];
/** The operative words of the two declarations in section D of the same form. The signed paper form carries the full text. */
export const FORM_F_WOMAN = "I do not want to know the sex of my foetus";
export const FORM_F_DOCTOR = "I have neither detected nor disclosed the sex of her fetus to anybody in any manner";
export const PCPNDT_NOTICE = "Disclosing the sex of a foetus is prohibited by law. It is never recorded here.";

export const formFInput = z.object({
  ageYears: z.number().int().min(10).max(60),
  children: z.array(z.object({ sex: z.enum(["FEMALE", "MALE"]), ageYears: z.number().min(0).max(50) })).max(20),
  relativeName: z.string().trim().min(2, "Give the husband's, wife's, father's or mother's name").max(120),
  address: z.string().trim().min(5, "Give the full postal address").max(400),
  contact: z.string().trim().max(60).optional(),
  selfReferral: z.boolean(),
  referredBy: z.string().trim().max(300).optional(),
  lmp: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  weeks: z.number().min(1).max(45).optional(),
  indications: z.array(z.number().int().min(1).max(FORM_F_INDICATIONS.length)).min(1, "Choose at least one indication").max(23),
  indicationNote: z.string().trim().max(300).optional(),
  /** Set once she has signed the declaration on paper. */
  womanDeclared: z.object({ how: z.enum(["SIGNATURE", "THUMB"]), witness: z.string().trim().max(300).optional() }).optional(),
  resultConveyedTo: z.string().trim().max(120).optional(),
  resultConveyedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  mtpIndication: z.string().trim().max(300).optional(),
  /** Why the form is changed after she signed it. */
  reason: z.string().trim().max(300).optional(),
}).refine((v) => v.selfReferral || (v.referredBy ?? "").length >= 3, { message: "Name the doctor or centre that referred her, with the address, or mark it as self-referral", path: ["referredBy"] })
  .refine((v) => v.lmp !== undefined || v.weeks !== undefined, { message: "Give the last menstrual period or the weeks of pregnancy", path: ["lmp"] })
  .refine((v) => v.womanDeclared?.how !== "THUMB" || (v.womanDeclared.witness ?? "").length >= 5, { message: "A thumb impression needs the name, age, sex, relation and contact of the person who attests it", path: ["womanDeclared"] });
export type FormF = z.infer<typeof formFInput>;

/**
 * Words that would tell the sex of a foetus in the text of an ultrasound of a pregnancy. Section 5(2) of the PC-PNDT Act forbids communicating it in
 * any manner, so such a text is refused rather than stored. It is a net for slips, not a guarantee: the person writing is responsible.
 */
const SEX_WORDS = /\b(males?|females?|boys?|girls?|sons?|daughters?|gender|sex|XX|XY|penis|penile|phallus|scrot(?:um|al)|testes|testis|testicles?|labia|clitoris|genitalia|ladk[ai]|mada)\b|[♂♀]|लड़क|लडक|बेट|पुत्र|पुरुष|स्त्री|महिला|नर\s|मादा/i;
export const fetalSexWord = (text: string | null | undefined): string | null => SEX_WORDS.exec(text ?? "")?.[0]?.trim() ?? null;
