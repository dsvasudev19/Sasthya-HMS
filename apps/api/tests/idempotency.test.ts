import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { purgeIdempotencyKeys } from "@hms/db/money";
import { appDb, auth, makeApp, noKnownAllergies } from "./helpers";
import { hospital, inDays, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("idem"); });
after(async () => { await h.done(); });

describe("a request sent twice has one effect", () => {
  it("two copies of a sale sent together make one bill, take the stock once, and get the same answer", async () => {
    const m = await h.medicine("Twice Tab", 1_000, 100);
    await h.shift();
    const body = { items: [{ medicineId: m.id, qty: 10 }], payments: [{ method: "CASH", amountPaise: 10_000 }] };
    const key = h.key();
    const rs = await Promise.all(Array.from({ length: 4 }, () => h.call(h.pharm, "POST", "/pos/sales", body, key)));
    assert.deepEqual(rs.map((r) => r.status), [201, 201, 201, 201]);
    assert.equal(new Set(rs.map((r) => r.body.saleId)).size, 1, "the same sale");
    assert.equal(new Set(rs.map((r) => r.body.invoice.invoiceNo)).size, 1);
    assert.equal(rs.filter((r) => r.headers["idempotency-replayed"] === "true").length, 3);
    const onHand = (await h.call(h.pharm, "GET", `/medicines/${m.id}/batches`)).body.batches[0].qtyOnHand;
    assert.equal(onHand, 90);
    assert.equal((await h.call(h.pharm, "GET", "/pos/shift")).body.expectedCashPaise, 10_000, "the drawer holds the money of one sale");
    // Without a key each request stands for itself: that is what a client without one has to live with.
    const two = await Promise.all([h.call(h.pharm, "POST", "/pos/sales", body), h.call(h.pharm, "POST", "/pos/sales", body)]);
    assert.notEqual(two[0]!.body.saleId, two[1]!.body.saleId);
    await h.ledgerHolds();
  });

  it("refuses the same key with other content, from another person, or on another address", async () => {
    const p = await h.patient("Key Reuse");
    const key = h.key();
    const body = { patientId: p.id, lines: [{ description: "Dressing", unitPaise: 5_000 }] };
    const first = await h.call(h.rec, "POST", "/invoices", body, key);
    assert.equal(first.status, 201);
    assert.equal((await h.call(h.rec, "POST", "/invoices", { ...body, lines: [{ description: "Dressing", unitPaise: 6_000 }] }, key)).status, 422);
    assert.equal((await h.call(h.adm, "POST", "/invoices", body, key)).status, 422, "someone else's key");
    assert.equal((await h.call(h.rec, "POST", `/invoices/${first.body.id}/payments`, { amountPaise: 5_000, method: "CASH" }, key)).status, 422, "another action");
    assert.equal((await h.call(h.rec, "POST", "/invoices", body, "short")).status, 400);
    const again = await h.call(h.rec, "POST", "/invoices", body, key);
    assert.equal(again.body.id, first.body.id);
  });

  it("does not keep an error: once the cause is gone, the same request goes through", async () => {
    const p = await h.patient("Error Then Fine");
    const inv = await h.bill(p.id, 100);
    const key = h.key(), pay = { amountPaise: 10_000, method: "ADVANCE" };
    assert.equal((await h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, pay, key)).status, 400, "no deposit yet");
    await h.deposit(p.id, 100);
    assert.equal((await h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, pay, key)).status, 201);
  });

  it("a server that saves the change and dies before answering gives the same answer to the retry", async () => {
    // The answer is lost after the transaction has committed, on every request until the switch is turned off.
    const failing = await makeApp();
    let lost = 0;
    failing.addHook("onSend", async (req) => { if (req.headers["x-lose-answer"]) { lost++; throw new Error("connection lost"); } });
    const send = async (token: string, url: string, payload: object, key: string, lose: boolean) => {
      const r = await failing.inject({ method: "POST", url, headers: { ...auth(token), "idempotency-key": key, ...(lose ? { "x-lose-answer": "1" } : {}) }, payload });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, replayed: r.headers["idempotency-replayed"] };
    };
    try {
      const m = await h.medicine("Lost Tab", 2_000, 50);
      const p = await h.patient("Lost Answer");
      const rowsBefore = await h.raw((tx) => tx.payment.count());
      const steps: [string, string, object, number][] = [
        [h.pharm, "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 5 }], payments: [{ method: "UPI", amountPaise: 10_000 }] }, 201],
        [h.rec, `/patients/${p.id}/advances`, { amountPaise: 50_000, method: "UPI" }, 201],
        [h.rec, "/invoices", { patientId: p.id, lines: [{ description: "X-ray", unitPaise: 40_000 }], payment: { method: "CARD" } }, 201],
      ];
      for (const [token, url, payload, status] of steps) {
        const key = h.key();
        assert.equal((await send(token, url, payload, key, true)).status, 500, "the counter sees an error");
        const retry = await send(token, url, payload, key, false);
        assert.equal(retry.status, status);
        assert.equal(retry.replayed, "true", url);
      }
      assert.ok(lost >= 3);
      assert.equal((await h.raw((tx) => tx.payment.count())) - rowsBefore, 2, "one payment for the sale and one for the bill");
      assert.equal((await h.call(h.rec, "GET", `/patients/${p.id}/advances`)).body.advances.length, 1);
      assert.equal((await h.call(h.pharm, "GET", `/medicines/${m.id}/batches`)).body.batches[0].qtyOnHand, 45);
    } finally { await failing.close(); }
  });

  it("covers every action that moves money or stock", async () => {
    const p = await h.patient("All Actions");
    const m = await h.medicine("All Tab", 1_000, 200);
    /** Sends it twice with one key. The second has to be a copy of the first answer. */
    const twice = async (token: string, url: string, payload: object, method: "POST" = "POST") => {
      const key = h.key();
      const a = await h.call(token, method, url, payload, key), b = await h.call(token, method, url, payload, key);
      assert.ok(a.status < 300, `${url}: ${JSON.stringify(a.body)}`);
      assert.equal(b.status, a.status, url);
      assert.equal(b.headers["idempotency-replayed"], "true", url);
      assert.deepEqual(b.body, a.body, url);
      return a.body;
    };
    const inv = await twice(h.rec, "/invoices", { patientId: p.id, lines: [{ description: "Suture", unitPaise: 30_000 }] });
    await twice(h.rec, `/invoices/${inv.id}/payments`, { amountPaise: 30_000, method: "CASH" });
    await twice(h.owner, `/invoices/${inv.id}/refunds`, { amountPaise: 10_000, method: "CASH", reason: "Charged too much" });
    const adv = await twice(h.rec, `/patients/${p.id}/advances`, { amountPaise: 20_000, method: "CASH" });
    await twice(h.owner, `/advances/${adv.id}/refunds`, { amountPaise: 5_000, method: "CASH", reason: "Not needed" });
    const empty = await h.bill(p.id, 10);
    await twice(h.owner, `/invoices/${empty.id}/void`, { reason: "Made by mistake" });
    await twice(h.pharm, "/pharmacy/receipts", { medicineId: m.id, batchNo: "IDEM", expiryDate: inDays(90), qty: 10 });
    const batch = (await h.call(h.pharm, "GET", `/medicines/${m.id}/batches`)).body.batches[0];
    await twice(h.pharm, "/pharmacy/adjustments", { batchId: batch.id, qtyDelta: -1, reason: "DAMAGE" });
    await twice(h.pharm, "/pharmacy/dispense", { patientId: p.id, items: [{ medicineId: m.id, qty: 2 }] });
    const sale = await twice(h.pharm, "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 4 }], payments: [] });
    await twice(h.pharm, `/pharmacy/receivables/${p.id}/collect`, { amountPaise: 6_000, method: "CASH" });
    const line = (await h.call(h.pharm, "GET", `/pos/sales/${sale.saleId}`)).body.lines[0];
    await twice(h.pharm, "/pos/returns", { dispenseId: sale.saleId, items: [{ dispenseLineId: line.id, qty: 1 }], reason: "Did not need it", refundMethod: "CASH" });
    await twice(h.pharm, "/medicines/import", { rows: [{ name: "Import Idem", pricePaise: 500, batchNo: "I1", expiryDate: inDays(300), qty: 7 }], dryRun: false });
    const sup = (await h.call(h.pharm, "POST", "/suppliers", { name: "Idem Supplies" })).body;
    const grn = await twice(h.pharm, "/goods-receipts", { supplierId: sup.id, lines: [{ medicineId: m.id, batchNo: "GRN1", expiryDate: inDays(300), qty: 10, costPaise: 500 }] });
    await twice(h.pharm, `/suppliers/${sup.id}/payments`, { amountPaise: 2_000, method: "UPI", grnId: grn.id });
    const plan = (await h.call(h.rec, "GET", "/card-plans")).body.find((x: { type: string }) => x.type === "INDIVIDUAL");
    const card = await twice(h.rec, "/cards", { planId: plan.id, ownerPatientId: p.id, paymentMethod: "UPI" });
    await twice(h.rec, `/cards/${card.id}/renew`, { paymentMethod: "UPI" });
    const test = (await h.call(h.adm, "GET", "/lab/tests")).body[0];
    await twice(h.adm, "/lab/orders", { patientId: p.id, testIds: [test.id], payment: { method: "CASH" } });
    const payer = (await h.call(h.adm, "POST", "/insurance/payers", { name: "Idem Insurance", kind: "INSURER" })).body;
    const policy = (await h.call(h.adm, "POST", `/patients/${p.id}/policies`, { payerId: payer.id, policyNo: "IDEM-1" })).body;
    const insured = await h.bill(p.id, 500);
    const claim = (await h.call(h.adm, "POST", "/insurance/claims", { patientId: p.id, payerId: payer.id, policyId: policy.id, invoiceId: insured.id, kind: "CASHLESS", preauthRequestedPaise: 50_000 })).body;
    await h.call(h.adm, "POST", `/insurance/claims/${claim.id}/act`, { action: "approve_preauth", amountPaise: 50_000 });
    await h.call(h.adm, "POST", `/insurance/claims/${claim.id}/act`, { action: "submit" });
    await h.call(h.adm, "POST", `/insurance/claims/${claim.id}/act`, { action: "approve", amountPaise: 50_000 });
    await twice(h.adm, `/insurance/claims/${claim.id}/act`, { action: "settle", amountPaise: 20_000, reference: "UTR-IDEM-1" });
    await twice(h.adm, "/insurance/remittances", { payerId: payer.id, reference: "UTR-IDEM-2", amountPaise: 10_000, receivedOn: inDays(0), lines: [{ claimId: claim.id, amountPaise: 10_000 }] });
    // A company: a bill it pays for, the statement, the money, and a bill taken off it.
    const works = (await h.call(h.adm, "POST", "/companies", { name: "Idem Works" })).body;
    await h.call(h.adm, "POST", `/companies/${works.id}/members`, { members: [{ employeeNo: "E1", fullName: "All Actions", patientId: p.id }] });
    const memberId = (await h.call(h.adm, "GET", `/companies/${works.id}`)).body.members[0].id;
    const forWorks = { patientId: p.id, memberId, lines: [{ description: "Health check", unitPaise: 10_000 }] };
    await twice(h.adm, `/companies/${works.id}/bills`, forWorks);
    await twice(h.adm, `/companies/${works.id}/statements`, { from: inDays(0), to: inDays(0) });
    await twice(h.adm, `/companies/${works.id}/receipts`, { method: "BANK_TRANSFER", reference: "UTR-IDEM-3", receivedOn: inDays(0), amountPaise: 5_000 });
    const plain = await h.bill(p.id, 100);
    const charge = await twice(h.adm, `/invoices/${plain.id}/company`, { accountId: works.id, memberId });
    void charge;
    // A package: sold, used, cancelled with its refund.
    const fee = (await h.call(h.adm, "POST", "/price-list", { name: "Idem dressing", category: "PROCEDURE", pricePaise: 10_000 })).body;
    const pack = (await h.call(h.adm, "POST", "/packages", { code: "IDM", name: "Idem Package", kind: "PROCEDURE", pricePaise: 50_000, cancelFeePercent: 0, items: [{ kind: "FEE", feeItemId: fee.id, quantity: 5 }] })).body;
    const sold = await twice(h.adm, `/patients/${p.id}/packages`, { packageId: pack.id, payment: { method: "CASH" } });
    await twice(h.adm, `/package-sales/${sold.id}/uses`, { itemId: sold.items[0].id });
    await twice(h.adm, `/package-sales/${sold.id}/cancel`, { reason: "Going to another town", method: "CASH" });
    const shift = (await h.call(h.pharm, "GET", "/pos/shift")).body.shift;
    await twice(h.pharm, `/pos/shifts/${shift.id}/close`, { countedCashPaise: 0 });
    await twice(h.pharm, "/pos/shifts/open", { openingCashPaise: 100 });
    const total = await h.raw((tx) => tx.payment.count({ where: { invoice: { claims: { some: {} } } } }));
    assert.equal(total, 2, "one settlement, and one from the insurer's list");
    await h.ledgerHolds();
  });

  it("answers are kept for a week, then forgotten", async () => {
    const p = await noKnownAllergies(h.T, await h.patient("Kept A Week"));
    await h.call(h.rec, "POST", `/patients/${p.id}/advances`, { amountPaise: 1_000, method: "CASH" }, h.key());
    assert.equal(await purgeIdempotencyKeys(appDb, new Date(), [h.T.tenantId]), 0);
    assert.ok((await purgeIdempotencyKeys(appDb, new Date(Date.now() + 8 * 86_400_000), [h.T.tenantId])) > 0);
    assert.equal(await h.raw((tx) => tx.idempotencyKey.count()), 0);
  });
});
