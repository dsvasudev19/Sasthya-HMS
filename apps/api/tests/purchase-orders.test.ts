import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, pharm = "", sup = "", a = "", b = "", n = 0;
const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
const call = async (method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(pharm), payload: payload as object | undefined }); return { status: r.statusCode, body: r.json() }; };
const expiryDate = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10);
const order = async (lines: [string, number][] = [[a, 100], [b, 20]]) => (await call("POST", "/purchase-orders", { supplierId: sup, placeOrder: true, lines: lines.map(([medicineId, qty]) => ({ medicineId, qty, costPaise: 100 })) })).body.id as string;
const receive = (poId: string | undefined, lines: [string, number][], extra: object = {}) => call("POST", "/goods-receipts", { supplierId: sup, poId, lines: lines.map(([medicineId, qty]) => ({ medicineId, qty, costPaise: 100, batchNo: `B${++n}`, expiryDate })), ...extra });
const po = async (id: string) => (await call("GET", `/purchase-orders/${id}`)).body as { status: string; receivedPercent: number; closeReason: string | null; receipts: unknown[]; lines: { medicineId: string; qty: number; receivedQty: number; pendingQty: number }[] };
const onHand = (medicineId: string) => inTenant(async (tx) => (await tx.stockBatch.aggregate({ where: { medicineId }, _sum: { qtyOnHand: true } }))._sum.qtyOnHand ?? 0);

before(async () => {
  app = await makeApp(); T = await makeTenant("po"); pharm = await staffToken(app, (await addStaff(T, "PHARMACIST", "Po Pharm")).phone);
  sup = (await call("POST", "/suppliers", { name: "Part Supplier" })).body.id;
  a = (await call("POST", "/medicines", { name: "Partol", pricePaise: 100 })).body.id; b = (await call("POST", "/medicines", { name: "Wholol", pricePaise: 100 })).body.id;
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("an order that arrives in parts", () => {
  it("stays open with what is still due on each line, until everything has come", async () => {
    const id = await order(), first = await receive(id, [[a, 60], [b, 20]]);
    assert.equal(first.status, 201); assert.equal(first.body.po.status, "PARTIAL");
    let p = await po(id); const line = (m: string) => p.lines.find((l) => l.medicineId === m)!;
    assert.deepEqual([p.status, line(a).receivedQty, line(a).pendingQty, line(b).pendingQty, p.receivedPercent], ["PARTIAL", 60, 40, 0, 67]);
    assert.equal((await call("POST", `/purchase-orders/${id}/cancel`, {})).body.code, "PARTLY_RECEIVED", "what has come cannot be un-ordered");
    assert.equal((await call("GET", "/purchase-orders?status=PARTIAL")).body.length, 1);
    assert.equal((await receive(id, [[a, 40]])).body.po.status, "RECEIVED"); p = await po(id);
    assert.deepEqual([p.status, p.receipts.length, line(a).pendingQty], ["RECEIVED", 2, 0]); assert.equal((await receive(id, [[a, 1]])).status, 409, "finished");
    assert.equal(await onHand(a), 100);
  });
  it("asks about a little extra, refuses a lot, and refuses what was not ordered, without touching stock", async () => {
    const id = await order([[a, 100]]), before = await onHand(a);
    const more = await receive(id, [[a, 105]]); assert.deepEqual([more.status, more.body.code, more.body.extra[0].pending], [409, "CONFIRM_EXTRA", 100]);
    const lots = await receive(id, [[a, 111]], { acceptExtra: true }); assert.deepEqual([lots.status, lots.body.code], [409, "OVER_RECEIPT"]); assert.match(lots.body.error, /Partol: 111 received, but only 100 of 100 are still due/);
    assert.equal((await receive(id, [[a, 10], [b, 1]])).body.code, "NOT_ON_ORDER"); assert.equal(await onHand(a), before);
    assert.equal((await receive(id, [[a, 50]])).status, 201); assert.equal((await receive(id, [[a, 61]], { acceptExtra: true })).body.code, "OVER_RECEIPT", "counted together with what came before");
    assert.equal((await receive(id, [[a, 30], [a, 30]], { acceptExtra: true })).body.po.status, "RECEIVED", "two batches of one medicine, ten in all over the order");
    assert.equal((await receive(undefined, [[a, 500]])).status, 201, "goods without an order are not measured against one");
  });
  it("two deliveries booked in at the same moment are both counted, or the second is told", async () => {
    const id = await order([[a, 100]]), r = await Promise.all([receive(id, [[a, 60]]), receive(id, [[a, 60]])]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]); assert.equal((await po(id)).lines[0]!.receivedQty, 60);
    const both = await order([[a, 100]]), s = await Promise.all([receive(both, [[a, 40]]), receive(both, [[a, 60]])]); assert.deepEqual(s.map((x) => x.status), [201, 201]); assert.equal((await po(both)).status, "RECEIVED");
  });
  it("can be closed short with a reason, once something has come", async () => {
    const id = await order(); assert.equal((await call("POST", `/purchase-orders/${id}/close`, { reason: "No stock" })).status, 409, "nothing came: cancel it instead");
    await receive(id, [[a, 10]]); assert.equal((await call("POST", `/purchase-orders/${id}/close`, {})).status, 400);
    assert.equal((await call("POST", `/purchase-orders/${id}/close`, { reason: "Supplier is out of stock" })).body.status, "CLOSED"); const p = await po(id);
    assert.deepEqual([p.status, p.closeReason, p.lines.every((l) => l.pendingQty === 0)], ["CLOSED", "Supplier is out of stock", true]); assert.equal((await receive(id, [[a, 1]])).status, 409);
    assert.equal(await inTenant((tx) => tx.auditLog.count({ where: { action: "po.close_short", entityId: id } })), 1);
  });
  it("lists a medicine once", async () => { assert.equal((await call("POST", "/purchase-orders", { supplierId: sup, lines: [{ medicineId: a, qty: 1, costPaise: 1 }, { medicineId: a, qty: 2, costPaise: 1 }] })).status, 400); });
});
