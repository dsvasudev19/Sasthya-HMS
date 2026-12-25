import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { admin, appDb, cleanupTenant } from "./helpers";
import { day, plantHospital } from "./plantKit";

let h: Awaited<ReturnType<typeof plantHospital>>, machine = "", theatre = "";
before(async () => { h = await plantHospital("cssd"); machine = (await h.ok(h.cssd.token, "POST", "/cssd/sterilisers", { name: "Autoclave 1", method: "STEAM" })).id; theatre = await h.theatre("OT 1"); });
after(async () => { await cleanupTenant(h.T); await h.app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

type Made = { id: string; setNo: string };
const set = (name: string, shelfLifeDays = 30): Promise<Made> => h.ok(h.cssd.token, "POST", "/cssd/sets", { name, department: "Theatre", contents: [{ name: "Artery forceps", quantity: 6 }], shelfLifeDays });
const load = (sets: Made[], o: object = {}) => h.ok(h.cssd.token, "POST", "/cssd/cycles", { steriliserId: machine, setIds: sets.map((s) => s.id), program: "134 porous", temperatureC: 134.5, exposureMinutes: 4, ...o });
const results = (id: string, b: object) => h.call(h.cssd.token, "POST", `/cssd/cycles/${id}/results`, b);
const release = (id: string, b: object = {}) => h.call(h.cssd.token, "POST", `/cssd/cycles/${id}/release`, b);
const issue = (code: string) => h.call(h.cssd.token, "POST", "/cssd/issues", { code, toKind: "THEATRE", toName: "OT 1", receivedBy: "Sister" });
const statusOf = async (s: Made) => (await h.ok(h.cssd.token, "GET", `/cssd/sets/${s.id}`)).status;
const sterile = async (name: string, shelf = 30) => { const s = await set(name, shelf), c = await load([s]); await results(c.id, { chemical: "PASS" }); assert.equal((await release(c.id)).status, 200); return { s, c }; };

describe("a load", () => {
  it("cannot be used until its indicator is read and somebody releases it", async () => {
    const s = await set("General set"), c = await load([s]);
    assert.deepEqual([c.status, c.temperatureC, c.packs[0].sterileUntil], ["RUNNING", 134.5, day(30)]);
    assert.equal((await issue(s.setNo)).body.code, "SET_NOT_RELEASED");
    assert.equal((await release(c.id)).status, 409, "the chemical indicator comes first");
    await results(c.id, { chemical: "PASS" });
    assert.equal((await issue(s.setNo)).status, 409, "a good strip is not a release");
    assert.equal((await release(c.id)).status, 200);
    assert.equal((await release(c.id)).status, 409);
    assert.equal((await issue(` ${s.setNo.toLowerCase()} `)).status, 201);
    assert.equal((await issue(s.setNo)).status, 409, "it is out");
    assert.equal((await h.call(h.cssd.token, "POST", "/cssd/cycles", { steriliserId: machine, setIds: [s.id] })).status, 409, "nor can it be loaded while it is out");
    await assert.rejects(h.raw((tx) => tx.sterileCycle.update({ where: { id: c.id }, data: { chemical: "PENDING" } })), /release_chk/, "the database holds the rule too");
  });

  it("with a biological indicator waits for it, or is released early with a reason", async () => {
    const s = await set("Implant set"), c = await load([s], { biologicalUsed: true, biologicalLot: "BI-1" });
    await results(c.id, { chemical: "PASS" });
    assert.equal((await release(c.id)).body.code, "BIOLOGICAL_PENDING");
    const r = await release(c.id, { earlyReason: "Emergency fracture, no other set" });
    assert.deepEqual([r.status, r.body.earlyReason], [200, "Emergency fracture, no other set"]);
    assert.equal((await h.ok(h.cssd.token, "GET", "/cssd/overview")).awaitingBiological, 1);
    assert.equal((await results(c.id, { temperatureC: 121 })).status, 409, "the readings of a released load are closed");
    assert.equal((await results(c.id, { biological: "PASS" })).body.biological, "PASS");
    assert.equal((await results(c.id, { biological: "FAIL" })).status, 409, "a result is not changed afterwards");
  });

  it("one set is in one load, however many people press the button", async () => {
    const s = await set("Shared set");
    const r = await Promise.all([1, 2, 3].map(() => h.call(h.cssd.token, "POST", "/cssd/cycles", { steriliserId: machine, setIds: [s.id] })));
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
    assert.equal(await h.raw((tx) => tx.sterilePack.count({ where: { setId: s.id } })), 1, "a refused load leaves nothing behind");
  });

  it("is not started in a steriliser that the equipment register says is out of order", async () => {
    const a = await h.ok(h.eng.token, "POST", "/equipment/assets", { name: "ETO machine", category: "STERILISER" });
    const m = await h.ok(h.cssd.token, "POST", "/cssd/sterilisers", { name: "ETO", method: "ETO", assetId: a.id });
    await h.ok(h.cssd.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Gas leak", unusable: true });
    const s = await set("Scope");
    assert.equal((await h.call(h.cssd.token, "POST", "/cssd/cycles", { steriliserId: m.id, setIds: [s.id] })).body.code, "EQUIPMENT_DOWN");
  });
});

describe("a set on an operation", () => {
  it("is refused past its date unless the reason is written down, and one recalled is always refused", async () => {
    const { s } = await sterile("Short life", 1), op = await h.surgery(theatre);
    await h.raw((tx) => tx.sterilePack.updateMany({ where: { setId: s.id }, data: { sterileUntil: new Date(`${day(-1)}T00:00:00Z`) } }));
    assert.equal((await h.ok(h.cssd.token, "GET", "/cssd/sets?status=EXPIRED")).length, 1);
    assert.equal((await issue(s.setNo)).body.code, "SET_EXPIRED");
    const use = (b: object) => h.call(h.nurse.token, "POST", `/cssd/surgeries/${op.id}/sets`, b);
    assert.equal((await use({ code: s.setNo })).body.code, "SET_EXPIRED");
    const r = await use({ code: s.setNo, warning: "Bleeding, only set in the house" });
    assert.equal(r.status, 201); assert.match(r.body.sets[0].warning, /was sterile until .*only set in the house/);
    assert.equal((await use({ code: s.setNo })).status, 409, "once is enough");
    const { s: bad, c } = await sterile("Recalled one"); await h.ok(h.cssd.token, "POST", `/cssd/cycles/${c.id}/recall`, { reason: "Wet packs found" });
    assert.equal((await use({ code: bad.setNo, warning: "No other set" })).body.code, "SET_RECALLED");
    const { s: twice } = await sterile("Used twice"), op2 = await h.surgery(theatre);
    await use({ code: twice.setNo });
    assert.equal((await h.call(h.nurse.token, "POST", `/cssd/surgeries/${op2.id}/sets`, { code: twice.setNo })).body.code, "SET_USED", "not opened for two patients");
  });

  it("a biological failure after an early release finds every operation, and brings the rest back", async () => {
    const used = await set("Ortho set"), shelf = await set("Shelf set"), ward = await set("Dressing tray");
    const c = await load([used, shelf, ward], { biologicalUsed: true });
    await results(c.id, { chemical: "PASS" }); await release(c.id, { earlyReason: "Trauma list" });
    const op = await h.surgery(theatre, "Meena Shah");
    assert.equal((await issue(used.setNo)).status, 201);
    await h.ok(h.nurse.token, "POST", `/cssd/surgeries/${op.id}/sets`, { code: used.setNo });
    await h.ok(h.cssd.token, "POST", "/cssd/issues", { code: ward.setNo, toKind: "WARD", toName: "Ward 3" });
    const outIssue = (await h.ok(h.cssd.token, "GET", "/cssd/issues")).find((i: { set: Made }) => i.set.id === used.id);
    await h.ok(h.cssd.token, "POST", `/cssd/issues/${outIssue.id}/return`, { state: "COMPLETE" });
    // The set has even been through another load since. The operation it was used in still has to be found.
    const c2 = await load([used]); await results(c2.id, { chemical: "PASS" }); await release(c2.id);
    const r = (await results(c.id, { biological: "FAIL" })).body;
    assert.deepEqual([r.status, r.affected.length], ["FAILED", 2]);
    const hit = r.affected.find((a: { surgery: unknown }) => a.surgery);
    assert.deepEqual([hit.surgery.id, hit.surgery.patient.patientNo, hit.surgery.patient.fullName], [op.id, op.patient.patientNo, null], "the technician sees the number, not the name");
    assert.equal((await h.ok(h.boss.token, "GET", `/cssd/cycles/${c.id}`)).affected.find((a: { surgery: unknown }) => a.surgery).surgery.patient.fullName, op.patient.fullName);
    assert.deepEqual([await statusOf(used), await statusOf(shelf), await statusOf(ward)], ["STERILE", "RECALLED", "ISSUED"], "the new load is good, the shelf is quarantined, the ward has to send it back");
    assert.equal(await h.raw((tx) => tx.task.count({ where: { title: { startsWith: `Recall ${c.cycleNo}` } } })), 1);
    assert.equal((await h.ok(h.nurse.token, "GET", `/cssd/surgeries/${op.id}`)).sets[0].recalled, true, "and the operation says so");
    const back = (await h.ok(h.cssd.token, "GET", "/cssd/issues")).find((i: { set: Made }) => i.set.id === ward.id);
    assert.equal((await h.call(h.cssd.token, "POST", `/cssd/issues/${back.id}/return`, { state: "MISSING" })).status, 400, "say what is missing");
    await h.ok(h.cssd.token, "POST", `/cssd/issues/${back.id}/return`, { state: "MISSING", note: "One towel clip" });
    assert.equal(await statusOf(ward), "TO_PROCESS");
  });
});

describe("consumables and implants", () => {
  it("records an implant with its lot, charges it once at the list price, and traces the lot to the patient", async () => {
    const op = await h.surgery(theatre, "Kiran Das"), fee = await h.ok(h.boss.token, "POST", "/price-list", { name: "Locking plate", category: "CONSUMABLE", pricePaise: 12_000_00 });
    const add = (b: object, headers = {}) => h.call(h.nurse.token, "POST", `/cssd/surgeries/${op.id}/items`, b, headers);
    const plate = { kind: "IMPLANT", name: "Locking plate 6 hole", maker: "OrthoCo", lotNo: "LP-2291", udi: "(01)08901234567890(10)LP-2291", expiresOn: day(400), site: "Left radius", feeItemId: fee.id };
    assert.equal((await add(plate)).status, 409, "not before the operation starts");
    await h.ok(h.doctor, "POST", `/ot/surgeries/${op.id}/act`, { action: "start", checklistReason: "Not what this test is about" });
    assert.equal((await add({ ...plate, lotNo: "" })).status, 400, "an implant without a lot or serial number cannot be traced");
    assert.equal((await add({ ...plate, expiresOn: day(-1) })).body.code, "ITEM_EXPIRED");
    const key = { "idempotency-key": randomUUID() };
    const [a, b] = [await add(plate, key), await add(plate, key)];
    assert.deepEqual([a.status, b.status, b.body.items.length], [201, 201, 1], "the same press twice is one implant");
    await add({ ...plate, site: "Right radius" });
    const charges = (await h.ok(h.doctor, "GET", `/ot/surgeries/${op.id}/charges`)).charges;
    assert.deepEqual(charges.map((c: { quantity: number; unitPaise: number }) => [c.quantity, c.unitPaise]), [[2, 12_000_00]], "on the operation's own charges");
    await add({ kind: "IMPLANT", name: "Screw", serialNo: "S-1" });
    assert.equal((await add({ kind: "IMPLANT", name: "screw", serialNo: "s-1" })).body.code, "SERIAL_USED");
    const found = await h.ok(h.boss.token, "GET", "/cssd/trace?q=lp-2291");
    assert.deepEqual(found.map((f: { patient: { patientNo: string } }) => f.patient.patientNo), [op.patient.patientNo, op.patient.patientNo]);
    assert.equal((await h.call(h.cssd.token, "GET", "/cssd/trace?q=lp-2291")).status, 403, "names are not for the sterilising room");
    assert.ok(((await h.call(h.boss.token, "GET", "/cssd/trace.csv?q=LP-2291")).body as string).includes("Left radius"));
    const wrong = found[0].id, out = await h.ok(h.nurse.token, "POST", `/cssd/items/${wrong}/strike-out`, { reason: "Not used after all" });
    assert.equal(out.chargeStays, true, "the money is for the billing desk to decide");
    assert.equal((await h.ok(h.boss.token, "GET", "/cssd/trace?q=LP-2291")).length, 1);
    assert.equal((await h.call(h.nurse.token, "POST", `/cssd/items/${wrong}/strike-out`, { reason: "Again" })).status, 409);
    // A recalled implant that harmed someone starts its report with what is known.
    const e = await h.ok(h.nurse.token, "POST", "/equipment/incidents", { eventOn: day(0), eventKind: "PRODUCT_PROBLEM", description: "Screw head sheared on insertion", surgeryItemId: found[1].id });
    assert.deepEqual([e.patientId, e.form.lotNo, e.form.implantable, e.form.implantedOn], [op.patient.id, "LP-2291", true, day(0)]);
  });
});
