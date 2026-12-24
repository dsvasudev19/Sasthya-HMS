import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { nextDueAfter } from "@hms/contracts";
import { uptimeReport } from "../src/equipment";
import { storedKeys } from "../src/documentsCli";
import { admin, appDb, auth, cleanupTenant, testStore } from "./helpers";
import { day, plantHospital } from "./plantKit";

let h: Awaited<ReturnType<typeof plantHospital>>;
before(async () => { h = await plantHospital("equip"); });
after(async () => { await cleanupTenant(h.T); await h.app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const asset = (name: string, extra: object = {}) => h.ok(h.eng.token, "POST", "/equipment/assets", { name, ...extra });
const status = async (id: string) => (await h.ok(h.eng.token, "GET", `/equipment/assets/${id}`)).status;
const pdfForm = (name: string, bytes: string, kind = "CERTIFICATE") => { const b = "----e"; return { headers: { "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n${bytes}\r\n--${b}--\r\n`) }; };

describe("the equipment register", () => {
  it("registers a machine with its contract, theatre and price, and refuses the same serial number twice", async () => {
    const a = await asset("Anaesthesia machine", { category: "ANAESTHESIA", make: "Medion", serialNo: "AN-77", costPaise: 400_000_000_00, contractKind: "CMC", contractWith: "Medion Service", contractFrom: day(-10), contractUntil: day(355), contractPaise: 50_000_00 });
    assert.match(a.assetNo, /^EQ-\d{5}$/);
    assert.equal(a.costPaise, 400_000_000_00, "a price above the integer limit survives");
    assert.equal((await h.call(h.eng.token, "POST", "/equipment/assets", { name: "Boyle", make: "medion", serialNo: "an-77" })).body.code, "SAME_SERIAL");
    assert.equal((await h.call(h.eng.token, "POST", "/equipment/assets", { name: "Lamp", contractKind: "AMC" })).status, 400, "a contract without an end date");
    assert.equal((await h.call(h.eng.token, "POST", "/equipment/assets", { name: "Lamp", stopsTheatre: true })).status, 400, "a theatre is needed");
    assert.equal((await h.call(h.eng.token, "PATCH", `/equipment/assets/${a.id}`, { contractUntil: null })).status, 400, "a contract keeps its end date");
    const two = await Promise.all([1, 2, 3, 4].map(() => h.call(h.eng.token, "POST", "/equipment/assets", { name: "Monitor", make: "Acme", serialNo: "MON-1" })));
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409, 409, 409], "four people entering one machine at once");
    const label = await h.call(h.eng.token, "GET", `/equipment/assets/${a.id}/label.pdf`);
    assert.ok(label.raw.subarray(0, 5).toString() === "%PDF-");
    const csv = (await h.call(h.eng.token, "GET", "/equipment/export/register")).body as string;
    assert.ok(csv.includes("Anaesthesia machine") && csv.includes("400000000.00"));
  });

  it("keeps papers encrypted, gives them back, and the storage tools know about them", async () => {
    const a = await asset("Weighing scale"), f = pdfForm("cert.pdf", "%PDF-1.4 calibration");
    const up = await h.app.inject({ method: "POST", url: `/equipment/assets/${a.id}/documents`, headers: { ...auth(h.eng.token), ...f.headers }, payload: f.payload });
    assert.equal(up.statusCode, 201, up.body);
    const again = await h.app.inject({ method: "POST", url: `/equipment/assets/${a.id}/documents`, headers: { ...auth(h.eng.token), ...f.headers }, payload: f.payload });
    assert.deepEqual([again.statusCode, again.json().duplicate], [200, true]);
    const bad = pdfForm("x.pdf", "MZ not a pdf");
    assert.equal((await h.app.inject({ method: "POST", url: `/equipment/assets/${a.id}/documents`, headers: { ...auth(h.eng.token), ...bad.headers }, payload: bad.payload })).statusCode, 415);
    const file = await h.call(h.eng.token, "GET", `/equipment/documents/${up.json().id}/file`);
    assert.equal(file.raw.toString(), "%PDF-1.4 calibration");
    const key = (await h.raw((tx) => tx.assetDocument.findFirstOrThrow({ where: { assetId: a.id } }))).storageKey;
    let seen = false; for await (const k of storedKeys(appDb)) if (k === key) seen = true;
    assert.ok(seen, "re-encrypting, checking and copying files covers equipment papers"); void testStore;
    assert.equal((await h.call(h.eng.token, "DELETE", `/equipment/documents/${up.json().id}`, { reason: "Wrong machine" })).status, 200);
    assert.equal((await h.call(h.eng.token, "GET", `/equipment/documents/${up.json().id}/file`)).status, 404);
  });
});

describe("breakdowns", () => {
  it("anyone on the staff can report one from the label, and the downtime clock runs until the repair is done", async () => {
    const a = await asset("Suction machine", { location: "Ward 2" });
    const seen = await h.ok(h.desk, "GET", `/equipment/lookup?code=${a.assetNo.toLowerCase()}`);
    assert.deepEqual([seen.name, seen.location, "costPaise" in seen], ["Suction machine", "Ward 2", false], "enough to know it is the right one, and no price");
    const r = await h.call(h.desk, "POST", "/equipment/faults", { code: a.assetNo, problem: "No suction", unusable: true, urgent: true });
    assert.deepEqual([r.status, r.body.status], [201, "DOWN"]);
    assert.equal(await status(a.id), "DOWN");
    // Reported by the next shift as well: one job, not two, and one clock.
    const again = await h.call(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Still broken", unusable: true });
    assert.deepEqual([again.status, again.body.again, again.body.workNo], [200, true, r.body.workNo]);
    assert.equal(await h.raw((tx) => tx.assetDowntime.count({ where: { assetId: a.id } })), 1);
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/assets/${a.id}/status`, { status: "WORKING", reason: "Looks fine" })).status, 409, "not back in use past an open breakdown");
    const job = (await h.ok(h.eng.token, "GET", "/equipment/work")).find((w: { workNo: string }) => w.workNo === r.body.workNo);
    await h.ok(h.eng.token, "POST", `/equipment/work/${job.id}/act`, { action: "assign", assignedTo: h.eng.id });
    assert.equal(await h.raw((tx) => tx.task.count({ where: { assignedTo: h.eng.id, status: "OPEN", title: { startsWith: job.workNo } } })), 1, "it is on the engineer's list");
    await h.ok(h.eng.token, "POST", `/equipment/work/${job.id}/act`, { action: "start" });
    const p = await h.ok(h.eng.token, "POST", `/equipment/work/${job.id}/parts`, { name: "Motor", quantity: 2, unitPaise: 150_00 });
    const q = await h.ok(h.eng.token, "POST", `/equipment/work/${job.id}/parts`, { name: "Wrong part", unitPaise: 999_00 });
    await h.ok(h.eng.token, "DELETE", `/equipment/work/${job.id}/parts/${q.parts.find((x: { name: string }) => x.name === "Wrong part").id}`); void p;
    // The machine stopped three hours ago.
    await h.raw((tx) => tx.assetDowntime.updateMany({ where: { assetId: a.id }, data: { fromAt: new Date(Date.now() - 3 * 3_600_000) } }));
    const done = await h.ok(h.eng.token, "POST", `/equipment/work/${job.id}/act`, { action: "complete", actionTaken: "Motor replaced", labourPaise: 200_00 });
    assert.deepEqual([done.status, done.partsPaise, done.downMinutes, done.asset.status], ["DONE", 300_00, 180, "WORKING"]);
    assert.equal(await h.raw((tx) => tx.task.count({ where: { title: { startsWith: job.workNo }, status: "DONE" } })), 1);
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/work/${job.id}/act`, { action: "start" })).status, 409, "a finished job stays finished");
    const row = (await h.ok(h.eng.token, "GET", "/equipment/report")).rows.find((x: { id: string }) => x.id === a.id);
    assert.deepEqual([row.breakdowns, row.labourPaise, row.partsPaise, row.totalPaise], [1, 200_00, 300_00, 500_00]);
  });

  it("counts downtime only inside the period and only while the hospital had the machine", async () => {
    const a = await asset("Warmer", { installedOn: day(-9) }), hour = 3_600_000, T0 = new Date(`${day(-9)}T00:00:00+05:30`).getTime();
    await h.raw(async (tx) => {
      const base = { tenantId: h.T.tenantId, assetId: a.id, reason: "x", startedBy: h.eng.id, endedBy: h.eng.id };
      await tx.assetDowntime.createMany({ data: [{ ...base, fromAt: new Date(T0 + 20 * hour), toAt: new Date(T0 + 30 * hour) }, { ...base, fromAt: new Date(T0 + 100 * hour), toAt: new Date(T0 + 110 * hour) }] });
      const [first] = (await uptimeReport(tx, [a.branchId], day(-9), day(-9))).filter((r) => r.id === a.id);
      // Dates are kept as days; the machine counts from the start of its first day in UTC, half past five in India.
      assert.deepEqual([first!.countedHours, first!.downHours], [18.5, 4]);
      const [both] = (await uptimeReport(tx, [a.branchId], day(-8), day(-4))).filter((r) => r.id === a.id);
      assert.deepEqual([both!.countedHours, both!.downHours, both!.uptimePct], [120, 16, 86.7]);
    });
  });

  it("two people marking one machine at the same moment start one clock", async () => {
    const a = await asset("Infusion pump");
    const r = await Promise.all([1, 2, 3].map(() => h.call(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Alarm fault", unusable: true })));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 200, 201]);
    assert.equal(await h.raw((tx) => tx.assetDowntime.count({ where: { assetId: a.id, toAt: null } })), 1);
  });
});

describe("maintenance and calibration", () => {
  it("keeps the day of the month, or the last day of a short one", () => {
    assert.deepEqual([nextDueAfter("2026-01-31", 1, "MONTH"), nextDueAfter("2026-08-31", 6, "MONTH"), nextDueAfter("2026-12-24", 12, "MONTH"), nextDueAfter("2026-12-24", 2, "WEEK"), nextDueAfter("2028-02-28", 1, "DAY")], ["2026-02-28", "2027-02-28", "2027-12-24", "2027-01-07", "2028-02-29"]);
  });

  it("lists what is late, moves the date on only when it passed, and stops a machine that fails its calibration", async () => {
    const a = await asset("Defibrillator");
    const s = await h.ok(h.eng.token, "POST", `/equipment/assets/${a.id}/schedules`, { kind: "CALIBRATION", title: "Energy output check", every: 6, unit: "MONTH", nextDue: day(-4), assignedTo: h.eng.id });
    const late = async () => (await h.ok(h.eng.token, "GET", "/equipment/due?within=7")).schedules.find((x: { id: string }) => x.id === s.id);
    assert.equal((await late()).overdue, true);
    assert.ok((await h.ok(h.boss.token, "GET", "/tasks/suggestions")).some((x: { key: string }) => x.key === `equipment:${s.id}`), "the manager is reminded");
    const w = await h.ok(h.eng.token, "POST", `/equipment/schedules/${s.id}/work`, {});
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/schedules/${s.id}/work`, {})).status, 409, "one open job for it");
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/work/${w.id}/act`, { action: "complete", actionTaken: "Measured" })).status, 400, "passed or failed has to be said");
    await h.ok(h.eng.token, "POST", `/equipment/work/${w.id}/act`, { action: "complete", actionTaken: "Output 20% low", result: "FAILED" });
    assert.deepEqual([await status(a.id), (await late()).nextDue], ["DOWN", day(-4)], "out of use and still due");
    // Mending the handle does not make it safe to shock with.
    const f = await h.ok(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Handle loose", unusable: true });
    const fix = (await h.ok(h.eng.token, "GET", "/equipment/work")).find((x: { workNo: string }) => x.workNo === f.workNo);
    await h.ok(h.eng.token, "POST", `/equipment/work/${fix.id}/act`, { action: "complete", actionTaken: "Tightened" });
    assert.equal(await status(a.id), "DOWN");
    const w2 = await h.ok(h.eng.token, "POST", `/equipment/schedules/${s.id}/work`, {});
    await h.ok(h.eng.token, "POST", `/equipment/work/${w2.id}/act`, { action: "complete", actionTaken: "Adjusted and measured", result: "PASSED", certificateNo: "CAL-9" });
    assert.equal(await status(a.id), "WORKING");
    assert.equal(await late(), undefined);
    assert.equal((await h.raw((tx) => tx.assetSchedule.findUniqueOrThrow({ where: { id: s.id } }))).nextDue.toISOString().slice(0, 10), nextDueAfter(day(0), 6, "MONTH"));
  });
});

describe("a theatre and its equipment", () => {
  it("does not start an operation while the anaesthesia machine is out of order, unless someone says why", async () => {
    const t = await h.theatre("OT equipment"), a = await asset("Workstation", { theatreId: t, stopsTheatre: true }), s = await h.surgery(t);
    await h.ok(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Leak", unusable: true });
    const day0 = await h.ok(h.doctor, "GET", "/ot/schedule");
    assert.deepEqual(day0.equipmentDown.map((x: { assetNo: string }) => x.assetNo), [a.assetNo]);
    const no = await h.call(h.doctor, "POST", `/ot/surgeries/${s.id}/act`, { action: "start", checklistReason: "Not what this test is about" });
    assert.deepEqual([no.status, no.body.code], [409, "EQUIPMENT_DOWN"]); assert.match(no.body.error, /Workstation/);
    await h.ok(h.doctor, "POST", `/ot/surgeries/${s.id}/act`, { action: "start", checklistReason: "Not what this test is about", equipmentReason: "Spinal, portable monitor used" });
    assert.equal(await h.raw((tx) => tx.auditLog.count({ where: { action: "ot.start.equipment_down", entityId: s.id } })), 1);
    // A hospital that does not use the module is never held up by it.
    const s2 = await h.surgery(t);
    await admin.tenantFeatureOverride.updateMany({ where: { tenantId: h.T.tenantId, feature: "equipment" }, data: { enabled: false } });
    const { clearTenantCache } = await import("../src/gates"); clearTenantCache(h.T.tenantId);
    try {
      await h.ok(h.doctor, "POST", `/ot/surgeries/${s2.id}/act`, { action: "start", checklistReason: "Not what this test is about" });
      assert.deepEqual([(await h.call(h.eng.token, "POST", "/equipment/assets", { name: "Lamp" })).body.code, (await h.call(h.eng.token, "GET", `/equipment/assets/${a.id}`)).status], ["DISABLED", 200], "nothing new, and what is there can still be read");
    } finally { await admin.tenantFeatureOverride.updateMany({ where: { tenantId: h.T.tenantId, feature: "equipment" }, data: { enabled: true } }); clearTenantCache(h.T.tenantId); }
  });
  it("still takes a breakdown while an invoice is overdue, and registers nothing new", async () => {
    const { clearTenantCache } = await import("../src/gates"), a = await asset("Oxygen concentrator");
    await admin.tenant.update({ where: { id: h.T.tenantId }, data: { status: "SUSPENDED", suspendedReason: "unpaid_invoice" } }); clearTenantCache(h.T.tenantId);
    try { assert.deepEqual([(await h.call(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Low flow", unusable: true })).status, (await h.call(h.eng.token, "POST", "/equipment/assets", { name: "Lamp" })).body.code], [201, "READ_ONLY"]); }
    finally { await admin.tenant.update({ where: { id: h.T.tenantId }, data: { status: "ACTIVE", suspendedReason: null } }); clearTenantCache(h.T.tenantId); }
  });
  it("is refused by the server for a hospital that never had it, even on a trial", async () => {
    const { clearTenantCache } = await import("../src/gates");
    await admin.tenantFeatureOverride.deleteMany({ where: { tenantId: h.T.tenantId } });
    await admin.tenant.update({ where: { id: h.T.tenantId }, data: { status: "TRIAL", trialEndsAt: new Date(Date.now() + 86_400_000) } }); clearTenantCache(h.T.tenantId);
    try { for (const [t, u] of [[h.eng.token, "/equipment/assets"], [h.cssd.token, "/cssd/sets"], [h.nurse.token, "/waste/bags"]] as const) { const r = await h.call(t, "POST", u, {}); assert.deepEqual([r.status, r.body.code], [403, "DISABLED"], u); } }
    finally { const { switchOn } = await import("./helpers"); await switchOn(h.T, "equipment", "cssd", "waste"); await admin.tenant.update({ where: { id: h.T.tenantId }, data: { status: "ACTIVE", trialEndsAt: null } }); clearTenantCache(h.T.tenantId); }
  });
});

describe("condemning", () => {
  it("takes two people, ends the plans and the open jobs, and nothing can be done to it afterwards", async () => {
    const a = await asset("Old X-ray");
    await h.ok(h.eng.token, "POST", `/equipment/assets/${a.id}/schedules`, { kind: "MAINTENANCE", title: "Service", every: 1, unit: "MONTH", nextDue: day(2) });
    await h.ok(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Tube gone", unusable: true });
    const c = await h.ok(h.boss.token, "POST", `/equipment/assets/${a.id}/condemn`, { reason: "Tube costs more than a new one", disposal: "E_WASTE" });
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/condemnations/${c.id}/decide`, { approve: true })).status, 403, "the engineer cannot approve");
    assert.equal((await h.call(h.boss.token, "POST", `/equipment/condemnations/${c.id}/decide`, { approve: true })).status, 409, "nor the person who asked");
    await h.ok(h.owner.token, "POST", `/equipment/condemnations/${c.id}/decide`, { approve: true });
    const d = await h.ok(h.eng.token, "GET", `/equipment/assets/${a.id}`);
    assert.deepEqual([d.status, d.downSince, d.schedules[0].active, d.work[0].status], ["CONDEMNED", null, false, "CANCELLED"]);
    assert.equal((await h.call(h.nurse.token, "POST", "/equipment/faults", { code: a.assetNo, problem: "Broken", unusable: true })).status, 409);
    assert.equal((await h.call(h.owner.token, "POST", `/equipment/condemnations/${c.id}/decide`, { approve: false, note: "Changed my mind" })).status, 409);
    await assert.rejects(h.raw((tx) => tx.assetCondemnation.create({ data: { tenantId: h.T.tenantId, assetId: a.id, reason: "x", disposal: "SCRAP", askedBy: h.eng.id, decision: "APPROVED", decidedBy: h.eng.id, decidedAt: new Date() } })), /two_people/, "the database holds the rule too");
  });
});

describe("device incidents", () => {
  it("fills in what the register knows, keeps the form, and is closed once the hospital has sent it", async () => {
    const a = await asset("Ventilator", { make: "AirCo", model: "V5", serialNo: "V5-001", riskClass: "C", licenceNo: "MFG/1" }), patient = await h.ok(h.desk, "POST", "/patients", { fullName: "Ravi Test" });
    const e = await h.ok(h.nurse.token, "POST", "/equipment/incidents", { eventOn: day(0), eventKind: "ADVERSE_EVENT", serious: true, description: "Stopped without an alarm during ventilation", assetId: a.id, patientId: patient.id, form: { patientInitials: "R T", seriousBecause: ["INTERVENTION"], model: "V5 plus" } });
    assert.deepEqual([e.form.maker, e.form.serialNo, e.form.model, e.form.riskClass], ["AirCo", "V5-001", "V5 plus", "C"]);
    await h.ok(h.eng.token, "PATCH", `/equipment/incidents/${e.id}`, { form: { rootCause: "Battery", causality: "PROBABLE" } });
    const back = await h.ok(h.eng.token, "GET", `/equipment/incidents/${e.id}`);
    assert.deepEqual([back.form.patientInitials, back.form.rootCause], ["R T", "Battery"], "one part is added without losing the others");
    const pdf = await h.call(h.eng.token, "GET", `/equipment/incidents/${e.id}/form.pdf`); assert.equal(pdf.raw.subarray(0, 5).toString(), "%PDF-");
    assert.equal((await h.call(h.eng.token, "POST", `/equipment/incidents/${e.id}/sent`, { sentOn: day(1) })).status, 400);
    await h.ok(h.eng.token, "POST", `/equipment/incidents/${e.id}/sent`, { sentOn: day(0), reference: "MvPI-1" });
    assert.equal((await h.call(h.eng.token, "PATCH", `/equipment/incidents/${e.id}`, { serious: false })).status, 409);
    const csv = (await h.call(h.eng.token, "GET", "/equipment/incidents.csv")).body as string;
    assert.ok(csv.includes("V5-001") && !csv.includes("Ravi") && !csv.includes("R T"), "the list for the committee names nobody");
    assert.equal((await h.call(h.desk, "GET", `/equipment/incidents/${e.id}`)).status, 403);
  });
});
