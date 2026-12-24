import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital, beds: { id: string }[] = [];
before(async () => {
  h = await hospital("stay");
  await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 12 }));
  beds = (await h.call(h.adm, "GET", "/ipd/overview")).body.wards[0].beds;
});
after(async () => { await h.done(); });
let next = 0;
const admit = async (name: string) => { const p = await h.patient(name); return { p, a: await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: beds[next++]!.id, doctorId: h.T.doctor.id, reason: "Observation" })) }; };
const add = (id: string, item: object, token = h.rec, extra: object = {}) => h.call(token, "POST", `/ipd/admissions/${id}/charges`, { items: [item], ...extra });
const waiting = async (id: string) => ((await h.call(h.rec, "GET", "/billing/unbilled")).body.items as { type: string; id: string; finalBill?: boolean }[]).some((x) => x.type === "IPD" && x.id === id && x.finalBill);
const go = { type: "RECOVERED", summary: { diagnosis: "Settled" } };
const discharge = (id: string, over: object = {}, token = h.doc) => h.call(token, "POST", `/ipd/admissions/${id}/discharge`, { ...go, ...over });

describe("discharge and the final bill", () => {
  it("several people discharging at once make one discharge and one bill", async () => {
    const { p, a } = await admit("Many Hands");
    const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => discharge(a.id, {}, i % 2 ? h.adm : h.owner)));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
    const bills = (await h.call(h.rec, "GET", `/invoices?patientId=${p.id}`)).body;
    assert.equal(bills.length, 1);
    assert.equal(bills[0].totalPaise, 100_000);
    const { a: b } = await admit("Many Desks");
    await h.ok(discharge(b.id), 200);
    const raised = await Promise.all(Array.from({ length: 5 }, () => h.call(h.rec, "POST", `/ipd/admissions/${b.id}/bill`, {})));
    assert.deepEqual(raised.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
  });

  it("lists what else the stay owes, bills nothing twice, and settles it from the deposits", async () => {
    const { p, a } = await admit("Whole Account");
    const old = await h.raw((tx) => tx.invoice.findFirst({ where: { patientId: p.id } }));
    assert.equal(old, null);
    await h.shift(0, h.adm).catch(() => undefined);
    const m = await h.medicine("Ward Tab", 5_000, 100);
    const sale = await h.ok(h.call(h.adm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 4 }], payments: [] }));
    const test = (await h.call(h.adm, "GET", "/lab/tests")).body[0];
    const lab = await h.ok(h.call(h.doc, "POST", "/lab/orders", { patientId: p.id, testIds: [test.id] }).then((r) => (r.status === 403 ? h.call(h.adm, "POST", "/lab/orders", { patientId: p.id, testIds: [test.id] }) : r)));
    assert.equal((await add(a.id, { description: "Dressing", unitPaise: 20_000 }, h.doc)).status, 403, "a price of their own is for people who make bills");
    const c = (await h.ok(add(a.id, { description: "Dressing", quantity: 2, unitPaise: 20_000 }))).charges.find((x: { sourceType: string }) => x.sourceType === "MANUAL");
    const wrong = (await h.ok(add(a.id, { description: "Wrong patient", unitPaise: 99_900 }))).charges.at(-1);
    await h.ok(h.call(h.adm, "POST", `/ipd/admissions/${a.id}/charges/${wrong.id}/waive`, { reason: "Typed on the wrong file" }), 200);
    const adv = await h.deposit(p.id, 1_500, "UPI");
    assert.equal(adv.admissionId, a.id);

    const acc = await h.ok(h.call(h.rec, "GET", `/ipd/admissions/${a.id}/account`), 200);
    assert.equal(lab.invoice ?? null, null, "a test for someone in a bed goes on the stay");
    const stay = 140_000 + (test.pricePaise as number);
    assert.deepEqual(acc.charges.map((x: { id: string; source: string }) => x.source), ["LAB", "MANUAL"]); assert.equal(acc.charges[1].id, c.id);
    assert.deepEqual(acc.otherBills.map((b: { id: string; duringStay: boolean }) => [b.id, b.duringStay]), [[sale.invoice.id, true]]);
    assert.equal(acc.stayPaise, stay);
    assert.equal(acc.otherPaise, 20_000);
    assert.equal(acc.toPayPaise, stay + 20_000 - 150_000);
    const pdf = await h.call(h.rec, "GET", `/ipd/admissions/${a.id}/interim-bill.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal((pdf.body as Buffer).subarray(0, 4).toString(), "%PDF");

    await h.ok(discharge(a.id), 200);
    const before = await h.today();
    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, { payment: { method: "UPI", amountPaise: acc.toPayPaise } }));
    assert.equal(r.outstandingPaise, 0);
    assert.equal(r.invoice.totalPaise, stay, "the pharmacy's bill is not on it a second time");
    assert.deepEqual(r.invoice.lines.filter((l: { kind: string }) => l.kind === "LAB").map((l: { description: string }) => l.description.includes(test.name)), [true]);
    assert.deepEqual(r.invoice.lines.map((l: { description: string }) => l.description).filter((d: string) => /Tab|Wrong/.test(d)), []);
    assert.deepEqual(r.settled.map((s: { invoiceId: string }) => s.invoiceId), [r.invoice.id, sale.invoice.id]);
    assert.equal(r.settled.reduce((n: number, s: { fromDepositPaise: number }) => n + s.fromDepositPaise, 0), 150_000);
    assert.equal((await h.today()).collectedPaise - before.collectedPaise, acc.toPayPaise, "only the new money is new");
    assert.equal((await h.call(h.rec, "GET", `/ipd/admissions/${a.id}/interim-bill.pdf`)).status, 409);
    assert.equal((await add(a.id, { description: "Late", unitPaise: 1_000 })).status, 409);
  });

  it("an operation nobody has priced stops the final bill until it is priced or left off on purpose", async () => {
    const { p, a } = await admit("Theatre Case");
    const th = await h.ok(h.call(h.adm, "POST", "/ot/theatres", { name: "OT 1" }));
    const start = new Date(Date.now() + 60_000);
    const s = await h.ok(h.call(h.adm, "POST", "/ot/surgeries", { theatreId: th.id, patientId: p.id, admissionId: a.id, procedure: "Appendicectomy", surgeonId: h.T.doctor.id, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() }));
    await h.ok(h.call(h.doc, "POST", `/ot/surgeries/${s.id}/act`, { action: "start", checklistReason: "Emergency" }), 200);
    await h.ok(h.call(h.doc, "POST", `/ot/surgeries/${s.id}/act`, { action: "complete", outcome: "Uneventful" }), 200);
    await h.ok(discharge(a.id), 200);
    const stop = await h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, {});
    assert.equal(stop.body.code, "THEATRE_NOT_PRICED");
    await h.ok(add(a.id, { description: "Theatre: Appendicectomy", unitPaise: 2_500_000 }, h.rec, { surgeryId: s.id }));
    const onCase = (await h.call(h.adm, "GET", `/ot/surgeries/${s.id}/charges`)).body;
    assert.deepEqual([onCase.charges.length, onCase.charges[0].status, onCase.pendingPaise], [1, "MOVED", 0], "the theatre sees that it is on the stay's bill");
    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, {}));
    assert.equal(r.invoice.totalPaise, 2_600_000);
  });

  it("discounts on the final bill obey the same ceiling and policies as any other", async () => {
    const { a } = await admit("Stay Discount");
    await h.ok(discharge(a.id), 200);
    const bill = (o: object) => h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, o);
    assert.equal((await bill({ discountPaise: 4_000 })).body.code, "DISCOUNT_REASON");
    assert.equal((await bill({ discountPaise: 30_000, discountReason: "Staff relative" })).body.code, "DISCOUNT_APPROVAL");
    await h.ok(h.call(h.owner, "POST", "/policies", { name: "No stay discounts", permission: "billing:write", appliesToRoles: ["RECEPTIONIST"], conditions: [{ attr: "discountPercent", op: "gt", value: 3 }], message: "Not at this desk" }));
    assert.equal((await bill({ discountPaise: 4_000, discountReason: "Round figure" })).body.code, "POLICY");
    await h.ok(bill({ discountPaise: 2_000, discountReason: "Round figure" }));
  });

  it("death, leaving against advice, and a free bed all close properly", async () => {
    const { a, p } = await admit("Passed Away");
    await h.ok(discharge(a.id, { type: "DEATH" }), 200);
    assert.equal(await h.raw((tx) => tx.feedback.count({ where: { patientId: p.id } })), 0);
    await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, {}));
    const { a: l } = await admit("Left Early");
    await h.ok(discharge(l.id, { type: "LAMA" }), 200);
    assert.ok(await waiting(l.id), "leaving early does not lose the bill");
    const free = await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "Free Ward", kind: "GENERAL", dailyRatePaise: 0, bedCount: 1 }));
    const bed = (await h.call(h.adm, "GET", "/ipd/overview")).body.wards.find((w: { id: string }) => w.id === free.id).beds[0];
    const f = await h.patient("Free Bed");
    const fa = await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId: f.id, bedId: bed.id, doctorId: h.T.doctor.id, reason: "Camp patient" }));
    await h.ok(discharge(fa.id), 200);
    assert.ok(!(await waiting(fa.id)), "nothing to charge, nothing to wait for");
  });

  it("a voided final bill can be raised again with the same charges", async () => {
    const { a } = await admit("Bill Again");
    await h.ok(add(a.id, { description: "Injection", unitPaise: 15_000 }));
    await h.ok(discharge(a.id), 200);
    const one = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, {}));
    await h.ok(h.call(h.owner, "POST", `/invoices/${one.invoice.id}/void`, { reason: "Wrong days" }), 200);
    const two = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, {}));
    assert.equal(two.invoice.totalPaise, one.invoice.totalPaise);
  });
});
