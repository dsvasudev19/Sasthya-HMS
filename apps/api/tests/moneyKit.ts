import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

/** A small hospital with a price list, stock and one of each role, for tests about money. */
export type App = Awaited<ReturnType<typeof makeApp>>;
export interface Res { status: number; body: any; headers: Record<string, unknown> } // eslint-disable-line @typescript-eslint/no-explicit-any
export type Call = (token: string, method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: unknown, key?: string) => Promise<Res>;

export const caller = (app: App): Call => async (token, method, url, payload, key) => {
  const res = await app.inject({ method, url, headers: { ...auth(token), ...(key ? { "idempotency-key": key } : {}) }, payload: payload as object | undefined });
  return { status: res.statusCode, body: res.headers["content-type"]?.toString().includes("json") ? res.json() : res.rawPayload, headers: res.headers };
};
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export async function hospital(name: string) {
  const app = await makeApp();
  const T: Fixture = await makeTenant(name);
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  const call = caller(app);
  const [adminUser, ownerUser, pharmUser] = [await addStaff(T, "ADMIN", "Asha Admin"), await addStaff(T, "OWNER", "Om Owner"), await addStaff(T, "PHARMACIST", "Priya Pharmacist")];
  const rec = await staffToken(app, T.receptionist.phone), doc = await staffToken(app, T.doctor.phone), adm = await staffToken(app, adminUser.phone), owner = await staffToken(app, ownerUser.phone), pharm = await staffToken(app, pharmUser.phone);
  const ok = async (p: Promise<Res>, status = 201) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
  const raw = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
  const patient = async (n: string): Promise<{ id: string }> => noKnownAllergies(T, await ok(call(rec, "POST", "/patients", { fullName: n, phone: newPhone() })));
  const bill = (patientId: string, rupees: number, method?: string, token = rec) => ok(call(token, "POST", "/invoices", { patientId, lines: [{ description: "Procedure", unitPaise: rupees * 100 }], payment: method ? { method } : undefined }));
  const deposit = (patientId: string, rupees: number, method = "CASH", token = rec) => ok(call(token, "POST", `/patients/${patientId}/advances`, { amountPaise: rupees * 100, method }));
  const medicine = async (n: string, pricePaise: number, qty: number, batches = 1): Promise<{ id: string }> => {
    const m = await ok(call(pharm, "POST", "/medicines", { name: n, genericName: "Paracetamol", pricePaise, reorderLevel: 0 }));
    for (let b = 1; b <= batches; b++) await ok(call(pharm, "POST", "/pharmacy/receipts", { medicineId: m.id, batchNo: `${n.slice(0, 3).toUpperCase()}${b}`, expiryDate: inDays(100 * b), qty: Math.floor(qty / batches), costPaise: Math.floor(pricePaise / 2) }));
    return m;
  };
  const shift = (cash = 0, token = pharm) => ok(call(token, "POST", "/pos/shifts/open", { openingCashPaise: cash }));
  const today = async () => (await ok(call(owner, "GET", "/billing/collections"), 200));
  /** The stock ledger adds up to what is on the shelf, batch by batch. */
  const ledgerHolds = async () => {
    const off = await raw((tx) => tx.$queryRaw<{ batch_no: string; on_hand: number; moved: bigint }[]>`
      SELECT b.batch_no, b.qty_on_hand AS on_hand, COALESCE(sum(m.qty), 0) AS moved FROM hms.stock_batches b LEFT JOIN hms.stock_movements m ON m.batch_id = b.id WHERE b.tenant_id = ${T.tenantId}::uuid GROUP BY b.id HAVING b.qty_on_hand <> COALESCE(sum(m.qty), 0)`);
    assert.deepEqual(off, [], "every batch equals the sum of its movements");
  };
  const done = async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); };
  return { app, T, call, ok, raw, rec, doc, adm, owner, pharm, users: { adm: adminUser.id, owner: ownerUser.id, pharm: pharmUser.id }, patient, bill, deposit, medicine, shift, today, ledgerHolds, done, key: () => randomUUID() };
}
export type Hospital = Awaited<ReturnType<typeof hospital>>;
