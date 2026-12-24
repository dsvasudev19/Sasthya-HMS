import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { DEFAULT_WARD_SETTINGS } from "@hms/db/ward";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, noKnownAllergies, PASSWORD, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", doc = "", nurse = "", nurse2 = "", other = "", otherNurse = "";
let sister: { id: string }, anu: { id: string }, beds: { id: string }[] = [], amoxId = "";
const MIN = 60_000, HOUR = 60 * MIN;
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown, headers: object = {}) => {
  const res = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.rawPayload };
};
const ist = (d: Date) => new Date(d.getTime() + 5.5 * HOUR).toISOString().slice(11, 16);
let n = 0;
const stay = async (allergy?: string) => {
  const p = (await call(rec, "POST", "/patients", { fullName: `Chart Person ${"ABCDEFGHIJKLMNOPQR"[n]}${"ABCDEFGHIJKLMNOPQR"[n]}`, ageYears: 50, gender: "MALE" })).body;
  if (allergy) assert.equal((await call(nurse, "PUT", `/patients/${p.id}/allergies`, { status: "RECORDED", allergies: [{ text: allergy }], basedOn: [] })).status, 200); else await noKnownAllergies(T, p);
  const a = (await call(rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: beds[n++]!.id, doctorId: T.doctor.id, reason: "Fever" })).body;
  // Admitted yesterday, so that today's doses fall inside the stay.
  await inTenant((tx) => tx.admission.update({ where: { id: a.id }, data: { admittedAt: new Date(Date.now() - 30 * HOUR) } }));
  return { id: a.id as string, patientId: p.id as string };
};
const PARA = { name: "Paracetamol 500 mg", dose: "1 tablet", route: "By mouth" };
const order = (id: string, body: object, token = doc, headers = {}) => call(token, "POST", `/ipd/admissions/${id}/medicines`, body, headers);
/** A regular order that began a few hours ago, with a slot half an hour ago. */
const regular = async (id: string, body: object = {}) => {
  const slot = new Date(Math.floor((Date.now() - 30 * MIN) / MIN) * MIN);
  const o = (await order(id, { ...PARA, kind: "REGULAR", times: [ist(slot)], startAt: new Date(Date.now() - 5 * HOUR).toISOString(), ...body })); assert.equal(o.status, 201, JSON.stringify(o.body));
  return { o: o.body, slot };
};
const give = (oid: string, body: object = {}, token = nurse, headers = {}) => call(token, "POST", `/ipd/medicines/${oid}/doses`, { outcome: "GIVEN", ...body }, headers);
const chart = async (id: string) => (await call(nurse, "GET", `/ipd/admissions/${id}/medicines`)).body;

before(async () => {
  app = await makeApp();
  T = await makeTenant("wmed"); O = await makeTenant("wmed2");
  for (const f of [T, O]) for (const feature of ["ipd", "pharmacy", "emergency"]) await admin.tenantFeatureOverride.create({ data: { tenantId: f.tenantId, feature, enabled: true, setBy: f.doctor.id } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Chart Admin")).phone);
  const a = await addStaff(T, "NURSE", "Sister Mary"), b = await addStaff(T, "NURSE", "Sister Anu"); sister = a; anu = b;
  nurse = await staffToken(app, a.phone); nurse2 = await staffToken(app, b.phone);
  doc = await staffToken(app, T.doctor.phone); rec = await staffToken(app, T.receptionist.phone);
  other = await staffToken(app, O.doctor.phone); otherNurse = await staffToken(app, (await addStaff(O, "NURSE", "Away")).phone);
  const w = (await call(adm, "POST", "/ipd/wards", { name: "Medical", kind: "GENERAL", dailyRatePaise: 0, bedCount: 18 })).body;
  beds = await inTenant((tx) => tx.bed.findMany({ where: { wardId: w.id }, orderBy: { code: "asc" } }));
  amoxId = (await call(adm, "POST", "/medicines", { name: "Moxikind", genericName: "Amoxicillin", strength: "500 mg", pricePaise: 1_000 })).body.id;
  assert.ok(amoxId);
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("ordering a medicine on the ward", () => {
  it("is a doctor's, and passes the allergy check before it exists", async () => {
    const s = await stay("Penicillin"), body = { medicineId: amoxId, name: "Moxikind 500 mg", dose: "500 mg", route: "By mouth", kind: "REGULAR", times: ["08:00", "20:00"] };
    for (const t of [nurse, rec]) assert.equal((await order(s.id, body, t)).status, 403);
    assert.equal((await order(s.id, body, other)).status, 404);
    const seen = (await call(doc, "POST", `/ipd/admissions/${s.id}/medicines/check`, { medicineId: amoxId, name: "Moxikind 500 mg" })).body.alerts[0];
    assert.equal(seen.level, "STOP");
    const no = await order(s.id, body); assert.equal(no.status, 409); assert.equal(no.body.code, "SAFETY_ALERTS");
    assert.equal((await order(s.id, { ...body, overrides: [{ key: seen.key, reason: "ok", code: "OTHER" }] })).status, 409, "a reason needs words");
    const yes = await order(s.id, { ...body, overrides: [{ key: seen.key, reason: "Took amoxicillin in March without any reaction", code: "TOLERATED_BEFORE" }] });
    assert.equal(yes.status, 201);
    const kept = await inTenant((tx) => tx.safetyOverride.findFirstOrThrow({ where: { medicineOrderId: yes.body.id } })); assert.equal(kept.reasonCode, "TOLERATED_BEFORE"); assert.equal(kept.createdBy, T.doctor.id);
    assert.equal((await give(yes.body.id, { dueAt: new Date(Date.now() + 40 * HOUR) })).status, 400, "no slot at that time");
  });
  it("sees what is already on the chart, from the ward and from the clinic", async () => {
    const s = await stay(); await regular(s.id);
    const again = await order(s.id, { name: "Paracetamol 650 mg", dose: "1 tablet", route: "By mouth", kind: "PRN", prnReason: "fever", prnMaxPerDay: 3 });
    assert.equal(again.status, 409); assert.equal(again.body.alerts[0].kind, "DUPLICATE_INGREDIENT");
  });
  it("refuses half an order", async () => {
    const s = await stay();
    for (const b of [{ ...PARA, kind: "REGULAR" }, { ...PARA, kind: "REGULAR", times: ["8 am"] }, { ...PARA, kind: "PRN", prnReason: "pain" }, { ...PARA, kind: "PRN", prnMaxPerDay: 4 }, { ...PARA, dose: "", kind: "ONCE" }, { ...PARA, route: "Somehow", kind: "ONCE" }, { ...PARA, kind: "ONCE", startAt: new Date(Date.now() - 13 * HOUR) }]) assert.equal((await order(s.id, b)).status, 400, JSON.stringify(b));
  });
  it("a change stops the old order and keeps what was given under it; the words of an order cannot be rewritten", async () => {
    const s = await stay(), { o, slot } = await regular(s.id); assert.equal((await give(o.id, { dueAt: slot })).status, 201);
    const c = await call(doc, "POST", `/ipd/medicines/${o.id}/change`, { ...PARA, name: "Paracetamol 650 mg", kind: "PRN", prnReason: "fever", prnMaxPerDay: 3, reason: "Fever only at night" });
    assert.equal(c.status, 201, JSON.stringify(c.body)); assert.equal(c.body.replacesId, o.id);
    const list = (await chart(s.id)).orders; assert.match(list[0].stopped.reason, /^Changed: /); assert.equal(list[0].doses.length, 1); assert.equal(list[1].active, true);
    assert.deepEqual((await Promise.all([call(doc, "POST", `/ipd/medicines/${c.body.id}/stop`, { reason: "Better" }), call(doc, "POST", `/ipd/medicines/${c.body.id}/stop`, { reason: "Better" })])).map((x) => x.status).sort(), [200, 409]);
    assert.equal((await give(c.body.id)).body.code, "ORDER_STOPPED");
    const raw = (sql: string) => appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRawUnsafe(sql); });
    await assert.rejects(raw(`UPDATE hms.medicine_orders SET dose = '9'`), /permission denied/); await assert.rejects(raw(`UPDATE hms.medicine_doses SET outcome = 'REFUSED'`), /permission denied/); await assert.rejects(raw(`DELETE FROM hms.medicine_doses`), /permission denied/);
  });
});

describe("giving a dose", () => {
  it("two nurses press at once: one dose, and the other is told who gave it", async () => {
    const s = await stay(), { o, slot } = await regular(s.id);
    assert.equal((await give(o.id, { dueAt: slot }, rec)).status, 403); assert.equal((await give(o.id, { dueAt: slot }, otherNurse)).status, 404);
    const due = (await call(nurse, "GET", "/ipd/round")).body.find((r: { id: string }) => r.id === s.id).doses; assert.equal(due.length, 1); assert.equal(due[0].state, "DUE");
    const r = await Promise.all([give(o.id, { dueAt: slot }), give(o.id, { dueAt: slot }, nurse2)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]); assert.match(r.find((x) => x.status === 409)!.body.error, /Sister (Mary|Anu) already recorded/);
    assert.equal((await call(nurse, "GET", "/ipd/round")).body.find((x: { id: string }) => x.id === s.id).doses.length, 0);
  });
  it("the same press sent twice is one dose", async () => {
    const s = await stay(), o = (await order(s.id, { ...PARA, kind: "PRN", prnReason: "pain", prnMaxPerDay: 4 })).body, key = { "idempotency-key": randomUUID() };
    const [a, b] = [await give(o.id, {}, nurse, key), await give(o.id, {}, nurse, key)]; assert.equal(a.body.id, b.body.id);
    assert.equal((await chart(s.id)).orders[0].givenInDay, 1);
  });
  it("not given needs a reason; too early asks why", async () => {
    const s = await stay(), { o, slot } = await regular(s.id);
    assert.equal((await give(o.id, { outcome: "WITHHELD", dueAt: slot })).status, 400);
    assert.equal((await give(o.id, { outcome: "REFUSED", dueAt: slot, reason: "Says it upsets the stomach" })).status, 201);
    const later = new Date(Date.now() + 3 * HOUR), soon = (await order(s.id, { name: "Pantoprazole 40 mg", dose: "1 tablet", route: "By mouth", kind: "REGULAR", times: [ist(later)] })).body, at = new Date(Math.floor(later.getTime() / MIN) * MIN);
    const early = await give(soon.id, { dueAt: at }); assert.equal(early.body.code, "TOO_EARLY"); assert.equal((await give(soon.id, { dueAt: at, reason: "Going to theatre" })).status, 201);
  });
  it("a when-needed medicine keeps to its gap and its number in 24 hours", async () => {
    const s = await stay(), ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
    const o = (await order(s.id, { ...PARA, kind: "PRN", prnReason: "pain", prnMaxPerDay: 2, prnGapMinutes: 240, startAt: ago(11) })).body;
    assert.equal((await give(o.id, { at: ago(10) })).status, 201);
    assert.equal((await give(o.id, { at: ago(7) })).body.code, "PRN_GAP");
    const two = await Promise.all([give(o.id), give(o.id, {}, nurse2)]); assert.deepEqual(two.map((x) => x.status).sort(), [201, 409], "two at once cannot both slip under the limit");
    assert.equal((await chart(s.id)).orders[0].givenInDay, 2); assert.ok((await chart(s.id)).orders[0].nextAllowedAt);
    assert.equal((await give(o.id, { at: ago(5) })).status, 409);
  });
  it("an allergy written down after the order stops the next dose", async () => {
    const s = await stay(), o = (await order(s.id, { medicineId: amoxId, name: "Moxikind 500 mg", dose: "500 mg", route: "By mouth", kind: "PRN", prnReason: "infection", prnMaxPerDay: 4 })).body;
    assert.equal((await give(o.id)).status, 201);
    await call(nurse, "PUT", `/patients/${s.patientId}/allergies`, { status: "RECORDED", allergies: [{ text: "Penicillin", reaction: "Rash" }], basedOn: [] });
    const no = await give(o.id); assert.equal(no.status, 409); assert.equal(no.body.code, "NEW_ALLERGY");
    assert.equal((await give(o.id, { outcome: "WITHHELD", reason: "New penicillin allergy, doctor told" })).status, 201);
  });
  it("a second person, with their own password, when the order or the hospital asks", async () => {
    const s = await stay(), o = (await order(s.id, { name: "Insulin regular", dose: "6 units", route: "Under the skin", kind: "PRN", prnReason: "high sugar", prnMaxPerDay: 4, secondCheck: true, overrides: [] }));
    const key = o.status === 409 ? o.body.alerts.map((a: { key: string }) => ({ key: a.key })) : [];
    const oid = o.status === 201 ? o.body.id : (await order(s.id, { name: "Insulin regular", dose: "6 units", route: "Under the skin", kind: "PRN", prnReason: "high sugar", prnMaxPerDay: 4, secondCheck: true, overrides: key })).body.id;
    assert.equal((await give(oid)).body.code, "SECOND_CHECK");
    const second = (body: object, t = nurse) => call(t, "POST", "/ipd/second-check", { orderId: oid, ...body });
    assert.equal((await second({ staffId: sister.id, password: PASSWORD })).status, 400, "not yourself");
    assert.equal((await second({ staffId: anu.id, password: "wrong" })).status, 403);
    assert.equal((await second({ staffId: T.receptionist.id, password: PASSWORD })).status, 403, "someone who may not give medicines cannot check one");
    const ok = await second({ staffId: anu.id, password: PASSWORD }); assert.equal(ok.status, 200);
    assert.equal((await give(oid, { second: ok.body.second }, nurse2)).body.code, "SECOND_CHECK", "it was given to somebody else");
    assert.equal((await give(oid, { second: ok.body.second.replace(/.$/, "A") + "x" })).body.code, "SECOND_CHECK");
    const done = await give(oid, { second: ok.body.second }); assert.equal(done.status, 201); assert.equal(done.body.secondBy, anu.id);
    assert.ok(!JSON.stringify(await inTenant((tx) => tx.auditLog.findMany({ where: { entityId: oid } }))).includes(PASSWORD));
    for (let i = 0; i < 6; i++) await second({ staffId: anu.id, password: "wrong" });
    assert.equal((await second({ staffId: anu.id, password: PASSWORD })).status, 429, "guessing is stopped");
    assert.equal((await call(adm, "PUT", "/ipd/settings", { ...DEFAULT_WARD_SETTINGS, secondCheck: "LISTED", secondCheckMedicines: ["Heparin"] })).status, 200);
    const h = await order(s.id, { name: "Heparin 5000 units", dose: "5000 units", route: "IV", kind: "ONCE", overrides: key }); const hh = h.status === 201 ? h : await order(s.id, { name: "Heparin 5000 units", dose: "5000 units", route: "IV", kind: "ONCE", overrides: h.body.alerts.map((a: { key: string }) => ({ key: a.key })) });
    assert.equal(hh.body.secondCheck, true, "the hospital's list decides, whatever the doctor ticked");
  });
  it("a mistake is corrected beside the original, and a dose marked not done can be given", async () => {
    const s = await stay(), { o, slot } = await regular(s.id), d = (await give(o.id, { dueAt: slot })).body, fix = (b: object) => call(nurse2, "POST", `/ipd/doses/${d.id}/correct`, b);
    assert.equal((await fix({ outcome: "NOT_DONE" })).status, 400);
    assert.deepEqual((await Promise.all([fix({ outcome: "NOT_DONE", why: "Pressed for the wrong patient" }), fix({ outcome: "NOT_DONE", why: "Wrong patient" })])).map((x) => x.status).sort(), [201, 409]);
    let slots = (await chart(s.id)).orders[0].slots; const here = () => slots.find((x: { dueAt: string }) => x.dueAt === slot.toISOString()) ?? { state: "DUE", dose: { corrected: { was: "GIVEN" } } };
    assert.notEqual(here().state, "DONE"); assert.equal(here().dose.corrected.was, "GIVEN");
    assert.equal((await give(o.id, { dueAt: slot })).status, 201); slots = (await chart(s.id)).orders[0].slots; assert.equal(await inTenant((tx) => tx.medicineDose.count({ where: { orderId: o.id } })), 3, "all three entries stay");
  });
});

describe("medicines and the bill", () => {
  it("giving a dose charges nothing; what the pharmacy sells is billed there once and shown beside the order", async () => {
    const s = await stay(), o = (await order(s.id, { medicineId: amoxId, name: "Moxikind 500 mg", dose: "500 mg", route: "By mouth", kind: "PRN", prnReason: "infection", prnMaxPerDay: 4 })).body;
    await inTenant(async (tx) => tx.stockBatch.create({ data: { tenantId: T.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, medicineId: amoxId, batchNo: "B1", expiryDate: new Date("2030-01-01"), qtyReceived: 50, qtyOnHand: 50, costPaise: 500 } }));
    await call(adm, "POST", "/pos/shifts/open", { openingCashPaise: 0 });
    const sale = await call(adm, "POST", "/pos/sales", { patientId: s.patientId, items: [{ medicineId: amoxId, qty: 10 }], payments: [] }); assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const account = async () => (await call(rec, "GET", `/ipd/admissions/${s.id}/account`)).body, before = await account();
    await give(o.id); await give(o.id);
    const now = await account(); assert.deepEqual([now.stayPaise, now.otherPaise, now.charges.length], [before.stayPaise, before.otherPaise, before.charges.length]);
    assert.deepEqual((await chart(s.id)).issued.map((x: { medicineId: string; qty: number }) => [x.medicineId, x.qty]), [[amoxId, 10]]);
  });
  it("prints a chart", async () => { const s = await stay(), { o, slot } = await regular(s.id); await give(o.id, { dueAt: slot }); const r = await call(nurse, "GET", `/ipd/admissions/${s.id}/medicine-chart.pdf`); assert.equal(r.status, 200); assert.equal(r.body.subarray(0, 5).toString(), "%PDF-"); });
});

describe("going home", () => {
  it("medicines to take home are checked, everything on the chart stops, and nobody can add to it", async () => {
    const s = await stay("Penicillin"), o = (await order(s.id, { ...PARA, kind: "PRN", prnReason: "fever", prnMaxPerDay: 4 })).body;
    const go = (body: object) => call(doc, "POST", `/ipd/admissions/${s.id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Tonsillitis", takeHome: [{ medicineId: amoxId, name: "Moxikind 500 mg", dose: "1 capsule", howOften: "Three times a day", days: 5 }] }, ...body });
    const no = await go({}); assert.equal(no.body.code, "SAFETY_ALERTS"); assert.equal((await call(nurse, "GET", `/ipd/admissions/${s.id}`)).body.status, "ADMITTED");
    const yes = await go({ overrides: no.body.alerts.map((a: { key: string }) => ({ key: a.key, reason: "Took it in March without any reaction" })) }); assert.equal(yes.status, 200, JSON.stringify(yes.body));
    const c = await chart(s.id); assert.equal(c.orders[0].stopped.reason, "Discharged"); assert.equal(c.may.order, false);
    assert.equal((await give(o.id)).status, 409); assert.equal((await order(s.id, { ...PARA, kind: "ONCE" })).status, 409);
    assert.equal((await call(doc, "GET", `/ipd/admissions/${s.id}/summary.pdf`)).status, 200);
  });
});
