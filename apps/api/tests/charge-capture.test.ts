import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, rec = "", adm = "", doc = "", nurse = "", tech = "", acc = "", ward = "";
const fee: Record<string, string> = {};
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
let n = 0;
const reg = async (fullName = `Charge ${String.fromCharCode(65 + (n % 26))}${++n}`) => (await call(rec, "POST", "/patients", { fullName, notDuplicate: true })).body.id as string;
const arrive = async (o: object) => { const v = (await call(rec, "POST", "/er/visits", { complaint: "Fever", triage: 3, ...o })).body; assert.equal((await call(doc, "POST", `/er/visits/${v.id}/act`, { action: "see" })).status, 200); return v.id as string; };
const act = (id: string, body: object, token = doc) => call(token, "POST", `/er/visits/${id}/act`, body);
const admit = async (patientId: string) => { const bedId = (await inTenant((tx) => tx.bed.create({ data: { tenantId: T.tenantId, wardId: ward, code: `C-${++n}` } }))).id; const r = await call(rec, "POST", "/ipd/admissions", { patientId, bedId, doctorId: T.doctor.id, reason: "Fever" }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.id as string; };
const bills = (source: "ER" | "OT" | "CONSULTATION" | "LAB" | "IPD", patientId?: string) => inTenant((tx) => tx.invoice.findMany({ where: { source, ...(patientId ? { patientId } : {}) }, include: { lines: true }, orderBy: { createdAt: "asc" } }));
const waiting = async (type: string) => ((await call(acc, "GET", "/billing/unbilled")).body.items as { type: string; id: string; pendingPaise: number }[]).filter((i) => i.type === type).map((i) => i.id);

before(async () => {
  app = await makeApp(); T = await makeTenant("charge");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Charge Admin")).phone); nurse = await staffToken(app, (await addStaff(T, "NURSE", "Charge Nurse")).phone);
  tech = await staffToken(app, (await addStaff(T, "LAB_TECH", "Charge Tech")).phone); acc = await staffToken(app, (await addStaff(T, "ADMIN", "Charge Accounts")).phone);
  ward = (await inTenant(async (tx) => tx.ward.create({ data: { tenantId: T.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, name: "Ward", kind: "GENERAL", dailyRatePaise: 100_000 } }))).id;
  for (const f of (await call(adm, "GET", "/price-list")).body.items) fee[f.code] = f.id;
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("price list", () => {
  it("a new hospital starts with the usual items and no invented prices for them", async () => {
    const items = (await call(acc, "GET", "/price-list")).body.items as { code: string; pricePaise: number; category: string }[];
    assert.deepEqual(items.filter((i) => i.category !== "CONSULTATION").map((i) => [i.code, i.pricePaise]).sort(), ["ER_CONSULT", "ER_REGISTRATION", "IPD_VISIT", "OT_ANAESTHESIA", "OT_SURGEON", "OT_THEATRE"].map((c) => [c, 0]));
    const v = await arrive({ patientLabel: "Unpriced" }), r = await call(nurse, "POST", `/er/visits/${v}/charges`, { items: [{ feeItemId: fee.ER_CONSULT }] });
    assert.deepEqual([r.status, r.body.code], [409, "NO_PRICE"]); assert.equal((await act(v, { action: "discharge", noChargeReason: "Prices not set yet" })).status, 200);
  });
  it("is changed by those who may, with a trail, and never deleted", async () => {
    for (const t of [rec, doc, nurse]) assert.equal((await call(t, "POST", "/price-list", { name: "Dressing", category: "PROCEDURE", pricePaise: 15_000 })).status, 403);
    const d = await call(adm, "POST", "/price-list", { name: "Dressing", category: "PROCEDURE", pricePaise: 15_000 }); assert.equal(d.status, 201); fee.DRESSING = d.body.id; assert.equal(d.body.code, "S_DRESSING");
    assert.equal((await call(adm, "POST", "/price-list", { name: " dressing", category: "PROCEDURE", pricePaise: 1 })).status, 409);
    assert.equal((await call(adm, "POST", "/price-list", { name: "X-ray", category: "PROCEDURE", pricePaise: -1 })).status, 400);
    for (const [code, pricePaise] of [["ER_REGISTRATION", 10_000], ["ER_CONSULT", 50_000], ["OT_THEATRE", 1_000_000], ["OT_SURGEON", 2_000_000], ["IPD_VISIT", 40_000]] as const) assert.equal((await call(adm, "PATCH", `/price-list/${fee[code]}`, { pricePaise })).status, 200);
    assert.equal((await call(adm, "PATCH", `/price-list/${fee.CONSULT_TELE}`, { active: false })).status, 409, "every visit needs its fee");
    const plaster = (await call(adm, "POST", "/price-list", { name: "Plaster", category: "PROCEDURE", pricePaise: 90_000 })).body.id; await call(adm, "PATCH", `/price-list/${plaster}`, { active: false });
    assert.ok(!(await call(nurse, "GET", "/charge-items")).body.some((i: { id: string }) => i.id === plaster));
    const log = await inTenant((tx) => tx.auditLog.findFirstOrThrow({ where: { action: "fee.update", entityId: fee.ER_CONSULT } })); assert.deepEqual([(log.meta as { before: { pricePaise: number }; after: { pricePaise: number } }).before.pricePaise, (log.meta as { after: { pricePaise: number } }).after.pricePaise], [0, 50_000]);
  });
});

describe("emergency", () => {
  it("going home raises one bill with registration, the doctor and what was done", async () => {
    const p = await reg(), v = await arrive({ patientId: p });
    assert.equal((await call(nurse, "POST", `/er/visits/${v}/charges`, { items: [{ feeItemId: fee.DRESSING, quantity: 2 }] })).status, 201);
    assert.equal((await act(v, { action: "discharge" })).status, 200);
    const [b, ...more] = await bills("ER", p); assert.equal(more.length, 0); assert.equal(b!.totalPaise, 90_000); assert.equal(b!.status, "UNPAID");
    assert.deepEqual(b!.lines.map((l) => l.description).sort(), ["Dressing", "Emergency doctor consultation", "Emergency registration"]);
    assert.equal((await call(rec, "POST", `/er/visits/${v}/bill`, {})).body.code, "NOTHING_TO_BILL"); assert.ok(!(await waiting("ER")).includes(v));
  });
  it("one price of the hospital's, unless someone who bills says otherwise", async () => {
    const v = await arrive({ patientLabel: "Own price" });
    for (const items of [[{ feeItemId: fee.DRESSING, unitPaise: 1 }], [{ description: "Something else", unitPaise: 500 }]]) assert.equal((await call(nurse, "POST", `/er/visits/${v}/charges`, { items })).status, 403);
    assert.equal((await call(rec, "POST", `/er/visits/${v}/charges`, { items: [{ description: "Neck collar", unitPaise: 30_000 }] })).status, 201);
    const c = (await call(nurse, "GET", `/er/visits/${v}/charges`)).body.charges[0]; assert.equal((await call(nurse, "PATCH", `/er/visits/${v}/charges/${c.id}`, { quantity: 2 })).body.pendingPaise, 60_000);
    assert.equal((await act(v, { action: "discharge" })).status, 200); const b = (await bills("ER")).at(-1)!; assert.deepEqual([b.patientId, b.customerName, b.totalPaise], [null, "Own price", 120_000], "an unidentified patient still gets a bill");
    assert.equal((await call(nurse, "PATCH", `/er/visits/${v}/charges/${c.id}`, { quantity: 1 })).status, 409, "what is billed is billed");
  });
  it("no charge needs a reason, and giving up charges already noted needs the right to waive them", async () => {
    const free = await arrive({ patientLabel: "Free" }); assert.equal((await act(free, { action: "discharge", noChargeReason: "ok" })).status, 400);
    assert.equal((await act(free, { action: "discharge", noChargeReason: "Police case, no fee" })).status, 200); assert.ok(!(await waiting("ER")).includes(free));
    const noted = await arrive({ patientLabel: "Noted" }); await call(nurse, "POST", `/er/visits/${noted}/charges`, { items: [{ feeItemId: fee.DRESSING }] });
    assert.equal((await act(noted, { action: "discharge", noChargeReason: "Friend of mine" })).status, 403); assert.equal((await call(doc, "GET", `/er/visits/${noted}`)).body.status, "IN_TREATMENT", "nothing half done");
  });
  it("is never held up: a death or a referral closes the visit, and what was not billed waits on the list", async () => {
    const v = await arrive({ patientLabel: "Died" }); await call(nurse, "POST", `/er/visits/${v}/charges`, { items: [{ feeItemId: fee.DRESSING }] });
    assert.equal((await act(v, { action: "death" })).status, 200); assert.ok((await waiting("ER")).includes(v));
    for (const f of ["ER_REGISTRATION", "ER_CONSULT"]) await call(adm, "PATCH", `/price-list/${fee[f]}`, { active: false });
    const w = await arrive({ patientLabel: "Sent on" }); assert.equal((await act(w, { action: "discharge" })).body.code, "CHARGE_DECISION"); assert.equal((await act(w, { action: "refer" })).status, 200); assert.ok((await waiting("ER")).includes(w));
    for (const f of ["ER_REGISTRATION", "ER_CONSULT"]) await call(adm, "PATCH", `/price-list/${fee[f]}`, { active: true });
    const r = await Promise.all([call(rec, "POST", `/billing/unbilled/ER/${v}/bill`, { payment: { method: "CASH" } }), call(acc, "POST", `/billing/unbilled/ER/${v}/bill`, {})]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409], "two desks, one bill"); assert.ok(!(await waiting("ER")).includes(v));
  });
  it("goes with the patient to the ward when they are admitted", async () => {
    const p = await reg(), v = await arrive({ patientId: p }); await call(nurse, "POST", `/er/visits/${v}/charges`, { items: [{ feeItemId: fee.DRESSING }] });
    const a = await admit(p); assert.equal((await act(v, { action: "admit", admissionId: a }, rec)).status, 200); assert.equal((await bills("ER", p)).length, 0);
    const c = (await call(nurse, "GET", `/ipd/admissions/${a}/charges`)).body; assert.equal(c.pendingPaise, 75_000); assert.ok(c.charges.every((x: { sourceType: string }) => x.sourceType === "ER")); assert.ok(!(await waiting("ER")).includes(v));
    assert.equal((await call(nurse, "POST", `/er/visits/${v}/charges`, { items: [{ feeItemId: fee.DRESSING }] })).status, 201, "something remembered later follows"); assert.equal((await call(nurse, "GET", `/ipd/admissions/${a}/charges`)).body.pendingPaise, 90_000);
  });
});

describe("theatre", () => {
  let hour = 0;
  const operate = async (patientId: string, body: object) => {
    const theatreId = (await inTenant((tx) => tx.theatre.findFirst()))?.id ?? (await call(adm, "POST", "/ot/theatres", { name: "OT 1" })).body.id;
    const start = new Date(Date.now() + ++hour * 3_600_000), s = (await call(adm, "POST", "/ot/surgeries", { theatreId, patientId, procedure: "Appendix", surgeonId: T.doctor.id, start, end: new Date(start.getTime() + 1_800_000) })).body.id as string;
    await call(adm, "POST", `/ot/surgeries/${s}/act`, { action: "start", checklistReason: "Emergency" }); assert.equal((await call(adm, "POST", `/ot/surgeries/${s}/act`, { action: "complete", outcome: "Fine", ...body })).status, 200); return s;
  };
  it("an inpatient's operation goes on the stay, a day-care one on a bill", async () => {
    const items = [{ feeItemId: fee.OT_THEATRE }, { feeItemId: fee.OT_SURGEON }], p = await reg(), a = await admit(p);
    await operate(p, { charges: items }); assert.equal((await bills("OT", p)).length, 0); assert.equal((await call(nurse, "GET", `/ipd/admissions/${a}/charges`)).body.pendingPaise, 3_000_000);
    const q = await reg(); await operate(q, { charges: items }); assert.equal((await bills("OT", q))[0]!.totalPaise, 3_000_000);
  });
  it("an operation finished without charges is not forgotten", async () => {
    const p = await reg(), s = await operate(p, {}); assert.ok((await waiting("OT")).includes(s));
    assert.equal((await call(rec, "POST", `/billing/unbilled/OT/${s}/bill`, {})).body.code, "NOTHING_TO_BILL");
    assert.equal((await call(rec, "POST", `/billing/unbilled/OT/${s}/bill`, { items: [{ feeItemId: fee.OT_SURGEON }] })).status, 201); assert.ok(!(await waiting("OT")).includes(s));
    const t = await operate(p, { noChargeReason: "Correction of an earlier operation" }); assert.ok(!(await waiting("OT")).includes(t));
  });
});

describe("video visits", () => {
  const book = async (p: string) => (await call(rec, "POST", "/appointments", { patientId: p, doctorId: T.doctor.id, channel: "TELE", scheduledAt: new Date(Date.now() + 60_000 * ++n).toISOString() })).body.id as string;
  it("are billed when the doctor starts, or at booking if the hospital prefers", async () => {
    const p = await reg(), a = await book(p); assert.equal((await bills("CONSULTATION", p)).length, 0);
    for (let i = 0; i < 2; i++) assert.equal((await call(doc, "POST", `/appointments/${a}/tele/start`)).status, 200);
    assert.equal((await bills("CONSULTATION", p))[0]!.totalPaise, 15_000); assert.equal((await bills("CONSULTATION", p)).length, 1);
    assert.equal((await call(rec, "PUT", "/settings/charging", { teleBillAt: "BOOKING" })).status, 403); assert.equal((await call(adm, "PUT", "/settings/charging", { teleBillAt: "BOOKING" })).status, 200);
    const q = await reg(), b = await book(q); assert.equal((await bills("CONSULTATION", q)).length, 1); await call(doc, "POST", `/appointments/${b}/tele/start`); assert.equal((await bills("CONSULTATION", q)).length, 1, "once");
    const r = await reg(), c = await book(r); await call(rec, "PATCH", `/appointments/${c}`, { status: "CANCELLED" }); assert.equal((await bills("CONSULTATION", r))[0]!.status, "VOID", "a call that never happened is not owed");
    await call(adm, "PUT", "/settings/charging", { teleBillAt: "START" });
  });
  it("use the health card's free visits like any other", async () => {
    const p = await reg(); await call(rec, "POST", "/cards", { planId: (await call(rec, "GET", "/card-plans")).body[0].id, ownerPatientId: p, paymentMethod: "CASH" });
    const a = await book(p); await call(doc, "POST", `/appointments/${a}/tele/start`); const row = await inTenant((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a } })); const b = (await bills("CONSULTATION", p))[0]!;
    assert.deepEqual([row.feeWaived, b.totalPaise], [true, 0]);
  });
});

describe("a stay's running charges", () => {
  it("are added as they happen, once for each press of Save, and waived only by those who may", async () => {
    const a = await admit(await reg()), requestId = randomUUID(), url = `/ipd/admissions/${a}/charges`, body = { items: [{ feeItemId: fee.IPD_VISIT }, { feeItemId: fee.DRESSING, quantity: 3 }], requestId };
    const two = await Promise.all([call(nurse, "POST", url, body), call(nurse, "POST", url, body)]); assert.deepEqual(two.map((r) => r.status), [201, 201]);
    let c = (await call(nurse, "GET", url)).body; assert.deepEqual([c.charges.length, c.pendingPaise, c.totalSoFarPaise, c.charges[0].byName], [2, 85_000, 185_000, "Charge Nurse"]);
    assert.equal((await call(nurse, "POST", url, body)).body.charges.length, 2); assert.equal((await call(nurse, "POST", url, { items: [{ feeItemId: fee.IPD_VISIT }] })).body.charges.length, 3, "a second visit is a second charge");
    const w = `${url}/${c.charges[0].id}/waive`; for (const t of [nurse, rec]) assert.equal((await call(t, "POST", w, { reason: "Asked nicely" })).status, 403);
    c = (await call(adm, "POST", w, { reason: "Entered twice" })).body; assert.equal(c.charges.find((x: { status: string }) => x.status === "WAIVED").reason, "Entered twice"); assert.equal((await call(adm, "POST", w, { reason: "Entered twice" })).status, 409);
  });
  it("include lab tests done during the stay, until the test is cancelled", async () => {
    const p = await reg(), a = await admit(p), t = (await call(tech, "GET", "/lab/tests")).body[0]; const o = (await call(tech, "POST", "/lab/orders", { patientId: p, testIds: [t.id] })).body; assert.ok(o.id, JSON.stringify(o));
    assert.equal(o.invoice ?? null, null); assert.equal((await bills("LAB", p)).length, 0); assert.equal((await call(nurse, "GET", `/ipd/admissions/${a}/charges`)).body.pendingPaise, t.pricePaise); assert.ok(!(await waiting("LAB")).includes(o.id));
    const x = await call(tech, "POST", `/lab/orders/${o.id}/cancel`, { reason: "Not needed" }); assert.equal(x.status, 200, JSON.stringify(x.body)); assert.equal((await call(nurse, "GET", `/ipd/admissions/${a}/charges`)).body.pendingPaise, 0);
  });
  it("left over after the patient went home are still billed, once", async () => {
    const p = await reg(), a = await admit(p); await call(nurse, "POST", `/ipd/admissions/${a}/charges`, { items: [{ feeItemId: fee.DRESSING }] });
    await inTenant((tx) => tx.admission.update({ where: { id: a }, data: { status: "DISCHARGED", dischargedAt: new Date(), dischargeType: "RECOVERED", billStatus: "NOTHING_TO_BILL" } }));
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${a}/charges`, { items: [{ feeItemId: fee.DRESSING }] })).status, 409); assert.ok((await waiting("IPD")).includes(a));
    const r = await Promise.all([1, 2].map(() => call(rec, "POST", `/billing/unbilled/IPD/${a}/bill`, {}))); assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]); assert.equal((await bills("IPD", p)).length, 1);
  });
});

describe("care given, not billed", () => {
  it("shows a visit that reached a doctor without a bill, and lets it be billed or settled with a reason", async () => {
    const seen = async () => { const a = (await call(rec, "POST", "/appointments", { patientId: await reg(), doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + 60_000 * ++n).toISOString() })).body.id as string; await inTenant((tx) => tx.appointment.update({ where: { id: a }, data: { status: "COMPLETED", scheduledAt: new Date(Date.now() - 60_000) } })); return a; };
    const a = await seen(), b = await seen(); assert.deepEqual((await waiting("CONSULTATION")).sort(), [a, b].sort());
    for (const t of [nurse, tech]) assert.equal((await call(t, "GET", "/billing/unbilled")).status, 403);
    assert.equal((await call(rec, "POST", `/billing/unbilled/CONSULTATION/${a}/bill`, {})).body.totalPaise, 20_000);
    assert.equal((await call(rec, "POST", `/billing/unbilled/CONSULTATION/${b}/no-charge`, {})).status, 400); assert.equal((await call(rec, "POST", `/billing/unbilled/CONSULTATION/${b}/no-charge`, { reason: "Follow-up within the week" })).status, 200);
    assert.deepEqual(await waiting("CONSULTATION"), []); assert.equal((await call(rec, "POST", `/billing/unbilled/CONSULTATION/${b}/bill`, {})).body.code, "SETTLED");
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "charge.none", entityId: b } })), 1);
  });
});
