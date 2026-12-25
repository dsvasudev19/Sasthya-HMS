import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { financialYear } from "@hms/billing-core";
import { hashPassword } from "@hms/auth";
import { PASSWORD, addStaff, cleanupIdentities, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, owner: string, pharm: string, desk: string;
const GSTIN = "29ABCDE1234F1ZW"; // made up, with a correct check character
const FY = financialYear(new Date());
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => {
  const r = await app.inject({ method, url, headers: auth(token), payload });
  const json = String(r.headers["content-type"]).includes("json");
  return { status: r.statusCode, body: (json ? r.json() : r.body) as any, raw: r.rawPayload };
};
const ok = async (p: ReturnType<typeof call>, status?: number) => { const r = await p; assert.ok(status ? r.status === status : r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const inTenant = <R>(fn: (tx: Parameters<Parameters<typeof admin.$transaction>[0]>[0]) => Promise<R>, f = T) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx as never); });
const profile = (extra: object = {}) => ok(call(owner, "PUT", "/settings/profile", { legalName: "Test Care Pvt Ltd", address: "1 Main Road, Mysuru", phone: "9000011111", gstin: GSTIN, drugLicence: "KA-20B-1", ...extra }));
let seq = 0;
const patient = async (name = "Tax Tara") => noKnownAllergies(T, await ok(call(desk, "POST", "/patients", { fullName: `${name} ${++seq}`, phone: newPhone() })));
const medicine = async (extra: object = {}, qty = 1000) => {
  const m = await ok(call(pharm, "POST", "/medicines", { name: `Med ${++seq}`, pricePaise: 10_500, gstPercent: 5, hsnCode: "300490", genericName: "Paracetamol", manufacturer: "Acme", reorderLevel: 1, ...extra }));
  await ok(call(pharm, "POST", "/pharmacy/receipts", { medicineId: m.id, batchNo: `B${seq}`, expiryDate: day(300), qty }));
  return m as { id: string; name: string };
};
const sell = (items: { medicineId: string; qty: number }[], total: number, extra: object = {}) => call(pharm, "POST", "/pos/sales", { customerName: "Counter Customer", items, payments: total ? [{ method: "CASH", amountPaise: total }] : [], ...extra });
const lineSums = (lines: { amountPaise: number; discountPaise: number; valuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[]) => lines.reduce((a, l) => ({ amount: a.amount + l.amountPaise, discount: a.discount + l.discountPaise, value: a.value + l.valuePaise, tax: a.tax + l.cgstPaise + l.sgstPaise + l.igstPaise }), { amount: 0, discount: 0, value: 0, tax: 0 });
const isPdf = async (token: string, url: string) => { const r = await call(token, "GET", url); assert.equal(r.status, 200, url); assert.equal(r.raw.subarray(0, 4).toString(), "%PDF"); };

before(async () => {
  app = await makeApp();
  T = await makeTenant("gst");
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
  pharm = await staffToken(app, (await addStaff(T, "PHARMACIST", "Pharma")).phone);
  desk = await staffToken(app, T.receptionist.phone);
  await ok(call(pharm, "POST", "/pos/shifts/open", { openingCashPaise: 0 }));
});
after(async () => { await cleanupTenant(T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("registration decides the document", () => {
  it("without a GSTIN: a plain receipt, no tax inside it, and a warning that says so", async () => {
    const m = await medicine();
    // The counter learns this before the sale, without being able to see the hospital's bills.
    assert.equal((await ok(call(pharm, "GET", "/tax/options"))).gstStatus, "NOT_SET");
    const s = await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500));
    assert.deepEqual([s.invoice.docType, s.invoice.taxPaise, s.invoice.totalPaise], ["RECEIPT", 0, 10_500]);
    assert.match(s.warnings.join(" "), /No GSTIN is set/);
    assert.match(s.invoice.invoiceNo, new RegExp(`^[A-Z0-9]{1,3}-R${FY}-\\d{5}$`));
    await profile({ gstin: "", gstStatus: "UNREGISTERED" });
    const quiet = await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500));
    assert.deepEqual(quiet.warnings, [], "a hospital that said it is not registered is not nagged");
    assert.equal(quiet.invoice.docType, "RECEIPT");
  });
  it("checks the GSTIN itself and keeps the State in step with it", async () => {
    const typo = await call(owner, "PUT", "/settings/profile", { legalName: "X Care", gstin: "29ABCDE1234F1Z5" });
    assert.equal(typo.status, 400);
    assert.match(JSON.stringify(typo.body), /typing mistake/);
    assert.equal((await call(owner, "PUT", "/settings/profile", { legalName: "X Care", gstin: GSTIN, gstStatus: "UNREGISTERED" })).status, 400);
    assert.equal((await call(owner, "PUT", "/settings/profile", { legalName: "X Care", gstStatus: "REGISTERED" })).status, 400);
    const p = await profile({ pharmacistName: "Asha Rao", pharmacistRegNo: "KA-1234" });
    assert.deepEqual([p.stateCode, p.gstStatus], ["29", "REGISTERED"]);
    const again = await profile();
    assert.equal(again.pharmacistName, "Asha Rao", "a form that does not send a field does not clear it");
  });
  it("tax invoice, bill of supply, or both in one, by what is on the bill", async () => {
    const m = await medicine();
    const sale = (await ok(sell([{ medicineId: m.id, qty: 2 }], 21_000))).invoice;
    assert.deepEqual([sale.docType, sale.taxPaise], ["TAX_INVOICE", 1_000]);
    const p = await patient();
    const bill = (lines: object[], extra: object = {}) => call(desk, "POST", "/invoices", { patientId: p.id, lines, ...extra });
    const consult = await ok(bill([{ kind: "CONSULTATION", description: "Consultation", unitPaise: 20_000 }]));
    assert.deepEqual([consult.docType, consult.taxPaise, consult.lines[0].taxCategory, consult.lines[0].hsnSac], ["BILL_OF_SUPPLY", 0, "EXEMPT", "999312"]);
    const both = [{ kind: "CONSULTATION", description: "Consultation", unitPaise: 20_000 }, { kind: "SERVICE", description: "Visitor meal", unitPaise: 21_000, taxCategory: "TAXABLE", gstPercent: 5, hsnSac: "996333" }];
    const mixed = await ok(bill(both));
    assert.deepEqual([mixed.docType, mixed.taxPaise], ["INVOICE_CUM_BILL_OF_SUPPLY", 1_000]);
    assert.match((await bill(both, { customerGstin: "37AACCK2540G2ZR" })).body.error, /separate bills/);
    const open = await ok(bill([{ kind: "SERVICE", description: "Something new", unitPaise: 5_000 }]));
    assert.match(open.taxWarnings.join(" "), /GST has not been chosen for Something new/);
    for (const i of [sale, consult, mixed]) { await isPdf(owner, `/invoices/${i.id}/pdf`); await isPdf(owner, `/invoices/${i.id}/pdf?format=thermal`); }
    assert.equal((await bill([{ kind: "SERVICE", description: "Odd rate", unitPaise: 5_000, taxCategory: "TAXABLE", gstPercent: 12 }])).status, 400, "12% is not a rate in force for services here");
  });
  it("composition: a bill of supply that carries the words the rules ask for", async () => {
    await profile({ gstStatus: "COMPOSITION" });
    const m = await medicine();
    const inv = (await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500))).invoice;
    assert.deepEqual([inv.docType, inv.taxPaise], ["BILL_OF_SUPPLY", 0]);
    assert.match(inv.seller.statement, /composition taxable person/i);
    await profile({ gstStatus: "REGISTERED" });
  });
  it("a reprint keeps the name and registration of the day the bill was made", async () => {
    const m = await medicine();
    const inv = (await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500))).invoice;
    await profile({ legalName: "New Name Hospitals" });
    assert.equal((await ok(call(owner, "GET", `/invoices/${inv.id}`))).seller.name, "Test Care Pvt Ltd");
    await profile();
  });
});

describe("money", () => {
  it("line, bill and discount add up to the paisa, with awkward prices", async () => {
    const meds = [await medicine({ pricePaise: 333 }), await medicine({ pricePaise: 1_999, gstPercent: 18 }), await medicine({ pricePaise: 77, taxCategory: "NIL", gstPercent: 0 })];
    const items = meds.map((m, i) => ({ medicineId: m.id, qty: 3 + i * 4 }));
    const gross = 333 * 3 + 1_999 * 7 + 77 * 11;
    const inv = (await ok(sell(items, gross - 700, { discountPaise: 700, discountReason: "Round figure" }))).invoice;
    const t = lineSums(inv.lines);
    assert.equal(t.amount, gross); assert.equal(t.discount, 700); assert.equal(t.value + t.tax, inv.totalPaise); assert.equal(t.tax, inv.taxPaise);
    for (const l of inv.lines) assert.equal(l.cgstPaise, l.sgstPaise);
    assert.equal(inv.docType, "INVOICE_CUM_BILL_OF_SUPPLY");
  });
  it("goods to another State carry integrated tax; care given here never does", async () => {
    const m = await medicine();
    const away = (await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500, { customerState: "27", customerAddress: "Pune" }))).invoice;
    assert.deepEqual([away.placeOfSupply, away.lines[0].igstPaise, away.lines[0].cgstPaise], ["27", 500, 0]);
    const p = await patient();
    const here = await ok(call(desk, "POST", "/invoices", { patientId: p.id, customerState: "27", lines: [{ kind: "SERVICE", description: "Visitor meal", unitPaise: 21_000, taxCategory: "TAXABLE", gstPercent: 5 }] }));
    assert.deepEqual([here.placeOfSupply, here.lines[0].igstPaise, here.lines[0].cgstPaise], [null, 0, 500]);
  });
  it("Rs 50,000 of taxable goods needs a name and address at the counter", async () => {
    const m = await medicine({ pricePaise: 5_250_000 });
    assert.match((await sell([{ medicineId: m.id, qty: 1 }], 5_250_000)).body.error, /name and address/);
    await ok(sell([{ medicineId: m.id, qty: 1 }], 5_250_000, { customerAddress: "12 Hill View, Mysuru 570001" }));
  });
});

describe("numbers", () => {
  it("run without gaps or repeats when twenty bills are made at once, per kind of document", async () => {
    const m = await medicine(), p = await patient();
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? sell([{ medicineId: m.id, qty: 1 }], 10_500) : call(desk, "POST", "/invoices", { patientId: p.id, lines: [{ kind: "CONSULTATION", description: "Visit", unitPaise: 100 }] }))));
    const nos = made.map((r) => { assert.equal(r.status, 201, JSON.stringify(r.body)); return (r.body.invoice ?? r.body).invoiceNo as string; });
    assert.equal(new Set(nos).size, 20);
    for (const kind of ["T", "B"]) {
      const run = nos.filter((n) => n.includes(`-${kind}${FY}-`)).map((n) => Number(n.split("-")[2])).sort((a, b) => a - b);
      assert.equal(run.length, 10); assert.equal(run.at(-1)! - run[0]!, 9, "consecutive");
    }
    for (const n of nos) assert.match(n, /^[A-Za-z0-9/-]{1,16}$/);
  });
  it("a sale that fails takes no number, and an old number can never come back", async () => {
    const m = await medicine({}, 1);
    const a = (await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500))).invoice.invoiceNo as string;
    assert.equal((await sell([{ medicineId: m.id, qty: 5 }], 52_500)).status, 409);
    const n = await medicine();
    const b = (await ok(sell([{ medicineId: n.id, qty: 1 }], 10_500))).invoice.invoiceNo as string;
    assert.equal(Number(b.split("-")[2]) - Number(a.split("-")[2]), 1);
    assert.doesNotMatch(b, /^[A-Z0-9-]+-\d{4}-\d{5}$/, "older numbers had the year alone in that place");
  });
  it("each branch has its own series, long codes included, and two branches never share one", async () => {
    const [x, y] = [await ok(call(owner, "POST", "/branches", { code: "NORTHSID", name: "North side" })), await ok(call(owner, "POST", "/branches", { code: "NORTHEND", name: "North end" }))];
    const p = await patient();
    const at = (branch: string) => app.inject({ method: "POST", url: "/invoices", headers: { ...auth(owner), "x-branch-id": branch }, payload: { patientId: p.id, lines: [{ kind: "CONSULTATION", description: "Visit", unitPaise: 100 }] } }).then((r) => { assert.equal(r.statusCode, 201, r.body); return r.json().invoiceNo as string; });
    const [n1, n2, n3] = [await at(x.id), await at(y.id), await at(x.id)];
    assert.match(n1, new RegExp(`^NOR-B${FY}-00001$`)); assert.match(n2, new RegExp(`^NO2-B${FY}-00001$`)); assert.match(n3, /-00002$/);
    assert.equal((await call(owner, "PATCH", `/branches/${y.id}`, { invoiceSeries: "NOR" })).status, 409);
    assert.equal((await call(owner, "PATCH", `/branches/${y.id}`, { invoiceSeries: "NTH" })).status, 200);
    assert.match(await at(y.id), new RegExp(`^NTH-B${FY}-00001$`));
    const other = await ok(call(owner, "PATCH", `/branches/${y.id}`, { gstin: "37AACCK2540G2ZR", address: "5 Beach Road, Visakhapatnam" }));
    assert.equal(other.gstin, "37AACCK2540G2ZR");
    const row = await inTenant((tx) => tx.invoice.findFirstOrThrow({ where: { invoiceNo: n1 } })), later = await inTenant(async (tx) => tx.invoice.findFirstOrThrow({ where: { invoiceNo: (await at(y.id)) } }));
    assert.equal((row.seller as { gstin: string }).gstin, GSTIN);
    assert.deepEqual([(later.seller as { gstin: string }).gstin, (later.seller as { stateCode: string }).stateCode], ["37AACCK2540G2ZR", "37"]);
  });
  it("can be searched and scanned, credit notes too", async () => {
    const m = await medicine();
    const s = await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500));
    await ok(call(owner, "POST", `/invoices/${s.invoice.id}/refunds`, { amountPaise: 5_000, method: "CASH", reason: "Overcharged" }));
    const note = (await ok(call(owner, "GET", `/invoices/${s.invoice.id}`))).creditNotes[0];
    for (const code of [s.invoice.invoiceNo, note.noteNo, s.invoice.invoiceNo.toLowerCase()]) assert.equal((await ok(call(desk, "POST", "/scan", { code }))).kind, "INVOICE", code);
    assert.equal((await ok(call(owner, "GET", `/invoices?q=${note.noteNo}`))).length, 1);
    assert.equal((await ok(call(owner, "GET", `/credit-notes?q=${s.invoice.invoiceNo}`))).length, 1);
  });
});

describe("credit notes", () => {
  it("a return takes back exactly the returned goods; the last piece takes the last paisa of tax", async () => {
    const m = await medicine({ pricePaise: 333 }), n = await medicine({ pricePaise: 1_000, gstPercent: 18 });
    const s = await ok(sell([{ medicineId: m.id, qty: 3 }, { medicineId: n.id, qty: 1 }], 1_949, { discountPaise: 50, discountReason: "Round figure" }));
    const detail = await ok(call(pharm, "GET", `/pos/sales/${s.saleId}`));
    const line = detail.lines.find((l: { medicineId: string }) => l.medicineId === m.id);
    const notes = [];
    for (let i = 0; i < 3; i++) notes.push((await ok(call(pharm, "POST", "/pos/returns", { dispenseId: s.saleId, items: [{ dispenseLineId: line.id, qty: 1 }], reason: "Not needed", refundMethod: "CASH" }))).creditNote);
    assert.ok(notes.every((x) => new RegExp(`^[A-Z0-9]{1,3}-C${FY}-\\d{5}$`).test(x.noteNo)));
    const billed = s.invoice.lines.find((l: { medicineId: string }) => l.medicineId === m.id);
    const lines = await inTenant((tx) => tx.creditNoteLine.findMany({ where: { invoiceLineId: billed.id } }));
    assert.equal(lines.length, 3);
    const sum = (k: "amountPaise" | "cgstPaise" | "valuePaise") => lines.reduce((a, l) => a + l[k], 0);
    assert.ok(sum("amountPaise") <= billed.amountPaise - billed.discountPaise && billed.amountPaise - billed.discountPaise - sum("amountPaise") <= 2);
    assert.ok(Math.abs(sum("cgstPaise") - billed.cgstPaise) <= 1);
    assert.equal(notes[0].cgstPaise + notes[0].sgstPaise + notes[0].igstPaise + notes[0].valuePaise, notes[0].totalPaise);
    await isPdf(owner, `/credit-notes/${notes[0].id}/pdf`);
    // The counter prints the note for its own return, and nothing else of the hospital's bills.
    const ret = (await ok(call(pharm, "GET", "/pos/returns"))).find((r: { creditNotes: { id: string }[] }) => r.creditNotes[0]?.id === notes[0].id);
    await isPdf(pharm, `/pos/returns/${ret.id}/credit-note.pdf`);
    assert.equal((await call(pharm, "GET", `/credit-notes/${notes[0].id}/pdf`)).status, 403);
    assert.equal((await call(desk, "GET", `/pos/returns/${ret.id}/credit-note.pdf`)).status, 403);
  });
  it("a return at a hospital that is not registered has no credit note to print", async () => {
    const m = await medicine();
    await profile({ gstin: "", gstStatus: "UNREGISTERED" });
    const s = await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500));
    await profile();
    const line = (await ok(call(pharm, "GET", `/pos/sales/${s.saleId}`))).lines[0];
    const ret = await ok(call(pharm, "POST", "/pos/returns", { dispenseId: s.saleId, items: [{ dispenseLineId: line.id, qty: 1 }], reason: "Not needed", refundMethod: "CASH" }));
    assert.equal(ret.creditNote, null);
    assert.equal((await call(pharm, "GET", `/pos/returns/${ret.id}/credit-note.pdf`)).status, 404);
    assert.ok((await ok(call(owner, "GET", "/invoices?status=REFUNDED"))).some((i: { id: string }) => i.id === s.invoice.id));
  });
  it("refunding everything in parts credits the whole bill once, even when two refunds arrive together", async () => {
    const m = await medicine({ pricePaise: 9_999 });
    const inv = (await ok(sell([{ medicineId: m.id, qty: 1 }], 9_999))).invoice;
    const refund = (amountPaise: number) => call(owner, "POST", `/invoices/${inv.id}/refunds`, { amountPaise, method: "CASH", reason: "Quality" });
    const r = await Promise.all([refund(3_333), refund(3_333), refund(3_333), refund(3_333)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 201, 201, 409]);
    const notes = await inTenant((tx) => tx.creditNote.findMany({ where: { invoiceId: inv.id } }));
    assert.equal(notes.length, 3);
    assert.equal(notes.reduce((a, n) => a + n.totalPaise, 0), 9_999);
    assert.equal(notes.reduce((a, n) => a + n.cgstPaise + n.sgstPaise, 0), inv.taxPaise);
  });
  it("cancelling a taxed bill issues one; cancelling an exempt one, or a receipt, does not", async () => {
    const p = await patient();
    const taxed = await ok(call(desk, "POST", "/invoices", { patientId: p.id, lines: [{ kind: "SERVICE", description: "Meal", unitPaise: 2_100, taxCategory: "TAXABLE", gstPercent: 5 }] }));
    const free = await ok(call(desk, "POST", "/invoices", { patientId: p.id, lines: [{ kind: "CONSULTATION", description: "Visit", unitPaise: 2_100 }] }));
    for (const i of [taxed, free]) await ok(call(owner, "POST", `/invoices/${i.id}/void`));
    assert.equal(await inTenant((tx) => tx.creditNote.count({ where: { invoiceId: taxed.id, kind: "VOID", totalPaise: 2_100 } })), 1);
    assert.equal(await inTenant((tx) => tx.creditNote.count({ where: { invoiceId: free.id } })), 0);
    assert.equal((await call(owner, "POST", `/invoices/${taxed.id}/void`)).status, 409, "a second cancel does nothing");
  });
  it("an older bill, made before tax was kept per line, can still be credited at the rate it was charged", async () => {
    const p = await patient();
    const branch = await inTenant((tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }));
    const old = await inTenant(async (tx) => {
      const i = await tx.invoice.create({ data: { tenantId: T.tenantId, branchId: branch.id, invoiceNo: "OLD-2025-00001", patientId: p.id, source: "PHARMACY", status: "PAID", subtotalPaise: 11_200, totalPaise: 11_200, taxPaise: 1_200, paidPaise: 11_200, createdAt: new Date("2025-08-01T06:00:00Z") } });
      await tx.invoiceLine.create({ data: { tenantId: T.tenantId, invoiceId: i.id, kind: "MEDICINE", description: "Old Tab", quantity: 1, unitPaise: 11_200, amountPaise: 11_200, gstPercent: 12, taxCategory: "TAXABLE" } });
      return i;
    });
    await ok(call(owner, "POST", `/invoices/${old.id}/refunds`, { amountPaise: 5_600, method: "CASH", reason: "Half returned" }));
    const n = await inTenant((tx) => tx.creditNote.findFirstOrThrow({ where: { invoiceId: old.id } }));
    assert.deepEqual([n.totalPaise, n.cgstPaise + n.sgstPaise, n.withinTime], [5_600, 600, new Date() < new Date("2026-11-30T18:30:00Z")]);
    await isPdf(owner, `/invoices/${old.id}/pdf`);
    assert.equal((await ok(call(owner, "GET", `/invoices/${old.id}`))).invoiceNo, "OLD-2025-00001");
  });
  it("cannot be read by another hospital or by the pharmacy counter, and never changed", async () => {
    const id = (await inTenant((tx) => tx.creditNote.findFirstOrThrow())).id;
    const O = await makeTenant("gsto");
    const stranger = await staffToken(app, O.receptionist.phone);
    assert.equal((await call(stranger, "GET", `/credit-notes/${id}/pdf`)).status, 404);
    assert.equal((await call(stranger, "GET", "/credit-notes")).body.length, 0);
    assert.equal((await call(pharm, "GET", `/credit-notes/${id}/pdf`)).status, 403);
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.creditNote.updateMany({ data: { reason: "edited" } }); }));
    await cleanupTenant(O);
  });
});

describe("rooms", () => {
  it("taxes a room above the limit at 5%, and not intensive care, an ordinary ward or a room at exactly Rs 5,000", async () => {
    const ward = (name: string, kind: string, dailyRatePaise: number) => ok(call(owner, "POST", "/ipd/wards", { name, kind, dailyRatePaise, bedCount: 1 }));
    const wards = [await ward("Deluxe", "PRIVATE", 840_000), await ward("Critical", "ICU", 2_000_000), await ward("Edge", "PRIVATE", 500_000)];
    const beds = await inTenant((tx) => tx.bed.findMany({ where: { wardId: { in: wards.map((w) => w.id) } } }));
    const bed = (i: number) => beds.find((b) => b.wardId === wards[i].id)!.id;
    const p = await patient("Room Rita");
    const adm = await ok(call(owner, "POST", "/ipd/admissions", { patientId: p.id, bedId: bed(1), doctorId: T.doctor.id, reason: "Observation" }));
    await ok(call(owner, "POST", `/ipd/admissions/${adm.id}/transfer`, { bedId: bed(0), reason: "Better" }));
    await ok(call(owner, "POST", `/ipd/admissions/${adm.id}/transfer`, { bedId: bed(2), reason: "Cheaper room" }));
    // The ward is renamed and regraded after the stay; the stay itself must not change.
    await ok(call(owner, "PATCH", `/ipd/wards/${wards[1].id}`, { kind: "PRIVATE" }));
    const meal = await ok(call(owner, "POST", "/price-list", { name: "Visitor meal", category: "OTHER", pricePaise: 21_000, taxCategory: "TAXABLE", gstPercent: 5, sacCode: "996333" }));
    const out = await ok(call(owner, "POST", `/ipd/admissions/${adm.id}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Better now" }, extraCharges: [{ description: "Nursing", amountPaise: 50_000 }, { description: "Meals for family", amountPaise: 21_000, feeItemId: meal.id }] }));
    const by = (s: string) => out.invoice.lines.find((l: { description: string }) => l.description.startsWith(s));
    assert.deepEqual([by("Deluxe").taxCategory, by("Deluxe").gstPercent, by("Deluxe").cgstPaise + by("Deluxe").sgstPaise], ["TAXABLE", 5, 40_000]);
    assert.deepEqual([by("Critical").taxCategory, by("Edge").taxCategory, by("Nursing").taxCategory, by("Meals").taxCategory], ["EXEMPT", "EXEMPT", "EXEMPT", "TAXABLE"]);
    assert.equal(out.invoice.docType, "INVOICE_CUM_BILL_OF_SUPPLY");
    assert.equal(out.invoice.taxPaise, 41_000);
  });
  it("medicines for someone admitted follow the hospital's own choice", async () => {
    const ward = await ok(call(owner, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 1 }));
    const bed = await inTenant((tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward.id } }));
    const p = await patient("Inpatient Indu");
    await ok(call(owner, "POST", "/ipd/admissions", { patientId: p.id, bedId: bed.id, doctorId: T.doctor.id, reason: "Fever" }));
    const buy = async () => (await ok(sell([{ medicineId: (await medicine()).id, qty: 1 }], 10_500, { patientId: p.id, customerName: undefined }))).invoice;
    assert.equal((await buy()).taxPaise, 500);
    await profile({ inpatientMedicines: "EXEMPT" });
    const inv = await buy();
    assert.deepEqual([inv.docType, inv.taxPaise, inv.lines[0].taxCategory], ["BILL_OF_SUPPLY", 0, "EXEMPT"]);
    await profile({ inpatientMedicines: "TAXED" });
  });
});

describe("medicines", () => {
  it("refuses an ended or unknown rate, a bad HSN, and never picks a rate by itself", async () => {
    const post = (extra: object) => call(pharm, "POST", "/medicines", { name: `Rate ${++seq}`, pricePaise: 100, ...extra });
    assert.match((await post({ gstPercent: 12 })).body.error, /12% GST ended on 21 Sept? 2025/);
    assert.match((await post({ gstPercent: 28 })).body.error, /28% GST ended on 31 Jan 2026/);
    assert.equal((await post({ gstPercent: 7 })).status, 400);
    assert.equal((await post({ gstPercent: 5, hsnCode: "30049" })).status, 400);
    const none = (await post({})).body;
    assert.deepEqual([none.gstPercent, none.taxCategory], [0, "UNSPECIFIED"]);
  });
  it("changing one field leaves the rate and the schedule alone", async () => {
    const m = await medicine({ gstPercent: 18, scheduleClass: "H1" });
    const after = await ok(call(pharm, "PATCH", `/medicines/${m.id}`, { rack: "B2" }));
    assert.deepEqual([after.gstPercent, after.taxCategory, after.scheduleClass, after.scheduleDrug, after.reorderLevel], [18, "TAXABLE", "H1", true, 1]);
  });
  it("lists medicines on an ended rate, warns on their sale, and changes only what a person confirms", async () => {
    const m = await medicine({ pricePaise: 11_200 });
    await inTenant((tx) => tx.medicine.update({ where: { id: m.id }, data: { gstPercent: 12 } }));
    const row = (await ok(call(pharm, "GET", "/pharmacy/tax-check"))).rows.find((r: { id: string }) => r.id === m.id);
    assert.deepEqual(row.issues, ["RATE_ENDED"]);
    assert.deepEqual((await ok(call(pharm, "GET", "/medicines?q=Med"))).find((r: { id: string }) => r.id === m.id).taxIssues, ["RATE_ENDED"]);
    const s = await ok(sell([{ medicineId: m.id, qty: 1 }], 11_200));
    assert.match(s.warnings.join(" "), /no longer in force/);
    assert.equal(s.invoice.taxPaise, 1_200, "the rate on file is used until someone confirms the new one");
    assert.equal((await call(desk, "POST", "/pharmacy/tax-check", { ids: [m.id], gstPercent: 5 })).status, 403);
    assert.equal((await call(pharm, "POST", "/pharmacy/tax-check", { ids: [m.id], gstPercent: 12 })).status, 400);
    await ok(call(pharm, "POST", "/pharmacy/tax-check", { ids: [m.id], gstPercent: 5 }));
    const now = await inTenant((tx) => tx.medicine.findUniqueOrThrow({ where: { id: m.id } }));
    assert.deepEqual([now.gstPercent, now.pricePaise, !!now.taxConfirmedBy], [5, 11_200, true]);
  });
  it("import follows the same rules, row by row", async () => {
    const r = await ok(call(pharm, "POST", "/medicines/import", { rows: [{ name: `Imp A${seq}`, pricePaise: 100, gstPercent: 12 }, { name: `Imp B${seq}`, pricePaise: 100, gstPercent: 5, hsnCode: "3004" }, { name: `Imp C${seq}`, pricePaise: 100 }, { name: `Imp D${seq}`, pricePaise: 100, taxCategory: "NIL" }, { name: `Imp E${seq}`, pricePaise: 100, hsnCode: "12" }] }));
    assert.deepEqual([r.created, r.withoutRate, r.errors.map((e: { row: number }) => e.row)], [3, 1, [1, 5]]);
  });
  it("purchases keep the rate on the supplier's bill, checked against the bill's own date", async () => {
    const sup = await ok(call(pharm, "POST", "/suppliers", { name: `Supplier ${seq}`, gstin: "24AAICS5593B1ZC" }));
    assert.equal((await call(pharm, "POST", "/suppliers", { name: "Bad", gstin: "24AAICS5593B1ZD" })).status, 400);
    const m = await medicine();
    const grn = (billDate: string, gstPercent: number) => call(pharm, "POST", "/goods-receipts", { supplierId: sup.id, billNo: `S-${++seq}`, billDate, lines: [{ medicineId: m.id, batchNo: `P${++seq}`, expiryDate: day(400), qty: 10, costPaise: 1_120, gstPercent }] });
    // A rate that was in force for ten days last month, as when a notification changes one.
    await admin.gstRule.create({ data: { kind: "GOODS_RATE", label: "Ended", ratePercent: 3, effectiveFrom: new Date(day(-40)), effectiveTo: new Date(day(-30)), source: "Made up for this test" } });
    try {
      assert.equal((await grn(today, 3)).status, 400);
      await ok(grn(day(-35), 3));
    } finally { await admin.gstRule.deleteMany({ where: { source: "Made up for this test" } }); }
    const csv = String(await ok(call(owner, "GET", `/exports/GST_PURCHASES?from=${today}&to=${today}`)));
    assert.match(csv, /24AAICS5593B1ZC,S-\d+,\d{4}-\d\d-\d\d,.*,3,108\.74,3\.26,112\.00/);
  });
});

describe("scheduled medicines", () => {
  it("asks for what the register needs, by schedule", async () => {
    const [h, h1] = [await medicine({ scheduleClass: "H" }), await medicine({ scheduleClass: "H1" })];
    const buy = (m: { id: string }, extra: object) => sell([{ medicineId: m.id, qty: 1 }], 10_500, extra);
    assert.match((await buy(h, {})).body.error, /prescriber's name/);
    assert.match((await buy(h, { prescriber: "Dr Rao", customerName: "" })).body.error, /patient's name/);
    await ok(buy(h, { prescriber: "Dr Rao" }));
    assert.match((await buy(h1, { prescriber: "Dr Rao" })).body.error, /prescriber's address/);
    await ok(buy(h1, { prescriber: "Dr Rao", prescriberAddress: "4 Clinic Lane, Mysuru", prescriberRegNo: "KMC 1", customerName: "Register Ravi" }));
  });
  it("keeps the H1 register from the sale itself, with later returns beside it", async () => {
    const m = await medicine({ scheduleClass: "H1", name: `Register Tab ${++seq}` });
    const s = await ok(sell([{ medicineId: m.id, qty: 5 }], 52_500, { prescriber: "Dr Rao", prescriberAddress: "4 Clinic Lane", customerName: "Ravi" }));
    const line = (await ok(call(pharm, "GET", `/pos/sales/${s.saleId}`))).lines[0];
    await ok(call(pharm, "POST", "/pos/returns", { dispenseId: s.saleId, items: [{ dispenseLineId: line.id, qty: 2 }], reason: "Course cut short", refundMethod: "CASH" }));
    // Taking it off the schedule afterwards does not take the sale out of the register.
    await ok(call(pharm, "PATCH", `/medicines/${m.id}`, { scheduleClass: "NONE" }));
    const reg = await ok(call(pharm, "GET", "/pharmacy/registers?schedule=H1"));
    const row = reg.rows.find((r: { billNo: string }) => r.billNo === s.invoice.invoiceNo);
    assert.deepEqual([row.patient, row.prescriber, row.prescriberAddress, row.qty, row.returnedQty], ["Ravi", "Dr Rao", "4 Clinic Lane", 5, 2]);
    await isPdf(pharm, "/pharmacy/registers?schedule=H1&format=pdf");
    assert.match(String(await ok(call(pharm, "GET", "/pharmacy/registers?schedule=H1&format=csv"))), /4 Clinic Lane/);
    assert.equal((await call(desk, "GET", "/pharmacy/registers")).status, 403);
  });
});

describe("the return figures", () => {
  it("every section adds up to the bills and credit notes of the period", async () => {
    const m = await medicine();
    await ok(sell([{ medicineId: m.id, qty: 1 }], 10_500, { customerName: "Clinic", customerGstin: "24AAICS5593B1ZC", customerAddress: "Ahmedabad" }));
    const s = await ok(call(owner, "GET", `/exports/gst-summary?from=${today}&to=${today}`));
    const main = await inTenant((tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }));
    const [bills, notes] = await inTenant(async (tx) => [
      await tx.invoice.findMany({ where: { branchId: main.id, docType: { not: "RECEIPT" }, createdAt: { gte: new Date(`${today}T00:00:00+05:30`) } }, include: { creditNotes: true } }),
      await tx.creditNote.findMany({ where: { branchId: main.id, withinTime: true } }),
    ] as const);
    const live = bills.filter((b) => b.status !== "VOID" || b.creditNotes.some((c) => c.kind === "VOID"));
    const sum = (xs: { totalPaise: number }[]) => xs.reduce((a, x) => a + x.totalPaise, 0);
    assert.equal(s.totals.sales.totalPaise, sum(live), "sales are the bills");
    assert.equal(s.totals.credits.totalPaise, sum(notes), "credits are the credit notes");
    assert.equal(s.totals.net.totalPaise, sum(live) - sum(notes));
    const taxIn = (x: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => x.cgstPaise + x.sgstPaise + x.igstPaise;
    assert.equal(taxIn(s.totals.net), live.reduce((a, b) => a + b.taxPaise, 0) - notes.reduce((a, n) => a + taxIn(n), 0));
    const b2bNotes = s.creditNotes.filter((n: { customerGstin: string | null }) => n.customerGstin);
    assert.equal(sum(s.b2b) + sum(s.b2cLarge) + sum(s.b2c) + sum(s.exempt) - sum(b2bNotes), s.totals.net.totalPaise, "the sections share out the net");
    assert.equal(sum(s.hsn), s.totals.net.totalPaise, "and so does the HSN summary");
    assert.equal(s.b2b.length, 1);
    assert.ok(s.documents.every((x: { first: string; last: string }) => x.first <= x.last));
    // The register file carries the same money, row by row.
    const csv = String(await ok(call(owner, "GET", `/exports/GST_REGISTER?from=${today}&to=${today}`))).trim().split("\r\n").slice(1).filter((r) => !r.includes(",Receipt,"));
    assert.equal(Math.round(csv.reduce((a, r) => a + Number(r.split(",").at(-1)!.replace("'", "")) * 100, 0)), s.totals.net.totalPaise);
    for (const r of ["GST_B2B", "GST_B2C", "GST_HSN", "GST_EXEMPT", "GST_CREDIT_NOTES", "GST_DOCUMENTS"]) await ok(call(owner, "GET", `/exports/${r}?from=${today}&to=${today}`));
    await ok(call(owner, "POST", "/exports/schedules", { name: "Monthly HSN", report: "GST_HSN", frequency: "MONTHLY" }), 201);
    assert.equal((await call(pharm, "GET", "/exports/gst-summary")).status, 403);
  });
});

describe("a change of rate needs a row, not a release", () => {
  it("the operator adds and ends rules; every medicine follows from the date", async () => {
    const phone = newPhone();
    const person = await admin.identity.create({ data: { phone, fullName: "Operator", passwordHash: await hashPassword(PASSWORD) } });
    await admin.platformAdmin.create({ data: { identityId: person.id } });
    const op = (await app.inject({ method: "POST", url: "/auth/platform/login", payload: { phone, password: PASSWORD } })).json().token as string;
    const rule = { kind: "GOODS_RATE", label: "7%", ratePercent: 7, effectiveFrom: day(-1), source: "Test rule, removed at the end of this test" };
    assert.equal((await call(owner, "POST", "/platform/gst-rules", rule)).status, 403);
    assert.equal((await call(op, "POST", "/platform/gst-rules", { ...rule, source: "x" })).status, 400, "a rule names its notification");
    const r = await ok(call(op, "POST", "/platform/gst-rules", rule), 201);
    try {
      assert.equal((await call(op, "POST", "/platform/gst-rules", rule)).status, 409, "the same rate twice for the same days");
      const m = await medicine({ gstPercent: 7, pricePaise: 10_700 });
      assert.equal((await ok(sell([{ medicineId: m.id, qty: 1 }], 10_700))).invoice.taxPaise, 700);
      await ok(call(op, "POST", `/platform/gst-rules/${r.id}/end`, { effectiveTo: day(-1) }));
      assert.equal((await call(op, "POST", `/platform/gst-rules/${r.id}/end`, { effectiveTo: day(5) })).status, 409, "history is not reopened");
      assert.equal((await call(pharm, "POST", "/medicines", { name: "Too late", pricePaise: 100, gstPercent: 7 })).status, 400);
      assert.ok((await ok(call(pharm, "GET", "/pharmacy/tax-check"))).rows.find((x: { id: string; issues: string[] }) => x.id === m.id).issues.includes("RATE_ENDED"));
    } finally { await admin.gstRule.delete({ where: { id: r.id } }); await admin.platformAudit.deleteMany({ where: { operatorId: person.id } }); await admin.platformAdmin.deleteMany({ where: { identityId: person.id } }); await cleanupIdentities([phone]); }
  });
});
