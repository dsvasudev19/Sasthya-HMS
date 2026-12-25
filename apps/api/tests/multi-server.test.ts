import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, appDb, auth, cleanupTenant, makeTenant, PASSWORD, type Fixture } from "./helpers";
import { roundRobin, startApi, type Server } from "./servers";

let A: Server, B: Server, proxy: Awaited<ReturnType<typeof roundRobin>>, T: Fixture, owner: string, desk: string, deskPerson: { phone: string; id: string };

const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${proxy.url}${path}`, { method, headers: { ...(token ? auth(token) : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, by: res.headers.get("x-served-by"), id: res.headers.get("x-request-id"), body: await res.json().catch(() => null) };
};
const signIn = async (phone: string, headers?: Record<string, string>) => (await call("POST", "/auth/login", undefined, { phone, password: PASSWORD }, headers)).body.token as string;
/** The same question a few times in a row, so that both servers answer it. */
const everywhere = async (ask: () => Promise<{ status: number; by: string | null }>) => { const r = []; for (let i = 0; i < 6; i++) r.push(await ask()); assert.equal(new Set(r.map((x) => x.by)).size, 2, "both servers answered"); return [...new Set(r.map((x) => x.status))]; };

before(async () => {
  T = await makeTenant("many");
  const o = await addStaff(T, "OWNER", "Owner Many");
  deskPerson = await addStaff(T, "RECEPTIONIST", "Desk Many");
  [A, B] = await Promise.all([startApi(), startApi()]);
  proxy = await roundRobin(() => [A, B]);
  owner = await signIn(o.phone); desk = await signIn(deskPerson.phone);
});
after(async () => {
  proxy?.close();
  await Promise.all([A?.stop(), B?.stop()]);
  await admin.systemLog.deleteMany({ where: { ip: { startsWith: "198.51.100." } } });
  await cleanupTenant(T); await admin.$disconnect(); await appDb.$disconnect();
});

describe("two API servers behind one proxy", () => {
  it("a change to a role, made on one, holds on both for the very next request", async () => {
    const roles = (await call("GET", "/roles", owner)).body as { id: string; key: string; permissions: string[] }[];
    const role = roles.find((r) => r.key === "RECEPTIONIST")!;
    for (let round = 0; round < 3; round++) {
      assert.deepEqual(await everywhere(() => call("GET", "/patients", desk)), [200], "kept warm in both caches");
      assert.equal((await call("PATCH", `/roles/${role.id}`, owner, { permissions: role.permissions.filter((p) => p !== "patients:read") })).status, 200);
      assert.deepEqual(await everywhere(() => call("GET", "/patients", desk)), [403]);
      assert.equal((await call("PATCH", `/roles/${role.id}`, owner, { permissions: role.permissions })).status, 200);
      assert.deepEqual(await everywhere(() => call("GET", "/patients", desk)), [200]);
    }
  });

  it("a person who is removed or signs out is out everywhere at once", async () => {
    const n = await addStaff(T, "NURSE", "Leaver");
    const t = await signIn(n.phone);
    assert.deepEqual(await everywhere(() => call("GET", "/me", t)), [200]);
    assert.equal((await call("DELETE", `/team/${n.id}`, owner)).status, 200);
    assert.deepEqual(await everywhere(() => call("GET", "/me", t)), [401]);
  });

  it("goes on hearing about changes after the database connection for them was cut", async () => {
    await appDb.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'hms-hms_cache' AND datname = current_database()`;
    await new Promise((r) => setTimeout(r, 1500));
    const n = await addStaff(T, "NURSE", "Second Leaver");
    const t = await signIn(n.phone);
    assert.deepEqual(await everywhere(() => call("GET", "/me", t)), [200]);
    assert.equal((await call("DELETE", `/team/${n.id}`, owner)).status, 200);
    assert.deepEqual(await everywhere(() => call("GET", "/me", t)), [401]);
  });

  it("one limit for both servers, one count per visitor, and a visitor cannot pose as another", async () => {
    const wrong = (from: string, headers: Record<string, string> = {}) => call("POST", "/auth/login", undefined, { phone: "9000000098", password: "not-the-one-1" }, { "x-test-from": from, ...headers });
    // Forty a minute for an address. The visitor adds an address of their own to every request, which must count for nothing.
    const first = await Promise.all(Array.from({ length: 60 }, (_, i) => wrong("198.51.100.7", { "x-forwarded-for": `203.0.113.${i}` })));
    const limited = first.filter((r) => r.status === 429 && !r.body?.code);
    assert.equal(new Set(first.map((r) => r.by)).size, 2);
    assert.equal(limited.length, 20, "exactly forty got through, counted over both servers");
    assert.notEqual((await call("GET", "/health", undefined, undefined, { "x-test-from": "198.51.100.8" })).status, 429);
    assert.equal((await call("POST", "/auth/login", undefined, { phone: deskPerson.phone, password: PASSWORD }, { "x-test-from": "198.51.100.8" })).status, 200, "somebody at another address signs in as usual");
    // What is written down is where the visitor is, not the proxy and not what they claimed.
    await new Promise((r) => setTimeout(r, 2500));
    const ips = (await admin.systemLog.findMany({ where: { route: "/auth/login", status: { in: [401, 429] }, createdAt: { gt: new Date(Date.now() - 60_000) }, ip: { startsWith: "198.51.100." } }, select: { ip: true } })).map((r) => r.ip);
    assert.ok(ips.length >= 50); assert.deepEqual([...new Set(ips)], ["198.51.100.7"]);
    assert.equal(await admin.systemLog.count({ where: { ip: { startsWith: "203.0.113." } } }), 0);
  });

  it("gives every request its own number, on both servers", async () => {
    const ids = (await Promise.all(Array.from({ length: 10 }, () => call("GET", "/me", desk)))).map((r) => r.id);
    assert.equal(new Set(ids).size, 10); assert.match(ids[0]!, /^[0-9a-f-]{36}$/);
  });

  it("finishes what it is doing when it is asked to stop, and says it is not ready first", async () => {
    const C = await startApi({ SHUTDOWN_DELAY_MS: "700" });
    const p = (await call("POST", "/patients", desk, { fullName: "Slow Save", phone: "9876512340" })).body as { id: string };
    // Somebody else holds the record, so this save has to wait.
    let release!: () => void; const held = new Promise<void>((r) => { release = r; });
    const holding = admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$queryRaw`SELECT id FROM hms.patients WHERE id = ${p.id}::uuid FOR UPDATE`; await held; }, { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 200));
    const saving = fetch(`${C.url}/patients/${p.id}`, { method: "PATCH", headers: { ...auth(desk), "content-type": "application/json" }, body: JSON.stringify({ fullName: "Slow Saved" }) });
    await new Promise((r) => setTimeout(r, 300));
    C.process.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await fetch(`${C.url}/ready`)).status, 503, "a proxy that asks is told to go elsewhere");
    assert.equal((await fetch(`${C.url}/health`)).status, 200, "but it is alive, so nobody kills it");
    setTimeout(release, 900);
    assert.equal((await saving).status, 200, "the save in progress is finished and answered");
    await holding;
    assert.equal(await C.exited, 0, C.output().slice(-1500));
    await assert.rejects(fetch(`${C.url}/health`), "nothing is accepted afterwards");
  });

  it("names every wrong setting at once and does not start", async () => {
    const e = await startApi({ NODE_ENV: "production", MESSAGING_PROVIDER: "gupshup", CORS_ORIGINS: "https://a.example/,*", DOCUMENTS_KEY: "", JWT_SECRET: "short", PUBLIC_WEB_URL: "http://hospital.example", DATABASE_URL: "postgresql://hms_migrator:x@localhost/db" }).then(() => null, (x: Error) => x.message);
    for (const name of ["JWT_SECRET", "DOCUMENTS_KEY", "GUPSHUP_USER_ID", "SMS_DLT_ENTITY_ID", "MESSAGE_REPORTS_TOKEN", "CORS_ORIGINS", "PUBLIC_WEB_URL", "DATABASE_URL must use the application role"]) assert.match(e ?? "", new RegExp(name));
    assert.doesNotMatch(e!, /short|:x@/, "the values are never printed");
  });
});

describe("what is written down", () => {
  it("logs carry the route, the request and the hospital, and nothing about people", async () => {
    const secretToken = "tok_Abc123Secret456Token";
    await call("GET", "/patients?q=9876512340", desk); await call("GET", "/patients?q=Meena%20Kumari", desk);
    await call("GET", `/public/verify/${T.tenantId}/${secretToken}`); await call("GET", `/dl/${secretToken}`); await call("GET", `/nowhere/${secretToken}/Meena%20Kumari?phone=9876512340`);
    await call("GET", "/webhooks/messages/gupshup?key=very-secret-key-value&externalId=123456789&phoneNo=919876512340");
    await call("POST", "/auth/login", undefined, { phone: "9876512340", password: "S3cretWord!" }, { "x-test-from": "198.51.100.9" });
    await new Promise((r) => setTimeout(r, 300));
    const out = A.output() + B.output(), lines = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const bad of ["9876512340", "Meena", secretToken, "very-secret-key", "S3cretWord", desk, "Desk Many"]) assert.ok(!out.includes(bad), `the log holds ${bad.slice(0, 12)}`);
    const line = lines.find((l) => l["route"] === "/patients")!;
    assert.equal(line["tenantId"], T.tenantId); assert.equal(line["level"], "info"); assert.match(String(line["reqId"]), /^[0-9a-f-]{36}$/); assert.equal(typeof line["ms"], "number");
    assert.ok(lines.some((l) => l["route"] === "/nowhere/[hidden]/[hidden]" && l["status"] === 404));
  });
});
