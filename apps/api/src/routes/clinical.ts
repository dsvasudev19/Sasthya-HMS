import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { consultationAmendInput, consultationCompleteInput, consultationInput, labOrderInput, vitalsEntryInput } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { visitOrderCare } from "../care";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { createLabOrder } from "../lab";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard } from "../guards";
import { noteView } from "../patients";
import { IN_ORDER, runningMedicines } from "../safety";
import { once } from "../idempotency";
import { httpError, prefixOf } from "../util";
import { amendNote, assertPressure, readNote, saveDraft, signNote } from "../visitNote";

const idParam = z.object({ id: z.string().uuid() });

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
      const mine = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId: staff(req).tid, appointmentId: id } }, select: { id: true } });
      const consultation = mine && (await readNote(tx, mine.id));
      const past = await tx.consultation.findMany({
        where: { patientId: appointment.patientId, completedAt: { not: null }, NOT: { appointmentId: id } },
        include: { items: { orderBy: IN_ORDER, include: { medicine: { select: { form: true, unitLabel: true, active: true } } } }, doctor: { select: { fullName: true } } }, orderBy: { completedAt: "desc" }, take: 5,
      });
      const history = past.map(({ doctor, ...c }) => ({ ...c, doctorName: doctor?.fullName ?? null, items: c.items.map(({ medicine, ...i }) => ({ ...i, form: medicine?.form ?? null, unitLabel: medicine?.unitLabel ?? null, medicineId: medicine?.active === false ? null : i.medicineId })) }));
      const running = (await runningMedicines(tx, appointment.patientId, mine?.id)).map(({ medicine: _m, ...i }) => i);
      const nextVisit = await tx.appointment.findFirst({ where: { patientId: appointment.patientId, status: "SCHEDULED", scheduledAt: { gt: new Date() }, NOT: { id } }, orderBy: { scheduledAt: "asc" }, select: { id: true, scheduledAt: true, doctor: { select: { fullName: true } } } });
      if (consultation || history.length) await noteView(tx, req, "consultation.view", "patient", appointment.patientId, { appointmentId: id });
      return { appointment, consultation, history, running, nextVisit };
    });
  });

  // The screen saves by itself while the doctor types, sending only what changed. A save that started from an older draft is refused with what is there now.
  app.put("/appointments/:id/consultation", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = consultationInput.parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
      await lockConsultation(tx, id);
      const current = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
      assertEditable(appt.status, current?.completedAt);
      const c = current ?? (await ensureConsultation(tx, tenantId, appt, by));
      await saveDraft(tx, { tenantId, id: c.id, by, input });
      if (appt.status === "CHECKED_IN") await tx.appointment.update({ where: { id }, data: { status: "IN_PROGRESS" } });
      return readNote(tx, c.id);
    });
  });

  // Nurses record vitals before the doctor sees the patient. A phone without a connection sends them later, with the time they were taken: they never
  // replace newer ones unless the nurse has looked at both and says so.
  app.put("/appointments/:id/vitals", { config: { care: "always" }, preHandler: staffGuard("vitals:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { recordedAt: at, replaceNewer, ...vitals } = vitalsEntryInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const find = (cid: string) => readNote(tx, cid);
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
        const u = await tx.consultation.update({ where: { id: c.id }, data: { vitals: { ...((c.vitals as object | null) ?? {}), ...vitals }, vitalsAt: older && !replaceNewer ? c.vitalsAt : taken, vitalsBy: staff(req).sub } });
        assertPressure(u.vitals);
        return readNote(tx, c.id);
      }, find);
    });
  });

  app.post("/appointments/:id/consultation/complete", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { overrides, expectedRev } = consultationCompleteInput.parse(req.body ?? {});
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      await loadAppointment(tx, id, req.access!.branchIds);
      await lockConsultation(tx, id);
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
      const c = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
      if (!c) throw httpError(400, "Record the consultation first");
      assertEditable(appt.status, c.completedAt);
      const rxNo = async () => { const year = istYear(); return `RX-${req.access!.allowed.find((b) => b.id === appt.branchId)!.code}-${year}-${String(await nextSeq(tx, tenantId, `rx:${year}`)).padStart(5, "0")}`; };
      await signNote(tx, { tenantId, id: c.id, patientId: appt.patientId, by, overrides, expectedRev, rxNo });
      await tx.appointment.update({ where: { id }, data: { status: "COMPLETED" } });
      await tx.teleSession.updateMany({ where: { appointmentId: id, status: "LIVE" }, data: { status: "ENDED", endedAt: new Date() } }); // a signed visit has no call left open
      return readNote(tx, c.id);
    });
  });

  // A signed note is corrected, never rewritten: the doctor who signed it says why, and the version before stays readable.
  app.post("/appointments/:id/consultation/amend", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = consultationAmendInput.parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      await loadAppointment(tx, id, req.access!.branchIds);
      await lockConsultation(tx, id);
      const c = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } }, select: { id: true } });
      if (!c) throw httpError(404, "There is no note for this visit");
      await amendNote(tx, { tenantId, id: c.id, by, input });
      return readNote(tx, c.id);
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
      return tx.consultation.findMany({ where: { patientId: id }, include: { items: { orderBy: IN_ORDER }, doctor: { select: { fullName: true } } }, orderBy: { createdAt: "desc" }, take: 30 });
    });
  });
}
