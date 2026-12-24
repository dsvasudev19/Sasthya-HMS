import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TenantTx } from "@hms/db";
import { checkBooks } from "../src/accounting";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

/** A small hospital with a price list, stock and one of each role, for tests about money. */
export type App = Awaited<ReturnType<typeof makeApp>>;
export interface Res { status: number; body: any; headers: Record<string, unknown> } // eslint-disable-line @typescript-eslint/no-explicit-any
export type Call = (token: string, method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: unknown, key?: string) => Promise<Res>;

export const caller = (app: App): Call => async (token, method, url, payload, key) => {
  const res = await app.inject({ method, url, headers: { ...auth(token), ...(key ? { "idempotency-key": key } : {}) }, payload: payload as object | undefined });
  return { status: res.statusCode, body: res.headers["content-type"]?.toString().includes("json") ? res.json() : res.rawPayload, headers: res.headers };
};
export const inDays = (n: number) => new Date(Date.now() + 19_800_000 + n * 86_400_000).toISOString().slice(0, 10);

export async function hospital(name: string) {
  const app = await makeApp();
  const T: Fixture = await makeTenant(name);
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  const call = caller(app);
  const [adminUser, ownerUser, pharmUser] = [await addStaff(T, "ADMIN", "Asha Admin"), await addStaff(T, "OWNER", "Om Owner"), await addStaff(T, "PHARMACIST", "Priya Pharmacist")];
  const rec = await staffToken(app, T.receptionist.phone), doc = await staffToken(app, T.doctor.phone), adm = await staffToken(app, adminUser.phone), owner = await staffToken(app, ownerUser.phone), pharm = await staffToken(app, pharmUser.phone);
  const ok = async (p: Promise<Res>, status = 201) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
  const raw = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
  const patient = async (n: string): Promise<{ id: string; phone: string }> => noKnownAllergies(T, await ok(call(rec, "POST", "/patients", { fullName: n, phone: newPhone() })));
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
  const ledgerHolds = async () => assert.deepEqual((await raw((tx) => offBooks(tx, T.tenantId))).stock, [], "every batch equals the sum of its movements");
  const done = async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); };
  return { app, T, call, ok, raw, rec, doc, adm, owner, pharm, users: { adm: adminUser.id, owner: ownerUser.id, pharm: pharmUser.id }, patient, bill, deposit, medicine, shift, today, ledgerHolds, done, key: () => randomUUID() };
}
export type Hospital = Awaited<ReturnType<typeof hospital>>;

/** Everything that has to be true of a hospital's money and stock at any moment: the rows for which it is not. */
export const offBooks = async (tx: TenantTx, tenantId: string) => ({
  bills: await tx.$queryRaw`SELECT i.invoice_no, i.total_paise, i.paid_paise, i.credited_paise, i.refunded_paise, i.status::text FROM hms.invoices i WHERE i.tenant_id = ${tenantId}::uuid AND NOT (
      i.paid_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments p WHERE p.invoice_id = i.id) AND i.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds r WHERE r.invoice_id = i.id)
      AND i.paid_paise + i.credited_paise <= i.total_paise AND i.refunded_paise <= i.paid_paise AND i.paid_paise >= 0
      AND (i.status <> 'VOID' OR i.paid_paise = 0) AND (i.status NOT IN ('UNPAID', 'PARTIAL') OR i.paid_paise + i.credited_paise < i.total_paise) AND (i.status <> 'PAID' OR i.paid_paise + i.credited_paise = i.total_paise))`,
  deposits: await tx.$queryRaw`SELECT a.receipt_no FROM hms.patient_advances a WHERE a.tenant_id = ${tenantId}::uuid AND NOT (a.balance_paise = a.amount_paise - a.applied_paise - a.refunded_paise AND a.balance_paise >= 0
      AND a.applied_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_allocations l WHERE l.advance_id = a.id) AND a.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_refunds x WHERE x.advance_id = a.id))`,
  // What a bill took from deposits: payments of that kind less refunds that went back.
  links: await tx.$queryRaw`SELECT i.invoice_no FROM hms.invoices i WHERE i.tenant_id = ${tenantId}::uuid AND (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_allocations l WHERE l.invoice_id = i.id)
      <> (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments p WHERE p.invoice_id = i.id AND p.kind = 'ADVANCE') - (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds r WHERE r.invoice_id = i.id AND r.kind = 'TO_ADVANCE')`,
  stock: await tx.$queryRaw`SELECT b.batch_no, b.qty_on_hand, COALESCE(sum(m.qty), 0)::int AS moved FROM hms.stock_batches b LEFT JOIN hms.stock_movements m ON m.batch_id = b.id WHERE b.tenant_id = ${tenantId}::uuid GROUP BY b.id HAVING b.qty_on_hand <> COALESCE(sum(m.qty), 0)`,
});
export const IN_ORDER = { bills: [], deposits: [], links: [], stock: [] };

/** The vouchers for the accountant, day by day and bill by bill: both balance, agree with the GST summary and the day book, and leave exactly what is still open. */
export async function accountsHold(h: Hospital, when: string) {
  const today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
  const own = await h.raw(async (tx) => (await tx.$queryRaw<{ due: bigint; payers: bigint; deposits: bigint }[]>`SELECT (SELECT COALESCE(sum(total_paise - paid_paise - credited_paise) FILTER (WHERE status IN ('UNPAID', 'PARTIAL')), 0) FROM hms.invoices) AS due, (SELECT COALESCE(sum(balance_paise), 0) FROM hms.patient_advances) AS deposits,
      (SELECT COALESCE(sum(share_paise - received_paise - written_off_paise) FILTER (WHERE status = 'OPEN'), 0) FROM hms.company_charges) + (SELECT COALESCE(sum(approved_paise - settled_paise - tds_paise) FILTER (WHERE status = 'APPROVED' AND pay_to = 'HOSPITAL' AND invoice_id IS NOT NULL), 0) FROM hms.claims) AS payers`)[0]!);
  for (const detail of ["DAY", "BILL"] as const) for (const ledgers of [{}, { DISCOUNT: "Discounts" }]) {
    const c = await checkBooks(appDb, h.T.tenantId, { from: today, to: today, detail, names: false, ledgers });
    assert.ok(c.tallies, `${when}, ${detail}: ${c.lopsided} not balanced, ${JSON.stringify(c.sums.filter((s) => s.books !== s.elsewhere))}`);
    const left = (k: string) => { const l = c.ledgers.find((x) => x.key === k); return (l?.debitPaise ?? 0) - (l?.creditPaise ?? 0); };
    assert.equal(left("PATIENTS") + left("PAYERS"), Number(own.due), `${when}, ${detail}: what is still to collect`);
    assert.equal(left("DEPOSITS") + Number(own.deposits), 0, `${when}, ${detail}: deposits held`);
    assert.equal(left("PAYERS"), Number(own.payers), `${when}, ${detail}: what payers still owe`);
  }
}
