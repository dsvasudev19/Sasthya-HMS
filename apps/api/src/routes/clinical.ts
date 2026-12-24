import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { consultationCompleteInput, consultationInput, labOrderInput, vitalsEntryInput } from "@hms/contracts";
import { randomBytes } from "node:crypto";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { visitOrderCare } from "../care";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { createLabOrder } from "../lab";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard } from "../guards";
import { noteView } from "../patients";
import { requireAnswers, runCheck, snapshot } from "../safety";
import { once } from "../idempotency";
import { httpError, prefixOf } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const consultInclude = { items: true, overrides: { where: { stage: "PRESCRIBE" as const }, orderBy: { createdAt: "asc" as const } }, labOrders: { include: { items: { orderBy: { testName: "asc" as const } }, versions: { orderBy: { version: "asc" as const } }, invoice: { select: { id: true, invoiceNo: true, status: true } } } } } as const;

async function loadAppointment(tx: TenantTx, id: string, branchIds: string[]) {
  const a = await tx.appointment.findFirst({ where: { id, branchId: { in: branchIds } }, include: { patient: true, doctor: { select: { id: true, fullName: true } }, invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } } } });
  if (!a) throw httpError(404, "Appointment not found");
  return a;
}

/** The consultation can be edited while the patient is checked in or in the room, and until it is completed. */
function assertEditable(status: string, completedAt: Date | null | undefined) {
  if (!["CHECKED_IN", "IN_PROGRESS"].includes(status)) throw httpError(409, "The patient must be checked in");
  if (completedAt) throw httpError(409, "This consultation is already completed");
}

/** Holds the consultation still, so that the lines being checked are the lines being signed. */
const lockConsultation = (tx: TenantTx, appointmentId: string) => tx.$queryRaw`SELECT id FROM hms.consultations WHERE appointment_id = ${appointmentId}::uuid FOR UPDATE`;

async function ensureConsultation(tx: TenantTx, tenantId: string, a: { id: string; patientId: string; status: string }, doctorId?: string) {
  const existing = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: a.id } } });
  if (existing) return existing;
  return tx.consultation.create({ data: { tenantId, appointmentId: a.id, patientId: a.patientId, doctorId } });
}

export default async function clinicalRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/appointments/:id/consultation", { preHandler: staffGuard("clinical:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const appointment = await loadAppointment(tx, id, req.access!.branchIds);
      const consultation = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId: staff(req).tid, appointmentId: id } }, include: consultInclude });
      const history = await tx.consultation.findMany({
        where: { patientId: appointment.patientId, completedAt: { not: null }, NOT: { appointmentId: id } },
        include: { items: true }, orderBy: { completedAt: "desc" }, take: 5,
      });
      if (consultation || history.length) await noteView(tx, req, "consultation.view", "patient", appointment.patientId, { appointmentId: id });
      return { appointment, consultation, history };
    });
  });

  app.put("/appointments/:id/consultation", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = consultationInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
      await lockConsultation(tx, id);
      const current = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
      assertEditable(appt.status, current?.completedAt);
      const c = current ?? (await ensureConsultation(tx, tenantId, appt, staff(req).sub));
      await tx.consultation.update({
        where: { id: c.id },
        data: {
          doctorId: staff(req).sub,
          complaints: input.complaints,
          vitals: input.vitals ? { ...((c.vitals as object | null) ?? {}), ...input.vitals } : undefined,
          ...(input.vitals && Object.entries(input.vitals).some(([k, v]) => v !== undefined && (c.vitals as Record<string, unknown> | null)?.[k] !== v) ? { vitalsAt: new Date(), vitalsBy: staff(req).sub } : {}),
          diagnosis: input.diagnosis,
          advice: input.advice,
          followUpOn: input.followUpOn === undefined ? undefined : input.followUpOn ? new Date(`${input.followUpOn}T00:00:00Z`) : null,
        },
      });
      if (input.items) {
        const ids = input.items.map((i) => i.medicineId).filter(Boolean) as string[];
        const meds = ids.length ? await tx.medicine.findMany({ where: { id: { in: ids } } }) : [];
        if (new Set(ids).size !== meds.length) throw httpError(404, "Medicine not found");
        await tx.prescriptionItem.deleteMany({ where: { consultationId: c.id } });
        await tx.prescriptionItem.createMany({ data: input.items.map((i) => ({ tenantId, consultationId: c.id, ...i })) });
      }
      if (appt.status === "CHECKED_IN") await tx.appointment.update({ where: { id }, data: { status: "IN_PROGRESS" } });
      return tx.consultation.findUniqueOrThrow({ where: { id: c.id }, include: consultInclude });
    });
  });

  // Nurses record vitals before the doctor sees the patient. A phone without a connection sends them later, with the time they were taken: they never
  // replace newer ones unless the nurse has looked at both and says so.
  app.put("/appointments/:id/vitals", { config: { care: "always" }, preHandler: staffGuard("vitals:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { recordedAt: at, replaceNewer, ...vitals } = vitalsEntryInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const find = (cid: string) => tx.consultation.findUniqueOrThrow({ where: { id: cid }, include: consultInclude });
      return onceFromPhone(tx, req, "VISIT_VITALS", { recordedAt: at }, async () => {
        const taken = recordedAt(at) ?? new Date();
        const appt = await loadAppointment(tx, id, req.access!.branchIds);
        await ensureConsultation(tx, tenantId, appt);
        await lockConsultation(tx, id);
        const c = await tx.consultation.findUniqueOrThrow({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
        assertEditable(appt.status, c.completedAt);
        const older = at && c.vitalsAt && c.vitalsAt > taken;
        const clash = older ? Object.keys(vitals).filter((k) => (c.vitals as Record<string, unknown> | null)?.[k] !== undefined && (c.vitals as Record<string, unknown>)[k] !== vitals[k as keyof typeof vitals]) : [];
        if (clash.length && !replaceNewer) throw httpError(409, "Newer vitals were saved for this visit while your phone was offline. Yours were not saved over them.", { code: "NEWER_READINGS", saved: c.vitals, savedAt: c.vitalsAt, yours: vitals, yoursAt: taken });
        return tx.consultation.update({ where: { id: c.id }, data: { vitals: { ...((c.vitals as object | null) ?? {}), ...vitals }, vitalsAt: older && !replaceNewer ? c.vitalsAt : taken, vitalsBy: staff(req).sub }, include: consultInclude });
      }, find);
    });
  });

  app.post("/appointments/:id/consultation/complete", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { overrides } = consultationCompleteInput.parse(req.body ?? {});
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await loadAppointment(tx, id, req.access!.branchIds);
      await lockConsultation(tx, id);
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
      const c = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } }, include: { items: { include: { medicine: true } } } });
      if (!c) throw httpError(400, "Record the consultation first");
      assertEditable(appt.status, c.completedAt);
      if (!c.diagnosis?.trim()) throw httpError(400, "Add a diagnosis before completing the visit");
      // The prescription is compared with what is on record now, whatever the screen showed earlier. No answer to an alert, no signature.
      const safety = await runCheck(tx, { stage: "PRESCRIBE", patientId: appt.patientId, consultationId: c.id, lines: c.items });
      const answered = requireAnswers(safety, overrides, "sign");
      if (answered.length) {
        await tx.safetyOverride.createMany({ data: answered.map((r) => ({ ...r, tenantId, stage: "PRESCRIBE", patientId: appt.patientId, consultationId: c.id, createdBy: staff(req).sub })) });
        await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "safety.prescribe_override", entity: "consultation", entityId: c.id, meta: { alerts: answered.length, stops: answered.filter((r) => r.level === "STOP").length } } });
      }
      // The name and registration number on the paper are those of the person who signs it, whoever wrote the draft.
      if (c.doctorId && c.doctorId !== staff(req).sub) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "consultation.sign_for", entity: "consultation", entityId: c.id, meta: { draftedBy: c.doctorId } } });
      // Signing off numbers the prescription and gives it a code anyone can verify. After this the record cannot be edited.
      const year = istYear();
      const branch = req.access!.allowed.find((b) => b.id === appt.branchId)!;
      const rxNo = `RX-${branch.code}-${year}-${String(await nextSeq(tx, tenantId, `rx:${year}`)).padStart(5, "0")}`;
      await tx.consultation.update({ where: { id: c.id }, data: { doctorId: staff(req).sub, completedAt: new Date(), safetyCheck: snapshot(safety), rxNo, rxCode: randomBytes(6).toString("hex").toUpperCase() } });
      await tx.appointment.update({ where: { id }, data: { status: "COMPLETED" } });
      return tx.consultation.findUniqueOrThrow({ where: { id: c.id }, include: consultInclude });
    });
  });

  // Doctors order tests during the visit; the bill is created at once.
  app.post("/appointments/:id/lab-orders", { config: { care: visitOrderCare }, preHandler: [featureGate(db, "lab"), staffGuard("lab:order")] }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { testIds, sampleBarcode, clinicalNotes } = labOrderInput.parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = await prefixOf(db, tenantId);
    return once(db, req, reply, 201, async (tx) => {
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
      const c = await ensureConsultation(tx, tenantId, appt, staff(req).sub);
      assertEditable(appt.status, c.completedAt);
      return createLabOrder(tx, { tenantId, prefix, branch: { id: appt.branchId, code: req.access!.allowed.find((b) => b.id === appt.branchId)!.code }, patientId: appt.patientId, consultationId: c.id, testIds, sampleBarcode, clinicalNotes, orderedBy: staff(req).sub });
    });
  });

  app.get("/patients/:id/consultations", { preHandler: staffGuard("clinical:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id }, select: { id: true } }))) throw httpError(404, "Patient not found");
      await noteView(tx, req, "consultation.view", "patient", id);
      return tx.consultation.findMany({ where: { patientId: id }, include: { items: true, doctor: { select: { fullName: true } } }, orderBy: { createdAt: "desc" }, take: 30 });
    });
  });
}
