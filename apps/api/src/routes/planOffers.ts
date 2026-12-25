import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { PLANS, TRIAL_DAYS, listPrice, offerPrice, type OfferTerms } from "@hms/billing-core";
import { givePlanPriceInput, planOfferInput, planOfferOffInput, planOfferOnInput, planPriceReasonInput, settlePlanPriceInput } from "@hms/contracts";
import type { PlanOffer, PrismaClient } from "@hms/db";
import { asOffer, givePrice, livePrice, lockTenant, openOffers, stateOf, stopPrice } from "@hms/db/plan-offers";
import { startPrices } from "@hms/db/platform-billing";
import { platformFlags } from "../flags";
import { platformGuard, platformUser } from "../guards";
import { needsDecision, offersOnPlans, priceView, priceWords, termsView } from "../planPrices";
import { httpError } from "../util";
import { pageOf, pageParams } from "../paging";
import { operatorAudit, tellHospital } from "./platformOps";

const idParam = z.object({ id: z.string().uuid() });
const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);

/** What anybody can see before signing up: the plans, their prices, and the offers that are open today. An offer that is not confirmed is not mentioned. */
export async function publicPlanRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.get("/public/plans", async () => {
    const [open, op, flags] = await Promise.all([offersOnPlans(db), db.operatorProfile.findUnique({ where: { id: 1 }, select: { gstin: true, gstPercent: true } }), platformFlags(db)]);
    return {
      gstPercent: op?.gstin ? op.gstPercent! : 0, trialDays: Number(flags.get("trial_days")?.value?.["days"] ?? TRIAL_DAYS),
      plans: Object.values(PLANS).map((p) => ({ code: p.code, label: p.label, monthlyPaise: p.monthlyPaise, perPatientPaise: p.perPatientPaise, seats: p.seats, offer: open.get(p.code) ?? null })),
    };
  });
}

/** The operator's side: the offers, and the price each hospital was promised. Every change needs a reason and is written in the audit. */
export default async function planOfferRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", platformGuard);
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  const hospital = { tenant: { select: { id: true, name: true, status: true, trialEndsAt: true } }, offer: { select: { name: true } }, invoices: { where: { kind: "TERM" as const } } };
  app.get("/platform/offers", async (req) => {
    const page = z.object(pageParams).parse(req.query), orderBy = [{ grantedAt: "desc" as const }, { id: "desc" as const }];
    // With a page: that page of hospitals, and apart from it every hospital that waits for a decision, wherever it is in the list.
    const [offers, prices, open, counted, waiting] = await Promise.all([
      db.planOffer.findMany({ orderBy: [{ active: "desc" }, { createdAt: "desc" }] }),
      db.tenantPlanPrice.findMany({ orderBy, include: hospital, ...(page.page ? pageOf(page) : {}) }),
      openOffers(db),
      page.page ? db.tenantPlanPrice.findMany() : [],
      page.page ? db.tenantPlanPrice.findMany({ where: { OR: [{ reviewReason: { not: null }, reviewedAt: null }, { billing: "UPFRONT", invoices: { some: { kind: "TERM" }, none: { kind: "TERM", status: { not: "VOID" } } } }] }, orderBy, include: hospital }) : [],
    ]);
    const who = await names([...offers.map((o) => o.updatedBy), ...prices.map((p) => p.grantedBy)]);
    const shown = (p: (typeof prices)[number]) => ({ ...priceView(p, p.tenant, p.invoices), offer: p.offer.name, givenBy: who.get(p.grantedBy ?? "") ?? null, tenant: { id: p.tenant.id, name: p.tenant.name, status: p.tenant.status } });
    const all = page.page ? counted : prices;
    return {
      offers: offers.map((o) => {
        const mine = all.filter((p) => p.offerId === o.id), count = (s: string) => mine.filter((p) => stateOf(p) === s).length;
        return { id: o.id, name: o.name, ...termsView({ ...o, pricePaise: offerPrice(asOffer(o)) }), percentOff: o.percentOff, openFrom: o.openFrom, openUntil: o.openUntil, active: o.active, openToday: open.some((x) => x.id === o.id), confirmedAt: o.confirmedAt, updatedBy: who.get(o.updatedBy ?? "") ?? null, updatedAt: o.updatedAt, hospitals: { waiting: count("WAITING"), running: count("RUNNING"), over: count("OVER") + count("STOPPED") } };
      }),
      ...(page.page ? { rows: prices.map(shown), total: counted.length, decide: waiting.map(shown).filter((p) => p.decide) } : { hospitals: prices.map(shown) }),
    };
  });

  const offer = async (req: FastifyRequest) => { const o = await db.planOffer.findUnique({ where: { id: idParam.parse(req.params).id } }); if (!o) throw httpError(404, "Offer not found"); return o; };
  const about = (o: PlanOffer) => ({ title: o.name, price: priceWords({ ...o, pricePaise: offerPrice(asOffer(o)) }), openFrom: o.openFrom, openUntil: o.openUntil });
  /** An offer that costs as much as the plan, or more, is a mistake in typing. */
  const cheaper = (i: OfferTerms) => { if (offerPrice(i) >= listPrice(i)) throw httpError(400, `That is not less than the normal price, ₹${(listPrice(i) / 100).toLocaleString("en-IN")} for ${i.months} months`); };
  const onlyOne = (e: unknown) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "Another offer on this plan is switched on. Switch that one off first.") : e; };

  app.post("/platform/offers", { config: { care: "open" } }, async (req, reply) => {
    const { reason, ...i } = planOfferInput.parse(req.body);
    cheaper(i);
    const by = platformUser(req).sub, row = await db.planOffer.create({ data: { ...i, openFrom: dateOnly(i.openFrom), openUntil: i.openUntil ? dateOnly(i.openUntil) : null, createdBy: by, updatedBy: by } });
    await operatorAudit(db, req, "offer.create", { type: "plan_offer", id: row.id, meta: { ...about(row), reason } });
    return reply.code(201).send(row);
  });
  // Changes what the next hospitals get. A price already promised was written down with the hospital and stays as it is.
  app.put("/platform/offers/:id", { config: { care: "open" } }, async (req) => {
    const { reason, ...i } = planOfferInput.parse(req.body), old = await offer(req);
    cheaper(i);
    const row = await db.planOffer.update({ where: { id: old.id }, data: { ...i, openFrom: dateOnly(i.openFrom), openUntil: i.openUntil ? dateOnly(i.openUntil) : null, updatedBy: platformUser(req).sub } }).catch(onlyOne);
    await operatorAudit(db, req, "offer.update", { type: "plan_offer", id: row!.id, meta: { ...about(row!), was: about(old).price, reason } });
    return row;
  });
  app.post("/platform/offers/:id/on", { config: { care: "open" } }, async (req) => {
    const { reason, billing, openFrom, openUntil } = planOfferOnInput.parse(req.body), old = await offer(req);
    cheaper({ ...asOffer(old), billing });
    const row = await db.planOffer.update({ where: { id: old.id }, data: { active: true, billing, openFrom: dateOnly(openFrom), openUntil: openUntil ? dateOnly(openUntil) : null, confirmedAt: new Date(), updatedBy: platformUser(req).sub } }).catch(onlyOne);
    await operatorAudit(db, req, "offer.on", { type: "plan_offer", id: row!.id, meta: { ...about(row!), reason } });
    return row;
  });
  app.post("/platform/offers/:id/off", { config: { care: "open" } }, async (req) => {
    const { reason } = planOfferOffInput.parse(req.body), old = await offer(req);
    if (!old.active) throw httpError(409, "This offer is already off");
    const row = await db.planOffer.update({ where: { id: old.id }, data: { active: false, updatedBy: platformUser(req).sub } });
    await operatorAudit(db, req, "offer.off", { type: "plan_offer", id: row.id, meta: { ...about(row), reason } });
    return row;
  });

  // ── the price of one hospital ──
  app.post("/platform/tenants/:id/plan-price", { config: { care: "open" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), { offerId, billing, reason } = givePlanPriceInput.parse(req.body), by = platformUser(req).sub;
    const o = await db.planOffer.findUnique({ where: { id: offerId } });
    if (!o) throw httpError(404, "Offer not found");
    const row = await db.$transaction(async (tx) => {
      await lockTenant(tx, id);
      const t = await tx.tenant.findUnique({ where: { id }, include: { planPrices: true } });
      if (!t) throw httpError(404, "Hospital not found");
      if (t.status === "CLOSED") throw httpError(409, "This account is closed");
      if (t.planCode !== o.planCode) throw httpError(409, `This price is for the ${PLANS[o.planCode].label} plan. Change the plan of the hospital first.`);
      if (livePrice(t.planPrices)) throw httpError(409, "This hospital already has a lower price. End that one first.");
      return givePrice(tx, { tenantId: id, offer: o, billing, source: "OPERATOR", reason, by });
    });
    await startPrices(db, new Date(), [id]);
    await operatorAudit(db, req, "price.give", { tenantId: id, type: "plan_price", id: row.id, meta: { price: priceWords(row), reason } });
    await tellHospital(db, req, id, "support.account", { name: `Price agreed: ${priceWords(row)}`, reason });
    return reply.code(201).send(await one(row.id));
  });

  const one = async (id: string) => { const p = await db.tenantPlanPrice.findUnique({ where: { id }, include: { tenant: true, invoices: { where: { kind: "TERM" } } } }); if (!p) throw httpError(404, "Price not found"); return priceView(p, p.tenant, p.invoices); };
  /** Reads a price with its hospital locked, so two operators cannot act on it at the same moment. */
  const change = async (req: FastifyRequest, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0], p: Awaited<ReturnType<typeof load>>) => Promise<unknown>) => {
    const { id } = idParam.parse(req.params), found = await db.tenantPlanPrice.findUnique({ where: { id }, select: { tenantId: true } });
    if (!found) throw httpError(404, "Price not found");
    return db.$transaction(async (tx) => { await lockTenant(tx, found.tenantId); const p = await load(tx, id); await fn(tx, p); return p; });
  };
  const load = (tx: Pick<PrismaClient, "tenantPlanPrice">, id: string) => tx.tenantPlanPrice.findUniqueOrThrow({ where: { id }, include: { tenant: { include: { planPrices: true } }, invoices: { where: { kind: "TERM" } } } });

  app.post("/platform/plan-prices/:id/stop", { config: { care: "open" } }, async (req) => {
    const { reason } = planPriceReasonInput.parse(req.body);
    const p = await change(req, (tx, x) => { if (!["WAITING", "RUNNING"].includes(stateOf(x))) throw httpError(409, "This price has already ended"); return stopPrice(tx, x, { reason, by: platformUser(req).sub }); });
    await operatorAudit(db, req, "price.stop", { tenantId: p.tenantId, type: "plan_price", id: p.id, meta: { price: priceWords(p), reason } });
    await tellHospital(db, req, p.tenantId, "support.account", { name: `No longer applies: ${priceWords(p)}`, reason });
    return one(p.id);
  });
  app.post("/platform/plan-prices/:id/resume", { config: { care: "open" } }, async (req) => {
    const { reason } = planPriceReasonInput.parse(req.body);
    const p = await change(req, (tx, x) => {
      if (!priceView(x, x.tenant).canResume) throw httpError(409, x.reviewedAt ? "What was paid ahead has already been settled, so this price cannot go on" : "This price cannot go on: its last day has passed, or it never started");
      if (x.tenant.status === "CLOSED") throw httpError(409, "This account is closed");
      if (x.tenant.planCode !== x.planCode) throw httpError(409, `Put the hospital back on the ${PLANS[x.planCode].label} plan first`);
      if (livePrice(x.tenant.planPrices)) throw httpError(409, "This hospital already has another lower price");
      return tx.tenantPlanPrice.update({ where: { id: x.id }, data: { endedOn: null, endedReason: null, endedBy: null, reviewReason: null } });
    });
    await startPrices(db, new Date(), [p.tenantId]);
    await operatorAudit(db, req, "price.resume", { tenantId: p.tenantId, type: "plan_price", id: p.id, meta: { price: priceWords(p), reason } });
    await tellHospital(db, req, p.tenantId, "support.account", { name: `Applies again: ${priceWords(p)}`, reason });
    return one(p.id);
  });
  // Money paid ahead when a price stopped: what was decided is kept. The money itself moves outside this system.
  app.post("/platform/plan-prices/:id/settle", { config: { care: "open" } }, async (req) => {
    const { note } = settlePlanPriceInput.parse(req.body);
    const p = await change(req, (tx, x) => { if (needsDecision(x, x.invoices) !== "STOPPED") throw httpError(409, "There is nothing to decide here"); return tx.tenantPlanPrice.update({ where: { id: x.id }, data: { reviewedAt: new Date(), reviewedBy: platformUser(req).sub, reviewNote: note } }); });
    await operatorAudit(db, req, "price.settle", { tenantId: p.tenantId, type: "plan_price", id: p.id, meta: { price: priceWords(p), reason: note } });
    return one(p.id);
  });
  // After the invoice for a period paid ahead was cancelled, for example to correct a name on it.
  app.post("/platform/plan-prices/:id/invoice", { config: { care: "open" } }, async (req) => {
    const { reason } = planPriceReasonInput.parse(req.body);
    const p = await change(req, async (_tx, x) => { if (needsDecision(x, x.invoices) !== "NO_INVOICE") throw httpError(409, "This period has its invoice, or needs none"); });
    const { invoiced } = await startPrices(db, new Date(), [p.tenantId], p.id);
    if (!invoiced) throw httpError(409, "This period has its invoice, or needs none");
    await operatorAudit(db, req, "price.invoice", { tenantId: p.tenantId, type: "plan_price", id: p.id, meta: { price: priceWords(p), reason } });
    return one(p.id);
  });
}
