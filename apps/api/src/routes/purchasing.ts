import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { goodsReceiptInput, purchaseCloseInput, purchaseOrderInput, supplierInput, supplierPatch, supplierPaymentInput } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, inScope, need } from "../authz";
import { featureGate } from "../gates";
import { once } from "../idempotency";
import { staff, staffGuard } from "../guards";
import { receiveBatch, startOfToday, stockTotals } from "../stock";
import { orderPdf } from "../payerPdf";
import { gstRules, headOf, issuerOf } from "../tax";
import { financialYear, inForce } from "@hms/billing-core";
import { httpError } from "../util";
import { pageOf, pageParams, searchParam } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
const year = () => financialYear(new Date());
const pad = (n: number) => String(n).padStart(5, "0");

/** Suppliers round up to a full carton or add a free strip in ten. Beyond this share of the order it is more likely a mistake in counting or typing. */
const EXTRA_PERCENT = 10;
const OPEN_PO = ["DRAFT", "ORDERED", "PARTIAL"];
type PoLine = { qty: number; receivedQty: number };
/** An order with what has come in and what is still to come on every line. */
const poView = <T extends { status: string; lines: PoLine[] }>(po: T) => ({
  ...po, lines: po.lines.map((l) => ({ ...l, pendingQty: OPEN_PO.includes(po.status) ? Math.max(0, l.qty - l.receivedQty) : 0 })),
  receivedPercent: Math.round((po.lines.reduce((a, l) => a + Math.min(l.qty, l.receivedQty), 0) / Math.max(1, po.lines.reduce((a, l) => a + l.qty, 0))) * 100),
});
/** Takes the order for this transaction, so two deliveries booked in at once are counted one after the other. */
async function lockPo(tx: TenantTx, id: string, branchIds: string[]) {
  await tx.$queryRaw`SELECT id FROM hms.purchase_orders WHERE id = ${id}::uuid AND branch_id = ANY(${branchIds}::uuid[]) FOR UPDATE`;
  return tx.purchaseOrder.findFirst({ where: { id, branchId: { in: branchIds } }, include: { lines: { orderBy: { id: "asc" } } } });
}

/** Pays down a supplier's open bills, oldest first (or one named bill). Each update is capped, so over-payment is impossible. */
async function allocateSupplierPayment(tx: TenantTx, supplierId: string, amount: number, grnId?: string) {
  const open = await tx.goodsReceipt.findMany({ where: { supplierId, ...(grnId ? { id: grnId } : {}) }, orderBy: { createdAt: "asc" } });
  let left = amount;
  for (const g of open) {
    if (left === 0) break;
    const room = g.totalPaise - g.paidPaise;
    if (room <= 0) continue;
    const put = Math.min(room, left);
    const rows = await tx.$executeRaw`UPDATE hms.goods_receipts SET paid_paise = paid_paise + ${put} WHERE id = ${g.id}::uuid AND paid_paise + ${put} <= total_paise`;
    if (rows === 1) left -= put;
  }
  if (left > 0) throw httpError(409, grnId ? "That payment is more than the bill still owes" : "That payment is more than the supplier is owed");
}

export default async function purchasingRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "pharmacy"));

  // ── suppliers ──
  // With `page`: found by name, phone or GSTIN, with what is owed counted over every supplier.
  app.get("/suppliers", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const q = z.object({ q: searchParam, ...pageParams }).parse(req.query);
      const has = q.q ? { contains: q.q, mode: "insensitive" as const } : undefined;
      const where = q.page && has ? { OR: [{ name: has }, { phone: has }, { gstin: has }] } : {};
      const suppliers = await tx.supplier.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], ...(q.page ? pageOf(q) : {}) });
      const grns = await tx.goodsReceipt.groupBy({ by: ["supplierId"], _sum: { totalPaise: true, paidPaise: true } });
      const rows = suppliers.map((s) => {
        const g = grns.find((x) => x.supplierId === s.id);
        return { ...s, billedPaise: g?._sum.totalPaise ?? 0, duePaise: (g?._sum.totalPaise ?? 0) - (g?._sum.paidPaise ?? 0) };
      });
      if (!q.page) return rows;
      const due = grns.map((g) => (g._sum.totalPaise ?? 0) - (g._sum.paidPaise ?? 0)).filter((n) => n > 0);
      return { rows, total: await tx.supplier.count({ where }), all: await tx.supplier.count(), owing: due.length, duePaise: due.reduce((a, b) => a + b, 0) };
    }),
  );

  app.post("/suppliers", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req, reply) => {
    const input = supplierInput.parse(req.body);
    const s = await withTenant(db, staff(req).tid, (tx) => tx.supplier.create({ data: { tenantId: staff(req).tid, ...input } }));
    return reply.code(201).send(s);
  });

  app.patch("/suppliers/:id", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = supplierPatch.parse(req.body);
    return withTenant(db, staff(req).tid, (tx) => tx.supplier.update({ where: { id }, data: input }));
  });

  app.get("/suppliers/:id/ledger", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z.object({ list: z.enum(["bills", "payments"]).default("bills"), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id } });
      if (!supplier) throw httpError(404, "Supplier not found");
      // With `page`: the whole history of one list, a page at a time.
      if (q.page && q.list === "payments") return { rows: await tx.supplierPayment.findMany({ where: { supplierId: id }, orderBy: [{ paidAt: "desc" }, { id: "desc" }], ...pageOf(q) }), total: await tx.supplierPayment.count({ where: { supplierId: id } }) };
      if (q.page) return { rows: await tx.goodsReceipt.findMany({ where: { supplierId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageOf(q) }), total: await tx.goodsReceipt.count({ where: { supplierId: id } }) };
      const grns = await tx.goodsReceipt.findMany({ where: { supplierId: id }, orderBy: { createdAt: "desc" }, take: 50 });
      const payments = await tx.supplierPayment.findMany({ where: { supplierId: id }, orderBy: { paidAt: "desc" }, take: 50 });
      // Over every bill, not only the ones listed.
      const all = await tx.goodsReceipt.aggregate({ where: { supplierId: id }, _sum: { totalPaise: true, paidPaise: true }, _count: { _all: true } });
      return { supplier, grns, payments, bills: all._count._all, duePaise: (all._sum.totalPaise ?? 0) - (all._sum.paidPaise ?? 0) };
    });
  });

  app.post("/suppliers/:id/payments", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = supplierPaymentInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.supplier.findUnique({ where: { id } }))) throw httpError(404, "Supplier not found");
      authorize(req, "pharmacy:purchase", { amountPaise: input.amountPaise });
      await allocateSupplierPayment(tx, id, input.amountPaise, input.grnId);
      return tx.supplierPayment.create({ data: { tenantId, supplierId: id, grnId: input.grnId, amountPaise: input.amountPaise, method: input.method, reference: input.reference, paidBy: staff(req).sub } });
    });
  });

  // ── purchase orders ──
  app.get("/purchase-orders", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
    const q = z.object({ status: z.enum(["DRAFT", "ORDERED", "PARTIAL", "RECEIVED", "CLOSED", "CANCELLED"]).optional(), ...pageParams }).parse(req.query);
    const where = { ...inScope(req), ...(q.status ? { status: q.status } : {}) };
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.purchaseOrder.findMany({ where, include: { supplier: { select: { name: true } }, lines: { orderBy: { id: "asc" } }, receipts: { select: { id: true, grnNo: true, createdAt: true }, orderBy: { createdAt: "asc" } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 80 }) });
      if (!q.page) return rows.map(poView);
      return { rows: rows.map(poView), total: await tx.purchaseOrder.count({ where }), open: await tx.purchaseOrder.count({ where: { ...inScope(req), status: { in: ["DRAFT", "ORDERED", "PARTIAL"] } } }) };
    });
  });

  app.get("/purchase-orders/:id", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const po = await tx.purchaseOrder.findFirst({ where: { id, ...inScope(req) }, include: { supplier: true, lines: { orderBy: { id: "asc" } }, receipts: { select: { id: true, grnNo: true, billNo: true, totalPaise: true, createdAt: true, lines: { select: { medicineId: true, batchNo: true, qty: true } } }, orderBy: { createdAt: "asc" } } } });
      if (!po) throw httpError(404, "Purchase order not found");
      const meds = await tx.medicine.findMany({ where: { id: { in: po.lines.map((l) => l.medicineId) } }, select: { id: true, name: true, strength: true } });
      const v = poView(po);
      return { ...v, lines: v.lines.map((l) => ({ ...l, medicine: meds.find((m) => m.id === l.medicineId) })) };
    });
  });

  // The order as a paper to send to the supplier.
  app.get("/purchase-orders/:id/pdf", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const { paper, head } = await withTenant(db, tenantId, async (tx) => {
      const po = await tx.purchaseOrder.findFirst({ where: { id, ...inScope(req) }, include: { supplier: true, lines: { orderBy: { id: "asc" } } } });
      if (!po) throw httpError(404, "Purchase order not found");
      const meds = new Map((await tx.medicine.findMany({ where: { id: { in: po.lines.map((l) => l.medicineId) } }, select: { id: true, name: true, strength: true } })).map((m) => [m.id, [m.name, m.strength].filter(Boolean).join(" ")]));
      const { seller } = await issuerOf(tx, tenantId, po.branchId);
      return { head: await headOf(tx, tenantId, po.branchId), paper: { ...po, lines: po.lines.map((l) => ({ name: meds.get(l.medicineId) ?? "Medicine", qty: l.qty, costPaise: l.costPaise })), deliverTo: seller.branch || seller.name, drugLicence: seller.drugLicence } };
    });
    return reply.header("content-type", "application/pdf").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="${paper.poNo}.pdf"`).send(await orderPdf(paper, head));
  });

  app.post("/purchase-orders", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req, reply) => {
    const input = purchaseOrderInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.supplier.findFirst({ where: { id: input.supplierId, active: true } }))) throw httpError(404, "Supplier not found");
      const ids = [...new Set(input.lines.map((l) => l.medicineId))];
      if ((await tx.medicine.count({ where: { id: { in: ids } } })) !== ids.length) throw httpError(404, "Medicine not found");
      const total = input.lines.reduce((a, l) => a + l.qty * l.costPaise, 0);
      authorize(req, "pharmacy:purchase", { amountPaise: total });
      const seq = await nextSeq(tx, tenantId, `po:${year()}`);
      const created = await tx.purchaseOrder.create({
        data: { tenantId, branchId: req.access!.branchId, supplierId: input.supplierId, poNo: `PO-${req.access!.branchCode}-${year()}-${pad(seq)}`, status: input.placeOrder ? "ORDERED" : "DRAFT", orderedAt: input.placeOrder ? new Date() : undefined, notes: input.notes, createdBy: staff(req).sub },
      });
      await tx.purchaseOrderLine.createMany({ data: input.lines.map((l) => ({ tenantId, poId: created.id, medicineId: l.medicineId, qty: l.qty, costPaise: l.costPaise })) });
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id: created.id }, include: { lines: true, supplier: { select: { name: true } } } });
    });
  });

  const transition = (path: string, from: string[], to: "ORDERED" | "CANCELLED", action: string) =>
    app.post(path, { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
      const { id } = idParam.parse(req.params);
      return withTenant(db, staff(req).tid, async (tx) => {
        const po = await lockPo(tx, id, req.access!.branchIds);
        if (!po) throw httpError(404, "Purchase order not found");
        if (po.status === "PARTIAL") throw httpError(409, "Part of this order has already arrived. Close it short instead.", { code: "PARTLY_RECEIVED" });
        if (!from.includes(po.status)) throw httpError(409, `A ${po.status.toLowerCase()} order cannot be changed this way`);
        // Placing a draft commits the hospital to the same amount as placing it at once.
        if (to === "ORDERED") authorize(req, "pharmacy:purchase", { amountPaise: po.lines.reduce((a, l) => a + l.qty * l.costPaise, 0) });
        await tx.auditLog.create({ data: { tenantId: po.tenantId, actorIdentityId: staff(req).sub, action, entity: "purchase_order", entityId: id, meta: { poNo: po.poNo } } });
        return tx.purchaseOrder.update({ where: { id }, data: { status: to, ...(to === "ORDERED" ? { orderedAt: new Date() } : {}) } });
      });
    });
  transition("/purchase-orders/:id/order", ["DRAFT"], "ORDERED", "po.place");
  transition("/purchase-orders/:id/cancel", ["DRAFT", "ORDERED"], "CANCELLED", "po.cancel");

  // The supplier will not send the rest: the order is finished with what came, and says why.
  app.post("/purchase-orders/:id/close", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = purchaseCloseInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const po = await lockPo(tx, id, req.access!.branchIds);
      if (!po) throw httpError(404, "Purchase order not found");
      if (po.status !== "PARTIAL") throw httpError(409, po.status === "ORDERED" || po.status === "DRAFT" ? "Nothing has arrived on this order yet. Cancel it instead." : `This order is already ${po.status.toLowerCase()}`);
      const short = po.lines.filter((l) => l.receivedQty < l.qty).map((l) => ({ medicineId: l.medicineId, qty: l.qty - l.receivedQty }));
      await tx.auditLog.create({ data: { tenantId: po.tenantId, actorIdentityId: staff(req).sub, action: "po.close_short", entity: "purchase_order", entityId: id, meta: { poNo: po.poNo, reason, short } } });
      await tx.purchaseOrder.update({ where: { id }, data: { status: "CLOSED", closedAt: new Date(), closedBy: staff(req).sub, closeReason: reason } });
      return poView(await tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { id: "asc" } }, supplier: { select: { name: true } } } }));
    });
  });

  // Medicines at or below their reorder level, with a suggested quantity and the last cost paid.
  app.get("/pharmacy/reorder-suggestions", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const q = z.object(pageParams).parse(req.query);
      const meds = await tx.medicine.findMany({ where: { active: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
      const totals = await stockTotals(tx, [req.access!.branchId]);
      const lastCost = await tx.stockBatch.findMany({ where: { branchId: req.access!.branchId, costPaise: { not: null } }, orderBy: { receivedAt: "desc" }, select: { medicineId: true, costPaise: true } });
      const all = meds
        .map((m) => ({ m, onHand: totals.get(m.id)?.onHand ?? 0 }))
        .filter(({ m, onHand }) => onHand <= m.reorderLevel)
        .map(({ m, onHand }) => ({ medicineId: m.id, name: `${m.name}${m.strength ? ` ${m.strength}` : ""}`, onHand, reorderLevel: m.reorderLevel, suggestedQty: Math.max(m.reorderLevel * 2 - onHand, 1), lastCostPaise: lastCost.find((c) => c.medicineId === m.id)?.costPaise ?? Math.round(m.pricePaise * 0.7) }));
      if (!q.page) return all;
      const { skip, take } = pageOf(q);
      return { rows: all.slice(skip, skip + take), total: all.length };
    }),
  );

  // ── goods received (stock in against a supplier bill) ──
  app.get("/goods-receipts", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:purchase") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const q = z.object(pageParams).parse(req.query);
      const rows = await tx.goodsReceipt.findMany({ where: inScope(req), include: { supplier: { select: { name: true } }, lines: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 80 }) });
      if (!q.page) return rows;
      // The names of what is on this page: the screen does not hold the whole catalogue.
      const meds = await tx.medicine.findMany({ where: { id: { in: rows.flatMap((g) => g.lines.map((l) => l.medicineId)) } }, select: { id: true, name: true, strength: true } });
      return { rows: rows.map((g) => ({ ...g, lines: g.lines.map((l) => ({ ...l, medicine: meds.find((m) => m.id === l.medicineId) })) })), total: await tx.goodsReceipt.count({ where: inScope(req) }) };
    }),
  );

  app.post("/goods-receipts", { config: { care: "normal" }, preHandler: staffGuard("pharmacy:purchase") }, async (req, reply) => {
    const input = goodsReceiptInput.parse(req.body);
    const tenantId = staff(req).tid;
    const { branchId, branchCode } = req.access!;
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.supplier.findFirst({ where: { id: input.supplierId, active: true } }))) throw httpError(404, "Supplier not found");
      // The same bill booked in twice doubles the stock and what the hospital owes. Two people entering it at once are looked at one after the other.
      if (input.billNo && !input.acceptSameBill) {
        await tx.$queryRaw`SELECT id FROM hms.suppliers WHERE id = ${input.supplierId}::uuid FOR NO KEY UPDATE`;
        const same = await tx.goodsReceipt.findFirst({ where: { supplierId: input.supplierId, billNo: { equals: input.billNo, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
        if (same) throw httpError(409, `Bill ${same.billNo} from this supplier was already received as ${same.grnNo}.`, { code: "SAME_BILL", grnNo: same.grnNo, receivedAt: same.createdAt, totalPaise: same.totalPaise });
      }
      // Stock goes to the branch being worked in, so the order must be that branch's.
      const po = input.poId ? await lockPo(tx, input.poId, [branchId]) : null;
      if (input.poId && (!po || po.supplierId !== input.supplierId)) throw httpError(404, "Purchase order not found for this supplier in this branch");
      if (po && !OPEN_PO.includes(po.status)) throw httpError(409, `That order is already ${po.status.toLowerCase()}`);
      const ids = [...new Set(input.lines.map((l) => l.medicineId))];
      if ((await tx.medicine.count({ where: { id: { in: ids } } })) !== ids.length) throw httpError(404, "Medicine not found");
      const names = new Map((po ? await tx.medicine.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, strength: true } }) : []).map((m) => [m.id, [m.name, m.strength].filter(Boolean).join(" ")]));
      if (po) {
        const extra: { medicineId: string; name: string; ordered: number; pending: number; arriving: number }[] = [];
        for (const medicineId of ids) {
          const arriving = input.lines.filter((l) => l.medicineId === medicineId).reduce((a, l) => a + l.qty, 0);
          const line = po.lines.find((l) => l.medicineId === medicineId);
          if (!line) throw httpError(409, `${names.get(medicineId)} is not on ${po.poNo}. Receive it separately, without the order.`, { code: "NOT_ON_ORDER", medicineId });
          const pending = Math.max(0, line.qty - line.receivedQty);
          if (line.receivedQty + arriving > line.qty + Math.floor((line.qty * EXTRA_PERCENT) / 100)) throw httpError(409, `${names.get(medicineId)}: ${arriving} received, but only ${pending} of ${line.qty} ${pending === 1 ? "is" : "are"} still due. Check the count, or receive the rest separately, without the order.`, { code: "OVER_RECEIPT", medicineId, pending });
          if (arriving > pending) extra.push({ medicineId, name: names.get(medicineId)!, ordered: line.qty, pending, arriving });
        }
        if (extra.length && !input.acceptExtra) throw httpError(409, `More has arrived than was ordered: ${extra.map((e) => `${e.name} ${e.arriving} for ${e.pending} due`).join(", ")}. Confirm to accept it.`, { code: "CONFIRM_EXTRA", extra });
      }

      // The rate must have been in force on the date of the supplier's bill, so an old bill can still show an old rate.
      const billed = input.billDate ? new Date(`${input.billDate}T00:00:00+05:30`) : new Date();
      const rates = new Set(inForce(await gstRules(tx), billed).filter((r) => r.kind === "GOODS_RATE").map((r) => r.ratePercent));
      const odd = input.lines.find((l) => l.gstPercent && !rates.has(l.gstPercent));
      if (odd) throw httpError(400, `${odd.gstPercent}% GST was not a rate in force on the bill's date. Check batch ${odd.batchNo}.`);
      const total = input.lines.reduce((a, l) => a + l.qty * l.costPaise, 0);
      // Changing what a medicine is sold at takes the right to change the medicine itself.
      if (input.lines.some((l) => l.setPrice && l.mrpPaise)) await need(req, "pharmacy:write");
      authorize(req, "pharmacy:purchase", { amountPaise: total });
      if (input.payment && input.payment.amountPaise > total) throw httpError(400, "The payment is more than the bill");
      const seq = await nextSeq(tx, tenantId, `grn:${year()}`);
      const g = await tx.goodsReceipt.create({
        data: { tenantId, branchId, supplierId: input.supplierId, poId: input.poId, grnNo: `GRN-${branchCode}-${year()}-${pad(seq)}`, billNo: input.billNo, billDate: input.billDate ? new Date(`${input.billDate}T00:00:00Z`) : undefined, totalPaise: total, receivedBy: staff(req).sub },
      });
      for (const l of input.lines) {
        // Free goods are stock too. What was paid is spread over all of them, so the margin on this batch is the true one.
        const all = l.qty + l.freeQty, unitCost = Math.round((l.qty * l.costPaise) / all);
        const batch = await receiveBatch(tx, { tenantId, branchId, medicineId: l.medicineId, batchNo: l.batchNo, expiryDate: new Date(`${l.expiryDate}T00:00:00Z`), qty: all, costPaise: unitCost, mrpPaise: l.mrpPaise, by: staff(req).sub, refType: "grn", refId: g.id });
        await tx.goodsReceiptLine.create({ data: { tenantId, grnId: g.id, medicineId: l.medicineId, batchId: batch.id, batchNo: l.batchNo, expiryDate: new Date(`${l.expiryDate}T00:00:00Z`), qty: l.qty, freeQty: l.freeQty, costPaise: l.costPaise, mrpPaise: l.mrpPaise, gstPercent: l.gstPercent, hsnCode: l.hsnCode } });
        if (l.setPrice && l.mrpPaise) {
          const was = await tx.medicine.findUniqueOrThrow({ where: { id: l.medicineId }, select: { pricePaise: true } });
          if (was.pricePaise !== l.mrpPaise) {
            await tx.medicine.update({ where: { id: l.medicineId }, data: { pricePaise: l.mrpPaise } });
            await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "medicine.price", entity: "medicine", entityId: l.medicineId, meta: { from: was.pricePaise, to: l.mrpPaise, grnNo: g.grnNo, batchNo: l.batchNo } } });
          }
        }
      }
      if (po) {
        for (const medicineId of ids) await tx.purchaseOrderLine.update({ where: { id: po.lines.find((l) => l.medicineId === medicineId)!.id }, data: { receivedQty: { increment: input.lines.filter((l) => l.medicineId === medicineId).reduce((a, l) => a + l.qty, 0) } } });
        const after = await tx.purchaseOrderLine.findMany({ where: { poId: po.id } });
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: after.every((l) => l.receivedQty >= l.qty) ? "RECEIVED" : "PARTIAL", orderedAt: po.orderedAt ?? new Date() } });
      }
      if (input.payment) {
        await allocateSupplierPayment(tx, input.supplierId, input.payment.amountPaise, g.id);
        await tx.supplierPayment.create({ data: { tenantId, supplierId: input.supplierId, grnId: g.id, amountPaise: input.payment.amountPaise, method: input.payment.method, reference: input.payment.reference, paidBy: staff(req).sub } });
      }
      return tx.goodsReceipt.findUniqueOrThrow({ where: { id: g.id }, include: { lines: true, supplier: { select: { name: true } }, po: { select: { id: true, poNo: true, status: true } } } });
    });
  });
}
