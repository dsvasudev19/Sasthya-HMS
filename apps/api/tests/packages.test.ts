import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", nurse = "", doc = "", other = "", north = "", lab = "";
let consult = "", dressing = "", tests: { id: string; name: string; pricePaise: number }[] = [], northId = "";

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body };
};
const newP = async (name: string) => (await call(rec, "POST", "/patients", { fullName: name, phone: newPhone() })).body.id as string;
const invoice = async (id: string) => (await call(rec, "GET", `/invoices/${id}`)).body;
const day = (n: number) => new Date(Date.now() + 19_800_000 + n * 86_400_000).toISOString().slice(0, 10);
const sql = (f: (tx: Parameters<Parameters<typeof admin.$transaction>[0]>[0]) => Promise<unknown>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await f(tx); });
let n = 0;
const make = async (o: object) => { const r = await call(adm, "POST", "/packages", { code: `P${++n}`, name: `Package ${n}`, kind: "PROCEDURE", pricePaise: 1_000_000, ...o }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.id as string; };
const sell = (patientId: string, packageId: string, o: object = {}, token = rec) => call(token, "POST", `/patients/${patientId}/packages`, { packageId, ...o });
const item = (s: { items: { kind: string; label: string; id: string }[] }, kind: string) => s.items.find((i) => i.kind === kind)!;

before(async () => {
  app = await makeApp();
  T = await makeTenant("pkg"); O = await makeTenant("pkg2");
  for (const feature of ["ipd", "insurance", "multi_branch"]) await admin.tenantFeatureOverride.create({ data: { tenantId: T.tenantId, feature, enabled: true, setBy: T.doctor.id } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Package Admin")).phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister")).phone);
  lab = await staffToken(app, (await addStaff(T, "LAB_TECH", "Technician")).phone);
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  other = await staffToken(app, (await addStaff(O, "ADMIN", "Other Admin")).phone);
  northId = (await call(adm, "POST", "/branches", { code: "NORTH", name: "North" })).body.id;
  const nd = await addStaff(T, "RECEPTIONIST", "North Desk"); await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: nd.id, branchId: northId } });
  north = await staffToken(app, nd.phone);
  consult = (await call(rec, "GET", "/fee-items")).body.find((f: { code: string }) => f.code === "CONSULT_IN_PERSON").id;
  await sql(async (tx) => { dressing = (await tx.feeItem.create({ data: { tenantId: T.tenantId, code: "DRESSING", name: "Dressing", kind: "SERVICE", pricePaise: 20_000 } })).id; });
  tests = (await call(rec, "GET", "/lab/tests")).body;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("setting up a package", () => {
  it("checks what goes in, who may change it, and where and when it is sold", async () => {
    const base = { code: "BAD", name: "Bad one", kind: "CHECKUP", pricePaise: 1000 };
    const add = (o: object, t = adm) => call(t, "POST", "/packages", { ...base, ...o });
    assert.equal((await add({ items: [{ kind: "LAB_TEST", labTestId: tests[0]!.id }] }, rec)).status, 403);
    assert.equal((await add({ items: [] })).status, 400);
    assert.equal((await add({ items: [{ kind: "MEDICINE", limitPaise: 0 }] })).status, 400);
    assert.equal((await add({ items: [{ kind: "LAB_TEST", labTestId: tests[0]!.id }, { kind: "LAB_TEST", labTestId: tests[0]!.id }] })).status, 400, "the same test twice");
    assert.equal((await add({ items: [{ kind: "FEE", feeItemId: T.doctor.id }] })).status, 404);
    const p = await make({ kind: "CHECKUP", items: [{ kind: "LAB_TEST", labTestId: tests[0]!.id }], branchIds: [northId] });
    const pid = await newP("Branch Buyer");
    assert.match((await sell(pid, p)).body.error, /not offered at this branch/);
    assert.ok(!(await call(rec, "GET", "/packages")).body.some((x: { id: string }) => x.id === p));
    assert.equal((await sell(pid, p, {}, north)).status, 201);
    await call(adm, "PATCH", `/packages/${p}`, { branchIds: [], onSaleUntil: day(-1) });
    assert.match((await sell(pid, p)).body.error, /not on sale/);
    assert.equal((await call(other, "PATCH", `/packages/${p}`, { active: false })).status, 404);
    assert.equal((await sell(pid, p, {}, other)).status, 404);
  });

  it("changing a package never changes one already sold", async () => {
    const p = await make({ items: [{ kind: "FEE", feeItemId: dressing, quantity: 3 }] }), pid = await newP("Old Terms");
    const s = (await sell(pid, p)).body;
    await call(adm, "PATCH", `/packages/${p}`, { pricePaise: 5, items: [{ kind: "FEE", feeItemId: consult, quantity: 1 }] });
    const after = (await call(rec, "GET", `/package-sales/${s.id}`)).body;
    assert.equal(after.pricePaise, 1_000_000); assert.equal(after.items[0].quantity, 3); assert.equal(after.items[0].label, "Dressing");
  });
});

describe("health checks", () => {
  it("orders the tests when sold, bills them once, and bills a test outside the package as usual", async () => {
    const [a, b, c] = tests as [typeof tests[0], typeof tests[0], typeof tests[0]];
    const p = await make({ kind: "CHECKUP", pricePaise: 99_900, items: [{ kind: "LAB_TEST", labTestId: a.id }, { kind: "LAB_TEST", labTestId: b.id, quantity: 2 }, { kind: "FEE", feeItemId: consult }] });
    const pid = await newP("Checkup Person"), before = (await call(rec, "GET", "/billing/collections")).body;
    const s = await sell(pid, p, { payment: { method: "UPI" } });
    assert.equal(s.status, 201, JSON.stringify(s.body)); assert.match(s.body.labOrder.orderNo, /^LAB-/);
    assert.equal(s.body.invoice.status, "PAID");
    const o = (await call(rec, "GET", `/lab/orders/${s.body.labOrder.id}`)).body;
    assert.equal(o.items.length, 2); assert.equal(o.invoice.totalPaise, 0, "the package's own bill carries the tests"); assert.equal(o.invoice.status, "PAID", "so the report is not held for payment");
    const after = (await call(rec, "GET", "/billing/collections")).body;
    assert.equal(after.billedPaise - before.billedPaise, 99_900); assert.equal(after.collectedPaise - before.collectedPaise, 99_900);
    // The doctor or the lab orders again: one is still in the package, the rest is extra.
    const more = (await call(rec, "POST", `/package-sales/${s.body.id}/lab-orders`, { testIds: [a.id, b.id, c.id] })).body;
    assert.equal(more.invoice.totalPaise, a.pricePaise + c.pricePaise);
    // The included visit.
    const appt = (await call(rec, "POST", "/appointments", { patientId: pid, doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + 1_800_000).toISOString() })).body;
    await call(rec, "PATCH", `/appointments/${appt.id}`, { status: "CHECKED_IN" });
    let d = (await call(rec, "GET", `/package-sales/${s.body.id}`)).body;
    assert.equal(d.progressPct, 100); assert.equal(d.uses.length, 4);
    assert.equal((await call(rec, "GET", `/invoices?patientId=${pid}`)).body[0].totalPaise, 0);
    // Cancelling the order or the visit gives the item back.
    assert.equal((await call(lab, "POST", `/lab/orders/${o.id}/cancel`, { reason: "Patient left" })).status, 200);
    d = (await call(rec, "GET", `/package-sales/${s.body.id}`)).body;
    assert.equal(d.items.filter((i: { kind: string }) => i.kind === "LAB_TEST").reduce((x: number, i: { usedQty: number }) => x + i.usedQty, 0), 1);
  });

  it("two orders racing for the last included test: one is covered, the other pays", async () => {
    const t = tests[3]!, p = await make({ kind: "CHECKUP", items: [{ kind: "LAB_TEST", labTestId: t.id }] }), pid = await newP("Racing Tests");
    await sell(pid, p, { orderTests: false });
    const r = await Promise.all([0, 1, 2].map(() => call(lab, "POST", "/lab/orders", { patientId: pid, testIds: [t.id] })));
    assert.deepEqual(r.map((x) => x.body.invoice.totalPaise).sort((x, y) => x - y), [0, t.pricePaise, t.pricePaise]);
  });
});

describe("using a package", () => {
  it("never lets more be used than was sold, however many people record it at once", async () => {
    const p = await make({ items: [{ kind: "FEE", feeItemId: dressing, quantity: 2 }] }), pid = await newP("Dressing Person");
    const s = (await sell(pid, p)).body, d = item(s, "FEE").id;
    const use = (q = 1, token = rec) => call(token, "POST", `/package-sales/${s.id}/uses`, { itemId: d, quantity: q });
    assert.equal((await use(3)).status, 409); assert.equal((await use(1, nurse)).status, 403);
    const r = await Promise.all([use(), use(), use(), use()]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 201, 409, 409]);
    assert.match(r.find((x) => x.status === 409)!.body.error, /as an extra/);
    await assert.rejects(sql((tx) => tx.$executeRaw`UPDATE hms.patient_package_items SET used_qty = 5 WHERE id = ${d}::uuid`), "the database refuses it as well");
    const u = (await call(rec, "GET", `/package-sales/${s.id}`)).body.uses;
    assert.equal((await call(rec, "POST", `/package-sales/${s.id}/uses/${u[0].id}/reverse`, { reason: "Wrong patient" })).body.items[0].usedQty, 1);
    assert.equal((await call(rec, "POST", `/package-sales/${s.id}/uses/${u[0].id}/reverse`, { reason: "Twice" })).status, 409);
  });

  it("stops at the last valid day, and in another branch or hospital", async () => {
    const p = await make({ items: [{ kind: "FEE", feeItemId: dressing, quantity: 2 }] }), pid = await newP("Expired Package"), s = (await sell(pid, p)).body;
    for (const t of [other, north]) assert.equal((await call(t, "GET", `/package-sales/${s.id}`)).status, 404);
    assert.equal((await call(north, "POST", `/package-sales/${s.id}/uses`, { itemId: s.items[0].id })).status, 404);
    await sql((tx) => tx.$executeRaw`UPDATE hms.patient_packages SET expires_on = ${day(-1)}::date WHERE id = ${s.id}::uuid`);
    assert.match((await call(rec, "POST", `/package-sales/${s.id}/uses`, { itemId: s.items[0].id })).body.error, /expired/);
    const done = (await call(rec, "POST", `/package-sales/${s.id}/complete`)).body;
    assert.deepEqual(done.unused, [{ label: "Dressing", left: 2, leftPaise: 40_000 }]);
  });

  it("pays for medicines at the counter up to the limit, and the patient pays the rest", async () => {
    const m = (await call(adm, "POST", "/medicines", { name: "Paracetamol 500", genericName: "Paracetamol", form: "TABLET", pricePaise: 1_000, reorderLevel: 0 })).body;
    assert.equal((await call(adm, "POST", "/pharmacy/receipts", { medicineId: m.id, batchNo: "B1", expiryDate: day(400), qty: 100 })).status, 201);
    const p = await make({ items: [{ kind: "MEDICINE", limitPaise: 15_000 }] }), pid = await newP("Medicine Person");
    await noKnownAllergies(T, { id: pid });
    const s = (await sell(pid, p)).body;
    assert.equal((await call(adm, "POST", "/pos/shifts/open", { openingCashPaise: 0 })).status, 201);
    const buy = (qty: number, paid: number, o: object = {}) => call(adm, "POST", "/pos/sales", { patientId: pid, items: [{ medicineId: m.id, qty }], packageSaleId: s.id, payments: paid ? [{ method: "CASH", amountPaise: paid }] : [], ...o });
    const offered = (token: string, patientId = pid) => call(token, "GET", `/pos/patients/${patientId}/packages`);
    assert.deepEqual((await offered(adm)).body.map((x: { id: string; leftPaise: number }) => [x.id, x.leftPaise]), [[s.id, 15_000]]);
    assert.equal((await offered(nurse)).status, 403); assert.equal((await offered(other)).status !== 200 || (await offered(other)).body.length === 0, true, "another hospital sees nothing");
    const one = await buy(10, 0); assert.equal(one.status, 201, JSON.stringify(one.body)); assert.equal(one.body.invoice.totalPaise, 0);
    const two = await buy(10, 5_000); assert.equal(two.status, 201); assert.equal(two.body.invoice.totalPaise, 5_000, "5,000 paise was left");
    assert.match((await buy(1, 0)).body.error, /used up/);
    assert.deepEqual((await offered(adm)).body, [], "nothing left to offer");
    assert.equal((await buy(1, 1_000, { patientId: await newP("Not Theirs") })).status, 409, "another patient's package");
    assert.equal((await call(rec, "GET", `/package-sales/${s.id}`)).body.items[0].usedPaise, 15_000);
    const lines = (await call(adm, "GET", `/pos/sales/${one.body.saleId}`)).body.lines;
    assert.equal((await call(adm, "POST", "/pos/returns", { dispenseId: one.body.saleId, reason: "Not needed", refundMethod: "CASH", items: lines.map((l: { id: string; qty: number }) => ({ dispenseLineId: l.id, qty: l.qty })) })).body.refundedPaise, 0, "the patient paid nothing for these");
    assert.equal((await call(rec, "GET", `/package-sales/${s.id}`)).body.items[0].usedPaise, 5_000, "taking everything back frees the limit");
  });
});

describe("a package on an inpatient bill", () => {
  it("covers its room days, is billed as one line with the extras, and the preview matches the bill", async () => {
    const w = (await call(adm, "POST", "/ipd/wards", { name: "Private", kind: "PRIVATE", dailyRatePaise: 400_000, bedCount: 2 })).body;
    const beds = (await call(rec, "GET", "/ipd/overview")).body.wards.find((x: { id: string }) => x.id === w.id).beds;
    const p = await make({ pricePaise: 5_000_000, items: [{ kind: "ROOM_DAY", wardKind: "PRIVATE", quantity: 3 }, { kind: "FEE", feeItemId: dressing, quantity: 2 }] }), pid = await newP("Surgery Person");
    const s = await sell(pid, p, { billing: "AT_DISCHARGE", deposit: { method: "UPI", amountPaise: 1_000_000 } });
    assert.equal(s.status, 201, JSON.stringify(s.body)); assert.equal(s.body.invoice, null);
    assert.equal((await call(rec, "GET", `/patients/${pid}/advances`)).body.availableBalancePaise, 1_000_000);
    const a = (await call(rec, "POST", "/ipd/admissions", { patientId: pid, bedId: beds[0].id, doctorId: T.doctor.id, reason: "Planned surgery" })).body;
    const account = async () => (await call(rec, "GET", `/ipd/admissions/${a.id}/account`)).body;
    assert.equal((await call(rec, "GET", `/ipd/admissions/${a.id}/packages`)).body.sales.length, 1); assert.equal((await account()).beds[0].inPackage, null, "nothing until it is tied to the stay");
    assert.equal((await call(rec, "POST", `/package-sales/${s.body.id}/admission`, { admissionId: a.id })).status, 200);
    await sql((tx) => tx.$executeRaw`UPDATE hms.bed_stays SET from_at = now() - interval '5 days' + interval '1 hour' WHERE admission_id = ${a.id}::uuid`);
    const seen = await account();
    assert.deepEqual([seen.beds[0].quantity, seen.beds[0].inPackage.quantity, seen.beds[0].toBill, seen.packages.length], [5, 3, 2, 1]);
    assert.equal(seen.stayPaise, 2 * 400_000 + 5_000_000);
    await call(rec, "POST", `/package-sales/${s.body.id}/uses`, { itemId: item(s.body, "FEE").id });
    const out = await call(adm, "POST", `/ipd/admissions/${a.id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Recovered well" }, extraCharges: [{ description: "Implant", amountPaise: 700_000 }] });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    // 5 days, 3 in the package: 2 x 4,000 extra, the implant, and the package.
    assert.equal(out.body.invoice.totalPaise, 2 * 400_000 + 700_000 + 5_000_000);
    const d = (await call(rec, "GET", `/package-sales/${s.body.id}`)).body;
    assert.equal(d.invoice.id, out.body.invoice.id); assert.equal(d.extrasPaise, 1_500_000);
    assert.equal(d.usedPaise, 3 * 400_000 + 20_000); assert.equal(d.marginPaise, 5_000_000 - 1_220_000);
    assert.equal((await call(rec, "POST", `/package-sales/${s.body.id}/cancel`, { reason: "Changed mind" })).status, 409, "it is on the inpatient bill now");
    const c = await call(rec, "POST", `/package-sales/${s.body.id}/complete`);
    assert.deepEqual(c.body.unused.map((x: { label: string; left: number }) => [x.label, x.left]), [["Dressing", 1]]);
    const r = (await call(adm, "GET", `/packages/report?from=${day(0)}&to=${day(0)}`)).body.packages.find((x: { packageId: string }) => x.packageId === p);
    assert.deepEqual([r.sold, r.incomePaise, r.usedPaise, r.differencePaise, r.unusedPaise], [1, 5_000_000, 1_220_000, 3_780_000, 20_000]);
  });
});

describe("cancelling a package", () => {
  const build = async (fee = 10) => make({ cancelFeePercent: fee, items: [{ kind: "FEE", feeItemId: dressing, quantity: 5 }] });
  const cancel = (id: string, o: object = {}, token = adm) => call(token, "POST", `/package-sales/${id}/cancel`, { reason: "Family decided against it", method: "CASH", ...o });

  it("hands back what was paid less what was used and the fee, once, and only by someone who may refund", async () => {
    const pid = await newP("Refund Person"), s = (await sell(pid, await build(), { payment: { method: "CASH" } })).body;
    await call(rec, "POST", `/package-sales/${s.id}/uses`, { itemId: s.items[0].id, quantity: 2 });
    assert.equal((await cancel(s.id, {}, rec)).status, 403);
    const r = await Promise.all([cancel(s.id), cancel(s.id)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    const done = r.find((x) => x.status === 200)!.body;
    assert.deepEqual([done.usedPaise, done.feePaise, done.refundPaise], [40_000, 100_000, 860_000]);
    assert.equal((await invoice(s.invoice.id)).refundedPaise, 860_000);
    assert.equal((await call(rec, "POST", `/package-sales/${s.id}/uses`, { itemId: s.items[0].id })).status, 409);
  });

  it("voids an unpaid bill, bills only what was used, and will not cancel over a half-paid one", async () => {
    const a = (await sell(await newP("Unpaid Unused"), await build(0))).body;
    assert.equal((await call(adm, "POST", `/invoices/${a.invoice.id}/void`)).status, 409, "a package's bill goes with the package");
    assert.equal((await cancel(a.id, {}, rec)).status, 200, "no money to hand back, so the desk can do it");
    assert.equal((await invoice(a.invoice.id)).status, "VOID");
    const pid = await newP("Unpaid Used"), b = (await sell(pid, await build(0))).body;
    await call(rec, "POST", `/package-sales/${b.id}/uses`, { itemId: b.items[0].id });
    const rb = (await cancel(b.id, {}, rec)).body;
    assert.ok(rb.billNo);
    const bills = (await call(rec, "GET", `/invoices?patientId=${pid}`)).body.filter((i: { status: string }) => i.status !== "VOID");
    assert.deepEqual(bills.map((i: { totalPaise: number }) => i.totalPaise), [20_000]);
    const c = (await sell(await newP("Half Paid"), await build(10), { payment: { method: "CASH", amountPaise: 300_000 } })).body;
    assert.match((await cancel(c.id)).body.error, /still open/);
    assert.equal((await cancel(c.id, { waiveFee: true })).body.refundPaise, 300_000);
    assert.equal((await invoice(c.invoice.id)).status, "REFUNDED");
  });
});
