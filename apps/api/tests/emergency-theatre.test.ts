import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CHECKLIST, unanswered, type Phase } from "@hms/clinical-safety/surgery";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", doc = "", nurse = "", nurse2 = "", other = "", ward = "", theatre = "", surgeon2 = "";
const HOUR = 3_600_000;
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
let n = 0;
const person = async (allergy?: string) => {
  const p = (await call(rec, "POST", "/patients", { fullName: `Casualty ${"ABCDEFGHIJKLMNOP"[n]}${"ABCDEFGHIJKLMNOP"[n++]}`, notDuplicate: true })).body.id as string;
  if (allergy) await call(nurse, "PUT", `/patients/${p}/allergies`, { status: "RECORDED", allergies: [{ text: allergy }], basedOn: [] }); else await call(nurse, "PUT", `/patients/${p}/allergies`, { status: "NONE_KNOWN", allergies: [], basedOn: [] });
  return p;
};
const arrive = async (patientId?: string) => (await call(nurse, "POST", "/er/visits", patientId ? { patientId, complaint: "Chest pain", triage: 2 } : { unknown: true })).body.id as string;
const bed = async () => (await inTenant((tx) => tx.bed.create({ data: { tenantId: T.tenantId, wardId: ward, code: `E-${++n}` } }))).id;
const visit = async (id: string) => (await call(nurse, "GET", `/er/visits/${id}`)).body;

before(async () => {
  app = await makeApp(); T = await makeTenant("erot"); O = await makeTenant("erot2");
  await admin.tenant.updateMany({ where: { id: { in: [T.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Boss")).phone); rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister Mary")).phone); nurse2 = await staffToken(app, (await addStaff(T, "NURSE", "Sister Anu")).phone);
  surgeon2 = (await addStaff(T, "DOCTOR", "Dr Second")).id; other = await staffToken(app, O.doctor.phone);
  ward = (await call(adm, "POST", "/ipd/wards", { name: "Medical", kind: "GENERAL", dailyRatePaise: 0, bedCount: 1 })).body.id;
  theatre = (await call(adm, "POST", "/ot/theatres", { name: "OT 1" })).body.id;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("emergency", () => {
  it("one press registers someone nobody can name; they count as level 1 until someone triages", async () => {
    const r = await call(rec, "POST", "/er/visits", { unknown: true }); assert.equal(r.status, 201);
    const row = async () => (await call(nurse, "GET", "/er/board")).body.visits.find((v: { id: string }) => v.id === r.body.id);
    assert.equal((await row()).triage, 1); assert.equal((await row()).triagedAt, null);
    assert.equal((await call(rec, "PATCH", `/er/visits/${r.body.id}`, { triage: 3 })).status, 403);
    assert.equal((await call(nurse, "PATCH", `/er/visits/${r.body.id}`, { triage: 3, complaint: "Fall from a scooter", patientLabel: "Man, about 40, blue shirt" })).status, 200);
    assert.ok((await row()).triagedAt); assert.equal((await row()).complaint, "Fall from a scooter"); assert.equal((await visit(r.body.id)).entries[0].kind, "TRIAGE");
    assert.equal((await call(rec, "POST", "/er/visits", { patientLabel: "Someone" })).status, 400, "a named arrival still needs what is wrong and how urgent");
    const desk = (await call(rec, "POST", "/er/visits", { patientLabel: "Ravi", complaint: "Cough", triage: 5 })).body; assert.equal(desk.triagedAt, null, "the desk's guess is not a triage");
  });
  it("keeps every note and reading in order; one can be taken out, not rewritten", async () => {
    const id = await arrive(), add = (b: object, t = nurse) => call(t, "POST", `/er/visits/${id}/entries`, b);
    assert.equal((await add({ text: "x y" }, rec)).status, 403); assert.equal((await add({ text: "Seen" }, other)).status, 404); assert.equal((await add({})).status, 400); assert.equal((await add({ vitals: { systolic: 80, diastolic: 120 } })).status, 400);
    await add({ text: "Two IV lines", vitals: { pulse: 120 } }); const second = (await add({ vitals: { pulse: 40 } })).body;
    assert.equal((await visit(id)).vitals.pulse, 40);
    assert.deepEqual((await Promise.all([call(nurse, "POST", `/er/entries/${second.id}/withdraw`, { reason: "Read off the wrong monitor" }), call(nurse2, "POST", `/er/entries/${second.id}/withdraw`, { reason: "Wrong monitor" })])).map((x) => x.status).sort(), [200, 409]);
    const v = await visit(id); assert.equal(v.vitals.pulse, 120, "the reading before it counts again"); assert.ok(v.entries.find((e: { id: string }) => e.id === second.id).withdrawn.reason);
    assert.equal((await call(rec, "GET", `/er/visits/${id}`)).body.entries.length, 0, "the front desk does not read treatment");
  });
  it("a medicine passes the allergy check, and a red alert is a doctor's to answer", async () => {
    const id = await arrive(await person("Penicillin")), give = (b: object, t = nurse) => call(t, "POST", `/er/visits/${id}/medicines`, { name: "Amoxicillin 500 mg", dose: "500 mg", route: "By mouth", ...b });
    assert.equal((await give({})).status, 400, "whose order is it?"); assert.equal((await give({ orderedBy: T.receptionist.id })).status, 400);
    const n1 = await give({ orderedBy: T.doctor.id }); assert.equal(n1.status, 409); assert.equal(n1.body.code, "DOCTOR_NEEDED");
    const d1 = await give({}, doc); assert.equal(d1.body.code, "SAFETY_ALERTS");
    assert.equal((await give({ overrides: d1.body.alerts.map((a: { key: string }) => ({ key: a.key, reason: "Tolerated it last month, allergy doubtful", code: "RECORD_IS_WRONG" })) }, doc)).status, 201);
    assert.equal((await call(nurse, "POST", `/er/visits/${id}/medicines`, { name: "Ondansetron 4 mg", dose: "4 mg", route: "IV", orderedBy: T.doctor.id })).status, 201);
    const m = (await visit(id)).medicines; assert.equal(m.length, 2); assert.ok(m.every((x: { outcome: string }) => x.outcome === "GIVEN")); assert.ok(m[1].wentAhead.length);
    const out = (t: string) => call(t, "POST", `/er/medicines/${m[0].id}/not-given`, { reason: "It was for the patient in bay 2" });
    assert.equal((await out(rec)).status, 403); assert.equal((await out(other)).status, 404);
    assert.deepEqual((await Promise.all([out(nurse), out(nurse2)])).map((x) => x.status).sort(), [200, 409]);
    const gone = (await visit(id)).medicines[0]; assert.equal(gone.outcome, "NOT_DONE"); assert.match(gone.withdrawn.reason, /bay 2/); assert.ok(gone.withdrawn.by);
  });
  it("a note that names a medicine runs the same check", async () => {
    const id = await arrive(await person("Penicillin")), note = (b: object, t = doc) => call(t, "POST", `/er/visits/${id}/entries`, b);
    const no = await note({ text: "Inj. Amoxicillin 1 g IV given" }); assert.equal(no.status, 409); assert.equal(no.body.code, "SAFETY_ALERTS");
    assert.equal((await call(nurse, "PATCH", `/er/visits/${id}`, { notes: "Inj. Amoxicillin 1 g IV given" })).status, 409, "whichever way it is written");
    assert.equal((await note({ text: "Inj. Amoxicillin 1 g IV given", overrides: no.body.alerts.map((a: { key: string }) => ({ key: a.key, reason: "Skin test done, no reaction seen" })) })).status, 201);
    assert.match((await visit(id)).entries[0].wentAhead, /Skin test/);
    assert.equal((await note({ text: "Wound washed, dressing applied" }, nurse)).status, 201, "ordinary words ask nothing");
  });
  it("when an unknown patient is identified, what was already given is compared with their allergies", async () => {
    const id = await arrive(); assert.equal((await call(doc, "POST", `/er/visits/${id}/medicines`, { name: "Amoxicillin 500 mg", dose: "500 mg", route: "IV", overrides: await (async () => { const c = (await call(doc, "POST", `/er/visits/${id}/medicines/check`, { name: "Amoxicillin 500 mg" })).body; return c.alerts.filter((a: { level: string }) => a.level !== "INFO").map((a: { key: string }) => ({ key: a.key })); })() })).status, 201);
    const known = await call(nurse, "PATCH", `/er/visits/${id}`, { patientId: await person("Penicillin") });
    assert.equal(known.status, 200); assert.equal(known.body.warnings.length, 1); assert.match(known.body.warnings[0], /allergic to Penicillin/);
  });
  it("admits in one step, or not at all, and only once", async () => {
    const id = await arrive(), b = await bed(), p = await person(), go = (body: object, t = nurse) => call(t, "POST", `/er/visits/${id}/admit`, { bedId: b, doctorId: T.doctor.id, ...body });
    assert.equal((await go({}, other)).status, 404); assert.equal((await go({})).body.code, "NEEDS_PATIENT");
    assert.equal((await go({ patientId: p, doctorId: T.receptionist.id })).status, 400);
    const taken = await bed(); await inTenant((tx) => tx.bed.update({ where: { id: taken }, data: { status: "CLEANING" } }));
    assert.equal((await go({ patientId: p, bedId: taken })).status, 409); assert.equal((await visit(id)).status, "WAITING", "nothing was half done"); assert.equal((await visit(id)).patientId, null);
    const two = await Promise.all([go({ patientId: p }), go({ patientId: p }, nurse2)]); assert.deepEqual(two.map((x) => x.status).sort(), [201, 409]);
    const v = await visit(id); assert.equal(v.status, "ADMITTED"); assert.equal(v.patientId, p);
    assert.equal((await call(nurse, "GET", `/ipd/admissions/${v.admissionId}`)).body.emergency.id, id);
    assert.equal(await inTenant((tx) => tx.admission.count({ where: { patientId: p } })), 1);
    assert.equal((await call(nurse, "POST", `/er/visits/${id}/entries`, { text: "Late note" })).status, 409);
  });
});

describe("theatre", () => {
  const answers = (p: Phase, change: object = {}) => ({ ...Object.fromEntries(CHECKLIST[p].items.map((i) => [i.key, i.options ? i.options[0]!.value : "YES"])), ...change });
  let at = Date.now() + HOUR;
  const book = async (o: object = {}) => { const start = at; at += 2 * HOUR; return call(doc, "POST", "/ot/surgeries", { theatreId: theatre, patientId: await person(), procedure: "Hernia repair", surgeonId: T.doctor.id, start: new Date(start), end: new Date(start + HOUR), ...o }); };
  const check = (id: string, phase: Phase, o: object = {}, t = nurse) => call(t, "POST", `/ot/surgeries/${id}/checks`, { phase, answers: answers(phase), ...o });
  const act = (id: string, body: object, t = doc) => call(t, "POST", `/ot/surgeries/${id}/act`, body);
  it("knows when a stop is complete", () => { for (const p of ["SIGN_IN", "TIME_OUT", "SIGN_OUT"] as const) { assert.equal(unanswered(p, answers(p)), null); for (const i of CHECKLIST[p].items) assert.equal(unanswered(p, answers(p, { [i.key]: undefined }))?.key, i.key); } });
  it("runs the checklist in order, once, by nurse or surgeon, and it cannot be half answered", async () => {
    const id = (await book()).body.id;
    assert.equal((await check(id, "SIGN_IN", {}, rec)).status, 403); assert.equal((await check(id, "SIGN_IN", {}, other)).status, 404);
    assert.equal((await check(id, "TIME_OUT")).status, 409, "sign in first"); assert.equal((await check(id, "SIGN_IN", { answers: answers("SIGN_IN", { allergy: "MAYBE" }) })).body.item, "allergy");
    assert.equal((await act(id, { action: "start" })).body.code, "CHECKLIST_OPEN");
    assert.deepEqual((await Promise.all([check(id, "SIGN_IN"), check(id, "SIGN_IN", {}, nurse2)])).map((x) => x.status).sort(), [201, 409]);
    assert.equal((await check(id, "SIGN_OUT")).status, 409); assert.equal((await check(id, "TIME_OUT")).status, 201);
    assert.equal((await act(id, { action: "arrive" })).status, 200); assert.equal((await act(id, { action: "start" })).status, 200);
    assert.equal((await act(id, { action: "complete", outcome: "Mesh placed", at: new Date(Date.now() - 2 * HOUR) })).status, 400, "cannot end before it began");
    assert.equal((await act(id, { action: "complete", outcome: "Mesh placed" })).status, 200);
    assert.equal((await act(id, { action: "leave" })).body.code, "CHECKLIST_OPEN"); const out = await check(id, "SIGN_OUT"); assert.equal(out.status, 201);
    assert.equal((await check(id, "SIGN_OUT", { correctsId: out.body.id })).status, 400); assert.equal((await check(id, "SIGN_OUT", { correctsId: out.body.id, reason: "Specimen was sent", answers: answers("SIGN_OUT", { specimen: "YES" }) })).status, 201);
    assert.equal((await act(id, { action: "leave" })).status, 200);
    const s = (await call(nurse, "GET", `/ot/surgeries/${id}`)).body; assert.deepEqual(s.stops, ["SIGN_IN", "TIME_OUT", "SIGN_OUT"]); assert.equal(s.checks.length, 3); assert.ok(s.arrivedAt && s.startedAt && s.endedAt && s.leftAt); assert.match(s.checklistCredit, /World Health Organization 2009/);
  });
  it("an emergency goes on without it, with the reason kept", async () => {
    const id = (await book()).body.id; assert.equal((await act(id, { action: "start", checklistReason: "Ruptured ectopic, straight to theatre" })).status, 200);
    assert.match((await call(nurse, "GET", `/ot/surgeries/${id}`)).body.notes, /Went on without sign in and time out: Ruptured ectopic/);
  });
  it("says what a booking clashes with", async () => {
    const a = (await book()).body, clash = await call(doc, "POST", "/ot/surgeries", { theatreId: theatre, patientId: await person(), procedure: "Appendix", surgeonId: surgeon2, start: a.scheduledStart, end: a.scheduledEnd });
    assert.equal(clash.status, 409); assert.match(clash.body.error, /OT 1 is already booked from .* to/);
  });
});
