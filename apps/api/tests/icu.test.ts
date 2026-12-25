// The intensive care chart: what is written, corrected, added up, alerted on and charged for, and who may do it.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { remindWardAlerts } from "@hms/db/ward";
import { ventDays, ventHours } from "../src/icu/beds";
import { clearTenantCache } from "../src/gates";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { ago, icuHospital } from "./icuKit";

let app: Awaited<ReturnType<typeof makeApp>>, H: Awaited<ReturnType<typeof icuHospital>>;
before(async () => { app = await makeApp(); H = await icuHospital(app, "icu"); });
after(async () => { await cleanupTenant(H.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });
type Cell = { id: string; source: string; field: string; value: number | null; choice: string | null; at: string; writtenAt: string | null; by: string; corrected: { was: string; by: string; reason: string } | null; limit: string | null };
const cell = (s: { cells: Cell[] }, field: string) => s.cells.filter((c) => c.field === field);
/** Both charts, since entries of the last hours may lie on yesterday's. */
const twoDays = async (id: string) => { const a = await H.sheet(id), y = new Date(Date.parse(`${a.day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10), b = await H.sheet(id, y); return { ...a, cells: [...b.cells, ...a.cells], fluids: [...b.fluids, ...a.fluids] }; };

describe("the hourly chart", () => {
  let a: { id: string };
  before(async () => { a = await H.admit("Chart Person", "ICU-01", { hoursAgo: 20 }); });

  it("keeps the ward's readings with the ward's observations, scored, and the rest on its own chart", async () => {
    const r = await H.chart(a.id, { pulse: 88, systolic: 124, diastolic: 70, spo2: 97, respRate: 16, temperatureC: 37.1, acvpu: "A", fio2: 40, peep: 8, map: 88, cvp: -2, gcsE: "4", gcsV: "NT", gcsM: "6", ventMode: "PS", ph: 7.38 }, { fluids: [{ direction: "OUT", kind: "URINE", ml: 60 }, { direction: "IN", kind: "IV", ml: 100 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const s = await twoDays(a.id);
    assert.deepEqual([cell(s, "pulse")[0]!.source, cell(s, "pulse")[0]!.value, cell(s, "cvp")[0]!.source, cell(s, "cvp")[0]!.value, cell(s, "gcsV")[0]!.choice, cell(s, "ph")[0]!.value], ["WARD", 88, "ICU", -2, "NT", 7.38]);
    assert.equal(s.fluids.length, 2);
    const obs = await H.ok("nurse", "GET", `/ipd/admissions/${a.id}/observations`);
    assert.equal(obs.sets.at(-1).vitals.pulse, 88); assert.equal(obs.sets.at(-1).vitals.oxygen, true, "more than room air counts as oxygen for the early-warning score"); assert.equal(obs.sets.at(-1).score.total, 2);
  });
  it("catches typing errors, in words, and saves nothing of that set", async () => {
    for (const [values, words] of [[{ ph: 74, lactate: 2 }, /pH.*cannot be right/], [{ abpSystolic: 60, abpDiastolic: 110 }, /lower arterial/], [{ fio2: 0.4 }, /FiO₂/], [{ gcsE: "7" }, /GCS, eyes/], [{ nothing: 1 }, /no such reading/], [{ sedation: 2 }, /not named its sedation scale/], [{ pulse: 80.5 }, /whole number/]] as const) {
      const r = await H.chart(a.id, values, { at: ago(100) }); assert.equal(r.status, 400); assert.match(r.body.error, words); assert.ok(r.body.fields.length);
    }
    assert.equal(cell(await twoDays(a.id), "lactate").length, 0);
    assert.equal((await H.chart(a.id, {}, { fluids: [{ direction: "IN", kind: "IV", ml: 0 }] })).status, 400); assert.equal((await H.chart(a.id, {})).status, 400);
  });
  it("marks a late entry with both times and refuses what cannot be", async () => {
    assert.equal((await H.chart(a.id, { cvp: 6, pulse: 90 }, { at: ago(125) })).status, 201);
    const s = await twoDays(a.id), late = cell(s, "cvp").find((c) => c.value === 6)!;
    assert.ok(late.writtenAt && Date.now() - new Date(late.writtenAt).getTime() < 60_000); assert.ok(cell(s, "pulse").find((c) => c.value === 90)!.writtenAt);
    assert.equal(cell(s, "cvp").find((c) => c.value === -2)!.writtenAt, null);
    assert.equal((await H.chart(a.id, { cvp: 6 }, { at: new Date(Date.now() + 3_600_000).toISOString() })).body.code, "CLOCK_AHEAD"); assert.equal((await H.chart(a.id, { cvp: 6 }, { at: ago(25 * 60) })).body.code, "TOO_OLD");
    assert.match((await H.chart(a.id, { cvp: 6 }, { at: ago(21 * 60) })).body.error, /before the patient was admitted/);
  });
  it("never writes over a value: a second one for the same time names whose it is", async () => {
    const at = ago(180);
    assert.equal((await H.chart(a.id, { peep: 5, pulse: 80 }, { at })).status, 201);
    const twice = await H.chart(a.id, { peep: 6, pulse: 81, fio2: 50 }, { at }, "nurse2");
    assert.equal(twice.status, 409); assert.match(twice.body.error, /PEEP, Pulse.*Nurse Nisha/); assert.deepEqual(twice.body.fields.map((f: { field: string }) => f.field), ["peep", "pulse"]);
    assert.equal(cell(await twoDays(a.id), "fio2").filter((c) => c.at === at).length, 0, "nothing of the set was kept");
    const both = await Promise.all([H.chart(a.id, { etco2: 38 }, { at }), H.chart(a.id, { etco2: 39 }, { at }, "nurse2")]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "two people at once");
  });
  it("more readings for the same time join the set, and each keeps the person who wrote it", async () => {
    const at = ago(240);
    await H.chart(a.id, { pulse: 70 }, { at }); assert.equal((await H.chart(a.id, { spo2: 96 }, { at }, "nurse2")).status, 201);
    const s = await twoDays(a.id), p = cell(s, "pulse").find((c) => c.at === at)!, o = cell(s, "spo2").find((c) => c.at === at)!;
    assert.deepEqual([p.by, p.corrected, o.by, o.corrected], ["Nurse Nisha", null, "Nurse Ravi", null]); assert.equal(p.id, o.id);
  });
  it("sends once, however often the same press arrives", async () => {
    const key = { "idempotency-key": "7d0b1c1e-6a53-4f0f-9f6f-0c5a5c0f8a11" }, body = { values: { lactate: 3.1 }, at: ago(300), fluids: [{ direction: "OUT", kind: "URINE", ml: 40 }] };
    const one = await H.ask("nurse", "POST", `/icu/admissions/${a.id}/readings`, body, key), two = await H.ask("nurse", "POST", `/icu/admissions/${a.id}/readings`, body, key);
    assert.deepEqual([one.status, two.status, one.body.id === two.body.id], [201, 201, true]);
    assert.equal((await twoDays(a.id)).fluids.filter((f: { ml: number }) => f.ml === 40).length, 1);
  });
  it("corrects beside the original, once, with the reason; and takes a value out", async () => {
    const at = ago(360); await H.chart(a.id, { lactate: 22, temperatureC: 39.7, pulse: 100 }, { at });
    let s = await twoDays(a.id); const lac = cell(s, "lactate").find((c) => c.at === at)!, temp = cell(s, "temperatureC").find((c) => c.at === at)!;
    const fix = (c: Cell, value: unknown, reason = "Point was missing", who: "nurse" | "nurse2" = "nurse2") => H.ask(who, "POST", `/icu/admissions/${a.id}/readings/correct`, { source: c.source, id: c.id, field: c.field, value, reason });
    assert.equal((await fix(lac, 2.2, "")).status, 400, "a reason is needed"); assert.equal((await fix(lac, 2.2)).status, 201); assert.equal((await fix(lac, 2.3)).body.code, "ALREADY_CORRECTED"); assert.equal((await fix(temp, 37.9)).status, 201);
    s = await twoDays(a.id); const l2 = cell(s, "lactate").find((c) => c.at === at)!, t2 = cell(s, "temperatureC").find((c) => c.at === at)!, p2 = cell(s, "pulse").find((c) => c.at === at)!;
    assert.deepEqual([l2.value, l2.corrected, l2.by], [2.2, { was: "22", by: "Nurse Nisha", reason: "Point was missing" }, "Nurse Ravi"]); assert.deepEqual([t2.value, t2.corrected?.was, p2.corrected, p2.by], [37.9, "39.7", null, "Nurse Nisha"]);
    assert.equal((await fix(l2, null, "Other patient")).status, 201); assert.equal(cell(await twoDays(a.id), "lactate").filter((c) => c.at === at).length, 0);
    assert.equal((await H.chart(a.id, { lactate: 1.8 }, { at })).status, 201, "and can be entered again");
    assert.equal(await H.inTenant((tx) => tx.icuReading.count({ where: { admissionId: a.id, field: "lactate", at: new Date(at) } })), 4, "every entry is still there");
  });
  it("the database itself refuses to change or remove a value", async () => {
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${H.T.tenantId}, true)`; await tx.icuReading.updateMany({ data: { value: 1 } }); }), /permission denied/);
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${H.T.tenantId}, true)`; await tx.icuInfusionRate.deleteMany(); }), /permission denied/);
  });
  it("is only for somebody in an intensive care bed, and a bed of another ward can be made one", async () => {
    const g = await H.admit("Ward Person", "GEN-01");
    assert.equal((await H.chart(g.id, { cvp: 5 })).body.code, "NOT_IN_ICU");
    assert.match((await H.ask("owner", "PUT", `/icu/beds/${H.bed("GEN-01")}`, { intensive: true })).body.error, /patient is in this bed/); assert.match((await H.ask("owner", "PUT", `/icu/beds/${H.bed("ICU-02")}`, { intensive: false })).body.error, /because the ward is/);
    assert.equal((await H.ask("owner", "PUT", `/icu/beds/${H.bed("GEN-02")}`, { intensive: true })).status, 200);
    await H.ok("nurse", "POST", `/ipd/admissions/${g.id}/transfer`, { bedId: H.bed("GEN-02"), reason: "Needs closer watching" });
    assert.equal((await H.chart(g.id, { cvp: 5 })).status, 201);
    const back = await H.ok("nurse", "POST", `/ipd/admissions/${g.id}/transfer`, { bedId: H.bed("GEN-03"), reason: "Better" }); void back;
    assert.equal((await H.chart(g.id, { peep: 5 })).body.code, "NOT_IN_ICU");
    const v = await H.ok("doctor", "GET", `/icu/admissions/${g.id}`); assert.equal(v.here, false); assert.deepEqual([v.times.length, v.times[0].cameFrom, v.times[0].wentTo], [1, "General, bed GEN-01", "General, bed GEN-03"]);
  });
});

describe("fluids and infusions", () => {
  let a: { id: string }, o: { id: string };
  before(async () => { a = await H.admit("Pump Person", "ICU-02", { hoursAgo: 10 }); o = await H.order(a.id, "Noradrenaline 2 mg/ml", "0.05 to 0.3 mcg/kg/min"); });
  const start = (more: object = {}, who: "nurse" | "desk" = "nurse") => H.ask(who, "POST", `/icu/admissions/${a.id}/infusions`, { orderId: o.id, amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_KG_MIN", weightKg: 60, rateMlH: 4.5, at: ago(240), ...more });

  it("an hour in which nothing passed is written as zero, and is not an entry taken out", async () => {
    const at = ago(300);
    assert.equal((await H.chart(a.id, {}, { at, fluids: [{ direction: "OUT", kind: "URINE", ml: 0 }] })).status, 201);
    const f = (await twoDays(a.id)).fluids.find((x: { at: string }) => new Date(x.at).getTime() === new Date(at).getTime()); assert.equal(f.ml, 0);
    assert.equal((await H.ask("nurse", "POST", `/ipd/fluids/${f.id}/correct`, { ml: 0, reason: "Other patient" })).status, 201);
    assert.equal((await twoDays(a.id)).fluids.filter((x: { at: string }) => new Date(x.at).getTime() === new Date(at).getTime()).length, 0);
  });
  it("runs only on a doctor's order, and is no dose for the medicine round", async () => {
    assert.equal((await start({ orderId: a.id })).status, 404); assert.equal((await start({ weightKg: undefined })).status, 400); assert.equal((await start({ amountUnit: "units" })).status, 400); assert.equal((await start({}, "desk")).status, 403);
    assert.equal((await H.ask("nurse", "POST", `/ipd/medicines/${o.id}/doses`, { outcome: "GIVEN" })).body.code, "IS_INFUSION");
    assert.deepEqual((await H.ok("nurse", "GET", "/ipd/round")).find((r: { id: string }) => r.id === a.id).doses, []);
  });
  it("keeps every rate, works the dose out and adds the volume to the balance on both screens", async () => {
    const i = (await start()).body.id;
    const rate = (body: object) => H.ask("nurse", "POST", `/icu/infusions/${i}/rates`, body);
    assert.equal((await rate({ rateMlH: 9, at: ago(120), note: "MAP 58" })).status, 201); assert.equal((await rate({ rateMlH: 9, at: ago(500) })).status, 400, "not before it began"); assert.equal((await rate({ rateMlH: 0, end: true, at: ago(180) })).status, 400, "nor ended before its last rate");
    assert.equal((await rate({ rateMlH: 0, end: true, at: ago(60) })).status, 201); assert.equal((await rate({ rateMlH: 3 })).body.code, "ENDED");
    const v = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).infusions[0]; assert.deepEqual([v.name, v.agent, v.givenMl], ["Noradrenaline 2 mg/ml", "NORADRENALINE", 18]);
    const s = await H.sheet(a.id), y = await H.sheet(a.id, new Date(Date.parse(`${s.day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
    const rates = (s.infusions[0] ?? y.infusions[0]).rates; assert.deepEqual(rates.map((r: { rateMlH: number; dose: number | null }) => [r.rateMlH, r.dose]), [[4.5, 0.1], [9, 0.2], [0, null]]);
    assert.equal(s.totals.pumpedMl + y.totals.pumpedMl, 18); assert.equal(s.totals.stayMl, 18, "the balance since intensive care began");
    const ward = await H.ok("nurse", "GET", `/ipd/admissions/${a.id}/fluids`); assert.deepEqual([ward.infusedMl, ward.inMl], [s.totals.pumpedMl, s.totals.inMl]);
    // A rate typed wrongly is corrected beside the first, and the volume follows.
    assert.equal((await H.ask("nurse2", "POST", `/icu/infusion-rates/${rates[1].id}/correct`, { rateMlH: 6, reason: "Read the pump again" })).status, 201); assert.equal((await H.ask("nurse", "POST", `/icu/infusion-rates/${rates[1].id}/correct`, { rateMlH: 7, reason: "Again" })).body.code, "ALREADY_CORRECTED");
    assert.equal((await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).infusions[0].givenMl, 15);
  });
  it("a stopped order can only be stopped at the pump, and a changed one runs on", async () => {
    const i = (await start({ at: ago(30) })).body.id;
    const changed = await H.ok("doctor", "POST", `/ipd/medicines/${o.id}/change`, { name: "Noradrenaline 2 mg/ml", dose: "0.1 to 0.5 mcg/kg/min", route: "IV", kind: "INFUSION", reason: "Pressure still low" });
    let v = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).infusions.find((x: { id: string }) => x.id === i); assert.deepEqual([v.orderDose, v.orderStopped], ["0.1 to 0.5 mcg/kg/min", null]);
    assert.equal((await H.ask("nurse", "POST", `/icu/infusions/${i}/rates`, { rateMlH: 6 })).status, 201);
    await H.ok("doctor", "POST", `/ipd/medicines/${changed.id}/stop`, { reason: "Pressure is up" });
    v = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).infusions.find((x: { id: string }) => x.id === i); assert.equal(v.orderStopped.reason, "Pressure is up");
    assert.equal((await H.ask("nurse", "POST", `/icu/infusions/${i}/rates`, { rateMlH: 8 })).body.code, "ORDER_STOPPED"); assert.equal((await start({ orderId: changed.id, at: undefined })).body.code, "ORDER_STOPPED");
    assert.equal((await H.ask("nurse", "POST", `/icu/infusions/${i}/rates`, { rateMlH: 0, end: true })).status, 201);
  });
  it("asks for a second person where the order does, and refuses after a new allergy", async () => {
    const p = await H.admit("Allergy Person", "ICU-04"), x = await H.order(p.id, "Heparin", "500 units/h", { secondCheck: true }), body = { orderId: x.id, amount: 25_000, amountUnit: "units", volumeMl: 50, doseUnit: "UNITS_H", rateMlH: 1 };
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${p.id}/infusions`, body)).body.code, "SECOND_CHECK");
    const second = (await H.ok("nurse", "POST", "/ipd/second-check", { orderId: x.id, staffId: H.people.nurse2.id, password: "Test@12345" })).second;
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${p.id}/infusions`, { ...body, second })).status, 201);
    const y = await H.order(p.id, "Paracetamol", "1 g over 15 min"); await H.ok("nurse", "PUT", `/patients/${p.patientId}/allergies`, { status: "RECORDED", allergies: [{ text: "Paracetamol" }], basedOn: [] });
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${p.id}/infusions`, { orderId: y.id, volumeMl: 100, doseUnit: "ML_H", rateMlH: 400 })).body.code, "NEW_ALLERGY");
  });
});

describe("limits and the alert they raise", () => {
  let a: { id: string };
  const alerts = async () => (await H.ok("doctor", "GET", "/ipd/alerts")).filter((x: { admissionId: string; kind: string }) => x.admissionId === a.id && x.kind === "LIMIT");
  before(async () => { a = await H.admit("Limit Person", "ICU-03", { hoursAgo: 8 }); });

  it("a doctor sets them with a reason; a nurse cannot, and nothing alerts without them", async () => {
    await H.chart(a.id, { map: 50 }, { at: ago(300) }); assert.equal((await alerts()).length, 0);
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${a.id}/limits`, { limits: [{ field: "map", low: 65 }], reason: "Shock" })).status, 403);
    for (const limits of [[{ field: "gcsE", low: 1 }], [{ field: "map", low: 90, high: 60 }], [{ field: "map", low: 1 }], [{ field: "map", low: 60 }, { field: "map", low: 65 }]]) assert.equal((await H.ask("doctor", "POST", `/icu/admissions/${a.id}/limits`, { limits, reason: "Shock" })).status, 400);
    await H.chart(a.id, { map: 75 }, { at: ago(290) });
    assert.equal((await H.ask("doctor", "POST", `/icu/admissions/${a.id}/limits`, { limits: [{ field: "map", low: 65 }, { field: "lactate", high: 4, urgent: true }], reason: "Septic shock" })).status, 201); assert.equal((await alerts()).length, 0);
  });
  it("raises one alert, adds to it, tells everyone once it is urgent, and stays until somebody answers", async () => {
    // The nurse is signed in on a phone, so that it can be seen who is rung.
    await H.ok("nurse2", "POST", "/push-tokens", { token: "ExponentPushToken[icu-test-nurse-two]", app: "staff", deviceId: "phone-of-nurse2" });
    await H.chart(a.id, { map: 58 }, { at: ago(240) });
    let [x] = await alerts(); assert.deepEqual([x.level, x.crossed.map((c: { field: string; side: string; value: number }) => [c.field, c.side, c.value])], [3, [["map", "LOW", 58]]]);
    const pushes = () => H.inTenant((tx) => tx.pushMessage.findMany({ where: { kind: "WARD_ALERT" } })), first = (await pushes()).length;
    await H.chart(a.id, { lactate: 6.2 }, { at: ago(235) });
    const all = await alerts(); assert.equal(all.length, 1); x = all[0]; assert.deepEqual([x.level, x.crossed.length], [4, 2]); assert.ok((await pushes()).length > first);
    await H.chart(a.id, { map: 80, lactate: 1.5 }, { at: ago(200) }); assert.equal((await alerts()).length, 1, "looking better does not answer it");
    const bell = await H.ok("doctor", "GET", "/inbox"); assert.ok(JSON.stringify(bell).includes("Mean BP (MAP) 58"), "it is in the bell");
    await H.inTenant((tx) => tx.deteriorationAlert.updateMany({ where: { id: x.id }, data: { since: new Date(Date.now() - 3_600_000) } }));
    assert.ok((await remindWardAlerts(appDb, new Date(), [H.T.tenantId])).reminded >= 1, "and is sent again by the ward's own reminder");
    await H.ok("nurse", "POST", `/ipd/alerts/${x.id}/acknowledge`, { action: "Doctor came, fluids given" }); assert.equal((await alerts()).length, 0);
  });
  it("does not call again for the same thing at once, but does for something new or when the time is up", async () => {
    await H.chart(a.id, { map: 60 }, { at: ago(150) }); assert.equal((await alerts()).length, 0);
    await H.chart(a.id, { lactate: 5 }, { at: ago(148) }); assert.equal((await alerts()).length, 0, "both were in the one that was answered");
    await H.inTenant((tx) => tx.deteriorationAlert.updateMany({ where: { admissionId: a.id, status: "ACKNOWLEDGED", kind: "LIMIT" }, data: { acknowledgedAt: new Date(Date.now() - 5 * 3_600_000) } }));
    await H.chart(a.id, { map: 61 }, { at: ago(140) }); assert.equal((await alerts()).length, 1);
  });
  it("goes when the reading it came from was wrong, and a late older reading changes nothing", async () => {
    const s = await twoDays(a.id), wrong = [cell(s, "map").at(-1)!, cell(s, "lactate").at(-1)!];
    await H.ok("nurse", "POST", `/icu/admissions/${a.id}/readings/correct`, { source: "ICU", id: wrong[1]!.id, field: "lactate", value: 1.5, reason: "Point was missing" });
    await H.ok("nurse", "POST", `/icu/admissions/${a.id}/readings/correct`, { source: "ICU", id: wrong[0]!.id, field: "map", value: 81, reason: "Read again" }); assert.equal((await alerts()).length, 0);
    await H.chart(a.id, { map: 40 }, { at: ago(400) }); assert.equal((await alerts()).length, 0);
  });
  it("a cuff pressure stands in for the mean, and the ward's own form counts too", async () => {
    const r = await H.ask("nurse", "POST", `/ipd/admissions/${a.id}/notes`, { kind: "VITALS", vitals: { systolic: 82, diastolic: 40, pulse: 80 } }); assert.equal(r.status, 201);
    const [x] = await alerts(); assert.deepEqual(x.crossed.map((c: { field: string; value: number }) => [c.field, c.value]), [["map", 54]]);
    const score = (await H.ok("doctor", "GET", "/ipd/alerts")).filter((y: { admissionId: string }) => y.admissionId === a.id); assert.equal(score.length, 2, "the early-warning alert stands beside it");
  });
  it("the hospital's own limits hold until a doctor sets others", async () => {
    await H.ok("nurse", "PATCH", `/ipd/beds/${H.bed("GEN-02")}`, { status: "AVAILABLE" });
    const base = (await H.ok("owner", "GET", "/icu/settings")).settings, p = await H.admit("House Limits", "GEN-02", { hoursAgo: 2 });
    assert.equal((await H.ask("nurse", "PUT", "/icu/settings", base)).status, 403);
    await H.ok("owner", "PUT", "/icu/settings", { ...base, limits: [{ field: "pulse", high: 130 }], sedation: { name: "Our scale", low: 0, high: 6 } });
    await H.chart(p.id, { pulse: 140, sedation: 3 }, { at: ago(60) }); assert.match((await H.chart(p.id, { sedation: 9 })).body.error, /Our scale goes from 0 to 6/);
    const mine = async () => (await H.ok("doctor", "GET", "/ipd/alerts")).filter((x: { admissionId: string; kind: string }) => x.admissionId === p.id && x.kind === "LIMIT"); assert.equal((await mine()).length, 1);
    await H.ok("doctor", "POST", `/ipd/alerts/${(await mine())[0].id}/acknowledge`, { action: "Known fast AF" }); await H.ok("doctor", "POST", `/icu/admissions/${p.id}/limits`, { limits: [{ field: "pulse", high: 150 }], reason: "Known fast AF" });
    await H.chart(p.id, { pulse: 145 }, { at: ago(30) }); assert.equal((await mine()).length, 0); await H.ok("owner", "PUT", "/icu/settings", { ...base, limits: [] });
  });
});

describe("lines, ventilation and what they cost", () => {
  it("counts 24-hour blocks once and hours together", () => {
    const h = (a: number, b: number) => ({ from: new Date(a * 3_600_000), to: new Date(b * 3_600_000) });
    assert.deepEqual([ventDays([]), ventDays([h(0, 0)]), ventDays([h(0, 24)]), ventDays([h(0, 24.1)]), ventDays([h(0, 3), h(5, 20)]), ventDays([h(0, 3), h(23, 25)]), ventDays([h(0, 3), h(50, 60)])], [0, 1, 1, 2, 1, 2, 2]);
    assert.deepEqual([ventHours([]), ventHours([h(0, 0)]), ventHours([h(0, 1)]), ventHours([h(0, 1.01)]), ventHours([h(0, 1.5), h(3, 4.5)])], [0, 1, 1, 2, 3]);
  });
  it("one line on the bill that grows, never two, and nothing by hand beside it", async () => {
    const fee = await H.ok("owner", "POST", "/price-list", { name: "Ventilator", category: "WARD", pricePaise: 300_000 }), base = (await H.ok("owner", "GET", "/icu/settings")).settings;
    await H.ok("owner", "PUT", "/icu/settings", { ...base, ventilatorFees: { INVASIVE: { feeItemId: fee.id, per: "DAY" } } });
    // The person from the first block is still in ICU-01.
    const a = (await H.ok("doctor", "GET", "/icu/board")).patients.find((x: { patient: { fullName: string } }) => x.patient.fullName === "Chart Person");
    const vent = (body: object) => H.ask("nurse", "POST", `/icu/admissions/${a.id}/ventilation`, body), lines = async () => (await H.ok("owner", "GET", `/ipd/admissions/${a.id}/account`)).charges.map((c: { description: string; quantity: number; unitPaise: number }) => [c.description, c.quantity, c.unitPaise]);
    const wrong = (await vent({ kind: "INVASIVE", at: ago(900) })).body.id; assert.deepEqual(await lines(), [["Ventilator, days", 1, 300_000]]);
    assert.equal((await vent({ kind: "INVASIVE" })).status, 409);
    await H.ok("nurse", "POST", `/icu/ventilation/${wrong}/withdraw`, { reason: "Other patient" }); assert.deepEqual(await lines(), []);
    const v = (await vent({ kind: "INVASIVE", at: ago(600) })).body.id; assert.deepEqual(await lines(), [["Ventilator, days", 1, 300_000]]);
    await H.inTenant((tx) => tx.icuVentilation.update({ where: { id: v }, data: { startedAt: new Date(Date.now() - 30 * 3_600_000) } }));
    await H.chart(a.id, { peep: 8 }, { at: ago(1) }); assert.deepEqual(await lines(), [["Ventilator, days", 2, 300_000]], "it follows with the next entry");
    assert.equal((await vent({ kind: "NIV" })).status, 201); const all = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).ventilation; assert.equal(all.filter((x: { endedAt: string | null; withdrawn: unknown }) => !x.endedAt && !x.withdrawn).length, 1, "a change ends the one before");
    assert.equal((await vent({ kind: "INVASIVE" })).status, 201); assert.deepEqual(await lines(), [["Ventilator, days", 2, 300_000]], "back on it the same day is the same line");
    assert.equal((await H.ask("owner", "POST", `/ipd/admissions/${a.id}/charges`, { items: [{ feeItemId: fee.id }] })).body.code, "COUNTED");
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${H.T.tenantId}, true)`; await tx.admissionCharge.create({ data: { tenantId: H.T.tenantId, admissionId: a.id, sourceType: "MANUAL", sourceId: a.id, description: "Dressing", unitPaise: 1, createdBy: H.T.doctor.id } }); await tx.admissionCharge.updateMany({ where: { sourceType: "MANUAL" }, data: { quantity: 9 } }); }), /quantity of this charge cannot change/);
  });
  it("counts the days of a line from the day it went in, also when that was elsewhere", async () => {
    const a = (await H.ok("doctor", "GET", "/icu/board")).patients.find((x: { patient: { fullName: string } }) => x.patient.fullName === "Chart Person"), add = (b: object) => H.ask("nurse", "POST", `/icu/admissions/${a.id}/lines`, b);
    assert.equal((await add({ kind: "CENTRAL_LINE", site: "Right neck", insertedAt: ago(5 * 1440) })).body.code, "ELSEWHERE"); assert.equal((await add({ kind: "CENTRAL_LINE", site: "Right neck", insertedAt: ago(5 * 1440), elsewhere: true })).status, 201);
    const l = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).lines[0]; assert.equal(l.day, 6);
    await H.ok("nurse", "POST", `/icu/lines/${l.id}/remove`, { why: "Not needed" }); assert.equal((await H.ask("nurse", "POST", `/icu/lines/${l.id}/remove`, { why: "Again" })).status, 409); assert.equal((await H.ask("nurse", "POST", `/icu/lines/${l.id}/withdraw`, { reason: "no" })).status, 400);
  });
  it("discharge ends what still ran, and the bill has the ventilator and the room once", async () => {
    const a = (await H.ok("doctor", "GET", "/icu/board")).patients.find((x: { patient: { fullName: string } }) => x.patient.fullName === "Chart Person"), o = await H.order(a.id, "Propofol", "2 mg/kg/h");
    await H.ok("nurse", "POST", `/icu/admissions/${a.id}/infusions`, { orderId: o.id, amount: 500, amountUnit: "mg", volumeMl: 50, doseUnit: "MG_KG_H", weightKg: 60, rateMlH: 12, at: ago(5) });
    await H.ok("owner", "POST", `/ipd/admissions/${a.id}/discharge`, { type: "REFERRED", summary: { diagnosis: "Septic shock, improving" } });
    const v = await H.ok("doctor", "GET", `/icu/admissions/${a.id}`); assert.ok(v.infusions[0].ended && v.ventilation.every((x: { endedAt: string | null; withdrawn: unknown }) => x.endedAt || x.withdrawn)); assert.equal(v.may.chart, false);
    const bill = await H.inTenant(async (tx) => tx.invoice.findFirstOrThrow({ where: { id: (await tx.admission.findUniqueOrThrow({ where: { id: a.id } })).invoiceId! }, include: { lines: true } }));
    assert.deepEqual(bill.lines.map((l) => [l.description, l.quantity]).sort(), [["ICU, bed ICU-01: 1 day", 1], ["Ventilator, days", 2]]);
    assert.equal((await H.chart(a.id, { cvp: 4 })).status, 409, "the chart is closed"); assert.equal((await H.ask("nurse", "GET", `/icu/admissions/${a.id}/flowsheet`)).status, 200, "and can still be read");
  });
});

describe("checklists, goals and the day on paper", () => {
  let a: { id: string }, b: { id: string };
  before(async () => { const board = await H.ok("doctor", "GET", "/icu/board"); a = board.patients.find((x: { patient: { fullName: string } }) => x.patient.fullName === "Pump Person"); b = await H.ok("owner", "POST", "/icu/bundles", { name: "Ventilator care", items: ["Head of the bed raised", "Mouth care"], onlyWith: ["VENTILATED"] }); });
  it("a checklist applies where the hospital said, is done once a shift and corrected beside itself", async () => {
    const one = async () => (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)); assert.equal((await one()).bundles[0].applies, false); await H.ok("nurse", "POST", `/icu/admissions/${a.id}/ventilation`, { kind: "INVASIVE" }); assert.equal((await one()).bundles[0].applies, true);
    const done = (answers: object[], more: object = {}) => H.ask("nurse", "POST", `/icu/admissions/${a.id}/checks`, { bundleId: b.id, shift: "MORNING", answers, ...more }), yes = [{ item: "Head of the bed raised", answer: "DONE" }, { item: "Mouth care", answer: "DONE" }];
    assert.equal((await done([yes[0]!])).body.code, "CHANGED"); assert.equal((await done([yes[0]!, { item: "Mouth care", answer: "NOT_DONE" }])).status, 400, "not done needs a reason");
    assert.equal((await done([yes[0]!, { item: "Mouth care", answer: "NOT_DONE", note: "Bleeding gums" }])).status, 201); assert.match((await done(yes)).body.error, /done for this shift already/);
    await H.ok("owner", "PATCH", `/icu/bundles/${b.id}`, { items: ["Head of the bed raised", "Mouth care", "Cuff pressure"] });
    const was = (await one()).checks[0]; assert.equal((await done(yes, { correctsId: was.id, reason: "Done at noon" })).status, 201, "with the words it had then"); assert.equal((await one()).checks.length, 1);
  });
  it("goals are set by a doctor and closed once, with a reason if they were not met", async () => {
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${a.id}/goals`, { goals: ["Sit up"] })).status, 403); await H.ok("doctor", "POST", `/icu/admissions/${a.id}/goals`, { goals: ["MAP above 65", "Start feeds"] });
    const g = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).goals; assert.equal((await H.ask("nurse", "POST", `/icu/goals/${g[0].id}/close`, { outcome: "NOT_MET" })).status, 400);
    assert.deepEqual([(await H.ask("nurse", "POST", `/icu/goals/${g[0].id}/close`, { outcome: "MET" })).status, (await H.ask("doctor", "POST", `/icu/goals/${g[0].id}/close`, { outcome: "MET" })).status], [200, 409]);
  });
  it("the board shows every intensive care bed, and who left with something still running", async () => {
    let board = await H.ok("nurse", "GET", "/icu/board"); assert.equal(board.beds.length, 5, "four in the ICU and the marked one"); assert.equal(board.patients.find((x: { id: string }) => x.id === a.id).goalsOpen, 1);
    await H.ok("nurse", "POST", `/ipd/admissions/${a.id}/transfer`, { bedId: H.bed("GEN-01"), reason: "Bed needed" }).catch(async () => { await H.inTenant((tx) => tx.bed.updateMany({ where: { code: "GEN-01" }, data: { status: "AVAILABLE" } })); await H.ok("nurse", "POST", `/ipd/admissions/${a.id}/transfer`, { bedId: H.bed("GEN-01"), reason: "Bed needed" }); });
    board = await H.ok("nurse", "GET", "/icu/board"); assert.ok(!board.patients.some((x: { id: string }) => x.id === a.id)); assert.equal(board.stillRunning.find((x: { id: string }) => x.id === a.id).vent.kind, "INVASIVE");
    const v = (await H.ok("nurse", "GET", `/icu/admissions/${a.id}`)).ventilation[0]; assert.equal((await H.ask("nurse", "POST", `/icu/ventilation/${v.id}/end`, { note: "Extubated" })).status, 200, "and it can still be ended there"); assert.ok(!(await H.ok("nurse", "GET", "/icu/board")).stillRunning.some((x: { id: string }) => x.id === a.id));
  });
  it("prints", async () => {
    const r = await H.ask("doctor", "GET", `/icu/admissions/${a.id}/chart.pdf`); assert.equal(r.status, 200); assert.equal(r.raw.headers["content-type"], "application/pdf"); assert.equal(r.raw.rawPayload.subarray(0, 5).toString(), "%PDF-");
  });
  it("stays readable and finishes its patients after the module is switched off, and starts nothing new", async () => {
    await admin.tenantFeatureOverride.updateMany({ where: { tenantId: H.T.tenantId, feature: "icu" }, data: { enabled: false } }); clearTenantCache(H.T.tenantId);
    try {
      const me = (await H.ok("nurse", "GET", "/me")).tenant; assert.ok(me.readOnlyFeatures.includes("icu") && !me.features.includes("icu"));
      assert.equal((await H.ask("nurse", "GET", "/icu/board")).status, 200); assert.equal((await H.ask("owner", "POST", "/icu/bundles", { name: "New", items: ["One"] })).body.code, "DISABLED");
      const here = (await H.ok("nurse", "GET", "/icu/board")).patients[0]; assert.equal((await H.chart(here.id, { cvp: 3 })).status, 201); assert.equal((await H.ask("doctor", "POST", `/ipd/admissions/${here.id}/medicines`, { name: "Dopamine", dose: "5 mcg/kg/min", route: "IV", kind: "INFUSION" })).body.code, "NO_ICU");
    } finally { await admin.tenantFeatureOverride.updateMany({ where: { tenantId: H.T.tenantId, feature: "icu" }, data: { enabled: true } }); clearTenantCache(H.T.tenantId); }
  });
});
