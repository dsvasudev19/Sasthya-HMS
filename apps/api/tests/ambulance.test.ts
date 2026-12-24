import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, base = "", perKm = "";
before(async () => {
  app = await makeApp();
  h = await moduleHospital(app, "ambulance", { boss: "OWNER", doctor: "DOCTOR", nurse: "NURSE", desk: "RECEPTIONIST", tech: "LAB_TECH" });
  const price = async (name: string, pricePaise: number) => (await h.ok("boss", "POST", "/price-list", { name, category: "OTHER", pricePaise, taxCategory: "EXEMPT" })).id as string;
  base = await price("Ambulance call", 150_000); perKm = await price("Ambulance, each km", 2_500);
});
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });
let n = 0;
const vehicle = async () => (await h.ok("boss", "POST", "/ambulance/vehicles", { regNo: `KA 01 AB ${String(++n).padStart(4, "0")}`, kind: "BASIC" })) as { id: string; regNo: string };
const driver = async () => (await h.ok("boss", "POST", "/ambulance/drivers", { fullName: `Driver ${++n}`, phone: "98000 00000" })) as { id: string };
const call = async (o: object = {}) => (await h.ok("desk", "POST", "/ambulance/trips", { purpose: "EMERGENCY", patientLabel: "Man, about 40", callerPhone: "9800000001", condition: "Chest pain", pickup: "12 Lake Road", destination: "Here", toUs: true, ...o })) as { id: string; tripNo: string };
const step = (id: string, s: string, o: object = {}) => h.ok("desk", "POST", `/ambulance/trips/${id}/step`, { step: s, ...o });
const sent = async (o: object = {}) => { const t = await call(o), v = await vehicle(), d = await driver(); await h.ok("desk", "POST", `/ambulance/trips/${t.id}/assign`, { vehicleId: v.id, driverId: d.id }); return { ...t, v, d }; };

describe("calls", () => {
  it("only those who may take them do, and it is off without the module", async () => {
    await h.no(403, "PERMISSION", "tech", "GET", "/ambulance/trips"); await h.no(403, "PERMISSION", "desk", "POST", "/ambulance/vehicles", { regNo: "KA01AA1111", kind: "BASIC" });
    await h.switchTo("ambulance", false); await h.no(403, "DISABLED", "desk", "POST", "/ambulance/trips", {}); await h.switchTo("ambulance", true);
  });
  it("a repeated send of the same call makes one call", async () => {
    const key = randomUUID(), body = { purpose: "TRANSFER", patientLabel: "Replay Person", pickup: "Ward", destination: "City Hospital", toUs: false }, go = () => h.call("desk", "POST", "/ambulance/trips", body, { "idempotency-key": key });
    const [a, b] = [await go(), await go()]; assert.equal(a.body.id, b.body.id); assert.equal(await h.inTenant((tx) => tx.ambulanceTrip.count({ where: { patientLabel: "Replay Person" } })), 1);
  });
  it("a vehicle or driver is on one call at a time, even when two people send it at once", async () => {
    const v = await vehicle(), d = await driver(), d2 = await driver(), [a, b] = [await call(), await call()], go = (id: string, driverId: string) => h.call("desk", "POST", `/ambulance/trips/${id}/assign`, { vehicleId: v.id, driverId });
    const r = await Promise.all([go(a.id, d.id), go(b.id, d2.id)]); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]); assert.equal(r.find((x) => x.status === 409)!.body.code, "BUSY_VEHICLE");
    const lost = r[0]!.status === 409 ? a : b, busy = r[0]!.status === 200 ? d : d2; const v2 = await vehicle();
    await h.no(409, "BUSY_DRIVER", "desk", "POST", `/ambulance/trips/${lost.id}/assign`, { vehicleId: v2.id, driverId: busy.id }); await h.no(409, null, "boss", "PATCH", `/ambulance/vehicles/${v.id}`, { active: false });
  });
  it("papers that ran out are said, and do not stop an emergency", async () => {
    const t = await call(), v = await vehicle(), d = await driver();
    await h.ok("boss", "POST", `/ambulance/vehicles/${v.id}/documents`, { kind: "INSURANCE", expiresOn: day(-3) });
    assert.match((await h.ok("desk", "POST", `/ambulance/trips/${t.id}/assign`, { vehicleId: v.id, driverId: d.id })).warnings[0], /insurance ran out/);
    assert.ok((await h.ok("boss", "GET", "/inbox")).alerts.some((a: { key: string; severity: string }) => a.key === "ambulance-papers" && a.severity === "critical"));
    await h.ok("boss", "POST", `/ambulance/vehicles/${v.id}/documents`, { kind: "INSURANCE", expiresOn: day(200) }); const papers = (await h.ok("desk", "GET", "/ambulance/setup")).vehicles.find((x: { id: string }) => x.id === v.id).papers; assert.deepEqual(papers.map((p: { state: string }) => p.state), ["OK"]);
  });
  it("steps go forward only and the distance comes from the readings", async () => {
    const free = await call(); await h.no(409, null, "desk", "POST", `/ambulance/trips/${free.id}/step`, { step: "STARTED" });
    const t = await sent(); await step(t.id, "STARTED", { km: 1000 }); await step(t.id, "REACHED"); await h.no(409, null, "desk", "POST", `/ambulance/trips/${t.id}/step`, { step: "STARTED" });
    await h.no(400, /cannot be lower/, "desk", "POST", `/ambulance/trips/${t.id}/step`, { step: "ARRIVED", km: 990 }); assert.equal((await step(t.id, "ARRIVED", { km: 1018 })).distanceKm, 18); await h.no(409, null, "desk", "POST", `/ambulance/trips/${t.id}/cancel`, { reason: "Too late" });
    const u = await sent(); await h.no(400, /distance instead/, "desk", "POST", `/ambulance/trips/${u.id}/step`, { step: "ARRIVED", km: 5 }); assert.equal((await step(u.id, "ARRIVED", { distanceKm: 7 })).distanceKm, 7);
    await step(t.id, "CLOSED"); await h.ok("desk", "POST", `/ambulance/trips/${(await sent()).id}/cancel`, { reason: "Patient went by car" }); assert.ok(!(await h.ok("desk", "GET", "/ambulance/setup")).vehicles.find((x: { id: string }) => x.id === t.v.id).onTrip);
  });
});
describe("the emergency department", () => {
  it("is told before the ambulance is there, and registers the arrival once", async () => {
    const t = await sent(); await step(t.id, "STARTED"); const alert = { triage: 1, note: "Unconscious, on oxygen", expectedAt: new Date(Date.now() + 12 * 60_000).toISOString() };
    await h.no(403, "PERMISSION", "tech", "POST", `/ambulance/trips/${t.id}/alert`, alert); await h.no(400, null, "desk", "POST", `/ambulance/trips/${t.id}/alert`, { ...alert, expectedAt: day(-1) }); await h.ok("desk", "POST", `/ambulance/trips/${t.id}/alert`, alert);
    assert.equal((await h.ok("nurse", "GET", "/ambulance/incoming"))[0].note, alert.note); assert.ok((await h.ok("doctor", "GET", "/inbox")).alerts.some((a: { key: string }) => a.key === "ambulance-incoming"));
    const both = await Promise.all([1, 2].map(() => h.call("nurse", "POST", `/ambulance/trips/${t.id}/arrival`, {}))); assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    const v = both.find((r) => r.status === 201)!.body; assert.deepEqual([v.triage, v.arrivalMode, v.complaint], [1, "AMBULANCE", alert.note]); assert.match(JSON.stringify(await h.ok("doctor", "GET", "/er/board")), new RegExp(v.id));
    assert.deepEqual((await h.ok("nurse", "GET", "/ambulance/incoming")).filter((x: { id: string }) => x.id === t.id), []); assert.equal((await h.ok("desk", "GET", `/ambulance/trips/${t.id}`)).status, "ARRIVED");
  });
  it("a call to another hospital does not alert ours", async () => { const t = await call({ toUs: false, destination: "City Hospital" }); await h.no(409, null, "desk", "POST", `/ambulance/trips/${t.id}/alert`, { triage: 2, note: "Stroke", expectedAt: new Date(Date.now() + 60_000).toISOString() }); });
});
describe("charges", () => {
  it("need a price and a distance, count only the kilometres above those included, and are made once", async () => {
    const p = await h.ok("desk", "POST", "/patients", { fullName: "Paying Person" }), t = await sent({ patientId: p.id });
    await h.no(409, null, "desk", "POST", `/ambulance/trips/${t.id}/bill`); await step(t.id, "ARRIVED"); await h.no(409, "NO_PRICE", "desk", "POST", `/ambulance/trips/${t.id}/bill`);
    await h.ok("boss", "PUT", "/ambulance/charges", { baseFeeItemId: base, includedKm: 10, perKmFeeItemId: perKm }); await h.no(409, "DISTANCE", "desk", "POST", `/ambulance/trips/${t.id}/bill`); await step(t.id, "CLOSED", { distanceKm: 26 });
    const both = await Promise.all([1, 2].map(() => h.call("desk", "POST", `/ambulance/trips/${t.id}/bill`))); assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    const r = both.find((x) => x.status === 201)!.body; assert.deepEqual([r.where, r.amountPaise], ["BILL", 150_000 + 16 * 2_500]); assert.equal((await h.ok("desk", "GET", `/invoices/${r.invoiceId}`)).totalPaise, 190_000);
    await h.no(409, null, "desk", "POST", `/ambulance/trips/${t.id}/no-charge`, { reason: "Changed my mind" });
  });
  it("go on the emergency visit when there is one, and can be waived with a reason", async () => {
    const p = await h.ok("desk", "POST", "/patients", { fullName: "Emergency Person" }), t = await sent({ patientId: p.id }); await step(t.id, "ARRIVED", { distanceKm: 4 }); const v = await h.ok("nurse", "POST", `/ambulance/trips/${t.id}/arrival`, { triage: 3, complaint: "Fall" });
    const r = await h.ok("desk", "POST", `/ambulance/trips/${t.id}/bill`); assert.deepEqual([r.where, r.amountPaise], ["ER", 150_000]); assert.equal(await h.inTenant((tx) => tx.careCharge.count({ where: { erVisitId: v.id } })), 1);
    const u = await sent(); await step(u.id, "CLOSED"); assert.equal((await h.ok("desk", "POST", `/ambulance/trips/${u.id}/no-charge`, { reason: "Free service day" })).billStatus, "NO_CHARGE");
  });
});
