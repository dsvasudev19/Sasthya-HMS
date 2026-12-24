import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("voids"); await h.shift(50_000); });
after(async () => { await h.done(); });
const batches = async (id: string) => (await h.call(h.pharm, "GET", `/medicines/${id}/batches`)).body.batches.map((b: { batchNo: string; qtyOnHand: number }) => [b.batchNo, b.qtyOnHand]);
const sell = (body: object) => h.ok(h.call(h.pharm, "POST", "/pos/sales", body));
const lines = async (saleId: string) => (await h.call(h.pharm, "GET", `/pos/sales/${saleId}`)).body.lines as { id: string; qty: number }[];
const giveBack = (saleId: string, items: { dispenseLineId: string; qty: number }[], over: object = {}) => h.call(h.pharm, "POST", "/pos/returns", { dispenseId: saleId, items, reason: "Doctor changed it", refundMethod: "CASH", ...over });

describe("voiding a bill that gave out medicines", () => {
  it("needs the medicines back, and puts every unit on the batch it came from", async () => {
    const p = await h.patient("Void Stock");
    const m = await h.medicine("Batch Tab", 1_000, 20, 2); // 10 in each of two batches
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 14 }], payments: [] });
    assert.deepEqual(await batches(m.id), [["BAT1", 0], ["BAT2", 6]]);
    const no = await h.call(h.owner, "POST", `/invoices/${s.invoice.id}/void`, { reason: "Not collected" });
    assert.equal(no.status, 409);
    assert.equal(no.body.code, "MEDICINES_OUT");
    assert.equal(no.body.medicines.reduce((a: number, x: { qty: number }) => a + x.qty, 0), 14);
    const both = await Promise.all([1, 2].map(() => h.call(h.owner, "POST", `/invoices/${s.invoice.id}/void`, { reason: "Not collected", medicinesReturned: true })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "two people voiding return the stock once");
    assert.deepEqual(await batches(m.id), [["BAT1", 10], ["BAT2", 10]]);
    await h.ledgerHolds();
    assert.equal((await giveBack(s.saleId, [{ dispenseLineId: (await lines(s.saleId))[0]!.id, qty: 1 }])).status, 409, "nothing left to return on a voided bill");
  });

  it("units already returned are not returned twice", async () => {
    const p = await h.patient("Part Back");
    const m = await h.medicine("Part Tab", 1_000, 10);
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 5 }], payments: [] });
    await h.ok(giveBack(s.saleId, [{ dispenseLineId: (await lines(s.saleId))[0]!.id, qty: 2 }]));
    await h.ok(h.call(h.owner, "POST", `/invoices/${s.invoice.id}/void`, { medicinesReturned: true }), 200);
    assert.deepEqual(await batches(m.id), [["PAR1", 10]]);
    await h.ledgerHolds();
  });

  it("a payment and a void at the same moment: one of them wins, never both", async () => {
    const p = await h.patient("Pay Or Void");
    for (let i = 0; i < 4; i++) {
      const inv = await h.bill(p.id, 100);
      const [pay, v] = await Promise.all([h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 10_000, method: "CASH" }), h.call(h.owner, "POST", `/invoices/${inv.id}/void`, {})]);
      assert.equal([pay.status < 300, v.status < 300].filter(Boolean).length, 1);
    }
  });

  it("a batch that expired meanwhile takes its units back but is not sold again", async () => {
    const p = await h.patient("Expired Back");
    const m = await h.medicine("Old Tab", 1_000, 10);
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 4 }], payments: [] });
    await h.raw((tx) => tx.stockBatch.updateMany({ where: { medicineId: m.id }, data: { expiryDate: new Date(Date.now() - 86_400_000) } }));
    const r = await h.ok(h.call(h.owner, "POST", `/invoices/${s.invoice.id}/void`, { medicinesReturned: true }), 200);
    assert.equal(r.returnedToStock[0].expired, true);
    assert.deepEqual(await batches(m.id), [["OLD1", 10]]);
    assert.equal((await h.call(h.pharm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 1 }], payments: [] })).status, 409);
    await h.ledgerHolds();
  });

  it("a lab bill is voided by cancelling the order, and only while nothing is paid", async () => {
    const p = await h.patient("Lab Void");
    const test = (await h.call(h.adm, "GET", "/lab/tests")).body[0];
    const o = await h.ok(h.call(h.adm, "POST", "/lab/orders", { patientId: p.id, testIds: [test.id] }));
    assert.equal((await h.call(h.owner, "POST", `/invoices/${o.invoice.id}/void`, {})).status, 409);
    assert.equal((await h.ok(h.call(h.adm, "POST", `/lab/orders/${o.id}/cancel`, {}), 200)).invoice.status, "VOID");
    const paid = await h.ok(h.call(h.adm, "POST", "/lab/orders", { patientId: p.id, testIds: [test.id], payment: { method: "UPI" } }));
    assert.equal((await h.call(h.adm, "POST", `/lab/orders/${paid.id}/cancel`, {})).status, 409);
    await h.ok(h.call(h.owner, "POST", `/invoices/${paid.invoice.id}/refunds`, { amountPaise: paid.invoice.totalPaise, method: "UPI", reason: "Test not done" }));
    assert.equal((await h.call(h.adm, "POST", `/lab/orders/${paid.id}/cancel`, {})).status, 200, "refunded in full, so it can be cancelled");
  });
});

describe("returning medicines", () => {
  it("on credit, a return lowers what is owed before any money is handed back", async () => {
    const p = await h.patient("Credit Return");
    const m = await h.medicine("Credit Tab", 1_000, 50);
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 10 }], payments: [{ method: "CASH", amountPaise: 4_000 }] });
    const line = (await lines(s.saleId))[0]!.id;
    const drawer = async () => (await h.call(h.pharm, "GET", "/pos/shift")).body.expectedCashPaise as number;
    const cash = await drawer();
    const one = await h.ok(giveBack(s.saleId, [{ dispenseLineId: line, qty: 5 }]));
    assert.deepEqual([one.creditedPaise, one.refundedPaise], [5_000, 0], "Rs 60 was owed, so Rs 50 comes off that");
    assert.equal((await h.call(h.rec, "GET", `/invoices/${s.invoice.id}`)).body.duePaise, 1_000);
    assert.equal((await h.call(h.pharm, "GET", `/pharmacy/receivables/${p.id}`)).body.duePaise, 1_000);
    assert.equal(await drawer(), cash);
    const two = await h.ok(giveBack(s.saleId, [{ dispenseLineId: line, qty: 5 }]));
    assert.deepEqual([two.creditedPaise, two.refundedPaise], [1_000, 4_000]);
    assert.equal(await drawer(), cash - 4_000);
    const end = (await h.call(h.rec, "GET", `/invoices/${s.invoice.id}`)).body;
    assert.equal(end.status, "REFUNDED");
    assert.equal(end.duePaise, 0);
    assert.ok(!(await h.call(h.pharm, "GET", "/pharmacy/receivables")).body.some((r: { patient: { id: string } }) => r.patient.id === p.id));
    await h.ledgerHolds();
  });

  it("returning a discounted bill piece by piece gives back exactly what was paid", async () => {
    const p = await h.patient("Odd Paise");
    const m = await h.medicine("Odd Tab", 333, 50);
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 7 }], discountPaise: 100, discountReason: "Round figure", payments: [{ method: "CASH", amountPaise: 2_231 }] });
    const line = (await lines(s.saleId))[0]!.id;
    let back = 0;
    for (let i = 0; i < 7; i++) back += (await h.ok(giveBack(s.saleId, [{ dispenseLineId: line, qty: 1 }]))).refundedPaise;
    assert.equal(back, 2_231);
    assert.equal((await giveBack(s.saleId, [{ dispenseLineId: line, qty: 1 }])).status, 409);
  });

  it("two counters taking the same return give the money back once", async () => {
    const p = await h.patient("Same Return");
    const m = await h.medicine("Same Tab", 1_000, 10);
    const s = await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 3 }], payments: [{ method: "CASH", amountPaise: 3_000 }] });
    const line = (await lines(s.saleId))[0]!.id;
    const rs = await Promise.all([1, 2, 3].map(() => giveBack(s.saleId, [{ dispenseLineId: line, qty: 3 }])));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
    assert.deepEqual(await batches(m.id), [["SAM1", 10]]);
    await h.ledgerHolds();
  });

  it("returns the money the way it was paid, or says why not", async () => {
    const m = await h.medicine("Card Tab", 1_000, 10);
    const s = await sell({ customerName: "Walk In", items: [{ medicineId: m.id, qty: 2 }], payments: [{ method: "CARD", amountPaise: 2_000 }] });
    const line = (await lines(s.saleId))[0]!.id;
    assert.equal((await giveBack(s.saleId, [{ dispenseLineId: line, qty: 1 }])).body.code, "OTHER_METHOD");
    assert.deepEqual(await batches(m.id), [["CAR1", 8]], "a refused return leaves the shelf alone");
    await h.ok(giveBack(s.saleId, [{ dispenseLineId: line, qty: 1 }], { otherMethodReason: "Card machine is down" }));
    await h.ok(giveBack(s.saleId, [{ dispenseLineId: line, qty: 1 }], { refundMethod: "CARD" }));
  });

  it("one prescription is dispensed once, even by two counters, and again after its bill is voided", async () => {
    const p = await h.patient("One Rx");
    const m = await h.medicine("Rx Tab", 1_000, 50);
    const rx = await h.raw(async (tx) => {
      const branch = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
      const a = await tx.appointment.create({ data: { tenantId: h.T.tenantId, branchId: branch.id, patientId: p.id, doctorId: h.T.doctor.id, scheduledAt: new Date(), status: "COMPLETED" } });
      return tx.consultation.create({ data: { tenantId: h.T.tenantId, appointmentId: a.id, patientId: p.id, doctorId: h.T.doctor.id, completedAt: new Date() } });
    });
    const body = { patientId: p.id, consultationId: rx.id, items: [{ medicineId: m.id, qty: 5 }], payments: [] };
    const rs = await Promise.all([1, 2, 3].map(() => h.call(h.pharm, "POST", "/pos/sales", body)));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
    const sale = rs.find((r) => r.status === 201)!.body;
    await h.ok(h.call(h.owner, "POST", `/invoices/${sale.invoice.id}/void`, { medicinesReturned: true }), 200);
    await sell(body);
  });

  it("cash for old dues goes into the drawer that takes it", async () => {
    const p = await h.patient("Old Dues");
    const m = await h.medicine("Due Tab", 1_000, 10);
    await sell({ patientId: p.id, items: [{ medicineId: m.id, qty: 2 }], payments: [] });
    const before = (await h.call(h.pharm, "GET", "/pos/shift")).body.expectedCashPaise;
    await h.ok(h.call(h.pharm, "POST", `/pharmacy/receivables/${p.id}/collect`, { amountPaise: 2_000, method: "CASH" }));
    assert.equal((await h.call(h.pharm, "GET", "/pos/shift")).body.expectedCashPaise, before + 2_000);
  });
});
