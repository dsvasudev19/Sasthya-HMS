import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

/**
 * The routes that have no staff permission on them: the patient app, the operator's console, and what anyone may call. Each is knocked on by the wrong
 * people. A new route has to be put in one of the lists here, so that somebody has thought about who may open it.
 */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
const tokens: Record<"patient" | "owner", string> = { patient: "", owner: "" };
const phone = newPhone(), theirs = newPhone();
let own = "", other = "", hidden = "", hiddenVisit = "", hiddenBill = "";
before(async () => {
  app = await makeApp(); T = await makeTenant("doors"); O = await makeTenant("doors2");
  tokens.owner = await staffToken(app, (await addStaff(T, "OWNER", "Door Owner")).phone);
  const there = await staffToken(app, (await addStaff(O, "OWNER", "Other Owner")).phone);
  const make = async (token: string, url: string, payload: object) => { const r = await app.inject({ method: "POST", url, headers: auth(token), payload }); assert.ok(r.statusCode < 300, `${url} ${r.body}`); return r.json().id as string; };
  own = await make(tokens.owner, "/patients", { fullName: "Door Patient", phone });
  // Someone else in the same hospital, and someone in a hospital the patient has never been to.
  other = await make(tokens.owner, "/patients", { fullName: "Next Door", phone: theirs });
  hidden = await make(tokens.owner, "/appointments", { patientId: other, scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  const far = await make(there, "/patients", { fullName: "Far Away", phone: newPhone() });
  hiddenVisit = await make(there, "/appointments", { patientId: far, scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
  hiddenBill = await make(tokens.owner, "/invoices", { patientId: other, lines: [{ description: "Dressing", unitPaise: 100 }] });
  tokens.patient = await patientToken(app, phone);
  const joined = await app.inject({ method: "POST", url: `/patient/hospitals/${T.tenantId}/join`, headers: auth(tokens.patient), payload: { patientId: own } });
  assert.ok(joined.statusCode < 300, joined.body);
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const PUBLIC = [
  "GET /health", "GET /ready", "GET /public/", "POST /public/", "GET /dl/", "POST /auth/", "GET /auth/", "POST /webhooks/", "GET /webhooks/", "POST /signup", "POST /patient/otp/", "POST /patient/google", "POST /patient/sign-out", // each has its own proof: a code, a signature, a long random link
];
/** For whoever is signed in, about their own phone and their own sessions. */
const OWN_SESSION = ["DELETE /auth/sessions/:id", "DELETE /push-tokens", "POST /push-tokens"];
const isPublic = (r: string) => PUBLIC.some((p) => r === p || (p.endsWith("/") && r.startsWith(p)));
const real = () => app.routeCare.filter((r) => !r.needs.length).map((r) => ({ route: `${r.method} ${r.url}`, method: r.method, url: r.url }));
const knock = async (method: string, url: string, token?: string, payload?: object) => app.inject({ method: method as "GET", url: url.replace(/:(\w+)/g, () => randomUUID()), headers: token ? auth(token) : {}, ...(method === "GET" ? {} : { payload: payload ?? {} }) });

describe("doors without a staff permission on them", () => {
  it("belong to the patient app, the operator or everyone, and nothing else", () => {
    assert.deepEqual(real().filter((r) => !isPublic(r.route) && !r.url.startsWith("/patient/") && !r.url.startsWith("/platform/")).map((r) => r.route).sort(), OWN_SESSION);
  });
  it("the patient app and the operator's console turn away whoever is not signed in to them", async () => {
    const wrong: string[] = [];
    for (const r of real()) {
      if (isPublic(r.route)) continue;
      if ((await knock(r.method, r.url)).statusCode !== 401) wrong.push(`no sign-in: ${r.route}`);
      if (OWN_SESSION.includes(r.route)) continue;
      const s = (await knock(r.method, r.url, tokens.owner)).statusCode; if (![401, 403].includes(s)) wrong.push(`hospital's owner: ${r.route} ${s}`);
      if (r.url.startsWith("/platform/")) { const p = (await knock(r.method, r.url, tokens.patient)).statusCode; if (![401, 403].includes(p)) wrong.push(`patient: ${r.route} ${p}`); }
    }
    assert.deepEqual(wrong, []);
  });
  it("a patient finds nothing by naming somebody else's visit, bill or record, here or elsewhere", async () => {
    const wrong: string[] = [];
    const ids = [hidden, hiddenVisit, hiddenBill, other];
    for (const r of real().filter((x) => x.url.startsWith("/patient/") && x.url.includes(":"))) {
      for (const tenant of [T.tenantId, O.tenantId]) for (const id of ids) {
        const url = r.url.replace(":tenantId", tenant).replace(/:(?!tenantId)\w+/g, id);
        const s = await app.inject({ method: r.method as "GET", url, headers: auth(tokens.patient), ...(r.method === "GET" ? {} : { payload: { scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), patientId: other, reason: "Changed my mind" } }) });
        // 400: the form was refused before anyone looked; 503: no payment gateway in this test.
        if (r.url.endsWith("/join") && s.statusCode === 201 && s.json().patientId === own) continue; // joined already, as themselves
        if (s.statusCode < 400 && s.body !== "[]") wrong.push(`${r.route} ${url} ${s.statusCode} ${s.body.slice(0, 120)}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.equal((await app.inject({ method: "POST", url: "/patient/appointments", headers: auth(tokens.patient), payload: { tenantId: T.tenantId, patientId: other, scheduledAt: new Date(Date.now() + 86_400_000).toISOString() } })).statusCode, 403);
  });
});
