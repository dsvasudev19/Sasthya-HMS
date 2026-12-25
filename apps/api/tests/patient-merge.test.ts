import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, rec = "", adm = "", doc = "", tech = "", pharm = "";
const phones: string[] = [];
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
const reg = async (o: object) => { const r = await call(rec, "POST", "/patients", { notDuplicate: true, ...o }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string; patientNo: string }; };
const merge = (keep: string, retire: string, token = adm) => call(token, "POST", `/patients/${keep}/merge`, { retiredId: retire, reason: "Same Aadhaar shown at the desk" });
const allergy = (id: string, texts: string[], basedOn: string[] = []) => call(doc, "PUT", `/patients/${id}/allergies`, { status: texts.length ? "RECORDED" : "NONE_KNOWN", allergies: texts.map((text) => ({ text })), basedOn });
const bed = async (code: string) => (await inTenant(async (tx) => { const branchId = (await tx.branch.findFirstOrThrow()).id; const w = (await tx.ward.findFirst()) ?? (await tx.ward.create({ data: { tenantId: T.tenantId, branchId, name: "W", kind: "GENERAL", dailyRatePaise: 1 } })); return tx.bed.create({ data: { tenantId: T.tenantId, wardId: w.id, code } }); })).id;
/** Every column in the hospital's tables that points at a patient, from the database itself. */
const pointing = () => admin.$queryRaw<{ tbl: string; col: string }[]>`
  SELECT c.relname AS tbl, a.attname AS col FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'hms' JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id'
  WHERE k.contype = 'f' AND k.confrelid = 'hms.patients'::regclass`;

before(async () => {
  app = await makeApp(); T = await makeTenant("merge");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Merge Admin")).phone); tech = await staffToken(app, (await addStaff(T, "LAB_TECH", "Merge Tech")).phone); pharm = await staffToken(app, (await addStaff(T, "PHARMACIST", "Merge Pharm")).phone);
});
after(async () => { await cleanupTenant(T); await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("joining two records of one person", () => {
  it("moves everything, keeps what is dangerous from both, and still answers to the old number", async () => {
    const phone = newPhone(); phones.push(phone);
    const keep = await reg({ fullName: "Meena Joshi", ageYears: 50 }), old = await reg({ fullName: "Mina Joshi", phone, dateOfBirth: "1975-08-09", gender: "FEMALE" });
    await allergy(keep.id, ["Penicillin"]); await allergy(old.id, ["penicillin", "Sulfa drugs"]);
    await call(doc, "PUT", `/patients/${old.id}/clinical-profile`, { chronicConditions: ["Diabetes"], clinicalNotes: "On insulin", bloodGroup: "B+", abhaNumber: "91000000000017" });
    // one of nearly everything on the record that will be retired
    const appt = (await call(rec, "POST", "/appointments", { patientId: old.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body.id;
    await call(rec, "PATCH", `/appointments/${appt}`, { status: "CHECKED_IN" }); await call(doc, "PUT", `/appointments/${appt}/consultation`, { diagnosis: "Diabetes" });
    await call(rec, "POST", "/cards", { planId: (await call(rec, "GET", "/card-plans")).body[0].id, ownerPatientId: old.id, paymentMethod: "CASH" });
    await call(tech, "POST", "/lab/orders", { patientId: old.id, testIds: [(await call(tech, "GET", "/lab/tests")).body[0].id] });
    await call(rec, "POST", `/patients/${old.id}/advances`, { amountPaise: 100, method: "CASH" });
    await call(rec, "POST", "/ipd/admissions", { patientId: old.id, bedId: await bed("M-1"), doctorId: T.doctor.id, reason: "High sugar" });
    const med = (await call(pharm, "POST", "/medicines", { name: "Mergol", genericName: "Paracetamol", pricePaise: 10 })).body.id;
    await call(pharm, "POST", "/pharmacy/receipts", { medicineId: med, batchNo: "1", expiryDate: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10), qty: 5 });
    assert.equal((await call(pharm, "POST", "/pharmacy/dispense", { patientId: old.id, items: [{ medicineId: med, qty: 1 }] })).status, 201, "a table the application itself may not update");
    const payer = (await call(adm, "POST", "/insurance/payers", { name: "Merge TPA", kind: "TPA" })).body.id;
    for (const p of [keep, old]) await call(rec, "POST", `/patients/${p.id}/policies`, { payerId: payer, policyNo: "SAME-1" });
    const pol = await inTenant((tx) => tx.patientPolicy.findFirstOrThrow({ where: { patientId: old.id } }));
    await call(rec, "POST", "/insurance/claims", { patientId: old.id, payerId: payer, policyId: pol.id, kind: "REIMBURSEMENT" });
    const app1 = await patientToken(app, phone); await call(app1, "POST", `/patient/hospitals/${T.tenantId}/join`, { confirmYear: 1975 });

    for (const t of [rec, doc]) assert.equal((await merge(keep.id, old.id, t)).status, 403);
    const look = (await call(adm, "GET", `/patients/${keep.id}/merge/${old.id}`)).body;
    assert.deepEqual(look.blockers, []); assert.ok(look.differences.some((d: string) => /Name: Meena Joshi and Mina Joshi/.test(d))); assert.equal(look.moves.visits, 1); assert.equal(look.moves.admissions, 1);
    const done = await merge(keep.id, old.id); assert.equal(done.status, 200, JSON.stringify(done.body));

    for (const { tbl, col } of await pointing()) if (tbl !== "patient_merges" && tbl !== "patients") assert.equal(Number((await inTenant((tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM hms.${tbl} WHERE ${col} = $1::uuid`, old.id)))[0]!.n), 0, `${tbl}.${col}`);
    for (const t of ["appointments", "consultations", "invoices", "dispenses", "admissions", "health_cards", "health_card_members", "lab_orders", "patient_advances", "claims"]) assert.ok(done.body.moved[t] >= 1, t);
    const p = (await call(doc, "GET", `/patients/${keep.id}`)).body;
    assert.deepEqual([p.phone, p.gender, p.bloodGroup, p.abhaNumber, p.dateOfBirth.slice(0, 10), p.dobEstimated], [phone, "FEMALE", "B+", "91000000000017", "1975-08-09", false], "what was missing is filled in");
    assert.deepEqual([[...p.allergies].map((a: string) => a.toLowerCase()).sort(), p.allergyStatus, p.chronicConditions], [["penicillin", "sulfa drugs"], "RECORDED", ["Diabetes"]]); assert.match(p.clinicalNotes, new RegExp(`From ${old.patientNo}: On insulin`));
    assert.deepEqual([p.appointments.length, p.formerNos], [1, [old.patientNo]]);
    assert.equal(await inTenant((tx) => tx.patientPolicy.count()), 1); assert.equal((await inTenant((tx) => tx.claim.findFirstOrThrow({ include: { policy: true } }))).policy!.patientId, keep.id, "the claim follows its policy");

    assert.deepEqual((await call(rec, "GET", `/patients?q=${old.patientNo}`)).body.map((x: { id: string }) => x.id), [keep.id], "the number on an old paper finds the patient");
    assert.equal((await call(rec, "GET", "/patients?q=Mina")).body.length, 0); assert.equal((await call(rec, "GET", `/search?q=${old.patientNo}`)).body.patients[0].id, keep.id);
    assert.deepEqual((await call(rec, "GET", `/patients/${old.id}`)).body.mergedInto, { id: keep.id, patientNo: keep.patientNo, fullName: "Meena Joshi" });
    assert.equal((await call(rec, "POST", "/scan", { code: old.patientNo })).body.patient.id, keep.id, "and so does a printed card");
    assert.equal((await call(app1, "GET", "/patient/appointments")).body.length, 1, "the patient's app goes on working");
    const trail = await inTenant((tx) => tx.patientMerge.findFirstOrThrow({ where: { retiredPatientId: old.id } })); assert.equal((trail.before as { retired: { fullName: string } }).retired.fullName, "Mina Joshi");
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "patient.merge", entityId: keep.id } })), 1);
    assert.equal((await merge(keep.id, old.id)).status, 409, "once");
  });

  it("nothing can be added to a retired record, by a screen left open or by code that forgot to look", async () => {
    const a = await reg({ fullName: "Open Screen" }), b = await reg({ fullName: "Open Screen" }); assert.equal((await merge(a.id, b.id)).status, 200);
    const soon = new Date(Date.now() + 60_000).toISOString();
    for (const [t, url, body] of [[rec, "/appointments", { patientId: b.id, scheduledAt: soon }], [rec, "/invoices", { patientId: b.id, lines: [{ description: "x", unitPaise: 1 }] }], [rec, "/er/visits", { patientId: b.id, complaint: "Pain", triage: 4 }], [tech, "/lab/orders", { patientId: b.id, testIds: [(await call(tech, "GET", "/lab/tests")).body[0].id] }], [rec, `/patients/${b.id}/advances`, { amountPaise: 100, method: "CASH" }]] as const) { const r = await call(t, "POST", url, body); assert.ok([404, 409].includes(r.status), `${url} ${r.status}`); }
    await assert.rejects(inTenant((tx) => tx.task.create({ data: { tenantId: T.tenantId, patientId: b.id, title: "x", createdBy: T.doctor.id } })), /patient_was_merged/);
    assert.equal((await call(rec, "PATCH", `/patients/${b.id}`, { fullName: "Changed" })).status, 404);
  });

  it("stops when they may be two people, or when both are in the house", async () => {
    const stop = async (x: object, y: object, why: RegExp) => { const a = await reg({ fullName: "Two People", ...x }), b = await reg({ fullName: "Two People", ...y }); const r = await merge(a.id, b.id); assert.equal(r.status, 409); assert.match(r.body.error, why); return [a, b] as const; };
    await stop({ gender: "MALE" }, { gender: "FEMALE" }, /male and the other as female/);
    const [a, b] = [await reg({ fullName: "Blood Differs" }), await reg({ fullName: "Blood Differs" })];
    await call(doc, "PUT", `/patients/${a.id}/clinical-profile`, { bloodGroup: "A+" }); await call(doc, "PUT", `/patients/${b.id}/clinical-profile`, { bloodGroup: "O-" });
    assert.match((await merge(a.id, b.id)).body.error, /blood groups differ/);
    const [c, d] = [await reg({ fullName: "Both Admitted" }), await reg({ fullName: "Both Admitted" })];
    for (const p of [c, d]) assert.equal((await call(rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: await bed(`X-${p.patientNo}`), doctorId: T.doctor.id, reason: "Fever" })).status, 201);
    const r = await merge(c.id, d.id); assert.match(r.body.error, /Both records are admitted/); assert.equal((await call(rec, "GET", `/patients/${d.id}`)).body.mergedInto, undefined, "and nothing moved");
    const plan = (await call(rec, "GET", "/card-plans")).body[0].id, [e, f] = [await reg({ fullName: "Two Cards" }), await reg({ fullName: "Two Cards" })];
    for (const p of [e, f]) await call(rec, "POST", "/cards", { planId: plan, ownerPatientId: p.id, paymentMethod: "CASH" });
    assert.match((await merge(e.id, f.id)).body.error, /two health cards/);
    assert.equal((await merge(e.id, e.id)).status, 400);
  });

  it("one person joining A into B while another joins B into A: one of them wins, and nothing is lost in a circle", async () => {
    const [a, b] = [await reg({ fullName: "Circle Person" }), await reg({ fullName: "Circle Person" })];
    const r = await Promise.all([merge(a.id, b.id), merge(b.id, a.id)]); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    const c = await reg({ fullName: "Circle Person" }), kept = r[0]!.status === 200 ? a : b, gone = kept === a ? b : a;
    assert.equal((await merge(c.id, kept.id)).status, 200); assert.equal((await call(rec, "GET", `/patients/${gone.id}`)).body.mergedInto.id, c.id, "an earlier merge follows the later one");
  });

  it("a visit being booked at the very moment of the merge ends up on the record in use", async () => {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [await reg({ fullName: "Race Person" }), await reg({ fullName: "Race Person" })];
      const [m, v] = await Promise.all([merge(a.id, b.id), call(rec, "POST", "/appointments", { patientId: b.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() })]);
      assert.equal(m.status, 200); assert.ok([201, 404, 409].includes(v.status), String(v.status));
      assert.equal(await inTenant((tx) => tx.appointment.count({ where: { patientId: b.id } })), 0); assert.equal(await inTenant((tx) => tx.appointment.count({ where: { patientId: a.id } })), v.status === 201 ? 1 : 0);
    }
  });
});
