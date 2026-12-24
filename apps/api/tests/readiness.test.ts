import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { buildApp } from "../src/app";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, provider, staffToken, testStore, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, owner: string, rec: string;
const call = async (a: App, token: string, method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => {
  const res = await a.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: res.json() };
};

before(async () => {
  app = await makeApp();
  T = await makeTenant("ready");
  owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
  rec = await staffToken(app, T.receptionist.phone);
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("go-live checklist", () => {
  it("reports what is still to do from the hospital's own data, and ticks things off as they happen", async () => {
    const s = (await call(app, owner, "GET", "/setup/status")).body;
    const done = (k: string) => s.steps.find((x: { key: string }) => x.key === k).done;
    assert.equal(done("profile"), false);
    assert.equal(done("patients"), false);
    assert.equal(done("gst"), false, "nobody has said whether the hospital is registered for GST");
    assert.equal(s.ready, false);
    await call(app, owner, "PUT", "/settings/profile", { legalName: "Ready Hospital", address: "1 Road", phone: "9000011111", gstStatus: "UNREGISTERED" });
    await call(app, rec, "POST", "/patients", { fullName: "First Patient", phone: "9811122233" });
    const after = (await call(app, owner, "GET", "/setup/status")).body;
    assert.equal(after.steps.find((x: { key: string }) => x.key === "profile").done, true);
    assert.equal(after.steps.find((x: { key: string }) => x.key === "patients").done, true);
    assert.equal(after.steps.find((x: { key: string }) => x.key === "gst").done, true);
    assert.ok(after.percent > s.percent);
    assert.equal(after.steps.find((x: { key: string }) => x.key === "messages").optional, true, "messaging is flagged but does not block going live");
  });

  it("puts the way to a first patient and bill in order, and ticks the last step only when somebody was billed for a visit", async () => {
    const get = async () => (await call(app, owner, "GET", "/setup/status")).body as { steps: { key: string; done: boolean; optional?: boolean; href: string }[]; ready: boolean; percent: number };
    const s = await get();
    assert.deepEqual(s.steps.filter((x) => !x.optional).map((x) => x.key), ["profile", "gst", "doctors", "first", "staff"]);
    assert.ok(["patients", "medicines", "payments", "messages"].every((k) => s.steps.find((x) => x.key === k)?.optional), "what can wait does not hold up the first patient");
    assert.equal(s.steps.find((x) => x.key === "first")!.done, false);
    const r = await call(app, rec, "POST", "/desk/arrivals", { patient: { fullName: "Setup Walkin" }, doctorId: null });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await get()).steps.find((x) => x.key === "first")!.done, true);
    assert.equal((await call(app, rec, "GET", "/setup/status")).body.manage, false, "only those who can act on the list are shown it");
  });

  it("sign-up says whether it is possible here, for how long the trial runs and what each plan costs", async () => {
    const r = await app.inject({ method: "GET", url: "/auth/options" }), o = r.json();
    assert.equal(r.statusCode, 200); assert.ok(["OPEN", "CLOSED", "NO_CODES"].includes(o.signUp)); assert.ok(o.trialDays > 0);
    assert.deepEqual(o.plans.map((p: { code: string }) => p.code), ["PAY_PER_PATIENT", "STARTER", "UNLIMITED"]); assert.ok(o.plans.every((p: { monthlyPaise: number; perPatientPaise: number; seats: number | null }) => p.monthlyPaise + p.perPatientPaise > 0 && (p.seats === null || p.seats > 0)));
  });

  it("says what is wrong with a row in the words of the spreadsheet", async () => {
    const r = (await call(app, owner, "POST", "/patients/import", { dryRun: true, rows: [{ fullName: "Good Phone", phone: "12" }, { phone: "9822299999" }, { fullName: "Later Born", dateOfBirth: "2999-01-01" }, { fullName: "Odd Age", ageYears: "abc" }] })).body;
    assert.equal(r.errors.length, 4); assert.deepEqual(r.errors.slice(0, 2).map((e: { message: string }) => e.message), ["The mobile number is not a 10-digit Indian number", "The name is missing"]);
    assert.match(r.errors[3].message, /age cannot be read: abc/); assert.ok(r.errors.every((e: { message: string }) => !/fullName|dateOfBirth|ageYears/.test(e.message)));
  });

  it("imports a patient register, skipping duplicates and bad rows, and dry runs change nothing", async () => {
    const rows = [
      { fullName: "Imported One", phone: "9822200001", gender: "FEMALE", dateOfBirth: "1980-02-03" },
      { fullName: "Imported Two", phone: "9822200002" },
      { fullName: "Imported One", phone: "9822200001" },
      { fullName: "First Patient", phone: "9811122233" },
      { fullName: "X", phone: "123" },
    ];
    const dry = (await call(app, owner, "POST", "/patients/import", { rows, dryRun: true })).body;
    assert.deepEqual([dry.created, dry.duplicates, dry.errors.length], [2, 2, 1]);
    assert.equal((await call(app, owner, "GET", "/patients?q=Imported")).body.length, 0);
    const real = (await call(app, owner, "POST", "/patients/import", { rows })).body;
    assert.equal(real.created, 2);
    const found = (await call(app, owner, "GET", "/patients?q=Imported")).body as { patientNo: string }[];
    assert.equal(found.length, 2);
    assert.ok(found.every((p) => /^.{3}-\d{6}$/.test(p.patientNo)), "imported patients get proper numbers");
    assert.equal((await call(app, owner, "POST", "/patients/import", { rows })).body.created, 0, "running it again adds nobody");
  });
});

describe("rate limiting", () => {
  it("slows down password guessing on sign-in", async () => {
    const strict = await buildApp(appDb, { jwtSecret: "test-secret-test-secret-test-secret-1234", provider, store: testStore, logger: false });
    let blocked = 0;
    for (let i = 0; i < 45; i++) {
      const r = await strict.inject({ method: "POST", url: "/auth/login", payload: { phone: "9000000099", password: "wrong-password-1" } });
      if (r.statusCode === 429) blocked++;
    }
    assert.ok(blocked >= 3, `expected some attempts to be refused, got ${blocked}`);
    await strict.close();
  });
});
