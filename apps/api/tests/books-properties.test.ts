import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { gstLedger, gstSummary } from "../src/gstReports";
import { appDb, auth } from "./helpers";
import { accountsHold, hospital, inDays, type Hospital, type Res } from "./moneyKit";

/**
 * A hospital registered for GST, with two branches, companies, insurers, packages, cheques and stock that moves: hundreds of steps in random order, some
 * of them at the same moment. After every round the same money must be found whichever way it is added up.
 */
let h: Hospital, far = "";
before(async () => {
  h = await hospital("books");
  await h.ok(h.call(h.owner, "PUT", "/settings/profile", { legalName: "Books Care", gstin: "29ABCDE1234F1ZW" }), 200);
  far = (await h.ok(h.call(h.owner, "POST", "/branches", { code: "FAR", name: "Far branch" }))).id;
});
after(async () => { await h.done(); });

const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const today = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

/** Whatever is wrong with the books, row by row. */
const wrongRows = () => h.raw(async (tx) => ({
  bills: await tx.$queryRaw`SELECT i.invoice_no, i.total_paise, i.paid_paise, i.credited_paise, i.refunded_paise, i.status::text FROM hms.invoices i WHERE NOT (
      i.paid_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments p WHERE p.invoice_id = i.id) AND i.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds r WHERE r.invoice_id = i.id)
      AND i.paid_paise + i.credited_paise <= i.total_paise AND i.refunded_paise <= i.paid_paise AND i.paid_paise >= 0 AND (i.status <> 'VOID' OR i.paid_paise = 0)
      AND (i.status NOT IN ('UNPAID', 'PARTIAL') OR i.paid_paise + i.credited_paise < i.total_paise) AND (i.status <> 'PAID' OR i.paid_paise + i.credited_paise = i.total_paise))`,
  lines: await tx.$queryRaw`SELECT i.invoice_no, i.total_paise, i.tax_paise, l.* FROM hms.invoices i JOIN LATERAL (SELECT sum(value_paise + cgst_paise + sgst_paise + igst_paise) AS lines, sum(cgst_paise + sgst_paise + igst_paise) AS tax FROM hms.invoice_lines x WHERE x.invoice_id = i.id) l ON true WHERE l.lines <> i.total_paise OR l.tax <> i.tax_paise`,
  notes: await tx.$queryRaw`SELECT i.invoice_no, i.status::text, i.total_paise, i.refunded_paise, i.credited_paise, n.credited FROM hms.invoices i JOIN LATERAL (SELECT sum(total_paise) AS credited FROM hms.credit_notes c WHERE c.invoice_id = i.id) n ON true WHERE n.credited > i.total_paise OR (i.status = 'VOID' AND n.credited <> i.total_paise)`,
  // What a company or an insurer is still to pay is never more than what is open on the bill itself.
  company: await tx.$queryRaw`SELECT i.invoice_no, i.status::text, i.total_paise - i.paid_paise - i.credited_paise AS open, c.share_paise, c.received_paise, c.written_off_paise FROM hms.company_charges c JOIN hms.invoices i ON i.id = c.invoice_id
      WHERE c.received_paise + c.written_off_paise > c.share_paise OR (c.status = 'OPEN' AND c.share_paise - c.received_paise - c.written_off_paise > CASE WHEN i.status IN ('UNPAID', 'PARTIAL') THEN i.total_paise - i.paid_paise - i.credited_paise ELSE 0 END)`,
  receipts: await tx.$queryRaw`SELECT r.reference FROM hms.company_receipts r WHERE r.cheque_status IS DISTINCT FROM 'BOUNCED' AND (r.matched_paise > r.amount_paise OR r.matched_paise <> (SELECT COALESCE(sum(amount_paise), 0) FROM hms.company_allocations a WHERE a.receipt_id = r.id))`,
  claims: await tx.$queryRaw`SELECT c.claim_no, c.status, c.claimed_paise, c.approved_paise, c.settled_paise, c.tds_paise, c.disallowed_paise FROM hms.claims c WHERE c.settled_paise + c.tds_paise > c.approved_paise
      OR c.settled_paise <> (SELECT COALESCE(sum(s.amount_paise), 0) FROM hms.claim_settlements s WHERE s.claim_id = c.id)`,
  deposits: await tx.$queryRaw`SELECT a.receipt_no FROM hms.patient_advances a WHERE NOT (a.balance_paise = a.amount_paise - a.applied_paise - a.refunded_paise AND a.balance_paise >= 0
      AND a.applied_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_allocations l WHERE l.advance_id = a.id) AND a.refunded_paise = (SELECT COALESCE(sum(amount_paise), 0) FROM hms.advance_refunds x WHERE x.advance_id = a.id))`,
  packages: await tx.$queryRaw`SELECT s.sale_no, i.label, i.quantity, i.used_qty FROM hms.patient_package_items i JOIN hms.patient_packages s ON s.id = i.sale_id WHERE i.used_qty > i.quantity OR i.used_qty < 0 OR i.used_qty <> (SELECT COALESCE(sum(quantity), 0) FROM hms.package_uses u WHERE u.item_id = i.id AND u.reversed_at IS NULL)`,
  shelf: await tx.$queryRaw`SELECT batch_no, qty_on_hand FROM hms.stock_batches WHERE qty_on_hand < 0`,
}));
const CLEAN = { bills: [], lines: [], notes: [], company: [], receipts: [], claims: [], deposits: [], packages: [], shelf: [] };

/** Bills, the GST summary, the day's page, the dashboard and the patients' own pages, each worked out by its own code. */
async function sameEverywhere(when: string, people: { id: string }[], expected?: Record<string, number>) {
  const own = await h.raw(async (tx) => {
    const [b] = await tx.$queryRaw<{ billed: bigint; tax: bigint; due: bigint }[]>`SELECT COALESCE(sum(total_paise) FILTER (WHERE status <> 'VOID'), 0) AS billed, COALESCE(sum(tax_paise) FILTER (WHERE status <> 'VOID'), 0) AS tax, COALESCE(sum(total_paise - paid_paise - credited_paise) FILTER (WHERE status IN ('UNPAID', 'PARTIAL')), 0) AS due FROM hms.invoices`;
    const [n] = await tx.$queryRaw<{ credited: bigint; tax: bigint }[]>`SELECT COALESCE(sum(c.total_paise), 0) AS credited, COALESCE(sum(c.cgst_paise + c.sgst_paise + c.igst_paise), 0) AS tax FROM hms.credit_notes c JOIN hms.invoices i ON i.id = c.invoice_id WHERE i.status <> 'VOID'`;
    return { billed: Number(b!.billed), tax: Number(b!.tax), due: Number(b!.due), credited: Number(n!.credited), creditedTax: Number(n!.tax) };
  });
  const gst = gstSummary(await gstLedger(appDb, h.T.tenantId, today(), today())).totals.net;
  assert.equal(gst.totalPaise, own.billed - own.credited, `${when}: the GST summary against the bills`);
  assert.equal(gst.cgstPaise + gst.sgstPaise + gst.igstPaise, own.tax - own.creditedTax, `${when}: the tax`);
  const all = async (url: string) => { const r = await h.app.inject({ method: "GET", url, headers: { ...auth(h.owner), "x-branch-id": "all" } }); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  const day = await all("/billing/collections"), dash = (await all("/analytics/overview")).money;
  assert.equal(day.outstandingPaise, own.due, `${when}: due on the day's page`); assert.equal(dash.outstandingPaise, own.due, `${when}: due on the dashboard`);
  assert.equal(day.billedPaise, own.billed, `${when}: billed`); assert.equal(dash.collectedPaise, day.receivedPaise ?? day.collectedPaise + day.refundedPaise, `${when}: collected on the dashboard`);
  const pages = await Promise.all(people.map(async (p) => (await all(`/patients/${p.id}`)) as { outstandingPaise: number }));
  const companies = await h.raw(async (tx) => Number((await tx.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(sum(share_paise - received_paise - written_off_paise), 0) AS v FROM hms.company_charges WHERE status = 'OPEN'`)[0]!.v));
  assert.equal(pages.reduce((a, p) => a + p.outstandingPaise, 0) + companies, own.due, `${when}: what patients and companies owe`);
  await accountsHold(h, when);
  if (expected) assert.deepEqual(day.byMethod, expected, `${when}: the drawer`);
}

describe("whatever people do, in whatever order", () => {
  it("every way of adding up the money gives the same answer", { timeout: 280_000 }, async () => {
    const seed = Number(process.env["MONEY_SEED"] ?? Date.now() % 1_000_000), rand = rng(seed), rounds = Number(process.env["MONEY_ROUNDS"] ?? 60);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!, upTo = (n: number) => 1 + Math.floor(rand() * n), often = (p: number) => rand() < p;
    await h.shift(100_000);
    const meds: string[] = [];
    for (const [n, price, gstPercent] of [["Book A", 733, 5], ["Book B", 1_299, 18], ["Book C", 451, 0]] as const) {
      const m = await h.medicine(n, price, 3_000, 2); meds.push(m.id);
      await h.ok(h.call(h.owner, "PATCH", `/medicines/${m.id}`, gstPercent ? { taxCategory: "TAXABLE", gstPercent } : { taxCategory: "EXEMPT" }), 200);
    }
    const people = [await h.patient("Book One"), await h.patient("Book Two")];
    const co = await h.ok(h.call(h.adm, "POST", "/companies", { name: "Book Works" }));
    const members: string[] = (await h.ok(h.call(h.adm, "POST", `/companies/${co.id}/members`, { members: people.map((p, n) => ({ employeeNo: `E${n}`, fullName: `Book ${n}`, patientId: p.id })) }))).map((m: { id: string }) => m.id);
    const payer = (await h.ok(h.call(h.adm, "POST", "/insurance/payers", { name: "Book Insurer", kind: "INSURER" }))).id;
    const policies: string[] = []; for (const [n, p] of people.entries()) policies.push((await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/policies`, { payerId: payer, policyNo: `B-${n}`, validFrom: inDays(-100), validUntil: inDays(200), sumInsuredPaise: 900_000_000 }))).id);
    const fee = await h.ok(h.call(h.owner, "POST", "/price-list", { name: "Physiotherapy", category: "PROCEDURE", pricePaise: 30_000, taxCategory: "EXEMPT" }));
    const pack = await h.ok(h.call(h.owner, "POST", "/packages", { code: "BOOK", name: "Ten sessions", kind: "PROCEDURE", pricePaise: 100_000, cancelFeePercent: 10, items: [{ kind: "FEE", feeItemId: fee.id, quantity: 4 }] }));

    const till: Record<string, number> = { CASH: 0, UPI: 0, CARD: 0, CHEQUE: 0, BANK_TRANSFER: 0, INSURANCE: 0 };
    const bills: { id: string; who: number; saleId?: string }[] = [], deposits: { id: string; method: string }[] = [], claims: string[] = [], sales: { id: string; item: string }[] = [];
    const did: Record<string, number> = {};
    let done = 0, refused = 0, ref = 0;
    const tried = (r: Res, what: string) => { if (r.status < 300) { done++; did[what] = (did[what] ?? 0) + 1; return true; } assert.ok(r.status < 500 && !r.body.issues, `seed ${seed}, ${what}: ${r.status} ${JSON.stringify(r.body)}`); refused++; return false; };
    const at = async (branch: string, method: "GET" | "POST", url: string, payload?: object): Promise<Res> => { const r = await h.app.inject({ method, url, headers: { ...auth(h.owner), "x-branch-id": branch }, payload }); return { status: r.statusCode, body: r.json(), headers: r.headers }; };

    const steps: Record<string, () => Promise<void>> = {
      bill: async () => {
        const who = upTo(2) - 1, method = pick([undefined, undefined, "CASH", "UPI", "CHEQUE"]), tax = pick([{ taxCategory: "TAXABLE", gstPercent: 18 }, { taxCategory: "EXEMPT" }, { taxCategory: "TAXABLE", gstPercent: 5 }]);
        const lines = Array.from({ length: upTo(3) }, () => ({ description: "Service", unitPaise: upTo(50_000), quantity: upTo(3), ...tax }));
        const r = await h.call(h.owner, "POST", "/invoices", { patientId: people[who]!.id, lines, ...(often(0.3) ? { discountPaise: upTo(500), discountReason: "Random" } : {}), payment: method ? { method, reference: "000123" } : undefined });
        if (tried(r, "bill")) { bills.push({ id: r.body.id, who }); if (method) till[method]! += r.body.totalPaise; }
      },
      sale: async () => {
        const who = upTo(2) - 1, method = pick(["CASH", "UPI", "CARD"]), part = often(0.5) ? 0 : upTo(9_000), items = meds.filter(() => often(0.6)).map((medicineId) => ({ medicineId, qty: upTo(9) }));
        if (!items.length) return;
        const r = await h.call(h.pharm, "POST", "/pos/sales", { patientId: people[who]!.id, items, ...(often(0.3) ? { discountPercent: 3, discountReason: "Random" } : {}), payments: part ? [{ method, amountPaise: part }] : [] });
        if (tried(r, "sale")) { bills.push({ id: r.body.invoice.id, who, saleId: r.body.saleId }); till[method]! += part; }
      },
      return: async () => {
        const s = bills.filter((b) => b.saleId); if (!s.length) return;
        const saleId = pick(s).saleId!, line = pick((await h.call(h.pharm, "GET", `/pos/sales/${saleId}`)).body.lines as { id: string }[]), method = pick(["CASH", "UPI", "ADVANCE"]);
        const r = await h.call(h.pharm, "POST", "/pos/returns", { dispenseId: saleId, items: [{ dispenseLineId: line.id, qty: upTo(6) }], reason: "Random", refundMethod: method, otherMethodReason: "Random walk" });
        if (tried(r, "return") && method !== "ADVANCE") till[method]! -= r.body.refundedPaise;
      },
      deposit: async () => { const method = pick(["CASH", "UPI", "CARD"]), amountPaise = 99 + upTo(60_000), r = await h.call(h.rec, "POST", `/patients/${pick(people).id}/advances`, { amountPaise, method }); if (tried(r, "deposit")) { deposits.push({ id: r.body.id, method }); till[method]! += amountPaise; } },
      pay: async () => { if (!bills.length) return; const method = pick(["CASH", "UPI", "ADVANCE", "CHEQUE"]), amountPaise = upTo(40_000), r = await h.call(h.rec, "POST", `/invoices/${pick(bills).id}/payments`, { amountPaise, method, reference: "000456" }); if (tried(r, "pay") && method !== "ADVANCE") till[method]! += amountPaise; },
      refund: async () => { if (!bills.length) return; const to = pick(["MONEY", "ADVANCE"]), method = pick(["CASH", "UPI"]), amountPaise = upTo(20_000), r = await h.call(h.owner, "POST", `/invoices/${pick(bills).id}/refunds`, { amountPaise, to, method, otherMethodReason: "Random walk", unclearedOk: often(0.5), reason: "Random" }); if (tried(r, "refund") && to === "MONEY") till[method]! -= amountPaise; },
      giveBack: async () => { if (!deposits.length) return; const d = pick(deposits), amountPaise = upTo(20_000), r = await h.call(h.owner, "POST", `/advances/${d.id}/refunds`, { amountPaise, method: d.method, reason: "Random" }); if (tried(r, "deposit back")) till[d.method]! -= amountPaise; },
      void: async () => { if (bills.length) tried(await h.call(h.owner, "POST", `/invoices/${pick(bills).id}/void`, { reason: "Random", medicinesReturned: true }), "void"); },
      cheque: async () => {
        const waiting = (await h.call(h.owner, "GET", "/billing/cheques")).body as { id: string; kind: string; amountPaise: number }[]; if (!Array.isArray(waiting) || !waiting.length) return;
        const c = pick(waiting), outcome = pick(["CLEARED", "BOUNCED"]), matched = c.kind === "company" ? await h.raw(async (tx) => (await tx.companyReceipt.findUniqueOrThrow({ where: { id: c.id } })).matchedPaise) : c.amountPaise;
        if (tried(await h.call(h.owner, "POST", `/billing/cheques/${c.kind}/${c.id}`, { outcome }), "cheque") && outcome === "BOUNCED") till["CHEQUE"]! -= matched;
      },
      toCompany: async () => { if (!bills.length) return; const b = pick(bills); tried(await h.call(h.owner, "POST", `/invoices/${b.id}/company`, { accountId: co.id, memberId: members[b.who], sharePercent: pick([30, 80, 100]) }), "to company"); },
      offCompany: async () => {
        const c = await h.raw((tx) => tx.companyCharge.findMany({ where: { status: "OPEN" } })); if (!c.length) return;
        const x = pick(c); tried(await (often(0.3) ? h.call(h.owner, "POST", `/companies/charges/${x.id}/cancel`, { reason: "Random" }) : h.call(h.owner, "POST", `/companies/charges/${x.id}/short`, { bearer: pick(["PATIENT", "WRITE_OFF"]), amountPaise: upTo(9_000), reason: "Random" })), "company short");
      },
      fromCompany: async () => {
        const method = pick(["BANK_TRANSFER", "CHEQUE", "UPI"]), r = await h.call(h.owner, "POST", `/companies/${co.id}/receipts`, { method, reference: `REF-${++ref}`, receivedOn: today(), amountPaise: upTo(60_000), tdsPaise: often(0.4) ? upTo(5_000) : 0 });
        if (tried(r, "from company")) till[method]! += r.body.matchedPaise;
      },
      claim: async () => {
        if (!bills.length) return; const b = pick(bills), inv = (await h.call(h.owner, "GET", `/invoices/${b.id}`)).body, ask = inv.totalPaise as number;
        const r = await h.call(h.owner, "POST", "/insurance/claims", { patientId: people[b.who]!.id, payerId: payer, policyId: policies[b.who], kind: "CASHLESS", preauthRequestedPaise: ask, invoiceId: b.id }); if (!tried(r, "claim")) return;
        claims.push(r.body.id);
        for (const body of [{ action: "approve_preauth", amountPaise: ask }, { action: "submit" }, { action: "approve", amountPaise: Math.max(1, Math.floor(ask * pick([1, 0.8, 0.5]))), note: "Not payable" }]) if (!tried(await h.call(h.owner, "POST", `/insurance/claims/${r.body.id}/act`, body), body.action)) return;
      },
      settle: async () => {
        if (!claims.length) return; const id = pick(claims), amountPaise = upTo(50_000), r = await h.call(h.owner, "POST", `/insurance/claims/${id}/act`, { action: "settle", amountPaise, tdsPaise: often(0.4) ? upTo(5_000) : 0, reference: `UTR-${++ref}`, closeShort: often(0.2), note: "Short" });
        if (tried(r, "settle")) till["INSURANCE"]! += amountPaise;
      },
      decide: async () => {
        const d = await h.raw((tx) => tx.claimDeduction.findMany({})); if (!d.length) return;
        const x = pick(d); tried(await h.call(h.owner, "POST", `/insurance/claims/${x.claimId}/deductions/${x.id}/decide`, { bearer: pick(["PATIENT", "WRITE_OFF"]), ...(often(0.5) ? { amountPaise: upTo(9_000) } : {}), reason: "Random" }), "decide");
      },
      package: async () => {
        const who = upTo(2) - 1, method = pick([undefined, "CASH", "UPI"]), r = await h.call(h.owner, "POST", `/patients/${people[who]!.id}/packages`, { packageId: pack.id, payment: method ? { method } : undefined });
        if (tried(r, "package")) { sales.push({ id: r.body.id, item: r.body.items[0].id }); if (method) till[method]! += r.body.pricePaise; bills.push({ id: r.body.invoiceId, who }); }
      },
      use: async () => { if (sales.length) { const s = pick(sales); tried(await h.call(h.owner, "POST", `/package-sales/${s.id}/uses`, { itemId: s.item, quantity: upTo(2) }), "use"); } },
      endPackage: async () => { if (!sales.length) return; const s = pick(sales), r = await h.call(h.owner, "POST", `/package-sales/${s.id}/cancel`, { reason: "Random", to: "MONEY", method: "CASH", otherMethodReason: "Random walk", unclearedOk: true }); if (tried(r, "end package")) till["CASH"]! -= r.body.refundPaise ?? 0; },
      move: async () => { const b = await h.raw((tx) => tx.stockBatch.findMany({ where: { branchId: { not: far } } })); tried(await h.call(h.owner, "POST", "/pharmacy/transfers", { toBranchId: far, items: [{ batchId: pick(b).id, qty: upTo(40) }] }), "move"); },
      correct: async () => { const b = await h.raw((tx) => tx.stockBatch.findMany({})), x = pick(b); tried(await at(x.branchId, "POST", "/pharmacy/adjustments", { batchId: x.id, qtyDelta: pick([-1, 1]) * upTo(30), reason: "COUNT_CORRECTION", note: "Random count" }), "correct"); },
    };
    const names = [...Object.keys(steps), "toCompany", "toCompany", "sale", "sale", "bill", "return", "void", "offCompany"];
    for (let round = 0; round < rounds; round++) {
      const now = Array.from({ length: often(0.35) ? 1 : 5 }, () => pick(names)), when = `seed ${seed}, round ${round}: ${now.join(", ")}`;
      await Promise.all(now.map((n) => steps[n]!()));
      assert.deepEqual(await wrongRows(), CLEAN, when);
      await h.ledgerHolds();
      if (round % 6 === 5) await sameEverywhere(when, people);
    }
    await sameEverywhere(`seed ${seed}, at the end`, people, till);
    // Most kinds of step went through at least once, or the run proved less than it says.
    assert.ok(Object.keys(did).length >= 14, `seed ${seed}: ${JSON.stringify(did)}`);
    assert.ok(refused > 0, `seed ${seed}: ${done} done, ${refused} refused`);
    if (process.env["MONEY_ROUNDS"]) console.log(JSON.stringify(did), refused);
  });
});

describe("a cancelled bill", () => {
  it("without tax, of which something was returned before, comes to nothing in the GST summary", async () => {
    const net = async () => gstSummary(await gstLedger(appDb, h.T.tenantId, today(), today())).totals.net.totalPaise, before = await net();
    const m = await h.medicine("Exempt One", 1_000, 50), p = await h.patient("Changed Mind");
    await h.ok(h.call(h.owner, "PATCH", `/medicines/${m.id}`, { taxCategory: "EXEMPT" }), 200);
    const s = await h.ok(h.call(h.pharm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 5 }], payments: [] }));
    const line = (await h.call(h.pharm, "GET", `/pos/sales/${s.saleId}`)).body.lines[0].id;
    await h.ok(h.call(h.pharm, "POST", "/pos/returns", { dispenseId: s.saleId, items: [{ dispenseLineId: line, qty: 2 }], reason: "Too many", refundMethod: "CASH" }));
    assert.equal(await net(), before + 3_000);
    await h.ok(h.call(h.owner, "POST", `/invoices/${s.invoice.id}/void`, { reason: "Wrong patient", medicinesReturned: true }), 200);
    assert.equal(await net(), before);
  });
});
