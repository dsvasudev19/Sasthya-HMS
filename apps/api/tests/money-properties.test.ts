import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hospital, type Hospital } from "./moneyKit";

let h: Hospital;
before(async () => { h = await hospital("props"); });
after(async () => { await h.done(); });

/** A small repeatable random number generator, so a failing run can be run again: the seed is in the message. */
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Everything that has to be true of a hospital's money and stock at any moment. */
async function holds(when: string) {
  const off = await h.raw(async (tx) => ({
    bills: await tx.$queryRaw`SELECT i.invoice_no, i.total_paise, i.paid_paise, i.credited_paise, i.refunded_paise, i.status::text FROM hms.invoices i WHERE i.tenant_id = ${h.T.tenantId}::uuid AND NOT (
        i.paid_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments p WHERE p.invoice_id = i.id) AND i.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds r WHERE r.invoice_id = i.id)
        AND i.paid_paise + i.credited_paise <= i.total_paise AND i.refunded_paise <= i.paid_paise AND i.paid_paise >= 0
        AND (i.status <> 'VOID' OR i.paid_paise = 0) AND (i.status NOT IN ('UNPAID', 'PARTIAL') OR i.paid_paise + i.credited_paise < i.total_paise) AND (i.status <> 'PAID' OR i.paid_paise + i.credited_paise = i.total_paise))`,
    deposits: await tx.$queryRaw`SELECT a.receipt_no FROM hms.patient_advances a WHERE a.tenant_id = ${h.T.tenantId}::uuid AND NOT (a.balance_paise = a.amount_paise - a.applied_paise - a.refunded_paise AND a.balance_paise >= 0
        AND a.applied_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_allocations l WHERE l.advance_id = a.id) AND a.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_refunds x WHERE x.advance_id = a.id))`,
    // What a bill took from deposits: payments of that kind less refunds that went back.
    links: await tx.$queryRaw`SELECT i.invoice_no FROM hms.invoices i WHERE i.tenant_id = ${h.T.tenantId}::uuid AND (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_allocations l WHERE l.invoice_id = i.id)
        <> (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments p WHERE p.invoice_id = i.id AND p.kind = 'ADVANCE') - (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds r WHERE r.invoice_id = i.id AND r.kind = 'TO_ADVANCE')`,
  }));
  assert.deepEqual(off, { bills: [], deposits: [], links: [] }, when);
  await h.ledgerHolds();
}

describe("whatever people do, in whatever order", () => {
  it("the books balance after every step", { timeout: 240_000 }, async () => {
    const seed = Number(process.env["MONEY_SEED"] ?? Date.now() % 1_000_000);
    const rand = rng(seed), pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!, upTo = (n: number) => 1 + Math.floor(rand() * n);
    await h.shift(100_000);
    const meds = [await h.medicine("Prop A", 733, 3_000, 3), await h.medicine("Prop B", 1_250, 3_000, 2)];
    const people = [await h.patient("Prop One"), await h.patient("Prop Two")];
    /** What the money should be, kept by hand from what each answer said happened. */
    const till: Record<string, number> = { CASH: 0, UPI: 0, CARD: 0, CHEQUE: 0, BANK_TRANSFER: 0, INSURANCE: 0 };
    const bills: { id: string; saleId?: string }[] = [], deposits: { id: string; method: string }[] = [];
    let done = 0, refused = 0;
    const tried = (r: { status: number; body: { error?: string } }) => { if (r.status < 300) { done++; return true; } assert.ok(r.status < 500 && r.status !== 422, `seed ${seed}: ${r.status} ${JSON.stringify(r.body)}`); refused++; return false; };

    const steps: Record<string, () => Promise<void>> = {
      bill: async () => { const method = pick([undefined, "CASH", "UPI"]); const r = await h.call(h.owner, "POST", "/invoices", { patientId: pick(people).id, lines: [{ description: "Service", unitPaise: upTo(50_000), quantity: upTo(3) }], ...(rand() < 0.3 ? { discountPaise: upTo(500), discountReason: "Random" } : {}), payment: method ? { method } : undefined }); if (tried(r)) { bills.push({ id: r.body.id }); if (method) till[method]! += r.body.totalPaise; } },
      sale: async () => {
        const items = [{ medicineId: pick(meds).id, qty: upTo(12) }], method = pick(["CASH", "UPI", "CARD"]), part = rand() < 0.5 ? 0 : upTo(9_000), key = h.key();
        const send = () => h.call(h.pharm, "POST", "/pos/sales", { patientId: pick(people).id, items, ...(rand() < 0.3 ? { discountPercent: 3, discountReason: "Random" } : {}), payments: part ? [{ method, amountPaise: part }] : [] }, key);
        const r = await send(); if (tried(r)) { bills.push({ id: r.body.invoice.id, saleId: r.body.saleId }); till[method]! += part; }
      },
      deposit: async () => { const method = pick(["CASH", "UPI", "CARD"]), amountPaise = 99 + upTo(60_000); const r = await h.call(h.rec, "POST", `/patients/${pick(people).id}/advances`, { amountPaise, method }); if (tried(r)) { deposits.push({ id: r.body.id, method }); till[method]! += amountPaise; } },
      pay: async () => { if (!bills.length) return; const method = pick(["CASH", "UPI", "ADVANCE", "ADVANCE"]), amountPaise = upTo(40_000); const r = await h.call(h.rec, "POST", `/invoices/${pick(bills).id}/payments`, { amountPaise, method }); if (tried(r) && method !== "ADVANCE") till[method]! += amountPaise; },
      refund: async () => { if (!bills.length) return; const to = pick(["MONEY", "ADVANCE"]), method = pick(["CASH", "UPI"]), amountPaise = upTo(20_000); const r = await h.call(h.owner, "POST", `/invoices/${pick(bills).id}/refunds`, { amountPaise, to, method, otherMethodReason: "Random walk", reason: "Random" }); if (tried(r) && to === "MONEY") till[method]! -= amountPaise; },
      giveBack: async () => { if (!deposits.length) return; const d = pick(deposits), amountPaise = upTo(20_000); const r = await h.call(h.owner, "POST", `/advances/${d.id}/refunds`, { amountPaise, method: d.method, reason: "Random" }); if (tried(r)) till[d.method]! -= amountPaise; },
      void: async () => { if (!bills.length) return; tried(await h.call(h.owner, "POST", `/invoices/${pick(bills).id}/void`, { reason: "Random", medicinesReturned: true })); },
      return: async () => {
        const s = bills.filter((b) => b.saleId); if (!s.length) return;
        const saleId = pick(s).saleId!, line = pick((await h.call(h.pharm, "GET", `/pos/sales/${saleId}`)).body.lines as { id: string }[]);
        const method = pick(["CASH", "UPI", "ADVANCE"]);
        const r = await h.call(h.pharm, "POST", "/pos/returns", { dispenseId: saleId, items: [{ dispenseLineId: line.id, qty: upTo(6) }], reason: "Random", refundMethod: method, otherMethodReason: "Random walk" });
        if (tried(r) && method !== "ADVANCE") till[method]! -= r.body.refundedPaise;
      },
    };
    const names = Object.keys(steps);
    for (let round = 0; round < 45; round++) {
      // Some rounds one at a time, some with four people working at once on the same two patients.
      const now = Array.from({ length: rand() < 0.4 ? 1 : 4 }, () => pick(names));
      await Promise.all(now.map((n) => steps[n]!()));
      await holds(`seed ${seed}, round ${round}: ${now.join(", ")}`);
    }
    const day = await h.today();
    assert.deepEqual(day.byMethod, till, `seed ${seed}: the day's total by tender is what went in and out`);
    assert.equal(day.collectedPaise, Object.values(till).reduce((a, b) => a + b, 0));
    assert.ok(done > 40 && refused > 0, `seed ${seed}: ${done} done, ${refused} refused`);
  });
});
