import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { addStaff, admin, cleanupTenant, makeTenant, staffToken } from "./helpers";
import { hospital, inDays, type Hospital } from "./moneyKit";
import { todayIst } from "../src/guards";
import { change } from "../src/summary";
import { logoOf } from "../src/tax";
import { barcodePng } from "../src/codes";

let h: Hospital, stranger: string, O: Awaited<ReturnType<typeof makeTenant>>;
before(async () => { h = await hospital("screens"); O = await makeTenant("screens2"); await admin.tenant.update({ where: { id: O.tenantId }, data: { planCode: "UNLIMITED" } }); stranger = await staffToken(h.app, (await addStaff(O, "OWNER", "Other Owner")).phone); });
after(async () => { await cleanupTenant(O); await h.done(); });
const month = todayIst().slice(0, 7);
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);
const isPdf = (r: { status: number; body: unknown }) => { assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((r.body as Buffer).subarray(0, 5).toString(), "%PDF-"); };

describe("one bill paid in several ways", () => {
  it("saves every part or none of them, and never more than is due", async () => {
    const p = await h.patient("Split Payer"), b = await h.bill(p.id, 1_000);
    const pay = (payments: unknown, token = h.rec, key?: string) => h.call(token, "POST", `/invoices/${b.id}/payments`, { payments }, key);
    assert.equal((await pay([{ amountPaise: 60_000, method: "CASH" }, { amountPaise: 60_000, method: "UPI" }])).status >= 400, true, "more than the bill");
    assert.equal((await pay([{ amountPaise: 50_000, method: "CASH" }, { amountPaise: 50_000, method: "ADVANCE" }])).status, 400, "there is no deposit to use");
    assert.equal((await h.call(h.rec, "GET", `/invoices/${b.id}`)).body.paidPaise, 0, "the cash part was not kept by itself");
    assert.equal((await pay([])).status, 400);
    assert.equal((await pay([{ amountPaise: 100, method: "CASH" }], h.doc)).status, 403);
    assert.equal((await pay([{ amountPaise: 100, method: "CASH" }], stranger)).status, 404);
    const key = randomUUID(), parts = [{ amountPaise: 40_000, method: "CASH" }, { amountPaise: 60_000, method: "UPI", reference: "UPI-77" }];
    const first = await pay(parts, h.rec, key), again = await pay(parts, h.rec, key);
    assert.equal(first.status, 201); assert.equal(first.body.status, "PAID");
    assert.equal(again.body.payments.length, 2, "sent twice, saved once");
    const row = await h.raw((tx) => tx.payment.findMany({ where: { invoiceId: b.id } }));
    assert.deepEqual(row.map((r) => [r.method, r.amountPaise]).sort(), [["CASH", 40_000], ["UPI", 60_000]]);
  });
  it("two desks taking the whole bill at once: one of them is told it is paid", async () => {
    const p = await h.patient("Two Desks"), b = await h.bill(p.id, 300);
    const rs = await Promise.all([1, 2, 3].map(() => h.call(h.rec, "POST", `/invoices/${b.id}/payments`, { payments: [{ amountPaise: 10_000, method: "CASH" }, { amountPaise: 20_000, method: "CARD" }] })));
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    assert.equal((await h.call(h.rec, "GET", `/invoices/${b.id}`)).body.paidPaise, 30_000);
  });
});

describe("what is owed", () => {
  it("adds up to the open bills and splits them by age", async () => {
    const p = await h.patient("Old Debt"), b = await h.bill(p.id, 700);
    await h.raw((tx) => tx.invoice.update({ where: { id: b.id }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } }));
    const d = (await h.call(h.rec, "GET", "/billing/dues")).body;
    const open = await h.raw((tx) => tx.invoice.findMany({ where: { status: { in: ["UNPAID", "PARTIAL"] } } }));
    assert.equal(d.patientsPaise + d.companiesPaise, sum(open, (i) => i.totalPaise - i.creditedPaise - i.paidPaise));
    assert.equal(d.bills, open.length);
    assert.equal(d.overMonth.paise, 70_000);
    assert.equal(d.underWeekPaise + d.underMonthPaise + d.overMonth.paise, d.patientsPaise);
    const due = (await h.call(h.rec, "GET", "/invoices?status=DUE")).body as { id: string; patientDuePaise: number }[];
    assert.deepEqual(due.map((x) => x.id).sort(), open.map((x) => x.id).sort());
    assert.equal(sum(due, (x) => x.patientDuePaise), d.patientsPaise);
    assert.equal((await h.call(h.doc, "GET", "/billing/dues")).status, 403);
    assert.equal((await h.call(stranger, "GET", "/billing/dues")).body.patientsPaise, 0);
  });
  it("the list opens on the dates, the doctor or the discount a report asks for", async () => {
    const p = await h.patient("Listed Once"), b = await h.ok(h.call(h.owner, "POST", "/invoices", { patientId: p.id, discountPaise: 5_000, discountReason: "Staff family", lines: [{ description: "Dressing", unitPaise: 50_000 }] }));
    const ids = async (q: string) => ((await h.ok(h.call(h.rec, "GET", `/invoices?${q}`), 200)) as { id: string }[]).map((x) => x.id);
    assert.deepEqual(await ids("status=BILLED&discounted=1"), [b.id]);
    assert.ok(!(await ids(`from=${inDays(-3)}&to=${inDays(-2)}`)).includes(b.id));
    assert.ok((await ids(`from=${todayIst()}`)).includes(b.id));
    assert.deepEqual(await ids(`doctorId=${h.T.doctor.id}`), [], "no visit, no doctor");
    assert.equal((await h.call(h.rec, "GET", "/invoices?from=yesterday")).status, 400);
  });
});

describe("the overview, the reports and the printed summary", () => {
  it("say the same as the bills and payments behind them", async () => {
    const p = await h.patient("Figures Example");
    const mixed = await h.ok(h.call(h.owner, "POST", "/invoices", { patientId: p.id, discountPaise: 3_333, discountReason: "Long-time patient", lines: [{ kind: "CONSULTATION", description: "Consultation", unitPaise: 33_300 }, { kind: "LAB", description: "Blood count", unitPaise: 21_101 }, { description: "Dressing", unitPaise: 9_999 }] }));
    await h.ok(h.call(h.rec, "POST", `/invoices/${mixed.id}/payments`, { amountPaise: 20_000, method: "UPI" }));
    const gone = await h.bill(p.id, 90); await h.ok(h.call(h.owner, "POST", `/invoices/${gone.id}/void`, { reason: "Written twice" }), 200).catch(async () => undefined);
    const from = `${month}-01`, to = todayIst(), e = await h.ok(h.call(h.owner, "GET", "/analytics/executive"), 200), r = (await h.ok(h.call(h.owner, "GET", `/analytics/report?from=${from}&to=${to}`), 200)).money;
    const bills = await h.raw((tx) => tx.invoice.findMany({ where: { status: { not: "VOID" }, createdAt: { gte: new Date(`${from}T00:00:00+05:30`) } } }));
    assert.equal(e.kpis.billedPaise, sum(bills, (b) => b.totalPaise));
    assert.equal(e.kpis.bills, bills.length);
    assert.equal(r.billedPaise, e.kpis.billedPaise); assert.equal(r.collectedPaise, e.kpis.collectedPaise); assert.equal(r.settledPercent, e.kpis.settledPercent);
    for (const rows of [e.revenueBySource, e.doctors]) assert.equal(sum(rows as { billedPaise: number }[], (x) => x.billedPaise), e.kpis.billedPaise, "the parts add up to the whole, to the paisa");
    assert.ok(e.revenueBySource.some((s: { source: string }) => s.source === "LAB"), "a test on a desk bill counts for the laboratory");
    const paid = sum(bills, (b) => b.paidPaise - b.refundedPaise), owed = sum(bills, (b) => b.totalPaise - b.creditedPaise - b.refundedPaise);
    assert.equal(e.kpis.settledPercent, Math.round((paid / owed) * 1000) / 10);
    assert.equal(sum(e.trend as { billedPaise: number; day: string }[], (t) => (t.day >= from ? t.billedPaise : 0)), e.kpis.billedPaise);
    assert.equal(e.control.discountPaise, sum(bills, (b) => b.discountPaise));
    isPdf(await h.call(h.owner, "GET", `/analytics/monthly.pdf?month=${month}`));
  });
  it("credits a doctor with the bills of their own visits", async () => {
    const p = await h.patient("Doctor Income");
    const a = await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: h.T.doctor.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() }));
    const b = await h.ok(h.call(h.rec, "POST", "/invoices", { patientId: p.id, appointmentId: a.id, lines: [{ kind: "CONSULTATION", description: "Consultation", unitPaise: 45_000 }] }));
    const d = (await h.call(h.owner, "GET", "/analytics/executive")).body.doctors.find((x: { doctorId: string }) => x.doctorId === h.T.doctor.id);
    assert.equal(d.billedPaise, 45_000);
    assert.deepEqual(((await h.call(h.owner, "GET", `/invoices?status=BILLED&doctorId=${h.T.doctor.id}`)).body as { id: string }[]).map((x) => x.id), [b.id]);
  });
  it("does not count a visit still to come as one the patient missed", async () => {
    const p = await h.patient("Did Not Come");
    const at = async (when: Date, status: "NO_SHOW" | "COMPLETED" | "SCHEDULED") => h.raw(async (tx) => tx.appointment.create({ data: { tenantId: h.T.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, patientId: p.id, scheduledAt: when, status } }));
    const day = (n: number, hour: number) => new Date(`${inDays(n)}T${String(hour).padStart(2, "0")}:00:00+05:30`);
    await at(day(-3, 10), "NO_SHOW"); await at(day(-3, 11), "COMPLETED"); await at(day(-3, 12), "COMPLETED"); await at(day(-3, 13), "COMPLETED");
    const v = (await h.call(h.owner, "GET", `/analytics/report?from=${inDays(-3)}&to=${inDays(-3)}`)).body.visits;
    assert.equal(v.noShowRate, 25);
    const now = (await h.call(h.owner, "GET", "/analytics/executive")).body.kpis, rows = await h.raw((tx) => tx.appointment.findMany({ where: { status: { not: "CANCELLED" }, scheduledAt: { gte: new Date(`${month}-01T00:00:00+05:30`), lt: new Date() } } }));
    assert.equal(now.noShowPercent, Math.round((rows.filter((x) => x.status === "NO_SHOW").length / rows.length) * 1000) / 10);
  });
  it("compares only when there is enough to compare with", () => {
    assert.equal(change(300, 200, 9), null); assert.equal(change(300, 200, 10), 50); assert.equal(change(300, 0, 50), null);
  });
  it("speaks of collection only against a target the hospital set, and only for a month that is over", async () => {
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 10)).toISOString().slice(0, 7);
    const p = await h.patient("Last Month"), b = await h.bill(p.id, 400);
    await h.raw((tx) => tx.invoice.update({ where: { id: b.id }, data: { createdAt: new Date(`${last}-10T12:00:00+05:30`) } }));
    const says = async () => ((await h.call(h.owner, "GET", "/analytics/executive")).body.insights as { title: string }[]).filter((i) => i.title.includes("of what was billed"));
    assert.deepEqual(await says(), []);
    const s = (await h.call(h.owner, "GET", "/settings/money")).body, put = (collectionTargetPercent: unknown) => h.call(h.owner, "PUT", "/settings/money", { cashLimitOn: s.cashLimitOn, cashLimitPaise: s.cashLimitPaise, discountCeilings: s.discountCeilings, collectionTargetPercent });
    assert.equal((await put(101)).status, 400);
    assert.equal((await put(80)).status, 200);
    assert.equal((await h.call(h.adm, "PUT", "/settings/money", { collectionTargetPercent: 1 })).status, 403, "only the owner's own limits");
    assert.equal((await says()).length, 1);
    assert.equal((await h.call(h.owner, "GET", `/analytics/executive?month=${last}`)).body.kpis.billedPaise >= 40_000, true);
    assert.equal((await put(null)).status, 200);
    assert.deepEqual(await says(), []);
  });
  it("is for the people who may see it, and not for a month that has not begun", async () => {
    assert.equal((await h.call(h.rec, "GET", "/analytics/monthly.pdf")).status, 403);
    assert.equal((await h.call(h.owner, "GET", "/analytics/monthly.pdf?month=2099-01")).status, 400);
    assert.equal((await h.call(h.owner, "GET", "/analytics/executive?month=2026-13")).status, 400);
    assert.equal((await h.call(stranger, "GET", "/analytics/executive")).body.kpis.billedPaise, 0);
  });
});

describe("the pharmacy's figures and papers", () => {
  it("margin counts only what has a known cost, over everything sold and not only the best sellers", async () => {
    const known = await h.medicine("Knownol", 1_000, 100);
    const free = await h.ok(h.call(h.pharm, "POST", "/medicines", { name: "Costless", genericName: "Paracetamol", pricePaise: 5_000, reorderLevel: 0 }));
    await h.ok(h.call(h.pharm, "POST", "/pharmacy/receipts", { medicineId: free.id, batchNo: "NC1", expiryDate: inDays(200), qty: 10 }));
    await h.shift();
    const sell = (medicineId: string, qty: number, paise: number) => h.ok(h.call(h.pharm, "POST", "/pos/sales", { customerName: "Walk In", items: [{ medicineId, qty }], payments: [{ method: "CASH", amountPaise: paise }] }));
    await sell(known.id, 10, 10_000); await sell(free.id, 1, 5_000);
    const s = await h.ok(h.call(h.pharm, "GET", "/pharmacy/reports/sales"), 200);
    assert.equal(s.marginPaise, 5_000, "ten at a cost of Rs 5, sold at Rs 10"); assert.equal(s.marginPercent, 50); assert.equal(s.marginCoversPercent, 67);
    assert.equal(s.topItems.find((t: { name: string }) => t.name === "Costless").marginPaise, null);
    const v = await h.ok(h.call(h.pharm, "GET", "/pharmacy/reports/stock-value"), 200);
    assert.equal(v.items.find((i: { name: string }) => i.name === "Costless").costUnknown, true);
  });
  it("a supplier's bill is booked in once unless somebody says it is another delivery", async () => {
    const m = await h.medicine("Twiceol", 500, 10), s = await h.ok(h.call(h.pharm, "POST", "/suppliers", { name: "Once Agencies", phone: "0821 1" }));
    const grn = (p: object = {}) => h.call(h.pharm, "POST", "/goods-receipts", { supplierId: s.id, billNo: "KA/17", lines: [{ medicineId: m.id, batchNo: "T1", expiryDate: inDays(300), qty: 10, costPaise: 200 }], ...p });
    const two = await Promise.all([grn(), grn()]);
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409], "entered at two desks at once");
    const no = await grn({ billNo: "ka/17" });
    assert.equal(no.status, 409); assert.equal(no.body.code, "SAME_BILL"); assert.match(no.body.grnNo, /^GRN-/);
    assert.equal((await grn({ acceptSameBill: true })).status, 201);
    assert.equal((await grn({ billNo: undefined })).status, 201, "without a number nothing can be compared");
    const l = (await h.call(h.pharm, "GET", `/suppliers/${s.id}/ledger`)).body;
    assert.equal(l.duePaise, 6_000); assert.equal(l.bills, 3);
    assert.equal((await h.ok(h.call(h.pharm, "PATCH", `/suppliers/${s.id}`, { phone: null }), 200)).phone, null, "a wrong number can be taken off");
  });
  it("prints the order and the doctor's statement for whoever may see them", async () => {
    const m = await h.medicine("Orderol", 700, 10), s = await h.ok(h.call(h.pharm, "POST", "/suppliers", { name: "Paper Agencies" }));
    const po = await h.ok(h.call(h.pharm, "POST", "/purchase-orders", { supplierId: s.id, placeOrder: true, lines: [{ medicineId: m.id, qty: 3, costPaise: 250 }] }));
    isPdf(await h.call(h.pharm, "GET", `/purchase-orders/${po.id}/pdf`));
    assert.equal((await h.call(h.rec, "GET", `/purchase-orders/${po.id}/pdf`)).status, 403);
    assert.equal((await h.call(stranger, "GET", `/purchase-orders/${po.id}/pdf`)).status, 404);
    const p = await h.patient("Statement Example"), a = await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: h.T.doctor.id, scheduledAt: new Date(Date.now() + 120_000).toISOString() }));
    await h.ok(h.call(h.rec, "POST", "/invoices", { patientId: p.id, appointmentId: a.id, lines: [{ kind: "CONSULTATION", description: "Consultation", unitPaise: 10_000 }], payment: { method: "CASH" } }));
    isPdf(await h.call(h.owner, "GET", `/payouts/statement.pdf?period=${month}&doctorId=${h.T.doctor.id}`));
    assert.equal((await h.call(h.rec, "GET", `/payouts/statement.pdf?period=${month}&doctorId=${h.T.doctor.id}`)).status, 403);
    assert.equal((await h.call(stranger, "GET", `/payouts/statement.pdf?period=${month}&doctorId=${h.T.doctor.id}`)).status, 404);
  });
});

describe("the hospital's logo", () => {
  it("is a real picture, set by whoever runs the settings, and printed on the papers", async () => {
    const png = `data:image/png;base64,${(await barcodePng("LOGO", { height: 8, scale: 1 })).toString("base64")}`;
    assert.equal((await h.call(h.rec, "PUT", "/settings/logo", { image: png })).status, 403);
    for (const bad of ["data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,AAAA", "https://example.test/logo.png", `data:image/png;base64,iVBORw0KGgo${"A".repeat(290_000)}`]) assert.equal((await h.call(h.owner, "PUT", "/settings/logo", { image: bad })).status, 400, bad.slice(0, 40));
    assert.equal((await h.call(h.owner, "PUT", "/settings/logo", { image: png })).status, 200);
    assert.equal((await h.call(h.rec, "GET", "/settings/logo")).body.image, png);
    assert.equal((await h.call(stranger, "GET", "/settings/logo")).body.image, null);
    assert.ok(await h.raw((tx) => logoOf(tx, h.T.tenantId)));
    const p = await h.patient("Logo Example"), b = await h.bill(p.id, 100);
    isPdf(await h.call(h.rec, "GET", `/invoices/${b.id}/pdf`));
    // A file that only starts like a picture must not stop a bill.
    await h.ok(h.call(h.owner, "PUT", "/settings/logo", { image: "data:image/png;base64,iVBORw0KGgoAAAA" }), 200);
    isPdf(await h.call(h.rec, "GET", `/invoices/${b.id}/pdf`));
    assert.equal((await h.call(h.owner, "PUT", "/settings/logo", { image: null })).status, 200);
  });
});

describe("the staff list", () => {
  it("says who has not signed in for a while", async () => {
    const silent = await addStaff(h.T, "NURSE", "Never Here");
    const team = (await h.ok(h.call(h.owner, "GET", "/team"), 200)).members as { identityId: string; lastSignIn: string | null; idle: boolean }[];
    const me = team.find((m) => m.identityId === h.users.owner)!, other = team.find((m) => m.identityId === silent.id)!;
    assert.ok(me.lastSignIn); assert.equal(me.idle, false); assert.equal(other.lastSignIn, null);
  });
});
