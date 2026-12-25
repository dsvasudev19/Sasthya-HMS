import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { GRACE_DAYS, HANDOVER_DAYS, MAX_GRACE_DAYS, MAX_HANDOVER_DAYS, PLANS, GST_STATES, indianDay, lockDate, monthlyFee, monthOf, ratesFor } from "@hms/billing-core";
import { enforceInput, generateInvoicesInput, gstRuleEndInput, gstRuleInput, operatorProfileInput, payPlatformInvoiceInput, platformTenantPatch } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { enforceBilling, generateInvoices, startPrices, tenantUsage } from "@hms/db/platform-billing";
import { asPrice, followAccount, livePrice, lockTenant, stateOf } from "@hms/db/plan-offers";
import { clearTenantCache } from "../gates";
import { platformGuard, platformUser, startOfDay, todayIst } from "../guards";
import { patientsInCare } from "../moduleUse";
import { needsDecision, priceView, priceWords } from "../planPrices";
import { platformInvoicePdf } from "../platformInvoice";
import { gstRules } from "../tax";
import { settlePlatformInvoice } from "../platformPay";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { httpError, inTurns } from "../util";
import { pageOf, pageParams } from "../paging";
import { operatorAudit, tellHospital } from "./platformOps";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;
const endOfDay = (ymd: string) => new Date(startOfDay(ymd).getTime() + DAY - 1);
const ACCOUNT: Record<string, string> = { TRIAL: "Account on trial", ACTIVE: "Account active", SUSPENDED: "Account read-only", CLOSED: "Account closed" };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Operator screens: every call is limited to Swasthya's own staff (platform tokens). */
export default async function platformRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", platformGuard);

  /** Swasthya invoices past their due date, oldest first. */
  const overdueOf = (tenantId: string) => db.platformInvoice.findMany({ where: { tenantId, status: "DUE", dueDate: { lt: new Date() } }, orderBy: { dueDate: "asc" }, select: { invoiceNo: true, dueDate: true, totalPaise: true } });

  const patientCount = (tenantId: string) => withTenant(db, tenantId, (tx) => tx.patient.count());

  app.get("/platform/overview", async () => {
    const tenants = await db.tenant.findMany({ include: { planPrices: { include: { invoices: { where: { kind: "TERM" } } } } } });
    const month = monthOf(new Date()).label;
    const by = (s: string) => tenants.filter((t) => t.status === s).length;
    const paying = tenants.filter((t) => t.status === "ACTIVE");
    // What they really pay: a hospital on a promised lower price counts with that price, and one that paid ahead with a part for each month.
    const day = indianDay(new Date()), mrr = paying.reduce((s, t) => s + monthlyFee(t.planCode, t.planPrices.map(asPrice), day), 0);
    const lower = paying.filter((t) => t.planPrices.some((p) => stateOf(p) === "RUNNING"));
    const counted = await inTurns(tenants, async (t) => ({ patients: await patientCount(t.id), usage: await tenantUsage(db, t.id, month) }));
    const patients = counted.reduce((a, c) => a + c.patients, 0), usage = counted.map((c) => c.usage);
    const due = await db.platformInvoice.findMany({ where: { status: "DUE" } });
    const today = new Date(), late = new Map<string, { bills: number; paise: number; since: Date }>();
    for (const i of due.filter((x) => x.dueDate < today)) { const o = late.get(i.tenantId) ?? { bills: 0, paise: 0, since: i.dueDate }; o.bills++; o.paise += i.totalPaise; if (i.dueDate < o.since) o.since = i.dueDate; late.set(i.tenantId, o); }
    return {
      // The people to call today: who has not paid, since when, and when their account locks by itself.
      overdueHospitals: [...late].map(([id, o]) => { const t = tenants.find((x) => x.id === id); return { id, name: t?.name ?? "", status: t?.status ?? "", ...o, locksOn: t?.status === "ACTIVE" ? lockDate(o.since, t.billingGraceUntil) : null }; }).sort((a, b) => a.since.getTime() - b.since.getTime()).slice(0, 50),
      tenants: { total: tenants.length, trial: by("TRIAL"), active: by("ACTIVE"), suspended: by("SUSPENDED"), closed: by("CLOSED") },
      byPlan: { PAY_PER_PATIENT: paying.filter((t) => t.planCode === "PAY_PER_PATIENT").length, STARTER: paying.filter((t) => t.planCode === "STARTER").length, UNLIMITED: paying.filter((t) => t.planCode === "UNLIMITED").length },
      mrrPaise: mrr,
      offers: { hospitals: lower.length, listPaise: paying.reduce((s, t) => s + PLANS[t.planCode].monthlyPaise, 0), toDecide: tenants.flatMap((t) => t.planPrices).filter((p) => needsDecision(p, p.invoices)).length },
      patients,
      month,
      patientsAddedThisMonth: usage.reduce((s, u) => s + u.patientsAdded, 0),
      messagesThisMonth: usage.reduce((s, u) => s + u.messagesSent, 0),
      outstanding: { count: due.length, paise: due.reduce((s, i) => s + i.totalPaise, 0), overdue: due.filter((i) => i.dueDate < today).length },
      trialsEndingSoon: tenants.filter((t) => t.status === "TRIAL" && t.trialEndsAt && t.trialEndsAt.getTime() - today.getTime() < 7 * 86_400_000).sort((a, b) => a.trialEndsAt!.getTime() - b.trialEndsAt!.getTime()).map((t) => ({ id: t.id, name: t.name, trialEndsAt: t.trialEndsAt })),
    };
  });

  // The newest 200; `before` (the "since" and id of the last one on screen) asks for older ones.
  app.get("/platform/tenants", async (req) => {
    const { q, status, before, limit, open, ...p } = z.object({ before: beforeParam, limit: z.coerce.number().int().min(1).max(200).default(200), q: z.string().trim().max(60).optional(), status: z.enum(["TRIAL", "ACTIVE", "SUSPENDED", "CLOSED"]).optional(), /** Everything that is not closed, for choosing who an announcement is for. */ open: z.enum(["true"]).optional(), ...pageParams }).parse(req.query);
    const where = { ...(status ? { status } : open ? { status: { not: "CLOSED" as const } } : {}), ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}) };
    const tenants = await db.tenant.findMany({
      where: { ...where, ...olderThan(before) },
      include: { memberships: { select: { identityId: true } }, platformInvoices: { orderBy: { periodStart: "desc" }, take: 1 }, planPrices: true },
      orderBy: NEWEST_FIRST, ...(p.page ? pageOf(p) : { take: limit }),
    });
    const rows = await inTurns(tenants, async (t) => ({
      id: t.id, name: t.name, slug: t.slug, kind: t.kind, status: t.status, planCode: t.planCode, trialEndsAt: t.trialEndsAt, createdAt: t.createdAt, suspendedReason: t.suspendedReason, billingGraceUntil: t.billingGraceUntil, handoverUntil: t.handoverUntil,
      staff: new Set(t.memberships.map((m) => m.identityId)).size, patients: await patientCount(t.id), lastInvoice: t.platformInvoices[0] ? { status: t.platformInvoices[0].status, totalPaise: t.platformInvoices[0].totalPaise, dueDate: t.platformInvoices[0].dueDate } : null,
      price: ((p) => (p ? priceView(p, t) : null))(livePrice(t.planPrices)),
    }));
    return p.page ? { rows, total: await db.tenant.count({ where }) } : rows;
  });

  app.get("/platform/tenants/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const t = await db.tenant.findUnique({ where: { id }, include: { platformInvoices: { orderBy: { periodStart: "desc" }, take: 24 }, memberships: { include: { identity: true } }, planPrices: { orderBy: { grantedAt: "desc" }, include: { offer: { select: { name: true } }, invoices: { where: { kind: "TERM" } } } } } });
    if (!t) throw httpError(404, "Hospital not found");
    const by = new Map((await db.identity.findMany({ where: { id: { in: t.planPrices.flatMap((p) => [p.grantedBy, p.endedBy]).filter((x): x is string => !!x) } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    const month = monthOf(new Date()).label;
    const overdue = await overdueOf(id);
    return { ...t, planPrices: t.planPrices.map((p) => ({ ...priceView(p, t, p.invoices), offer: p.offer.name, givenBy: by.get(p.grantedBy ?? "") ?? null, endedBy: by.get(p.endedBy ?? "") ?? null })), staff: new Set(t.memberships.map((m) => m.identityId)).size, patients: await patientCount(id), inCare: await patientsInCare(db, id), overdue: overdue[0] ? { count: overdue.length, paise: overdue.reduce((a, i) => a + i.totalPaise, 0), since: overdue[0].dueDate, locksOn: lockDate(overdue[0].dueDate, t.billingGraceUntil) } : null, usage: { month, ...(await tenantUsage(db, id, month)) }, memberships: t.memberships.map((m) => ({ id: m.id, role: m.role, name: m.identity.fullName, phone: m.identity.phone })) };
  });

  app.patch("/platform/tenants/:id", { config: { care: "open" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { extendTrialDays, suspendedReason: given, reason: why, graceUntil, graceReason, handoverUntil, closeWithPatients, ...rest } = platformTenantPatch.parse(req.body);
    const t = await db.tenant.findUnique({ where: { id } });
    if (!t) throw httpError(404, "Hospital not found");
    const reason = given || why || graceReason || null, suspendedReason = given || why;
    if ((rest.status === "SUSPENDED" || rest.status === "CLOSED") && rest.status !== t.status && (reason?.length ?? 0) < 3) throw httpError(400, `Say why the account is ${rest.status === "CLOSED" ? "closed" : "suspended"}`);
    const data: Record<string, unknown> = { ...rest };
    if (extendTrialDays) {
      const from = t.trialEndsAt && t.trialEndsAt > new Date() ? t.trialEndsAt : new Date();
      data["trialEndsAt"] = new Date(from.getTime() + extendTrialDays * 86_400_000);
      if (t.status !== "SUSPENDED" && t.status !== "CLOSED") data["status"] = "TRIAL";
    }
    if (rest.status === "SUSPENDED") data["suspendedReason"] = suspendedReason ?? "operator";
    if (rest.status && rest.status !== "SUSPENDED") data["suspendedReason"] = null;
    const status = (data["status"] as string | undefined) ?? t.status;

    // Switching a hospital back on while it still owes would be undone within the hour, so it always comes with a date and a reason.
    const overdue = await overdueOf(id);
    const reactivating = t.status === "SUSPENDED" || t.status === "CLOSED" ? status === "ACTIVE" || status === "TRIAL" : false;
    if (reactivating && overdue[0] && (!graceUntil || !graceReason)) throw httpError(409, `${plural(overdue.length, "invoice")} still overdue since ${overdue[0].dueDate.toISOString().slice(0, 10)}. Give a date to pay by and a reason, or record the payment.`, { code: "GRACE_REQUIRED" });
    if (graceUntil || graceReason) {
      if (!graceUntil || !graceReason) throw httpError(400, "Extra time to pay needs both a date and a reason");
      if (!overdue[0]) throw httpError(409, "This hospital has no overdue invoice to give more time for");
      if (status === "SUSPENDED" || status === "CLOSED") throw httpError(409, "Reactivate the hospital to give it more time to pay");
      const until = endOfDay(graceUntil);
      if (until.getTime() <= Date.now() || until.getTime() > Date.now() + (MAX_GRACE_DAYS + 1) * DAY) throw httpError(400, `Choose a date from today up to ${MAX_GRACE_DAYS} days ahead`);
      if (until.getTime() <= overdue[0].dueDate.getTime() + GRACE_DAYS * DAY) throw httpError(400, "The account would stay open past that date anyway. Choose a later one");
      Object.assign(data, { billingGraceUntil: until, billingGraceReason: graceReason });
    } else if (status === "SUSPENDED" || status === "CLOSED") Object.assign(data, { billingGraceUntil: null, billingGraceReason: null });

    // Closing ends care records for good on the hospital's side: never by surprise while someone is in a bed, and always with time to take the records away.
    let inCare: Awaited<ReturnType<typeof patientsInCare>> | null = null;
    if (status === "CLOSED" && t.status !== "CLOSED") {
      inCare = await patientsInCare(db, id);
      if (inCare.admitted + inCare.emergency > 0 && !closeWithPatients) throw httpError(409, `${plural(inCare.admitted, "patient is", "patients are")} admitted and ${inCare.emergency} in the emergency department. Suspend the account instead, so staff can finish their care, or confirm that this hospital has moved them to other records.`, { code: "PATIENTS_IN_CARE", ...inCare });
    }
    if (handoverUntil) {
      if (status !== "CLOSED") throw httpError(400, "A hand-over date is only for a closed account");
      const until = endOfDay(handoverUntil);
      if (until.getTime() <= Date.now() || until.getTime() > Date.now() + (MAX_HANDOVER_DAYS + 1) * DAY) throw httpError(400, `Choose a hand-over date from today up to ${MAX_HANDOVER_DAYS} days ahead`);
      data["handoverUntil"] = until;
    } else if (status === "CLOSED" && t.status !== "CLOSED") data["handoverUntil"] = new Date(Date.now() + HANDOVER_DAYS * DAY);
    else if (status !== "CLOSED") data["handoverUntil"] = null;

    const { updated, given: promised, stopped } = await db.$transaction(async (tx) => {
      await lockTenant(tx, id);
      const was = await tx.tenant.findUniqueOrThrow({ where: { id } }), updated = await tx.tenant.update({ where: { id }, data });
      return { updated, ...(await followAccount(tx, was, updated, { by: platformUser(req).sub })) };
    });
    clearTenantCache(id);
    if (promised) await startPrices(db, new Date(), [id]);
    await operatorAudit(db, req, "tenant.update", { tenantId: id, type: "tenant", id, meta: { before: { status: t.status, plan: t.planCode, trialEndsAt: t.trialEndsAt }, after: { status: updated.status, plan: updated.planCode, trialEndsAt: updated.trialEndsAt }, extendTrialDays: extendTrialDays ?? null, reason, ...(graceUntil ? { graceUntil: updated.billingGraceUntil, overdue: overdue.map((i) => i.invoiceNo) } : {}), ...(updated.handoverUntil ? { handoverUntil: updated.handoverUntil } : {}), ...(inCare && inCare.admitted + inCare.emergency > 0 ? { closedWithPatients: inCare } : {}), ...(promised ? { price: priceWords(promised) } : {}), ...(stopped ? { priceStopped: priceWords(stopped) } : {}) } });
    // The hospital is told what changed on its account, in its own audit trail.
    const said = [updated.planCode !== t.planCode && `Plan: ${PLANS[t.planCode].label} to ${PLANS[updated.planCode].label}`, updated.status !== t.status && ACCOUNT[updated.status], extendTrialDays && `Trial longer by ${plural(extendTrialDays, "day")}`, graceUntil && `More time to pay, until ${graceUntil}`, handoverUntil && `Records can be downloaded until ${handoverUntil}`, promised && `Price agreed: ${priceWords(promised)}`, stopped && `No longer applies: ${priceWords(stopped)}`].filter(Boolean).join(". ");
    if (said) await tellHospital(db, req, id, "support.account", { name: said, reason });
    return updated;
  });

  // ── the operator's own legal details, as its invoices must show them ──
  app.get("/platform/operator-profile", async () => ({ profile: await db.operatorProfile.findUnique({ where: { id: 1 } }), states: GST_STATES, serviceRates: ratesFor(await gstRules(db), "SERVICE_RATE", new Date()) }));
  app.put("/platform/operator-profile", { config: { care: "open" } }, async (req) => {
    const input = operatorProfileInput.parse(req.body);
    if (input.gstPercent && !ratesFor(await gstRules(db), "SERVICE_RATE", new Date()).includes(input.gstPercent)) throw httpError(400, `${input.gstPercent}% is not a GST rate in force for services`);
    const data = { ...input, gstin: input.gstin ?? null, sacCode: input.sacCode ?? null, gstPercent: input.gstPercent ?? null, email: input.email ?? null, phone: input.phone ?? null, updatedBy: platformUser(req).sub };
    const row = await db.operatorProfile.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
    await operatorAudit(db, req, "operator.profile", { type: "operator_profile", meta: { gstin: data.gstin, gstPercent: data.gstPercent, sacCode: data.sacCode } });
    return row;
  });

  // ── GST rules for every hospital: dated, sourced, added and ended but never rewritten ──
  const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);
  app.get("/platform/gst-rules", async (req) => {
    const { kind, ...p } = z.object({ kind: z.string().max(40).optional(), ...pageParams }).parse(req.query);
    const where = kind ? { kind: kind as never } : {}, orderBy = [{ kind: "asc" as const }, { effectiveFrom: "desc" as const }, { label: "asc" as const }, { id: "asc" as const }];
    if (!p.page) return db.gstRule.findMany({ where, orderBy });
    return { rows: await db.gstRule.findMany({ where, orderBy, ...pageOf(p) }), total: await db.gstRule.count({ where }) };
  });
  app.post("/platform/gst-rules", { config: { care: "open" } }, async (req, reply) => {
    const input = gstRuleInput.parse(req.body);
    const from = dateOnly(input.effectiveFrom), to = input.effectiveTo ? dateOnly(input.effectiveTo) : null;
    const row = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('gst-rules', 0))`;
      const same = await tx.gstRule.findMany({ where: { kind: input.kind, ...(input.kind === "ROOM_RENT" ? {} : input.kind === "NIL_MEDICINE" ? { label: { equals: input.label, mode: "insensitive" } } : { ratePercent: input.ratePercent }) } });
      if (input.kind === "ROOM_RENT") {
        // Only one room rule applies on any day: the new one takes over, and the old one ends the day before.
        const open = same.find((r) => !r.effectiveTo && r.effectiveFrom < from);
        if (open) { open.effectiveTo = new Date(from.getTime() - DAY); await tx.gstRule.update({ where: { id: open.id }, data: { effectiveTo: open.effectiveTo } }); }
      }
      if (same.some((r) => (!to || r.effectiveFrom <= to) && (!r.effectiveTo || r.effectiveTo >= from))) throw httpError(409, "A rule like this already covers those dates. End it first.");
      return tx.gstRule.create({ data: { ...input, effectiveFrom: from, effectiveTo: to, createdBy: platformUser(req).sub } });
    });
    await operatorAudit(db, req, "gst_rule.add", { type: "gst_rule", id: row.id, meta: { ...input } });
    return reply.code(201).send(row);
  });
  app.post("/platform/gst-rules/:id/end", { config: { care: "open" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const effectiveTo = dateOnly(gstRuleEndInput.parse(req.body).effectiveTo);
    const old = await db.gstRule.findUnique({ where: { id } });
    if (!old) throw httpError(404, "Rule not found");
    if (effectiveTo < old.effectiveFrom) throw httpError(400, "The last day is before the first");
    if (old.effectiveTo && old.effectiveTo < indianDay(new Date())) throw httpError(409, "This rule has already ended");
    const row = await db.gstRule.update({ where: { id }, data: { effectiveTo } });
    await operatorAudit(db, req, "gst_rule.end", { type: "gst_rule", id, meta: { label: old.label, effectiveTo } });
    return row;
  });

  // ── Swasthya's invoices to hospitals ──
  app.get("/platform/invoices", async (req) => {
    const { status, after, tenantId, ...p } = z.object({ /** The last one on screen: gives the 200 after it. */ after: z.string().uuid().optional(), status: z.enum(["DUE", "PAID", "VOID"]).optional(), tenantId: z.string().uuid().optional(), ...pageParams }).parse(req.query);
    const where = { ...(status ? { status } : {}), ...(tenantId ? { tenantId } : {}) }, include = { tenant: { select: { id: true, name: true } } };
    const newest = [{ periodStart: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];
    if (!p.page) return db.platformInvoice.findMany({ where, include, orderBy: newest, take: 200, ...(after ? { cursor: { id: after }, skip: 1 } : {}) });
    // What is still to be paid is read with the longest overdue first; the sums are over every match, not the page.
    const late = { AND: [where, { status: "DUE" as const, dueDate: { lt: new Date(`${todayIst()}T00:00:00Z`) } }] };
    const [rows, sum, overdue] = await Promise.all([
      db.platformInvoice.findMany({ where, include, orderBy: status === "DUE" ? [{ dueDate: "asc" }, ...newest] : newest, ...pageOf(p) }),
      db.platformInvoice.aggregate({ where, _count: true, _sum: { totalPaise: true } }),
      db.platformInvoice.aggregate({ where: late, _count: true, _sum: { totalPaise: true } }),
    ]);
    return { rows, total: sum._count, sumPaise: sum._sum.totalPaise ?? 0, lateCount: overdue._count, latePaise: overdue._sum.totalPaise ?? 0 };
  });

  app.post("/platform/invoices/generate", { config: { care: "open" } }, async (req) => {
    const { month, tenantIds } = generateInvoicesInput.parse(req.body);
    const r = await generateInvoices(db, month, new Date(), tenantIds);
    await operatorAudit(db, req, "invoices.generate", { meta: { month, hospitals: tenantIds?.length ?? "all" } });
    return r;
  });

  app.post("/platform/enforce", { config: { care: "open" } }, async (req) => {
    const { tenantIds } = enforceInput.parse(req.body ?? {});
    const r = await enforceBilling(db, new Date(), tenantIds);
    clearTenantCache();
    await operatorAudit(db, req, "billing.enforce", { meta: { hospitals: tenantIds?.length ?? "all" } });
    return r;
  });

  app.post("/platform/invoices/:id/pay", { config: { care: "open" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { paymentRef } = payPlatformInvoiceInput.parse(req.body);
    const inv = await db.platformInvoice.findUnique({ where: { id }, select: { invoiceNo: true, tenantId: true, totalPaise: true } });
    if (!inv) throw httpError(404, "Invoice not found");
    const r = await settlePlatformInvoice(db, id, paymentRef);
    if (r.outcome === "already") throw httpError(409, "Invoice is not due");
    await operatorAudit(db, req, "invoice.mark_paid", { tenantId: inv.tenantId, type: "platform_invoice", id, meta: { invoiceNo: inv.invoiceNo, totalPaise: inv.totalPaise, paymentRef } });
    return { paid: true, ...r };
  });

  app.get("/platform/invoices/:id/pdf", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const inv = await db.platformInvoice.findUnique({ where: { id }, include: { tenant: { select: { name: true } } } });
    if (!inv) throw httpError(404, "Invoice not found");
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${inv.invoiceNo}.pdf"`).send(await platformInvoicePdf(inv, inv.tenant));
  });

  app.post("/platform/invoices/:id/void", { config: { care: "open" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3, "Say why").max(200) }).parse(req.body ?? {});
    const inv = await db.platformInvoice.findUnique({ where: { id } });
    const done = await db.platformInvoice.updateMany({ where: { id, status: "DUE" }, data: { status: "VOID" } });
    if (done.count === 0 || !inv) throw httpError(409, "Only due invoices can be voided");
    await enforceBilling(db, new Date(), [inv.tenantId]);
    clearTenantCache();
    await operatorAudit(db, req, "invoice.void", { tenantId: inv.tenantId, type: "platform_invoice", id, meta: { invoiceNo: inv.invoiceNo, totalPaise: inv.totalPaise, reason } });
    return { voided: true };
  });
}
