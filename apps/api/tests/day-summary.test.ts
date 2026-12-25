import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ProviderError, type MessageProvider, type OutgoingMessage } from "@hms/notifications";
import { buildApp } from "../src/app";
import { dayFigures, dayText, sendDaySummaries } from "../src/daySummary";
import { addStaff, admin, APP_SECRET, appDb, staffToken, testStore } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital, app: Awaited<ReturnType<typeof buildApp>>, sent: OutgoingMessage[] = [], fail: ProviderError | null = null;
const provider: MessageProvider = { name: "stand-in", email: true, whatsapp: true, async send(m) { if (fail) throw fail; sent.push(m); return { providerRef: "x" }; } };
const go = (token: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, headers: object = {}) => app.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, payload });
const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10), at = (time: string) => new Date(`${today}T${time}:00+05:30`);
const run = (time: string) => sendDaySummaries(appDb, provider, h.T.tenantId, at(time)), summaries = () => sent.filter((m) => m.template === "OWNER_SUMMARY");
const subscribe = async (token: string, channel: string) => { const c = await go(token, "POST", "/analytics/day-summary/code", { channel }); assert.equal(c.statusCode, 200, c.body); return go(token, "POST", "/analytics/day-summary/subscribe", { channel, code: c.json().devCode }); };

before(async () => {
  h = await hospital("eve");
  app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, messagingLive: true, devCodes: true, store: testStore, rateLimit: false, systemLog: false, logger: false });
  const p = await h.patient("Day Patient"); await h.bill(p.id, 500, "CASH"); const b = await h.bill(p.id, 300); await h.deposit(p.id, 200, "UPI");
  await h.ok(h.call(h.rec, "POST", `/invoices/${b.id}/payments`, { amountPaise: 10_000, method: "CARD" })); const r = await h.bill(p.id, 100, "CASH"); await h.ok(h.call(h.owner, "POST", `/invoices/${r.id}/refunds`, { amountPaise: 4_000, method: "CASH", reason: "Half done" }));
  await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, scheduledAt: at("23:30").toISOString() }));
});
after(async () => { await app.close(); await h.done(); });

describe("the evening summary", () => {
  it("shows the same figures as Overview and the day's page", async () => {
    const all = { "x-branch-id": "all" }, f = (await go(h.owner, "GET", "/analytics/day-summary", undefined, all)).json().figures, o = (await go(h.owner, "GET", "/analytics/overview", undefined, all)).json(), m = (await go(h.owner, "GET", "/analytics/executive", undefined, all)).json(), c = (await go(h.owner, "GET", "/billing/collections", undefined, all)).json();
    assert.deepEqual([f.receivedPaise, f.billedPaise, f.bills, f.duesPaise, f.visits.total, f.visits.completed, f.visits.cancelled], [o.money.collectedPaise, o.money.billedPaise, o.money.bills, o.money.outstandingPaise, o.visits.total, o.visits.completed, o.visits.cancelled]);
    // All of this hospital's money is of today, so its month is its day.
    assert.deepEqual([f.receivedPaise, f.refundedPaise, f.billedPaise, f.discountPaise, f.discountedBills, f.admitted, f.discharged, f.duesPaise], [m.kpis.collectedPaise, m.kpis.refundedPaise, m.kpis.billedPaise, m.control.discountPaise, m.control.discountedBills, m.inpatient.admitted, m.inpatient.discharged, m.dues.patientsPaise + m.dues.companiesPaise]);
    assert.deepEqual(f.byMethod, c.byMethod); assert.equal(f.receivedPaise, 90_000); assert.equal(f.refundedPaise, 4_000); assert.equal(f.cashDifferencePaise, null); assert.equal(f.notClosed.length, 1);
  });

  it("is off until the hospital sets it, and goes only to who asked for it on a number they confirmed", async () => {
    assert.equal((await go(h.owner, "GET", "/analytics/day-summary")).json().enabled, false);
    assert.equal((await go(h.rec, "POST", "/analytics/day-summary/code", { channel: "SMS" })).statusCode, 403, "the front desk sees bills, not the hospital's figures");
    assert.equal((await go(h.owner, "POST", "/analytics/day-summary/subscribe", { channel: "SMS", code: "000000" })).statusCode, 400); assert.equal((await go(h.owner, "POST", "/analytics/day-summary/code", { channel: "EMAIL" })).statusCode, 409, "no address of their own");
    assert.equal((await subscribe(h.owner, "SMS")).statusCode, 200); assert.deepEqual(await run("22:00"), { sent: 0, failed: 0 }, "still off");
    assert.equal((await go(h.rec, "PUT", "/settings/day-summary", { enabled: true, time: "20:30" })).statusCode, 403); assert.equal((await go(h.owner, "PUT", "/settings/day-summary", { enabled: true, time: "03:00" })).statusCode, 400);
    await go(h.owner, "PUT", "/settings/day-summary", { enabled: true, time: "20:30" }); sent = [];
    assert.deepEqual(await run("20:29"), { sent: 0, failed: 0 });
    const both = await Promise.all([run("20:31"), run("20:31"), run("20:31")]); assert.equal(both.reduce((a, r) => a + r.sent, 0), 1, "three workers, one message"); await run("21:00"); assert.equal(summaries().length, 1);
    const m = summaries()[0]!; assert.equal(m.channel, "SMS"); assert.match(m.body, /collected Rs 900, billed Rs 900, visits 1, 0 done, beds 0 in, 0 out, still to collect Rs 200, cash day not closed/); assert.doesNotMatch(m.body, /Day Patient/);
    assert.equal((await go(h.owner, "GET", "/analytics/day-summary")).json().last.status, "SENT");
  });

  it("goes to nobody who has lost the permission or changed the number, tries again when the gateway is down, and never when it may have arrived", async () => {
    const add = async (name: string) => { const u = await addStaff(h.T, "ADMIN", name), t = await staffToken(app, u.phone); assert.equal((await subscribe(t, "SMS")).statusCode, 200); return { ...u, t }; };
    const paused = await add("Has Left"); await admin.tenantMembership.updateMany({ where: { tenantId: h.T.tenantId, identityId: paused.id }, data: { pausedAt: new Date() } }); sent = [];
    assert.deepEqual(await run("21:10"), { sent: 0, failed: 0 });
    const moved = await add("New Number"); await admin.identity.update({ where: { id: moved.id }, data: { phone: `6${moved.phone.slice(1)}` } }); sent = []; assert.deepEqual(await run("21:12"), { sent: 0, failed: 1 }); assert.equal(sent.length, 0);
    await add("Slow Gateway"); sent = []; fail = new ProviderError("down", true); assert.deepEqual(await run("21:20"), { sent: 0, failed: 0 }); fail = null; assert.equal((await run("21:21")).sent, 0, "not before ten minutes"); assert.equal((await run("21:31")).sent, 1);
    await add("Lost Answer"); sent = []; fail = new ProviderError("no answer", false, "uncertain"); assert.equal((await run("21:40")).failed, 1); fail = null; assert.equal((await run("22:30")).sent, 0);
    const quits = await add("Quits"); assert.equal((await go(quits.t, "DELETE", "/analytics/day-summary/subscribe")).statusCode, 200); sent = []; assert.equal((await run("22:40")).sent, 0);
  });

  it("says what the closing found", async () => {
    await h.ok(h.call(h.owner, "POST", "/billing/closings", { date: today, countedCashPaise: 55_000, notes: "Ten rupees missing" }));
    const f = await h.raw(async (tx) => dayFigures(tx, await tx.branch.findMany({ select: { id: true, code: true } }), today)); assert.equal(f.cashDifferencePaise, -1_000); assert.deepEqual(f.notClosed, []);
    const text = dayText("Eve Care", f, false); assert.match(text, /Cash counted: Rs 10 short/); assert.doesNotMatch(text, /not closed/); assert.match(text, /Given back: Rs 40/); assert.match(text, /UPI: Rs 200/);
  });
});
