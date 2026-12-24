import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { dueOn } from "../src/billing";
import { hospital, type Hospital } from "./moneyKit";

/**
 * A bill that somebody other than the patient pays for in part: a package bought earlier, the patient's employer, an insurer that deducts tax. The bill keeps one
 * total and one figure for what is due; who it is due from is worked out from it, and the tax record still matches the bills.
 */
let h: Hospital, dressing = "", meal = "", beds: { id: string }[] = [], n = 0, bed = 0;
const day = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
before(async () => {
  h = await hospital("whopays");
  await h.ok(h.call(h.owner, "PUT", "/settings/profile", { legalName: "Who Pays Care", address: "1 Main Road, Mysuru", phone: "9000011111", gstin: "29ABCDE1234F1ZW" }), 200);
  dressing = (await h.ok(h.call(h.adm, "POST", "/price-list", { name: "Large dressing", category: "PROCEDURE", pricePaise: 20_000, taxCategory: "EXEMPT", sacCode: "999312" }))).id;
  meal = (await h.ok(h.call(h.adm, "POST", "/price-list", { name: "Visitor meal", category: "OTHER", pricePaise: 21_000, taxCategory: "TAXABLE", gstPercent: 5, sacCode: "996333" }))).id;
  await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "Private", kind: "PRIVATE", dailyRatePaise: 400_000, bedCount: 6 }));
  beds = (await h.call(h.adm, "GET", "/ipd/overview")).body.wards[0].beds;
});
after(async () => { await h.done(); });

const row = (id: string) => h.raw((tx) => tx.invoice.findUniqueOrThrow({ where: { id }, include: { creditNotes: true, credits: true, payments: true, lines: true } }));
const admit = async (patientId: string) => (await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId, bedId: beds[bed++]!.id, doctorId: h.T.doctor.id, reason: "Planned" }))).id as string;
const goHome = (id: string) => h.ok(h.call(h.doc, "POST", `/ipd/admissions/${id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Well" } }), 200);
const pack = async (o: object) => (await h.ok(h.call(h.adm, "POST", "/packages", { code: `P${++n}${Date.now() % 1000}`, name: "Day surgery", kind: "PROCEDURE", pricePaise: 1_050_000, cancelFeePercent: 10, ...o }))).id as string;
/** A company that pays the given share for one patient. */
const works = async (patientId: string, percent: number, terms: object = {}) => {
  const c = (await h.ok(h.call(h.adm, "POST", "/companies", { name: `Works ${++n}`, companyPercent: percent, gstin: "29AAACW1234F1Z5", ...terms }))).id as string;
  await h.ok(h.call(h.adm, "POST", `/companies/${c}/members`, { members: [{ employeeNo: "E1", fullName: "Their Person", patientId }] }));
  return { id: c, memberId: (await h.call(h.adm, "GET", `/companies/${c}`)).body.members[0].id as string };
};

describe("a package bought earlier", () => {
  it("covers a stay's room days and dressings on the one final bill, with its own tax, and the bill adds up", async () => {
    const p = await h.patient("Package Stay"), a = await admit(p.id);
    const id = await pack({ taxCategory: "TAXABLE", gstPercent: 5, sacCode: "999312", items: [{ kind: "ROOM_DAY", wardKind: "PRIVATE", quantity: 1 }, { kind: "FEE", feeItemId: dressing, quantity: 2 }] });
    const sale = await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/packages`, { packageId: id, billing: "AT_DISCHARGE" }));
    assert.match(sale.saleNo, /^PKG-\d{4}-\d{5}$/);
    await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/charges`, { items: [{ feeItemId: dressing, quantity: 3 }, { feeItemId: meal }] }));
    const before = await h.ok(h.call(h.rec, "GET", `/ipd/admissions/${a}/account`), 200);
    assert.deepEqual([before.beds[0].toBill, before.stayPaise], [0, 20_000 + 21_000 + 1_050_000], "one dressing more than the package holds, the meal, and the package");
    await goHome(a);
    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/bill`, {})), bill = await row(r.invoice.id);
    assert.equal(bill.totalPaise, before.stayPaise);
    const line = bill.lines.find((l) => /^Package/.test(l.description))!;
    assert.deepEqual([line.gstPercent, line.cgstPaise + line.sgstPaise], [5, 50_000], "the package is taxed as the hospital set it");
    assert.ok(!bill.lines.some((l) => /bed/.test(l.description)));
    const used = await h.raw((tx) => tx.packageUse.findMany({ where: { saleId: sale.id, reversedAt: null } }));
    assert.deepEqual([used.length, used.every((u) => u.invoiceId === bill.id)], [2, true]);
    // Voiding the bill gives the package back to the stay, and the second bill is the same.
    await h.ok(h.call(h.owner, "POST", `/invoices/${bill.id}/void`, { reason: "Wrong ward" }), 200);
    assert.equal(await h.raw((tx) => tx.packageUse.count({ where: { saleId: sale.id, reversedAt: null } })), 0);
    const again = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/bill`, {}));
    assert.equal(again.invoice.totalPaise, bill.totalPaise);
  });

  it("covers an emergency visit whole or in part, and what is covered is never billed", async () => {
    const p = await h.patient("Package Emergency");
    await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/packages`, { packageId: await pack({ items: [{ kind: "FEE", feeItemId: dressing, quantity: 3 }] }), payment: { method: "UPI" } }));
    const visit = async (quantity: number) => {
      const v = await h.ok(h.call(h.adm, "POST", "/er/visits", { patientId: p.id, complaint: "Cut", triage: 4 }));
      await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/charges`, { items: [{ feeItemId: dressing, quantity }] }));
      const r = await h.call(h.adm, "POST", `/er/visits/${v.id}/bill`, {});
      await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/act`, { action: "see", doctorId: h.T.doctor.id }), 200);
      await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/act`, { action: "discharge" }), 200);
      return r;
    };
    // Registration, if the hospital charges for it, is outside the package; here it has no price yet.
    const whole = await visit(2); assert.equal(whole.status, 200, JSON.stringify(whole.body)); assert.equal(whole.body.invoice, null); assert.equal(whole.body.included.length, 1);
    const part = await visit(2); assert.equal(part.status, 201); assert.equal(part.body.totalPaise, 20_000); assert.match(part.body.lines[0].description, /1 more in package/);
    assert.equal((await h.call(h.rec, "GET", "/billing/unbilled")).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p.id).length, 0, "nothing is left on the worklist");
  });

  it("leaves one credit note when it is cancelled, for the money handed back", async () => {
    const p = await h.patient("Package Cancelled"), id = await pack({ taxCategory: "TAXABLE", gstPercent: 5, sacCode: "999312", items: [{ kind: "FEE", feeItemId: dressing, quantity: 5 }] });
    const sale = await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/packages`, { packageId: id, payment: { method: "UPI", reference: "UTR9" } }));
    await h.ok(h.call(h.rec, "POST", `/package-sales/${sale.id}/uses`, { itemId: sale.items[0].id }));
    assert.equal((await h.call(h.adm, "POST", `/package-sales/${sale.id}/cancel`, { reason: "Moved away" })).status, 400, "how the money goes back is always said");
    assert.equal((await h.call(h.adm, "POST", `/package-sales/${sale.id}/cancel`, { reason: "Moved away", method: "CASH" })).body.code, "OTHER_METHOD");
    const c = await h.ok(h.call(h.adm, "POST", `/package-sales/${sale.id}/cancel`, { reason: "Moved away", method: "UPI" }), 200);
    assert.equal(c.refundPaise, 1_050_000 - 105_000 - 20_000);
    const bill = await row(sale.invoice.id);
    assert.deepEqual([bill.creditNotes.length, bill.creditNotes[0]!.totalPaise, bill.refundedPaise, dueOn(bill)], [1, c.refundPaise, c.refundPaise, 0]);
  });
});

describe("a company that pays for its people", () => {
  it("takes its part of a final bill at its own prices, and the deposit is used for the patient's part only", async () => {
    const p = await h.patient("Company Stay"), a = await admit(p.id), c = await works(p.id, 80);
    await h.ok(h.call(h.adm, "PUT", `/companies/${c.id}/rates`, { rates: [{ feeItemId: dressing, fixedPaise: 15_000 }] }), 200);
    await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/charges`, { items: [{ feeItemId: dressing, quantity: 2 }] }));
    await h.deposit(p.id, 5_000, "UPI"); await goHome(a);
    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/bill`, { company: { accountId: c.id, memberId: c.memberId } })), bill = await row(r.invoice.id);
    assert.equal(bill.totalPaise, 400_000 + 30_000); assert.deepEqual([bill.discountPaise, bill.discountReason], [0, null], "an agreed price is not a discount");
    const share = Math.round(430_000 * 0.8);
    assert.deepEqual([bill.paidPaise, dueOn(bill)], [430_000 - share, share], "what is left on the bill is the company's part");
    assert.equal((await h.call(h.rec, "GET", `/patients/${p.id}/advances`)).body.availableBalancePaise, 500_000 - (430_000 - share));
    assert.match((await h.call(h.rec, "POST", `/invoices/${bill.id}/payments`, { amountPaise: 100, method: "CASH" })).body.error, /to pay/);
    assert.equal((await h.call(h.rec, "GET", `/patients/${p.id}`)).body.outstandingPaise, 0, "the patient owes nothing");
    const doc = (await h.call(h.rec, "GET", `/invoices/${bill.id}`)).body;
    assert.deepEqual([doc.payers.company.duePaise, doc.payers.patientDuePaise], [share, 0]);
  });

  it("pays with tax deducted: the bill is settled, the deduction is not money, and a returned cheque opens it again", async () => {
    const p = await h.patient("Company Cheque"), c = await works(p.id, 100);
    const b = await h.ok(h.call(h.rec, "POST", `/companies/${c.id}/bills`, { patientId: p.id, memberId: c.memberId, lines: [{ feeItemId: meal, description: "Visitor meal", unitPaise: 21_000 }, { description: "Yearly check", unitPaise: 79_000 }] }));
    const st = await h.ok(h.call(h.adm, "POST", `/companies/${c.id}/statements`, { from: day(), to: day() }));
    assert.match(st.statementNo, /^CST-\d{4}-\d{5}$/); assert.ok(st.statementNo.length <= 16);
    const got = await h.ok(h.call(h.adm, "POST", `/companies/${c.id}/receipts`, { method: "CHEQUE", reference: "004512", receivedOn: day(), amountPaise: 90_000, tdsPaise: 10_000, statementId: st.id }));
    let bill = await row(b.invoiceId);
    assert.deepEqual([bill.status, bill.paidPaise, bill.creditedPaise, dueOn(bill)], ["PAID", 90_000, 10_000, 0]);
    assert.equal(bill.creditNotes.length, 0, "tax deducted by the payer is no credit note");
    assert.equal((await h.call(h.owner, "POST", `/invoices/${bill.id}/void`, { reason: "Mistake" })).status, 409);
    const list = (await h.call(h.adm, "GET", "/billing/cheques")).body, mine = (Array.isArray(list) ? list : list.cheques ?? list.items ?? []).filter((x: { id: string }) => x.id === got.id);
    assert.deepEqual(mine.map((x: { kind: string }) => x.kind), ["company"], "one row for one cheque");
    await h.ok(h.call(h.adm, "POST", `/billing/cheques/company/${got.id}`, { outcome: "BOUNCED", note: "Funds insufficient" }), 200);
    bill = await row(b.invoiceId);
    assert.deepEqual([bill.status, dueOn(bill)], ["UNPAID", 90_000]);
    assert.equal((await h.call(h.rec, "GET", `/invoices/${bill.id}`)).body.payers.company.duePaise, 90_000);
    assert.equal((await h.call(h.adm, "POST", `/billing/cheques/company/${got.id}`, { outcome: "CLEARED" })).status, 409, "decided once");
  });

  it("cannot pay in cash past the limit, or leave cash waiting without a bill", async () => {
    const p = await h.patient("Company Cash"), c = await works(p.id, 100);
    await h.ok(h.call(h.rec, "POST", `/companies/${c.id}/bills`, { patientId: p.id, memberId: c.memberId, lines: [{ description: "Transplant work-up", unitPaise: 25_000_000 }] }));
    const cash = (amountPaise: number, reference: string) => h.call(h.adm, "POST", `/companies/${c.id}/receipts`, { method: "CASH", reference, receivedOn: day(), amountPaise });
    assert.equal((await cash(20_000_000, "R-1")).body.code, "CASH_LIMIT");
    await h.ok(cash(19_000_000, "R-2"));
    assert.equal((await cash(1_000_000, "R-3")).body.code, "CASH_LIMIT", "two payments on one day are one receipt for this rule");
  });

  it("does not hide a price cut: an item without an agreed price is billed at the price list, whatever was typed", async () => {
    const p = await h.patient("Company Cut"), c = await works(p.id, 50);
    const b = await h.ok(h.call(h.rec, "POST", `/companies/${c.id}/bills`, { patientId: p.id, memberId: c.memberId, lines: [{ feeItemId: dressing, description: "Large dressing", unitPaise: 1_000 }] }));
    assert.deepEqual([b.totalPaise, b.companyPaise, b.patientPaise], [20_000, 10_000, 10_000]);
  });
});

describe("an insurer", () => {
  it("is waited for on the final bill of a stay, and its settlement closes it with the tax it deducted", async () => {
    const p = await h.patient("Insured Stay"), a = await admit(p.id);
    const payer = (await h.ok(h.call(h.adm, "POST", "/insurance/payers", { name: "Kind Insurance", kind: "INSURER" }))).id;
    const policyId = (await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/policies`, { payerId: payer, policyNo: "K-1" }))).id;
    const c = await h.ok(h.call(h.rec, "POST", "/insurance/claims", { patientId: p.id, payerId: payer, policyId, kind: "CASHLESS", admissionId: a, preauthRequestedPaise: 300_000 }));
    const act = (body: object) => h.ok(h.call(h.adm, "POST", `/insurance/claims/${c.id}/act`, body), 200);
    await act({ action: "approve_preauth", amountPaise: 300_000 });
    await h.deposit(p.id, 4_000, "UPI"); await goHome(a);
    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a}/bill`, {}));
    assert.equal(r.invoice.totalPaise, 400_000);
    assert.equal((await row(r.invoice.id)).paidPaise, 100_000, "the deposit pays only what the insurer will not");
    await act({ action: "submit" }); await act({ action: "approve", amountPaise: 300_000, reasons: [{ amountPaise: 100_000, reason: "Above the limit of the policy" }] });
    await act({ action: "settle", amountPaise: 270_000, tdsPaise: 30_000, reference: "UTR-K1" });
    const bill = await row(r.invoice.id);
    assert.deepEqual([bill.status, bill.paidPaise, bill.creditedPaise, dueOn(bill), bill.creditNotes.length], ["PAID", 370_000, 30_000, 0, 0]);
  });
});

it("the GST summary still matches the bills and the credit notes, and every total its lines", async () => {
  const s = await h.ok(h.call(h.owner, "GET", `/exports/gst-summary?from=${day()}&to=${day()}`), 200);
  const tax = (l: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => l.cgstPaise + l.sgstPaise + l.igstPaise;
  const [bills, notes] = await h.raw(async (tx) => [await tx.invoice.findMany({ where: { NOT: { AND: [{ status: "VOID" }, { creditNotes: { none: { kind: "VOID" } } }] } }, include: { lines: true, credits: true } }), await tx.creditNote.findMany()] as const);
  assert.deepEqual([s.totals.net.totalPaise, tax(s.totals.net)], [bills.reduce((a, b) => a + b.totalPaise, 0) - notes.reduce((a, c) => a + c.totalPaise, 0), bills.flatMap((b) => b.lines).reduce((a, l) => a + tax(l), 0) - notes.reduce((a, c) => a + tax(c), 0)]);
  for (const b of bills) assert.equal(b.creditedPaise, b.credits.reduce((a, c) => a + c.amountPaise, 0), `${b.invoiceNo}: what came off it without money is listed`);
});
