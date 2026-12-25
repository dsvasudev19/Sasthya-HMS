import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ageOn, news2, RESPONSE, whyNoScore, type Observations, type Parameter } from "./news2";

/** Every reading that scores nothing: whatever a test changes is the only thing that counts. */
const well: Required<Observations> = { respRate: 16, spo2: 98, oxygen: false, systolic: 120, pulse: 70, acvpu: "A", temperatureC: 37 };
const each = (name: string, key: Parameter, table: [number, number][], o: Partial<Observations> = {}, scale: 1 | 2 = 1) =>
  it(name, () => { for (const [value, points] of table) assert.equal(news2({ ...well, ...o, [key]: value }, scale).points[key], points, `${key} ${value} on scale ${scale}`); });

describe("NEWS2: both sides of every boundary on the RCP chart", () => {
  each("breathing rate", "respRate", [[0, 3], [8, 3], [9, 1], [11, 1], [12, 0], [20, 0], [21, 2], [24, 2], [25, 3], [60, 3]]);
  each("SpO2, scale 1, on air", "spo2", [[70, 3], [91, 3], [92, 2], [93, 2], [94, 1], [95, 1], [96, 0], [100, 0]]);
  each("SpO2, scale 1, on oxygen: the oxygen is counted on its own", "spo2", [[91, 3], [92, 2], [95, 1], [96, 0], [100, 0]], { oxygen: true });
  each("SpO2, scale 2, on air: 93 and above is not too high", "spo2", [[83, 3], [84, 2], [85, 2], [86, 1], [87, 1], [88, 0], [92, 0], [93, 0], [97, 0], [100, 0]], {}, 2);
  each("SpO2, scale 2, on oxygen: too high counts as well", "spo2", [[83, 3], [84, 2], [85, 2], [86, 1], [87, 1], [88, 0], [92, 0], [93, 1], [94, 1], [95, 2], [96, 2], [97, 3], [100, 3]], { oxygen: true }, 2);
  each("systolic pressure", "systolic", [[50, 3], [90, 3], [91, 2], [100, 2], [101, 1], [110, 1], [111, 0], [219, 0], [220, 3], [260, 3]]);
  each("pulse", "pulse", [[30, 3], [40, 3], [41, 1], [50, 1], [51, 0], [90, 0], [91, 1], [110, 1], [111, 2], [130, 2], [131, 3], [200, 3]]);
  each("temperature", "temperatureC", [[33, 3], [35, 3], [35.04, 3], [35.1, 1], [36, 1], [36.1, 0], [38, 0], [38.1, 1], [39, 1], [39.1, 2], [41, 2]]);
  it("consciousness: anything but alert is 3, new confusion included", () => { for (const [v, p] of [["A", 0], ["C", 3], ["V", 3], ["P", 3], ["U", 3]] as const) assert.equal(news2({ ...well, acvpu: v }).points.acvpu, p); });
  it("oxygen adds 2", () => { assert.equal(news2({ ...well, oxygen: true }).total, 2); assert.equal(news2(well).total, 0); });
});

describe("NEWS2: the total and the level", () => {
  const level = (o: Partial<Observations>) => { const r = news2({ ...well, ...o }); return [r.total, r.level]; };
  it("follows chart 2", () => {
    assert.deepEqual(level({}), [0, 0]);
    assert.deepEqual(level({ pulse: 95 }), [1, 1]);
    assert.deepEqual(level({ pulse: 115, respRate: 22 }), [4, 1], "4 without a red reading stays low");
    assert.deepEqual(level({ systolic: 88 }), [3, 2], "one red reading");
    assert.deepEqual(level({ systolic: 88, pulse: 95 }), [4, 2], "4 with a red reading");
    assert.deepEqual(level({ pulse: 115, respRate: 22, temperatureC: 38.5 }), [5, 3]);
    assert.deepEqual(level({ pulse: 115, respRate: 22, temperatureC: 39.5 }), [6, 3]);
    assert.deepEqual(level({ pulse: 115, respRate: 22, temperatureC: 39.5, spo2: 95 }), [7, 4]);
  });
  it("goes up to 20", () => assert.equal(news2({ respRate: 30, spo2: 80, oxygen: true, systolic: 70, pulse: 150, acvpu: "U", temperatureC: 34 }).total, 20));
  it("the gaps between observations are the longest the RCP allows", () => assert.deepEqual(([0, 1, 2, 3, 4] as const).map((l) => RESPONSE[l].everyMinutes), [720, 360, 60, 60, 60]));
});

describe("NEWS2: readings that are missing", () => {
  it("there is no total, and it says what is missing", () => {
    const r = news2({ pulse: 115, systolic: 120 });
    assert.equal(r.total, null);
    assert.deepEqual(r.missing, ["respRate", "spo2", "oxygen", "acvpu", "temperatureC"]);
    assert.equal(r.atLeast, 2);
  });
  it("each one alone is enough to withhold the total", () => { for (const k of Object.keys(well) as Parameter[]) { const r = news2({ ...well, [k]: undefined }); assert.equal(r.total, null, k); assert.deepEqual(r.missing, [k]); } });
  it("what is there already raises the level: a missing reading can only make it higher", () => {
    assert.equal(news2({ systolic: 85 }).level, 2);
    assert.equal(news2({ systolic: 85, pulse: 115 }).level, 3);
    assert.equal(news2({ systolic: 85, pulse: 135, respRate: 22 }).level, 4);
  });
  it("on scale 2 a high saturation is not scored until air or oxygen is known", () => {
    assert.equal(news2({ spo2: 96 }, 2).points.spo2, undefined);
    assert.equal(news2({ spo2: 90 }, 2).points.spo2, 0);
  });
});

describe("NEWS2: who it is not for", () => {
  const on = new Date("2026-12-24T06:00:00Z"), born = (s: string) => new Date(`${s}T00:00:00Z`);
  it("counts age by the calendar, to the day", () => {
    assert.equal(ageOn(born("2010-12-24"), on), 16); assert.equal(ageOn(born("2010-12-25"), on), 15);
    assert.equal(whyNoScore({ dateOfBirth: born("2010-12-25"), gender: "MALE", pregnant: null }, on), "UNDER_16");
    assert.equal(whyNoScore({ dateOfBirth: born("2010-12-24"), gender: "MALE", pregnant: null }, on), null);
  });
  it("asks about pregnancy where it can matter, and never scores in one", () => {
    assert.equal(whyNoScore({ dateOfBirth: born("1995-01-01"), gender: "FEMALE", pregnant: null }, on), "ASK_PREGNANCY");
    assert.equal(whyNoScore({ dateOfBirth: born("1995-01-01"), gender: "FEMALE", pregnant: false }, on), null);
    assert.equal(whyNoScore({ dateOfBirth: born("1995-01-01"), gender: "FEMALE", pregnant: true }, on), "PREGNANT");
    assert.equal(whyNoScore({ dateOfBirth: born("1960-01-01"), gender: "FEMALE", pregnant: null }, on), null);
    assert.equal(whyNoScore({ dateOfBirth: null, gender: "MALE", pregnant: null }, on), "AGE_UNKNOWN");
  });
});
