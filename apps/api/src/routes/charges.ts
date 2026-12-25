import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { billCareInput, chargeQuantityInput, chargesInput, chargeSettingsInput, stayChargesInput, feeItemInput, feeItemPatch, FEE_CATEGORIES, noChargeInput } from "@hms/contracts";
import { withTenant, type FeeItem, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, hasPermission, inScope, need } from "../authz";
import { consultationInvoice, createInvoice } from "../billing";
import { applyCoverage } from "../cards";
import { addCharges, addErDefaults, billPending, careTax, chargesOf, decideNoCharge, getChargeSettings, moveToAdmission, openStay, priceLines, saveChargeSettings, type CareSource } from "../charges";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { once } from "../idempotency";
import { finalBillInput, lockAdmission, raiseFinalBill, stayAccount, stayDays } from "../ipdBill";
import { checkRate } from "../tax";
import { httpError, prefixOf } from "../util";
import { pageOf, pageParams, searchParam } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;
const CLOSED_ER = ["DISCHARGED", "REFERRED", "DEATH"];
/** Codes the product looks up by itself: they can be renamed and priced, and the two consultation fees cannot be switched off. */
const CONSULT_CODES = ["CONSULT_IN_PERSON", "CONSULT_TELE"];

/** The price list, what was done for patients as it happens, and the list of care that has not been billed. */
export default async function chargeRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const branchOf = (req: FastifyRequest, id: string) => req.access!.allowed.find((b) => b.id === id)!;

  // ── price list ──
  const pick = (f: FeeItem) => ({ name: f.name, category: f.category, pricePaise: f.pricePaise, active: f.active, taxCategory: f.taxCategory, gstPercent: f.gstPercent, sacCode: f.sacCode });
  /** What can be charged for, for the people who note what was done as well as those who bill it. */
  app.get("/charge-items", { preHandler: staffGuard("billing:read", "er:treat", "ot:write", "ipd:write") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => (await tx.feeItem.findMany({ where: { active: true, category: { not: "CONSULTATION" } }, orderBy: [{ category: "asc" }, { name: "asc" }] })).map((f) => ({ id: f.id, code: f.code, name: f.name, category: f.category, pricePaise: f.pricePaise }))),
  );
  const priceRow = (f: FeeItem) => ({ ...f, builtIn: /^(CONSULT|ER|OT|IPD)_/.test(f.code), required: CONSULT_CODES.includes(f.code) });
  app.get("/price-list", { preHandler: staffGuard("billing:read") }, async (req) => {
    const f = z.object({ ...pageParams, q: searchParam, off: z.enum(["true", "false"]).optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!f.page) return { categories: FEE_CATEGORIES, items: (await tx.feeItem.findMany({ orderBy: [{ active: "desc" }, { category: "asc" }, { name: "asc" }] })).map(priceRow) };
      const like = { contains: f.q, mode: "insensitive" as const };
      const where = { ...(f.off === "true" ? {} : { active: true }), ...(f.q ? { OR: [{ name: like }, { sacCode: like }] } : {}) };
      // Pages follow the order the list is shown in, category by category, which the alphabet does not give.
      const per = new Map((await tx.feeItem.groupBy({ by: ["category"], where, _count: true })).map((x) => [x.category, x._count]));
      let { skip, take } = pageOf({ page: f.page, pageSize: f.pageSize }), total = 0;
      const rows: ReturnType<typeof priceRow>[] = [];
      for (const category of Object.keys(FEE_CATEGORIES)) {
        const n = per.get(category) ?? 0;
        total += n;
        if (skip >= n) { skip -= n; continue; }
        if (take > 0 && n > 0) {
          const got = await tx.feeItem.findMany({ where: { ...where, category }, orderBy: [{ active: "desc" }, { name: "asc" }, { id: "asc" }], skip, take });
          rows.push(...got.map(priceRow)); take -= got.length; skip = 0;
        }
      }
      const [off, unpriced, all] = [await tx.feeItem.count({ where: { active: false } }), await tx.feeItem.count({ where: { active: true, pricePaise: 0, code: { notIn: CONSULT_CODES } } }), await tx.feeItem.count()];
      return { rows, total, off, unpriced, all };
    });
  });
  // One list, with what each item costs, its place under GST and its service code.
  app.post("/price-list", { config: { care: "normal" }, preHandler: staffGuard("billing:close") }, async (req, reply) => {
    const { taxCategory, gstPercent, ...input } = feeItemInput.parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fees:${tenantId}`}, 0))`;
      if (await tx.feeItem.findFirst({ where: { name: { equals: input.name, mode: "insensitive" }, active: true } })) throw httpError(409, `“${input.name}” is already on the price list`);
      const stem = input.name.toUpperCase().normalize("NFKD").replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "ITEM";
      const taken = new Set((await tx.feeItem.findMany({ where: { code: { startsWith: `S_${stem}` } }, select: { code: true } })).map((f) => f.code));
      let code = `S_${stem}`;
      for (let n = 2; taken.has(code); n++) code = `S_${stem}_${n}`;
      const item = await tx.feeItem.create({ data: { tenantId, code, name: input.name, category: input.category, kind: input.category === "CONSULTATION" ? "CONSULTATION" : "SERVICE", pricePaise: input.pricePaise, sacCode: input.sacCode, ...(await checkRate(tx, "SERVICE_RATE", { taxCategory, gstPercent })) } });
      await audit(tx, req, "fee.create", "fee_item", item.id, pick(item));
      return item;
    }));
  });
  // Bills already made keep the price they were made with. An item is switched off, never deleted, so old charges can still say what they were.
  app.patch("/price-list/:id", { config: { care: "normal" }, preHandler: staffGuard("billing:close") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { taxCategory, gstPercent, ...input } = feeItemPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const before = await tx.feeItem.findUnique({ where: { id } });
      if (!before) throw httpError(404, "That item is not on the price list");
      if (CONSULT_CODES.includes(before.code) && (input.active === false || (input.category && input.category !== "CONSULTATION"))) throw httpError(409, "Every visit is billed with this fee, so it cannot be switched off. Set the price to 0 if visits are free.");
      const name = input.name ?? before.name;
      if ((input.name || input.active) && (await tx.feeItem.findFirst({ where: { name: { equals: name, mode: "insensitive" }, active: true, NOT: { id } } }))) throw httpError(409, `“${name}” is already on the price list`);
      const after = await tx.feeItem.update({ where: { id }, data: { ...input, ...(await checkRate(tx, "SERVICE_RATE", { taxCategory, gstPercent })) } });
      await audit(tx, req, "fee.update", "fee_item", id, { before: pick(before), after: pick(after) });
      return after;
    });
  });

  app.get("/settings/charging", { preHandler: staffGuard("billing:read") }, async (req) => withTenant(db, staff(req).tid, (tx) => getChargeSettings(tx, staff(req).tid)));
  app.put("/settings/charging", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const input = chargeSettingsInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.charging", entity: "tenant_settings", meta: { before: { ...(await getChargeSettings(tx, tenantId)) }, after: input } } });
      await saveChargeSettings(tx, tenantId, input);
      return input;
    });
  });

  // ── an emergency visit or an operation ──
  /** Loads the visit or operation in the caller's branches, with who it is for and how it goes on a bill. */
  const open = async (tx: TenantTx, req: FastifyRequest, kind: "ER" | "OT", id: string) => {
    if (kind === "ER") {
      const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
      if (!v) throw httpError(404, "Visit not found");
      return { source: { kind, id } as CareSource, branchId: v.branchId, patientId: v.patientId, label: v.patientLabel, note: `Emergency visit ${v.arrivalNo}`, admissionId: v.admissionId, visit: v, done: v.status !== "WAITING" && v.status !== "LWBS" };
    }
    const s = await tx.surgery.findFirst({ where: { id, ...inScope(req) }, include: { patient: { select: { fullName: true } } } });
    if (!s) throw httpError(404, "Surgery not found");
    return { source: { kind, id } as CareSource, branchId: s.branchId, patientId: s.patientId as string | null, label: s.patient.fullName, note: `Day-care surgery: ${s.procedure}`, admissionId: s.admissionId, visit: null, done: s.status === "COMPLETED" || s.status === "IN_PROGRESS" };
  };
  /** The stay these charges belong to, until its final bill is raised. */
  const stayOf = async (tx: TenantTx, c: { patientId: string | null; admissionId: string | null }) => {
    const a = c.patientId ? await openStay(tx, c.patientId) : null;
    return a && (!c.admissionId || c.admissionId === a.id) ? a.id : null;
  };

  for (const [kind, base, feature, work] of [["ER", "/er/visits", "emergency", "er:treat"], ["OT", "/ot/surgeries", "ot", "ot:write"]] as const) {
    const gate = featureGate(db, feature);
    app.get(`${base}/:id/charges`, { preHandler: [gate, staffGuard(work, "billing:read")] }, async (req) => {
      const { id } = idParam.parse(req.params);
      return withTenant(db, staff(req).tid, async (tx) => chargesOf(tx, (await open(tx, req, kind, id)).source));
    });
    // Noted as it is done. An unpaid or even an unbilled charge never holds up the next step of the patient's care.
    app.post(`${base}/:id/charges`, { config: { care: "always" }, preHandler: [gate, staffGuard(work, "billing:write")] }, async (req, reply) => {
      const { id } = idParam.parse(req.params);
      const { items, ...under } = chargesInput.parse(req.body);
      return once(db, req, reply, 201, async (tx) => {
        const c = await open(tx, req, kind, id);
        if (kind === "OT" && !c.done) throw httpError(409, "Start the surgery before adding what was used");
        if (kind === "ER" && c.visit!.status === "LWBS") throw httpError(409, "This patient left without being seen");
        await addCharges(tx, req, c.source, c.branchId, await priceLines(tx, req, items, under));
        const stay = c.visit && ["WAITING", "IN_TREATMENT", "OBSERVATION"].includes(c.visit.status) ? null : await stayOf(tx, c);
        if (stay) await moveToAdmission(tx, req, c.source, stay);
        await audit(tx, req, "charge.add", "charge", id, { kind, items: items.length });
        return chargesOf(tx, c.source);
      });
    });
    app.patch(`${base}/:id/charges/:chargeId`, { config: { care: "always" }, preHandler: [gate, staffGuard(work, "billing:write")] }, async (req) => {
      const { id, chargeId } = z.object({ id: z.string().uuid(), chargeId: z.string().uuid() }).parse(req.params);
      const { quantity } = chargeQuantityInput.parse(req.body);
      return withTenant(db, staff(req).tid, async (tx) => {
        const c = await open(tx, req, kind, id);
        const done = await tx.careCharge.updateMany({ where: { id: chargeId, status: "PENDING", ...(kind === "ER" ? { erVisitId: id } : { surgeryId: id }) }, data: { quantity } });
        if (done.count === 0) throw httpError(409, "That charge is already billed or was removed");
        await audit(tx, req, "charge.quantity", "charge", chargeId, { quantity });
        return chargesOf(tx, c.source);
      });
    });
    app.post(`${base}/:id/bill`, { config: { care: "always" }, preHandler: [gate, staffGuard("billing:write")] }, async (req, reply) => {
      const { id } = idParam.parse(req.params);
      return billCare(req, reply, kind, id, billCareInput.parse(req.body ?? {}));
    });
  }

  type BillInput = z.infer<typeof billCareInput>;
  const billCare = async (req: FastifyRequest, reply: FastifyReply, kind: "ER" | "OT", id: string, i: BillInput) => {
    const tenantPrefix = await prefixOf(db, staff(req).tid);
    return once(db, req, reply, (r) => ((r as { invoice?: unknown }).invoice === null ? 200 : 201), async (tx) => {
      const c = await open(tx, req, kind, id);
      if (!c.done && kind === "OT") throw httpError(409, "This surgery has not taken place");
      if (i.items.length) await addCharges(tx, req, c.source, c.branchId, await priceLines(tx, req, i.items, i));
      if (c.visit) await addErDefaults(tx, req, c.visit);
      const billed = await billPending(tx, req, c.source, { patientId: c.patientId, label: c.label, branch: branchOf(req, c.branchId), tenantPrefix, note: c.note }, i.payment);
      if (!billed) throw httpError(409, "There is nothing to bill yet. Add what was done.", { code: "NOTHING_TO_BILL" });
      const { invoice, included } = billed;
      if (!invoice) { await audit(tx, req, "charge.included", "charge", id, { type: kind, packages: included }); return { invoice: null, included }; }
      authorize(req, "billing:write", { amountPaise: invoice.totalPaise });
      await audit(tx, req, "charge.bill", "invoice", invoice.id, { type: kind, sourceId: id });
      return invoice;
    });
  };

  // ── an inpatient's running charges ──
  const ipd = featureGate(db, "ipd");
  /** What the ward sees: every charge of the stay with what became of it, and what the bill comes to so far. The billing desk's fuller view is /account. */
  const runningCharges = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const a = await tx.admission.findFirst({ where: { id, ...inScope(req) } });
    if (!a) throw httpError(404, "Admission not found");
    const acc = await stayAccount(tx, a), billed = a.billStatus === "BILLED" || a.billStatus === "NOTHING_TO_BILL";
    const rows = await tx.admissionCharge.findMany({ where: { admissionId: id }, include: { invoice: { select: { invoiceNo: true } } }, orderBy: { createdAt: "asc" } });
    // Noted in the theatre or the emergency department and still on its way here.
    const waiting = acc.charges.filter((c) => !c.onStay).map((c) => ({ id: c.id, sourceType: c.source, description: c.description, quantity: c.quantity, unitPaise: c.unitPaise, status: "PENDING", reason: null, invoiceId: null, invoice: null, createdBy: c.createdBy, createdAt: c.createdAt, waiting: true }));
    const all = [...rows.map((r) => ({ ...r, waiting: false })), ...waiting];
    const who = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(all.map((r) => r.createdBy))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    const bed = acc.beds.reduce((x, b) => x + b.amountPaise, 0);
    return { charges: all.map((r) => ({ ...r, amountPaise: r.quantity * r.unitPaise, inPackage: acc.charges.find((c) => c.id === r.id)?.inPackage?.quantity ?? 0, byName: who.get(r.createdBy) ?? null })), beds: acc.beds.map((b) => ({ ward: b.ward, bed: b.bed, days: b.quantity, unitPaise: b.unitPaise, amountPaise: b.amountPaise, inPackage: b.inPackage?.quantity ?? 0 })), bedPaise: bed, pendingPaise: acc.stayPaise - bed, totalSoFarPaise: acc.stayPaise - (billed ? bed : 0), billStatus: a.billStatus };
  };
  app.get("/ipd/admissions/:id/charges", { preHandler: [ipd, staffGuard("ipd:read")] }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, (tx) => runningCharges(tx, req, id));
  });
  // Charges are noted as they happen, so nothing has to be remembered on the last day. They can still be added after discharge, until the bill is raised.
  app.post("/ipd/admissions/:id/charges", { config: { care: "always" }, preHandler: [ipd, staffGuard("ipd:write", "billing:write")] }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { items, requestId, surgeryId, ...under } = stayChargesInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return once(db, req, reply, 201, async (tx) => {
      // The row lock means a charge is either on the final bill or refused, never added behind a bill that is being made.
      const a = await lockAdmission(tx, id, req.access!.branchIds);
      if (a.billStatus !== "OPEN" && a.billStatus !== "PENDING") throw httpError(409, "The final bill of this stay has been raised. Make a new bill for this.", { code: "STAY_BILLED" });
      const lines = await priceLines(tx, req, items, under);
      // A ventilator on the intensive care chart is counted by itself.
      const counted = await tx.admissionCharge.findFirst({ where: { admissionId: id, sourceType: { in: ["VENT_DAY", "VENT_HOUR"] }, status: { not: "WAIVED" }, feeItemId: { in: items.flatMap((i) => i.feeItemId ?? []) } } });
      if (counted) throw httpError(409, `“${counted.description}” is counted by itself from the intensive care chart. Adding it here would charge it twice.`, { code: "COUNTED" });
      if (surgeryId) {
        // Noted on the operation itself, so that the theatre and the desk see the same thing, and carried over at once.
        const s = await tx.surgery.findFirst({ where: { id: surgeryId, admissionId: id } });
        if (!s) throw httpError(404, "That operation is not part of this stay");
        const source: CareSource = { kind: "OT", id: surgeryId };
        await addCharges(tx, req, source, s.branchId, lines);
        await moveToAdmission(tx, req, source, id);
        await audit(tx, req, "charge.add", "charge", surgeryId, { kind: "OT", items: items.length });
        return runningCharges(tx, req, id);
      }
      // The same press of Save sent twice makes the same source ids, and the database keeps one.
      const [ids] = await tx.$queryRaw<{ ids: string[] }[]>`SELECT array_agg(CASE WHEN ${requestId ?? null}::uuid IS NULL THEN gen_random_uuid() ELSE md5(${requestId ?? ""} || ':' || n)::uuid END::text ORDER BY n) AS ids FROM generate_series(1, ${lines.length}::int) n`;
      const made = await tx.admissionCharge.createMany({ data: lines.map((l, n) => ({ tenantId, admissionId: id, sourceType: "MANUAL", sourceId: ids!.ids[n]!, ...l, createdBy: sub })), skipDuplicates: true });
      if (made.count) await audit(tx, req, "ipd.charge_add", "admission", id, { items: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPaise: l.unitPaise })) });
      return runningCharges(tx, req, id);
    });
  });
  app.post("/ipd/admissions/:id/charges/:chargeId/waive", { config: { care: "always" }, preHandler: [ipd, staffGuard("billing:close")] }, async (req, reply) => {
    const { id, chargeId } = z.object({ id: z.string().uuid(), chargeId: z.string().uuid() }).parse(req.params);
    const { reason } = noChargeInput.parse(req.body);
    return once(db, req, reply, 200, async (tx) => {
      await lockAdmission(tx, id, req.access!.branchIds);
      const c = await tx.admissionCharge.findFirst({ where: { id: chargeId, admissionId: id } });
      if (!c) throw httpError(404, "Charge not found");
      authorize(req, "billing:close", { amountPaise: c.quantity * c.unitPaise });
      const done = await tx.admissionCharge.updateMany({ where: { id: chargeId, status: "PENDING" }, data: { status: "WAIVED", reason, decidedBy: staff(req).sub, decidedAt: new Date() } });
      if (done.count === 0) throw httpError(409, c.status === "BILLED" ? "That charge is already on a bill. Refund it instead." : "That charge was already waived");
      await audit(tx, req, "ipd.charge_waive", "admission", id, { chargeId, description: c.description, amountPaise: c.quantity * c.unitPaise, reason });
      return runningCharges(tx, req, id);
    });
  });

  // ── care given, not billed ──
  const TYPES = ["CONSULTATION", "ER", "OT", "LAB", "IMAGING", "PHARMACY", "IPD"] as const;
  type Type = (typeof TYPES)[number];
  interface Unbilled { type: Type; id: string; at: Date; patient: { id: string | null; name: string; patientNo: string | null }; what: string; doctor: string | null; pendingPaise: number; branch: string | null; /** A stay whose final bill has not been raised. */ finalBill?: boolean }

  const findUnbilled = async (tx: TenantTx, req: FastifyRequest, days: number): Promise<Unbilled[]> => {
    const since = new Date(Date.now() - days * DAY), scope = inScope(req), who = { select: { id: true, fullName: true, patientNo: true } };
    const person = (p: { id: string; fullName: string; patientNo: string }) => ({ id: p.id, name: p.fullName, patientNo: p.patientNo });
    const code = (id: string) => req.access!.allowed.find((b) => b.id === id)?.code ?? null;
    const decided = new Set((await tx.chargeDecision.findMany({ where: { createdAt: { gte: since } }, select: { sourceType: true, sourceId: true } })).map((d) => `${d.sourceType}:${d.sourceId}`));
    const sum = (rows: { quantity: number; unitPaise: number; status: string }[]) => rows.filter((r) => r.status === "PENDING").reduce((a, r) => a + r.quantity * r.unitPaise, 0);
    const out: Unbilled[] = [];
    // A visit that got as far as a doctor and has no bill at all. One whose bill was voided was dealt with by someone who may do that.
    const visits = await tx.appointment.findMany({
      where: { ...scope, scheduledAt: { gte: since, lte: new Date() }, invoice: null, OR: [{ status: "COMPLETED" }, { consultation: { completedAt: { not: null } } }, { tele: { startedAt: { not: null } } }], status: { notIn: ["CANCELLED", "NO_SHOW"] } },
      include: { patient: who, doctor: { select: { fullName: true } } }, orderBy: { scheduledAt: "desc" }, take: 200,
    });
    for (const a of visits) out.push({ type: "CONSULTATION", id: a.id, at: a.scheduledAt, patient: person(a.patient), what: a.channel === "TELE" ? "Video consultation" : "Consultation", doctor: a.doctor?.fullName ?? null, pendingPaise: 0, branch: code(a.branchId) });
    // Emergency and theatre care of a stay goes on its final bill, so it is not listed by itself until that bill is raised without it.
    const inStay = new Set((await tx.admission.findMany({ where: { ...scope, billStatus: { in: ["OPEN", "PENDING"] } }, select: { id: true } })).map((a) => a.id));
    const own = (x: { admissionId: string | null }) => !x.admissionId || !inStay.has(x.admissionId);
    const er = await tx.erVisit.findMany({ where: { ...scope, arrivedAt: { gte: since }, status: { in: CLOSED_ER } }, include: { patient: who, charges: true }, orderBy: { arrivedAt: "desc" }, take: 500 });
    for (const v of er) if (own(v) && (v.charges.some((c) => c.status === "PENDING") || v.charges.length === 0)) out.push({ type: "ER", id: v.id, at: v.closedAt ?? v.arrivedAt, patient: v.patient ? person(v.patient) : { id: null, name: v.patientLabel, patientNo: null }, what: `Emergency ${v.arrivalNo}`, doctor: null, pendingPaise: sum(v.charges), branch: code(v.branchId) });
    const ot = await tx.surgery.findMany({ where: { ...scope, status: "COMPLETED", scheduledStart: { gte: since } }, include: { patient: who, charges: true }, orderBy: { scheduledStart: "desc" }, take: 300 });
    for (const s of ot) if (own(s) && (s.charges.some((c) => c.status === "PENDING") || s.charges.length === 0)) out.push({ type: "OT", id: s.id, at: s.endedAt ?? s.scheduledStart, patient: person(s.patient), what: s.procedure, doctor: null, pendingPaise: sum(s.charges), branch: code(s.branchId) });
    const labs = await tx.labOrder.findMany({ where: { ...scope, createdAt: { gte: since }, invoiceId: null, status: { not: "CANCELLED" } }, include: { patient: who, items: { select: { id: true, testName: true, pricePaise: true } } }, orderBy: { createdAt: "desc" }, take: 300 });
    const onStay = new Set((await tx.admissionCharge.findMany({ where: { sourceType: "LAB", sourceId: { in: labs.flatMap((l) => l.items.map((i) => i.id)) } }, select: { sourceId: true } })).map((c) => c.sourceId));
    for (const l of labs) if (!l.items.some((i) => onStay.has(i.id))) out.push({ type: "LAB", id: l.id, at: l.createdAt, patient: person(l.patient), what: `${l.orderNo}: ${l.items.map((i) => i.testName).join(", ")}`, doctor: null, pendingPaise: l.items.reduce((a, i) => a + i.pricePaise, 0), branch: code(l.branchId) });
    // A scan that was done and is on no bill: billed at the end of the visit, or nobody had priced it.
    const scans = await tx.imagingOrder.findMany({ where: { ...scope, performedAt: { gte: since }, invoiceId: null, status: { not: "CANCELLED" } }, include: { patient: who }, orderBy: { performedAt: "desc" }, take: 300 });
    const scansOnStay = new Set((await tx.admissionCharge.findMany({ where: { sourceType: "IMAGING", sourceId: { in: scans.map((s) => s.id) } }, select: { sourceId: true } })).map((c) => c.sourceId));
    for (const s of scans) if (!scansOnStay.has(s.id)) out.push({ type: "IMAGING", id: s.id, at: s.performedAt!, patient: person(s.patient), what: `${s.accessionNo}: ${s.studyName}`, doctor: null, pendingPaise: s.pricePaise, branch: code(s.branchId) });
    const medicines = await tx.dispense.findMany({ where: { ...scope, createdAt: { gte: since }, invoiceId: null }, include: { patient: who, lines: { select: { amountPaise: true } } }, orderBy: { createdAt: "desc" }, take: 200 });
    for (const d of medicines) out.push({ type: "PHARMACY", id: d.id, at: d.createdAt, patient: d.patient ? person(d.patient) : { id: null, name: d.customerName ?? "Walk-in", patientNo: null }, what: "Medicines handed over", doctor: null, pendingPaise: d.lines.reduce((a, l) => a + l.amountPaise, 0), branch: code(d.branchId) });
    // Patients who have gone home without their final bill, however long ago.
    const toBill = await tx.admission.findMany({ where: { ...scope, billStatus: "PENDING" }, include: { patient: who }, orderBy: { dischargedAt: "asc" }, take: 200 });
    const doctors = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(toBill.map((a) => a.doctorId))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    for (const a of toBill) out.push({ type: "IPD", id: a.id, at: a.dischargedAt ?? a.admittedAt, patient: person(a.patient), what: `Final bill of stay ${a.admissionNo}`, doctor: doctors.get(a.doctorId) ?? null, pendingPaise: (await stayAccount(tx, a)).stayPaise, branch: code(a.branchId), finalBill: true });
    // Something that reached the stay after its bill was made, like a theatre charge noted late.
    const left = await tx.admission.findMany({ where: { ...scope, billStatus: { in: ["BILLED", "NOTHING_TO_BILL"] }, charges: { some: { status: "PENDING" } } }, include: { patient: who, charges: { where: { status: "PENDING" } } }, orderBy: { dischargedAt: "desc" }, take: 200 });
    for (const a of left) out.push({ type: "IPD", id: a.id, at: a.dischargedAt ?? a.admittedAt, patient: person(a.patient), what: `After the final bill of stay ${a.admissionNo}: ${a.charges.map((c) => c.description).join(", ")}`, doctor: null, pendingPaise: sum(a.charges), branch: code(a.branchId) });
    return out.filter((u) => !decided.has(`${u.type}:${u.id}`)).sort((a, b) => b.at.getTime() - a.at.getTime());
  };

  app.get("/billing/unbilled", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(180).default(30), ...pageParams }).parse(req.query), { days } = q;
    const items = await withTenant(db, staff(req).tid, (tx) => findUnbilled(tx, req, days));
    const all = { days, count: items.length, pendingPaise: items.reduce((a, i) => a + i.pendingPaise, 0), finalBills: items.filter((i) => "finalBill" in i && i.finalBill).length, may: { bill: hasPermission(req, "billing:write"), waive: hasPermission(req, "billing:close") } };
    if (!q.page) return { ...all, items };
    // The list is gathered from several kinds of record, so it is put together here and cut to the page.
    const { skip, take } = pageOf(q);
    return { ...all, rows: items.slice(skip, skip + take), total: items.length };
  });

  const typed = z.object({ type: z.enum(TYPES), id: z.string().uuid() });
  /** The item must be on the list now: one that somebody else has just billed is not billed again. */
  const pending = async (tx: TenantTx, req: FastifyRequest, type: Type, id: string) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`unbilled:${id}`}, 0))`;
    const row = (await findUnbilled(tx, req, 180)).find((u) => u.type === type && u.id === id);
    if (!row) throw httpError(409, "This has already been billed or settled. Refresh the list.", { code: "SETTLED" });
    return row;
  };

  app.post("/billing/unbilled/:type/:id/bill", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const { type, id } = typed.parse(req.params);
    const input = billCareInput.parse(req.body ?? {});
    const { tid: tenantId, sub } = staff(req);
    if (type === "ER" || type === "OT") return billCare(req, reply, type, id, input);
    const tenantPrefix = await prefixOf(db, tenantId);
    return once(db, req, reply, 201, async (tx) => {
      const row = await pending(tx, req, type, id);
      let invoice;
      if (type === "CONSULTATION") {
        const a = await tx.appointment.findFirstOrThrow({ where: { id, ...inScope(req) } });
        const feeWaived = a.feeWaived || (await applyCoverage(tx, a));
        invoice = await consultationInvoice(tx, a, { tenantPrefix, branch: branchOf(req, a.branchId), feeWaived, createdBy: sub });
        await tx.appointment.update({ where: { id }, data: { feeWaived } });
      } else if (type === "LAB") {
        const o = await tx.labOrder.findFirstOrThrow({ where: { id, ...inScope(req) }, include: { items: true } });
        invoice = await createInvoice(tx, { tenantId, tenantPrefix, branch: branchOf(req, o.branchId), patientId: o.patientId, source: "LAB", createdBy: sub, payment: input.payment, lines: o.items.map((i) => ({ kind: "LAB" as const, description: i.testName, quantity: 1, unitPaise: i.pricePaise })) });
        await tx.labOrder.update({ where: { id }, data: { invoiceId: invoice.id } });
      } else if (type === "IPD" && row.finalBill) {
        // The same final bill as on the stay's own page, with the usual choices: deposits are used, nothing is taken off.
        const a = await lockAdmission(tx, id, req.access!.branchIds);
        if (a.billStatus !== "PENDING") throw httpError(409, "This has already been billed or settled. Refresh the list.", { code: "SETTLED" });
        invoice = (await raiseFinalBill(tx, req, a, finalBillInput.parse({ payment: input.payment }), tenantPrefix)).invoice;
        if (!invoice) throw httpError(409, "Nothing on this stay has a price. Say why there is no charge.", { code: "NOTHING_TO_BILL" });
      } else if (type === "IMAGING") {
        const o = await tx.imagingOrder.findFirstOrThrow({ where: { id, ...inScope(req) } });
        const own = o.pricePaise === 0 ? (await priceLines(tx, req, input.items)).map((l) => ({ kind: "SERVICE" as const, ...l })) : [{ kind: "SERVICE" as const, description: o.studyName, quantity: 1, unitPaise: o.pricePaise }];
        if (own.length === 0) throw httpError(409, "This scan has no price. Add what to charge for it.", { code: "NO_PRICE" });
        invoice = await createInvoice(tx, { tenantId, tenantPrefix, branch: branchOf(req, o.branchId), patientId: o.patientId, source: "RADIOLOGY", createdBy: sub, payment: input.payment, note: o.accessionNo, lines: own });
        await tx.imagingOrder.update({ where: { id }, data: { invoiceId: invoice.id } });
      } else if (type === "IPD") {
        await lockAdmission(tx, id, req.access!.branchIds);
        const a = await tx.admission.findFirstOrThrow({ where: { id, ...inScope(req) }, include: { charges: { where: { status: "PENDING" }, include: { feeItem: true } } } });
        invoice = await createInvoice(tx, { tenantId, tenantPrefix, branch: branchOf(req, a.branchId), patientId: a.patientId, source: "IPD", createdBy: sub, payment: input.payment, note: `Further charges, stay ${a.admissionNo}`, lines: a.charges.map((c) => ({ kind: "SERVICE" as const, description: c.description, quantity: c.quantity, unitPaise: c.unitPaise, ...careTax(c, true) })) });
        await tx.admissionCharge.updateMany({ where: { id: { in: a.charges.map((c) => c.id) } }, data: { status: "BILLED", invoiceId: invoice.id, decidedBy: sub, decidedAt: new Date() } });
      } else throw httpError(409, "Bill medicines at the pharmacy counter, then say here that it was settled.");
      authorize(req, "billing:write", { amountPaise: invoice.totalPaise });
      await audit(tx, req, "charge.bill", "invoice", invoice.id, { type, sourceId: id });
      return invoice;
    });
  });

  app.post("/billing/unbilled/:type/:id/no-charge", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const { type, id } = typed.parse(req.params);
    const { reason } = noChargeInput.parse(req.body);
    return once(db, req, reply, 200, async (tx) => {
      const row = await pending(tx, req, type, id);
      // Tests with a price, and charges already noted, are money given up; that takes the permission to waive.
      if (row.pendingPaise > 0) await need(req, "billing:close", { amountPaise: row.pendingPaise });
      if (type === "IPD") {
        await lockAdmission(tx, id, req.access!.branchIds);
        if (row.finalBill) await tx.admission.updateMany({ where: { id, billStatus: "PENDING" }, data: { billStatus: "NOTHING_TO_BILL" } });
        await tx.admissionCharge.updateMany({ where: { admissionId: id, status: "PENDING" }, data: { status: "WAIVED", reason, decidedBy: staff(req).sub, decidedAt: new Date() } });
        await audit(tx, req, "ipd.charge_waive", "admission", id, { amountPaise: row.pendingPaise, reason });
      } else await decideNoCharge(tx, req, type, id, reason);
      return { settled: true };
    });
  });
}
