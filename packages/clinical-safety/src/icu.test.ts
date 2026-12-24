import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { doseAt, FIELDS, gcsTotal, infusedMl, limitsFor, lineDay, meanFromCuff, mismatch, mixProblem, outsideOf, whyNot } from "./icu";

const T0 = new Date("2026-12-20T02:30:00Z"), at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} is ${b}`);

describe("the intensive care chart", () => {
  it("has each reading once, and every one takes its own limits and refuses what lies outside", () => {
    assert.equal(new Set(FIELDS.map((f) => f.key)).size, FIELDS.length);
    for (const f of FIELDS) if (!f.choices) { const step = 10 ** -f.decimals; for (const v of [f.min, f.max]) assert.equal(whyNot(f.key, v), null, f.key); for (const v of [f.min - step, f.max + step]) assert.ok(whyNot(f.key, v), `${f.key} ${v}`); }
      else { for (const c of f.choices) assert.equal(whyNot(f.key, c.value), null); assert.ok(whyNot(f.key, "elsewhere")); }
  });
  it("catches a lost point, too many digits and swapped pairs", () => {
    assert.match(whyNot("ph", 74)!, /cannot be right/); assert.match(whyNot("temperatureC", 372)!, /cannot be right/); assert.match(whyNot("pulse", 80.5)!, /whole number/); assert.equal(whyNot("temperatureC", 37.2), null); assert.ok(whyNot("nothing", 1));
    assert.equal(mismatch({ abpSystolic: 60, abpDiastolic: 110 })?.field, "abpDiastolic"); assert.equal(mismatch({ abpSystolic: 110, abpDiastolic: 60, map: 40 })?.field, "map"); assert.equal(mismatch({ peep: 30, peakPressure: 20 })?.field, "peep");
    assert.equal(mismatch({ systolic: 120, diastolic: 80, abpSystolic: 118, abpDiastolic: 70, map: 86, peep: 5, peakPressure: 20 }), null);
  });
  it("adds up a coma score only from three tested parts", () => { assert.equal(gcsTotal("4", "5", "6"), 15); assert.equal(gcsTotal("1", "1", "1"), 3); assert.equal(gcsTotal("4", "NT", "6"), null); assert.equal(gcsTotal("4", undefined, "6"), null); });
  it("mean pressure from a cuff", () => { assert.equal(meanFromCuff(120, 80), 93); assert.equal(meanFromCuff(90, 60), 70); });
  it("days in place by the calendar in India", () => { const i = new Date("2026-12-20T18:00:00Z"); assert.equal(lineDay(i, new Date("2026-12-20T18:20:00Z")), 1); assert.equal(lineDay(i, new Date("2026-12-20T18:31:00Z")), 2); assert.equal(lineDay(i, new Date("2026-12-23T10:00:00Z")), 4); });
  it("a patient's limit takes the place of the hospital's, and without numbers switches it off", () => {
    assert.deepEqual(limitsFor([{ field: "pulse", high: 120 }, { field: "map", low: 65 }, { field: "spo2", low: 90 }], [{ field: "pulse", high: 140 }, { field: "map" }]).map((l) => [l.field, l.low, l.high]), [["spo2", 90, undefined], ["pulse", undefined, 140]]);
    assert.deepEqual([outsideOf({ field: "map", low: 65 }, 65), outsideOf({ field: "map", low: 65 }, 64), outsideOf({ field: "map", high: 110 }, 111)], [null, "LOW", "HIGH"]);
  });
});

describe("infusion arithmetic", () => {
  const nor = { amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_KG_MIN", weightKg: 60 };
  it("mcg/kg/min, with the sum in words", () => { const d = doseAt(nor, 4.5)!; near(d.dose, 0.1); assert.equal(d.formula, "4.5 ml/h × 80 mcg/ml ÷ 60 kg ÷ 60 min = 0.1 mcg/kg/min"); });
  it("the other units", () => {
    near(doseAt({ amount: 50, amountUnit: "units", volumeMl: 50, doseUnit: "UNITS_H" }, 3)?.dose, 3); near(doseAt({ amount: 0.1, amountUnit: "g", volumeMl: 100, doseUnit: "MG_H" }, 5)?.dose, 5); near(doseAt({ amount: 500, amountUnit: "mcg", volumeMl: 50, doseUnit: "MCG_KG_H", weightKg: 50 }, 5)?.dose, 1);
    near(doseAt({ amount: 20, amountUnit: "units", volumeMl: 20, doseUnit: "UNITS_MIN" }, 1.8)?.dose, 0.03); near(doseAt({ amount: 900, amountUnit: "mg", volumeMl: 500, doseUnit: "MG_MIN" }, 33.3333333333333)?.dose, 1); near(doseAt({ amount: 40, amountUnit: "mmol", volumeMl: 500, doseUnit: "MMOL_H" }, 125)?.dose, 10);
    near(doseAt({ ...nor, doseUnit: "MCG_MIN" }, 4.5)?.dose, 6); near(doseAt({ amount: 25_000, amountUnit: "units", volumeMl: 250, doseUnit: "UNITS_KG_H", weightKg: 70 }, 12.6)?.dose, 18); near(doseAt({ amount: 1000, amountUnit: "mg", volumeMl: 100, doseUnit: "MG_KG_H", weightKg: 80 }, 24)?.dose, 3);
  });
  it("gives nothing where something is missing or does not fit", () => {
    assert.equal(doseAt({ volumeMl: 500, doseUnit: "ML_H" }, 100), null); assert.match(mixProblem({ ...nor, weightKg: null })!, /weight/); assert.match(mixProblem({ ...nor, amountUnit: "units" })!, /cannot be counted/); assert.match(mixProblem({ ...nor, amount: null })!, /how much/); assert.match(mixProblem({ ...nor, volumeMl: 0 })!, /ml/); assert.equal(mixProblem({ volumeMl: 500, doseUnit: "ML_H" }), null);
  });
  it("adds up what ran in, across changes, pauses and the edges of an hour", () => {
    const s = [{ at: at(0), rateMlH: 10 }, { at: at(90), rateMlH: 20 }, { at: at(120), rateMlH: 0 }, { at: at(180), rateMlH: 6 }], now = at(600);
    near(infusedMl(s, at(0), at(60), now), 10); near(infusedMl(s, at(60), at(120), now), 15); near(infusedMl(s, at(120), at(180), now), 0); near(infusedMl(s, at(0), at(600), now), 25 + 42); near(infusedMl(s, at(180), at(600), at(240)), 6); assert.equal(infusedMl(s, at(-60), at(0), now), 0); assert.equal(infusedMl([], at(0), at(60), now), 0);
  });
});
