import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, staffToken, type Fixture } from "./helpers";

/** The front desk in one step, calling patients in, moving a visit, the calendar and what each person sees first. Made-up patients only. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture;
let desk = "", doctor = "", nurse = "", owner = "", lab = "", second = { phone: "", id: "" }, doctor2 = "";
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const r = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
  return { status: r.statusCode, body: r.body ? r.json() : null, headers: r.headers };
};
const arrive = (body: object, key?: string, token = desk) => call(token, "POST", "/desk/arrivals", body, key ? { "idempotency-key": key } : {});
const rows = () => inTenant(async (tx) => ({ patients: await tx.patient.count(), visits: await tx.appointment.count(), bills: await tx.invoice.count(), payments: await tx.payment.count() }));
const FEE = 50_000;

before(async () => {
  app = await makeApp();
  T = await makeTenant("desk");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  desk = await staffToken(app, T.receptionist.phone); doctor = await staffToken(app, T.doctor.phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Nurse Desk")).phone); owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner Desk")).phone); lab = await staffToken(app, (await addStaff(T, "LAB_TECH", "Lab Desk")).phone);
  second = await addStaff(T, "DOCTOR", "Dr Second"); doctor2 = await staffToken(app, second.phone);
  await inTenant((tx) => tx.feeItem.updateMany({ where: { code: "CONSULT_IN_PERSON" }, data: { pricePaise: FEE } }));
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("someone new walks in", () => {
  it("is registered, booked, checked in, billed and paid in one request, and sending it again changes nothing", async () => {
    const was = await rows(), key = randomUUID(), phone = newPhone();
    const body = { patient: { fullName: "Walkin Newcomer", phone, ageYears: 40, gender: "FEMALE" }, doctorId: T.doctor.id, reason: "Fever", payment: { method: "UPI", reference: "421", amountPaise: FEE } };
    const r = await arrive(body, key);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.registered, true); assert.equal(r.body.duePaise, 0); assert.equal(r.body.paidPaise, FEE); assert.equal(r.body.method, "UPI");
    const a = r.body.appointment;
    assert.equal(a.status, "CHECKED_IN"); assert.equal(a.doctorId, T.doctor.id); assert.equal(a.reason, "Fever"); assert.ok(a.tokenNo > 0); assert.ok(a.checkedInAt, "the time of arrival is kept"); assert.equal(a.invoice.status, "PAID");
    const again = await arrive(body, key);
    assert.equal(again.body.appointment.id, a.id); assert.equal(again.headers["idempotency-replayed"], "true");
    const now = await rows();
    assert.deepEqual(now, { patients: was.patients + 1, visits: was.visits + 1, bills: was.bills + 1, payments: was.payments + 1 });
    const paid = await inTenant((tx) => tx.payment.findFirstOrThrow({ where: { invoiceId: a.invoice.id } }));
    assert.equal(paid.method, "UPI"); assert.equal(paid.reference, "421"); assert.equal(paid.receivedBy, T.receptionist.id);
  });

  it("leaves nothing behind when any part is refused", async () => {
    const was = await rows();
    const wrongFee = await arrive({ patient: { fullName: "Someone Else" }, doctorId: null, payment: { method: "CASH", amountPaise: FEE - 1 } });
    assert.equal(wrongFee.status, 409); assert.equal(wrongFee.body.code, "FEE_CHANGED"); assert.equal(wrongFee.body.feePaise, FEE); assert.match(wrongFee.body.error, /The fee is ₹500/);
    assert.equal((await arrive({ patient: { fullName: "Someone Else" }, doctorId: randomUUID() })).status, 404);
    assert.deepEqual(await rows(), was);
  });

  it("asks before making a second record of the same person", async () => {
    const phone = newPhone();
    assert.equal((await arrive({ patient: { fullName: "Sunita Sharma", phone }, doctorId: null })).status, 201);
    const was = await rows();
    const r = await arrive({ patient: { fullName: "Suneeta Sharma", phone }, doctorId: null });
    assert.equal(r.status, 409); assert.equal(r.body.code, "POSSIBLE_DUPLICATE"); assert.equal(r.body.patients[0].fullName, "Sunita Sharma");
    assert.deepEqual(await rows(), was);
    assert.equal((await arrive({ patient: { fullName: "Suneeta Sharma", phone, notDuplicate: true }, doctorId: null })).status, 201);
  });

  it("has to be told the doctor, the way it was paid and who it is", async () => {
    assert.equal((await arrive({ patient: { fullName: "No Doctor Said" } })).status, 400);
    assert.equal((await arrive({ patient: { fullName: "No Method" }, doctorId: null, payment: { amountPaise: FEE } })).status, 400);
    assert.equal((await arrive({ doctorId: null })).status, 400);
    assert.equal((await arrive({ patient: { fullName: "Two People" }, patientId: randomUUID(), doctorId: null })).status, 400);
  });

  it("needs the right to register for a new patient, and the right to take money for a payment", async () => {
    // A doctor books and checks in, but neither registers nor bills.
    assert.equal((await arrive({ patient: { fullName: "By A Doctor" }, doctorId: T.doctor.id }, undefined, doctor)).body.permission, "patients:write");
    const p = await inTenant((tx) => tx.patient.findFirstOrThrow({ where: { fullName: "Sunita Sharma" } }));
    assert.equal((await arrive({ patientId: p.id, another: true, doctorId: T.doctor.id, payment: { method: "CASH", amountPaise: FEE } }, undefined, doctor)).body.permission, "billing:write");
    const r = await arrive({ patientId: p.id, another: true, doctorId: T.doctor.id }, undefined, doctor);
    assert.equal(r.status, 201); assert.equal(r.body.appointment.invoice, undefined, "no bill for someone who may not see bills");
  });
});

describe("someone known walks in", () => {
  let patientId = "";
  before(async () => { patientId = (await call(desk, "POST", "/patients", { fullName: "Known Person", phone: newPhone() })).body.id; });

  it("the desk sees what the visit costs, whom they saw last and what they owe, before anything is saved", async () => {
    const was = await rows();
    const q = await call(desk, "GET", `/desk/patient?patientId=${patientId}&doctorId=${T.doctor.id}`);
    assert.equal(q.status, 200, JSON.stringify(q.body)); assert.deepEqual(q.body.quote, { feePaise: FEE, listPaise: FEE, coveredBy: null }); assert.equal(q.body.owedPaise, 0); assert.deepEqual(q.body.today, []);
    assert.deepEqual(await rows(), was);
  });

  it("is checked in once: a second press or a second desk gets the first visit back, not another one", async () => {
    const two = await Promise.all([arrive({ patientId, doctorId: T.doctor.id }), arrive({ patientId, doctorId: T.doctor.id })]);
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
    const no = two.find((r) => r.status === 409)!;
    assert.equal(no.body.code, "HAS_VISIT"); assert.equal(no.body.appointmentId, two.find((r) => r.status === 201)!.body.appointment.id);
    assert.equal((await call(desk, "GET", `/desk/patient?patientId=${patientId}`)).body.owedPaise, FEE, "the fee was left for later");
    assert.equal((await arrive({ patientId, another: true, doctorId: second.id })).status, 201, "a second visit the same day is possible when the desk says so");
  });

  it("a health card pays, so there is nothing to collect", async () => {
    const plan = (await call(desk, "GET", "/card-plans")).body[0].id, holder = (await call(desk, "POST", "/patients", { fullName: "Card Holder" })).body.id;
    assert.equal((await call(desk, "POST", "/cards", { planId: plan, ownerPatientId: holder, paymentMethod: "CASH" })).status, 201);
    const q = await call(desk, "GET", `/desk/patient?patientId=${holder}`);
    assert.equal(q.body.quote.feePaise, 0); assert.match(q.body.quote.coveredBy, /^Health card /);
    assert.equal((await arrive({ patientId: holder, doctorId: null, payment: { method: "CASH", amountPaise: FEE } })).body.code, "FEE_CHANGED");
    const r = await arrive({ patientId: holder, doctorId: null });
    assert.equal(r.status, 201); assert.equal(r.body.duePaise, 0); assert.equal(r.body.appointment.feeWaived, true);
  });

  it("a booked patient is checked in and pays in the same step", async () => {
    const p = (await call(desk, "POST", "/patients", { fullName: "Booked Person" })).body.id;
    const booked = (await call(desk, "POST", "/appointments", { patientId: p, doctorId: second.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body;
    if (new Date(booked.scheduledAt).getUTCDate() !== new Date().getUTCDate()) return; // the last minute of the day
    const walk = await arrive({ patientId: p, doctorId: second.id });
    assert.equal(walk.body.code, "HAS_VISIT"); assert.equal(walk.body.status, "SCHEDULED");
    const r = await arrive({ appointmentId: booked.id, payment: { method: "CASH", amountPaise: FEE } });
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.walkIn, false); assert.equal(r.body.appointment.id, booked.id); assert.equal(r.body.appointment.invoice.status, "PAID");
    assert.equal((await arrive({ appointmentId: booked.id })).body.code, "ALREADY");
  });
});

describe("calling patients in", () => {
  const waiting = async (name: string, doctorId: string | null) => (await arrive({ patient: { fullName: name, notDuplicate: true }, doctorId })).body.appointment as { id: string; tokenNo: number };
  before(async () => { await inTenant((tx) => tx.appointment.updateMany({ where: { status: "CHECKED_IN" }, data: { status: "COMPLETED" } })); });

  it("a doctor gets their own patients, then someone who was not booked with anyone, and never another doctor's", async () => {
    const other = await waiting("For Second", second.id), nobodys = await waiting("For Anyone", null), mine = await waiting("For First", T.doctor.id);
    const one = await call(doctor, "POST", "/desk/call-next");
    assert.equal(one.status, 200, JSON.stringify(one.body)); assert.equal(one.body.id, mine.id); assert.equal(one.body.status, "IN_PROGRESS"); assert.ok(one.body.calledAt);
    const two = await call(doctor, "POST", "/desk/call-next");
    assert.equal(two.body.id, nobodys.id); assert.equal(two.body.doctorId, T.doctor.id, "the visit is theirs now");
    const none = await call(doctor, "POST", "/desk/call-next");
    assert.equal(none.status, 404); assert.equal(none.body.code, "NOBODY"); assert.equal(none.body.error, "Nobody is waiting for you");
    assert.equal((await inTenant((tx) => tx.appointment.findUniqueOrThrow({ where: { id: other.id } }))).status, "CHECKED_IN");
  });

  it("asks a doctor before taking over somebody else's patient", async () => {
    const theirs = await waiting("Also For Second", second.id);
    const no = await call(doctor, "POST", `/appointments/${theirs.id}/call`);
    assert.equal(no.status, 409); assert.equal(no.body.code, "OTHER_DOCTOR"); assert.match(no.body.error, /waiting for Dr Second/);
    assert.equal((await call(doctor, "POST", `/appointments/${theirs.id}/call`, { anyDoctor: true })).status, 200);
    assert.equal((await inTenant((tx) => tx.appointment.findUniqueOrThrow({ where: { id: theirs.id } }))).doctorId, second.id, "it stays the other doctor's visit");
  });

  it("two people calling at the same moment call two different patients", async () => {
    await inTenant((tx) => tx.appointment.updateMany({ where: { status: "CHECKED_IN" }, data: { status: "COMPLETED" } }));
    await waiting("Same Moment One", second.id); await waiting("Same Moment Two", second.id);
    const r = await Promise.all([call(doctor2, "POST", "/desk/call-next"), call(nurse, "POST", "/desk/call-next", { doctorId: second.id })]);
    assert.deepEqual(r.map((x) => x.status), [200, 200]); assert.notEqual(r[0]!.body.id, r[1]!.body.id);
  });

  it("calling again moves the time; a nurse says for whom she calls; the laboratory calls nobody", async () => {
    const v = await waiting("Did Not Hear", second.id);
    const first = (await call(doctor2, "POST", `/appointments/${v.id}/call`)).body.calledAt;
    await new Promise((r) => setTimeout(r, 15));
    const again = (await call(doctor2, "POST", `/appointments/${v.id}/call`)).body.calledAt;
    assert.ok(new Date(again) > new Date(first));
    assert.equal((await call(nurse, "POST", "/desk/call-next")).body.code, "WHICH_DOCTOR");
    assert.equal((await call(lab, "POST", "/desk/call-next", { doctorId: second.id })).status, 403);
  });
});

describe("moving a visit", () => {
  const at = (days: number, hour: number, minute = 0) => { const d = new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10); return new Date(`${d}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`); };
  const book = async (name: string, when: Date, doctorId: string | undefined = T.doctor.id) => { const p = (await call(desk, "POST", "/patients", { fullName: name })).body.id; const r = await call(desk, "POST", "/appointments", { patientId: p, doctorId, scheduledAt: when.toISOString() }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string; tokenNo: number }; };

  it("changes the time and keeps the token on the same day; another day gives a new one; both are on record", async () => {
    const v = await book("Moves Twice", at(3, 10));
    const same = await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(3, 11).toISOString() });
    assert.equal(same.status, 200, JSON.stringify(same.body)); assert.equal(same.body.tokenNo, v.tokenNo); assert.equal(new Date(same.body.scheduledAt).getTime(), at(3, 11).getTime());
    await book("Holds A Token", at(4, 9));
    const next = await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(4, 10).toISOString(), doctorId: second.id });
    assert.equal(next.status, 200); assert.equal(next.body.doctorId, second.id); assert.equal(next.body.tokenNo, 2);
    assert.equal((await inTenant((tx) => tx.auditLog.count({ where: { action: "appointment.move", entityId: v.id } }))), 2);
  });

  it("respects the doctor's hours and other bookings, as booking does", async () => {
    await call(owner, "PUT", `/doctor-profiles/${second.id}`, { displayName: "Dr Second", slotMinutes: 30 });
    const branchId = (await call(owner, "GET", "/branches/manage")).body[0].id;
    assert.equal((await call(owner, "PUT", `/doctor-profiles/${second.id}/schedule`, { branchId, slots: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 600, endMinute: 720 })) })).status, 200);
    await book("Has The Slot", at(5, 10), second.id); const v = await book("Wants The Slot", at(5, 10, 30), second.id);
    assert.equal((await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(5, 10).toISOString() })).status, 409);
    assert.match((await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(5, 15).toISOString() })).body.error, /does not see patients at that time/);
    assert.equal((await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(5, 11, 30).toISOString() })).status, 200);
    assert.equal((await call(desk, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(-1, 11).toISOString() })).status, 400);
    assert.equal((await call(nurse, "POST", `/appointments/${v.id}/move`, { scheduledAt: at(5, 11).toISOString() })).status, 403);
  });

  it("a patient who is here stays at their time, and a billed visit stays with its doctor", async () => {
    const here = (await arrive({ patient: { fullName: "Already Here" }, doctorId: T.doctor.id })).body.appointment;
    assert.equal((await call(desk, "POST", `/appointments/${here.id}/move`, { scheduledAt: at(2, 10).toISOString() })).body.code, "NOT_POSSIBLE");
    assert.equal((await call(desk, "POST", `/appointments/${here.id}/move`, { doctorId: second.id })).body.code, "BILLED");
    const anyone = (await arrive({ patient: { fullName: "For Whoever" }, doctorId: null })).body.appointment;
    assert.equal((await call(desk, "POST", `/appointments/${anyone.id}/move`, { doctorId: T.doctor.id })).status, 200, "someone waiting for any doctor can be given to one");
  });
});

describe("the calendar and the first screen", () => {
  it("one request gives every doctor's hours, slots and leave for a day", async () => {
    const day = new Date(Date.now() + 5.5 * 3_600_000 + 6 * 86_400_000).toISOString().slice(0, 10);
    const c = await call(nurse, "GET", `/calendar?date=${day}`);
    assert.equal(c.status, 200); const s = c.body.doctors.find((d: { id: string }) => d.id === second.id);
    assert.deepEqual(s.hours, [[600, 720]]); assert.equal(s.slots.length, 4); assert.equal(s.slotMinutes, 30); assert.equal(s.name, "Dr Second");
    assert.ok(!c.body.doctors.some((d: { name: string }) => /Owner/.test(d.name)), "an owner who sees no patients has no column");
    await call(owner, "POST", `/doctor-profiles/${second.id}/leaves`, { fromDate: day, toDate: day });
    const off = (await call(nurse, "GET", `/calendar?date=${day}`)).body.doctors.find((d: { id: string }) => d.id === second.id);
    assert.equal(off.onLeave, true); assert.deepEqual(off.slots, []);
  });

  it("everyone gets the parts their work is made of, and no others", async () => {
    const keys = async (t: string) => Object.keys((await call(t, "GET", "/workspace")).body).filter((k) => !["date", "now"].includes(k)).sort();
    assert.deepEqual(await keys(lab), ["lab"]);
    assert.deepEqual(await keys(desk), ["anyDoctorFeePaise", "beds", "doctors", "emergency", "lab", "visits"]);
    assert.ok((await keys(doctor)).includes("unsigned"));
    const forDesk = (await call(desk, "GET", "/workspace")).body.visits.visits[0], forNurse = (await call(nurse, "GET", "/workspace")).body.visits.visits[0];
    assert.ok("invoice" in forDesk); assert.ok(!("invoice" in forNurse)); assert.equal(typeof forNurse.vitalsTaken, "boolean");
    assert.deepEqual((await call(desk, "GET", "/workspace")).body.lab.orders, [], "the desk collects no samples");
  });

  it("says in words why a visit cannot change, not in codes", async () => {
    const v = (await arrive({ patient: { fullName: "Plain Words" }, doctorId: null })).body.appointment;
    const r = await call(desk, "PATCH", `/appointments/${v.id}`, { status: "NO_SHOW" });
    assert.equal(r.status, 409); assert.equal(r.body.error, "This patient is waiting for the doctor, so the visit cannot be marked as a no-show.");
  });
});
