import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient } from "@hms/db";
import { notifyPatient } from "@hms/db/push";
import { featureGate, featuresOf, tenantInfo } from "../gates";
import { patient, patientGuard, staff, staffGuard } from "../guards";
import { eachHospital, mayOpen, mySelf, patientWrites } from "../patientAccess";
import { pageOf, pageParams, searchParam } from "../paging";
import { IN_ORDER } from "../safety";
import { httpError } from "../util";

const at = z.object({ tenantId: z.string().uuid() });
const both = at.extend({ id: z.string().uuid() });
const MAX_OPEN = 5;
const STATUSES = ["REQUESTED", "READY", "DECLINED", "COLLECTED", "CANCELLED"] as const;
type OrderItem = { name: string; dose: string | null; frequency: string | null; durationDays: number | null };

/** Hospital stays and medicine orders in the patient app, and the pharmacy's side of the orders. */
export default async function patientHospitalRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const writes = [patientGuard, patientWrites(db)];
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  app.get("/patient/admissions", { preHandler: patientGuard }, async (req) => {
    const q = z.object({ patientId: z.string().uuid().optional() }).parse(req.query);
    const lists = await eachHospital(db, req, q, async (tx, h) => {
      const rows = await tx.admission.findMany({ where: { patientId: { in: h.ids } }, include: { bed: { include: { ward: { select: { name: true } } } } }, orderBy: { admittedAt: "desc" }, take: 50 });
      return rows.map((a) => ({
        id: a.id, admissionNo: a.admissionNo, status: a.status, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt, expectedDischargeOn: a.expectedDischargeOn, reason: a.reason, doctorId: a.doctorId,
        ward: a.status === "ADMITTED" && a.bed ? `${a.bed.ward.name}, ${a.bed.code}` : null,
        // What the doctor wrote for the patient to take home; the ward's working notes stay with the hospital.
        summary: a.status === "DISCHARGED" ? a.summary : null, invoiceId: a.invoiceId,
        hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(a.patientId),
      }));
    });
    const all = lists.flat().sort((a, b) => +b.admittedAt - +a.admittedAt);
    const who = await names(all.map((a) => a.doctorId));
    return all.map(({ doctorId, ...a }) => ({ ...a, doctor: who.get(doctorId) ?? null }));
  });

  // ── medicines to be kept ready ──
  app.get("/patient/pharmacy-orders", { preHandler: patientGuard }, async (req) => {
    const lists = await eachHospital(db, req, {}, async (tx, h) => {
      const rows = await tx.pharmacyOrder.findMany({ where: { patientId: { in: h.ids } }, orderBy: { createdAt: "desc" }, take: 50 });
      return rows.map((o) => ({ id: o.id, consultationId: o.consultationId, items: o.items as unknown as OrderItem[], note: o.note, status: o.status, answer: o.answer, createdAt: o.createdAt, hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(o.patientId) }));
    });
    return lists.flat().sort((a, b) => +b.createdAt - +a.createdAt);
  });

  app.post("/patient/pharmacy-orders/:tenantId", { config: { care: "open", rateLimit: { max: 20, timeWindow: "1 minute" } }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = at.parse(req.params);
    const input = z.object({ consultationId: z.string().uuid(), itemIds: z.array(z.string().uuid()).min(1).max(30), note: z.string().trim().max(300).optional() }).parse(req.body);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    if (!["ACTIVE", "TRIAL"].includes(self.tenant.status) || !featuresOf(await tenantInfo(db, tenantId)).includes("pharmacy")) throw httpError(409, "This hospital does not take medicine orders through the app.", { code: "NO_PHARMACY" });
    const made = await withTenant(db, tenantId, async (tx) => {
      const c = await tx.consultation.findFirst({ where: { id: input.consultationId, completedAt: { not: null } }, include: { items: { orderBy: IN_ORDER } } });
      if (!c || !(await mayOpen(tx, me, self.patientId, c.patientId))) throw httpError(404, "Prescription not found");
      const items = c.items.filter((i) => input.itemIds.includes(i.id)).map((i) => ({ name: i.name, dose: i.dose, frequency: i.frequency, durationDays: i.durationDays }));
      if (!items.length) throw httpError(400, "Choose the medicines you need");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`rx-order:${c.patientId}`}, 0))`;
      const open = await tx.pharmacyOrder.findMany({ where: { patientId: c.patientId, status: { in: ["REQUESTED", "READY"] } }, select: { consultationId: true } });
      if (open.some((o) => o.consultationId === c.id)) throw httpError(409, "There is already an order for this prescription", { code: "ALREADY_ORDERED" });
      if (open.length >= MAX_OPEN) throw httpError(409, "There are several orders waiting. Collect or cancel one first.", { code: "TOO_MANY_ORDERS" });
      return tx.pharmacyOrder.create({ data: { tenantId, patientId: c.patientId, consultationId: c.id, identityId: me, items, note: input.note || null } });
    });
    return reply.code(201).send({ id: made.id, status: made.status });
  });

  app.post("/patient/pharmacy-orders/:tenantId/:id/cancel", { config: { care: "open", rateLimit: { max: 20, timeWindow: "1 minute" } }, preHandler: writes }, async (req) => {
    const { tenantId, id } = both.parse(req.params);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      const o = await tx.pharmacyOrder.findFirst({ where: { id } });
      if (!o || !(await mayOpen(tx, me, self.patientId, o.patientId))) throw httpError(404, "Order not found");
      const done = await tx.pharmacyOrder.updateMany({ where: { id, status: { in: ["REQUESTED", "READY"] } }, data: { status: "CANCELLED" } });
      if (done.count !== 1) throw httpError(409, "This order is already closed");
      return { id, status: "CANCELLED" };
    });
  });

  // ── the pharmacy's side ──
  const gate = featureGate(db, "pharmacy");
  app.get("/pharmacy/patient-orders", { preHandler: [gate, staffGuard("pharmacy:read")] }, async (req) => {
    const q = z.object({ ...pageParams, q: searchParam, status: z.enum(STATUSES).optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { patient: { OR: [{ fullName: { contains: q.q, mode: "insensitive" as const } }, { patientNo: { contains: q.q, mode: "insensitive" as const } }, { phone: { contains: q.q } }] } } : {}) };
      const [rows, total, waiting] = await Promise.all([
        tx.pharmacyOrder.findMany({ where, include: { patient: { select: { fullName: true, patientNo: true, phone: true } } }, orderBy: { createdAt: "desc" }, ...pageOf(q) }),
        tx.pharmacyOrder.count({ where }),
        tx.pharmacyOrder.count({ where: { status: "REQUESTED" } }),
      ]);
      return { rows: rows.map((o) => ({ id: o.id, items: o.items as unknown as OrderItem[], note: o.note, status: o.status, answer: o.answer, createdAt: o.createdAt, patientName: o.patient.fullName, patientNo: o.patient.patientNo, phone: o.patient.phone })), total, waiting };
    });
  });

  const NEWS = { READY: ["Medicines ready", "Your order is ready at the pharmacy."], DECLINED: ["About your medicine order", "Open the app to read the pharmacy's answer."] } as const;
  app.post("/pharmacy/patient-orders/:id", { config: { care: "normal" }, preHandler: [gate, staffGuard("pharmacy:write")] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = z.object({ status: z.enum(["READY", "DECLINED", "COLLECTED"]), answer: z.string().trim().max(300).optional() }).refine((v) => v.status !== "DECLINED" || !!v.answer, { message: "Say why, so that the patient knows what to do", path: ["answer"] }).parse(req.body);
    const tenantId = staff(req).tid, by = staff(req).sub;
    return withTenant(db, tenantId, async (tx) => {
      const o = await tx.pharmacyOrder.findFirst({ where: { id } });
      if (!o) throw httpError(404, "Order not found");
      const from = input.status === "COLLECTED" ? ["READY"] : ["REQUESTED"];
      const done = await tx.pharmacyOrder.updateMany({ where: { id, status: { in: from } }, data: { status: input.status, answer: input.answer || o.answer, decidedBy: by, decidedAt: new Date() } });
      if (done.count !== 1) throw httpError(409, "This order has changed since you opened it. Look again.");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: `pharmacy_order.${input.status.toLowerCase()}`, entity: "pharmacy_order", entityId: id } });
      if (input.status !== "COLLECTED") await notifyPatient(tx, { tenantId, patientId: o.patientId, screen: "orders", title: NEWS[input.status][0], body: NEWS[input.status][1], dedupeKey: `order:${id}:${input.status}` });
      return { id, status: input.status };
    });
  });
}
