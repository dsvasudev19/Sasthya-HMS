import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { buildApp } from "../src/app";
import { currentStep, totp } from "../src/mfa";
import { addStaff, admin, APP_SECRET, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, PASSWORD, patientToken, provider, staffToken, testStore, type Fixture } from "./helpers";
import { throttleKey } from "../src/throttle";
import { ConsoleProvider, createProvider } from "@hms/notifications";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, live: App, A: Fixture, B: Fixture;
let ownerA = "", adminA = "";
const phones: string[] = [];
const phone = () => { const p = newPhone(); phones.push(p); return p; };
const NEW = "seven quiet rivers";

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, on: App = app) => {
  const res = await on.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: res.json() };
};
const post = async (url: string, payload: object, on: App = app, ip?: string) => { const r = await on.inject({ method: "POST", url, payload, ...(ip ? { remoteAddress: ip } : {}) }); return { status: r.statusCode, body: r.json() }; };
const signIn = (p: string, password = PASSWORD, ip?: string, on: App = app) => post("/auth/login", { phone: p, password }, on, ip);
const secretOf = (link: string) => link.split("#")[1]!;
const messagesTo = (to: string) => provider.sent.filter((m) => m.to.endsWith(to));
const codeIn = (body: string) => /\b\d{6}\b/.exec(body)![0];
const soon = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); return ok(); };
const twoStep = async (token: string) => { const { secret } = (await call(token, "POST", "/auth/mfa/setup")).body; assert.equal((await call(token, "POST", "/auth/mfa/enable", { code: totp(secret, currentStep()) })).status, 200); return secret as string; };

before(async () => {
  app = await makeApp(); live = await makeApp({ messagingLive: true, devCodes: false });
  A = await makeTenant("cra"); B = await makeTenant("crb");
  ownerA = await staffToken(app, (await addStaff(A, "OWNER", "Owner A")).phone);
  adminA = await staffToken(app, (await addStaff(A, "ADMIN", "Admin A")).phone);
});
after(async () => {
  await admin.tenantMembership.deleteMany({ where: { tenantId: { in: [A.tenantId, B.tenantId] } } });
  await cleanupTenant(A); await cleanupTenant(B); await cleanupIdentities(phones);
  await admin.contactCode.deleteMany(); await admin.identity.deleteMany({ where: { email: { endsWith: "@cred.test" } } });
  await app.close(); await live.close(); await admin.$disconnect(); await appDb.$disconnect();
});

describe("a reset started by the hospital", () => {
  it("gives a link that works once, keeps the second step, and ends every session", async () => {
    const n = await addStaff(A, "NURSE", "Forgetful Nurse");
    const tok = await staffToken(app, n.phone), secret = await twoStep(tok);
    const r = await call(adminA, "POST", `/team/${n.id}/reset-password`, {});
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ["delivery", "expiresAt", "link"], "no password in the answer");
    assert.equal((await signIn(n.phone)).status, 202, "the old password works until the link is used");
    assert.equal((await post("/auth/password/link/use", { token: secretOf(r.body.link), newPassword: "password123" })).status, 400, "a refused password does not use the link up");
    const twice = await Promise.all([1, 2].map(() => post("/auth/password/link/use", { token: secretOf(r.body.link), newPassword: NEW })));
    assert.deepEqual(twice.map((x) => x.status).sort(), [200, 410]);
    assert.ok(twice.every((x) => !x.body.token), "a reset does not sign anyone in");
    assert.equal((await call(tok, "GET", "/me")).status, 401, "sessions from before are over");
    assert.equal((await signIn(n.phone)).status, 401);
    const first = await signIn(n.phone, NEW);
    assert.equal(first.status, 202, "the second step is still asked for");
    assert.equal((await post("/auth/login/mfa", { challenge: first.body.challenge, code: totp(secret, currentStep() + 1) })).status, 200);
  });

  it("is refused for anyone whose account opens more than this hospital", async () => {
    const both = await addStaff(A, "NURSE", "Two Jobs");
    const early = await call(ownerA, "POST", `/team/${both.id}/reset-password`, {});
    await admin.tenantMembership.create({ data: { tenantId: B.tenantId, identityId: both.id, role: "NURSE" } });
    const no = await call(ownerA, "POST", `/team/${both.id}/reset-password`, {});
    assert.deepEqual([no.status, no.body.code], [409, "SELF_SERVICE_ONLY"]);
    assert.equal((await post("/auth/password/link/use", { token: secretOf(early.body.link), newPassword: NEW })).status, 410, "a link made before they joined the other hospital stops working");
    assert.equal((await signIn(both.phone)).status, 300, "their password is untouched");
    assert.equal((await call(ownerA, "POST", `/security/mfa/${both.id}/reset`)).status, 409, "nor their second step");

    const patient = await addStaff(A, "NURSE", "Also A Patient");
    await admin.patientLink.create({ data: { tenantId: B.tenantId, identityId: patient.id, patientId: patient.id } });
    assert.equal((await call(ownerA, "POST", `/team/${patient.id}/reset-password`, {})).status, 409, "patient records at another hospital");
    await admin.patientLink.deleteMany({ where: { identityId: patient.id } });
    const op = await addStaff(A, "NURSE", "Also An Operator");
    await admin.platformAdmin.create({ data: { identityId: op.id } });
    assert.equal((await call(ownerA, "POST", `/team/${op.id}/reset-password`, {})).status, 409, "a platform operator");
    await admin.platformAdmin.deleteMany({ where: { identityId: op.id } });
  });

  it("keeps to the caller's own access", async () => {
    const owner2 = await addStaff(A, "OWNER", "Second Owner");
    assert.equal((await call(adminA, "POST", `/team/${owner2.id}/reset-password`, {})).status, 403, "never an owner, by an admin");
    assert.equal((await call(ownerA, "POST", `/team/${B.doctor.id}/reset-password`, {})).status, 404, "another hospital's person");
    assert.equal((await call(await staffToken(app, A.doctor.phone), "POST", `/team/${A.receptionist.id}/reset-password`, {})).status, 403);
  });
});

describe("forgot password", () => {
  it("answers the same for everyone and changes the password with a code sent to the person", async () => {
    const n = await addStaff(A, "NURSE", "Self Service"); const stranger = phone();
    const tok = await staffToken(live, n.phone);
    const [a, b] = [await post("/auth/password/forgot", { phone: n.phone }, live), await post("/auth/password/forgot", { phone: stranger }, live)];
    assert.deepEqual([a.status, a.body], [200, { sent: true }]);
    assert.deepEqual([b.status, b.body], [a.status, a.body]);
    assert.ok(await soon(() => messagesTo(n.phone).some((m) => m.template === "RESET_CODE")));
    assert.equal(messagesTo(stranger).length, 0);
    const code = codeIn(messagesTo(n.phone).findLast((m) => m.template === "RESET_CODE")!.body);
    const confirm = (c: string, newPassword = NEW, to = n.phone) => post("/auth/password/forgot/confirm", { phone: to, code: c, newPassword }, live);
    assert.equal((await confirm(code, "password123")).status, 400, "a refused password does not cost the code");
    assert.equal((await confirm(code, NEW, stranger)).status, 401);
    const wrong = code === "000000" ? "000001" : "000000";
    assert.equal((await confirm(wrong)).status, 401);
    const both = await Promise.all([confirm(code), confirm(code)]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 401], "one use");
    assert.equal((await call(tok, "GET", "/me", undefined, live)).status, 401);
    assert.equal((await signIn(n.phone, NEW)).status, 200);
    assert.ok(await soon(() => messagesTo(n.phone).some((m) => m.template === "PASSWORD_CHANGED")), "and the person is told");
  });

  it("gives five answers to any number of guesses sent together, and limits how many codes can be asked for", async () => {
    const n = await addStaff(A, "NURSE", "Guess Target");
    await post("/auth/password/forgot", { phone: n.phone }, live);
    assert.ok(await soon(() => messagesTo(n.phone).length > 0));
    const right = codeIn(messagesTo(n.phone).at(-1)!.body);
    const guesses = Array.from({ length: 30 }, (_, i) => String(i).padStart(6, "0")).filter((g) => g !== right);
    await Promise.all(guesses.map((g) => post("/auth/password/forgot/confirm", { phone: n.phone, code: g, newPassword: NEW }, live)));
    const row = await admin.contactCode.findFirstOrThrow({ where: { value: n.phone } });
    assert.equal(row.attempts, 5);
    assert.equal((await post("/auth/password/forgot/confirm", { phone: n.phone, code: right, newPassword: NEW }, live)).status, 401, "used up, even for the right code");
    await post("/auth/password/forgot", { phone: n.phone }, live); await post("/auth/password/forgot", { phone: n.phone }, live);
    const none = phone(); for (let i = 0; i < 3; i++) await post("/auth/password/forgot", { phone: none }, live);
    assert.deepEqual([(await post("/auth/password/forgot", { phone: n.phone }, live)).status, (await post("/auth/password/forgot", { phone: none }, live)).status], [429, 429], "the limit is the same whoever is asked about");
  });
});

describe("changing sign-in details", () => {
  it("needs the person's password and a code from the new contact, and tells the old one", async () => {
    const n = await addStaff(A, "NURSE", "New Number"); const next = phone();
    const tok = await staffToken(live, n.phone), other = await staffToken(live, n.phone);
    const start = (body: object) => call(tok, "POST", "/auth/contact/start", body, live);
    assert.equal((await start({ phone: next, password: "wrong password" })).status, 403);
    assert.deepEqual((await start({ phone: next, password: PASSWORD })).body, { sent: true });
    const code = codeIn(messagesTo(next).at(-1)!.body);
    assert.equal((await call(ownerA, "POST", "/auth/contact/confirm", { phone: next, code }, live)).status, 401, "somebody else's session cannot use it");
    assert.equal((await call(tok, "POST", "/auth/contact/confirm", { phone: next, code }, live)).status, 200);
    assert.equal((await signIn(n.phone)).status, 401);
    assert.equal((await signIn(next)).status, 200);
    assert.ok(messagesTo(n.phone).some((m) => m.template === "CONTACT_CHANGED"));
    assert.equal((await call(tok, "GET", "/me", undefined, live)).status, 200, "this session goes on");
    assert.equal((await call(other, "GET", "/me", undefined, live)).status, 401, "the others end");
    phones.push(n.phone);
  });

  it("does not say when a number belongs to another account", async () => {
    const n = await addStaff(A, "NURSE", "Curious"); const tok = await staffToken(live, n.phone);
    const before = messagesTo(B.doctor.phone).length;
    assert.deepEqual((await call(tok, "POST", "/auth/contact/start", { phone: B.doctor.phone, password: PASSWORD }, live)).body, { sent: true });
    assert.equal(messagesTo(B.doctor.phone).length, before, "nothing is sent to its owner");
    assert.equal((await call(tok, "POST", "/auth/contact/confirm", { phone: B.doctor.phone, code: "123456" }, live)).status, 401);
    assert.equal((await call(tok, "POST", "/auth/contact/start", { phone: phone(), password: PASSWORD }, app)).status, 409, "no codes can be sent here, so it says so");
  });
});

describe("signing up", () => {
  const form = (p: string, code: string, extra: object = {}) => ({ hospitalName: "Signup Check Hospital", kind: "HOSPITAL", ownerName: "Owner Person", phone: p, code, password: "Secret123", ...extra });
  const otp = async (p: string) => (await post("/patient/otp/request", { phone: p })).body.devCode as string;
  const done = async (b: { tenant?: { id: string } }) => { if (b.tenant) await cleanupTenant({ tenantId: b.tenant.id, slug: "", receptionist: { id: "00000000-0000-7000-8000-000000000001", phone: "" }, doctor: { id: "00000000-0000-7000-8000-000000000001", phone: "" }, extra: [] }); };

  it("finds an account only by the number that was proven, never by an email that was not", async () => {
    const mail = "existing.person@cred.test";
    const passwordless = await admin.identity.create({ data: { email: mail, fullName: "Email Only" } });
    const p = phone();
    const r = await post("/signup", form(p, await otp(p), { email: mail }));
    assert.equal(r.status, 201);
    assert.equal(r.body.emailLinked, false);
    assert.notEqual(r.body.user.id, passwordless.id);
    assert.deepEqual(await admin.identity.findUniqueOrThrow({ where: { id: passwordless.id }, select: { passwordHash: true, phone: true } }), { passwordHash: null, phone: null }, "the other person's account is untouched");
    assert.equal((await admin.identity.findUniqueOrThrow({ where: { phone: p } })).email, null);
    await done(r.body);

    const again = phone(), code = await otp(again);
    assert.equal((await post("/signup", form(again, code, { password: "hospital123" }))).status, 400);
    const second = await post("/signup", form(again, code));
    assert.equal(second.status, 201, "a refused password does not cost them the code");
    await done(second.body);

    const p2 = phone(), free = "free.person@cred.test";
    const asked = await post("/auth/signup/email-code", { email: free }, live);
    assert.deepEqual(asked.body, { sent: true });
    const emailCode = codeIn(messagesTo(free).at(-1)!.body);
    const ok = await post("/signup", form(p2, await otp(p2), { email: free, emailCode }));
    assert.equal(ok.body.emailLinked, true);
    await done(ok.body);
  });

  it("asks an existing person for their second step before signing them in to the new hospital", async () => {
    const n = await addStaff(A, "NURSE", "Opens A Clinic"); await twoStep(await staffToken(app, n.phone));
    const r = await post("/signup", form(n.phone, await otp(n.phone), { password: PASSWORD }));
    assert.equal(r.status, 201 + 1);
    assert.ok(r.body.challenge && !r.body.token);
    const t = await admin.tenantMembership.findFirstOrThrow({ where: { identityId: n.id, tenantId: { not: A.tenantId } } });
    await done({ tenant: { id: t.tenantId } });
  });

  it("a patient code on a staff number opens the patient app only", async () => {
    const tok = await patientToken(app, A.doctor.phone);
    assert.equal((await call(tok, "GET", "/patient/me")).status, 200);
    for (const url of ["/me", "/patients", "/team", "/auth/sessions", "/auth/profile", "/platform/overview"]) assert.equal((await call(tok, "GET", url)).status, 403, url);
    assert.equal((await call(tok, "POST", "/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW })).status, 403);
  });
});

describe("one-time codes", () => {
  it("open one door even when sent twice at once, and allow five guesses in all", async () => {
    const p = phone();
    const { devCode } = (await post("/patient/otp/request", { phone: p })).body;
    const two = await Promise.all([1, 2, 3].map(() => post("/patient/otp/verify", { phone: p, code: devCode })));
    assert.deepEqual(two.map((x) => x.status).sort(), [200, 401, 401]);
    const q = phone(), right = (await post("/patient/otp/request", { phone: q })).body.devCode as string;
    const guesses = Array.from({ length: 25 }, (_, i) => String(900000 + i)).filter((g) => g !== right);
    await Promise.all(guesses.map((code) => post("/patient/otp/verify", { phone: q, code })));
    assert.equal((await admin.otpChallenge.findFirstOrThrow({ where: { phone: q } })).attempts, 5);
    assert.equal((await post("/patient/otp/verify", { phone: q, code: right })).status, 401);
  });

  it("are limited for whoever asks, and strangers asking for a number do not keep its owner out", async () => {
    const p = phone(), ask = async (ip: string) => { const r = await app.inject({ method: "POST", url: "/patient/otp/request", payload: { phone: p }, remoteAddress: ip }); return { status: r.statusCode, code: r.json().devCode as string | undefined, wait: r.json().retryAfterSeconds as number | undefined }; };
    const open = async (ip: string, code: string) => (await app.inject({ method: "POST", url: "/patient/otp/verify", payload: { phone: p, code }, remoteAddress: ip })).statusCode;
    const home = "10.1.0.1";
    assert.equal(await open(home, (await ask(home)).code!), 200); // the owner has signed in from here before
    // Three from one place, then that place waits; others go on, but not without end.
    for (let i = 0; i < 3; i++) assert.equal((await ask("10.2.0.1")).status, 200);
    assert.equal((await ask("10.2.0.1")).status, 429);
    const strangers: number[] = []; for (let i = 0; i < 30; i++) strangers.push((await ask(`10.3.0.${i}`)).status);
    assert.equal(strangers.filter((s) => s === 200).length, 6 + 1, "ten in all from new places, the first and three others are gone, and then one a minute");
    // The owner, from the place they know.
    const mine = await ask(home); assert.equal(mine.status, 200); assert.equal(await open(home, mine.code!), 200);
    // And from a new place: they wait a minute, not until the strangers stop.
    const away = await ask("10.4.0.1"); assert.equal(away.status, 429); assert.ok(away.wait! <= 60, String(away.wait));
    await admin.$executeRaw`UPDATE platform.auth_throttles SET blocked_until = now() - interval '1 second', window_ends_at = now() - interval '1 second' WHERE key = ${throttleKey("code-turn", "otp", p)}`;
    assert.equal((await ask("10.4.0.1")).status, 200);
    // Whatever the number of places, a day has an end.
    await admin.$executeRaw`UPDATE platform.auth_throttles SET hits = 40 WHERE key = ${throttleKey("code-day", "otp", p)}`;
    await admin.$executeRaw`UPDATE platform.auth_throttles SET blocked_until = now() - interval '1 second', window_ends_at = now() - interval '1 second' WHERE key = ${throttleKey("code-turn", "otp", p)}`;
    assert.equal((await ask("10.5.0.1")).status, 429); assert.equal((await ask("10.5.0.2")).status, 429);
    assert.equal((await ask(home)).status, 200, "never for the place the owner signs in from");
  });
  it("stay good when another one is asked for after them", async () => {
    const p = phone(), first = (await post("/patient/otp/request", { phone: p })).body.devCode as string; await post("/patient/otp/request", { phone: p });
    assert.equal((await post("/patient/otp/verify", { phone: p, code: first })).status, 200);
    assert.equal((await post("/patient/otp/verify", { phone: p, code: first })).status, 401);
  });

  it("come back in the answer only when the development setting asks for them, which production refuses", async () => {
    const opts = { jwtSecret: APP_SECRET, provider, store: testStore, logger: false, rateLimit: false, systemLog: false };
    const plain = await buildApp(appDb, opts);
    assert.deepEqual((await post("/patient/otp/request", { phone: phone() }, plain)).body, { sent: true });
    await plain.close();
    const was = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      await assert.rejects(buildApp(appDb, { ...opts, devCodes: true }), /must not be set in production/);
      assert.throws(() => createProvider({ NODE_ENV: "production" }), /required in production/);
      await assert.rejects(new ConsoleProvider().send({ to: "+910000000000", body: "x", channel: "SMS", template: "OTP", reference: "r" }), /no message provider/);
    } finally { if (was === undefined) delete process.env["NODE_ENV"]; else process.env["NODE_ENV"] = was; }
  });

  it("are not printed by the development provider unless asked for", async () => {
    const lines: string[] = []; const log = console.log; console.log = (s: string) => { lines.push(s); };
    const [env, flag] = [process.env["NODE_ENV"], process.env["AUTH_DEV_CODES"]]; delete process.env["NODE_ENV"]; delete process.env["AUTH_DEV_CODES"];
    try { await new ConsoleProvider().send({ to: "+919876543210", body: "Your Swasthya code is 482913.", channel: "SMS", template: "OTP", reference: "r" }); } finally { console.log = log; if (env !== undefined) process.env["NODE_ENV"] = env; if (flag !== undefined) process.env["AUTH_DEV_CODES"] = flag; }
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes("482913") && !lines[0]!.includes("9876543210"));
  });
});

describe("limits on guessing", () => {
  it("stops one place after repeated wrong passwords, on every server, without shutting the person out elsewhere", async () => {
    const n = await addStaff(A, "NURSE", "Popular Target");
    const second = await makeApp();
    assert.equal((await signIn(n.phone, PASSWORD, "10.0.0.5")).status, 200, "their own desk");
    const tries = await Promise.all(Array.from({ length: 20 }, (_, i) => signIn(n.phone, `wrong password ${i}`, "10.9.9.9", i % 2 ? app : second)));
    assert.equal(tries.filter((t) => t.status === 401).length, 8, "eight answers in all, however the tries are spread");
    assert.equal((await signIn(n.phone, PASSWORD, "10.9.9.9", second)).status, 429, "even the right password waits there");
    for (let i = 0; i < 40; i++) await signIn(n.phone, "wrong again", `10.8.${i}.1`);
    assert.equal((await signIn(n.phone, PASSWORD, "10.7.7.7")).status, 429, "guessing from many places slows down new places");
    assert.equal((await signIn(n.phone, PASSWORD, "10.0.0.5")).status, 200, "the place they always use goes on working");
    const nobody = phone();
    const none = await Promise.all(Array.from({ length: 10 }, () => signIn(nobody, "wrong password", "10.9.9.8")));
    assert.equal(none.filter((t) => t.status === 401).length, 8, "a number with no account behaves the same");
    await second.close();
  });

  it("counts wrong second-step codes across servers", async () => {
    const n = await addStaff(A, "NURSE", "Second Step Target"); await twoStep(await staffToken(app, n.phone));
    const second = await makeApp();
    const { challenge } = (await signIn(n.phone)).body;
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => post("/auth/login/mfa", { challenge, code: String(100000 + i) }, i % 2 ? app : second)));
    assert.deepEqual([got.filter((x) => x.status === 401).length, got.filter((x) => x.status === 429).length], [5, 7]);
    await second.close();
  });

  it("a half-finished sign-in does not outlive a password change", async () => {
    const n = await addStaff(A, "NURSE", "Half Way"); const tok = await staffToken(app, n.phone); const secret = await twoStep(tok);
    const { challenge } = (await signIn(n.phone)).body;
    assert.equal((await call(tok, "POST", "/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW })).status, 200);
    assert.equal((await post("/auth/login/mfa", { challenge, code: totp(secret, currentStep() + 1) })).status, 401);
  });

  it("every way of proving who you are has a limit on the route as well", async () => {
    const strict = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, store: testStore, logger: false, systemLog: false });
    for (const [url, body] of [["/auth/platform/login", { phone: phone(), password: "x" }], ["/auth/login/mfa", { challenge: "x".repeat(30), code: "123456" }], ["/patient/otp/verify", { phone: phone(), code: "123456" }], ["/auth/change-password", {}], ["/auth/password/forgot/confirm", {}], ["/auth/invites/accept", {}], ["/auth/password/link/use", {}]] as const) {
      const seen = new Set<number>();
      for (let i = 0; i < 44 && !seen.has(429); i++) seen.add((await strict.inject({ method: "POST", url, payload: body, remoteAddress: "10.1.1.1" })).statusCode);
      assert.ok(seen.has(429), url);
    }
    let refreshes = 0; for (let i = 0; i < 125; i++) if ((await strict.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: "x" }, remoteAddress: "10.1.1.2" })).statusCode === 429) refreshes++;
    assert.ok(refreshes > 0, "/auth/refresh");
    await strict.close();
  });
});
