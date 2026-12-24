import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hashPassword, hashToken } from "@hms/auth";
import { currentStep, totp } from "../src/mfa";
import { clearSessionCache } from "../src/session";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, PASSWORD, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, strict: App, A: Fixture, B: Fixture;
let owner = "";
const opPhone = newPhone(); let opId = "";
const phones: string[] = [opPhone];

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, on: App = app) => {
  const res = await on.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: res.json() };
};
const me = async (token: string) => (await call(token, "GET", "/me")).status;
const mobile = async (phone: string) => { const r = await app.inject({ method: "POST", url: "/auth/login", payload: { phone, password: PASSWORD, client: "mobile" } }); assert.equal(r.statusCode, 200, r.body); return r.json() as { token: string; refreshToken: string }; };
const refresh = async (refreshToken: string) => { const r = await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } }); return { status: r.statusCode, body: r.json() }; };
const cookieOf = (r: { cookies: { name: string; value: string }[] }, name = "hms_rt") => r.cookies.find((c) => c.name === name)?.value;
const web = async (phone: string, cookie?: string) => { const r = await app.inject({ method: "POST", url: "/auth/login", payload: { phone, password: PASSWORD }, headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36", ...(cookie ? { cookie: `hms_rt=${cookie}` } : {}) } }); return { token: r.json().token as string, cookie: cookieOf(r)!, idleMinutes: r.json().idleMinutes as number }; };
const webRefresh = async (cookie: string) => { const r = await app.inject({ method: "POST", url: "/auth/refresh", headers: { cookie: `hms_rt=${cookie}`, "x-requested-with": "hms" } }); return { status: r.statusCode, body: r.json(), cookie: cookieOf(r) }; };
const sid = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).sid as string;
/** The person has not touched the screen for this long. */
const away = async (token: string, minutes: number) => { await admin.session.update({ where: { id: sid(token) }, data: { lastActiveAt: new Date(Date.now() - minutes * 60_000) } }); clearSessionCache(); };

before(async () => {
  app = await makeApp(); strict = await makeApp({ operatorSecondStep: true });
  A = await makeTenant("sesa"); B = await makeTenant("sesb");
  owner = await staffToken(app, (await addStaff(A, "OWNER", "Owner")).phone);
  const op = await admin.identity.create({ data: { phone: opPhone, fullName: "Operator", passwordHash: await hashPassword(PASSWORD), mustChangePassword: true } });
  opId = op.id; await admin.platformAdmin.create({ data: { identityId: op.id } });
});
after(async () => {
  await admin.platformAdmin.deleteMany({ where: { identityId: opId } });
  await admin.tenantMembership.deleteMany({ where: { tenantId: { in: [A.tenantId, B.tenantId] } } });
  await cleanupTenant(A); await cleanupTenant(B); await cleanupIdentities(phones);
  await app.close(); await strict.close(); await admin.$disconnect(); await appDb.$disconnect();
});

describe("a token stops when access changes", () => {
  it("after someone is removed, here only", async () => {
    const n = await addStaff(A, "NURSE", "Works At Both");
    await admin.tenantMembership.create({ data: { tenantId: B.tenantId, identityId: n.id, role: "NURSE" } });
    const at = async (tenantId: string) => (await app.inject({ method: "POST", url: "/auth/login", payload: { phone: n.phone, password: PASSWORD, tenantId, client: "mobile" } })).json() as { token: string; refreshToken: string };
    const a = await at(A.tenantId), b = await at(B.tenantId);
    assert.deepEqual([await me(a.token), await me(b.token)], [200, 200]);
    assert.equal((await call(owner, "DELETE", `/team/${n.id}`)).status, 200);
    assert.deepEqual([await me(a.token), await me(b.token)], [401, 200], "their other hospital is not disturbed");
    assert.deepEqual([(await refresh(a.refreshToken)).status, (await refresh(b.refreshToken)).status], [401, 200]);
  });

  it("after a role change, and carries on with the new roles without signing in again", async () => {
    const n = await addStaff(A, "RECEPTIONIST", "Moves Desk"); const s = await mobile(n.phone);
    assert.equal((await call(s.token, "POST", "/patients", { fullName: "Before Change", phone: newPhone() })).status, 201);
    assert.equal((await call(owner, "PUT", `/team/${n.id}/roles`, { roles: ["PATHOLOGIST"] })).status, 200);
    const old = await call(s.token, "POST", "/patients", { fullName: "After Change", phone: newPhone() });
    assert.deepEqual([old.status, old.body.code], [401, "TOKEN_STALE"]);
    const r = await refresh(s.refreshToken);
    assert.deepEqual(r.body.user.roles, ["PATHOLOGIST"]);
    assert.equal((await call(r.body.token, "POST", "/patients", { fullName: "After Change", phone: newPhone() })).status, 403);
  });

  it("while someone's access is paused, and comes back when it is lifted", async () => {
    const n = await addStaff(A, "NURSE", "On Leave"); const s = await mobile(n.phone);
    assert.equal((await call(owner, "PUT", `/team/${n.id}/paused`, { paused: true })).status, 400, "a reason is needed");
    assert.equal((await call(owner, "PUT", `/team/${n.id}/paused`, { paused: true, reason: "Long leave" })).status, 200);
    assert.equal(await me(s.token), 401);
    assert.equal((await app.inject({ method: "POST", url: "/auth/login", payload: { phone: n.phone, password: PASSWORD } })).statusCode, 403);
    assert.equal((await call(owner, "PUT", `/team/${n.id}/paused`, { paused: false })).status, 200);
    assert.equal((await mobile(n.phone)).token.length > 20, true);
    const o2 = await addStaff(A, "ADMIN", "Admin"); const tok = await staffToken(app, o2.phone);
    const ownerId = (await admin.tenantMembership.findFirstOrThrow({ where: { tenantId: A.tenantId, role: "OWNER" } })).identityId;
    assert.equal((await call(tok, "PUT", `/team/${ownerId}/paused`, { paused: true, reason: "Trying it" })).status, 403, "not an owner, by an admin");
  });

  it("after a password change and after signing out everywhere", async () => {
    const n = await addStaff(A, "NURSE", "Many Devices"); const [one, two] = [await mobile(n.phone), await mobile(n.phone)];
    const changed = await call(one.token, "POST", "/auth/change-password", { currentPassword: PASSWORD, newPassword: "nine paper boats", client: "mobile" });
    assert.equal(changed.status, 200);
    assert.deepEqual([await me(one.token), await me(two.token), await me(changed.body.token)], [401, 401, 200]);
    assert.equal((await refresh(two.refreshToken)).status, 401);
    assert.equal((await call(changed.body.token, "POST", "/auth/sessions/end", { others: false })).status, 200);
    assert.equal(await me(changed.body.token), 401);
  });

  it("within a few seconds when another server made the change", async () => {
    const n = await addStaff(A, "NURSE", "Seen Elsewhere"); const tok = await staffToken(app, n.phone);
    assert.equal(await me(tok), 200);
    await admin.tenantMembership.deleteMany({ where: { tenantId: A.tenantId, identityId: n.id } }); // as another server would: nothing in this one is told
    await new Promise((r) => setTimeout(r, 3_100));
    assert.equal(await me(tok), 401);
  });

  it("when a hospital closes, for everyone but the organization admin", async () => {
    const C = await makeTenant("sesc"); const o = await addStaff(C, "OWNER", "Closing Owner");
    const [doc, own] = [await staffToken(app, C.doctor.phone), await staffToken(app, o.phone)];
    await admin.tenant.update({ where: { id: C.tenantId }, data: { status: "CLOSED", handoverUntil: new Date(Date.now() + 86_400_000) } }); clearSessionCache();
    assert.deepEqual([await me(doc), await me(own)], [401, 200]);
    await cleanupTenant(C);
  });

  it("a patient can sign out for good too", async () => {
    const p = newPhone(); phones.push(p); const tok = await patientToken(app, p);
    assert.equal((await call(tok, "GET", "/patient/me")).status, 200);
    await call(tok, "POST", "/patient/sign-out");
    assert.equal((await call(tok, "GET", "/patient/me")).status, 401);
  });
});

describe("renewing a session", () => {
  it("two tabs, or an answer that never arrived, get the same new token and nobody is signed out", async () => {
    const s = await web(A.doctor.phone);
    const got = await Promise.all(Array.from({ length: 6 }, () => webRefresh(s.cookie)));
    assert.deepEqual(got.map((g) => g.status), Array(6).fill(200));
    assert.equal(new Set(got.map((g) => g.cookie)).size, 1, "one successor for all of them");
    const next = await webRefresh(got[0]!.cookie!);
    assert.equal(next.status, 200);
    const late = await webRefresh(s.cookie);
    assert.deepEqual([late.status, late.cookie], [200, next.cookie], "a slow tab is brought up to the newest token");
    assert.equal(await me(late.body.token), 200);
  });

  it("a used token that comes back later ends the session for whoever holds it", async () => {
    const s = await web(A.doctor.phone); const next = await webRefresh(s.cookie);
    await admin.refreshToken.updateMany({ where: { tokenHash: hashToken(s.cookie) }, data: { usedAt: new Date(Date.now() - 61_000) } });
    const replay = await webRefresh(s.cookie);
    assert.equal(replay.status, 401);
    assert.equal((await webRefresh(next.cookie!)).status, 401);
    assert.equal(await me(next.body.token), 401, "the access token stops as well");
    assert.equal((await admin.session.findUniqueOrThrow({ where: { id: sid(s.token) } })).endedReason, "replayed");
  });

  it("a refused renewal leaves the browser's cookie alone, in case another tab has just signed in", async () => {
    const r = await webRefresh("not-a-real-token-at-all-000000000");
    assert.deepEqual([r.status, r.cookie], [401, undefined]);
  });

  it("signing in on a browser replaces whoever was signed in there", async () => {
    const first = await web(A.doctor.phone); const second = await web(A.receptionist.phone, first.cookie);
    assert.deepEqual([await me(first.token), await me(second.token)], [401, 200]);
  });
});

describe("an unattended screen", () => {
  it("ends the session on the server after the limit, and the cookie cannot bring it back", async () => {
    const s = await web(A.doctor.phone);
    assert.equal(s.idleMinutes, 15);
    await away(s.token, 14);
    assert.equal(await me(s.token), 200);
    await away(s.token, 16);
    const r = await call(s.token, "GET", "/me");
    assert.deepEqual([r.status, r.body.code], [401, "SESSION_IDLE"]);
    const back = await webRefresh(s.cookie);
    assert.deepEqual([back.status, back.body.code], [401, "SESSION_IDLE"]);
    const t = await web(A.doctor.phone); await away(t.token, 16);
    assert.equal((await webRefresh(t.cookie)).body.code, "SESSION_IDLE", "also when the renewal is the first to notice");
  });

  it("lists that refresh themselves do not count as use; a person's own actions do", async () => {
    const s = await web(A.receptionist.phone);
    await away(s.token, 10);
    await me(s.token); await webRefresh(s.cookie);
    const seen = async () => (Date.now() - (await admin.session.findUniqueOrThrow({ where: { id: sid(s.token) } })).lastActiveAt.getTime()) / 60_000;
    assert.ok((await seen()) > 9, "reading and renewing leave the clock running");
    assert.equal((await call(s.token, "POST", "/auth/activity")).body.idleMinutes, 15);
    assert.ok((await seen()) < 1);
    await away(s.token, 10);
    await call(s.token, "POST", "/patients", { fullName: "Counts As Use", phone: newPhone() });
    assert.ok((await seen()) < 1);
  });

  it("the hospital sets the limit, within bounds, and the phone app has its own", async () => {
    assert.equal((await call(owner, "PUT", "/security/policy", { idleMinutes: 2 })).status, 400);
    assert.equal((await call(await staffToken(app, A.doctor.phone), "PUT", "/security/policy", { idleMinutes: 30 })).status, 403);
    assert.equal((await call(owner, "PUT", "/security/policy", { idleMinutes: 30, mobileIdleMinutes: 120 })).body.require2fa, false);
    const s = await web(A.doctor.phone);
    assert.equal(s.idleMinutes, 30);
    await away(s.token, 25); assert.equal(await me(s.token), 200);
    const m = await mobile(A.doctor.phone);
    await away(m.token, 100); assert.equal(await me(m.token), 200);
    await away(m.token, 100); assert.equal(await me(m.token), 200, "using the app starts it again");
    await away(m.token, 121); assert.equal((await refresh(m.refreshToken)).status, 401);
    await call(owner, "PUT", "/security/policy", { idleMinutes: 15, mobileIdleMinutes: 720 });
  });
});

describe("where I am signed in", () => {
  it("shows a person their own sign-ins and ends one or all the others", async () => {
    const n = await addStaff(A, "NURSE", "Looks At List"); const s = await web(n.phone), m = await mobile(n.phone), x = await mobile(n.phone);
    const list = (await call(s.token, "GET", "/auth/sessions")).body as { id: string; current: boolean; device: string; where: string }[];
    assert.equal(list.length, 3);
    assert.deepEqual(list.filter((l) => l.current).map((l) => [l.device, l.where]), [["Chrome on Windows", "Test sesa"]]);
    assert.ok(!JSON.stringify(list).includes(hashToken(s.cookie)));
    assert.equal((await call(s.token, "DELETE", `/auth/sessions/${sid(m.token)}`)).status, 200);
    assert.deepEqual([await me(m.token), await me(x.token)], [401, 200]);
    assert.equal((await call(s.token, "DELETE", `/auth/sessions/${sid(owner)}`)).status, 404, "never somebody else's");
    assert.equal((await call(s.token, "POST", "/auth/sessions/end", {})).body.ended, 1);
    assert.deepEqual([await me(s.token), await me(x.token)], [200, 401]);
  });
});

describe("platform operators", () => {
  const login = async (password: string) => { const r = await strict.inject({ method: "POST", url: "/auth/platform/login", payload: { phone: opPhone, password } }); return { status: r.statusCode, body: r.json(), cookie: cookieOf(r, "hms_pt") }; };
  it("choose their own password and set up a second step before anything opens, and use it from then on", async () => {
    const first = await login(PASSWORD);
    assert.equal(first.body.mustChangePassword, true);
    assert.equal((await call(first.body.token, "GET", "/platform/overview", undefined, strict)).body.code, "PASSWORD_CHANGE_REQUIRED");
    const NEW = "eleven slow trains";
    const tok = (await call(first.body.token, "POST", "/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW }, strict)).body.token as string;
    assert.equal((await call(tok, "GET", "/platform/overview", undefined, strict)).body.code, "MFA_SETUP_REQUIRED");
    assert.equal((await call(tok, "GET", "/auth/mfa/status", undefined, strict)).body.mfaRequired, true);
    const { secret } = (await call(tok, "POST", "/auth/mfa/setup", undefined, strict)).body;
    assert.equal((await call(tok, "POST", "/auth/mfa/enable", { code: totp(secret, currentStep()) }, strict)).status, 200);
    assert.equal((await call(tok, "GET", "/platform/overview", undefined, strict)).status, 200);
    assert.equal((await call(tok, "POST", "/auth/mfa/disable", { password: NEW, code: totp(secret, currentStep() + 1) }, strict)).status, 409, "it cannot be turned off");

    const again = await login(NEW);
    assert.equal(again.status, 202);
    assert.ok(!again.body.token && !again.cookie);
    const wrongDoor = await strict.inject({ method: "GET", url: "/platform/overview", headers: auth(again.body.challenge) });
    assert.equal(wrongDoor.statusCode, 401);
    const done = await strict.inject({ method: "POST", url: "/auth/login/mfa", payload: { challenge: again.body.challenge, code: totp(secret, currentStep() + 1) } });
    assert.equal(done.statusCode, 200);
    assert.ok(cookieOf(done, "hms_pt") && !cookieOf(done), "an operator session, not a hospital one");
    assert.equal((await call(done.json().token, "GET", "/platform/overview", undefined, strict)).status, 200);

    await admin.platformAdmin.deleteMany({ where: { identityId: opId } }); clearSessionCache();
    assert.equal((await call(done.json().token, "GET", "/platform/overview", undefined, strict)).status, 401, "a former operator's token stops");
  });
});
