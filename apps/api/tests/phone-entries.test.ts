import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { hashToken } from "@hms/auth";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

/** What a phone in a ward without signal sends later: each entry once, with the time it was made, and never over something newer. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture;
let nurse = "", nurse2 = "", desk = "", doctor = "", nurseId = "";
let visit = "", admission = "", patientId = "";
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: object, key?: string) => {
  const r = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...(key ? { "idempotency-key": key } : {}) }, payload });
  return { status: r.statusCode, body: r.json() };
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const book = async (name: string) => {
  const p = (await call(desk, "POST", "/patients", { fullName: name })).body.id as string;
  return { p, a: (await call(desk, "POST", "/appointments", { patientId: p, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body.id as string };
};

before(async () => {
  app = await makeApp();
  T = await makeTenant("phone");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  const n = await addStaff(T, "NURSE", "Nurse One"); nurseId = n.id;
  nurse = await staffToken(app, n.phone);
  nurse2 = await staffToken(app, (await addStaff(T, "NURSE", "Nurse Two")).phone);
  desk = await staffToken(app, T.receptionist.phone); doctor = await staffToken(app, T.doctor.phone);
  const boss = await staffToken(app, (await addStaff(T, "ADMIN", "Boss")).phone);
  ({ a: visit, p: patientId } = await book("Ward Patient"));
  assert.equal((await call(desk, "PATCH", `/appointments/${visit}`, { status: "CHECKED_IN" })).status, 200);
  const w = (await call(boss, "POST", "/ipd/wards", { name: "Ward", kind: "GENERAL", dailyRatePaise: 1, bedCount: 1 })).body;
  const bed = await inTenant((tx) => tx.bed.findFirstOrThrow({ where: { wardId: w.id } }));
  admission = (await call(boss, "POST", "/ipd/admissions", { patientId, bedId: bed.id, doctorId: T.doctor.id, reason: "Fever" })).body.id;
  await inTenant((tx) => tx.admission.update({ where: { id: admission }, data: { admittedAt: new Date(Date.now() - 5 * 3_600_000) } }));
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("entries a phone sends later", () => {
  it("a ward note sent twice, or twice at once, is written once with the time it was made", async () => {
    const key = randomUUID(), body = { kind: "VITALS", vitals: { pulse: 88, spo2: 97 }, recordedAt: ago(40) };
    const both = await Promise.all([1, 2, 3].map(() => call(nurse, "POST", `/ipd/admissions/${admission}/notes`, body, key)));
    assert.deepEqual(both.map((r) => r.status), [201, 201, 201]);
    assert.equal(new Set(both.map((r) => r.body.id)).size, 1, "all three answers are about the same note");
    const seen = (await call(nurse, "GET", `/ipd/admissions/${admission}`)).body.notes;
    assert.equal(seen.length, 1);
    assert.equal(seen[0].recordedAt, body.recordedAt);
    assert.equal(seen[0].sentLate, true);
    // Without a key, as the ward screen sends it, two notes are two notes.
    for (let i = 0; i < 2; i++) assert.equal((await call(nurse, "POST", `/ipd/admissions/${admission}/notes`, { kind: "NOTE", text: "Slept well" })).status, 201);
    assert.equal((await call(nurse, "GET", `/ipd/admissions/${admission}`)).body.notes.length, 3);
  });

  it("the same id for something else, or from someone else, is refused", async () => {
    const key = randomUUID(), body = { kind: "NOTE", text: "Took lunch" };
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${admission}/notes`, body, key)).status, 201);
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${admission}/notes`, { ...body, text: "Refused lunch" }, key)).status, 422);
    assert.equal((await call(nurse2, "POST", `/ipd/admissions/${admission}/notes`, body, key)).status, 422);
    assert.equal((await call(nurse, "POST", `/ipd/admissions/${admission}/notes`, body, "1")).status, 400);
  });

  it("an entry with an impossible or old time is refused, not changed", async () => {
    const send = (recordedAt: string) => call(nurse, "POST", `/ipd/admissions/${admission}/notes`, { kind: "NOTE", text: "x", recordedAt }, randomUUID());
    const future = await send(new Date(Date.now() + 3_600_000).toISOString());
    assert.deepEqual([future.status, future.body.code], [400, "CLOCK_AHEAD"]);
    const old = await send(ago(25 * 60)); assert.deepEqual([old.status, old.body.code], [409, "TOO_OLD"]);
    assert.equal((await send(ago(6 * 60))).status, 400, "before the patient was admitted");
  });

  it("older vitals never go over newer ones unless the nurse says so", async () => {
    const put = (body: object, key = randomUUID()) => call(nurse, "PUT", `/appointments/${visit}/vitals`, body, key);
    assert.equal((await call(nurse2, "PUT", `/appointments/${visit}/vitals`, { pulse: 120, spo2: 91 })).status, 200);
    const late = { pulse: 80, spo2: 98, recordedAt: ago(30) }, key = randomUUID();
    const r = await put(late, key);
    assert.deepEqual([r.status, r.body.code, r.body.saved.pulse], [409, "NEWER_READINGS", 120]);
    // A reading nobody else took is added; the newer ones stay.
    assert.equal((await put({ weightKg: 60, recordedAt: ago(30) })).body.vitals.pulse, 120);
    // The refusal did not use up the entry's id: the nurse looks at both and decides.
    assert.equal((await put({ ...late, replaceNewer: true }, key)).body.vitals.pulse, 80);
    const c = await inTenant((tx) => tx.consultation.findFirstOrThrow({ where: { appointmentId: visit } }));
    assert.equal(c.vitalsBy, nurseId);
  });

  it("refuses an upper pressure below the lower one, and an empty form", async () => {
    assert.equal((await call(nurse, "PUT", `/appointments/${visit}/vitals`, { bpSystolic: 80, bpDiastolic: 120 })).status, 400);
    assert.equal((await call(nurse, "PUT", `/appointments/${visit}/vitals`, { recordedAt: ago(1) })).status, 400);
  });

  it("a check-in sent twice makes one bill, and one that someone else did says so", async () => {
    const { a } = await book("Desk Patient");
    const key = randomUUID(), body = { status: "CHECKED_IN", recordedAt: ago(5) };
    const r = await Promise.all([call(desk, "PATCH", `/appointments/${a}`, body, key), call(desk, "PATCH", `/appointments/${a}`, body, key)]);
    assert.deepEqual(r.map((x) => [x.status, x.body.status]), [[200, "CHECKED_IN"], [200, "CHECKED_IN"]]);
    assert.equal(await inTenant((tx) => tx.invoice.count({ where: { appointmentId: a } })), 1);
    const other = await call(desk, "PATCH", `/appointments/${a}`, body, randomUUID());
    assert.deepEqual([other.status, other.body.code], [409, "ALREADY"]);
  });

  it("keys belong to one hospital", async () => {
    const O = await makeTenant("phone2");
    try {
      const other = await staffToken(app, O.receptionist.phone), key = randomUUID();
      const p = (await call(other, "POST", "/patients", { fullName: "Elsewhere" })).body.id;
      const a = (await call(other, "POST", "/appointments", { patientId: p, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body.id;
      assert.equal((await call(other, "PATCH", `/appointments/${a}`, { status: "CHECKED_IN" }, key)).status, 200);
      const { a: mine } = await book("Same Key");
      assert.equal((await call(desk, "PATCH", `/appointments/${mine}`, { status: "CHECKED_IN" }, key)).status, 200);
    } finally { await cleanupTenant(O); }
  });
});

describe("the sample screen", () => {
  it("only looks at a label, and never checks a patient in", async () => {
    const boss = await staffToken(app, (await addStaff(T, "ADMIN", "Lab Boss")).phone);
    const test = (await call(boss, "GET", "/lab/tests")).body[0];
    const order = (await call(boss, "POST", "/lab/orders", { patientId, testIds: [test.id] })).body;
    const look = await call(boss, "POST", "/scan", { code: order.orderNo, action: "look" });
    assert.deepEqual([look.body.outcome, look.body.order.status], ["INFO", "ORDERED"]);
    assert.equal((await call(boss, "GET", `/lab/orders/${order.id}`)).body.status, "ORDERED", "nothing was collected yet");
    const { p } = await book("Wristband");
    const no = (await call(boss, "GET", `/patients/${p}`)).body.patientNo;
    assert.equal((await call(boss, "POST", "/scan", { code: no, action: "look" })).body.outcome, "NOT_FOUND");
    assert.equal(await inTenant((tx) => tx.appointment.count({ where: { patientId: p, status: "CHECKED_IN" } })), 0);
  });
});

describe("a person's own shifts", () => {
  it("are shown to them without the whole roster", async () => {
    const boss = await staffToken(app, (await addStaff(T, "ADMIN", "Roster Boss")).phone);
    const date = new Date(Date.now() + 5.5 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    for (const identityId of [nurseId, T.doctor.id]) assert.equal((await call(boss, "POST", "/roster/shifts", { identityId, date, startTime: "08:00", endTime: "16:00" })).status, 201);
    assert.equal((await call(nurse, "GET", "/roster")).status, 403);
    const mine = (await call(nurse, "GET", "/roster/me")).body.shifts;
    assert.deepEqual(mine.map((s: { date: string; startTime: string }) => [s.date, s.startTime]), [[date, "08:00"]]);
  });
});

describe("a phone that lost the answer to its renewal", () => {
  const signIn = async () => (await app.inject({ method: "POST", url: "/auth/login", payload: { phone: T.doctor.phone, password: "Test@12345", client: "mobile" } })).json() as { token: string; refreshToken: string };
  const renew = (refreshToken: string) => app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } });
  const longAgo = (token: string) => admin.refreshToken.update({ where: { tokenHash: hashToken(token) }, data: { usedAt: new Date(Date.now() - 3 * 3_600_000) } });
  const quietSince = (token: string) => { const sid = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).sid as string; return admin.session.update({ where: { id: sid }, data: { lastActiveAt: new Date(Date.now() - 4 * 3_600_000) } }); };

  it("is still signed in hours later, as long as nobody used the new token", async () => {
    const s = await signIn();
    const first = await renew(s.refreshToken); // the answer never arrived
    await longAgo(s.refreshToken); await quietSince(s.token);
    const again = await renew(s.refreshToken);
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().refreshToken, first.json().refreshToken);
    assert.equal((await call(again.json().token, "GET", "/me")).status, 200);
  });

  it("but an old token that comes back after the new one was used ends the session", async () => {
    const s = await signIn();
    const next = (await renew(s.refreshToken)).json();
    assert.equal((await renew(next.refreshToken)).statusCode, 200);
    await longAgo(s.refreshToken); await quietSince(s.token);
    assert.equal((await renew(s.refreshToken)).statusCode, 401);
    assert.equal((await renew(next.refreshToken)).statusCode, 401);
  });

  it("and so does one that comes back after the session was used again", async () => {
    const s = await signIn();
    await renew(s.refreshToken);
    await longAgo(s.refreshToken); // the session's last use, at sign-in just now, is after that
    assert.equal((await renew(s.refreshToken)).statusCode, 401);
  });

  it("an emergency arrival sent again after a lost answer is registered once", async () => {
    const key = randomUUID(), body = { patientLabel: "Unknown man, blue shirt", complaint: "Road accident", triage: 2 };
    const [one, two] = [await call(nurse, "POST", "/er/visits", body, key), await call(nurse, "POST", "/er/visits", body, key)];
    assert.deepEqual([one.status, two.status, two.body.id], [201, 201, one.body.id]);
    assert.equal((await call(nurse, "GET", "/er/board")).body.visits.length, 1);
  });

  it("a visit is not closed over a doctor's unsigned note, which would lock it", async () => {
    const { a } = await book("Unsigned Note");
    const move = (status: string) => call(desk, "PATCH", `/appointments/${a}`, { status });
    assert.equal((await move("CHECKED_IN")).status, 200);
    assert.equal((await call(nurse, "PUT", `/appointments/${a}/vitals`, { pulse: 80 })).status, 200);
    assert.equal((await call(doctor, "PUT", `/appointments/${a}/consultation`, { complaints: "Cough", diagnosis: "Viral fever" })).status, 200);
    const r = await move("COMPLETED");
    assert.deepEqual([r.status, r.body.code], [409, "NOTE_OPEN"]);
    assert.equal((await call(doctor, "POST", `/appointments/${a}/consultation/complete`, {})).status, 200, "the doctor can still sign it");
    // Readings alone are not a doctor's note: a visit nobody wrote about can be closed at the desk.
    const { a: plain } = await book("No Note");
    await call(desk, "PATCH", `/appointments/${plain}`, { status: "CHECKED_IN" });
    await call(nurse, "PUT", `/appointments/${plain}/vitals`, { pulse: 80 });
    await call(desk, "PATCH", `/appointments/${plain}`, { status: "IN_PROGRESS" });
    assert.equal((await call(desk, "PATCH", `/appointments/${plain}`, { status: "COMPLETED" })).status, 200);
  });
});
