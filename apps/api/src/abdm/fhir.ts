import { randomUUID } from "node:crypto";
import { extraText } from "@hms/contracts";
import { extraOf } from "../visitFields";

export interface FhirVisit {
  hospital: { id: string; name: string; hfrId?: string | null; registrationNo?: string | null; address?: { line1: string; city: string; state: string; pincode: string } | null };
  patient: { id: string; fullName: string; patientNo: string; gender?: string | null; dateOfBirth?: Date | null; phone?: string | null; abhaNumber?: string | null; abhaAddress?: string | null; abhaStatus?: string | null };
  /** The clinician who wrote the notes. Null when nobody is on record: the hospital is then the author, never a made-up doctor. */
  doctor: { id: string; name: string; registrationNo?: string | null; hprId?: string | null } | null;
  visit: { id: string; status: string; channel: string };
  consultation: {
    id: string; startedAt: Date; updatedAt: Date; completedAt: Date | null; complaints?: string | null; findings?: string | null; extra?: unknown; noteVersion?: number; diagnosis?: string | null; advice?: string | null; followUpOn?: Date | null; vitals?: unknown;
    items: { id: string; name: string; dose?: string | null; frequency?: string | null; durationDays?: number | null; instructions?: string | null; quantity: number }[];
  };
}

export type Coding = { system: string; code: string; display: string };
export const LOINC = "http://loinc.org", SNOMED = "http://snomed.info/sct", UCUM = "http://unitsofmeasure.org", THO = "http://terminology.hl7.org/CodeSystem";
export const loinc = (code: string, display: string): Coding => ({ system: LOINC, code, display });
export const snomed = (code: string, display: string): Coding => ({ system: SNOMED, code, display });

/**
 * Every code this file uses, checked against its publisher on 24 Dec 2026. Add one only with its source.
 * - Document type and SNOMED sections: the NRCeS OPConsultRecord profile, https://nrces.in/ndhm/fhir/r4/StructureDefinition-OPConsultRecord.html
 * - LOINC sections: https://loinc.org/29308-4, https://loinc.org/69730-0, and 8716-3 as listed in https://loinc.org/81245-3
 * - Vital signs and their UCUM units: https://hl7.org/fhir/R4/valueset-observation-vitalsignresult.html and https://build.fhir.org/observation-vitalsigns.html
 */
const DOCUMENT = snomed("371530004", "Clinical consultation report");
export const SECTION = {
  complaints: snomed("422843007", "Chief complaint section"),
  medicines: snomed("721912009", "Medication summary document"),
  diagnosis: loinc("29308-4", "Diagnosis"),
  vitals: loinc("8716-3", "Vital signs note"),
  advice: loinc("69730-0", "Instructions"),
};
export const BP = { panel: loinc("85354-9", "Blood pressure panel with all children optional"), systolic: loinc("8480-6", "Systolic blood pressure"), diastolic: loinc("8462-4", "Diastolic blood pressure") };
// Keys are the ones vitalsSchema stores. Oximeter readings carry the code FHIR asks for on every saturation and the more exact one for pulse oximetry.
export const VITALS: Record<"pulse" | "tempC" | "spo2" | "weightKg" | "heightCm", { label: string; coding: Coding[]; unit: string; ucum: string }> = {
  pulse: { label: "Pulse", coding: [loinc("8867-4", "Heart rate")], unit: "/min", ucum: "/min" },
  tempC: { label: "Temperature", coding: [loinc("8310-5", "Body temperature")], unit: "°C", ucum: "Cel" },
  spo2: { label: "SpO2", coding: [loinc("2708-6", "Oxygen saturation in Arterial blood"), loinc("59408-5", "Oxygen saturation in Arterial blood by Pulse oximetry")], unit: "%", ucum: "%" },
  weightKg: { label: "Weight", coding: [loinc("29463-7", "Body weight")], unit: "kg", ucum: "kg" },
  heightCm: { label: "Height", coding: [loinc("8302-2", "Body height")], unit: "cm", ucum: "cm" },
};

const ENCOUNTER_STATUS: Record<string, string> = { SCHEDULED: "planned", CHECKED_IN: "arrived", IN_PROGRESS: "in-progress", COMPLETED: "finished", CANCELLED: "cancelled", NO_SHOW: "cancelled" };

/** FHIR strings and XHTML both forbid control characters other than tab and line breaks, and half-pairs of emoji. */
export const clean = (s: string) => [...s].filter((c) => { const n = c.codePointAt(0)!; return n === 9 || n === 10 || n === 13 || (n >= 32 && !(n >= 0xd800 && n <= 0xdfff) && n !== 0xfffe && n !== 0xffff); }).join("").trim();
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const xhtml = (lines: string[]) => ({ status: "generated", div: `<div xmlns="http://www.w3.org/1999/xhtml">${lines.map((l) => `<p>${clean(l).replace(/[&<>"']/g, (c) => ESC[c]!).replace(/\r?\n/g, "<br/>")}</p>`).join("")}</div>` });

export const day = (d: Date) => d.toISOString().slice(0, 10);
export const ref = (id: string) => ({ reference: `urn:uuid:${id}` });
export const quantity = (value: number, unit: string, ucum: string) => ({ value, unit, system: UCUM, code: ucum });
export const listOrNone = <T>(xs: T[]) => (xs.length ? xs : undefined);

/** A number staff typed is named for what it is and carries no system, so a receiver cannot match on it as if it were a confirmed ABHA. */
function abhaIdentifiers(p: FhirVisit["patient"]) {
  const verified = p.abhaStatus === "VERIFIED"; // not SANDBOX or TEST: those are not real accounts
  const note = verified ? "" : " (not verified)";
  return [
    ...(p.abhaNumber ? [{ type: { text: `ABHA number${note}` }, ...(verified ? { system: "https://healthid.ndhm.gov.in" } : {}), value: p.abhaNumber }] : []),
    ...(p.abhaAddress ? [{ type: { text: `ABHA address${note}` }, value: p.abhaAddress }] : []),
  ];
}

/**
 * One visit as an HL7 FHIR R4 document bundle (https://hl7.org/fhir/R4/documents.html), drafts included, for someone who downloads it. What goes out through
 * ABDM is made by documents.ts, checked against the NRCeS profiles, and only ever from signed records. It holds what is on record and nothing else: a value
 * nobody entered is absent. It uses the section codes NRCeS publishes but has not been validated against the NRCeS profiles, so it does not claim them.
 */
export function buildFhirDocumentBundle(d: FhirVisit, now = new Date()) {
  const { hospital, patient, doctor, visit, consultation: c } = d;
  const signed = c.completedAt !== null;
  const subject = { ...ref(patient.id), display: clean(patient.fullName) };
  const encounter = ref(visit.id);
  const entry: { fullUrl: string; resource: Record<string, unknown> & { resourceType: string; id: string } }[] = [];
  const add = (resourceType: string, id: string, fields: Record<string, unknown>) => { entry.push({ fullUrl: `urn:uuid:${id}`, resource: { resourceType, id, ...fields } }); return ref(id); };

  // ── vital signs: each one that was recorded, and only those ──
  const v = (c.vitals && typeof c.vitals === "object" ? c.vitals : {}) as Record<string, unknown>;
  const reading = (k: string) => { const x = v[k]; return typeof x === "number" && Number.isFinite(x) ? x : null; };
  const vitals: { line: string; id: string; fields: Record<string, unknown> }[] = [];
  // The record does not keep the minute a reading was taken, only that it was during this visit.
  const measured = { status: signed ? "final" : "preliminary", category: [{ coding: [{ system: `${THO}/observation-category`, code: "vital-signs", display: "Vital Signs" }] }], subject, encounter, effectivePeriod: { start: c.startedAt.toISOString(), end: (c.completedAt ?? c.updatedAt).toISOString() } };
  const sys = reading("bpSystolic"), dia = reading("bpDiastolic");
  if (sys !== null || dia !== null) {
    const half = (coding: Coding, value: number | null) => ({ code: { coding: [coding] }, ...(value === null ? { dataAbsentReason: { coding: [{ system: `${THO}/data-absent-reason`, code: "unknown", display: "Unknown" }] } } : { valueQuantity: quantity(value, "mmHg", "mm[Hg]") }) });
    vitals.push({ line: `Blood pressure: ${sys ?? "not recorded"} / ${dia ?? "not recorded"} mmHg`, id: randomUUID(), fields: { ...measured, code: { coding: [BP.panel] }, component: [half(BP.systolic, sys), half(BP.diastolic, dia)] } });
  }
  for (const [k, m] of Object.entries(VITALS)) {
    const value = reading(k);
    if (value !== null) vitals.push({ line: `${m.label}: ${value} ${m.unit}`, id: randomUUID(), fields: { ...measured, code: { coding: m.coding }, valueQuantity: quantity(value, m.unit, m.ucum) } });
  }

  const complaints = clean(c.complaints ?? ""), findings = clean(c.findings ?? ""), diagnosis = clean(c.diagnosis ?? "");
  const extra = extraOf(c.extra).map((e) => clean(`${e.label}: ${extraText(e)}`));
  const conditionId = randomUUID();
  const dosage = (i: (typeof c.items)[number]) => [i.dose, i.frequency, i.durationDays ? `for ${i.durationDays} days` : null, i.instructions].map((x) => clean(x ?? "")).filter(Boolean).join(", ");
  const advice = [clean(c.advice ?? ""), c.followUpOn ? `Follow-up on ${day(c.followUpOn)}` : ""].filter(Boolean);
  const section = (title: string, code: Coding, lines: string[], ids: string[] = []) => (lines.length ? [{ title, code: { coding: [code] }, text: xhtml(lines), entry: listOrNone(ids.map(ref)) }] : []);
  const sections = [
    ...section("Chief complaints", SECTION.complaints, complaints ? [complaints] : []),
    ...(findings ? [{ title: "Findings on examination", code: { text: "Findings on examination" }, text: xhtml([findings]) }] : []),
    ...(extra.length ? [{ title: "Speciality findings", code: { text: "Speciality findings" }, text: xhtml(extra) }] : []),
    ...section("Vital signs", SECTION.vitals, vitals.map((x) => x.line), vitals.map((x) => x.id)),
    ...section("Diagnosis", SECTION.diagnosis, diagnosis ? [diagnosis] : [], [conditionId]),
    ...section("Medicines prescribed", SECTION.medicines, c.items.map((i) => [clean(i.name), dosage(i)].filter(Boolean).join(": ")), c.items.map((i) => i.id)),
    ...section("Advice and follow-up", SECTION.advice, advice),
  ];

  const title = signed ? "Outpatient consultation" : "Outpatient consultation (draft, not signed)";
  const author = doctor ? { ...ref(doctor.id), display: clean(doctor.name) } : { ...ref(hospital.id), display: clean(hospital.name) };
  const health = abhaIdentifiers(patient);
  add("Composition", c.id, {
    status: !signed ? "preliminary" : (c.noteVersion ?? 1) > 1 ? "amended" : "final",
    type: { coding: [DOCUMENT], text: "Outpatient consultation record" },
    text: xhtml([
      `${title}, ${hospital.name}`,
      `Patient: ${patient.fullName} (${patient.patientNo})`,
      ...health.map((i) => `${i.type.text}: ${i.value}`),
      ...(doctor ? [`Doctor: ${doctor.name}`] : []),
      "This file covers one visit: complaints, findings, speciality fields, vital signs, diagnosis, medicines and advice. Allergies, test results and other visits are not in it.",
    ]),
    subject, encounter, date: (c.completedAt ?? c.updatedAt).toISOString(), author: [author], title, custodian: ref(hospital.id), section: listOrNone(sections),
  });
  add("Patient", patient.id, {
    identifier: [{ type: { coding: [{ system: `${THO}/v2-0203`, code: "MR", display: "Medical record number" }] }, value: patient.patientNo, assigner: { ...ref(hospital.id), display: clean(hospital.name) } }, ...health],
    name: [{ text: clean(patient.fullName) }],
    telecom: patient.phone ? [{ system: "phone", value: patient.phone }] : undefined,
    gender: patient.gender ? patient.gender.toLowerCase() : undefined,
    birthDate: patient.dateOfBirth ? day(patient.dateOfBirth) : undefined,
    managingOrganization: ref(hospital.id),
  });
  if (doctor) {
    add("Practitioner", doctor.id, {
      identifier: listOrNone([
        ...(doctor.registrationNo ? [{ type: { coding: [{ system: `${THO}/v2-0203`, code: "MD", display: "Medical License number" }] }, value: doctor.registrationNo }] : []),
        ...(doctor.hprId ? [{ type: { text: "Healthcare Professionals Registry ID (as entered by the hospital)" }, value: doctor.hprId }] : []),
      ]),
      name: [{ text: clean(doctor.name) }],
    });
  }
  add("Organization", hospital.id, {
    identifier: listOrNone([
      ...(hospital.hfrId ? [{ type: { text: "Health Facility Registry ID (as entered by the hospital)" }, value: hospital.hfrId }] : []),
      ...(hospital.registrationNo ? [{ type: { text: "Hospital registration number" }, value: hospital.registrationNo }] : []),
    ]),
    name: clean(hospital.name),
    address: hospital.address ? [{ line: [clean(hospital.address.line1)], city: clean(hospital.address.city), state: clean(hospital.address.state), postalCode: hospital.address.pincode, country: "IN" }] : undefined,
  });
  add("Encounter", visit.id, {
    status: ENCOUNTER_STATUS[visit.status] ?? "unknown",
    class: visit.channel === "TELE" ? { system: `${THO}/v3-ActCode`, code: "VR", display: "virtual" } : { system: `${THO}/v3-ActCode`, code: "AMB", display: "ambulatory" },
    subject,
    participant: doctor ? [{ individual: ref(doctor.id) }] : undefined,
    period: { start: c.startedAt.toISOString(), end: c.completedAt?.toISOString() },
    serviceProvider: ref(hospital.id),
  });
  // Free text only: the coded diagnoses and medicines of the record are not put into this file yet, so no coding is claimed.
  if (diagnosis) add("Condition", conditionId, { category: [{ coding: [{ system: `${THO}/condition-category`, code: "encounter-diagnosis", display: "Encounter Diagnosis" }] }], code: { text: diagnosis }, subject, encounter });
  for (const x of vitals) add("Observation", x.id, x.fields);
  for (const i of c.items) {
    const text = dosage(i);
    add("MedicationRequest", i.id, {
      status: signed ? "active" : "draft", intent: "order", medicationCodeableConcept: { text: clean(i.name) }, subject, encounter,
      authoredOn: c.completedAt?.toISOString(), requester: doctor ? ref(doctor.id) : undefined,
      dosageInstruction: text ? [{ text }] : undefined, dispenseRequest: { quantity: { value: i.quantity } },
    });
  }

  const id = randomUUID();
  return { resourceType: "Bundle", id, identifier: { system: "urn:ietf:rfc:3986", value: `urn:uuid:${id}` }, type: "document", timestamp: now.toISOString(), entry };
}
