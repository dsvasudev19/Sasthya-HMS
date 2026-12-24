import { randomUUID } from "node:crypto";
import type { HiType } from "./config";
import { BP, clean, day, listOrNone, loinc, LOINC, quantity, ref, SECTION, SNOMED, snomed, THO, VITALS, xhtml, type Coding } from "./fhir";
import { checkDocument, profileUrl, type ProfileName } from "./validate";

/**
 * The documents that go out through ABDM, one builder for each kind of record, following the NRCeS profiles (ndhm.in 6.5.0). They hold what is on
 * record and nothing else: free text stays free text, because nobody coded it, and a value nobody entered is absent. Every document is checked before
 * it leaves. One that passes names its profiles; one that does not is not sent.
 */
export interface Facility { id: string; name: string; hfrId: string; registrationNo?: string | null; address?: { line1: string; city: string; state: string; pincode: string } | null }
export interface Person { id: string; patientNo: string; fullName: string; gender?: string | null; dateOfBirth?: Date | null; dobEstimated?: boolean; phone?: string | null; abhaNumber?: string | null; abhaAddress?: string | null }
export interface Clinician { id: string; name: string; registrationNo?: string | null; hprId?: string | null }
export interface Medicine { id: string; name: string; dose?: string | null; frequency?: string | null; durationDays?: number | null; instructions?: string | null; quantity?: number | null }
export interface Base { facility: Facility; patient: Person; doctor: Clinician | null }
export interface VisitDoc extends Base {
  visit: { id: string; channel: string; startedAt: Date; completedAt: Date };
  complaints?: string | null; diagnosis?: string | null; advice?: string | null; followUpOn?: Date | null; vitals?: unknown; medicines: Medicine[];
  allergies: { id: string; text: string; reaction?: string | null; severity?: string | null; recordedAt: Date }[] | "NONE_KNOWN" | null;
  tests: { id: string; name: string; orderedAt: Date }[];
}
export interface LabDoc extends Base {
  order: { id: string; orderNo: string; collectedAt: Date | null; releasedAt: Date; amended: boolean };
  results: { id: string; name: string; text?: string | null; value?: number | null; unit?: string | null; range?: string | null; low?: number | null; high?: number | null; flag?: string | null; method?: string | null; notes?: string | null }[];
}
export interface ScanDoc extends Base {
  order: { id: string; accessionNo: string; study: string; performedAt: Date | null; releasedAt: Date; amended: boolean };
  report: { id: string; technique?: string | null; findings: string; impression: string; critical: boolean; pdf: Buffer };
}
export interface StayDoc extends Base {
  stay: { id: string; admissionNo: string; admittedAt: Date; dischargedAt: Date; reason: string };
  summary: { diagnosis?: string; course?: string; treatment?: string; condition?: string; advice?: string; medicines?: string; followUpOn?: string };
  procedures: { id: string; name: string; startedAt: Date | null; endedAt: Date | null }[];
}
export interface FileDoc extends Base { file: { id: string; title: string; mimeType: string; addedAt: Date; bytes: Buffer } }

type Fields = Record<string, unknown>;
const NDHM_ID = "https://nrces.in/ndhm/fhir/r4/CodeSystem/ndhm-identifier-type-code", V2 = `${THO}/v2-0203`;
/** The systems the published examples use for an ABHA and for a facility. */
const ABHA_SYSTEM = "https://healthid.ndhm.gov.in", FACILITY_SYSTEM = "https://facility.ndhm.gov.in";
const GENDER: Record<string, string> = { MALE: "male", FEMALE: "female", OTHER: "other" };
const type = (system: string, code: string, display: string) => ({ coding: [{ system, code, display }] });
const iso = (d: Date) => d.toISOString();
const has = (s: string | null | undefined): s is string => !!s && !!clean(s);

/** Document and section codes, exactly as the profiles fix them. */
const KIND = {
  OPConsultation: { profile: "OPConsultRecord", code: snomed("371530004", "Clinical consultation report"), title: "Outpatient consultation" },
  Prescription: { profile: "PrescriptionRecord", code: snomed("440545006", "Prescription record"), title: "Prescription" },
  DiagnosticReport: { profile: "DiagnosticReportRecord", code: snomed("721981007", "Diagnostic studies report"), title: "Laboratory report" },
  DischargeSummary: { profile: "DischargeSummaryRecord", code: snomed("373942005", "Discharge summary"), title: "Discharge summary" },
  HealthDocumentRecord: { profile: "HealthDocumentRecord", code: snomed("419891008", "Record artifact"), title: "Health document" },
  WellnessRecord: { profile: "WellnessRecord", code: null, title: "Wellness record" },
} as const satisfies Partial<Record<HiType, { profile: ProfileName; code: Coding | null; title: string }>>;
export type BuiltType = keyof typeof KIND;
const PART = {
  complaints: snomed("422843007", "Chief complaint section"), allergies: snomed("722446000", "Allergy record"), tests: snomed("721963009", "Order document"), medicines: snomed("721912009", "Medication summary document"),
  followUp: snomed("390906007", "Follow-up encounter"), observations: snomed("404684003", "Clinical finding"), procedures: snomed("1003640003", "History of past procedure section"), carePlan: snomed("734163000", "Care plan"),
};
/** Sections the profiles have no place for, kept at the end as they allow. Codes: https://hl7.org/fhir/R4/valueset-doc-section-codes.html */
const extra = (code: string, text: string) => ({ coding: [{ system: LOINC, code }], text });
const EXTRA = { diagnosis: { coding: [SECTION.diagnosis] }, instructions: { coding: [SECTION.advice] }, dischargeDiagnosis: extra("11535-2", "Diagnosis at discharge"), course: extra("8648-8", "Course in hospital"), dischargeMedicines: extra("10183-2", "Medicines at discharge") };

class Document {
  private readonly entry: { fullUrl: string; resource: Fields & { resourceType: string; id: string } }[] = [];
  private readonly sections: Fields[] = [];
  constructor(private readonly kind: BuiltType, private readonly d: Base) {}
  add(resourceType: string, id: string, profile: ProfileName, lines: string[], fields: Fields): { reference: string } {
    if (!this.entry.some((e) => e.resource.id === id)) this.entry.push({ fullUrl: `urn:uuid:${id}`, resource: { resourceType, id, meta: { profile: [profileUrl(profile)] }, text: xhtml(lines), ...fields } });
    return ref(id);
  }
  section(title: string, code: Fields | null, lines: string[], refs: { reference: string }[] = [], refType?: string) {
    if (lines.length) this.sections.push({ title, ...(code ? { code } : {}), text: xhtml(lines), entry: listOrNone(refs.map((r) => (refType ? { ...r, type: refType } : r))) });
  }
  private people() {
    const { facility: f, patient: p, doctor: c } = this.d;
    this.add("Patient", p.id, "Patient", [`${p.fullName} (${p.patientNo})`], {
      identifier: [
        { type: type(V2, "MR", "Medical record number"), system: `urn:uuid:${f.id}`, value: p.patientNo },
        ...(p.abhaNumber ? [{ type: type(NDHM_ID, "HIN", "Health ID issued by NDHM"), system: ABHA_SYSTEM, value: p.abhaNumber }] : []),
        ...(p.abhaAddress ? [{ type: type(NDHM_ID, "ABHA", "Ayushman Bharat Health Account (ABHA) ID"), system: ABHA_SYSTEM, value: p.abhaAddress }] : []),
      ],
      name: [{ text: clean(p.fullName) }], telecom: p.phone ? [{ system: "phone", value: p.phone }] : undefined, gender: p.gender ? GENDER[p.gender] : undefined,
      // An age turned into a date is only good for its year.
      birthDate: p.dateOfBirth ? (p.dobEstimated ? day(p.dateOfBirth).slice(0, 4) : day(p.dateOfBirth)) : undefined, managingOrganization: ref(f.id),
    });
    this.add("Organization", f.id, "Organization", [f.name], {
      identifier: [{ type: type(V2, "PRN", "Provider number"), system: FACILITY_SYSTEM, value: f.hfrId }], name: clean(f.name),
      address: f.address ? [{ line: [clean(f.address.line1)], city: clean(f.address.city), state: clean(f.address.state), postalCode: f.address.pincode, country: "IN" }] : undefined,
    });
    if (c && (c.registrationNo || c.hprId)) this.add("Practitioner", c.id, "Practitioner", [c.name], {
      identifier: [
        ...(c.registrationNo ? [{ type: type(V2, "MD", "Medical License number"), value: c.registrationNo }] : []),
        ...(c.hprId ? [{ type: type(NDHM_ID, "HPID", "Healthcare Professional ID (HPID)"), value: c.hprId }] : []),
      ],
      name: [{ text: clean(c.name) }],
    });
  }
  /** The doctor when their registration is on record, as the profile asks for one; otherwise the hospital speaks for itself, and the name is in the text. */
  get author() { const { doctor: c, facility: f } = this.d; return c && (c.registrationNo || c.hprId) ? { ...ref(c.id), display: clean(c.name) } : { ...ref(f.id), display: clean(f.name) }; }
  get subject() { return { ...ref(this.d.patient.id), display: clean(this.d.patient.fullName) }; }
  encounter(id: string, kind: "AMB" | "VR" | "IMP", start: Date, end: Date) {
    const display = { AMB: "ambulatory", VR: "virtual", IMP: "inpatient encounter" }[kind];
    return this.add("Encounter", id, "Encounter", [`${kind === "IMP" ? "Hospital stay" : "Visit"} from ${day(start)} to ${day(end)}`], { status: "finished", class: { system: `${THO}/v3-ActCode`, code: kind, display }, subject: this.subject, period: { start: iso(start), end: iso(end) }, serviceProvider: ref(this.d.facility.id) });
  }
  finish(o: { id: string; date: Date; encounter?: { reference: string }; amended?: boolean; title?: string }) {
    const k = KIND[this.kind], title = o.title ?? k.title, { doctor, facility, patient } = this.d;
    this.people();
    const text = this.kind === "WellnessRecord" ? "Wellness Record" : k.code!.display;
    const composition = {
      resourceType: "Composition", id: o.id, meta: { profile: [profileUrl(k.profile)] },
      text: xhtml([title, facility.name, `Patient: ${patient.fullName} (${patient.patientNo})`, ...(doctor ? [`Doctor: ${doctor.name}`] : []), `Date: ${day(new Date(o.date.getTime() + 5.5 * 3600_000))}`]),
      status: o.amended ? "amended" : "final", type: { ...(k.code ? { coding: [k.code] } : {}), text }, subject: this.subject, encounter: o.encounter, date: iso(o.date), author: [this.author], title: clean(title), custodian: ref(facility.id), section: this.sections,
    };
    const id = randomUUID(), now = iso(new Date());
    const bundle = JSON.parse(JSON.stringify({ resourceType: "Bundle", id, meta: { versionId: "1", lastUpdated: now, profile: [profileUrl("DocumentBundle")] }, identifier: { system: "urn:ietf:rfc:3986", value: `urn:uuid:${id}` }, type: "document", timestamp: now, entry: [{ fullUrl: `urn:uuid:${o.id}`, resource: composition }, ...this.entry] })) as Fields;
    const { issues } = checkDocument(bundle);
    if (issues.length) throw new NotConformant(this.kind, issues);
    return bundle;
  }
  vitals(raw: unknown, at: { start: Date; end: Date }, encounter: { reference: string } | undefined, own: boolean) {
    const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const num = (k: string) => { const x = v[k]; return typeof x === "number" && Number.isFinite(x) ? x : null; };
    const out: { line: string; body: boolean; ref: { reference: string } }[] = [];
    const put = (body: boolean, line: string, fields: Fields) => out.push({ line, body, ref: this.add("Observation", randomUUID(), own ? (body ? "ObservationBodyMeasurement" : "ObservationVitalSigns") : "Observation", [line], {
      status: "final", category: [type(`${THO}/observation-category`, "vital-signs", "Vital Signs")], subject: this.subject, encounter, effectivePeriod: { start: iso(at.start), end: iso(at.end) }, performer: [ref(this.d.facility.id)], ...fields,
    }) });
    const sys = num("bpSystolic"), dia = num("bpDiastolic");
    const half = (coding: Coding, n: number | null) => ({ code: { coding: [coding] }, ...(n === null ? { dataAbsentReason: type(`${THO}/data-absent-reason`, "unknown", "Unknown") } : { valueQuantity: quantity(n, "mmHg", "mm[Hg]") }) });
    if (sys !== null || dia !== null) put(false, `Blood pressure: ${sys ?? "not recorded"} / ${dia ?? "not recorded"} mmHg`, { code: { coding: [BP.panel] }, component: [half(BP.systolic, sys), half(BP.diastolic, dia)] });
    for (const [k, m] of Object.entries(VITALS)) { const n = num(k); if (n !== null) put(k === "weightKg" || k === "heightCm", `${m.label}: ${n} ${m.unit}`, { code: { coding: m.coding }, valueQuantity: quantity(n, m.unit, m.ucum) }); }
    return out;
  }
  condition(text: string, encounter?: { reference: string }) { return this.add("Condition", randomUUID(), "Condition", [text], { code: { text: clean(text) }, subject: this.subject, encounter }); }
  medicines(items: Medicine[], at: Date, encounter?: { reference: string }) {
    return items.map((i) => {
      const how = [i.dose, i.frequency, i.durationDays ? `for ${i.durationDays} days` : null, i.instructions].map((x) => clean(x ?? "")).filter(Boolean).join(", ");
      const line = [clean(i.name), how || "no dosage written"].join(": ");
      return { line, ref: this.add("MedicationRequest", i.id, "MedicationRequest", [line], {
        status: "active", intent: "order", medicationCodeableConcept: { text: clean(i.name) }, subject: this.subject, encounter, authoredOn: iso(at), requester: this.author,
        dosageInstruction: [{ text: how || "No dosage was written" }], ...(i.quantity ? { dispenseRequest: { quantity: { value: i.quantity } } } : {}),
      }) };
    });
  }
}
export class NotConformant extends Error { constructor(readonly kind: BuiltType, readonly issues: string[]) { super(`${kind} does not follow the published profile: ${issues.slice(0, 3).join("; ")}`); } }

export function buildVisit(d: VisitDoc) {
  const b = new Document("OPConsultation", d), at = { start: d.visit.startedAt, end: d.visit.completedAt };
  const enc = b.encounter(d.visit.id, d.visit.channel === "TELE" ? "VR" : "AMB", at.start, at.end);
  const code = (c: Coding) => ({ coding: [c] });
  if (has(d.complaints)) b.section("Chief complaints", code(PART.complaints), [d.complaints], [b.condition(d.complaints, enc)]);
  if (d.allergies) {
    const list = d.allergies === "NONE_KNOWN" ? [{ id: randomUUID(), text: "No known allergies", reaction: null, severity: null, recordedAt: null }] : d.allergies;
    const lines = list.map((a) => [a.text, a.reaction].map((x) => clean(x ?? "")).filter(Boolean).join(": "));
    b.section("Allergies", code(PART.allergies), lines, list.map((a, i) => b.add("AllergyIntolerance", a.id, "AllergyIntolerance", [lines[i]!], {
      clinicalStatus: type(`${THO}/allergyintolerance-clinical`, "active", "Active"), code: { text: clean(a.text) }, patient: b.subject, recordedDate: a.recordedAt ? iso(a.recordedAt) : undefined, note: has(a.reaction) ? [{ text: clean(a.reaction) }] : undefined,
    })));
  }
  if (d.tests.length) b.section("Tests advised", code(PART.tests), d.tests.map((t) => t.name), d.tests.map((t) => b.add("ServiceRequest", t.id, "ServiceRequest", [t.name], { status: "active", intent: "order", code: { text: clean(t.name) }, subject: b.subject, encounter: enc, authoredOn: iso(t.orderedAt), requester: b.author })));
  const meds = b.medicines(d.medicines, at.end, enc);
  b.section("Medicines prescribed", code(PART.medicines), meds.map((m) => m.line), meds.map((m) => m.ref));
  if (d.followUpOn) b.section("Follow-up", code(PART.followUp), [`Follow-up on ${day(d.followUpOn)}`]);
  const vitals = b.vitals(d.vitals, at, enc, false);
  b.section("Vital signs", code(PART.observations), vitals.map((v) => v.line), vitals.map((v) => v.ref));
  if (has(d.diagnosis)) b.section("Diagnosis", EXTRA.diagnosis, [d.diagnosis], [b.condition(d.diagnosis, enc)]);
  if (has(d.advice)) b.section("Advice", EXTRA.instructions, [d.advice]);
  b.section("About this record", null, ["Written by the hospital's own system from the signed visit. Diagnoses and medicines are in the doctor's own words."]);
  return b.finish({ id: randomUUID(), date: at.end, encounter: enc });
}

export function buildPrescription(d: VisitDoc) {
  const b = new Document("Prescription", d), enc = b.encounter(d.visit.id, d.visit.channel === "TELE" ? "VR" : "AMB", d.visit.startedAt, d.visit.completedAt);
  const meds = b.medicines(d.medicines, d.visit.completedAt, enc);
  b.section("Medicines prescribed", { coding: [KIND.Prescription.code] }, meds.map((m) => m.line), meds.map((m) => m.ref), "MedicationRequest");
  return b.finish({ id: randomUUID(), date: d.visit.completedAt, encounter: enc });
}

export function buildWellness(d: VisitDoc) {
  const b = new Document("WellnessRecord", d), all = b.vitals(d.vitals, { start: d.visit.startedAt, end: d.visit.completedAt }, undefined, true);
  // These sections are told apart by their titles, which the profile fixes.
  for (const [title, body] of [["Vital Signs", false], ["Body Measurement", true]] as const) { const some = all.filter((v) => v.body === body); b.section(title, null, some.map((v) => v.line), some.map((v) => v.ref)); }
  return b.finish({ id: randomUUID(), date: d.visit.completedAt });
}

const FLAG: Record<string, [string, string]> = { NORMAL: ["N", "Normal"], LOW: ["L", "Low"], HIGH: ["H", "High"], CRITICAL_LOW: ["LL", "Critical low"], CRITICAL_HIGH: ["HH", "Critical high"] };
export function buildLabReport(d: LabDoc) {
  const b = new Document("DiagnosticReport", d), at = d.order.collectedAt ?? d.order.releasedAt;
  const lines: string[] = [];
  const results = d.results.map((r) => {
    const value = r.value ?? null, shown = has(r.text) ? r.text : value === null ? "" : String(value);
    const line = `${r.name}: ${shown}${r.unit ? ` ${r.unit}` : ""}${r.range ? ` (reference ${r.range})` : ""}${r.flag && r.flag !== "NORMAL" ? `, ${FLAG[r.flag]?.[1].toLowerCase() ?? ""}` : ""}`;
    lines.push(line);
    const bound = (n: number | null | undefined) => (n === null || n === undefined ? undefined : { value: n, ...(r.unit ? { unit: clean(r.unit) } : {}) });
    const range = { low: bound(r.low), high: bound(r.high), text: has(r.range) ? clean(r.range) : undefined };
    return b.add("Observation", r.id, "Observation", [line], {
      status: d.order.amended ? "amended" : "final", category: [type(`${THO}/observation-category`, "laboratory", "Laboratory")], code: { text: clean(r.name) }, subject: b.subject, effectiveDateTime: iso(at), issued: iso(d.order.releasedAt), performer: [ref(d.facility.id)],
      ...(value !== null ? { valueQuantity: { value, ...(r.unit ? { unit: clean(r.unit) } : {}) } } : { valueString: clean(shown) }),
      interpretation: r.flag && FLAG[r.flag] ? [type(`${THO}/v3-ObservationInterpretation`, FLAG[r.flag]![0], FLAG[r.flag]![1])] : undefined,
      method: has(r.method) ? { text: clean(r.method) } : undefined, note: has(r.notes) ? [{ text: clean(r.notes) }] : undefined, referenceRange: range.low || range.high || range.text ? [range] : undefined,
    });
  });
  const report = b.add("DiagnosticReport", d.order.id, "DiagnosticReportLab", [`Laboratory report ${d.order.orderNo}`, ...lines], {
    status: d.order.amended ? "amended" : "final", identifier: [{ system: `urn:uuid:${d.facility.id}`, value: d.order.orderNo }], category: [{ text: "Laboratory" }], code: { text: clean(d.results.map((r) => r.name).join(", ")) }, subject: b.subject,
    effectiveDateTime: iso(at), issued: iso(d.order.releasedAt), performer: [ref(d.facility.id)], resultsInterpreter: [b.author], result: results,
    // The profile requires a conclusion. This laboratory records results and remarks, not one, and the text says so.
    conclusion: "No separate conclusion was recorded. See the results and their reference ranges.",
  });
  b.section("Results", { coding: [KIND.DiagnosticReport.code] }, lines, [report], "DiagnosticReport");
  return b.finish({ id: randomUUID(), date: d.order.releasedAt, amended: d.order.amended, title: `Laboratory report ${d.order.orderNo}` });
}

/**
 * A released scan report: the words in the document itself, and the report as the hospital issues it, as a PDF. The published profile for imaging also
 * demands a picture as a Media part, which a report without converted images cannot give, so the document does not claim that profile.
 */
export function buildScanReport(d: ScanDoc) {
  const b = new Document("DiagnosticReport", d), o = d.order, r = d.report, title = `Scan report ${o.accessionNo}`;
  const lines = [`${o.study}${o.performedAt ? `, done on ${day(new Date(o.performedAt.getTime() + 5.5 * 3600_000))}` : ""}`, has(r.technique) ? `Technique: ${r.technique}` : null, `Findings: ${r.findings}`, `Impression: ${r.impression}`, r.critical ? "Marked as a critical finding." : null].filter(has);
  const doc = b.add("DocumentReference", r.id, "DocumentReference", [title], {
    status: "current", docStatus: o.amended ? "amended" : "final", identifier: [{ system: `urn:uuid:${d.facility.id}`, value: o.accessionNo }], type: { text: clean(o.study) }, subject: b.subject, date: iso(o.releasedAt),
    content: [{ attachment: { contentType: "application/pdf", data: r.pdf.toString("base64"), title, creation: iso(o.releasedAt) } }],
  });
  b.section(clean(o.study), { coding: [KIND.DiagnosticReport.code] }, lines, [doc], "DocumentReference");
  return b.finish({ id: randomUUID(), date: o.releasedAt, amended: o.amended, title });
}

export function buildDischarge(d: StayDoc) {
  const b = new Document("DischargeSummary", d), s = d.summary, enc = b.encounter(d.stay.id, "IMP", d.stay.admittedAt, d.stay.dischargedAt);
  const code = (c: Coding) => ({ coding: [c] });
  if (has(d.stay.reason)) b.section("Reason for admission", code(PART.complaints), [d.stay.reason], [b.condition(d.stay.reason, enc)]);
  if (d.procedures.length) b.section("Procedures", code(PART.procedures), d.procedures.map((p) => p.name), d.procedures.map((p) => b.add("Procedure", p.id, "Procedure", [p.name], { status: "completed", code: { text: clean(p.name) }, subject: b.subject, encounter: enc, performedPeriod: p.startedAt ? { start: iso(p.startedAt), end: p.endedAt ? iso(p.endedAt) : undefined } : undefined })));
  const plan = [s.advice, s.followUpOn ? `Follow-up on ${s.followUpOn}` : null].filter(has);
  if (plan.length) b.section("Advice and follow-up", code(PART.carePlan), plan, [b.add("CarePlan", randomUUID(), "CarePlan", plan, { status: "active", intent: "plan", title: "Advice at discharge", description: clean(plan.join("\n")), subject: b.subject, encounter: enc, created: iso(d.stay.dischargedAt) })]);
  if (has(s.diagnosis)) b.section("Diagnosis at discharge", EXTRA.dischargeDiagnosis, [s.diagnosis], [b.condition(s.diagnosis, enc)]);
  const course = [s.course, s.treatment && `Treatment: ${s.treatment}`, s.condition && `Condition at discharge: ${s.condition}`].filter(has);
  b.section("Course in hospital", EXTRA.course, course);
  if (has(s.medicines)) b.section("Medicines at discharge", EXTRA.dischargeMedicines, [s.medicines]);
  return b.finish({ id: randomUUID(), date: d.stay.dischargedAt, encounter: enc, title: `Discharge summary ${d.stay.admissionNo}` });
}

export function buildHealthDocument(d: FileDoc) {
  const b = new Document("HealthDocumentRecord", d), title = clean(d.file.title) || "Document";
  const doc = b.add("DocumentReference", d.file.id, "DocumentReference", [title], { status: "current", type: { text: title }, subject: b.subject, date: iso(d.file.addedAt), content: [{ attachment: { contentType: d.file.mimeType, data: d.file.bytes.toString("base64"), title, creation: iso(d.file.addedAt) } }] });
  b.section(title, { coding: [KIND.HealthDocumentRecord.code] }, [title], [doc], "DocumentReference");
  return b.finish({ id: randomUUID(), date: d.file.addedAt, title });
}
