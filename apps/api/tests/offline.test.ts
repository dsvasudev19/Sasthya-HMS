import assert from "node:assert/strict";
import { randomUUID, webcrypto } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, staffToken } from "./helpers";
import { hospital, IN_ORDER, offBooks, type Hospital } from "./moneyKit";

// Work entered in an internet cut: every rule runs again when it arrives, it takes effect once, and what does not fit waits for a person.
let H: Hospital, nurse: string, computer: { id: string; code: string; key: string; tenantId: string };
let n = 0;
type Entry = { clientId: string; kind: string; localNo: string; capturedAt: string; payload: Record<string, unknown> };
const entry = (kind: string, payload: Record<string, unknown>, minutesAgo = 30, code = computer.code): Entry => ({ clientId: randomUUID(), kind, localNo: `OFF-${code}-${String(++n).padStart(4, "0")}`, capturedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), payload });
const send = async (token: string, e: Entry, key = computer.key) => { const r = await H.call(token, "POST", "/offline/entries", { key, entry: e }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const settle = (token: string, id: string, body: object) => H.call(token, "POST", `/offline/entries/${id}/settle`, body);
const apply = async (token: string, id: string, choices: object) => { const r = await settle(token, id, { do: "APPLY", choices }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const pack = (token: string, key = computer.key) => H.call(token, "POST", "/offline/pack", { key });
type PackMed = { id: string; pricePaise: number; gstPercent: number; taxCategory: string; batches: { id: string; no: string; qty: number }[] };
/** What the counter's screen makes of its stored list: the medicine at the stored price, from the stored batches, paid in full. */
const sale = (p: { shiftId: string; medicines: PackMed[] }, want: [string, number][], more: Record<string, unknown> = {}) => {
  const items = want.map(([id, qty]) => { const m = p.medicines.find((x) => x.id === id)!; let left = qty; const batches = m.batches.flatMap((b) => { const t = Math.min(left, b.qty); left -= t; return t ? [{ batchId: b.id, qty: t }] : []; }); if (left) batches[0]!.qty += left; return { medicineId: id, qty, pricePaise: m.pricePaise, gstPercent: m.gstPercent, taxCategory: m.taxCategory, batches }; });
  return { shiftId: p.shiftId, items, payments: [{ method: "CASH", amountPaise: items.reduce((s, i) => s + i.qty * i.pricePaise, 0) }], ...more };
};
const onHand = async (id: string) => (await H.raw((tx) => tx.stockBatch.aggregate({ where: { medicineId: id }, _sum: { qtyOnHand: true } })))._sum.qtyOnHand;
const inOrder = async () => assert.deepEqual(await H.raw((tx) => offBooks(tx, H.T.tenantId)), IN_ORDER);

before(async () => {
  H = await hospital("offline");
  nurse = await staffToken(H.app, (await addStaff(H.T, "NURSE", "Nila Nurse")).phone);
  assert.equal((await H.call(H.adm, "POST", "/offline/computers", { label: "Front desk 1" })).status, 409, "nothing can be prepared while the hospital has it switched off");
  await H.ok(H.call(H.adm, "PUT", "/offline/settings", { on: true, hours: 24 }), 200);
  computer = await H.ok(H.call(H.adm, "POST", "/offline/computers", { label: "Front desk 1" }));
});
after(() => H.done());

describe("what a computer is given", () => {
  it("only what each person's own work needs", async () => {
    const p = await H.patient("Lata Listed"); await H.medicine("Listed 500", 200, 10); await H.shift(0);
    await H.ok(H.call(H.rec, "POST", "/desk/arrivals", { patientId: p.id, doctorId: H.T.doctor.id }));
    const [r, nu, ph] = [(await pack(H.rec)).body, (await pack(nurse)).body, (await pack(H.pharm)).body];
    assert.deepEqual(r.can, { list: true, desk: true, register: true, fee: true, vitals: false, sell: false });
    assert.equal(r.visits.length, 1); assert.equal(r.patients[0].allergy.status, "NONE_KNOWN"); assert.equal(r.medicines.length, 0);
    assert.deepEqual(nu.can, { list: true, desk: false, register: false, fee: false, vitals: true, sell: false });
    assert.equal(ph.can.sell, true); assert.equal(ph.visits.length, 0); assert.equal(ph.medicines[0].batches[0].qty, 10); assert.ok(ph.shiftId);
    assert.ok(!("clinicalNotes" in r.patients[0]) && !("abhaNumber" in r.patients[0]));
    assert.notEqual(r.key, nu.key, "two people never share a key");
    assert.equal(Buffer.from(r.key, "base64").length, 32);
    assert.equal((await pack(H.rec)).body.key, r.key);
    const stored = await H.raw((tx) => tx.offlinePerson.findMany());
    assert.ok(stored.every((s) => !s.sealedKey.includes(r.key)));
  });
  it("a role without the right gets nothing, and only an admin lists or ends computers", async () => {
    const lab = await staffToken(H.app, (await addStaff(H.T, "LAB_TECH", "Lina Lab")).phone);
    assert.equal((await pack(lab)).status, 403);
    assert.equal((await H.call(H.rec, "GET", "/offline/computers")).status, 403);
    const [c] = await H.ok(H.call(H.adm, "GET", "/offline/computers"), 200);
    assert.equal(c.label, "Front desk 1"); assert.ok(!JSON.stringify(c).includes("key"));
  });
});

describe("arrivals", () => {
  const person = (fullName: string, phone: string) => ({ fullName, phone, gender: "FEMALE", ageYears: 40 });
  const FEE = async () => (await pack(H.rec)).body.doctors.find((d: { id: string }) => d.id === H.T.doctor.id).feePaise as number;

  it("a new patient, the visit, the bill and the fee, with the real time and the provisional number, and vitals that belong to them", async () => {
    const fee = await FEE(), e = entry("ARRIVAL", { patient: person("Omana Offline", "9812300001"), doctorId: H.T.doctor.id, reason: "Fever", payment: { method: "CASH", amountPaise: fee } }, 45);
    const v = entry("VITALS", { after: e.clientId, vitals: { pulse: 88, tempC: 38.2 } }, 40);
    const [a, again] = [await send(H.rec, e), await send(H.rec, e)];
    assert.equal(a.status, "DONE"); assert.equal(again.id, a.id); assert.ok(a.appointment.tokenNo && a.invoice.invoiceNo && a.patient.patientNo);
    assert.equal((await send(nurse, v)).appointmentId, a.appointmentId);
    const [visit, inv, note] = await H.raw(async (tx) => [await tx.appointment.findUniqueOrThrow({ where: { id: a.appointmentId } }), await tx.invoice.findUniqueOrThrow({ where: { id: a.invoiceId }, include: { payments: true } }), await tx.consultation.findFirstOrThrow({ where: { appointmentId: a.appointmentId } })] as const);
    assert.equal(visit.provisionalNo, e.localNo); assert.equal(visit.scheduledAt.toISOString(), e.capturedAt);
    assert.equal(inv.provisionalNo, e.localNo); assert.equal(inv.occurredAt!.toISOString(), e.capturedAt); assert.equal(inv.paidPaise, fee); assert.equal(inv.payments.length, 1);
    assert.deepEqual(note.vitals, { pulse: 88, tempC: 38.2 }); assert.equal(note.vitalsAt!.toISOString(), v.capturedAt);
    // Found by the number on the paper.
    assert.deepEqual((await H.ok(H.call(H.rec, "GET", `/invoices?q=${e.localNo}`), 200)).map((i: { id: string }) => i.id), [a.invoiceId]);
    assert.equal((await H.ok(H.call(H.rec, "GET", `/patients?q=${e.localNo.toLowerCase()}`), 200))[0].fullName, "Omana Offline");
  });
  it("someone probably registered already: nothing is made, vitals wait, and one answer sorts out both", async () => {
    const known = await H.ok(H.call(H.rec, "POST", "/patients", person("Kamala Known", "9812300002")));
    const e = entry("ARRIVAL", { patient: person("Kamaala Known", "9812300002"), doctorId: null }), v = entry("VITALS", { after: e.clientId, vitals: { pulse: 70 } });
    const a = await send(H.rec, e), b = await send(nurse, v);
    assert.equal(a.status, "HELD"); assert.equal(a.reason, "POSSIBLE_DUPLICATE"); assert.equal(a.detail.patients[0].id, known.id);
    assert.equal(b.reason, "WAITS");
    assert.equal((await H.raw((tx) => tx.patient.count({ where: { phone: "9812300002" } }))), 1);
    const r = await apply(H.rec, a.id, { patientId: known.id });
    assert.equal(r.status, "DONE", JSON.stringify(r)); assert.equal(r.patientId, known.id);
    const later = (await H.raw((tx) => tx.offlineEntry.findUniqueOrThrow({ where: { id: b.id } })));
    assert.equal(later.status, "DONE"); assert.equal(later.appointmentId, r.appointmentId);
    assert.equal((await settle(H.rec, a.id, { do: "APPLY", choices: { notDuplicate: true } })).status, 409, "settled once");
  });
  it("the same patient checked in at another desk meanwhile: one visit, and the money goes onto it", async () => {
    const p = await H.patient("Twice Tara"), fee = await FEE();
    const there = await H.ok(H.call(H.rec, "POST", "/desk/arrivals", { patientId: p.id, doctorId: H.T.doctor.id }));
    const a = await send(H.rec, entry("ARRIVAL", { patientId: p.id, doctorId: H.T.doctor.id, payment: { method: "UPI", amountPaise: fee } }));
    assert.equal(a.reason, "HAS_VISIT"); assert.equal(a.detail.appointmentId, there.appointment.id);
    const r = await apply(H.rec, a.id, { appointmentId: there.appointment.id });
    assert.equal(r.status, "DONE"); assert.equal(r.invoice.paidPaise, fee);
    assert.equal(await H.raw((tx) => tx.appointment.count({ where: { patientId: p.id } })), 1);
  });
  it("a fee that has changed: held, and only someone with the right lets the money stand; what is over becomes a deposit", async () => {
    const p = await H.patient("Fee Farida"), fee = await FEE(), a = await send(H.rec, entry("ARRIVAL", { patientId: p.id, doctorId: H.T.doctor.id, payment: { method: "CASH", amountPaise: fee + 5000 } }));
    assert.equal(a.reason, "FEE_CHANGED"); assert.equal(a.detail.feePaise, fee);
    assert.equal(await H.raw((tx) => tx.appointment.count({ where: { patientId: p.id } })), 0, "nothing half made");
    assert.equal((await settle(H.rec, a.id, { do: "APPLY", choices: { asCharged: true } })).status, 403);
    const r = await apply(H.adm, a.id, { asCharged: true });
    assert.equal(r.invoice.paidPaise, fee);
    const [adv] = await H.raw((tx) => tx.patientAdvance.findMany({ where: { patientId: p.id } }));
    assert.equal(adv!.amountPaise, 5000); assert.equal(adv!.receivedBy, H.T.receptionist.id, "the person who took it, not the one who settled");
    const q = await H.patient("Less Leela"), b = await send(H.rec, entry("ARRIVAL", { patientId: q.id, doctorId: H.T.doctor.id, payment: { method: "CASH", amountPaise: fee - 1000 } }));
    assert.equal((await apply(H.adm, b.id, { asCharged: true })).invoice.paidPaise, fee - 1000);
    await inOrder();
  });
  it("a booking that was cancelled meanwhile, a doctor who left, and a paper that is set aside with a reason", async () => {
    const p = await H.patient("Booked Bina"), appt = await H.ok(H.call(H.rec, "POST", "/appointments", { patientId: p.id, doctorId: H.T.doctor.id, scheduledAt: new Date().toISOString() }));
    await H.ok(H.call(H.rec, "PATCH", `/appointments/${appt.id}`, { status: "CANCELLED", reason: "Called off" }), 200);
    const a = await send(H.rec, entry("ARRIVAL", { appointmentId: appt.id }));
    assert.equal(a.reason, "ALREADY");
    const b = await send(H.rec, entry("ARRIVAL", { patientId: p.id, doctorId: randomUUID() }));
    assert.equal(b.reason, "DOCTOR_GONE"); assert.equal((await apply(H.rec, b.id, { doctorId: null })).status, "DONE");
    assert.equal((await settle(H.rec, a.id, { do: "DISMISS", note: "Entered again by hand" })).status, 403);
    assert.equal((await settle(H.adm, a.id, { do: "DISMISS", note: "no" })).status, 400);
    const d = await settle(H.adm, a.id, { do: "DISMISS", note: "Entered again by hand" });
    assert.equal(d.body.status, "DISMISSED"); assert.ok(d.body.payload, "what was entered stays readable");
  });
  it("newer readings are not covered by older ones unless someone says so; an entry that cannot be read is kept too", async () => {
    const p = await H.patient("Vimala Vitals"), r = await H.ok(H.call(H.rec, "POST", "/desk/arrivals", { patientId: p.id, doctorId: null })), id = r.appointment.id;
    await H.ok(H.call(nurse, "PUT", `/appointments/${id}/vitals`, { pulse: 90 }), 200);
    const a = await send(nurse, entry("VITALS", { appointmentId: id, vitals: { pulse: 120 } }, 20));
    assert.equal(a.reason, "NEWER_READINGS");
    assert.equal((await apply(nurse, a.id, { replaceNewer: true })).status, "DONE");
    const old = await send(nurse, entry("VITALS", { appointmentId: id, vitals: { spo2: 97 } }, 26 * 60));
    assert.equal(old.reason, "TOO_OLD"); assert.equal((await apply(nurse, old.id, { late: true })).status, "DONE");
    const bad = await send(nurse, entry("VITALS", { appointmentId: id, vitals: { pulse: 4000 } }));
    assert.equal(bad.status, "HELD"); assert.equal(bad.reason, "UNREADABLE");
  });
});

describe("the counter", () => {
  it("records the sale as it was: price, batch, real time, drawer; the tax bill says both numbers", async () => {
    const m = await H.medicine("Counter 650", 300, 20, 2), p = (await pack(H.pharm)).body, e = entry("SALE", sale(p, [[m.id, 12]], { customerName: "Walk-in Wasim" }));
    const r = await send(H.pharm, e);
    assert.equal(r.status, "DONE"); assert.equal(await onHand(m.id), 8);
    const s = await H.raw((tx) => tx.dispense.findUniqueOrThrow({ where: { id: r.dispenseId }, include: { invoice: { include: { payments: true } }, lines: true } }));
    assert.equal(s.createdAt.toISOString(), e.capturedAt, "the registers show the day it was handed over"); assert.equal(s.shiftId, p.shiftId); assert.equal(s.invoice!.payments[0]!.shiftId, p.shiftId);
    assert.deepEqual(s.lines.map((l) => l.qty).sort(), [10, 2]);
    assert.equal((await H.call(H.pharm, "GET", `/pos/sales/${r.dispenseId}/receipt.pdf`)).status, 200);
    assert.equal((await H.ok(H.call(H.pharm, "GET", `/pos/sales?q=${e.localNo}`), 200)).length, 1);
    await inOrder();
  });
  it("the last strip sold twice: the sale stands, the count is corrected in the ledger, and somebody has to look", async () => {
    const m = await H.medicine("Lastone 10", 500, 10), p = (await pack(H.pharm)).body;
    await H.ok(H.call(H.pharm, "POST", "/pos/sales", { items: [{ medicineId: m.id, qty: 7 }], payments: [{ method: "CASH", amountPaise: 3500 }] }));
    const r = await send(H.pharm, entry("SALE", sale(p, [[m.id, 8]])));
    assert.equal(r.status, "LOOK"); assert.equal(r.reason, "SHORTAGE"); assert.equal(r.detail.shortages[0].short, 5); assert.equal(await onHand(m.id), 0);
    assert.equal((await settle(H.pharm, r.id, { do: "SEEN" })).status, 403);
    assert.equal((await settle(H.adm, r.id, { do: "SEEN", note: "Counted, five were behind the box" })).body.status, "DONE");
    await inOrder();
  });
  it("a price or GST that changed: nothing is billed until someone says that what was charged stands", async () => {
    const m = await H.medicine("Pricey 5", 400, 10), p = (await pack(H.pharm)).body;
    await H.ok(H.call(H.pharm, "PATCH", `/medicines/${m.id}`, { pricePaise: 450 }), 200);
    const r = await send(H.pharm, entry("SALE", sale(p, [[m.id, 2]])));
    assert.equal(r.reason, "PRICE_CHANGED"); assert.deepEqual([r.detail.changed[0].then.pricePaise, r.detail.changed[0].now.pricePaise], [400, 450]); assert.equal(await onHand(m.id), 10);
    assert.equal((await settle(H.pharm, r.id, { do: "APPLY", choices: { asCharged: true } })).status, 403);
    const done = await apply(H.adm, r.id, { asCharged: true });
    assert.equal(done.invoice.totalPaise, 800); assert.equal(await onHand(m.id), 8);
  });
  it("the drawer was closed before the sale arrived: a person says where the money is", async () => {
    const m = await H.medicine("Drawer 5", 100, 10), p = (await pack(H.pharm)).body;
    await H.ok(H.call(H.pharm, "POST", `/pos/shifts/${p.shiftId}/close`, { countedCashPaise: 0 }), 200);
    const [a, b] = [await send(H.pharm, entry("SALE", sale(p, [[m.id, 1]]))), await send(H.pharm, entry("SALE", sale(p, [[m.id, 2]])))];
    assert.equal(a.reason, "SHIFT_CLOSED");
    assert.equal((await apply(H.adm, a.id, { drawer: "NONE" })).status, "DONE");
    assert.equal((await apply(H.adm, b.id, { drawer: "OPEN" })).reason, "SHIFT_CLOSED", "there is no open drawer yet");
    const s = await H.shift(0);
    assert.equal((await apply(H.adm, b.id, { drawer: "OPEN" })).status, "DONE");
    assert.equal((await H.ok(H.call(H.pharm, "GET", "/pos/shift"), 200)).expectedCashPaise, 200);
    assert.equal(await H.raw((tx) => tx.payment.count({ where: { shiftId: s.id } })), 1);
  });
  it("a discount above the person's own limit, credit, and a scheduled medicine without a prescriber do not go in by themselves", async () => {
    const m = await H.medicine("Limits 5", 1000, 50), p = (await pack(H.pharm)).body, id = m.id;
    const tooMuch = await send(H.pharm, entry("SALE", sale(p, [[id, 10]], { discountPercent: 90, discountReason: "Friend", payments: [{ method: "CASH", amountPaise: 1000 }] })));
    assert.equal(tooMuch.reason, "DISCOUNT_APPROVAL");
    const pt = await H.patient("Credit Chitra");
    assert.equal((await send(H.pharm, entry("SALE", sale(p, [[id, 1]], { patientId: pt.id, payments: [] })))).reason, "PAID_DIFFERS");
    await H.ok(H.call(H.pharm, "PATCH", `/medicines/${id}`, { scheduleClass: "H1" }), 200);
    assert.equal((await send(H.pharm, entry("SALE", sale(p, [[id, 1]], { customerName: "Somebody" })))).reason, "PRESCRIBER_REQUIRED");
    assert.equal(await onHand(id), 50);
  });
  it("an allergy that was recorded meanwhile: held until someone gives a reason, which stays with the sale", async () => {
    const pt = await H.patient("Allergic Anu"), m = await H.ok(H.call(H.pharm, "POST", "/medicines", { name: "Amoxy 500", genericName: "Amoxicillin", pricePaise: 700, reorderLevel: 0 }));
    await H.ok(H.call(H.pharm, "POST", "/pharmacy/receipts", { medicineId: m.id, batchNo: "AM1", expiryDate: "2028-01-01", qty: 10, costPaise: 100 }));
    const p = (await pack(H.pharm)).body;
    await H.ok(H.call(H.doc, "PUT", `/patients/${pt.id}/allergies`, { status: "RECORDED", allergies: [{ text: "Penicillin", reaction: "Rash" }], basedOn: [] }), 200);
    const r = await send(H.pharm, entry("SALE", sale(p, [[m.id, 3]], { patientId: pt.id })));
    assert.equal(r.reason, "SAFETY_ALERTS"); assert.ok(r.detail.alerts.length);
    const done = await apply(H.pharm, r.id, { safetyReason: "Patient phoned, told to stop and come back today" });
    assert.equal(done.status, "DONE");
    assert.equal((await H.raw((tx) => tx.safetyOverride.findFirstOrThrow({ where: { dispenseId: done.dispenseId } }))).reason, "Patient phoned, told to stop and come back today");
  });
  it("money of a day that was closed goes to the next open day, and the record says so", async () => {
    const m = await H.medicine("Closed 5", 100, 10), p = (await pack(H.pharm)).body, day = new Date(Date.now() + 19_800_000 - 86_400_000).toISOString().slice(0, 10), before = entry("SALE", sale(p, [[m.id, 1]]), 24 * 60);
    const open = await send(H.pharm, before);
    const on = async (r: { invoiceId: string }) => (await H.raw((tx) => tx.payment.findFirstOrThrow({ where: { invoiceId: r.invoiceId } }))).businessDate.toISOString().slice(0, 10);
    assert.equal(await on(open), day, "the day is still open, so it counts there");
    const branch = await H.raw((tx) => tx.branch.findFirstOrThrow());
    await H.raw((tx) => tx.dailyClosing.create({ data: { tenantId: H.T.tenantId, branchId: branch.id, date: new Date(`${day}T00:00:00Z`), closedBy: H.users.adm, totalCollectedPaise: 0, expectedCashPaise: 0, countedCashPaise: 0 } }));
    const r = await send(H.pharm, entry("SALE", sale(p, [[m.id, 1]]), 24 * 60));
    assert.notEqual(await on(r), day); assert.equal(r.detail.countedOn, await on(r));
  });
});

describe("a computer or a person that is gone", () => {
  const door = (path: string, payload: object, key = computer.key) => H.app.inject({ method: "POST", url: path, headers: { authorization: `Device ${H.T.tenantId}.${key}` }, payload });
  const sealed = async (raw: string, personId: string, e: Entry) => {
    const k = await webcrypto.subtle.importKey("raw", Buffer.from(raw, "base64"), "AES-GCM", false, ["encrypt"]), iv = webcrypto.getRandomValues(new Uint8Array(12));
    return { clientId: e.clientId, personId, iv: Buffer.from(iv).toString("base64"), data: Buffer.from(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: Buffer.from(e.clientId) }, k, Buffer.from(JSON.stringify(e)))).toString("base64") };
  };
  it("the computer's key opens nothing but its own door", async () => {
    const r = await door("/public/offline/contact", { waiting: 2 });
    assert.equal(r.statusCode, 200); assert.equal(r.json().on, true); assert.ok(r.json().keep.includes(H.T.receptionist.id));
    assert.equal((await door("/public/offline/contact", { waiting: 0 }, "x".repeat(43))).statusCode, 401);
    assert.equal((await H.app.inject({ method: "GET", url: "/patients", headers: { authorization: `Device ${H.T.tenantId}.${computer.key}` } })).statusCode, 401);
    assert.equal((await H.call(H.adm, "GET", "/offline/computers")).body[0].waiting, 2);
  });
  it("a person removed meanwhile: the store may not be kept, and their records reach the administrator, once", async () => {
    const gone = await addStaff(H.T, "RECEPTIONIST", "Gopal Gone"), t = await staffToken(H.app, gone.phone), key = (await pack(t)).body.key;
    const e = entry("ARRIVAL", { patient: { fullName: "Left Behind", phone: "9812300077", gender: "MALE", ageYears: 30 }, doctorId: null });
    await H.ok(H.call(H.owner, "DELETE" as "POST", `/team/${gone.id}`), 200).catch(() => admin.tenantMembership.deleteMany({ where: { identityId: gone.id } }));
    assert.ok(!(await door("/public/offline/contact", { waiting: 1 })).json().keep.includes(gone.id));
    const s = await sealed(key, gone.id, e), other = { ...s, clientId: randomUUID() };
    const r = await door("/public/offline/deposits", { entries: [s, other] });
    assert.deepEqual(r.json(), { taken: [s.clientId], refused: [other.clientId] });
    await door("/public/offline/deposits", { entries: [s] });
    const mine = (await H.call(H.adm, "GET", "/offline/entries")).body.entries.filter((x: { clientId: string }) => x.clientId === e.clientId);
    assert.equal(mine.length, 1); assert.equal(mine[0].reason, "PERSON_GONE"); assert.equal(mine[0].by, "Gopal Gone");
    const done = await apply(H.adm, mine[0].id, {});
    assert.equal(done.status, "DONE"); assert.equal(done.patient.fullName, "Left Behind");
  });
  it("a computer taken off the list gets nothing more, and what it still sends waits for a person", async () => {
    const c = await H.ok(H.call(H.adm, "POST", "/offline/computers", { label: "Old laptop" }));
    assert.equal((await H.app.inject({ method: "DELETE", url: `/offline/computers/${c.id}`, headers: { authorization: `Bearer ${H.adm}` } })).statusCode, 200);
    assert.equal((await pack(H.rec, c.key)).status, 410);
    assert.deepEqual((({ on, ended, keep }) => ({ on, ended, keep }))((await door("/public/offline/contact", { waiting: 1 }, c.key)).json()), { on: false, ended: true, keep: [] });
    const r = await send(H.rec, entry("ARRIVAL", { patient: { fullName: "Late Laila", phone: "9812300088", ageYears: 20 }, doctorId: null }, 30, c.code), c.key);
    assert.equal(r.reason, "COMPUTER_ENDED"); assert.equal((await apply(H.adm, r.id, {})).status, "DONE");
  });
  it("another hospital cannot use the key or see a record", async () => {
    const O = await hospital("offline2");
    try {
      assert.equal((await O.call(O.rec, "POST", "/offline/pack", { key: computer.key })).status, 410);
      const some = (await H.call(H.adm, "GET", "/offline/entries?show=all")).body.entries[0];
      assert.equal((await O.call(O.adm, "POST", `/offline/entries/${some.id}/settle`, { do: "APPLY" })).status, 404);
    } finally { const { cleanupTenant } = await import("./helpers"); await cleanupTenant(O.T); await O.app.close(); }
  });
});

describe("cuts, repeats and two computers at once", () => {
  it("whatever is sent again, lost or sent twice together, every sale and every fee counts once, and money and stock agree", async () => {
    const second = await H.ok(H.call(H.adm, "POST", "/offline/computers", { label: "Front desk 2" }));
    const meds = [await H.medicine("Random 1", 100, 40, 2), await H.medicine("Random 2", 250, 30), await H.medicine("Random 3", 999, 12)], p = (await pack(H.pharm)).body;
    let seed = 20261228; const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
    const fee = (await pack(H.rec)).body.anyDoctorFeePaise as number, all: { token: string; e: Entry; key: string }[] = [];
    let units = [0, 0, 0], cash = 0;
    for (let i = 0; i < 40; i++) {
      const two = rnd(2), code = two ? second.code : computer.code, key = two ? second.key : computer.key;
      if (rnd(3) === 0) { all.push({ token: H.rec, key, e: entry("ARRIVAL", { patient: { fullName: `Person ${String.fromCharCode(65 + (i % 26))}${"xyz"[i % 3]} Random`, phone: `98${String(77000000 + i)}`, ageYears: 20 + i }, doctorId: null, payment: { method: "CASH", amountPaise: fee } }, 60 - i, code) }); cash += fee; continue; }
      const k = rnd(3), q = 1 + rnd(4); units[k]! += q; cash += q * [100, 250, 999][k]!;
      all.push({ token: H.pharm, key, e: entry("SALE", sale(p, [[meds[k]!.id, q]]), 60 - i, code) });
    }
    // Two tabs of two computers, each sending in order, stopping at random and starting over from the beginning.
    const tab = async (key: string) => { const mine = all.filter((x) => x.key === key); for (let round = 0; round < 3; round++) for (const x of mine) { await send(x.token, x.e, x.key); if (round < 2 && rnd(9) === 0) break; } };
    await Promise.all([tab(computer.key), tab(computer.key), tab(second.key), tab(second.key)]);
    const rows = await H.raw((tx) => tx.offlineEntry.findMany({ where: { clientId: { in: all.map((x) => x.e.clientId) } } }));
    assert.equal(rows.length, all.length); assert.ok(rows.every((r) => r.status === "DONE" || r.reason === "SHORTAGE"), JSON.stringify(rows.find((r) => r.status === "HELD")));
    const inv = await H.raw((tx) => tx.invoice.findMany({ where: { provisionalNo: { in: all.map((x) => x.e.localNo) } } }));
    assert.equal(inv.length, all.length); assert.equal(inv.reduce((s, i) => s + i.paidPaise, 0), cash);
    for (const [k, start] of [40, 30, 12].entries()) assert.equal(await onHand(meds[k]!.id), Math.max(0, start - units[k]!));
    const short = rows.flatMap((r) => ((r.detail as { shortages?: { short: number }[] } | null)?.shortages ?? []).map((s) => s.short)).reduce((a, b) => a + b, 0);
    assert.equal(short, [40, 30, 12].reduce((s, start, k) => s + Math.max(0, units[k]! - start), 0));
    await inOrder();
  });
  it("a crash before the end leaves nothing, and the next try makes it", async () => {
    const m = await H.medicine("Crash 5", 100, 5), p = (await pack(H.pharm)).body, e = entry("SALE", sale(p, [[m.id, 2]]));
    const { checker } = await import("../src/safety"), good = checker.check; checker.check = () => { throw new Error("stopped"); };
    try { assert.ok((await H.call(H.pharm, "POST", "/offline/entries", { key: computer.key, entry: e })).status >= 500); } finally { checker.check = good; }
    assert.equal(await H.raw((tx) => tx.offlineEntry.count({ where: { clientId: e.clientId } })), 0); assert.equal(await onHand(m.id), 5);
    assert.equal((await send(H.pharm, e)).status, "DONE"); assert.equal(await onHand(m.id), 3);
    assert.equal((await H.call(H.pharm, "POST", "/offline/entries", { key: computer.key, entry: { ...e, payload: { ...e.payload, customerName: "Other" } } })).status, 422);
  });
});
