import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ALL_PERMISSIONS } from "@hms/auth";
import type { TenantTx } from "@hms/db";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, switchOn, type Fixture } from "./helpers";

/**
 * Every route that names a record by its id is called with a record of another branch, and with one of another hospital. Records that belong to a
 * branch must not exist for someone who works elsewhere; those that belong to the whole hospital (the patient, the medical history, the catalogues,
 * the team) must not exist for another hospital. Then the same request is made by the right person, to prove the record was there to be found.
 */
type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
/** boss: everything, in branch B where the records are. here: everything except other branches, in branch A. away: the owner of another hospital. */
let boss = "", here = "", away = "", doctor = "";
const id: Record<string, string> = {}, foreign: Record<string, string> = {};
let branchB = "", mainBranch = "", setOnShelf = "";
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * DAY).toISOString().slice(0, 10);
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
const call = async (token: string, method: string, url: string, payload?: unknown, branch?: string) => {
  const res = await app.inject({ method: method as "GET", url, headers: { ...auth(token), ...(branch ? { "x-branch-id": branch } : {}) }, payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.body };
};
const make = async (url: string, payload: unknown, token = boss) => { const r = await call(token, "POST", url, payload, branchB); assert.ok(r.status < 300, `${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

before(async () => {
  app = await makeApp();
  T = await makeTenant("sweep"); O = await makeTenant("sweep2");
  await admin.tenant.updateMany({ where: { id: { in: [T.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } });
  await switchOn(T, "equipment", "cssd", "waste"); await switchOn(O, "equipment", "cssd", "waste");
  boss = await staffToken(app, (await addStaff(T, "OWNER", "Boss")).phone);
  away = await staffToken(app, (await addStaff(O, "OWNER", "Away")).phone);
  await admin.tenantRole.create({ data: { tenantId: T.tenantId, key: "ONE_BRANCH", name: "One branch", permissions: ALL_PERMISSIONS.filter((p) => p !== "branches:all") } });
  const h = await addStaff(T, "ONE_BRANCH", "Here"); here = await staffToken(app, h.phone);
  branchB = (await call(boss, "POST", "/branches", { code: "BEE", name: "Branch B" })).body.id;
  mainBranch = (await inTenant(T, (tx) => tx.branch.findFirstOrThrow({ where: { isMain: true } }))).id;
  await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: h.id, branchId: mainBranch } });
  await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: T.doctor.id, branchId: branchB } });
  doctor = await staffToken(app, T.doctor.phone);
  id.chequeKind = "payment"; id.doctorId = T.doctor.id; id.staff = T.receptionist.id; id.none = "00000000-0000-4000-8000-000000000000";

  const patient = async (name: string) => (await noKnownAllergies(T, (await make("/patients", { fullName: name })) as { id: string })).id;
  id.patient = await patient("Sweep Patient"); id.patient2 = await patient("Second Person"); id.patient3 = await patient("Third Person");
  id.branch = branchB;
  // A registered hospital, so that refunds and returns come with credit notes.
  assert.equal((await call(boss, "PUT", "/settings/profile", { legalName: "Sweep Care", gstin: "29ABCDE1234F1ZW" })).status, 200);
  id.profile = T.doctor.id;
  assert.equal((await call(boss, "PUT", `/doctor-profiles/${T.doctor.id}`, { displayName: "Dr Sweep" })).status, 200);
  id.doctorLeave = (await make(`/doctor-profiles/${T.doctor.id}/leaves`, { fromDate: day(300), toDate: day(301) })).id;
  const book = async (p: string, extra: object = {}) => (await make("/appointments", { patientId: p, doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + 60_000 * (extra as { m?: number }).m!).toISOString(), channel: (extra as { channel?: string }).channel })).id as string;
  id.appointment = await book(id.patient, { m: 1 }); id.tele = await book(id.patient, { m: 2, channel: "TELE" });
  await call(boss, "PATCH", `/appointments/${id.appointment}`, { status: "CHECKED_IN" }, branchB);
  const saved = await call(doctor, "PUT", `/appointments/${id.appointment}/consultation`, { diagnosis: "Cold", items: [{ name: "Rest", quantity: 1 }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); id.consultation = saved.body.id;
  id.invoice = (await make("/invoices", { patientId: id.patient, lines: [{ description: "Dressing", unitPaise: 10_000 }] })).id;
  id.advance = (await make(`/patients/${id.patient}/advances`, { amountPaise: 5_000, method: "CASH" })).id;
  id.advance ??= (await inTenant(T, (tx) => tx.patientAdvance.findFirstOrThrow())).id;
  // Money: a cheque at the bank, an online payment nobody could place, a request for a discount, and a closed day.
  const cheque = await make("/invoices", { patientId: id.patient, lines: [{ description: "Plaster", unitPaise: 10_000 }], payment: { method: "CHEQUE", reference: "000111" } });
  id.cheque = (await inTenant(T, (tx) => tx.payment.findFirstOrThrow({ where: { invoiceId: cheque.id } }))).id;
  id.unmatched = await inTenant(T, async (tx) => (await tx.unmatchedPayment.create({ data: { tenantId: T.tenantId, branchId: branchB, patientId: id.patient, gatewayPaymentId: "pay_sweep", amountPaise: 500, cause: "LINK_NOT_FOUND" } })).id);
  id.discountAsk = (await make("/billing/discount-approvals", { context: "BILL", patientId: id.patient, subtotalPaise: 100, discountPaise: 50, reason: "Staff family" })).id;
  id.closing = (await make("/billing/closings", { date: day(-3), countedCashPaise: 0 })).id;
  const paid = (await make("/invoices", { patientId: id.patient, lines: [{ description: "Cast", unitPaise: 10_000 }], payment: { method: "CASH" } })).id;
  await make(`/invoices/${paid}/refunds`, { amountPaise: 1_000, method: "CASH", reason: "Charged twice" });
  id.creditNote = (await inTenant(T, (tx) => tx.creditNote.findFirstOrThrow())).id;
  id.invite = (await make("/team", { fullName: "Asked Person", phone: newPhone(), roles: ["NURSE"] })).invite.id;
  id.fee = (await make("/price-list", { name: "Dressing", category: "PROCEDURE", pricePaise: 10_000 })).id;
  const plan = (await call(boss, "GET", "/card-plans")).body[0].id;
  id.card = (await make("/cards", { planId: plan, ownerPatientId: id.patient, paymentMethod: "CASH" })).id;

  const test = (await call(boss, "GET", "/lab/tests")).body.find((t: { code: string }) => t.code === "HB"); id.labTest = test.id;
  const order = async () => (await make("/lab/orders", { patientId: id.patient3, testIds: [test.id], payment: { method: "CASH" } }));
  id.labOrder = (await order()).id; const critical = await order(); id.labCritical = critical.id;
  await make(`/lab/orders/${critical.id}/collect`, {});
  assert.equal((await call(boss, "PUT", `/lab/orders/${critical.id}/results`, { results: [{ itemId: critical.items[0].id, resultValue: 4 }] }, branchB)).status, 200);
  id.labAlert = (await inTenant(T, (tx) => tx.labResultAlert.findFirstOrThrow())).id; id.labItem = critical.items[0].id;

  const ward = await make("/ipd/wards", { name: "Ward B", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 4 }); id.ward = ward.id;
  const beds = await inTenant(T, (tx) => tx.bed.findMany({ where: { wardId: ward.id }, orderBy: { code: "asc" } })); id.bed = beds[1]!.id; id.bed3 = beds[2]!.id;
  id.admission = (await make("/ipd/admissions", { patientId: id.patient2, bedId: beds[0]!.id, doctorId: T.doctor.id, reason: "Fever" })).id;
  id.admissionCharge = (await make(`/ipd/admissions/${id.admission}/charges`, { items: [{ feeItemId: id.fee }] })).charges[0].id;
  id.theatre = (await make("/ot/theatres", { name: "OT B" })).id;
  id.surgery = (await make("/ot/surgeries", { theatreId: id.theatre, patientId: id.patient3, procedure: "Suturing", surgeonId: T.doctor.id, start: new Date(Date.now() + 1000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() })).id;
  await make(`/ot/surgeries/${id.surgery}/act`, { action: "start" });
  id.surgeryCharge = (await make(`/ot/surgeries/${id.surgery}/charges`, { items: [{ feeItemId: id.fee }] })).charges[0].id;
  // Equipment: a machine with a plan, a job and a part, a second one whose condemning somebody else asked for, and an incident.
  const other = await staffToken(app, (await addStaff(T, "ADMIN", "Other Admin")).phone);
  id.asset = (await make("/equipment/assets", { name: "Boyle's machine", serialNo: "SW-1" })).id;
  id.schedule2 = (await make(`/equipment/assets/${id.asset}/schedules`, { kind: "MAINTENANCE", title: "Service", every: 6, unit: "MONTH", nextDue: day(1) })).id;
  id.schedule3 = (await make(`/equipment/assets/${id.asset}/schedules`, { kind: "CALIBRATION", title: "Calibrate", every: 1, unit: "MONTH", nextDue: day(1) })).id;
  id.job = (await make(`/equipment/schedules/${id.schedule3}/work`, {})).id;
  id.part = (await make(`/equipment/work/${id.job}/parts`, { name: "Valve", unitPaise: 100 })).parts[0].id;
  id.asset2 = (await make("/equipment/assets", { name: "Old warmer" })).id;
  id.condemnation = (await make(`/equipment/assets/${id.asset2}/condemn`, { reason: "Beyond repair", disposal: "SCRAP" }, other)).id;
  id.incident = (await make("/equipment/incidents", { eventOn: day(0), eventKind: "NEAR_MISS", description: "The alarm did not sound", assetId: id.asset })).id;
  const paper = "----q", sheet = Buffer.from(`--${paper}\r\nContent-Disposition: form-data; name="file"; filename="bill.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 bill\r\n--${paper}--\r\n`);
  const bill = await app.inject({ method: "POST", url: `/equipment/assets/${id.asset}/documents`, headers: { ...auth(boss), "x-branch-id": branchB, "content-type": `multipart/form-data; boundary=${paper}` }, payload: sheet }); assert.equal(bill.statusCode, 201, bill.body);
  id.assetPaper = bill.json().id;
  // Sterile supply: a released load with a set that is out, a load that waits, and an implant on the operation.
  id.steriliser = (await make("/cssd/sterilisers", { name: "Autoclave", method: "STEAM" })).id;
  const set = async (name: string) => (await make("/cssd/sets", { name, contents: [{ name: "Forceps", quantity: 2 }], shelfLifeDays: 30 })) as { id: string; setNo: string };
  const s1 = await set("Suture set"), s2 = await set("Dressing set"), s3 = await set("Minor set"); id.set = s1.id;
  const load = await make("/cssd/cycles", { steriliserId: id.steriliser, setIds: [s1.id, s3.id] }); id.load = load.id;
  await make(`/cssd/cycles/${load.id}/results`, { chemical: "PASS" }); await make(`/cssd/cycles/${load.id}/release`, {});
  id.issue = (await make("/cssd/issues", { code: s1.setNo, toKind: "WARD", toName: "Ward B" })).id; setOnShelf = s3.setNo;
  id.load2 = (await make("/cssd/cycles", { steriliserId: id.steriliser, setIds: [s2.id] })).id;
  await make(`/cssd/cycles/${id.load2}/results`, { chemical: "PASS" });
  id.surgeryItem = (await make(`/cssd/surgeries/${id.surgery}/items`, { kind: "IMPLANT", name: "Plate", lotNo: "LOT-1" })).items[0].id;
  // Waste: a bag, one that has gone, and an accident.
  const bag = async () => (await make("/waste/bags", { category: "RED", area: "Ward B", grams: 500 })).id as string;
  id.bag = await bag(); id.handover = (await make("/waste/handovers", { bagIds: [await bag()], facility: "Sweep Treatment" })).id;
  id.accident = (await make("/waste/accidents", { happenedAt: new Date().toISOString(), kind: "SPILL", area: "Ward B", sequence: "A bag burst" })).id;
  id.er = (await make("/er/visits", { patientLabel: "Unknown man", complaint: "Fall", triage: 3 })).id;
  id.erCharge = (await make(`/er/visits/${id.er}/charges`, { items: [{ feeItemId: id.fee }] })).charges[0].id;

  id.medicine = (await make("/medicines", { name: "Sweepol", genericName: "Paracetamol", pricePaise: 1_000 })).id;
  id.supplier = (await make("/suppliers", { name: "Sweep Supplier" })).id;
  const line = { medicineId: id.medicine, qty: 10, costPaise: 500 };
  id.po = (await make("/purchase-orders", { supplierId: id.supplier, lines: [line] })).id;
  id.grn = (await make("/goods-receipts", { supplierId: id.supplier, lines: [{ ...line, qty: 50, batchNo: "B1", expiryDate: day(400) }] })).id;
  id.batch = (await inTenant(T, (tx) => tx.stockBatch.findFirstOrThrow())).id;
  id.posShift = (await make("/pos/shifts/open", { openingCashPaise: 0 })).id;
  const sale = await make("/pos/sales", { patientId: id.patient, items: [{ medicineId: id.medicine, qty: 2 }], payments: [] }); id.sale = sale.saleId;
  id.saleLine = (await inTenant(T, (tx) => tx.dispenseLine.findFirstOrThrow({ where: { dispenseId: id.sale } }))).id;

  const back = await make("/pos/sales", { items: [{ medicineId: id.medicine, qty: 2 }], payments: [{ method: "CASH", amountPaise: 2_000 }] });
  const backLine = (await inTenant(T, (tx) => tx.dispenseLine.findFirstOrThrow({ where: { dispenseId: back.saleId } }))).id;
  id.saleReturn = (await make("/pos/returns", { dispenseId: back.saleId, items: [{ dispenseLineId: backLine, qty: 1 }], reason: "Not needed", refundMethod: "CASH" })).id;

  id.payer = (await make("/insurance/payers", { name: "Sweep Insurer", kind: "INSURER" })).id;
  id.insurancePolicy = (await make(`/patients/${id.patient}/policies`, { payerId: id.payer, policyNo: "SW-1" })).id;
  id.claim = (await make("/insurance/claims", { patientId: id.patient, payerId: id.payer, policyId: id.insurancePolicy, kind: "REIMBURSEMENT", invoiceId: id.invoice })).id;
  // A part of the claim nobody has decided, and a list of settlements.
  id.deduction = await inTenant(T, async (tx) => (await tx.claimDeduction.create({ data: { tenantId: T.tenantId, claimId: id.claim!, kind: "DISALLOWED", amountPaise: 100, reason: "Food", createdBy: T.doctor.id } })).id);
  id.remittance = (await make("/insurance/remittances", { payerId: id.payer, reference: "UTR-SWEEP", amountPaise: 10_000, receivedOn: day(0) })).id;
  // A company, its employee, two bills it pays for, a statement and a payment.
  id.company = (await make("/companies", { name: "Sweep Works" })).id;
  const people = (await make(`/companies/${id.company}/members`, { members: [{ employeeNo: "E1", fullName: "Sweep Patient" }] })); void people;
  id.member = (await inTenant(T, (tx) => tx.companyMember.findFirstOrThrow({ where: { accountId: id.company } }))).id;
  const works = () => make(`/companies/${id.company}/bills`, { patientId: id.patient, memberId: id.member, lines: [{ description: "Health check", unitPaise: 10_000 }] });
  await works();
  id.statement = (await make(`/companies/${id.company}/statements`, { from: day(0), to: day(0) })).id;
  id.receipt = (await make(`/companies/${id.company}/receipts`, { method: "UPI", reference: "UPI-1", receivedOn: day(0), amountPaise: 1_000 })).id;
  await works();
  id.companyCharge = (await inTenant(T, (tx) => tx.companyCharge.findFirstOrThrow({ where: { statementLines: { none: {} } } }))).id;
  // A package and two patients on it.
  id.package = (await make("/packages", { code: "SWC", name: "Sweep Check-up", kind: "CHECKUP", pricePaise: 50_000, items: [{ kind: "FEE", feeItemId: id.fee, quantity: 3 }, { kind: "LAB_TEST", labTestId: test.id, quantity: 1 }] })).id;
  id.packageSale = (await make(`/patients/${id.patient2}/packages`, { packageId: id.package, orderTests: false })).id;
  id.packageItem = (await inTenant(T, (tx) => tx.patientPackageItem.findFirstOrThrow({ where: { saleId: id.packageSale, kind: "FEE" } }))).id;
  await make(`/package-sales/${id.packageSale}/uses`, { itemId: id.packageItem });
  id.packageUse = (await inTenant(T, (tx) => tx.packageUse.findFirstOrThrow({ where: { saleId: id.packageSale } }))).id;
  id.rosterShift = (await make("/roster/shifts", { identityId: T.doctor.id, date: day(2), startTime: "09:00", endTime: "17:00" })).id;
  id.leave = (await make("/leave", { fromDate: day(50), toDate: day(51), kind: "CASUAL" }, doctor)).id;
  await call(boss, "PUT", "/payouts/shares", { doctorId: T.doctor.id, source: "CONSULTATION", percent: 30, effectiveFrom: "2020-01-01" });
  id.payout = await inTenant(T, async (tx) => (await tx.doctorPayout.create({ data: { tenantId: T.tenantId, doctorId: T.doctor.id, period: "2026-01", grossPaise: 1, sharePaise: 1, lines: [], approvedBy: T.doctor.id } })).id);
  id.message = await inTenant(T, async (tx) => (await tx.message.create({ data: { tenantId: T.tenantId, patientId: id.patient, toPhone: "7000000000", template: "MANUAL", body: "Hello", status: "FAILED", dedupeKey: "sweep" } })).id);
  id.task = (await make("/tasks", { title: "Ring the lab" })).id;
  id.rule = (await make("/safety/rules", { a: "Warfarin", b: "Aspirin", severity: "SERIOUS", advice: "Watch for bleeding", source: "Hospital formulary" }, doctor)).id;
  id.role = (await make("/roles", { key: "SPARE", name: "Spare", permissions: ["patients:read"] })).id;
  id.policy = (await make("/policies", { name: "Night refunds", permission: "billing:refund", conditions: [{ attr: "amountPaise", op: "gt", value: 99_999_999 }], message: "Ask first" })).id;
  id.schedule = (await make("/exports/schedules", { name: "Daily", report: "COLLECTIONS", frequency: "DAILY" })).id;
  id.run = (await make(`/exports/schedules/${id.schedule}/run`, {})).id;
  const b = "----s", pdf = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nCONSENT\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="c.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n--${b}--\r\n`);
  const up = await app.inject({ method: "POST", url: `/patients/${id.patient}/documents`, headers: { ...auth(boss), "content-type": `multipart/form-data; boundary=${b}` }, payload: pdf }); assert.equal(up.statusCode, 201, up.body);
  id.document = up.json().id;
  await make(`/insurance/claims/${id.claim}/documents`, { documentIds: [id.document] });
  id.claimPaper = (await inTenant(T, (tx) => tx.claimDocument.findFirstOrThrow({ where: { claimId: id.claim } }))).id;

  // A family member's access and a request, as the patient app makes them.
  await inTenant(T, async (tx) => {
    id.familyLink = (await tx.familyLink.create({ data: { tenantId: T.tenantId, identityId: T.receptionist.id, patientId: id.patient!, relation: "PARENT", via: "PHONE" } })).id;
    id.request = (await tx.patientRequest.create({ data: { tenantId: T.tenantId, identityId: T.receptionist.id, patientId: id.patient!, kind: "DATA_COPY" } })).id;
  });

  // The other hospital's own people and places, for forms that carry ids.
  foreign.patient = (await call(away, "POST", "/patients", { fullName: "Foreign Patient" })).body.id;
  foreign.doctor = O.doctor.id;
  foreign.branch = (await inTenant(O, (tx) => tx.branch.findFirstOrThrow())).id;
  foreign.labTest = (await call(away, "GET", "/lab/tests")).body[0].id;
  foreign.medicine = (await call(away, "POST", "/medicines", { name: "Foreignol", pricePaise: 100 })).body.id;
  foreign.supplier = (await call(away, "POST", "/suppliers", { name: "Foreign Supplier" })).body.id;
  foreign.payer = (await call(away, "POST", "/insurance/payers", { name: "Foreign Payer", kind: "TPA" })).body.id;
  foreign.fee = (await call(away, "POST", "/price-list", { name: "Foreign fee", pricePaise: 5 })).body.id;
  foreign.theatre = (await call(away, "POST", "/ot/theatres", { name: "Foreign OT" })).body.id;
  const far = (await call(away, "POST", "/equipment/assets", { name: "Foreign lamp" })).body, more = (await call(away, "POST", "/equipment/assets", { name: "Second lamp" })).body, third = (await call(away, "POST", "/equipment/assets", { name: "Third lamp" })).body; void more;
  foreign.asset = far.id; foreign.assetNo = third.assetNo; // the third number exists only there
  foreign.set = (await call(away, "POST", "/cssd/sets", { name: "Foreign set", contents: [{ name: "Forceps", quantity: 1 }], shelfLifeDays: 7 })).body.id;
  foreign.bag = (await call(away, "POST", "/waste/bags", { category: "RED", area: "Ward", grams: 10 })).body.id;
  foreign.plan = (await call(away, "GET", "/card-plans")).body[0].id;
  const w = (await call(away, "POST", "/ipd/wards", { name: "Foreign ward", kind: "GENERAL", dailyRatePaise: 1, bedCount: 1 })).body;
  foreign.bed = (await inTenant(O, (tx) => tx.bed.findFirstOrThrow({ where: { wardId: w.id } }))).id;
  for (const [k, v] of Object.entries({ ...id, ...foreign })) assert.ok(v, `${k} was made`);
});
after(async () => {
  await admin.staffBranch.deleteMany({ where: { tenantId: T.tenantId } });
  await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect();
});

/** route -> what the id in it is, whose it is, and a request that would work for the right person. */
type Row = [route: string, ids: string, scope: "branch" | "hospital", body?: () => unknown, as?: "doctor"];
const rows: Row[] = [
  // the patient and what follows the patient from branch to branch
  ["GET /patients/:id", "patient", "hospital"], ["GET /patients/:id/duplicates", "patient", "hospital"], ["GET /patients/:id/allergies", "patient", "hospital"], ["GET /patients/:id/card.pdf", "patient", "hospital"],
  ["GET /patients/:id/consultations", "patient", "hospital"], ["GET /patients/:id/history", "patient", "hospital"], ["GET /patients/:id/documents", "patient", "hospital"], ["GET /patients/:id/merge/:retiredId", "patient,patient3", "hospital"],
  ["PATCH /patients/:id", "patient", "hospital", () => ({ language: "hi" })], ["PUT /patients/:id/abha", "patient", "hospital", () => ({ abhaNumber: "12345678901234" })], ["DELETE /patients/:id/abha", "patient", "hospital"],
  ["PUT /patients/:id/allergies", "patient", "hospital", () => ({ status: "NONE_KNOWN", allergies: [], basedOn: [] })], ["PUT /patients/:id/clinical-profile", "patient", "hospital", () => ({ bloodGroup: "O+" })],
  ["POST /patients/:id/policies", "patient", "hospital", () => ({ payerId: id.payer, policyNo: "P-1" })], ["POST /patients/:id/advances", "patient", "hospital", () => ({ amountPaise: 100, method: "CASH" })],
  ["GET /documents/:id/file", "document", "hospital"], ["PATCH /documents/:id", "document", "hospital", () => ({ note: "Seen" })],
  ["GET /consultations/:id/prescription.pdf", "consultation", "hospital"], ["GET /consultations/:id/fhir", "consultation", "branch"],
  ["GET /cards/:id", "card", "hospital"], ["POST /cards/:id/renew", "card", "hospital", () => ({ paymentMethod: "CASH" })], ["POST /cards/:id/members", "card", "hospital", () => ({ patientId: id.patient3 })],
  ["GET /patients/:id/app-access", "patient", "hospital"], ["DELETE /patients/:id/app-access/:linkId", "patient,familyLink", "hospital", () => ({ reason: "Phone number changed" })], ["POST /patient-requests/:id/decide", "request", "hospital", () => ({ approve: true, answer: "Collect it at the desk" })],
  // visits
  ["PATCH /appointments/:id", "tele", "branch", () => ({ status: "CHECKED_IN" })], ["GET /appointments/:id/slip.pdf", "appointment", "branch"], ["GET /appointments/:id/tele", "tele", "branch"],
  ["GET /appointments/:id/consultation", "appointment", "branch"], ["PUT /appointments/:id/vitals", "appointment", "branch", () => ({ pulse: 80 })], ["POST /appointments/:id/safety-check", "appointment", "branch", () => ({ items: [] })],
  ["PUT /appointments/:id/consultation", "appointment", "branch", () => ({ diagnosis: "Cold" })], ["POST /appointments/:id/lab-orders", "appointment", "branch", () => ({ testIds: [id.labTest] })], ["POST /appointments/:id/consultation/complete", "appointment", "branch", () => ({})],
  ["POST /appointments/:id/tele/start", "tele", "branch", () => ({}), "doctor"], ["POST /appointments/:id/tele/end", "tele", "branch", () => ({}), "doctor"],
  ["GET /doctors/:id/slots", "none", "hospital"],
  // bills
  ["GET /invoices/:id", "invoice", "branch"], ["GET /invoices/:id/pdf", "invoice", "branch"], ["POST /invoices/:id/payments", "invoice", "branch", () => ({ amountPaise: 100, method: "CASH" })], ["POST /invoices/:id/refunds", "invoice", "branch", () => ({ amountPaise: 1, method: "CASH", reason: "Test" })], ["POST /invoices/:id/void", "invoice", "branch", () => ({})],
  ["GET /advances/:id/receipt.pdf", "advance", "hospital"], ["GET /advances/:id", "advance", "branch"], ["POST /advances/:id/refunds", "advance", "branch", () => ({ amountPaise: 100, method: "CASH", reason: "Not needed" })],
  ["POST /billing/cheques/:kind/:id", "chequeKind,cheque", "branch", () => ({ outcome: "CLEARED" })], ["POST /billing/unmatched/:id/resolve", "unmatched", "branch", () => ({ action: "DEPOSIT", note: "No bill to match" })], ["POST /billing/closings/:id/reopen", "closing", "branch", () => ({ reason: "Counted the wrong drawer" })],
  ["GET /billing/discount-approvals/:id", "discountAsk", "branch"], ["POST /billing/discount-approvals/:id/cancel", "discountAsk", "branch", () => ({})],
  ["GET /credit-notes/:id/pdf", "creditNote", "branch"], ["PATCH /price-list/:id", "fee", "hospital", () => ({ pricePaise: 10_000 })],
  // emergency, theatre and the wards
  ["GET /er/visits/:id", "er", "branch"], ["GET /er/visits/:id/charges", "er", "branch"], ["PATCH /er/visits/:id", "er", "branch", () => ({ triage: 2 })], ["POST /er/visits/:id/charges", "er", "branch", () => ({ items: [{ description: "Splint", unitPaise: 100 }] })],
  ["PATCH /er/visits/:id/charges/:chargeId", "er,erCharge", "branch", () => ({ quantity: 2 })], ["POST /er/visits/:id/bill", "er", "branch", () => ({})], ["POST /er/visits/:id/act", "er", "branch", () => ({ action: "observe" })],
  ["GET /ot/surgeries/:id", "surgery", "branch"], ["GET /ot/surgeries/:id/charges", "surgery", "branch"], ["PATCH /ot/surgeries/:id", "surgery", "branch", () => ({ notes: "x" })], ["POST /ot/surgeries/:id/charges", "surgery", "branch", () => ({ items: [{ description: "Suture", unitPaise: 100 }] })],
  ["PATCH /ot/surgeries/:id/charges/:chargeId", "surgery,surgeryCharge", "branch", () => ({ quantity: 2 })], ["POST /ot/surgeries/:id/act", "surgery", "branch", () => ({ action: "complete", outcome: "Fine" })], ["POST /ot/surgeries/:id/bill", "surgery", "branch", () => ({})], ["PATCH /ot/theatres/:id", "theatre", "branch", () => ({ name: "OT Bee" })],
  ["GET /ipd/admissions/:id", "admission", "branch"], ["GET /ipd/admissions/:id/charges", "admission", "branch"], ["GET /ipd/admissions/:id/summary.pdf", "admission", "branch"], ["POST /ipd/admissions/:id/notes", "admission", "branch", () => ({ kind: "NOTE", text: "Sleeping" })],
  ["POST /ipd/admissions/:id/charges", "admission", "branch", () => ({ items: [{ feeItemId: id.fee }] })], ["POST /ipd/admissions/:id/charges/:chargeId/waive", "admission,admissionCharge", "branch", () => ({ reason: "Staff family" })],
  ["POST /ipd/admissions/:id/transfer", "admission", "branch", () => ({ bedId: id.bed3, reason: "Near the window" })], ["PATCH /ipd/beds/:id", "bed", "branch", () => ({ status: "CLEANING" })], ["PATCH /ipd/wards/:id", "ward", "branch", () => ({ name: "Ward Bee" })], ["POST /ipd/wards/:id/beds", "ward", "branch", () => ({ count: 1 })],
  ["POST /package-sales/:id/admission", "packageSale", "branch", () => ({ admissionId: id.admission })], ["GET /ipd/admissions/:id/account", "admission", "branch"], ["GET /ipd/admissions/:id/interim-bill.pdf", "admission", "branch"],
  ["POST /ipd/admissions/:id/discharge", "admission", "branch", () => ({ type: "RECOVERED", summary: { diagnosis: "Fever, better" } })], ["POST /ipd/admissions/:id/bill", "admission", "branch", () => ({})],
  // equipment
  ["GET /equipment/assets/:id", "asset", "branch"], ["GET /equipment/assets/:id/label.pdf", "asset", "branch"], ["PATCH /equipment/assets/:id", "asset", "branch", () => ({ location: "OT 1" })], ["POST /equipment/assets/:id/schedules", "asset", "branch", () => ({ kind: "MAINTENANCE", title: "Clean the filter", every: 1, unit: "WEEK", nextDue: day(3) })],
  ["GET /equipment/documents/:id/file", "assetPaper", "branch"], ["DELETE /equipment/documents/:id", "assetPaper", "branch", () => ({ reason: "Wrong bill" })], ["PATCH /equipment/schedules/:id", "schedule2", "branch", () => ({ every: 3 })], ["POST /equipment/schedules/:id/work", "schedule2", "branch", () => ({})],
  ["GET /equipment/work/:id", "job", "branch"], ["POST /equipment/work/:id/parts", "job", "branch", () => ({ name: "Hose", unitPaise: 100 })], ["DELETE /equipment/work/:id/parts/:partId", "job,part", "branch"], ["POST /equipment/work/:id/act", "job", "branch", () => ({ action: "start" })],
  ["POST /equipment/assets/:id/status", "asset", "branch", () => ({ status: "DOWN", reason: "Leaks" })], ["POST /equipment/assets/:id/condemn", "asset", "branch", () => ({ reason: "Too old", disposal: "SCRAP" })], ["POST /equipment/condemnations/:id/decide", "condemnation", "branch", () => ({ approve: true })],
  ["GET /equipment/incidents/:id", "incident", "branch"], ["GET /equipment/incidents/:id/form.pdf", "incident", "branch"], ["PATCH /equipment/incidents/:id", "incident", "branch", () => ({ serious: true })], ["POST /equipment/incidents/:id/sent", "incident", "branch", () => ({ sentOn: day(0) })],
  // sterile supply
  ["GET /cssd/sets/:id", "set", "branch"], ["GET /cssd/sets/:id/label.pdf", "set", "branch"], ["PATCH /cssd/sets/:id", "set", "branch", () => ({ department: "Surgery" })], ["PATCH /cssd/sterilisers/:id", "steriliser", "branch", () => ({ name: "Autoclave 1" })], ["GET /cssd/cycles/:id", "load", "branch"],
  ["GET /cssd/surgeries/:id", "surgery", "branch"], ["POST /cssd/surgeries/:id/sets", "surgery", "branch", () => ({ code: setOnShelf })], ["POST /cssd/surgeries/:id/items", "surgery", "branch", () => ({ kind: "CONSUMABLE", name: "Mesh" })], ["POST /cssd/items/:id/strike-out", "surgeryItem", "branch", () => ({ reason: "Wrong lot" })],
  ["POST /cssd/issues/:id/return", "issue", "branch", () => ({ state: "COMPLETE" })], ["POST /cssd/cycles/:id/release", "load2", "branch", () => ({})], ["POST /cssd/cycles/:id/results", "load2", "branch", () => ({ chemical: "PASS" })], ["POST /cssd/cycles/:id/recall", "load2", "branch", () => ({ reason: "Wet packs" })],
  // waste
  ["GET /waste/bags/:id/label.pdf", "bag", "branch"], ["POST /waste/bags/:id/strike-out", "bag", "branch", () => ({ reason: "Weighed twice" })], ["GET /waste/handovers/:id", "handover", "branch"], ["PATCH /waste/accidents/:id", "accident", "branch", () => ({ prevention: "Two bags" })],
  // laboratory
  ["GET /lab/orders/:id", "labOrder", "branch"], ["GET /lab/orders/:id/history", "labOrder", "branch"], ["GET /lab/orders/:id/labels.pdf", "labOrder", "branch"], ["GET /lab/orders/:id/report.pdf", "labCritical", "branch"], ["POST /lab/orders/:id/collect", "labOrder", "branch", () => ({})],
  ["PUT /lab/orders/:id/results", "labCritical", "branch", () => ({ results: [{ itemId: id.labItem, resultValue: 4.1, expectedRevision: 1 }], reason: "Read again" })], ["POST /lab/orders/:id/release", "labCritical", "branch", () => ({})], ["POST /lab/orders/:id/amend", "labCritical", "branch", () => ({ results: [{ itemId: id.labItem, resultValue: 5 }], reason: "Mixed up" })],
  ["POST /lab/orders/:id/sample-reject", "labOrder", "branch", () => ({ reason: "Clotted" })], ["POST /lab/orders/:id/cancel", "labOrder", "branch", () => ({ reason: "Not needed" })],
  ["POST /lab/alerts/:id/phone", "labAlert", "branch", () => ({ informedName: "Sister", informedAt: new Date().toISOString(), readBack: true })], ["POST /lab/alerts/:id/acknowledge", "labAlert", "branch", () => ({ action: "Told the doctor" })],
  ["PATCH /lab/tests/:id", "labTest", "hospital", () => ({ pricePaise: 8_000 })], ["PUT /lab/tests/:id/ranges", "labTest", "hospital", () => ({ ranges: [] })],
  // pharmacy
  ["GET /pos/sales/:id", "sale", "branch"], ["GET /pos/sales/:id/receipt.pdf", "sale", "branch"], ["GET /pos/returns/:id/credit-note.pdf", "saleReturn", "branch"], ["POST /pos/shifts/:id/close", "posShift", "branch", () => ({ countedCashPaise: 0 })], ["PATCH /medicines/:id", "medicine", "hospital", () => ({ rack: "A1" })],
  ["GET /pharmacy/receivables/:patientId", "patient", "hospital"],
  ["GET /purchase-orders/:id", "po", "branch"], ["POST /purchase-orders/:id/order", "po", "branch", () => ({})], ["POST /purchase-orders/:id/close", "po", "branch", () => ({ reason: "Out of stock" })], ["POST /purchase-orders/:id/cancel", "po", "branch", () => ({})],
  ["GET /suppliers/:id/ledger", "supplier", "hospital"], ["PATCH /suppliers/:id", "supplier", "hospital", () => ({ phone: "1" })], ["POST /suppliers/:id/payments", "supplier", "hospital", () => ({ amountPaise: 1, method: "CASH" })],
  // insurance
  ["GET /insurance/claims/:id", "claim", "branch"], ["POST /insurance/claims/:id/act", "claim", "branch", () => ({ action: "submit" })], ["PATCH /insurance/payers/:id", "payer", "hospital", () => ({ creditDays: 20 })],
  ["PATCH /insurance/claims/:id", "claim", "branch", () => ({ notes: "Rang the insurer" })], ["GET /insurance/claims/:id/summary.pdf", "claim", "branch"], ["GET /insurance/claims/:id/preauth.pdf", "claim", "branch"],
  ["POST /insurance/claims/:id/documents", "claim", "branch", () => ({ documentIds: [id.document] })], ["POST /insurance/claims/:id/documents/:linkId/remove", "claim,claimPaper", "branch", () => ({})], ["POST /insurance/claims/:id/deductions/:deductionId/decide", "claim,deduction", "branch", () => ({ bearer: "PATIENT", reason: "Not covered" })],
  ["PATCH /insurance/policies/:id", "insurancePolicy", "hospital", () => ({ policyNo: "SW-2" })], ["POST /insurance/policies/:id/checks", "insurancePolicy", "hospital", () => ({ method: "PHONE", result: "ELIGIBLE" })],
  ["GET /insurance/remittances/:id", "remittance", "branch"], ["POST /insurance/remittances/:id/lines", "remittance", "branch", () => ({ lines: [{ claimId: id.claim, amountPaise: 1 }] })],
  // companies: the contract is the hospital's, the bills, statements and money are a branch's
  ["GET /companies/:id", "company", "hospital"], ["PATCH /companies/:id", "company", "hospital", () => ({ note: "Rang them" })], ["PUT /companies/:id/rates", "company", "hospital", () => ({ rates: [{ feeItemId: id.fee, discountPercent: 5 }] })],
  ["POST /companies/:id/members", "company", "hospital", () => ({ members: [{ employeeNo: "E2", fullName: "Second Person" }] })], ["PATCH /companies/:id/members/:memberId", "company,member", "hospital", () => ({ entitlement: "Annual check" })],
  ["POST /companies/:id/quote", "company", "hospital", () => ({ lines: [{ description: "Dressing", unitPaise: 100 }] })], ["POST /companies/:id/bills", "company", "hospital", () => ({ patientId: id.patient, memberId: id.member, lines: [{ description: "Dressing", unitPaise: 100 }] })],
  ["POST /invoices/:id/company", "invoice", "branch", () => ({ accountId: id.company, memberId: id.member })], ["POST /companies/charges/:id/cancel", "companyCharge", "branch", () => ({ reason: "Wrong person" })], ["POST /companies/charges/:id/short", "companyCharge", "branch", () => ({ bearer: "PATIENT", amountPaise: 1, reason: "Not in the contract" })],
  ["POST /companies/:id/statements", "company", "hospital", () => ({ from: day(0), to: day(0) })], ["GET /companies/statements/:id", "statement", "branch"], ["GET /companies/statements/:id/pdf", "statement", "branch"], ["GET /companies/statements/:id/csv", "statement", "branch"],
  ["POST /companies/:id/receipts", "company", "hospital", () => ({ method: "UPI", reference: "UPI-2", receivedOn: day(0), amountPaise: 1_000 })], ["POST /companies/receipts/:id/match", "receipt", "branch", () => ({ allocations: [] })], ["POST /companies/statements/:id/cancel", "statement", "branch", () => ({ reason: "Wrong dates" })],
  // packages: the list is the hospital's, a sale belongs to the branch that made it
  ["PATCH /packages/:id", "package", "hospital", () => ({ note: "Popular" })], ["POST /patients/:id/packages", "patient", "hospital", () => ({ packageId: id.package, orderTests: false })], ["GET /package-sales/:id", "packageSale", "branch"],
  ["GET /ipd/admissions/:id/packages", "admission", "branch"], ["POST /package-sales/:id/lab-orders", "packageSale", "branch", () => ({ testIds: [id.labTest] })],
  ["POST /package-sales/:id/uses", "packageSale", "branch", () => ({ itemId: id.packageItem })], ["POST /package-sales/:id/uses/:useId/reverse", "packageSale,packageUse", "branch", () => ({ reason: "Pressed twice" })], ["POST /package-sales/:id/bill", "packageSale", "branch", () => ({})],
  ["POST /package-sales/:id/complete", "packageSale", "branch", () => ({})], ["POST /package-sales/:id/cancel", "packageSale", "branch", () => ({ reason: "Changed their mind", method: "CASH" })],
  // people and set-up
  ["DELETE /roster/shifts/:id", "rosterShift", "branch"], ["POST /leave/:id/decide", "leave", "hospital", () => ({ approve: true })], ["POST /leave/:id/cancel", "leave", "hospital", () => ({}), "doctor"], ["POST /payouts/:id/pay", "payout", "hospital", () => ({ reference: "UTR-1" })],
  ["PUT /doctor-profiles/:id", "profile", "hospital", () => ({ displayName: "Dr Sweep" })], ["PUT /doctor-profiles/:id/schedule", "profile", "hospital", () => ({ branchId: branchB, slots: [] })], ["POST /doctor-profiles/:id/leaves", "profile", "hospital", () => ({ fromDate: day(310), toDate: day(311) })], ["DELETE /doctor-leaves/:id", "doctorLeave", "hospital"],
  ["PATCH /tasks/:id", "task", "branch", () => ({ status: "DONE" })], ["POST /messages/:id/retry", "message", "hospital", () => ({})], ["PATCH /safety/rules/:id", "rule", "hospital", () => ({ active: false })], ["POST /safety/rules/:id/review", "rule", "hospital", () => ({})],
  ["PATCH /roles/:id", "role", "hospital", () => ({ name: "Spare role" })], ["DELETE /roles/:id", "role", "hospital"], ["PUT /policies/:id", "policy", "hospital", () => ({ name: "Night refunds", permission: "billing:refund", conditions: [], message: "Ask first", enabled: false })], ["DELETE /policies/:id", "policy", "hospital"],
  ["PATCH /branches/:id", "branch", "hospital", () => ({ name: "Branch Bee" })], ["GET /team/:id/access", "staff", "hospital"], ["PATCH /team/:id", "staff", "hospital", () => ({ fullName: "Desk Sweep" })], ["PUT /team/:id/roles", "staff", "hospital", () => ({ roles: ["RECEPTIONIST"] })], ["PUT /team/:id/branches", "staff", "hospital", () => ({ branchIds: [branchB] })],
  ["PUT /team/:id/paused", "staff", "hospital", () => ({ paused: false })], ["POST /team/invites/:id/renew", "invite", "hospital", () => ({})], ["DELETE /team/invites/:id", "invite", "hospital"],
  ["GET /exports/runs/:id/download", "run", "hospital"], ["POST /exports/schedules/:id/run", "schedule", "hospital", () => ({})], ["DELETE /exports/schedules/:id", "schedule", "hospital"],
  ["DELETE /documents/:id", "document", "hospital", () => ({ reason: "Wrong patient" })],
];
/** Named by an id, and proved elsewhere or without a record to name. */
const ELSEWHERE: Record<string, string> = {
  "POST /equipment/assets/:id/documents": "a file upload; equipment.test.ts", "GET /equipment/export/:sheet": "names a sheet; equipment.test.ts", "GET /waste/export/:sheet": "names a sheet; waste.test.ts",
  "POST /billing/discount-approvals/:id/decide": "nobody answers their own request; money-controls.test.ts",
  "GET /exports/patient-data/:set": "names a list, not a record", "GET /exports/:report": "names a report; branch scope is in chairman.test.ts",
  "GET /patients/:id/packages": "a list that is empty for a stranger, below", "GET /pos/patients/:id/packages": "a list that is empty for a stranger, below",
  "GET /patients/:id/policies": "a list that is empty for a stranger, below", "GET /patients/:id/advances": "a list that is empty for a stranger, below", "GET /medicines/:id/batches": "a list that is empty elsewhere, below",
  "POST /patients/:id/documents": "a file upload, below", "POST /patients/:id/merge": "patient-merge.test.ts", "POST /pharmacy/receivables/:patientId/collect": "nothing is owed to a stranger, below",
  "POST /invoices/:id/payment-link": "needs a payment gateway; money.test.ts", "POST /subscription/invoices/:id/pay-link": "needs a payment gateway; accounts.test.ts", "GET /subscription/invoices/:id/pdf": "invoices-pdf.test.ts",
  "DELETE /team/:id": "accounts.test.ts", "POST /team/:id/reset-password": "accounts.test.ts", "POST /team/:id/overrides": "access-v2.test.ts", "DELETE /team/:id/overrides/:oid": "access-v2.test.ts", "POST /security/mfa/:identityId/reset": "accounts and sign-in tests",
  "POST /billing/unbilled/:type/:id/bill": "charge-capture.test.ts", "POST /billing/unbilled/:type/:id/no-charge": "charge-capture.test.ts",
};
const urlOf = ([route, ids]: Row) => { const keys = ids.split(","); return route.split(" ")[1]!.replace(/:\w+/g, () => id[keys.length > 1 ? keys.shift()! : keys[0]!]!); };

describe("a record is found only where it belongs", () => {
  it("covers every staff route that names a record", () => {
    const known = new Set([...rows.map((r) => r[0]), ...Object.keys(ELSEWHERE)]);
    const real = app.routeCare.filter((r) => r.needs.length && r.url.includes(":")).map((r) => `${r.method} ${r.url}`);
    assert.deepEqual(real.filter((r) => !known.has(r)), [], "add these to the sweep");
    assert.deepEqual([...known].filter((r) => !real.includes(r)), []);
  });

  it("another hospital never finds it, and neither does another branch when it is the branch's own", async () => {
    const wrong: string[] = [];
    for (const row of rows) {
      const [route, , scope, body] = row, [method] = route.split(" ") as [string];
      if (row[1] === "none") continue;
      const out = await call(away, method, urlOf(row), body?.());
      if (out.status !== 404) wrong.push(`other hospital: ${route} ${out.status} ${JSON.stringify(out.body).slice(0, 100)}`);
      if (scope !== "branch") continue;
      const near = await call(here, method, urlOf(row), body?.());
      if (near.status !== 404) wrong.push(`other branch: ${route} ${near.status} ${JSON.stringify(near.body).slice(0, 100)}`);
      // Asking for the other branch by name does not open it either.
      const named = await call(here, method, urlOf(row), body?.(), branchB);
      if (named.status !== 404) wrong.push(`other branch, asked for: ${route} ${named.status}`);
    }
    assert.deepEqual(wrong, []);
  });

  it("lists about somebody else's patient are empty, and nothing can be added to them", async () => {
    for (const u of [`/patients/${id.patient}/policies`, `/patients/${id.patient}/advances`, `/patients/${id.patient}/packages`, `/pos/patients/${id.patient}/packages`]) { const r = await call(away, "GET", u); assert.ok(r.status === 404 || (Array.isArray(r.body) ? r.body : Object.values(r.body).flat()).filter((x: unknown) => typeof x === "object" && x !== null).length === 0, `${u} ${JSON.stringify(r.body)}`); }
    assert.deepEqual((await call(away, "GET", `/medicines/${id.medicine}/batches`)).body, { batches: [], movements: [] });
    assert.deepEqual((await call(here, "GET", `/medicines/${id.medicine}/batches`)).body.batches, [], "another branch's shelf");
    assert.ok([404, 409].includes((await call(away, "POST", `/pharmacy/receivables/${id.patient}/collect`, { amountPaise: 1, method: "CASH" })).status));
    const b = "----x", payload = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="c.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 y\r\n--${b}--\r\n`);
    assert.equal((await app.inject({ method: "POST", url: `/patients/${id.patient}/documents`, headers: { ...auth(away), "content-type": `multipart/form-data; boundary=${b}` }, payload })).statusCode, 404);
    // The bills and visits of a patient who also goes to another branch stay with that branch.
    const seen = (await call(here, "GET", `/patients/${id.patient}`)).body;
    assert.deepEqual([seen.fullName, seen.appointments.length, seen.invoices.length, seen.outstandingPaise], ["Sweep Patient", 0, 0, 0]);
    for (const u of ["/appointments", "/invoices", "/lab/orders", "/ipd/admissions", "/er/visits", "/purchase-orders", "/goods-receipts", "/pos/sales", "/equipment/assets", "/equipment/work", "/equipment/incidents", "/cssd/sets", "/cssd/cycles", "/cssd/issues", "/waste/handovers", "/waste/accidents"]) assert.deepEqual((await call(here, "GET", u)).body, [], u);
  });

  it("refuses ids of another hospital inside a form", async () => {
    const at = new Date(Date.now() + DAY).toISOString(), line = { medicineId: id.medicine, qty: 1, costPaise: 1 };
    const theatre = { theatreId: id.theatre, patientId: id.patient, procedure: "Suturing", surgeonId: T.doctor.id, start: at, end: new Date(Date.now() + DAY + 3_600_000).toISOString() };
    const forms: [string, string, object][] = [
      ["POST", "/appointments", { patientId: foreign.patient, scheduledAt: at }], ["POST", "/appointments", { patientId: id.patient, doctorId: foreign.doctor, scheduledAt: at }],
      ["POST", "/cards", { planId: foreign.plan, ownerPatientId: id.patient3, paymentMethod: "CASH" }], ["POST", "/cards", { planId: (await call(boss, "GET", "/card-plans")).body[0].id, ownerPatientId: foreign.patient, paymentMethod: "CASH" }], ["POST", `/cards/${id.card}/members`, { patientId: foreign.patient }],
      ["POST", "/invoices", { patientId: foreign.patient, lines: [{ description: "x", unitPaise: 1 }] }], ["POST", "/lab/orders", { patientId: foreign.patient, testIds: [id.labTest] }], ["POST", "/lab/orders", { patientId: id.patient, testIds: [foreign.labTest] }],
      ["POST", "/ipd/admissions", { patientId: foreign.patient, bedId: id.bed3, doctorId: T.doctor.id, reason: "Fever" }], ["POST", "/ipd/admissions", { patientId: id.patient, bedId: foreign.bed, doctorId: T.doctor.id, reason: "Fever" }], ["POST", "/ipd/admissions", { patientId: id.patient, bedId: id.bed3, doctorId: foreign.doctor, reason: "Fever" }],
      ["POST", `/ipd/admissions/${id.admission}/transfer`, { bedId: foreign.bed, reason: "Move" }], ["POST", `/ipd/admissions/${id.admission}/charges`, { items: [{ feeItemId: foreign.fee }] }],
      ["POST", "/er/visits", { patientId: foreign.patient, complaint: "Fall", triage: 3 }], ["PATCH", `/er/visits/${id.er}`, { patientId: foreign.patient }], ["PATCH", `/er/visits/${id.er}`, { doctorId: foreign.doctor }], ["POST", `/er/visits/${id.er}/act`, { action: "see", doctorId: foreign.doctor }], ["POST", `/er/visits/${id.er}/charges`, { items: [{ feeItemId: foreign.fee }] }],
      ["POST", "/ot/surgeries", { ...theatre, theatreId: foreign.theatre }], ["POST", "/ot/surgeries", { ...theatre, patientId: foreign.patient }], ["POST", "/ot/surgeries", { ...theatre, surgeonId: foreign.doctor }], ["POST", "/ot/surgeries", { ...theatre, anaesthetistId: foreign.doctor }],
      ["POST", "/purchase-orders", { supplierId: foreign.supplier, lines: [line] }], ["POST", "/purchase-orders", { supplierId: id.supplier, lines: [{ ...line, medicineId: foreign.medicine }] }], ["POST", "/goods-receipts", { supplierId: foreign.supplier, lines: [{ ...line, batchNo: "F", expiryDate: day(300) }] }],
      ["POST", "/pharmacy/receipts", { medicineId: foreign.medicine, batchNo: "F", expiryDate: day(300), qty: 1 }], ["POST", "/pharmacy/transfers", { toBranchId: foreign.branch, items: [{ batchId: id.batch, qty: 1 }] }], ["POST", "/pharmacy/dispense", { patientId: foreign.patient, items: [{ medicineId: id.medicine, qty: 1 }] }],
      ["POST", "/pos/sales", { patientId: foreign.patient, items: [{ medicineId: id.medicine, qty: 1 }] }], ["POST", "/pos/sales", { items: [{ medicineId: foreign.medicine, qty: 1 }] }],
      ["POST", `/patients/${id.patient}/policies`, { payerId: foreign.payer, policyNo: "F-1" }], ["POST", "/insurance/claims", { patientId: foreign.patient, payerId: id.payer, policyId: id.insurancePolicy, kind: "REIMBURSEMENT" }], ["POST", "/insurance/claims", { patientId: id.patient, payerId: foreign.payer, policyId: id.insurancePolicy, kind: "REIMBURSEMENT" }],
      ["POST", "/insurance/remittances", { payerId: foreign.payer, reference: "UTR-F", amountPaise: 1, receivedOn: day(0) }], ["POST", `/companies/${id.company}/bills`, { patientId: foreign.patient, memberId: id.member, lines: [{ description: "x", unitPaise: 1 }] }], ["PUT", `/companies/${id.company}/rates`, { rates: [{ feeItemId: foreign.fee, discountPercent: 5 }] }],
      ["POST", `/companies/${id.company}/members`, { members: [{ employeeNo: "F1", fullName: "Foreign", patientId: foreign.patient }] }], ["POST", "/packages", { code: "FGN", name: "Foreign package", kind: "CHECKUP", pricePaise: 1, items: [{ kind: "FEE", feeItemId: foreign.fee }] }], ["POST", "/packages", { code: "FGN", name: "Foreign package", kind: "CHECKUP", pricePaise: 1, items: [{ kind: "LAB_TEST", labTestId: foreign.labTest }] }],
      ["POST", `/patients/${foreign.patient}/packages`, { packageId: id.package }],
      ["POST", "/equipment/assets", { name: "Lamp", theatreId: foreign.theatre, stopsTheatre: true }], ["POST", "/equipment/incidents", { eventOn: day(0), eventKind: "NEAR_MISS", description: "The alarm did not sound", patientId: foreign.patient }], ["POST", "/equipment/incidents", { eventOn: day(0), eventKind: "NEAR_MISS", description: "The alarm did not sound", assetId: foreign.asset }], ["POST", "/equipment/faults", { code: foreign.assetNo, problem: "Broken", unusable: true }],
      ["POST", `/equipment/assets/${id.asset}/schedules`, { kind: "MAINTENANCE", title: "Service", every: 1, unit: "MONTH", nextDue: day(1), assignedTo: foreign.doctor }], ["POST", "/cssd/sterilisers", { name: "Oven", method: "DRY_HEAT", assetId: foreign.asset }], ["POST", "/cssd/cycles", { steriliserId: id.steriliser, setIds: [foreign.set] }], ["POST", `/cssd/surgeries/${id.surgery}/items`, { kind: "CONSUMABLE", name: "Mesh", feeItemId: foreign.fee }], ["POST", "/waste/handovers", { bagIds: [foreign.bag], facility: "Sweep Treatment" }],
      ["POST", "/feedback/requests", { patientId: foreign.patient }], ["POST", "/feedback/requests", { patientId: id.patient, doctorId: foreign.doctor }], ["POST", "/messages", { patientId: foreign.patient, text: "Hello" }],
      ["POST", "/tasks", { title: "Call", patientId: foreign.patient }], ["POST", "/tasks", { title: "Call", assignedTo: foreign.doctor }], ["PATCH", `/tasks/${id.task}`, { assignedTo: foreign.doctor }],
      ["POST", "/roster/shifts", { identityId: foreign.doctor, date: day(3), startTime: "09:00", endTime: "17:00" }], ["PUT", "/payouts/shares", { doctorId: foreign.doctor, source: "CONSULTATION", percent: 10, effectiveFrom: "2026-01-01" }],
      ["PUT", `/doctor-profiles/${T.doctor.id}/schedule`, { branchId: foreign.branch, slots: [] }], ["PUT", `/doctor-profiles/${foreign.doctor}`, { displayName: "Dr Foreign" }], ["PUT", `/team/${id.staff}/branches`, { branchIds: [foreign.branch] }],
      ["POST", "/scan", { code: "xx", patientId: foreign.patient, action: "walkin" }], ["POST", "/scan", { code: "xx", patientId: id.patient, action: "walkin", doctorId: foreign.doctor }],
      ["POST", `/patients/${id.patient}/merge`, { retiredId: foreign.patient, reason: "Same person" }],
    ];
    const wrong: string[] = [];
    for (const [method, url, body] of forms) { const r = await call(boss, method, url, body, branchB); if (![400, 404, 409].includes(r.status)) wrong.push(`${method} ${url} ${JSON.stringify(body)}: ${r.status}`); }
    assert.deepEqual(wrong, []);
  });

  it("the right person finds every one of them", async () => {
    const wrong: string[] = [];
    for (const row of rows) {
      const [method] = row[0].split(" ") as [string];
      const query = row[0].endsWith("/slots") ? `?date=${day(1)}` : "";
      const r = await call(row[4] === "doctor" ? doctor : boss, method, urlOf(row) + query, row[3]?.(), branchB);
      if (r.status === 404 || r.status === 403 || r.status >= 500) wrong.push(`${row[0]}: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    }
    assert.deepEqual(wrong, []);
  });
});
