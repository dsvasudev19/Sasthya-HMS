import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { createDb } from "@hms/db";
import { deliverDue, ProviderError, WebhookProvider, type MessageProvider, type OutgoingMessage } from "@hms/notifications";
import { backoffMs, createLogger, JobRunner, type Job } from "@hms/ops";
import { workerJobs } from "../../worker/src/jobs";
import { admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, staffToken, type Fixture } from "./helpers";

const quiet = createLogger("test", { level: "silent" });
const H: Fixture[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const state = (job: string, f: Fixture) => admin.jobState.findUniqueOrThrow({ where: { job_scope: { job, scope: f.tenantId } } });
const inTenant = <T>(f: Fixture, fn: (tx: Parameters<Parameters<typeof admin.$transaction>[0]>[0]) => Promise<T>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
const queue = (f: Fixture, n: number, extra: object = {}) => inTenant(f, (tx) => tx.message.createMany({ data: Array.from({ length: n }, (_, i) => ({ tenantId: f.tenantId, toPhone: newPhone(), template: "REPORT_READY", body: `Message ${i}`, dedupeKey: `t:${randomUUID()}`, ...extra })) }));
const messages = (f: Fixture) => inTenant(f, (tx) => tx.message.findMany({ orderBy: { createdAt: "asc" } }));
const clear = (f: Fixture) => inTenant(f, (tx) => tx.message.deleteMany());
const ids = () => H.map((h) => h.tenantId);
const provider = (send: (m: OutgoingMessage) => Promise<{ providerRef: string }>, extra: Partial<MessageProvider> = {}): MessageProvider & { got: OutgoingMessage[] } => { const got: OutgoingMessage[] = []; return { name: "test", got, ...extra, async send(m) { got.push(m); return send(m); } }; };
const fine = async () => ({ providerRef: randomUUID() });

before(async () => { for (let i = 0; i < 4; i++) H.push(await makeTenant(`w${i}`)); });
after(async () => { await admin.workerInstance.deleteMany({ where: { provider: "test-run" } }); for (const h of H) await cleanupTenant(h); await admin.$disconnect(); await appDb.$disconnect(); });

describe("jobs", () => {
  it("one hospital that fails and one that hangs do not hold up the others", async () => {
    const [bad, slow, ...good] = H, runs = new Map<string, number>();
    const job: Job = {
      name: `t-${randomUUID()}`, tenants: ["ACTIVE"], everyMs: 150, budgetMs: 700,
      async run({ scope }) {
        runs.set(scope, (runs.get(scope) ?? 0) + 1);
        if (scope === bad!.tenantId) throw new Error("no table for patient 9876512340");
        if (scope === slow!.tenantId) await new Promise(() => undefined);
      },
    };
    const r = new JobRunner(appDb, [job], quiet, { concurrency: 2, pollMs: 30, onlyScopes: ids(), provider: "test-run" });
    await r.start(); await wait(3_000); await r.stop(100);
    for (const g of good) assert.ok(runs.get(g.tenantId)! >= 8, `the healthy hospital ran ${runs.get(g.tenantId)} times`);
    assert.equal(runs.get(bad!.tenantId), 1, "the failing one waits"); assert.equal(runs.get(slow!.tenantId), 1, "so does the one that took too long");
    const b = await state(job.name, bad!), s = await state(job.name, slow!);
    assert.equal(b.failures, 1); assert.equal(b.lastError, "no table for patient [phone]", "the reason is kept, without the number"); assert.ok(b.nextRunAt.getTime() > Date.now() + 8_000);
    assert.match(s.lastError!, /longer than 1 s/); assert.equal(s.leaseOwner, null);
    assert.equal((await state(job.name, good[0]!)).failures, 0);
    assert.ok((await admin.workerInstance.findUniqueOrThrow({ where: { id: r.id } })).stoppedAt, "it says that it stopped");
  });

  it("waits longer after each failure, up to a limit, and less for work a patient depends on", () => {
    assert.deepEqual([1, 2, 3, 4].map((n) => backoffMs(n, 60_000)), [60_000, 120_000, 240_000, 480_000]);
    assert.equal(backoffMs(40, 60_000), 30 * 60_000); assert.equal(backoffMs(40, 60_000, 60_000), 60_000); assert.equal(backoffMs(1, 1_000), 15_000);
  });

  it("several workers share the work: nothing runs twice at once, and nobody takes all the turns", async () => {
    const now = new Set<string>(), by = new Map<string, number>(), clash: string[] = [];
    const job = (who: string): Job => ({ name: "t-shared", tenants: ["ACTIVE"], everyMs: 50, budgetMs: 5_000, async run({ scope }) { if (now.has(scope)) clash.push(scope); now.add(scope); by.set(who, (by.get(who) ?? 0) + 1); by.set(scope, (by.get(scope) ?? 0) + 1); await wait(20); now.delete(scope); } });
    const dbs = [createDb(), createDb(), createDb()], rs = dbs.map((d, i) => new JobRunner(d, [job(`w${i}`)], quiet, { concurrency: 2, pollMs: 10, onlyScopes: ids(), provider: "test-run" }));
    await Promise.all(rs.map((r) => r.start())); await wait(1_500); await Promise.all(rs.map((r) => r.stop()));
    assert.deepEqual(clash, []); for (let i = 0; i < 3; i++) assert.ok(by.get(`w${i}`)! > 0, `worker ${i} did some`);
    const each = ids().map((t) => by.get(t)!); assert.ok(Math.min(...each) >= Math.max(...each) * 0.5, `fair turns: ${each}`);
    await Promise.all(dbs.map((d) => d.$disconnect()));
  });

  it("takes over from a worker that died, and ignores what the dead one says later", async () => {
    const name = "t-dead", f = H[0]!; let n = 0;
    await admin.jobState.create({ data: { job: name, scope: f.tenantId, leaseOwner: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) } });
    const job: Job = { name, tenants: ["ACTIVE"], everyMs: 60_000, budgetMs: 1_000, async run() { n++; } };
    const run = () => new JobRunner(appDb, [job], quiet, { onlyScopes: [f.tenantId] }).drain();
    await run(); assert.equal(n, 0, "still held");
    await admin.jobState.update({ where: { job_scope: { job: name, scope: f.tenantId } }, data: { leaseUntil: new Date(Date.now() - 1) } });
    await run(); assert.equal(n, 1);
  });

  it("every real job runs for a hospital with nothing to do, and a second pass finds nothing due", async () => {
    const jobs = workerJobs({ provider: provider(fine), push: { name: "none", send: async () => [], receipts: async () => new Map() }, webUrl: "http://localhost:5173" });
    const run = () => new JobRunner(appDb, jobs, quiet, { onlyScopes: ids() }).drain();
    assert.equal(await run(), jobs.filter((j) => j.tenants).length * H.length);
    for (const j of jobs.filter((x) => x.tenants)) for (const h of H) { const s = await state(j.name, h); assert.equal(s.failures, 0, `${j.name}: ${s.lastError}`); assert.ok(s.lastSuccessAt); }
    assert.equal(await run(), 0);
  });
});

describe("sending", () => {
  it("one hospital's gateway trouble leaves its messages waiting and the others' delivered", async () => {
    const [a, b] = H; await queue(a!, 12); await queue(b!, 5);
    const hung = http.createServer(() => undefined); // takes the request and never answers
    const port = await new Promise<number>((r) => hung.listen(0, "127.0.0.1", () => r((hung.address() as { port: number }).port)));
    const gone = new WebhookProvider(`http://127.0.0.1:${port}/x`, "t", 150);
    const p = provider(async (m) => { const mine = (await messages(a!)).some((x) => x.id === m.reference); if (mine) return gone.send(m); return fine(); }, { idempotent: true });
    const t0 = Date.now(); const r = await deliverDue(appDb, p, new Date(), 40, [a!.tenantId, b!.tenantId]);
    assert.ok(Date.now() - t0 < 3_000); assert.equal(r.sent, 5); assert.match(r.stopped!, /did not answer/);
    const left = await messages(a!);
    assert.ok(left.every((m) => m.status === "QUEUED"), "none is lost"); assert.ok(left.filter((m) => m.attempts > 0).length <= 7, "and most were not even tried: it stops asking a gateway that is down");
    hung.closeAllConnections(); hung.close(); await clear(a!); await clear(b!);
  });

  it("a wrong password at the gateway uses up nobody's tries", async () => {
    const f = H[0]!; await queue(f, 6);
    const p = provider(async () => { throw new ProviderError("gateway refused it (102): Authentication failed", false, "account"); });
    const r = await deliverDue(appDb, p, new Date(), 40, [f.tenantId]);
    assert.match(r.stopped!, /102/); assert.ok(p.got.length <= 4);
    const rows = await messages(f); assert.ok(rows.every((m) => m.status === "QUEUED" && m.attempts === 0)); assert.match(rows.find((m) => m.error)!.error!, /^Waiting: gateway refused/);
    assert.equal((await deliverDue(appDb, provider(fine), new Date(Date.now() + 61_000), 40, [f.tenantId])).sent, 6, "once it is fixed they all go");
    await clear(f);
  });

  it("never repeats a send whose answer was lost, unless the gateway knows a repeat when it sees one", async () => {
    const f = H[0]!;
    const lost = async () => { throw new ProviderError("gateway did not answer (TimeoutError)", false, "uncertain"); };
    await queue(f, 1);
    await deliverDue(appDb, provider(lost), new Date(), 40, [f.tenantId]);
    let [m] = await messages(f); assert.equal(m!.status, "FAILED"); assert.match(m!.error!, /may or may not have arrived/);
    await clear(f); await queue(f, 1);
    await deliverDue(appDb, provider(lost, { idempotent: true }), new Date(), 40, [f.tenantId]);
    [m] = await messages(f); assert.equal(m!.status, "QUEUED"); assert.equal(m!.attempts, 1);
    // The worker's power went between asking and writing the answer down.
    await clear(f); await queue(f, 1, { sendingAt: new Date(Date.now() - 600_000) });
    const again = provider(fine); await deliverDue(appDb, again, new Date(), 40, [f.tenantId]);
    assert.equal(again.got.length, 0); assert.equal((await messages(f))[0]!.status, "FAILED");
    await clear(f); await queue(f, 1, { sendingAt: new Date(Date.now() - 600_000) });
    const knows = provider(fine, { idempotent: true }); await deliverDue(appDb, knows, new Date(), 40, [f.tenantId]);
    assert.equal(knows.got.length, 1); assert.equal(knows.got[0]!.reference, (await messages(f))[0]!.id, "with the same reference as before"); assert.equal((await messages(f))[0]!.status, "SENT");
    await clear(f);
  });

  it("reminders wait for the morning, answers do not; what comes too late or is no longer wanted is not sent", async () => {
    const f = H[0]!, app = await makeApp(), desk = await staffToken(app, f.receptionist.phone);
    const night = new Date("2026-03-10T18:00:00Z"), morning = new Date("2026-03-11T03:00:00Z"); // 23:30 and 08:30 in India
    await queue(f, 1, { template: "APPOINTMENT_REMINDER", nextAttemptAt: night }); await queue(f, 1, { template: "REPORT_READY", nextAttemptAt: night });
    const p = provider(fine);
    await deliverDue(appDb, p, night, 40, [f.tenantId]); assert.deepEqual(p.got.map((m) => m.template), ["REPORT_READY"]);
    await deliverDue(appDb, p, morning, 40, [f.tenantId]); assert.deepEqual(p.got.map((m) => m.template), ["REPORT_READY", "APPOINTMENT_REMINDER"]);
    await clear(f);
    const phone = newPhone(), patient = (await app.inject({ method: "POST", url: "/patients", headers: auth(desk), payload: { fullName: "Opts Out", phone } })).json() as { id: string };
    await queue(f, 1, { template: "FOLLOWUP_REMINDER", patientId: patient.id, nextAttemptAt: morning }); await queue(f, 1, { template: "APPOINTMENT_REMINDER", nextAttemptAt: morning, expiresAt: new Date(morning.getTime() - 1) });
    await app.inject({ method: "PATCH", url: `/patients/${patient.id}`, headers: auth(desk), payload: { reminderOptOut: true } });
    const r = await deliverDue(appDb, provider(fine), morning, 40, [f.tenantId]);
    assert.deepEqual([r.sent, r.skipped], [0, 2]); assert.deepEqual((await messages(f)).map((m) => m.error).sort(), ["Not sent: it would have arrived too late", "Not sent: the patient has opted out of reminders"]);
    await clear(f); await app.close();
  });

  it("takes a hospital's long queue in turns instead of loading it whole", async () => {
    const [a, b] = H; await queue(a!, 95); await queue(b!, 2);
    const order: string[] = []; const p = provider(async (m) => { order.push((await messages(b!)).some((x) => x.id === m.reference) ? "b" : "a"); return fine(); });
    const jobs = workerJobs({ provider: p, push: null, webUrl: "" }).filter((j) => j.name === "messages");
    await admin.jobState.updateMany({ where: { job: "messages", scope: { in: [a!.tenantId, b!.tenantId] } }, data: { nextRunAt: new Date(Date.now() - 1000) } });
    await admin.jobState.updateMany({ where: { job: "messages", scope: a!.tenantId }, data: { nextRunAt: new Date(Date.now() - 5000) } });
    await new JobRunner(appDb, jobs, quiet, { concurrency: 1, onlyScopes: [a!.tenantId, b!.tenantId] }).drain();
    assert.equal(order.length, 97); assert.ok(order.lastIndexOf("b") < 45, `the small hospital waited for one batch, not for all of it (${order.lastIndexOf("b")})`);
    await clear(a!); await clear(b!);
  });
});
