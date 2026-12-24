import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, A: Fixture, B: Fixture, rec = "", adm = "", other = "";
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
const reg = async (token: string, o: object) => { const r = await call(token, "POST", "/patients", { notDuplicate: true, ageYears: 40, ...o }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string; patientNo: string; createdAt: string }; };
const find = async (q: string, token = rec) => ((await call(token, "GET", `/patients?q=${encodeURIComponent(q)}`)).body as { fullName: string }[]).map((p) => p.fullName).sort();
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });

before(async () => {
  app = await makeApp(); A = await makeTenant("find-a"); B = await makeTenant("find-b");
  await admin.tenant.updateMany({ where: { id: { in: [A.tenantId, B.tenantId] } }, data: { planCode: "UNLIMITED" } });
  rec = await staffToken(app, A.receptionist.phone); other = await staffToken(app, B.receptionist.phone); adm = await staffToken(app, (await addStaff(A, "ADMIN", "Find Admin")).phone);
});
after(async () => { await cleanupTenant(A); await cleanupTenant(B); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("finding a patient by what is typed", () => {
  it("finds by any part of the name, in any order and any script, and by the number and the phone", async () => {
    const lak = await reg(rec, { fullName: "Lakshmi Narayan Iyer", phone: "9812345678" });
    await reg(rec, { fullName: "Lakhan Singh" }); await reg(rec, { fullName: "सुनीता देवी" }); await reg(rec, { fullName: "Anne-Marie D'Souza" });
    assert.deepEqual(await find("lak"), ["Lakhan Singh", "Lakshmi Narayan Iyer"]);
    assert.deepEqual(await find("IYER lak"), ["Lakshmi Narayan Iyer"]);
    assert.deepEqual(await find("lakshmi narayan"), ["Lakshmi Narayan Iyer"]);
    assert.deepEqual(await find("सुनी"), ["सुनीता देवी"]); assert.deepEqual(await find("देवी"), ["सुनीता देवी"]);
    assert.deepEqual(await find("d'souza"), ["Anne-Marie D'Souza"]); assert.deepEqual(await find("marie"), ["Anne-Marie D'Souza"]);
    for (const q of ["98123", "5678", "345678", "+91 98123 45678", "09812345678", lak.patientNo, lak.patientNo.toLowerCase(), String(parseInt(lak.patientNo.split("-").pop()!, 10))])
      assert.ok((await find(q)).includes("Lakshmi Narayan Iyer"), `should find by "${q}"`);
    assert.deepEqual(await find("lak%"), []); assert.deepEqual(await find("zzz"), []); assert.deepEqual(await find("' OR 1=1 --"), []);
  });
  it("follows a change of name or phone", async () => {
    const p = await reg(rec, { fullName: "Kavita Rao", phone: "9700011122" });
    const r = await call(rec, "PATCH", `/patients/${p.id}`, { fullName: "Kavita Menon", phone: "9700033344" }); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await find("rao"), []); assert.deepEqual(await find("menon"), ["Kavita Menon"]);
    assert.deepEqual(await find("9700011122"), []); assert.deepEqual(await find("33344"), ["Kavita Menon"]);
  });
  it("finds the kept record by the number of the one that was joined with it, also after the name changes", async () => {
    const keep = await reg(rec, { fullName: "Ramesh Gupta" }), old = await reg(rec, { fullName: "Ramess Guptaa" });
    assert.equal((await call(adm, "POST", `/patients/${keep.id}/merge`, { retiredId: old.id, reason: "Same person, registered twice" })).status, 200);
    assert.deepEqual(await find(old.patientNo), ["Ramesh Gupta"]); assert.deepEqual(await find("ramess"), []);
    await call(rec, "PATCH", `/patients/${keep.id}`, { fullName: "Ramesh Kumar Gupta" });
    assert.deepEqual(await find(old.patientNo), ["Ramesh Kumar Gupta"]);
  });
  it("shows nothing of another hospital, and keeps no key for it either", async () => {
    await reg(other, { fullName: "Lakshmi Elsewhere", phone: "9812345678" });
    assert.deepEqual(await find("elsewhere"), []); assert.deepEqual(await find("elsewhere", other), ["Lakshmi Elsewhere"]);
    assert.ok(!(await find("98123")).includes("Lakshmi Elsewhere"));
    assert.equal(await inTenant(A, (tx) => tx.searchKey.count({ where: { key: "elsewhere" } })), 0);
  });
});

describe("finding a bill", () => {
  it("by its number, the patient, the name on a counter bill and a credit note's number, within the other filters", async () => {
    const p = await reg(rec, { fullName: "Billable Bharti" }), line = [{ description: "Dressing", quantity: 1, unitPaise: 20_000 }];
    const mine = await call(rec, "POST", "/invoices", { patientId: p.id, lines: line }); assert.equal(mine.status, 201, JSON.stringify(mine.body));
    const walkIn = await inTenant(A, async (tx) => {
      const branchId = (await tx.branch.findFirstOrThrow()).id, i = await tx.invoice.create({ data: { tenantId: A.tenantId, branchId, invoiceNo: "T-9-00771", customerName: "Counter Chandran", subtotalPaise: 100, totalPaise: 100 } });
      await tx.$executeRaw`INSERT INTO hms.search_keys (tenant_id, kind, key, ref_id) SELECT ${A.tenantId}::uuid, 'invoice', w, ${i.id}::uuid FROM hms.search_number('CN-9-00042') w`; return i;
    });
    const bills = async (qs: string, token = rec) => ((await call(token, "GET", `/invoices?${qs}`)).body as { id: string }[]).map((i) => i.id);
    assert.deepEqual(await bills("q=bharti"), [mine.body.id]); assert.deepEqual(await bills(`q=${mine.body.invoiceNo}`), [mine.body.id]);
    assert.deepEqual(await bills("q=chandran"), [walkIn.id]); assert.deepEqual(await bills("q=00771"), [walkIn.id]); assert.deepEqual(await bills("q=cn-9-00042"), [walkIn.id]);
    assert.deepEqual(await bills("q=chandran&status=PAID"), []); assert.deepEqual(await bills("q=nobody"), []);
    assert.deepEqual(await bills("q=chandran", other), []);
    const newest = (await call(rec, "GET", "/invoices")).body as { id: string; createdAt: string }[]; assert.equal(newest.length, 2);
    assert.deepEqual(await bills(`before=${encodeURIComponent(newest[0]!.createdAt)}`), [newest[1]!.id]);
  });
});

describe("older rows and other numbers", () => {
  it("gives the next older patients and lab orders from where the last list ended", async () => {
    for (let i = 0; i < 52; i++) await reg(rec, { fullName: `Page ${String(i).padStart(2, "0")}` });
    const names = (r: { body: unknown }) => (r.body as { fullName: string; createdAt: string }[]);
    const one = names(await call(rec, "GET", "/patients?q=page")), two = names(await call(rec, "GET", `/patients?q=page&before=${encodeURIComponent(one.at(-1)!.createdAt)}`));
    assert.equal(one.length, 50); assert.deepEqual(two.map((p) => p.fullName), ["Page 01", "Page 00"]);
    assert.equal(names(await call(rec, "GET", `/patients?before=${encodeURIComponent(one.at(-1)!.createdAt)}`))[0]!.fullName, "Page 01");
    assert.equal((await call(rec, "GET", "/patients?before=yesterday")).status, 400);
    // Rows made in the same moment are told apart by their id, so none is left out.
    await inTenant(A, (tx) => tx.patient.updateMany({ where: { fullName: { startsWith: "Page " } }, data: { createdAt: new Date("2026-01-05T04:00:00Z") } }));
    const seen = new Set<string>(); let before = "";
    for (let i = 0; i < 3; i++) for (const p of (await call(rec, "GET", `/patients?q=page${before}`)).body as { id: string; createdAt: string }[]) { assert.ok(!seen.has(p.id)); seen.add(p.id); before = `&before=${p.createdAt}~${p.id}`; }
    assert.equal(seen.size, 52);
  });
  it("finds a lab order by the end of its number and counts what is open", async () => {
    const tech = await staffToken(app, (await addStaff(A, "LAB_TECH", "Find Tech")).phone);
    const p = await reg(rec, { fullName: "Lab Person" }), testIds = [(await call(tech, "GET", "/lab/tests")).body[0].id];
    const orders: { orderNo: string; id: string }[] = [];
    for (let i = 0; i < 3; i++) { const r = await call(tech, "POST", "/lab/orders", { patientId: p.id, testIds }); assert.equal(r.status, 201, JSON.stringify(r.body)); orders.push(r.body); }
    const open = await call(tech, "GET", "/lab/orders?status=ORDERED"); assert.deepEqual(open.body.map((o: { id: string }) => o.id), orders.map((o) => o.id).reverse());
    assert.equal((await call(tech, "GET", "/lab/orders?status=RELEASED")).body.length, 0);
    assert.equal((await call(tech, "GET", "/lab/stats")).body.ordered, 3);
    const hit = await call(adm, "GET", `/search?q=${orders[1]!.orderNo.slice(-4)}`); assert.deepEqual(hit.body.lab.map((o: { orderNo: string }) => o.orderNo), [orders[1]!.orderNo]);
  });
});
