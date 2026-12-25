import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { clinicalProfileInput } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { recordAbha } from "../abha";
import { hasPermission } from "../authz";
import { staff, staffGuard } from "../guards";
import { IN_ORDER, setAllergies } from "../safety";
import { amendmentsOf } from "../labReport";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });

/** A patient's whole story in one place: visits, prescriptions, vitals over time, lab results, medicines bought and every file. */
type Recorded = { id: string; code: string | null; system: string | null; text: string; certainty: string; recordedAt: Date; admission: { admissionNo: string } | null; erVisit: { arrivalNo: string } | null };
/** What this patient has been diagnosed with, each once, newest first. The same code, or the same words where there is no code, is the same problem; the last word on it counts. */
function problemList(rows: Recorded[]) {
  const by = new Map<string, Recorded[]>();
  for (const r of rows) { const k = r.code ? `${r.system}|${r.code}` : r.text.trim().toLowerCase(); by.set(k, [...(by.get(k) ?? []), r]); }
  return [...by.values()].filter((l) => l[0]!.certainty !== "RULED_OUT").map((l) => ({ code: l[0]!.code, system: l[0]!.system, text: l[0]!.text, certainty: l[0]!.certainty, first: l.at(-1)!.recordedAt, last: l[0]!.recordedAt, times: l.length, where: l[0]!.admission?.admissionNo ?? l[0]!.erVisit?.arrivalNo ?? "Visit" }));
}

export default async function historyRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/patients/:id/history", { preHandler: staffGuard("clinical:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { exclude } = z.object({ exclude: z.string().uuid().optional() }).parse(req.query); // the visit being written now
    const tenantId = staff(req).tid;
    const withDocs = hasPermission(req, "documents:read");
    const data = await withTenant(db, tenantId, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id, mergedIntoId: null } });
      if (!patient) throw httpError(404, "Patient not found");
      const consultations = await tx.consultation.findMany({
        where: { patientId: id, ...(exclude ? { NOT: { appointmentId: exclude } } : {}) },
        include: { items: { orderBy: IN_ORDER }, amendments: { orderBy: { version: "asc" } }, appointment: { select: { channel: true, scheduledAt: true, branch: { select: { name: true } } } } },
        orderBy: { createdAt: "desc" }, take: 60,
      });
      const labs = await tx.labOrder.findMany({ where: { patientId: id, status: { not: "CANCELLED" } }, include: { items: { orderBy: { testName: "asc" } }, versions: { orderBy: { version: "asc" } }, revisions: { orderBy: { revision: "asc" } } }, orderBy: { createdAt: "desc" }, take: 40 });
      const scans = await tx.imagingOrder.findMany({ where: { patientId: id, status: { not: "CANCELLED" } }, include: { reports: { where: { reportVersion: { not: null } }, orderBy: { revision: "desc" }, take: 1 }, _count: { select: { files: { where: { removedAt: null } } } } }, orderBy: { createdAt: "desc" }, take: 40 });
      const diagnoses = await tx.diagnosis.findMany({ where: { patientId: id, endedAt: null }, include: { admission: { select: { admissionNo: true } }, erVisit: { select: { arrivalNo: true } } }, orderBy: { recordedAt: "desc" }, take: 300 });
      const dispenses = await tx.dispense.findMany({ where: { patientId: id, voidedAt: null }, include: { lines: true }, orderBy: { createdAt: "desc" }, take: 30 });
      const meds = dispenses.length ? await tx.medicine.findMany({ where: { id: { in: [...new Set(dispenses.flatMap((d) => d.lines.map((l) => l.medicineId)))] } }, select: { id: true, name: true, strength: true } }) : [];
      const docs = withDocs ? await tx.patientDocument.findMany({ where: { patientId: id, removedAt: null }, select: { id: true, kind: true, title: true, fileName: true, mimeType: true, sizeBytes: true, appointmentId: true, fromPatient: true, createdAt: true, uploadedBy: true }, orderBy: { createdAt: "desc" }, take: 100 }) : [];
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "history.view", entity: "patient", entityId: id } });
      // From other hospitals, under a consent that still stands. Marked as such everywhere, and never mixed into our own notes.
      const outside = await tx.abdmExternalRecord.findMany({ where: { patientId: id, erasedAt: null, eraseAt: { gt: new Date() } }, orderBy: { receivedAt: "desc" }, take: 100, select: { id: true, hiType: true, title: true, recordDate: true, sourceName: true, sourceId: true, receivedAt: true, eraseAt: true } });
      return { patient, consultations, labs, scans, diagnoses, dispenses, meds, docs, outside };
    });
    const people = new Map((await db.identity.findMany({ where: { id: { in: [...new Set([...data.consultations.map((c) => c.doctorId), ...data.docs.map((d) => d.uploadedBy), ...data.consultations.flatMap((c) => c.amendments.map((a) => a.amendedBy))].filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

    type Event = { type: "VISIT" | "LAB" | "IMAGING" | "DISPENSE" | "DOCUMENT" | "EXTERNAL"; at: Date; [k: string]: unknown };
    const events: Event[] = [
      ...data.consultations.map((c): Event => ({
        type: "VISIT", at: c.completedAt ?? c.createdAt, id: c.id, appointmentId: c.appointmentId, completed: !!c.completedAt, channel: c.appointment.channel, branch: c.appointment.branch.name,
        doctor: c.doctorId ? people.get(c.doctorId) ?? null : null, complaints: c.complaints, findings: c.findings, extra: c.extra, diagnosis: c.diagnosis, advice: c.advice, vitals: c.vitals, followUpOn: c.followUpOn, rxNo: c.rxNo, version: c.noteVersion, amendments: c.amendments.map((a) => ({ version: a.version, at: a.amendedAt, by: people.get(a.amendedBy) ?? null, reason: a.reason, changed: a.changed, before: a.before })),
        items: c.items.map((i) => ({ name: i.name, dose: i.dose, frequency: i.frequency, durationDays: i.durationDays, instructions: i.instructions, quantity: i.quantity })),
      })),
      ...data.labs.map((o): Event => ({ type: "LAB", at: o.releasedAt ?? o.createdAt, id: o.id, orderNo: o.orderNo, status: o.status, version: o.reportVersion, amendments: amendmentsOf(o).map((a) => ({ version: a.version, at: a.at, reason: a.reason, changes: a.changes.map((c) => ({ testName: c.testName, from: c.from, to: c.to })) })), items: o.items.map((i) => ({ id: i.id, testName: i.testName, result: i.resultText ?? (i.resultValue === null ? null : String(i.resultValue)), unit: i.unit, refRange: i.refRange, flag: i.flag })) })),
      ...data.scans.map((o): Event => ({ type: "IMAGING", at: o.releasedAt ?? o.performedAt ?? o.createdAt, id: o.id, accessionNo: o.accessionNo, study: o.studyName, modality: o.modality, status: o.status, version: o.reportVersion, impression: o.reports[0]?.impression ?? null, critical: o.reports[0]?.critical ?? false, images: o._count.files })),
      ...data.dispenses.map((d): Event => ({ type: "DISPENSE", at: d.createdAt, id: d.id, items: d.lines.map((l) => { const m = data.meds.find((x) => x.id === l.medicineId); return { name: m ? `${m.name}${m.strength ? ` ${m.strength}` : ""}` : "Medicine", qty: l.qty }; }) })),
      ...data.docs.map((d): Event => ({ type: "DOCUMENT", at: d.createdAt, ...d, uploadedByName: people.get(d.uploadedBy) ?? null })),
      ...data.outside.map((o): Event => ({ type: "EXTERNAL", at: o.recordDate ?? o.receivedAt, id: o.id, title: o.title, hiType: o.hiType, source: o.sourceName ?? o.sourceId, receivedAt: o.receivedAt, eraseAt: o.eraseAt })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());

    // Numbers worth charting across visits, oldest first.
    const vitals = data.consultations
      .filter((c) => c.vitals && typeof c.vitals === "object")
      .map((c) => ({ at: c.createdAt, ...(c.vitals as Record<string, number>) }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());

    const p = data.patient;
    return {
      patient: { id: p.id, fullName: p.fullName, patientNo: p.patientNo, gender: p.gender, dateOfBirth: p.dateOfBirth, dobEstimated: p.dobEstimated, phone: p.phone, bloodGroup: p.bloodGroup, allergies: p.allergies, allergyStatus: p.allergyStatus, chronicConditions: p.chronicConditions, clinicalNotes: p.clinicalNotes, abhaNumber: p.abhaNumber, abhaAddress: p.abhaAddress, abhaStatus: p.abhaStatus, abhaCapturedAt: p.abhaCapturedAt },
      events, vitals, problems: problemList(data.diagnoses),
      counts: { visits: data.consultations.filter((c) => c.completedAt).length, labs: data.labs.length, documents: data.docs.length },
    };
  });

  app.put("/patients/:id/clinical-profile", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { allergies, abhaNumber, abhaAddress, ...input } = clinicalProfileInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const current = await tx.patient.findFirst({ where: { id, mergedIntoId: null }, select: { allergyStatus: true } });
      if (!current) throw httpError(404, "Patient not found");
      // An empty list from this form means nothing is listed. It is not someone confirming that there are none.
      if (allergies) await setAllergies(tx, { tenantId, patientId: id, by: staff(req).sub, status: current.allergyStatus === "NONE_KNOWN" ? "NONE_KNOWN" : "NOT_RECORDED", entries: allergies.map((text) => ({ text })) });
      await recordAbha(tx, { tenantId, actorId: staff(req).sub, patientId: id, abhaNumber, abhaAddress, source: "clinical_profile" });
      const p = await tx.patient.update({ where: { id }, data: input, select: { id: true, bloodGroup: true, allergies: true, allergyStatus: true, chronicConditions: true, clinicalNotes: true, abhaNumber: true, abhaAddress: true, abhaStatus: true, abhaCapturedAt: true } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "clinical_profile.update", entity: "patient", entityId: id } });
      return p;
    });
  });
}
