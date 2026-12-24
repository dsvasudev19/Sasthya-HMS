import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agreedIn, computePlatformInvoice, monthlyFee, monthOf, offerPrice, periodEnd, priceState, termLine, unusedPaise, ymdOf, type AgreedPrice, type PlanCode } from "./index";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const deal = (starts: string, o: Partial<AgreedPrice> = {}): AgreedPrice => ({ planCode: "UNLIMITED", pricePaise: 12_000_000, months: 12, billing: "MONTHLY", startsOn: day(starts), endsOn: periodEnd(day(starts), o.months ?? 12), endedOn: null, ...o });
const month = (label: string) => monthOf(new Date(`${label}-15T00:00:00Z`));
/** What the subscription part costs in each of `n` months from `label`, in paise. */
const bill = (a: AgreedPrice, label: string, n: number, plan: PlanCode = "UNLIMITED") => Array.from({ length: n }, (_, i) => { const m = monthOf(new Date(Date.UTC(Number(label.slice(0, 4)), Number(label.slice(5)) - 1 + i, 15))); return computePlatformInvoice({ plan, patientsAdded: 0, messagesSent: 0, gstPercent: 0, month: m, agreed: agreedIn([a], m) }); });

describe("a lower price for the first months", () => {
  it("twelve calendar months, at month ends and in leap years", () => {
    const end = (s: string, n = 12) => ymdOf(periodEnd(day(s), n));
    assert.deepEqual([end("2027-01-01"), end("2027-01-15"), end("2027-01-31"), end("2027-03-01"), end("2028-03-01"), end("2028-02-29"), end("2027-02-28"), end("2027-01-31", 1), end("2027-03-31", 1), end("2027-12-31", 2)],
      ["2027-12-31", "2028-01-14", "2028-01-30", "2028-02-29", "2029-02-28", "2029-02-28", "2028-02-27", "2027-02-28", "2027-04-30", "2028-02-29"]);
  });

  it("from the first of a month: twelve invoices at the lower price, then the normal one", () => {
    const b = bill(deal("2027-01-01"), "2026-12", 15);
    assert.deepEqual(b.map((i) => i.subtotalPaise), [2_000_000, ...Array(12).fill(1_000_000), 2_000_000, 2_000_000]);
    assert.equal(b[1]!.lines[0]!.description, "Unlimited plan, first-year price, Jan 2027");
    assert.equal(b[13]!.lines[0]!.description, "Unlimited plan, monthly subscription");
  });

  it("from the middle of a month: the first month is charged whole, as on every plan, so the last days are already paid", () => {
    const b = bill(deal("2027-01-15"), "2027-01", 14);
    assert.deepEqual(b.map((i) => i.subtotalPaise), [...Array(12).fill(1_000_000), Math.round((2_000_000 * 17) / 31), 2_000_000]);
    assert.equal(b[12]!.lines[0]!.description, "Unlimited plan, 15 to 31 Jan 2028 (17 of 31 days), after the first-year price");
    assert.equal(b.slice(0, 12).reduce((s, i) => s + i.subtotalPaise, 0), 12_000_000);
    // From the last day of a month only one day is left over; from 29 February nothing is.
    assert.equal(bill(deal("2027-01-31"), "2028-01", 1)[0]!.lines[0]!.description, "Unlimited plan, 31 Jan 2028 (1 of 31 days), after the first-year price");
    assert.deepEqual(bill(deal("2028-02-29"), "2029-01", 3).map((i) => i.subtotalPaise), [1_000_000, 0, 2_000_000]);
  });

  it("paid ahead: one line for the period, nothing monthly but messages, and the same cost as paying monthly", () => {
    const a = deal("2027-01-15", { billing: "UPFRONT" });
    assert.deepEqual(termLine(a), { description: "Unlimited plan, first-year price, 15 Jan 2027 to 14 Jan 2028", quantity: 1, unitPaise: 12_000_000, amountPaise: 12_000_000 });
    assert.deepEqual(bill(a, "2027-01", 14).map((i) => i.subtotalPaise), [...Array(12).fill(0), Math.round((2_000_000 * 17) / 31), 2_000_000]);
    const m = month("2027-05"), over = computePlatformInvoice({ plan: "UNLIMITED", patientsAdded: 9, messagesSent: 2_100, gstPercent: 18, month: m, agreed: a });
    assert.deepEqual([over.lines.length, over.subtotalPaise, over.gstPaise], [1, 2_500, 450]);
  });

  it("stopped early: months that were over keep the price, the month it stopped in follows the plan of that day", () => {
    const a = deal("2027-01-01", { endedOn: day("2027-06-15") });
    assert.deepEqual(bill(a, "2027-05", 3, "STARTER").map((i) => [i.plan, i.lines[0]!.description, i.subtotalPaise]), [["UNLIMITED", "Unlimited plan, first-year price, May 2027", 1_000_000], ["STARTER", "Starter plan, monthly subscription", 1_000_000], ["STARTER", "Starter plan, monthly subscription", 1_000_000]]);
    // A late run for a month that was paid ahead charges nothing for it, whatever the plan is by then.
    assert.equal(bill(deal("2027-01-01", { billing: "UPFRONT", endedOn: day("2027-06-01") }), "2027-05", 1, "STARTER")[0]!.subtotalPaise, 0);
  });

  it("instalments add up to the price also when it does not divide, and a percentage is worked out from the plan", () => {
    const b = bill(deal("2027-01-01", { pricePaise: 10_000_000 }), "2027-01", 12).map((i) => i.subtotalPaise);
    assert.equal(b.reduce((x, y) => x + y, 0), 10_000_000); assert.ok(Math.max(...b) - Math.min(...b) <= 1);
    assert.equal(offerPrice({ planCode: "UNLIMITED", pricePaise: null, percentOff: 50, months: 12, billing: "MONTHLY" }), 12_000_000);
    assert.equal(offerPrice({ planCode: "STARTER", pricePaise: null, percentOff: 25, months: 6, billing: "MONTHLY" }), 4_500_000);
  });

  it("what it is today, what a hospital pays a month, and what is left of money paid ahead", () => {
    const a = deal("2027-01-15");
    assert.deepEqual([priceState({ ...a, startsOn: null, endsOn: null }, day("2027-01-01")), priceState(a, day("2028-01-14")), priceState(a, day("2028-01-15")), priceState({ ...a, endedOn: day("2027-03-01") }, day("2027-03-01"))], ["WAITING", "RUNNING", "OVER", "STOPPED"]);
    assert.deepEqual([monthlyFee("UNLIMITED", [a], day("2027-02-01")), monthlyFee("UNLIMITED", [a], day("2028-01-15")), monthlyFee("STARTER", [], day("2027-02-01"))], [1_000_000, 2_000_000, 1_000_000]);
    assert.equal(unusedPaise({ ...deal("2027-01-01", { billing: "UPFRONT" }), endedOn: day("2027-07-02") }), Math.floor((12_000_000 * 183) / 365));
    assert.equal(unusedPaise({ ...a, endedOn: day("2027-07-02") }), 0, "nothing was paid ahead on monthly invoices");
  });
});
