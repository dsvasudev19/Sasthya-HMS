import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { clearAuthzCache } from "../src/authz";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, noKnownAllergies, staffToken, type Fixture } from "./helpers";

/** What happens behind the door: steps that need more than the route, answers cut to what a role needs, and the hospital's own policies. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture;
const tok: Record<string, string> = {};
let adminId = "", patient = "", admission = "", branch = "";
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (who: string, method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as "GET", url, headers: auth(tok[who]!), payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body };
};
const audits = (action: string, entityId?: string) => inTenant((tx) => tx.auditLog.count({ where: { action, ...(entityId ? { entityId } : {}) } }));
const upload = async (who: string, kind: string) => {
  const b = "----d" + Math.random().toString(16).slice(2);
  const payload = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${b}\r\nContent-Disposition: form-data; name="title"\r\n\r\nPaper ${kind}\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 ${Math.random()}\r\n--${b}--\r\n`);
  const r = await app.inject({ method: "POST", url: `/patients/${patient}/documents`, headers: { ...auth(tok[who]!), "content-type": `multipart/form-data; boundary=${b}` }, payload });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().id as string;
};

before(async () => {
  app = await makeApp();
  T = await makeTenant("steps");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  for (const [k, role] of Object.entries({ owner: "OWNER", admin: "ADMIN", nurse: "NURSE", pharm: "PHARMACIST", cashier: "CASHIER", path: "PATHOLOGIST", tech: "LAB_TECH" })) { const s = await addStaff(T, role, `Staff ${k}`); tok[k] = await staffToken(app, s.phone); if (k === "admin") adminId = s.id; }
  tok.rec = await staffToken(app, T.receptionist.phone); tok.doc = await staffToken(app, T.doctor.phone);
  patient = (await noKnownAllergies(T, (await call("rec", "POST", "/patients", { fullName: "Private Person", phone: "7012345678" })).body as { id: string })).id;
  await call("doc", "PUT", `/patients/${patient}/clinical-profile`, { chronicConditions: ["HIV"], clinicalNotes: "Told in confidence", bloodGroup: "B+" });
  branch = (await inTenant((tx) => tx.branch.findFirstOrThrow())).id;
  const ward = (await call("admin", "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 50_000, bedCount: 2 })).body;
  const bed = await inTenant((tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward.id } }));
  const a = await call("rec", "POST", "/ipd/admissions", { patientId: patient, bedId: bed.id, doctorId: T.doctor.id, reason: "Fever", provisionalDiagnosis: "Enteric fever" });
  assert.equal(a.status, 201, "the front desk admits"); admission = a.body.id;
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("the inpatient chart", () => {
  const note = (who: string, kind: string) => call(who, "POST", `/ipd/admissions/${admission}/notes`, kind === "VITALS" ? { kind, vitals: { pulse: 80 } } : { kind, text: `${kind} by ${who}` });

  it("rounds and orders are a doctor's, nursing notes and readings are the ward's, and the front desk writes neither", async () => {
    for (const kind of ["NOTE", "VITALS", "ROUND", "ORDER"]) assert.equal((await note("rec", kind)).status, 403, `reception ${kind}`);
    for (const [kind, status] of [["NOTE", 201], ["VITALS", 201], ["ROUND", 403], ["ORDER", 403]] as const) assert.equal((await note("nurse", kind)).status, status, `nurse ${kind}`);
    for (const kind of ["NOTE", "VITALS", "ROUND", "ORDER"]) assert.equal((await note("doc", kind)).status, 201, `doctor ${kind}`);
    assert.match((await note("nurse", "ORDER")).body.error, /ward rounds and doctor's orders.*Dr steps/, "the nurse is told who can");
  });

  it("the front desk sees the stay without what doctors and nurses wrote, and every look is on the trail once", async () => {
    const desk = (await call("rec", "GET", `/ipd/admissions/${admission}`)).body, ward = (await call("nurse", "GET", `/ipd/admissions/${admission}`)).body;
    assert.deepEqual([desk.notes, desk.summary, desk.provisionalDiagnosis, desk.may.readNotes], [[], null, null, false]);
    assert.equal(desk.bed.ward, "General"); assert.equal(desk.reason, "Fever");
    assert.equal(ward.notes.length, 6); assert.equal(ward.provisionalDiagnosis, "Enteric fever"); assert.deepEqual([ward.may.nursingNotes, ward.may.doctorNotes], [true, false]);
    await call("nurse", "GET", `/ipd/admissions/${admission}`);
    assert.equal(await audits("ipd.view", admission), 2, "one per person, not one per refresh");
  });
});

describe("the emergency department", () => {
  let visit = "";
  it("the front desk registers and identifies; triage, treatment and readings are for clinical staff", async () => {
    assert.equal((await call("rec", "POST", "/er/visits", { patientLabel: "Unknown woman", complaint: "Fainted", triage: 2, vitals: { pulse: 50 } })).status, 403, "readings are not registration");
    const v = await call("rec", "POST", "/er/visits", { patientLabel: "Unknown woman", complaint: "Fainted", triage: 2 }); assert.equal(v.status, 201); visit = v.body.id;
    for (const body of [{ triage: 5 }, { vitals: { pulse: 60 } }, { notes: "Given fluids" }, { doctorId: T.doctor.id }]) assert.equal((await call("rec", "PATCH", `/er/visits/${visit}`, body)).status, 403, JSON.stringify(body));
    for (const action of ["see", "observe", "discharge", "refer", "lwbs", "death"]) assert.equal((await call("rec", "POST", `/er/visits/${visit}/act`, { action, doctorId: T.doctor.id })).status, 403, action);
    const known = (await call("rec", "POST", "/patients", { fullName: "Found Later" })).body.id;
    assert.equal((await call("rec", "PATCH", `/er/visits/${visit}`, { patientId: known })).status, 200, "saying who it is");
    assert.equal((await call("rec", "PATCH", `/er/visits/${visit}`, { patientId: patient })).status, 409, "and not somebody else afterwards");
  });
  it("a nurse triages and starts treatment under a doctor; only a doctor sends the patient on", async () => {
    assert.equal((await call("nurse", "PATCH", `/er/visits/${visit}`, { triage: 1, vitals: { pulse: 48 }, notes: "Pale" })).status, 200);
    assert.equal((await call("nurse", "POST", `/er/visits/${visit}/act`, { action: "see", doctorId: T.doctor.id })).body.status, "IN_TREATMENT");
    for (const action of ["discharge", "refer", "death"]) assert.equal((await call("nurse", "POST", `/er/visits/${visit}/act`, { action })).status, 403, action);
    const row = async (who: string) => (await call(who, "GET", "/er/board")).body.visits.find((v: { id: string }) => v.id === visit);
    assert.equal((await row("nurse")).vitals.pulse, 48); assert.equal((await row("rec")).vitals, null); assert.equal((await row("rec")).notes, null); assert.equal((await row("rec")).triage, 1);
    const one = (await call("rec", "GET", `/er/visits/${visit}`)).body; assert.deepEqual([one.vitals, one.notes], [null, null]);
    assert.equal(await audits("er.view", visit), 1); assert.ok((await audits("er.update", visit)) >= 1, "a change of triage leaves a trace");
    assert.equal((await call("doc", "POST", `/er/visits/${visit}/act`, { action: "refer", notes: "City hospital" })).body.status, "REFERRED");
  });
});

describe("documents", () => {
  it("each desk opens the papers its work needs, everywhere documents appear", async () => {
    const files: Record<string, string> = {};
    for (const kind of ["ID_PROOF", "INSURANCE", "LAB_REPORT", "IMAGING", "OTHER"]) files[kind] = await upload("doc", kind);
    files["DISCHARGE_SUMMARY"] = await upload("doc", "DISCHARGE_SUMMARY");
    const mine = await upload("rec", "PRESCRIPTION_SCAN");
    const kinds = async (who: string) => ((await call(who, "GET", `/patients/${patient}/documents`)).body as { kind: string }[]).map((d) => d.kind).sort();
    assert.deepEqual(await kinds("rec"), ["DISCHARGE_SUMMARY", "ID_PROOF", "INSURANCE", "PRESCRIPTION_SCAN"], "claims go out with the summary; their own scan stays visible");
    assert.deepEqual(await kinds("tech"), ["ID_PROOF", "IMAGING", "INSURANCE", "LAB_REPORT", "PRESCRIPTION_SCAN"]);
    assert.equal((await kinds("nurse")).length, 7);
    for (const [who, kind, status] of [["rec", "LAB_REPORT", 404], ["rec", "OTHER", 404], ["rec", "ID_PROOF", 200], ["tech", "DISCHARGE_SUMMARY", 404], ["tech", "LAB_REPORT", 200], ["path", "LAB_REPORT", 200], ["nurse", "OTHER", 200]] as const) assert.equal((await call(who, "GET", `/documents/${files[kind]}/file`)).status, status, `${who} ${kind}`);
    assert.equal((await call("rec", "GET", `/documents/${mine}/file`)).status, 200);
    assert.equal((await call("rec", "PATCH", `/documents/${files["LAB_REPORT"]}`, { visibleToPatient: true })).status, 404);
    assert.equal((await call("rec", "DELETE", `/documents/${files["LAB_REPORT"]}`, { reason: "Wrong" })).status, 404);
    const listed = async (who: string, url: string) => { const b = (await call(who, "GET", url)).body; return ((Array.isArray(b) ? b : b.documents) as { kind: string }[]).map((d) => d.kind); };
    for (const url of ["/documents?q=Paper", "/search?q=Paper"]) { assert.ok(!(await listed("rec", url)).some((k) => ["LAB_REPORT", "IMAGING", "OTHER"].includes(k)), url); assert.ok((await listed("nurse", url)).length > 0); }
  });
});

describe("what lists and searches give away", () => {
  it("conditions, notes and internal ids are left out of patients wherever they appear", async () => {
    const appt = (await call("rec", "POST", "/appointments", { patientId: patient, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body;
    const patientsIn = async (who: string) => [(await call(who, "GET", "/patients?q=Private")).body[0], (await call(who, "GET", `/patients/${patient}`)).body];
    const desk = [...(await patientsIn("rec")), appt.patient, (await call("rec", "GET", "/appointments")).body[0].patient, (await call("rec", "GET", "/dashboard/today")).body.appointments[0].patient, (await call("rec", "GET", `/patients/${patient}`)).body.appointments[0].patient, (await call("rec", "PATCH", `/appointments/${appt.id}`, { status: "CHECKED_IN" })).body.patient];
    for (const p of [...desk, ...(await patientsIn("cashier")), ...(await patientsIn("tech"))]) for (const k of ["chronicConditions", "clinicalNotes", "identityId", "tenantId", "allergyConfirmedBy"]) assert.ok(!(k in p), k);
    assert.equal((await patientsIn("doc"))[1].clinicalNotes, "Told in confidence");
    for (const p of await patientsIn("cashier")) { assert.ok(!("abhaNumber" in p)); assert.ok(!("bloodGroup" in p)); assert.equal(p.allergyStatus, "NONE_KNOWN", "what is dangerous to sell stays visible"); }
    const card = (await call("rec", "POST", "/cards", { planId: (await call("rec", "GET", "/card-plans")).body[0].id, ownerPatientId: patient, paymentMethod: "CASH" })).body;
    for (const p of [card.owner, card.members[0].patient, (await call("nurse", "GET", "/cards")).body[0].owner]) assert.ok(!("clinicalNotes" in p));
  });

  it("the counter and the laboratory see the patient, not their bills and visits", async () => {
    await call("rec", "POST", "/invoices", { patientId: patient, lines: [{ description: "Dressing", unitPaise: 10_000 }] });
    const desk = (await call("rec", "GET", `/patients/${patient}`)).body;
    assert.ok(desk.invoices.length > 0 && desk.appointments.length > 0 && desk.outstandingPaise > 0);
    for (const who of ["cashier", "pharm", "tech", "path"]) { const p = (await call(who, "GET", `/patients/${patient}`)).body; assert.deepEqual([p.invoices, p.appointments, p.outstandingPaise, p.coverage], [[], [], null, null], who); }
    assert.equal((await call("nurse", "GET", `/patients/${patient}`)).body.outstandingPaise, null);
  });

  it("lab results are for the laboratory and whoever treats the patient; the desk follows the order and hands over the report", async () => {
    const test = (await call("tech", "GET", "/lab/tests")).body.find((t: { code: string }) => t.code === "HB");
    const o = (await call("tech", "POST", "/lab/orders", { patientId: patient, testIds: [test.id], payment: { method: "CASH" }, clinicalNotes: "On ART" })).body;
    await call("tech", "POST", `/lab/orders/${o.id}/collect`);
    await call("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 4 }] });
    for (const url of [`/lab/orders/${o.id}`, "/lab/orders"]) {
      const get = async (who: string) => { const b = (await call(who, "GET", url)).body; return Array.isArray(b) ? b.find((x: { id: string }) => x.id === o.id) : b; };
      const desk = await get("rec"), doc = await get("doc");
      assert.deepEqual([desk.items[0].resultValue, desk.items[0].flag, desk.clinicalNotes, desk.status], [null, null, null, "RESULTED"]);
      assert.deepEqual([Number(doc.items[0].resultValue), doc.items[0].flag, doc.clinicalNotes], [4, "CRITICAL_LOW", "On ART"]);
    }
    for (const url of ["/lab/alerts", `/lab/orders/${o.id}/history`]) { assert.equal((await call("rec", "GET", url)).status, 403, url); assert.equal((await call("nurse", "GET", url)).status, 200, url); }
    assert.ok(!(await call("rec", "GET", "/inbox")).body.alerts.some((a: { key: string }) => a.key === "lab-critical"));
    assert.equal((await call("rec", "GET", "/analytics/overview")).body.attention.criticalResults, undefined);
    assert.equal(await audits("lab.view", o.id), 1, "the doctor's look is recorded");
  });

  it("changing test prices and limits is set-up work, not bench work", async () => {
    const test = (await call("tech", "GET", "/lab/tests")).body[0];
    assert.equal((await call("tech", "PATCH", `/lab/tests/${test.id}`, { pricePaise: 1 })).status, 403);
    assert.equal((await call("path", "PATCH", `/lab/tests/${test.id}`, { turnaroundHours: 6 })).status, 200);
  });

  it("what stock cost is not shown at the counter", async () => {
    const med = (await call("pharm", "POST", "/medicines", { name: "Costol", pricePaise: 100 })).body.id;
    await call("pharm", "POST", "/pharmacy/receipts", { medicineId: med, batchNo: "C1", expiryDate: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10), qty: 5, costPaise: 60 });
    assert.equal((await call("pharm", "GET", `/medicines/${med}/batches`)).body.batches[0].costPaise, 60);
    for (const who of ["cashier", "nurse", "doc"]) assert.equal((await call(who, "GET", `/medicines/${med}/batches`)).body.batches[0].costPaise, null, who);
  });
});

describe("scanning does what its button would, for the same people", () => {
  it("a bill, a card and a sample open only for roles that work with them", async () => {
    const inv = (await call("rec", "GET", `/invoices?patientId=${patient}`)).body[0].invoiceNo;
    const seen = async (who: string, code: string) => (await call(who, "POST", "/scan", { code })).body;
    for (const who of ["nurse", "cashier", "tech"]) { const r = await seen(who, inv); assert.equal(r.outcome, "DENIED", who); assert.equal(r.facts, undefined); assert.ok(!JSON.stringify(r).includes("Private")); }
    assert.equal((await seen("rec", inv)).outcome, "INFO");
    const card = (await call("rec", "GET", "/cards")).body[0].cardNo;
    assert.equal((await seen("cashier", card)).outcome, "DENIED");
    const o = (await call("tech", "POST", "/lab/orders", { patientId: patient, testIds: [(await call("tech", "GET", "/lab/tests")).body[0].id], payment: { method: "CASH" } })).body;
    assert.equal((await seen("nurse", o.orderNo)).outcome, "DENIED"); assert.equal((await seen("cashier", o.orderNo)).outcome, "DENIED"); assert.equal((await seen("tech", o.orderNo)).outcome, "DONE");
  });
});

describe("the hospital's own policies hold wherever the action is done", () => {
  const rule = async (permission: string, conditions: object[] = []) => { const p = await call("owner", "POST", "/policies", { name: `Stop ${permission}`, permission, conditions, message: "Not today" }); assert.equal(p.status, 201, JSON.stringify(p.body)); clearAuthzCache(T.tenantId); return async () => { await call("owner", "DELETE", `/policies/${p.body.id}`); clearAuthzCache(T.tenantId); }; };
  const blocked = (r: { status: number; body: { code?: string } }) => assert.deepEqual([r.status, r.body.code], [403, "POLICY"], JSON.stringify(r.body));

  it("checking in and collecting by scan obey the rules for checking in and collecting", async () => {
    const p2 = (await call("rec", "POST", "/patients", { fullName: "Scan Policy" })).body;
    let off = await rule("appointments:write");
    assert.equal((await call("rec", "POST", "/scan", { code: "xx", patientId: p2.id, action: "walkin" })).body.outcome, "DENIED"); await off();
    assert.equal((await call("rec", "POST", "/scan", { code: "xx", patientId: p2.id, action: "walkin" })).body.outcome, "DONE");
    const o = (await call("tech", "POST", "/lab/orders", { patientId: p2.id, testIds: [(await call("tech", "GET", "/lab/tests")).body[0].id], payment: { method: "CASH" } })).body;
    off = await rule("lab:write"); assert.equal((await call("tech", "POST", "/scan", { code: o.orderNo })).body.outcome, "DENIED"); await off();
  });

  it("amounts and quantities are checked on orders, deliveries and transfers", async () => {
    const med = (await call("pharm", "POST", "/medicines", { name: "Policol", pricePaise: 100 })).body.id, sup = (await call("pharm", "POST", "/suppliers", { name: "Policy Supplier" })).body.id;
    const line = { medicineId: med, qty: 100, costPaise: 1_000 }, expiryDate = new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10);
    const draft = (await call("pharm", "POST", "/purchase-orders", { supplierId: sup, lines: [line] })).body.id;
    let off = await rule("pharmacy:purchase", [{ attr: "amountPaise", op: "gt", value: 50_000 }]);
    blocked(await call("pharm", "POST", "/purchase-orders", { supplierId: sup, lines: [line] }));
    blocked(await call("pharm", "POST", `/purchase-orders/${draft}/order`, {}));
    blocked(await call("pharm", "POST", "/goods-receipts", { supplierId: sup, lines: [{ ...line, batchNo: "P1", expiryDate }] })); await off();
    assert.equal((await call("pharm", "POST", "/goods-receipts", { supplierId: sup, lines: [{ ...line, batchNo: "P1", expiryDate }] })).status, 201);
    const b2 = (await call("owner", "POST", "/branches", { code: "TWO", name: "Two" })).body.id, batch = await inTenant((tx) => tx.stockBatch.findFirstOrThrow({ where: { medicineId: med } }));
    off = await rule("pharmacy:transfer", [{ attr: "quantity", op: "gt", value: 10 }]);
    blocked(await call("pharm", "POST", "/pharmacy/transfers", { toBranchId: b2, items: [{ batchId: batch.id, qty: 11 }] }));
    assert.equal((await call("pharm", "POST", "/pharmacy/transfers", { toBranchId: b2, items: [{ batchId: batch.id, qty: 10 }] })).status, 201); await off();
  });

  it("a rule about one named person or one named day can be saved, as its form offers", async () => {
    const off = await rule("ipd:write", [{ attr: "userId", op: "eq", value: adminId }]);
    const bed = await inTenant((tx) => tx.bed.findFirstOrThrow({ where: { status: "AVAILABLE" } }));
    blocked(await call("admin", "PATCH", `/ipd/beds/${bed.id}`, { status: "CLEANING" })); assert.equal((await call("nurse", "PATCH", `/ipd/beds/${bed.id}`, { status: "CLEANING" })).status, 200); await off();
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10), day = await rule("ipd:manage", [{ attr: "date", op: "eq", value: today }]);
    blocked(await call("admin", "PATCH", `/ipd/beds/${bed.id}`, { active: false })); await day();
  });

  it("a scheduled or downloaded report needs what the page with the same figures needs", async () => {
    await admin.tenantRole.create({ data: { tenantId: T.tenantId, key: "AUDITOR", name: "Auditor", permissions: ["exports:read", "billing:read"] } }); clearAuthzCache(T.tenantId);
    tok.aud = await staffToken(app, (await addStaff(T, "AUDITOR", "Aud")).phone);
    assert.deepEqual((await call("aud", "GET", "/exports/reports")).body.map((r: { key: string }) => r.key), ["COLLECTIONS", "GST_REGISTER", "RECEIVABLES", "GST_B2B", "GST_B2C", "GST_HSN", "GST_EXEMPT", "GST_CREDIT_NOTES", "GST_DOCUMENTS", "GST_PURCHASES"]);
    assert.equal((await call("aud", "GET", "/exports/COLLECTIONS")).status, 200); assert.equal((await call("aud", "GET", "/exports/DOCTOR_SHARE")).status, 403);
    assert.equal((await call("aud", "GET", "/exports/gst-summary")).status, 200);
    assert.equal((await call("aud", "GET", "/exports/schedules/list")).status, 403, "scheduled reports cover every branch");
    // Someone without access to patients can still sign in and do their own work.
    const me = await call("aud", "GET", "/me"); assert.equal(me.status, 200); assert.equal((await call("aud", "GET", "/patients")).status, 403); assert.equal((await call("aud", "GET", "/inbox")).status, 200);
  });

  it("free text to a patient is kept with who sent it, and asking for feedback is part of messaging", async () => {
    assert.equal((await call("rec", "POST", "/messages", { patientId: patient, text: "Please bring your old reports" })).status, 202);
    assert.equal(await audits("message.send", patient), 1);
    for (const who of ["cashier", "tech", "nurse"]) assert.equal((await call(who, "POST", "/feedback/requests", { patientId: patient })).status, 403, who);
    assert.equal(branch.length, 36);
  });
});
