import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { buildDischarge, buildHealthDocument, buildLabReport, buildPrescription, buildScanReport, buildVisit, buildWellness, NotConformant, type Base, type LabDoc, type ScanDoc, type StayDoc, type VisitDoc } from "../src/abdm/documents";
import { checkDocument } from "../src/abdm/validate";

const at = (s: string) => new Date(s);
const base = (o: Partial<Base> = {}): Base => ({
  facility: { id: randomUUID(), name: "Test Hospital", hfrId: "IN0000000001", address: { line1: "1 Test Road", city: "Pune", state: "Maharashtra", pincode: "411001" } },
  patient: { id: randomUUID(), patientNo: "TST-000001", fullName: "Rohan Sharma", gender: "MALE", dateOfBirth: at("1990-05-04"), phone: "9000000001", abhaNumber: "91000000000017", abhaAddress: "rohan.test@sbx" },
  doctor: { id: randomUUID(), name: "Dr Meera Iyer", registrationNo: "TEST-REG-1", hprId: "71000000000001" }, ...o,
});
const visit = (o: Partial<VisitDoc> = {}): VisitDoc => ({
  ...base(), visit: { id: randomUUID(), channel: "IN_PERSON", startedAt: at("2026-12-01T05:00:00Z"), completedAt: at("2026-12-01T05:20:00Z") },
  complaints: "Cough for 3 days", diagnosis: "Acute bronchitis", advice: "Steam, rest & <fluids>", followUpOn: at("2026-12-08"),
  vitals: { bpSystolic: 120, bpDiastolic: 80, pulse: 76, tempC: 37.8, spo2: 99, weightKg: 71.5, heightCm: 172 },
  medicines: [{ id: randomUUID(), name: "Paracetamol 650", dose: "1 tab", frequency: "1-0-1", durationDays: 3, instructions: "After food", quantity: 6 }, { id: randomUUID(), name: "Cough syrup" }],
  allergies: [{ id: randomUUID(), text: "Penicillin", reaction: "Rash", recordedAt: at("2026-11-01T00:00:00Z") }], tests: [{ id: randomUUID(), name: "Complete blood count", orderedAt: at("2026-12-01T05:10:00Z") }], ...o,
});
const bare = (): VisitDoc => ({ ...visit(), doctor: null, complaints: null, diagnosis: null, advice: null, followUpOn: null, vitals: null, medicines: [], allergies: null, tests: [], patient: { id: randomUUID(), patientNo: "TST-000002", fullName: "Asha" } });
const lab = (o: Partial<LabDoc> = {}): LabDoc => ({
  ...base(), order: { id: randomUUID(), orderNo: "LAB-1", collectedAt: at("2026-12-01T06:00:00Z"), releasedAt: at("2026-12-01T09:00:00Z"), amended: false },
  results: [{ id: randomUUID(), name: "Haemoglobin", value: 7.2, text: "7.2", unit: "g/dL", range: "12 - 16", low: 12, high: 16, flag: "CRITICAL_LOW" }, { id: randomUUID(), name: "Malaria parasite", text: "Not seen", flag: null }], ...o,
});
const scan = (o: Partial<ScanDoc> = {}): ScanDoc => ({
  ...base(), order: { id: randomUUID(), accessionNo: "RAD-1", study: "X-ray chest PA", performedAt: at("2026-12-01T06:00:00Z"), releasedAt: at("2026-12-01T09:00:00Z"), amended: false },
  report: { id: randomUUID(), technique: "PA view", findings: "Both lungs are clear.\nHeart size is normal.", impression: "No abnormality seen", critical: false, pdf: Buffer.from("%PDF-1.4 made up") }, ...o,
});
const stay = (o: Partial<StayDoc> = {}): StayDoc => ({
  ...base(), stay: { id: randomUUID(), admissionNo: "ADM-1", admittedAt: at("2026-11-20T05:00:00Z"), dischargedAt: at("2026-11-24T05:00:00Z"), reason: "Fever" },
  summary: { diagnosis: "Dengue fever", course: "Recovered with fluids", treatment: "IV fluids", condition: "Stable", advice: "Rest", medicines: "Paracetamol if fever", followUpOn: "2026-12-01" },
  procedures: [{ id: randomUUID(), name: "Central line", startedAt: at("2026-11-21T05:00:00Z"), endedAt: at("2026-11-21T06:00:00Z") }], ...o,
});
const file = () => ({ ...base(), file: { id: randomUUID(), title: "Old X-ray", mimeType: "image/png", addedAt: at("2026-12-02T05:00:00Z"), bytes: Buffer.from("made-up picture") } });
const of = (b: any, t: string): any[] => b.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === t);
const titles = (b: any) => of(b, "Composition")[0].section.map((s: any) => s.title);
const NDHM = "https://nrces.in/ndhm/fhir/r4/StructureDefinition/";

describe("documents for ABDM", () => {
  it("follow the published profile of their kind, full or nearly empty, and name it", () => {
    const all: [string, any][] = [
      ["OPConsultRecord", buildVisit(visit())], ["OPConsultRecord", buildVisit(bare())], ["OPConsultRecord", buildVisit(visit({ allergies: "NONE_KNOWN", doctor: null, visit: { id: randomUUID(), channel: "TELE", startedAt: at("2026-12-01T05:00:00Z"), completedAt: at("2026-12-01T05:20:00Z") } }))],
      ["PrescriptionRecord", buildPrescription(visit())], ["PrescriptionRecord", buildPrescription({ ...bare(), medicines: visit().medicines })],
      ["WellnessRecord", buildWellness(visit())], ["WellnessRecord", buildWellness(visit({ vitals: { bpSystolic: 130 } }))],
      ["DiagnosticReportRecord", buildLabReport(lab())], ["DiagnosticReportRecord", buildLabReport(lab({ doctor: null, order: { ...lab().order, amended: true, collectedAt: null } }))],
      ["DiagnosticReportRecord", buildScanReport(scan())], ["DiagnosticReportRecord", buildScanReport(scan({ doctor: null, order: { ...scan().order, amended: true, performedAt: null }, report: { ...scan().report, technique: null, critical: true } }))],
      ["DischargeSummaryRecord", buildDischarge(stay())], ["DischargeSummaryRecord", buildDischarge(stay({ summary: { diagnosis: "Dengue fever" }, procedures: [], doctor: null }))],
      ["HealthDocumentRecord", buildHealthDocument(file())],
    ];
    for (const [profile, b] of all) {
      assert.deepEqual(checkDocument(b).issues, []);
      assert.deepEqual(b.meta.profile, [`${NDHM}DocumentBundle`]); assert.deepEqual(b.entry[0].resource.meta.profile, [NDHM + profile]);
      assert.equal(b.type, "document"); assert.equal(b.identifier.value, `urn:uuid:${b.id}`);
      // Every part can be reached from the first page, as a FHIR document requires.
      const parts = new Map<string, any>(b.entry.map((e: any) => [e.fullUrl, e.resource])), seen = new Set<string>();
      const reach = (u: string) => { if (seen.has(u)) return; seen.add(u); for (const [, r] of JSON.stringify(parts.get(u)).matchAll(/"reference":"([^"]+)"/g)) reach(r!); };
      reach(b.entry[0].fullUrl);
      assert.equal(seen.size, b.entry.length, `${profile}: a part nothing points to`);
    }
  });

  it("say what is on record and make nothing up", () => {
    const v = buildVisit(visit());
    assert.deepEqual(titles(v), ["Chief complaints", "Allergies", "Tests advised", "Medicines prescribed", "Follow-up", "Vital signs", "Diagnosis", "Advice", "About this record"]);
    assert.deepEqual(of(v, "MedicationRequest").map((m) => m.dosageInstruction[0].text), ["1 tab, 1-0-1, for 3 days, After food", "No dosage was written"]);
    assert.ok(of(v, "Condition").every((c) => c.code.text && !c.code.coding), "free text is never passed off as a code");
    assert.ok(JSON.stringify(v).includes("rest &amp; &lt;fluids&gt;"));
    const b = buildVisit(bare());
    assert.deepEqual(b.entry.map((e: any) => e.resource.resourceType).sort(), ["Composition", "Encounter", "Organization", "Patient"]);
    assert.equal(of(b, "Composition")[0].author[0].reference, `urn:uuid:${of(b, "Organization")[0].id}`, "without a registered doctor the hospital is the author");
    for (const k of ["gender", "birthDate", "telecom"]) assert.equal(of(b, "Patient")[0][k], undefined);
    assert.equal(of(buildVisit(visit({ patient: { ...base().patient, dobEstimated: true } })), "Patient")[0].birthDate, "1990", "a date worked out from an age is good for its year only");
    const l = buildLabReport(lab());
    assert.deepEqual(of(l, "Observation").map((o) => o.valueQuantity ?? o.valueString), [{ value: 7.2, unit: "g/dL" }, "Not seen"]);
    assert.equal(of(l, "Observation")[0].interpretation[0].coding[0].code, "LL"); assert.match(of(l, "DiagnosticReport")[0].conclusion, /No separate conclusion was recorded/);
    const x = buildScanReport(scan()), file1 = of(x, "DocumentReference")[0]; assert.match(of(x, "Composition")[0].section[0].text.div, /Impression: No abnormality seen/); assert.equal(Buffer.from(file1.content[0].attachment.data, "base64").toString(), "%PDF-1.4 made up"); assert.equal(of(x, "DiagnosticReport").length, 0, "no imaging profile is claimed without a picture");
    assert.equal(of(buildLabReport(lab({ order: { ...lab().order, amended: true } })), "DiagnosticReport")[0].status, "amended");
    assert.equal(Buffer.from(of(buildHealthDocument(file()), "DocumentReference")[0].content[0].attachment.data, "base64").toString(), "made-up picture");
  });

  it("are not made when they would not follow the profile", () => {
    assert.throws(() => buildPrescription(bare()), NotConformant, "a prescription without medicines has no section");
    assert.throws(() => buildWellness(bare()), NotConformant);
    assert.throws(() => buildVisit(visit({ facility: { ...base().facility, hfrId: "" } })), NotConformant, "the profile needs the facility's number");
  });
});

describe("checking a document", () => {
  const good = () => JSON.parse(JSON.stringify(buildVisit(visit())));
  const broken = (change: (b: any, find: (t: string) => any) => void, what: RegExp) => { const b = good(); change(b, (t) => of(b, t)[0]); const { issues } = checkDocument(b); assert.ok(issues.some((i) => what.test(i)), `${what}: ${issues.join(" | ")}`); };
  it("finds each kind of mistake", () => {
    broken((b) => { delete b.timestamp; }, /timestamp: is missing/);
    broken((b) => { b.type = "collection"; }, /Bundle.type: must be "document"/);
    broken((b) => { b.entry.reverse(); }, /must be the Composition/);
    broken((_, f) => { f("Composition").type.coding[0].code = "1"; }, /type.coding\[0\].code: must be "371530004"/);
    broken((_, f) => { delete f("Composition").encounter; }, /encounter: is missing/);
    broken((_, f) => { f("Composition").status = "done"; }, /not an allowed code/);
    broken((_, f) => { f("Composition").section.reverse(); }, /must come before the added parts/);
    broken((_, f) => { f("Composition").section.push(f("Composition").section[0]); }, /ChiefComplaints may appear at most 1/);
    broken((_, f) => { f("Composition").section[0].entry[0].reference = `urn:uuid:${randomUUID()}`; }, /not in the document/);
    broken((_, f) => { f("Composition").section[0].entry[0] = f("Composition").section[1].entry[0]; }, /may not point to AllergyIntolerance/);
    broken((_, f) => { f("Patient").identifier = []; }, /Patient.*identifier: is missing/);
    broken((_, f) => { f("Patient").birthDate = "04/05/1990"; }, /not a valid date/);
    broken((_, f) => { f("Patient").nickname = "R"; }, /nickname: is not a field/);
    broken((_, f) => { f("MedicationRequest").dosageInstruction = { text: "x" }; }, /must be a list/);
    broken((_, f) => { f("Condition").code.coding = [{ system: "http://example.org", code: "1", display: "x" }]; }, /not one of the kinds allowed/);
    broken((_, f) => { f("Observation").valueString = "x"; f("Observation").valueInteger = 2; }, /is given twice/);
  });
  it("answers anything, however malformed", () => {
    for (const x of [null, 1, "x", [], {}, { resourceType: "Bundle" }, { resourceType: "Bundle", entry: [null, 1, {}, { resource: 5 }, { resource: { resourceType: "Composition", section: 4 } }] }]) assert.ok(checkDocument(x).issues.length > 0);
  });
});
