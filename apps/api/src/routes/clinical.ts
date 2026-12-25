import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { consultationAmendInput, consultationCompleteInput, consultationInput, labOrderInput, vitalsEntryInput } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { holdVisit } from "../locks";
import { visitOrderCare } from "../care";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { createLabOrder } from "../lab";
import { featureGate } from "../gates";
import { istYear, staff, staffGuard } from "../guards";
import { noteView } from "../patients";
import { IN_ORDER, runningMedicines } from "../safety";
import { once } from "../idempotency";
import { httpError, prefixOf } from "../util";
import { assertEditable, ensureConsultation, loadAppointment, saveVitals } from "../vitals";
import { amendNote, readNote, saveDraft, signNote } from "../visitNote";

const idParam = z.object({ id: z.string().uuid() });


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
      // Which of the hospital's own fields to open first: those of the person writing, or else of the doctor of the visit.
      const profiles = await tx.doctorProfile.findMany({ where: { identityId: { in: [staff(req).sub, appointment.doctorId].filter((x): x is string => !!x) } }, select: { identityId: true, specialty: true } });
      const specialty = (profiles.find((p) => p.identityId === staff(req).sub) ?? profiles[0])?.specialty ?? null;
      return { appointment, consultation, history, running, nextVisit, specialty };
    });
  });

  // The screen saves by itself while the doctor types, sending only what changed. A save that started from an older draft is refused with what is there now.
  app.put("/appointments/:id/consultation", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = consultationInput.parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      await holdVisit(tx, id);
      const appt = await loadAppointment(tx, id, req.access!.branchIds);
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
      return onceFromPhone(tx, req, "VISIT_VITALS", { recordedAt: at }, () => saveVitals(tx, { tenantId, visitId: id, branchIds: req.access!.branchIds, vitals, at, replaceNewer, by: staff(req).sub }), find);
    });
  });

  app.post("/appointments/:id/consultation/complete", { config: { care: "always" }, preHandler: staffGuard("clinical:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { overrides, expectedRev } = consultationCompleteInput.parse(req.body ?? {});
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      await holdVisit(tx, id);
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
      await holdVisit(tx, id);
      await loadAppointment(tx, id, req.access!.branchIds);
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
