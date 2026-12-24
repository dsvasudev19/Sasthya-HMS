import { dispensingCare } from "../care";
import { barcodePng } from "../codes";
import { a4BillPdf, creditNotePdf, rollReceiptPdf } from "../taxPdf";
import { loadCreditNote, loadPharmBill } from "../pharmBill";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { heldBillInput, posSaleInput, saleReturnInput, shiftCloseInput, shiftOpenInput } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, inScope } from "../authz";
import { createInvoice, dueOn, invoiceInclude, refundInvoice } from "../billing";
import { allowDiscount, usedOn } from "../discounts";
import { featureGate } from "../gates";
import { once } from "../idempotency";
import { lockPatientMoney } from "../money";
import { istDay } from "../billing";
import { staff, staffGuard, todayIst } from "../guards";
import { addDays, allocateFefo, restock, startOfToday, stockTotals } from "../stock";
import { addCredit } from "../credits";
import { coverMedicines, recordMedicines, releaseUses } from "../packages";
import { checkSale } from "../safety";
import { getProfile, inpatientExempt, issueCreditNote, issuerOf, medicineLine } from "../tax";
import { prescribedBy } from "../rule65";
import { financialYear } from "@hms/billing-core";
import { httpError, prefixOf } from "../util";

const idParam = z.object({ id: z.string().uuid() });

/** Cash the drawer should hold: opening float + cash put into it during the shift (sales and old dues) - cash handed back out of it. */
async function expectedCash(tx: TenantTx, shift: { id: string; openingCashPaise: number }): Promise<number> {
  const sales = await tx.payment.aggregate({ where: { method: "CASH", kind: "RECEIVED", shiftId: shift.id }, _sum: { amountPaise: true } });
  const back = await tx.refund.aggregate({ where: { method: "CASH", kind: "PAID_OUT", shiftId: shift.id }, _sum: { amountPaise: true } });
  return shift.openingCashPaise + (sales._sum.amountPaise ?? 0) - (back._sum.amountPaise ?? 0);
}

/** The person's open drawer in this branch, held so it cannot be closed while money is going into or out of it. */
export async function openShift(tx: TenantTx, branchId: string, identityId: string): Promise<{ id: string } | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.pos_shifts WHERE branch_id = ${branchId}::uuid AND opened_by = ${identityId}::uuid AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1 FOR SHARE`;
  return rows[0] ?? null;
}

export default async function posRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "pharmacy"));

  // ── cash drawer shifts ──
  app.get("/pos/shift", { preHandler: staffGuard("pharmacy:pos") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const shift = await tx.posShift.findFirst({ where: { branchId: req.access!.branchId, openedBy: staff(req).sub, closedAt: null } });
      if (!shift) return { shift: null };
      const sales = await tx.dispense.count({ where: { shiftId: shift.id } });
      return { shift, sales, expectedCashPaise: await expectedCash(tx, shift) };
    }),
  );

  app.post("/pos/shifts/open", { config: { care: "always" }, preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const { openingCashPaise } = shiftOpenInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      // One open drawer per cashier per branch; the lock stops a double click opening two.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`shift:${req.access!.branchId}:${staff(req).sub}`}, 0))`;
      if (await tx.posShift.findFirst({ where: { branchId: req.access!.branchId, openedBy: staff(req).sub, closedAt: null } })) throw httpError(409, "You already have a shift open");
      return tx.posShift.create({ data: { tenantId, branchId: req.access!.branchId, openedBy: staff(req).sub, openingCashPaise } });
    });
  });

  app.post("/pos/shifts/:id/close", { config: { care: "always" }, preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = shiftCloseInput.parse(req.body);
    return once(db, req, reply, 200, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.pos_shifts WHERE id = ${id}::uuid FOR UPDATE`; // waits for a sale that is being saved into this drawer
      const shift = await tx.posShift.findFirst({ where: { id, ...inScope(req), openedBy: staff(req).sub } });
      if (!shift) throw httpError(404, "Shift not found");
      if (shift.closedAt) throw httpError(409, "This shift is already closed");
      const now = new Date();
      const expected = await expectedCash(tx, shift);
      const closed = await tx.posShift.update({ where: { id }, data: { closedAt: now, closedBy: staff(req).sub, expectedCashPaise: expected, countedCashPaise: input.countedCashPaise, notes: input.notes } });
      return { ...closed, differencePaise: input.countedCashPaise - expected };
    });
  });

  app.get("/pos/shifts", { config: { care: "commercial" }, preHandler: staffGuard("pharmacy:reports") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.posShift.findMany({ where: inScope(req), orderBy: { openedAt: "desc" }, take: 40 });
      const names = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.openedBy))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
      return rows.map((r) => ({ ...r, cashier: names.get(r.openedBy) ?? null, differencePaise: r.countedCashPaise !== null && r.expectedCashPaise !== null ? r.countedCashPaise - r.expectedCashPaise : null }));
    }),
  );

  // ── the sale ──
  app.post("/pos/sales", { config: { care: dispensingCare }, preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const input = posSaleInput.parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = await prefixOf(db, tenantId);
    const { branchId, branchCode } = req.access!;
    return once(db, req, reply, 201, async (tx) => {
      const shift = await openShift(tx, branchId, staff(req).sub);
      if (!shift) throw httpError(409, "Open your shift before selling");
      if (input.patientId && !(await tx.patient.findUnique({ where: { id: input.patientId } }))) throw httpError(404, "Patient not found");
      await lockPatientMoney(tx, tenantId, input.patientId);
      if (input.consultationId) {
        if (!input.patientId) throw httpError(400, "A prescription sale needs the patient");
        const c = await tx.consultation.findFirst({ where: { id: input.consultationId, patientId: input.patientId } });
        if (!c) throw httpError(404, "Prescription not found for this patient");
        if (!c.completedAt) throw httpError(409, "The doctor has not signed this prescription yet");
        if (await tx.dispense.findFirst({ where: { consultationId: c.id, voidedAt: null } })) throw httpError(409, "This prescription was already dispensed");
      }
      const want = new Map<string, number>();
      for (const i of input.items) want.set(i.medicineId, (want.get(i.medicineId) ?? 0) + i.qty);
      const meds = await tx.medicine.findMany({ where: { id: { in: [...want.keys()] }, active: true }, orderBy: { id: "asc" } }); // one order for everyone, so two sales never wait on each other
      if (meds.length !== want.size) throw httpError(404, "Medicine not found");
      const { seller } = await issuerOf(tx, tenantId, branchId);
      const rx = await prescribedBy(tx, { ...input, tenantId, seller, medicines: meds });
      const exempt = await inpatientExempt(tx, tenantId, input.patientId);

      const subtotal = meds.reduce((s, m) => s + m.pricePaise * want.get(m.id)!, 0);
      const discount = Math.min(subtotal, input.discountPaise ?? Math.round((subtotal * (input.discountPercent ?? 0)) / 100));
      const allowed = await allowDiscount(req, tx, { context: "POS", permission: "pharmacy:pos", subtotalPaise: subtotal, discountPaise: discount, reason: input.discountReason, approvalId: input.discountApprovalId, patientId: input.patientId });
      // The patient's package pays for medicines up to its limit, when the counter picked it. Not a discount anyone decided, so it comes after that check.
      const included = input.packageSaleId && input.patientId ? await coverMedicines(tx, { saleId: input.packageSaleId, patientId: input.patientId, branchId, amountPaise: subtotal - discount }) : [];
      const inPackage = included.reduce((s, x) => s + x.paise, 0);
      const total = subtotal - discount - inPackage;
      const paid = input.payments.reduce((s, p) => s + p.amountPaise, 0);
      if (paid > total) throw httpError(400, "Payments add up to more than the total");
      if (paid < total && !input.patientId) throw httpError(400, `Collect the full ${(total / 100).toFixed(2)} from a walk-in customer`);

      const safety = await checkSale(tx, { patientId: input.patientId, consultationId: input.consultationId, medicines: meds, acknowledgements: input.acknowledgements });

      const picks = [];
      for (const m of meds) picks.push(...(await allocateFefo(tx, { branchId, medicine: m, qty: want.get(m.id)! })));
      const invoice = await createInvoice(tx, {
        tenantId, tenantPrefix: prefix, branch: { id: branchId, code: branchCode }, patientId: input.patientId, customerName: input.customerName, customerPhone: input.customerPhone,
        customerGstin: input.customerGstin, customerAddress: input.customerAddress, customerState: input.customerState,
        source: "PHARMACY", createdBy: staff(req).sub, payments: input.payments, shiftId: shift.id, discountPaise: discount + inPackage, agreedPaise: inPackage, discountReason: [included[0] ? `In package ${included[0].saleNo}` : "", allowed.reason].filter(Boolean).join(". ") || undefined, discountApprovedBy: allowed.approvedBy, note: [input.prescriber ? `Prescriber: ${input.prescriber}` : "", included[0] ? `${(inPackage / 100).toFixed(2)} in package ${included[0].saleNo}` : ""].filter(Boolean).join(". ") || undefined,
        lines: meds.map((m) => ({ kind: "MEDICINE" as const, description: `${m.name}${m.strength ? ` ${m.strength}` : ""}`, quantity: want.get(m.id)!, unitPaise: m.pricePaise, ...medicineLine(m, exempt) })),
      });
      await usedOn(tx, allowed, invoice.id);
      const sale = await tx.dispense.create({
        data: { tenantId, branchId, patientId: input.patientId, customerName: input.customerName, customerPhone: input.customerPhone, customerAddress: input.customerAddress, ...rx.record, consultationId: input.consultationId, invoiceId: invoice.id, shiftId: shift.id, safetyCheck: safety.safetyCheck, createdBy: staff(req).sub },
      });
      await tx.dispenseLine.createMany({ data: picks.map((p) => ({ tenantId, dispenseId: sale.id, medicineId: p.medicineId, batchId: p.batchId, qty: p.qty, unitPaise: p.unitPaise, amountPaise: p.qty * p.unitPaise, scheduleClass: meds.find((m) => m.id === p.medicineId)!.scheduleClass })) });
      await tx.stockMovement.createMany({ data: picks.map((p) => ({ tenantId, branchId, medicineId: p.medicineId, batchId: p.batchId, type: "DISPENSE" as const, qty: -p.qty, refType: "dispense", refId: sale.id, createdBy: staff(req).sub })) });
      await safety.keep({ tenantId, dispenseId: sale.id, by: staff(req).sub });
      if (included.length) await recordMedicines(tx, tenantId, staff(req).sub, included, invoice.id);
      return { saleId: sale.id, invoice, warnings: [...invoice.taxWarnings, ...rx.warnings], changePaise: 0 };
    });
  });

  // Recent sales (for reprints and returns), searchable by invoice number, customer or phone.
  app.get("/pos/sales", { preHandler: staffGuard("pharmacy:pos") }, async (req) => {
    const { q, date } = z.object({ q: z.string().trim().max(60).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    const range = istDay(date ?? todayIst());
    return withTenant(db, staff(req).tid, (tx) =>
      tx.dispense.findMany({
        where: {
          ...inScope(req),
          ...(q ? { invoice: { OR: [{ invoiceNo: { contains: q, mode: "insensitive" } }, { customerName: { contains: q, mode: "insensitive" } }, { customerPhone: { contains: q } }, { patient: { fullName: { contains: q, mode: "insensitive" } } }] } } : { createdAt: { gte: range.from, lt: range.to } }),
        },
        include: { invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, refundedPaise: true, creditedPaise: true, customerName: true, patient: { select: { fullName: true } } } }, lines: true, returns: { select: { id: true, amountPaise: true } } },
        orderBy: { createdAt: "desc" },
        take: 60,
      }),
    );
  });

  // The counter prints its own bill: a cashier needs this without needing access to billing.
  // Packages this customer bought that still include medicines, for the counter to offer.
  app.get("/pos/patients/:id/packages", { preHandler: staffGuard("pharmacy:pos") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.patientPackage.findMany({ where: { patientId: id, ...inScope(req), status: "ACTIVE", expiresOn: { gte: new Date(`${todayIst()}T00:00:00Z`) }, items: { some: { kind: "MEDICINE" } } }, include: { items: { where: { kind: "MEDICINE" } } }, orderBy: { expiresOn: "asc" } }));
    return rows.filter((s) => !s.branchIds.length || s.branchIds.includes(req.access!.branchId)).map((s) => ({ id: s.id, saleNo: s.saleNo, name: s.name, leftPaise: s.items.reduce((a, i) => a + i.limitPaise! - i.usedPaise, 0) })).filter((s) => s.leftPaise > 0);
  });
  app.get("/pos/sales/:id/receipt.pdf", { preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { format } = z.object({ format: z.enum(["a4", "thermal"]).default("thermal") }).parse(req.query);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    const out = await withTenant(db, tenant.id, async (tx) => {
      const sale = await tx.dispense.findFirst({ where: { id, ...inScope(req) }, select: { invoiceId: true } });
      if (!sale?.invoiceId) throw httpError(404, "Sale not found");
      return loadPharmBill(db, tx, tenant, sale.invoiceId, req.access!.branchIds);
    });
    if (!out) throw httpError(404, "Sale not found");
    const code = await barcodePng(out.number, { height: 8, scale: 2 });
    const pdf = await (format === "thermal" ? rollReceiptPdf(out, code) : a4BillPdf(out, code));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${out.number}.pdf"`).header("cache-control", "private, no-store").send(pdf);
  });

  app.get("/pos/sales/:id", { preHandler: staffGuard("pharmacy:pos") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const sale = await tx.dispense.findFirst({ where: { id, ...inScope(req) }, include: { lines: { include: { batch: { select: { batchNo: true, expiryDate: true } }, } }, returns: { include: { lines: true } } } });
      if (!sale) throw httpError(404, "Sale not found");
      const invoice = sale.invoiceId ? await tx.invoice.findUnique({ where: { id: sale.invoiceId }, include: invoiceInclude }) : null;
      const medicines = await tx.medicine.findMany({ where: { id: { in: sale.lines.map((l) => l.medicineId) } }, select: { id: true, name: true, strength: true } });
      const returned = new Map<string, number>();
      for (const r of sale.returns) for (const l of r.lines) returned.set(l.dispenseLineId, (returned.get(l.dispenseLineId) ?? 0) + l.qty);
      return { ...sale, invoice, lines: sale.lines.map((l) => ({ ...l, medicine: medicines.find((m) => m.id === l.medicineId), returnedQty: returned.get(l.id) ?? 0 })) };
    });
  });

  // ── returns ──
  app.post("/pos/returns", { config: { care: "continue" }, preHandler: staffGuard("pharmacy:returns") }, async (req, reply) => {
    const input = saleReturnInput.parse(req.body);
    const tenantId = staff(req).tid;
    const { branchId, branchCode } = req.access!;
    return once(db, req, reply, 201, async (tx) => {
      const at = await tx.dispense.findFirst({ where: { id: input.dispenseId, ...inScope(req) }, select: { id: true, patientId: true, invoiceId: true } });
      if (!at || !at.invoiceId) throw httpError(404, "Sale not found");
      const shift = await openShift(tx, branchId, staff(req).sub);
      await lockPatientMoney(tx, tenantId, at.patientId);
      await tx.$queryRaw`SELECT id FROM hms.invoices WHERE id = ${at.invoiceId}::uuid FOR NO KEY UPDATE`; // two returns of the same bill take turns
      const sale = await tx.dispense.findUniqueOrThrow({ where: { id: at.id }, include: { lines: true, returns: { include: { lines: true } } } });
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: at.invoiceId } });
      if (inv.status === "VOID" || sale.voidedAt) throw httpError(409, "This bill was voided and its medicines are already back in stock");
      const already = new Map<string, number>();
      for (const r of sale.returns) for (const l of r.lines) already.set(l.dispenseLineId, (already.get(l.dispenseLineId) ?? 0) + l.qty);
      const valueBefore = sale.returns.flatMap((r) => r.lines).reduce((a, l) => a + l.amountPaise, 0);

      const ratio = inv.subtotalPaise === 0 ? 1 : inv.totalPaise / inv.subtotalPaise; // any discount is shared out across the lines
      let value = 0;
      const lines: { dispenseLineId: string; qty: number; amountPaise: number }[] = [];
      for (const it of input.items) {
        const line = sale.lines.find((l) => l.id === it.dispenseLineId);
        if (!line) throw httpError(404, "Line not found on this sale");
        const left = line.qty - (already.get(line.id) ?? 0);
        if (it.qty > left) throw httpError(409, `Only ${left} of this item can still be returned`);
        already.set(line.id, (already.get(line.id) ?? 0) + it.qty);
        // Rounding a shared discount can be a few paise out: never more than the bill in all, and exactly the bill once everything is back.
        const amountPaise = Math.min(Math.round(line.unitPaise * it.qty * ratio), inv.totalPaise - valueBefore - value);
        value += amountPaise;
        lines.push({ dispenseLineId: line.id, qty: it.qty, amountPaise });
      }
      if (sale.lines.every((l) => (already.get(l.id) ?? 0) === l.qty)) { const rest = inv.totalPaise - valueBefore - value; lines[lines.length - 1]!.amountPaise += rest; value += rest; }
      // What comes back first lowers what the customer still owes; only the rest is money to hand over, and never more than was paid.
      const credit = Math.min(value, Math.max(0, dueOn(inv)));
      const refund = Math.min(value - credit, inv.paidPaise - inv.refundedPaise);
      authorize(req, "pharmacy:returns", { amountPaise: refund });
      const year = financialYear(new Date());
      const seq = await nextSeq(tx, tenantId, `return:${year}`);
      const ret = await tx.saleReturn.create({
        data: { tenantId, branchId, dispenseId: sale.id, returnNo: `RET-${branchCode}-${year}-${String(seq).padStart(5, "0")}`, reason: input.reason, refundMethod: input.refundMethod, amountPaise: refund, creditPaise: credit, createdBy: staff(req).sub },
      });
      await tx.saleReturnLine.createMany({ data: lines.map((l) => ({ tenantId, returnId: ret.id, ...l })) });
      const back = lines.map((l) => ({ ...sale.lines.find((x) => x.id === l.dispenseLineId)!, back: l.qty })).sort((a, b) => a.medicineId.localeCompare(b.medicineId) || a.batchId.localeCompare(b.batchId));
      for (const l of back) await restock(tx, { tenantId, branchId: sale.branchId, batchId: l.batchId, medicineId: l.medicineId, qty: l.back, by: staff(req).sub, refId: ret.id });
      if (credit > 0) await addCredit(tx, { tenantId, invoiceId: inv.id, kind: "RETURN", amountPaise: credit, reason: `Sale return ${ret.returnNo}`, reference: ret.returnNo, by: staff(req).sub });
      if (refund > 0) await refundInvoice(tx, { tenantId, invoiceId: inv.id, amountPaise: refund, ...(input.refundMethod === "ADVANCE" ? { to: "ADVANCE" as const } : { to: "MONEY" as const, method: input.refundMethod }), otherMethodReason: input.otherMethodReason, unclearedOk: input.unclearedOk, shiftId: shift?.id, ownCreditNote: true, reason: `Sale return ${ret.returnNo}: ${input.reason}`, by: staff(req).sub });
      // Medicines a package paid for: once the whole sale is back, its limit is free again.
      if (sale.lines.every((l) => (already.get(l.id) ?? 0) === l.qty)) await releaseUses(tx, { invoiceId: inv.id }, staff(req).sub, `Returned, ${ret.returnNo}`);
      // The goods came back, so the value and the tax on them come off the bill, whether or not money was handed back.
      const billed = await tx.invoiceLine.findMany({ where: { invoiceId: inv.id }, select: { id: true, medicineId: true, description: true } });
      const names = await tx.medicine.findMany({ where: { id: { in: sale.lines.map((l) => l.medicineId) } }, select: { id: true, name: true, strength: true } });
      const lineOf = (medicineId: string) => { const m = names.find((x) => x.id === medicineId); return billed.find((b) => b.medicineId === medicineId) ?? billed.find((b) => m && b.description === `${m.name}${m.strength ? ` ${m.strength}` : ""}`); };
      const credited = lines.map((l) => ({ invoiceLineId: lineOf(sale.lines.find((x) => x.id === l.dispenseLineId)!.medicineId)?.id, amountPaise: l.amountPaise, quantity: l.qty }));
      const creditNote = await issueCreditNote(tx, {
        tenantId, invoiceId: inv.id, kind: "RETURN", reason: input.reason, by: staff(req).sub, saleReturnId: ret.id,
        // Once everything is back the note takes all that is left, so that it never misses a paisa of a shared discount.
        ...(sale.lines.every((l) => (already.get(l.id) ?? 0) === l.qty) ? {} : credited.every((c) => c.invoiceLineId) ? { lines: credited as { invoiceLineId: string; amountPaise: number; quantity: number }[] } : { amountPaise: value }),
      });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "sale.return", entity: "sale_return", entityId: ret.id, meta: { returnNo: ret.returnNo, refundPaise: refund, creditPaise: credit, method: input.refundMethod } } });
      return { ...ret, lines, refundedPaise: refund, creditedPaise: credit, creditNote };
    });
  });

  app.get("/pos/returns", { preHandler: staffGuard("pharmacy:returns") }, async (req) =>
    withTenant(db, staff(req).tid, (tx) => tx.saleReturn.findMany({ where: inScope(req), include: { lines: true, creditNotes: { select: { id: true, noteNo: true } }, dispense: { select: { invoice: { select: { invoiceNo: true } } } } }, orderBy: { createdAt: "desc" }, take: 60 })),
  );

  // The counter hands the credit note over with the refund, without needing to see the hospital's other bills.
  app.get("/pos/returns/:id/credit-note.pdf", { preHandler: staffGuard("pharmacy:returns") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const note = await withTenant(db, staff(req).tid, async (tx) => {
      const ret = await tx.saleReturn.findFirst({ where: { id, ...inScope(req) }, select: { creditNotes: { select: { id: true } } } });
      if (!ret?.creditNotes[0]) throw httpError(404, "This return has no credit note");
      return loadCreditNote(tx, ret.creditNotes[0].id, req.access!.branchIds);
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${note.number}.pdf"`).header("cache-control", "private, no-store").send(await creditNotePdf(note, await barcodePng(note.number, { height: 8, scale: 2 })));
  });

  // ── bills on hold ──
  // One person's, in one branch, for a day. Kept here and not in the browser, so that closing the tab loses nothing and no patient's name stays on the computer.
  const HELD_FOR = 86_400_000;
  app.get("/pos/held", { preHandler: staffGuard("pharmacy:pos") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.heldBill.findMany({ where: { branchId: req.access!.branchId, heldBy: staff(req).sub, createdAt: { gt: new Date(Date.now() - HELD_FOR) } }, include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } } }, orderBy: { createdAt: "desc" }, take: 20 });
      return rows.map((h) => ({ id: h.id, createdAt: h.createdAt, patient: h.patient, ...(h.content as Omit<z.infer<typeof heldBillInput>, "patientId">) }));
    }));
  app.post("/pos/held", { config: { care: "always" }, preHandler: staffGuard("pharmacy:pos") }, async (req, reply) => {
    const { patientId, ...content } = heldBillInput.parse(req.body), { tid: tenantId, sub } = staff(req), mine = { branchId: req.access!.branchId, heldBy: sub };
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      if (patientId && !(await tx.patient.count({ where: { id: patientId } }))) throw httpError(404, "Patient not found");
      if ((await tx.medicine.count({ where: { id: { in: content.lines.map((l) => l.medicineId) } } })) !== new Set(content.lines.map((l) => l.medicineId)).size) throw httpError(404, "Medicine not found");
      await tx.heldBill.deleteMany({ where: { createdAt: { lte: new Date(Date.now() - HELD_FOR) } } });
      if ((await tx.heldBill.count({ where: mine })) >= 10) throw httpError(409, "Ten bills are on hold. Finish or clear one before holding another.", { code: "HELD_FULL" });
      return tx.heldBill.create({ data: { tenantId, ...mine, patientId: patientId ?? null, content }, select: { id: true } });
    }));
  });
  app.delete("/pos/held/:id", { config: { care: "always" }, preHandler: staffGuard("pharmacy:pos") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { count } = await withTenant(db, staff(req).tid, (tx) => tx.heldBill.deleteMany({ where: { id, branchId: req.access!.branchId, heldBy: staff(req).sub } }));
    if (!count) throw httpError(404, "This bill is no longer on hold");
    return { ok: true };
  });

  // ── dashboard cards for the pharmacy home screen ──
  app.get("/pharmacy/dashboard", { preHandler: staffGuard("pharmacy:read") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const { from, to } = istDay(todayIst());
      const today = startOfToday();
      const sales = await tx.invoice.aggregate({ where: { source: "PHARMACY", status: { not: "VOID" }, createdAt: { gte: from, lt: to }, ...inScope(req) }, _sum: { totalPaise: true }, _count: { _all: true } });
      const returns = await tx.saleReturn.aggregate({ where: { createdAt: { gte: from, lt: to }, ...inScope(req) }, _sum: { amountPaise: true, creditPaise: true }, _count: { _all: true } });
      const meds = await tx.medicine.findMany({ where: { active: true } });
      const totals = await stockTotals(tx, req.access!.branchIds);
      const low = meds.filter((m) => (totals.get(m.id)?.onHand ?? 0) <= m.reorderLevel).length;
      const soon = await tx.stockBatch.count({ where: { ...inScope(req), qtyOnHand: { gt: 0 }, expiryDate: { gt: today, lte: addDays(today, 60) } } });
      const expired = await tx.stockBatch.count({ where: { ...inScope(req), qtyOnHand: { gt: 0 }, expiryDate: { lte: today } } });
      const waiting = await tx.consultation.count({ where: { completedAt: { gte: addDays(new Date(), -3) }, items: { some: {} }, dispenses: { none: { voidedAt: null } }, appointment: inScope(req) } });
      const top = await tx.dispenseLine.groupBy({ by: ["medicineId"], where: { dispense: { createdAt: { gte: from, lt: to }, voidedAt: null, ...inScope(req) } }, _sum: { qty: true, amountPaise: true }, orderBy: { _sum: { amountPaise: "desc" } }, take: 5 });
      const names = new Map(meds.map((m) => [m.id, `${m.name}${m.strength ? ` ${m.strength}` : ""}`]));
      const shift = await tx.posShift.findFirst({ where: { branchId: req.access!.branchId, openedBy: staff(req).sub, closedAt: null } });
      return {
        salesPaise: sales._sum.totalPaise ?? 0, salesCount: sales._count._all, returnsPaise: (returns._sum.amountPaise ?? 0) + (returns._sum.creditPaise ?? 0), returnsCount: returns._count._all,
        lowStock: low, expiringSoon: soon, expired, waitingPrescriptions: waiting, shiftOpen: !!shift,
        topItems: top.map((t) => ({ medicineId: t.medicineId, name: names.get(t.medicineId) ?? "Medicine", qty: t._sum.qty ?? 0, amountPaise: t._sum.amountPaise ?? 0 })),
      };
    }),
  );
}
