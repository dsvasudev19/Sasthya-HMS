import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CHECKLIST } from "@hms/clinical-safety/surgery";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { ALL_PERMISSIONS } from "@hms/auth";
import { OPTIONAL_FEATURES, SUGGESTED_RULES } from "@hms/billing-core";
import type { TenantTx } from "@hms/db";
import { upload } from "./dicomFile";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, staffToken, type Fixture } from "./helpers";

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
  await admin.tenantFeatureOverride.createMany({ data: [T, O].flatMap((f) => OPTIONAL_FEATURES.map((feature) => ({ tenantId: f.tenantId, feature, enabled: true, setBy: f.doctor.id }))) });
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
  id.booked = await book(id.patient2, { m: 60 });
  await call(boss, "PATCH", `/appointments/${id.appointment}`, { status: "CHECKED_IN" }, branchB);
  const saved = await call(doctor, "PUT", `/appointments/${id.appointment}/consultation`, { diagnosis: "Cold", items: [{ name: "Rest", quantity: 1 }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); id.consultation = saved.body.id;
  id.invoice = (await make("/invoices", { patientId: id.patient, lines: [{ description: "Dressing", unitPaise: 10_000 }] })).id;
  id.order = await inTenant(T, async (tx) => (await tx.pharmacyOrder.create({ data: { tenantId: T.tenantId, patientId: id.patient!, consultationId: id.consultation!, identityId: T.receptionist.id, items: [] } })).id);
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
  id.plan = plan;
  id.card = (await make("/cards", { planId: plan, ownerPatientId: id.patient, paymentMethod: "CASH" })).id;

  const test = (await call(boss, "GET", "/lab/tests")).body.find((t: { code: string }) => t.code === "HB"); id.labTest = test.id;
  const order = async () => (await make("/lab/orders", { patientId: id.patient3, testIds: [test.id], payment: { method: "CASH" } }));
  id.labOrder = (await order()).id; const critical = await order(); id.labCritical = critical.id;
  await make(`/lab/orders/${critical.id}/collect`, {});
  assert.equal((await call(boss, "PUT", `/lab/orders/${critical.id}/results`, { results: [{ itemId: critical.items[0].id, resultValue: 4 }] }, branchB)).status, 200);
  id.labAlert = (await inTenant(T, (tx) => tx.labResultAlert.findFirstOrThrow())).id; id.labItem = critical.items[0].id;
  id.labMachine = (await make("/lab/machines", { name: "Counter 1", protocol: "HL7" })).machine.id; id.labMachine2 = (await make("/lab/machines", { name: "Counter 2", protocol: "HL7" })).machine.id;
  const fromMachine = (status: string, more: object) => inTenant(T, async (tx) => (await tx.labMachineResult.create({ data: { tenantId: T.tenantId, machineId: id.labMachine!, branchId: branchB, label: "T-1", code: "HGB", rawValue: "13", fingerprint: `${status}${JSON.stringify(more)}`, status, ...more } })).id);
  id.labSentLost = await fromMachine("EXCEPTION", { why: "UNKNOWN_LABEL" }); id.labSentLost2 = await fromMachine("EXCEPTION", { why: "NO_LABEL" }); const early = await order(); id.labSent = await fromMachine("WAITING", { orderId: early.id, itemId: early.items[0].id, resultValue: 13 });
  assert.equal((await call(boss, "PUT", "/offline/settings", { on: true, hours: 24 }, branchB)).status, 200);
  const spare = await make("/offline/computers", { label: "Counter 3" }); id.offlineComputer = spare.id;
  id.offlineEntry = await inTenant(T, async (tx) => (await tx.offlineEntry.create({ data: { tenantId: T.tenantId, clientId: randomUUID(), computerId: spare.id, branchId: branchB, actorId: T.doctor.id, kind: "ARRIVAL", localNo: "OFF-01-0001", capturedAt: new Date(), payload: {}, fingerprint: "x", status: "HELD", reason: "UNREADABLE", message: "Not readable" } })).id);
  id.labControl = (await make("/lab/qc/controls", { name: "Tri-level", level: "1", lot: "9", expiresOn: "2030-01-31" })).id;
  assert.equal((await call(boss, "PUT", `/lab/qc/controls/${id.labControl}/targets`, { targets: [{ testId: id.labTest, mean: 10, sd: 0.5 }] }, branchB)).status, 200);
  const qcTarget = await inTenant(T, (tx) => tx.labControlTarget.findFirstOrThrow()), failedControl = async () => (await make("/lab/qc/results", { entries: [{ targetId: qcTarget.id, value: 20 }] })).results[0].id; id.labControlValue = await failedControl(); id.labControlValue2 = await failedControl();

  const ward = await make("/ipd/wards", { name: "Ward B", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 5 }); id.ward = ward.id;
  const beds = await inTenant(T, (tx) => tx.bed.findMany({ where: { wardId: ward.id }, orderBy: { code: "asc" } })); id.bed = beds[1]!.id; id.bed3 = beds[2]!.id;
  id.admission = (await make("/ipd/admissions", { patientId: id.patient2, bedId: beds[0]!.id, doctorId: T.doctor.id, reason: "Fever" })).id;
  // Its chart: readings that raise an alert, a medicine with one dose, a drink, a handover from somebody else.
  assert.equal((await call(boss, "POST", `/ipd/admissions/${id.admission}/notes`, { kind: "VITALS", vitals: { systolic: 80 } }, branchB)).status, 201);
  id.wardNote = (await inTenant(T, (tx) => tx.admissionNote.findFirstOrThrow({ where: { kind: "VITALS" } }))).id;
  id.wardAlert = (await inTenant(T, (tx) => tx.deteriorationAlert.findFirstOrThrow())).id;
  id.wardMedicine = (await make(`/ipd/admissions/${id.admission}/medicines`, { name: "Paracetamol 500 mg", dose: "1 tablet", route: "By mouth", kind: "PRN", prnReason: "fever", prnMaxPerDay: 4 })).id;
  id.wardMedicine2 = (await make(`/ipd/admissions/${id.admission}/medicines`, { name: "Pantoprazole 40 mg", dose: "1 tablet", route: "By mouth", kind: "PRN", prnReason: "acidity", prnMaxPerDay: 2 })).id;
  id.wardDose = (await make(`/ipd/medicines/${id.wardMedicine}/doses`, { outcome: "GIVEN" })).id;
  id.fluid = (await make(`/ipd/admissions/${id.admission}/fluids`, { direction: "IN", kind: "ORAL", ml: 200 })).id;
  id.handover = await inTenant(T, async (tx) => (await tx.shiftHandover.create({ data: { tenantId: T.tenantId, admissionId: id.admission!, shift: "NIGHT", shiftDate: new Date(day(0)), situation: "Slept well", givenBy: T.doctor.id } })).id);
  id.admissionCharge = (await make(`/ipd/admissions/${id.admission}/charges`, { items: [{ feeItemId: id.fee }] })).charges[0].id;
  // Intensive care: a marked bed, its patient, and one of everything on the chart.
  assert.equal((await call(boss, "PUT", `/icu/beds/${beds[3]!.id}`, { intensive: true }, branchB)).status, 200);
  id.icuBed = beds[1]!.id; id.icu = (await make("/ipd/admissions", { patientId: (await noKnownAllergies(T, (await make("/patients", { fullName: "Icu Person", dateOfBirth: "1970-05-01" })) as { id: string })).id, bedId: beds[3]!.id, doctorId: T.doctor.id, reason: "Sepsis" })).id;
  await make(`/icu/admissions/${id.icu}/readings`, { values: { cvp: 8 } }); id.icuReading = (await inTenant(T, (tx) => tx.icuReading.findFirstOrThrow())).id;
  id.icuOrder = (await make(`/ipd/admissions/${id.icu}/medicines`, { name: "Noradrenaline", dose: "0.05 to 0.2 mcg/kg/min", route: "IV", kind: "INFUSION" })).id;
  id.icuInfusion = (await make(`/icu/admissions/${id.icu}/infusions`, { orderId: id.icuOrder, amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_KG_MIN", weightKg: 60, rateMlH: 4 })).id;
  id.icuRate = (await inTenant(T, (tx) => tx.icuInfusionRate.findFirstOrThrow())).id;
  id.icuVent = (await make(`/icu/admissions/${id.icu}/ventilation`, { kind: "NIV" })).id; id.icuLine = (await make(`/icu/admissions/${id.icu}/lines`, { kind: "CENTRAL_LINE", site: "Right neck" })).id;
  id.icuBundle = (await make("/icu/bundles", { name: "Lines", items: ["Hub cleaned"] })).id; await make(`/icu/admissions/${id.icu}/goals`, { goals: ["Wean the ventilator"] }); id.icuGoal = (await inTenant(T, (tx) => tx.icuGoal.findFirstOrThrow())).id;
  id.icuDevice = (await make("/icu/devices", { name: "Monitor 1", kind: "MONITOR" })).device.id; id.icuDevice2 = (await make("/icu/devices", { name: "Monitor 2", kind: "MONITOR" })).device.id;
  await make(`/icu/devices/${id.icuDevice}/bed`, { bedId: beds[3]!.id });
  id.icuSent = await inTenant(T, async (tx) => (await tx.icuDeviceReading.create({ data: { tenantId: T.tenantId, deviceId: id.icuDevice!, bedId: beds[3]!.id, admissionId: id.icu!, field: "etco2", value: 38, observedAt: new Date(), slotAt: new Date() } })).id);
  id.theatre = (await make("/ot/theatres", { name: "OT B" })).id;
  id.surgery = (await make("/ot/surgeries", { theatreId: id.theatre, patientId: id.patient3, procedure: "Suturing", surgeonId: T.doctor.id, start: new Date(Date.now() + 1000).toISOString(), end: new Date(Date.now() + 3_600_000).toISOString() })).id;
  await make(`/ot/surgeries/${id.surgery}/act`, { action: "start", checklistReason: "Emergency" });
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
  id.bag = await bag(); id.wasteHandover = (await make("/waste/handovers", { bagIds: [await bag()], facility: "Sweep Treatment" })).id;
  id.accident = (await make("/waste/accidents", { happenedAt: new Date().toISOString(), kind: "SPILL", area: "Ward B", sequence: "A bag burst" })).id;
  id.qIncident = (await make("/quality/incidents", { kind: "FALL", happenedAt: new Date().toISOString(), area: "Ward B", description: "Slipped on a wet floor", harm: "LOW", anonymous: true })).id;
  id.meeting = (await make("/quality/meetings", { kind: "AUDIT", title: "Hand washing", heldOn: day(0), notes: "Watched ten people" })).id;
  id.qualityDoc = (await make("/quality/documents", { code: "SW-1", title: "Sweep policy", kind: "POLICY" })).id;
  id.qualityVersion = await inTenant(T, async (tx) => (await tx.qualityDocumentVersion.create({ data: { tenantId: T.tenantId, documentId: id.qualityDoc!, version: 1, fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: "x", storageKey: "none", createdBy: T.doctor.id } })).id);
  id.visitField = (await make("/clinical/fields", { specialty: "ENT", label: "Ear", kind: "TEXT" })).id;
  id.er = (await make("/er/visits", { patientLabel: "Unknown man", complaint: "Fall", triage: 3 })).id;
  const unknown = (await call(boss, "POST", `/er/visits/${id.er}/medicines/check`, { name: "Ondansetron 4 mg" }, branchB)).body.alerts.filter((a: { level: string }) => a.level !== "INFO").map((a: { key: string }) => ({ key: a.key }));
  id.erMedicine = (await make(`/er/visits/${id.er}/medicines`, { name: "Ondansetron 4 mg", dose: "4 mg", route: "IV", overrides: unknown })).id;
  id.erEntry = (await make(`/er/visits/${id.er}/entries`, { text: "Splint applied" })).id;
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
  id.scheme = (await make("/insurance/payers", { name: "Sweep Scheme", kind: "GOVERNMENT" })).id;
  await make(`/insurance/payers/${id.scheme}/packages/import`, { rows: [{ code: "SW1", name: "Sweep package", ratePaise: 100 }, { code: "SW2", name: "Second package", ratePaise: 100 }] });
  const [swept, second] = (await call(boss, "GET", `/insurance/payers/${id.scheme}/packages`, undefined, branchB)).body.packages; id.schemePackage = swept.id; id.schemePackage2 = second.id;
  id.schemePolicy = (await make(`/patients/${id.patient2}/policies`, { payerId: id.scheme, policyNo: "SW-S", memberId: "SWEEP12345" })).id;
  id.schemeClaim = (await make("/insurance/claims", { patientId: id.patient2, payerId: id.scheme, policyId: id.schemePolicy, kind: "CASHLESS", preauthRequestedPaise: 100 })).id;
  id.claimPackage = (await make(`/insurance/claims/${id.schemeClaim}/packages`, { packageId: id.schemePackage })).id;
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
  id.heldBill = (await make("/pos/held", { lines: [{ medicineId: id.medicine, qty: 1 }] })).id;
  id.display = (await make("/waiting-displays", { name: "Ground floor" })).display.id;
  id.role = (await make("/roles", { key: "SPARE", name: "Spare", permissions: ["patients:read"] })).id;
  id.policy = (await make("/policies", { name: "Night refunds", permission: "billing:refund", conditions: [{ attr: "amountPaise", op: "gt", value: 99_999_999 }], message: "Ask first" })).id;
  id.schedule = (await make("/exports/schedules", { name: "Daily", report: "COLLECTIONS", frequency: "DAILY" })).id;
  id.run = (await make(`/exports/schedules/${id.schedule}/run`, {})).id;
  const b = "----s", pdf = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nCONSENT\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="c.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n--${b}--\r\n`);
  const up = await app.inject({ method: "POST", url: `/patients/${id.patient}/documents`, headers: { ...auth(boss), "content-type": `multipart/form-data; boundary=${b}` }, payload: pdf }); assert.equal(up.statusCode, 201, up.body);
  id.document = up.json().id;
  await make(`/insurance/claims/${id.claim}/documents`, { documentIds: [id.document] });
  id.claimPaper = (await inTenant(T, (tx) => tx.claimDocument.findFirstOrThrow({ where: { claimId: id.claim } }))).id;

  // The optional modules. What needs two people is put in as if the doctor had done the first half.
  assert.equal((await call(boss, "PUT", "/blood/setup", { kind: "LICENSED", name: "Sweep Blood Centre", licenceNo: "BB-1" }, branchB)).status, 200);
  id.donor = (await make("/blood/donors", { fullName: "Sweep Donor", gender: "MALE", dateOfBirth: "1990-01-01" })).id;
  id.bloodRequest = (await make("/blood/requests", { patientId: id.patient2, component: "RED_CELLS", quantity: 2, urgency: "URGENT", indication: "Low haemoglobin", consent: true })).id;
  await inTenant(T, async (tx) => {
    const base = { tenantId: T.tenantId, branchId: branchB }, by = T.doctor.id, now = new Date(), later = new Date(Date.now() + 20 * DAY);
    id.donation = (await tx.bloodDonation.create({ data: { ...base, donorId: id.donor!, donationNo: "SWEEP-D1", donorKind: "VOLUNTARY", collectedAt: now, volumeMl: 350, bagType: "TRIPLE", anticoagulant: "CPDA-1", bagLot: "L1", weightKg: 60, hbTenths: 140, systolic: 120, diastolic: 80, pulse: 72, questionnaire: {}, consentAt: now, examinedBy: by, collectedBy: by } })).id;
    const unit = (unitNo: string, more: object) => tx.bloodUnit.create({ data: { ...base, unitNo, sourceCentre: "City centre", sourceCertificate: "C1", component: "RED_CELLS", abo: "O", rh: "NEG", volumeMl: 280, collectedOn: now, expiresAt: later, receivedBy: by, ...more } });
    const out = { releasedBy: T.receptionist.id, releasedAt: now, regroupAbo: "O", regroupRh: "NEG" };
    id.bloodUnit = (await unit("SWEEP-1", {})).id; const gone = await unit("SWEEP-2", { ...out, status: "ISSUED" }), given = await unit("SWEEP-3", { ...out, status: "TRANSFUSED" });
    id.bloodOverride = (await tx.bloodOverride.create({ data: { tenantId: T.tenantId, requestId: id.bloodRequest!, kind: "UNCROSSMATCHED", reason: "Bleeding heavily in theatre", doctorId: by } })).id;
    const issue = (unitId: string, more: object) => tx.bloodIssue.create({ data: { ...base, requestId: id.bloodRequest!, unitId, patientId: id.patient2!, overrideId: id.bloodOverride, component: "RED_CELLS", unitAbo: "O", unitRh: "NEG", issuedBy: by, takenBy: "Porter", ...more } });
    id.bloodIssue = (await issue(gone.id, {})).id;
    const ran = await issue(given.id, { status: "DONE", firstCheckBy: by, firstCheckAt: now, secondCheckBy: T.receptionist.id, secondCheckAt: now, startedAt: now, endedAt: now }); id.bloodDone = ran.id;
    id.bloodReaction = (await tx.bloodReaction.create({ data: { ...base, issueId: ran.id, patientId: id.patient2!, onsetAt: now, symptoms: ["FEVER"], actionTaken: "Stopped", notedBy: by } })).id;
  });
  await make("/diet/types", { common: true });
  id.dietType = (await inTenant(T, (tx) => tx.dietType.findFirstOrThrow())).id;
  id.dietOrder = (await make(`/diet/admissions/${id.admission}/orders`, { kind: "DIET", dietTypeId: id.dietType })).id;
  id.vehicle = (await make("/ambulance/vehicles", { regNo: "KA01AB1234", kind: "BASIC" })).id; id.driver = (await make("/ambulance/drivers", { fullName: "Sweep Driver", phone: "9000000001" })).id;
  id.trip = (await make("/ambulance/trips", { purpose: "EMERGENCY", patientLabel: "Unknown man", pickup: "Market road", destination: "Here", toUs: true })).id;
  await make("/payroll/rules", { effectiveFrom: `${day(0).slice(0, 7)}-01`, rules: SUGGESTED_RULES, note: "Checked with the accountant", confirmed: true });
  assert.equal((await call(boss, "PUT", `/payroll/people/${id.staff}`, { employeeNo: "E1", joinedOn: "2020-01-01", pfMember: true, esiMember: false, tdsMode: "NONE", payMode: "CASH" })).status, 200);
  await make(`/payroll/people/${id.staff}/salary`, { effectiveFrom: "2020-01-01", components: [{ key: "BASIC", paise: 2_000_000 }], reason: "Joining" });
  const payroll = await make("/payroll/runs", { period: day(0).slice(0, 7) }); id.payrun = payroll.id; id.payslip = payroll.slips[0].id;
  id.payline = (await make(`/payroll/slips/${id.payslip}/lines`, { type: "BONUS", amountPaise: 10_000, reason: "Festival" })).slips[0].lines.find((l: { code: string }) => l.code === "BONUS").id;

  // A family member's access and a request, as the patient app makes them.
  await inTenant(T, async (tx) => {
    id.ownLink = (await tx.patientLink.create({ data: { tenantId: T.tenantId, identityId: T.receptionist.id, patientId: id.patient! } })).id;
    id.familyLink = (await tx.familyLink.create({ data: { tenantId: T.tenantId, identityId: T.receptionist.id, patientId: id.patient!, relation: "PARENT", via: "PHONE" } })).id;
    id.request = (await tx.patientRequest.create({ data: { tenantId: T.tenantId, identityId: T.receptionist.id, patientId: id.patient!, kind: "DATA_COPY" } })).id;
  });

  // Radiology: one order of each kind the sweep needs, since most steps can be taken once.
  await make("/patients", { fullName: "Sweep Scan" }).then((p) => { id.scanPatient = p.id; }); await noKnownAllergies(T, { id: id.scanPatient! });
  id.study = (await make("/radiology/studies", { code: "MRKNEE", name: "MRI knee", modality: "MR", pricePaise: 0 })).id; id.scanRoom = (await make("/radiology/rooms", { name: "MRI", modality: "MR" })).id;
  const scan = async () => (await make("/radiology/orders", { patientId: id.scanPatient, studyId: id.study, clinicalQuestion: "Tear?" })).id as string;
  const text = { stage: "PRELIMINARY", findings: "Seen", impression: "Seen", critical: true, criticalText: "Fracture", expectedRevision: 0 };
  id.scan = await scan(); id.scanBooked = await scan(); id.scanDone = await scan(); id.scanReported = await scan(); id.scanOut = await scan();
  for (const k of ["scanDone", "scanReported", "scanOut"]) await make(`/radiology/orders/${id[k]}/perform`, {});
  for (const k of ["scanReported", "scanOut"]) assert.equal((await call(boss, "PUT", `/radiology/orders/${id[k]}/report`, text, branchB)).status, 200);
  await make(`/radiology/orders/${id.scanOut}/release`, { revision: 1, force: true }, await staffToken(app, (await addStaff(T, "OWNER", "Second Boss")).phone));
  id.scanAlert = (await inTenant(T, (tx) => tx.imagingAlert.findFirstOrThrow({ where: { orderId: id.scanReported } }))).id;
  const scanPaper = upload("a.pdf", Buffer.from("%PDF-1.4 x")), sent = await app.inject({ method: "POST", url: `/radiology/orders/${id.scanDone}/files`, headers: { ...auth(boss), ...scanPaper.headers, "x-branch-id": branchB }, payload: scanPaper.payload }); assert.equal(sent.statusCode, 201, sent.body);
  id.scanFile = sent.json().id;
  // Medical records: a stay that is over, with its file, and one entry in each register.
  id.oldStay = (await make("/ipd/admissions", { patientId: id.scanPatient, bedId: beds[4]!.id, doctorId: T.doctor.id, reason: "Fever" })).id; await make(`/ipd/admissions/${id.oldStay}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Better" } });
  id.recordFile = (await inTenant(T, (tx) => tx.recordFile.findFirstOrThrow({ where: { admissionId: id.oldStay } }))).id;
  id.deficiency = (await make(`/records/files/${id.recordFile}/deficiencies`, { itemKey: "notes", doctorId: T.doctor.id })).deficiencies[0].id;
  id.mlc = (await make("/records/mlc", { admissionId: id.oldStay, nature: "FALL", history: "Fell at home", examinedAt: new Date().toISOString() })).id;
  id.birth = (await make("/records/births", { motherId: id.scanPatient, bornAt: new Date().toISOString(), sex: "FEMALE", deliveryMode: "NORMAL", attendedBy: "Dr Sweep" })).id;
  id.death = (await make("/records/deaths", { patientId: id.patient3, diedAt: new Date().toISOString(), immediateCause: "Sepsis", manner: "NATURAL" })).id;
  id.release = (await make("/records/releases", { patientId: id.scanPatient, requestedBy: "Asha", authority: "PATIENT", asked: "Summary" })).id;
  id.favourite = (await make("/codes/favourites", { system: "ICD10CM", version: "x", code: "I10", title: "Hypertension" })).id;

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
  assert.equal((await call(away, "PUT", "/blood/setup", { kind: "STORAGE", name: "Away store", motherCentre: "City centre" })).status, 200);
  foreign.bloodUnit = (await call(away, "POST", "/blood/units", { unitNo: "AWAY-1", component: "RED_CELLS", abo: "O", rh: "NEG", volumeMl: 250, collectedOn: day(-1), expiresOn: day(20), sourceCentre: "City centre", sourceCertificate: "C9" })).body.id;
  foreign.dietType = (await call(away, "POST", "/diet/types", { name: "Foreign diet" })).body[0].id;
  foreign.vehicle = (await call(away, "POST", "/ambulance/vehicles", { regNo: "KA02ZZ0001", kind: "BASIC" })).body.id; foreign.driver = (await call(away, "POST", "/ambulance/drivers", { fullName: "Foreign Driver", phone: "9000000009" })).body.id;
  const w = (await call(away, "POST", "/ipd/wards", { name: "Foreign ward", kind: "GENERAL", dailyRatePaise: 1, bedCount: 1 })).body;
  foreign.bed = (await inTenant(O, (tx) => tx.bed.findFirstOrThrow({ where: { wardId: w.id } }))).id;
  foreign.grn = (await call(away, "POST", "/goods-receipts", { supplierId: foreign.supplier, lines: [{ medicineId: foreign.medicine, qty: 5, costPaise: 1, batchNo: "F0", expiryDate: day(300) }] })).body.id;
  foreign.batch = (await inTenant(O, (tx) => tx.stockBatch.findFirstOrThrow())).id;
  foreign.policy = (await call(away, "POST", `/patients/${foreign.patient}/policies`, { payerId: foreign.payer, policyNo: "F-0" })).body.id;
  foreign.invoice = (await call(away, "POST", "/invoices", { patientId: foreign.patient, lines: [{ description: "Theirs", unitPaise: 100 }] })).body.id;
  foreign.appointment = (await call(away, "POST", "/appointments", { patientId: foreign.patient, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).body.id;
  const theirs = await app.inject({ method: "POST", url: `/patients/${foreign.patient}/documents`, headers: { ...auth(away), "content-type": `multipart/form-data; boundary=${b}` }, payload: pdf }); assert.equal(theirs.statusCode, 201, theirs.body);
  foreign.document = theirs.json().id;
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
  ["GET /patients/:id/consultations", "patient", "hospital"], ["GET /patients/:id/history", "patient", "hospital"], ["GET /patients/:id/visits", "patient", "hospital"], ["GET /patients/:id/bills", "patient", "hospital"], ["GET /patients/:id/documents", "patient", "hospital"], ["GET /patients/:id/merge/:retiredId", "patient,patient3", "hospital"],
  ["PATCH /patients/:id", "patient", "hospital", () => ({ language: "hi" })], ["GET /patients/:id/whatsapp", "patient", "hospital"], ["PUT /patients/:id/whatsapp", "patient", "hospital", () => ({ agreed: true, how: "COUNTER" })], ["PUT /patients/:id/abha", "patient", "hospital", () => ({ abhaNumber: "12345678901234" })], ["DELETE /patients/:id/abha", "patient", "hospital"], ["GET /patients/:id/abdm", "patient", "hospital"], ["POST /patients/:id/abdm/stop", "patient", "hospital"], ["GET /patients/:id/consent-requests", "patient", "hospital"], ["GET /patients/:id/external-records", "patient", "hospital"],
  ["PUT /patients/:id/allergies", "patient", "hospital", () => ({ status: "NONE_KNOWN", allergies: [], basedOn: [] })], ["PUT /patients/:id/clinical-profile", "patient", "hospital", () => ({ bloodGroup: "O+" })],
  ["POST /patients/:id/policies", "patient", "hospital", () => ({ payerId: id.payer, policyNo: "P-1" })], ["POST /patients/:id/advances", "patient", "hospital", () => ({ amountPaise: 100, method: "CASH" })],
  ["GET /documents/:id/file", "document", "hospital"], ["PATCH /documents/:id", "document", "hospital", () => ({ note: "Seen" })],
  ["GET /consultations/:id/prescription.pdf", "consultation", "hospital"], ["GET /consultations/:id/fhir", "consultation", "branch"],
  ["PATCH /card-plans/:id", "plan", "hospital", () => ({ name: "Swept", type: "INDIVIDUAL", issueFeePaise: 0, planPricePaise: 1000, durationMonths: 6, maxMembers: 1, inPersonVisits: 1, teleVisits: 0 })], ["GET /cards/:id", "card", "hospital"], ["POST /cards/:id/renew", "card", "hospital", () => ({ paymentMethod: "CASH" })], ["POST /cards/:id/members", "card", "hospital", () => ({ patientId: id.patient3 })],
  ["GET /patients/:id/app-access", "patient", "hospital"], ["DELETE /patients/:id/app-access/:linkId", "patient,familyLink", "hospital", () => ({ reason: "Phone number changed" })], ["DELETE /patients/:id/app-access/own/:linkId", "patient,ownLink", "hospital", () => ({ reason: "Phone was lost" })], ["POST /patient-requests/:id/decide", "request", "hospital", () => ({ approve: true, answer: "Collect it at the desk" })],
  // visits
  ["PATCH /appointments/:id", "tele", "branch", () => ({ status: "CHECKED_IN" })], ["GET /appointments/:id/slip.pdf", "appointment", "branch"], ["GET /appointments/:id/tele", "tele", "branch"],
  ["POST /appointments/:id/call", "appointment", "branch", () => ({ anyDoctor: true })], ["POST /appointments/:id/move", "booked", "branch", () => ({ scheduledAt: new Date(Date.now() + 90 * 60_000).toISOString() })],
  ["GET /appointments/:id/consultation", "appointment", "branch"], ["PUT /appointments/:id/vitals", "appointment", "branch", () => ({ pulse: 80 })], ["POST /appointments/:id/safety-check", "appointment", "branch", () => ({ items: [] })],
  ["PUT /appointments/:id/consultation", "appointment", "branch", () => ({ diagnosis: "Cold" })], ["POST /appointments/:id/lab-orders", "appointment", "branch", () => ({ testIds: [id.labTest] })], ["POST /appointments/:id/consultation/complete", "appointment", "branch", () => ({})], ["POST /appointments/:id/consultation/amend", "appointment", "branch", () => ({ reason: "Left out", expectedVersion: 1, advice: "Rest" })],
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
  ["GET /ipd/admissions/:id/observations", "admission", "branch"], ["GET /ipd/admissions/:id/fluids", "admission", "branch"], ["GET /ipd/admissions/:id/handovers", "admission", "branch"], ["GET /ipd/admissions/:id/discharge-plan", "admission", "branch"], ["GET /ipd/admissions/:id/medicines", "admission", "branch"], ["GET /ipd/admissions/:id/medicine-chart.pdf", "admission", "branch"],
  ["POST /ipd/admissions/:id/plan", "admission", "branch", () => ({ pregnant: false })], ["POST /ipd/admissions/:id/notes/:noteId/correct", "admission,wardNote", "branch", () => ({ withdraw: true, reason: "Other patient" })], ["POST /ipd/alerts/:id/acknowledge", "wardAlert", "branch", () => ({ action: "Seen" })],
  ["POST /ipd/admissions/:id/fluids", "admission", "branch", () => ({ direction: "OUT", kind: "URINE", ml: 300 })], ["POST /ipd/fluids/:id/correct", "fluid", "branch", () => ({ ml: 250, reason: "Read again" })], ["POST /ipd/admissions/:id/handovers", "admission", "branch", () => ({ shift: "MORNING", situation: "Comfortable" })], ["POST /ipd/handovers/:id/take", "handover", "branch", () => ({})],
  ["PUT /ipd/admissions/:id/discharge-plan", "admission", "branch", () => ({ version: 0, draft: { diagnosis: "Fever" } })], ["PUT /ipd/admissions/:id/ward-checks", "admission", "branch", () => ({ checks: { lines: true } })], ["POST /ipd/admissions/:id/take-home/check", "admission", "branch", () => ({ items: [{ name: "Paracetamol 500 mg" }] })],
  ["POST /ipd/admissions/:id/medicines/check", "admission", "branch", () => ({ name: "Paracetamol 500 mg" })], ["POST /ipd/admissions/:id/medicines", "admission", "branch", () => ({ name: "Ondansetron 4 mg", dose: "4 mg", route: "IV", kind: "ONCE" })], ["POST /ipd/doses/:id/correct", "wardDose", "branch", () => ({ outcome: "NOT_DONE", why: "Wrong patient" })], ["POST /ipd/medicines/:id/doses", "wardMedicine", "branch", () => ({ outcome: "GIVEN" })],
  ["POST /ipd/medicines/:id/change", "wardMedicine", "branch", () => ({ name: "Paracetamol 650 mg", dose: "1 tablet", route: "By mouth", kind: "PRN", prnReason: "fever", prnMaxPerDay: 4, reason: "Higher dose" })], ["POST /ipd/medicines/:id/stop", "wardMedicine2", "branch", () => ({ reason: "Not needed" })],
  ["POST /er/visits/:id/entries", "er", "branch", () => ({ text: "Dressing changed" })], ["POST /er/entries/:id/withdraw", "erEntry", "branch", () => ({ reason: "Other patient" })], ["POST /er/medicines/:id/not-given", "erMedicine", "branch", () => ({ reason: "Other patient" })], ["POST /er/visits/:id/medicines/check", "er", "branch", () => ({ name: "Ondansetron 4 mg" })], ["POST /er/visits/:id/medicines", "er", "branch", () => ({ name: "Ondansetron 4 mg", dose: "4 mg", route: "IV" })],
  ["POST /er/visits/:id/admit", "er", "branch", () => ({ patientId: id.patient, bedId: id.bed3, doctorId: T.doctor.id })], ["POST /ot/surgeries/:id/checks", "surgery", "branch", () => ({ phase: "SIGN_OUT", answers: { procedure: "YES", counts: "YES", specimen: "NA", equipment: "YES", recovery: "YES" } })],
  ["GET /icu/admissions/:id", "icu", "branch"], ["GET /icu/admissions/:id/flowsheet", "icu", "branch"], ["GET /icu/admissions/:id/chart.pdf", "icu", "branch"], ["GET /icu/admissions/:id/sofa", "icu", "branch"], ["PUT /icu/beds/:id", "icuBed", "branch", () => ({ intensive: true })],
  ["POST /icu/admissions/:id/readings", "icu", "branch", () => ({ values: { lactate: 2 } })], ["POST /icu/admissions/:id/readings/correct", "icu", "branch", () => ({ source: "ICU", id: id.icuReading, field: "cvp", value: 9, reason: "Read again" })], ["POST /icu/admissions/:id/device-readings", "icu", "branch", () => ({ action: "ACCEPT", ids: [id.icuSent] })],
  ["POST /icu/admissions/:id/limits", "icu", "branch", () => ({ limits: [{ field: "map", low: 65 }], reason: "Septic shock" })], ["POST /icu/admissions/:id/infusions", "icu", "branch", () => ({ orderId: id.icuOrder, amount: 4, amountUnit: "mg", volumeMl: 50, doseUnit: "MCG_KG_MIN", weightKg: 60, rateMlH: 4 })],
  ["POST /icu/infusions/:id/rates", "icuInfusion", "branch", () => ({ rateMlH: 5 })], ["POST /icu/infusion-rates/:id/correct", "icuRate", "branch", () => ({ rateMlH: 4.5, reason: "Read again" })], ["POST /icu/admissions/:id/ventilation", "icu", "branch", () => ({ kind: "INVASIVE" })], ["POST /icu/ventilation/:id/withdraw", "icuVent", "branch", () => ({ reason: "Other patient" })],
  ["POST /icu/admissions/:id/lines", "icu", "branch", () => ({ kind: "ARTERIAL_LINE", site: "Left wrist" })], ["POST /icu/lines/:id/remove", "icuLine", "branch", () => ({ why: "Not needed" })], ["POST /icu/lines/:id/withdraw", "icuLine", "branch", () => ({ reason: "Other patient" })], ["PATCH /icu/bundles/:id", "icuBundle", "hospital", () => ({ name: "Line care" })],
  ["POST /icu/admissions/:id/checks", "icu", "branch", () => ({ bundleId: id.icuBundle, shift: "MORNING", answers: [{ item: "Hub cleaned", answer: "DONE" }] })], ["POST /icu/admissions/:id/goals", "icu", "branch", () => ({ goals: ["Sit up"] })], ["POST /icu/goals/:id/close", "icuGoal", "branch", () => ({ outcome: "MET" })],
  ["PATCH /icu/devices/:id", "icuDevice", "branch", () => ({ name: "Monitor A" })], ["POST /icu/devices/:id/key", "icuDevice", "branch", () => ({})], ["POST /icu/devices/:id/bed", "icuDevice", "branch", () => ({ bedId: null })], ["DELETE /icu/devices/:id", "icuDevice2", "branch"],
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
  // quality
  ["GET /quality/incidents/:id", "qIncident", "branch"], ["POST /quality/incidents/:id/triage", "qIncident", "branch", () => ({ harm: "LOW", ownerId: T.doctor.id, note: "Look at the floor" })], ["POST /quality/incidents/:id/notes", "qIncident", "branch", () => ({ text: "Wet floor", cause: true })],
  ["POST /quality/incidents/:id/close", "qIncident", "branch", () => ({ note: "Agreed" })], ["POST /quality/incidents/:id/reopen", "qIncident", "branch", () => ({ note: "Happened again" })], ["POST /quality/incidents/:id/actions", "qIncident", "branch", () => ({ title: "Buy mats", assignedTo: T.doctor.id, dueOn: day(3) })],
  ["POST /quality/meetings/:id/actions", "meeting", "branch", () => ({ title: "More soap", assignedTo: T.doctor.id, dueOn: day(3) })], ["GET /quality/documents/:id", "qualityDoc", "hospital"], ["PATCH /quality/documents/:id", "qualityDoc", "hospital", () => ({ title: "Sweep policy, new" })], ["POST /quality/document-versions/:id/read", "qualityVersion", "hospital"],
  ["PATCH /clinical/fields/:id", "visitField", "hospital", () => ({ label: "Left ear" })], ["GET /patients/:id/visit-fields", "patient", "hospital"],
  // schemes
  ["GET /insurance/payers/:id/packages", "scheme", "hospital"], ["POST /insurance/payers/:id/packages/import", "scheme", "hospital", () => ({ rows: [{ code: "SW1", name: "Sweep package", ratePaise: 200 }] })], ["GET /insurance/policies/:id/beneficiary", "schemePolicy", "hospital"], ["GET /insurance/claims/:id/scheme", "schemeClaim", "branch"], ["GET /insurance/claims/:id/file.pdf", "schemeClaim", "branch"],
  ["POST /insurance/claims/:id/packages", "schemeClaim", "branch", () => ({ packageId: id.schemePackage2 })], ["POST /insurance/claims/:id/packages/:rowId/remove", "schemeClaim,claimPackage", "branch", () => ({ reason: "Not done" })], ["POST /insurance/claims/:id/patient-charges", "schemeClaim", "branch", () => ({ amountPaise: 100, reason: "Food for a relative" })],
  // waste
  ["GET /waste/bags/:id/label.pdf", "bag", "branch"], ["POST /waste/bags/:id/strike-out", "bag", "branch", () => ({ reason: "Weighed twice" })], ["GET /waste/handovers/:id", "wasteHandover", "branch"], ["PATCH /waste/accidents/:id", "accident", "branch", () => ({ prevention: "Two bags" })],
  // laboratory
  ["GET /lab/orders/:id", "labOrder", "branch"], ["GET /lab/orders/:id/history", "labOrder", "branch"], ["GET /lab/orders/:id/previous", "labOrder", "branch"], ["GET /lab/orders/:id/labels.pdf", "labOrder", "branch"], ["GET /lab/orders/:id/report.pdf", "labCritical", "branch"], ["POST /lab/orders/:id/collect", "labOrder", "branch", () => ({})],
  ["PUT /lab/orders/:id/results", "labCritical", "branch", () => ({ results: [{ itemId: id.labItem, resultValue: 4.1, expectedRevision: 1 }], reason: "Read again" })], ["POST /lab/orders/:id/release", "labCritical", "branch", () => ({})], ["POST /lab/orders/:id/amend", "labCritical", "branch", () => ({ results: [{ itemId: id.labItem, resultValue: 5 }], reason: "Mixed up" })],
  ["POST /lab/orders/:id/outside", "labCritical", "branch", () => ({ itemIds: [id.labItem], lab: "City Reference Lab" })], ["POST /lab/orders/:id/outside/received", "labCritical", "branch", () => ({ itemIds: [id.labItem] })],
  ["POST /lab/orders/:id/sample-reject", "labOrder", "branch", () => ({ reason: "Clotted" })], ["POST /lab/orders/:id/cancel", "labOrder", "branch", () => ({ reason: "Not needed" })],
  ["POST /lab/alerts/:id/phone", "labAlert", "branch", () => ({ informedName: "Sister", informedAt: new Date().toISOString(), readBack: true })], ["POST /lab/alerts/:id/acknowledge", "labAlert", "branch", () => ({ action: "Told the doctor" })],
  ["GET /lab/orders/:id/bench", "labOrder", "branch"], ["GET /lab/machines/:id/codes", "labMachine", "branch"], ["PATCH /lab/machines/:id", "labMachine", "branch", () => ({ model: "X-1" })], ["PUT /lab/machines/:id/codes", "labMachine", "branch", () => ({ code: "WBC", testId: id.labTest })], ["POST /lab/machines/:id/key", "labMachine", "branch", () => ({})], ["DELETE /lab/machines/:id", "labMachine2", "branch"],
  ["POST /lab/machine-results/:id/retry", "labSentLost", "branch", () => ({})], ["POST /lab/machine-results/:id/dismiss", "labSentLost2", "branch", () => ({ reason: "Trial run" })], ["POST /lab/machine-results/:id/repeat", "labSent", "branch", () => ({ reason: "Clot" })],
  ["PATCH /lab/qc/controls/:id", "labControl", "branch", () => ({ name: "Tri-level A" })], ["PUT /lab/qc/controls/:id/targets", "labControl", "branch", () => ({ targets: [{ testId: id.labTest, mean: 10, sd: 0.6 }] })], ["POST /lab/qc/results/:id/action", "labControlValue", "branch", () => ({ action: "Calibrated" })], ["POST /lab/qc/results/:id/withdraw", "labControlValue2", "branch", () => ({ reason: "Typing mistake" })],
  // records from internet cuts
  ["DELETE /offline/computers/:id", "offlineComputer", "branch"], ["POST /offline/entries/:id/settle", "offlineEntry", "branch", () => ({ do: "DISMISS", note: "Entered again by hand" })],
  ["PATCH /lab/tests/:id", "labTest", "hospital", () => ({ pricePaise: 8_000 })], ["PUT /lab/tests/:id/ranges", "labTest", "hospital", () => ({ ranges: [] })],
  // radiology
  ["PATCH /radiology/studies/:id", "study", "hospital", () => ({ turnaroundHours: 12 })], ["PATCH /radiology/rooms/:id", "scanRoom", "branch", () => ({ aeTitle: "MR1" })],
  ["GET /radiology/orders/:id", "scan", "branch"], ["GET /radiology/orders/:id/report.pdf", "scanReported", "branch"], ["GET /radiology/orders/:id/form-f.pdf", "scan", "branch"], ["GET /radiology/orders/:id/fhir", "scanOut", "branch"], ["GET /radiology/orders/:id/pacs", "scan", "branch"],
  ["POST /radiology/orders/:id/schedule", "scanBooked", "branch", () => ({ roomId: id.scanRoom, start: new Date(Date.now() + 3_600_000).toISOString() })], ["POST /radiology/orders/:id/arrive", "scanBooked", "branch", () => ({})], ["POST /radiology/orders/:id/perform", "scanBooked", "branch", () => ({})], ["POST /radiology/orders/:id/cancel", "scan", "branch", () => ({ reason: "Not needed" })],
  ["PUT /radiology/orders/:id/form-f", "scan", "branch", () => ({ ageYears: 30, children: [], relativeName: "Ravi", address: "12 Main Road", selfReferral: true, weeks: 12, indications: [2] })], ["POST /radiology/orders/:id/form-f/declare", "scan", "branch", () => ({ registrationNo: "KMC 1" })],
  ["PUT /radiology/orders/:id/report", "scanDone", "branch", () => ({ stage: "DRAFT", expectedRevision: 0, findings: "Seen", impression: "Seen" })], ["POST /radiology/orders/:id/release", "scanReported", "branch", () => ({ revision: 1 })], ["POST /radiology/orders/:id/amend", "scanOut", "branch", () => ({ expectedRevision: 2, findings: "Other", impression: "Other", reason: "Read again" })],
  ["POST /radiology/orders/:id/pacs-import", "scanDone", "branch", () => ({ studyUid: "1.2.3" })], ["POST /radiology/orders/:id/pacs-send", "scanDone", "branch", () => ({})], ["GET /radiology/files/:id/content", "scanFile", "branch"], ["DELETE /radiology/files/:id", "scanFile", "branch", () => ({ reason: "Wrong paper" })],
  ["POST /radiology/alerts/:id/phone", "scanAlert", "branch", () => ({ informedName: "Sister", informedAt: new Date().toISOString(), readBack: true })], ["POST /radiology/alerts/:id/acknowledge", "scanAlert", "branch", () => ({ action: "Told the doctor" })],
  // diagnoses and medical records
  ["GET /appointments/:id/diagnoses", "appointment", "branch"], ["PUT /appointments/:id/diagnoses", "appointment", "branch", () => ({ basedOn: [], diagnoses: [{ text: "Cold" }] })], ["GET /er/visits/:id/diagnoses", "er", "branch"], ["PUT /er/visits/:id/diagnoses", "er", "branch", () => ({ basedOn: [], diagnoses: [{ text: "Sprain" }] })],
  ["GET /ipd/admissions/:id/diagnoses", "oldStay", "branch"], ["PUT /ipd/admissions/:id/diagnoses", "oldStay", "branch", () => ({ basedOn: [], diagnoses: [{ text: "Fever" }] })], ["GET /ipd/admissions/:id/procedures", "oldStay", "branch"], ["PUT /ipd/admissions/:id/procedures", "oldStay", "branch", () => ({ basedOn: [], procedures: [{ text: "Drip", doneOn: day(0) }] })],
  ["DELETE /codes/favourites/:id", "favourite", "hospital"],
  ["GET /records/files/:id", "recordFile", "branch"], ["PUT /records/files/:id/items", "recordFile", "branch", () => ({ itemKey: "consent", state: "PRESENT" })], ["POST /records/files/:id/deficiencies", "recordFile", "branch", () => ({ itemKey: "notes", doctorId: T.doctor.id })], ["POST /records/deficiencies/:id/remind", "deficiency", "branch", () => ({})], ["POST /records/deficiencies/:id/withdraw", "deficiency", "branch", () => ({ reason: "Found it" })],
  ["POST /records/files/:id/move", "recordFile", "branch", () => ({ kind: "RECEIVED" })], ["POST /records/files/:id/hold", "recordFile", "branch", () => ({ reason: "Court case" })], ["POST /records/files/:id/unhold", "recordFile", "branch", () => ({ reason: "Case closed" })], ["POST /records/files/:id/lock", "recordFile", "branch", () => ({})], ["POST /records/files/:id/amend", "recordFile", "branch", () => ({ text: "Late note", reason: "Forgotten" })],
  ["GET /records/mlc/:id", "mlc", "branch"], ["PATCH /records/mlc/:id", "mlc", "branch", () => ({ marks: "Scar", reason: "Seen later" })], ["GET /records/mlc/:id/extract.pdf", "mlc", "branch"], ["GET /records/births/:id", "birth", "branch"], ["PATCH /records/births/:id", "birth", "branch", () => ({ fatherName: "Ravi", reason: "Told later" })], ["GET /records/births/:id/extract.pdf", "birth", "branch"],
  ["GET /records/deaths/:id", "death", "branch"], ["PATCH /records/deaths/:id", "death", "branch", () => ({ bodyGivenTo: "Brother", reason: "Told later" })], ["GET /records/deaths/:id/extract.pdf", "death", "branch"], ["POST /records/releases/:id/decide", "release", "branch", () => ({ decision: "REFUSED", refusal: "No proof" })],
  // pharmacy
  ["POST /pharmacy/patient-orders/:id", "order", "hospital", () => ({ status: "READY" })],
  ["DELETE /pos/held/:id", "heldBill", "branch"], ["GET /pos/sales/:id", "sale", "branch"], ["GET /pos/sales/:id/receipt.pdf", "sale", "branch"], ["GET /pos/returns/:id/credit-note.pdf", "saleReturn", "branch"], ["POST /pos/shifts/:id/close", "posShift", "branch", () => ({ countedCashPaise: 0 })], ["PATCH /medicines/:id", "medicine", "hospital", () => ({ rack: "A1" })],
  ["GET /pharmacy/receivables/:patientId", "patient", "hospital"],
  ["GET /purchase-orders/:id", "po", "branch"], ["GET /purchase-orders/:id/pdf", "po", "branch"], ["POST /purchase-orders/:id/order", "po", "branch", () => ({})], ["POST /purchase-orders/:id/close", "po", "branch", () => ({ reason: "Out of stock" })], ["POST /purchase-orders/:id/cancel", "po", "branch", () => ({})],
  ["GET /suppliers/:id/ledger", "supplier", "hospital"], ["PATCH /suppliers/:id", "supplier", "hospital", () => ({ phone: "1" })], ["POST /suppliers/:id/payments", "supplier", "hospital", () => ({ amountPaise: 1, method: "CASH" })],
  // insurance
  ["GET /insurance/claims/:id", "claim", "branch"], ["POST /insurance/claims/:id/act", "claim", "branch", () => ({ action: "submit" })], ["PATCH /insurance/payers/:id", "payer", "hospital", () => ({ creditDays: 20 })],
  ["PATCH /insurance/claims/:id", "claim", "branch", () => ({ notes: "Rang the insurer" })], ["GET /insurance/claims/:id/summary.pdf", "claim", "branch"], ["GET /insurance/claims/:id/preauth.pdf", "claim", "branch"],
  ["POST /insurance/claims/:id/documents", "claim", "branch", () => ({ documentIds: [id.document] })], ["POST /insurance/claims/:id/documents/:linkId/remove", "claim,claimPaper", "branch", () => ({})], ["POST /insurance/claims/:id/deductions/:deductionId/decide", "claim,deduction", "branch", () => ({ bearer: "PATIENT", reason: "Not covered" })],
  ["PATCH /insurance/policies/:id", "insurancePolicy", "hospital", () => ({ policyNo: "SW-2" })], ["POST /insurance/policies/:id/checks", "insurancePolicy", "hospital", () => ({ method: "PHONE", result: "ELIGIBLE" })],
  ["GET /insurance/remittances/:id", "remittance", "branch"], ["POST /insurance/remittances/:id/lines", "remittance", "branch", () => ({ lines: [{ claimId: id.claim, amountPaise: 1 }] })],
  // companies: the contract is the hospital's, the bills, statements and money are a branch's
  ["GET /companies/:id", "company", "hospital"], ["GET /companies/:id/members", "company", "hospital"], ["GET /companies/:id/charges", "company", "hospital"], ["GET /companies/:id/statements", "company", "hospital"], ["GET /companies/:id/statement-preview", "company", "hospital", () => ({})], ["GET /companies/:id/receipts", "company", "hospital"], ["PATCH /companies/:id", "company", "hospital", () => ({ note: "Rang them" })], ["PUT /companies/:id/rates", "company", "hospital", () => ({ rates: [{ feeItemId: id.fee, discountPercent: 5 }] })],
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
  ["PATCH /waiting-displays/:id", "display", "branch", () => ({ name: "First floor" })], ["DELETE /waiting-displays/:id", "display", "branch"],
  ["PATCH /roles/:id", "role", "hospital", () => ({ name: "Spare role" })], ["DELETE /roles/:id", "role", "hospital"], ["PUT /policies/:id", "policy", "hospital", () => ({ name: "Night refunds", permission: "billing:refund", conditions: [], message: "Ask first", enabled: false })], ["DELETE /policies/:id", "policy", "hospital"],
  ["PATCH /branches/:id", "branch", "hospital", () => ({ name: "Branch Bee" })], ["GET /team/:id/access", "staff", "hospital"], ["PATCH /team/:id", "staff", "hospital", () => ({ fullName: "Desk Sweep" })], ["PUT /team/:id/roles", "staff", "hospital", () => ({ roles: ["RECEPTIONIST"] })], ["PUT /team/:id/branches", "staff", "hospital", () => ({ branchIds: [branchB] })],
  ["PUT /team/:id/paused", "staff", "hospital", () => ({ paused: false })], ["POST /team/invites/:id/renew", "invite", "hospital", () => ({})], ["DELETE /team/invites/:id", "invite", "hospital"],
  ["GET /exports/runs/:id/download", "run", "hospital"], ["POST /exports/schedules/:id/run", "schedule", "hospital", () => ({})], ["DELETE /exports/schedules/:id", "schedule", "hospital"],
  ["DELETE /documents/:id", "document", "hospital", () => ({ reason: "Wrong patient" })], ["POST /documents/:id/restore", "document", "hospital", () => ({})],
  // blood bank
  ["GET /blood/units/:id", "bloodUnit", "branch"], ["POST /blood/units/:id/release", "bloodUnit", "branch", () => ({ abo: "O", rh: "NEG", looksGood: true })], ["GET /blood/donors/:id", "donor", "hospital"], ["PATCH /blood/donors/:id", "donor", "hospital", () => ({ phone: "9" })],
  ["POST /blood/donations/:id/components", "donation", "branch", () => ({ abo: "O", rh: "NEG", components: [{ component: "RED_CELLS", volumeMl: 200, expiresOn: day(20) }] })], ["POST /blood/donations/:id/tests", "donation", "branch", () => ({ tests: [{ test: "HIV", result: "NON_REACTIVE" }] })],
  ["POST /blood/donors/:id/donations", "donor", "hospital", () => ({ donationNo: "SWEEP-D2", donorKind: "VOLUNTARY", collectedAt: new Date().toISOString(), volumeMl: 350, bagType: "SINGLE", anticoagulant: "CPDA-1", bagLot: "L", weightKg: 60, hbTenths: 140, systolic: 120, diastolic: 80, pulse: 72, questionnaire: { wellToday: true, noRecentIllness: true, noInfectionRisk: true }, consent: true, examinedBy: T.doctor.id })],
  ["POST /blood/donors/:id/deferrals", "donor", "hospital", () => ({ reasonCode: "MALARIA" })],
  ["GET /blood/requests/:id", "bloodRequest", "branch"], ["POST /blood/requests/:id/grouping", "bloodRequest", "branch", () => ({ sampleNo: "S-100", sampleTakenAt: new Date().toISOString(), sampleTakenBy: T.doctor.id, abo: "O", rh: "NEG", antibodyScreen: "NEGATIVE" })],
  ["POST /blood/requests/:id/crossmatch", "bloodRequest", "branch", () => ({ unitId: id.bloodUnit, method: "AHG", result: "COMPATIBLE" })], ["POST /blood/requests/:id/issue", "bloodRequest", "branch", () => ({ unitId: id.bloodUnit, takenBy: "Porter" })], ["POST /blood/requests/:id/cancel", "bloodRequest", "branch", () => ({ reason: "No longer needed" })],
  ["GET /blood/issues/:id/slip.pdf", "bloodIssue", "branch"], ["POST /blood/issues/:id/check", "bloodIssue", "branch", () => ({ patientNo: "x", unitNo: "y" })], ["POST /blood/issues/:id/start", "bloodIssue", "branch", () => ({})], ["POST /blood/issues/:id/finish", "bloodIssue", "branch", () => ({ volumeMl: 1 })],
  ["POST /blood/issues/:id/return", "bloodIssue", "branch", () => ({ keptCold: false, sealed: true, note: "Not used" })], ["POST /blood/issues/:id/reactions", "bloodDone", "branch", () => ({ onsetAt: new Date().toISOString(), symptoms: ["FEVER"], actionTaken: "Stopped it" })],
  ["POST /blood/reactions/:id/review", "bloodReaction", "branch", () => ({ nature: "FNHTR", outcome: "RECOVERED", imputability: "POSSIBLE", clericalCheck: "No error" })], ["POST /blood/units/:id/discard", "bloodUnit", "branch", () => ({ reason: "Leaking" })],
  // diet, ambulance, payroll (which belongs to the whole hospital)
  ["PATCH /diet/types/:id", "dietType", "hospital", () => ({ description: "Rice and dal" })], ["GET /diet/admissions/:id", "admission", "branch"], ["POST /diet/admissions/:id/orders", "admission", "branch", () => ({ kind: "NBM", instructions: "Before surgery" })], ["POST /diet/admissions/:id/notes", "admission", "branch", () => ({ text: "Eats well" })],
  ["POST /diet/admissions/:id/servings", "admission", "branch", () => ({ meal: "BREAKFAST", status: "HELD", note: "Asleep" })], ["POST /diet/orders/:id/stop", "dietOrder", "branch", () => ({ reason: "Going home" })],
  ["PATCH /ambulance/vehicles/:id", "vehicle", "branch", () => ({ note: "New tyres" })], ["POST /ambulance/vehicles/:id/documents", "vehicle", "branch", () => ({ kind: "INSURANCE", expiresOn: day(100) })], ["PATCH /ambulance/drivers/:id", "driver", "branch", () => ({ phone: "9000000002" })],
  ["GET /ambulance/trips/:id", "trip", "branch"], ["PATCH /ambulance/trips/:id", "trip", "branch", () => ({ condition: "Fall" })], ["POST /ambulance/trips/:id/assign", "trip", "branch", () => ({ vehicleId: id.vehicle, driverId: id.driver })], ["POST /ambulance/trips/:id/step", "trip", "branch", () => ({ step: "STARTED" })],
  ["POST /ambulance/trips/:id/alert", "trip", "branch", () => ({ triage: 2, note: "Head injury", expectedAt: new Date(Date.now() + 600_000).toISOString() })], ["POST /ambulance/trips/:id/arrival", "trip", "branch", () => ({})], ["POST /ambulance/trips/:id/bill", "trip", "branch", () => ({})],
  ["POST /ambulance/trips/:id/no-charge", "trip", "branch", () => ({ reason: "Free service" })], ["POST /ambulance/trips/:id/cancel", "trip", "branch", () => ({ reason: "Not needed" })],
  ["GET /payroll/people/:id", "staff", "hospital"], ["PUT /payroll/people/:id", "staff", "hospital", () => ({ employeeNo: "E1", joinedOn: "2020-01-01", pfMember: true, esiMember: false, tdsMode: "NONE", payMode: "CASH" })], ["POST /payroll/people/:id/salary", "staff", "hospital", () => ({ effectiveFrom: day(0), components: [{ key: "BASIC", paise: 2_100_000 }], reason: "Rise" })],
  ["POST /payroll/people/:id/final", "staff", "hospital", () => ({})], ["GET /payroll/runs/:id", "payrun", "hospital"], ["GET /payroll/slips/:id/pdf", "payslip", "hospital"], ["GET /payroll/runs/:id/statutory.csv", "payrun", "hospital"], ["GET /payroll/runs/:id/register.csv", "payrun", "hospital"], ["GET /payroll/runs/:id/bank.csv", "payrun", "hospital"],
  ["PUT /payroll/slips/:id/days", "payslip", "hospital", () => ({ paidDays: 10, reason: "Joined late" })], ["POST /payroll/slips/:id/lines", "payslip", "hospital", () => ({ type: "LOAN", amountPaise: 100, reason: "Instalment" })], ["DELETE /payroll/slips/:id/lines/:lineId", "payslip,payline", "hospital"], ["POST /payroll/runs/:id/recalculate", "payrun", "hospital", () => ({})],
  ["POST /payroll/runs/:id/approve", "payrun", "hospital", () => ({ netPaise: 1 })], ["POST /payroll/runs/:id/lock", "payrun", "hospital", () => ({ paidOn: day(0), reference: "UTR" })], ["POST /payroll/runs/:id/check", "payrun", "hospital", () => ({})], ["POST /payroll/runs/:id/send-back", "payrun", "hospital", () => ({ reason: "Look again" })], ["POST /payroll/runs/:id/cancel", "payrun", "hospital", () => ({ reason: "Test" })],
];
/** Named by an id, and proved elsewhere or without a record to name. */
const ELSEWHERE: Record<string, string> = {
  "POST /blood/requests/:id/allow": "only a doctor, under their own sign-in; blood.test.ts", "GET /blood/registers/:name": "names a register, not a record; blood.test.ts", "GET /payroll/me/:id/pdf": "a person's own payslips and nobody else's; payroll.test.ts",
  "POST /quality/documents/:id/versions": "a file upload; quality.test.ts", "GET /quality/document-versions/:id/file": "opens a stored file; quality.test.ts", "GET /quality/indicators/:key": "names a figure, not a record; quality.test.ts",
  "POST /equipment/assets/:id/documents": "a file upload; equipment.test.ts", "GET /equipment/export/:sheet": "names a sheet; equipment.test.ts", "GET /waste/export/:sheet": "names a sheet; waste.test.ts",
  "POST /icu/ventilation/:id/end": "one is running at a time, and the sweep takes it out; icu.test.ts", "POST /icu/admissions/:id/sofa": "carries the score that was seen; icu-score.test.ts",
  "POST /billing/discount-approvals/:id/decide": "nobody answers their own request; money-controls.test.ts",
  "GET /exports/patient-data/:set": "names a list, not a record", "GET /exports/:report": "names a report; branch scope is in chairman.test.ts",
  "GET /patients/:id/packages": "a list that is empty for a stranger, below", "GET /pos/patients/:id/packages": "a list that is empty for a stranger, below",
  "GET /patients/:id/policies": "a list that is empty for a stranger, below", "GET /patients/:id/advances": "a list that is empty for a stranger, below", "GET /medicines/:id/batches": "a list that is empty elsewhere, below",
  "POST /patients/:id/documents": "a file upload, below", "POST /patients/:id/merge": "patient-merge.test.ts", "POST /pharmacy/receivables/:patientId/collect": "nothing is owed to a stranger, below",
  ...Object.fromEntries(["POST /invoices/:id/send", "POST /consultations/:id/send", "POST /lab/orders/:id/send"].map((r) => [r, "needs a message service; whatsapp.test.ts"])),
  "POST /invoices/:id/payment-link": "needs a payment gateway; money.test.ts", "POST /invoices/:id/pay-qr": "needs a payment gateway; app-booking.test.ts", "POST /invoices/:id/pay-qr/check": "needs a payment gateway; app-booking.test.ts", "POST /subscription/invoices/:id/pay-link": "needs a payment gateway; accounts.test.ts", "GET /subscription/invoices/:id/pdf": "invoices-pdf.test.ts",
  ...Object.fromEntries(["GET /abdm/abha/sessions/:id", "POST /abdm/abha/sessions/:id/code", "POST /abdm/abha/sessions/:id/choose", "POST /abdm/abha/sessions/:id/address", "POST /abdm/abha/sessions/:id/link", "GET /abdm/abha/sessions/:id/card", "DELETE /abdm/abha/sessions/:id", "POST /patients/:id/abdm/link", "POST /abdm/shares/:id/link", "POST /abdm/shares/:id/dismiss"].map((r) => [r, "needs an ABDM connection; abdm-abha.test.ts"])),
  ...Object.fromEntries(["POST /patients/:id/consent-requests", "POST /abdm/consent-requests/:id/refresh", "POST /abdm/consents/:id/fetch", "GET /abdm/external-records/:id", "GET /abdm/external-records/:id/files/:n"].map((r) => [r, "needs an ABDM connection; abdm-hiu.test.ts"])),
  "DELETE /team/:id": "accounts.test.ts", "POST /team/:id/reset-password": "accounts.test.ts", "POST /team/:id/overrides": "access-v2.test.ts", "DELETE /team/:id/overrides/:oid": "access-v2.test.ts", "POST /security/mfa/:identityId/reset": "accounts and sign-in tests",
  "PUT /clinical/shortcuts/:id": "one person's own; doctor-desk.test.ts", "DELETE /clinical/shortcuts/:id": "one person's own; doctor-desk.test.ts",
  "POST /radiology/orders/:id/files": "a file upload, below", "POST /billing/unbilled/:type/:id/bill": "charge-capture.test.ts", "POST /billing/unbilled/:type/:id/no-charge": "charge-capture.test.ts",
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
    const image = upload("a.pdf", Buffer.from("%PDF-1.4 z")); for (const t of [away, here]) assert.equal((await app.inject({ method: "POST", url: `/radiology/orders/${id.scanDone}/files`, headers: { ...auth(t), ...image.headers }, payload: image.payload })).statusCode, 404);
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
      ["POST", "/desk/arrivals", { patientId: foreign.patient, doctorId: null }], ["POST", "/desk/arrivals", { patientId: id.patient, doctorId: foreign.doctor }], ["POST", "/desk/call-next", { doctorId: foreign.doctor }], ["POST", "/waiting-displays", { name: "Hall", doctorIds: [foreign.doctor] }],
      ["POST", "/cards", { planId: foreign.plan, ownerPatientId: id.patient3, paymentMethod: "CASH" }], ["POST", "/cards", { planId: (await call(boss, "GET", "/card-plans")).body[0].id, ownerPatientId: foreign.patient, paymentMethod: "CASH" }], ["POST", `/cards/${id.card}/members`, { patientId: foreign.patient }],
      ["POST", "/invoices", { patientId: foreign.patient, lines: [{ description: "x", unitPaise: 1 }] }], ["POST", "/lab/orders", { patientId: foreign.patient, testIds: [id.labTest] }], ["POST", "/lab/orders", { patientId: id.patient, testIds: [foreign.labTest] }],
      ["POST", "/ipd/admissions", { patientId: foreign.patient, bedId: id.bed3, doctorId: T.doctor.id, reason: "Fever" }], ["POST", "/ipd/admissions", { patientId: id.patient, bedId: foreign.bed, doctorId: T.doctor.id, reason: "Fever" }], ["POST", "/ipd/admissions", { patientId: id.patient, bedId: id.bed3, doctorId: foreign.doctor, reason: "Fever" }],
      ["POST", `/ipd/admissions/${id.admission}/transfer`, { bedId: foreign.bed, reason: "Move" }], ["POST", `/ipd/admissions/${id.admission}/charges`, { items: [{ feeItemId: foreign.fee }] }],
      ["POST", "/er/visits", { patientId: foreign.patient, complaint: "Fall", triage: 3 }], ["PATCH", `/er/visits/${id.er}`, { patientId: foreign.patient }], ["PATCH", `/er/visits/${id.er}`, { doctorId: foreign.doctor }], ["POST", `/er/visits/${id.er}/act`, { action: "see", doctorId: foreign.doctor }], ["POST", `/er/visits/${id.er}/charges`, { items: [{ feeItemId: foreign.fee }] }],
      ["POST", "/ot/surgeries", { ...theatre, theatreId: foreign.theatre }], ["POST", "/ot/surgeries", { ...theatre, patientId: foreign.patient }], ["POST", "/ot/surgeries", { ...theatre, surgeonId: foreign.doctor }], ["POST", "/ot/surgeries", { ...theatre, anaesthetistId: foreign.doctor }],
      ["POST", "/purchase-orders", { supplierId: foreign.supplier, lines: [line] }], ["POST", "/purchase-orders", { supplierId: id.supplier, lines: [{ ...line, medicineId: foreign.medicine }] }], ["POST", "/goods-receipts", { supplierId: foreign.supplier, lines: [{ ...line, batchNo: "F", expiryDate: day(300) }] }],
      ["POST", `/suppliers/${id.supplier}/payments`, { amountPaise: 1, method: "CASH", grnId: foreign.grn }], ["POST", "/pharmacy/adjustments", { batchId: foreign.batch, qtyDelta: -1, reason: "DAMAGE" }], ["POST", "/pharmacy/transfers", { toBranchId: mainBranch, items: [{ batchId: foreign.batch, qty: 1 }] }],
      ["POST", "/insurance/claims", { patientId: id.patient, payerId: id.payer, policyId: foreign.policy, kind: "REIMBURSEMENT" }], ["POST", "/insurance/claims", { patientId: id.patient, payerId: id.payer, policyId: id.insurancePolicy, kind: "REIMBURSEMENT", invoiceId: foreign.invoice }],
      ["POST", `/billing/unmatched/${id.unmatched}/resolve`, { action: "APPLY", invoiceId: foreign.invoice, note: "Theirs" }], ["POST", `/billing/unmatched/${id.unmatched}/resolve`, { action: "DEPOSIT", patientId: foreign.patient, note: "Theirs" }],
      ["POST", "/invoices", { patientId: id.patient, appointmentId: foreign.appointment, lines: [{ kind: "CONSULTATION", description: "x", unitPaise: 1 }] }], ["POST", "/scan", { code: "xx", appointmentId: foreign.appointment }], ["POST", "/billing/discount-approvals", { context: "BILL", patientId: foreign.patient, subtotalPaise: 100, discountPaise: 50, reason: "Staff family" }],
      // A paper, a prescription or a package of someone else, here or elsewhere.
      ...[id.document, foreign.document].flatMap((paper): [string, string, object][] => [
        ["POST", `/patients/${id.patient2}/policies`, { payerId: id.payer, policyNo: "F-2", cardDocumentId: paper }], ["POST", `/companies/${id.company}/bills`, { patientId: id.patient2, memberId: id.member, lines: [{ description: "x", unitPaise: 100 }], letterDocumentId: paper }],
      ]),
      ["POST", `/insurance/claims/${id.claim}/documents`, { documentIds: [foreign.document] }], ["POST", "/pos/sales", { patientId: id.patient2, consultationId: id.consultation, items: [{ medicineId: id.medicine, qty: 1 }] }], ["POST", "/pos/sales", { patientId: id.patient, packageSaleId: id.packageSale, items: [{ medicineId: id.medicine, qty: 1 }] }],
      ["POST", "/cards", { planId: foreign.plan, ownerPatientId: id.patient2, memberPatientIds: [foreign.patient], paymentMethod: "CASH" }], ["POST", `/companies/${id.company}/members`, { members: [{ employeeNo: "D1", fullName: "Dependant", relationship: "SPOUSE", employeeId: foreign.patient }] }],
      ["POST", `/insurance/claims/${id.claim}/act`, { action: "query", note: "Send the bill", assignTo: foreign.doctor }],
      ["POST", "/pos/safety-check", { patientId: foreign.patient, items: [] }],
      ["POST", "/ipd/second-check", { orderId: foreign.patient, staffId: T.doctor.id, password: "x" }], ["POST", "/ipd/second-check", { erVisitId: foreign.patient, staffId: T.doctor.id, password: "x" }],
      ["POST", `/ot/surgeries/${id.surgery}/checks`, { phase: "SIGN_OUT", answers: Object.fromEntries(CHECKLIST.SIGN_OUT.items.map((i) => [i.key, i.options?.[0]?.value ?? "YES"])), correctsId: foreign.patient, reason: "Theirs" }],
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
      ["PUT", "/blood/setup", { kind: "LICENSED", name: "Sweep", licenceNo: "BB-1", fees: { RED_CELLS: foreign.fee } }], ["POST", "/blood/requests", { patientId: foreign.patient, component: "RED_CELLS", quantity: 1, urgency: "ROUTINE", indication: "Test", consent: true }], ["POST", `/blood/requests/${id.bloodRequest}/issue`, { unitId: foreign.bloodUnit, takenBy: "Porter" }], ["POST", `/blood/requests/${id.bloodRequest}/crossmatch`, { unitId: foreign.bloodUnit, method: "AHG", result: "COMPATIBLE" }],
      ["POST", `/blood/requests/${id.bloodRequest}/grouping`, { sampleNo: "S-101", sampleTakenAt: new Date().toISOString(), sampleTakenBy: foreign.doctor, abo: "O", rh: "NEG", antibodyScreen: "NEGATIVE" }], ["POST", `/diet/admissions/${id.admission}/orders`, { kind: "DIET", dietTypeId: foreign.dietType }],
      ["POST", "/ambulance/trips", { purpose: "OTHER", patientId: foreign.patient, pickup: "Here", destination: "There", toUs: false }], ["POST", `/ambulance/trips/${id.trip}/assign`, { vehicleId: foreign.vehicle, driverId: id.driver }], ["POST", `/ambulance/trips/${id.trip}/assign`, { vehicleId: id.vehicle, driverId: foreign.driver }], ["PUT", "/ambulance/charges", { baseFeeItemId: foreign.fee }], ["PUT", "/ambulance/charges", { includedKm: 0, perKmFeeItemId: foreign.fee }],
      ["PUT", `/lab/machines/${id.labMachine}/codes`, { code: "FGN", testId: foreign.labTest }], ["PUT", `/lab/qc/controls/${id.labControl}/targets`, { targets: [{ testId: foreign.labTest, mean: 1, sd: 1 }] }], ["PUT", `/lab/qc/controls/${id.labControl}/targets`, { targets: [{ testId: id.labTest, machineId: foreign.patient, mean: 1, sd: 1 }] }], ["POST", "/lab/qc/notes", { text: "Service", machineId: foreign.patient }], ["POST", "/lab/qc/results", { entries: [{ targetId: foreign.patient, value: 1 }] }],
      ["PUT", `/payroll/people/${foreign.doctor}`, { employeeNo: "F1", joinedOn: "2020-01-01", pfMember: false, esiMember: false, tdsMode: "NONE", payMode: "CASH" }], ["PUT", `/payroll/people/${id.staff}`, { employeeNo: "E1", branchId: foreign.branch, joinedOn: "2020-01-01", pfMember: false, esiMember: false, tdsMode: "NONE", payMode: "CASH" }],
    ];
    const wrong: string[] = [];
    for (const [method, url, body] of forms) { const r = await call(boss, method, url, body, branchB); if (![400, 404, 409].includes(r.status)) wrong.push(`${method} ${url} ${JSON.stringify(body)}: ${r.status}`); }
    assert.deepEqual(wrong, []);
  });

  it("knows every id that a form can carry", () => {
    const NOT_TRIED: Record<string, string> = { clientId: "made up by the computer; offline.test.ts", personId: "opens nothing without that person's key; offline.test.ts", companyId: "asks for agreed prices; an unknown company has none", requestId: "made up by the screen", transactionId: "the gateway's own", exclude: "only leaves one out of a list", cursor: "where a list of the hospital's own goes on", scheduleId: "a filter on the hospital's own runs", tenantId: "patients' and operators' routes, which have their own tests", tenantIds: "operators only", offerId: "operators only",
      actor: "a filter on the hospital's own trail", ids: "changed together or not at all; gst.test.ts", oid: "in the address; access-v2.test.ts", inviteId: "operators only", chargeId: "in the address, above", linkId: "in the address, above", deductionId: "in the address, above", useId: "in the address, above", noteId: "in the address, above", lineId: "in the address, above", rowId: "in the address, above", partId: "in the address, above",
      documentId: "lab-outside: see the tests of the laboratory", replacesId: "only leaves one order out of the check", machineResultId: "has to wait beside the same order; lab-machines.test.ts", staffId: "an unknown person is answered like a wrong password; ward-medicines.test.ts" };
    const src = new URL("../src/", import.meta.url), files = [...readdirSync(new URL("routes/", src)).map((n) => new URL(`routes/${n}`, src)), new URL("companies.ts", src), new URL("../../../packages/contracts/src/index.ts", import.meta.url)];
    const carried = new Set(files.flatMap((u) => [...readFileSync(u, "utf8").matchAll(/(\w+): (?:z\.array\()?z\.string\(\)\.uuid\(\)/g)].map((m) => m[1]!)));
    const here = readFileSync(new URL(import.meta.url), "utf8");
    assert.deepEqual([...carried].filter((n) => !NOT_TRIED[n] && !new RegExp(`\\b${n}[:,]`).test(here)), [], "try a wrong one in the forms here, or say where that is done");
  });

  it("refuses ids of another branch inside a form", async () => {
    const mine = async (url: string, body: object) => { const r = await call(here, "POST", url, body); assert.ok(r.status < 300, `${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
    const at = new Date(Date.now() + 2 * DAY).toISOString(), until = new Date(Date.now() + 2 * DAY + 3_600_000).toISOString(), today = day(0);
    // Left out on purpose: suppliers' bills are paid for the whole hospital, and a patient in one branch may be operated on in another.
    // What the person of the other branch has of their own, to put the wrong id beside.
    const erA = (await mine("/er/visits", { patientId: id.patient2, complaint: "Fall", triage: 3 })).id, theatreA = (await mine("/ot/theatres", { name: "OT A" })).id;
    const wardA = (await mine("/ipd/wards", { name: "Ward A", kind: "GENERAL", dailyRatePaise: 1, bedCount: 1 })).id, bedA = (await inTenant(T, (tx) => tx.bed.findFirstOrThrow({ where: { wardId: wardA } }))).id;
    const other = (await noKnownAllergies(T, (await mine("/patients", { fullName: "Branch A Patient" })) as { id: string })).id;
    const admA = (await mine("/ipd/admissions", { patientId: other, bedId: bedA, doctorId: T.doctor.id, reason: "Fever" })).id;
    const visitB = (await make("/appointments", { patientId: id.patient3, scheduledAt: new Date(Date.now() + 60_000).toISOString() })).id;
    const policyA = (await mine(`/patients/${id.patient2}/policies`, { payerId: id.payer, policyNo: "SW-A" })).id;
    const unmatchedA = await inTenant(T, async (tx) => (await tx.unmatchedPayment.create({ data: { tenantId: T.tenantId, branchId: mainBranch, gatewayPaymentId: "pay_near", amountPaise: 500, cause: "LINK_NOT_FOUND" } })).id);
    const line = { medicineId: id.medicine, qty: 1, costPaise: 1, batchNo: "N1", expiryDate: day(300) }, one = [{ description: "x", unitPaise: 100 }];
    const surgery = { theatreId: theatreA, patientId: id.patient2, procedure: "Suturing", surgeonId: T.doctor.id, start: at, end: until };
    const forms: [string, string, object][] = [
      ["POST", "/pharmacy/adjustments", { batchId: id.batch, qtyDelta: -1, reason: "DAMAGE" }], ["POST", "/pharmacy/transfers", { toBranchId: branchB, items: [{ batchId: id.batch, qty: 1 }] }],
      ["POST", "/pos/returns", { dispenseId: id.sale, items: [{ dispenseLineId: id.saleLine, qty: 1 }], reason: "Not needed", refundMethod: "CASH" }], ["POST", "/goods-receipts", { supplierId: id.supplier, poId: id.po, lines: [line] }],
      ["POST", "/invoices", { patientId: id.patient3, appointmentId: visitB, lines: [{ kind: "CONSULTATION", description: "x", unitPaise: 100 }] }], ["POST", "/invoices", { patientId: id.patient, lines: one, discountPaise: 50, discountReason: "Staff family", discountApprovalId: id.discountAsk }],
      ["POST", "/insurance/claims", { patientId: id.patient, payerId: id.payer, policyId: id.insurancePolicy, kind: "REIMBURSEMENT", invoiceId: id.invoice }], ["POST", "/insurance/claims", { patientId: id.patient2, payerId: id.payer, policyId: policyA, kind: "REIMBURSEMENT", admissionId: id.admission }],
      ["POST", "/insurance/remittances", { payerId: id.payer, reference: "UTR-NEAR", amountPaise: 10, receivedOn: today, lines: [{ claimId: id.claim, amountPaise: 1 }] }], ["POST", `/billing/unmatched/${unmatchedA}/resolve`, { action: "APPLY", invoiceId: id.invoice, note: "Theirs" }],
      ["POST", `/companies/${id.company}/receipts`, { method: "UPI", reference: "UPI-NEAR", receivedOn: today, amountPaise: 1, statementId: id.statement }],
      ["POST", "/ot/surgeries", { ...surgery, theatreId: id.theatre }], ["POST", "/ipd/admissions", { patientId: id.patient3, bedId: id.bed3, doctorId: T.doctor.id, reason: "Fever" }], ["POST", `/ipd/admissions/${admA}/transfer`, { bedId: id.bed3, reason: "Move" }],
      ["POST", `/ipd/admissions/${admA}/charges`, { items: [{ feeItemId: id.fee }], surgeryId: id.surgery }], ["POST", `/er/visits/${erA}/act`, { action: "admit", admissionId: id.admission }], ["POST", "/patients", { fullName: "Unknown Man", erVisitId: id.er }],
      ["POST", "/scan", { code: "xx", appointmentId: id.appointment }], ["PUT", `/team/${id.staff}/branches`, { branchIds: [branchB] }], ["PUT", `/doctor-profiles/${T.doctor.id}/schedule`, { branchId: branchB, slots: [] }],
    ];
    const wrong: string[] = [];
    for (const [method, url, body] of forms) { const r = await call(here, method, url, body); if (![400, 403, 404, 409].includes(r.status)) wrong.push(`${method} ${url} ${JSON.stringify(body)}: ${r.status}`); else if (r.status === 400 && r.body.issues) wrong.push(`the form itself is wrong: ${url} ${JSON.stringify(r.body.issues)}`); }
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
