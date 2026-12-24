import type { FastifyInstance } from "fastify";
import type { PaymentGateway } from "@hms/billing-core";
import { PLANS, TRIAL_WARNING_DAYS, computePlatformInvoice, effectivePlan, lockDate, monthOf, readOnlyReason, seatLimit, type PlanCode } from "@hms/billing-core";
import { subscriptionPlanInput } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { tenantUsage } from "@hms/db/platform-billing";
import { clearTenantCache, featuresOf, tenantInfo } from "../gates";
import { staff, staffGuard } from "../guards";
import { lostOnPlan, moduleUse } from "../moduleUse";
import { platformInvoicePdf } from "../platformInvoice";
import { httpError } from "../util";
import { z } from "zod";

export default async function accountRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  const idParam = z.object({ id: z.string().uuid() });
  // The hospital's own view of its plan, usage and Swasthya invoices.
  app.get("/subscription", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const eff = effectivePlan(t);
    const month = monthOf(new Date()).label;
    const usage = await tenantUsage(db, tenantId, month);
    const seatsUsed = new Set((await db.tenantMembership.findMany({ where: { tenantId } })).map((m) => m.identityId)).size;
    const invoices = await db.platformInvoice.findMany({ where: { tenantId }, orderBy: { periodStart: "desc" }, take: 12 });
    const op = await db.operatorProfile.findUnique({ where: { id: 1 }, select: { gstin: true, gstPercent: true } });
    const gstPercent = op?.gstin ? op.gstPercent! : 0;
    const plan = PLANS[t.planCode];
    const use = await moduleUse(db, tenantId);
    return {
      plan: { code: plan.code, label: plan.label, monthlyPaise: plan.monthlyPaise, perPatientPaise: plan.perPatientPaise, seats: plan.seats, messageQuota: plan.messageQuota },
      status: t.status,
      trialEndsAt: t.trialEndsAt,
      trialDaysLeft: t.status === "TRIAL" && t.trialEndsAt ? Math.max(0, Math.ceil((t.trialEndsAt.getTime() - Date.now()) / 86_400_000)) : null,
      effectivePlan: eff,
      features: featuresOf(await tenantInfo(db, tenantId)),
      readOnlyReason: readOnlyReason(t, t.suspendedReason),
      seats: { used: seatsUsed, limit: seatLimit(eff, (await tenantInfo(db, tenantId)).maxSeats) },
      usage: { month, ...usage, estimate: computePlatformInvoice({ plan: t.planCode, ...usage, gstPercent }) },
      gstPercent,
      invoices,
      onlinePayments: !!gateway,
      // For each plan: the modules this hospital uses today that it would lock, so nobody finds out afterwards.
      plans: await Promise.all(Object.values(PLANS).map(async (p) => ({ ...p, wouldLock: await lostOnPlan(db, tenantId, p.code, use) }))),
    };
  });

  // What the people who run the hospital need to be told in good time: a trial about to end, an invoice past its date, a module that no longer takes new work.
  app.get("/subscription/notices", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const use = await moduleUse(db, tenantId);
    const lost = (plan: PlanCode) => lostOnPlan(db, tenantId, plan, use);
    const daysLeft = t.status === "TRIAL" && t.trialEndsAt ? Math.max(0, Math.ceil((t.trialEndsAt.getTime() - Date.now()) / 86_400_000)) : null;
    const due = await db.platformInvoice.findMany({ where: { tenantId, status: "DUE", dueDate: { lt: new Date() } }, orderBy: { dueDate: "asc" }, select: { dueDate: true, totalPaise: true } });
    return {
      trial: daysLeft !== null && daysLeft <= TRIAL_WARNING_DAYS ? { endsAt: t.trialEndsAt, daysLeft, plan: PLANS[t.planCode].label, wouldLock: await lost(t.planCode) } : null,
      overdue: due[0] ? { count: due.length, paise: due.reduce((a, i) => a + i.totalPaise, 0), since: due[0].dueDate, locksOn: t.status === "SUSPENDED" ? null : lockDate(due[0].dueDate, t.billingGraceUntil) } : null,
      locked: daysLeft === null || daysLeft === 0 ? await lost(t.planCode) : [],
    };
  });

  app.post("/subscription/plan", { config: { care: "account" }, preHandler: staffGuard("subscription:manage") }, async (req) => {
    const { planCode } = subscriptionPlanInput.parse(req.body);
    const tenantId = staff(req).tid;
    const seatsUsed = new Set((await db.tenantMembership.findMany({ where: { tenantId } })).map((m) => m.identityId)).size;
    if (seatsUsed > PLANS[planCode].seats) throw httpError(409, `You have ${seatsUsed} staff accounts, more than the ${PLANS[planCode].label} plan allows (${PLANS[planCode].seats}). Remove some first.`);
    await withTenant(db, tenantId, (tx) => tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "plan.change", entity: "tenant", entityId: tenantId, meta: { planCode } } }));
    const t = await db.tenant.update({ where: { id: tenantId }, data: { planCode } });
    clearTenantCache(tenantId);
    void tenantInfo; // cache is rebuilt on the next request
    return { planCode: t.planCode };
  });

  // Pay a Swasthya invoice online: one Razorpay link per invoice, reused if the owner asks again.
  app.post("/subscription/invoices/:id/pay-link", { config: { care: "account" }, preHandler: staffGuard("subscription:manage") }, async (req) => {
    if (!gateway) throw httpError(503, "Online payment is not enabled yet. Ask Swasthya support for bank details.");
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const inv = await db.platformInvoice.findFirst({ where: { id, tenantId } });
    if (!inv) throw httpError(404, "Invoice not found");
    if (inv.status !== "DUE") throw httpError(409, "This invoice is not due");
    if (inv.paymentLinkUrl) return { url: inv.paymentLinkUrl };
    const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const link = await gateway.createPaymentLink({ amountPaise: inv.totalPaise, reference: inv.invoiceNo, description: `Swasthya subscription ${inv.invoiceNo}`, customerName: t.name, notes: { kind: "platform", platformInvoiceId: inv.id, tenantId } });
    await db.platformInvoice.update({ where: { id }, data: { gatewayRef: link.gatewayRef, paymentLinkUrl: link.url } });
    return { url: link.url };
  });

  app.get("/subscription/invoices/:id/pdf", { preHandler: staffGuard("team:manage") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const inv = await db.platformInvoice.findFirst({ where: { id, tenantId: staff(req).tid }, include: { tenant: { select: { name: true } } } });
    if (!inv) throw httpError(404, "Invoice not found");
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${inv.invoiceNo}.pdf"`).send(await platformInvoicePdf(inv, inv.tenant));
  });
}
