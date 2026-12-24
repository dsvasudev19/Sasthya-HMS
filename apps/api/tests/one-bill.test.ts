import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { dueOn } from "../src/billing";
import { hospital, type Hospital } from "./moneyKit";

/**
 * A registered hospital, and one patient who goes through all of it: emergency, theatre, laboratory, ward, a room above the GST limit, the pharmacy on credit
 * and a deposit. Everything is billed once, taxed line by line, and every rupee taken back leaves one credit note.
 */
let h: Hospital, fee: Record<string, string> = {}, room: { id: string }[] = [];
const day = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
before(async () => {
  h = await hospital("onebill");
  await h.ok(h.call(h.owner, "PUT", "/settings/profile", { legalName: "One Bill Care Pvt Ltd", address: "1 Main Road, Mysuru", phone: "9000011111", gstin: "29ABCDE1234F1ZW" }), 200);
  for (const f of (await h.call(h.adm, "GET", "/price-list")).body.items) { fee[f.code] = f.id; if (!f.pricePaise) await h.ok(h.call(h.adm, "PATCH", `/price-list/${f.id}`, { pricePaise: 50_000 }), 200); }
  fee.MEAL = (await h.ok(h.call(h.adm, "POST", "/price-list", { name: "Visitor meal", category: "OTHER", pricePaise: 21_000, taxCategory: "TAXABLE", gstPercent: 5, sacCode: "996333" }))).id;
  await h.ok(h.call(h.adm, "PATCH", `/price-list/${fee.OT_THEATRE}`, { taxCategory: "EXEMPT", sacCode: "999311" }), 200);
  await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "Deluxe", kind: "PRIVATE", dailyRatePaise: 1_050_000, bedCount: 4 }));
  room = (await h.call(h.adm, "GET", "/ipd/overview")).body.wards[0].beds;
  await h.shift();
});
after(async () => { await h.done(); });

const summary = async () => (await h.ok(h.call(h.owner, "GET", `/exports/gst-summary?from=${day()}&to=${day()}`), 200));
/** What the register says was billed and given back, from the rows themselves. */
const books = () => h.raw(async (tx) => {
  const bills = await tx.invoice.findMany({ where: { NOT: { AND: [{ status: "VOID" }, { creditNotes: { none: { kind: "VOID" } } }] } }, include: { lines: true } });
  const notes = await tx.creditNote.findMany({ where: { withinTime: true } });
  const tax = (l: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => l.cgstPaise + l.sgstPaise + l.igstPaise;
  return { total: bills.reduce((n, b) => n + b.totalPaise, 0) - notes.reduce((n, c) => n + c.totalPaise, 0), tax: bills.flatMap((b) => b.lines).reduce((n, l) => n + tax(l), 0) - notes.reduce((n, c) => n + tax(c), 0) };
});

let stay = "", patient = "", bill: { id: string; totalPaise: number };
describe("one stay, one bill, one tax record", () => {
  it("collects what every department noted on the final bill, once, each line with its own tax", async () => {
    const p = await h.patient("Whole Journey"); patient = p.id;
    const v = await h.ok(h.call(h.adm, "POST", "/er/visits", { patientId: p.id, complaint: "Pain", triage: 3 }));
    await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/act`, { action: "see", doctorId: h.T.doctor.id }), 200);
    await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/charges`, { items: [{ feeItemId: fee.ER_CONSULT }] }));
    const a = await h.ok(h.call(h.rec, "POST", "/ipd/admissions", { patientId: p.id, bedId: room[0]!.id, doctorId: h.T.doctor.id, reason: "Appendix" })); stay = a.id;
    await h.ok(h.call(h.adm, "POST", `/er/visits/${v.id}/act`, { action: "admit", admissionId: a.id }), 200);
    const th = await h.ok(h.call(h.adm, "POST", "/ot/theatres", { name: "OT 1" })), start = new Date(Date.now() + 60_000);
    const s = await h.ok(h.call(h.adm, "POST", "/ot/surgeries", { theatreId: th.id, patientId: p.id, admissionId: a.id, procedure: "Appendicectomy", surgeonId: h.T.doctor.id, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() }));
    await h.ok(h.call(h.doc, "POST", `/ot/surgeries/${s.id}/act`, { action: "start", checklistReason: "Emergency" }), 200);
    await h.ok(h.call(h.doc, "POST", `/ot/surgeries/${s.id}/act`, { action: "complete", outcome: "Fine", charges: [{ feeItemId: fee.OT_THEATRE }] }), 200);
    const test = (await h.call(h.adm, "GET", "/lab/tests")).body[0];
    await h.ok(h.call(h.adm, "POST", "/lab/orders", { patientId: p.id, testIds: [test.id] }));
    await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/charges`, { items: [{ feeItemId: fee.MEAL }] }));
    const m = await h.medicine("Ward Tab", 10_500, 20); await h.ok(h.call(h.pharm, "PATCH", `/medicines/${m.id}`, { taxCategory: "TAXABLE", gstPercent: 5, hsnCode: "300490" }), 200);
    await h.ok(h.call(h.pharm, "POST", "/pos/sales", { patientId: p.id, items: [{ medicineId: m.id, qty: 2 }], payments: [] }));
    await h.deposit(p.id, 2_000, "UPI");

    const other = (await h.call(h.rec, "GET", "/billing/unbilled")).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p.id);
    assert.deepEqual(other, [], "while the stay is open, nothing of it waits on the worklist by itself");
    await h.ok(h.call(h.doc, "POST", `/ipd/admissions/${a.id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Appendicitis" } }), 200);
    const list = (await h.call(h.rec, "GET", "/billing/unbilled")).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p.id);
    assert.deepEqual(list.map((x: { type: string; finalBill: boolean }) => [x.type, x.finalBill]), [["IPD", true]], "one row: the final bill");

    const r = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${a.id}/bill`, { useDeposits: false })); bill = r.invoice;
    const lines = r.invoice.lines as { kind: string; description: string; amountPaise: number; taxCategory: string; gstPercent: number; hsnSac: string; cgstPaise: number; sgstPaise: number }[];
    const of = (re: RegExp) => { const l = lines.filter((x) => re.test(x.description)); assert.equal(l.length, 1, `${re} is on the bill once: ${lines.map((x) => x.description).join("; ")}`); return l[0]!; };
    assert.equal(lines.length, 6);
    assert.deepEqual([of(/Deluxe/).taxCategory, of(/Deluxe/).gstPercent, of(/Deluxe/).cgstPaise + of(/Deluxe/).sgstPaise], ["TAXABLE", 5, 50_000], "a room above the limit is taxed, with the tax inside its price");
    assert.deepEqual([of(/meal/).gstPercent, of(/meal/).cgstPaise + of(/meal/).sgstPaise, of(/meal/).hsnSac], [5, 1_000, "996333"]);
    for (const re of [new RegExp(test.name.replace(/[()]/g, "\\$&")), /emergency doctor/i, /emergency registration/i, /theatre/i]) assert.equal(of(re).taxCategory, "EXEMPT");
    assert.equal((await h.call(h.rec, "GET", "/billing/unbilled")).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p.id).length, 0);
    for (const x of [v, s]) assert.equal((await h.call(h.rec, "POST", `/${x === v ? "er/visits" : "ot/surgeries"}/${x.id}/bill`, {})).status, 409, "cannot be billed again from where it was noted");
  });

  it("a void gives every charge back to the stay with one credit note, and the next final bill is the same", async () => {
    await h.ok(h.call(h.owner, "POST", `/invoices/${bill.id}/void`, { reason: "Wrong consultant" }), 200);
    const notes = await h.raw((tx) => tx.creditNote.findMany({ where: { invoiceId: bill.id } }));
    assert.deepEqual(notes.map((n) => [n.kind, n.totalPaise]), [["VOID", bill.totalPaise]]);
    const again = await h.ok(h.call(h.rec, "POST", `/ipd/admissions/${stay}/bill`, {}));
    assert.equal(again.invoice.totalPaise, bill.totalPaise); assert.equal(again.invoice.lines.length, 6);
    assert.equal(again.settled.reduce((n: number, x: { fromDepositPaise: number }) => n + x.fromDepositPaise, 0), 200_000, "the deposit is used on it");
    bill = again.invoice;
  });

  it("each way of giving money back leaves exactly one credit note, and what is due stays one figure everywhere", async () => {
    await h.ok(h.call(h.rec, "POST", `/invoices/${bill.id}/payments`, { amountPaise: bill.totalPaise - 200_000, method: "UPI", reference: "UTR1" }));
    await h.ok(h.call(h.owner, "POST", `/invoices/${bill.id}/refunds`, { amountPaise: 21_000, to: "MONEY", method: "UPI", reason: "Meal not served" }));
    const row = () => h.raw((tx) => tx.invoice.findUniqueOrThrow({ where: { id: bill.id }, include: { creditNotes: true } }));
    let i = await row();
    assert.deepEqual([i.creditNotes.length, i.creditNotes[0]!.totalPaise, dueOn(i)], [1, 21_000, 0], "money given back is not owed again");
    const p = await h.patient("Second Bill");
    const b = await h.ok(h.call(h.rec, "POST", "/invoices", { patientId: p.id, lines: [{ feeItemId: fee.MEAL, description: "Visitor meal", unitPaise: 21_000 }] }));
    await h.deposit(p.id, 210, "CASH");
    await h.ok(h.call(h.rec, "POST", `/invoices/${b.id}/payments`, { method: "ADVANCE", amountPaise: 21_000 }));
    await h.ok(h.call(h.owner, "POST", `/invoices/${b.id}/refunds`, { amountPaise: 21_000, to: "ADVANCE", reason: "Not served" }));
    assert.equal(await h.raw((tx) => tx.creditNote.count({ where: { invoiceId: b.id } })), 1, "back onto the deposit is a refund like any other");
    i = await row();
    const money = await h.ok(h.call(h.rec, "GET", `/invoices/${bill.id}`), 200);
    assert.equal(money.totalPaise - money.creditedPaise - money.paidPaise <= 0, true);
  });

  it("the GST summary is what the bills and notes add up to", async () => {
    const [s, b] = [await summary(), await books()];
    assert.deepEqual([s.totals.net.totalPaise, s.totals.net.cgstPaise + s.totals.net.sgstPaise + s.totals.net.igstPaise], [b.total, b.tax]);
    assert.ok(b.tax > 0);
  });
});
