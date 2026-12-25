// What a plan names is what the product has: every feature code leads to real routes the server guards, to a page in the menu, and to nothing that is not built.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { FEATURE_CATALOG, OPTIONAL_FEATURES, PLANS, resolveFeatures, type Feature } from "@hms/billing-core";
import { PERMISSION_CATALOG } from "@hms/auth";
import { scheduleReminders } from "@hms/notifications";
import { clearTenantCache } from "../src/gates";
import { videoService } from "../src/tele";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type Method = "POST" | "PUT" | "PATCH";
const NONE = "00000000-0000-4000-8000-000000000000";
const later = new Date(Date.now() + 26 * 3_600_000).toISOString();
/** For each module: how a hospital starts something in it, and the page that is there only because of it (the front desk and the staff list are there without theirs). The body is what a person would send; only the module may refuse it. */
const MODULES: Record<Feature, { page: string | null; starts: [Method, string, object][] }> = {
  cards: { page: "/cards", starts: [["POST", "/cards", {}], ["POST", `/cards/${NONE}/renew`, {}], ["POST", `/cards/${NONE}/members`, {}]] },
  pharmacy: { page: "/pharmacy", starts: [["POST", "/medicines", {}], ["POST", "/pharmacy/receipts", {}], ["POST", "/pharmacy/dispense", {}], ["POST", "/pos/shifts/open", {}], ["POST", "/pos/sales", {}], ["POST", "/pos/safety-check", {}], ["POST", "/suppliers", {}], ["POST", "/purchase-orders", {}], ["POST", "/goods-receipts", {}], ["POST", "/pharmacy/transfers", {}]] },
  lab: { page: "/lab", starts: [["POST", "/lab/tests", {}], ["POST", "/lab/orders", {}], ["PATCH", "/lab/settings", {}], ["POST", `/appointments/${NONE}/lab-orders`, {}]] },
  messaging: { page: "/messages", starts: [["POST", "/messages", {}], ["PUT", "/settings/messaging", {}]] },
  multi_branch: { page: null, starts: [["POST", "/branches", { code: "EAST", name: "East" }]] },
  documents: { page: "/documents", starts: [["POST", `/patients/${NONE}/documents`, {}], ["PATCH", `/documents/${NONE}`, {}]] },
  tele: { page: "/consultations", starts: [["POST", "/appointments", { patientId: NONE, scheduledAt: later, channel: "TELE" }], ["POST", `/appointments/${NONE}/tele/start`, {}]] },
  tasks: { page: "/tasks", starts: [["POST", "/tasks", {}], ["PATCH", `/tasks/${NONE}`, {}]] },
  reports: { page: "/reports", starts: [["POST", "/exports/schedules", {}]] },
  scan: { page: null, starts: [["POST", "/scan", { code: "MEDICINE-123" }]] },
  imports: { page: null, starts: [["POST", "/patients/import", {}], ["POST", "/medicines/import", {}]] },
  ipd: { page: "/ipd", starts: [["POST", "/ipd/wards", {}], ["POST", "/ipd/admissions", {}], ["PATCH", `/ipd/beds/${NONE}`, {}]] },
  insurance: { page: "/insurance", starts: [["POST", "/insurance/payers", {}], ["POST", "/insurance/claims", {}], ["POST", "/companies", {}], ["POST", `/invoices/${NONE}/company`, {}]] },
  ot: { page: "/theatre", starts: [["POST", "/ot/theatres", {}], ["POST", "/ot/surgeries", {}]] },
  emergency: { page: "/emergency", starts: [["POST", "/er/visits", { complaint: "Fever", triage: 3, patientLabel: "Someone" }]] },
  workforce: { page: null, starts: [["POST", "/roster/shifts", {}], ["POST", "/attendance/punch", {}], ["POST", "/leave", {}], ["PUT", "/payouts/shares", {}]] },
  abdm: { page: "/outside-records", starts: [["PUT", "/abdm/facility-config", {}], ["POST", "/abdm/live", { on: true }], ["POST", "/abdm/abha/sessions", {}], ["POST", `/patients/${NONE}/consent-requests`, {}], ["POST", `/patients/${NONE}/abdm/link`, {}]] },
  // In no plan: each is switched on for the hospitals that want it.
  blood_bank: { page: "/blood", starts: [["PUT", "/blood/setup", {}], ["POST", "/blood/units", {}], ["POST", "/blood/donors", {}], ["POST", "/blood/requests", {}]] },
  diet: { page: "/diet", starts: [["POST", "/diet/types", {}], ["PUT", "/diet/meals", {}], ["POST", `/diet/admissions/${NONE}/orders`, {}]] },
  ambulance: { page: "/ambulance", starts: [["POST", "/ambulance/vehicles", {}], ["POST", "/ambulance/drivers", {}], ["PUT", "/ambulance/charges", {}], ["POST", "/ambulance/trips", {}]] },
  equipment: { page: "/equipment", starts: [["POST", "/equipment/assets", {}], ["POST", "/equipment/faults", {}], ["POST", "/equipment/incidents", {}]] },
  cssd: { page: "/sterile-supply", starts: [["POST", "/cssd/sets", {}], ["POST", "/cssd/sterilisers", {}], ["POST", "/cssd/cycles", {}], ["POST", "/cssd/issues", {}], ["POST", `/cssd/surgeries/${NONE}/items`, {}]] },
  waste: { page: "/waste", starts: [["POST", "/waste/bags", {}], ["POST", "/waste/handovers", {}], ["POST", "/waste/accidents", {}], ["PUT", "/waste/needle-sticks", {}], ["PUT", "/waste/settings", {}]] },
  radiology: { page: "/radiology", starts: [["POST", "/radiology/studies", {}], ["POST", "/radiology/rooms", {}], ["POST", "/radiology/orders", {}], ["PATCH", "/radiology/settings", {}]] },
  records: { page: "/records", starts: [["PATCH", "/records/settings", {}], ["POST", "/records/mlc", {}], ["POST", "/records/births", {}], ["POST", "/records/deaths", {}], ["POST", "/records/releases", {}]] },
  payroll: { page: "/payroll", starts: [["POST", "/payroll/rules", {}], ["PUT", `/payroll/people/${NONE}`, {}], ["POST", "/payroll/runs", {}]] },
  icu: { page: "/icu", starts: [["PUT", `/icu/beds/${NONE}`, {}], ["POST", "/icu/bundles", {}], ["PUT", "/icu/settings", {}], ["POST", "/icu/devices", {}], ["POST", `/icu/admissions/${NONE}/readings`, {}], ["POST", `/icu/admissions/${NONE}/lines`, {}]] },
  lab_machines: { page: null, starts: [["POST", "/lab/machines", {}], ["PUT", `/lab/machines/${NONE}/codes`, {}], ["POST", `/lab/machine-results/${NONE}/retry`, {}]] },
  quality: { page: "/quality", starts: [["POST", "/quality/incidents", {}], ["POST", "/quality/incidents/take-up", {}], ["POST", "/quality/documents", {}], ["POST", "/quality/meetings", {}], ["PUT", "/quality/settings", {}]] },
  feedback: { page: "/feedback", starts: [["POST", "/feedback/requests", {}]] },
};
const KEYS = FEATURE_CATALOG.map((f) => f.key);
const web = (f: string) => readFileSync(path.join(import.meta.dirname, "../../web-admin/src", f), "utf8");

let T: Fixture, app: Awaited<ReturnType<typeof makeApp>>, owner = "", noVideo: Awaited<ReturnType<typeof makeApp>>;
const phones: string[] = [];
const ask = async (method: Method | "GET", url: string, payload?: object, token = owner, on = app) => { const r = await on.inject({ method, url, headers: auth(token), payload }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
const flip = async (feature: string, enabled: boolean) => { await admin.tenantFeatureOverride.upsert({ where: { tenantId_feature: { tenantId: T.tenantId, feature } }, update: { enabled }, create: { tenantId: T.tenantId, feature, enabled, setBy: T.doctor.id } }); clearTenantCache(T.tenantId); };

before(async () => {
  app = await makeApp(); noVideo = await makeApp({ video: false });
  T = await makeTenant("modules");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  owner = await staffToken(app, (await addStaff(T, "OWNER", "Module Owner")).phone);
});
after(async () => { await cleanupTenant(T); await cleanupIdentities(phones); await app.close(); await noVideo.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("what a plan names", () => {
  it("has a line here for every feature code, and no plan names another", () => {
    assert.deepEqual(Object.keys(MODULES).sort(), [...KEYS].sort());
    for (const p of Object.values(PLANS)) for (const f of p.features) assert.ok(KEYS.includes(f), `${p.code} sells ${f}`);
    assert.deepEqual(KEYS.filter((k) => !PLANS.UNLIMITED.features.includes(k)), [...OPTIONAL_FEATURES], "the largest plan and the trial have everything but what is switched on per hospital");
  });

  it("leads to routes that exist", () => {
    const have = new Set(app.routeCare.map((r) => `${r.method} ${r.url.replace(/:\w+/g, ":")}`));
    for (const [key, m] of Object.entries(MODULES)) for (const [method, url] of m.starts) assert.ok(have.has(`${method} ${url.replaceAll(NONE, ":")}`), `${key}: ${method} ${url}`);
  });

  it("leads to a page in the menu, and the menu names no other feature", () => {
    const layout = web("lib/nav.tsx"), routes = web("App.tsx");
    for (const [key, m] of Object.entries(MODULES)) if (m.page) {
      assert.ok(new RegExp(`to: '${m.page}'[^\\n]*feature: '${key}'`).test(layout), `${key} is in the menu`);
      assert.ok(new RegExp(`path="${m.page.slice(1)}(/\\*)?"`).test(routes), `${m.page} opens a page`);
    }
    for (const [, f] of layout.matchAll(/feature: '(\w+)'/g)) assert.ok(KEYS.includes(f as Feature), f);
  });

  it("promises nothing that is not built or not in a plan, in the catalogue, the permissions and the menu", () => {
    const planned = FEATURE_CATALOG.filter((f) => !OPTIONAL_FEATURES.includes(f.key)), menu = web("lib/nav.tsx").split("\n").filter((l) => !l.includes("optional: true")).join("\n");
    const words = [...planned.flatMap((f) => [f.key, f.label, f.description]), ...PERMISSION_CATALOG.filter((p) => !p.feature).flatMap((p) => [p.key, p.label]), ...[...menu.matchAll(/label: '([^']+)'/g)].map((m) => m[1]!), web("pages/Signup.tsx"), web("pages/NotFound.tsx"), web("lib/signup.ts")].join("\n");
    for (const later of [/radiolog/i, /\bicu\b/i, /blood bank/i, /\bdiet/i, /ambulance/i, /payroll/i, /medical records? department|\bMRD\b/i, /whatsapp/i, /API access/i, /roadmap|coming soon/i, /complian|certified|HIPAA|NABH/i]) assert.doesNotMatch(words, later);
  });

  it("ignores a switch kept from an earlier version", () => {
    assert.ok(!resolveFeatures("STARTER", { api: true, telepathy: true }).some((f) => ["api", "telepathy"].includes(f)));
  });
});

describe("the modules in no plan", () => {
  const OWN: Partial<Record<Feature, string>> = { abdm: "/abdm/consents", blood_bank: "/blood/units", diet: "/diet/nbm", ambulance: "/ambulance/trips", payroll: "/payroll/people", equipment: "/equipment/assets", cssd: "/cssd/sets", waste: "/waste/bags", radiology: "/radiology/orders", records: "/records/files", lab_machines: "/lab/machines", quality: "/quality/documents" };
  it("are marked so in the menu, which then never offers them, and nothing else is", () => {
    const marked = [...web("lib/nav.tsx").matchAll(/feature: '(\w+)', optional: true/g)].map((m) => m[1]!);
    for (const f of OPTIONAL_FEATURES) if (MODULES[f].page) assert.ok(marked.includes(f), f);
    for (const f of marked) assert.ok(OPTIONAL_FEATURES.includes(f as Feature), f);
  });

  it("do not exist for a hospital that never had them: no list, no permission, no role, no question to answer", async () => {
    const roles = (await ask("GET", "/roles")).body as { key: string }[], permissions = (await ask("GET", "/permissions")).body.permissions as { key: string; feature?: string }[];
    assert.deepEqual(permissions.filter((p) => p.feature), []); assert.ok(!roles.some((r) => ["ACCOUNTANT", "DIETITIAN", "KITCHEN", "BIOMEDICAL", "CSSD", "RADIOLOGIST", "RADIOGRAPHER", "MRD", "QUALITY"].includes(r.key)));
    for (const f of OPTIONAL_FEATURES) if (OWN[f]) { const r = await ask("GET", OWN[f]!); assert.deepEqual([r.status, r.body.code, r.body.feature], [403, "DISABLED", f], OWN[f]); }
  });
});

describe("a module that is not switched on", () => {
  for (const key of KEYS) it(`is refused by the server and left out of the menu: ${key}`, async () => {
    await flip(key, false);
    try {
      const me = (await ask("GET", "/me")).body.tenant;
      assert.ok(!me.features.includes(key) && !me.readOnlyFeatures.includes(key), "hidden, because it holds nothing");
      for (const [method, url, body] of MODULES[key].starts) {
        const r = await ask(method, url, body);
        assert.ok([402, 403].includes(r.status) && ["DISABLED", "UPGRADE"].includes(r.body.code) && r.body.feature === key, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
      }
    } finally { await flip(key, true); }
    for (const [method, url, body] of MODULES[key].starts) if (key !== "multi_branch") assert.notEqual((await ask(method, url, body)).body?.feature, key, `${method} ${url} is open again`);
  });

  it("counts opening a closed branch like adding one", async () => {
    const b = (await ask("POST", "/branches", { code: "WEST", name: "West" })).body;
    assert.equal((await ask("PATCH", `/branches/${b.id}`, { active: false })).status, 200);
    await flip("multi_branch", false);
    try {
      assert.equal((await ask("PATCH", `/branches/${b.id}`, { active: true })).status, 402);
      assert.equal((await ask("PATCH", `/branches/${b.id}`, { name: "West end" })).status, 200, "the rest can still be changed");
    } finally { await flip("multi_branch", true); }
  });

  it("sends nothing to patients when messaging is off, and says a link did not go out", async () => {
    const p = (await ask("POST", "/patients", { fullName: "Meena Module", phone: newPhone() })).body, count = () => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return tx.message.count(); });
    const book = (hours: number) => ask("POST", "/appointments", { patientId: p.id, scheduledAt: new Date(Date.now() + hours * 3_600_000).toISOString(), channel: "IN_PERSON" });
    await flip("messaging", false);
    try {
      assert.equal((await book(30)).status, 201);
      await scheduleReminders(appDb, new Date(Date.now() + 10 * 3_600_000), [T.tenantId]);
      const f = await ask("POST", "/feedback/requests", { patientId: p.id });
      assert.deepEqual([f.status, f.body.sent], [201, false]);
      assert.equal(await count(), 0);
    } finally { await flip("messaging", true); }
    assert.equal((await book(31)).status, 201);
    assert.equal(await count(), 1, "and again when it is on");
  });
});

describe("what needs an outside service", () => {
  it("is reported by the server, so that a screen can say it is missing", async () => {
    assert.deepEqual((await ask("GET", "/me")).body.services, { messages: false, whatsapp: false, email: false, push: false, payments: false, video: true, freeText: true });
    const setup = (await ask("GET", "/setup/status")).body.steps.find((s: { key: string }) => s.key === "messages");
    assert.match(setup.detail, /No SMS service is connected/);
  });

  it("a video visit cannot be booked or started without a video server", async () => {
    const p = (await ask("POST", "/patients", { fullName: "Vani Video", phone: newPhone() })).body;
    const visit = { patientId: p.id, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString(), channel: "TELE" };
    const refused = await ask("POST", "/appointments", visit, owner, noVideo);
    assert.deepEqual([refused.status, refused.body.code], [409, "VIDEO_NOT_SET_UP"]);
    const booked = await ask("POST", "/appointments", visit);
    assert.equal(booked.status, 201);
    const doctor = await staffToken(app, T.doctor.phone);
    assert.equal((await ask("POST", `/appointments/${booked.body.id}/tele/start`, {}, doctor, noVideo)).body.code, "VIDEO_NOT_SET_UP");
    assert.equal((await ask("POST", `/appointments/${booked.body.id}/tele/start`, { by: "PHONE" }, doctor, noVideo)).status, 200, "one that is booked is done by phone");
    assert.equal((await ask("POST", `/appointments/${booked.body.id}/tele/start`, {}, doctor)).status, 200);
    const phone = p.phone as string; phones.push(phone);
    const me = await patientToken(app, phone);
    assert.equal((await ask("POST", `/patient/appointments/${T.tenantId}/${booked.body.id}/tele/join`, {}, me, noVideo)).status, 409);
    await flip("tele", false);
    try { assert.equal((await ask("POST", "/patient/appointments", { tenantId: T.tenantId, scheduledAt: later, channel: "TELE" }, me)).status === 201, false, "nor from the patient's phone"); } finally { await flip("tele", true); }
  });

  it("the public video service counts as none for a real hospital", () => {
    const live = { NODE_ENV: "production" };
    assert.equal(videoService(live), "NONE");
    assert.equal(videoService({ ...live, TELE_BASE_URL: "" }), "NONE");
    assert.equal(videoService({ ...live, TELE_BASE_URL: "https://meet.jit.si/" }), "NONE");
    assert.equal(videoService({ ...live, TELE_BASE_URL: "https://video.example.org" }), "OPEN");
    assert.equal(videoService({ ...live, TELE_BASE_URL: "https://video.example.org", TELE_JWT_APP_ID: "a", TELE_JWT_SECRET: "b" }), "SIGNED");
    assert.equal(videoService({ NODE_ENV: "development" }), "NONE", "nothing goes to a public server unless somebody names it");
    assert.equal(videoService({ NODE_ENV: "development", TELE_BASE_URL: "https://meet.jit.si" }), "OPEN");
    assert.equal(videoService({ ...live, ALLOW_DEMO: "yes", TELE_BASE_URL: "https://meet.jit.si" }), "OPEN");
  });

  it("an online payment link needs the payment gateway", async () => {
    const r = await ask("POST", `/invoices/${NONE}/payment-link`, {});
    assert.equal(r.status, 503);
    assert.match(r.body.error, /not set up/);
  });
});
