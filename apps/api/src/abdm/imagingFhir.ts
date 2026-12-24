import { randomUUID } from "node:crypto";
import type { ImagingFile, ImagingOrder, ImagingReport, Patient } from "@hms/db";

const ref = (id: string) => ({ reference: `urn:uuid:${id}` });
const DCM = "http://dicom.nema.org/resources/ontology/DCM", THO = "http://terminology.hl7.org/CodeSystem";

/**
 * One released scan report as an HL7 FHIR R4 collection: DiagnosticReport (https://hl7.org/fhir/R4/diagnosticreport.html) with the ImagingStudy it was made
 * from (https://hl7.org/fhir/R4/imagingstudy.html) when images are attached. The scan is named in words: the hospital's list holds no LOINC or SNOMED codes.
 * It has not been validated against the NRCeS profiles and does not claim them.
 */
export function buildImagingBundle(d: { hospital: { id: string; name: string }; patient: Patient; order: ImagingOrder; report: ImagingReport; issuer: { id: string; fullName: string | null } | null; images: ImagingFile[] }, now = new Date()) {
  const { hospital, patient, order: o, report: r, issuer, images } = d;
  const entry: { fullUrl: string; resource: Record<string, unknown> }[] = [];
  const add = (resourceType: string, id: string, fields: object) => { entry.push({ fullUrl: `urn:uuid:${id}`, resource: { resourceType, id, ...fields } }); return ref(id); };
  const subject = { ...ref(patient.id), display: patient.fullName }, accession = { type: { coding: [{ system: `${THO}/v2-0203`, code: "ACSN", display: "Accession ID" }] }, value: o.accessionNo };
  add("Organization", hospital.id, { name: hospital.name });
  add("Patient", patient.id, { identifier: [{ type: { coding: [{ system: `${THO}/v2-0203`, code: "MR", display: "Medical record number" }] }, value: patient.patientNo }], name: [{ text: patient.fullName }], gender: patient.gender?.toLowerCase(), birthDate: patient.dateOfBirth?.toISOString().slice(0, 10) });
  if (issuer?.fullName) add("Practitioner", issuer.id, { name: [{ text: issuer.fullName }] });
  let study: string | null = null;
  if (images.length) {
    study = randomUUID();
    const series = [...new Set(images.map((i) => i.seriesUid!))];
    add("ImagingStudy", study, {
      identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${images[0]!.studyUid}` }, accession], status: "available", subject, started: o.performedAt?.toISOString(), numberOfSeries: series.length, numberOfInstances: images.length, description: o.studyName,
      series: series.map((uid) => { const own = images.filter((i) => i.seriesUid === uid); return { uid, number: own[0]!.seriesNo ?? undefined, modality: { system: DCM, code: own[0]!.modality ?? o.modality }, description: own[0]!.seriesText ?? undefined, numberOfInstances: own.length, instance: own.map((i) => ({ uid: i.sopUid, sopClass: { system: "urn:ietf:rfc:3986", code: `urn:oid:${i.sopClass}` }, number: i.instanceNo ?? undefined })) }; }),
    });
  }
  add("DiagnosticReport", r.id, {
    identifier: [accession], status: (r.reportVersion ?? 1) > 1 ? "amended" : "final", category: [{ coding: [{ system: `${THO}/v2-0074`, code: "RAD", display: "Radiology" }] }], code: { text: o.studyName }, subject,
    effectiveDateTime: o.performedAt?.toISOString(), issued: r.createdAt.toISOString(), performer: [ref(hospital.id)], resultsInterpreter: issuer?.fullName ? [ref(issuer.id)] : undefined, imagingStudy: study ? [ref(study)] : undefined, conclusion: r.impression,
    text: { status: "generated", div: `<div xmlns="http://www.w3.org/1999/xhtml">${[["Findings", r.findings], ["Impression", r.impression]].map(([k, v]) => `<p><b>${k}</b><br/>${v!.replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD]/g, "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\r?\n/g, "<br/>")}</p>`).join("")}</div>` },
  });
  return { resourceType: "Bundle", id: randomUUID(), type: "collection", timestamp: now.toISOString(), entry };
}
