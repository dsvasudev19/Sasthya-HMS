import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, staffToken } from "./helpers";
import { hospital, type Hospital, type Res } from "./moneyKit";

/**
 * Two people acting on the same thing at the same moment. The row they both need is held still from outside until both requests are waiting, so the
 * order in which they finish is the same on every run and not a matter of luck.
 */
let h: Hospital, plan = "";
const rec = () => h.rec;
before(async () => { h = await hospital("moment"); plan = (await h.call(h.rec, "GET", "/card-plans")).body[0].id; });
after(async () => { await h.done(); });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Holds one row, starts the requests one after the other, lets go, and gives their answers. */
async function together(table: string, id: string, requests: (() => Promise<Res>)[]): Promise<Res[]> {
  const started: Promise<Res>[] = [];
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`;
    await tx.$queryRawUnsafe(`SELECT id FROM hms.${table} WHERE id = $1::uuid FOR UPDATE`, id);
    for (const r of requests) { started.push(r()); await wait(350); }
  }, { timeout: 20_000 });
  const out = await Promise.all(started);
  for (const r of out) assert.ok(r.status < 500, JSON.stringify(r.body));
  return out;
}
const visit = async (patientId: string, m = 1) => (await h.ok(h.call(h.rec, "POST", "/appointments", { patientId, scheduledAt: new Date(Date.now() + m * 60_000).toISOString() }))).id as string;
const ward = async (beds: number) => {
  const w = await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: `Ward ${Math.random().toString(36).slice(2, 7)}`, kind: "GENERAL", dailyRatePaise: 100_000, bedCount: beds }));
  return (await h.raw((tx) => tx.bed.findMany({ where: { wardId: w.id }, orderBy: { code: "asc" } }))).map((b) => b.id);
};
const admit = async (patientId: string, bedId: string) => (await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId, bedId, doctorId: h.T.doctor.id, reason: "Fever" }))).id as string;

describe("visits", () => {
  it("checked in and cancelled at once: no bill is left for a visit that is off", async () => {
    const p = await h.patient("Two Desks"), a = await visit(p.id);
    await h.raw((tx) => tx.feeItem.updateMany({ where: { code: "CONSULT_IN_PERSON" }, data: { pricePaise: 50_000 } }));
    await together("appointments", a, [() => h.call(rec(), "PATCH", `/appointments/${a}`, { status: "CHECKED_IN" }), () => h.call(h.adm, "PATCH", `/appointments/${a}`, { status: "CANCELLED" })]);
    const now = await h.raw((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a }, include: { invoice: true } }));
    assert.equal(now.status, "CANCELLED");
    assert.equal(now.invoice?.status ?? "VOID", "VOID");
  });

  it("scanned in and cancelled at once: the scan does not bring the visit back", async () => {
    const p = await h.patient("Scan And Cancel"), a = await visit(p.id);
    const [cancel, scan] = await together("appointments", a, [() => h.call(h.adm, "PATCH", `/appointments/${a}`, { status: "CANCELLED" }), () => h.call(rec(), "POST", "/scan", { code: p.patientNo })]);
    assert.equal(cancel!.status, 200); assert.equal(scan!.status, 409);
    const now = await h.raw((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a }, include: { invoice: true } }));
    assert.equal(now.status, "CANCELLED"); assert.equal(now.invoice?.status ?? "VOID", "VOID");
  });

  it("the last visit on a health card is used once", async () => {
    const p = await h.patient("Card Holder");
    const card = await h.ok(h.call(h.rec, "POST", "/cards", { planId: plan, ownerPatientId: p.id, paymentMethod: "CASH" }));
    await h.raw((tx) => tx.cardSubscription.updateMany({ where: { cardId: card.id }, data: { inPersonLimit: 1 } }));
    const sub = await h.raw((tx) => tx.cardSubscription.findFirstOrThrow({ where: { cardId: card.id } }));
    const [a, b] = [await visit(p.id, 1), await visit(p.id, 2)];
    await together("card_subscriptions", sub.id, [a, b].map((id) => () => h.call(rec(), "PATCH", `/appointments/${id}`, { status: "CHECKED_IN" })));
    const both = await h.raw((tx) => tx.appointment.findMany({ where: { id: { in: [a, b] } } }));
    assert.deepEqual(both.map((x) => x.feeWaived).sort(), [false, true]);
  });

  it("a card never holds more people than its plan", async () => {
    const owner = await h.patient("Card Owner"), [x, y] = [await h.patient("First Member"), await h.patient("Other Member")];
    const card = await h.ok(h.call(h.rec, "POST", "/cards", { planId: plan, ownerPatientId: owner.id, paymentMethod: "CASH" }));
    const before = await h.raw((tx) => tx.healthCardPlan.findUniqueOrThrow({ where: { id: plan } }));
    await h.raw((tx) => tx.healthCardPlan.update({ where: { id: plan }, data: { maxMembers: 2 } }));
    const r = await together("health_cards", card.id, [x, y].map((p) => () => h.call(rec(), "POST", `/cards/${card.id}/members`, { patientId: p!.id })));
    assert.deepEqual(r.map((q) => q.status).sort(), [201, 409]);
    await h.raw((tx) => tx.healthCardPlan.update({ where: { id: plan }, data: { maxMembers: before.maxMembers } }));
  });
});

describe("beds", () => {
  it("discharged and moved at once: no bed is left holding someone who has gone", async () => {
    const [one, two] = await ward(2), p = await h.patient("Going Home"), a = await admit(p.id, one!);
    await together("admissions", a, [
      () => h.call(h.adm, "POST", `/ipd/admissions/${a}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Fever, better" }, billLater: true }),
      () => h.call(rec(), "POST", `/ipd/admissions/${a}/transfer`, { bedId: two, reason: "Near the window" }),
    ]);
    const beds = await h.raw((tx) => tx.bed.findMany({ where: { id: { in: [one!, two!] } } }));
    assert.deepEqual(beds.filter((b) => b.status === "OCCUPIED"), []);
    assert.equal(await h.raw((tx) => tx.bedStay.count({ where: { admissionId: a, toAt: null } })), 0);
  });

  it("a bed given to a patient is not marked free by someone who looked a moment earlier", async () => {
    const [bed] = await ward(1), p = await h.patient("New Arrival");
    const [, freed] = await together("beds", bed!, [
      () => h.call(rec(), "POST", "/ipd/admissions", { patientId: p.id, bedId: bed, doctorId: h.T.doctor.id, reason: "Fever" }),
      () => h.call(h.adm, "PATCH", `/ipd/beds/${bed}`, { status: "CLEANING" }),
    ]);
    const now = await h.raw((tx) => tx.bed.findUniqueOrThrow({ where: { id: bed! }, include: { admissions: { where: { status: "ADMITTED" } } } }));
    assert.equal(now.admissions.length, 1);
    assert.equal(now.status, "OCCUPIED"); assert.equal(freed!.status, 409);
  });
});

describe("one bill, two payers", () => {
  it("a payment at the desk does not use up the part a company is just taking on", async () => {
    const p = await h.patient("Company Person"), inv = await h.bill(p.id, 1_000);
    const co = await h.ok(h.call(h.adm, "POST", "/companies", { name: "Moment Works" }));
    const [m] = await h.ok(h.call(h.adm, "POST", `/companies/${co.id}/members`, { members: [{ employeeNo: "E1", fullName: "Company Person" }] }));
    const [share, pay] = await together("invoices", inv.id, [() => h.call(h.adm, "POST", `/invoices/${inv.id}/company`, { accountId: co.id, memberId: m.id, sharePercent: 80 }), () => h.call(rec(), "POST", `/invoices/${inv.id}/payments`, { amountPaise: 100_000, method: "UPI" })]);
    assert.equal(share!.status, 201); assert.equal(pay!.status, 409, JSON.stringify(pay!.body));
    assert.equal((await h.call(rec(), "POST", `/invoices/${inv.id}/payments`, { amountPaise: 20_000, method: "UPI" })).status, 201);
  });
});

describe("emergency", () => {
  it("one patient leaves in one way: the second decision is refused", async () => {
    const er = await staffToken(h.app, (await addStaff(h.T, "ADMIN", "Er Admin")).phone);
    const v = (await h.ok(h.call(h.rec, "POST", "/er/visits", { patientLabel: "Unknown man", complaint: "Fall", triage: 3 }))).id;
    await h.ok(h.call(er, "POST", `/er/visits/${v}/act`, { action: "see", doctorId: h.T.doctor.id }), 200);
    const r = await together("er_visits", v, [() => h.call(er, "POST", `/er/visits/${v}/act`, { action: "refer", noChargeReason: "Sent on at once" }), () => h.call(h.adm, "POST", `/er/visits/${v}/act`, { action: "discharge", noChargeReason: "Nothing was done" })]);
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  });
});
