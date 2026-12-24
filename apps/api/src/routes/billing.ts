import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { closingInput, createInvoiceInput, profileInput, refundInput, updateFeeInput, voidInput } from "@hms/contracts";
import { taxInside, type PaymentGateway } from "@hms/billing-core";
import { enqueueManual } from "@hms/notifications";
import { effectivePlan, hasFeature } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { adjustPatientAdvance, createInvoice, createPatientAdvance, dueOn, invoiceInclude, istDay, recordPayment, refundInvoice } from "../billing";
import { authorize, inScope } from "../authz";
import { depositCare } from "../care";
import { advanceReceiptPdf, gstInvoicePdf, patientInvoicePdf, thermalReceiptPdf } from "../pdf";
import { loadPharmBill } from "../pharmBill";
import { allowDiscount, belowList, usedOn } from "../discounts";
import { staff, staffGuard, todayIst } from "../guards";
import { once } from "../idempotency";
import { moneyBetween, postingDay } from "../money";
import { httpError } from "../util";
import { voidInvoice } from "../voids";

const dateQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(todayIst()) });

export interface Profile { legalName: string; address: string; phone: string; gstin: string; upiVpa: string; drugLicence: string }

async function getProfile(tx: TenantTx, tenantId: string, fallbackName: string): Promise<Profile> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "profile" } } });
  return { legalName: fallbackName, address: "", phone: "", gstin: "", upiVpa: "", drugLicence: "", ...((row?.value as Partial<Profile> | undefined) ?? {}) };
}

/** GST per rate with the CGST/SGST split, scaled for any discount. */
export function taxBreakup(inv: { subtotalPaise: number; totalPaise: number; lines: { amountPaise: number; gstPercent: number }[] }) {
  const byRate = new Map<number, number>();
  for (const l of inv.lines) if (l.gstPercent > 0) byRate.set(l.gstPercent, (byRate.get(l.gstPercent) ?? 0) + l.amountPaise);
  return [...byRate.entries()].map(([rate, gross]) => {
    const net = inv.subtotalPaise === 0 ? 0 : Math.round((gross * inv.totalPaise) / inv.subtotalPaise);
    const tax = taxInside(net, rate);
    const cgst = Math.floor(tax / 2);
    return { gstPercent: rate, taxablePaise: net - tax, cgstPaise: cgst, sgstPaise: tax - cgst };
  });
}

export default async function billingRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  // ── price list ──
  app.get("/fee-items", { preHandler: staffGuard("billing:read") }, async (req) =>
    withTenant(db, staff(req).tid, (tx) => tx.feeItem.findMany({ where: { active: true }, orderBy: { name: "asc" } })),
  );

  app.patch("/fee-items/:id", { config: { care: "normal" }, preHandler: staffGuard("billing:close") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { pricePaise } = updateFeeInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const item = await tx.feeItem.update({ where: { id }, data: { pricePaise } });
      await tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "fee.update", entity: "fee_item", entityId: id, meta: { pricePaise } } });
      return item;
    });
  });

  // ── invoices ──
  app.get("/invoices", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object({
      status: z.enum(["UNPAID", "PARTIAL", "PAID", "VOID"]).optional(),
      patientId: z.string().uuid().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      q: z.string().trim().max(60).optional(),
    }).parse(req.query);
    const range = q.date ? istDay(q.date) : null;
    return withTenant(db, staff(req).tid, (tx) =>
      tx.invoice.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.patientId ? { patientId: q.patientId } : {}),
          ...inScope(req),
          ...(range ? { createdAt: { gte: range.from, lt: range.to } } : {}),
          ...(q.q ? { OR: [{ invoiceNo: { contains: q.q, mode: "insensitive" } }, { patient: { fullName: { contains: q.q, mode: "insensitive" } } }] } : {}),
        },
        include: { patient: { select: { id: true, fullName: true, patientNo: true } }, branch: { select: { code: true, name: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
  });

  app.get("/invoices/:id", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return withTenant(db, staff(req).tid, async (tx) => {
      const inv = await tx.invoice.findFirstOrThrow({ where: { id, ...inScope(req) }, include: invoiceInclude });
      return { ...inv, duePaise: ["VOID", "REFUNDED"].includes(inv.status) ? 0 : dueOn(inv), hospital: await getProfile(tx, tenant.id, tenant.name), taxBreakup: taxBreakup(inv), gatewayEnabled: !!gateway };
    });
  });

  app.get("/invoices/:id/pdf", { preHandler: staffGuard("billing:read") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { format } = z.object({ format: z.enum(["a4", "thermal"]).default("a4") }).parse(req.query);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    const data = await withTenant(db, tenant.id, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, include: { ...invoiceInclude, branch: { select: { name: true, address: true, phone: true } } } });
      if (!inv) throw httpError(404, "Invoice not found");
      const profile = await getProfile(tx, tenant.id, tenant.name);
      // A pharmacy sale prints as a GST bill with batch, expiry and HSN; everything else as the plain invoice.
      return { inv, profile, pharm: inv.source === "PHARMACY" ? await loadPharmBill(db, tx, tenant, id, req.access!.branchIds, profile) : null };
    });
    const { inv, profile, pharm } = data;
    if (pharm) {
      const out = await (format === "thermal" ? thermalReceiptPdf(pharm.bill, pharm.seller) : gstInvoicePdf(pharm.bill, pharm.seller));
      return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${inv.invoiceNo}.pdf"`).send(out);
    }
    const pdf = await patientInvoicePdf(inv as never, { name: profile.legalName, branchName: inv.branch.name, address: profile.address || inv.branch.address, phone: profile.phone || inv.branch.phone, gstin: profile.gstin });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${inv.invoiceNo}.pdf"`).send(pdf);
  });

  app.post("/invoices", { config: { care: "normal" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const input = createInvoiceInput.parse(req.body);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id: input.patientId } }))) throw httpError(404, "Patient not found");
      if (input.appointmentId && !(await tx.appointment.findFirst({ where: { id: input.appointmentId, patientId: input.patientId } }))) throw httpError(404, "Appointment not found");
      const subtotal = input.lines.reduce((a, l) => a + l.quantity * l.unitPaise, 0);
      if (input.discountPaise > subtotal) throw httpError(400, "Discount cannot be more than the bill");
      const allowed = await allowDiscount(req, tx, { context: "BILL", permission: "billing:write", subtotalPaise: subtotal, discountPaise: input.discountPaise, ...(await belowList(tx, input.lines)), reason: input.discountReason, approvalId: input.discountApprovalId, patientId: input.patientId });
      const inv = await createInvoice(tx, { tenantId, tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch: { id: req.access!.branchId, code: req.access!.branchCode }, source: "MANUAL", createdBy: staff(req).sub, ...input, discountReason: allowed.reason, discountApprovedBy: allowed.approvedBy });
      await usedOn(tx, allowed, inv.id);
      // A price below the list is a discount without the name, so it leaves the same trail.
      if (allowed.reason && input.discountPaise === 0) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "invoice.below_list", entity: "invoice", entityId: inv.id, meta: { reason: allowed.reason, approvedBy: allowed.approvedBy ?? null } } });
      return inv;
    });
  });

  app.post("/invoices/:id/payments", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const bodySchema = z.object({
      amountPaise: z.number().int().min(1),
      method: z.enum(["CASH", "UPI", "CARD", "INSURANCE", "CHEQUE", "BANK_TRANSFER", "ADVANCE"]),
      reference: z.string().trim().max(80).optional(),
    });
    const input = bodySchema.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) } });
      if (!inv) throw httpError(404, "Invoice not found");
      authorize(req, "billing:write", { amountPaise: input.amountPaise });

      if (input.method === "ADVANCE") {
        if (!inv.patientId) throw httpError(400, "Cannot pay from advance for walk-in customer without patient profile");
        await adjustPatientAdvance(tx, tenantId, id, inv.patientId, input.amountPaise, staff(req).sub);
      } else {
        await recordPayment(tx, tenantId, id, {
          amountPaise: input.amountPaise,
          method: input.method,
          reference: input.reference,
          receivedBy: staff(req).sub,
        });
      }
      return tx.invoice.findUniqueOrThrow({ where: { id }, include: invoiceInclude });
    });
  });

  // ── Patient Advances / Deposits ──

  app.post("/patients/:id/advances", { config: { care: depositCare }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({
      amountPaise: z.number().int().min(100),
      method: z.enum(["CASH", "UPI", "CARD", "INSURANCE", "CHEQUE", "BANK_TRANSFER"]),
      reference: z.string().trim().max(80).optional(),
      notes: z.string().trim().max(300).optional(),
    }).parse(req.body);

    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id } });
      if (!patient) throw httpError(404, "Patient not found");
      authorize(req, "billing:write", { amountPaise: body.amountPaise });

      const adv = await createPatientAdvance(tx, {
        tenantId,
        branchId: req.access!.branchId,
        patientId: id,
        amountPaise: body.amountPaise,
        method: body.method,
        reference: body.reference,
        notes: body.notes,
        receivedBy: staff(req).sub,
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          actorIdentityId: staff(req).sub,
          action: "patient.advance",
          entity: "patient_advance",
          entityId: adv.id,
          meta: { receiptNo: adv.receiptNo, amountPaise: adv.amountPaise },
        },
      });

      return adv;
    });
  });

  app.get("/patients/:id/advances", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const advances = await tx.patientAdvance.findMany({
        where: { tenantId, patientId: id },
        orderBy: { createdAt: "desc" },
      });
      const totalAdvancePaise = advances.reduce((s, a) => s + a.amountPaise, 0);
      const availableBalancePaise = advances.reduce((s, a) => s + a.balancePaise, 0);
      return { advances, totalAdvancePaise, availableBalancePaise };
    });
  });

  app.get("/billing/advances", { preHandler: staffGuard("billing:read") }, async (req) => {
    return withTenant(db, staff(req).tid, async (tx) => {
      return tx.patientAdvance.findMany({
        where: inScope(req),
        include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
    });
  });

  app.get("/advances/:id/receipt.pdf", { preHandler: staffGuard("billing:read") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const profile = await db.tenantProfile.findUnique({ where: { tenantId } });

    const adv = await withTenant(db, tenantId, async (tx) => {
      return tx.patientAdvance.findUnique({
        where: { id },
        include: { patient: { select: { fullName: true, patientNo: true, phone: true } } },
      });
    });
    if (!adv) throw httpError(404, "Advance receipt not found");

    const pdf = await advanceReceiptPdf({
      hospital: {
        name: profile?.legalName || tenant.name,
        address: profile?.addressLine1,
        phone: profile?.contactPhone,
        gstin: profile?.gstin,
      },
      receiptNo: adv.receiptNo,
      createdAt: adv.createdAt,
      patient: {
        name: adv.patient.fullName,
        patientNo: adv.patient.patientNo,
        phone: adv.patient.phone,
      },
      amountPaise: adv.amountPaise,
      balancePaise: adv.balancePaise,
      method: adv.method,
      reference: adv.reference,
      notes: adv.notes,
    });

    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `inline; filename="receipt-${adv.receiptNo}.pdf"`)
      .send(pdf);
  });

  // Void is only possible before any money is taken; medicines given out on the bill have to be back first (voids.ts).
  app.post("/invoices/:id/void", { config: { care: "normal" }, preHandler: staffGuard("billing:close") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = voidInput.parse(req.body ?? {});
    const tenantId = staff(req).tid;
    return once(db, req, reply, 200, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, select: { totalPaise: true } });
      if (!inv) throw httpError(404, "Invoice not found");
      authorize(req, "billing:close", { amountPaise: inv.totalPaise });
      const { returnedToStock } = await voidInvoice(tx, { tenantId, invoiceId: id, by: staff(req).sub, ...input });
      return { ...(await tx.invoice.findUniqueOrThrow({ where: { id }, include: invoiceInclude })), returnedToStock };
    });
  });

  // ── refunds: owner or admin, only up to what was paid, always with a reason ──
  app.post("/invoices/:id/refunds", { config: { care: "normal" }, preHandler: staffGuard("billing:refund") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = refundInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.invoice.findFirst({ where: { id, ...inScope(req) }, select: { id: true } }))) throw httpError(404, "Invoice not found");
      authorize(req, "billing:refund", { amountPaise: input.amountPaise });
      await refundInvoice(tx, { tenantId, invoiceId: id, ...input, by: staff(req).sub });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "invoice.refund", entity: "invoice", entityId: id, meta: { ...input } } });
      return tx.invoice.findUniqueOrThrow({ where: { id }, include: invoiceInclude });
    });
  });

  // ── hospital profile: name, address, GSTIN and UPI id for receipts ──
  app.get("/settings/profile", { preHandler: staffGuard("billing:read") }, async (req) => {
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return withTenant(db, tenant.id, (tx) => getProfile(tx, tenant.id, tenant.name));
  });
  app.put("/settings/profile", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const input = profileInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "profile" } }, update: { value: { ...input } }, create: { tenantId, key: "profile", value: { ...input } } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.profile", entity: "tenant_settings" } });
      return input;
    });
  });

  // ── online payment link (gateway) ──
  app.post("/invoices/:id/payment-link", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    if (!gateway) throw httpError(503, "Online payments are not set up for this deployment");
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { sendSms } = z.object({ sendSms: z.boolean().default(false) }).parse(req.body ?? {});
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return once(db, req, reply, 201, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, include: { patient: true } });
      if (!inv) throw httpError(404, "Invoice not found");
      const due = dueOn(inv);
      if (inv.status === "VOID" || inv.status === "REFUNDED" || due <= 0) throw httpError(409, "Nothing is due on this invoice");
      const link = await gateway.createPaymentLink({
        amountPaise: due, reference: inv.id, description: `${tenant.name} bill ${inv.invoiceNo}`, customerName: inv.patient?.fullName ?? inv.customerName ?? undefined,
        customerPhone: (inv.patient?.phone ?? inv.customerPhone) ? `+91${inv.patient?.phone ?? inv.customerPhone}` : undefined, notes: { tenantId: tenant.id, invoiceId: inv.id },
      });
      await tx.paymentLink.create({ data: { tenantId: tenant.id, invoiceId: inv.id, gatewayRef: link.gatewayRef, url: link.url, amountPaise: due } });
      let sms = false;
      if (sendSms && inv.patientId && hasFeature(effectivePlan(tenant), "messaging")) sms = await enqueueManual(tx, { tenantId: tenant.id, patientId: inv.patientId!, text: `${tenant.name}: pay your bill ${inv.invoiceNo} of Rs ${(due / 100).toFixed(2)} online: ${link.url}` });
      return { url: link.url, amountPaise: due, smsQueued: sms };
    });
  });

  // ── daily collections and cash closing (per branch) ──
  // Adds up money by the day it counts for and the way it came in: bills, deposits and refunds alike. See MOVES in ../money.
  app.get("/billing/collections", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { date } = dateQuery.parse(req.query);
    const { from, to } = istDay(date);
    return withTenant(db, staff(req).tid, async (tx) => {
      const day = await moneyBetween(tx, req.access!.branchIds, date, date);
      const used = await tx.payment.aggregate({ where: { kind: "ADVANCE", businessDate: new Date(`${date}T00:00:00Z`), ...inScope(req) }, _sum: { amountPaise: true } });
      const issued = await tx.invoice.aggregate({ where: { createdAt: { gte: from, lt: to }, status: { not: "VOID" }, ...inScope(req) }, _sum: { totalPaise: true, paidPaise: true, creditedPaise: true }, _count: { _all: true } });
      const one = !req.access!.viewingAll;
      const closing = one ? await tx.dailyClosing.findFirst({ where: { branchId: req.access!.branchId, date: new Date(`${date}T00:00:00Z`), reopenedAt: null } }) : null;
      const openShifts = await tx.posShift.count({ where: { ...inScope(req), closedAt: null } });
      return {
        date,
        branch: one ? req.access!.branchCode : "all",
        collectedPaise: day.receivedPaise - day.refundedPaise,
        refundedPaise: day.refundedPaise,
        byMethod: day.byMethod,
        byKind: day.byKind,
        /** Deposits used on bills this day. Not money of this day: it was counted when each deposit was received. */
        depositsUsedPaise: used._sum.amountPaise ?? 0,
        paymentCount: day.count,
        invoicesIssued: issued._count._all,
        billedPaise: issued._sum.totalPaise ?? 0,
        outstandingPaise: (issued._sum.totalPaise ?? 0) - (issued._sum.paidPaise ?? 0) - (issued._sum.creditedPaise ?? 0),
        openShifts,
        closing,
        /** Where money taken right now is counted: later than today once today is closed. */
        postingTo: one ? await postingDay(tx, req.access!.branchId, todayIst()) : null,
      };
    });
  });

  // Each branch closes its own day against its own cash drawer. The lock waits for payments being saved, so none is left out, and none can
  // slip into the day afterwards (post_on_open_day in the database).
  const lockDay = (tx: TenantTx, tenantId: string, branchId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`day:${tenantId}:${branchId}`}, 0))`;
  app.post("/billing/closings", { config: { care: "always" }, preHandler: staffGuard("billing:close") }, async (req, reply) => {
    const input = closingInput.parse(req.body);
    if (input.date > todayIst()) throw httpError(400, "A day can be closed only once it has come");
    const tenantId = staff(req).tid, branchId = req.access!.branchId;
    return once(db, req, reply, 201, async (tx) => {
      await lockDay(tx, tenantId, branchId);
      const day = await moneyBetween(tx, [branchId], input.date, input.date);
      const openShifts = await tx.posShift.count({ where: { branchId, closedAt: null } });
      if (openShifts && !input.openShiftsOk) throw httpError(409, `${openShifts} pharmacy counter${openShifts > 1 ? "s have" : " has"} a shift open. Close ${openShifts > 1 ? "them" : "it"} first, or confirm that you are closing the day with ${openShifts > 1 ? "them" : "it"} open.`, { code: "OPEN_SHIFTS", openShifts });
      const closing = await tx.dailyClosing.create({
        data: {
          tenantId, branchId, date: new Date(`${input.date}T00:00:00Z`), expectedCashPaise: day.byMethod["CASH"] ?? 0, countedCashPaise: input.countedCashPaise, totalCollectedPaise: day.receivedPaise - day.refundedPaise,
          basis: "ALL_MONEY", expected: { ...day.byMethod }, counted: { CASH: input.countedCashPaise, ...input.counted }, openShifts, notes: input.notes, closedBy: staff(req).sub,
        },
      }).catch((e) => { if ((e as { code?: string }).code === "P2002") throw httpError(409, "This day is already closed"); throw e; });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "day.close", entity: "daily_closing", entityId: closing.id, meta: { date: input.date, expected: day.byMethod, counted: { CASH: input.countedCashPaise, ...input.counted } } } });
      return { ...closing, differencePaise: closing.countedCashPaise - closing.expectedCashPaise };
    });
  });

  // Opening a closed day again is rare and leaves a trail: the first closing stays on record with who reopened it and why.
  app.post("/billing/closings/:id/reopen", { config: { care: "normal" }, preHandler: staffGuard("billing:reopen") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(10, "Write at least 10 letters on why the day is opened again").max(300) }).parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 200, async (tx) => {
      const c = await tx.dailyClosing.findFirst({ where: { id, ...inScope(req) } });
      if (!c) throw httpError(404, "Closing not found");
      await lockDay(tx, tenantId, c.branchId);
      const done = await tx.dailyClosing.updateMany({ where: { id, reopenedAt: null }, data: { reopenedAt: new Date(), reopenedBy: staff(req).sub, reopenReason: reason } });
      if (done.count === 0) throw httpError(409, "This day has already been opened again");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "day.reopen", entity: "daily_closing", entityId: id, meta: { date: c.date.toISOString().slice(0, 10), reason, expectedCashPaise: c.expectedCashPaise, countedCashPaise: c.countedCashPaise } } });
      return tx.dailyClosing.findUniqueOrThrow({ where: { id } });
    });
  });

  app.get("/billing/closings", { preHandler: staffGuard("billing:read") }, async (req) => {
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.dailyClosing.findMany({ where: inScope(req), orderBy: [{ date: "desc" }, { closedAt: "desc" }], take: 30, include: { branch: { select: { code: true, name: true } } } }));
    const who = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.closedBy, r.reopenedBy]).filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    return rows.map((c) => ({ ...c, closedByName: c.closedBy ? who.get(c.closedBy) ?? null : null, reopenedByName: c.reopenedBy ? who.get(c.reopenedBy) ?? null : null, differencePaise: c.countedCashPaise - c.expectedCashPaise }));
  });
}
