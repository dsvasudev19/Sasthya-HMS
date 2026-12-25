import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";
import type { PaymentGateway } from "@hms/billing-core";
import { buildApp } from "../src/app";
import { addMonths } from "../src/cards";
import { cell } from "../src/exports";
import { flagForText } from "../src/lab";
import { addStaff, admin, appDb, APP_SECRET, auth, cleanupIdentities, newPhone, patientToken, provider, staffToken } from "./helpers";
import { caller, hospital, type Hospital } from "./moneyKit";

/** Things that go right on a quiet day with little data, and used to go wrong at midnight, with a slow gateway, in a big hospital or with an unusual reading. */
let h: Hospital;
const phones: string[] = [];
const person = () => { const p = newPhone(); phones.push(p); return p; };
const as = async (role: string, name: string) => { const s = await addStaff(h.T, role, name); return { id: s.id, token: await staffToken(h.app, s.phone) }; };
const DAY = 86_400_000;
const ist = (at = Date.now()) => new Date(at + 5.5 * 3_600_000).toISOString().slice(0, 10);
before(async () => { h = await hospital("edges"); });
after(async () => { await cleanupIdentities(phones); await h.done(); });

describe("the day changes while the server is running", () => {
  it("the day's collections are those of the day it is now", async () => {
    const claims = h.app.jwt.decode<{ sub: string; tid: string; role: string; roles: string[]; sid: string; kind: "staff" }>(h.owner)!;
    const { sub, tid, role, roles, sid } = claims;
    const longer = h.app.jwt.sign({ kind: "staff", sub, tid, role, roles, sid }, { expiresIn: "3d" });
    mock.timers.enable({ apis: ["Date"], now: Date.now() + DAY });
    try { assert.equal((await h.ok(h.call(longer, "GET", "/billing/collections"), 200)).date, ist()); } finally { mock.timers.reset(); }
  });
  it("a card sold on the last day of a month ends on the last day of a shorter one, on the Indian calendar", () => {
    const at = (s: string) => new Date(`${s}+05:30`);
    assert.equal(addMonths(at("2027-01-31T10:00:00"), 1).getTime(), at("2027-02-28T10:00:00").getTime());
    assert.equal(addMonths(at("2028-02-29T00:30:00"), 12).getTime(), at("2029-02-28T00:30:00").getTime());
    assert.equal(addMonths(at("2027-04-01T00:30:00"), 12).getTime(), at("2028-04-01T00:30:00").getTime());
  });
});

describe("paying online", () => {
  it("a slow gateway does not hold a database connection, and a second tap gives the same link", async () => {
    let made = 0, open = -1;
    const refs = new Set<string>();
    const gateway: PaymentGateway = { name: "fake", verifyWebhook: () => false, async createPaymentLink(r) {
      // What the database sees while the gateway is thinking: nobody waiting inside a transaction.
      open = Number((await admin.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction' AND pid <> pg_backend_pid()`)[0]!.n);
      assert.ok(!refs.has(r.reference) && r.reference.length <= 40, "every link has a reference of its own"); refs.add(r.reference);
      return { gatewayRef: `plink_e_${Date.now()}_${++made}`, url: `https://pay.example/${made}` };
    } };
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway }), call = caller(app);
    try {
      const p = await h.patient("Online Payer"), inv = await h.bill(p.id, 500);
      const [a, b] = [await call(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {}), await call(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {})];
      assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(open, 0);
      assert.equal(b.body.url, a.body.url); assert.equal(made, 1);
      await h.ok(h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 10_000, method: "CASH" }));
      const c = await call(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {});
      assert.deepEqual([c.body.amountPaise, made], [40_000, 2], "another amount, another link");
    } finally { await app.close(); }
  });
  it("a link paid after a company took on part of the bill does not pay that part twice", async () => {
    const gateway: PaymentGateway = { name: "fake", verifyWebhook: () => true, createPaymentLink: async () => ({ gatewayRef: `plink_co_${Date.now()}`, url: "https://pay.example/co" }) };
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway });
    try {
      const p = await h.patient("Company Later"), inv = await h.bill(p.id, 1_000);
      await h.ok(caller(app)(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {}));
      const link = await h.raw((tx) => tx.paymentLink.findFirstOrThrow({ where: { invoiceId: inv.id } }));
      const co = await h.ok(h.call(h.adm, "POST", "/companies", { name: "Later Works" })), [m] = await h.ok(h.call(h.adm, "POST", `/companies/${co.id}/members`, { members: [{ employeeNo: "L1", fullName: "Company Later" }] }));
      await h.ok(h.call(h.adm, "POST", `/invoices/${inv.id}/company`, { accountId: co.id, memberId: m.id, sharePercent: 80 }));
      const paid = { event: "payment_link.paid", payload: { payment_link: { entity: { id: link.gatewayRef, notes: { tenantId: h.T.tenantId, invoiceId: inv.id } } }, payment: { entity: { id: `pay_co_${Date.now()}`, amount: 100_000, method: "upi" } } } };
      const r = await app.inject({ method: "POST", url: "/webhooks/razorpay", headers: { "content-type": "application/json", "x-razorpay-signature": "x" }, payload: JSON.stringify(paid) });
      assert.equal(r.json().outcome, "unmatched");
      const waiting = await h.raw((tx) => tx.unmatchedPayment.findFirstOrThrow({ where: { invoiceId: inv.id } }));
      const done = await h.ok(h.call(h.owner, "POST", `/billing/unmatched/${waiting.id}/resolve`, { action: "APPLY", invoiceId: inv.id, note: "Their own part" }), 200);
      assert.deepEqual([done.appliedPaise, done.depositPaise], [20_000, 80_000]);
    } finally { await app.close(); }
  });
  it("says so when the gateway does not answer", async () => {
    const app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, logger: false, gateway: { name: "down", verifyWebhook: () => false, createPaymentLink: () => Promise.reject(new Error("gateway unreachable: secret-host")) } });
    try {
      const p = await h.patient("Gateway Down"), inv = await h.bill(p.id, 100);
      const r = await caller(app)(h.rec, "POST", `/invoices/${inv.id}/payment-link`, {});
      assert.equal(r.status, 502); assert.doesNotMatch(r.body.error, /secret-host/);
    } finally { await app.close(); }
  });
});

describe("figures that must count everything", () => {
  it("money given back stays a number in a spreadsheet, while a formula does not", () => {
    assert.equal(cell("-250.00"), "-250.00"); assert.equal(cell("-5"), "-5");
    for (const bad of ["=1+1", "+1+1", "-1+cmd", "-2.5=A1", "@SUM(A1)", "\t=1"]) assert.match(cell(bad), /^"?'/, bad);
  });
  it("what a patient owes includes bills older than the thirty on the page", async () => {
    const p = await h.patient("Many Bills");
    await h.bill(p.id, 700);
    for (let i = 0; i < 31; i++) await h.bill(p.id, 1, "CASH");
    assert.equal((await h.call(h.rec, "GET", `/patients/${p.id}`)).body.outstandingPaise, 70_000);
  });
  it("what a supplier is owed includes bills older than the fifty on the page", async () => {
    const s = await h.ok(h.call(h.pharm, "POST", "/suppliers", { name: "Old Supplier" }));
    await h.raw((tx) => tx.goodsReceipt.createMany({ data: Array.from({ length: 53 }, (_, i) => ({ tenantId: h.T.tenantId, branchId: "", supplierId: s.id, grnNo: `OLD-${i}`, totalPaise: 100, receivedBy: h.users.pharm })).map((x) => ({ ...x, branchId })) }));
    assert.equal((await h.call(h.pharm, "GET", `/suppliers/${s.id}/ledger`)).body.duePaise, 5_300);
  });
  it("a medicine that is running low is found however far down the alphabet it is", async () => {
    await h.raw((tx) => tx.medicine.createMany({ data: Array.from({ length: 205 }, (_, i) => ({ tenantId: h.T.tenantId, name: `Aaa ${String(i).padStart(3, "0")}`, pricePaise: 100, reorderLevel: 0 })) }));
    await h.raw((tx) => tx.medicine.create({ data: { tenantId: h.T.tenantId, name: "Zzz Low", pricePaise: 100, reorderLevel: 5 } }));
    const low = (await h.call(h.pharm, "GET", "/medicines?low=1")).body as { name: string }[];
    assert.ok(low.some((m) => m.name === "Zzz Low"));
  });
  let branchId = "";
  before(async () => { branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow())).id; });
});

describe("a video visit", () => {
  it("is billed when the doctor starts it, also when the patient was in the room first", async () => {
    await h.raw((tx) => tx.feeItem.updateMany({ where: { code: "CONSULT_TELE" }, data: { pricePaise: 40_000 } }));
    const phone = person(), p = await h.ok(h.call(h.rec, "POST", "/patients", { fullName: "Early Joiner", phone }));
    const a = (await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: h.T.doctor.id, channel: "TELE", scheduledAt: new Date(Date.now() + 300_000).toISOString() }))).id;
    const tok = await patientToken(h.app, phone), patient = (url: string) => h.app.inject({ method: "POST", url, headers: auth(tok), payload: {} });
    assert.equal((await patient(`/patient/hospitals/${h.T.tenantId}/join`)).statusCode, 201);
    assert.equal((await patient(`/patient/appointments/${h.T.tenantId}/${a}/tele/join`)).statusCode, 200);
    for (let i = 0; i < 2; i++) await h.ok(h.call(h.doc, "POST", `/appointments/${a}/tele/start`), 200);
    const bills = await h.raw((tx) => tx.invoice.findMany({ where: { appointmentId: a } }));
    assert.deepEqual(bills.map((b) => b.totalPaise), [40_000]);
  });
});

describe("the name on a prescription", () => {
  it("is that of the doctor who signed it, not of the one who wrote the draft", async () => {
    const second = await as("DOCTOR", "Dr Second");
    const p = await h.patient("Shared Patient");
    const a = (await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() }))).id;
    await h.ok(h.call(h.rec, "PATCH", `/appointments/${a}`, { status: "CHECKED_IN" }), 200);
    await h.ok(h.call(h.doc, "PUT", `/appointments/${a}/consultation`, { diagnosis: "Cold" }), 200);
    await h.ok(h.call(second.token, "POST", `/appointments/${a}/consultation/complete`, {}), 200);
    assert.equal((await h.raw((tx) => tx.consultation.findFirstOrThrow({ where: { appointmentId: a } }))).doctorId, second.id);
  });
});

describe("a phone number that was wrong", () => {
  it("stops opening the record in the app once the desk corrects it", async () => {
    const wrong = person(), right = person();
    const p = await h.ok(h.call(h.rec, "POST", "/patients", { fullName: "Mistyped Number", phone: wrong }));
    const child = await h.ok(h.call(h.rec, "POST", "/patients", { fullName: "Little Child", phone: wrong, notDuplicate: true }));
    const stranger = await patientToken(h.app, wrong), get = async (t: string, url: string) => (await h.app.inject({ method: "GET", url, headers: auth(t) })).json();
    const post = (t: string, url: string, payload: object) => h.app.inject({ method: "POST", url, headers: auth(t), payload });
    assert.equal((await post(stranger, `/patient/hospitals/${h.T.tenantId}/join`, { patientId: p.id })).statusCode, 201);
    assert.equal((await post(stranger, `/patient/family/${h.T.tenantId}`, { patientId: child.id, relation: "CHILD" })).statusCode, 201);
    await h.bill(p.id, 100); await h.bill(child.id, 100);
    assert.equal((await get(stranger, "/patient/invoices")).length, 2);
    await h.ok(h.call(h.rec, "PATCH", `/patients/${child.id}`, { phone: right }), 200);
    assert.equal((await get(stranger, "/patient/invoices")).length, 1, "the child's record");
    await h.ok(h.call(h.rec, "PATCH", `/patients/${p.id}`, { fullName: "Mistyped Number", phone: wrong }), 200);
    assert.equal((await get(stranger, "/patient/invoices")).length, 1, "saving the same number changes nothing");
    await h.ok(h.call(h.rec, "PATCH", `/patients/${p.id}`, { phone: right }), 200);
    assert.deepEqual(await get(stranger, "/patient/invoices"), []);
    const owner = await patientToken(h.app, right);
    assert.equal((await post(owner, `/patient/hospitals/${h.T.tenantId}/join`, { patientId: p.id })).statusCode, 201, "the right person signs in with the right number");
  });
});

describe("texts to patients", () => {
  it("always use a registered wording, so that a gateway that takes nothing else can send them", async () => {
    const p = await h.patient("Asked How"), sent = await h.ok(h.call(h.adm, "POST", "/feedback/requests", { patientId: p.id }));
    assert.equal(sent.sent, true);
    const m = await h.raw((tx) => tx.message.findFirstOrThrow({ where: { patientId: p.id } }));
    assert.equal(m.template, "FEEDBACK"); assert.ok(m.body.includes(sent.url)); assert.equal((m.vars as { link: string }).link, sent.url);
    await h.raw((tx) => tx.patient.update({ where: { id: p.id }, data: { reminderOptOut: true } }));
    assert.equal((await h.ok(h.call(h.adm, "POST", "/feedback/requests", { patientId: p.id }))).sent, false, "asked not to be written to");
  });
});

describe("branches", () => {
  it("someone who manages staff in one branch cannot open another to themselves or to others", async () => {
    await admin.tenantRole.create({ data: { tenantId: h.T.tenantId, key: "TEAM_LEAD", name: "Team lead", permissions: ["team:manage", "patients:read"] } });
    const lead = await as("TEAM_LEAD", "Lead"), nurse = await as("NURSE", "Nurse");
    const far = await h.ok(h.call(h.owner, "POST", "/branches", { code: "FARB", name: "Far branch" })), home = (await h.raw((tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }))).id;
    await admin.staffBranch.createMany({ data: [lead.id, nurse.id].map((identityId) => ({ tenantId: h.T.tenantId, identityId, branchId: home })) });
    for (const id of [lead.id, nurse.id]) assert.equal((await h.call(lead.token, "PUT", `/team/${id}/branches`, { branchIds: [home, far.id] })).status, 403);
    assert.equal((await h.call(lead.token, "PUT", `/team/${nurse.id}/branches`, { branchIds: [home] })).status, 200);
    assert.equal((await h.call(lead.token, "POST", "/team", { fullName: "Asked Person", phone: newPhone(), roles: ["TEAM_LEAD"], branchIds: [far.id] })).status, 403);
    assert.equal((await h.call(h.owner, "PUT", `/team/${nurse.id}/branches`, { branchIds: [home, far.id] })).status, 200);
  });
});

describe("laboratory", () => {
  const limits = { refLow: 70, refHigh: 140, critLow: 40, critHigh: 400 };
  it("reads a result beyond the scale of the machine by the number it shows", () => {
    assert.equal(flagForText("> 600", limits), "CRITICAL_HIGH"); assert.equal(flagForText("<20", limits), "CRITICAL_LOW"); assert.equal(flagForText(">200", limits), "HIGH");
    assert.equal(flagForText(">10", limits), null); assert.equal(flagForText("Haemolysed", limits), null); assert.equal(flagForText("<= 60", limits), "LOW");
  });
  const test = async () => (await h.ok(h.call(h.adm, "POST", "/lab/tests", { code: `G${Math.random().toString(36).slice(2, 8).toUpperCase()}`, name: "Glucose", sampleType: "BLOOD", pricePaise: 10_000, unit: "mg/dL", ...limits }))).id as string;
  const order = async (patientId: string, testId: string) => { const o = await h.ok(h.call(h.adm, "POST", "/lab/orders", { patientId, testIds: [testId] })); await h.ok(h.call(h.adm, "POST", `/lab/orders/${o.id}/collect`, {}), 200); return o; };
  it("raises the alert whichever way a critical value is typed", async () => {
    const p = await h.patient("High Sugar"), t = await test();
    for (const typed of ["> 600", "1,250", "612 mg/dL", ">600mg/dl"]) {
      const o = await order(p.id, t);
      const r = await h.ok(h.call(h.adm, "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultText: typed }] }), 200);
      assert.equal(r.items[0].flag, "CRITICAL_HIGH", typed);
      assert.equal(await h.raw((tx) => tx.labResultAlert.count({ where: { orderId: o.id, status: "OPEN", kind: "CRITICAL" } })), 1, typed);
    }
  });
  it("releases a report whose bill only a company still has to pay", async () => {
    const p = await h.patient("Company Test"), t = await test(), o = await order(p.id, t), path = await as("PATHOLOGIST", "Path");
    const co = await h.ok(h.call(h.adm, "POST", "/companies", { name: "Edge Works" }));
    const m = (await h.ok(h.call(h.adm, "POST", `/companies/${co.id}/members`, { members: [{ employeeNo: "E1", fullName: "Company Test" }] })))[0];
    await h.ok(h.call(h.adm, "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 100 }] }), 200);
    assert.equal((await h.call(path.token, "POST", `/lab/orders/${o.id}/release`, {})).status, 409, "the patient still owes it");
    await h.ok(h.call(h.adm, "POST", `/invoices/${o.invoice.id}/company`, { accountId: co.id, memberId: m.id, sharePercent: 100 }));
    assert.equal((await h.call(path.token, "POST", `/lab/orders/${o.id}/release`, {})).status, 200);
  });
  it("keeps the oldest open alert in the list when there are more than a hundred", async () => {
    const p = await h.patient("Busy Laboratory"), t = await test(), o = await order(p.id, t);
    await h.ok(h.call(h.adm, "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 500 }] }), 200);
    const first = await h.raw((tx) => tx.labResultAlert.findFirstOrThrow({ where: { orderId: o.id } }));
    await h.raw((tx) => tx.labResultAlert.update({ where: { id: first.id }, data: { raisedAt: new Date(Date.now() - 3 * DAY) } }));
    const { id: _id, ...rev } = await h.raw((tx) => tx.labResultRevision.findFirstOrThrow({ where: { orderId: o.id } }));
    await h.raw((tx) => tx.labResultRevision.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ ...rev, revision: i + 2 })) }));
    await h.raw((tx) => tx.labResultAlert.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ tenantId: first.tenantId, branchId: first.branchId, patientId: first.patientId, orderId: first.orderId, itemId: first.itemId, revision: i + 2, kind: "CHANGED", raisedBy: first.raisedBy })) }));
    assert.ok(((await h.call(h.adm, "GET", "/lab/alerts")).body as { id: string }[]).some((a) => a.id === first.id));
  });
});
