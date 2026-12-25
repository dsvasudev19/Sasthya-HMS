import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { withTenant, type TenantTx } from "@hms/db";
import { admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, H: Fixture, tok: string, other: string, patientId: string, consultationId: string, itemId: string;
const inTenant = <T>(t: Fixture, fn: (tx: TenantTx) => Promise<T>) => withTenant(appDb, t.tenantId, fn);
const phone = newPhone(), stranger = newPhone(), CLIENT = "test-client.apps.googleusercontent.com";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const realFetch = globalThis.fetch;
const google = (over: object = {}) => {
  const part = (x: object) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT, sub: "google-person-1", exp: Math.floor(Date.now() / 1000) + 600, ...over })}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
};

before(async () => {
  process.env["GOOGLE_CLIENT_IDS"] = CLIENT;
  globalThis.fetch = (async (url: string | URL, o?: RequestInit) => (String(url).includes("googleapis.com/oauth2/v3/certs") ? Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }) : realFetch(url, o))) as typeof fetch;
  app = await makeApp();
  H = await makeTenant("ph");
  await admin.tenant.update({ where: { id: H.tenantId }, data: { planCode: "UNLIMITED" } });
  tok = await patientToken(app, phone); other = await patientToken(app, stranger);
  patientId = (await app.inject({ method: "POST", url: `/patient/hospitals/${H.tenantId}/join`, headers: auth(tok), payload: { fullName: "Order Person" } })).json().patientId;
  await app.inject({ method: "POST", url: `/patient/hospitals/${H.tenantId}/join`, headers: auth(other), payload: { fullName: "Other Person" } });
  await inTenant(H, async (tx) => {
    const branch = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
    const a = await tx.appointment.create({ data: { tenantId: H.tenantId, branchId: branch.id, patientId, doctorId: H.doctor.id, scheduledAt: new Date(), channel: "IN_PERSON" } });
    const c = await tx.consultation.create({ data: { tenantId: H.tenantId, appointmentId: a.id, patientId, doctorId: H.doctor.id, completedAt: new Date(), items: { create: [{ name: "Paracetamol 500", dose: "1 tablet" }] } }, include: { items: true } });
    consultationId = c.id; itemId = c.items[0]!.id;
  });
});
after(async () => {
  globalThis.fetch = realFetch;
  await cleanupTenant(H);
  await cleanupIdentities([phone, stranger]);
  await app.close(); await admin.$disconnect(); await appDb.$disconnect();
});

describe("medicine orders from the patient app", () => {
  const order = (token: string) => app.inject({ method: "POST", url: `/patient/pharmacy-orders/${H.tenantId}`, headers: auth(token), payload: { consultationId, itemIds: [itemId] } });

  it("takes an order only from the person's own prescription, and only once", async () => {
    assert.equal((await order(other)).statusCode, 404);
    assert.equal((await order(tok)).statusCode, 201);
    assert.equal((await order(tok)).statusCode, 409);
    const mine = (await app.inject({ method: "GET", url: "/patient/pharmacy-orders", headers: auth(tok) })).json() as { status: string; items: { name: string }[] }[];
    assert.deepEqual(mine.map((o) => [o.status, o.items[0]!.name]), [["REQUESTED", "Paracetamol 500"]]);
    assert.deepEqual((await app.inject({ method: "GET", url: "/patient/pharmacy-orders", headers: auth(other) })).json(), []);
  });

  it("lets the pharmacy answer it, and needs a reason to say no", async () => {
    await inTenant(H, (tx) => tx.pharmacyOrder.findFirstOrThrow()).then(async (o) => {
      const boss = await staffToken(app, H.receptionist.phone);
      const denied = await app.inject({ method: "POST", url: `/pharmacy/patient-orders/${o.id}`, headers: auth(boss), payload: { status: "READY" } });
      assert.equal(denied.statusCode, 403, "the desk does not dispense");
      await admin.tenantMembership.updateMany({ where: { tenantId: H.tenantId, identityId: H.receptionist.id }, data: { role: "OWNER" } });
      const owner = await staffToken(app, H.receptionist.phone);
      const act = (payload: object) => app.inject({ method: "POST", url: `/pharmacy/patient-orders/${o.id}`, headers: auth(owner), payload });
      assert.equal((await act({ status: "DECLINED" })).statusCode, 400);
      assert.equal((await act({ status: "COLLECTED" })).statusCode, 409, "nothing is collected before it is ready");
      assert.equal((await act({ status: "READY" })).statusCode, 200);
      const list = (await app.inject({ method: "GET", url: "/pharmacy/patient-orders?page=1&q=Order", headers: auth(owner) })).json() as { total: number; rows: { status: string }[] };
      assert.equal(list.total, 1); assert.equal(list.rows[0]!.status, "READY");
    });
  });

  it("shows stays to their own patient only", async () => {
    await inTenant(H, async (tx) => {
      const branch = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
      await tx.admission.create({ data: { tenantId: H.tenantId, branchId: branch.id, patientId, admissionNo: "IP-1", doctorId: H.doctor.id, reason: "Fever", createdBy: H.doctor.id } });
    });
    const mine = (await app.inject({ method: "GET", url: "/patient/admissions", headers: auth(tok) })).json() as { id: string; admissionNo: string; summary: unknown }[];
    assert.deepEqual(mine.map((a) => [a.admissionNo, a.summary]), [["IP-1", null]]);
    assert.deepEqual((await app.inject({ method: "GET", url: "/patient/admissions", headers: auth(other) })).json(), []);
    const link = (t: string, what: string) => app.inject({ method: "POST", url: `/patient/${what}/${H.tenantId}/${mine[0]!.id}/link`, headers: auth(t) });
    assert.equal((await link(tok, "stay-bills")).statusCode, 200);
    assert.equal((await link(other, "stay-bills")).statusCode, 404);
    assert.equal((await link(tok, "discharge-summaries")).statusCode, 404, "not discharged yet");
  });
});

describe("Google sign-in", () => {
  const signIn = (idToken: string) => app.inject({ method: "POST", url: "/patient/google", payload: { idToken } });
  it("opens nothing until the account was connected by someone signed in with their number", async () => {
    assert.equal((await signIn(google())).json().code, "NOT_LINKED");
    assert.equal((await app.inject({ method: "PUT", url: "/patient/google", headers: auth(tok), payload: { idToken: google() } })).statusCode, 200);
    const r = await signIn(google());
    assert.equal(r.statusCode, 200); assert.equal(r.json().identity.phone, phone);
    assert.equal((await app.inject({ method: "PUT", url: "/patient/google", headers: auth(other), payload: { idToken: google() } })).statusCode, 409);
  });
  it("refuses a token for another app, an expired one and a forged one", async () => {
    for (const bad of [google({ aud: "someone-else" }), google({ exp: 1 }), google({ iss: "https://evil.example" }), `${google().slice(0, -8)}AAAAAAAA`]) assert.equal((await signIn(bad)).statusCode, 401);
  });
});
