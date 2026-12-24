import { PLANS, indianDay, listPrice, offerPrice, perMonth, periodEnd, priceName, unusedPaise, ymdOf, type PlanCode } from "@hms/billing-core";
import type { PlatformInvoice, PrismaClient, Tenant, TenantPlanPrice } from "@hms/db";
import { asOffer, asPrice, openOffers, startDay, stateOf } from "@hms/db/plan-offers";

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
type Terms = Pick<TenantPlanPrice, "planCode" | "pricePaise" | "months" | "billing">;

/** One line for the audit trails: "Unlimited, ₹1,20,000 for 12 months, invoiced monthly". */
export const priceWords = (p: Terms) => `${PLANS[p.planCode].label}, ${rupees(p.pricePaise)} for ${p.months === 1 ? "a month" : `${p.months} months`}, ${p.billing === "UPFRONT" ? "paid ahead" : "invoiced monthly"}`;
export const termsView = (p: Terms) => ({ planCode: p.planCode, pricePaise: p.pricePaise, listPaise: listPrice(p), months: p.months, billing: p.billing, monthlyPaise: perMonth(p), words: priceName(p.months) });

/** The open offer on each plan, as shown to people who are choosing one. */
export const offersOnPlans = async (db: PrismaClient, now = new Date()) => new Map((await openOffers(db, now)).map((o): [PlanCode, ReturnType<typeof termsView> & { openUntil: string | null }] => [o.planCode, { ...termsView({ ...o, pricePaise: offerPrice(o) }), openUntil: o.openUntil && ymdOf(o.openUntil) }]));

type Term = Pick<PlatformInvoice, "status" | "invoiceNo">;
const kept = (term: Term[]) => term.find((i) => i.status !== "VOID") ?? null;
/** Something only a person can settle: money paid ahead when the price stopped, or a running price that was to be paid ahead and has no invoice. */
export const needsDecision = (p: TenantPlanPrice, term: Term[]): "STOPPED" | "NO_INVOICE" | null => (p.reviewReason && !p.reviewedAt ? "STOPPED" : p.billing === "UPFRONT" && stateOf(p) === "RUNNING" && term.length > 0 && !kept(term) ? "NO_INVOICE" : null);

/** A promised price with its dates. While the free trial runs, the dates are those it will have if the trial ends as planned. */
export function priceView(p: TenantPlanPrice, t: Pick<Tenant, "trialEndsAt">, term: Term[] = []) {
  const state = stateOf(p), startsOn = p.startsOn ?? startDay(t, p.grantedAt), endsOn = p.endsOn ?? periodEnd(startsOn, p.months), invoice = kept(term);
  return {
    id: p.id, ...termsView(p), state, startsOn: ymdOf(startsOn), endsOn: ymdOf(endsOn), endedOn: p.endedOn && ymdOf(p.endedOn), endedReason: p.endedReason, source: p.source, reason: p.reason, grantedAt: p.grantedAt,
    decide: needsDecision(p, term), termInvoice: invoice && { invoiceNo: invoice.invoiceNo, status: invoice.status }, unusedPaise: p.reviewReason ? unusedPaise(asPrice(p)) : 0, reviewNote: p.reviewNote, reviewedAt: p.reviewedAt,
    // Stopped by mistake: it can go on with the same last day, unless what was paid ahead has been dealt with.
    canResume: state === "STOPPED" && !!p.startsOn && p.endsOn! >= indianDay(new Date()) && !p.reviewedAt,
  };
}
