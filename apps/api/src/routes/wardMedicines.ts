import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyNobody, verifyPassword } from "@hms/auth";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { staffHolding } from "@hms/db/lab";
import { getWardSettings } from "@hms/db/ward";
import { inScope, may } from "../authz";
import { onceFromPhone } from "../deviceEntries";
import { featureGate, moduleOn } from "../gates";
import { startOfDay, staff, staffGuard, todayIst } from "../guards";
import { closedStay, holdStay } from "../observations";
import { noteView } from "../patients";
import { runCheck, view } from "../safety";
import { clearHits, limit, throttleKey, type Rule } from "../throttle";
import { headOf } from "../tax";
import { httpError } from "../util";
import { medicineChartPdf } from "../wardPdf";
import { acknowledgements, chartOf, checkOrder, correctDoseInput, doseInput, orderInput, peopleIn, recordDose, secondToken, stopOrder, writeOrder } from "../wardMedicines";

const idParam = z.object({ id: z.string().uuid() });
const reason = z.string().trim().min(3, "Say why").max(300);
/** Wrong passwords at the bedside: enough for slips, not for guessing. */
const SECOND: Rule = { max: 5, windowS: 600, blockS: 600 };
const DAY = 86_400_000;

/** The medicine chart of a stay: doctors order, nurses give and record. Gated as the "ipd" feature. */
export default async function wardMedicineRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "ipd");
  const read = { preHandler: [gate, staffGuard("ipd:read"), staffGuard("clinical:read")] };
  const doctor = { preHandler: [gate, staffGuard("ipd:read"), staffGuard("clinical:write")], config: { care: "always" as const } };
  const give = { preHandler: [gate, staffGuard("ipd:medicines")], config: { care: "always" as const } };
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const stay = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { id: true, fullName: true, patientNo: true, dateOfBirth: true, gender: true, allergies: true, allergyStatus: true } }, bed: { select: { code: true, ward: { select: { name: true } } } } } });
    if (!a) throw httpError(404, "Admission not found");
    return a;
  };
  const order = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const o = await tx.medicineOrder.findFirst({ where: { id, admission: { ...inScope(req) } }, include: { admission: true } });
    if (!o) throw httpError(404, "Order not found");
    return { ...o, admission: o.admission! };
  };

  const chart = async (tx: TenantTx, req: FastifyRequest, id: string, from: Date, to: Date) => {
    const a = await stay(tx, req, id);
    const orders = await tx.medicineOrder.findMany({ where: { admissionId: id }, include: { doses: true, overrides: { select: { title: true, level: true, reason: true } } }, orderBy: { createdAt: "asc" }, take: 300 });
    return { a, orders, settings: await getWardSettings(tx, staff(req).tid) , from, to };
  };

  app.get("/ipd/admissions/:id/medicines", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const c = await withTenant(db, staff(req).tid, async (tx) => {
      const from = startOfDay(q.day ?? todayIst()), v = await chart(tx, req, id, from, new Date(from.getTime() + DAY - 1));
      // What the pharmacy handed over for this patient since the admission, less what came back. It is billed there, so nothing here adds to a bill.
      const ids = [...new Set(v.orders.map((o) => o.medicineId).filter((x): x is string => !!x))];
      const lines = ids.length ? await tx.dispenseLine.findMany({ where: { medicineId: { in: ids }, dispense: { patientId: v.a.patientId, voidedAt: null, createdAt: { gte: v.a.admittedAt, ...(v.a.dischargedAt ? { lte: v.a.dischargedAt } : {}) } } }, include: { dispense: { select: { createdAt: true } } } }) : [];
      const back = lines.length ? await tx.saleReturnLine.findMany({ where: { dispenseLineId: { in: lines.map((l) => l.id) } }, select: { dispenseLineId: true, qty: true } }) : [];
      return { ...v, issued: ids.map((m) => { const mine = lines.filter((l) => l.medicineId === m); return { medicineId: m, qty: mine.reduce((n, l) => n + l.qty - back.filter((x) => x.dispenseLineId === l.id).reduce((r, x) => r + x.qty, 0), 0), lastAt: mine.map((l) => l.dispense.createdAt).sort((x, y) => y.getTime() - x.getTime())[0] ?? null }; }).filter((x) => x.lastAt) };
    });
    const who = await names(peopleIn(c.orders)), open = c.a.status === "ADMITTED";
    return {
      day: q.day ?? todayIst(), orders: chartOf(c.orders, c.from, c.to, who, c.settings), issued: c.issued, doseLateMinutes: c.settings.doseLateMinutes, open,
      may: { order: open && may(req, "clinical:write"), give: open && may(req, "ipd:medicines") },
    };
  });

  app.get("/ipd/admissions/:id/medicine-chart.pdf", read, async (req, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(14).default(7) }).parse(req.query);
    const { hospital, ...c } = await withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id), last = startOfDay(new Date((a.dischargedAt ?? new Date()).getTime() + 19_800_000).toISOString().slice(0, 10));
      await noteView(tx, req, "ipd.medicine_chart", "admission", id);
      const first = Math.max(last.getTime() - (days - 1) * DAY, startOfDay(new Date(a.admittedAt.getTime() + 19_800_000).toISOString().slice(0, 10)).getTime());
      return { ...(await chart(tx, req, id, new Date(first), new Date(last.getTime() + DAY - 1))), hospital: await headOf(tx, staff(req).tid, a.branchId) };
    });
    const who = await names([...peopleIn(c.orders), c.a.doctorId]);
    const bytes = await medicineChartPdf({ hospital, admissionNo: c.a.admissionNo, admittedAt: c.a.admittedAt, bed: c.a.bed ? `${c.a.bed.ward.name}, bed ${c.a.bed.code}` : "", doctor: who.get(c.a.doctorId) ?? "", patient: c.a.patient, from: c.from, to: c.to, orders: chartOf(c.orders, c.from, c.to, who, c.settings) });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${c.a.admissionNo}-medicines.pdf"`).header("cache-control", "private, no-store").send(bytes);
  });

  // ── orders ──
  app.post("/ipd/admissions/:id/medicines/check", doctor, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ medicineId: z.string().uuid().optional(), name: z.string().trim().min(2).max(120), replacesId: z.string().uuid().optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => { const a = await stay(tx, req, id); return view((await checkOrder(tx, { admissionId: id, patientId: a.patientId }, i, i.replacesId)).result); });
  });

  /** Rates are recorded on the intensive care chart, so without it an infusion could be ordered and never shown as running. */
  const infusionOk = async (req: FastifyRequest, kind: string) => { if (kind === "INFUSION" && !(await moduleOn(db, staff(req).tid, "icu"))) throw httpError(409, "Running infusions belong to the intensive care module, which is not switched on. Order it as a single dose with the rate in the instructions.", { code: "NO_ICU" }); };
  const startOk = (at?: Date) => { if (at && at.getTime() < Date.now() - 12 * 3_600_000) throw httpError(400, "The start is more than 12 hours ago"); if (at && at.getTime() > Date.now() + 30 * DAY) throw httpError(400, "The start is more than 30 days away"); };
  app.post("/ipd/admissions/:id/medicines", doctor, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { overrides } = z.object({ overrides: acknowledgements }).parse(req.body), i = orderInput.parse(req.body);
    startOk(i.startAt); await infusionOk(req, i.kind);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "MEDICINE_ORDER", {}, async () => {
      await holdStay(tx, id);
      const a = await stay(tx, req, id);
      if (a.status !== "ADMITTED") throw closedStay();
      return writeOrder(tx, req, { admissionId: id, patientId: a.patientId }, i, { overrides });
    }, (oid) => tx.medicineOrder.findUniqueOrThrow({ where: { id: oid } }))));
  });

  app.post("/ipd/medicines/:id/stop", doctor, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ reason }).parse(req.body);
    await withTenant(db, staff(req).tid, async (tx) => { const o = await order(tx, req, id); if (o.admission.status !== "ADMITTED") throw closedStay(); await stopOrder(tx, req, id, i.reason); });
    return { ok: true };
  });

  // A change is a new order. The old one stays on the chart with what was given under it.
  app.post("/ipd/medicines/:id/change", doctor, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { overrides, reason: because } = z.object({ overrides: acknowledgements, reason }).parse(req.body), i = orderInput.parse(req.body);
    startOk(i.startAt); await infusionOk(req, i.kind);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const o = await order(tx, req, id);
      if (o.admission.status !== "ADMITTED") throw closedStay();
      await stopOrder(tx, req, id, `Changed: ${because}`);
      return writeOrder(tx, req, { admissionId: o.admissionId!, patientId: o.admission.patientId }, i, { overrides, replacesId: id });
    }));
  });

  // ── giving ──
  /** Who could check a dose with me: everyone here who may give medicines, except me. */
  app.get("/ipd/second-people", { preHandler: staffGuard("ipd:medicines", "er:treat") }, async (req) => {
    const ids = await withTenant(db, staff(req).tid, (tx) => staffHolding(tx, staff(req).tid, req.access!.branchId, "ipd:medicines"));
    return [...(await names(ids.filter((i) => i !== staff(req).sub)))].map(([id, name]) => ({ id, name })).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  });
  // The second person types their own password on this screen. What comes back works for this one order, for this nurse, for three minutes.
  app.post("/ipd/second-check", { preHandler: staffGuard("ipd:medicines", "er:treat"), config: { care: "always" } }, async (req) => {
    const i = z.object({ orderId: z.string().uuid().optional(), erVisitId: z.string().uuid().optional(), staffId: z.string().uuid(), password: z.string().min(1).max(200) }).refine((x) => !!x.orderId !== !!x.erVisitId, "Say which medicine this is for").parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    if (i.staffId === sub) throw httpError(400, "It has to be somebody else");
    const known = await withTenant(db, tenantId, async (tx) => {
      const found = i.orderId ? await tx.medicineOrder.count({ where: { id: i.orderId, admission: { ...inScope(req) } } }) : await tx.erVisit.count({ where: { id: i.erVisitId, ...inScope(req) } });
      if (!found) throw httpError(404, i.orderId ? "Order not found" : "Visit not found");
      return (await staffHolding(tx, tenantId, req.access!.branchId, "ipd:medicines")).includes(i.staffId);
    });
    const key = throttleKey("second-check", tenantId, i.staffId, sub);
    await limit(db, key, SECOND, "Too many wrong passwords for this person");
    const p = known ? await db.identity.findUnique({ where: { id: i.staffId }, select: { passwordHash: true } }) : null;
    if (!(p?.passwordHash ? await verifyPassword(i.password, p.passwordHash) : await verifyNobody(i.password))) throw httpError(403, "That password is not right for this person", { code: "WRONG_PASSWORD" });
    await clearHits(db, key);
    return { second: secondToken(tenantId, i.orderId ?? i.erVisitId!, sub, i.staffId) };
  });

  app.post("/ipd/medicines/:id/doses", give, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = doseInput.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, (tx) => onceFromPhone(tx, req, "MEDICINE_DOSE", { recordedAt: i.at }, async () => {
      const o = await order(tx, req, id);
      return recordDose(tx, req, id, i, { patientId: o.admission.patientId, closedAt: o.admission.status === "ADMITTED" ? null : o.admission.dischargedAt ?? o.admission.admittedAt });
    }, (d) => tx.medicineDose.findUniqueOrThrow({ where: { id: d } }))));
  });

  app.post("/ipd/doses/:id/correct", give, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = correctDoseInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const d = await tx.medicineDose.findFirst({ where: { id, order: { admission: { ...inScope(req) } } }, include: { order: { include: { admission: true } }, correctedBy: { select: { id: true } } } });
      if (!d) throw httpError(404, "Dose not found");
      if (d.order.admission!.status !== "ADMITTED") throw closedStay();
      if (d.correctedBy) throw httpError(409, "This entry was already corrected. Correct the newer one.");
      if (i.at && (i.at.getTime() > Date.now() + 120_000 || i.at < d.order.startAt)) throw httpError(400, "That time cannot be right");
      // Turning a dose into one that was given is giving it: the second person is asked for again.
      if (i.outcome === "GIVEN" && d.outcome !== "GIVEN" && d.order.secondCheck) throw httpError(409, "This medicine needs a second person. Mark the entry as not done, then record the dose again.", { code: "SECOND_CHECK" });
      const row = await tx.medicineDose.create({ data: { tenantId, orderId: d.orderId, dueAt: d.dueAt, outcome: i.outcome, at: i.at ?? d.at, dose: i.outcome === "GIVEN" ? i.dose ?? d.dose ?? d.order.dose : null, reason: i.reason ?? null, recordedBy: sub, secondBy: i.outcome === "GIVEN" && d.outcome === "GIVEN" && d.secondBy !== sub ? d.secondBy : null, correctsId: id, correctionReason: i.why } })
        .catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Someone else has just corrected this entry") : e; });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "medicine.dose_correct", entity: "medicine_order", entityId: d.orderId, meta: { from: d.outcome, to: i.outcome, why: i.why } } });
      return row;
    }));
  });

  // ── medicines to take home ──
  app.post("/ipd/admissions/:id/take-home/check", { preHandler: [gate, staffGuard("ipd:discharge")], config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { items } = z.object({ items: z.array(z.object({ medicineId: z.string().uuid().optional(), name: z.string().trim().min(1).max(120) })).max(30) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await stay(tx, req, id), meds = await tx.medicine.findMany({ where: { id: { in: items.flatMap((x) => x.medicineId ?? []) } } });
      return view(await runCheck(tx, { stage: "PRESCRIBE", patientId: a.patientId, lines: items.map((x) => ({ name: x.name, medicine: meds.find((m) => m.id === x.medicineId) ?? null })), leavingWard: true }));
    });
  });
}
