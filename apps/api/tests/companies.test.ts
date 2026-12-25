import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", desk = "", nurse = "", other = "", north = "";
let co = "", emp = "", pid = "", consult = "";

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, headers: auth(token), payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body, type: String(res.headers["content-type"]) };
};
const newP = async (name: string) => (await call(rec, "POST", "/patients", { fullName: name, phone: newPhone() })).body.id as string;
const day = (n: number) => new Date(Date.now() + 19_800_000 + n * 86_400_000).toISOString().slice(0, 10);
const line = (rs: number) => [{ kind: "SERVICE", description: "Dressing", quantity: 1, unitPaise: rs * 100 }];
const invoice = async (id: string) => (await call(rec, "GET", `/invoices/${id}`)).body;
let n = 0;
const appPhones: string[] = [];
/** A company with one employee who is a registered patient. */
const company = async (terms: object = {}) => {
  const c = await call(adm, "POST", "/companies", { name: `Sample Works ${++n}`, creditDays: 30, gstin: "29ABCDE1234F1Z5", ...terms }); assert.equal(c.status, 201, JSON.stringify(c.body));
  const p = await newP(`Worker ${n}`);
  const m = await call(desk, "POST", `/companies/${c.body.id}/members`, { members: [{ employeeNo: `E${n}`, fullName: `Worker ${n}`, patientId: p }] }); assert.equal(m.status, 201, JSON.stringify(m.body));
  return { id: c.body.id as string, member: m.body[0].id as string, patient: p };
};
const billTo = (c: { id: string; member: string; patient: string }, rs: number, extra: object = {}, token = rec) => call(token, "POST", `/companies/${c.id}/bills`, { patientId: c.patient, memberId: c.member, lines: line(rs), ...extra });

before(async () => {
  app = await makeApp();
  T = await makeTenant("co"); O = await makeTenant("co2");
  for (const t of [T, O]) for (const feature of ["insurance", "multi_branch"]) await admin.tenantFeatureOverride.create({ data: { tenantId: t.tenantId, feature, enabled: true, setBy: t.doctor.id } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Accounts Head")).phone);
  desk = await staffToken(app, (await addStaff(T, "INSURANCE_DESK", "Credit Clerk")).phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister")).phone);
  rec = await staffToken(app, T.receptionist.phone);
  other = await staffToken(app, (await addStaff(O, "ADMIN", "Other Admin")).phone);
  const br = (await call(adm, "POST", "/branches", { code: "NORTH", name: "North" })).body.id;
  const nd = await addStaff(T, "RECEPTIONIST", "North Desk"); await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: nd.id, branchId: br } });
  north = await staffToken(app, nd.phone);
  ({ id: co, member: emp, patient: pid } = await company({ creditLimitPaise: 100_000_000 }));
  consult = (await call(rec, "GET", "/fee-items")).body.find((f: { code: string }) => f.code === "CONSULT_IN_PERSON").id;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await cleanupIdentities(appPhones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("company accounts", () => {
  it("adding a corporate payer makes its account, and the terms are checked", async () => {
    const p = (await call(adm, "POST", "/insurance/payers", { name: "From The Payer List", kind: "CORPORATE" })).body;
    assert.ok((await call(rec, "GET", "/companies")).body.some((c: { payerId: string }) => c.payerId === p.id));
    assert.equal((await call(adm, "POST", "/companies", { name: "Bad Gstin", gstin: "29ABC" })).status, 400);
    assert.equal((await call(adm, "POST", "/companies", { name: "Bad Dates", contractFrom: day(5), contractTo: day(1) })).status, 400);
    assert.equal((await call(desk, "PATCH", `/companies/${co}`, { creditLimitPaise: 1 })).status, 403);
    assert.equal((await call(rec, "POST", `/patients/${pid}/policies`, { payerId: p.id, policyNo: "EMP-1" })).status, 400, "company staff are not policies");
  });

  it("keeps employees and dependants, one row each, and dependants only under an employee", async () => {
    const add = (members: object[]) => call(desk, "POST", `/companies/${co}/members`, { members });
    assert.equal((await add([{ employeeNo: "E1", fullName: "Worker 1" }])).status, 409);
    assert.equal((await add([{ employeeNo: "E1", fullName: "Child One", relationship: "CHILD" }])).status, 400);
    const kid = await add([{ employeeNo: "ignored", fullName: "Child One", relationship: "CHILD", employeeId: emp }]);
    assert.equal(kid.body[0].employeeNo, "E1", "takes the employee's number");
    assert.equal((await add([{ employeeNo: "E1", fullName: "Grandchild", relationship: "CHILD", employeeId: kid.body[0].id }])).status, 404, "not a dependant's dependant");
    await call(adm, "PATCH", `/companies/${co}`, { coversDependants: false });
    const childP = await newP("Child One");
    assert.match((await call(rec, "POST", `/companies/${co}/bills`, { patientId: childP, memberId: kid.body[0].id, lines: line(10) })).body.error, /does not cover dependants/);
    await call(adm, "PATCH", `/companies/${co}`, { coversDependants: true });
    assert.equal((await call(rec, "POST", `/companies/${co}/bills`, { patientId: childP, memberId: kid.body[0].id, lines: line(10) })).status, 201);
    assert.equal((await call(rec, "POST", `/companies/${co}/bills`, { patientId: pid, memberId: kid.body[0].id, lines: line(10) })).status, 409, "that dependant is another patient now");
  });

  it("bills at the agreed prices: an item's own price first, then its kind, then the list", async () => {
    const c = await company();
    const list = (await call(rec, "GET", "/fee-items")).body.find((f: { id: string }) => f.id === consult).pricePaise;
    assert.equal((await call(adm, "PUT", `/companies/${c.id}/rates`, { rates: [{ feeItemId: consult, lineKind: "SERVICE", fixedPaise: 1 }] })).status, 400);
    assert.equal((await call(adm, "PUT", `/companies/${c.id}/rates`, { rates: [{ lineKind: "SERVICE", fixedPaise: 100 }] })).status, 400, "a fixed price needs an item");
    assert.equal((await call(adm, "PUT", `/companies/${c.id}/rates`, { rates: [{ feeItemId: consult, fixedPaise: 30_000 }, { lineKind: "SERVICE", discountPercent: 10 }] })).status, 200);
    const lines = [{ feeItemId: consult, description: "Consultation", unitPaise: 1 }, { kind: "SERVICE", description: "Dressing", quantity: 2, unitPaise: 10_000 }, { kind: "OTHER", description: "Form", unitPaise: 5_000 }];
    const q = (await call(rec, "POST", `/companies/${c.id}/quote`, { lines })).body;
    assert.deepEqual(q.lines.map((l: { unitPaise: number; listPaise: number }) => [l.listPaise, l.unitPaise]), [[list, 30_000], [10_000, 9_000], [5_000, 5_000]], "a price sent by the browser is not trusted for a list item");
    const b = await call(rec, "POST", `/companies/${c.id}/bills`, { patientId: c.patient, memberId: c.member, lines });
    assert.equal(b.body.totalPaise, 53_000); assert.equal(b.body.companyPaise, 53_000);
  });

  it("splits a bill, collects only the patient's part at the desk, and prints the company's GSTIN", async () => {
    const c = await company();
    const b = await billTo(c, 1000, { sharePercent: 80, payment: { method: "CASH" } });
    assert.equal(b.status, 201, JSON.stringify(b.body)); assert.equal(b.body.companyPaise, 80_000); assert.equal(b.body.patientPaise, 20_000);
    const inv = await invoice(b.body.invoiceId);
    assert.equal(inv.paidPaise, 20_000); assert.equal(inv.payers.company.duePaise, 80_000); assert.equal(inv.payers.patientDuePaise, 0);
    assert.equal(inv.payers.company.gstin, "29ABCDE1234F1Z5");
    assert.match((await call(rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 1000, method: "CASH" })).body.error, /is for Sample Works/);
    const patient = (await call(rec, "GET", `/patients/${c.patient}`)).body;
    assert.equal(patient.outstandingPaise, 0, "the patient owes nothing"); assert.equal(patient.companyDuePaise, 80_000);
    assert.equal((await billTo(c, 1000, { sharePercent: 80, payment: { method: "CASH", amountPaise: 30_000 } })).status, 400, "not more than the patient's part");
    assert.match((await call(rec, "GET", `/invoices/${inv.id}/pdf`)).type, /pdf/);
  });

  it("takes an existing bill, once, and lets it go again before it is on a statement", async () => {
    const c = await company();
    const inv = (await call(rec, "POST", "/invoices", { patientId: c.patient, lines: [{ description: "Discharge bill", unitPaise: 500_000 }], payment: { method: "CASH", amountPaise: 100_000 } })).body;
    const attach = (extra: object = {}) => call(rec, "POST", `/invoices/${inv.id}/company`, { accountId: c.id, memberId: c.member, ...extra });
    assert.equal((await attach()).status, 400, "the whole bill is more than what is open");
    const two = await Promise.all([attach({ sharePaise: 400_000 }), attach({ sharePaise: 400_000 })]);
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
    const ch = two.find((r) => r.status === 201)!.body.id;
    assert.equal((await call(nurse, "POST", `/companies/charges/${ch}/cancel`, { reason: "Mistake" })).status, 403);
    assert.equal((await call(desk, "POST", `/companies/charges/${ch}/cancel`, { reason: "Wrong company" })).body.status, "CANCELLED");
    assert.equal((await invoice(inv.id)).payers.patientDuePaise, 400_000);
    assert.equal((await attach({ sharePaise: 400_000 })).status, 201);
  });

  it("the patient's own app shows only the part that is left for them", async () => {
    const c = await company();
    const { phone } = (await call(rec, "GET", `/patients/${c.patient}`)).body;
    const app1 = await patientToken(app, phone);
    assert.equal((await call(app1, "POST", `/patient/hospitals/${T.tenantId}/join`, { patientId: c.patient })).status, 201);
    const inv = (await billTo(c, 1000, { sharePercent: 80 })).body;
    const mine = (await call(app1, "GET", "/patient/invoices")).body.find((x: { id: string }) => x.id === inv.invoiceId);
    assert.equal(mine.duePaise, 20_000, "the company's part is not asked of the patient");
    assert.equal((await call(app1, "GET", `/patient/invoices/${T.tenantId}/${inv.invoiceId}`)).body.duePaise, 20_000);
    appPhones.push(phone);
  });

  it("refuses an ended contract, someone who has left, and a missing letter", async () => {
    const ended = await company({ contractFrom: day(-60), contractTo: day(-1) });
    assert.match((await billTo(ended, 10)).body.error, /has ended/);
    const c = await company({ needsLetter: true });
    assert.equal((await billTo(c, 10)).body.code, "LETTER_NEEDED");
    assert.equal((await billTo(c, 10, { letterNo: "AUTH/9" })).status, 201);
    await call(desk, "PATCH", `/companies/${c.id}/members/${c.member}`, { validUntil: day(-1) });
    assert.match((await billTo(c, 10, { letterNo: "AUTH/9" })).body.error, /no longer covered/);
    const before = (await call(rec, "GET", `/invoices?patientId=${c.patient}`)).body.length;
    await billTo(c, 10, { letterNo: "AUTH/9" });
    assert.equal((await call(rec, "GET", `/invoices?patientId=${c.patient}`)).body.length, before, "a refused bill leaves nothing behind");
  });

  it("keeps to the credit limit when two desks bill at once, and needs a manager's reason to go past it", async () => {
    const c = await company({ creditLimitPaise: 100_000 });
    const r = await Promise.all([billTo(c, 700), billTo(c, 700), billTo(c, 700)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
    assert.equal(r.find((x) => x.status === 409)!.body.code, "CREDIT_LIMIT");
    assert.equal((await billTo(c, 700, { overrideReason: "Approved by phone" })).status, 409, "not the front desk");
    assert.equal((await billTo(c, 700, {}, adm)).body.reasonNeeded, true);
    assert.equal((await billTo(c, 700, { overrideReason: "Approved by phone" }, adm)).status, 201);
    assert.equal((await call(rec, "GET", `/companies/${c.id}`)).body.charges[0].overLimit, true);
  });
});

describe("statements and receipts", () => {
  it("puts each bill on one statement only, even when two people issue at once", async () => {
    const c = await company();
    await billTo(c, 100); await billTo(c, 200);
    const issue = () => call(desk, "POST", `/companies/${c.id}/statements`, { from: day(-7), to: day(0) });
    const two = await Promise.all([issue(), issue()]);
    assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
    const s = two.find((r) => r.status === 201)!.body;
    assert.equal(s.totalPaise, 30_000);
    assert.equal(s.dueOn.slice(0, 10), day(30));
    await billTo(c, 50);
    const next = (await issue()).body;
    assert.equal(next.totalPaise, 5_000, "only the new bill");
    await assert.rejects(admin.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`;
      const l = await tx.companyStatementLine.findFirstOrThrow({ where: { statementId: s.id } });
      await tx.companyStatementLine.create({ data: { tenantId: T.tenantId, statementId: next.id, chargeId: l.chargeId, amountPaise: 1 } });
    }), "the database refuses it as well");
    const d = (await call(desk, "GET", `/companies/statements/${s.id}`)).body;
    assert.equal(d.lines.length, 2); assert.equal(d.company.gstin, "29ABCDE1234F1Z5");
    assert.equal((await call(adm, "POST", `/invoices/${d.lines[0].invoiceId}/void`)).status, 409, "a bill on a statement cannot be voided");
    assert.match((await call(desk, "GET", `/companies/statements/${s.id}/pdf`)).type, /pdf/);
    const csv = (await call(desk, "GET", `/companies/statements/${s.id}/csv`)).body as string;
    assert.equal(csv.trim().split("\r\n").length, 3); assert.match(csv, /200\.00/);
    // Cancelling frees the bills for a corrected statement.
    assert.equal((await call(desk, "POST", `/companies/statements/${s.id}/cancel`, { reason: "Wrong dates" })).status, 403);
    assert.equal((await call(adm, "POST", `/companies/statements/${s.id}/cancel`, { reason: "Wrong dates" })).body.status, "CANCELLED");
    assert.equal((await call(adm, "POST", `/companies/statements/${s.id}/cancel`, { reason: "Again" })).status, 409);
    assert.equal((await issue()).body.totalPaise, 30_000);
  });

  it("spreads a receipt over the oldest bills, counts it once, and keeps what is left over in view", async () => {
    const c = await company();
    const before = (await call(rec, "GET", "/billing/collections")).body;
    const a = (await billTo(c, 100)).body, b = (await billTo(c, 200)).body, z = (await billTo(c, 300)).body;
    const s = (await call(desk, "POST", `/companies/${c.id}/statements`, { from: day(0), to: day(0) })).body;
    const receipt = (body: object, token = desk) => call(token, "POST", `/companies/${c.id}/receipts`, { method: "BANK_TRANSFER", receivedOn: day(0), ...body });
    const r = await Promise.all([receipt({ reference: "NEFT 77", amountPaise: 23_000, tdsPaise: 2_000 }), receipt({ reference: "neft 77", amountPaise: 23_000, tdsPaise: 2_000 })]);
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 201], "the same transfer entered twice is one receipt");
    assert.equal((await receipt({ reference: "NEFT 77", amountPaise: 5 })).status, 409);
    const [ia, ib, iz] = [await invoice(a.invoiceId), await invoice(b.invoiceId), await invoice(z.invoiceId)];
    assert.deepEqual([ia.status, ib.status, iz.status], ["PAID", "PARTIAL", "UNPAID"]); assert.equal(ib.paidPaise, 15_000);
    const after = (await call(rec, "GET", "/billing/collections")).body;
    assert.equal(after.collectedPaise - before.collectedPaise, 23_000, "the money, once, without the tax");
    assert.equal(after.billedPaise - before.billedPaise, 60_000, "a statement adds nothing to what was billed");
    assert.equal((await call(desk, "GET", `/companies/statements/${s.id}`)).body.duePaise, 35_000);
    assert.equal((await call(adm, "POST", `/companies/statements/${s.id}/cancel`, { reason: "Too late" })).status, 409);
    const big = (await receipt({ reference: "NEFT 78", amountPaise: 50_000 })).body;
    assert.equal(big.unmatchedPaise, 15_000);
    await billTo(c, 100);
    assert.equal((await call(desk, "POST", `/companies/receipts/${big.id}/match`)).body.unmatchedPaise, 5_000, "used on the next bill");
    const d = (await call(desk, "GET", `/companies/${c.id}`)).body;
    assert.equal(d.owedPaise, 0); assert.equal(d.ageing.totalPaise, 0);
  });

  it("moves what a company refuses to the patient, or writes it off with permission", async () => {
    const c = await company(), b = (await billTo(c, 100)).body;
    const short = (body: object, token = desk) => call(token, "POST", `/companies/charges/${b.chargeId}/short`, { reason: "Not covered", ...body });
    assert.equal((await short({ bearer: "WRITE_OFF", amountPaise: 1000 })).status, 403);
    assert.equal((await short({ bearer: "PATIENT", amountPaise: 4_000 })).status, 200);
    assert.equal((await short({ bearer: "WRITE_OFF", amountPaise: 6_001 }, adm)).status, 409);
    assert.equal((await short({ bearer: "WRITE_OFF", amountPaise: 6_000 }, adm)).status, 200);
    const inv = await invoice(b.invoiceId);
    assert.equal(inv.payers.patientDuePaise, 4_000); assert.equal(inv.payers.company.duePaise, 0);
    assert.equal((await call(rec, "POST", `/invoices/${inv.id}/payments`, { amountPaise: 4_000, method: "CASH" })).body.status, "PAID");
  });

  it("reports what each company owes by age", async () => {
    const c = await company(); await billTo(c, 100);
    const s = (await call(desk, "POST", `/companies/${c.id}/statements`, { from: day(0), to: day(0) })).body;
    await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRaw`UPDATE hms.company_statements SET due_on = ${day(-40)}::date WHERE id = ${s.id}::uuid`; });
    await billTo(c, 70);
    const g = (await call(rec, "GET", "/companies")).body.find((x: { id: string }) => x.id === c.id).ageing;
    assert.deepEqual([g.d60, g.unbilledPaise, g.totalPaise], [10_000, 7_000, 17_000]);
    assert.match((await call(desk, "GET", "/companies/ageing.csv")).body as string, /Over 60 days late/);
  });
});

describe("who can see and do what", () => {
  it("keeps companies inside the hospital, and bills, statements and receipts inside the branch", async () => {
    const c = await company(), b = (await billTo(c, 100)).body;
    const s = (await call(desk, "POST", `/companies/${c.id}/statements`, { from: day(0), to: day(0) })).body;
    assert.equal((await call(other, "GET", `/companies/${c.id}`)).status, 404);
    assert.equal((await call(other, "GET", `/companies/statements/${s.id}`)).status, 404);
    assert.equal((await call(other, "POST", `/companies/${c.id}/statements`, { from: day(0), to: day(0) })).status, 404);
    assert.deepEqual((await call(other, "GET", "/companies")).body, []);
    assert.equal((await call(north, "GET", `/companies/statements/${s.id}`)).status, 404);
    assert.equal((await call(north, "POST", `/companies/charges/${b.chargeId}/cancel`, { reason: "Not mine" })).status, 404);
    const seen = (await call(north, "GET", `/companies/${c.id}`)).body;
    assert.deepEqual([seen.charges.length, seen.statements.length], [0, 0]);
    assert.equal(seen.owedPaise, 10_000, "the credit limit is for the whole hospital, so the total is shown");
    assert.equal((await call(nurse, "GET", "/companies")).status, 403);
    assert.equal((await call(desk, "POST", `/companies/${c.id}/bills`, { patientId: c.patient, memberId: c.member, lines: line(1) })).status, 403, "raising a bill needs the billing permission");
  });
});
