import type { FastifyInstance } from "fastify";
import type { PaymentGateway } from "@hms/billing-core";
import { PLANS, PRICE_NOTICE_DAYS, TRIAL_WARNING_DAYS, agreedIn, computePlatformInvoice, daysBetween, effectivePlan, indianDay, lockDate, monthOf, offerPrice, periodEnd, readOnlyReason, withGst, ymdOf, type PlanCode } from "@hms/billing-core";
import { subscriptionPlanInput } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { startPrices, tenantUsage } from "@hms/db/platform-billing";
import { asOffer, asPrice, followAccount, livePrice, lockTenant, offerFor, startDay } from "@hms/db/plan-offers";
import { clearTenantCache, featuresOf, tenantInfo } from "../gates";
import { staff, staffGuard } from "../guards";
import { seats } from "../invites";
import { lostOnPlan, moduleUse } from "../moduleUse";
import { priceView, priceWords, termsView } from "../planPrices";
import { platformInvoicePdf } from "../platformInvoice";
import { httpError } from "../util";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";

const withNothing = { lines: [], subtotalPaise: 0, gstPaise: 0, totalPaise: 0 };

export default async function accountRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  const idParam = z.object({ id: z.string().uuid() });
  const ourGst = async () => { const op = await db.operatorProfile.findUnique({ where: { id: 1 }, select: { gstin: true, gstPercent: true } }); return op?.gstin ? op.gstPercent! : 0; };
  /** The lower price this hospital was promised, with its dates and with GST, and what the plan costs after it. */
  const priceFor = (p: Parameters<typeof priceView>[0], t: Parameters<typeof priceView>[1], gst: number) => {
    const { state, startsOn, endsOn, months, words, billing, planCode, pricePaise, monthlyPaise } = priceView(p, t);
    return { state, startsOn, endsOn, months, words, billing, planCode, whole: withGst(pricePaise, gst), month: withGst(monthlyPaise, gst), after: withGst(PLANS[planCode].monthlyPaise, gst) };
  };
  // The hospital's own view of its plan, usage and Swasthya invoices.
  app.get("/subscription", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    // The invoices grow by one a month, so the plan page asks for them a page at a time.
    const p = z.object(pageParams).parse(req.query);
    if (p.page) return { rows: await db.platformInvoice.findMany({ where: { tenantId }, orderBy: [{ periodStart: "desc" }, { id: "desc" }], ...pageOf(p) }), total: await db.platformInvoice.count({ where: { tenantId } }) };
    const { planPrices, ...t } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { planPrices: true } });
    const eff = effectivePlan(t);
    const now = new Date(), cal = monthOf(now), month = cal.label;
    const usage = await tenantUsage(db, tenantId, month);
    const seat = await seats(db, tenantId);
    const invoices = await db.platformInvoice.findMany({ where: { tenantId }, orderBy: { periodStart: "desc" }, take: 12 });
    const gstPercent = await ourGst();
    const plan = PLANS[t.planCode], live = livePrice(planPrices, now);
    // A price that waits for the trial to end is shown as it will be, so this month's figure is the one the invoice will have.
    const dated = planPrices.filter((p) => p.startsOn || (p.id === live?.id && p.planCode === t.planCode)).map((p) => { const startsOn = p.startsOn ?? startDay(t, p.grantedAt); return asPrice({ ...p, startsOn, endsOn: p.endsOn ?? periodEnd(startsOn, p.months) }); });
    const agreed = agreedIn(dated, cal);
    const free = !!t.trialEndsAt && t.trialEndsAt.getTime() >= cal.end.getTime() + 86_400_000 - 5.5 * 3600_000;
    const use = await moduleUse(db, tenantId);
    return {
      plan: { code: plan.code, label: plan.label, monthlyPaise: plan.monthlyPaise, perPatientPaise: plan.perPatientPaise, seats: plan.seats, messageQuota: plan.messageQuota },
      status: t.status,
      trialEndsAt: t.trialEndsAt,
      trialDaysLeft: t.status === "TRIAL" && t.trialEndsAt ? Math.max(0, Math.ceil((t.trialEndsAt.getTime() - Date.now()) / 86_400_000)) : null,
      effectivePlan: eff,
      features: featuresOf(await tenantInfo(db, tenantId)),
      readOnlyReason: readOnlyReason(t, t.suspendedReason),
      seats: seat,
      usage: { month, ...usage, free, estimate: free ? withNothing : computePlatformInvoice({ plan: t.planCode, ...usage, gstPercent, month: cal, agreed }) },
      price: live && live.planCode === t.planCode ? priceFor(live, t, gstPercent) : null,
      gstPercent,
      invoices,
      onlinePayments: !!gateway,
      // For each plan: the modules this hospital uses today that it would lock, so nobody finds out afterwards.
      plans: await Promise.all(Object.values(PLANS).map(async (p) => {
        // What choosing it would cost at first: the price already promised, or the offer that is open for a new hospital.
        const open = live ? null : await offerFor(db, t, p.code, now), terms = live?.planCode === p.code ? live : open && { ...open, pricePaise: offerPrice(asOffer(open)) };
        return { ...p, offer: terms ? termsView(terms) : null, wouldLock: await lostOnPlan(db, tenantId, p.code, use) };
      })),
    };
  });

  // What the people who run the hospital need to be told in good time: a trial about to end, an invoice past its date, a module that no longer takes new work.
  app.get("/subscription/notices", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const { planPrices, ...t } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { planPrices: true } });
    const use = await moduleUse(db, tenantId);
    const lost = (plan: PlanCode) => lostOnPlan(db, tenantId, plan, use);
    const daysLeft = t.status === "TRIAL" && t.trialEndsAt ? Math.max(0, Math.ceil((t.trialEndsAt.getTime() - Date.now()) / 86_400_000)) : null;
    const due = await db.platformInvoice.findMany({ where: { tenantId, status: "DUE", dueDate: { lt: new Date() } }, orderBy: { dueDate: "asc" }, select: { dueDate: true, totalPaise: true } });
    // Told twice before a lower price ends: the first notice stays until it is closed, the second comes near the last day.
    const live = livePrice(planPrices), left = live?.endsOn ? daysBetween(indianDay(new Date()), live.endsOn) : null, stage = left === null ? undefined : [...PRICE_NOTICE_DAYS].sort((a, b) => a - b).find((n) => left <= n);
    return {
      price: live && stage ? { id: live.id, stage, daysLeft: left, plan: PLANS[live.planCode].label, ...priceFor(live, t, await ourGst()) } : null,
      trial: daysLeft !== null && daysLeft <= TRIAL_WARNING_DAYS ? { endsAt: t.trialEndsAt, daysLeft, plan: PLANS[t.planCode].label, wouldLock: await lost(t.planCode) } : null,
      overdue: due[0] ? { count: due.length, paise: due.reduce((a, i) => a + i.totalPaise, 0), since: due[0].dueDate, locksOn: t.status === "SUSPENDED" ? null : lockDate(due[0].dueDate, t.billingGraceUntil) } : null,
      locked: daysLeft === null || daysLeft === 0 ? await lost(t.planCode) : [],
    };
  });

  app.post("/subscription/plan", { config: { care: "account" }, preHandler: staffGuard("subscription:manage") }, async (req) => {
    const { planCode } = subscriptionPlanInput.parse(req.body);
    const tenantId = staff(req).tid;
    const { used: seatsUsed } = await seats(db, tenantId);
    if (seatsUsed > PLANS[planCode].seats) throw httpError(409, `You have ${seatsUsed} staff accounts and open invitations, more than the ${PLANS[planCode].label} plan allows (${PLANS[planCode].seats}). Remove some first.`);
    const by = staff(req).sub;
    const { t, given, stopped } = await db.$transaction(async (tx) => {
      await lockTenant(tx, tenantId);
      const was = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } }), t = await tx.tenant.update({ where: { id: tenantId }, data: { planCode } });
      return { t, ...(await followAccount(tx, was, t, { by })) };
    });
    clearTenantCache(tenantId);
    void tenantInfo; // cache is rebuilt on the next request
    await withTenant(db, tenantId, (tx) => tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: "plan.change", entity: "tenant", entityId: tenantId, meta: { planCode, name: [PLANS[planCode].label, given && `price agreed: ${priceWords(given)}`, stopped && `no longer applies: ${priceWords(stopped)}`].filter(Boolean).join(". ") } } }));
    if (given) await startPrices(db, new Date(), [tenantId]);
    return { planCode: t.planCode, given: given && termsView(given), stopped: stopped && termsView(stopped) };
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
    const link = await gateway.createPaymentLink({ amountPaise: inv.totalPaise, reference: inv.invoiceNo, description: `Swasthya subscription ${inv.invoiceNo}`, customerName: t.name, notes: { kind: "platform", platformInvoiceId: inv.id, tenantId } })
      .catch((err) => { req.log.error({ err }, "payment link"); throw httpError(502, "The online payment service did not answer, so no link was made. Try again in a minute."); });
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
