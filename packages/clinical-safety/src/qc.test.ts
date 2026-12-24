import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { judge, zOf, type QcPoint } from "./qc";

const RUN = 3_600_000, DAY = 86_400_000;
/** Values of one material, a day apart. The last is the one judged. */
const days = (...z: number[]) => { const p = z.map((x, i): QcPoint => ({ material: "L1", z: x, at: i * DAY })); return judge(p.slice(0, -1), p.at(-1)!, RUN); };
/** [material, z, day], in order. */
const mixed = (...x: [string, number, number][]) => { const p = x.map(([material, z, d]): QcPoint => ({ material, z, at: d * DAY })); return judge(p.slice(0, -1), p.at(-1)!, RUN); };
const OK = { outcome: "OK", rules: [] }, no = (...rules: string[]) => ({ outcome: "REJECTED", rules });

describe("the rules for controls", () => {
  it("1-2s warns, on either side, and not on the line", () => { assert.deepEqual([days(2), days(-2), days(2.01).outcome, days(-2.01).rules, days(0)], [OK, OK, "WARNING", ["1-2s"], OK]); });
  it("1-3s rejects beyond three, not at three", () => { assert.deepEqual([days(3).outcome, days(3.01), days(-3.01)], ["WARNING", no("1-3s"), no("1-3s")]); });
  it("2-2s needs two in a row on the same side", () => { assert.deepEqual([days(2.1, 2.2), days(-2.1, -2.2), days(2.1, 0, 2.2).outcome, days(2.1, -2.2).outcome, days(2.1, 2).outcome], [no("2-2s"), no("2-2s"), "WARNING", "WARNING", "OK"]); });
  it("2-2s counts two materials only within one run", () => { assert.deepEqual([mixed(["L1", 2.1, 0], ["L2", 2.2, 0]), mixed(["L1", 2.1, 0], ["L2", 2.2, 1]).outcome], [no("2-2s"), "WARNING"]); assert.deepEqual(mixed(["L1", 2.5, 0], ["L2", 0, 0], ["L1", 2.5, 1], ["L2", 0, 1]), OK); assert.deepEqual(mixed(["L1", 2.5, 0], ["L2", 0, 0], ["L1", 2.5, 1]), no("2-2s"), "in a row for this material"); });
  it("R-4s only within a run, whichever comes first", () => { assert.deepEqual([mixed(["L1", 2.1, 0], ["L2", -2.1, 0]), mixed(["L1", -2.1, 0], ["L2", 2.1, 0]), mixed(["L1", 2.1, 0], ["L2", -2.1, 1]).outcome, mixed(["L1", 2.1, 0], ["L2", -2, 0]).outcome, mixed(["L1", 2.1, 0], ["L1", -2.1, 0])], [no("R-4s"), no("R-4s"), "WARNING", "OK", no("R-4s")]); });
  it("4-1s within a material and across them", () => { assert.deepEqual([days(1.1, 1.2, 1.3, 1.1), days(-1.1, -1.2, -1.3, -1.1), days(1.1, 1.2, 1.3), days(1.1, 1.2, 1, 1.1), days(1.1, 1.2, -1.3, 1.1), days(1.1, 1.1, 1.1, 0, 1.1)], [no("4-1s"), no("4-1s"), OK, OK, OK, OK]); assert.deepEqual(mixed(["L1", 1.1, 0], ["L2", 1.1, 0], ["L1", 1.1, 1], ["L2", 1.1, 1]), no("4-1s")); assert.deepEqual(mixed(["L1", 1.5, 0], ["L2", 0.1, 0], ["L1", 1.5, 1], ["L2", 0, 1], ["L1", 1.5, 2], ["L2", 0, 2], ["L1", 1.5, 3]), no("4-1s"), "one material shifted, the other not"); });
  it("10x needs ten on one side, and the mean is neither", () => { const t = (n: number, z = 0.1) => Array(n).fill(z) as number[]; assert.deepEqual([days(...t(10)), days(...t(10, -0.1)), days(...t(9)), days(...t(5), 0, ...t(5)), days(...t(9), -0.1)], [no("10x"), no("10x"), OK, OK, OK]); assert.deepEqual(mixed(...Array.from({ length: 10 }, (_, i): [string, number, number] => [i % 2 ? "L1" : "L2", 0.2, Math.floor(i / 2)])), no("10x")); });
  it("names every rule that is broken, and no warning beside them", () => assert.deepEqual(days(2.5, 3.5), no("1-3s", "2-2s")));
  it("counts in decimals as people do", () => { assert.equal(zOf(5.3, 5, 0.1), 3); assert.equal(zOf(0.7, 0.1, 0.2), 3); assert.equal(zOf(4.8, 5, 0.1), -2); });
});
