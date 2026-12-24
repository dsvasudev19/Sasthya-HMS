import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID, type JsonWebKey, type KeyObject } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { withTenant } from "@hms/db";
import { buildFhirDocumentBundle, type FhirVisit } from "../src/abdm/fhir";
import { isFromGateway, type AbdmGateway, type DiscoveryResult } from "../src/abdm/gateway";
import { sameName } from "../src/routes/abdmGateway";
import { seal, unseal } from "../src/sealed";
import { addStaff, admin, appDb, APP_SECRET, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
const caller = (app: App) => async (token: string | null, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, headers: Record<string, string> = {}) => {
  const r = await app.inject({ method, url, payload, headers: { ...(token ? auth(token) : {}), ...headers } });
  return { status: r.statusCode, body: r.body ? r.json() : null, raw: r.body, headers: r.headers };
};
const audits = (tenantId: string, action: string) => withTenant(admin, tenantId, (tx) => tx.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } }));
const abha = () => String(Math.floor(10_000_000_000_000 + Math.random() * 89_999_999_999_999));

/** The connection is switched on for one hospital at a time by the operator. */
const connect = (t: Fixture) => admin.tenantFeatureOverride.create({ data: { tenantId: t.tenantId, feature: "abdm", enabled: true, setBy: t.doctor.id } });

describe("ABHA capture", () => {
  let app: App, call: ReturnType<typeof caller>, f: Fixture, desk: string, doc: string, pharm: string, p1: string, p2: string;
  before(async () => {
    app = await makeApp(); call = caller(app); f = await makeTenant("abha");
    desk = await staffToken(app, f.receptionist.phone); doc = await staffToken(app, f.doctor.phone);
    pharm = await staffToken(app, (await addStaff(f, "PHARMACIST", "Pharma")).phone);
    p1 = (await call(desk, "POST", "/patients", { fullName: "Asha Rao" })).body.id; p2 = (await call(desk, "POST", "/patients", { fullName: "Vikram Nair" })).body.id;
  });
  after(async () => { await cleanupTenant(f); await app.close(); });

  it("has no way to create or confirm an ABHA here", async () => {
    for (const url of ["/abdm/abha/generate-otp", "/abdm/abha/verify-otp", `/patients/${p1}/abha/link`]) assert.equal((await call(desk, "POST", url, { identifier: "9876543210", txnId: "TXN-1", otp: "123456", abhaNumber: abha() })).status, 404, url);
  });

  it("records who captured a number and when, always as unverified, whatever the caller claims", async () => {
    const n = abha();
    const r = await call(desk, "PUT", `/patients/${p1}/abha`, { abhaNumber: `${n.slice(0, 2)}-${n.slice(2, 6)} ${n.slice(6, 10)}-${n.slice(10)}`, abhaAddress: "Asha.Rao@abdm", abhaStatus: "VERIFIED" });
    assert.equal(r.status, 200);
    assert.equal(r.body.abhaNumber, n); assert.equal(r.body.abhaAddress, "asha.rao@abdm"); assert.equal(r.body.abhaStatus, "UNVERIFIED");
    const row = await withTenant(admin, f.tenantId, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p1 } }));
    assert.equal(row.abhaCapturedBy, f.receptionist.id);
    assert.ok(Date.now() - row.abhaCapturedAt!.getTime() < 60_000);
    assert.equal(await withTenant(admin, f.tenantId, (tx) => tx.abdmCareContext.count()), 0, "nothing is marked as linked");
    const [log] = await audits(f.tenantId, "abha.record");
    assert.equal(log!.actorIdentityId, f.receptionist.id);
    assert.ok(!JSON.stringify(log!.meta).includes(n), "the audit keeps only the last four digits");
  });

  it("gives the clinical profile the same provenance, and leaves an unchanged number alone", async () => {
    const was = await withTenant(admin, f.tenantId, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p1 } }));
    const same = await call(doc, "PUT", `/patients/${p1}/clinical-profile`, { allergies: ["Penicillin"], abhaNumber: was.abhaNumber, abhaAddress: was.abhaAddress });
    assert.equal(same.status, 200);
    const kept = await withTenant(admin, f.tenantId, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p1 } }));
    assert.equal(kept.abhaCapturedBy, f.receptionist.id); assert.deepEqual(kept.abhaCapturedAt, was.abhaCapturedAt); assert.deepEqual(kept.allergies, ["Penicillin"]);
    const other = await call(doc, "PUT", `/patients/${p1}/clinical-profile`, { abhaNumber: abha() });
    assert.equal(other.body.abhaStatus, "UNVERIFIED");
    const now = await withTenant(admin, f.tenantId, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p1 } }));
    assert.equal(now.abhaCapturedBy, f.doctor.id, "the person who changed it is on record");
    assert.equal((await call(doc, "GET", `/patients/${p1}/history`)).body.patient.abhaStatus, "UNVERIFIED");
  });

  it("refuses bad shapes, the wrong role, nobody, and another patient's number, also at the same moment", async () => {
    assert.equal((await call(desk, "PUT", `/patients/${p1}/abha`, { abhaNumber: "123" })).status, 400);
    assert.equal((await call(pharm, "PUT", `/patients/${p1}/abha`, { abhaNumber: abha() })).status, 403);
    assert.equal((await call(null, "PUT", `/patients/${p1}/abha`, { abhaNumber: abha() })).status, 401);
    const n = abha();
    const both = await Promise.all([p1, p2].map((p) => call(desk, "PUT", `/patients/${p}/abha`, { abhaNumber: n })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  it("removes an ABHA with its provenance, and hides patients of other hospitals", async () => {
    const r = await call(desk, "DELETE", `/patients/${p1}/abha`);
    assert.equal(r.status, 200);
    const row = await withTenant(admin, f.tenantId, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p1 } }));
    assert.deepEqual([row.abhaNumber, row.abhaAddress, row.abhaStatus, row.abhaCapturedBy, row.abhaCapturedAt], [null, null, null, null, null]);
    assert.equal((await audits(f.tenantId, "abha.remove")).length, 1);
    const g = await makeTenant("abha-other");
    try { assert.equal((await call(await staffToken(app, g.receptionist.phone), "PUT", `/patients/${p1}/abha`, { abhaNumber: abha() })).status, 404); } finally { await cleanupTenant(g); }
  });

  it("the database refuses an ABHA without a status and a status without an ABHA", async () => {
    await assert.rejects(withTenant(appDb, f.tenantId, (tx) => tx.patient.update({ where: { id: p1 }, data: { abhaNumber: abha() } })));
    await assert.rejects(withTenant(appDb, f.tenantId, (tx) => tx.patient.update({ where: { id: p1 }, data: { abhaStatus: "VERIFIED" } })));
  });
});

describe("ABDM settings", () => {
  let app: App, call: ReturnType<typeof caller>, f: Fixture, owner: string, doc: string;
  const secretText = "a-client-secret-for-tests";
  const stored = () => withTenant(admin, f.tenantId, (tx) => tx.abdmFacilityConfig.findUniqueOrThrow({ where: { tenantId: f.tenantId } }));
  before(async () => { app = await makeApp(); call = caller(app); f = await makeTenant("abdmset"); await connect(f); owner = await staffToken(app, (await addStaff(f, "OWNER", "Owner")).phone); doc = await staffToken(app, f.doctor.phone); });
  after(async () => { await cleanupTenant(f); await app.close(); });

  it("stores the client secret sealed and never returns it", async () => {
    assert.equal((await call(owner, "GET", "/abdm/facility-config")).body.clientSecretSet, false);
    const put = await call(owner, "PUT", "/abdm/facility-config", { hfrFacilityId: "IN2910009999", hipId: "TEST-HIP", clientId: "TEST_CLIENT", clientSecret: secretText });
    assert.equal(put.status, 200); assert.equal(put.body.clientSecretSet, true);
    const get = await call(owner, "GET", "/abdm/facility-config");
    for (const raw of [put.raw, get.raw]) assert.ok(!raw.includes(secretText) && !/clientSecret"|clientSecretEnc/.test(raw));
    const row = await stored();
    assert.ok(!JSON.stringify(row).includes(secretText));
    assert.equal(unseal(APP_SECRET, "abdm-client-secret", row.clientSecretEnc!), secretText);
    const [log] = await audits(f.tenantId, "abdm.settings");
    assert.deepEqual(log!.meta, { changed: ["hfrFacilityId", "hipId", "clientId"], clientSecret: "set" });
  });

  it("keeps the secret when it is not sent, and forgets it on null", async () => {
    await call(owner, "PUT", "/abdm/facility-config", { facilityName: "Renamed" });
    assert.equal(unseal(APP_SECRET, "abdm-client-secret", (await stored()).clientSecretEnc!), secretText);
    assert.equal((await call(owner, "PUT", "/abdm/facility-config", { clientSecret: null })).body.clientSecretSet, false);
    assert.equal((await stored()).clientSecretEnc, null);
  });

  it("cannot be switched on without a gateway, and is closed to other roles", async () => {
    assert.equal((await call(owner, "PUT", "/abdm/facility-config", { active: true })).status, 409);
    const v = (await call(owner, "GET", "/abdm/facility-config")).body;
    assert.equal(v.active, false); assert.equal(v.gatewayAvailable, false);
    assert.equal((await call(doc, "GET", "/abdm/facility-config")).status, 403);
    assert.equal((await call(doc, "PUT", "/abdm/facility-config", { hipId: "X" })).status, 403);
    assert.equal((await call(null, "GET", "/abdm/facility-config")).status, 401);
  });

  it("a value sealed for one purpose cannot be opened as another", () => {
    assert.throws(() => unseal(APP_SECRET, "mfa-secret", seal(APP_SECRET, "abdm-client-secret", "x")));
  });
});

// ── the gateway, played by a local key pair ──
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-key", ISS = "https://gateway.test/issuer";
const token = (claims: object = {}, o: { header?: object; key?: KeyObject } = {}) => {
  const s = Math.floor(Date.now() / 1000), body = `${b64({ alg: "RS256", typ: "JWT", kid: KID, ...o.header })}.${b64({ iss: ISS, azp: "gateway", iat: s, exp: s + 300, ...claims })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(o.key ?? privateKey).toString("base64url")}`;
};
const makeGateway = () => {
  const sent: { hipId: string; result: DiscoveryResult }[] = [];
  const gateway: AbdmGateway = { name: "test", issuer: ISS, caller: { claim: "azp", value: "gateway" }, signingKeys: async () => [{ ...(publicKey.export({ format: "jwk" }) as JsonWebKey), kid: KID, use: "sig" }], sendDiscoveryResult: async (hipId, result) => { sent.push({ hipId, result }); } };
  return { gateway, sent };
};

describe("gateway tokens", () => {
  const { gateway } = makeGateway();
  const ok = (t?: string) => isFromGateway(gateway, t && `Bearer ${t}`);
  const s = Math.floor(Date.now() / 1000);
  it("accepts the gateway's own token", async () => assert.equal(await ok(token()), true));
  it("refuses everything else", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const [h, p, sig] = token().split(".") as [string, string, string];
    const cases: Record<string, string | undefined> = {
      "no token": undefined, "not a token": "abc", "no signature": `${h}.${p}.`, "unsigned algorithm": `${b64({ alg: "none", kid: KID })}.${p}.${sig}`,
      "another algorithm": token({}, { header: { alg: "HS256" } }), "signed by another key": token({}, { key: other }), "unknown key id": token({}, { header: { kid: "other" } }),
      "changed after signing": `${h}.${b64({ iss: ISS, azp: "gateway", exp: s + 9999 })}.${sig}`, "expired": token({ exp: s - 1 }), "no expiry": token({ exp: undefined }), "not valid yet": token({ nbf: s + 600 }), "issued in the future": token({ iat: s + 600 }),
      "another issuer": token({ iss: "https://elsewhere.test" }), "another member of the network": token({ azp: "some-hospital" }), "no caller": token({ azp: undefined }),
    };
    for (const [name, t] of Object.entries(cases)) assert.equal(await ok(t), false, name);
  });
});

describe("matching a name", () => {
  it("allows order, initials and a missing part, and nothing looser", () => {
    for (const [a, b] of [["Rohan Sharma", "rohan sharma"], ["Rohan Sharma", "Sharma Rohan"], ["R Sharma", "Rohan Sharma"], ["Rohan", "Rohan Sharma"], ["Mr. Rohan Sharma", "Rohan K Sharma"]] as const) assert.ok(sameName(a, b), `${a} / ${b}`);
    for (const [a, b] of [["Rohan Sharma", "Priya Sharma"], ["R S", "Rohan Sharma"], ["Rohan Sharma", ""], ["Rohan Sharma", "Rohini Sharma"], ["Rohan Rohan", "Rohan Sharma"]] as const) assert.ok(!sameName(a, b), `${a} / ${b}`);
  });
});

describe("care-context discovery", () => {
  const { gateway, sent } = makeGateway();
  const URL = "/abdm/v0.5/care-contexts/discover", HIP = `HIP-${randomUUID().slice(0, 8)}`, phone = newPhone();
  let app: App, call: ReturnType<typeof caller>, f: Fixture, g: Fixture, desk: string, owner: string, ownerG: string, patient: { id: string; patientNo: string }, visitId: string;
  const ask = (o: { patient?: object; body?: object; bearer?: string | null; hip?: string; headers?: Record<string, string> } = {}) =>
    call(o.bearer === undefined ? token() : o.bearer, "POST", URL, {
      requestId: randomUUID(), transactionId: randomUUID(), timestamp: new Date().toISOString(),
      patient: { id: "someone@sbx", verifiedIdentifiers: [{ type: "MOBILE", value: `+91${phone}` }], unverifiedIdentifiers: [], name: "Rohan Sharma", gender: "M", yearOfBirth: 1992, ...o.patient }, ...o.body,
    }, { "x-hip-id": o.hip ?? HIP, ...o.headers });
  before(async () => {
    app = await makeApp({ abdm: gateway }); call = caller(app); f = await makeTenant("disc"); g = await makeTenant("disc-b"); await connect(f); await connect(g);
    desk = await staffToken(app, f.receptionist.phone); owner = await staffToken(app, (await addStaff(f, "OWNER", "Owner F")).phone); ownerG = await staffToken(app, (await addStaff(g, "OWNER", "Owner G")).phone);
    patient = (await call(desk, "POST", "/patients", { fullName: "Rohan Sharma", gender: "MALE", dateOfBirth: "1992-06-15", phone })).body;
    // The same family phone, and the same person known to another hospital.
    await call(desk, "POST", "/patients", { fullName: "Priya Sharma", gender: "FEMALE", dateOfBirth: "1994-01-20", phone });
    await call(await staffToken(app, g.receptionist.phone), "POST", "/patients", { fullName: "Rohan Sharma", gender: "MALE", dateOfBirth: "1992-06-15", phone });
    visitId = (await call(desk, "POST", "/appointments", { patientId: patient.id, scheduledAt: new Date().toISOString(), reason: "Private reason" })).body.id;
    await withTenant(admin, f.tenantId, (tx) => tx.appointment.update({ where: { id: visitId }, data: { status: "COMPLETED" } }));
    await call(desk, "POST", "/appointments", { patientId: patient.id, scheduledAt: new Date().toISOString() });
  });
  after(async () => { await cleanupTenant(f); await cleanupTenant(g); await app.close(); });

  it("does not exist while no gateway is configured", async () => {
    const plain = await makeApp();
    for (const url of [URL, "/abdm/v1.0/care-contexts/discover"]) assert.equal((await plain.inject({ method: "POST", url, headers: { authorization: `Bearer ${token()}`, "x-hip-id": HIP, "x-tenant-id": f.tenantId }, payload: {} })).statusCode, 404);
    await plain.close();
  });

  it("finds no hospital until one switches the HIP ID on itself", async () => {
    assert.equal((await ask()).status, 404);
    assert.equal((await call(owner, "PUT", "/abdm/facility-config", { active: true })).status, 409, "needs a HIP ID");
    assert.equal((await call(owner, "PUT", "/abdm/facility-config", { hipId: HIP })).status, 200);
    assert.equal((await ask()).status, 404, "saved but not on");
    assert.equal((await call(owner, "PUT", "/abdm/facility-config", { active: true })).body.active, true);
    assert.equal((await call(ownerG, "PUT", "/abdm/facility-config", { hipId: HIP, active: true })).status, 409, "one hospital per HIP ID");
    assert.equal((await ask({ hip: "SOMETHING-ELSE" })).status, 404);
    assert.equal(sent.length, 0);
  });

  it("answers nobody who is not the gateway, before looking at the request", async () => {
    for (const bearer of [null, token({ azp: "some-hospital" }), owner]) { const r = await ask({ bearer }); assert.equal(r.status, 401); assert.deepEqual(r.body, { error: "Unauthorized" }); }
    assert.equal((await ask({ bearer: null, body: { requestId: "bad" } })).status, 401);
    assert.equal(sent.length, 0);
  });

  it("sends the least the contract asks for, and only to the gateway", async () => {
    const before = sent.length, requestId = randomUUID();
    const r = await ask({ body: { requestId }, headers: { "x-tenant-id": g.tenantId } });
    assert.equal(r.status, 202); assert.deepEqual(r.body, { accepted: true });
    const { hipId, result } = sent[before]!;
    assert.equal(hipId, HIP); assert.equal(result.resp.requestId, requestId);
    assert.deepEqual({ ...result.patient, careContexts: result.patient!.careContexts.map((c) => c.referenceNumber) }, { referenceNumber: patient.id, display: "R*** S***", matchedBy: ["MOBILE"], careContexts: [`OP-${visitId}`] });
    for (const hidden of ["Rohan", "Sharma", phone, "Private reason", "1992"]) assert.ok(!JSON.stringify(result).includes(hidden), hidden);
    const log = (await audits(f.tenantId, "abdm.discovery")).at(-1)!;
    assert.equal(log.entityId, patient.id); assert.equal((log.meta as { requestId: string }).requestId, requestId);
    assert.equal((await audits(g.tenantId, "abdm.discovery")).length, 0, "the other hospital was never touched");
  });

  it("needs a verified identifier and every other detail to agree, and tells the caller nothing either way", async () => {
    const wrong: Record<string, object> = {
      name: { name: "Someone Else" }, gender: { gender: "F" }, "gender not given": { gender: "U" }, "year of birth": { yearOfBirth: 1980 }, phone: { verifiedIdentifiers: [{ type: "MOBILE", value: `+91${newPhone()}` }] },
      "foreign number": { verifiedIdentifiers: [{ type: "MOBILE", value: `+1${phone}` }] }, "an identifier we cannot check": { verifiedIdentifiers: [{ type: "EMAIL", value: phone }] },
      "phone only claimed": { verifiedIdentifiers: [{ type: "MR", value: "NOPE" }], unverifiedIdentifiers: [{ type: "MOBILE", value: `+91${phone}` }] }, "record number that is not theirs": { unverifiedIdentifiers: [{ type: "MR", value: "NOPE" }] },
    };
    for (const [name, p] of Object.entries(wrong)) {
      const n = sent.length, r = await ask({ patient: p });
      assert.equal(r.status, 202, name); assert.deepEqual(r.body, { accepted: true }, name);
      assert.equal(sent[n]!.result.patient, undefined, name); assert.equal(sent[n]!.result.error?.code, 1000, name);
    }
    const n = sent.length;
    await ask({ patient: { unverifiedIdentifiers: [{ type: "MR", value: patient.patientNo }], yearOfBirth: 1994 } });
    assert.equal(sent[n]!.result.patient?.referenceNumber, patient.id);
    assert.equal((await ask({ patient: { verifiedIdentifiers: [] } })).status, 400);
  });

  it("refuses to choose between two people who both fit", async () => {
    const twin = (await call(desk, "POST", "/patients", { fullName: "Rohan Sharma", gender: "MALE", dateOfBirth: "1992-06-15", phone, notDuplicate: true })).body;
    const n = sent.length;
    await ask();
    assert.equal(sent[n]!.result.patient, undefined); assert.match(sent[n]!.result.error!.message, /More than one/);
    await withTenant(admin, f.tenantId, (tx) => tx.patient.delete({ where: { id: twin.id } }));
  });

  it("refuses old, future and repeated requests, also when they arrive together", async () => {
    for (const ms of [-6 * 60_000, 6 * 60_000]) assert.equal((await ask({ body: { timestamp: new Date(Date.now() + ms).toISOString() } })).status, 400);
    const requestId = randomUUID(), n = sent.length;
    const r = await Promise.all([1, 2, 3].map(() => ask({ body: { requestId } })));
    assert.deepEqual(r.map((x) => x.status).sort(), [202, 409, 409]);
    assert.equal((await ask({ body: { requestId } })).status, 409);
    assert.equal(sent.length, n + 1);
  });

  it("stops when the hospital switches it off", async () => {
    await call(owner, "PUT", "/abdm/facility-config", { active: false });
    assert.equal((await ask()).status, 404);
  });
});

// ── the FHIR file ──
type Res = Record<string, any> & { resourceType: string };
/** Which system each code belongs to, kept apart from the builder so a code moved to the wrong system fails here. */
const SYSTEM_OF: Record<string, string> = {
  ...Object.fromEntries(["29308-4", "69730-0", "8716-3", "85354-9", "8480-6", "8462-4", "8867-4", "8310-5", "2708-6", "59408-5", "29463-7", "8302-2"].map((c) => [c, "http://loinc.org"])),
  ...Object.fromEntries(["371530004", "422843007", "721912009"].map((c) => [c, "http://snomed.info/sct"])),
  "vital-signs": "http://terminology.hl7.org/CodeSystem/observation-category", unknown: "http://terminology.hl7.org/CodeSystem/data-absent-reason", "encounter-diagnosis": "http://terminology.hl7.org/CodeSystem/condition-category",
  MR: "http://terminology.hl7.org/CodeSystem/v2-0203", MD: "http://terminology.hl7.org/CodeSystem/v2-0203", AMB: "http://terminology.hl7.org/CodeSystem/v3-ActCode", VR: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
};
function checkBundle(b: any) {
  const urls = new Set<string>(b.entry.map((e: any) => e.fullUrl));
  assert.equal(urls.size, b.entry.length, "every fullUrl is different");
  for (const e of b.entry) { assert.match(e.fullUrl, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/); assert.equal(e.fullUrl, `urn:uuid:${e.resource.id}`); }
  const divs: string[] = [];
  const walk = (v: any, path: string) => {
    if (Array.isArray(v)) { assert.ok(v.length, `${path} is an empty list`); v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    if (v === null || typeof v !== "object") { assert.ok(v !== null && v !== "", `${path} is empty`); return; }
    assert.ok(Object.keys(v).length, `${path} is empty`);
    if (typeof v.reference === "string") assert.ok(urls.has(v.reference), `${path} points outside the bundle: ${v.reference}`);
    if (Array.isArray(v.coding)) for (const c of v.coding) { assert.ok(SYSTEM_OF[c.code], `unexpected code ${c.code}`); assert.equal(c.system, SYSTEM_OF[c.code], c.code); assert.ok(c.display); }
    if (typeof v.div === "string") divs.push(v.div);
    if (v.profile) assert.fail(`${path} claims a profile`);
    for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(b, "Bundle");
  for (const div of divs) {
    assert.ok(div.startsWith('<div xmlns="http://www.w3.org/1999/xhtml">') && div.endsWith("</div>"));
    assert.deepEqual([...new Set([...div.matchAll(/<\/?([^\s>/]+)/g)].map((m) => m[1]))].filter((t) => !["div", "p", "br"].includes(t!)), [], "only our own tags");
    assert.ok(!/&(?!(amp|lt|gt|quot|#39);)/.test(div), "every ampersand is escaped");
  }
  return { of: (t: string): Res[] => b.entry.map((e: any) => e.resource).filter((r: Res) => r.resourceType === t), divs };
}
const at = (s: string) => new Date(s);
const visit = (o: { patient?: object; consultation?: object; visit?: object; doctor?: null } = {}): FhirVisit => ({
  hospital: { id: randomUUID(), name: "Test Hospital" },
  patient: { id: randomUUID(), fullName: "Rohan Sharma", patientNo: "TST-000001", ...o.patient },
  doctor: o.doctor === null ? null : { id: randomUUID(), name: "Dr Meera Iyer", registrationNo: "REG-1" },
  visit: { id: randomUUID(), status: "COMPLETED", channel: "IN_PERSON", ...o.visit },
  consultation: { id: randomUUID(), startedAt: at("2026-12-01T05:00:00Z"), updatedAt: at("2026-12-01T05:20:00Z"), completedAt: at("2026-12-01T05:20:00Z"), items: [], ...o.consultation },
});
const build = (v: FhirVisit) => { const b = JSON.parse(JSON.stringify(buildFhirDocumentBundle(v))); return { b, ...checkBundle(b) }; };

describe("FHIR file, its structure", () => {
  it("is a document whose references resolve and whose codes sit in the right system", () => {
    const { b, of } = build(visit({ consultation: { complaints: "Cough", diagnosis: "Bronchitis", advice: "Rest", followUpOn: at("2026-12-08"), vitals: { pulse: 80 }, items: [{ id: randomUUID(), name: "Paracetamol 650", dose: "1 tab", frequency: "1-0-1", durationDays: 3, instructions: "After food", quantity: 6 }] } }));
    assert.equal(b.type, "document"); assert.equal(b.entry[0].resource.resourceType, "Composition"); assert.equal(b.identifier.value, `urn:uuid:${b.id}`);
    assert.deepEqual(of("Composition")[0]!["section"].map((s: any) => s.title), ["Chief complaints", "Vital signs", "Diagnosis", "Medicines prescribed", "Advice and follow-up"]);
    assert.equal(of("MedicationRequest")[0]!["dosageInstruction"][0].text, "1 tab, 1-0-1, for 3 days, After food");
    // Everything in the file is reachable from the composition, as a FHIR document requires.
    const inFile = new Map<string, any>(b.entry.map((e: any) => [e.fullUrl, e.resource])), seen = new Set<string>();
    const reach = (u: string) => { if (seen.has(u)) return; seen.add(u); for (const [, r] of JSON.stringify(inFile.get(u)).matchAll(/"reference":"([^"]+)"/g)) reach(r!); };
    reach(b.entry[0].fullUrl);
    assert.equal(seen.size, b.entry.length);
  });

  it("carries all seven vital signs with their UCUM units, blood pressure as one panel", () => {
    const { of } = build(visit({ consultation: { vitals: { bpSystolic: 120, bpDiastolic: 80, pulse: 76, tempC: 37.8, spo2: 99, weightKg: 71.5, heightCm: 172 } } }));
    const obs = of("Observation");
    const by = Object.fromEntries(obs.map((o) => [o["code"].coding[0].code, o]));
    const q = (o: any) => [o.valueQuantity.value, o.valueQuantity.code, o.valueQuantity.system];
    const U = "http://unitsofmeasure.org";
    assert.deepEqual(Object.keys(by).sort(), ["2708-6", "29463-7", "8302-2", "8310-5", "85354-9", "8867-4"]);
    assert.deepEqual(q(by["8867-4"]), [76, "/min", U]); assert.deepEqual(q(by["8310-5"]), [37.8, "Cel", U]); assert.deepEqual(q(by["2708-6"]), [99, "%", U]); assert.deepEqual(q(by["29463-7"]), [71.5, "kg", U]); assert.deepEqual(q(by["8302-2"]), [172, "cm", U]);
    assert.equal(by["85354-9"]!["valueQuantity"], undefined);
    assert.deepEqual(by["85354-9"]!["component"].map((c: any) => [c.code.coding[0].code, ...q(c)]), [["8480-6", 120, "mm[Hg]", U], ["8462-4", 80, "mm[Hg]", U]]);
  });

  it("invents nothing that was not recorded", () => {
    const { b, of } = build(visit({ doctor: null }));
    assert.deepEqual(b.entry.map((e: any) => e.resource.resourceType).sort(), ["Composition", "Encounter", "Organization", "Patient"]);
    const p = of("Patient")[0]!, c = of("Composition")[0]!;
    for (const k of ["gender", "birthDate", "telecom"]) assert.equal(p[k], undefined, k);
    assert.equal(c["section"], undefined); assert.equal(c["author"][0].reference, `urn:uuid:${of("Organization")[0]!["id"]}`);
    assert.equal(build(visit({ consultation: { vitals: { pulse: null, tempC: "37", junk: 5 } } })).of("Observation").length, 0);
    const half = build(visit({ consultation: { vitals: { bpSystolic: 130 } } })).of("Observation");
    assert.equal(half.length, 1); assert.equal(half[0]!["component"][1].valueQuantity, undefined); assert.equal(half[0]!["component"][1].dataAbsentReason.coding[0].code, "unknown");
  });

  it("escapes whatever was typed", () => {
    const nasty = `<script>alert("x")</script> & 'BP' < 90\nnext\u0007`;
    const { of, divs, b } = build(visit({ patient: { fullName: nasty }, consultation: { complaints: nasty, diagnosis: nasty, advice: nasty, items: [{ id: randomUUID(), name: nasty, dose: nasty, quantity: 1 }] } }));
    assert.equal(divs.length, 5); for (const d of divs) assert.ok(d.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;BP&#39; &lt; 90<br/>next"));
    assert.ok(!JSON.stringify(b).includes("\\u0007"));
    assert.ok(of("Condition")[0]!["code"].text.startsWith("<script>"), "plain text fields hold the words as typed");
  });

  it("reports the visit as it stands", () => {
    for (const [status, want] of [["COMPLETED", "finished"], ["IN_PROGRESS", "in-progress"], ["CHECKED_IN", "arrived"], ["CANCELLED", "cancelled"], ["SOMETHING", "unknown"]] as const) assert.equal(build(visit({ visit: { status } })).of("Encounter")[0]!["status"], want);
    const open = build(visit({ visit: { status: "IN_PROGRESS", channel: "TELE" }, consultation: { completedAt: null, vitals: { pulse: 70 }, items: [{ id: randomUUID(), name: "X", quantity: 1 }] } }));
    assert.equal(open.of("Composition")[0]!["status"], "preliminary"); assert.equal(open.of("Observation")[0]!["status"], "preliminary"); assert.equal(open.of("MedicationRequest")[0]!["status"], "draft");
    assert.equal(open.of("Encounter")[0]!["period"].end, undefined); assert.equal(open.of("Encounter")[0]!["class"].code, "VR");
  });

  it("says when an ABHA is not verified, and gives it no system to be matched on", () => {
    const p = { abhaNumber: "12345678901234", abhaAddress: "rohan@abdm" };
    const typed = build(visit({ patient: { ...p, abhaStatus: "UNVERIFIED" } }));
    const ids = typed.of("Patient")[0]!["identifier"].slice(1);
    assert.deepEqual(ids, [{ type: { text: "ABHA number (not verified)" }, value: p.abhaNumber }, { type: { text: "ABHA address (not verified)" }, value: p.abhaAddress }]);
    assert.ok(typed.divs[0]!.includes("ABHA number (not verified): 12345678901234"));
    assert.equal(build(visit({ patient: { ...p, abhaStatus: "VERIFIED" } })).of("Patient")[0]!["identifier"][1].system, "https://healthid.ndhm.gov.in");
  });
});

describe("FHIR file, who may have it", () => {
  let app: App, call: ReturnType<typeof caller>, f: Fixture, desk: string, doc: string, nurse: string, admin_: string, consultId: string, branchB: string;
  before(async () => {
    app = await makeApp(); call = caller(app); f = await makeTenant("fhir");
    branchB = (await withTenant(admin, f.tenantId, (tx) => tx.branch.create({ data: { tenantId: f.tenantId, code: "B2", name: "Second" } }))).id;
    desk = await staffToken(app, f.receptionist.phone); doc = await staffToken(app, f.doctor.phone); nurse = await staffToken(app, (await addStaff(f, "NURSE", "Nurse")).phone); admin_ = await staffToken(app, (await addStaff(f, "ADMIN", "Admin")).phone);
    const p = (await call(desk, "POST", "/patients", { fullName: "Rohan Sharma", gender: "MALE", dateOfBirth: "1992-06-15", phone: newPhone() })).body;
    await noKnownAllergies(f, p);
    await call(desk, "PUT", `/patients/${p.id}/abha`, { abhaNumber: abha() });
    const a = (await call(desk, "POST", "/appointments", { patientId: p.id, scheduledAt: new Date().toISOString() })).body;
    await call(desk, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" });
    const c = await call(doc, "PUT", `/appointments/${a.id}/consultation`, { complaints: "Dry cough", diagnosis: "Acute bronchitis", advice: "Steam", vitals: { bpSystolic: 120, bpDiastolic: 80, pulse: 76, tempC: 37.8, spo2: 99, weightKg: 70, heightCm: 172 }, items: [{ name: "Paracetamol 650mg", dose: "1 tab", frequency: "1-0-1", durationDays: 3, quantity: 6 }] });
    consultId = c.body.id;
    assert.equal((await call(doc, "POST", `/appointments/${a.id}/consultation/complete`)).status, 200);
  });
  after(async () => { await cleanupTenant(f); await app.close(); });

  it("exports the real visit for the doctor, and records it", async () => {
    const r = await call(doc, "GET", `/consultations/${consultId}/fhir`);
    assert.equal(r.status, 200);
    assert.match(String(r.headers["content-type"]), /^application\/fhir\+json/); assert.match(String(r.headers["cache-control"]), /no-store/);
    const { of } = checkBundle(r.body);
    assert.equal(of("Observation").length, 6); assert.equal(of("Encounter")[0]!["status"], "finished"); assert.equal(of("Practitioner")[0]!["name"][0].text, "Dr fhir");
    assert.ok(of("Patient")[0]!["identifier"].some((i: any) => i.type.text === "ABHA number (not verified)" && !i.system));
    const [log] = await audits(f.tenantId, "consultation.export_fhir");
    assert.equal(log!.entityId, consultId); assert.equal(log!.actorIdentityId, f.doctor.id);
  });

  it("needs clinical access and the export permission", async () => {
    assert.equal((await call(null, "GET", `/consultations/${consultId}/fhir`)).status, 401);
    assert.equal((await call(desk, "GET", `/consultations/${consultId}/fhir`)).status, 403);
    assert.equal((await call(nurse, "GET", `/consultations/${consultId}/fhir`)).status, 403);
    assert.equal((await call(admin_, "GET", `/consultations/${consultId}/fhir`)).status, 200);
  });

  it("stays inside the branch and the hospital", async () => {
    assert.equal((await call(admin_, "GET", `/consultations/${consultId}/fhir`, undefined, { "x-branch-id": branchB })).status, 404);
    const g = await makeTenant("fhir-b");
    try { assert.equal((await call(await staffToken(app, g.doctor.phone), "GET", `/consultations/${consultId}/fhir`)).status, 404); } finally { await cleanupTenant(g); }
    assert.equal((await audits(f.tenantId, "consultation.export_fhir")).length, 2, "refused requests are not exports");
  });
});
