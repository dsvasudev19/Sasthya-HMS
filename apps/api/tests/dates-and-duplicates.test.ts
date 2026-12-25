import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { birthDateProblem, bookingTimeProblem, readBirth } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { similarName } from "../src/patients";
import { startOfToday } from "../src/stock";
import { istYear } from "../src/guards";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, rec = "", adm = "", doc = "";
const DAY = 86_400_000, MIN = 60_000, phones: string[] = [];
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.body ? r.json() : null }; };
const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * DAY).toISOString().slice(0, 10);
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const reg = (o: object) => call(rec, "POST", "/patients", o);
const why = (r: { body: { error: string; issues?: { message: string }[] } }) => r.body.issues?.[0]?.message ?? r.body.error;

before(async () => { app = await makeApp(); T = await makeTenant("dates"); await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } }); rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone); adm = await staffToken(app, (await addStaff(T, "ADMIN", "Date Admin")).phone); });
after(async () => { await cleanupTenant(T); await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("when an appointment can be", () => {
  let pid = "";
  before(async () => { pid = (await reg({ fullName: "Time Traveller" })).body.id; });
  const book = (token: string, scheduledAt: string, extra: object = {}) => call(token, "POST", "/appointments", { patientId: pid, scheduledAt, ...extra });

  it("now, a few minutes ago or within a year, and at no other time", async () => {
    assert.equal((await book(rec, at(0))).status, 201); assert.equal((await book(rec, at(-10 * MIN))).status, 201, "typed in while the patient stood at the desk");
    const past = await book(rec, at(-DAY)); assert.equal(past.status, 400); assert.match(why(past), /already passed/);
    const far = await book(rec, at(400 * DAY)); assert.equal(far.status, 400); assert.match(why(far), /a year ahead/);
    assert.equal((await book(rec, "2062-01-01T10:00:00Z")).status, 400);
  });
  it("a visit that already happened needs the permission and a reason, and says so on the record", async () => {
    assert.equal((await book(rec, at(-DAY), { backdateReason: "Network was down" })).status, 403);
    const none = await book(adm, at(-DAY)); assert.equal(none.status, 400); assert.match(why(none), /say why/);
    const ok = await book(adm, at(-DAY), { backdateReason: "Network was down" }); assert.equal(ok.status, 201); assert.equal(ok.body.backdateReason, "Network was down");
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "appointment.backdate", entityId: ok.body.id } })), 1);
    assert.equal(await inTenant((tx) => tx.message.count({ where: { patientId: pid, dedupeKey: `appt-conf:${ok.body.id}` } })), 0, "no confirmation for the past");
    assert.equal((await book(adm, at(400 * DAY), { backdateReason: "Trying" })).status, 400, "a reason does not stretch the future");
  });
  it("the patient app follows the same rule", async () => {
    const phone = newPhone(); phones.push(phone); const tok = await patientToken(app, phone);
    await call(tok, "POST", `/patient/hospitals/${T.tenantId}/join`, { fullName: "App Booker", ageYears: 30 });
    const mine = (o: object) => call(tok, "POST", "/patient/appointments", { tenantId: T.tenantId, ...o });
    assert.equal((await mine({ scheduledAt: at(-DAY) })).status, 400); assert.equal((await mine({ scheduledAt: at(500 * DAY) })).status, 400); assert.equal((await mine({ scheduledAt: at(DAY) })).status, 201);
  });
  it("the rule itself, to the minute", () => {
    const now = new Date("2026-06-01T10:00:00Z");
    assert.equal(bookingTimeProblem(new Date("2026-06-01T09:45:00Z"), now), null); assert.equal(bookingTimeProblem(new Date("2026-06-01T09:44:59Z"), now)?.code, "PAST");
    assert.equal(bookingTimeProblem(new Date("2027-06-01T10:00:00Z"), now), null); assert.equal(bookingTimeProblem(new Date("2027-06-01T10:00:01Z"), now)?.code, "TOO_FAR");
  });
});

describe("how old a patient is", () => {
  it("refuses a birthday that cannot be, on every way in", async () => {
    for (const dateOfBirth of [day(1), "1890-01-01", "2001-02-30", "yesterday"]) assert.equal((await reg({ fullName: "Odd Birthday", dateOfBirth })).status, 400, dateOfBirth);
    assert.equal((await reg({ fullName: "Born Today", dateOfBirth: day(0) })).status, 201);
    const p = (await reg({ fullName: "Edit Me" })).body; assert.equal(p.dateOfBirth, null);
    assert.equal((await call(rec, "PATCH", `/patients/${p.id}`, { dateOfBirth: day(3) })).status, 400);
    const imp = await call(rec, "POST", "/patients/import", { rows: [{ fullName: "Import Future", dateOfBirth: day(2) }, { fullName: "Import Age", ageYears: "44" }] });
    assert.deepEqual([imp.body.created, imp.body.errors.length], [1, 1]);
    assert.equal(birthDateProblem("2026-01-01", "2025-12-31"), "The date of birth is in the future"); assert.equal(birthDateProblem("1896-01-01", "2026-12-31"), null);
  });
  it("an age or a year is enough, is marked as an estimate, and gives way to the real date", async () => {
    const p = (await reg({ fullName: "Knows Age", ageYears: 40 })).body;
    assert.equal(p.dobEstimated, true); assert.equal(p.dateOfBirth.slice(0, 10), `${Number(day(0).slice(0, 4)) - 40}${day(0).slice(4)}`.replace("-02-29", "-02-28"));
    assert.equal((await reg({ fullName: "Both Given", ageYears: 40, dateOfBirth: "1986-01-01" })).status, 400);
    assert.equal((await reg({ fullName: "Too Old", ageYears: 200 })).status, 400); assert.equal((await reg({ fullName: "Not Yet", birthYear: 2090 })).status, 400);
    const real = (await call(rec, "PATCH", `/patients/${p.id}`, { dateOfBirth: "1986-03-04" })).body; assert.deepEqual([real.dobEstimated, real.dateOfBirth.slice(0, 10)], [false, "1986-03-04"]);
    assert.deepEqual(readBirth({ ageYears: 1, ageMonths: 1 }, "2026-03-31"), { dateOfBirth: new Date("2025-02-28T00:00:00Z"), dobEstimated: true });
    assert.deepEqual(readBirth({ birthYear: 1970 }, "2026-03-31"), { dateOfBirth: new Date("1970-07-01T00:00:00Z"), dobEstimated: true });
    assert.deepEqual(readBirth({ birthYear: 2026 }, "2026-03-31"), { dateOfBirth: new Date("2026-01-01T00:00:00Z"), dobEstimated: true }); assert.deepEqual(readBirth({}), {});
  });
});

describe("other dates people type", () => {
  it("leave, rosters, theatre times, discharge and tasks must be in order and in reach", async () => {
    const leave = (o: object) => call(doc, "POST", "/leave", { kind: "CASUAL", ...o });
    assert.equal((await leave({ fromDate: day(5), toDate: day(4) })).status, 400); assert.equal((await leave({ fromDate: day(-60), toDate: day(-59) })).status, 400); assert.equal((await leave({ fromDate: day(10), toDate: day(900) })).status, 400); assert.equal((await leave({ fromDate: "2027-02-30", toDate: "2027-03-01" })).status, 400);
    assert.equal((await leave({ fromDate: day(-2), toDate: day(-1), kind: "SICK" })).status, 201);
    await call(adm, "PUT", `/doctor-profiles/${T.doctor.id}`, { displayName: "Dr Dates" });
    const off = (o: object) => call(adm, "POST", `/doctor-profiles/${T.doctor.id}/leaves`, o);
    assert.equal((await off({ fromDate: day(5), toDate: day(4) })).status, 400); assert.equal((await off({ fromDate: day(-5), toDate: day(-4) })).status, 400); assert.equal((await off({ fromDate: day(5), toDate: day(6) })).status, 201);
    const shift = (o: object) => call(adm, "POST", "/roster/shifts", { identityId: T.doctor.id, date: day(1), startTime: "09:00", endTime: "17:00", ...o });
    assert.equal((await shift({ date: day(-30) })).status, 400); assert.equal((await shift({ date: day(800) })).status, 400); assert.equal((await shift({ endTime: "09:00" })).status, 400); assert.equal((await shift({ startTime: "20:00", endTime: "08:00" })).status, 201, "a night shift ends the next day");
    const ot = (await call(adm, "POST", "/ot/theatres", { name: "OT" })).body.id, pid = (await reg({ fullName: "Theatre Person" })).body.id;
    const op = (start: string, end: string) => call(doc, "POST", "/ot/surgeries", { theatreId: ot, patientId: pid, surgeonId: T.doctor.id, procedure: "Suturing", start, end });
    assert.equal((await op(at(-3 * DAY), at(-3 * DAY + 3_600_000))).status, 400); assert.equal((await op(at(500 * DAY), at(500 * DAY + 3_600_000))).status, 400); assert.equal((await op(at(-30 * MIN), at(60 * MIN))).status, 201, "written up after the patient was on the table");
    const bed = (await inTenant(async (tx) => { const w = await tx.ward.create({ data: { tenantId: T.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, name: "W", kind: "GENERAL", dailyRatePaise: 1 } }); return tx.bed.create({ data: { tenantId: T.tenantId, wardId: w.id, code: "W-1" } }); })).id;
    assert.equal((await call(rec, "POST", "/ipd/admissions", { patientId: pid, bedId: bed, doctorId: T.doctor.id, reason: "Fever", expectedDischargeOn: day(-1) })).status, 400);
    assert.equal((await call(rec, "POST", "/tasks", { title: "Late already", dueAt: at(-3 * DAY) })).status, 400);
  });
  it("a batch must still be good, and a supplier's bill cannot come from the future", async () => {
    const med = (await call(adm, "POST", "/medicines", { name: "Datol", pricePaise: 100 })).body.id, sup = (await call(adm, "POST", "/suppliers", { name: "Date Supplier" })).body.id;
    const grn = (o: object, line: object = {}) => call(adm, "POST", "/goods-receipts", { supplierId: sup, lines: [{ medicineId: med, batchNo: "D1", expiryDate: day(200), qty: 1, costPaise: 1, ...line }], ...o });
    for (const expiryDate of [day(0), day(-1), day(30 * 366), "2027-13-01"]) assert.equal((await grn({}, { expiryDate })).status, 400, expiryDate);
    assert.equal((await grn({ billDate: day(1) })).status, 400); assert.equal((await grn({ billDate: day(-800) })).status, 400); assert.equal((await grn({ billDate: day(0) })).status, 201);
    assert.equal((await call(adm, "POST", "/pharmacy/receipts", { medicineId: med, batchNo: "D2", expiryDate: day(0), qty: 1 })).status, 400);
  });
  it("today and this year are the hospital's, not the server's", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-31T20:00:00Z") }); // half past one in the morning on 1 January in India
    assert.equal(istYear(), 2027); assert.equal(startOfToday().toISOString(), "2027-01-01T00:00:00.000Z");
    t.mock.timers.reset();
  });
});

describe("someone who is already registered", () => {
  it("recognises one name written two ways, and keeps relatives and namesakes apart", () => {
    for (const [a, b] of [["Ramesh Kumar", "ramesh kumar"], ["Mr. Ramesh Kumar", "Kumar Ramesh"], ["Lakshmi Devi", "Laxmi Devi"], ["Mohammed Irfan", "Md Mohammad Irfan"], ["Sunita S Patil", "Suneeta Patil"], ["A. Banerjee", "Anil Banerjee"], ["सुनीता देवी", "सुनीता देवी"]]) assert.ok(similarName(a!, b!), `${a} / ${b}`);
    for (const [a, b] of [["Sunita Sharma", "Anita Sharma"], ["Ramesh Kumar", "Suresh Kumar"], ["Ravi", "Rani"], ["Priya Nair", "Priya Menon"], ["K", "Kiran"], ["सुनीता देवी", "अनीता देवी"]]) assert.ok(!similarName(a!, b!), `${a} / ${b}`);
  });
  it("asks before making a second record, and takes no for an answer", async () => {
    const phone = newPhone(), first = (await reg({ fullName: "Kavita Deshmukh", phone, dateOfBirth: "1990-05-05" })).body;
    const again = await reg({ fullName: "Kavitha Deshmukh", phone });
    assert.deepEqual([again.status, again.body.code, again.body.patients[0].id], [409, "POSSIBLE_DUPLICATE", first.id]); assert.ok(!("clinicalNotes" in again.body.patients[0]));
    assert.equal((await reg({ fullName: "Kavita Deshmukh", dateOfBirth: "1990-05-05" })).status, 409, "no phone this time, but the same birthday");
    assert.equal((await reg({ fullName: "Rohan Deshmukh", phone })).status, 201, "a son on his mother's phone");
    assert.equal((await reg({ fullName: "Kavita Deshmukh", phone, dateOfBirth: "2015-01-01" })).status, 201, "a different person by her birthday");
    assert.equal((await reg({ fullName: "Kavita Deshmukh", phone, notDuplicate: true })).status, 201);
    assert.ok((await call(rec, "GET", `/patients/${first.id}/duplicates`)).body.length >= 1);
  });
  it("two desks registering the same person at once make one record", async () => {
    const phone = newPhone(), r = await Promise.all([1, 2, 3].map(() => reg({ fullName: "Double Tap", phone })));
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
  });
  it("registering without a phone is fine", async () => { const p = await reg({ fullName: "No Phone At All", ageYears: 70 }); assert.equal(p.status, 201); assert.equal(p.body.phone, null); });
});
