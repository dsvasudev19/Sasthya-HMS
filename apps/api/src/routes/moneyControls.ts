import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { advanceRefundInput, chequeInput, discountApprovalInput, moneySettingsInput, unmatchedInput } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { ceilingFor, DEFAULT_CEILING, getMoneySettings, saveMoneySettings } from "@hms/db/money";
import { authorize, hasPermission, inScope, need } from "../authz";
import { createPatientAdvance, istDay, recordPayment } from "../billing";
import { whoPays, withPatientDue } from "../credits";
import { companyRef, decideCheque, refundAdvance } from "../deposits";
import { percentOff } from "../discounts";
import { staff, staffGuard, todayIst } from "../guards";
import { once } from "../idempotency";
import { lockPatientMoney } from "../money";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN")}`;
/** How long an approval can be waited for and used. A busy desk settles it in minutes; an old one says nothing about today's bill. */
const APPROVAL_HOURS = 2;

/** Controls around money: discounts that need a second person, deposits given back, cheques, online money without a bill, and the limits. */
/** People who make bills and may give a discount on them, and those who agree to one. */
const ASKS = ["billing:write", "pharmacy:pos", "billing:discount_approve"] as const;

export default async function moneyControlRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  // ── discount approvals ──
  // The desk asks from the bill it is making; an approver answers from their own screen, signed in as themselves. Nobody types a password on
  // someone else's computer, and the database itself refuses a decision by the person who asked.
  app.post("/billing/discount-approvals", { config: { care: "always" }, preHandler: staffGuard(...ASKS) }, async (req, reply) => {
    const input = discountApprovalInput.parse(req.body);
    const needs = input.context === "POS" ? "pharmacy:pos" : "billing:write";
    const { tid: tenantId, sub } = staff(req);
    return once(db, req, reply, 201, async (tx) => {
      if (input.patientId && !(await tx.patient.findUnique({ where: { id: input.patientId } }))) throw httpError(404, "Patient not found");
      // A rule that forbids the discount outright is told now, not after somebody approved it.
      await need(req, needs, { discountPercent: percentOff(input.discountPaise, input.subtotalPaise), amountPaise: input.subtotalPaise - input.discountPaise });
      await tx.discountApproval.updateMany({ where: { requestedBy: sub, status: "PENDING", context: input.context, patientId: input.patientId ?? null }, data: { status: "CANCELLED" } }); // one open question per bill
      return tx.discountApproval.create({ data: { tenantId, branchId: req.access!.branchId, ...input, requestedBy: sub, expiresAt: new Date(Date.now() + APPROVAL_HOURS * 3_600_000) } });
    });
  });

  app.get("/billing/discount-approvals", { preHandler: staffGuard(...ASKS) }, async (req) => {
    const decides = hasPermission(req, "billing:discount_approve");
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.discountApproval.findMany({
      where: { ...inScope(req), status: "PENDING", expiresAt: { gt: new Date() }, ...(decides ? {} : { requestedBy: staff(req).sub }) },
      include: { patient: { select: { id: true, fullName: true, patientNo: true } }, branch: { select: { code: true } } }, orderBy: { requestedAt: "asc" }, take: 50,
    }));
    const who = await names(rows.map((r) => r.requestedBy));
    return rows.map((r) => ({ ...r, percent: percentOff(r.discountPaise, r.subtotalPaise), requestedByName: who.get(r.requestedBy) ?? null, mine: r.requestedBy === staff(req).sub }));
  });

  // The desk watches its own question here while the bill stays on screen.
  app.get("/billing/discount-approvals/:id", { preHandler: staffGuard(...ASKS) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, (tx) => tx.discountApproval.findFirst({ where: { id, ...inScope(req) } }));
    if (!r || (r.requestedBy !== staff(req).sub && !hasPermission(req, "billing:discount_approve"))) throw httpError(404, "Request not found");
    const who = await names([r.decidedBy]);
    return { ...r, expired: ["PENDING", "APPROVED"].includes(r.status) && r.expiresAt <= new Date(), decidedByName: r.decidedBy ? who.get(r.decidedBy) ?? null : null };
  });

  app.post("/billing/discount-approvals/:id/decide", { config: { care: "always" }, preHandler: staffGuard("billing:discount_approve") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().trim().max(200).optional() }).parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const r = await tx.discountApproval.findFirst({ where: { id, ...inScope(req) } });
      if (!r) throw httpError(404, "Request not found");
      if (r.requestedBy === sub) throw httpError(403, "Someone else has to approve your own discount");
      if (approve) authorize(req, "billing:discount_approve", { discountPercent: percentOff(r.discountPaise, r.subtotalPaise), amountPaise: r.discountPaise });
      const done = await tx.discountApproval.updateMany({ where: { id, status: "PENDING", expiresAt: { gt: new Date() } }, data: { status: approve ? "APPROVED" : "REFUSED", decidedBy: sub, decidedAt: new Date(), decisionNote: note || null } });
      if (done.count === 0) throw httpError(409, "This request has been answered, withdrawn or has run out");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: approve ? "discount.approve" : "discount.refuse", entity: "discount_approval", entityId: id, meta: { requestedBy: r.requestedBy, subtotalPaise: r.subtotalPaise, discountPaise: r.discountPaise, reason: r.reason, note: note ?? null } } });
      return tx.discountApproval.findUniqueOrThrow({ where: { id } });
    });
  });

  app.post("/billing/discount-approvals/:id/cancel", { config: { care: "always" }, preHandler: staffGuard(...ASKS) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const { count } = await tx.discountApproval.updateMany({ where: { id, requestedBy: staff(req).sub, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "CANCELLED" } });
      if (count === 0) throw httpError(404, "Request not found");
      return { cancelled: count };
    });
  });

  // Every discount given in a range of days: on what, how much, why, by whom, and who agreed.
  app.get("/billing/discounts", { preHandler: staffGuard("billing:close") }, async (req) => {
    const q = z.object({ from: ymd.optional(), to: ymd.optional(), ...pageParams }).parse(req.query);
    const to = q.to ?? todayIst(), from = q.from ?? `${to.slice(0, 8)}01`;
    if (from > to) throw httpError(400, "The start date must not be after the end date");
    const range = { gte: istDay(from).from, lt: istDay(to).to };
    const { rows, total, people, count } = await withTenant(db, staff(req).tid, async (tx) => {
      const where = { ...inScope(req), createdAt: range, discountPaise: { gt: tx.invoice.fields.agreedPaise }, status: { not: "VOID" as const } };
      return {
        rows: await tx.invoice.findMany({ where, select: { id: true, invoiceNo: true, createdAt: true, source: true, subtotalPaise: true, discountPaise: true, agreedPaise: true, discountReason: true, createdBy: true, discountApprovedBy: true, customerName: true, patient: { select: { fullName: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 500 }) }),
        total: await tx.invoice.aggregate({ where: { ...inScope(req), createdAt: range, status: { not: "VOID" } }, _sum: { subtotalPaise: true, discountPaise: true, agreedPaise: true } }),
        // Who gave how much is counted over every such bill, not over the ones listed.
        people: await tx.invoice.groupBy({ by: ["createdBy"], where, _sum: { discountPaise: true, agreedPaise: true }, _count: { _all: true } }),
        count: q.page ? await tx.invoice.count({ where }) : 0,
      };
    });
    // What a health card or a package takes off was agreed when it was sold; it is nobody's decision at the desk.
    for (const r of rows) r.discountPaise -= r.agreedPaise;
    const given = (total._sum.discountPaise ?? 0) - (total._sum.agreedPaise ?? 0);
    const who = await names([...rows.flatMap((r) => [r.createdBy, r.discountApprovedBy]), ...people.map((p) => p.createdBy)]);
    const byPerson = people.map((p) => ({ name: who.get(p.createdBy ?? "") ?? "Not recorded", bills: p._count._all, discountPaise: (p._sum.discountPaise ?? 0) - (p._sum.agreedPaise ?? 0) }));
    return {
      from, to, billedPaise: total._sum.subtotalPaise ?? 0, discountPaise: given, percent: percentOff(given, total._sum.subtotalPaise ?? 0),
      byPerson: byPerson.sort((a, b) => b.discountPaise - a.discountPaise),
      ...(q.page ? { total: count } : {}),
      rows: rows.map((r) => ({ id: r.id, invoiceNo: r.invoiceNo, createdAt: r.createdAt, source: r.source, customer: r.patient?.fullName ?? r.customerName ?? "Walk-in", subtotalPaise: r.subtotalPaise, discountPaise: r.discountPaise, percent: percentOff(r.discountPaise, r.subtotalPaise), reason: r.discountReason, givenBy: who.get(r.createdBy ?? "") ?? null, approvedBy: who.get(r.discountApprovedBy ?? "") ?? null })),
    };
  });

  // ── deposits ──
  app.get("/advances/:id", { preHandler: staffGuard("billing:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const a = await withTenant(db, staff(req).tid, (tx) => tx.patientAdvance.findFirst({
      where: { id, ...inScope(req) },
      include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } }, refunds: { orderBy: { createdAt: "asc" } }, allocations: { orderBy: { createdAt: "asc" }, include: { invoice: { select: { id: true, invoiceNo: true } } } } },
    }));
    if (!a) throw httpError(404, "Deposit not found");
    const who = await names([a.receivedBy, ...a.refunds.map((r) => r.createdBy)]);
    // Used before the link to bills was kept: said plainly rather than guessed.
    const untracedPaise = a.appliedPaise - a.allocations.reduce((n, x) => n + x.amountPaise, 0);
    return { ...a, untracedPaise, receivedByName: who.get(a.receivedBy ?? "") ?? null, refunds: a.refunds.map((r) => ({ ...r, byName: who.get(r.createdBy ?? "") ?? null })) };
  });

  app.post("/advances/:id/refunds", { config: { care: "continue" }, preHandler: staffGuard("billing:refund") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = advanceRefundInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return once(db, req, reply, 201, async (tx) => {
      authorize(req, "billing:refund", { amountPaise: input.amountPaise });
      const r = await refundAdvance(tx, { tenantId, advanceId: id, branchIds: req.access!.branchIds, ...input, by: sub });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "patient.advance_refund", entity: "patient_advance", entityId: id, meta: { ...input, voucherNo: r.voucherNo } } });
      return { refund: r, advance: await tx.patientAdvance.findUniqueOrThrow({ where: { id } }) };
    });
  });

  // ── cheques waiting for the bank ──
  app.get("/billing/cheques", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object(pageParams).parse(req.query);
    // Three kinds of receipt on one list, oldest first: each is read up to the end of the page asked for, then they are merged and cut.
    const upTo = q.page ? q.page * q.pageSize : 200;
    return withTenant(db, staff(req).tid, async (tx) => {
      const firmWhere = { ...inScope(req), chequeStatus: "PENDING" };
      const firms = await tx.companyReceipt.findMany({ where: firmWhere, include: { account: { include: { payer: { select: { name: true } } } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...(q.page ? {} : { take: 200 }) });
      const payWhere = { ...inScope(req), chequeStatus: "PENDING", companyAllocations: { none: {} } };
      const pays = await tx.payment.findMany({ where: payWhere, include: { invoice: { select: { id: true, invoiceNo: true, customerName: true, patient: { select: { fullName: true } } } } }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }], take: upTo });
      const advWhere = { ...inScope(req), chequeStatus: "PENDING", OR: [{ reference: null }, { reference: { notIn: firms.map(companyRef) } }] };
      const adv = await tx.patientAdvance.findMany({ where: advWhere, include: { patient: { select: { fullName: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: upTo });
      const all = [
        ...firms.map((f) => ({ kind: "company" as const, id: f.id, amountPaise: f.amountPaise, reference: f.reference as string | null, receivedAt: f.createdAt, number: "Company bills", invoiceId: null as string | null, customer: f.account.payer.name })),
        ...pays.map((p) => ({ kind: "payment" as const, id: p.id, amountPaise: p.amountPaise, reference: p.reference, receivedAt: p.receivedAt, number: p.invoice.invoiceNo, invoiceId: p.invoice.id as string | null, customer: p.invoice.patient?.fullName ?? p.invoice.customerName ?? "Walk-in" })),
        ...adv.map((a) => ({ kind: "deposit" as const, id: a.id, amountPaise: a.amountPaise, reference: a.reference, receivedAt: a.createdAt, number: a.receiptNo, invoiceId: null, customer: a.patient.fullName })),
      ].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || (a.id < b.id ? -1 : 1));
      if (!q.page) return all;
      const paid = await tx.payment.aggregate({ where: payWhere, _sum: { amountPaise: true }, _count: { _all: true } });
      const held = await tx.patientAdvance.aggregate({ where: advWhere, _sum: { amountPaise: true }, _count: { _all: true } });
      const { skip, take } = pageOf(q);
      return { rows: all.slice(skip, skip + take), total: firms.length + paid._count._all + held._count._all, amountPaise: firms.reduce((n, f) => n + f.amountPaise, 0) + (paid._sum.amountPaise ?? 0) + (held._sum.amountPaise ?? 0) };
    });
  });
  app.post("/billing/cheques/:kind/:id", { config: { care: "always" }, preHandler: staffGuard("billing:close") }, async (req, reply) => {
    const { kind, id } = z.object({ kind: z.enum(["payment", "deposit", "company"]), id: z.string().uuid() }).parse(req.params);
    const input = chequeInput.parse(req.body);
    return once(db, req, reply, 200, (tx) => decideCheque(tx, { tenantId: staff(req).tid, kind, id, branchIds: req.access!.branchIds, ...input, by: staff(req).sub }));
  });

  // ── online money that no bill could take ──
  app.get("/billing/unmatched", { preHandler: staffGuard("billing:read") }, async (req) => {
    const q = z.object({ status: z.enum(["OPEN", "RESOLVED"]).default("OPEN"), ...pageParams }).parse(req.query), { status } = q;
    let total = 0;
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      if (q.page) total = await tx.unmatchedPayment.count({ where: { ...inScope(req), status } });
      const list = await tx.unmatchedPayment.findMany({ where: { ...inScope(req), status }, include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } }, invoice: { select: { id: true, invoiceNo: true, status: true } }, advance: { select: { receiptNo: true } } }, orderBy: [{ receivedAt: status === "OPEN" ? "asc" : "desc" }, { id: "asc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 100 }) });
      const open = status === "OPEN" ? (await withPatientDue(tx, await tx.invoice.findMany({ where: { ...inScope(req), patientId: { in: list.map((u) => u.patientId).filter(Boolean) as string[] }, status: { in: ["UNPAID", "PARTIAL"] } }, select: { id: true, invoiceNo: true, patientId: true, totalPaise: true, paidPaise: true, creditedPaise: true }, orderBy: { createdAt: "asc" } }))).filter((i) => i.duePaise > 0) : [];
      return list.map((u) => ({ ...u, openBills: open.filter((i) => i.patientId === u.patientId).map((i) => ({ id: i.id, invoiceNo: i.invoiceNo, duePaise: i.duePaise })) }));
    });
    const who = await names(rows.map((r) => r.resolvedBy));
    const out = rows.map((r) => ({ ...r, resolvedByName: r.resolvedBy ? who.get(r.resolvedBy) ?? null : null }));
    return q.page ? { rows: out, total } : out;
  });

  app.post("/billing/unmatched/:id/resolve", { config: { care: "always" }, preHandler: staffGuard("billing:close") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const input = unmatchedInput.parse(req.body);
    if (input.action === "REFUNDED" && !hasPermission(req, "billing:refund")) throw httpError(403, "Only someone who may refund money can record that it was sent back");
    const { tid: tenantId, sub } = staff(req);
    return once(db, req, reply, 200, async (tx) => {
      const at = await tx.unmatchedPayment.findFirst({ where: { id, ...inScope(req) }, select: { id: true, patientId: true } });
      if (!at) throw httpError(404, "Payment not found");
      const target = input.action === "APPLY" ? await tx.invoice.findFirst({ where: { id: input.invoiceId, ...inScope(req) } }) : null;
      if (input.action === "APPLY" && !target) throw httpError(404, "Bill not found");
      const patientId = input.action === "DEPOSIT" ? input.patientId ?? at.patientId : target?.patientId ?? at.patientId;
      if (input.action === "DEPOSIT" && (!patientId || !(await tx.patient.findUnique({ where: { id: patientId } })))) throw httpError(400, "Choose the patient whose deposit it becomes");
      await lockPatientMoney(tx, tenantId, patientId);
      await tx.$queryRaw`SELECT id FROM hms.unmatched_payments WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const u = await tx.unmatchedPayment.findUniqueOrThrow({ where: { id } });
      if (u.status !== "OPEN") throw httpError(409, "This payment has already been dealt with");
      const method = (u.method ?? "UPI") as "UPI" | "CARD";
      const note = input.action === "REFUNDED" ? `${input.note} (reference ${input.reference})` : input.note;
      let appliedPaise = 0, paymentId: string | undefined, advanceId: string | undefined;
      if (target) {
        const now = await tx.invoice.findUniqueOrThrow({ where: { id: target.id } });
        appliedPaise = ["VOID", "REFUNDED"].includes(now.status) ? 0 : Math.min(u.amountPaise, (await whoPays(tx, now)).patientDuePaise);
        if (appliedPaise <= 0) throw httpError(409, `Nothing is due on ${now.invoiceNo}`);
        if (appliedPaise < u.amountPaise && !patientId) throw httpError(409, `${now.invoiceNo} needs only ${rs(appliedPaise)}, and there is no patient record to keep the rest for`);
        paymentId = (await recordPayment(tx, tenantId, target.id, { amountPaise: appliedPaise, method, reference: u.gatewayPaymentId, externalId: u.gatewayPaymentId, receivedBy: sub })).id;
      }
      const rest = input.action === "REFUNDED" ? 0 : u.amountPaise - appliedPaise;
      if (rest > 0) advanceId = (await createPatientAdvance(tx, { tenantId, branchId: u.branchId, patientId: patientId!, amountPaise: rest, method, reference: u.gatewayPaymentId, externalId: u.gatewayPaymentId, notes: "Paid online, no bill to match", receivedBy: sub })).id;
      const done = await tx.unmatchedPayment.update({ where: { id }, data: { status: "RESOLVED", resolution: input.action === "APPLY" ? "APPLIED" : input.action, resolvedBy: sub, resolvedAt: new Date(), note, appliedPaise, paymentId, advanceId }, include: { advance: { select: { receiptNo: true } } } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "payment.unmatched_resolved", entity: "unmatched_payment", entityId: id, meta: { gatewayPaymentId: u.gatewayPaymentId, amountPaise: u.amountPaise, resolution: done.resolution, appliedPaise, depositPaise: rest, note } } });
      return { ...done, depositPaise: rest };
    });
  });

  // ── the limits themselves ──
  app.get("/settings/money", { preHandler: staffGuard("billing:read", "billing:write", "pharmacy:pos") }, async (req) => {
    const s = await withTenant(db, staff(req).tid, (tx) => getMoneySettings(tx, staff(req).tid));
    const mine = ceilingFor(s, req.access!.roles);
    if (!hasPermission(req, "billing:read")) return { myCeiling: mine, canApprove: hasPermission(req, "billing:discount_approve") };
    const roles = await db.tenantRole.findMany({ where: { tenantId: staff(req).tid }, select: { key: true, name: true, permissions: true }, orderBy: { createdAt: "asc" } });
    return {
      ...s, myCeiling: mine, canApprove: hasPermission(req, "billing:discount_approve"), canEdit: hasPermission(req, "billing:controls"), defaultCeiling: DEFAULT_CEILING,
      roles: roles.filter((r) => ["billing:write", "pharmacy:pos", "billing:*", "pharmacy:*", "*"].some((p) => r.permissions.includes(p))).map((r) => ({ key: r.key, name: r.name, ceiling: s.discountCeilings[r.key] ?? DEFAULT_CEILING })),
    };
  });

  // Only the owner, and never quietly: loosening a control needs a reason, and every change is in the audit trail with what it was before.
  app.put("/settings/money", { config: { care: "normal" }, preHandler: staffGuard("billing:controls") }, async (req) => {
    const { reason, ...sent } = moneySettingsInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const before = await getMoneySettings(tx, tenantId);
      const input = { ...sent, collectionTargetPercent: sent.collectionTargetPercent === undefined ? before.collectionTargetPercent : sent.collectionTargetPercent };
      const looser = (before.cashLimitOn && !input.cashLimitOn) || input.cashLimitPaise > before.cashLimitPaise || Object.entries(input.discountCeilings).some(([k, v]) => v > (before.discountCeilings[k] ?? DEFAULT_CEILING));
      if (looser && (reason?.length ?? 0) < 10) throw httpError(400, "Write at least 10 letters on why this control is being loosened. It is kept in the audit trail.", { code: "REASON_REQUIRED" });
      await saveMoneySettings(tx, tenantId, input);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: before.cashLimitOn && !input.cashLimitOn ? "money.cash_limit_off" : "money.settings", entity: "settings", meta: { before: { ...before }, after: { ...input }, reason: reason ?? null } } });
      return getMoneySettings(tx, tenantId);
    });
  });
}
