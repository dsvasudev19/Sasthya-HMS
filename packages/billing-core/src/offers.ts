import { PLANS, type InvoiceLine, type PlanCode } from "./index";

/**
 * A lower price on a plan for a hospital's first months. Months are calendar months in India, and every date here is that day at midnight UTC,
 * the way a date column is read.
 */
export type OfferBilling = "MONTHLY" | "UPFRONT";
export interface OfferTerms { planCode: PlanCode; pricePaise: number | null; percentOff: number | null; months: number; billing: OfferBilling }
/** What one hospital was promised, and when it runs. `pricePaise` is for the whole period, before GST. */
export interface AgreedPrice { planCode: PlanCode; pricePaise: number; months: number; billing: OfferBilling; startsOn: Date | null; endsOn: Date | null; /** The first day it no longer applied, when it was stopped early. */ endedOn: Date | null }
export interface CalendarMonth { start: Date; end: Date }

const DAY = 86_400_000;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const monthsBetween = (a: Date, b: Date) => (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
export const ymdOf = (d: Date) => d.toISOString().slice(0, 10);
export const nextDay = (d: Date) => new Date(d.getTime() + DAY);
export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY);

/** The last day of a period of so many calendar months: 15 Jan to 14 Jan. Where the month has no such day it is the last day of that month, so 29 Feb 2028 runs to 28 Feb 2029. */
export function periodEnd(startsOn: Date, months: number): Date {
  const first = new Date(Date.UTC(startsOn.getUTCFullYear(), startsOn.getUTCMonth() + months, 1));
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(startsOn.getUTCDate() - 1, daysIn(first.getUTCFullYear(), first.getUTCMonth()))));
}

/** The price of the whole period, in paise before GST. */
export const offerPrice = (o: OfferTerms) => o.pricePaise ?? Math.round((PLANS[o.planCode].monthlyPaise * o.months * (100 - (o.percentOff ?? 0))) / 100);
/** What the period would cost at the plan's normal price. */
export const listPrice = (o: { planCode: PlanCode; months: number }) => PLANS[o.planCode].monthlyPaise * o.months;
/** The price spread over its months. */
export const perMonth = (a: { pricePaise: number; months: number }) => Math.round(a.pricePaise / a.months);
/** The instalment of month `k` (from 0). Together they are exactly the price, also when it does not divide evenly. */
const instalment = (a: { pricePaise: number; months: number }, k: number) => Math.round((a.pricePaise * (k + 1)) / a.months) - Math.round((a.pricePaise * k) / a.months);
export const priceName = (months: number) => (months === 12 ? "first-year price" : `price for the first ${months === 1 ? "month" : `${months} months`}`);

export type PriceState = "WAITING" | "RUNNING" | "OVER" | "STOPPED";
/** Follows from the dates alone, so nothing has to run on the last day for the price to end. */
export const priceState = (a: Pick<AgreedPrice, "startsOn" | "endsOn" | "endedOn">, today: Date): PriceState => (a.endedOn ? "STOPPED" : !a.startsOn ? "WAITING" : a.endsOn! < today ? "OVER" : "RUNNING");

/** The promised price that decides what a calendar month costs, or null. A price stopped before the month was over does not count for that month: it is then charged like any other, on the plan the hospital is on. */
export function agreedIn<A extends AgreedPrice>(prices: A[], month: CalendarMonth): A | null {
  return prices.filter((a) => a.startsOn && a.startsOn <= month.end && a.endsOn! >= month.start && (!a.endedOn || a.endedOn > month.end)).sort((a, b) => b.startsOn!.getTime() - a.startsOn!.getTime())[0] ?? null;
}

const monthName = (d: Date) => d.toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const dayName = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The subscription part of one month's invoice.
 *
 * A month is charged whole, also the one in which the paid plan starts: that is how every plan is billed. So the first instalment is charged in the
 * month the price starts, and after `months` instalments it has been paid in full. When it started in the middle of a month, its last days fall in one
 * month more. They are already paid, and only the days after them are charged, at the normal price of the plan. Paid ahead or monthly, the period
 * costs exactly the price that was promised.
 */
export function subscriptionLines(plan: PlanCode, month: CalendarMonth, agreed: AgreedPrice | null): { plan: PlanCode; lines: InvoiceLine[] } {
  const one = (description: string, paise: number): InvoiceLine[] => (paise > 0 ? [{ description, quantity: 1, unitPaise: paise, amountPaise: paise }] : []);
  if (!agreed) return { plan, lines: one(`${PLANS[plan].label} plan, monthly subscription`, PLANS[plan].monthlyPaise) };
  const k = monthsBetween(agreed.startsOn!, month.start);
  if (k < agreed.months) return { plan: agreed.planCode, lines: agreed.billing === "UPFRONT" ? [] : one(`${PLANS[agreed.planCode].label} plan, ${priceName(agreed.months)}, ${monthName(month.start)}`, instalment(agreed, k)) };
  if (agreed.endsOn! >= month.end) return { plan: agreed.planCode, lines: [] };
  const all = month.end.getUTCDate(), left = all - agreed.endsOn!.getUTCDate(), from = nextDay(agreed.endsOn!);
  return { plan, lines: one(`${PLANS[plan].label} plan, ${from.getUTCDate() === all ? "" : `${from.getUTCDate()} to `}${all} ${monthName(month.start)} (${left} of ${all} days), after the ${priceName(agreed.months)}`, Math.round((PLANS[plan].monthlyPaise * left) / all)) };
}

/** The one line of an invoice for a period paid ahead. */
export const termLine = (a: AgreedPrice): InvoiceLine => ({ description: `${PLANS[a.planCode].label} plan, ${priceName(a.months)}, ${dayName(a.startsOn!)} to ${dayName(a.endsOn!)}`, quantity: 1, unitPaise: a.pricePaise, amountPaise: a.pricePaise });

/** What a hospital pays us a month today, before GST: the promised price while it runs, otherwise the plan's. A price paid ahead counts for a part each month. */
export const monthlyFee = (plan: PlanCode, prices: AgreedPrice[], today: Date) => { const a = prices.find((p) => priceState(p, today) === "RUNNING"); return a ? perMonth(a) : PLANS[plan].monthlyPaise; };

/** For the part of a price paid ahead that was not used when it stopped, by days. For the operator to decide on; nothing is returned by itself. */
export function unusedPaise(a: AgreedPrice): number {
  if (a.billing !== "UPFRONT" || !a.startsOn || !a.endedOn || a.endedOn > a.endsOn!) return 0;
  const from = a.endedOn < a.startsOn ? a.startsOn : a.endedOn;
  return Math.floor((a.pricePaise * (daysBetween(from, a.endsOn!) + 1)) / (daysBetween(a.startsOn, a.endsOn!) + 1));
}
