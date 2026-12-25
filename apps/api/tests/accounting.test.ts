import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { LEDGER_KEYS, LEDGERS, makeVouchers, tallyLedgers, tallyVouchers, type LedgerNames, type Voucher } from "../src/accounting";
import { appDb, auth } from "./helpers";
import { hospital, inDays, type Hospital } from "./moneyKit";

let h: Hospital; const yesterday = inDays(-1), NAMES = Object.fromEntries(LEDGER_KEYS.map((k) => [k, k === "CARD" ? LEDGERS.UPI[0] : LEDGERS[k][0]])) as LedgerNames;
const go = (method: "GET" | "POST" | "PUT", url: string, payload?: object, token = h.owner) => h.app.inject({ method, url, headers: auth(token), payload });
/** Moves everything made so far back by days, as if the hospital had worked then. */
const age = (days: number) => h.raw(async (tx) => { for (const [t, cols] of Object.entries({ invoices: ["created_at", "voided_at"], payments: ["business_date", "received_at"], patient_advances: ["business_date", "created_at"], refunds: ["business_date", "created_at"], credit_notes: ["created_at"], goods_receipts: ["created_at"], invoice_credits: ["created_at"], payer_share_moves: ["date"] })) {
  await tx.$executeRawUnsafe(`ALTER TABLE hms.${t} DISABLE TRIGGER USER`); await tx.$executeRawUnsafe(`UPDATE hms.${t} SET ${cols.map((c) => `${c} = ${c} - interval '${days} days'`).join(", ")}`); await tx.$executeRawUnsafe(`ALTER TABLE hms.${t} ENABLE TRIGGER USER`); } });
const amounts = (xml: string) => [...xml.matchAll(/<ISDEEMEDPOSITIVE>(Yes|No)<\/ISDEEMEDPOSITIVE><AMOUNT>(-?)([\d.]+)<\/AMOUNT>/g)].map((m) => ({ debit: m[1] === "Yes", minus: m[2] === "-", paise: Math.round(Number(m[3]) * 100) }));
const make = (body: object) => go("POST", "/accounting/exports", { from: yesterday, to: yesterday, detail: "DAY", format: "TALLY", ...body });

before(async () => {
  h = await hospital("tally");
  await h.ok(h.call(h.owner, "PUT", "/settings/profile", { legalName: "Tally Care", gstin: "29ABCDE1234F1ZW" }), 200);
  const p = await h.patient("Private & Person"), line = (rs: number, o: object) => ({ description: "Dressing", unitPaise: rs * 100, ...o });
  await h.ok(h.call(h.rec, "POST", "/invoices", { patientId: p.id, lines: [line(1_180, { taxCategory: "TAXABLE", gstPercent: 18 })], payment: { method: "UPI" } }));
  await h.ok(h.call(h.owner, "POST", "/invoices", { patientId: p.id, lines: [line(500, { taxCategory: "EXEMPT" })], discountPaise: 5_000, discountReason: "Staff family", payment: { method: "CARD" } }));
  await h.ok(h.call(h.rec, "POST", "/invoices", { patientId: p.id, lines: [line(200, { taxCategory: "EXEMPT" })] })); await h.deposit(p.id, 300);
});
after(async () => { await h.done(); });

describe("the file for the accountant", () => {
  it("is for whole days that are over, and for people who see the whole hospital", async () => {
    assert.equal((await go("GET", "/accounting/check?sinceLast=true")).json().code, "NO_LAST"); assert.equal((await go("GET", `/accounting/check?from=${inDays(0)}&to=${inDays(0)}`)).statusCode, 400);
    assert.equal((await go("GET", "/accounting/check", undefined, h.rec)).statusCode, 403); assert.equal((await make({})).json().error, "There is nothing to export for these days");
  });

  it("is not made while a ledger has no name, and says which", async () => {
    await age(1);
    const c = (await go("GET", "/accounting/check")).json(); assert.equal(c.tallies, true); assert.deepEqual(c.unmapped, ["SALES_OTHER", "CGST_OUT", "SGST_OUT", "CASH", "UPI", "CARD", "PATIENTS", "DEPOSITS"]); assert.equal((await make({})).json().code, "UNMAPPED");
    assert.equal((await go("PUT", "/accounting/ledgers", { ledgers: NAMES }, h.rec)).statusCode, 403); assert.equal((await go("PUT", "/accounting/ledgers", { ledgers: { ...NAMES, NONSENSE: "x" } })).json().saved, LEDGER_KEYS.length);
    const masters = (await go("GET", "/accounting/ledgers.xml")).body; assert.match(masters, /<ID>All Masters<\/ID>/); assert.match(masters, /<LEDGER NAME="Output CGST" ACTION="Create"><NAME>Output CGST<\/NAME><PARENT>Duties &amp; Taxes<\/PARENT>/); assert.equal(masters.split("UPI collections").length - 1, 2, "one ledger for two of our lines is made once");
  });

  it("has every voucher balanced, the totals of the GST summary and of the day book, and no patient's name", async () => {
    const c = (await go("GET", "/accounting/check")).json(), of = (k: string) => c.ledgers.find((l: { key: string }) => l.key === k), sum = (w: string) => c.sums.find((s: { what: string }) => s.what === w);
    assert.deepEqual([c.tallies, c.unmapped.length, c.again, c.otherForm], [true, 0, false, false]); assert.deepEqual([sum("Sales before tax").books, sum("CGST").books, sum("SGST").books], [100_000 + 45_000 + 20_000, 9_000, 9_000]);
    const gst = (await h.app.inject({ method: "GET", url: `/exports/gst-summary?from=${yesterday}&to=${yesterday}`, headers: { ...auth(h.owner), "x-branch-id": "all" } })).json().totals.net; assert.equal(sum("Sales before tax").books, gst.valuePaise); assert.equal(sum("CGST").books, gst.cgstPaise);
    const day = (await h.app.inject({ method: "GET", url: `/billing/collections?date=${yesterday}`, headers: { ...auth(h.owner), "x-branch-id": "all" } })).json().byMethod; assert.deepEqual([sum("Cash").books, sum("UPI").books, sum("Card").books], [day.CASH, day.UPI, day.CARD]);
    assert.equal(of("DISCOUNT").debitPaise, 5_000, "the discount shows on its own ledger"); assert.equal(of("DEPOSITS").creditPaise, 30_000, "a deposit is owed to the patient, not income"); assert.equal(of("PATIENTS").debitPaise - of("PATIENTS").creditPaise, 20_000, "what is still to collect");
    const r = await make({}); assert.equal(r.statusCode, 200, r.body); assert.match(String(r.headers["content-disposition"]), /tally-.*\.xml/);
    const vouchers = r.body.split("<TALLYMESSAGE>").slice(1); assert.equal(vouchers.length, 2); assert.match(r.body, /<TALLYREQUEST>Import<\/TALLYREQUEST><TYPE>Data<\/TYPE><ID>Vouchers<\/ID>/);
    for (const v of vouchers) { const a = amounts(v); assert.ok(a.length >= 2); assert.ok(a.every((x) => x.debit === x.minus), "a debit is Yes with a minus"); assert.equal(a.reduce((s, x) => s + (x.debit ? x.paise : -x.paise), 0), 0); assert.match(v, new RegExp(`<DATE>${yesterday.replaceAll("-", "")}</DATE>`)); }
    assert.equal(r.body.split("<LEDGERNAME>UPI collections<").length - 1, 1, "UPI and card go to one ledger here"); assert.doesNotMatch(r.body, /Private|Dressing/);
  });

  it("gives a voucher the same id every time, and asks before the same days go out in the other form", async () => {
    const ids = (s: string) => [...s.matchAll(/REMOTEID="([^"]+)"/g)].map((m) => m[1]), a = await make({}), b = await make({}); assert.deepEqual(ids(a.body), ids(b.body)); assert.equal(a.body, b.body); assert.equal(new Set(ids(a.body)).size, 2);
    assert.equal((await go("GET", "/accounting/check")).json().again, true); assert.equal((await make({ detail: "BILL" })).json().code, "OTHER_FORM");
    const bills = await make({ detail: "BILL", otherFormOk: true, names: true, format: "TALLY" }); assert.equal(ids(bills.body).length, 6, "three bills, two payments, one deposit"); assert.match(bills.body, /Private &amp; Person/); assert.equal((await make({ detail: "BILL", otherFormOk: true })).body.includes("Private"), false);
    const csv = await make({ format: "CSV", otherFormOk: true }); const rows = csv.body.trim().split("\r\n").slice(1).map((l) => l.split(",")); assert.equal(rows.reduce((s, r) => s + Math.round(Number(r[4]) * 100) - Math.round(Number(r[5]) * 100), 0), 0); assert.equal(rows[0]![0], yesterday);
    const list = (await go("GET", "/accounting/exports")).json(); assert.equal(list.length, 6); assert.deepEqual([list[0].format, list[0].detail, list[0].by, list[0].from], ["CSV", "DAY", "Om Owner", yesterday]);
    assert.equal((await go("GET", "/accounting/check?sinceLast=true")).json().code, "NOTHING_NEW");
  });

  it("never changes a day that went out: a later correction is a voucher of its own day", async () => {
    const all = (from: string, to: string) => makeVouchers(appDb, h.T.tenantId, { from, to, detail: "DAY", names: false, ledgers: NAMES }).then((x) => x.vouchers), add = (vs: Voucher[]) => { const t: Record<string, number> = {}; for (const v of vs) for (const [k, x] of Object.entries(v.entries)) t[k] = (t[k] ?? 0) + x; return t; };
    const old = await all(yesterday, yesterday), open = (await h.call(h.owner, "GET", "/invoices?status=UNPAID")).body, bill = (open.rows ?? open.items ?? open)[0];
    await h.ok(h.call(h.owner, "POST", `/invoices/${bill.id}/void`, { reason: "Made twice" }), 200);
    assert.deepEqual(await all(yesterday, yesterday), old, "a bill without tax is cancelled without a credit note, and still stays on its day"); const now = await all(inDays(0), inDays(0)); assert.deepEqual(add(now), { RETURNS: 20_000, PATIENTS: -20_000 }); assert.equal(now[0]!.type, "Credit Note");
    assert.equal(add([...old, ...now])["PATIENTS"], 0); assert.equal(add(await all(yesterday, inDays(0)))["PATIENTS"] ?? 0, 0, "both days in one file come to the same");
  });

  it("keeps names apart from the markup", () => {
    const x = tallyVouchers([{ id: 'a"b', type: "Journal", date: "2026-12-01", no: "1", narration: "A <b> & \u0001c", entries: { CASH: 105, BANK: -105 } }], { CASH: 'R&D "x"', BANK: "Bank" }); assert.match(x, /REMOTEID="a&quot;b"/); assert.match(x, /A &lt;b&gt; &amp; c/); assert.match(x, /<AMOUNT>-1\.05</); assert.doesNotMatch(tallyLedgers({ CASH: "A<B" }), /A<B/);
  });
});
