import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hashPassword } from "@hms/auth";
import { GRACE_DAYS } from "@hms/billing-core";
import { enforceBilling } from "@hms/db/platform-billing";
import { clearTenantCache } from "../src/gates";
import { PATIENT_TABLES } from "../src/patientExport";
import { PASSWORD, addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
const DAY = 86_400_000;
let app: App, op = "", opId = "";
const opPhone = newPhone();
const made: Fixture[] = [];
const patientPhones: string[] = [];

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body, type: String(res.headers["content-type"]) };
};
const setTenant = async (tenantId: string, data: object) => { await admin.tenant.update({ where: { id: tenantId }, data }); clearTenantCache(tenantId); };
const ymd = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
let seq = 0;
const owe = (tenantId: string, dueDaysAgo: number) => admin.platformInvoice.create({ data: { tenantId, invoiceNo: `SWA-C-${tenantId.slice(-6)}-${++seq}`, periodStart: new Date(Date.UTC(2026, seq % 12, 1)), periodEnd: new Date(Date.UTC(2026, seq % 12, 28)), planCode: "STARTER", lines: [], subtotalPaise: 1_000_000, gstPaise: 180_000, totalPaise: 1_180_000, dueDate: new Date(Date.now() - dueDaysAgo * DAY) } });
const upload = async (token: string, patientId: string) => {
  const b = "----care" + Math.random().toString(16).slice(2);
  const payload = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nCONSENT\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="consent.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 ${Math.random()}\r\n--${b}--\r\n`);
  const r = await app.inject({ method: "POST", url: `/patients/${patientId}/documents`, headers: { ...auth(token), "content-type": `multipart/form-data; boundary=${b}` }, payload });
  return { status: r.statusCode, body: r.json() };
};

/** A working hospital with patients at every stage of care, on the plan that has everything. */
async function hospital(name: string) {
  const T = await makeTenant(name);
  made.push(T);
  await setTenant(T.tenantId, { planCode: "UNLIMITED", trialEndsAt: null });
  const owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
  const adm = await staffToken(app, (await addStaff(T, "ADMIN", "Admin")).phone);
  const nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister")).phone);
  const lab = await staffToken(app, (await addStaff(T, "LAB_TECH", "Lab")).phone);
  const rec = await staffToken(app, T.receptionist.phone), doc = await staffToken(app, T.doctor.phone);
  const ok = async <R = any>(p: ReturnType<typeof call>): Promise<R> => { const r = await p; assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body as R; };
  const person = async (fullName: string) => noKnownAllergies(T, await ok(call(adm, "POST", "/patients", { fullName })));
  const [inpatient, casualty, outpatient, planned] = [await person("In Bed"), await person("In Casualty"), await person("At The Clinic"), await person("Coming Next Week")];
  const ward = await ok(call(adm, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 6 }));
  const beds = async () => (await ok(call(nurse, "GET", "/ipd/overview"))).wards[0].beds.filter((b: { status: string }) => b.status === "AVAILABLE").map((b: { id: string }) => b.id) as string[];
  const admission = await ok(call(adm, "POST", "/ipd/admissions", { patientId: inpatient.id, bedId: (await beds())[0], doctorId: T.doctor.id, reason: "Pneumonia" }));
  const er = await ok(call(nurse, "POST", "/er/visits", { patientId: casualty.id, complaint: "Chest pain", triage: 2 }));
  const theatre = await ok(call(adm, "POST", "/ot/theatres", { name: "OT 1" }));
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const surgery = await ok(call(adm, "POST", "/ot/surgeries", { theatreId: theatre.id, patientId: inpatient.id, procedure: "Chest drain", surgeonId: T.doctor.id, start: at(1), end: at(2) }));
  const test = (await ok(call(lab, "GET", "/lab/tests")))[0];
  const order = await ok(call(lab, "POST", "/lab/orders", { patientId: inpatient.id, testIds: [test.id] }));
  const med = await ok(call(adm, "POST", "/medicines", { name: "Amoxicillin", pricePaise: 500 }));
  await ok(call(adm, "POST", "/pharmacy/receipts", { medicineId: med.id, batchNo: "B1", expiryDate: ymd(300), qty: 500, costPaise: 200 }));
  const visit = async (patientId: string) => { const a = await ok(call(rec, "POST", "/appointments", { patientId, scheduledAt: new Date().toISOString(), channel: "IN_PERSON" })); await ok(call(rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" })); return a; };
  const done = await visit(outpatient.id);
  await ok(call(doc, "PUT", `/appointments/${done.id}/consultation`, { diagnosis: "Bronchitis", items: [{ medicineId: med.id, name: "Amoxicillin", dosage: "1-0-1", days: 5, quantity: 10 }] }));
  const rx = await ok(call(doc, "POST", `/appointments/${done.id}/consultation/complete`));
  const seeing = await visit(outpatient.id);
  const document = (await upload(nurse, inpatient.id)).body;
  const bill = await ok(call(adm, "POST", "/invoices", { patientId: outpatient.id, lines: [{ kind: "SERVICE", description: "Dressing", quantity: 1, unitPaise: 50_000 }] }));
  return { T, owner, adm, nurse, lab, rec, doc, inpatient, casualty, outpatient, planned, admission, er, theatre, surgery, test, order, med, rx, seeing, document, bill, beds, at };
}
type H = Awaited<ReturnType<typeof hospital>>;

before(async () => {
  app = await makeApp();
  const id = await admin.identity.create({ data: { phone: opPhone, fullName: "Ops Person", passwordHash: await hashPassword(PASSWORD) } });
  opId = id.id;
  await admin.platformAdmin.create({ data: { identityId: opId } });
  op = (await app.inject({ method: "POST", url: "/auth/platform/login", payload: { phone: opPhone, password: PASSWORD } })).json().token;
});
after(async () => {
  for (const f of made) await cleanupTenant(f);
  await cleanupIdentities(patientPhones);
  await admin.platformAudit.deleteMany({ where: { operatorId: opId } });
  await admin.platformAdmin.deleteMany({ where: { identityId: opId } });
  await admin.refreshToken.deleteMany({ where: { identityId: opId } });
  await admin.identity.delete({ where: { id: opId } });
  await app.close(); await admin.$disconnect(); await appDb.$disconnect();
});

const STATES: { name: string; key: string; enter: (h: H) => Promise<void>; suspended: boolean; refusal: { status: number; code: string } }[] = [
  { name: "suspended for an unpaid invoice", key: "sus", suspended: true, refusal: { status: 402, code: "READ_ONLY" }, enter: async (h) => {
    await owe(h.T.tenantId, 20);
    assert.equal((await enforceBilling(appDb, new Date(), [h.T.tenantId])).suspended, 1);
  } },
  { name: "a trial that ended on Starter", key: "tri", suspended: false, refusal: { status: 402, code: "UPGRADE" }, enter: async (h) => {
    await setTenant(h.T.tenantId, { status: "TRIAL", planCode: "STARTER", trialEndsAt: new Date(Date.now() - 1000) });
    assert.equal((await enforceBilling(appDb, new Date(), [h.T.tenantId])).trialsEnded, 1);
  } },
  { name: "moved down to the smallest plan", key: "dwn", suspended: false, refusal: { status: 402, code: "UPGRADE" }, enter: async (h) => {
    assert.equal((await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { planCode: "PAY_PER_PATIENT" })).status, 200);
  } },
  { name: "modules switched off by the operator", key: "off", suspended: false, refusal: { status: 403, code: "DISABLED" }, enter: async (h) => {
    const changes = ["ipd", "emergency", "ot", "lab", "pharmacy", "documents", "tele", "tasks", "scan"].map((feature) => ({ feature, enabled: false }));
    assert.equal((await call(op, "PUT", `/platform/tenants/${h.T.tenantId}/features`, { changes, reason: "Not on their contract" })).status, 200);
  } },
];

for (const S of STATES) describe(`a hospital ${S.name}`, () => {
  let h: H;
  before(async () => { h = await hospital(S.key); await S.enter(h); clearTenantCache(h.T.tenantId); });
  const works = async (p: ReturnType<typeof call>, what: string) => { const r = await p; assert.ok(r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const refused = async (p: ReturnType<typeof call>, what: string, want = S.refusal) => { const r = await p; assert.deepEqual([r.status, r.body.code], [want.status, want.code], `${what}: ${JSON.stringify(r.body)}`); };

  it("can read every record", async () => {
    for (const url of [`/patients/${h.inpatient.id}`, `/patients/${h.inpatient.id}/history`, `/patients/${h.inpatient.id}/documents`, `/documents/${h.document.id}/file`, "/documents", "/ipd/overview", "/ipd/admissions", `/ipd/admissions/${h.admission.id}`,
      "/er/board", "/er/visits", "/ot/schedule", "/lab/orders", `/lab/orders/${h.order.id}`, "/pharmacy/prescriptions", "/medicines", "/pos/sales", `/appointments/${h.seeing.id}/consultation`, `/consultations/${h.rx.id}/prescription.pdf`, "/tele/schedule", "/inbox", "/search?q=In%20Bed"])
      await works(call(h.adm, "GET", url), `GET ${url}`);
    assert.equal((await works(call(h.nurse, "GET", `/ipd/admissions/${h.admission.id}`), "chart")).patient.fullName, "In Bed");
  });

  it("can finish the care of the patients it has", async () => {
    // on the ward
    await works(call(h.nurse, "POST", `/ipd/admissions/${h.admission.id}/notes`, { kind: "VITALS", vitals: { pulse: 88 } }), "vitals");
    await works(call(h.doc, "POST", `/ipd/admissions/${h.admission.id}/notes`, { kind: "ORDER", text: "Increase oxygen" }), "order");
    await works(call(h.doc, "PUT", `/patients/${h.inpatient.id}/clinical-profile`, { allergies: ["Penicillin"] }), "allergy");
    await works(call(h.nurse, "POST", `/ipd/admissions/${h.admission.id}/transfer`, { bedId: (await h.beds())[0], reason: "Closer to the nurses" }), "transfer");
    const cleaning = (await works(call(h.nurse, "GET", "/ipd/overview"), "beds")).wards[0].beds.find((b: { status: string }) => b.status === "CLEANING");
    await works(call(h.nurse, "PATCH", `/ipd/beds/${cleaning.id}`, { status: "AVAILABLE" }), "bed ready");
    assert.equal((await upload(h.nurse, h.inpatient.id)).status, 201, "a paper for a patient who is here");
    await works(call(h.rec, "POST", `/patients/${h.inpatient.id}/advances`, { amountPaise: 100_000, method: "CASH" }), "deposit");
    // in the theatre and the laboratory
    await works(call(h.adm, "PATCH", `/ot/surgeries/${h.surgery.id}`, { start: h.at(3), end: h.at(4) }), "move the surgery");
    await works(call(h.adm, "POST", `/ot/surgeries/${h.surgery.id}/act`, { action: "start", checklistReason: "Emergency" }), "start surgery");
    await works(call(h.adm, "POST", `/ot/surgeries/${h.surgery.id}/act`, { action: "complete", outcome: "Drain in place" }), "finish surgery");
    await works(call(h.lab, "POST", `/lab/orders/${h.order.id}/collect`), "collect");
    const item = h.order.items[0].id;
    const res = await call(h.lab, "PUT", `/lab/orders/${h.order.id}/results`, { results: [{ itemId: item, resultValue: 5 }] });
    assert.ok(![402, 403].includes(res.status), `results are not blocked: ${JSON.stringify(res.body)}`);
    await works(call(h.lab, "POST", "/lab/orders", { patientId: h.inpatient.id, testIds: [h.test.id] }), "a new test for someone in a bed");
    // in the clinic and at the pharmacy counter
    await works(call(h.nurse, "PUT", `/appointments/${h.seeing.id}/vitals`, { pulse: 80 }), "clinic vitals");
    await works(call(h.doc, "PUT", `/appointments/${h.seeing.id}/consultation`, { diagnosis: "Better" }), "consultation");
    await works(call(h.doc, "POST", `/appointments/${h.seeing.id}/consultation/complete`), "sign off");
    await works(call(h.adm, "POST", "/pos/shifts/open", { openingCashPaise: 0 }), "open the drawer");
    await works(call(h.adm, "POST", "/pos/sales", { patientId: h.outpatient.id, consultationId: h.rx.id, items: [{ medicineId: h.med.id, qty: 10 }] }), "dispense the prescription");
    // money already owed
    await works(call(h.rec, "POST", `/invoices/${h.bill.id}/payments`, { amountPaise: 50_000, method: "CASH" }), "payment");
    // and out
    await works(call(h.doc, "POST", `/ipd/admissions/${h.admission.id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Pneumonia, resolved" } }), "discharge");
    assert.match((await call(h.nurse, "GET", `/ipd/admissions/${h.admission.id}/summary.pdf`)).type, /pdf/);
  });

  it("can take any emergency, and admit from it", async () => {
    await works(call(h.doc, "POST", `/er/visits/${h.er.id}/act`, { action: "see" }), "treat");
    const adm = await works(call(h.adm, "POST", "/ipd/admissions", { patientId: h.casualty.id, bedId: (await h.beds())[0], doctorId: h.T.doctor.id, reason: "Heart attack" }), "admit from the emergency department");
    await works(call(h.nurse, "POST", `/er/visits/${h.er.id}/act`, { action: "admit", admissionId: adm.id }), "link");
    await works(call(h.adm, "POST", "/ot/surgeries", { theatreId: h.theatre.id, patientId: h.casualty.id, procedure: "Angioplasty", surgeonId: h.T.doctor.id, start: h.at(30), end: h.at(32) }), "theatre for someone in a bed");

    const unknown = await works(call(h.nurse, "POST", "/er/visits", { patientLabel: "Unknown man, blue shirt", complaint: "Road accident", triage: 1 }), "new arrival");
    const named = await works(call(h.adm, "POST", "/patients", { fullName: "Ramesh Unknown", erVisitId: unknown.id }), "a record for an unidentified arrival");
    assert.equal((await works(call(h.nurse, "GET", "/er/board"), "board")).visits.find((v: { id: string }) => v.id === unknown.id).patientId, named.id, "the visit has its patient");
    assert.ok((await call(h.adm, "POST", "/patients", { fullName: "Second Use", erVisitId: unknown.id })).status >= 400, "one record per visit");
    await works(call(h.adm, "POST", "/ipd/admissions", { patientId: named.id, bedId: (await h.beds())[0], doctorId: h.T.doctor.id, reason: "Trauma" }), "and a bed");
  });

  it("cannot start new planned work", async () => {
    const bedId = (await h.beds())[0];
    await refused(call(h.adm, "POST", "/ipd/admissions", { patientId: h.planned.id, bedId, doctorId: h.T.doctor.id, reason: "Planned surgery" }), "planned admission");
    await refused(call(h.adm, "POST", "/ipd/wards", { name: "New ward", kind: "GENERAL", dailyRatePaise: 0 }), "new ward");
    await refused(call(h.adm, "POST", "/ot/surgeries", { theatreId: h.theatre.id, patientId: h.planned.id, procedure: "Hernia repair", surgeonId: h.T.doctor.id, start: h.at(50), end: h.at(51) }), "planned surgery");
    if (S.suspended) {
      await refused(call(h.rec, "POST", "/patients", { fullName: "New Person" }), "new patient");
      await refused(call(h.rec, "POST", "/appointments", { patientId: h.planned.id, scheduledAt: new Date().toISOString(), channel: "IN_PERSON" }), "new appointment");
      await refused(call(h.adm, "POST", "/pos/sales", { customerName: "Walk In", items: [{ medicineId: h.med.id, qty: 1 }], payments: [{ method: "CASH", amountPaise: 500 }] }), "counter sale");
      await refused(call(h.adm, "PATCH", "/tasks/00000000-0000-4000-8000-000000000000", { status: "DONE" }), "ordinary housekeeping");
      assert.equal((await upload(h.nurse, h.planned.id)).status, 402, "a paper for someone who is not here");
      assert.equal((await call(h.owner, "GET", "/subscription")).status, 200);
    } else {
      await works(call(h.rec, "POST", "/patients", { fullName: "New Person" }), "the rest of the hospital carries on");
    }
    // A made-up or malformed id is no way round it.
    await refused(call(h.adm, "POST", "/ipd/admissions", { patientId: "not-an-id", bedId, doctorId: h.T.doctor.id, reason: "Planned" }), "malformed patient");
  });

  it("still applies everyone's permissions, and never crosses hospitals", async () => {
    const current = (await works(call(h.nurse, "GET", "/ipd/admissions"), "list"))[0].id;
    assert.equal((await call(h.lab, "POST", `/ipd/admissions/${current}/notes`, { kind: "NOTE", text: "x" })).status, 403);
    assert.equal((await call(h.lab, "GET", `/ipd/admissions/${current}`)).status, 403);
    assert.equal((await call(h.rec, "PUT", `/patients/${h.inpatient.id}/clinical-profile`, { allergies: [] })).status, 403);
    const stranger = made.find((f) => f.tenantId !== h.T.tenantId) ?? (await makeTenant("else").then(async (t) => { made.push(t); await setTenant(t.tenantId, { planCode: "UNLIMITED" }); return t; }));
    const outsider = await staffToken(app, (await addStaff(stranger, "ADMIN", "Outsider")).phone);
    assert.equal((await call(outsider, "GET", `/ipd/admissions/${current}`)).status, 404);
    assert.equal((await call(outsider, "POST", `/ipd/admissions/${current}/notes`, { kind: "NOTE", text: "x" })).status, 404);
  });

  it("shows its modules as read only rather than hiding them", async () => {
    const t = (await works(call(h.nurse, "GET", "/me"), "me")).tenant;
    if (S.suspended) return assert.deepEqual(t.readOnlyFeatures, [], "the plan still has them; the whole account is read-only");
    for (const f of ["ipd", "emergency", "ot"]) { assert.ok(!t.features.includes(f)); assert.ok(t.readOnlyFeatures.includes(f), f); }
    assert.ok(!t.readOnlyFeatures.includes("insurance"), "nothing in it, so there is nothing to open");
  });
});

describe("maintenance", () => {
  it("stops every write, patient care included, and says so", async () => {
    const h = await hospital("mnt");
    await call(op, "PUT", "/platform/flags/maintenance_mode", { enabled: true, value: { message: "Moving the database." } });
    try {
      const r = await call(h.nurse, "POST", `/ipd/admissions/${h.admission.id}/notes`, { kind: "VITALS", vitals: { pulse: 80 } });
      assert.deepEqual([r.status, r.body.code, r.body.error], [503, "MAINTENANCE", "Moving the database."]);
      assert.equal((await call(h.nurse, "GET", `/ipd/admissions/${h.admission.id}`)).status, 200);
    } finally { await call(op, "PUT", "/platform/flags/maintenance_mode", { enabled: false }); }
  });
});

describe("an operator giving a hospital more time", () => {
  let T: Fixture, rec = "", owner = "";
  const run = (at = new Date()) => enforceBilling(appDb, at, [T.tenantId]);
  const patch = (body: object) => call(op, "PATCH", `/platform/tenants/${T.tenantId}`, body);
  before(async () => { T = await makeTenant("grc"); made.push(T); rec = await staffToken(app, T.receptionist.phone); owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone); });

  it("has to give a date within bounds and a reason", async () => {
    await owe(T.tenantId, 20);
    assert.equal((await run()).suspended, 1);
    const bare = await patch({ status: "ACTIVE" });
    assert.deepEqual([bare.status, bare.body.code], [409, "GRACE_REQUIRED"]);
    assert.equal((await patch({ status: "ACTIVE", graceUntil: ymd(5) })).status, 409, "a reason too");
    for (const d of [-1, 40]) assert.equal((await patch({ status: "ACTIVE", graceUntil: ymd(d), graceReason: "Paying soon" })).status, 400, `${d} days`);
    assert.equal((await patch({ graceUntil: ymd(5), graceReason: "Paying soon" })).status, 409, "not while still suspended");
    assert.equal((await admin.tenant.findUniqueOrThrow({ where: { id: T.tenantId } })).status, "SUSPENDED", "a refused request changes nothing");
  });

  it("holds through the hourly billing run, ends on the date, and is on record", async () => {
    assert.equal((await patch({ status: "ACTIVE", graceUntil: ymd(5), graceReason: "Cheque in the post" })).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await run()).suspended, 0, `run ${i + 1}`);
    clearTenantCache(T.tenantId);
    assert.equal((await call(rec, "POST", "/patients", { fullName: "Back To Work" })).status, 201);
    const seen = (await call(op, "GET", `/platform/tenants/${T.tenantId}`)).body;
    assert.equal(seen.billingGraceReason, "Cheque in the post");
    assert.equal(seen.overdue.locksOn, seen.billingGraceUntil);
    assert.equal((await call(owner, "GET", "/subscription/notices")).body.overdue.locksOn, seen.billingGraceUntil, "the hospital sees the same date");
    const log = await admin.platformAudit.findFirstOrThrow({ where: { targetTenantId: T.tenantId, action: "tenant.update" }, orderBy: { createdAt: "desc" } });
    const meta = log.meta as { reason: string; graceUntil: string; overdue: string[] };
    assert.deepEqual([meta.reason, meta.graceUntil, meta.overdue.length], ["Cheque in the post", seen.billingGraceUntil, 1]);

    assert.equal((await run(new Date(new Date(seen.billingGraceUntil).getTime() - 1000))).suspended, 0, "the last day still counts");
    assert.equal((await run(new Date(new Date(seen.billingGraceUntil).getTime() + 1000))).suspended, 1, "then the normal rule applies again");
    assert.equal((await admin.tenant.findUniqueOrThrow({ where: { id: T.tenantId } })).billingGraceUntil, null);
  });

  it("is over once the invoice is paid, so the next one starts afresh", async () => {
    await patch({ status: "ACTIVE", graceUntil: ymd(10), graceReason: "One more week" });
    const inv = await admin.platformInvoice.findFirstOrThrow({ where: { tenantId: T.tenantId, status: "DUE" } });
    assert.equal((await call(op, "POST", `/platform/invoices/${inv.id}/pay`, { paymentRef: "UTR-1" })).status, 200);
    assert.equal((await admin.tenant.findUniqueOrThrow({ where: { id: T.tenantId } })).billingGraceUntil, null);
    assert.equal((await patch({ graceUntil: ymd(5), graceReason: "Nothing owed" })).status, 409);
  });
});

describe("telling the hospital in good time", () => {
  it("warns the people who run it a week before a trial ends: which modules in use the plan lacks, and who is in them", async () => {
    const h = await hospital("wrn");
    const see = async (days: number) => { await setTenant(h.T.tenantId, { status: "TRIAL", planCode: "STARTER", trialEndsAt: new Date(Date.now() + days * DAY - 3_600_000) }); return (await call(h.adm, "GET", "/subscription/notices")).body; };
    assert.equal((await see(9)).trial, null, "not yet");
    const { trial, locked } = await see(7);
    assert.deepEqual([trial.daysLeft, trial.plan], [7, "Starter"]);
    const use = Object.fromEntries(trial.wouldLock.map((m: { feature: string; activePatients: number }) => [m.feature, m.activePatients]));
    assert.deepEqual(use, { ipd: 1, emergency: 1, ot: 1 }, "the lab and the pharmacy are on the plan, so they are not listed");
    assert.deepEqual(locked, []);
    assert.equal((await call(h.nurse, "GET", "/subscription/notices")).status, 403);
    const plans = (await call(h.owner, "GET", "/subscription")).body.plans as { code: string; wouldLock: { feature: string }[] }[];
    assert.deepEqual(plans.find((p) => p.code === "UNLIMITED")!.wouldLock, []);
    assert.ok(plans.find((p) => p.code === "PAY_PER_PATIENT")!.wouldLock.some((m) => m.feature === "lab"));

    await setTenant(h.T.tenantId, { trialEndsAt: new Date(Date.now() - 1000) });
    await enforceBilling(appDb, new Date(), [h.T.tenantId]); clearTenantCache(h.T.tenantId);
    const after = (await call(h.adm, "GET", "/subscription/notices")).body;
    assert.equal(after.trial, null);
    assert.equal(after.locked.find((m: { feature: string }) => m.feature === "ipd").activePatients, 1);
  });

  it("shows an overdue invoice from its due date, with the day the account would lock", async () => {
    const T = await makeTenant("ovd"); made.push(T);
    const a = await staffToken(app, (await addStaff(T, "ADMIN", "Admin")).phone);
    assert.equal((await call(a, "GET", "/subscription/notices")).body.overdue, null);
    await owe(T.tenantId, 1);
    const { overdue } = (await call(a, "GET", "/subscription/notices")).body;
    assert.deepEqual([overdue.count, overdue.paise], [1, 1_180_000]);
    assert.equal(new Date(overdue.locksOn).getTime(), new Date(overdue.since).getTime() + GRACE_DAYS * DAY);
    assert.equal((await enforceBilling(appDb, new Date(), [T.tenantId])).suspended, 0, "a notice is not a lock");
  });
});

describe("closing an account", () => {
  it("is refused while patients are in its care, unless the operator confirms they have been moved", async () => {
    const h = await hospital("cls");
    const r = await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { status: "CLOSED", reason: "Moved to other software" });
    assert.deepEqual([r.status, r.body.code, r.body.admitted, r.body.emergency], [409, "PATIENTS_IN_CARE", 1, 1]);
    assert.equal((await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { status: "CLOSED", reason: "Moved to other software", closeWithPatients: true })).status, 200);
    const log = await admin.platformAudit.findFirstOrThrow({ where: { targetTenantId: h.T.tenantId, action: "tenant.update" }, orderBy: { createdAt: "desc" } });
    assert.deepEqual((log.meta as { closedWithPatients: object }).closedWithPatients, { admitted: 1, emergency: 1 });
    // Someone who was already signed in can read what is on the screen, and changes nothing.
    assert.equal((await call(h.nurse, "GET", `/ipd/admissions/${h.admission.id}`)).status, 200);
    assert.equal((await call(h.nurse, "POST", `/ipd/admissions/${h.admission.id}/notes`, { kind: "NOTE", text: "late" })).status, 402);
  });

  it("lets only the organization admin back in, to read and download everything, until the hand-over date", async () => {
    const h = await hospital("hnd");
    const ownerId = h.T.extra[0]!;
    const ownerPhone = (await admin.identity.findUniqueOrThrow({ where: { id: ownerId } })).phone!;
    const signIn = (phone: string) => app.inject({ method: "POST", url: "/auth/login", payload: { phone, password: PASSWORD, client: "mobile" } });
    await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { status: "CLOSED", reason: "Moved to other software", closeWithPatients: true });
    const until = (await admin.tenant.findUniqueOrThrow({ where: { id: h.T.tenantId } })).handoverUntil!;
    assert.ok(until.getTime() > Date.now() + 89 * DAY && until.getTime() < Date.now() + 91 * DAY);

    assert.equal((await signIn(h.T.doctor.phone)).statusCode, 403, "staff cannot");
    const s = await signIn(ownerPhone);
    assert.equal(s.statusCode, 200, s.body);
    const { token, refreshToken } = s.json();
    assert.equal((await call(token, "GET", `/patients/${h.inpatient.id}/history`)).status, 200);
    assert.equal((await call(token, "PUT", `/patients/${h.inpatient.id}/clinical-profile`, { allergies: [] })).status, 402, "reading only");
    const { sets } = (await call(token, "GET", "/exports/patient-data")).body as { sets: { key: string; rows: number }[] };
    assert.equal(sets.find((x) => x.key === "patients")!.rows, 4);
    for (const x of sets) {
      const f = await call(token, "GET", `/exports/patient-data/${x.key}`);
      assert.equal(f.status, 200, x.key);
      assert.match(f.type, /text\/csv/);
      if (x.key !== "audit_logs" && !/\n[^\r]*"[^"]*\n/.test(f.body)) assert.equal(f.body.trimEnd().split("\r\n").length - 1, x.rows, `${x.key}: every row is there`);
      assert.ok(!f.body.split("\r\n")[0].includes("tenant_id") && !f.body.split("\r\n")[0].includes("storage_key"));
    }
    assert.ok((await call(token, "GET", "/exports/patient-data/admission_notes")).body.split("\r\n")[0].includes("vitals"));
    assert.equal((await call(token, "GET", "/exports/patient-data/tenants")).status, 400, "only the tables on the list");

    // The operator can move the date, within bounds; when it passes, the door closes, for sessions already open too.
    assert.equal((await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { handoverUntil: ymd(400) })).status, 400);
    assert.equal((await call(op, "PATCH", `/platform/tenants/${h.T.tenantId}`, { handoverUntil: ymd(120) })).status, 200);
    await setTenant(h.T.tenantId, { handoverUntil: new Date(Date.now() - 1000) });
    assert.equal((await signIn(ownerPhone)).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } })).statusCode, 401);
  });
});

describe("the hospital's own records", () => {
  it("can be downloaded by the organization admin alone, on any plan and while suspended, and each download is recorded", async () => {
    const h = await hospital("exp"), other = await hospital("ex2");
    await setTenant(h.T.tenantId, { status: "SUSPENDED", suspendedReason: "unpaid_invoice", planCode: "PAY_PER_PATIENT" });
    for (const t of [h.adm, h.doc, h.nurse]) assert.equal((await call(t, "GET", "/exports/patient-data/patients")).status, 403);
    const f = (await call(h.owner, "GET", "/exports/patient-data/patients")).body as string;
    assert.ok(f.includes("In Casualty") && !f.includes(other.inpatient.id), "this hospital's patients and nobody else's");
    const names = (await call(h.owner, "GET", "/exports/patient-data/staff")).body as string;
    assert.ok(names.includes("Sister") && names.split("\r\n")[0]!.endsWith("id,full_name"), "names to go with the ids, nothing more");
    const audit = await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`; return tx.auditLog.count({ where: { action: "export.patient_data" } }); });
    assert.equal(audit, 2);
  });

  it("leaves out no table that holds patient data", async () => {
    const rows = await admin.$queryRaw<{ t: string }[]>`
      WITH RECURSIVE part AS (
        SELECT 'patients'::text AS t UNION SELECT table_name::text FROM information_schema.columns WHERE table_schema = 'hms' AND column_name = 'patient_id'
        UNION SELECT c.relname::text FROM part p JOIN pg_constraint k ON k.contype = 'f' AND k.confrelid = ('hms.' || p.t)::regclass JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'hms'
      ) SELECT DISTINCT t FROM part ORDER BY t`;
    const left = rows.map((r) => r.t).filter((t) => !(t in PATIENT_TABLES));
    assert.deepEqual(left, ["payment_links"], "add a new patient table to PATIENT_TABLES in src/patientExport.ts, or here with the reason: payment links are one-time addresses at the payment company");
  });
});

describe("the patient app", () => {
  it("keeps showing patients their own papers, and takes no booking a suspended hospital could not honour", async () => {
    const h = await hospital("app"), phone = newPhone(); patientPhones.push(phone);
    const tok = await patientToken(app, phone);
    const joined = (await call(tok, "POST", `/patient/hospitals/${h.T.tenantId}/join`, { fullName: "App Person" })).body;
    const visible = await upload(h.nurse, joined.patientId);
    await call(h.nurse, "PATCH", `/documents/${visible.body.id}`, { visibleToPatient: true });
    await call(op, "PUT", `/platform/tenants/${h.T.tenantId}/features`, { changes: [{ feature: "documents", enabled: false }], reason: "Not on their contract" });
    assert.equal((await call(tok, "GET", "/patient/documents")).body.length, 1);
    const branchId = (await call(h.adm, "GET", "/branches")).body.active;
    await setTenant(h.T.tenantId, { status: "SUSPENDED" });
    const r = await call(tok, "POST", "/patient/appointments", { tenantId: h.T.tenantId, branchId, scheduledAt: new Date(Date.now() + DAY).toISOString(), channel: "IN_PERSON" });
    assert.equal(r.status, 409, JSON.stringify(r.body));
  });
});
