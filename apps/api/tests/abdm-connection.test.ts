import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { withTenant } from "@hms/db";
import { AbdmError, call as abdmCall, forgetSession, hospitalOf } from "../src/abdm/client";
import { createAbdm, PATH } from "../src/abdm/config";
import { checkedUrl, isPublicAddress, postJson, UnsafeAddress } from "../src/abdm/net";
import { buildApp } from "../src/app";
import { clearTenantCache } from "../src/gates";
import { APP_SECRET, appDb, cleanupTenant, makeApp, makeTenant, provider, staffToken, addStaff, switchOn, testStore } from "./helpers";
import { standUp, type Hospital, type World } from "./stand-in/kit";

describe("the ABDM connection of a hospital", () => {
  let w: World, h: Hospital;
  before(async () => { w = await standUp(); h = await w.hospital("conn", false); });
  after(() => w.down());
  const config = async () => (await w.call(h.owner, "GET", "/abdm/facility-config")).body;

  it("is off until the hospital's own credentials have worked, whatever is typed", async () => {
    const c = await config();
    assert.deepEqual([c.active, c.lastOkAt, c.clientSecretSet, c.confirms], [false, null, true, "TEST"], "answers of the stand-in are never called verified");
    const early = await w.call(h.owner, "POST", "/abdm/live", { on: true });
    assert.equal(early.status, 409); assert.equal(early.body.code, "ABDM_NOT_READY");
    assert.ok(early.body.missing.some((m: string) => /connection check/.test(m)) && early.body.missing.some((m: string) => /callback address/.test(m)));
    // Nor can it be switched on around the server: the database asks for a success of its own.
    await assert.rejects(withTenant(appDb, h.f.tenantId, (tx) => tx.abdmFacilityConfig.update({ where: { tenantId: h.f.tenantId }, data: { active: true } })));
  });

  it("says in ABDM's own words when the credentials are wrong, and records no success", async () => {
    await w.call(h.owner, "PUT", "/abdm/facility-config", { clientSecret: "wrong" });
    const r = await w.call(h.owner, "POST", "/abdm/connection/check");
    assert.equal(r.status, 422); assert.equal(r.body.error, "ABDM answered: Invalid Credentials"); assert.equal(r.body.abdmCode, "900901");
    const c = await config();
    assert.equal(c.lastOkAt, null); assert.match(c.lastErrorText, /900901: Invalid Credentials/);
  });

  it("checks, registers the callback address and goes live, step by step, the last by the owner alone", async () => {
    await w.call(h.owner, "PUT", "/abdm/facility-config", { clientSecret: h.secret });
    const checked = await w.call(h.owner, "POST", "/abdm/connection/check");
    assert.equal(checked.status, 200); assert.ok(checked.body.lastOkAt); assert.deepEqual(checked.body.facility.roles, ["HIP", "HIU"]); assert.equal(checked.body.lastErrorAt, null, "old trouble belonged to the old credentials");
    const s = w.gw.seen.find((x) => x.path === PATH.services)!;
    for (const k of ["request-id", "timestamp", "x-cm-id", "authorization"]) assert.ok(s.headers[k], k);
    assert.match(s.headers["timestamp"]!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/); assert.equal(s.headers["x-cm-id"], "sbx");
    assert.equal((await w.call(h.owner, "POST", "/abdm/live", { on: true })).status, 409, "the callback address is still missing");
    assert.equal((await w.call(h.owner, "POST", "/abdm/connection/callback")).body.callback.registered, `${w.gw.hospitalUrl}/abdm`);
    assert.equal(w.gw.accounts.get(h.clientId)!.bridge, `${w.gw.hospitalUrl}/abdm`);
    const adminToken = await staffToken(w.app, (await addStaff(h.f, "ADMIN", "Admin")).phone);
    assert.equal((await w.call(adminToken, "POST", "/abdm/live", { on: true })).status, 403);
    assert.equal((await w.call(h.owner, "GET", "/abdm/counter-qr?counter=1")).status, 409, "no code to scan while nobody would receive it");
    const live = await w.call(h.owner, "POST", "/abdm/live", { on: true });
    assert.equal(live.body.active, true); assert.ok(live.body.liveAt);
    assert.match((await w.call(h.owner, "GET", "/abdm/counter-qr?counter=12345")).raw, /^<svg/);
    assert.equal((await w.call(h.owner, "GET", "/abdm/counter-qr?counter=a%26b")).status, 400);
    assert.equal((await h.audits("abdm.live")).length, 1);
  });

  it("cannot be changed while live, and forgets every success when it changes", async () => {
    assert.equal((await w.call(h.owner, "PUT", "/abdm/facility-config", { sandbox: false })).status, 409);
    await w.call(h.owner, "POST", "/abdm/live", { on: false });
    const c = (await w.call(h.owner, "PUT", "/abdm/facility-config", { sandbox: false })).body;
    assert.deepEqual([c.active, c.lastOkAt, c.callback.registered, c.facility.roles], [false, null, null, []]);
    await w.call(h.owner, "POST", "/abdm/connection/check");
    assert.equal(w.gw.last(PATH.services)!.headers["x-cm-id"], "abdm");
    assert.equal((await w.call(h.owner, "PUT", "/abdm/facility-config", { hfrFacilityId: "1234" })).status, 400);
    assert.equal((await w.call(h.owner, "PUT", "/abdm/facility-config", { facilityName: "Another name" })).body.lastOkAt !== null, true, "a name is not a connection");
    await w.call(h.owner, "PUT", "/abdm/facility-config", { sandbox: true, facilityName: `Test conn` });
  });

  describe("on the wire", () => {
    const own = async () => (await hospitalOf(w.x, h.f.tenantId))!;
    const services = async () => abdmCall(w.x, await own(), { name: "services", method: "GET", path: PATH.services, repeatable: true });
    before(() => forgetSession());

    it("signs in once for many calls, also at the same moment, and again when the token ends", async () => {
      const n = w.gw.count(PATH.session);
      await Promise.all(Array.from({ length: 6 }, services));
      assert.equal(w.gw.count(PATH.session), n + 1);
      w.gw.tokens.clear(); // ended early on their side
      await services();
      assert.equal(w.gw.count(PATH.session), n + 2);
    });
    it("tries again after trouble, with a new request id each time, and gives up after three", async () => {
      w.gw.next.set(PATH.services, [{ status: 503, text: "busy" }, { status: 502, text: "<html>Bad gateway</html>" }]);
      const from = w.gw.seen.length;
      assert.equal((await services()).status, 200);
      const ids = w.gw.seen.slice(from).filter((s) => s.path === PATH.services).map((s) => s.headers["request-id"]);
      assert.equal(ids.length, 3); assert.equal(new Set(ids).size, 3);
      w.gw.next.set(PATH.services, Array.from({ length: 5 }, () => ({ status: 503, text: "" })));
      await assert.rejects(services(), (e: AbdmError) => e.temporary && e.status === 503);
      assert.equal(w.gw.next.get(PATH.services)!.length, 2); w.gw.next.clear();
    });
    it("asks something that must happen once only once", async () => {
      w.gw.next.set(PATH.bridgeUrl, [{ status: 500, body: { error: { code: "ABDM-1024: ", message: "Dependent service unavailable" } } }]);
      const n = w.gw.count(PATH.bridgeUrl), r = await w.call(h.owner, "POST", "/abdm/connection/callback");
      assert.equal(w.gw.count(PATH.bridgeUrl), n + 1); assert.equal(r.status, 503); assert.deepEqual([r.body.error, r.body.abdmCode], ["ABDM answered: Dependent service unavailable", "ABDM-1024"]);
    });
    it("reads every published shape of an error, also one that comes with a 200", async () => {
      const refused = async (reply: object) => { w.gw.next.set(PATH.services, [reply]); return services().then(() => null, (e: AbdmError) => [e.code, e.message]); };
      assert.deepEqual(await refused({ status: 400, body: { error: { code: "ABDM-1016", message: "Invalid Timestamp" } } }), ["ABDM-1016", "Invalid Timestamp"]);
      assert.deepEqual(await refused({ status: 403, body: { code: "900908", message: "Resource forbidden", description: "Not subscribed" } }), ["900908", "Resource forbidden"]);
      assert.deepEqual(await refused({ status: 400, text: "Bad Request" }), [null, "Bad Request"]);
      assert.deepEqual(await refused({ status: 200, body: { error: { code: 1035, message: "Invalid HIP ID" } } }), ["1035", "Invalid HIP ID"]);
      assert.deepEqual(await refused({ status: 400, body: { loginId: "Invalid LoginId", timestamp: "2026-12-24 10:00:00" } }), [null, "Invalid LoginId"]);
    });
    it("follows the gateway's clock when ours is off", async () => {
      w.gw.clockAheadMs = 180_000;
      try {
        w.gw.next.set(PATH.services, [{ status: 400, body: { error: { code: "ABDM-1016", message: "Invalid Timestamp" } } }]);
        await services().catch(() => undefined);
        assert.equal((await services()).status, 200, "the second request carries their time");
        assert.ok(Math.abs(Date.parse(w.gw.last(PATH.services)!.headers["timestamp"]!) - Date.now() - 180_000) < 5000);
      } finally { w.gw.clockAheadMs = 0; forgetSession(); }
    });
    it("keeps numbers and addresses out of what it records", async () => {
      w.gw.next.set(PATH.services, [{ status: 400, body: { error: { code: "ABDM-1", message: "User asha.rao@sbx with mobile 9876543210 and ABHA 91-0000-0000-0017 not found" } } }]);
      await w.call(h.owner, "POST", "/abdm/connection/check");
      const t = (await config()).lastErrorText;
      assert.ok(!/asha|9876|0017/.test(t), t); assert.match(t, /ABDM-1: User •+ with mobile •+ and ABHA •+ not found/);
    });
  });
});

describe("what the installation allows", () => {
  it("has the stand-in nowhere in its configuration, and refuses it in production", async () => {
    const p = createAbdm({ ABDM_PUBLIC_URL: "https://hms.example.org/api/" });
    assert.equal(p.kind, "NHA"); assert.equal(p.publicUrl, "https://hms.example.org/api"); assert.equal(p.allowPrivateHosts, false); assert.equal(p.consentSignature, "REQUIRED");
    assert.equal(p.endpoints(true).gateway, "https://dev.abdm.gov.in"); assert.equal(p.endpoints(false).gateway, "https://apis.abdm.gov.in");
    const env = process.env["NODE_ENV"]; process.env["NODE_ENV"] = "production";
    try { await assert.rejects(buildApp(appDb, { jwtSecret: APP_SECRET, provider, store: testStore, logger: false, abdm: { ...p, kind: "STAND-IN" } }), /stand-in/); } finally { if (env === undefined) delete process.env["NODE_ENV"]; else process.env["NODE_ENV"] = env; }
  });
  it("trusts nobody until all three facts about the gateway's keys are set, and reads them strictly", () => {
    const all = { ABDM_SANDBOX_TOKEN_ISSUER: "https://gw/realm", ABDM_SANDBOX_TOKEN_CALLER: "azp=gateway", ABDM_SANDBOX_JWKS_URL: "https://gw.example.org/certs" };
    assert.ok(createAbdm(all).trust(true)); assert.equal(createAbdm(all).trust(false), null);
    for (const k of Object.keys(all)) assert.equal(createAbdm({ ...all, [k]: "" }).trust(true), null, k);
    assert.throws(() => createAbdm({ ABDM_PUBLIC_URL: "http://plain.example.org" }), /https/); assert.throws(() => createAbdm({ ABDM_CONSENT_SIGNATURE: "off" }), /required or record-only/);
  });
  it("without a connection has no gateway addresses, and every step says so", async () => {
    const app = await makeApp(), f = await makeTenant("abdmoff"), owner = await staffToken(app, (await addStaff(f, "OWNER", "Owner")).phone);
    try {
      const go = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${owner}` } });
      assert.equal((await go("POST", "/abdm/api/v3/hip/patient/care-context/discover", {})).statusCode, 404);
      assert.equal((await go("GET", "/abdm/consents")).statusCode, 403, "the module is not switched on for this hospital"); await switchOn(f, "abdm"); clearTenantCache();
      for (const [m, u] of [["GET", "/abdm/abha/consent"], ["POST", "/abdm/abha/sessions"], ["GET", "/abdm/shares"]] as const) assert.equal((await go(m, u, m === "POST" ? {} : undefined)).statusCode, 409, u);
      assert.equal((await go("GET", "/abdm/consents")).statusCode, 200);
    } finally { await cleanupTenant(f); await app.close(); }
  });
});

describe("sending records to an address another system chose", () => {
  it("knows which addresses are public", () => {
    for (const a of ["8.8.8.8", "152.52.1.1", "2606:4700::1111", "::ffff:8.8.8.8"]) assert.ok(isPublicAddress(a), a);
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b:1::1", "2002:7f00:1::", "2001:db8::1", "not an address"]) assert.ok(!isPublicAddress(a), a);
  });
  it("refuses anything but https to the public internet, by number or by name", async () => {
    for (const u of ["http://example.org/x", "ftp://example.org", "https://user:pass@example.org", "https://127.0.0.1/x", "https://[::1]/x", "https://0x7f.1/x", "https://2130706433/", "https://169.254.169.254/latest", "nonsense"]) assert.throws(() => checkedUrl(u), UnsafeAddress, u);
    assert.ok(checkedUrl("https://hiu.example.org/push?x=1"));
    await assert.rejects(postJson("https://localhost/x", {}, {}, { allowPrivate: false }), UnsafeAddress, "a name that means this machine");
  });
});
