// The SOFA score from the chart: which readings of the 24 hours it finds, what it says when one is missing, and what is kept.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { ago, icuHospital } from "./icuKit";

let app: Awaited<ReturnType<typeof makeApp>>, H: Awaited<ReturnType<typeof icuHospital>>, a: { id: string; patientId: string };
before(async () => { app = await makeApp(); H = await icuHospital(app, "icusofa"); a = await H.admit("Score Person", "ICU-01", { hoursAgo: 40 }); });
after(async () => { await cleanupTenant(H.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });
type Part = { system: string; points: number | null; atLeast: number; used: string; missing: string | null; note?: string };
const score = (id = a.id, to?: string) => H.ok("doctor", "GET", `/icu/admissions/${id}/sofa${to ? `?to=${encodeURIComponent(to)}` : ""}`);
const part = (s: { parts: Part[] }, k: string) => s.parts.find((p) => p.system === k)!;

describe("the SOFA score", () => {
  it("names everything that is missing on an empty chart, and gives no total", async () => {
    const s = await score(); assert.deepEqual([s.total, s.atLeast, s.missing.length], [null, 0, 6]); assert.match(s.credit, /Vincent.*1996/); assert.match(s.credit, /decides nothing/);
  });
  it("pairs a blood gas with the oxygen written down within the hour before it", async () => {
    await H.chart(a.id, { fio2: 60 }, { at: ago(400) }); await H.chart(a.id, { pao2: 60 }, { at: ago(330) });
    assert.match(part(await score(), "RESPIRATION").missing!, /FiO₂ at the time/, "70 minutes is too long ago");
    await H.chart(a.id, { fio2: 50 }, { at: ago(300) }); await H.chart(a.id, { pao2: 75 }, { at: ago(250) });
    const p = part(await score(), "RESPIRATION"); assert.deepEqual([p.points, p.used], [2, "PaO₂ 75 mmHg on 50% oxygen, ratio 150"]); assert.match(p.note!, /No ventilator was recorded.*1 blood gas left out/);
    await H.ok("nurse", "POST", `/icu/admissions/${a.id}/ventilation`, { kind: "INVASIVE", at: ago(260) }); assert.equal(part(await score(), "RESPIRATION").points, 3);
  });
  it("takes a dose only when it held for an hour, worked out per kg", async () => {
    await H.chart(a.id, { map: 62 }, { at: ago(500) }); assert.equal(part(await score(), "CIRCULATION").points, 1);
    const o = await H.order(a.id, "Inj Norepinephrine 4 mg", "as needed for MAP 65"), i = (await H.ok("nurse", "POST", `/icu/admissions/${a.id}/infusions`, { orderId: o.id, amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_MIN", rateMlH: 4.5, at: ago(240) })).id;
    const unknown = part(await score(), "CIRCULATION"); assert.deepEqual([unknown.points, unknown.atLeast], [null, 1]); assert.match(unknown.missing!, /noradrenaline in mcg\/kg\/min/);
    await H.chart(a.id, { weight: 60 }, { at: ago(230) }); let c = part(await score(), "CIRCULATION"); assert.equal(c.points, 3); assert.match(c.used, /Noradrenaline 0.1 mcg\/kg\/min\. Lowest mean pressure 62/);
    await H.ok("nurse", "POST", `/icu/infusions/${i}/rates`, { rateMlH: 9, at: ago(30) }); assert.equal(part(await score(), "CIRCULATION").points, 3, "half an hour at the higher dose is not enough");
    await H.ok("nurse", "POST", `/icu/infusions/${i}/rates`, { rateMlH: 9, at: ago(90) }); c = part(await score(), "CIRCULATION"); assert.equal(c.points, 4);
  });
  it("reads the released laboratory results of the tests the hospital chose, by the time of the sample", async () => {
    const tests = await H.ok("owner", "GET", "/lab/tests"), cr = tests.find((t: { code: string }) => t.code === "CREAT"), hb = tests.find((t: { code: string }) => t.code === "HB"), base = (await H.ok("owner", "GET", "/icu/settings")).settings;
    assert.match((await H.ask("owner", "PUT", "/icu/settings", { ...base, labTests: { creatinine: hb.id } })).body.error, /reported in g\/dL/); await H.ok("owner", "PUT", "/icu/settings", { ...base, labTests: { creatinine: cr.id } });
    const o = await H.ok("owner", "POST", "/lab/orders", { patientId: a.patientId, testIds: [cr.id] }); await H.ok("owner", "POST", `/lab/orders/${o.id}/collect`, {}); await H.ok("owner", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 3.6 }] });
    assert.equal(part(await score(), "KIDNEYS").points, null, "not before it is released");
    await H.inTenant((tx) => tx.labOrder.update({ where: { id: o.id }, data: { status: "RELEASED", releasedAt: new Date() } })); const k = part(await score(), "KIDNEYS"); assert.deepEqual([k.points, k.used], [3, "Creatinine 3.6 mg/dL"]); assert.match(k.note!, /No urine/);
  });
  it("counts urine only when it was written down for the whole day", async () => {
    for (const m of [60, 400, 800]) await H.chart(a.id, {}, { at: ago(m), fluids: [{ direction: "OUT", kind: "URINE", ml: 40 }] });
    assert.match(part(await score(), "KIDNEYS").note!, /not counted/);
    await H.chart(a.id, {}, { at: ago(1200), fluids: [{ direction: "OUT", kind: "URINE", ml: 40 }] }); const k = part(await score(), "KIDNEYS"); assert.equal(k.points, 4); assert.match(k.used, /Urine 160 ml in 24 hours/);
  });
  it("a coma score needs all three parts tested, and a doctor's own points are kept with the reason", async () => {
    await H.chart(a.id, { gcsE: "2", gcsV: "NT", gcsM: "5", platelets: 90, bilirubin: 2.4 }, { at: ago(20) }); const s = await score(); assert.deepEqual([s.total, s.atLeast, s.missing], [null, 15, ["NERVOUS"]]);
    const keep = (body: object, who: "doctor" | "nurse" = "doctor") => H.ask(who, "POST", `/icu/admissions/${a.id}/sofa`, { to: s.to, seen: 15, ...body });
    assert.equal((await keep({}, "nurse")).status, 403); assert.equal((await keep({ seen: 12 })).body.code, "CHANGED"); assert.deepEqual((({ total, atLeast }) => [total, atLeast])((await keep({})).body), [null, 15]);
    const r = await keep({ assumed: [{ system: "NERVOUS", points: 1, reason: "14 before the sedation" }], seen: 16 }); assert.deepEqual([r.status, r.body.total], [201, 16]);
    const kept = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).scores; assert.equal(kept.length, 2); assert.equal(kept[0].parts.find((p: Part) => p.system === "NERVOUS").assumed.reason, "14 before the sedation");
    const cell = (await H.sheet(a.id)).cells.concat((await H.sheet(a.id, new Date(Date.now() - 86_400_000 + 19_800_000 - 8 * 3_600_000).toISOString().slice(0, 10))).cells).find((c: { field: string }) => c.field === "platelets");
    await H.ok("nurse", "POST", `/icu/admissions/${a.id}/readings/correct`, { source: "ICU", id: cell.id, field: "platelets", value: 190, reason: "Wrong line" }); assert.equal((await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).scores[0].total, 16, "a correction never changes what was kept"); assert.equal(part(await score(), "COAGULATION").points, 0);
  });
  it("looks back 24 hours and no further, and is only for adults", async () => {
    assert.equal(part(await score(a.id, ago(700)), "COAGULATION").points, null); assert.equal((await H.ask("doctor", "GET", `/icu/admissions/${a.id}/sofa?to=${encodeURIComponent(ago(45 * 60))}`)).status, 400);
    const child = await H.admit("Young Person", "ICU-02", { dateOfBirth: "2015-01-01" }); assert.equal((await H.ask("doctor", "GET", `/icu/admissions/${child.id}/sofa`)).body.code, "UNDER_18");
  });
});
