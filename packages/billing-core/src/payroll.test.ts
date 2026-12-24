import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { arrearsFor, computeSlip, countDays, earnedFor, esiOn, monthDays, monthlyTds, monthsAfter, pfOn, professionTax, SUGGESTED_RULES as R, taxYearOf, toRupee, wagesOf, yearlyTax, type DayFacts, type SlipInput, type SlipLine, type Structure } from "./payroll";

const rs = (n: number) => Math.round(n * 100);
const none: DayFacts = { attended: new Set(), rostered: new Set(), leave: new Map() };
const days = (period: string, joined = "2020-01-01", left: string | null = null, f: DayFacts = none) => countDays(period, joined, left, f, ["OTHER"], "2030-01-01");
const pay = (basic: number, hra = 0, from = "2020-01-01"): Structure => ({ effectiveFrom: from, components: [{ key: "BASIC", paise: rs(basic) }, ...(hra ? [{ key: "HRA", paise: rs(hra) }] : [])] });
const who: SlipInput["who"] = { pfMember: true, pfOnFull: false, epsMember: true, esiMember: false, ptState: "Karnataka", gender: "FEMALE", tdsMode: "NONE", tdsMonthlyPaise: 0, hasPan: true, leaving: false };
const slip = (o: Partial<SlipInput>) => computeSlip({ period: "2026-12", rules: R, who, structures: [pay(30_000, 10_000)], half: days(o.period ?? "2026-12").half, extra: [], arrears: [], yearSoFar: { taxablePaise: 0, tdsPaise: 0 }, ...o });
const amount = (l: SlipLine[], code: string) => l.filter((x) => x.code === code).reduce((a, x) => a + x.amountPaise, 0) / 100;

describe("days", () => {
  it("knows how long a month is, leap years too", () => assert.deepEqual(["2026-02", "2028-02", "2026-04", "2026-12"].map(monthDays), [28, 29, 30, 31]));
  it("pays rest days, leave and work, and not an absence or unpaid leave", () => {
    const f: DayFacts = { attended: new Set(["2026-12-01", "2026-12-06"]), rostered: new Set(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]), leave: new Map([["2026-12-03", "SICK"], ["2026-12-04", "OTHER"]]) };
    const d = days("2026-12", "2020-01-01", null, f);
    assert.deepEqual(d.count, { employed: 31, worked: 2, paidLeave: 1, unpaidLeave: 1, absent: 1, rest: 26 });
    assert.equal(d.half.reduce((a, h) => a + h, 0), 58); assert.equal(d.noRecords, false);
  });
  it("counts only the days somebody was employed, and does not call tomorrow an absence", () => {
    assert.equal(days("2026-02", "2026-02-15", "2026-02-20").count.employed, 6);
    const f = { ...none, rostered: new Set(["2026-12-30"]) };
    assert.equal(countDays("2026-12", "2020-01-01", null, f, [], "2026-12-24").count.absent, 0);
    assert.equal(countDays("2026-12", "2020-01-01", null, f, [], "2026-12-31").count.absent, 1);
    assert.equal(days("2026-12").noRecords, true);
  });
});

describe("pay for the days", () => {
  it("a whole month is the whole salary, in any month and for any amount", () => {
    for (const p of ["2026-02", "2028-02", "2026-04", "2026-12"]) for (const n of [1, 9_999, 33_333, 41_667, 123_457]) assert.equal(earnedFor(p, [pay(n)], days(p).half).get("BASIC"), rs(n), `${p} ${n}`);
  });
  it("joining or leaving in the middle pays the days there were", () => {
    assert.equal(earnedFor("2026-02", [pay(28_000)], days("2026-02", "2026-02-28").half).get("BASIC"), rs(1_000), "one day of February");
    assert.equal(earnedFor("2026-12", [pay(31_000)], days("2026-12", "2026-12-16").half).get("BASIC"), rs(16_000));
    assert.equal(earnedFor("2026-12", [pay(31_000)], days("2026-12", "2020-01-01", "2026-12-10").half).get("BASIC"), rs(10_000));
  });
  it("two parts of a month never come to more or less than a rupee off the whole", () => {
    for (let n = 1; n < 31; n++) {
      const a = earnedFor("2026-12", [pay(33_333)], days("2026-12", "2020-01-01", `2026-12-${String(n).padStart(2, "0")}`).half).get("BASIC")!, b = earnedFor("2026-12", [pay(33_333)], days("2026-12", `2026-12-${String(n + 1).padStart(2, "0")}`).half).get("BASIC")!;
      assert.ok(Math.abs(a + b - rs(33_333)) <= 100, `${n}`);
    }
  });
  it("a rise in the middle of the month pays each day at its own rate", () => assert.equal(earnedFor("2026-04", [pay(30_000), pay(60_000, 0, "2026-04-16")], days("2026-04").half).get("BASIC"), rs(45_000)));
  it("of two salaries for one date the later entry counts", () => assert.equal(earnedFor("2026-04", [pay(30_000), pay(33_000)], days("2026-04").half).get("BASIC"), rs(33_000)));
  it("corrected days are spread over the time employed", () => {
    assert.equal(earnedFor("2026-04", [pay(30_000)], days("2026-04").half, 59).get("BASIC"), rs(29_500), "half a day off");
    assert.equal(earnedFor("2026-04", [pay(30_000)], days("2026-04").half, 0).get("BASIC") ?? 0, 0);
  });
});

describe("wages and contributions", () => {
  it("adds back what is excluded above half the pay: the Ministry's own example", () => {
    const l = (code: string, n: number, countsAsWages: boolean) => ({ code, amountPaise: rs(n), countsAsWages });
    assert.equal(wagesOf([l("BASIC", 20_000, true), l("ALLOWANCES", 40_000, false)], 5000), rs(30_000));
    assert.equal(wagesOf([l("BASIC", 30_000, true), l("HRA", 30_000, false)], 5000), rs(30_000));
    assert.equal(wagesOf([l("BASIC", 40_000, true), l("HRA", 20_000, false)], 5000), rs(40_000));
    assert.equal(wagesOf([l("BASIC", 20_000, true), l("GRATUITY", 200_000, false)], 5000), rs(20_000), "gratuity is outside the test");
  });
  it("provident fund stops at the ceiling, unless the person contributes on the whole wage", () => {
    const m = { member: true, onFull: false, eps: true };
    assert.deepEqual(pfOn(rs(30_000), m, R.pf), { basePaise: rs(25_000), employeePaise: rs(3_000), employerPaise: rs(917), epsPaise: rs(2_083), edliPaise: rs(125), adminBasePaise: rs(25_000) });
    const full = pfOn(rs(30_000), { ...m, onFull: true }, R.pf);
    assert.equal(full.employeePaise, rs(3_600)); assert.equal(full.epsPaise, rs(2_083)); assert.equal(full.employerPaise + full.epsPaise, rs(3_600));
    const noEps = pfOn(rs(30_000), { ...m, eps: false }, R.pf); assert.deepEqual([noEps.epsPaise, noEps.employerPaise], [0, rs(3_000)]);
    assert.equal(pfOn(rs(30_000), { ...m, member: false }, R.pf).employeePaise, 0);
  });
  it("rounds provident fund to the nearest rupee and both shares add up", () => {
    assert.equal(pfOn(rs(10_004), { member: true, onFull: false, eps: true }, R.pf).employeePaise, rs(1_200)); // 1,200.48
    assert.equal(pfOn(rs(10_005), { member: true, onFull: false, eps: true }, R.pf).employeePaise, rs(1_201)); // 1,200.60
    for (let w = 1; w <= 25_000; w += 7) { const f = pfOn(rs(w), { member: true, onFull: false, eps: true }, R.pf); assert.equal(f.employerPaise + f.epsPaise, f.employeePaise, `${w}`); }
  });
  it("rounds state insurance up, and leaves a whole rupee alone", () => {
    assert.deepEqual(esiOn(rs(21_000), true, R.esi), { basePaise: rs(21_000), employeePaise: rs(158), employerPaise: rs(683) });
    assert.deepEqual(esiOn(rs(20_000), true, R.esi), { basePaise: rs(20_000), employeePaise: rs(150), employerPaise: rs(650) });
    assert.equal(esiOn(rs(20_001), true, R.esi).employeePaise, rs(151)); assert.equal(esiOn(rs(20_000), false, R.esi).employeePaise, 0);
  });
  it("profession tax by slab, gender and in February", () => {
    const pt = (g: number, state: string | null, gender: string, period = "2026-12") => professionTax(rs(g), state, gender, period, R.pt) / 100;
    assert.deepEqual([pt(24_999, "Karnataka", "MALE"), pt(25_000, "Karnataka", "MALE"), pt(25_000, "Karnataka", "FEMALE", "2027-02")], [0, 200, 300]);
    assert.deepEqual([pt(7_500, "Maharashtra", "MALE"), pt(7_501, "Maharashtra", "MALE"), pt(10_000, "Maharashtra", "MALE"), pt(10_001, "Maharashtra", "MALE"), pt(10_001, "Maharashtra", "MALE", "2027-02")], [0, 175, 175, 200, 300]);
    assert.deepEqual([pt(25_000, "Maharashtra", "FEMALE"), pt(25_001, "Maharashtra", "FEMALE")], [0, 200]);
    assert.equal(pt(90_000, null, "MALE"), 0);
  });
});

describe("income tax", () => {
  const tax = (pay_: number) => { const t = yearlyTax(rs(pay_), R.tds); return t === null ? null : t / 100; };
  it("is nothing up to the rebate limit, rises no faster than the income just above it, then follows the slabs", () => {
    assert.equal(tax(400_000), 0); assert.equal(tax(1_275_000), 0);
    assert.equal(tax(1_275_100), 100, "Rs 100 above the limit: Rs 100 and cess, to the nearest ten");
    assert.equal(tax(1_285_000), 10_400);
    assert.equal(tax(1_675_000), 124_800, "20,000 + 40,000 + 60,000 and 4%"); assert.equal(tax(2_475_000), 312_000, "3,00,000 and 4%");
    assert.equal(tax(5_075_000), 1_123_200, "10,80,000 and 4%");
  });
  it("leaves a surcharge to the accountant", () => assert.equal(tax(5_075_100), null));
  it("never falls when the pay rises", () => { let last = 0; for (let n = 1_200_000; n <= 1_500_000; n += 500) { const t = tax(n)!; assert.ok(t >= last, `${n}`); last = t; } });
  it("spreads the year's tax over what is left of the year and catches up", () => {
    const year = yearlyTax(rs(1_800_000), R.tds)!;
    const first = monthlyTds({ yearPayPaise: rs(1_800_000), deductedPaise: 0, monthsAfter: 11, thisMonthPaise: rs(150_000), hasPan: true }, R.tds)!;
    assert.equal(first.tdsPaise, toRupee(year / 12));
    let done = 0; for (let m = 11; m >= 0; m--) done += monthlyTds({ yearPayPaise: rs(1_800_000), deductedPaise: done, monthsAfter: m, thisMonthPaise: rs(150_000), hasPan: true }, R.tds)!.tdsPaise;
    assert.equal(done, year, "twelve months add up to the year exactly");
    assert.equal(monthlyTds({ yearPayPaise: rs(1_800_000), deductedPaise: 0, monthsAfter: 11, thisMonthPaise: rs(150_000), hasPan: false }, R.tds)!.tdsPaise, rs(30_000));
    assert.equal(monthlyTds({ yearPayPaise: rs(600_000), deductedPaise: 0, monthsAfter: 11, thisMonthPaise: rs(50_000), hasPan: false }, R.tds)!.tdsPaise, 0, "no PAN and no tax due: nothing is taken");
  });
  it("a tax year runs from April to March", () => { assert.deepEqual(["2026-04", "2026-12", "2027-01", "2027-03", "2027-04"].map(taxYearOf), [2026, 2026, 2026, 2026, 2027]); assert.deepEqual(["2026-04", "2026-12", "2027-01", "2027-03"].map(monthsAfter), [11, 3, 2, 0]); });
});

describe("a payslip", () => {
  it("adds up", () => {
    const s = slip({});
    assert.deepEqual([s.grossPaise, s.wagesPaise, s.deductionsPaise, s.netPaise].map((x) => x / 100), [40_000, 30_000, 3_200, 36_800]);
    assert.deepEqual([amount(s.lines, "PF"), amount(s.lines, "PT"), amount(s.lines, "EPS_EMPLOYER"), s.employerPaise / 100], [3_000, 200, 2_083, 3_125]);
    assert.equal(s.netPaise, s.grossPaise - s.deductionsPaise);
  });
  it("stops when nothing is entered, when it would go below zero, and when no rate is confirmed for the State", () => {
    const stops = (o: Partial<SlipInput>) => slip(o).flags.filter((f) => f.stop).length;
    assert.equal(stops({}), 0); assert.equal(stops({ structures: [] }), 1);
    assert.equal(stops({ extra: [{ kind: "DEDUCTION", code: "ADVANCE", label: "Salary advance", amountPaise: rs(50_000), countsAsWages: false, taxable: false, source: "MANUAL" }] }), 1);
    assert.equal(stops({ who: { ...who, ptState: "Telangana" } }), 1);
    assert.equal(stops({ period: "2027-04", who: { ...who, tdsMode: "ESTIMATE" } }), 1, "next year's tax rates are not these");
  });
  it("points out someone under a ceiling who is not marked, and deductions above half", () => {
    const f = slip({ structures: [pay(15_000)], who: { ...who, pfMember: false } }).flags.map((x) => x.text).join(" "); assert.match(f, /provident fund ceiling/); assert.match(f, /ESI ceiling/);
    assert.match(slip({ extra: [{ kind: "DEDUCTION", code: "ADVANCE", label: "Salary advance", amountPaise: rs(14_000), countsAsWages: false, taxable: false, source: "MANUAL" }] }).flags.map((x) => x.text).join(" "), /more than 50%/);
  });
  it("taxes a leaver on what they were paid, with no months to come", () => {
    const structures = [pay(200_000)], stay = slip({ structures, who: { ...who, tdsMode: "ESTIMATE" } }), go = slip({ structures, who: { ...who, tdsMode: "ESTIMATE", leaving: true } });
    assert.equal(stay.figures.yearPayPaise, rs(800_000)); assert.equal(go.figures.yearPayPaise, rs(200_000));
  });
});

describe("arrears", () => {
  const first = slip({ period: "2026-10", half: days("2026-10").half, structures: [pay(20_000)] });
  const month = (lines: SlipLine[]) => ({ period: "2026-10", rules: R, half: days("2026-10").half, lines, who });
  it("pays a back-dated rise once, with the provident fund that goes with it", () => {
    const a = arrearsFor(month(first.lines), [pay(20_000), pay(22_000, 0, "2026-10-01")]);
    assert.deepEqual([amount(a.lines, "BASIC"), amount(a.lines, "PF"), a.overpaid], [2_000, 240, false]);
    assert.ok(a.lines.every((l) => l.forPeriod === "2026-10" && l.source === "ARREAR"));
    assert.deepEqual(arrearsFor(month([...first.lines, ...a.lines]), [pay(20_000), pay(22_000, 0, "2026-10-01")]).lines, [], "the second time there is nothing left");
  });
  it("stops the provident fund at the ceiling of that month", () => assert.equal(amount(arrearsFor(month(first.lines), [pay(40_000)]).lines, "PF"), 600));
  it("points out an overpayment and takes nothing back", () => { const a = arrearsFor(month(first.lines), [pay(18_000)]); assert.deepEqual(a, { lines: [], overpaid: true }); });
});
