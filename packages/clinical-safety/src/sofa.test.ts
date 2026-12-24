import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agentPoints, coagulation, creatininePoints, liver, nervous, pressure, respiration, sofa, sustained, urinePoints, type SofaInput } from "./sofa";

const T0 = new Date("2026-12-20T02:30:00Z"), at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const table = <T,>(f: (x: T) => number, rows: [T, number][]) => () => { for (const [x, p] of rows) assert.equal(f(x), p, `${x}`); };

describe("SOFA: both sides of every boundary", () => {
  it("breathing on a ventilator", table((x: number) => respiration(x, true), [[500, 0], [400, 0], [399.9, 1], [300, 1], [299.9, 2], [200, 2], [199.9, 3], [100, 3], [99.9, 4], [40, 4]]));
  it("breathing without a ventilator never gives more than 2", table((x: number) => respiration(x, false), [[400, 0], [399.9, 1], [300, 1], [299.9, 2], [199.9, 2], [99.9, 2], [40, 2]]));
  it("platelets", table(coagulation, [[400, 0], [150, 0], [149.9, 1], [100, 1], [99.9, 2], [50, 2], [49.9, 3], [20, 3], [19.9, 4], [1, 4]]));
  it("bilirubin, read to one decimal", table(liver, [[0.3, 0], [1.1, 0], [1.14, 0], [1.15, 1], [1.2, 1], [1.9, 1], [1.95, 2], [2, 2], [5.9, 2], [5.95, 3], [6, 3], [11.9, 3], [11.95, 4], [12, 4], [30, 4]]));
  it("mean pressure", table(pressure, [[90, 0], [70, 0], [69.9, 1], [40, 1]]));
  it("dopamine", table((x: number) => agentPoints("DOPAMINE", x), [[0, 0], [0.5, 2], [5, 2], [5.1, 3], [15, 3], [15.1, 4]]));
  it("dobutamine at any dose", table((x: number) => agentPoints("DOBUTAMINE", x), [[0, 0], [0.1, 2], [20, 2]]));
  for (const a of ["ADRENALINE", "NORADRENALINE"] as const) it(a.toLowerCase(), table((x: number) => agentPoints(a, x), [[0, 0], [0.01, 3], [0.1, 3], [0.101, 4], [1, 4]]));
  it("coma score", table(nervous, [[15, 0], [14, 1], [13, 1], [12, 2], [10, 2], [9, 3], [6, 3], [5, 4], [3, 4]]));
  it("creatinine, read to one decimal", table(creatininePoints, [[0.8, 0], [1.1, 0], [1.2, 1], [1.9, 1], [1.95, 2], [2, 2], [3.4, 2], [3.45, 3], [3.5, 3], [4.9, 3], [4.95, 4], [5, 4], [9, 4]]));
  it("urine of a whole day", table(urinePoints, [[2000, 0], [500, 0], [499, 3], [200, 3], [199, 4], [0, 4]]));
});

describe("SOFA: a dose counts when it held for an hour", () => {
  const run = (...s: [number, number][]) => ({ agent: "NORADRENALINE" as const, steps: s.map(([m, dose]) => ({ at: at(m), dose })) });
  const w = (r: ReturnType<typeof run>, from = 0, to = 1440) => sustained(r, at(from), at(to));
  it("a short peak is not the dose", () => assert.equal(w(run([0, 0.05], [120, 0.3], [150, 0.05])), 0.05));
  it("exactly an hour counts, a minute less does not", () => { assert.equal(w(run([0, 0.2], [60, 0])), 0.2); assert.equal(w(run([0, 0.2], [59, 0])), 0); });
  it("an hour across two rates counts at the lower one", () => assert.equal(w(run([0, 0.2], [30, 0.15], [60, 0])), 0.15));
  it("a pause breaks the hour", () => assert.equal(w(run([0, 0.2], [40, 0], [50, 0.2], [90, 0])), 0));
  it("what ended before the window is not counted, what ran into it is", () => { assert.equal(w(run([0, 0.2], [120, 0]), 120), 0); assert.equal(w(run([0, 0.2], [120, 0]), 119), 0.2); });
  it("the last rate runs until the window ends and no longer", () => { assert.equal(w(run([1390, 0.2])), 0); assert.equal(w(run([1380, 0.2])), 0.2); });
});

describe("SOFA: the whole score", () => {
  const full: SofaInput = {
    gases: [{ at: at(60), pao2: 95, fio2: 21, supported: false }], platelets: [{ at: at(0), value: 200 }], bilirubin: [{ at: at(0), value: 0.8 }], creatinine: [{ at: at(0), value: 0.9 }],
    maps: [{ at: at(0), value: 85, fromCuff: false }], agents: [], agentUnknown: [], gcs: [{ at: at(0), total: 15 }], gcsNotTestable: false, urine: { ml: 1500, complete: true, entries: 20 },
  };
  const p = (s: ReturnType<typeof sofa>, k: string) => s.parts.find((x) => x.system === k)!;
  it("a well person scores nothing", () => { const s = sofa(full); assert.deepEqual([s.total, s.atLeast, s.missing], [0, 0, []]); });
  it("the sickest readings score 24", () => {
    const s = sofa({ ...full, gases: [{ at: at(0), pao2: 60, fio2: 100, supported: true }], platelets: [{ at: at(0), value: 10 }], bilirubin: [{ at: at(0), value: 15 }], creatinine: [{ at: at(0), value: 6 }], agents: [{ agent: "NORADRENALINE", dose: 0.4 }], gcs: [{ at: at(0), total: 3 }] });
    assert.equal(s.total, 24);
  });
  it("takes the worst reading of each, whatever the order", () => {
    const s = sofa({ ...full, platelets: [{ at: at(0), value: 90 }, { at: at(9), value: 45 }, { at: at(20), value: 160 }], maps: [{ at: at(0), value: 85, fromCuff: false }, { at: at(5), value: 64, fromCuff: true }], gases: [{ at: at(1), pao2: 90, fio2: 60, supported: false }, { at: at(2), pao2: 95, fio2: 50, supported: true }] });
    assert.equal(p(s, "COAGULATION").points, 3); assert.equal(p(s, "CIRCULATION").points, 1); assert.match(p(s, "CIRCULATION").used, /worked out from the cuff/);
    assert.equal(p(s, "RESPIRATION").points, 3, "190 on a ventilator is worse than 150 without one");
  });
  it("names what is missing and gives no total, only what it is at least", () => {
    const s = sofa({ ...full, platelets: [], bilirubin: [], gcs: [], gcsNotTestable: true, creatinine: [{ at: at(0), value: 2.4 }] });
    assert.deepEqual([s.total, s.atLeast, s.missing], [null, 2, ["COAGULATION", "LIVER", "NERVOUS"]]);
    assert.match(p(s, "NERVOUS").missing!, /could not be tested/);
  });
  it("a blood gas without its oxygen is not taken for one on air", () => { const s = sofa({ ...full, gases: [{ at: at(0), pao2: 80, fio2: null, supported: true }] }); assert.equal(p(s, "RESPIRATION").points, null); assert.match(p(s, "RESPIRATION").missing!, /FiO₂/); });
  it("says so when a low ratio is held at 2 because no ventilator was recorded", () => assert.match(p(sofa({ ...full, gases: [{ at: at(0), pao2: 60, fio2: 60, supported: false }] }), "RESPIRATION").note!, /not more than 2/));
  it("a medicine for the pressure without a dose per kg leaves the circulation open", () => { const s = p(sofa({ ...full, maps: [{ at: at(0), value: 60, fromCuff: false }], agentUnknown: ["noradrenaline"] }), "CIRCULATION"); assert.deepEqual([s.points, s.atLeast], [null, 1]); });
  it("little urine counts only over a whole day", () => {
    const low = (complete: boolean) => p(sofa({ ...full, urine: { ml: 150, complete, entries: 5 } }), "KIDNEYS");
    assert.equal(low(true).points, 4); assert.equal(low(false).points, 0); assert.match(low(false).note!, /not counted/);
    assert.equal(p(sofa({ ...full, creatinine: [], urine: { ml: 400, complete: true, entries: 9 } }), "KIDNEYS").points, null, "a creatinine could still make it worse");
  });
  it("points a doctor puts in are named, never hide what was measured, and never go below it", () => {
    const s = sofa({ ...full, gcs: [], gcsNotTestable: true }, [{ system: "NERVOUS", points: 0, reason: "15 before the sedation" }, { system: "LIVER", points: 4, reason: "x" }]);
    assert.deepEqual([s.total, p(s, "NERVOUS").assumed?.reason, p(s, "LIVER").points, p(s, "LIVER").assumed], [0, "15 before the sedation", 0, undefined]);
    const c = sofa({ ...full, maps: [{ at: at(0), value: 60, fromCuff: false }], agentUnknown: ["dopamine"] }, [{ system: "CIRCULATION", points: 0, reason: "wrong" }]);
    assert.equal(p(c, "CIRCULATION").points, 1);
  });
});
