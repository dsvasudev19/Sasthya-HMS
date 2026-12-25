import { randomBytes } from "node:crypto";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { closingInput, createInvoiceInput, logoInput, profileInput, refundInput, voidInput, ymdSchema } from "@hms/contracts";
import { DOC_TITLE, SAC_CHOICES, inForce, ratesFor, type DocType, type PaymentGateway } from "@hms/billing-core";
import { enqueue, messagingOn } from "@hms/notifications";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { adjustPatientAdvance, createInvoice, createPatientAdvance, dueOn, feeTax, invoiceInclude, istDay, recordPayment, refundInvoice } from "../billing";
import { authorize, inScope } from "../authz";
import { depositCare } from "../care";
import { loadBill, loadCreditNote, loadPharmBill } from "../pharmBill";
import { checkRate, getProfile, gstRules, issuerOf, logoOf, taxBreakup } from "../tax";
import { barcodePng } from "../codes";
import { a4BillPdf, advanceReceiptPdf, creditNotePdf, rollReceiptPdf } from "../taxPdf";
import { allowDiscount, belowList, usedOn } from "../discounts";
import { assertPatientPart, companyDue, rupees, whoPays } from "../credits";
import { staff, staffGuard, todayIst } from "../guards";
import { once } from "../idempotency";
import { payLink } from "../payLinks";
import { collect } from "../collect";
import { payPageUrl } from "./payPage";
import { lockPatientMoney, moneyBetween, postingDay } from "../money";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { findBills } from "../search";
import { pageOf, pageParams, searchParam } from "../paging";
import { duesNow } from "../summary";
import { httpError } from "../util";
import { voidInvoice } from "../voids";

/** Today is worked out for each request: a value made when the server started would still be yesterday's after midnight. */
const dateQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => todayIst()) });

export default async function billingRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  // What can be put on a bill. The list itself is kept under /price-list (routes/charges.ts).
  app.get("/fee-items", { preHandler: staffGuard("billing:read") }, async (req) =>
    withTenant(db, staff(req).tid, (tx) => tx.feeItem.findMany({ where: { active: true }, orderBy: { name: "asc" } })),
  );

  // The choices behind every tax box, with the notification each comes from, and what still needs a decision.
  app.get("/billing/tax-setup", { preHandler: staffGuard("billing:read") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const rules = await gstRules(tx), now = new Date(), today = inForce(rules, now);
      const { seller } = await issuerOf(tx, staff(req).tid, req.access!.branchId);
      const room = today.find((r) => r.kind === "ROOM_RENT");
      const open = await tx.feeItem.count({ where: { active: true, taxCategory: "UNSPECIFIED" } });
      return {
        status: seller.status, gstin: seller.gstin, stateCode: seller.stateCode, sacChoices: SAC_CHOICES, serviceRates: ratesFor(rules, "SERVICE_RATE", now), goodsRates: ratesFor(rules, "GOODS_RATE", now),
        roomRent: room ? { ratePercent: room.ratePercent, thresholdPaise: room.thresholdPaise, exemptWardKinds: room.exemptWardKinds, source: room.source, sourceUrl: room.sourceUrl } : null, undecidedItems: open,
      };
    }),
  );

  // ── invoices ──
  app.get("/invoices", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object({
      /** DUE is everything still to be paid, in part or in full. BILLED is every bill but the cancelled ones: what the reports count. */
      status: z.enum(["DUE", "BILLED", "UNPAID", "PARTIAL", "PAID", "REFUNDED", "VOID"]).optional(),
      patientId: z.string().uuid().optional(),
      date: ymdSchema.optional(), from: ymdSchema.optional(), to: ymdSchema.optional(),
      /** Bills of this doctor's visits and admissions. */
      doctorId: z.string().uuid().optional(),
      discounted: z.literal("1").optional(),
      q: z.string().trim().max(60).optional(),
      before: beforeParam,
    }).parse(req.query);
    const first = q.date ?? q.from, last = q.date ?? q.to;
    const range = first || last ? { ...(first ? { gte: istDay(first).from } : {}), ...(last ? { lt: istDay(last).to } : {}) } : null;
    const where = {
      ...(q.status === "DUE" ? { status: { in: ["UNPAID" as const, "PARTIAL" as const] } } : q.status === "BILLED" ? { status: { not: "VOID" as const } } : q.status ? { status: q.status } : {}),
      ...(q.discounted ? { discountPaise: { gt: 0 } } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...inScope(req),
      ...(range ? { AND: [{ createdAt: range }, olderThan(q.before)] } : olderThan(q.before)),
    };
    return withTenant(db, staff(req).tid, async (tx) => {
      const stays = q.doctorId ? (await tx.admission.findMany({ where: { doctorId: q.doctorId, invoiceId: { not: null } }, select: { invoiceId: true } })).map((a) => a.invoiceId!) : [];
      if (q.doctorId) Object.assign(where, { OR: [{ appointment: { doctorId: q.doctorId } }, { id: { in: stays } }] });
      const bills = await tx.invoice.findMany({
        where: q.q ? { id: { in: await findBills(tx, staff(req).tid, q.q, where, 100) } } : where,
        include: { patient: { select: { id: true, fullName: true, patientNo: true } }, branch: { select: { code: true, name: true } } },
        orderBy: NEWEST_FIRST,
        take: 100,
      });
      // What the desk may ask the patient for: a company's part is left out.
      const theirs = await companyDue(tx, bills.map((b) => b.id));
      return bills.map((b) => ({ ...b, patientDuePaise: Math.max(0, dueOn(b) - (theirs.get(b.id) ?? 0)) }));
    });
  });

  // What is still to come in on every open bill, from patients and from companies.
  app.get("/billing/dues", { preHandler: staffGuard("billing:read") }, async (req) => withTenant(db, staff(req).tid, (tx) => duesNow(tx, req.access!.branchIds)));

  app.get("/invoices/:id", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return withTenant(db, staff(req).tid, async (tx) => {
      const inv = await tx.invoice.findFirstOrThrow({ where: { id, ...inScope(req) }, include: { ...invoiceInclude, creditNotes: { select: { id: true, noteNo: true, kind: true, reason: true, totalPaise: true, createdAt: true, withinTime: true }, orderBy: { createdAt: "asc" } } } });
      const { seller } = await issuerOf(tx, tenant.id, inv.branchId);
      return { ...inv, duePaise: dueOn(inv), title: DOC_TITLE[inv.docType as DocType | "INVOICE"], seller: inv.seller ?? seller, hospital: await getProfile(tx, tenant.id, tenant.name), taxBreakup: taxBreakup(inv), gatewayEnabled: !!gateway, payers: await whoPays(tx, inv) };
    });
  });

  app.get("/invoices/:id/pdf", { preHandler: staffGuard("billing:read") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { format } = z.object({ format: z.enum(["a4", "thermal"]).default("a4") }).parse(req.query);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    // A pharmacy sale also shows batch, expiry and maker; everything else about the paper is the same.
    const bill = await withTenant(db, tenant.id, async (tx) => (await loadPharmBill(db, tx, tenant, id, req.access!.branchIds)) ?? loadBill(db, tx, tenant, id, req.access!.branchIds));
    const code = await barcodePng(bill.number, { height: 8, scale: 2 });
    const pdf = await (format === "thermal" ? rollReceiptPdf(bill, code) : a4BillPdf(bill, code));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${bill.number}.pdf"`).header("cache-control", "private, no-store").send(pdf);
  });

  // ── credit notes ──
  app.get("/credit-notes", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object({ q: searchParam, ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where = { ...inScope(req), ...(q.q ? { OR: [{ noteNo: { contains: q.q, mode: "insensitive" as const } }, { invoice: { invoiceNo: { contains: q.q, mode: "insensitive" as const } } }] } : {}) };
      const rows = await tx.creditNote.findMany({
        where, select: { id: true, noteNo: true, kind: true, reason: true, totalPaise: true, valuePaise: true, createdAt: true, withinTime: true, invoice: { select: { id: true, invoiceNo: true, customerName: true, patient: { select: { fullName: true } } } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 100 }),
      });
      return q.page ? { rows, total: await tx.creditNote.count({ where }) } : rows;
    });
  });
  app.get("/credit-notes/:id/pdf", { preHandler: staffGuard("billing:read") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const note = await withTenant(db, staff(req).tid, (tx) => loadCreditNote(tx, id, req.access!.branchIds));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${note.number}.pdf"`).header("cache-control", "private, no-store").send(await creditNotePdf(note, await barcodePng(note.number, { height: 8, scale: 2 })));
  });

  app.post("/invoices", { config: { care: "normal" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const input = createInvoiceInput.parse(req.body);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.patient.findUnique({ where: { id: input.patientId } }))) throw httpError(404, "Patient not found");
      if (input.appointmentId && !(await tx.appointment.findFirst({ where: { id: input.appointmentId, patientId: input.patientId, ...inScope(req) } }))) throw httpError(404, "Appointment not found");
      // A visit has one bill of its own, and this takes its place: without the fee on it, the visit would never be charged.
      if (input.appointmentId && !input.lines.some((l) => l.kind === "CONSULTATION")) throw httpError(400, "Put the consultation on the bill of a visit, or make this bill without the visit");
      const subtotal = input.lines.reduce((a, l) => a + l.quantity * l.unitPaise, 0);
      if (input.discountPaise > subtotal) throw httpError(400, "Discount cannot be more than the bill");
      const fees = await tx.feeItem.findMany({ where: { id: { in: input.lines.flatMap((l) => l.feeItemId ?? []) } } });
      const lines = [];
      for (const { feeItemId, taxCategory, gstPercent, ...l } of input.lines) {
        const fee = feeItemId ? fees.find((f) => f.id === feeItemId) : undefined;
        if (feeItemId && !fee) throw httpError(404, "Price list item not found");
        lines.push({ ...l, ...(await checkRate(tx, l.kind === "MEDICINE" ? "GOODS_RATE" : "SERVICE_RATE", { taxCategory, gstPercent })), ...feeTax(fee) });
      }
      const allowed = await allowDiscount(req, tx, { context: "BILL", permission: "billing:write", subtotalPaise: subtotal, discountPaise: input.discountPaise, ...(await belowList(tx, input.lines)), reason: input.discountReason, approvalId: input.discountApprovalId, patientId: input.patientId });
      const inv = await createInvoice(tx, { tenantId, tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch: { id: req.access!.branchId, code: req.access!.branchCode }, source: "MANUAL", createdBy: staff(req).sub, ...input, lines, discountReason: allowed.reason, discountApprovedBy: allowed.approvedBy });
      await usedOn(tx, allowed, inv.id);
      // A price below the list is a discount without the name, so it leaves the same trail.
      if (allowed.reason && input.discountPaise === 0) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "invoice.below_list", entity: "invoice", entityId: inv.id, meta: { reason: allowed.reason, approvedBy: allowed.approvedBy ?? null } } });
      return inv;
    });
  });

  app.post("/invoices/:id/payments", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const one = z.object({
      amountPaise: z.number().int().min(1),
      method: z.enum(["CASH", "UPI", "CARD", "INSURANCE", "CHEQUE", "BANK_TRANSFER", "ADVANCE"]),
      reference: z.string().trim().max(80).optional(),
    });
    // One payment, or one visit to the counter paid in several ways: all of it is saved or none.
    const input = z.union([z.object({ payments: z.array(one).min(1).max(4) }), one.transform((p) => ({ payments: [p] }))]).parse(req.body);
    const total = input.payments.reduce((a, p) => a + p.amountPaise, 0);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      const found = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, select: { patientId: true } });
      if (!found) throw httpError(404, "Invoice not found");
      authorize(req, "billing:write", { amountPaise: total });
      await lockPatientMoney(tx, tenantId, found.patientId); // then read: what a company takes on at this moment is no longer the patient's to pay
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id } });
      await assertPatientPart(tx, inv, total);
      for (const p of input.payments) {
        if (p.method === "ADVANCE") {
          if (!inv.patientId) throw httpError(400, "Cannot pay from advance for walk-in customer without patient profile");
          await adjustPatientAdvance(tx, tenantId, id, inv.patientId, p.amountPaise, staff(req).sub);
        } else await recordPayment(tx, tenantId, id, { amountPaise: p.amountPaise, method: p.method, reference: p.reference, receivedBy: staff(req).sub });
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
    const q = z.object({ q: searchParam, ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const has = (s: string) => ({ contains: s, mode: "insensitive" as const });
      const where = { ...inScope(req), ...(q.q ? { OR: [{ receiptNo: has(q.q) }, { patient: { fullName: has(q.q) } }, { patient: { patientNo: has(q.q) } }] } : {}) };
      const rows = await tx.patientAdvance.findMany({
        where,
        include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(q.page ? pageOf(q) : { skip: 0, take: 100 }),
      });
      if (!q.page) return rows;
      // What is unused is counted over every deposit, whatever is searched for.
      const unused = await tx.patientAdvance.aggregate({ where: { ...inScope(req), balancePaise: { gt: 0 } }, _sum: { balancePaise: true }, _count: { _all: true } });
      return { rows, total: await tx.patientAdvance.count({ where }), balancePaise: unused._sum.balancePaise ?? 0, withBalance: unused._count._all };
    });
  });

  app.get("/advances/:id/receipt.pdf", { preHandler: staffGuard("billing:read") }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const { adv, seller, logo } = await withTenant(db, tenantId, async (tx) => ({
      adv: await tx.patientAdvance.findUnique({ where: { id }, include: { patient: { select: { fullName: true, patientNo: true, phone: true } } } }),
      seller: (await issuerOf(tx, tenantId, req.access!.branchId)).seller, logo: await logoOf(tx, tenantId),
    }));
    if (!adv) throw httpError(404, "Advance receipt not found");
    const pdf = await advanceReceiptPdf({
      seller, logo, receiptNo: adv.receiptNo, createdAt: adv.createdAt, patient: { name: adv.patient.fullName, patientNo: adv.patient.patientNo, phone: adv.patient.phone },
      amountPaise: adv.amountPaise, balancePaise: adv.balancePaise, method: adv.method, reference: adv.reference, notes: adv.notes,
    }, await barcodePng(adv.receiptNo, { height: 8, scale: 2 }));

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
      // A form that does not know the newer fields leaves them as they were. Without a GSTIN the hospital is no longer "registered", and the other way round.
      const old = (await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "profile" } } }))?.value as Record<string, unknown> | undefined;
      const sent = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      const value = { ...old, ...sent } as Record<string, unknown> & { gstin: string; gstStatus?: string };
      if (input.gstin && value.gstStatus !== "COMPOSITION") value.gstStatus = "REGISTERED";
      if (!input.gstin && value.gstStatus !== "UNREGISTERED") delete value.gstStatus;
      if (input.gstin) value["stateCode"] = input.gstin.slice(0, 2);
      if (input.cardTax) await checkRate(tx, "SERVICE_RATE", input.cardTax);
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "profile" } }, update: { value: value as object }, create: { tenantId, key: "profile", value: value as object } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.profile", entity: "tenant_settings", meta: { gstin: value.gstin, gstStatus: value.gstStatus ?? null } } });
      return value;
    });
  });

  // The logo on printed papers: a small PNG or JPEG, kept with the hospital's settings.
  app.get("/settings/logo", { preHandler: staffGuard("billing:read") }, async (req) => {
    const tenantId = staff(req).tid;
    const row = await withTenant(db, tenantId, (tx) => tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "logo" } } }));
    return { image: (row?.value as { image?: string | null } | undefined)?.image ?? null };
  });
  app.put("/settings/logo", { config: { care: "normal" }, bodyLimit: 400_000, preHandler: staffGuard("settings:write") }, async (req) => {
    const { image } = logoInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "logo" } }, update: { value: { image } }, create: { tenantId, key: "logo", value: { image } } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.logo", entity: "tenant_settings", meta: { removed: image === null } } });
      return { image };
    });
  });

  // ── online payment link (gateway) ──
  app.post("/invoices/:id/payment-link", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    if (!gateway) throw httpError(503, "Online payments are not set up for this deployment");
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { sendSms } = z.object({ sendSms: z.boolean().default(false) }).parse(req.body ?? {});
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    const { url, amountPaise, invoice: inv } = await payLink(db, gateway, req, tenant, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, include: { patient: true } });
      if (!inv) throw httpError(404, "Invoice not found");
      return inv;
    });
    return once(db, req, reply, 201, async (tx) => {
      let sms = false;
      if (sendSms && inv.patientId && (await messagingOn(tx, tenant))) sms = await enqueue(tx, { tenantId: tenant.id, patientId: inv.patientId, template: "PAYMENT_LINK", dedupeKey: `pay-link:${randomUUID()}`, vars: () => ({ hospital: tenant.name, billNo: inv.invoiceNo, amount: (amountPaise / 100).toFixed(2), link: url }) });
      return { url, amountPaise, smsAsked: sendSms, smsQueued: sms };
    });
  });

  // ── a QR code at the desk: a new one for each bill and amount. Scanning it opens this server's payment page on the patient's phone. ──
  const billOf = async (req: FastifyRequest, id: string) => {
    const inv = await withTenant(db, staff(req).tid, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, include: { patient: true } });
      return inv && { ...inv, owed: (await whoPays(tx, inv)).patientDuePaise };
    });
    if (!inv) throw httpError(404, "Invoice not found");
    return inv;
  };
  app.post("/invoices/:id/pay-qr", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req, reply) => {
    if (!gateway) throw httpError(503, "Online payments are not set up for this deployment");
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { amountPaise } = z.object({ amountPaise: z.number().int().min(100, "The smallest amount is ₹1") }).parse(req.body);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    const inv = await billOf(req, id);
    if (inv.status === "VOID" || inv.status === "REFUNDED" || inv.owed <= 0) throw httpError(409, "Nothing is due on this bill");
    if (amountPaise > inv.owed) throw httpError(400, `Only ₹${(inv.owed / 100).toLocaleString("en-IN")} is due on this bill`);
    const phone = inv.patient?.phone ?? inv.customerPhone ?? undefined, name = inv.patient?.fullName ?? inv.customerName ?? undefined;
    const order = await gateway.createOrder({ amountPaise, reference: `${inv.invoiceNo}-${randomBytes(4).toString("hex")}`, customerId: inv.patientId ?? inv.id, customerName: name, customerPhone: phone, notes: { kind: "desk_qr", tenantId: tenant.id, invoiceId: inv.id } })
      .catch((err) => { req.log.error({ err }, "payment qr"); throw httpError(502, "The online payment service did not answer, so no code was made. Try again, or take the money another way."); });
    await withTenant(db, tenant.id, async (tx) => {
      await tx.paymentLink.create({ data: { tenantId: tenant.id, invoiceId: inv.id, gatewayRef: order.orderId, url: "", amountPaise } });
      await tx.auditLog.create({ data: { tenantId: tenant.id, actorIdentityId: staff(req).sub, action: "payment.qr", entity: "invoice", entityId: inv.id, meta: { amountPaise } } });
    });
    const url = payPageUrl(app, req, { provider: gateway.name, ...order, amountPaise, name, phone, description: `${tenant.name} bill ${inv.invoiceNo}` });
    return reply.code(201).send({ url, amountPaise });
  });
  // The desk asks while the code is on the screen, and when a bill is opened again.
  app.post("/invoices/:id/pay-qr/check", { config: { care: "always" }, preHandler: staffGuard("billing:write") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await billOf(req, id);
    const takenPaise = gateway ? await collect(db, gateway, staff(req).tid, id).catch((err) => { req.log.error({ err }, "payment qr check"); throw httpError(502, "The online payment service did not answer."); }) : 0;
    return { online: !!gateway, takenPaise, duePaise: (await billOf(req, id)).owed };
  });

  // ── daily collections and cash closing (per branch) ──
  // Adds up money by the day it counts for and the way it came in: bills, deposits and refunds alike. See MOVES in ../money.
  app.get("/billing/collections", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { date } = dateQuery.parse(req.query);
    const { from, to } = istDay(date);
    return withTenant(db, staff(req).tid, async (tx) => {
      const day = await moneyBetween(tx, req.access!.branchIds, date, date);
      const used = await tx.payment.aggregate({ where: { kind: "ADVANCE", businessDate: new Date(`${date}T00:00:00Z`), ...inScope(req) }, _sum: { amountPaise: true } });
      const issued = await tx.invoice.aggregate({ where: { createdAt: { gte: from, lt: to }, status: { not: "VOID" }, ...inScope(req) }, _sum: { totalPaise: true }, _count: { _all: true } });
      // A bill that was refunded or paid owes nothing, whatever its figures.
      const owed = await tx.invoice.aggregate({ where: { createdAt: { gte: from, lt: to }, status: { in: ["UNPAID", "PARTIAL"] }, ...inScope(req) }, _sum: { totalPaise: true, paidPaise: true, creditedPaise: true } });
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
        outstandingPaise: (owed._sum.totalPaise ?? 0) - (owed._sum.paidPaise ?? 0) - (owed._sum.creditedPaise ?? 0),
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
      if (await tx.dailyClosing.count({ where: { branchId, date: new Date(`${input.date}T00:00:00Z`), reopenedAt: null } })) throw httpError(409, "This day is already closed");
      const off = Object.entries({ CASH: input.countedCashPaise, ...input.counted }).filter(([m, v]) => v !== (day.byMethod[m] ?? 0));
      if (off.length && (input.notes ?? "").length < 3) throw httpError(409, `${off.map(([m, v]) => { const by = v! - (day.byMethod[m] ?? 0); return `${m === "CASH" ? "Cash" : m === "BANK_TRANSFER" ? "Bank transfer" : m === "UPI" ? "UPI" : m.charAt(0) + m.slice(1).toLowerCase()} is ${rupees(Math.abs(by))} ${by < 0 ? "short" : "over"}`; }).join(", ")}. Write what explains the difference`, { code: "DIFFERENCE" });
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
    const q = z.object(pageParams).parse(req.query);
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.dailyClosing.findMany({ where: inScope(req), orderBy: [{ date: "desc" }, { closedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 30 }), include: { branch: { select: { code: true, name: true } } } }),
      total: q.page ? await tx.dailyClosing.count({ where: inScope(req) }) : 0,
    }));
    const who = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.closedBy, r.reopenedBy]).filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    const out = rows.map((c) => ({ ...c, closedByName: c.closedBy ? who.get(c.closedBy) ?? null : null, reopenedByName: c.reopenedBy ? who.get(c.reopenedBy) ?? null : null, differencePaise: c.countedCashPaise - c.expectedCashPaise }));
    return q.page ? { rows: out, total } : out;
  });
}
