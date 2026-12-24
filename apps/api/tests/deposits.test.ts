import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { appDb } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";
import { todayIst } from "../src/guards";

let h: Hospital;
before(async () => { h = await hospital("deposits"); });
after(async () => { await h.done(); });
const balance = async (patientId: string) => (await h.call(h.rec, "GET", `/patients/${patientId}/advances`)).body.availableBalancePaise as number;
const useDeposit = (invoiceId: string, paise: number, token = h.rec) => h.call(token, "POST", `/invoices/${invoiceId}/payments`, { amountPaise: paise, method: "ADVANCE" });

describe("deposits", () => {
  it("the same rupee cannot pay two bills, however many desks try at once", async () => {
    const p = await h.patient("One Rupee");
    await h.deposit(p.id, 500); await h.deposit(p.id, 500, "UPI");
    const bills = await Promise.all(Array.from({ length: 6 }, () => h.bill(p.id, 400)));
    const rs = await Promise.all(bills.map((b) => useDeposit(b.id, 40_000)));
    assert.equal(rs.filter((r) => r.status === 201).length, 2, "Rs 1,000 covers two bills of Rs 400");
    assert.equal(rs.filter((r) => r.status === 400).length, 4);
    assert.equal(await balance(p.id), 20_000);
    const [sum] = await h.raw((tx) => tx.$queryRaw<{ v: bigint }[]>`SELECT sum(l.amount_paise) AS v FROM hms.advance_allocations l JOIN hms.patient_advances a ON a.id = l.advance_id WHERE a.patient_id = ${p.id}::uuid`);
    assert.equal(Number(sum!.v), 80_000, "each rupee used is linked to its bill");
  });

  it("counts under the way it was paid on the day it was taken, and not again when it is used", async () => {
    const before = await h.today();
    const p = await h.patient("Upi Deposit");
    await h.deposit(p.id, 1_000, "UPI");
    const taken = await h.today();
    assert.equal(taken.byMethod.UPI - before.byMethod.UPI, 100_000);
    assert.equal(taken.byMethod.CASH, before.byMethod.CASH);
    const inv = await h.bill(p.id, 700);
    const paid = await useDeposit(inv.id, 70_000);
    assert.equal(paid.body.payments[0].method, "ADVANCE");
    assert.equal(paid.body.payments[0].kind, "ADVANCE");
    assert.match(paid.body.payments[0].reference, /^ADV-/);
    assert.equal(paid.body.allocations[0].amountPaise, 70_000, "the bill shows which receipt paid it");
    const used = await h.today();
    assert.equal(used.collectedPaise, taken.collectedPaise, "using it is not new money");
    assert.deepEqual(used.byMethod, taken.byMethod);
    assert.equal(used.depositsUsedPaise - taken.depositsUsedPaise, 70_000);
  });

  it("every report adds the same money up once", async () => {
    const d = todayIst();
    const p = await h.patient("Report Once");
    await h.deposit(p.id, 300, "CARD");
    const inv = await h.bill(p.id, 300);
    await useDeposit(inv.id, 30_000);
    await h.call(h.owner, "POST", `/invoices/${inv.id}/refunds`, { amountPaise: 10_000, to: "ADVANCE", reason: "Charged too much" });
    const day = await h.today();
    const received = day.collectedPaise + day.refundedPaise;
    const rep = (await h.ok(h.call(h.owner, "GET", `/analytics/report?from=${d}&to=${d}`), 200)).money;
    assert.equal(rep.collectedPaise, received);
    assert.equal(rep.refundedPaise, day.refundedPaise);
    assert.equal(rep.byMethod.reduce((a: number, m: { totalPaise: number }) => a + m.totalPaise, 0), received);
    assert.equal((await h.call(h.owner, "GET", "/analytics/overview")).body.money.collectedPaise, received);
    assert.equal((await h.call(h.owner, "GET", "/analytics/executive")).body.kpis.collectedPaise, received);
    const csv = (await h.app.inject({ method: "GET", url: `/exports/COLLECTIONS?from=${d}&to=${d}`, headers: { authorization: `Bearer ${h.owner}` } })).body;
    const rows = csv.trim().split("\r\n").slice(1);
    const total = rows.reduce((a, r) => a + Math.round(Number(r.split(",").at(-1)) * 100), 0);
    assert.equal(total, day.collectedPaise, "the export ends on the same figure as the screen");
    assert.ok(!rows.some((r) => r.includes("ADVANCE")));
  });

  it("the doctor's share counts a visit paid from a deposit once, when the deposit is used", async () => {
    const p = await h.patient("Share Once");
    const a = await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: h.T.doctor.id, scheduledAt: new Date(Date.now() + 3_600_000).toISOString() }));
    const inv = (await h.call(h.rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" })).body.invoice;
    const share = async () => (await h.call(h.owner, "GET", `/payouts/statement?period=${todayIst().slice(0, 7)}`)).body.doctors[0]?.lines[0]?.netPaise ?? 0;
    const before = await share();
    await h.deposit(p.id, 500, "UPI");
    assert.equal(await share(), before, "a deposit is nobody's earning yet");
    await useDeposit(inv.id, inv.totalPaise);
    assert.equal(await share(), before + inv.totalPaise);
    await h.call(h.owner, "POST", `/invoices/${inv.id}/refunds`, { amountPaise: inv.totalPaise, to: "ADVANCE", reason: "Visit did not happen" });
    assert.equal(await share(), before);
  });

  it("gives back only what is unused, only by someone who may refund, with a voucher that cannot change", async () => {
    const p = await h.patient("Give Back");
    const adv = await h.deposit(p.id, 1_000, "UPI");
    const inv = await h.bill(p.id, 300);
    await useDeposit(inv.id, 30_000);
    const ask = (over: object, token = h.owner) => h.call(token, "POST", `/advances/${adv.id}/refunds`, { amountPaise: 70_000, method: "UPI", reason: "Treatment is over", ...over });
    assert.equal((await ask({}, h.rec)).status, 403);
    assert.equal((await ask({ reason: "" })).status, 400);
    assert.equal((await ask({ amountPaise: 70_001 })).status, 409);
    const other = await ask({ method: "CASH" });
    assert.equal(other.status, 409);
    assert.equal(other.body.code, "OTHER_METHOD", "paid by UPI, so cash needs a reason");
    const before = await h.today();
    // Two refunds and a bill at the same moment share one balance.
    const second = await h.bill(p.id, 700);
    const race = await Promise.all([ask({}), ask({}), useDeposit(second.id, 70_000)]);
    assert.equal(race.filter((r) => r.status === 201).length, 1);
    assert.equal(await balance(p.id), 0);
    const view = (await h.call(h.rec, "GET", `/advances/${adv.id}`)).body;
    assert.equal(view.amountPaise, view.appliedPaise + view.refundedPaise);
    assert.equal((await h.today()).byMethod.UPI, before.byMethod.UPI - view.refundedPaise);
    await assert.rejects(appDb.$executeRawUnsafe("UPDATE hms.advance_refunds SET amount_paise = 1"), /permission denied/);
    await assert.rejects(appDb.$executeRawUnsafe("DELETE FROM hms.advance_allocations"), /permission denied/);
    await assert.rejects(appDb.$executeRawUnsafe("UPDATE hms.patient_advances SET amount_paise = 1"), /permission denied/);
  });

  it("a refund on a bill paid from a deposit says where the money goes", async () => {
    const p = await h.patient("Where To");
    await h.deposit(p.id, 500, "CASH");
    const inv = await h.bill(p.id, 800);
    await useDeposit(inv.id, 50_000);
    await h.ok(h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 30_000, method: "UPI" }));
    const refund = (body: object) => h.call(h.owner, "POST", `/invoices/${inv.id}/refunds`, { reason: "Procedure cancelled", ...body });
    const unsaid = await refund({ amountPaise: 10_000, method: "CASH" });
    assert.equal(unsaid.status, 400);
    assert.equal(unsaid.body.code, "CHOOSE_REFUND");
    assert.equal((await refund({ amountPaise: 60_000, to: "ADVANCE" })).status, 409, "only Rs 500 came from the deposit");
    const before = await h.today();
    assert.equal((await refund({ amountPaise: 20_000, to: "ADVANCE" })).status, 201);
    assert.equal(await balance(p.id), 20_000);
    assert.equal((await h.today()).collectedPaise, before.collectedPaise, "nothing was handed over");
    assert.equal((await refund({ amountPaise: 30_000, to: "MONEY", method: "UPI" })).status, 201, "the UPI part, as UPI");
    assert.equal((await refund({ amountPaise: 30_000, to: "MONEY", method: "UPI", otherMethodReason: "No" })).status, 409, "the rest was cash");
    const last = await refund({ amountPaise: 30_000, to: "MONEY", method: "CASH" });
    assert.equal(last.status, 201);
    assert.equal(last.body.status, "REFUNDED");
    const after = await h.today();
    assert.equal(before.collectedPaise - after.collectedPaise, 60_000);
  });

  it("belongs to the branch it was taken in, and to the stay the patient is in", async () => {
    const p = await h.patient("Branch Known");
    const a = await h.deposit(p.id, 100);
    const main = await h.raw((tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }));
    assert.equal(a.branchId, main.id);
    assert.equal(a.admissionId, null);
  });
});

describe("cheques", () => {
  it("cannot be refunded before the bank has cleared them, unless someone says so", async () => {
    const p = await h.patient("Cheque Wait");
    const inv = await h.bill(p.id, 1_000, "CHEQUE");
    const refund = (o: object = {}) => h.call(h.owner, "POST", `/invoices/${inv.id}/refunds`, { amountPaise: 40_000, method: "CHEQUE", reason: "Not needed", ...o });
    assert.equal((await refund()).body.code, "CHEQUE_NOT_CLEARED");
    const wait = (await h.call(h.rec, "GET", "/billing/cheques")).body.find((c: { number: string }) => c.number === inv.invoiceNo);
    assert.equal((await h.call(h.rec, "POST", `/billing/cheques/payment/${wait.id}`, { outcome: "CLEARED" })).status, 403);
    assert.equal((await h.call(h.adm, "POST", `/billing/cheques/payment/${wait.id}`, { outcome: "CLEARED" })).status, 200);
    assert.equal((await refund()).status, 201);
    assert.equal((await h.call(h.adm, "POST", `/billing/cheques/payment/${wait.id}`, { outcome: "BOUNCED", note: "Funds insufficient" })).status, 409, "decided once");
  });

  it("a returned cheque makes the bill due again and takes the money out of the day", async () => {
    const before = await h.today();
    const p = await h.patient("Cheque Back");
    const inv = await h.bill(p.id, 900, "CHEQUE");
    const pay = inv.payments[0];
    assert.equal((await h.call(h.adm, "POST", `/billing/cheques/payment/${pay.id}`, { outcome: "BOUNCED" })).status, 400, "needs what the bank said");
    await h.ok(h.call(h.adm, "POST", `/billing/cheques/payment/${pay.id}`, { outcome: "BOUNCED", note: "Funds insufficient" }), 200);
    const now = (await h.call(h.rec, "GET", `/invoices/${inv.id}`)).body;
    assert.equal(now.status, "UNPAID");
    assert.equal(now.duePaise, 90_000);
    assert.equal(now.payments.reduce((a: number, x: { amountPaise: number }) => a + x.amountPaise, 0), 0, "two rows, neither rewritten");
    assert.equal((await h.today()).byMethod.CHEQUE, before.byMethod.CHEQUE);
  });

  it("a deposit made with a returned cheque is emptied, and the bills it had paid are due again", async () => {
    const p = await h.patient("Cheque Deposit");
    const adv = await h.deposit(p.id, 1_000, "CHEQUE");
    const inv = await h.bill(p.id, 600);
    await useDeposit(inv.id, 60_000);
    await h.ok(h.call(h.adm, "POST", `/billing/cheques/deposit/${adv.id}`, { outcome: "BOUNCED", note: "Signature differs" }), 200);
    assert.equal(await balance(p.id), 0);
    assert.equal((await h.call(h.rec, "GET", `/invoices/${inv.id}`)).body.duePaise, 60_000);
    const [sum] = await h.raw((tx) => tx.$queryRaw<{ v: bigint }[]>`SELECT sum(amount_paise) AS v FROM hms.advance_allocations WHERE advance_id = ${adv.id}::uuid`);
    assert.equal(Number(sum!.v), 0);
  });
});
