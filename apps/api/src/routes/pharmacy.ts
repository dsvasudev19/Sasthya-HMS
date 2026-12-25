import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adjustmentInput, dispenseInput, medicineInput, medicinePatch, medicineTaxInput, receiptInput, transferInput } from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, hasPermission, inScope } from "../authz";
import { createInvoice } from "../billing";
import { dispensingCare } from "../care";
import { featureGate } from "../gates";
import { once } from "../idempotency";
import { lockPatientMoney } from "../money";
import { staff, staffGuard } from "../guards";
import { addDays, allocateFefo, lowStockCount, lowStockIds, receiveBatch, startOfToday, stockTotals } from "../stock";
import { allergyViews, checkSale, IN_ORDER, prescriberReasonsOf } from "../safety";
import { checkRate, gstRules, inpatientExempt, issuerOf, medicineLine } from "../tax";
import { prescribedBy } from "../rule65";
import { medicineTaxIssues, nilMedicine, ratesFor, inForce } from "@hms/billing-core";
import { httpError, prefixOf } from "../util";
import { pageOf, pageParams, searchParam } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
/** The tax issues that mean a bill carries the wrong GST or none. */
const RATE_ISSUES: string[] = ["RATE_NOT_CHOSEN", "RATE_ENDED"];
/** Turns what was sent into the tax and schedule columns. Nothing sent, nothing changed. */
export async function medicineTax(tx: TenantTx, i: { taxCategory?: "TAXABLE" | "NIL" | "EXEMPT" | "UNSPECIFIED"; gstPercent?: number; scheduleClass?: string; scheduleDrug?: boolean }, by: string) {
  const rate = await checkRate(tx, "GOODS_RATE", i);
  const cls = i.scheduleClass ?? (i.scheduleDrug === undefined ? undefined : i.scheduleDrug ? "UNCLASSIFIED" : "NONE");
  return { ...(rate ? { ...rate, taxConfirmedBy: by, taxConfirmedAt: new Date() } : {}), ...(cls ? { scheduleClass: cls, scheduleDrug: cls !== "NONE" } : {}) };
}
const day = (s: string) => new Date(`${s}T00:00:00Z`);

export default async function pharmacyRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "pharmacy"));

  // ── catalogue (shared by every branch; stock is per branch) ──
  app.get("/medicines", { preHandler: staffGuard("pharmacy:read") }, async (req) => {
    const { q, all, barcode, low, ids, page, pageSize } = z.object({ ids: z.string().max(4_000).transform((s) => s.split(",")).pipe(z.array(z.string().uuid()).max(100)).optional(), q: z.string().trim().max(60).optional(), all: z.enum(["1"]).optional(), barcode: z.string().trim().max(40).optional(), low: z.enum(["1"]).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      // At most 200 by name, so a screen that needs certain medicines (those of a prescription) names them.
      const few = low ? await lowStockIds(tx, req.access!.branchIds) : undefined;
      const where = {
        ...(ids || few ? { id: { in: ids && few ? ids.filter((i) => few.includes(i)) : (ids ?? few) } } : {}),
        ...(all ? {} : { active: true }),
        ...(barcode ? { barcode } : {}),
        ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { genericName: { contains: q, mode: "insensitive" as const } }, { barcode: q }] } : {}),
      };
      const meds = await tx.medicine.findMany({
        where,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...(page ? pageOf({ page, pageSize }) : { skip: 0, take: low ? 500 : 200 }), // what is running low was found among all medicines, not among the first 200 names
      });
      const totals = await stockTotals(tx, req.access!.branchIds, meds.map((m) => m.id));
      const rules = await gstRules(tx), now = new Date();
      const rows = meds.map((m) => ({ ...m, taxIssues: medicineTaxIssues(m, rules, now), onHand: totals.get(m.id)?.onHand ?? 0, nextExpiry: totals.get(m.id)?.nextExpiry ?? null }));
      if (!page) return rows;
      // How many on sale in the whole list, not only on this page, still need their GST rate settled.
      const unsettled = (await tx.medicine.findMany({ where: { AND: [where, { active: true }] } })).filter((m) => medicineTaxIssues(m, rules, now).some((i) => RATE_ISSUES.includes(i))).length;
      return { rows, total: await tx.medicine.count({ where }), unsettled };
    });
  });

  app.post("/medicines", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:write") }, async (req, reply) => {
    const input = medicineInput.parse(req.body);
    const created = await withTenant(db, staff(req).tid, async (tx) => tx.medicine.create({ data: { tenantId: staff(req).tid, ...input, ...(await medicineTax(tx, input, staff(req).sub)) } }));
    return reply.code(201).send(created);
  });

  app.patch("/medicines/:id", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = medicinePatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => tx.medicine.update({ where: { id }, data: { ...input, ...(await medicineTax(tx, input, staff(req).sub)) } }));
  });

  // ── tax check: what the choices are today, and which medicines still need one ──
  app.get("/tax/options", { preHandler: staffGuard("pharmacy:read") }, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const rules = await gstRules(tx), now = new Date();
    return { gstStatus: (await issuerOf(tx, staff(req).tid, req.access!.branchId)).seller.status, goodsRates: ratesFor(rules, "GOODS_RATE", now), nilMedicines: inForce(rules, now).filter((r) => r.kind === "NIL_MEDICINE").map((r) => r.label), rules: rules.filter((r) => r.kind === "GOODS_RATE").map((r) => ({ ratePercent: r.ratePercent, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, source: r.source, sourceUrl: r.sourceUrl })) };
  }));

  // With `page`: one group of what needs settling, found by name, a page at a time. The counts beside the groups are over every medicine.
  app.get("/pharmacy/tax-check", { preHandler: staffGuard("pharmacy:read") }, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const q = z.object({ group: z.enum(["rate", "nil", "hsn", "schedule"]).optional(), q: searchParam, ...pageParams }).parse(req.query);
    const rules = await gstRules(tx), now = new Date();
    const { profile, seller } = await issuerOf(tx, staff(req).tid, req.access!.branchId);
    const meds = await tx.medicine.findMany({ where: { active: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
    const rows = meds.map((m) => ({ id: m.id, name: m.name, strength: m.strength, genericName: m.genericName, manufacturer: m.manufacturer, pricePaise: m.pricePaise, gstPercent: m.gstPercent, taxCategory: m.taxCategory, hsnCode: m.hsnCode, scheduleClass: m.scheduleClass, issues: medicineTaxIssues(m, rules, now, profile.hsnDigits ?? 4), nilEntry: nilMedicine(rules, now, m)?.label ?? null })).filter((r) => r.issues.length);
    if (!q.page) return { gstStatus: seller.status, total: meds.length, rows };
    const GROUPS = { rate: RATE_ISSUES, nil: ["MAY_BE_NIL"], hsn: ["HSN_MISSING", "HSN_INVALID", "HSN_TOO_SHORT"], schedule: ["SCHEDULE_NOT_CHOSEN"] };
    const inGroup = (g: keyof typeof GROUPS) => (r: (typeof rows)[number]) => r.issues.some((i) => (GROUPS[g] as string[]).includes(i));
    const text = q.q?.toLowerCase();
    const found = rows.filter((r) => (!q.group || inGroup(q.group)(r)) && (!text || `${r.name} ${r.genericName ?? ""}`.toLowerCase().includes(text)));
    const { skip, take } = pageOf(q);
    return { gstStatus: seller.status, medicines: meds.length, rows: found.slice(skip, skip + take), total: found.length, counts: { all: rows.length, rate: rows.filter(inGroup("rate")).length, nil: rows.filter(inGroup("nil")).length, hsn: rows.filter(inGroup("hsn")).length, schedule: rows.filter(inGroup("schedule")).length } };
  }));

  // One choice for the medicines ticked in the worklist. Prices are never touched: they include the tax, and the pack's printed price rules.
  app.post("/pharmacy/tax-check", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:write") }, async (req) => {
    const { ids, ...input } = medicineTaxInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const before = await tx.medicine.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, gstPercent: true, taxCategory: true, hsnCode: true, scheduleClass: true } });
      if (before.length !== new Set(ids).size) throw httpError(404, "Medicine not found");
      const data = { ...(input.hsnCode ? { hsnCode: input.hsnCode } : {}), ...(await medicineTax(tx, input, staff(req).sub)) };
      await tx.medicine.updateMany({ where: { id: { in: ids } }, data });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "medicine.tax", entity: "medicine", meta: { to: input, before } } });
      return { updated: before.length };
    });
  });

  app.get("/medicines/:id/batches", { preHandler: staffGuard("pharmacy:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    // What the pharmacy paid is for the people who buy and account for stock, not for everyone who can see what is on the shelf.
    const cost = ["pharmacy:write", "pharmacy:purchase", "pharmacy:reports"].some((p) => hasPermission(req, p));
    return withTenant(db, staff(req).tid, async (tx) => ({
      batches: (await tx.stockBatch.findMany({ where: { medicineId: id, ...inScope(req) }, orderBy: { expiryDate: "asc" }, include: { branch: { select: { code: true } } } })).map((b) => (cost ? b : { ...b, costPaise: null })),
      movements: await tx.stockMovement.findMany({ where: { medicineId: id, ...inScope(req) }, orderBy: { createdAt: "desc" }, take: 30, include: { batch: { select: { batchNo: true } } } }),
    }));
  });

  // ── stock in / adjustments (the branch being worked in) ──
  app.post("/pharmacy/receipts", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:write") }, async (req, reply) => {
    const input = receiptInput.parse(req.body);
    const tenantId = staff(req).tid;
    const expiry = day(input.expiryDate);
    if (expiry <= startOfToday()) throw httpError(400, "This batch is already expired");
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.medicine.findUnique({ where: { id: input.medicineId } }))) throw httpError(404, "Medicine not found");
      return receiveBatch(tx, { tenantId, branchId: req.access!.branchId, medicineId: input.medicineId, batchNo: input.batchNo, expiryDate: expiry, qty: input.qty, costPaise: input.costPaise, by: staff(req).sub });
    });
  });

  app.post("/pharmacy/adjustments", { config: { care: "continue" }, preHandler: staffGuard("pharmacy:write") }, async (req, reply) => {
    const input = adjustmentInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      const batch = await tx.stockBatch.findFirst({ where: { id: input.batchId, ...inScope(req) } });
      if (!batch) throw httpError(404, "Batch not found");
      authorize(req, "pharmacy:write", { quantity: Math.abs(input.qtyDelta) });
      const rows = await tx.$executeRaw`UPDATE hms.stock_batches SET qty_on_hand = qty_on_hand + ${input.qtyDelta}
        WHERE id = ${input.batchId}::uuid AND qty_on_hand + ${input.qtyDelta} >= 0 AND qty_on_hand + ${input.qtyDelta} <= qty_received`;
      if (rows === 0) throw httpError(409, "Adjustment would take the batch below zero or above what was received");
      await tx.stockMovement.create({
        data: { tenantId, branchId: batch.branchId, medicineId: batch.medicineId, batchId: batch.id, type: input.reason === "EXPIRED" ? "EXPIRY" : "ADJUSTMENT", qty: input.qtyDelta, note: `${input.reason}${input.note ? `: ${input.note}` : ""}`, createdBy: staff(req).sub },
      });
      return tx.stockBatch.findUniqueOrThrow({ where: { id: batch.id } });
    });
  });

  // With `page`: one list of batches, `expired` or `soon`, with the number in each list and of medicines running low.
  app.get("/pharmacy/alerts", { preHandler: staffGuard("pharmacy:read") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const q = z.object({ state: z.enum(["expired", "soon"]).default("expired"), ...pageParams }).parse(req.query);
      const today = startOfToday();
      if (q.page) {
        const onShelf = { ...inScope(req), qtyOnHand: { gt: 0 } };
        const of = { expired: { ...onShelf, expiryDate: { lte: today } }, soon: { ...onShelf, expiryDate: { gt: today, lte: addDays(today, 60) } } };
        const counts = { expired: await tx.stockBatch.count({ where: of.expired }), expiringSoon: await tx.stockBatch.count({ where: of.soon }), lowStock: await lowStockCount(tx, req.access!.branchIds) };
        const rows = await tx.stockBatch.findMany({ where: of[q.state], include: { medicine: { select: { name: true, strength: true } }, branch: { select: { code: true } } }, orderBy: [{ expiryDate: "asc" }, { id: "asc" }], ...pageOf(q) });
        return { rows, total: q.state === "expired" ? counts.expired : counts.expiringSoon, counts };
      }
      const meds = await tx.medicine.findMany({ where: { active: true } });
      const totals = await stockTotals(tx, req.access!.branchIds);
      const lowStock = meds.filter((m) => (totals.get(m.id)?.onHand ?? 0) <= m.reorderLevel).map((m) => ({ id: m.id, name: m.name, strength: m.strength, onHand: totals.get(m.id)?.onHand ?? 0, reorderLevel: m.reorderLevel }));
      const include = { medicine: { select: { name: true, strength: true } }, branch: { select: { code: true } } };
      const soon = await tx.stockBatch.findMany({ where: { ...inScope(req), qtyOnHand: { gt: 0 }, expiryDate: { gt: today, lte: addDays(today, 60) } }, include, orderBy: { expiryDate: "asc" } });
      const expired = await tx.stockBatch.findMany({ where: { ...inScope(req), qtyOnHand: { gt: 0 }, expiryDate: { lte: today } }, include, orderBy: { expiryDate: "asc" } });
      return { lowStock, expiringSoon: soon, expired };
    }),
  );

  // Prescriptions waiting at the counter: completed in the last 3 days, nothing dispensed yet. The newest 200, newest first; `before`
  // (the time of the last one on screen) asks for older ones, and `q` finds one by name, patient number or prescription number.
  app.get("/pharmacy/prescriptions", { preHandler: staffGuard("pharmacy:read") }, async (req) => {
    const { q, before, limit } = z.object({ q: z.string().trim().max(60).optional(), before: z.coerce.date().optional(), limit: z.coerce.number().int().min(1).max(200).default(200) }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.consultation.findMany({
        where: { completedAt: { gte: addDays(new Date(), -3), ...(before ? { lt: before } : {}) }, items: { some: {} }, dispenses: { none: { voidedAt: null } }, appointment: inScope(req),
          ...(q ? { OR: [{ rxNo: { contains: q, mode: "insensitive" } }, { patient: { fullName: { contains: q, mode: "insensitive" } } }, { patient: { patientNo: { contains: q, mode: "insensitive" } } }] } : {}) },
        // The counter needs the medicines and the allergies, not the diagnosis or the notes.
        select: { id: true, rxNo: true, completedAt: true, items: { orderBy: IN_ORDER }, patient: { select: { id: true, fullName: true, patientNo: true } }, doctor: { select: { fullName: true } } },
        // Whoever has just come out of the doctor's room is at the counter now.
        orderBy: { completedAt: "desc" }, take: limit,
      });
      const medIds = [...new Set(rows.flatMap((r) => r.items.map((i) => i.medicineId).filter(Boolean) as string[]))];
      const totals = await stockTotals(tx, req.access!.branchIds, medIds);
      const allergies = await allergyViews(tx, rows.map((r) => r.patient.id)), reasons = await prescriberReasonsOf(tx, rows.map((r) => r.id));
      return rows.map((r) => ({ ...r, allergy: allergies.get(r.patient.id)!, prescriber: reasons.get(r.id) ?? [], items: r.items.map((i) => ({ ...i, available: i.medicineId ? totals.get(i.medicineId)?.onHand ?? 0 : null })) }));
    });
  });

  // ── dispensing a prescription (the POS sale is POST /pos/sales) ──
  app.post("/pharmacy/dispense", { config: { care: dispensingCare }, preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const input = dispenseInput.parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = await prefixOf(db, tenantId);
    const { branchId, branchCode } = req.access!;
    return once(db, req, reply, 201, async (tx) => {
      await lockPatientMoney(tx, tenantId, input.patientId);
      if (!(await tx.patient.findFirst({ where: { id: input.patientId, mergedIntoId: null } }))) throw httpError(404, "Patient not found");
      if (input.consultationId) {
        const c = await tx.consultation.findFirst({ where: { id: input.consultationId, patientId: input.patientId } });
        if (!c) throw httpError(404, "Prescription not found for this patient");
        if (!c.completedAt) throw httpError(409, "The doctor has not signed this prescription yet");
        if (await tx.dispense.findFirst({ where: { consultationId: c.id, voidedAt: null } })) throw httpError(409, "This prescription was already dispensed");
      }
      const want = new Map<string, number>();
      for (const i of input.items) want.set(i.medicineId, (want.get(i.medicineId) ?? 0) + i.qty);
      const meds = await tx.medicine.findMany({ where: { id: { in: [...want.keys()] }, active: true }, orderBy: { id: "asc" } });
      if (meds.length !== want.size) throw httpError(404, "Medicine not found");
      const { seller } = await issuerOf(tx, tenantId, branchId);
      const rx = await prescribedBy(tx, { ...input, tenantId, seller, medicines: meds });
      const exempt = await inpatientExempt(tx, tenantId, input.patientId);
      const safety = await checkSale(tx, { patientId: input.patientId, consultationId: input.consultationId, medicines: meds, acknowledgements: input.acknowledgements });
      const picks = [];
      for (const m of meds) picks.push(...(await allocateFefo(tx, { branchId, medicine: m, qty: want.get(m.id)! })));

      const invoice = await createInvoice(tx, {
        tenantId, tenantPrefix: prefix, branch: { id: branchId, code: branchCode }, patientId: input.patientId, source: "PHARMACY", createdBy: staff(req).sub, payment: input.payment,
        lines: meds.map((m) => ({ kind: "MEDICINE" as const, description: `${m.name}${m.strength ? ` ${m.strength}` : ""}`, quantity: want.get(m.id)!, unitPaise: m.pricePaise, ...medicineLine(m, exempt) })),
      });
      const dispense = await tx.dispense.create({ data: { tenantId, branchId, patientId: input.patientId, ...rx.record, consultationId: input.consultationId, invoiceId: invoice.id, safetyCheck: safety.safetyCheck, createdBy: staff(req).sub } });
      await tx.dispenseLine.createMany({ data: picks.map((p) => ({ tenantId, dispenseId: dispense.id, medicineId: p.medicineId, batchId: p.batchId, qty: p.qty, unitPaise: p.unitPaise, amountPaise: p.qty * p.unitPaise, scheduleClass: meds.find((m) => m.id === p.medicineId)!.scheduleClass })) });
      await tx.stockMovement.createMany({ data: picks.map((p) => ({ tenantId, branchId, medicineId: p.medicineId, batchId: p.batchId, type: "DISPENSE" as const, qty: -p.qty, refType: "dispense", refId: dispense.id, createdBy: staff(req).sub })) });
      await safety.keep({ tenantId, dispenseId: dispense.id, by: staff(req).sub });
      return { dispenseId: dispense.id, invoice, warnings: [...invoice.taxWarnings, ...rx.warnings] };
    });
  });

  // ── stock transfer between branches ──
  app.post("/pharmacy/transfers", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:transfer") }, async (req, reply) => {
    const input = transferInput.parse(req.body);
    const tenantId = staff(req).tid;
    const from = req.access!.branchId;
    authorize(req, "pharmacy:transfer", { quantity: input.items.reduce((a, i) => a + i.qty, 0) });
    if (input.toBranchId === from) throw httpError(400, "Choose a different branch to send stock to");
    return once(db, req, reply, 201, async (tx) => {
      const dest = await tx.branch.findFirst({ where: { id: input.toBranchId, active: true } });
      if (!dest) throw httpError(404, "Destination branch not found");
      const moved = [];
      for (const it of input.items) {
        const b = await tx.stockBatch.findFirst({ where: { id: it.batchId, branchId: from } });
        if (!b) throw httpError(404, "Batch not found in this branch");
        if (b.expiryDate <= startOfToday()) throw httpError(409, `Batch ${b.batchNo} is expired and cannot be transferred`);
        const rows = await tx.$executeRaw`UPDATE hms.stock_batches SET qty_on_hand = qty_on_hand - ${it.qty} WHERE id = ${b.id}::uuid AND qty_on_hand >= ${it.qty}`;
        if (rows === 0) throw httpError(409, `Only ${b.qtyOnHand} left in batch ${b.batchNo}`);
        await tx.stockMovement.create({ data: { tenantId, branchId: from, medicineId: b.medicineId, batchId: b.id, type: "TRANSFER_OUT", qty: -it.qty, refType: "transfer", note: `To ${dest.code}${input.note ? `: ${input.note}` : ""}`, createdBy: staff(req).sub } });
        await receiveBatch(tx, { tenantId, branchId: dest.id, medicineId: b.medicineId, batchNo: b.batchNo, expiryDate: b.expiryDate, qty: it.qty, costPaise: b.costPaise, by: staff(req).sub, type: "TRANSFER_IN", refType: "transfer", note: `From ${req.access!.branchCode}` });
        moved.push({ medicineId: b.medicineId, batchNo: b.batchNo, qty: it.qty });
      }
      return { to: dest.code, moved };
    });
  });
}
