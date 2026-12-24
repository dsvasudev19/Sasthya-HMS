import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { currentStep, totp } from "../src/mfa";
import { acceptInvite, addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, PASSWORD, patientToken, provider, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, live: App, A: Fixture, B: Fixture;
let ownerA = "", ownerB = "", adminA = "";
const phones: string[] = [];
const phone = () => { const p = newPhone(); phones.push(p); return p; };

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, on: App = app) => {
  const res = await on.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: res.json() };
};
const post = async (url: string, payload: object, on: App = app) => { const r = await on.inject({ method: "POST", url, payload }); return { status: r.statusCode, body: r.json() }; };
const secretOf = (r: { body: { link: string } }) => r.body.link.split("#")[1]!;
const invite = (token: string, who: object, on: App = app) => call(token, "POST", "/team", { fullName: "Invited Person", roles: ["NURSE"], ...who }, on);
const membersOf = (tenantId: string, identityId: string) => admin.tenantMembership.count({ where: { tenantId, identityId } });
/** What the last message to this number or email said. */
const lastTo = (to: string) => provider.sent.findLast((m) => m.to.endsWith(to))?.body ?? "";
const codeIn = (body: string) => /\b\d{6}\b/.exec(body)![0];

before(async () => {
  app = await makeApp();
  live = await makeApp({ messagingLive: true, devCodes: false });
  A = await makeTenant("inva"); B = await makeTenant("invb");
  for (const f of [A, B]) await admin.tenant.update({ where: { id: f.tenantId }, data: { planCode: "UNLIMITED" } });
  ownerA = await staffToken(app, (await addStaff(A, "OWNER", "Owner A")).phone);
  ownerB = await staffToken(app, (await addStaff(B, "OWNER", "Owner B")).phone);
  adminA = await staffToken(app, (await addStaff(A, "ADMIN", "Admin A")).phone);
});
after(async () => {
  await admin.tenantMembership.deleteMany({ where: { tenantId: { in: [A.tenantId, B.tenantId] } } }); // some people here belong to both
  await cleanupTenant(A); await cleanupTenant(B); await cleanupIdentities(phones);
  await admin.contactCode.deleteMany(); await admin.identity.deleteMany({ where: { email: { endsWith: "@invites.test" } } });
  await app.close(); await live.close(); await admin.$disconnect(); await appDb.$disconnect();
});

describe("joining a hospital", () => {
  it("checks consent before adding a person who already works elsewhere", async () => {
    const nurse = await addStaff(B, "NURSE", "Nurse At B");
    const hash = (await admin.identity.findUniqueOrThrow({ where: { id: nurse.id } })).passwordHash;
    const r = await invite(ownerA, { phone: nurse.phone, fullName: "Our Nurse" });
    assert.equal(r.status, 201);
    assert.equal(await membersOf(A.tenantId, nurse.id), 0, "nothing is joined by being asked");
    assert.equal((await post("/auth/login", { phone: nurse.phone, password: PASSWORD })).body.tenant.id, B.tenantId, "their sign-in still opens only their own hospital");

    // The link by itself is not enough, and never sets a password on an account that exists.
    const taken = await post("/auth/invites/accept", { token: secretOf(r), password: "a brand new secret" });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.code, "SIGN_IN_TO_ACCEPT");
    assert.equal((await post("/auth/invites/join", { token: secretOf(r), phone: nurse.phone, password: "not their password" })).status, 401);
    assert.equal((await admin.identity.findUniqueOrThrow({ where: { id: nurse.id } })).passwordHash, hash);
    assert.equal(await membersOf(A.tenantId, nurse.id), 0);

    const joined = await post("/auth/invites/join", { token: secretOf(r), phone: nurse.phone, password: PASSWORD });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.tenant.id, A.tenantId);
    assert.deepEqual(joined.body.user.roles, ["NURSE"]);
    assert.equal(joined.body.user.name, "Our Nurse", "this hospital's own name for them");
    assert.equal((await admin.identity.findUniqueOrThrow({ where: { id: nurse.id } })).fullName, "Nurse At B", "their account keeps its name");
    assert.equal((await post("/auth/invites/join", { token: secretOf(r), phone: nurse.phone, password: PASSWORD })).status, 410, "a link works once");
  });

  it("answers the same whether or not the person has an account, and says so only for this hospital's own staff", async () => {
    const known = await addStaff(B, "NURSE", "Known Person");
    const a = await invite(ownerA, { phone: known.phone, oneTimePassword: true });
    const b = await invite(ownerA, { phone: phone(), oneTimePassword: true });
    assert.deepEqual([a.status, b.status], [201, 201]);
    const shape = (o: object): unknown => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? shape(v) : typeof v]));
    assert.deepEqual(shape(a.body), shape(b.body));
    assert.deepEqual(Object.keys((await post("/auth/invites/view", { token: secretOf(a) })).body), Object.keys((await post("/auth/invites/view", { token: secretOf(b) })).body), "the page behind the link does not say either");
    assert.equal((await invite(ownerA, { phone: A.doctor.phone })).status, 409, "already in this hospital's own list");
    // The one-time password belongs to the invitation. It opens nothing on an account that exists.
    assert.equal((await post("/auth/login", { phone: known.phone, password: a.body.temporaryPassword })).status, 401);
  });

  it("lets a new person choose their own password from the link", async () => {
    const p = phone();
    const r = await invite(ownerA, { phone: p, email: `new${p}@invites.test`, fullName: "Asha Rao", roles: ["RECEPTIONIST"] });
    const view = await post("/auth/invites/view", { token: secretOf(r) });
    assert.equal(view.body.hospital, "Test inva");
    assert.ok(!JSON.stringify(view.body).includes(p), "the page shows only the end of the number");
    for (const [password, why] of [["short", "length"], ["Password123", "common"], [p, "their own number"]] as const) assert.equal((await post("/auth/invites/accept", { token: secretOf(r), password })).status, 400, why);
    const ok = await acceptInvite(app, r.body, "green table lamp");
    assert.equal((await call(ok.token, "GET", "/me")).body.user.name, "Asha Rao");
    assert.equal((await call(ok.token, "GET", "/me")).body.mustChangePassword, false);
    assert.equal((await post("/auth/login", { email: `new${p}@invites.test`, password: "green table lamp" })).status, 200);
    assert.equal((await post("/auth/invites/accept", { token: secretOf(r), password: "green table lamp" })).status, 410);
    assert.ok(((await call(ownerA, "GET", "/audit?action=access.invite")).body.rows as { action: string }[]).some((x) => x.action === "access.invite.accept"));
  });

  it("asks for the second step before someone who uses one can join", async () => {
    const doc = await addStaff(B, "DOCTOR", "Dr Two Step");
    const tok = await staffToken(app, doc.phone);
    const { secret } = (await call(tok, "POST", "/auth/mfa/setup")).body;
    assert.equal((await call(tok, "POST", "/auth/mfa/enable", { code: totp(secret, currentStep()) })).status, 200);
    const r = await invite(ownerA, { phone: doc.phone, roles: ["DOCTOR"] });
    const first = await post("/auth/invites/join", { token: secretOf(r), phone: doc.phone, password: PASSWORD });
    assert.equal(first.status, 202);
    assert.equal(first.body.token, undefined);
    assert.equal(await membersOf(A.tenantId, doc.id), 0);
    const done = await post("/auth/login/mfa", { challenge: first.body.challenge, code: totp(secret, currentStep() + 1) });
    assert.equal(done.status, 200);
    assert.equal(done.body.tenant.id, A.tenantId);
    assert.equal(await membersOf(A.tenantId, doc.id), 1);
  });

  it("is only for the person who was asked", async () => {
    const other = await addStaff(B, "NURSE", "Somebody Else");
    const r = await invite(ownerA, { phone: phone() });
    const no = await post("/auth/invites/join", { token: secretOf(r), phone: other.phone, password: PASSWORD });
    assert.equal(no.status, 403);
    assert.equal(no.body.code, "NOT_FOR_YOU");
    assert.equal(await membersOf(A.tenantId, other.id), 0);
  });

  it("two people accepting at once: one joins", async () => {
    const r = await invite(ownerA, { phone: phone() });
    const both = await Promise.all([1, 2].map(() => post("/auth/invites/accept", { token: secretOf(r), password: "green table lamp" })));
    assert.deepEqual(both.map((x) => x.status).sort(), [201, 410]);
  });

  it("replaces, renews and cancels links, and they run out", async () => {
    const p = phone();
    const one = await invite(ownerA, { phone: p }), two = await invite(ownerA, { phone: p });
    assert.equal((await post("/auth/invites/view", { token: secretOf(one) })).status, 410, "asking again replaces the first link");
    const three = await call(ownerA, "POST", `/team/invites/${two.body.invite.id}/renew`, {});
    assert.equal((await post("/auth/invites/view", { token: secretOf(two) })).status, 410);
    assert.equal((await post("/auth/invites/view", { token: secretOf(three) })).status, 200);
    await admin.staffInvite.update({ where: { id: two.body.invite.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await post("/auth/invites/accept", { token: secretOf(three), password: "green table lamp" })).status, 410, "run out");
    const again = await call(ownerA, "POST", `/team/invites/${two.body.invite.id}/renew`, {});
    assert.equal((await call(ownerA, "DELETE", `/team/invites/${two.body.invite.id}`)).status, 200);
    assert.equal((await post("/auth/invites/accept", { token: secretOf(again), password: "green table lamp" })).status, 410, "cancelled");
    assert.equal((await call(ownerA, "POST", `/team/invites/${two.body.invite.id}/renew`, {})).status, 404);
  });

  it("keeps to the inviter's own access and hospital", async () => {
    assert.equal((await invite(adminA, { phone: phone(), roles: ["OWNER"] })).status, 403);
    const owner = await invite(ownerA, { phone: phone(), roles: ["OWNER"] });
    assert.equal(owner.status, 201, "an owner can ask a second owner");
    assert.equal((await call(adminA, "POST", `/team/invites/${owner.body.invite.id}/renew`, {})).status, 403, "an admin cannot take hold of an owner's link");
    assert.equal((await call(adminA, "DELETE", `/team/invites/${owner.body.invite.id}`)).status, 403);
    assert.equal((await call(ownerB, "POST", `/team/invites/${owner.body.invite.id}/renew`, {})).status, 404, "another hospital's invitation");
    assert.ok(!(await call(ownerB, "GET", "/team")).body.invites.some((i: { id: string }) => i.id === owner.body.invite.id));
    assert.equal((await call(await staffToken(app, A.doctor.phone), "POST", "/team", { phone: phone(), fullName: "No Right", roles: ["NURSE"] })).status, 403);
    assert.equal((await invite(ownerA, { phone: phone(), branchIds: ["00000000-0000-7000-8000-000000000000"] })).status, 404);
  });

  it("counts open invitations as seats and gives them back", async () => {
    const S = await makeTenant("seat"); // two people already
    await admin.tenantLimits.create({ data: { tenantId: S.tenantId, maxSeats: 4, updatedBy: S.doctor.id } });
    const own = await addStaff(S, "OWNER", "Seat Owner"), tok = await staffToken(app, own.phone);
    const last = await invite(tok, { phone: phone() });
    assert.equal(last.status, 201);
    assert.deepEqual((await call(tok, "GET", "/team")).body.seats, { members: 3, invited: 1, used: 4, limit: 4 });
    assert.equal((await invite(tok, { phone: phone() })).status, 402, "the open invitation holds the last one");
    await call(tok, "DELETE", `/team/invites/${last.body.invite.id}`);
    const next = await invite(tok, { phone: phone() });
    assert.equal(next.status, 201);
    await admin.tenantLimits.update({ where: { tenantId: S.tenantId }, data: { maxSeats: 3 } });
    const { clearTenantCache } = await import("../src/gates"); clearTenantCache();
    const late = next.body.invite.phone as string;
    assert.equal((await post("/auth/invites/accept", { token: secretOf(next), password: "green table lamp" })).status, 409, "the plan shrank meanwhile");
    assert.equal(await admin.identity.count({ where: { phone: late } }), 0, "and no half-made account is left behind");
    await cleanupTenant(S);
  });

  it("goes with the person who sent it when they leave", async () => {
    const lead = await addStaff(A, "ADMIN", "Leaving Admin");
    const r = await invite(await staffToken(app, lead.phone), { phone: phone() });
    await call(ownerA, "DELETE", `/team/${lead.id}`);
    assert.equal((await post("/auth/invites/view", { token: secretOf(r) })).status, 410);
  });
});

describe("where messages work", () => {
  it("sends the link, needs a code from the invited number, and links only what was proven", async () => {
    const p = phone(), mail = `both${p}@invites.test`;
    const r = await invite(ownerA, { phone: p, email: mail, oneTimePassword: true }, live);
    assert.equal(r.body.temporaryPassword, undefined, "no password to pass around when a message reaches them");
    assert.equal(r.body.delivery.sent, true);
    assert.ok(lastTo(p).includes(r.body.link), "the link went to the person");
    const token = secretOf(r);
    assert.deepEqual((await post("/auth/invites/view", { token }, live)).body.codeTo.map((c: { channel: string }) => c.channel), ["PHONE", "EMAIL"]);
    assert.equal((await post("/auth/invites/accept", { token, password: "green table lamp" }, live)).status, 401, "holding the link is not enough");
    const sent = await post("/auth/invites/code", { token, channel: "PHONE" }, live);
    assert.deepEqual(sent.body, { sent: true }, "the code is never in the answer");
    assert.equal((await post("/auth/invites/accept", { token, password: "green table lamp", channel: "EMAIL", code: codeIn(lastTo(p)) }, live)).status, 401, "a code for the phone does not prove the email");
    const ok = await post("/auth/invites/accept", { token, password: "green table lamp", channel: "PHONE", code: codeIn(lastTo(p)) }, live);
    assert.equal(ok.status, 201);
    const who = await admin.identity.findUniqueOrThrow({ where: { id: ok.body.user.id } });
    assert.deepEqual([who.phone, who.email], [p, null]);
  });

  it("a patient-app user keeps one account and adds a password only after showing the number is theirs", async () => {
    const p = phone();
    await patientToken(app, p);
    const before = await admin.identity.findUniqueOrThrow({ where: { phone: p } });
    const silent = await invite(ownerA, { phone: p });
    assert.equal((await post("/auth/invites/accept", { token: secretOf(silent), password: "green table lamp" })).status, 409, "without a code the link cannot touch it");
    assert.equal((await admin.identity.findUniqueOrThrow({ where: { phone: p } })).passwordHash, null);
    const r = await invite(ownerA, { phone: p }, live);
    await post("/auth/invites/code", { token: secretOf(r), channel: "PHONE" }, live);
    const ok = await post("/auth/invites/accept", { token: secretOf(r), password: "green table lamp", channel: "PHONE", code: codeIn(lastTo(p)) }, live);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.user.id, before.id);
  });
});

describe("what a hospital may change about a person", () => {
  it("only its own name for them; how they sign in belongs to them", async () => {
    const shared = await addStaff(A, "NURSE", "Real Name");
    await admin.tenantMembership.create({ data: { tenantId: B.tenantId, identityId: shared.id, role: "NURSE" } });
    assert.equal((await call(ownerA, "PATCH", `/team/${shared.id}`, { phone: newPhone() })).status, 403);
    assert.equal((await call(ownerA, "PATCH", `/team/${shared.id}`, { email: "someone@invites.test" })).status, 403);
    assert.equal((await call(ownerA, "PATCH", `/team/${shared.id}`, { fullName: "Name At A", phone: shared.phone })).status, 200);
    const name = async (t: string) => ((await call(t, "GET", "/team")).body.members as { identityId: string; name: string }[]).find((m) => m.identityId === shared.id)!.name;
    assert.deepEqual([await name(ownerA), await name(ownerB)], ["Name At A", "Real Name"]);
    const ownerId = (await admin.tenantMembership.findFirstOrThrow({ where: { tenantId: A.tenantId, role: "OWNER" } })).identityId;
    assert.equal((await call(adminA, "PATCH", `/team/${ownerId}`, { fullName: "Renamed" })).status, 403, "not an owner, by an admin");
  });
});
