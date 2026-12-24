import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

let app: Awaited<ReturnType<typeof makeApp>>, T: Fixture, rec = "";
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
before(async () => { app = await makeApp(); T = await makeTenant("cardlist"); rec = await staffToken(app, T.receptionist.phone); });
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("the list of health cards", () => {
  it("gives the newest first and the older ones a page at a time, each card once", async () => {
    const plan = (await call(rec, "GET", "/card-plans")).body.find((p: { type: string }) => p.type === "INDIVIDUAL");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await call(rec, "POST", "/patients", { fullName: `Card Holder ${"ABC"[i]}`, notDuplicate: true });
      const c = await call(rec, "POST", "/cards", { planId: plan.id, ownerPatientId: p.body.id, paymentMethod: "CASH" });
      assert.equal(c.status, 201, JSON.stringify(c.body)); ids.push(c.body.id);
    }
    const all = (await call(rec, "GET", "/cards")).body as { id: string; createdAt: string }[];
    assert.deepEqual(all.map((c) => c.id), [...ids].reverse());
    const older = (await call(rec, "GET", `/cards?before=${encodeURIComponent(`${all[0]!.createdAt}~${all[0]!.id}`)}`)).body as { id: string }[];
    assert.deepEqual(older.map((c) => c.id), [ids[1], ids[0]]);
    assert.equal((await call(rec, "GET", "/cards?before=yesterday")).status, 400);
  });
});
