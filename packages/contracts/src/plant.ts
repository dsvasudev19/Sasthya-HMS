import { z } from "zod";
import { istDate, ymdSchema } from "./dates";

// Equipment, sterile supply and biomedical waste: what the forms send, and the lists that come from outside the hospital.

const short = (max = 120) => z.string().trim().max(max);
/** An empty box means nothing was entered. */
const opt = (max = 120) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), short(max).nullable().optional());
const optDay = z.preprocess((v) => (v === "" ? null : v), ymdSchema.nullable().optional());
const pastDay = optDay.refine((d) => !d || d <= istDate(), "That date is in the future");
const paise = z.number().int().min(0).max(1_000_000_000_00, "Check the price");
const intPaise = z.number().int().min(0).max(2_000_000_000);
const id = z.string().uuid();
const reason = (what = "Say why") => z.string({ error: what }).trim().min(3, what).max(300);

// ───────────── equipment ─────────────

export const ASSET_CATEGORIES = { VENTILATOR: "Ventilator", MONITOR: "Patient monitor", DEFIBRILLATOR: "Defibrillator", ANAESTHESIA: "Anaesthesia machine", INFUSION: "Infusion or syringe pump", IMAGING: "X-ray, ultrasound or imaging", LABORATORY: "Laboratory analyser", STERILISER: "Steriliser", SURGICAL: "Theatre equipment", DIALYSIS: "Dialysis machine", NEONATAL: "Warmer, incubator or phototherapy", OXYGEN: "Oxygen and suction", BED: "Bed or trolley", ELECTRICAL: "Power, AC and lifts", IT: "Computer or printer", OTHER: "Other" } as const;
export type AssetCategory = keyof typeof ASSET_CATEGORIES;
const categories = Object.keys(ASSET_CATEGORIES) as [AssetCategory, ...AssetCategory[]];
export const ASSET_FILE_KINDS = { BILL: "Bill", CONTRACT: "Warranty or contract", MANUAL: "Manual", CERTIFICATE: "Calibration certificate", SERVICE_REPORT: "Service report", OTHER: "Other" } as const;
export type AssetFileKind = keyof typeof ASSET_FILE_KINDS;

const assetFields = {
  name: short().min(2, "Name the equipment"), category: z.enum(categories).default("OTHER"), make: opt(), model: opt(), serialNo: opt(), udi: opt(200), riskClass: z.enum(["A", "B", "C", "D"]).nullable().optional(), licenceNo: opt(),
  department: opt(), location: opt(), theatreId: id.nullable().optional(), stopsTheatre: z.boolean().optional(),
  supplier: opt(), supplierPhone: opt(40), purchasedOn: pastDay, installedOn: pastDay, costPaise: paise.nullable().optional(), warrantyUntil: optDay,
  contractKind: z.enum(["NONE", "AMC", "CMC"]).optional(), contractWith: opt(), contractPhone: opt(40), contractFrom: optDay, contractUntil: optDay, contractPaise: intPaise.nullable().optional(), notes: opt(1000),
};
const assetRules = <T extends { contractKind?: string; contractFrom?: string | null; contractUntil?: string | null; stopsTheatre?: boolean; theatreId?: string | null }>(v: T, ctx: z.RefinementCtx) => {
  if (v.contractKind && v.contractKind !== "NONE" && v.contractUntil === null) ctx.addIssue({ code: "custom", path: ["contractUntil"], message: "Say until when the contract runs" });
  if (v.contractFrom && v.contractUntil && v.contractUntil < v.contractFrom) ctx.addIssue({ code: "custom", path: ["contractUntil"], message: "The contract ends before it starts" });
  if (v.stopsTheatre && v.theatreId === null) ctx.addIssue({ code: "custom", path: ["theatreId"], message: "Choose the theatre it belongs to" });
};
export const assetInput = z.object(assetFields).superRefine(assetRules);
export const assetPatch = z.object({ ...assetFields, name: assetFields.name.optional(), category: z.enum(categories).optional() }).superRefine(assetRules);
export type AssetInput = z.input<typeof assetInput>;

export const scheduleInput = z.object({ kind: z.enum(["MAINTENANCE", "CALIBRATION", "SAFETY_TEST"]), title: short().min(3, "Say what has to be done"), every: z.number().int().min(1).max(366), unit: z.enum(["DAY", "WEEK", "MONTH"]), nextDue: ymdSchema, assignedTo: id.nullable().optional(), vendor: opt() });
export const schedulePatch = scheduleInput.omit({ kind: true }).partial().extend({ active: z.boolean().optional() });
export const faultInput = z.object({ code: short(60).min(2, "Scan or type the number on the label"), problem: short(1000).min(3, "Say what is wrong"), unusable: z.boolean(), urgent: z.boolean().default(false) });
export const partInput = z.object({ name: short().min(2, "Name the part"), partNo: opt(60), quantity: z.number().int().min(1).max(10_000).default(1), unitPaise: intPaise });
export const workAct = z.discriminatedUnion("action", [
  z.object({ action: z.literal("assign"), assignedTo: id.nullable().optional(), vendor: opt() }),
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("wait") }),
  z.object({ action: z.literal("complete"), actionTaken: short(2000).min(3, "Say what was done"), result: z.enum(["PASSED", "FAILED"]).optional(), certificateNo: opt(80), labourPaise: intPaise.default(0) }),
  z.object({ action: z.literal("cancel"), reason: reason() }),
]);
export const assetStatusInput = z.object({ status: z.enum(["WORKING", "DOWN"]), reason: reason() });
export const condemnInput = z.object({ reason: reason("Say why it should be condemned"), disposal: z.enum(["SCRAP", "SALE", "RETURN", "E_WASTE", "OTHER"]), residualPaise: intPaise.nullable().optional() });
export const condemnDecision = z.object({ approve: z.boolean(), note: opt(300) }).refine((v) => v.approve || (v.note ?? "").length >= 3, { message: "Say why it is refused", path: ["note"] });

/** The next date after one that was done: months keep the day of the month, or its last day (31 January, then 28 February). */
export function nextDueAfter(done: string, every: number, unit: "DAY" | "WEEK" | "MONTH"): string {
  const [y, m, d] = done.split("-").map(Number) as [number, number, number];
  if (unit !== "MONTH") return new Date(Date.UTC(y, m - 1, d + every * (unit === "WEEK" ? 7 : 1))).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m + every, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + every, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * The parts of the Medical Device Adverse Event Reporting Form, version 1.2, of the Materiovigilance Programme of India (Indian Pharmacopoeia Commission)
 * that a hospital fills in: nhsrcindia.org, "Medical-Devices-Adverse-Event-Reporting-Form-(Version-1.2).pdf". Section F and the two sales tables are the
 * manufacturer's. This keeps the hospital's own record and a filled copy; sending it to the Commission is done by the hospital.
 */
export const MDAE = {
  reportType: { INITIAL: "Initial", FOLLOW_UP: "Follow-up", FINAL: "Final" },
  purpose: { THERAPEUTIC: "Therapeutic", DIAGNOSTIC: "Diagnostic", BOTH: "Therapeutic and diagnostic", ASSISTIVE: "Assistive", PREVENTIVE: "Preventive", IMAGING: "Imaging" },
  seriousBecause: { DEATH: "Death", LIFE_THREATENING: "Life threatening", DISABILITY: "Disability or permanent damage", HOSPITALISATION: "Hospitalisation, or a longer stay", CONGENITAL: "Congenital anomaly", INTERVENTION: "Needed treatment to prevent damage", OTHER: "Other important medical event" },
  place: { HOSPITAL: "Hospital", MAKER: "Manufacturer's or distributor's premises", HOME: "Home", OTHER: "Other" },
  operator: { PROFESSIONAL: "Healthcare professional", BEFORE_USE: "Problem noticed before use", PATIENT: "Patient", OTHER: "Other" },
  whereNow: { FACILITY: "In the hospital", RETURNED: "Returned to the company", IMPLANTED: "Still implanted", HOME: "At the patient's home", DESTROYED: "Destroyed", OTHER: "Other" },
  outcome: { DEATH: "Died", RECOVERED: "Recovered", NOT_RECOVERED: "Not yet recovered", STABLE: "Stable", OTHER: "Other" },
  causality: { NOT_RELATED: "Not related", POSSIBLE: "Possible", PROBABLE: "Probable", RELATED: "Related" },
  yesNo: { YES: "Yes", NO: "No", NA: "Does not apply" },
} as const;
const one = <T extends object>(o: T) => z.enum(Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]).nullable().optional();
const deviceForm = z.object({
  reportType: one(MDAE.reportType),
  // the device
  deviceName: opt(200), brand: opt(200), maker: opt(300), importer: opt(300), distributor: opt(300), licenceNo: opt(), model: opt(), catalogueNo: opt(), lotNo: opt(), serialNo: opt(), softwareVersion: opt(), udi: opt(200), riskClass: z.enum(["A", "B", "C", "D"]).nullable().optional(),
  purpose: one(MDAE.purpose), implantable: z.boolean().nullable().optional(), invasive: z.boolean().nullable().optional(), singleUse: z.boolean().nullable().optional(), reusedSingleUse: z.boolean().nullable().optional(), sterile: z.boolean().nullable().optional(), refurbished: z.boolean().nullable().optional(), usedAsDirected: z.boolean().nullable().optional(), notAsDirectedHow: opt(500),
  installedOn: optDay, expiresOn: optDay, lastMaintenanceOn: optDay, lastCalibrationOn: optDay, madeInYear: z.number().int().min(1950).max(2100).nullable().optional(), usedFor: opt(), accessories: opt(300), availableForCheck: z.boolean().nullable().optional(),
  // the event
  seriousBecause: z.array(z.enum(Object.keys(MDAE.seriousBecause) as [keyof typeof MDAE.seriousBecause])).max(7).optional(), place: one(MDAE.place), operator: one(MDAE.operator), whereNow: one(MDAE.whereNow), returnedOn: optDay, stillInUse: z.boolean().nullable().optional(),
  implantedOn: optDay, explantedOn: optDay, otherDevices: opt(500), stoppedAfter: one(MDAE.yesNo), cameBack: one(MDAE.yesNo),
  // the patient, by initials only as the form asks
  patientInitials: opt(10), patientAge: opt(20), patientGender: z.enum(["FEMALE", "MALE", "TRANSGENDER"]).nullable().optional(), patientWeightKg: z.number().min(0.2).max(400).nullable().optional(), history: opt(1000), outcome: one(MDAE.outcome), outcomeOn: optDay,
  // the hospital's own look at it
  immediateAction: opt(1000), suspectedCause: opt(1000), causality: one(MDAE.causality), investigation: opt(2000), rootCause: opt(1000), prevention: opt(1000), makerTold: z.boolean().nullable().optional(),
  reporterName: opt(), reporterRole: opt(), reporterPhone: opt(40), reporterEmail: opt(),
});
export type DeviceForm = z.infer<typeof deviceForm>;
const eventFields = { eventOn: ymdSchema.refine((d) => d <= istDate(), "That date is in the future"), eventKind: z.enum(["ADVERSE_EVENT", "PRODUCT_PROBLEM", "NEAR_MISS"]), serious: z.boolean(), description: short(4000).min(10, "Describe what happened") };
export const deviceEventInput = z.object({ ...eventFields, serious: z.boolean().default(false), assetId: id.nullable().optional(), surgeryItemId: id.nullable().optional(), patientId: id.nullable().optional(), form: deviceForm.default({}) });
export const deviceEventPatch = z.object(eventFields).partial().extend({ form: deviceForm.optional() });
export const deviceEventSent = z.object({ sentOn: ymdSchema.refine((d) => d <= istDate(), "That date is in the future"), reference: opt(80) });

// ───────────── sterile supply ─────────────

export const STERILISING = { STEAM: "Steam (autoclave)", ETO: "Ethylene oxide", PLASMA: "Hydrogen peroxide plasma", DRY_HEAT: "Dry heat", OTHER: "Other" } as const;
export const steriliserInput = z.object({ name: short(60).min(2, "Name the steriliser"), method: z.enum(Object.keys(STERILISING) as [keyof typeof STERILISING]), assetId: id.nullable().optional() });
export const steriliserPatch = z.object({ name: short(60).min(2).optional(), assetId: id.nullable().optional(), active: z.boolean().optional() });
const contents = z.array(z.object({ name: short(100).min(1), quantity: z.number().int().min(1).max(500) })).max(100);
export const setInput = z.object({ name: short().min(2, "Name the set"), department: opt(), contents: contents.min(1, "List what is in the set"), shelfLifeDays: z.number({ error: "Enter the days it stays sterile" }).int().min(1).max(730) });
export const setPatch = setInput.partial().extend({ active: z.boolean().optional() });
const readings = { loadNo: opt(40), program: opt(80), temperatureC: z.number().min(0).max(300).nullable().optional(), pressure: opt(40), exposureMinutes: z.number().int().min(1).max(2_880).nullable().optional(), notes: opt(500) };
export const cycleInput = z.object({ steriliserId: id, setIds: z.array(id).min(1, "Add at least one set").max(100), startedAt: z.coerce.date().optional(), biologicalUsed: z.boolean().default(false), biologicalLot: opt(60), ...readings });
export const cycleResults = z.object({ chemical: z.enum(["PASS", "FAIL"]).optional(), biological: z.enum(["PASS", "FAIL"]).optional(), endedAt: z.coerce.date().optional(), ...readings });
export const cycleRelease = z.object({ earlyReason: opt(300) });
export const cycleRecall = z.object({ reason: reason("Say what failed") });
export const issueInput = z.object({ code: short(60).min(2, "Scan or type the number on the set"), toKind: z.enum(["THEATRE", "WARD", "OTHER"]), toName: short(80).min(2, "Say where it goes"), receivedBy: opt(80) });
export const returnInput = z.object({ state: z.enum(["COMPLETE", "MISSING", "DAMAGED"]), note: opt(300) }).refine((v) => v.state === "COMPLETE" || (v.note ?? "").length >= 3, { message: "Say what is missing or damaged", path: ["note"] });
export const surgerySetInput = z.object({ code: short(60).min(2, "Scan or type the number on the set"), warning: opt(300) });
export const surgeryItemInput = z.object({ kind: z.enum(["CONSUMABLE", "IMPLANT"]), name: short(200).min(2, "Name the item"), maker: opt(), catalogueNo: opt(80), lotNo: opt(80), serialNo: opt(80), udi: opt(200), expiresOn: optDay, quantity: z.number().int().min(1).max(1000).default(1), site: opt(), feeItemId: id.nullable().optional() })
  .refine((v) => v.kind !== "IMPLANT" || !!v.lotNo || !!v.serialNo, { message: "An implant needs its lot or serial number, so that the patient can be found in a recall", path: ["lotNo"] });
export const strikeOut = z.object({ reason: reason() });

// ───────────── biomedical waste ─────────────

/**
 * Schedule I, Part 1 of the Bio-Medical Waste Management Rules, 2016 (as amended in 2018): the categories, and the bag or box each goes in. Read from the Delhi
 * Pollution Control Committee's handbook on dpcc.delhi.gov.in and, for the blue boxes, the 2018 amendment on tnpcb.gov.in. General waste is not
 * biomedical waste, but the annual report asks for its weight as well.
 */
export const WASTE_COLOURS = { YELLOW: "Yellow", RED: "Red", WHITE: "White", BLUE: "Blue", GENERAL: "General waste" } as const;
export type WasteColour = keyof typeof WASTE_COLOURS;
export const WASTE_CATEGORIES = {
  YELLOW_A: { colour: "YELLOW", label: "Human anatomical waste", bag: "Yellow non-chlorinated bag", within48: true },
  YELLOW_B: { colour: "YELLOW", label: "Animal anatomical waste", bag: "Yellow non-chlorinated bag", within48: true },
  YELLOW_C: { colour: "YELLOW", label: "Soiled waste (dressings, cotton, blood-stained items)", bag: "Yellow non-chlorinated bag", within48: true },
  YELLOW_D: { colour: "YELLOW", label: "Expired or discarded medicines", bag: "Yellow non-chlorinated bag, kept apart; cytotoxic drugs in their own marked bag", within48: false },
  YELLOW_E: { colour: "YELLOW", label: "Chemical waste", bag: "Yellow container or yellow non-chlorinated bag", within48: false },
  YELLOW_F: { colour: "YELLOW", label: "Chemical liquid waste", bag: "Separate collection, treated before it goes to the drain", within48: false },
  YELLOW_G: { colour: "YELLOW", label: "Discarded linen, mattresses, bedding, masks and gowns", bag: "Yellow non-chlorinated bag", within48: false },
  YELLOW_H: { colour: "YELLOW", label: "Microbiology, biotechnology and other laboratory waste", bag: "Autoclave-safe bag, treated in the hospital first", within48: true },
  RED: { colour: "RED", label: "Contaminated plastic (tubing, bottles, syringes without needles, gloves)", bag: "Red non-chlorinated bag", within48: false },
  WHITE: { colour: "WHITE", label: "Sharps, including metal", bag: "White puncture-proof, leak-proof, tamper-proof box", within48: false },
  BLUE_A: { colour: "BLUE", label: "Glassware", bag: "Puncture-proof, leak-proof box with blue marking", within48: false },
  BLUE_B: { colour: "BLUE", label: "Metallic body implants", bag: "Puncture-proof, leak-proof box with blue marking", within48: false },
  GENERAL: { colour: "GENERAL", label: "General waste (not biomedical)", bag: "Municipal collection", within48: false },
} as const satisfies Record<string, { colour: WasteColour; label: string; bag: string; within48: boolean }>;
export type WasteCategory = keyof typeof WASTE_CATEGORIES;
/** Rule 8: untreated anatomical, soiled and biotechnology waste is not stored beyond 48 hours. */
export const WASTE_HOURS = 48;
/** Major accidents as the same handbook lists them (section 5.3.2); each is reported to the State board in writing within 24 hours. The rest are recorded and reported once a year. */
export const WASTE_ACCIDENTS = { VEHICLE: { label: "Vehicle carrying waste overturned", major: true }, WATER: { label: "Waste released into water", major: true }, FIRE: { label: "Fire", major: true }, BLAST: { label: "Blast", major: true }, PIT: { label: "Burial pit flooded or eroded", major: true }, SPLASH: { label: "Splash on skin or eyes", major: false }, SPILL: { label: "Spill of waste, mercury or chemicals", major: false }, BAG: { label: "Bag or box burst or leaked", major: false }, OTHER: { label: "Other", major: false } } as const;
const wasteKeys = Object.keys(WASTE_CATEGORIES) as [WasteCategory, ...WasteCategory[]];

export const wasteBagInput = z.object({ category: z.enum(wasteKeys), area: short(80).min(2, "Say where the waste comes from"), grams: z.number({ error: "Enter the weight" }).int().min(1, "Enter the weight").max(1_000_000, "Check the weight: it is over 1,000 kg"), bagNo: opt(60), collectedAt: z.coerce.date().optional() });
export const handoverInput = z.object({ bagIds: z.array(id).min(1, "Choose the bags that are going").max(500), kind: z.enum(["FACILITY", "OWN_TREATMENT"]).default("FACILITY"), facility: short().min(2, "Name the facility"), vehicleNo: opt(20), collectedBy: opt(80), receiptNo: opt(60), facilityGrams: z.number().int().min(1).max(100_000_000).nullable().optional(), note: opt(300) });
export const wasteAccidentInput = z.object({ happenedAt: z.coerce.date(), kind: z.enum(Object.keys(WASTE_ACCIDENTS) as [keyof typeof WASTE_ACCIDENTS]), major: z.boolean().optional(), colour: z.enum(["YELLOW", "RED", "WHITE", "BLUE"]).nullable().optional(), area: short(80).min(2, "Say where it happened"), affected: z.number().int().min(0).max(10_000).default(0), deaths: z.number().int().min(0).max(10_000).default(0), sequence: short(2000).min(5, "Say what happened, without names"), effects: opt(1000), emergencySteps: opt(1000), prevention: opt(1000) })
  .refine((v) => v.deaths <= v.affected, { message: "Count those who died among the people affected", path: ["affected"] });
export const wasteAccidentPatch = z.object({ effects: opt(1000), emergencySteps: opt(1000), prevention: opt(1000), authorityToldAt: z.coerce.date().nullable().optional(), authorityReference: opt(80) });
export const needleStickInput = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month"), area: short(80).min(2, "Say which area"), count: z.number().int().min(0).max(1000) });
export const wasteSettingsInput = z.object({ facility: opt(), authorisationNo: opt(80), authorisedUntil: optDay, beds: z.number().int().min(0).max(100_000).nullable().optional() });
export type WasteSettings = z.infer<typeof wasteSettingsInput>;
