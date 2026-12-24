import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allocate, creditNoteInTime, creditPart, documentNumber, documentType, financialYear, gstinCheckCharacter, gstinProblem, inForce, isHsn, linesWithTax, medicineTaxIssues, ratesFor, roomRentTax, splitTax, stateTaxName, taxBill, taxOf, type GstRule } from "./index";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const rule = (kind: string, ratePercent: number | null, from: string, to: string | null = null, extra: Partial<GstRule> = {}): GstRule => ({ kind, label: `${ratePercent}%`, ratePercent, thresholdPaise: null, exemptWardKinds: [], effectiveFrom: day(from), effectiveTo: to ? day(to) : null, source: "test", sourceUrl: null, ...extra });
const RULES = [
  rule("GOODS_RATE", 5, "2017-07-01"), rule("GOODS_RATE", 12, "2017-07-01", "2025-09-21"), rule("GOODS_RATE", 18, "2017-07-01"), rule("GOODS_RATE", 28, "2017-07-01", "2026-01-31"), rule("GOODS_RATE", 40, "2025-09-22"),
  rule("ROOM_RENT", 5, "2022-07-18", null, { thresholdPaise: 500_000, exemptWardKinds: ["ICU", "NICU"] }), rule("NIL_MEDICINE", null, "2025-09-22", null, { label: "Risdiplam" }),
];

describe("GSTIN", () => {
  it("agrees with numbers printed in advance rulings on gstcouncil.gov.in", () => {
    // AP AAR 04/2022, TN AAR 50/2019, Gujarat AAR 11/2021: companies and institutions, as published.
    for (const g of ["37AACCK2540G2ZR", "33AAATC1278N1ZN", "24AAICS5593B1ZC"]) { assert.equal(gstinCheckCharacter(g), g[14]); assert.equal(gstinProblem(g), null); }
  });
  it("catches a wrong digit, two swapped digits and a state that does not exist", () => {
    assert.match(gstinProblem("37AACCK2541G2ZR")!, /typing mistake/);
    assert.match(gstinProblem("37AACCK5240G2ZR")!, /typing mistake/);
    assert.match(gstinProblem(`55AACCK2540G2Z${gstinCheckCharacter("55AACCK2540G2Z")}`)!, /not a state code/);
    assert.match(gstinProblem("BADGSTIN")!, /15-character/);
  });
  it("names the union territory tax", () => { assert.equal(stateTaxName("04"), "UTGST"); assert.equal(stateTaxName("07"), "SGST"); assert.equal(stateTaxName("38"), "UTGST"); });
});

describe("splitting money", () => {
  it("shares a discount to the paisa, never more than a line holds", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let k = 0; k < 3000; k++) {
      const w = Array.from({ length: 1 + rnd(40) }, () => rnd(k % 2 ? 100_000_000 : 7));
      const sum = w.reduce((a, b) => a + b, 0), total = sum ? rnd(sum + 1) : 0;
      const parts = allocate(total, w);
      assert.equal(parts.reduce((a, b) => a + b, 0), total);
      parts.forEach((p, i) => assert.ok(p >= 0 && p <= w[i]!, `${p} of ${w[i]}`));
    }
  });
  it("keeps value plus tax equal to the amount, with equal central and state halves", () => {
    for (const rate of [5, 12, 18, 28, 40]) for (let n = 0; n < 5000; n += 7) for (const away of [false, true]) {
      const t = splitTax(n, rate, away);
      assert.equal(t.valuePaise + taxOf(t), n); assert.ok(t.valuePaise >= 0); assert.equal(t.cgstPaise, t.sgstPaise);
      assert.ok(Math.abs(taxOf(t) - (n * rate) / (100 + rate)) <= 1);
    }
    assert.deepEqual(splitTax(10_500, 5), { valuePaise: 10_000, cgstPaise: 250, sgstPaise: 250, igstPaise: 0 });
    assert.deepEqual(splitTax(10_500, 5, true), { valuePaise: 10_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 500 });
  });
  it("credits a line in pieces without losing or inventing tax", () => {
    const line = { netPaise: 999, ...splitTax(999, 18) };
    for (const step of [1, 2, 3, 50, 333, 998]) {
      const had = { valuePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      for (let left = 999; left > 0; left -= step) { const p = creditPart(line, had, Math.min(step, left)); assert.ok(p.valuePaise >= 0); for (const k of Object.keys(had) as (keyof typeof had)[]) had[k] += p[k]; }
      assert.equal(had.valuePaise + taxOf(had), 999);
      if (step >= 3) assert.deepEqual(had, splitTax(999, 18));
    }
  });
  it("shares an older bill's single tax figure over its lines", () => {
    const l = (amountPaise: number, gstPercent: number) => ({ amountPaise, gstPercent, discountPaise: null as number | null, valuePaise: null as number | null, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
    const out = linesWithTax({ discountPaise: 101, taxPaise: 1_333, lines: [l(11_200, 12), l(3_333, 5), l(500, 0)] });
    assert.equal(out.reduce((a, x) => a + taxOf(x), 0), 1_333);
    assert.equal(out.reduce((a, x) => a + x.netPaise, 0), 15_033 - 101);
    assert.equal(taxOf(out[2]!), 0);
  });
});

describe("which document, which tax", () => {
  const goods = (amountPaise: number, gstPercent: number) => ({ amountPaise, gstPercent, category: "TAXABLE" as const, goods: true });
  it("charges nothing for a hospital that is not registered or has not said", () => {
    for (const status of ["UNREGISTERED", "NOT_SET", "COMPOSITION"] as const) assert.equal(taxOf(taxBill([goods(10_500, 5)], 0, { status })[0]!), 0);
  });
  it("uses integrated tax only for goods to another state, never for care given here", () => {
    const service = { ...goods(10_500, 5), goods: false };
    const [g, s] = taxBill([goods(10_500, 5), service], 0, { status: "REGISTERED", sellerState: "29", customerState: "27" });
    assert.equal(g!.igstPaise, 500); assert.equal(s!.igstPaise, 0); assert.equal(s!.cgstPaise, 250);
    assert.equal(taxBill([goods(10_500, 5)], 0, { status: "REGISTERED", sellerState: "29" })[0]!.cgstPaise, 250);
  });
  it("picks the document from what is on the bill", () => {
    assert.equal(documentType(["TAXABLE"], "REGISTERED"), "TAX_INVOICE");
    assert.equal(documentType(["EXEMPT", "NIL"], "REGISTERED"), "BILL_OF_SUPPLY");
    assert.equal(documentType(["EXEMPT", "TAXABLE"], "REGISTERED"), "INVOICE_CUM_BILL_OF_SUPPLY");
    assert.equal(documentType(["TAXABLE"], "COMPOSITION"), "BILL_OF_SUPPLY");
    assert.equal(documentType(["TAXABLE"], "UNREGISTERED"), "RECEIPT");
  });
});

describe("dates", () => {
  it("knows the rates of a day, on the Indian calendar", () => {
    assert.deepEqual(ratesFor(RULES, "GOODS_RATE", new Date("2026-12-24T06:00:00Z")), [5, 18, 40]);
    assert.deepEqual(ratesFor(RULES, "GOODS_RATE", new Date("2025-09-21T18:00:00Z")), [5, 12, 18, 28]); // 23:30 IST on the 21st
    assert.deepEqual(ratesFor(RULES, "GOODS_RATE", new Date("2025-09-21T18:31:00Z")), [5, 18, 28, 40]); // 00:01 IST on the 22nd
    assert.equal(inForce(RULES, new Date("2020-01-01")).some((r) => r.kind === "ROOM_RENT"), false);
  });
  it("numbers by April to March and fits every series into 16 characters", () => {
    assert.equal(financialYear(new Date("2027-03-31T18:29:00Z")), "2627"); // 23:59 IST on 31 March
    assert.equal(financialYear(new Date("2027-03-31T18:30:00Z")), "2728"); // midnight, 1 April
    assert.equal(financialYear(new Date("2099-06-01")), "9900");
    assert.equal(documentNumber("SUN", "T", "2627", 42), "SUN-T2627-00042");
    assert.equal(documentNumber("ABC", "C", "2627", 999_999).length, 16);
    assert.throws(() => documentNumber("ABC", "T", "2627", 1_000_000), /new series/);
    assert.throws(() => documentNumber("ABCD", "T", "2627", 1));
  });
  it("lets a credit note lower tax until 30 November after the year of the supply", () => {
    const sold = new Date("2026-06-10T05:00:00Z");
    assert.equal(creditNoteInTime(sold, new Date("2027-11-30T18:29:00Z")), true);
    assert.equal(creditNoteInTime(sold, new Date("2027-11-30T18:30:00Z")), false);
    assert.equal(creditNoteInTime(new Date("2027-02-10T05:00:00Z"), new Date("2027-11-30T05:00:00Z")), true);
  });
});

describe("rooms and medicines", () => {
  const on = new Date("2026-12-24");
  it("taxes a room above Rs 5,000 a day, not one at Rs 5,000 and never intensive care", () => {
    assert.equal(roomRentTax(RULES, { wardKind: "PRIVATE", dailyRatePaise: 500_001, on }).category, "TAXABLE");
    assert.equal(roomRentTax(RULES, { wardKind: "PRIVATE", dailyRatePaise: 500_000, on }).category, "EXEMPT");
    for (const wardKind of ["ICU", "NICU"]) assert.equal(roomRentTax(RULES, { wardKind, dailyRatePaise: 2_500_000, on }).category, "EXEMPT");
    assert.equal(roomRentTax(RULES, { wardKind: "PRIVATE", dailyRatePaise: 900_000, on: new Date("2022-07-01") }).category, "EXEMPT");
  });
  it("asks about ended rates, missing choices, bad HSN and names on the exempt list", () => {
    const m = { name: "Tab", gstPercent: 5, taxCategory: "TAXABLE", hsnCode: "3004", scheduleClass: "NONE" };
    assert.deepEqual(medicineTaxIssues(m, RULES, on), []);
    assert.deepEqual(medicineTaxIssues({ ...m, gstPercent: 12 }, RULES, on), ["RATE_ENDED"]);
    assert.deepEqual(medicineTaxIssues({ ...m, gstPercent: 0, taxCategory: "UNSPECIFIED", hsnCode: null }, RULES, on), ["RATE_NOT_CHOSEN", "HSN_MISSING"]);
    assert.deepEqual(medicineTaxIssues({ ...m, hsnCode: "300490" }, RULES, on, 6), []);
    assert.deepEqual(medicineTaxIssues(m, RULES, on, 6), ["HSN_TOO_SHORT"]);
    assert.deepEqual(medicineTaxIssues({ ...m, genericName: "Risdiplam 60 mg" }, RULES, on), ["MAY_BE_NIL"]);
    for (const [c, ok] of [["3004", true], ["300490", true], ["30049099", true], ["30049", false], ["30A4", false], ["", false]] as const) assert.equal(isHsn(c), ok, c);
  });
});
