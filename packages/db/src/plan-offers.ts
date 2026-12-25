import { PLANS, indianDay, offerPrice, periodEnd, priceState, type AgreedPrice, type OfferBilling, type OfferTerms, type PlanCode, type PriceState } from "@hms/billing-core";
import type { PlanOffer, Prisma, PrismaClient, Tenant, TenantPlanPrice } from "./index";

type Tx = Prisma.TransactionClient;
type Any = PrismaClient | Tx;
export type PriceSource = "SIGNUP" | "ONBOARD" | "PLAN_CHANGE" | "OPERATOR";
/** The database keeps these as text with a check on it; this gives them their real type. */
export const asPrice = (p: TenantPlanPrice) => p as TenantPlanPrice & AgreedPrice;
export const asOffer = (o: PlanOffer) => o as PlanOffer & OfferTerms;
export const stateOf = (p: TenantPlanPrice, now = new Date()): PriceState => priceState(p, indianDay(now));
/** A price that is running or still waiting for the paid plan to start. */
export const livePrice = (list: TenantPlanPrice[], now = new Date()) => list.find((p) => ["WAITING", "RUNNING"].includes(stateOf(p, now))) ?? null;

/** One change to a hospital's plan or price at a time. */
export const lockTenant = (tx: Tx, tenantId: string) => tx.$queryRaw`SELECT 1 FROM platform.tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;

/** The offers new hospitals get today: switched on, and inside their dates in India. */
export const openOffers = async (db: Any, now = new Date()) => (await db.planOffer.findMany({ where: { active: true, openFrom: { lte: indianDay(now) }, OR: [{ openUntil: null }, { openUntil: { gte: indianDay(now) } }] } })).map(asOffer);

/** When its paid plan starts: the day the free trial ends, or the day the price was given if that was later. */
export const startDay = (t: Pick<Tenant, "trialEndsAt">, grantedAt: Date) => indianDay(t.trialEndsAt && t.trialEndsAt > grantedAt ? t.trialEndsAt : grantedAt);

/** New means that it never had such a price and that no month of a paid plan was ever invoiced. Paying hospitals get a price only from an operator. */
async function isNew(db: Any, tenantId: string, prices: TenantPlanPrice[]) {
  return !prices.some((p) => p.startsOn) && (await db.platformInvoice.count({ where: { tenantId, status: { not: "VOID" } } })) === 0;
}
/** The offer this hospital would get if it chose `plan` now. */
export async function offerFor(db: Any, t: Pick<Tenant, "id" | "status">, plan: PlanCode, now = new Date()) {
  if (t.status === "CLOSED") return null;
  const offer = (await openOffers(db, now)).find((o) => o.planCode === plan);
  if (!offer) return null;
  const prices = await db.tenantPlanPrice.findMany({ where: { tenantId: t.id } });
  return !livePrice(prices, now) && (await isNew(db, t.id, prices)) ? offer : null;
}

export const givePrice = (tx: Tx, o: { tenantId: string; offer: PlanOffer; billing?: OfferBilling; source: PriceSource; reason: string; by: string | null; now?: Date }) => tx.tenantPlanPrice.create({
  data: { tenantId: o.tenantId, offerId: o.offer.id, planCode: o.offer.planCode, pricePaise: offerPrice(asOffer(o.offer)), months: o.offer.months, billing: o.billing ?? o.offer.billing, source: o.source, reason: o.reason, grantedBy: o.by, grantedAt: o.now ?? new Date() },
});

/** Gives a hospital the offer that is open for its plan, if it is new. Call it with the hospital locked, or before anybody else can know of it. */
export async function giveOpenOffer(tx: Tx, t: Pick<Tenant, "id" | "status" | "planCode">, o: { source: PriceSource; by: string | null; now?: Date }): Promise<TenantPlanPrice | null> {
  const offer = await offerFor(tx, t, t.planCode, o.now);
  const reason = { SIGNUP: "Signed up", ONBOARD: "Set up by an operator", PLAN_CHANGE: "Chose the plan as a new hospital", OPERATOR: "Given by an operator" }[o.source];
  return offer && givePrice(tx, { tenantId: t.id, offer, source: o.source, reason: `${reason} while “${offer.name}” was open`, by: o.by, now: o.now });
}

/** Ends a price for good. What was paid ahead is not returned by itself: an operator is asked to decide. */
export async function stopPrice(tx: Tx, p: TenantPlanPrice, o: { reason: string; by: string | null; now?: Date }): Promise<TenantPlanPrice> {
  const ahead = p.billing === "UPFRONT" && p.startsOn ? await tx.platformInvoice.findFirst({ where: { planPriceId: p.id, kind: "TERM", status: { not: "VOID" } }, select: { status: true } }) : null;
  return tx.tenantPlanPrice.update({ where: { id: p.id }, data: { endedOn: indianDay(o.now ?? new Date()), endedReason: o.reason, endedBy: o.by, reviewReason: ahead ? (ahead.status === "PAID" ? "PAID_AHEAD" : "INVOICE_OPEN") : null } });
}

/**
 * What a change to an account does to its price. Call it in the transaction that changed the account, with the hospital locked.
 * - Another plan: a running price ends, and coming back does not start it again. One that is still waiting waits on: the plan on the day the trial ends decides.
 * - Closing: it ends. Making the account read-only changes nothing, and the last day does not move.
 * - A longer trial: a price that nothing was invoiced on yet waits again for the new end of the trial.
 * - A new hospital that chooses a plan with an open offer gets it.
 */
export async function followAccount(tx: Tx, before: Tenant, after: Tenant, o: { by: string | null; now?: Date }): Promise<{ given: TenantPlanPrice | null; stopped: TenantPlanPrice | null }> {
  const now = o.now ?? new Date();
  const live = livePrice(await tx.tenantPlanPrice.findMany({ where: { tenantId: after.id } }), now);
  if (after.status === "CLOSED") return { given: null, stopped: live && before.status !== "CLOSED" ? await stopPrice(tx, live, { ...o, reason: "The account was closed" }) : null };
  const moved = before.planCode !== after.planCode;
  if (live?.startsOn && moved) return { given: null, stopped: await stopPrice(tx, live, { ...o, reason: `Moved to the ${PLANS[after.planCode].label} plan` }) };
  if (live?.startsOn && after.trialEndsAt && after.trialEndsAt > now && !(await tx.platformInvoice.count({ where: { tenantId: after.id, status: { not: "VOID" }, periodEnd: { gte: live.startsOn } } })))
    await tx.tenantPlanPrice.update({ where: { id: live.id }, data: { startsOn: null, endsOn: null } });
  return { given: moved && !live ? await giveOpenOffer(tx, after, { source: "PLAN_CHANGE", by: o.by, now }) : null, stopped: null };
}

/** Fills in the dates of the prices whose paid plan has started. Safe to repeat, and beside another copy of itself. */
export async function datePrices(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<number> {
  const waiting = await db.tenantPlanPrice.findMany({
    where: { startsOn: null, endedOn: null, ...(onlyTenants ? { tenantId: { in: onlyTenants } } : {}), tenant: { status: { not: "CLOSED" }, OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: now } }] } }, select: { id: true, tenantId: true },
  });
  let started = 0;
  for (const w of waiting) started += await db.$transaction(async (tx) => {
    await lockTenant(tx, w.tenantId);
    const p = await tx.tenantPlanPrice.findUniqueOrThrow({ where: { id: w.id }, include: { tenant: true } }), t = p.tenant;
    if (p.startsOn || p.endedOn || t.status === "CLOSED" || (t.trialEndsAt && t.trialEndsAt > now)) return 0;
    const from = startDay(t, p.grantedAt);
    if (t.planCode !== p.planCode) { await tx.tenantPlanPrice.update({ where: { id: p.id }, data: { endedOn: from, endedReason: `The free trial ended on the ${PLANS[t.planCode].label} plan` } }); return 0; }
    await tx.tenantPlanPrice.update({ where: { id: p.id }, data: { startsOn: from, endsOn: periodEnd(from, p.months) } });
    return 1;
  });
  return started;
}
