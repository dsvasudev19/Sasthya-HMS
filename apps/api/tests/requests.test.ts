import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, owner: string, doctor: string, desk: string;

before(async () => {
  app = await makeApp();
  T = await makeTenant("requests");
  owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
  doctor = await staffToken(app, T.doctor.phone);
  desk = await staffToken(app, T.receptionist.phone);
});
after(async () => { await app.close(); await cleanupTenant(T); await admin.$disconnect(); await appDb.$disconnect(); });

/** Exactly what a browser sends for a button with nothing to say: labelled as JSON, zero bytes long. */
const press = (token: string, url: string, method: "POST" | "DELETE" = "POST") => app.inject({ method, url, headers: { ...auth(token), "content-type": "application/json" }, payload: "" });
const send = (token: string, method: "POST" | "PUT" | "PATCH", url: string, payload: object) => app.inject({ method, url, headers: auth(token), payload });

describe("requests without a body", () => {
  it("completes a visit and voids a bill", async () => {
    const p = (await send(desk, "POST", "/patients", { fullName: "Asha Patil" })).json();
    const appt = (await send(desk, "POST", "/appointments", { patientId: p.id, doctorId: T.doctor.id, scheduledAt: new Date().toISOString() })).json();
    await send(desk, "PATCH", `/appointments/${appt.id}`, { status: "CHECKED_IN" });
    await send(doctor, "PUT", `/appointments/${appt.id}/consultation`, { diagnosis: "Viral fever" });
    const done = await press(doctor, `/appointments/${appt.id}/consultation/complete`);
    assert.equal(done.statusCode, 200, done.body);
    assert.ok(done.json().rxNo);

    const inv = (await send(desk, "POST", "/invoices", { patientId: p.id, lines: [{ description: "Dressing", unitPaise: 10_000 }] })).json();
    const voided = await press(owner, `/invoices/${inv.id}/void`);
    assert.equal(voided.statusCode, 200, voided.body);
    assert.equal(voided.json().status, "VOID");
  });

  it("still refuses JSON that is broken or tries to poison the prototype", async () => {
    const bad = (payload: string) => app.inject({ method: "POST", url: "/patients", headers: { ...auth(desk), "content-type": "application/json" }, payload });
    assert.equal((await bad("{nope")).statusCode, 400);
    assert.equal((await bad('{"fullName":"Asha Patil","__proto__":{"x":1}}')).statusCode, 400);
    assert.equal((await press(desk, "/patients")).statusCode, 400, "a route that needs input says so rather than failing");
  });
});
