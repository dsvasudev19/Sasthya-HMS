import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { hashPassword } from "@hms/auth";
import { ymdOf } from "@hms/billing-core";
import { enforceBilling, generateInvoices, startPrices } from "@hms/db/platform-billing";
import { createLogger } from "@hms/ops";
import { ConsoleProvider } from "@hms/notifications";
import { workerJobs } from "../../worker/src/jobs";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, PASSWORD, staffToken, type Fixture } from "./helpers";

const LAUNCH = "01934f00-0000-7000-8000-000000000001";
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, op = "", opId = "";
const opPhone = newPhone(), made: Fixture[] = [], phones: string[] = [];
const quiet = createLogger("test", { level: "silent" });

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object) => { const r = await app.inject({ method, url, headers: token ? auth(token) : {}, payload }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.rawPayload }; };
const ok = async (p: ReturnType<typeof call>, status = 200) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const signInOp = async () => { op = (await app.inject({ method: "POST", url: "/auth/platform/login", payload: { phone: opPhone, password: PASSWORD } })).json().token; };
/** Moves the clock of the whole process: the API, the jobs and these tests. Tokens are made again, because the old ones have run out by then. */
const clock = async (iso: string) => { mock.timers.reset(); mock.timers.enable({ apis: ["Date"], now: new Date(iso) }); await signInOp(); };

const TERMS = { billing: "MONTHLY", openFrom: "2027-01-01", openUntil: null as string | null };
const switchOn = async (o: Partial<typeof TERMS> = {}) => ok(call(op, "POST", `/platform/offers/${LAUNCH}/on`, { ...TERMS, ...o, reason: "Decided by the owner" }));
const signup = async (planCode = "UNLIMITED") => {
  const phone = newPhone(); phones.push(phone);
  const code = (await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone } })).json().devCode;
  const b = await ok(call("", "POST", "/signup", { hospitalName: "Offer Hospital", kind: "HOSPITAL", ownerName: "Owner Person", phone, code, password: PASSWORD, planCode }), 201);
  const f: Fixture = { tenantId: b.tenant.id, slug: "", receptionist: { phone, id: b.user.id }, doctor: { phone, id: b.user.id }, extra: [] };
  made.push(f);
  return { id: b.tenant.id as string, phone, token: b.token as string, sign: () => staffToken(app, phone) };
};
/** An account an operator set up without a trial. */
const paying = async (planCode: string) => {
  const p = newPhone(); phones.push(p);
  const r = await ok(call(op, "POST", "/platform/tenants", {
    name: "Paying Hospital", kind: "HOSPITAL", planCode, status: "ACTIVE", owner: { name: "Dr Rao", phone: p },
    profile: { legalName: "Paying Hospital Pvt Ltd", entityType: "PRIVATE_LIMITED", registrationNo: "KPME/2026/0042", addressLine1: "12 MG Road", city: "Pune", state: "Maharashtra", pincode: "411001", contactEmail: "office@example.in" },
    agreements: [{ kind: "MSA", version: "2027.1", signedByName: "Dr Rao", signedByTitle: "Director", signedByEmail: "rao@example.in", signedAt: "2027-01-01T10:00:00.000Z", effectiveFrom: "2027-01-01", termMonths: 12 }],
  }), 201);
  made.push({ tenantId: r.tenant.id, slug: "", receptionist: { phone: p, id: LAUNCH }, doctor: { phone: p, id: LAUNCH }, extra: [] });
  return r.tenant.id as string;
};
const prices = (tenantId: string) => admin.tenantPlanPrice.findMany({ where: { tenantId }, orderBy: { grantedAt: "asc" } });
const invoices = (tenantId: string) => admin.platformInvoice.findMany({ where: { tenantId }, orderBy: [{ periodStart: "asc" }, { kind: "desc" }] });
const said = (i: { lines: unknown }) => (i.lines as { description: string }[]).map((l) => l.description);
const setPlan = (id: string, planCode: string) => ok(call(op, "PATCH", `/platform/tenants/${id}`, { planCode, reason: "Asked for by them" }));
/** What the worker runs for one hospital, exactly as the worker runs it. */
const jobs = workerJobs({ provider: new ConsoleProvider(), push: null, webUrl: "http://localhost" }).filter((j) => ["subscription", "platform-invoices"].includes(j.name));
const work = async (scope: string) => { for (const j of jobs) await j.run({ db: appDb, scope, log: quiet, signal: new AbortController().signal } as never); };
/** The worker on the 1st, 2nd and 15th of each month, twice at the same moment, for so many months. Every invoice is paid when it comes unless `unpaid`. */
const months = async (id: string, from: string, n: number, unpaid = false) => {
  for (let i = 0; i < n; i++) for (const d of [1, 2, 15]) {
    const at = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5)) - 1 + i, d, 3));
    mock.timers.reset(); mock.timers.enable({ apis: ["Date"], now: at });
    await Promise.all([work(id), work(id)]); await work(id);
    if (!unpaid) await admin.platformInvoice.updateMany({ where: { tenantId: id, status: "DUE" }, data: { status: "PAID", paidAt: at, paymentRef: "UTR-TEST" } });
  }
  await signInOp();
};
const messages = (tenantId: string, n: number, at: string) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`; await tx.message.createMany({ data: Array.from({ length: n }, (_, k) => ({ tenantId, dedupeKey: `offer-${at}-${k}`, toPhone: "9000000000", template: "REPORT_READY", body: "Ready", status: "SENT" as const, sentAt: new Date(at) })) }); });

before(async () => {
  app = await makeApp();
  opId = (await admin.identity.create({ data: { phone: opPhone, fullName: "Offer Operator", passwordHash: await hashPassword(PASSWORD) } })).id;
  await admin.platformAdmin.create({ data: { identityId: opId } });
});
beforeEach(async () => { await clock("2027-01-05T06:00:00Z"); });
const reset = () => admin.planOffer.update({ where: { id: LAUNCH }, data: { active: false, confirmedAt: null, billing: "MONTHLY", pricePaise: 12_000_000, percentOff: null, months: 12, openUntil: null } });
afterEach(async () => {
  mock.timers.reset(); await reset(); await admin.operatorProfile.deleteMany();
  await admin.planOffer.updateMany({ where: { id: { not: LAUNCH } }, data: { active: false } });
});
after(async () => {
  for (const f of made) await cleanupTenant(f).catch(() => undefined);
  await admin.tenantPlanPrice.deleteMany({ where: { offerId: { not: LAUNCH } } }); await admin.planOffer.deleteMany({ where: { id: { not: LAUNCH } } });
  await admin.platformAudit.deleteMany({ where: { operatorId: opId } }); await admin.platformAdmin.deleteMany({ where: { identityId: opId } });
  await admin.refreshToken.deleteMany({ where: { identityId: opId } }); await admin.identity.delete({ where: { id: opId } }).catch(() => undefined);
  await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect();
});

describe("the launch offer", () => {
  it("waits switched off until an operator confirms how it is billed and until when it is open; nobody is told before that", async () => {
    const seen = async () => (await ok(call("", "GET", "/public/plans"))).plans.find((p: { code: string }) => p.code === "UNLIMITED").offer;
    const o = (await ok(call(op, "GET", "/platform/offers"))).offers.find((x: { id: string }) => x.id === LAUNCH);
    assert.deepEqual([o.name, o.active, o.confirmedAt, o.billing, o.openUntil, o.pricePaise, o.listPaise, o.months], ["Launch offer", false, null, "MONTHLY", null, 12_000_000, 24_000_000, 12]);
    assert.equal(await seen(), null);
    assert.equal((await prices((await signup()).id)).length, 0);
    await assert.rejects(appDb.planOffer.update({ where: { id: LAUNCH }, data: { active: true } }), "the database does not let an unconfirmed offer be on");

    assert.equal((await call(op, "POST", `/platform/offers/${LAUNCH}/on`, { ...TERMS, reason: "" })).status, 400);
    assert.equal((await call(op, "POST", `/platform/offers/${LAUNCH}/on`, { ...TERMS, openUntil: "2026-12-31", reason: "Decided" })).status, 400, "the last day is not before the first");
    await switchOn({ openUntil: "2027-01-06" });
    assert.deepEqual(await seen(), { planCode: "UNLIMITED", pricePaise: 12_000_000, listPaise: 24_000_000, months: 12, billing: "MONTHLY", monthlyPaise: 1_000_000, words: "first-year price", openUntil: "2027-01-06" });
    const log = await admin.platformAudit.findFirstOrThrow({ where: { operatorId: opId, action: "offer.on" }, orderBy: { createdAt: "desc" } });
    assert.equal((log.meta as { reason: string }).reason, "Decided by the owner");
    await clock("2027-01-06T18:29:00Z"); assert.ok(await seen(), "still the last day in India");
    await clock("2027-01-06T18:31:00Z"); assert.equal(await seen(), null, "the day after, in India");
    assert.equal((await prices((await signup()).id)).length, 0);
    await ok(call(op, "POST", `/platform/offers/${LAUNCH}/off`, { reason: "Over" }));
    assert.equal((await call(op, "POST", `/platform/offers/${LAUNCH}/off`, { reason: "Again" })).status, 409);
  });

  it("can be changed, added to and replaced, but there is one per plan at a time and it is always cheaper than the plan", async () => {
    await switchOn();
    const body = { name: "Half a year", planCode: "UNLIMITED", months: 6, billing: "UPFRONT", pricePaise: null, percentOff: 40, openFrom: "2027-01-01", openUntil: null, reason: "Trying something" };
    const o = await ok(call(op, "POST", "/platform/offers", body), 201);
    assert.equal((await call(op, "POST", `/platform/offers/${o.id}/on`, { ...TERMS, reason: "Try" })).status, 409, "one offer per plan");
    assert.equal((await call(op, "POST", "/platform/offers", { ...body, percentOff: null, pricePaise: 12_000_000 })).status, 400, "six months at the normal price");
    assert.equal((await call(op, "POST", "/platform/offers", { ...body, pricePaise: 100_000 })).status, 400, "a price or a percentage");
    assert.equal((await call(op, "POST", "/platform/offers", { ...body, planCode: "PAY_PER_PATIENT" })).status, 400);
    const e = await ok(call(op, "PUT", `/platform/offers/${o.id}`, { ...body, percentOff: 25 }));
    assert.equal(e.percentOff, 25); assert.equal(e.active, false);
    assert.equal((await call(op, "PUT", `/platform/offers/${opId}`, body)).status, 404);
  });
});

describe("a hospital on the lower price", () => {
  it("signs up, starts when the trial ends, pays the lower price twelve times and the normal one after that, never twice", async () => {
    await switchOn();
    await ok(call(op, "PUT", "/platform/operator-profile", { legalName: "Swasthya Test Pvt Ltd", address: "1 Operator Road, Bengaluru 560001", stateCode: "29", gstin: "29ABCDE1234F1ZW", sacCode: "998315", gstPercent: 18, invoiceSeries: "SWO" }));
    const h = await signup(); // trial until 4 Feb 2027, 11:30 am in India
    let s = await ok(call(h.token, "GET", "/subscription"));
    assert.deepEqual([s.price.state, s.price.startsOn, s.price.endsOn, s.price.month, s.price.after], ["WAITING", "2027-02-04", "2028-02-03", { paise: 1_000_000, gstPaise: 180_000, totalPaise: 1_180_000 }, { paise: 2_000_000, gstPaise: 360_000, totalPaise: 2_360_000 }]);
    assert.deepEqual([s.usage.free, s.usage.estimate.totalPaise], [true, 0], "nothing is owed for a month that is all trial");
    // The offer changes and closes; this hospital keeps what it was promised.
    await ok(call(op, "PUT", `/platform/offers/${LAUNCH}`, { name: "Launch offer", planCode: "UNLIMITED", months: 6, billing: "UPFRONT", pricePaise: 9_000_000, percentOff: null, openFrom: "2027-01-01", openUntil: null, reason: "New terms" }));
    await ok(call(op, "POST", `/platform/offers/${LAUNCH}/off`, { reason: "Closed" }));
    await assert.rejects(appDb.tenantPlanPrice.updateMany({ where: { tenantId: h.id }, data: { pricePaise: 1 } }), "the price itself cannot be rewritten");

    await months(h.id, "2027-02", 15);
    const inv = await invoices(h.id);
    assert.deepEqual(inv.map((i) => [ymdOf(i.periodStart).slice(0, 7), i.subtotalPaise]), [
      ...["2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09", "2027-10", "2027-11", "2027-12", "2028-01"].map((m) => [m, 1_000_000]),
      ["2028-02", Math.round((2_000_000 * 26) / 29)], ["2028-03", 2_000_000],
    ]);
    assert.deepEqual([said(inv[0]!), said(inv[11]!), said(inv[12]!), said(inv[13]!)], [["Unlimited plan, first-year price, Feb 2027"], ["Unlimited plan, first-year price, Jan 2028"], ["Unlimited plan, 4 to 29 Feb 2028 (26 of 29 days), after the first-year price"], ["Unlimited plan, monthly subscription"]]);
    assert.deepEqual([inv[0]!.gstPaise, inv[0]!.cgstPaise, inv[0]!.totalPaise], [180_000, 90_000, 1_180_000], "GST is on the price really charged");
    assert.equal(new Set(inv.map((i) => i.invoiceNo)).size, inv.length);
    assert.equal((await app.inject({ method: "GET", url: `/platform/invoices/${inv[12]!.id}/pdf`, headers: auth(op) })).statusCode, 200);
    s = await ok(call(await h.sign(), "GET", "/subscription"));
    assert.equal(s.price, null); assert.equal(s.usage.estimate.subtotalPaise, 2_000_000);
  });

  it("paid ahead: one invoice when the trial ends, then only messages above the quota, then the normal price", async () => {
    await switchOn({ billing: "UPFRONT" });
    const h = await signup();
    await messages(h.id, 2_010, "2027-05-10T06:00:00Z");
    await months(h.id, "2027-02", 15);
    const inv = await invoices(h.id);
    assert.deepEqual(inv.map((i) => [i.kind, ymdOf(i.periodStart), ymdOf(i.periodEnd), i.subtotalPaise]), [
      ["TERM", "2027-02-04", "2028-02-03", 12_000_000], ["MONTH", "2027-05-01", "2027-05-31", 250], ["MONTH", "2028-02-01", "2028-02-29", Math.round((2_000_000 * 26) / 29)], ["MONTH", "2028-03-01", "2028-03-31", 2_000_000],
    ]);
    assert.deepEqual(said(inv[0]!), ["Unlimited plan, first-year price, 4 Feb 2027 to 3 Feb 2028"]);
    assert.equal(ymdOf(inv[0]!.createdAt), "2027-02-15", "made as soon as the worker sees that the trial is over");
  });

  it("an unpaid invoice makes the account read-only as always, and the last day does not move", async () => {
    await switchOn({ billing: "UPFRONT" });
    const h = await signup();
    await clock("2027-02-04T07:00:00Z"); await enforceBilling(appDb, new Date(), [h.id]);
    const [first] = await prices(h.id); assert.deepEqual([ymdOf(first!.startsOn!), ymdOf(first!.endsOn!)], ["2027-02-04", "2028-02-03"]);
    await clock("2027-03-20T07:00:00Z"); await enforceBilling(appDb, new Date(), [h.id]);
    assert.equal((await admin.tenant.findUniqueOrThrow({ where: { id: h.id } })).status, "SUSPENDED");
    const [i] = await invoices(h.id);
    await clock("2027-06-20T07:00:00Z"); await ok(call(op, "POST", `/platform/invoices/${i!.id}/pay`, { paymentRef: "UTR-9" }));
    assert.equal((await admin.tenant.findUniqueOrThrow({ where: { id: h.id } })).status, "ACTIVE");
    assert.deepEqual((await prices(h.id)).map((p) => [p.endedOn, ymdOf(p.endsOn!)]), [[null, "2028-02-03"]]);
  });

  it("is told 60 and 15 days before the end what it will pay, and the console counts what it really pays", async () => {
    const mrr = async () => { const o = await ok(call(op, "GET", "/platform/overview")); return [o.mrrPaise, o.offers.listPaise, o.offers.hospitals]; };
    await switchOn();
    const before = await mrr(), id = await paying("UNLIMITED"), after = await mrr();
    assert.deepEqual(after.map((v, i) => v - before[i]), [1_000_000, 2_000_000, 1]);
    const T = made.find((f) => f.tenantId === id)!, owner = await addStaff(T, "OWNER", "Owner"), notice = async (at: string) => { await clock(at); return (await ok(call(await staffToken(app, owner.phone), "GET", "/subscription/notices"))).price; };
    assert.equal(await notice("2027-11-04T06:00:00Z"), null, "60 days before 4 January is 5 November");
    const [far, near] = [await notice("2027-11-05T06:00:00Z"), await notice("2027-12-20T06:00:00Z")];
    assert.deepEqual([far.stage, far.daysLeft, far.endsOn, far.month.paise, far.after.paise, far.plan], [60, 60, "2028-01-04", 1_000_000, 2_000_000, "Unlimited"]);
    assert.deepEqual([near.stage, near.daysLeft], [15, 15]); assert.equal(near.id, far.id);
    assert.equal(await notice("2028-01-05T06:00:00Z"), null, "nothing left to say once it is over");
    const row = (await ok(call(op, "GET", "/platform/offers"))).hospitals.find((p: { tenant: { id: string } }) => p.tenant.id === id);
    assert.deepEqual([row.state, row.source, row.offer], ["OVER", "ONBOARD", "Launch offer"]);
  });
});

describe("changes while it runs", () => {
  it("another plan during the trial does not lose it; the plan on the day the trial ends decides", async () => {
    await switchOn();
    const a = await signup(), b = await signup("STARTER"), c = await signup();
    await ok(call(a.token, "POST", "/subscription/plan", { planCode: "STARTER" }));
    assert.equal((await ok(call(a.token, "GET", "/subscription"))).plans.find((p: { code: string }) => p.code === "UNLIMITED").offer.pricePaise, 12_000_000);
    await ok(call(op, "POST", `/platform/offers/${LAUNCH}/off`, { reason: "Closed" }));
    await ok(call(a.token, "POST", "/subscription/plan", { planCode: "UNLIMITED" }));
    assert.equal((await ok(call(b.token, "POST", "/subscription/plan", { planCode: "UNLIMITED" }))).given, null, "the offer closed before this one chose the plan");
    await ok(call(c.token, "POST", "/subscription/plan", { planCode: "STARTER" }));
    await clock("2027-02-05T06:00:00Z"); await enforceBilling(appDb, new Date(), [a.id, b.id, c.id]);
    assert.ok((await prices(a.id))[0]!.startsOn); assert.equal((await prices(b.id)).length, 0);
    const [pc] = await prices(c.id); assert.deepEqual([pc!.startsOn, pc!.endedReason], [null, "The free trial ended on the Starter plan"]);
  });

  it("a new hospital that chooses the plan while the offer is open gets it once, also when two people press at the same moment", async () => {
    await switchOn();
    const h = await signup("STARTER");
    const r = await Promise.all([1, 2, 3].map(() => call(h.token, "POST", "/subscription/plan", { planCode: "UNLIMITED" })));
    assert.deepEqual(r.map((x) => x.status), [200, 200, 200]); assert.equal(r.filter((x) => x.body.given).length, 1);
    assert.deepEqual((await prices(h.id)).map((p) => [p.source, p.pricePaise]), [["PLAN_CHANGE", 12_000_000]]);
  });

  it("moving to a smaller plan ends it, coming back does not start it again, and an operator can undo a mistake with the same last day", async () => {
    await switchOn();
    const h = await signup();
    await months(h.id, "2027-02", 3); // now 15 Apr 2027
    const t = await h.sign();
    assert.equal((await ok(call(t, "POST", "/subscription/plan", { planCode: "STARTER" }))).stopped.pricePaise, 12_000_000);
    assert.deepEqual((await ok(call(t, "POST", "/subscription/plan", { planCode: "UNLIMITED" }))).given, null);
    await months(h.id, "2027-05", 1);
    assert.equal((await invoices(h.id)).at(-1)!.subtotalPaise, 2_000_000, "April at the normal price");
    const [p] = await prices(h.id); assert.equal(ymdOf(p!.endedOn!), "2027-04-15");
    await ok(call(op, "POST", `/platform/plan-prices/${p!.id}/resume`, { reason: "Pressed by mistake" }));
    assert.equal((await call(op, "POST", `/platform/plan-prices/${p!.id}/resume`, { reason: "Pressed by mistake" })).status, 409);
    await months(h.id, "2027-06", 1);
    assert.equal((await invoices(h.id)).at(-1)!.subtotalPaise, 1_000_000); assert.equal(ymdOf((await prices(h.id))[0]!.endsOn!), "2028-02-03");
    assert.equal((await call(op, "POST", `/platform/tenants/${h.id}/plan-price`, { offerId: LAUNCH, billing: "MONTHLY", reason: "Again" })).status, 409, "one at a time");
  });

  it("closing with money paid ahead returns nothing by itself and asks an operator to decide", async () => {
    await switchOn({ billing: "UPFRONT" });
    const id = await paying("UNLIMITED"), [i] = await invoices(id);
    assert.deepEqual([i!.kind, ymdOf(i!.periodStart), ymdOf(i!.periodEnd), i!.subtotalPaise, (i!.buyer as { name: string }).name], ["TERM", "2027-01-05", "2028-01-04", 12_000_000, "Paying Hospital Pvt Ltd"]);
    await ok(call(op, "POST", `/platform/invoices/${i!.id}/pay`, { paymentRef: "UTR-1" }));
    await clock("2027-07-05T06:00:00Z");
    await ok(call(op, "PATCH", `/platform/tenants/${id}`, { status: "CLOSED", reason: "Moved to other software" }));
    const list = async () => (await ok(call(op, "GET", "/platform/offers"))).hospitals.find((p: { tenant: { id: string } }) => p.tenant.id === id);
    let row = await list();
    assert.deepEqual([row.state, row.endedOn, row.endedReason, row.decide, row.unusedPaise, row.termInvoice.status], ["STOPPED", "2027-07-05", "The account was closed", "STOPPED", Math.floor((12_000_000 * 184) / 365), "PAID"]);
    assert.equal((await invoices(id)).length, 1); assert.equal((await ok(call(op, "GET", "/platform/overview"))).offers.toDecide >= 1, true);
    assert.equal((await call(op, "POST", `/platform/plan-prices/${row.id}/settle`, { note: "" })).status, 400);
    await ok(call(op, "POST", `/platform/plan-prices/${row.id}/settle`, { note: "Half returned by bank transfer, UTR 77" }));
    row = await list(); assert.deepEqual([row.decide, row.reviewNote, row.canResume], [null, "Half returned by bank transfer, UTR 77", false]);
    assert.equal((await call(op, "POST", `/platform/plan-prices/${row.id}/settle`, { note: "Twice" })).status, 409);
    await ok(call(op, "PATCH", `/platform/tenants/${id}`, { status: "ACTIVE" }));
    assert.equal((await call(op, "POST", `/platform/plan-prices/${row.id}/resume`, { reason: "They came back" })).status, 409, "the money went back, so it cannot go on");
    assert.equal((await prices(id)).length, 1);
  });

  it("a longer trial moves the start of a price nothing was invoiced on, and no other", async () => {
    await switchOn();
    const h = await signup();
    await clock("2027-02-05T06:00:00Z"); await enforceBilling(appDb, new Date(), [h.id]);
    await ok(call(op, "PATCH", `/platform/tenants/${h.id}`, { extendTrialDays: 10, reason: "Training" }));
    assert.equal((await prices(h.id))[0]!.startsOn, null);
    await clock("2027-02-16T06:00:00Z"); await enforceBilling(appDb, new Date(), [h.id]);
    assert.equal(ymdOf((await prices(h.id))[0]!.startsOn!), "2027-02-15");
    await clock("2027-03-02T06:00:00Z"); await generateInvoices(appDb, "2027-02", new Date(), [h.id]);
    await ok(call(op, "PATCH", `/platform/tenants/${h.id}`, { extendTrialDays: 10, reason: "Asked again" }));
    assert.equal(ymdOf((await prices(h.id))[0]!.startsOn!), "2027-02-15", "a month of it was invoiced");
  });

  it("a hospital that already pays gets a price only from an operator, on the plan it is for, with a reason both sides can read", async () => {
    const T = await makeTenant("offer"); made.push(T);
    await admin.platformInvoice.create({ data: { tenantId: T.tenantId, invoiceNo: `SWA-O-${T.tenantId.slice(-6)}`, periodStart: new Date("2026-12-01"), periodEnd: new Date("2026-12-31"), planCode: "STARTER", lines: [], subtotalPaise: 0, gstPaise: 0, totalPaise: 0, status: "PAID", dueDate: new Date("2027-01-10") } });
    await switchOn();
    await setPlan(T.tenantId, "UNLIMITED"); assert.equal((await prices(T.tenantId)).length, 0);
    const give = (extra: object = {}) => call(op, "POST", `/platform/tenants/${T.tenantId}/plan-price`, { offerId: LAUNCH, billing: "UPFRONT", reason: "Agreed with their director", ...extra });
    assert.equal((await give({ reason: "" })).status, 400); assert.equal((await give({ billing: undefined })).status, 400, "how it is billed is always chosen");
    await setPlan(T.tenantId, "STARTER"); assert.equal((await give()).status, 409); await setPlan(T.tenantId, "UNLIMITED");
    const [a, b] = await Promise.all([give(), give()]); assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    const p = (await ok(call(op, "GET", `/platform/tenants/${T.tenantId}`))).planPrices[0];
    assert.deepEqual([p.state, p.startsOn, p.endsOn, p.billing, p.source, p.reason, p.givenBy], ["RUNNING", "2027-01-05", "2028-01-04", "UPFRONT", "OPERATOR", "Agreed with their director", "Offer Operator"]);
    const told = await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return tx.auditLog.findMany({ where: { action: "support.account" }, select: { meta: true } }); });
    assert.equal(told.filter((r) => (r.meta as { name: string }).name === "Price agreed: Unlimited, ₹1,20,000 for 12 months, paid ahead").length, 1);

    // Its invoice is cancelled to correct a name: nothing is made by itself, an operator is asked, and a new one can be made once.
    const [first] = (await invoices(T.tenantId)).filter((i) => i.kind === "TERM");
    await ok(call(op, "POST", `/platform/invoices/${first!.id}/void`, { reason: "Wrong name" }));
    await Promise.all([startPrices(appDb, new Date(), [T.tenantId]), enforceBilling(appDb, new Date(), [T.tenantId])]);
    assert.equal((await invoices(T.tenantId)).filter((i) => i.kind === "TERM").length, 1);
    assert.equal((await ok(call(op, "GET", `/platform/tenants/${T.tenantId}`))).planPrices[0].decide, "NO_INVOICE");
    const again = await Promise.all([1, 2].map(() => call(op, "POST", `/platform/plan-prices/${p.id}/invoice`, { reason: "Name corrected" })));
    assert.deepEqual(again.map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual((await invoices(T.tenantId)).filter((i) => i.kind === "TERM").map((i) => i.status).sort(), ["DUE", "VOID"]);

    await ok(call(op, "POST", `/platform/plan-prices/${p.id}/stop`, { reason: "Agreed otherwise" }));
    assert.equal((await call(op, "POST", `/platform/plan-prices/${p.id}/stop`, { reason: "Agreed otherwise" })).status, 409);
    assert.equal((await ok(call(op, "GET", `/platform/tenants/${T.tenantId}`))).planPrices[0].decide, "STOPPED");
  });

  it("a hospital's own staff can neither see nor change offers in the console", async () => {
    const h = await signup();
    for (const [m, u] of [["GET", "/platform/offers"], ["POST", `/platform/offers/${LAUNCH}/on`], ["POST", `/platform/tenants/${h.id}/plan-price`]] as const) { assert.equal((await call(h.token, m, u, m === "POST" ? {} : undefined)).status, 403); assert.equal((await call("", m, u)).status, 401); }
  });
});

describe("a month whose invoice is made late", () => {
  it("is charged on the plan the hospital had in that month, not on the one it has now", async () => {
    const id = await paying("STARTER");
    await admin.tenant.update({ where: { id }, data: { createdAt: new Date("2026-11-20T06:00:00Z") } });
    await setPlan(id, "UNLIMITED"); await setPlan(id, "STARTER"); await setPlan(id, "UNLIMITED");
    const rows = await admin.tenantPlanChange.findMany({ where: { tenantId: id }, orderBy: { changedAt: "asc" } });
    assert.deepEqual(rows.map((r) => r.planCode), ["STARTER", "UNLIMITED", "STARTER", "UNLIMITED"], "every change is written down, in order");
    // Starter from November, Unlimited from the middle of January, back and forth on one day of February.
    for (const [i, at] of ["2026-11-20T06:00:00Z", "2027-01-15T06:00:00Z", "2027-02-10T06:00:00Z", "2027-02-10T07:00:00Z"].entries()) await admin.tenantPlanChange.update({ where: { id: rows[i]!.id }, data: { changedAt: new Date(at) } });
    await clock("2027-03-02T06:00:00Z");
    for (const m of ["2026-12", "2027-01", "2027-02"]) await generateInvoices(appDb, m, new Date(), [id]);
    assert.deepEqual((await invoices(id)).map((i) => [ymdOf(i.periodStart), i.planCode, i.subtotalPaise]), [["2026-12-01", "STARTER", 1_000_000], ["2027-01-01", "UNLIMITED", 2_000_000], ["2027-02-01", "UNLIMITED", 2_000_000]]);
  });
});
