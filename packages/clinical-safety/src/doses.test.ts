import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FREQUENCIES, sayWhen, slotsBetween, type DoseSchedule } from "./doses";

const ist = (s: string) => new Date(`${s}:00+05:30`);
const bd: DoseSchedule = { kind: "REGULAR", times: ["20:00", "08:00"], everyDays: 1, startAt: ist("2026-12-24T10:00"), stopAt: null, stoppedAt: null };
const said = (o: DoseSchedule, from: string, to: string) => slotsBetween(o, ist(from), ist(to)).map((d) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(5, 16));

describe("when a dose is due", () => {
  it("starts with the first time after the order, and runs across midnight", () => assert.deepEqual(said(bd, "2026-12-24T00:00", "2026-12-26T08:00"), ["12-24T20:00", "12-25T08:00", "12-25T20:00", "12-26T08:00"]));
  it("ends with the course, and at the moment it was stopped", () => {
    assert.deepEqual(said({ ...bd, stopAt: ist("2026-12-25T20:00") }, "2026-12-24T00:00", "2026-12-30T00:00"), ["12-24T20:00", "12-25T08:00"], "a dose at the closing time is not given");
    assert.deepEqual(said({ ...bd, stoppedAt: ist("2026-12-25T07:59") }, "2026-12-24T00:00", "2026-12-30T00:00"), ["12-24T20:00"]);
  });
  it("a weekly medicine comes back after seven days, not before", () => {
    const weekly = { ...bd, times: ["08:00"], everyDays: 7, startAt: ist("2026-12-24T06:00") };
    assert.deepEqual(said(weekly, "2026-12-24T00:00", "2027-01-10T00:00"), ["12-24T08:00", "12-31T08:00", "01-07T08:00"]);
    assert.deepEqual(said(weekly, "2026-12-26T00:00", "2026-12-30T00:00"), [], "looking at the days between finds none");
  });
  it("midnight belongs to the new day", () => assert.deepEqual(said({ ...bd, times: ["00:00", "12:00"], startAt: ist("2026-12-24T23:59") }, "2026-12-24T00:00", "2026-12-25T12:00"), ["12-25T00:00", "12-25T12:00"]));
  it("one dose has one slot; when needed has none", () => {
    assert.equal(slotsBetween({ ...bd, kind: "ONCE" }, ist("2026-12-24T00:00"), ist("2026-12-25T00:00")).length, 1);
    assert.equal(slotsBetween({ ...bd, kind: "PRN" }, ist("2026-12-24T00:00"), ist("2026-12-25T00:00")).length, 0);
  });
  it("the ready-made times are what their names say", () => { const n: Record<string, number> = { OD: 1, HS: 1, BD: 2, TDS: 3, Q8H: 3, QID: 4, Q6H: 4, Q4H: 6 }; for (const f of FREQUENCIES) { assert.equal(f.times.length, n[f.code]); assert.deepEqual([...f.times].sort(), f.times); } });
  it("says it in words", () => {
    assert.equal(sayWhen(bd), "Twice a day (8 am, 8 pm)");
    assert.equal(sayWhen({ ...bd, times: ["08:00", "13:30"], everyDays: 2 }), "8 am, 1:30 pm, every 2 days");
    assert.equal(sayWhen({ kind: "PRN", times: [], everyDays: 1, prnReason: "pain", prnMaxPerDay: 4, prnGapMinutes: 360 }), "When needed for pain, at most 4 in 24 hours, at least 6 hours apart");
  });
});
