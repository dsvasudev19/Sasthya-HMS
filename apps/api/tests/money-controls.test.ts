import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { signHmac, type PaymentGateway } from "@hms/billing-core";
import { buildApp } from "../src/app";
import { todayIst } from "../src/guards";
import { APP_SECRET, appDb, provider } from "./helpers";
import { caller, hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("controls"); });
after(async () => { await h.done(); });

describe("discounts", () => {
  const make = (patientId: string, o: object, token = h.rec) => h.call(token, "POST", "/invoices", { patientId, lines: [{ description: "Minor procedure", unitPaise: 100_000 }], ...o });
  const ask = (o: object, token = h.rec) => h.call(token, "POST", "/billing/discount-approvals", { context: "BILL", subtotalPaise: 100_000, discountPaise: 20_000, reason: "Cannot afford it", ...o });
  const decide = (id: string, approve: boolean, token = h.adm) => h.call(token, "POST", `/billing/discount-approvals/${id}/decide`, { approve });

  it("needs a reason at all, and a second person above the ceiling of the role", async () => {
    const p = await h.patient("Discount Dev");
    assert.equal((await make(p.id, { discountPaise: 100 })).body.code, "DISCOUNT_REASON");
    const small = await h.ok(make(p.id, { discountPaise: 5_000, discountReason: "Senior citizen" }));
    assert.equal(small.discountReason, "Senior citizen");
    const over = await make(p.id, { discountPaise: 5_100, discountReason: "Senior citizen" });
    assert.equal(over.status, 403);
    assert.deepEqual([over.body.code, over.body.ceiling, over.body.percent], ["DISCOUNT_APPROVAL", 5, 5.1]);
    await h.ok(make(p.id, { discountPaise: 90_000, discountReason: "Owner's decision" }, h.owner));
  });

  it("an approval is given by someone else, for that much, once", async () => {
    const p = await h.patient("Approval Anu");
    const r = await h.ok(ask({ patientId: p.id }));
    const give = (o: object = {}, token = h.rec) => make(p.id, { discountPaise: 20_000, discountReason: "Cannot afford it", discountApprovalId: r.id, ...o }, token);
    assert.equal((await give()).status, 409, "not approved yet");
    assert.equal((await decide(r.id, true, h.rec)).status, 403);
    assert.ok((await h.call(h.adm, "GET", "/billing/discount-approvals")).body.some((x: { id: string }) => x.id === r.id));
    assert.ok((await h.call(h.adm, "GET", "/inbox")).body.alerts.some((a: { key: string }) => a.key === "discount-asks"));
    await h.ok(decide(r.id, true), 200);
    assert.equal((await decide(r.id, false)).status, 409, "answered once");
    assert.equal((await give({ discountPaise: 20_001 })).status, 409, "not a paisa more");
    assert.equal((await give({ lines: [{ description: "Minor procedure", unitPaise: 50_000 }] })).status, 409, "nor the same rupees off a smaller bill");
    assert.equal((await give({}, h.pharm)).status, 403);
    const other = await h.patient("Someone Else");
    assert.equal((await make(other.id, { discountPaise: 20_000, discountReason: "Cannot afford it", discountApprovalId: r.id })).status, 409, "nor another patient");
    const both = await Promise.all([give(), give()]);
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 409], "used once");
    assert.equal(both.find((x) => x.status === 201)!.body.discountApprovedBy, h.users.adm);
  });

  it("nobody approves their own, in the software or in the database", async () => {
    const r = await h.ok(ask({ subtotalPaise: 100_000, discountPaise: 50_000 }, h.adm));
    assert.equal((await decide(r.id, true)).status, 403);
    await assert.rejects(h.raw((tx) => tx.discountApproval.update({ where: { id: r.id }, data: { status: "APPROVED", decidedBy: h.users.adm, decidedAt: new Date() } })));
    await h.ok(decide(r.id, false, h.owner), 200);
    assert.equal((await h.call(h.adm, "GET", `/billing/discount-approvals/${r.id}`)).body.status, "REFUSED");
  });

  it("a price below the list, or an item for nothing, is a discount under another name", async () => {
    const p = await h.patient("Zero Price");
    assert.equal((await make(p.id, { lines: [{ description: "Consultation (in person)", unitPaise: 0 }] })).body.code, "DISCOUNT_REASON");
    assert.equal((await make(p.id, { lines: [{ description: "Consultation (in person)", unitPaise: 10_000 }], discountReason: "Known to doctor" })).body.percent, 50);
    assert.equal((await make(p.id, { lines: [{ description: "Bandage", unitPaise: 0 }, { description: "Dressing", unitPaise: 5_000 }], discountReason: "Sample" })).body.code, "DISCOUNT_APPROVAL");
    await h.ok(make(p.id, { lines: [{ description: "Consultation (in person)", unitPaise: 19_500 }], discountReason: "Change not available" }));
  });

  it("holds at the pharmacy counter, and the hospital's own policy still has the last word", async () => {
    const m = await h.medicine("Disc Tab", 10_000, 50);
    await h.shift();
    const sell = (o: object) => h.call(h.pharm, "POST", "/pos/sales", { customerName: "Counter", items: [{ medicineId: m.id, qty: 1 }], ...o });
    assert.equal((await sell({ discountPercent: 4, payments: [{ method: "CASH", amountPaise: 9_600 }] })).body.code, "DISCOUNT_REASON");
    assert.equal((await sell({ discountPercent: 8, discountReason: "Regular", payments: [{ method: "CASH", amountPaise: 9_200 }] })).body.code, "DISCOUNT_APPROVAL");
    const r = await h.ok(ask({ context: "POS", subtotalPaise: 10_000, discountPaise: 800, reason: "Regular" }, h.pharm));
    await h.ok(decide(r.id, true), 200);
    await h.ok(h.call(h.owner, "POST", "/policies", { name: "Counter cap", permission: "pharmacy:pos", appliesToRoles: ["PHARMACIST"], conditions: [{ attr: "discountPercent", op: "gt", value: 7.5 }], message: "At most 7.5% at the counter" }));
    const denied = await sell({ discountPercent: 8, discountReason: "Regular", discountApprovalId: r.id, payments: [{ method: "CASH", amountPaise: 9_200 }] });
    assert.equal(denied.body.error, "At most 7.5% at the counter");
  });

  it("the report shows who gave what, why, and who agreed", async () => {
    assert.equal((await h.call(h.rec, "GET", "/billing/discounts")).status, 403);
    const r = await h.ok(h.call(h.adm, "GET", "/billing/discounts"), 200);
    const row = r.rows.find((x: { approvedBy: string | null }) => x.approvedBy);
    assert.deepEqual([row.reason, row.approvedBy, row.percent], ["Cannot afford it", "Asha Admin", 20]);
    assert.equal(r.discountPaise, r.rows.reduce((a: number, x: { discountPaise: number }) => a + x.discountPaise, 0));
    assert.equal((await h.call(h.owner, "GET", "/exports/DISCOUNTS")).status, 200);
  });
});

describe("cash of two lakh rupees or more", () => {
  it("is refused from one person in a day across bills and deposits, even at two desks at once", async () => {
    const p = await h.patient("Cash Kumar");
    await h.bill(p.id, 90_000, "CASH");
    await h.deposit(p.id, 100_000, "CASH");
    const inv = await h.bill(p.id, 20_000);
    const over = await h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 1_000_000, method: "CASH" });
    assert.equal(over.status, 409);
    assert.deepEqual([over.body.code, over.body.alreadyPaise, over.body.canTakePaise], ["CASH_LIMIT", 19_000_000, 999_900], "Rs 1,90,000 taken, Rs 9,999 still possible");
    assert.match(over.body.error, /UPI, card/);
    const rs = await Promise.all([1, 2, 3].map(() => h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 600_000, method: "CASH" })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
    await h.ok(h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 1_400_000, method: "UPI" }));
    const other = await h.patient("Other Person");
    await h.bill(other.id, 150_000, "CASH");
  });

  it("using a deposit receives nothing; one bill and one stay are counted across days", async () => {
    const p = await h.patient("Deposit Then Bill");
    await h.deposit(p.id, 199_999, "CASH");
    const inv = await h.bill(p.id, 300_000);
    await h.ok(h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 19_999_900, method: "ADVANCE" }));
    const q = await h.patient("Two Days");
    const b = await h.bill(q.id, 300_000);
    await h.ok(h.call(h.rec, "POST", `/invoices/${b.id}/payments`, { amountPaise: 15_000_000, method: "CASH" }));
    await h.raw((tx) => tx.$executeRaw`UPDATE hms.payments SET received_at = received_at - interval '3 days' WHERE invoice_id = ${b.id}::uuid`);
    assert.equal((await h.call(h.rec, "POST", `/invoices/${b.id}/payments`, { amountPaise: 5_000_000, method: "CASH" })).body.code, "CASH_LIMIT", "the same bill, three days later");
    assert.equal((await h.call(h.rec, "POST", "/invoices", { patientId: q.id, lines: [{ description: "Other", unitPaise: 5_000_000 }], payment: { method: "CASH" } })).status, 201, "another bill on another day");
  });

  it("walk-in customers are added up by phone number", async () => {
    const m = await h.medicine("Costly Vial", 5_000_000, 10);
    const buy = (phone: string, qty: number) => h.call(h.pharm, "POST", "/pos/sales", { customerName: "W", customerPhone: phone, items: [{ medicineId: m.id, qty }], payments: [{ method: "CASH", amountPaise: 5_000_000 * qty }] });
    await h.ok(buy("9811111111", 3));
    assert.equal((await buy("9811111111", 1)).body.code, "CASH_LIMIT");
    await h.ok(buy("9822222222", 1));
  });

  it("only the owner can switch it off, with a reason, and it is on record; nobody can raise it", async () => {
    const s = (await h.call(h.owner, "GET", "/settings/money")).body;
    const put = (o: object, token = h.owner) => h.call(token, "PUT", "/settings/money", { cashLimitOn: true, cashLimitPaise: s.cashLimitPaise, discountCeilings: s.discountCeilings, ...o });
    assert.equal((await put({ cashLimitOn: false, reason: "Long enough reason" }, h.adm)).status, 403);
    assert.equal((await put({ cashLimitOn: false })).body.code, "REASON_REQUIRED");
    assert.equal((await put({ cashLimitPaise: 30_000_000, reason: "Long enough reason" })).status, 400);
    await h.ok(put({ cashLimitOn: false, reason: "Exempt under a notification, see file 12" }), 200);
    const log = await h.raw((tx) => tx.auditLog.findFirstOrThrow({ where: { action: "money.cash_limit_off" } }));
    assert.match(JSON.stringify(log.meta), /see file 12/);
    const p = await h.patient("Limit Off");
    await h.bill(p.id, 250_000, "CASH");
    await h.ok(put({ cashLimitPaise: 5_000_000 }), 200);
    const q = await h.patient("Lower Limit");
    assert.match((await h.call(h.rec, "POST", `/patients/${q.id}/advances`, { amountPaise: 5_000_000, method: "CASH" })).body.error, /^This hospital does not allow/);
    await h.ok(put({ reason: "Back to the legal amount" }), 200);
  });
});

describe("online money that no bill can take", () => {
  const SECRET = "whsec_controls";
  let seq = 0;
  const gateway: PaymentGateway = { name: "fake", async createPaymentLink(r) { return { gatewayRef: `plink_c_${Date.now()}_${++seq}`, url: `https://pay.example/${r.reference}` }; }, verifyWebhook: (raw, sig) => sig === signHmac(raw, SECRET) };
  it("waits on a list and is used, kept or sent back once", async () => {
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway });
    const call = caller(app);
    try {
      const pay = async (name: string, billRs: number, paidRs: number) => {
        const p = await h.patient(name), inv = await h.bill(p.id, billRs);
        await h.ok(call(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {}));
        const link = await h.raw((tx) => tx.paymentLink.findFirstOrThrow({ where: { invoiceId: inv.id } }));
        const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: link.gatewayRef, notes: { tenantId: h.T.tenantId, invoiceId: inv.id } } }, payment: { entity: { id: `pay_c_${++seq}`, amount: paidRs * 100, method: "upi" } } } });
        const send = () => app.inject({ method: "POST", url: "/webhooks/razorpay", headers: { "content-type": "application/json", "x-razorpay-signature": signHmac(body, SECRET) }, payload: body });
        const rs = await Promise.all([send(), send()]);
        assert.deepEqual(rs.map((r) => r.json().outcome).sort(), ["duplicate", "unmatched"]);
        return { p, inv, u: (await h.call(h.rec, "GET", "/billing/unmatched")).body.find((x: { patientId: string }) => x.patientId === p.id) };
      };
      const before = await h.today();
      const a = await pay("Paid Too Much", 100, 150);
      assert.equal(a.u.cause, "MORE_THAN_DUE");
      assert.equal((await h.today()).collectedPaise, before.collectedPaise, "not counted until someone deals with it");
      const resolve = (id: string, body: object, token = h.adm) => h.call(token, "POST", `/billing/unmatched/${id}/resolve`, { note: "Checked with the patient", ...body });
      assert.equal((await resolve(a.u.id, { action: "DEPOSIT" }, h.rec)).status, 403);
      const both = await Promise.all([resolve(a.u.id, { action: "APPLY", invoiceId: a.inv.id }), resolve(a.u.id, { action: "DEPOSIT" })]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "dealt with once");
      const after = await h.today();
      assert.equal(after.byMethod.UPI - before.byMethod.UPI, 15_000, "all of it is counted, once, whichever way it went");

      const b = await pay("Use On Bill", 100, 150);
      const r = await h.ok(resolve(b.u.id, { action: "APPLY", invoiceId: b.inv.id }), 200);
      assert.deepEqual([r.appliedPaise, r.depositPaise], [10_000, 5_000]);
      assert.equal((await h.call(h.rec, "GET", `/invoices/${b.inv.id}`)).body.status, "PAID");
      assert.equal((await h.call(h.rec, "GET", `/patients/${b.p.id}/advances`)).body.availableBalancePaise, 5_000);
      const c = await pay("Sent Back", 100, 150);
      const mid = await h.today();
      assert.equal((await resolve(c.u.id, { action: "REFUNDED" })).status, 400, "needs the payment company's reference");
      await h.ok(resolve(c.u.id, { action: "REFUNDED", reference: "rfnd_123" }), 200);
      assert.equal((await h.today()).collectedPaise, mid.collectedPaise);
      assert.equal((await h.call(h.rec, "GET", "/billing/unmatched?status=RESOLVED")).body.length, 3);
    } finally { await app.close(); }
  });
});

// Last: it closes today, and later money belongs to tomorrow.
describe("closing the day", () => {
  it("covers bills, deposits and refunds, tender by tender, and waits for the counters", async () => {
    const p = await h.patient("Close Day");
    const adv = await h.deposit(p.id, 2_000, "UPI");
    await h.ok(h.call(h.owner, "POST", `/advances/${adv.id}/refunds`, { amountPaise: 50_000, method: "UPI", reason: "Part returned" }));
    const day = await h.today();
    assert.equal(Object.values(day.byMethod as Record<string, number>).reduce((a, b) => a + b, 0), day.collectedPaise);
    const close = (o: object = {}, token = h.adm) => h.call(token, "POST", "/billing/closings", { date: day.date, countedCashPaise: 0, counted: { UPI: day.byMethod.UPI }, notes: "Drawer moved to the safe", ...o });
    assert.equal((await close({ date: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) })).status, 400);
    assert.equal((await close()).body.code, "OPEN_SHIFTS");
    const c = await h.ok(close({ openShiftsOk: true }));
    assert.deepEqual(c.expected, day.byMethod);
    assert.deepEqual([c.expectedCashPaise, c.totalCollectedPaise, c.counted.UPI, c.openShifts], [day.byMethod.CASH, day.collectedPaise, day.byMethod.UPI, 1]);
    assert.equal((await close({ openShiftsOk: true })).status, 409);
  });

  it("a closed day takes nothing more: payments, refunds and deposits go to the next day", async () => {
    const day = await h.today();
    const tomorrow = new Date(new Date(`${todayIst()}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    assert.equal(day.postingTo, tomorrow);
    const p = await h.patient("After Hours");
    const inv = await h.bill(p.id, 500, "CASH");
    const adv = await h.deposit(p.id, 300, "CASH");
    await h.ok(h.call(h.owner, "POST", `/invoices/${inv.id}/refunds`, { amountPaise: 10_000, method: "CASH", reason: "Overcharged" }));
    await h.ok(h.call(h.owner, "POST", `/advances/${adv.id}/refunds`, { amountPaise: 10_000, method: "CASH", reason: "Not needed" }));
    const again = await h.today();
    assert.deepEqual([again.collectedPaise, again.byMethod], [day.collectedPaise, day.byMethod], "the closed day still says what was signed for");
    assert.equal((await h.call(h.owner, "GET", `/billing/collections?date=${tomorrow}`)).body.byMethod.CASH, 60_000);
    // Even a row written with the closed date is moved by the database.
    const row = await h.raw((tx) => tx.payment.create({ data: { tenantId: h.T.tenantId, invoiceId: inv.id, branchId: inv.branchId, amountPaise: 1, method: "CASH", businessDate: new Date(`${todayIst()}T00:00:00Z`) } }));
    assert.equal(row.businessDate.toISOString().slice(0, 10), tomorrow);
    await h.raw((tx) => tx.payment.delete({ where: { id: row.id } }));
  });

  it("is opened again only by someone allowed to, with a reason, and the first closing stays on record", async () => {
    const c = (await h.call(h.rec, "GET", "/billing/closings")).body[0];
    const open = (reason: string, token = h.adm) => h.call(token, "POST", `/billing/closings/${c.id}/reopen`, { reason });
    assert.equal((await open("Counted the wrong drawer", h.rec)).status, 403);
    assert.equal((await open("oops")).status, 400);
    await h.ok(open("Counted the wrong drawer"), 200);
    assert.equal((await open("Counted the wrong drawer")).status, 409);
    const day = await h.today();
    assert.equal(day.closing, null);
    await h.ok(h.call(h.adm, "POST", "/billing/closings", { date: day.date, countedCashPaise: 100, openShiftsOk: true, notes: "Counted again" }));
    const all = (await h.call(h.rec, "GET", "/billing/closings")).body.filter((x: { date: string }) => x.date.startsWith(day.date));
    assert.equal(all.length, 2);
    assert.equal(all.filter((x: { reopenReason: string | null }) => x.reopenReason === "Counted the wrong drawer").length, 1);
    await assert.rejects(appDb.$executeRawUnsafe("UPDATE hms.daily_closings SET counted_cash_paise = 1"), /permission denied/);
  });

  it("payments racing with the closing are either in it or on the next day, never lost", async () => {
    const b = await hospital("race");
    try {
      const p = await b.patient("Race Close");
      const bills = await Promise.all(Array.from({ length: 12 }, () => b.bill(p.id, 10)));
      const date = todayIst();
      const [closing, ...pays] = await Promise.all([
        b.call(b.adm, "POST", "/billing/closings", { date, countedCashPaise: 0, notes: "Race" }),
        ...bills.map((i) => b.call(b.rec, "POST", `/invoices/${i.id}/payments`, { amountPaise: 1_000, method: "CASH" })),
      ]);
      assert.ok(pays.every((r) => r.status === 201));
      const inDay = await b.today();
      assert.equal(closing!.body.expectedCashPaise, inDay.byMethod.CASH, "what was signed is what the day holds");
      const next = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
      assert.equal(inDay.byMethod.CASH + (await b.call(b.owner, "GET", `/billing/collections?date=${next}`)).body.byMethod.CASH, 12_000);
    } finally { const { cleanupTenant } = await import("./helpers"); await cleanupTenant(b.T); await b.app.close(); }
  });
});
