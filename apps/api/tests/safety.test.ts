import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { checker } from "../src/safety";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let rec: string, doc: string, doc2: string, nurse: string, pharm: string, cashier: string, otherDoc: string;
const REASON = "Took this in 2024 without any reaction";

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: res.headers["content-type"]?.toString().includes("json") ? res.json() : null, raw: res.rawPayload };
};
const inTenant = <R>(fn: (tx: Parameters<Parameters<typeof admin.$transaction>[0]>[0]) => Promise<R>, id = T.tenantId) =>
  admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${id}, true)`; return fn(tx); });

before(async () => {
  app = await makeApp();
  T = await makeTenant("safe");
  O = await makeTenant("safe2");
  const as = async (role: string, name: string) => staffToken(app, (await addStaff(T, role, name)).phone);
  rec = await staffToken(app, T.receptionist.phone);
  doc = await staffToken(app, T.doctor.phone);
  otherDoc = await staffToken(app, O.doctor.phone);
  doc2 = await as("DOCTOR", "Dr Second");
  nurse = await as("NURSE", "Nurse");
  pharm = await as("PHARMACIST", "Pharmacist Priya");
  cashier = await as("CASHIER", "Cashier");
  for (const t of [pharm, cashier]) assert.equal((await call(t, "POST", "/pos/shifts/open", { openingCashPaise: 0 })).status, 201);
});
after(async () => {
  await cleanupTenant(T);
  await cleanupTenant(O);
  await app.close();
  await admin.$disconnect();
  await appDb.$disconnect();
});

type Alert = { key: string; kind: string; level: string; title: string; detail: string; allergy: string | null };
const newPatient = async (name = "Safety Patient") => (await call(rec, "POST", "/patients", { fullName: name, phone: newPhone() })).body as { id: string };
const allergies = async (patientId: string, list: (string | { text: string; reaction?: string; severity?: string })[], basedOn: string[] = [], token = nurse) =>
  call(token, "PUT", `/patients/${patientId}/allergies`, { status: list.length ? "RECORDED" : "NONE_KNOWN", allergies: list.map((a) => (typeof a === "string" ? { text: a } : a)), basedOn });
let n = 0;
const medicine = async (name: string, genericName?: string, strength = "500 mg") => {
  const m = (await call(pharm, "POST", "/medicines", { name: `${name} ${++n}`, genericName, strength, pricePaise: 100, reorderLevel: 1 })).body as { id: string; name: string };
  assert.equal((await call(pharm, "POST", "/pharmacy/receipts", { medicineId: m.id, batchNo: "B1", expiryDate: new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10), qty: 100 })).status, 201);
  return m;
};
/** A visit with a prescription written but not signed. */
const visit = async (patientId: string, items: { medicineId?: string; name: string; durationDays?: number }[]) => {
  const a = (await call(rec, "POST", "/appointments", { patientId, scheduledAt: new Date(Date.now() + 3600_000).toISOString() })).body as { id: string };
  await call(rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" });
  const c = await call(doc, "PUT", `/appointments/${a.id}/consultation`, { diagnosis: "Infection", items: items.map((i) => ({ quantity: 10, ...i })) });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  return { appointmentId: a.id, consultationId: c.body.id as string };
};
const complete = (appointmentId: string, overrides?: { key: string; reason?: string }[], token = doc) => call(token, "POST", `/appointments/${appointmentId}/consultation/complete`, overrides && { overrides });
const signed = async (appointmentId: string) => (await inTenant((tx) => tx.consultation.findFirstOrThrow({ where: { appointmentId } }))).completedAt !== null;
const sell = (token: string, o: { patientId?: string; consultationId?: string; medicineId: string; acknowledgements?: { key: string; reason?: string }[] }) =>
  call(token, "POST", "/pos/sales", { patientId: o.patientId, consultationId: o.consultationId, items: [{ medicineId: o.medicineId, qty: 1 }], payments: [{ method: "CASH", amountPaise: 100 }], acknowledgements: o.acknowledgements });

describe("signing a prescription", () => {
  it("refuses a penicillin for a penicillin-allergic patient until a real reason is written, then keeps it with the prescription", async () => {
    const p = await newPatient();
    assert.equal((await allergies(p.id, [{ text: "Penicillin", reaction: "Hives", severity: "SEVERE" }])).status, 200);
    const m = await medicine("Brandclav", "Amoxicillin + Clavulanic acid");
    const v = await visit(p.id, [{ medicineId: m.id, name: `${m.name} 500 mg` }]);

    const live = await call(doc, "POST", `/appointments/${v.appointmentId}/safety-check`, { items: [{ medicineId: m.id, name: m.name }] });
    assert.equal(live.status, 200);
    assert.equal(live.body.alerts[0].level, "STOP");
    assert.equal(live.body.rules, 0, "the screen is told that no interaction rules exist");

    const r = await complete(v.appointmentId);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "SAFETY_ALERTS");
    const alert = (r.body.alerts as Alert[]).find((a) => a.kind === "ALLERGY")!;
    assert.match(alert.detail, /Hives, severe/);
    assert.deepEqual(r.body.unresolved, [alert.key]);
    for (const reason of [undefined, "", "ok", "..........", "aaaaaaaaaaaa"]) assert.equal((await complete(v.appointmentId, [{ key: alert.key, reason }])).status, 409, `reason ${reason}`);
    assert.equal((await complete(v.appointmentId, [{ key: "ALLERGY|something else", reason: REASON }])).status, 409, "a reason for another alert does not count");
    assert.equal(await signed(v.appointmentId), false);

    const ok = await complete(v.appointmentId, [{ key: alert.key, reason: REASON }]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.overrides[0].reason, REASON);
    assert.equal(ok.body.overrides[0].allergy, "Penicillin");
    assert.equal(ok.body.overrides[0].createdBy, T.doctor.id);
    assert.deepEqual(ok.body.safetyCheck.allergies, [{ text: "Penicillin", reaction: "Hives", severity: "SEVERE" }], "the allergies are frozen as they were");
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "safety.prescribe_override", entityId: v.consultationId } })), 1);
    await assert.rejects(appDb.$executeRawUnsafe(`UPDATE hms.safety_overrides SET reason = 'changed afterwards'`), /permission denied/);
    await assert.rejects(appDb.$executeRawUnsafe(`DELETE FROM hms.safety_overrides`), /permission denied/);
    assert.equal((await call(doc, "GET", `/consultations/${v.consultationId}/prescription.pdf`)).raw.subarray(0, 4).toString(), "%PDF");
  });

  it("signs an unrelated medicine without asking anything", async () => {
    const p = await newPatient();
    await allergies(p.id, ["Penicillin"]);
    const v = await visit(p.id, [{ name: "Paracetamol 650 mg" }]);
    assert.equal((await complete(v.appointmentId)).status, 200);
  });

  it("asks when nobody recorded an allergy status, and stops asking once it is confirmed that there are none", async () => {
    const p = await newPatient();
    const v = await visit(p.id, [{ name: "Paracetamol 650 mg" }]);
    const r = await complete(v.appointmentId);
    assert.equal(r.status, 409);
    assert.equal(r.body.alerts[0].kind, "ALLERGY_STATUS");
    assert.equal(r.body.allergy.status, "NOT_RECORDED");
    assert.equal((await allergies(p.id, [])).body.status, "NONE_KNOWN");
    assert.equal((await complete(v.appointmentId)).status, 200);
  });

  it("wants an unknown medicine and an unknown allergy acknowledged", async () => {
    const p = await newPatient();
    await allergies(p.id, ["The pink syrup"]);
    const v = await visit(p.id, [{ name: "Zeptoril 20" }]);
    const r = await complete(v.appointmentId);
    assert.equal(r.status, 409);
    assert.deepEqual((r.body.alerts as Alert[]).map((a) => `${a.level} ${a.kind}`).sort(), ["CHECK ALLERGY_UNREADABLE", "CHECK MEDICINE_UNREADABLE"]);
    assert.equal((await complete(v.appointmentId, [{ key: r.body.alerts[0].key }])).status, 409, "both need an answer");
    assert.equal((await complete(v.appointmentId, (r.body.alerts as Alert[]).map((a) => ({ key: a.key })))).status, 200);
  });

  it("needs its own answer for an allergy recorded after the first one was answered", async () => {
    const p = await newPatient();
    await allergies(p.id, ["Penicillin"]);
    const v = await visit(p.id, [{ name: "Amoxicillin 500 mg" }, { name: "Cotrimoxazole 960 mg" }]);
    const first = (await complete(v.appointmentId)).body.alerts as Alert[];
    assert.equal(first.length, 1);
    await allergies(p.id, ["Penicillin", "Sulfa"], ["Penicillin"]);
    const second = await complete(v.appointmentId, [{ key: first[0]!.key, reason: REASON }]);
    assert.equal(second.status, 409);
    assert.equal(second.body.unresolved.length, 1);
    assert.match(second.body.unresolved[0], /sulfa/);
    assert.equal(await inTenant((tx) => tx.safetyOverride.count({ where: { consultationId: v.consultationId } })), 0, "nothing is kept from a refused signature");
  });

  it("finds the same ingredient twice, in this prescription and on one still running", async () => {
    const p = await newPatient();
    await allergies(p.id, []);
    const v = await visit(p.id, [{ name: "Paracetamol 650 mg", durationDays: 5 }, { name: "Aceclofenac 100 mg + Paracetamol 325 mg", durationDays: 5 }]);
    const r = await complete(v.appointmentId);
    assert.deepEqual((r.body.alerts as Alert[]).map((a) => a.kind), ["DUPLICATE_INGREDIENT"]);
    assert.equal((await complete(v.appointmentId, [{ key: r.body.alerts[0].key, reason: "Stagger the two, maximum explained" }])).status, 200);
    const next = await visit(p.id, [{ name: "Diclofenac 50 mg" }]);
    const again = (await complete(next.appointmentId)).body.alerts as Alert[];
    assert.deepEqual(again.map((a) => `${a.level} ${a.kind}`), ["CHECK DUPLICATE_THERAPY"], "aceclofenac is still running");
  });

  it("refuses to sign when the check itself cannot run", async () => {
    const p = await newPatient();
    await allergies(p.id, []);
    const v = await visit(p.id, [{ name: "Paracetamol 650 mg" }]);
    const real = checker.check;
    checker.check = () => { throw new Error("boom"); };
    try {
      const r = await complete(v.appointmentId);
      assert.equal(r.status, 503);
      assert.equal(r.body.code, "SAFETY_CHECK_FAILED");
      assert.match(r.body.error, /nothing was signed/);
    } finally { checker.check = real; }
    assert.equal(await signed(v.appointmentId), false);
    assert.equal((await complete(v.appointmentId)).status, 200);
  });

  it("signs once when two people press Complete together", async () => {
    const p = await newPatient();
    await allergies(p.id, ["Penicillin"]);
    const v = await visit(p.id, [{ name: "Amoxicillin 500 mg" }]);
    const key = (await complete(v.appointmentId)).body.alerts[0].key as string;
    const both = await Promise.all([complete(v.appointmentId, [{ key, reason: REASON }]), complete(v.appointmentId, [{ key, reason: REASON }], doc2)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await inTenant((tx) => tx.safetyOverride.count({ where: { consultationId: v.consultationId } })), 1);
  });
});

describe("recording allergies", () => {
  it("keeps not recorded, none known and recorded apart, with who said so and what was removed", async () => {
    const p = await newPatient();
    assert.equal((await call(nurse, "GET", `/patients/${p.id}/allergies`)).body.status, "NOT_RECORDED");
    const none = (await allergies(p.id, [])).body;
    assert.equal(none.status, "NONE_KNOWN");
    assert.equal(none.confirmedBy, "Nurse");
    const some = (await allergies(p.id, ["Penicillin", "Zeptoril"])).body;
    assert.equal(some.status, "RECORDED");
    assert.deepEqual(some.allergies.map((a: { recognised: boolean }) => a.recognised), [true, false]);
    await allergies(p.id, [{ text: "Penicillin", reaction: "Rash" }], ["Penicillin", "Zeptoril"]);
    const rows = await inTenant((tx) => tx.patientAllergy.findMany({ where: { patientId: p.id } }));
    assert.equal(rows.filter((r) => r.endedAt === null).length, 1);
    assert.equal(rows.filter((r) => r.endedAt !== null && r.endedBy !== null).length, 2, "the replaced and the removed entry are kept, closed");
    assert.deepEqual((await call(doc, "GET", `/patients/${p.id}/history`)).body.patient.allergies, ["Penicillin"], "every screen that reads the list still does");
    await assert.rejects(appDb.$executeRawUnsafe(`UPDATE hms.patient_allergies SET text = 'x'`), /permission denied/);
  });

  it("refuses the word none, a stale list, and people who may not record allergies", async () => {
    const p = await newPatient();
    assert.equal((await allergies(p.id, ["NKDA"])).status, 400);
    assert.equal((await call(nurse, "PUT", `/patients/${p.id}/allergies`, { status: "RECORDED", allergies: [], basedOn: [] })).status, 400);
    assert.equal((await allergies(p.id, ["Penicillin"])).status, 200);
    const stale = await allergies(p.id, ["Sulfa"], []);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "ALLERGIES_CHANGED");
    assert.equal((await allergies(p.id, [], [])).status, 409, "none known cannot wipe an allergy the screen had not seen");
    for (const t of [rec, pharm, cashier]) assert.equal((await allergies(p.id, [], ["Penicillin"], t)).status, 403);
    assert.equal((await allergies(p.id, [], ["Penicillin"], otherDoc)).status, 404, "another hospital's patient");
  });

  it("still takes allergies through the older profile form, without calling an empty list a confirmation", async () => {
    const p = await newPatient();
    assert.equal((await call(doc, "PUT", `/patients/${p.id}/clinical-profile`, { allergies: [] })).body.allergyStatus, "NOT_RECORDED");
    assert.equal((await call(doc, "PUT", `/patients/${p.id}/clinical-profile`, { allergies: ["Penicillin"] })).body.allergyStatus, "RECORDED");
    assert.equal(await inTenant((tx) => tx.patientAllergy.count({ where: { patientId: p.id, endedAt: null } })), 1);
    assert.equal((await call(doc, "PUT", `/patients/${p.id}/clinical-profile`, { chronicConditions: ["Asthma"] })).body.allergyStatus, "RECORDED", "saving other fields leaves allergies alone");
  });
});

describe("handing over at the counter", () => {
  it("shows the prescriber's reason, wants the pharmacist's own, and keeps both", async () => {
    const p = await newPatient("Counter Kamala");
    await allergies(p.id, ["Penicillin"]);
    const m = await medicine("Brandmox", "Amoxycillin");
    const v = await visit(p.id, [{ medicineId: m.id, name: `${m.name} 500 mg` }]);
    assert.equal((await sell(pharm, { patientId: p.id, consultationId: v.consultationId, medicineId: m.id })).status, 409, "an unsigned prescription is not sold against");
    const key = (await complete(v.appointmentId)).body.alerts[0].key as string;
    assert.equal((await complete(v.appointmentId, [{ key, reason: REASON }])).status, 200);

    const queue = (await call(cashier, "GET", "/pharmacy/prescriptions")).body as Record<string, unknown>[];
    const mine = queue.find((q) => q["id"] === v.consultationId)! as { allergy: { status: string }; prescriber: { reason: string; by: string }[] } & Record<string, unknown>;
    assert.equal(mine.allergy.status, "RECORDED");
    assert.equal(mine.prescriber[0]!.reason, REASON);
    assert.equal(mine.prescriber[0]!.by, "Dr safe");
    for (const k of ["diagnosis", "complaints", "vitals", "advice"]) assert.ok(!(k in mine), `the counter does not receive ${k}`);

    const check = (await call(cashier, "POST", "/pos/safety-check", { patientId: p.id, consultationId: v.consultationId, items: [{ medicineId: m.id }] })).body;
    assert.equal(check.prescriber[0].key, check.alerts[0].key, "the reason can be shown beside its alert");
    const refused = await sell(cashier, { patientId: p.id, consultationId: v.consultationId, medicineId: m.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "SAFETY_ALERTS");
    assert.equal((await sell(cashier, { patientId: p.id, consultationId: v.consultationId, medicineId: m.id, acknowledgements: [{ key, reason: "ok" }] })).status, 409);
    const sold = await sell(cashier, { patientId: p.id, consultationId: v.consultationId, medicineId: m.id, acknowledgements: [{ key, reason: "Confirmed with the doctor by phone" }] });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const rows = await inTenant((tx) => tx.safetyOverride.findMany({ where: { consultationId: v.consultationId }, orderBy: { createdAt: "asc" } }));
    assert.deepEqual(rows.map((r) => [r.stage, r.reason]), [["PRESCRIBE", REASON], ["DISPENSE", "Confirmed with the doctor by phone"]]);
    assert.equal(rows[1]!.dispenseId, sold.body.saleId);
  });

  it("catches an allergy recorded between signing and handing over, on both ways of selling", async () => {
    const p = await newPatient();
    await allergies(p.id, []);
    const m = await medicine("Brandtrim", "Sulfamethoxazole + Trimethoprim");
    const v = await visit(p.id, [{ medicineId: m.id, name: m.name }]);
    assert.equal((await complete(v.appointmentId)).status, 200);
    await allergies(p.id, ["Sulfa"]);
    assert.equal((await sell(pharm, { patientId: p.id, consultationId: v.consultationId, medicineId: m.id })).status, 409);
    const d = await call(pharm, "POST", "/pharmacy/dispense", { patientId: p.id, consultationId: v.consultationId, items: [{ medicineId: m.id, qty: 1 }] });
    assert.equal(d.status, 409);
    assert.equal(d.body.alerts[0].level, "STOP");
    assert.equal((await call(pharm, "GET", `/medicines/${m.id}/batches`)).body.batches[0].qtyOnHand, 100, "a refused sale leaves the stock alone");
    const ok = await call(pharm, "POST", "/pharmacy/dispense", { patientId: p.id, consultationId: v.consultationId, items: [{ medicineId: m.id, qty: 1 }], acknowledgements: [{ key: d.body.alerts[0].key, reason: "Doctor informed, told to continue" }] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });

  it("checks what is actually sold, not only what was prescribed", async () => {
    const p = await newPatient();
    await allergies(p.id, ["NSAIDs"]);
    const m = await medicine("Brandfen", "Ibuprofen", "400 mg");
    const r = await sell(cashier, { patientId: p.id, medicineId: m.id });
    assert.equal(r.status, 409);
    assert.match(r.body.alerts[0].title, /allergic to NSAIDs/);
  });

  it("asks for a patient whose status nobody recorded, and tells a walk-in's cashier that nothing was compared", async () => {
    const m = await medicine("Paracetamol");
    const p = await newPatient();
    const r = await sell(pharm, { patientId: p.id, medicineId: m.id });
    assert.equal(r.status, 409);
    assert.deepEqual((r.body.alerts as Alert[]).map((a) => `${a.level} ${a.kind}`), ["CHECK ALLERGY_STATUS"]);
    assert.equal((await sell(pharm, { patientId: p.id, medicineId: m.id, acknowledgements: [{ key: r.body.alerts[0].key }] })).status, 201);

    const w = (await call(pharm, "POST", "/pos/safety-check", { items: [{ medicineId: m.id }] })).body;
    assert.equal(w.allergy, null);
    assert.match(w.alerts[0].title, /not checked: no patient linked/);
    const sold = await sell(pharm, { medicineId: m.id });
    assert.equal(sold.status, 201, "a walk-in is not held up");
    const kept = await inTenant((tx) => tx.dispense.findUniqueOrThrow({ where: { id: sold.body.saleId } }));
    assert.equal((kept.safetyCheck as { allergyStatus: string }).allergyStatus, "NO_PATIENT", "and the sale does not claim otherwise");
  });

  it("gives the pharmacy the allergies and nothing else of the clinical record", async () => {
    const p = await newPatient();
    await call(doc, "PUT", `/patients/${p.id}/clinical-profile`, { allergies: ["Penicillin"], chronicConditions: ["Epilepsy"], clinicalNotes: "Private note" });
    assert.deepEqual(Object.keys((await call(cashier, "GET", `/patients/${p.id}/allergies`)).body).sort(), ["allergies", "confirmedAt", "confirmedBy", "status"]);
    for (const t of [cashier, pharm, rec]) for (const url of [`/patients/${p.id}`, "/patients"]) assert.ok(!/Epilepsy|Private note/.test(JSON.stringify((await call(t, "GET", url)).body)), url);
    assert.ok(JSON.stringify((await call(doc, "GET", `/patients/${p.id}`)).body).includes("Epilepsy"));
    assert.equal((await call(cashier, "GET", `/patients/${p.id}/history`)).status, 403);
    assert.equal((await call(rec, "POST", "/pos/safety-check", { patientId: p.id, items: [] })).status, 403);
    assert.equal((await call(pharm, "POST", "/pos/safety-check", { patientId: (await inTenant((tx) => tx.patient.create({ data: { tenantId: O.tenantId, patientNo: "X-1", fullName: "Elsewhere" } }), O.tenantId)).id, items: [] })).status, 404);
  });
});

describe("the hospital's own interaction rules", () => {
  const rule = { a: "warfarin", b: "M01A", severity: "SERIOUS", advice: "Bleeding risk: use paracetamol or monitor INR", source: "Test formulary, page 1" };

  it("starts empty, is written and reviewed by different people, and refuses what it could never match", async () => {
    assert.deepEqual((await call(doc, "GET", "/safety/rules")).body, []);
    for (const t of [nurse, pharm, cashier, rec]) assert.equal((await call(t, "POST", "/safety/rules", rule)).status, 403);
    assert.equal((await call(doc, "POST", "/safety/rules", { ...rule, source: "" })).status, 400, "a source is required");
    assert.equal((await call(doc, "POST", "/safety/rules", { ...rule, a: "Zeptoril" })).status, 400);
    assert.equal((await call(doc, "POST", "/safety/rules", { ...rule, b: "warfarin" })).status, 400);
    const r = await call(doc, "POST", "/safety/rules", rule);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.a, "ingredient:warfarin");
    assert.equal((await call(doc, "POST", `/safety/rules/${r.body.id}/review`)).status, 409, "not by the person who wrote it");
    assert.equal((await call(doc2, "POST", `/safety/rules/${r.body.id}/review`)).body.reviewedByName, "Dr Second");
    const edited = (await call(doc2, "PATCH", `/safety/rules/${r.body.id}`, { advice: "Bleeding risk: avoid together" })).body;
    assert.equal(edited.reviewedBy, null, "changed words need a new review");
    assert.equal((await call(otherDoc, "PATCH", `/safety/rules/${r.body.id}`, { active: false })).status, 404);
    assert.deepEqual((await call(otherDoc, "GET", "/safety/rules")).body, []);
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: { startsWith: "safety_rule." }, entityId: r.body.id } })), 3);
    await assert.rejects(appDb.$executeRawUnsafe(`DELETE FROM hms.interaction_rules`), /permission denied/);
  });

  it("fires while prescribing and selling, only here, and goes quiet when switched off", async () => {
    const p = await newPatient();
    await allergies(p.id, []);
    const items = [{ name: "Warfarin 5 mg", durationDays: 30 }, { name: "Diclofenac 50 mg" }];
    const v = await visit(p.id, items);
    const r = await complete(v.appointmentId);
    assert.equal(r.status, 409);
    const alert = (r.body.alerts as (Alert & { source: string })[]).find((a) => a.kind === "INTERACTION")!;
    assert.equal(alert.level, "STOP");
    assert.equal(alert.source, rule.source);
    assert.equal(r.body.rules, 1);

    // The other hospital has no such rule.
    const op = await inTenant((tx) => tx.patient.create({ data: { tenantId: O.tenantId, patientNo: "X-2", fullName: "Other", allergyStatus: "NONE_KNOWN" } }), O.tenantId);
    const oRec = await staffToken(app, O.receptionist.phone);
    const oa = (await call(oRec, "POST", "/appointments", { patientId: op.id, scheduledAt: new Date(Date.now() + 3600_000).toISOString() })).body;
    const there = (await call(otherDoc, "POST", `/appointments/${oa.id}/safety-check`, { items: items.map((i) => ({ name: i.name })) })).body;
    assert.deepEqual([there.alerts, there.rules], [[], 0]);
    assert.equal((await call(otherDoc, "POST", `/appointments/${v.appointmentId}/safety-check`, { items: [] })).status, 404);

    // A walk-in buying both still meets the hospital's own rule.
    const w = await medicine("Brandwarf", "Warfarin", "5 mg"), d = await medicine("Branddic", "Diclofenac", "50 mg");
    const cart = await call(pharm, "POST", "/pos/sales", { items: [w, d].map((m) => ({ medicineId: m.id, qty: 1 })), payments: [{ method: "CASH", amountPaise: 200 }] });
    assert.equal(cart.status, 409);

    const [row] = (await call(doc, "GET", "/safety/rules")).body;
    await call(doc, "PATCH", `/safety/rules/${row.id}`, { active: false });
    assert.equal((await complete(v.appointmentId)).status, 200);
  });
});
