import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BLOOD_ABO } from "@hms/clinical-safety";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { DAY, day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, plain: Hospital;
let fee = "", bagNo = 0, sampleNo = 0;
before(async () => {
  app = await makeApp();
  h = await moduleHospital(app, "blood", { boss: "OWNER", admin: "ADMIN", doctor: "DOCTOR", nurse: "NURSE", nurse2: "NURSE", tech: "LAB_TECH", tech2: "LAB_TECH", path: "PATHOLOGIST", path2: "PATHOLOGIST", desk: "RECEPTIONIST" });
  plain = await moduleHospital(app, "bloodoff", { boss: "OWNER" }, []);
  fee = (await h.ok("boss", "POST", "/price-list", { name: "Blood processing", category: "OTHER", pricePaise: 145_000, taxCategory: "EXEMPT" })).id;
  await h.ok("boss", "PUT", "/blood/setup", { kind: "LICENSED", name: "Test Blood Centre", licenceNo: "KA/BC/1", licenceValidUntil: day(300), fees: { RED_CELLS: fee, WHOLE_BLOOD: fee } });
});
after(async () => { await cleanupTenant(h.T); await cleanupTenant(plain.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const patient = async (name: string, bloodGroup?: string) => { const p = await h.ok("desk", "POST", "/patients", { fullName: name }); if (bloodGroup) await h.inTenant((tx) => tx.patient.update({ where: { id: p.id }, data: { bloodGroup } })); return p as { id: string; patientNo: string }; };
/** A bag from another centre, released by a second person. */
const bag = async (abo: string, rh: string, component = "RED_CELLS", o: { release?: boolean; expiresOn?: string } = {}) => {
  const u = await h.ok("tech", "POST", "/blood/units", { unitNo: `BAG-${++bagNo}`, component, abo, rh, volumeMl: 280, collectedOn: day(-2), expiresOn: o.expiresOn ?? day(20), sourceCentre: "City Centre", sourceCertificate: "TTI-77" });
  return (o.release === false ? u : await h.ok("path", "POST", `/blood/units/${u.id}/release`, { abo, rh, looksGood: true })) as { id: string; unitNo: string };
};
const ask = async (patientId: string, o: object = {}) => (await h.ok("doctor", "POST", "/blood/requests", { patientId, component: "RED_CELLS", quantity: 1, urgency: "URGENT", indication: "Haemoglobin 5.8", consent: true, ...o })) as { id: string };
const group = (requestId: string, abo: string, rh: string, o: object = {}) => h.ok("tech", "POST", `/blood/requests/${requestId}/grouping`, { sampleNo: `SMP-${++sampleNo}`, sampleTakenAt: new Date(Date.now() - 60_000).toISOString(), sampleTakenBy: h.people.nurse!.id, abo, rh, antibodyScreen: "NEGATIVE", ...o });
const match = (requestId: string, unitId: string, result = "COMPATIBLE") => h.ok("tech", "POST", `/blood/requests/${requestId}/crossmatch`, { unitId, method: "AHG", result });
const send = (requestId: string, unitId: string) => h.ok("tech", "POST", `/blood/requests/${requestId}/issue`, { unitId, takenBy: "Ward boy" });
const row = (id: string) => h.inTenant((tx) => tx.bloodUnit.findUniqueOrThrow({ where: { id } }));

describe("a hospital without the module", () => {
  it("does not have it: nothing to read, nothing to start, and no sign of it in roles", async () => {
    await plain.no(403, "DISABLED", "boss", "GET", "/blood/summary"); await plain.no(403, "DISABLED", "boss", "PUT", "/blood/setup", { kind: "STORAGE", name: "Store", motherCentre: "City" });
    await plain.no(403, "DISABLED", "boss", "POST", "/blood/requests", {});
    const p = await plain.ok("boss", "GET", "/permissions"), roles = await plain.ok("boss", "GET", "/roles");
    assert.deepEqual(p.permissions.filter((x: { group: string }) => ["Blood bank", "Diet", "Ambulance", "Payroll"].includes(x.group)), []);
    assert.deepEqual(roles.filter((r: { key: string }) => ["ACCOUNTANT", "DIETITIAN", "KITCHEN"].includes(r.key)), []);
    assert.ok((await h.ok("boss", "GET", "/permissions")).permissions.some((x: { group: string }) => x.group === "Blood bank"));
  });
  it("a trial does not switch it on either", async () => {
    await admin.tenant.update({ where: { id: plain.T.tenantId }, data: { status: "TRIAL", trialEndsAt: new Date(Date.now() + DAY) } });
    assert.ok(!(await plain.ok("boss", "GET", "/me")).tenant.features.some((f: string) => ["blood_bank", "diet", "ambulance", "payroll"].includes(f)));
    await admin.tenant.update({ where: { id: plain.T.tenantId }, data: { status: "ACTIVE" } });
  });
  it("switching it off later keeps the records readable and the bag at the bedside usable, and stops new work", async () => {
    await bag("O", "NEG");
    await h.switchTo("blood_bank", false);
    assert.ok((await h.ok("tech", "GET", "/blood/units")).length > 0);
    await h.no(403, "DISABLED", "doctor", "POST", "/blood/requests", {});
    await h.switchTo("blood_bank", true);
  });
});

describe("bags", () => {
  it("wait in quarantine until a second person groups them again", async () => {
    const u = await bag("A", "POS", "RED_CELLS", { release: false });
    assert.equal((await row(u.id)).status, "QUARANTINE");
    await h.no(403, "PERMISSION", "tech2", "POST", `/blood/units/${u.id}/release`, { abo: "A", rh: "POS", looksGood: true });
    await h.no(409, "GROUP_DIFFERS", "path", "POST", `/blood/units/${u.id}/release`, { abo: "B", rh: "POS", looksGood: true });
    await h.no(400, /leaks/, "path", "POST", `/blood/units/${u.id}/release`, { abo: "A", rh: "POS", looksGood: false });
    assert.equal((await h.ok("path", "POST", `/blood/units/${u.id}/release`, { abo: "A", rh: "POS", looksGood: true })).status, "AVAILABLE");
    const own = await h.ok("path", "POST", "/blood/units", { unitNo: "OWN-1", component: "RED_CELLS", abo: "A", rh: "POS", volumeMl: 280, collectedOn: day(-1), expiresOn: day(9), sourceCentre: "City Centre", sourceCertificate: "T-1" });
    await h.no(403, "SECOND_PERSON", "path", "POST", `/blood/units/${own.id}/release`, { abo: "A", rh: "POS", looksGood: true });
    await h.no(409, "ALREADY_EXISTS", "tech", "POST", "/blood/units", { unitNo: "own-1", component: "RED_CELLS", abo: "A", rh: "POS", volumeMl: 280, collectedOn: day(-1), expiresOn: day(9), sourceCentre: "City Centre", sourceCertificate: "T-1" });
  });
  it("the database refuses to release what nobody grouped again, whatever the application does", async () => {
    const u = await bag("A", "POS", "RED_CELLS", { release: false });
    await assert.rejects(h.inTenant((tx) => tx.bloodUnit.update({ where: { id: u.id }, data: { status: "AVAILABLE" } })), /blood_units_status_chk/);
  });
  it("an expired bag is not taken in, not offered and not sent", async () => {
    await h.no(409, "EXPIRED", "tech", "POST", "/blood/units", { unitNo: "OLD-1", component: "RED_CELLS", abo: "A", rh: "POS", volumeMl: 280, collectedOn: day(-40), expiresOn: day(-1), sourceCentre: "City Centre", sourceCertificate: "T-1" });
    const u = await bag("B", "POS"), p = await patient("Expiry Person"), r = await ask(p.id); await group(r.id, "B", "POS"); await match(r.id, u.id);
    await h.inTenant((tx) => tx.bloodUnit.update({ where: { id: u.id }, data: { expiresAt: new Date(Date.now() - 1000) } }));
    await h.no(409, "UNIT_NOT_READY", "tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: u.id, takenBy: "Ward boy" });
    assert.ok(!(await h.ok("tech", "GET", `/blood/requests/${r.id}`)).choices.some((c: { id: string }) => c.id === u.id));
    assert.ok((await h.ok("tech", "GET", "/inbox")).alerts.some((a: { key: string }) => a.key === "blood-expired"));
    await h.ok("tech", "POST", `/blood/units/${u.id}/discard`, { reason: "Expired" }); assert.equal((await row(u.id)).status, "DISCARDED");
  });
});

describe("who gets which bag", () => {
  it("the server follows the compatibility table for every pairing of red cells, on screen and at issue", async () => {
    const RED: Record<string, string[]> = { O: ["O"], A: ["A", "O"], B: ["B", "O"], AB: ["AB", "A", "B", "O"] };
    const shelf = Object.fromEntries(await Promise.all(BLOOD_ABO.flatMap((a) => ["POS", "NEG"].map(async (r) => [`${a}${r}`, await bag(a, r)]))));
    for (const p of BLOOD_ABO) for (const prh of ["POS", "NEG"]) {
      const who = await patient(`Table ${p}${prh}`), r = await ask(who.id); await group(r.id, p, prh);
      const offered = new Set((await h.ok("tech", "GET", `/blood/requests/${r.id}`)).choices.map((c: { id: string }) => c.id));
      for (const [g, u] of Object.entries(shelf)) {
        const abo = g.slice(0, -3), fits = RED[p]!.includes(abo);
        assert.equal(offered.has(u.id), fits, `${g} offered to ${p}${prh}`);
        const res = await h.call("tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: u.id, takenBy: "Ward boy" });
        assert.equal(res.status, 409); assert.equal(res.body.code, !fits ? "BLOOD_MISMATCH" : prh === "NEG" && g.endsWith("POS") ? "DOCTOR_NEEDED" : "CROSSMATCH_NEEDED", `${g} to ${p}${prh}`);
        if (!fits) assert.equal((await h.call("tech", "POST", `/blood/requests/${r.id}/crossmatch`, { unitId: u.id, method: "AHG", result: "COMPATIBLE" })).body.code, "BLOOD_MISMATCH");
      }
    }
  });
  it("the database itself refuses the wrong ABO group", async () => {
    const p = await patient("Constraint Person"), r = await ask(p.id), u = await bag("A", "POS"), branchId = (await row(u.id)).branchId;
    const o = await h.ok("doctor", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "Massive bleeding after a fall" });
    const put = (component: string, unitAbo: string, recipientAbo: string | null, overrideId: string | null) => h.inTenant((tx) => tx.bloodIssue.create({ data: { tenantId: h.T.tenantId, branchId, requestId: r.id, unitId: u.id, patientId: p.id, overrideId, component, unitAbo, unitRh: "POS", recipientAbo, issuedBy: h.T.doctor.id, takenBy: "x" } }));
    for (const [c, bagAbo, to] of [["RED_CELLS", "A", "O"], ["RED_CELLS", "B", "A"], ["RED_CELLS", "AB", "B"], ["RED_CELLS", "A", null], ["PLASMA", "O", "A"], ["PLASMA", "A", "AB"], ["PLASMA", "B", null], ["WHOLE_BLOOD", "O", "A"], ["WHOLE_BLOOD", "O", null]] as const) await assert.rejects(put(c, bagAbo, to, o.id), /blood_issues_abo_chk/, `${c} ${bagAbo} to ${to}`);
    await assert.rejects(put("RED_CELLS", "O", "O", null), /blood_issues_uncrossmatched_chk/);
  });
  it("a different group on a second sample stops everything until another sample settles it", async () => {
    const p = await patient("Mixed Tube", "A+"), r = await ask(p.id), a = await bag("A", "POS"), o = await bag("O", "POS");
    const first = await group(r.id, "O", "POS");
    assert.equal(first.settled, false); assert.match(first.warning, /record says A\+/);
    assert.equal((await h.ok("tech", "GET", `/blood/requests/${r.id}`)).group.abo, null);
    await h.no(409, "GROUP_FIRST", "tech", "POST", `/blood/requests/${r.id}/crossmatch`, { unitId: o.id, method: "AHG", result: "COMPATIBLE" });
    const second = await group(r.id, "A", "POS"); assert.equal(second.settled, false, "one against one");
    const third = await group(r.id, "A", "POS"); assert.equal(third.settled, true);
    await match(r.id, a.id); await send(r.id, a.id);
  });
  it("a bag kept for a patient is let go when their group is no longer certain, and one tube cannot be two people's", async () => {
    const p = await patient("Second Look"), r = await ask(p.id), u = await bag("B", "NEG"); await group(r.id, "B", "NEG", { sampleNo: "TUBE-9" }); await match(r.id, u.id); assert.equal((await row(u.id)).status, "RESERVED");
    await group(r.id, "O", "NEG"); assert.equal((await row(u.id)).status, "AVAILABLE");
    await h.no(409, "SAMPLE_OF_ANOTHER", "tech", "POST", `/blood/requests/${(await ask((await patient("Other Tube")).id)).id}/grouping`, { sampleNo: "tube-9", sampleTakenAt: new Date().toISOString(), sampleTakenBy: h.people.nurse!.id, abo: "B", rh: "NEG", antibodyScreen: "NEGATIVE" });
  });
  it("an old sample cannot be used", async () => {
    const p = await patient("Old Sample"), r = await ask(p.id), u = await bag("A", "POS"); await group(r.id, "A", "POS", { sampleTakenAt: new Date(Date.now() - 73 * 3_600_000).toISOString() });
    await h.no(409, "GROUP_FIRST", "tech", "POST", `/blood/requests/${r.id}/crossmatch`, { unitId: u.id, method: "AHG", result: "COMPATIBLE" });
  });
  it("one bag goes to one patient, even when two people send it at once", async () => {
    const u = await bag("O", "NEG"), rs = await Promise.all(["Race One", "Race Two"].map(async (n) => { const r = await ask((await patient(n)).id); await group(r.id, "O", "NEG"); return r; }));
    await match(rs[0]!.id, u.id);
    await h.no(409, "KEPT", "tech", "POST", `/blood/requests/${rs[1]!.id}/crossmatch`, { unitId: u.id, method: "AHG", result: "COMPATIBLE" }); await h.no(409, "KEPT", "tech", "POST", `/blood/requests/${rs[1]!.id}/issue`, { unitId: u.id, takenBy: "x y" });
    const both = await Promise.all([1, 2].map(() => h.call("tech", "POST", `/blood/requests/${rs[0]!.id}/issue`, { unitId: u.id, takenBy: "Ward boy" })));
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
  });
  it("a bag that reacted with the sample never goes, and nobody but a doctor allows an exception", async () => {
    const p = await patient("No Match"), r = await ask(p.id), u = await bag("A", "POS"); await group(r.id, "A", "POS"); await match(r.id, u.id, "INCOMPATIBLE");
    await h.no(403, "PERMISSION", "nurse", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "It is very urgent" });
    await h.no(403, "DOCTOR_NEEDED", "boss", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "It is very urgent" });
    await h.no(400, null, "doctor", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "urgent" });
    await h.ok("doctor", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "Bleeding, no time to wait" });
    await h.no(409, "INCOMPATIBLE", "tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: u.id, takenBy: "Ward boy" });
  });
  it("Rh-positive for an Rh-negative patient needs a doctor, and is refused outright with antibodies", async () => {
    const p = await patient("Rh Negative"), r = await ask(p.id), u = await bag("A", "POS"); await group(r.id, "A", "NEG"); await match(r.id, u.id);
    await h.no(409, "DOCTOR_NEEDED", "tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: u.id, takenBy: "Ward boy" });
    await h.ok("doctor", "POST", `/blood/requests/${r.id}/allow`, { kind: "RH_POSITIVE", reason: "No Rh-negative blood in the city, life at risk" }); await send(r.id, u.id);
    const q = await patient("Rh Antibodies"), r2 = await ask(q.id), v = await bag("A", "POS"); await group(r2.id, "A", "NEG", { antibodyScreen: "POSITIVE" });
    await h.ok("doctor", "POST", `/blood/requests/${r2.id}/allow`, { kind: "RH_POSITIVE", reason: "No Rh-negative blood in the city, life at risk" });
    await h.no(409, "BLOOD_MISMATCH", "tech", "POST", `/blood/requests/${r2.id}/issue`, { unitId: v.id, takenBy: "Ward boy" });
  });
});

describe("in an emergency", () => {
  it("group O goes out before grouping on a doctor's word, and a later mismatch stops it at once", async () => {
    const p = await patient("Road Accident"), r = await ask(p.id, { urgency: "EMERGENCY", consent: false }), a = await bag("A", "POS"), o = await bag("O", "NEG");
    await h.no(409, "CROSSMATCH_NEEDED", "tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: o.id, takenBy: "Ward boy" });
    await h.ok("doctor", "POST", `/blood/requests/${r.id}/allow`, { kind: "UNCROSSMATCHED", reason: "Massive haemorrhage, blood pressure 60" });
    await h.no(409, "BLOOD_MISMATCH", "tech", "POST", `/blood/requests/${r.id}/issue`, { unitId: a.id, takenBy: "Ward boy" });
    const x = await send(r.id, o.id); assert.equal(x.crossmatchId, null); assert.ok(x.overrideId); assert.equal(x.recipientAbo, null);
    for (const n of ["nurse", "nurse2"]) await h.ok(n, "POST", `/blood/issues/${x.id}/check`, { patientNo: p.patientNo, unitNo: o.unitNo });
    await group(r.id, "O", "POS");
    const late = await match(r.id, o.id, "INCOMPATIBLE"); assert.match(late.stop, /stop it/);
    assert.ok((await h.ok("nurse", "GET", "/inbox")).alerts.some((k: { key: string }) => k.key === `blood-wrong:${x.id}`));
    await h.no(409, "INCOMPATIBLE", "nurse", "POST", `/blood/issues/${x.id}/start`);
    await h.no(400, /agreed/, "doctor", "POST", "/blood/requests", { patientId: p.id, component: "RED_CELLS", quantity: 1, urgency: "URGENT", indication: "Anaemia", consent: false });
  });
});

describe("at the bedside", () => {
  it("two different people read the right wristband and the right bag before it starts", async () => {
    const p = await patient("Bedside Person"), r = await ask(p.id), u = await bag("AB", "POS"); await group(r.id, "AB", "POS"); await match(r.id, u.id); const x = await send(r.id, u.id), base = `/blood/issues/${x.id}`, right = { patientNo: p.patientNo, unitNo: u.unitNo };
    await h.no(409, "CHECK_FIRST", "nurse", "POST", `${base}/start`);
    assert.deepEqual((await h.no(409, "BEDSIDE_MISMATCH", "nurse", "POST", `${base}/check`, { ...right, patientNo: "SUN-2026-99999" })).wrong, ["patient"]);
    assert.deepEqual((await h.no(409, "BEDSIDE_MISMATCH", "nurse", "POST", `${base}/check`, { ...right, unitNo: "BAG-0" })).wrong, ["bag"]);
    assert.equal(await h.inTenant((tx) => tx.auditLog.count({ where: { action: "blood.check.failed", entityId: x.id } })), 2, "a near miss stays on the trail");
    await h.ok("nurse", "POST", `${base}/check`, right); await h.no(403, "SECOND_PERSON", "nurse", "POST", `${base}/check`, right); await h.no(409, "CHECK_FIRST", "nurse", "POST", `${base}/start`);
    await h.ok("nurse2", "POST", `${base}/check`, right); await h.ok("nurse", "POST", `${base}/start`);
    await h.no(409, null, "tech", "POST", `${base}/return`, { keptCold: true, sealed: true, note: "Not used" });
    await h.no(400, /holds 280/, "nurse", "POST", `${base}/finish`, { volumeMl: 500 }); await h.ok("nurse", "POST", `${base}/finish`, { volumeMl: 280 });
    assert.equal((await row(u.id)).status, "TRANSFUSED");
    const pdf = await h.call("nurse", "GET", `${base}/slip.pdf`); assert.equal(pdf.status, 200); assert.ok(String(pdf.body).startsWith("%PDF"));
  });
  it("a reaction stops the transfusion, is reviewed, and is on the register", async () => {
    const p = await patient("Fever Person"), r = await ask(p.id), u = await bag("B", "POS"); await group(r.id, "B", "POS"); await match(r.id, u.id); const x = await send(r.id, u.id);
    const report = { onsetAt: new Date(Date.now() + 500).toISOString(), symptoms: ["FEVER", "CHILLS"], vitalsAfter: { temperatureC: 39.2 }, actionTaken: "Stopped, saline running, doctor called", volumeMl: 60 };
    await h.no(409, /never started/, "nurse", "POST", `/blood/issues/${x.id}/reactions`, report);
    for (const n of ["nurse", "doctor"]) await h.ok(n, "POST", `/blood/issues/${x.id}/check`, { patientNo: p.patientNo.toLowerCase(), unitNo: ` ${u.unitNo} ` }); await h.ok("nurse", "POST", `/blood/issues/${x.id}/start`);
    const re = await h.ok("nurse", "POST", `/blood/issues/${x.id}/reactions`, { ...report, onsetAt: new Date(Date.now() + 1000).toISOString() });
    assert.equal((await h.inTenant((tx) => tx.bloodIssue.findUniqueOrThrow({ where: { id: x.id } }))).status, "STOPPED");
    const review = { nature: "FNHTR", outcome: "RECOVERED", imputability: "PROBABLE", clericalCheck: "No error found", investigations: { "Repeat cross-match": "Compatible" }, reportedOn: day(0), programmeRef: "HVPI-1" };
    await h.no(403, "PERMISSION", "nurse", "POST", `/blood/reactions/${re.id}/review`, review); await h.ok("path", "POST", `/blood/reactions/${re.id}/review`, review);
    const reg = await h.ok("tech", "GET", `/blood/registers/reactions?from=${day(-1)}&to=${day(1)}`); assert.ok(reg.rows.some((c: unknown[]) => c.includes("Fever Person")));
  });
});

describe("money", () => {
  it("goes on the stay of an inpatient, is taken back with an unused bag, and the bag has to pass quarantine again", async () => {
    const ward = await h.ok("boss", "POST", "/ipd/wards", { name: "Ward", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 2 }), bed = await h.inTenant((tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward.id } }));
    const p = await patient("Ward Person"), a = await h.ok("doctor", "POST", "/ipd/admissions", { patientId: p.id, bedId: bed.id, doctorId: h.people.doctor!.id, reason: "Anaemia" });
    const r = await ask(p.id), u = await bag("O", "POS"); await group(r.id, "O", "POS"); await match(r.id, u.id); const x = await send(r.id, u.id);
    assert.deepEqual([x.charge.where, x.charge.amountPaise], ["STAY", 145_000]);
    const charge = () => h.inTenant((tx) => tx.admissionCharge.findFirstOrThrow({ where: { admissionId: a.id, sourceType: "BLOOD" } })); assert.equal((await charge()).status, "PENDING");
    const back = await h.ok("tech", "POST", `/blood/issues/${x.id}/return`, { keptCold: true, sealed: true, note: "Operation put off" });
    assert.deepEqual([back.bag, back.charge], ["QUARANTINE", "TAKEN_BACK"]); assert.equal((await charge()).status, "WAIVED");
    assert.equal((await h.inTenant((tx) => tx.bloodRequest.findUniqueOrThrow({ where: { id: r.id } }))).status, "OPEN", "the patient still needs it");
    await h.ok("path", "POST", `/blood/units/${u.id}/release`, { abo: "O", rh: "POS", looksGood: true });
  });
  it("goes on a bill of its own for anybody else, and a bag that got warm is destroyed", async () => {
    const p = await patient("Day Person"), r = await ask(p.id), u = await bag("O", "POS"); await group(r.id, "O", "POS"); await match(r.id, u.id); const x = await send(r.id, u.id);
    assert.equal(x.charge.where, "BILL"); const inv = await h.ok("desk", "GET", `/invoices/${x.charge.invoiceId}`); assert.equal(inv.totalPaise, 145_000);
    const back = await h.ok("tech", "POST", `/blood/issues/${x.id}/return`, { keptCold: false, sealed: true, note: "Left on the counter" }); assert.deepEqual([back.bag, back.charge], ["DISCARDED", "ON_A_BILL"]);
  });
});

describe("donors and testing", () => {
  const fit = () => ({ donationNo: `DON-${++bagNo}`, donorKind: "VOLUNTARY", collectedAt: new Date(Date.now() - 1000).toISOString(), volumeMl: 450, bagType: "TRIPLE", anticoagulant: "CPDA-1", bagLot: "LOT-5", weightKg: 62, hbTenths: 141, systolic: 122, diastolic: 78, pulse: 74, questionnaire: { wellToday: true, noRecentIllness: true, noInfectionRisk: true }, consent: true, examinedBy: h.people.path!.id });
  const donor = async (n: string, o: object = {}) => (await h.ok("tech", "POST", "/blood/donors", { fullName: n, gender: "MALE", dateOfBirth: "1992-05-05", phone: "9800000000", ...o })) as { id: string };
  const TESTS = ["HIV", "HBSAG", "HCV", "SYPHILIS", "MALARIA"], clear = TESTS.map((test) => ({ test, result: "NON_REACTIVE" }));
  const split = { abo: "O", rh: "POS", components: [{ component: "RED_CELLS", volumeMl: 250, expiresOn: day(35) }, { component: "PLASMA", volumeMl: 180, expiresOn: day(365) }, { component: "PLATELETS", volumeMl: 50, expiresOn: day(5) }] };

  it("a storage centre takes no blood from donors", async () => {
    await h.inTenant((tx) => tx.bloodCentre.updateMany({ data: { kind: "STORAGE" } }));
    await h.no(409, "NOT_LICENSED", "tech", "POST", "/blood/donors", { fullName: "Too Early", gender: "MALE", dateOfBirth: "1992-05-05" });
    await h.no(400, /licence number/, "boss", "PUT", "/blood/setup", { kind: "LICENSED", name: "Test Blood Centre" });
    await h.inTenant((tx) => tx.bloodCentre.updateMany({ data: { kind: "LICENSED" } }));
  });
  it("an unfit, deferred or unwilling donor is turned away", async () => {
    const d = await donor("Fit Man"), url = `/blood/donors/${d.id}/donations`;
    await h.no(409, "NOT_FIT", "tech", "POST", url, { ...fit(), hbTenths: 120 }); await h.no(400, /agree in writing/, "tech", "POST", url, { ...fit(), consent: false });
    await h.ok("tech", "POST", url, fit()); assert.match((await h.no(409, "NOT_FIT", "tech", "POST", url, fit())).error, /90 days/);
    const e = await donor("Malaria Man"); await h.no(409, "TOO_SHORT", "tech", "POST", `/blood/donors/${e.id}/deferrals`, { reasonCode: "MALARIA", endsOn: day(5) });
    await h.ok("tech", "POST", `/blood/donors/${e.id}/deferrals`, { reasonCode: "MALARIA" }); await h.no(409, "DEFERRED", "tech", "POST", `/blood/donors/${e.id}/donations`, fit());
    await h.no(409, "AGE", "tech", "POST", "/blood/donors", { fullName: "Too Young", gender: "FEMALE", dateOfBirth: day(-17 * 365) });
  });
  it("components stay in quarantine until all five tests are clear and somebody else releases them", async () => {
    const d = await donor("Clear Donor"), n = await h.ok("tech", "POST", `/blood/donors/${d.id}/donations`, fit());
    await h.no(409, "EXPIRY_TOO_LONG", "tech", "POST", `/blood/donations/${n.id}/components`, { ...split, components: [{ component: "PLATELETS", volumeMl: 50, expiresOn: day(6) }] });
    const units = await h.ok("tech", "POST", `/blood/donations/${n.id}/components`, split), red = units.find((u: { component: string }) => u.component === "RED_CELLS"); assert.equal(units.length, 3);
    const release = { abo: "O", rh: "POS", looksGood: true };
    await h.no(409, "NOT_CLEARED", "path", "POST", `/blood/units/${red.id}/release`, release);
    await h.no(403, "PERMISSION", "tech", "POST", `/blood/donations/${n.id}/tests`, { tests: clear });
    await h.ok("path2", "POST", `/blood/donations/${n.id}/tests`, { tests: clear.slice(0, 4) }); await h.no(409, "NOT_CLEARED", "path", "POST", `/blood/units/${red.id}/release`, release);
    assert.equal((await h.ok("path2", "POST", `/blood/donations/${n.id}/tests`, { tests: clear.slice(4) })).status, "CLEARED");
    await h.no(403, "SECOND_PERSON", "path2", "POST", `/blood/units/${red.id}/release`, release); await h.ok("path", "POST", `/blood/units/${red.id}/release`, release);
  });
  it("a reactive result destroys the bags, stops the donor for good, finds who had earlier blood, and is seen only by those who may", async () => {
    const d = await donor("Held Donor"), first = await h.ok("tech", "POST", `/blood/donors/${d.id}/donations`, fit()); await h.ok("tech", "POST", `/blood/donations/${first.id}/components`, split);
    const secret = JSON.stringify(await h.ok("path2", "POST", `/blood/donations/${first.id}/tests`, { tests: [{ test: "HIV", result: "REACTIVE" }] })); assert.match(secret, /REACTIVE/);
    const units = await h.inTenant((tx) => tx.bloodUnit.findMany({ where: { donationId: first.id } })); assert.ok(units.every((u) => u.status === "DISCARDED"));
    assert.equal((await h.ok("path2", "POST", `/blood/donations/${first.id}/tests`, { tests: clear })).status, "REACTIVE", "a later clear result does not take it back");
    await h.no(409, "DEFERRED", "tech", "POST", `/blood/donors/${d.id}/donations`, fit());
    for (const [who, url] of [["tech", `/blood/donors/${d.id}`], ["tech", "/blood/donations"], ["tech", `/blood/units/${units[0]!.id}`], ["admin", `/blood/donors/${d.id}`], ["admin", `/blood/units/${units[0]!.id}`], ["doctor", `/blood/units/${units[0]!.id}`], ["tech", `/blood/registers/donors?from=${day(-1)}&to=${day(1)}`], ["tech", `/blood/registers/discards?from=${day(-1)}&to=${day(1)}`]] as const)
      assert.doesNotMatch(JSON.stringify(await h.ok(who, "GET", url)).replaceAll("noInfectionRisk", ""), /REACTIVE|HIV|INFECTION|infection test/i, `${who} ${url}`);
    assert.doesNotMatch(JSON.stringify(await h.ok("doctor", "GET", `/blood/units/${units[0]!.id}`)), /Held Donor/, "the donor is not named to the ward");
    await h.no(403, "PERMISSION", "admin", "GET", `/blood/registers/master?from=${day(-1)}&to=${day(1)}`); assert.match(JSON.stringify(await h.ok("path", "GET", `/blood/registers/master?from=${day(-1)}&to=${day(1)}`)), /reactive/i);
    const trail = await h.inTenant((tx) => tx.auditLog.findMany({ where: { action: "blood.tests" } })); assert.doesNotMatch(JSON.stringify(trail.map((t) => t.meta)), /REACTIVE/, "the audit trail says that tests were entered, not what they showed");
  });
  it("traces a bag from donor to patient and back", async () => {
    const d = await donor("Traced Donor"), n = await h.ok("tech", "POST", `/blood/donors/${d.id}/donations`, fit()), units = await h.ok("tech", "POST", `/blood/donations/${n.id}/components`, split), red = units.find((u: { component: string }) => u.component === "RED_CELLS");
    await h.ok("path2", "POST", `/blood/donations/${n.id}/tests`, { tests: clear }); await h.ok("path", "POST", `/blood/units/${red.id}/release`, { abo: "O", rh: "POS", looksGood: true });
    const p = await patient("Traced Patient"), r = await ask(p.id); await group(r.id, "O", "POS"); await match(r.id, red.id); await send(r.id, red.id);
    const t = await h.ok("tech", "GET", `/blood/units/${red.id}`); assert.equal(t.donation.donor.fullName, "Traced Donor"); assert.equal(t.issues[0].patient.fullName, "Traced Patient"); assert.equal(t.donation.siblings.length, 2);
    const look = await h.ok("path2", "POST", `/blood/donations/${n.id}/tests`, { tests: [{ test: "HCV", result: "REACTIVE" }] }); assert.deepEqual(look.lookBack.map((x: { patient: { fullName: string } }) => x.patient.fullName), ["Traced Patient"]);
  });
  it("history cannot be rewritten by the application", async () => {
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`; await tx.bloodTest.updateMany({ data: { result: "NON_REACTIVE" } }); }), /permission denied/);
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`; await tx.bloodCrossmatch.updateMany({ data: { result: "COMPATIBLE" } }); }), /permission denied/);
  });
  it("registers download as a spreadsheet, and the download is on the trail", async () => {
    const r = await h.call("tech", "GET", `/blood/registers/issues?from=${day(-1)}&to=${day(1)}&format=csv`); assert.equal(r.status, 200); assert.match(String(r.headers["content-type"]), /csv/); assert.match(r.body, /Traced Patient/);
    assert.ok(await h.inTenant((tx) => tx.auditLog.count({ where: { action: "blood.register.download" } })));
  });
});
