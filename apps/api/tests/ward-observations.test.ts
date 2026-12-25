import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { DEFAULT_WARD_SETTINGS, remindWardAlerts } from "@hms/db/ward";
import { nextDue } from "../src/observations";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", doc = "", doc2 = "", nurse = "", nurse2 = "", other = "";
let beds: { id: string }[] = [];
const MIN = 60_000;
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown, headers: object = {}) => {
  const res = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.rawPayload };
};
/** Every reading that scores nothing. */
const well = { respRate: 16, spo2: 98, oxygen: false, systolic: 120, diastolic: 60, pulse: 70, acvpu: "A", temperatureC: 37 };
let n = 0;
const stay = async (o: { ageYears?: number; gender?: string; pregnant?: boolean } = {}) => {
  const p = (await call(rec, "POST", "/patients", { fullName: `Ward Patient ${["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen"][n]}`, gender: o.gender ?? "MALE", ...(o.ageYears === undefined ? {} : { ageYears: o.ageYears }) })).body;
  const a = await call(rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: beds[n++]!.id, doctorId: T.doctor.id, reason: "Fever", pregnant: o.pregnant });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  return a.body.id as string;
};
const obs = (id: string, vitals: object, token = nurse, more: object = {}, headers = {}) => call(token, "POST", `/ipd/admissions/${id}/notes`, { kind: "VITALS", vitals, ...more }, headers);
const chart = async (id: string) => (await call(nurse, "GET", `/ipd/admissions/${id}/observations`)).body;
const openAlerts = async (id: string) => (await call(nurse, "GET", "/ipd/alerts")).body.filter((a: { admissionId: string }) => a.admissionId === id);

before(async () => {
  app = await makeApp();
  T = await makeTenant("wobs"); O = await makeTenant("wobs2");
  for (const f of [T, O]) await admin.tenantFeatureOverride.create({ data: { tenantId: f.tenantId, feature: "ipd", enabled: true, setBy: f.doctor.id } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Ward Admin")).phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister Mary")).phone); nurse2 = await staffToken(app, (await addStaff(T, "NURSE", "Sister Anu")).phone);
  doc = await staffToken(app, T.doctor.phone); doc2 = await staffToken(app, (await addStaff(T, "DOCTOR", "Dr Cover")).phone);
  rec = await staffToken(app, T.receptionist.phone); other = await staffToken(app, O.doctor.phone);
  const w = (await call(adm, "POST", "/ipd/wards", { name: "Medical", kind: "GENERAL", dailyRatePaise: 0, bedCount: 17 })).body;
  beds = await inTenant((tx) => tx.bed.findMany({ where: { wardId: w.id }, orderBy: { code: "asc" } }));
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("the early-warning score on the ward", () => {
  it("is worked out by the server and kept with the readings", async () => {
    const id = await stay({ ageYears: 60 });
    const r = await obs(id, { ...well, pulse: 115, respRate: 22 });
    assert.equal(r.status, 201);
    assert.equal(r.body.score.total, 4); assert.equal(r.body.score.level, 1);
    assert.deepEqual(await openAlerts(id), [], "a low score calls nobody");
    const w = (await chart(id)).watch;
    assert.equal(w.due.state, "OK"); assert.equal(w.due.everyMinutes, DEFAULT_WARD_SETTINGS.everyMinutes.low);
  });

  it("gives no total while something is missing, says what, and keeps the set due", async () => {
    const id = await stay({ ageYears: 60 });
    const r = await obs(id, { pulse: 80, temperatureC: 37 });
    assert.equal(r.body.score.total, null);
    assert.deepEqual(r.body.score.missing, ["respRate", "spo2", "oxygen", "systolic", "acvpu"]);
    const w = (await chart(id)).watch;
    assert.equal(w.due.why, "INCOMPLETE"); assert.notEqual(w.due.state, "OK");
  });

  it("an incomplete set with a red reading still calls someone", async () => {
    const id = await stay({ ageYears: 60 });
    await obs(id, { systolic: 85 });
    const [a] = await openAlerts(id);
    assert.equal(a.level, 2); assert.equal(a.complete, false); assert.equal(a.score, 3);
  });

  it("scale 2 is a doctor's decision with a reason, and changes later sets only", async () => {
    const id = await stay({ ageYears: 60 }), low = { ...well, spo2: 90 };
    const before = await obs(id, low);
    assert.equal(before.body.score.points.spo2, 3);
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${id}/plan`, { spo2Scale: 2, reason: "Told by phone" })).status, 403);
    assert.equal((await call(doc, "POST", `/ipd/admissions/${id}/plan`, { spo2Scale: 2 })).status, 400, "no reason");
    assert.equal((await call(doc, "POST", `/ipd/admissions/${id}/plan`, { spo2Scale: 2, reason: "Hypercapnic failure on blood gas, target 88 to 92" })).status, 201);
    const after = await obs(id, low);
    assert.equal(after.body.score.points.spo2, 0); assert.equal(after.body.score.scale, 2);
    assert.equal((await obs(id, { ...well, spo2: 97, oxygen: true })).body.score.points.spo2, 3, "too much oxygen counts on scale 2");
    const sets = (await chart(id)).sets;
    assert.equal(sets[0].score.points.spo2, 3, "what was shown then stays");
  });

  it("gives no score under 16 or in pregnancy, asks when it is not known, and shows the hospital's own ranges only once it has set some", async () => {
    const child = await stay({ ageYears: 9 }), mother = await stay({ ageYears: 28, gender: "FEMALE", pregnant: true }), unknown = await stay({ ageYears: 28, gender: "FEMALE" });
    const fast = { ...well, pulse: 140 };
    let c = (await obs(child, fast)).body.score;
    assert.deepEqual([c.total, c.why, c.level, c.outside], [null, "UNDER_16", 0, []], "no ranges are supplied");
    assert.equal((await obs(mother, fast)).body.score.why, "PREGNANT");
    assert.deepEqual([...(await openAlerts(child)), ...(await openAlerts(mother))], []);
    const u = (await obs(unknown, well)).body.score;
    assert.deepEqual([u.total, u.why], [null, "ASK_PREGNANCY"]);
    const answered = (await obs(unknown, well, nurse, { pregnant: false })).body.score;
    assert.deepEqual([answered.total, answered.why], [0, null], "a nurse can answer it with the readings");
    const settings = { ...DEFAULT_WARD_SETTINGS, ranges: [{ group: "CHILD", fromMonths: 72, toMonths: 144, reading: "pulse", low: 60, high: 120 }] };
    assert.equal((await call(adm, "PUT", "/ipd/settings", settings)).status, 200);
    c = (await obs(child, fast)).body.score;
    assert.deepEqual(c.outside, [{ reading: "pulse", side: "HIGH" }]); assert.equal(c.total, null);
  });

  it("refuses readings that cannot be right", async () => {
    const id = await stay({ ageYears: 60 });
    for (const v of [{ temperatureC: 98.6 }, { pulse: 12 }, { systolic: 80, diastolic: 120 }, { oxygenLitres: 4 }, { acvpu: "X" }, {}]) assert.equal((await obs(id, v)).status, 400, JSON.stringify(v));
  });
});

describe("who has to come", () => {
  it("an alert stays open until a named person says what they did, and is answered once", async () => {
    const id = await stay({ ageYears: 60 });
    await obs(id, { ...well, systolic: 85, pulse: 135, respRate: 22 });
    let [a] = await openAlerts(id);
    assert.equal(a.level, 4); assert.equal(a.score, 8);
    await obs(id, well);
    assert.equal((await openAlerts(id)).length, 1, "looking better does not answer it");
    assert.equal((await call(rec, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: "Told someone" })).status, 403);
    assert.equal((await call(other, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: "Told someone" })).status, 404);
    assert.equal((await call(doc, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: " " })).status, 400);
    const both = await Promise.all([call(doc, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: "Fluids started, seen at the bedside" }), call(doc2, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: "On my way" })]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
    [a] = await openAlerts(id); assert.equal(a, undefined);
    const told = (await chart(id)).alerts[0].acknowledged; assert.ok(told.by && told.action);
  });

  it("does not call again for the same thing, and does when it gets worse or comes back", async () => {
    const id = await stay({ ageYears: 60 }), medium = { ...well, pulse: 115, respRate: 22, temperatureC: 38.5 };
    const answer = async () => { const [a] = await openAlerts(id); assert.ok(a); assert.equal((await call(nurse, "POST", `/ipd/alerts/${a.id}/acknowledge`, { action: "Told Dr Cover by phone" })).status, 200); };
    await obs(id, medium); await answer();
    await obs(id, medium); assert.equal((await openAlerts(id)).length, 0, "the same score, already seen");
    await obs(id, { ...medium, temperatureC: 39.5 }); assert.equal((await openAlerts(id))[0].score, 6, "worse"); await answer();
    await obs(id, well); await obs(id, medium); assert.equal((await openAlerts(id)).length, 1, "it had settled and came back");
  });

  it("two sets saved at the same moment leave one open alert", async () => {
    const id = await stay({ ageYears: 60 });
    const r = await Promise.all([obs(id, { ...well, systolic: 85 }), obs(id, { ...well, systolic: 85, pulse: 135, respRate: 22 }, nurse2)]);
    assert.deepEqual(r.map((x) => x.status), [201, 201]);
    assert.equal((await openAlerts(id)).length, 1);
  });

  it("the doctor's bell shows it, everyone's once nobody has answered, and the worker sends it again each time the hospital's limit passes", async () => {
    const id = await stay({ ageYears: 60 });
    await obs(id, { ...well, systolic: 85 });
    const bell = async (t: string) => (await call(t, "GET", "/inbox")).body.alerts.filter((x: { key: string; href: string }) => x.key.startsWith("ward-alert:") && x.href === `/ipd/${id}`);
    assert.equal((await bell(doc)).length, 1); assert.equal((await bell(nurse)).length, 0);
    assert.deepEqual((await call(rec, "GET", "/inbox")).body.alerts.filter((x: { key: string }) => x.key.startsWith("ward-alert")), [], "not the front desk");
    const [a] = await openAlerts(id);
    await inTenant((tx) => tx.deteriorationAlert.update({ where: { id: a.id }, data: { since: new Date(Date.now() - 31 * MIN) } }));
    const [mine] = await bell(nurse); assert.ok(mine, "every nurse sees it now"); assert.match(mine.key, /:2$/);
    assert.equal((await openAlerts(id))[0].reminders, 2);
    const runs = await Promise.all([remindWardAlerts(appDb, new Date(), [T.tenantId]), remindWardAlerts(appDb, new Date(), [T.tenantId])]);
    assert.ok(runs[0]!.reminded + runs[1]!.reminded >= 1);
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "ward.alert_reminder", entityId: id } })), 1, "two workers at once send it once");
    assert.equal((await remindWardAlerts(appDb, new Date(), [T.tenantId])).reminded, 0);
  });
});

describe("putting a mistake right", () => {
  it("keeps the first entry, needs a reason, scores again and settles the alert it caused", async () => {
    const id = await stay({ ageYears: 60 });
    const wrong = (await obs(id, { ...well, systolic: 80 })).body;
    assert.equal((await openAlerts(id)).length, 1);
    const url = `/ipd/admissions/${id}/notes/${wrong.id}/correct`;
    assert.equal((await call(nurse, "POST", url, { vitals: well })).status, 400);
    assert.equal((await call(rec, "POST", url, { vitals: well, reason: "Misread" })).status, 403);
    const two = await Promise.all([call(nurse, "POST", url, { vitals: { ...well, systolic: 118 }, reason: "Typed 80 for 118" }), call(nurse2, "POST", url, { vitals: well, reason: "Misread" })]);
    assert.deepEqual(two.map((x) => x.status).sort(), [201, 409], "corrected once");
    assert.deepEqual(await openAlerts(id), [], "nobody is called for a typing mistake");
    const page = (await call(nurse, "GET", `/ipd/admissions/${id}`)).body;
    assert.equal(page.notes.filter((x: { kind: string }) => x.kind === "VITALS").length, 1);
    assert.equal(page.replaced[0].vitals.systolic, 80); assert.ok(page.replaced[0].why);
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRaw`UPDATE hms.admission_notes SET vitals = '{}' WHERE id = ${wrong.id}::uuid`; }), /permission denied/);
  });

  it("an entry for the wrong patient is taken out, and the set before it counts again", async () => {
    const id = await stay({ ageYears: 60 });
    await obs(id, { ...well, systolic: 85 });
    const [a] = await openAlerts(id);
    const wrong = (await obs(id, { ...well, systolic: 70, pulse: 140, respRate: 26 })).body;
    assert.equal((await openAlerts(id))[0].level, 4);
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${id}/notes/${wrong.id}/correct`, { withdraw: true, reason: "Readings of bed 4" })).status, 201);
    const [now] = await openAlerts(id);
    assert.equal(now.level, 2, "the first alert was never answered, so it stands again"); assert.notEqual(now.id, a.id);
    assert.equal((await chart(id)).watch.latest.vitals.systolic, 85);
  });

  it("the same entry sent twice by a phone is one entry", async () => {
    const id = await stay({ ageYears: 60 }), key = { "idempotency-key": randomUUID() };
    const [x, y] = [await obs(id, well, nurse, {}, key), await obs(id, well, nurse, {}, key)];
    assert.equal(x.body.id, y.body.id); assert.equal((await chart(id)).sets.length, 1);
    assert.equal((await obs(id, { ...well, pulse: 71 }, nurse, {}, key)).status, 422);
  });
});

describe("when the next set is due", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 24, 6) + m * MIN), S = DEFAULT_WARD_SETTINGS;
  const score = (level: number, missing: string[] = []) => ({ scale: 1, points: {}, missing, total: missing.length ? null : 0, atLeast: 0, level, why: null, outside: [] }) as never;
  const plan = (intervalMinutes: number, intervalLevel: number) => ({ spo2Scale: 1, pregnant: null, intervalMinutes, intervalLevel, reason: "x", setBy: "x", createdAt: at(0) });
  it("follows the level, a doctor's plan only while no worse, and an incomplete set buys no time", () => {
    const due = (o: Partial<Parameters<typeof nextDue>[0]>, now = 0) => nextDue({ admittedAt: at(0), latest: null, complete: null, plan: null, settings: S, ...o }, at(now));
    const seen = (m: number, s: unknown) => ({ at: at(m), score: s as never });
    assert.equal(due({}, 5).why, "NEVER"); assert.equal(due({}, 5).state, "DUE"); assert.equal(due({}, 16).state, "LATE");
    for (const [level, every] of [[0, 720], [1, 240], [2, 60], [3, 60], [4, 30]] as const) { const s = seen(0, score(level)); assert.deepEqual(due({ latest: s, complete: s }).dueAt, at(every)); }
    const calm = seen(0, score(1)), worse = seen(0, score(3));
    assert.deepEqual(due({ latest: calm, complete: calm, plan: plan(480, 1) }).dueAt, at(480));
    assert.deepEqual(due({ latest: worse, complete: worse, plan: plan(480, 1) }).dueAt, at(60), "the plan was made for someone less ill");
    assert.deepEqual(due({ latest: seen(100, score(0, ["acvpu"])), complete: calm }).dueAt, at(240), "still counted from the complete set");
    assert.deepEqual(due({ latest: seen(100, score(2, ["acvpu"])), complete: calm }).dueAt, at(160), "but a red reading brings it forward");
  });
  it("a hospital cannot ask for observations less often than the source allows, and only a ward manager sets it", async () => {
    const s = (await call(nurse, "GET", "/ipd/settings")).body; assert.match(s.credit, /Royal College of Physicians/);
    const { credit: _c, ...now } = s;
    assert.equal((await call(nurse, "PUT", "/ipd/settings", now)).status, 403);
    for (const bad of [{ none: 721 }, { low: 361 }, { urgent: 61 }, { high: 61 }]) assert.equal((await call(adm, "PUT", "/ipd/settings", { ...now, everyMinutes: { ...now.everyMinutes, ...bad } })).status, 400, JSON.stringify(bad));
    assert.equal((await call(adm, "PUT", "/ipd/settings", { ...now, remindMinutes: 10 })).status, 200);
    assert.equal((await call(other, "GET", "/ipd/settings")).body.remindMinutes, 15, "another hospital keeps its own");
  });
  it("the board shows score, what is due and allergies to the ward, and only who is where to the front desk", async () => {
    const all = (t: string) => call(t, "GET", "/ipd/overview").then((r) => r.body.wards.flatMap((w: { beds: { admission: { care: unknown } | null }[] }) => w.beds).filter((b: { admission: unknown }) => b.admission).map((b: { admission: { care: unknown } }) => b.admission.care));
    assert.ok((await all(nurse)).every((c: { due: object } | null) => c?.due)); assert.ok((await all(rec)).every((c: unknown) => c === null));
  });
});

describe("fluids, handover and getting ready to go home", () => {
  it("adds up the day, and a corrected entry counts as its correction", async () => {
    const id = await stay({ ageYears: 60 }), add = (b: object, t = nurse) => call(t, "POST", `/ipd/admissions/${id}/fluids`, b);
    await inTenant((tx) => tx.admission.update({ where: { id }, data: { admittedAt: new Date(Date.now() - 3 * 86_400_000) } }));
    assert.equal((await add({ direction: "IN", kind: "URINE", ml: 100 })).status, 400); assert.equal((await add({ direction: "IN", kind: "IV", ml: 50_000 })).status, 400); assert.equal((await add({ direction: "IN", kind: "IV", ml: 500 }, rec)).status, 403);
    const f = (await add({ direction: "IN", kind: "IV", ml: 5000 })).body; await add({ direction: "IN", kind: "ORAL", ml: 200 }); await add({ direction: "OUT", kind: "URINE", ml: 400 });
    const fix = () => call(nurse, "POST", `/ipd/fluids/${f.id}/correct`, { ml: 500, reason: "One zero too many" });
    assert.deepEqual((await Promise.all([fix(), fix()])).map((x) => x.status).sort(), [201, 409]);
    const d = (await call(doc, "GET", `/ipd/admissions/${id}/fluids`)).body;
    assert.deepEqual([d.inMl, d.outMl, d.balanceMl], [700, 400, 300]);
    assert.equal(d.entries.find((e: { corrected: { was: number } | null }) => e.corrected).corrected.was, 5000);
  });
  it("a handover is taken by somebody else, once", async () => {
    const id = beds.length && (await call(nurse, "GET", "/ipd/round")).body[0].id;
    const h = (await call(nurse, "POST", `/ipd/admissions/${id}/handovers`, { shift: "NIGHT", situation: "Slept, pain settled", watchFor: "Urine output", toDo: "Dressing at 10 am" })).body;
    assert.equal((await call(nurse, "POST", `/ipd/handovers/${h.id}/take`)).status, 409);
    assert.deepEqual((await Promise.all([call(nurse2, "POST", `/ipd/handovers/${h.id}/take`), call(doc, "POST", `/ipd/handovers/${h.id}/take`)])).map((x) => x.status).sort(), [200, 409]);
  });
  it("two people cannot overwrite each other's draft, and nurses tick the ward's list", async () => {
    const id = (await call(nurse, "GET", "/ipd/round")).body[1].id, put = (t: string, version: number, course: string) => call(t, "PUT", `/ipd/admissions/${id}/discharge-plan`, { version, draft: { diagnosis: "Fever", course } });
    assert.equal((await put(nurse, 0, "x")).status, 403);
    assert.equal((await put(doc, 0, "Mine")).body.version, 1);
    const late = await put(doc2, 0, "Yours"); assert.equal(late.status, 409); assert.equal(late.body.draft.course, "Mine"); assert.equal(late.body.version, 1);
    assert.equal((await call(nurse, "PUT", `/ipd/admissions/${id}/ward-checks`, { checks: { lines: true } })).status, 200);
    const p = (await call(doc2, "GET", `/ipd/admissions/${id}/discharge-plan`)).body;
    assert.equal(p.draft.course, "Mine"); assert.equal(p.wardChecks.lines, true); assert.ok(p.wardBy);
    const tick = (t: string, checks: object) => call(t, "PUT", `/ipd/admissions/${id}/ward-checks`, { checks });
    assert.deepEqual((await Promise.all([tick(nurse, { papers: true }), tick(nurse2, { belongings: true }), tick(nurse, { lines: false })])).map((x) => x.status), [200, 200, 200]);
    assert.deepEqual((await call(doc, "GET", `/ipd/admissions/${id}/discharge-plan`)).body.wardChecks, { papers: true, belongings: true, lines: false }, "nobody undoes a colleague's tick");
  });
});
