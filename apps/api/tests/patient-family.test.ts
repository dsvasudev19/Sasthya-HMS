import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, patientToken, staffToken, type Fixture } from "./helpers";

/** The patient app: who may open whose records, moving and cancelling a visit, files, devices, and what patients ask the hospital. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, H: Fixture, O: Fixture;
let desk = "", doctor = "", foreignDesk = "";
const phones: string[] = [];
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
const ok = (r: { status: number; body: unknown }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body as never as Record<string, string>; };
const call = async (token: string, method: string, url: string, payload?: object, key?: string) => {
  const r = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...(key ? { "idempotency-key": key } : {}) }, payload });
  return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body, type: String(r.headers["content-type"]) };
};
const phone = () => { const p = newPhone(); phones.push(p); return p; };
const register = async (fullName: string, p?: string, extra: object = {}, f = H) => noKnownAllergies(f, (await call(f === H ? desk : foreignDesk, "POST", "/patients", { fullName, phone: p, ...extra })).body as { id: string; patientNo: string });
const soon = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const join = (tok: string, body: object = {}, f = H) => call(tok, "POST", `/patient/hospitals/${f.tenantId}/join`, body);
/** Someone signed in and registered here under their own name. */
const someone = async (name: string) => { const p = phone(); const tok = await patientToken(app, p); const r = await join(tok, { fullName: name }); assert.equal(r.status, 201); return { tok, phone: p, id: r.body.patientId as string }; };

before(async () => {
  app = await makeApp();
  H = await makeTenant("fam"); O = await makeTenant("fam2");
  await admin.tenant.updateMany({ where: { id: { in: [H.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } });
  desk = await staffToken(app, H.receptionist.phone); doctor = await staffToken(app, H.doctor.phone); foreignDesk = await staffToken(app, O.receptionist.phone);
});
after(async () => { await cleanupTenant(H); await cleanupTenant(O); await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("one phone, several people", () => {
  it("never guesses who is signing in, and asks for the year of birth before a record opens", async () => {
    const p = phone();
    const father = await register("Ramesh Kumar", p, { dateOfBirth: "1961-05-02" }); await register("Sita Kumar", p, { dateOfBirth: "1965-01-20" });
    const tok = await patientToken(app, p);
    const which = await join(tok);
    assert.deepEqual([which.status, which.body.code], [409, "CHOOSE_PERSON"]);
    assert.deepEqual(which.body.people.map((x: { name: string }) => x.name), ["Ramesh K.", "Sita K."], "short names only");
    assert.equal((await call(tok, "GET", "/patient/me")).body.hospitals.length, 0);
    assert.equal((await join(tok, { patientId: father.id })).body.code, "CONFIRM_YEAR");
    assert.equal((await join(tok, { patientId: father.id, confirmYear: 1962 })).status, 403);
    assert.equal((await join(tok, { patientId: father.id, confirmYear: 1961 })).status, 201);
    assert.equal((await call(tok, "GET", "/patient/me")).body.hospitals[0].people[0].name, "Ramesh Kumar");
  });

  it("stops after five wrong years, and accepts a year near an estimated age", async () => {
    const p = phone(); await register("Gopal Das", p, { ageYears: 40 });
    const tok = await patientToken(app, p), year = new Date().getFullYear() - 40;
    assert.equal((await join(tok, { confirmYear: year - 5 })).status, 403);
    assert.equal((await join(tok, { confirmYear: year - 1 })).status, 201);
    const q = phone(); await register("Mohan Lal", q, { dateOfBirth: "1950-01-01" });
    const t2 = await patientToken(app, q);
    for (let i = 0; i < 5; i++) assert.equal((await join(t2, { confirmYear: 1951 })).status, 403);
    assert.equal((await join(t2, { confirmYear: 1950 })).status, 429);
  });

  it("a family member under the same number is added after the check, with only what belongs to them", async () => {
    const p = phone();
    const me = await register("Anil Roy", p), kid = await register("Tara Roy", p, { dateOfBirth: "2019-03-03" }), stranger = await register("Not Related");
    const tok = await patientToken(app, p);
    assert.equal((await join(tok, { patientId: me.id })).status, 201);
    const free = (await call(tok, "GET", `/patient/hospitals/${H.tenantId}/people`)).body;
    assert.deepEqual(free, [{ patientId: kid.id, name: "Tara R.", askYear: true }]);
    const add = (body: object) => call(tok, "POST", `/patient/family/${H.tenantId}`, { relation: "CHILD", ...body });
    assert.equal((await add({ patientId: stranger.id })).body.code, "ASK_HOSPITAL", "another number: the hospital decides");
    assert.equal((await add({ patientId: kid.id })).body.code, "CONFIRM_YEAR");
    // Before she is added, nothing of hers can be booked or read.
    assert.equal((await call(tok, "POST", "/patient/appointments", { tenantId: H.tenantId, patientId: kid.id, scheduledAt: soon(5) })).status, 403);
    assert.equal((await add({ patientId: kid.id, confirmYear: 2019 })).status, 201);
    assert.equal((await add({ patientId: kid.id, confirmYear: 2019 })).status, 409);
    const visit = await call(tok, "POST", "/patient/appointments", { tenantId: H.tenantId, patientId: kid.id, scheduledAt: soon(5) });
    assert.equal(visit.status, 201);
    const list = (await call(tok, "GET", "/patient/appointments?view=upcoming")).body;
    assert.deepEqual(list.map((a: { patient: object }) => a.patient), [{ id: kid.id, name: "Tara Roy", relation: "CHILD" }]);
    // Removing her ends all of it at once.
    assert.equal((await call(tok, "DELETE", `/patient/family/${H.tenantId}/${kid.id}`)).status, 200);
    assert.deepEqual((await call(tok, "GET", "/patient/appointments?view=upcoming")).body, []);
    assert.equal((await call(tok, "POST", `/patient/appointments/${H.tenantId}/${visit.body.id}/cancel`)).status, 404);
  });

  it("a new family member gets a record of their own, once, even when the answer is lost", async () => {
    const me = await someone("Priya Nair"), key = randomUUID(), body = { relation: "PARENT", fullName: "Lakshmi Nair", birthYear: 1950 };
    const r = await Promise.all([1, 2].map(() => call(me.tok, "POST", `/patient/family/${H.tenantId}`, body, key)));
    assert.deepEqual(r.map((x) => x.status), [201, 201]);
    assert.equal(r[0]!.body.patientId, r[1]!.body.patientId);
    assert.equal((await call(me.tok, "POST", `/patient/family/${H.tenantId}`, body, randomUUID())).body.code, "ALREADY", "the same person is not registered twice");
  });
});

describe("what one patient can never reach of another", () => {
  it("records, bills, files, reports and visits of a stranger, at this hospital or elsewhere", async () => {
    const me = await someone("Curious One"), them = await someone("Private Person");
    const a = (await call(them.tok, "POST", "/patient/appointments", { tenantId: H.tenantId, doctorId: H.doctor.id, scheduledAt: soon(2) })).body;
    assert.equal((await call(desk, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" })).status, 200);
    await noKnownAllergies(H, { id: them.id });
    const c = (await call(doctor, "PUT", `/appointments/${a.id}/consultation`, { diagnosis: "Asthma", items: [{ name: "Paracetamol" }] })).body;
    assert.equal((await call(them.tok, "POST", `/patient/prescriptions/${H.tenantId}/${c.id}/link`)).status, 404, "not signed yet");
    ok(await call(doctor, "POST", `/appointments/${a.id}/consultation/complete`, {}));
    const inv = (await call(them.tok, "GET", "/patient/invoices")).body[0];
    assert.ok(inv.duePaise > 0);
    const mine = [`/patient/prescriptions/${H.tenantId}/${c.id}/link`, `/patient/invoices/${H.tenantId}/${inv.id}/link`];
    for (const u of mine) {
      const link = (await call(them.tok, "POST", u)).body.url as string;
      const pdf = await app.inject({ url: new URL(link).pathname });
      assert.deepEqual([pdf.statusCode, pdf.headers["content-type"]], [200, "application/pdf"], u);
      assert.equal((await call(me.tok, "POST", u)).status, 404, u);
    }
    assert.equal((await call(me.tok, "GET", `/patient/invoices/${H.tenantId}/${inv.id}`)).status, 404);
    assert.equal((await call(me.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/feedback`, { score: 1 })).status, 404);
    assert.equal((await call(me.tok, "GET", `/patient/records?patientId=${them.id}`)).body.consultations.length, 0);
    const outsider = phone(), out = await patientToken(app, outsider);
    for (const u of mine) assert.equal((await call(out, "POST", u)).status, 403, u);
    assert.equal((await call(out, "GET", `/patient/hospitals/${H.tenantId}/people`)).body.length, 0);
    // The visit is over: one answer about it, no second.
    assert.equal((await call(them.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/feedback`, { score: 9, comment: "Kind doctor" })).status, 201);
    assert.equal((await call(them.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/feedback`, { score: 9 })).status, 409);
  });

  it("a report opens only after it is released", async () => {
    const me = await someone("Report Reader");
    const boss = await staffToken(app, (await addStaff(H, "OWNER", "Lab Head")).phone);
    const test = (await call(boss, "GET", "/lab/tests")).body.find((t: { code: string }) => t.code === "HB");
    const o = (await call(boss, "POST", "/lab/orders", { patientId: me.id, testIds: [test.id], payment: { method: "CASH" } })).body;
    await call(boss, "POST", `/lab/orders/${o.id}/collect`, {});
    assert.equal((await call(boss, "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 13 }] })).status, 200);
    assert.equal((await call(me.tok, "POST", `/patient/lab-reports/${H.tenantId}/${o.id}/link`)).status, 404);
    const path = await staffToken(app, (await addStaff(H, "PATHOLOGIST", "Path")).phone);
    assert.equal((await call(path, "POST", `/lab/orders/${o.id}/release`, {})).status, 200);
    const link = (await call(me.tok, "POST", `/patient/lab-reports/${H.tenantId}/${o.id}/link`)).body.url as string;
    assert.equal((await app.inject({ url: new URL(link).pathname })).statusCode, 200);
  });
});

describe("booking, moving and cancelling", () => {
  let me: Awaited<ReturnType<typeof someone>>, branch = "", days: string[] = [];
  const book = (body: object, key?: string) => call(me.tok, "POST", "/patient/appointments", { tenantId: H.tenantId, ...body }, key);
  before(async () => {
    me = await someone("Visit Maker");
    const boss = await staffToken(app, (await addStaff(H, "ADMIN", "Doctors Boss")).phone);
    branch = (await call(boss, "GET", "/branches")).body.active;
    // Dr on duty 10:00 to 12:00 every day of the week.
    assert.equal((await call(boss, "PUT", `/doctor-profiles/${H.doctor.id}`, { displayName: "Dr Slots", slotMinutes: 30 })).status, 200);
    assert.equal((await call(boss, "PUT", `/doctor-profiles/${H.doctor.id}/schedule`, { branchId: branch, slots: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 600, endMinute: 720 })) })).status, 200);
    days = [2, 3, 4, 5].map((n) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10));
  });
  const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+05:30`).toISOString();

  it("offers only published times, for one doctor or whoever is free first", async () => {
    const free = (await app.inject({ url: `/public/hospitals/${H.tenantId}/slots?date=${days[0]}&branchId=${branch}` })).json();
    assert.deepEqual(free.map((s: { time: string }) => s.time), ["10:00", "10:30", "11:00", "11:30"].map((t) => at(days[0]!, t)));
    assert.equal(free[0].doctorName, "Dr Slots");
    assert.equal((await book({ doctorId: H.doctor.id, branchId: branch, scheduledAt: at(days[0]!, "15:00") })).status, 409);
  });

  it("a booking sent twice is one visit, and a second one that day with the same doctor is refused", async () => {
    const key = randomUUID(), body = { doctorId: H.doctor.id, branchId: branch, scheduledAt: at(days[0]!, "10:00") };
    const r = await Promise.all([book(body, key), book(body, key)]);
    assert.deepEqual(r.map((x) => x.status), [201, 201]); assert.equal(r[0]!.body.id, r[1]!.body.id);
    assert.equal((await book({ ...body, scheduledAt: at(days[0]!, "11:00") }, randomUUID())).body.code, "ALREADY_BOOKED");
  });

  it("moves to a free time, gives the old one back, and says it all in one message each", async () => {
    const a = (await call(me.tok, "GET", "/patient/appointments?view=upcoming")).body[0];
    assert.equal(a.canMove, true);
    const move = (hm: string, day = days[1]!) => call(me.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/reschedule`, { scheduledAt: at(day, hm) });
    assert.equal((await move("16:00")).status, 409, "outside the timetable");
    const moved = await move("10:30");
    assert.deepEqual([moved.status, moved.body.scheduledAt], [200, at(days[1]!, "10:30")]);
    assert.equal((await move("10:30")).status, 400, "the same time");
    const free = (await app.inject({ url: `/public/hospitals/${H.tenantId}/doctors/${H.doctor.id}/slots?date=${days[0]}&branchId=${branch}` })).json();
    assert.equal(free.find((s: { time: string }) => s.time === at(days[0]!, "10:00")).available, true);
    const sent = await inTenant(H, (tx) => tx.message.findMany({ where: { patientId: me.id, template: "APPOINTMENT_CONFIRMED" } }));
    assert.equal(sent.length, 2, "the booking and the change");
    assert.equal((await move("11:00")).status, 200); assert.equal((await move("11:30")).status, 200);
    assert.equal((await move("10:00", days[2]!)).body.code, "TOO_MANY_MOVES");
  });

  it("two people after one slot: one gets it", async () => {
    const other = await someone("Quick Tapper");
    const body = { tenantId: H.tenantId, doctorId: H.doctor.id, branchId: branch, scheduledAt: at(days[3]!, "11:30") };
    const r = await Promise.all([call(me.tok, "POST", "/patient/appointments", body), call(other.tok, "POST", "/patient/appointments", body)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
  });

  it("cancels once, drops the reminder, and leaves a visit under way alone", async () => {
    const a = (await call(me.tok, "GET", "/patient/appointments?view=upcoming")).body[0];
    await inTenant(H, (tx) => tx.message.create({ data: { tenantId: H.tenantId, patientId: me.id, toPhone: me.phone, template: "APPOINTMENT_REMINDER", body: "x", dedupeKey: `appt-r24:${a.id}` } }));
    const c = await call(me.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/cancel`);
    assert.deepEqual([c.status, c.body.refundAtHospital], [200, false]);
    assert.equal((await call(me.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/cancel`)).status, 409);
    assert.equal((await call(me.tok, "POST", `/patient/appointments/${H.tenantId}/${a.id}/reschedule`, { scheduledAt: at(days[2]!, "10:00") })).status, 409);
    assert.equal((await inTenant(H, (tx) => tx.message.findFirstOrThrow({ where: { template: "APPOINTMENT_REMINDER", patientId: me.id } }))).status, "SKIPPED");
    const past = (await call(me.tok, "GET", "/patient/appointments?view=past&limit=1")).body;
    assert.equal(past.length, 1); assert.equal(past[0].status, "CANCELLED");
    assert.ok((await call(me.tok, "GET", `/patient/appointments?view=past&limit=1&before=${past[0].scheduledAt}`)).body.every((x: { id: string }) => x.id !== past[0].id), "the next page starts after it");
  });
});

describe("files from the patient", () => {
  const send = async (tok: string, tenantId: string, patientId: string, bytes: string, kind = "LAB_REPORT") => {
    const b = "----p", payload = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="old report.pdf"\r\nContent-Type: application/pdf\r\n\r\n${bytes}\r\n--${b}--\r\n`);
    const r = await app.inject({ method: "POST", url: `/patient/documents/${tenantId}?patientId=${patientId}`, headers: { ...auth(tok), "content-type": `multipart/form-data; boundary=${b}` }, payload });
    return { status: r.statusCode, body: r.json() };
  };
  it("reach the record marked as the patient's own, once, and only for people they may act for", async () => {
    const me = await someone("File Sender"), them = await someone("File Stranger");
    const r = await send(me.tok, H.tenantId, me.id, "%PDF-1.4 a"); assert.equal(r.status, 201);
    assert.equal((await send(me.tok, H.tenantId, me.id, "%PDF-1.4 a")).body.duplicate, true);
    assert.equal((await send(me.tok, H.tenantId, them.id, "%PDF-1.4 b")).status, 404);
    assert.equal((await send(me.tok, H.tenantId, me.id, "just text")).status, 415);
    assert.equal((await send(me.tok, H.tenantId, me.id, "%PDF-1.4 c", "CONSENT")).status, 400);
    const seen = (await call(doctor, "GET", `/patients/${me.id}/documents`)).body;
    assert.deepEqual([seen.length, seen[0].fromPatient], [1, true]);
    await admin.tenantFeatureOverride.create({ data: { tenantId: O.tenantId, feature: "documents", enabled: false, reason: "Test", setBy: O.doctor.id } });
    clearTenantCache();
    assert.equal((await join(me.tok, { fullName: "File Sender" }, O)).status, 201);
    const there = (await call(me.tok, "GET", "/patient/me")).body.hospitals.find((h: { tenantId: string }) => h.tenantId === O.tenantId);
    assert.equal(there.takes.files, false);
    assert.equal((await send(me.tok, O.tenantId, there.patientId, "%PDF-1.4 d")).body.code, "NO_FILES");
  });
});

describe("the phones someone is signed in on", () => {
  it("are listed by name, renewed while in use, and signed out from another phone", async () => {
    const p = phone(), a = await patientToken(app, p);
    const code = (await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone: p } })).json().devCode;
    const b = (await app.inject({ method: "POST", url: "/patient/otp/verify", payload: { phone: p, code, device: "Redmi Note 12" } })).json().token as string;
    const list = (await call(a, "GET", "/patient/sessions")).body as { id: string; current: boolean; device: string | null }[];
    assert.deepEqual(list.map((s) => [s.current, s.device]).sort(), [[false, "Redmi Note 12"], [true, null]].sort());
    const sid = list.find((s) => !s.current)!.id;
    await admin.session.update({ where: { id: sid }, data: { expiresAt: new Date(Date.now() + 5 * 86_400_000) } });
    assert.equal((await call(b, "GET", "/patient/me")).body.renewSession, true);
    const r = await call(b, "POST", "/patient/session/renew");
    assert.ok(new Date(r.body.expiresAt).getTime() > Date.now() + 29 * 86_400_000);
    assert.equal((await call(r.body.token, "GET", "/patient/me")).body.renewSession, false);
    // Not for ever: half a year after the code was entered it takes a new code.
    await admin.session.update({ where: { id: sid }, data: { createdAt: new Date(Date.now() - 170 * 86_400_000), expiresAt: new Date(Date.now() + 86_400_000) } });
    assert.ok(new Date((await call(r.body.token, "POST", "/patient/session/renew")).body.expiresAt).getTime() < Date.now() + 11 * 86_400_000);
    const stranger = await someone("Session Stranger");
    assert.equal((await call(stranger.tok, "DELETE", `/patient/sessions/${sid}`)).status, 404);
    assert.equal((await call(a, "DELETE", `/patient/sessions/${sid}`)).status, 200);
    assert.equal((await call(r.body.token, "GET", "/patient/me")).status, 401);
    assert.equal((await call(a, "GET", "/patient/me")).status, 200);
  });
});

describe("what patients ask the hospital", () => {
  it("a parent under another number is added only when the hospital says so, and the hospital can end it", async () => {
    const me = await someone("Asha Menon"), dad = await register("Krishnan Menon", phone());
    const ask = () => call(me.tok, "POST", `/patient/family/${H.tenantId}/request`, { relation: "PARENT", fullName: "Krishnan Menon", patientNo: dad.patientNo });
    assert.equal((await ask()).status, 201);
    assert.equal((await ask()).body.code, "ALREADY_ASKED");
    const bell = (await call(desk, "GET", "/inbox")).body.alerts.find((a: { key: string }) => a.key === "patient-requests");
    assert.equal(bell.href, "/patient-requests");
    const r = (await call(desk, "GET", "/patient-requests")).body.find((x: { memberName: string }) => x.memberName === "Krishnan Menon");
    assert.equal(r.candidates[0].id, dad.id);
    assert.equal((await call(foreignDesk, "POST", `/patient-requests/${r.id}/decide`, { approve: true, patientId: dad.id })).status, 404);
    assert.equal((await call(doctor, "GET", "/patient-requests")).status, 403);
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: false })).status, 400, "a refusal says why");
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: true })).status, 400, "whose record?");
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: true, patientId: dad.id })).status, 200);
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: true, patientId: dad.id })).status, 409);
    assert.deepEqual((await call(me.tok, "GET", "/patient/me")).body.hospitals[0].people.map((p: { relation: string }) => p.relation), ["SELF", "PARENT"]);
    // His own choice about messages stays his: her settings do not reach his record.
    await call(me.tok, "PATCH", "/patient/preferences", { language: "hi", reminderOptOut: true });
    const his = await inTenant(H, (tx) => tx.patient.findUniqueOrThrow({ where: { id: dad.id } })), hers = await inTenant(H, (tx) => tx.patient.findUniqueOrThrow({ where: { id: me.id } }));
    assert.deepEqual([his.language, his.reminderOptOut, hers.language, hers.reminderOptOut], ["en", false, "hi", true]);
    const access = (await call(desk, "GET", `/patients/${dad.id}/app-access`)).body;
    assert.deepEqual([access.family.length, access.family[0].via], [1, "HOSPITAL"]);
    assert.ok(!JSON.stringify(access).includes(me.phone), "the number is masked");
    assert.equal((await call(desk, "DELETE", `/patients/${dad.id}/app-access/${access.family[0].id}`, { reason: "He asked us to" })).status, 200);
    assert.equal((await call(me.tok, "GET", "/patient/me")).body.hospitals[0].people.length, 1);
  });

  it("closing the account cuts the app off and keeps the hospital's record", async () => {
    const me = await someone("Leaving Person");
    assert.equal((await call(me.tok, "POST", `/patient/requests/${H.tenantId}`, { kind: "CORRECTION" })).status, 400);
    assert.equal((await call(me.tok, "POST", `/patient/requests/${H.tenantId}`, { kind: "CLOSE_ACCOUNT" })).status, 201);
    const r = (await call(desk, "GET", "/patient-requests")).body.find((x: { patient: { id: string } }) => x.patient.id === me.id);
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: true })).status, 200);
    assert.equal((await call(me.tok, "GET", "/patient/me")).status, 401);
    assert.equal(await admin.identity.count({ where: { phone: me.phone } }), 0, "the number is no longer kept as a sign-in");
    assert.equal((await inTenant(H, (tx) => tx.patient.findUniqueOrThrow({ where: { id: me.id } }))).fullName, "Leaving Person");
  });

  it("the desk can end the patient's own sign-in here, with a reason, and nothing opens until they connect again", async () => {
    const me = await someone("Lost Phone"), kid = ok(await call(me.tok, "POST", `/patient/family/${H.tenantId}`, { relation: "CHILD", fullName: "Kid Lost" }), 201).patientId;
    const access = (await call(desk, "GET", `/patients/${me.id}/app-access`)).body; assert.equal(access.own.length, 1);
    const end = (body: object, token = desk, id = me.id) => call(token, "DELETE", `/patients/${id}/app-access/own/${access.own[0].id}`, body);
    assert.equal((await end({})).status, 400); assert.equal((await end({ reason: "Phone was stolen" }, foreignDesk)).status, 404); assert.equal((await end({ reason: "Phone was stolen" }, desk, kid)).status, 404, "the record it belongs to");
    assert.equal((await end({ reason: "Phone was stolen" }, me.tok)).status, 403);
    assert.equal((await end({ reason: "Phone was stolen" })).status, 200); assert.equal((await end({ reason: "Phone was stolen" })).status, 404);
    assert.deepEqual((await call(me.tok, "GET", "/patient/me")).body.hospitals, []);
    assert.equal((await call(desk, "GET", `/patients/${kid}/app-access`)).body.family.length, 0, "the child was opened through the parent's place");
    const log = await inTenant(H, (tx) => tx.auditLog.findFirstOrThrow({ where: { action: "app_access.end", entityId: me.id } })); assert.equal((log.meta as { reason: string }).reason, "Phone was stolen");
    const back = await join(me.tok, { patientId: me.id, confirmYear: 1990 }); assert.ok(back.status < 300, JSON.stringify(back.body)); // the number on the record is still theirs
    assert.equal((await call(me.tok, "GET", "/patient/me")).body.hospitals.length, 1);
  });

  it("a person deletes their account in the app at once, with a fresh code, and the hospitals keep the record", async () => {
    const me = await someone("Delete Me"); await call(me.tok, "POST", `/patient/requests/${H.tenantId}`, { kind: "DATA_COPY" });
    const there = await join(me.tok, { fullName: "Delete Me" }, O); assert.equal(there.status, 201);
    const second = await patientToken(app, me.phone); // another phone
    const code = async () => (await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone: me.phone } })).json().devCode as string;
    assert.equal((await call(me.tok, "POST", "/patient/account/delete", {})).status, 400);
    const right = await code(), bad = await call(me.tok, "POST", "/patient/account/delete", { code: right === "111111" ? "222222" : "111111" }); assert.deepEqual([bad.status, bad.body.code], [403, "WRONG_CODE"]);
    assert.equal((await call(me.tok, "GET", "/patient/me")).status, 200, "nothing happened");
    const gone = await call(me.tok, "POST", "/patient/account/delete", { code: right }); assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.deepEqual([gone.body.deleted, gone.body.keptForWork, gone.body.hospitals.length], [true, false, 2]);
    for (const t of [me.tok, second]) assert.equal((await call(t, "GET", "/patient/me")).status, 401);
    assert.equal(await admin.identity.count({ where: { phone: me.phone } }), 0); assert.equal(await admin.otpChallenge.count({ where: { phone: me.phone } }), 0);
    const kept = await inTenant(H, async (tx) => ({ p: await tx.patient.findUniqueOrThrow({ where: { id: me.id } }), open: await tx.patientRequest.count({ where: { patientId: me.id, status: "OPEN" } }), log: await tx.auditLog.count({ where: { action: "app_account.delete", entityId: me.id } }) }));
    assert.deepEqual([kept.p.fullName, kept.p.identityId, kept.open, kept.log], ["Delete Me", null, 0, 1]);
    await admin.authThrottle.deleteMany({}); // three codes were asked for already
    // The number starts afresh, and sees nothing until it connects to the record again.
    assert.deepEqual((await call(await patientToken(app, me.phone), "GET", "/patient/me")).body.hospitals, []);
  });

  it("someone who also works at a hospital keeps that sign-in when they delete the app account", async () => {
    const n = await addStaff(H, "NURSE", "Works Here"), tok = await patientToken(app, n.phone); await join(tok, { fullName: "Works Here" });
    const code = (await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone: n.phone } })).json().devCode;
    const r = await call(tok, "POST", "/patient/account/delete", { code }); assert.equal(r.body.keptForWork, true);
    assert.equal((await call(tok, "GET", "/patient/me")).status, 401); assert.equal((await call(await staffToken(app, n.phone), "GET", "/me")).status, 200);
  });

  it("a request can be taken back, and not after it is answered", async () => {
    const me = await someone("Second Thoughts");
    const r = (await call(me.tok, "POST", `/patient/requests/${H.tenantId}`, { kind: "DATA_COPY" })).body;
    assert.equal((await call(me.tok, "POST", `/patient/requests/${H.tenantId}/${r.id}/withdraw`)).status, 200);
    assert.equal((await call(desk, "POST", `/patient-requests/${r.id}/decide`, { approve: true })).status, 409);
    assert.equal((await call(me.tok, "GET", "/patient/requests")).body[0].status, "WITHDRAWN");
  });

  it("joining two records moves the family access with the patient", async () => {
    const me = await someone("Merge Watcher");
    const kid = ok(await call(me.tok, "POST", `/patient/family/${H.tenantId}`, { relation: "CHILD", fullName: "Baby Watcher" }), 201).patientId;
    const kept = await register("Baby Watcher"), boss = await staffToken(app, (await addStaff(H, "ADMIN", "Joiner")).phone);
    const m = await call(boss, "POST", `/patients/${kept.id}/merge`, { retiredId: kid, reason: "Same child, registered twice" });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const people = (await call(me.tok, "GET", "/patient/me")).body.hospitals[0].people; assert.equal(people[1]?.id, kept.id, JSON.stringify({ people, m: m.body }));
  });
});
