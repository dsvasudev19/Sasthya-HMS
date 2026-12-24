// Government schemes: the hospital's own list, a sealed number, no charge for what a package covers, dates against the scheme's limits, and one file.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import PDFKit from "pdfkit";
import { PdfPack } from "../src/pdfJoin";
import { schemeSteps } from "../src/schemes";
import { admin, appDb, auth, cleanupTenant, makeApp } from "./helpers";
import { day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, branch = "", scheme = "", insurer = "", pack = "", other = "", n = 0;
const ROWS = [{ code: "ma01", name: "Made-up package one", specialty: "Surgery", ratePaise: 1_000_000 }, { code: "MA02", name: "Made-up package two", ratePaise: 500_000 }];
const pdf = (text: string) => new Promise<Buffer>((done) => { const p = new PDFKit(), b: Buffer[] = []; p.on("data", (x: Buffer) => b.push(x)); p.on("end", () => done(Buffer.concat(b))); p.text(text); p.end(); });
const upload = async (patientId: string, title: string, bytes: Buffer) => { const b = "x-s", r = await app.inject({ method: "POST", url: `/patients/${patientId}/documents`, headers: { ...auth(h.people.owner!.token), "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="kind"\r\n\r\nINSURANCE\r\n--${b}\r\ncontent-disposition: form-data; name="title"\r\n\r\n${title}\r\n--${b}\r\ncontent-disposition: form-data; name="file"; filename="a.pdf"\r\ncontent-type: application/pdf\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]) }); assert.equal(r.statusCode, 201, r.body); return r.json().id as string; };
/** A patient in a bed with a claim on the scheme, and one package on it. */
async function covered(withPackage = true) {
  const patientId = (await h.ok("owner", "POST", "/patients", { fullName: `Scheme Person ${++n}` })).id as string;
  const pol = await h.ok("desk", "POST", `/patients/${patientId}/policies`, { payerId: scheme, policyNo: `FAM-${n}`, memberId: `PMJ${1000 + n}`, validFrom: day(-100), validUntil: day(100) });
  const ward = await h.ok("owner", "POST", "/ipd/wards", { name: `S ward ${n}`, kind: "GENERAL", dailyRatePaise: 200_000, bedCount: 1 }), beds = await h.inTenant((tx) => tx.bed.findMany({ where: { wardId: ward.id } }));
  const stay = (await h.ok("owner", "POST", "/ipd/admissions", { patientId, bedId: beds[0]!.id, doctorId: h.people.doctor!.id, reason: "Planned operation" })).id as string;
  const claim = await h.ok("desk", "POST", "/insurance/claims", { patientId, payerId: scheme, policyId: pol.id, kind: "CASHLESS", preauthRequestedPaise: 1_000_000, admissionId: stay });
  if (withPackage) await h.ok("desk", "POST", `/insurance/claims/${claim.id}/packages`, { packageId: pack });
  return { patientId, policyId: pol.id as string, stay, claimId: claim.id as string };
}

before(async () => {
  app = await makeApp(); h = await moduleHospital(app, "schemes", { owner: "OWNER", desk: "INSURANCE_DESK", nurse: "NURSE", doctor: "DOCTOR", rec: "RECEPTIONIST" }); branch = (await h.inTenant((tx) => tx.branch.findFirstOrThrow())).id;
  scheme = (await h.ok("owner", "POST", "/insurance/payers", { name: "Made-up State scheme", kind: "GOVERNMENT", preauthHours: 24, submitDays: 7, creditDays: 15 })).id; insurer = (await h.ok("owner", "POST", "/insurance/payers", { name: "Made-up insurer", kind: "INSURER" })).id;
  await h.ok("owner", "PATCH", `/insurance/payers/${scheme}`, { checklist: [{ label: "Discharge summary", stage: "CLAIM", required: true }, { label: "Photo at admission", stage: "PREAUTH", required: true }] });
  assert.deepEqual(await h.ok("owner", "POST", `/insurance/payers/${scheme}/packages/import`, { rows: ROWS }), { added: 2, changed: 0, unchanged: 0, switchedOff: 0 });
  const list = await h.ok("desk", "GET", `/insurance/payers/${scheme}/packages`); pack = list.packages[0].id; other = list.packages[1].id;
});
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("the package list", () => {
  it("comes from the hospital, by code, and old claims keep their rate", async () => {
    const c = await covered();
    assert.deepEqual(await h.ok("owner", "POST", `/insurance/payers/${scheme}/packages/import`, { rows: [{ ...ROWS[0], ratePaise: 1_100_000 }], replace: true }), { added: 0, changed: 1, unchanged: 0, switchedOff: 1 });
    assert.equal((await h.ok("desk", "GET", `/insurance/claims/${c.claimId}/scheme`)).ratePaise, 1_000_000); await h.no(404, null, "desk", "POST", `/insurance/claims/${c.claimId}/packages`, { packageId: other });
    assert.deepEqual(await h.ok("owner", "POST", `/insurance/payers/${scheme}/packages/import`, { rows: ROWS }), { added: 0, changed: 2, unchanged: 0, switchedOff: 0 });
    await h.no(400, "SAME_CODE", "owner", "POST", `/insurance/payers/${scheme}/packages/import`, { rows: [ROWS[0], { ...ROWS[0], code: "MA01" }] }); await h.no(400, null, "owner", "POST", `/insurance/payers/${insurer}/packages/import`, { rows: ROWS }); await h.no(403, null, "desk", "POST", `/insurance/payers/${scheme}/packages/import`, { rows: ROWS });
  });
});

describe("the beneficiary's number", () => {
  it("is sealed, shown by its end, and each full look is on the audit trail", async () => {
    const c = await covered(), row = await h.inTenant((tx) => tx.patientPolicy.findUniqueOrThrow({ where: { id: c.policyId } }));
    assert.equal(row.memberId, `••••${1000 + n}`); assert.ok(row.beneficiarySealed && !row.beneficiarySealed.includes("PMJ"));
    const shown = JSON.stringify([await h.ok("desk", "GET", `/patients/${c.patientId}/policies`), await h.ok("desk", "GET", `/insurance/claims/${c.claimId}`)]); assert.doesNotMatch(shown, /PMJ|beneficiarySealed/);
    // The screen sends the masked number back with the rest; that changes nothing.
    await h.ok("desk", "PATCH", `/insurance/policies/${c.policyId}`, { memberId: row.memberId, holderName: "Head of family" }); assert.equal((await h.ok("desk", "GET", `/insurance/policies/${c.policyId}/beneficiary`)).beneficiaryId, `PMJ${1000 + n}`);
    assert.equal(await h.inTenant((tx) => tx.auditLog.count({ where: { action: "policy.beneficiary.view" } })), 1); await h.no(403, null, "nurse", "GET", `/insurance/policies/${c.policyId}/beneficiary`); await h.no(400, null, "desk", "PATCH", `/insurance/policies/${c.policyId}`, { memberId: "no such number!" });
    assert.doesNotMatch(JSON.stringify(await h.inTenant((tx) => tx.auditLog.findMany({ where: { entityId: c.policyId } }))), /PMJ/);
  });
});

describe("no charge for what a package covers", () => {
  it("takes no deposit and no payment, until an amount is allowed with its reason", async () => {
    const free = await covered(false); await h.ok("rec", "POST", `/patients/${free.patientId}/advances`, { amountPaise: 10_000, method: "UPI", reference: "U1" });
    const c = await covered(), deposit = (amountPaise: number) => h.call("rec", "POST", `/patients/${c.patientId}/advances`, { amountPaise, method: "UPI", reference: "U2" });
    const no = await deposit(50_000); assert.deepEqual([no.status, no.body.code], [409, "SCHEME_COVERED"]);
    await h.no(403, null, "desk", "POST", `/insurance/claims/${c.claimId}/patient-charges`, { amountPaise: 60_000, reason: "Food for a relative" }); await h.no(400, null, "owner", "POST", `/insurance/claims/${c.claimId}/patient-charges`, { amountPaise: 60_000, reason: "x" });
    await h.ok("owner", "POST", `/insurance/claims/${c.claimId}/patient-charges`, { amountPaise: 60_000, reason: "Food for a relative" });
    assert.equal((await deposit(50_000)).status, 201); assert.equal((await deposit(20_000)).status, 409, "the two together are more than was allowed");
    const s = await h.ok("desk", "GET", `/insurance/claims/${c.claimId}/scheme`); assert.deepEqual([s.covered, s.takenPaise, s.leftPaise], [true, 50_000, 10_000]);
    // Refused by the scheme: the patient pays like anybody else.
    await h.ok("desk", "POST", `/insurance/claims/${c.claimId}/act`, { action: "reject_preauth", note: "Not covered for this" }); assert.equal((await deposit(20_000)).status, 201);
  });
  it("holds at the final bill and for what the scheme did not pay", async () => {
    const c = await covered(); await h.ok("owner", "POST", `/insurance/claims/${c.claimId}/act`, { action: "approve_preauth", amountPaise: 1_000_000 });
    await h.inTenant((tx) => tx.bedStay.updateMany({ where: { admissionId: c.stay }, data: { fromAt: new Date(Date.now() - 6 * 86_400_000) } }));
    await h.ok("doctor", "POST", `/ipd/admissions/${c.stay}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Settled" } });
    // The bill is more than the package. The counter's "paid" takes nothing for the rest.
    const billed = await h.ok("rec", "POST", `/ipd/admissions/${c.stay}/bill`, { payment: { method: "UPI", reference: "P0" } }), inv = billed.invoice; assert.ok(inv.totalPaise > 1_000_000, String(inv.totalPaise)); assert.deepEqual(billed.settled, []);
    const pay = () => h.call("rec", "POST", `/invoices/${inv.id}/payments`, { amountPaise: 200_000, method: "UPI", reference: "P1" }); assert.equal((await pay()).body.code, "SCHEME_COVERED");
    await h.ok("owner", "POST", `/insurance/claims/${c.claimId}/act`, { action: "submit", missingReason: "Tested without", claimedPaise: inv.totalPaise }); await h.no(409, /has been sent/, "desk", "POST", `/insurance/claims/${c.claimId}/packages`, { packageId: other });
    await h.ok("owner", "POST", `/insurance/claims/${c.claimId}/act`, { action: "approve", amountPaise: 1_000_000, note: "Above the package" });
    const d = (await h.ok("owner", "GET", `/insurance/claims/${c.claimId}`)).deductions[0], decide = (bearer: string) => h.call("owner", "POST", `/insurance/claims/${c.claimId}/deductions/${d.id}/decide`, { bearer, reason: "Above the package rate" });
    assert.equal((await decide("PATIENT")).body.code, "SCHEME_COVERED"); assert.equal((await decide("WRITE_OFF")).status, 200);
  });
});

describe("dates and papers", () => {
  it("shows a limit only where the hospital entered one", () => {
    const at = (d: string) => new Date(`2026-03-${d}T10:00:00Z`), c = { preauthRequestedAt: at("02"), preauthDecidedAt: null, submittedAt: null, decidedAt: null, closedAt: null, status: "PREAUTH_APPROVED", kind: "CASHLESS", payer: { preauthHours: 12 as number | null, submitDays: 7 as number | null, creditDays: 15 }, admission: { admittedAt: at("01"), dischargedAt: at("05") } };
    const step = (k: string, x = c, now = at("20")) => schemeSteps(x, now).find((s) => s.key === k)!;
    assert.equal(step("PREAUTH_ASKED").late, true); assert.deepEqual([step("SENT").dueAt, step("SENT").late, step("SENT", c, at("06")).late], [at("12"), true, false]); assert.equal(step("SENT", { ...c, payer: { ...c.payer, submitDays: null } }).dueAt, null); assert.equal(step("SENT", { ...c, status: "CLOSED" }).late, false);
  });
  it("puts everything into one file in the scheme's order, and says what is missing or could not be read", async () => {
    const c = await covered(), at = `/insurance/claims/${c.claimId}`, keys = (await h.ok("desk", "GET", at)).checklist.map((x: { key: string }) => x.key);
    const add = async (title: string, bytes: Buffer, checklistKey?: string) => h.ok("desk", "POST", `${at}/documents`, { documentIds: [await upload(c.patientId, title, bytes)], checklistKey });
    await add("Loose paper", await pdf("Loose")); await add("Broken scan", Buffer.from("%PDF-1.4 cut short")); await add("Summary", await pdf("The summary"), keys[0]);
    const r = await app.inject({ method: "GET", url: `${at}/file.pdf`, headers: auth(h.people.desk!.token) }); assert.equal(r.statusCode, 200, r.body.slice(0, 300)); assert.equal(r.headers["x-papers-left-out"], "1"); assert.ok(new PdfPack().add(r.rawPayload) >= 4);
    await h.no(403, null, "nurse", "GET", `${at}/file.pdf`);
    const csv = (await h.call("desk", "GET", "/insurance/scheme-claims.csv")).body as string; assert.match(csv, /MA01/); assert.match(csv, /Photo at admission/); assert.doesNotMatch(csv, /PMJ/);
  });
});
