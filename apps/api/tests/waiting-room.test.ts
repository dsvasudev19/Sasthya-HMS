import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { maskedName } from "../src/routes/displays";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, staffToken, type Fixture } from "./helpers";

/** What a screen in a public room may show, and who may put one there. Made-up patients only. */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture, admin1 = "", desk = "", doctor = "", key = "", id = "";
const PHONE = newPhone(), NAME = "Lakshmi Narayanan";
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
const screen = async (k = key) => { const r = await app.inject({ method: "GET", url: "/public/display", headers: { authorization: `Display ${k}` } }); return { status: r.statusCode, body: r.json(), text: r.body }; };
const arrive = async (fullName: string, doctorId: string | null, phone?: string) => (await call(desk, "POST", "/desk/arrivals", { patient: { fullName, phone, notDuplicate: true }, doctorId, reason: "Private reason" })).body.appointment as { id: string; tokenNo: number; patient: { patientNo: string } };

before(async () => {
  app = await makeApp(); T = await makeTenant("tv"); O = await makeTenant("tv2");
  admin1 = await staffToken(app, (await addStaff(T, "ADMIN", "Admin Tv")).phone); desk = await staffToken(app, T.receptionist.phone); doctor = await staffToken(app, T.doctor.phone);
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("a screen in the waiting room", () => {
  it("is made by an administrator only; its secret is shown once and kept as a hash", async () => {
    assert.equal((await call(desk, "POST", "/waiting-displays", { name: "Ground floor" })).status, 403);
    const r = await call(admin1, "POST", "/waiting-displays", { name: "Ground floor", language: "BOTH" });
    assert.equal(r.status, 201); key = r.body.key; id = r.body.display.id;
    assert.ok(key.split(".")[1]!.length >= 43, "256 random bits");
    const kept = await inTenant((tx) => tx.waitingDisplay.findUniqueOrThrow({ where: { id } }));
    assert.ok(!JSON.stringify(kept).includes(key.split(".")[1]!));
    const list = JSON.stringify((await call(admin1, "GET", "/waiting-displays")).body);
    assert.ok(!list.includes(key.split(".")[1]!) && !list.includes(kept.tokenHash));
  });

  it("can be joined by the code on the TV: once, for ten minutes, by an administrator, and only that TV gets in", async () => {
    const tv = (await app.inject({ method: "POST", url: "/public/display-pairings" })).json() as { code: string; token: string };
    const ask = async (t: string) => { const r = await app.inject({ method: "GET", url: "/public/display-pairings", headers: { authorization: `Pairing ${t}` } }); return { status: r.statusCode, body: r.json() }; };
    assert.match(tv.code, /^[A-Z0-9]{6}$/); assert.deepEqual((await ask(tv.token)).body, { waiting: true });
    assert.equal((await ask("x".repeat(43))).status, 404);
    assert.equal((await call(desk, "POST", "/waiting-displays", { name: "By code", code: tv.code })).status, 403);
    assert.equal((await call(admin1, "POST", "/waiting-displays", { name: "By code", code: "ZZZZZZ" })).body.code, "NO_SUCH_CODE");
    const typed = `${tv.code.slice(0, 3).toLowerCase()}-${tv.code.slice(3)}`, both = await Promise.all([1, 2].map(() => call(admin1, "POST", "/waiting-displays", { name: "By code", code: typed })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 404], "one press wins");
    const made = both.find((r) => r.status === 201)!; assert.equal(made.body.key, undefined, "no link is handed out");
    const got = (await ask(tv.token)).body.key as string; assert.equal(got, `${T.tenantId}.${tv.token}`);
    assert.equal((await screen(got)).body.screen, "By code"); assert.equal((await screen(`${O.tenantId}.${tv.token}`)).status, 401);
    const late = (await app.inject({ method: "POST", url: "/public/display-pairings" })).json() as { code: string; token: string };
    await admin.displayPairing.update({ where: { code: late.code }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await call(admin1, "POST", "/waiting-displays", { name: "Too late", code: late.code })).status, 404); assert.equal((await ask(late.token)).body.code, "CODE_OVER");
    assert.equal((await call(admin1, "DELETE", `/waiting-displays/${made.body.display.id}`)).status, 200);
  });

  it("shows tokens, doctors and rooms, and nothing that says who somebody is", async () => {
    await call(admin1, "PUT", "/settings/waiting-room", { rooms: { [T.doctor.id]: "Room 2" } });
    const mine = await arrive(NAME, T.doctor.id, PHONE), other = await arrive("Second Waiting", null);
    let s = await screen();
    assert.equal(s.status, 200); assert.deepEqual(s.body.now, []);
    assert.deepEqual(s.body.waiting, [{ token: mine.tokenNo, doctor: "Dr tv", room: "Room 2" }, { token: other.tokenNo, doctor: null, room: null }]);
    await call(doctor, "POST", "/desk/call-next");
    s = await screen();
    assert.equal(s.body.now[0].token, mine.tokenNo); assert.equal(s.body.now[0].room, "Room 2"); assert.ok(s.body.now[0].calledAt);
    for (const secret of ["Lakshmi", "Narayanan", PHONE, mine.patient.patientNo, "Private reason", "paise", "Paise", mine.id, "patient"]) assert.ok(!s.text.includes(secret), `${secret} is on the screen`);
  });

  it("a second call moves the time, so the screen announces it again; a doctor's older token makes way for the newer", async () => {
    const before = (await screen()).body.now[0].calledAt, visit = await inTenant((tx) => tx.appointment.findFirstOrThrow({ where: { status: "IN_PROGRESS" } }));
    await new Promise((r) => setTimeout(r, 15));
    await call(doctor, "POST", `/appointments/${visit.id}/call`);
    assert.ok(new Date((await screen()).body.now[0].calledAt) > new Date(before));
    const next = await arrive("Third Waiting", T.doctor.id); await call(doctor, "POST", "/desk/call-next");
    const now = (await screen()).body.now; assert.deepEqual(now.map((n: { token: number }) => n.token), [next.tokenNo]);
  });

  it("shows a first name and an initial only after the hospital has said so", async () => {
    assert.equal((await call(desk, "PUT", "/settings/waiting-room", { showNames: true })).status, 403);
    await call(admin1, "PUT", "/settings/waiting-room", { showNames: true });
    const v = await arrive(NAME, T.doctor.id);
    const s = await screen(), row = s.body.waiting.find((w: { token: number }) => w.token === v.tokenNo);
    assert.equal(row.name, "Lakshmi N."); assert.equal(row.room, "Room 2", "changing one setting leaves the other"); assert.ok(!s.text.includes("Narayanan"));
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "settings.waiting_room" } })), 1);
    await call(admin1, "PUT", "/settings/waiting-room", { showNames: false });
    assert.ok(!(await screen()).text.includes("Lakshmi"));
    assert.equal(maskedName("Smt. Asha Devi Rao"), "Asha R."); assert.equal(maskedName("Asha"), "A.");
  });

  it("can be kept to some doctors", async () => {
    const other = await addStaff(T, "DOCTOR", "Dr Upstairs"); const up = await arrive("Upstairs Patient", other.id);
    assert.equal((await call(admin1, "PATCH", `/waiting-displays/${id}`, { doctorIds: [T.doctor.id] })).status, 200);
    assert.ok(!(await screen()).body.waiting.some((w: { token: number }) => w.token === up.tokenNo));
  });

  it("its link opens nothing else, and staff sign-ins do not open it", async () => {
    for (const url of ["/me", "/appointments", "/patients", "/workspace", "/analytics/overview"]) assert.equal((await app.inject({ method: "GET", url, headers: { authorization: `Display ${key}` } })).statusCode, 401, url);
    assert.equal((await app.inject({ method: "GET", url: "/public/display", headers: auth(admin1) })).statusCode, 401);
    const [tid, secret] = key.split(".");
    for (const k of [`${O.tenantId}.${secret}`, `${tid}.${"A".repeat(43)}`, "x", ""]) assert.equal((await screen(k)).body.code, "DISPLAY_ENDED");
  });

  it("stops the moment it is ended, and stays ended", async () => {
    assert.equal((await call(admin1, "DELETE", `/waiting-displays/${id}`)).status, 200);
    const s = await screen(); assert.equal(s.status, 401); assert.equal(s.body.code, "DISPLAY_ENDED");
    assert.equal((await call(admin1, "DELETE", `/waiting-displays/${id}`)).status, 404);
    assert.deepEqual((await call(admin1, "GET", "/waiting-displays")).body.displays, []);
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRaw`DELETE FROM hms.waiting_displays`; }), /permission denied/);
  });
});
