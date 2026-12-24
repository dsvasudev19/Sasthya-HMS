import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ACTIONS, MOVES, nextActions } from "../src/claims";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
let app: App, T: Fixture, O: Fixture;
let adm = "", rec = "", nurse = "", desk = "", other = "", north = "", northId = "";
let payer = "", scheme = "";

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.inject({ method, url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
  return { status: res.statusCode, body: String(res.headers["content-type"]).includes("json") ? res.json() : res.rawPayload, type: String(res.headers["content-type"]) };
};
const newP = async (name: string) => (await call(rec, "POST", "/patients", { fullName: name, phone: newPhone() })).body.id as string;
const bill = async (patientId: string, rs: number, payment?: object) => (await call(rec, "POST", "/invoices", { patientId, lines: [{ kind: "SERVICE", description: "Treatment", quantity: 1, unitPaise: rs * 100 }], payment })).body;
const invoice = async (id: string) => (await call(rec, "GET", `/invoices/${id}`)).body;
const day = (n: number) => new Date(Date.now() + 19_800_000 + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;
const policy = async (patientId: string, extra: object = {}) => { const r = await call(rec, "POST", `/patients/${patientId}/policies`, { payerId: payer, policyNo: `P-${++seq}`, validFrom: day(-100), validUntil: day(200), sumInsuredPaise: 50_000_000, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.id as string; };
const act = (id: string, action: string, extra: object = {}, token = rec) => call(token, "POST", `/insurance/claims/${id}/act`, { action, ...extra });
const cashless = (patientId: string, policyId: string, rs: number, extra: object = {}, token = rec) => call(token, "POST", "/insurance/claims", { patientId, payerId: payer, policyId, kind: "CASHLESS", preauthRequestedPaise: rs * 100, ...extra });
/** A claim the insurer has approved, on a bill of `rs` rupees. */
const approved = async (name: string, rs: number, approvedRs = rs, payment?: object) => {
  const pid = await newP(name), pol = await policy(pid), inv = await bill(pid, rs, payment);
  const c = (await cashless(pid, pol, rs, { invoiceId: inv.id })).body;
  await act(c.id, "approve_preauth", { amountPaise: rs * 100 });
  assert.equal((await act(c.id, "submit")).status, 200);
  const r = await act(c.id, "approve", { amountPaise: approvedRs * 100, ...(approvedRs < rs ? { note: "Not payable under the policy" } : {}) });
  assert.equal(r.body.status, "APPROVED", JSON.stringify(r.body));
  return { id: c.id as string, claimNo: c.claimNo as string, invoiceId: inv.id as string, patientId: pid };
};
const upload = async (patientId: string, title: string) => {
  const b = "x-form", pdf = `%PDF-1.4 ${title} ${Math.random()}`;
  const body = [`--${b}\r\ncontent-disposition: form-data; name="kind"\r\n\r\nINSURANCE\r\n`, `--${b}\r\ncontent-disposition: form-data; name="title"\r\n\r\n${title}\r\n`, `--${b}\r\ncontent-disposition: form-data; name="file"; filename="a.pdf"\r\ncontent-type: application/pdf\r\n\r\n${pdf}\r\n`, `--${b}--\r\n`].join("");
  const r = await app.inject({ method: "POST", url: `/patients/${patientId}/documents`, headers: { ...auth(rec), "content-type": `multipart/form-data; boundary=${b}` }, payload: body });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().id as string;
};

before(async () => {
  app = await makeApp();
  T = await makeTenant("tpa"); O = await makeTenant("tpa2");
  for (const t of [T, O]) for (const feature of ["insurance", "ipd", "multi_branch"]) await admin.tenantFeatureOverride.create({ data: { tenantId: t.tenantId, feature, enabled: true, setBy: t.doctor.id } });
  adm = await staffToken(app, (await addStaff(T, "ADMIN", "Desk Head")).phone);
  nurse = await staffToken(app, (await addStaff(T, "NURSE", "Sister")).phone);
  desk = await staffToken(app, (await addStaff(T, "INSURANCE_DESK", "TPA Clerk")).phone);
  rec = await staffToken(app, T.receptionist.phone);
  other = await staffToken(app, (await addStaff(O, "ADMIN", "Other Admin")).phone);
  payer = (await call(adm, "POST", "/insurance/payers", { name: "Sample Insurer", kind: "INSURER", creditDays: 30, queryDays: 3 })).body.id;
  scheme = (await call(adm, "POST", "/insurance/payers", { name: "State Scheme", kind: "GOVERNMENT" })).body.id;
  const br = await call(adm, "POST", "/branches", { code: "NORTH", name: "North" }); assert.equal(br.status, 201, JSON.stringify(br.body)); northId = br.body.id;
  const n = await addStaff(T, "RECEPTIONIST", "North Desk"); await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: n.id, branchId: northId } });
  north = await staffToken(app, n.phone);
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("policies and eligibility", () => {
  it("refuses an expired, not yet started or stopped policy, and one that is somebody else's", async () => {
    const pid = await newP("Expired Person"), someone = await newP("Someone Else");
    const old = await policy(pid, { validUntil: day(-1) }), early = await policy(pid, { validFrom: day(5) }), good = await policy(pid);
    const r = await cashless(pid, old, 1000);
    assert.equal(r.status, 409); assert.equal(r.body.code, "POLICY_EXPIRED");
    assert.equal((await cashless(pid, old, 1000, { overrideReason: "Insurer said it is fine" }, adm)).body.code, "POLICY_EXPIRED", "not even a manager can use an expired policy");
    assert.equal((await cashless(pid, early, 1000)).body.code, "POLICY_NOT_STARTED");
    assert.equal((await cashless(someone, good, 1000)).status, 400, "another patient's policy");
    assert.equal((await call(rec, "POST", "/insurance/claims", { patientId: pid, payerId: payer, kind: "CASHLESS", preauthRequestedPaise: 100 })).status, 400, "a claim needs a policy");
    assert.equal((await call(rec, "PATCH", `/insurance/policies/${good}`, { active: false })).status, 200);
    assert.equal((await cashless(pid, good, 1000)).body.code, "POLICY_STOPPED");
    // Renewing is a change of dates, and it is on the audit trail.
    assert.equal((await call(rec, "PATCH", `/insurance/policies/${old}`, { validFrom: day(0), validUntil: day(365) })).status, 200);
    assert.equal((await cashless(pid, old, 1000)).status, 201);
    assert.equal((await call(rec, "PATCH", `/insurance/policies/${old}`, { validFrom: day(10), validUntil: day(5) })).status, 400);
    const list = (await call(rec, "GET", `/patients/${pid}/policies`)).body;
    assert.equal(list.find((p: { id: string }) => p.id === early).state, "NOT_STARTED");
  });

  it("checks the policy on the day of admission, not the day the claim is typed", async () => {
    const pid = await newP("Admitted Earlier");
    const w = (await call(adm, "POST", "/ipd/wards", { name: "Ward A", kind: "GENERAL", dailyRatePaise: 300_000, bedCount: 4 })).body;
    const beds = (await call(rec, "GET", "/ipd/overview")).body.wards.find((x: { id: string }) => x.id === w.id).beds;
    const a = (await call(rec, "POST", "/ipd/admissions", { patientId: pid, bedId: beds[0].id, doctorId: T.doctor.id, reason: "Fracture" })).body;
    await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRaw`UPDATE hms.admissions SET admitted_at = now() - interval '4 days' WHERE id = ${a.id}::uuid`; });
    const ended = await policy(pid, { validUntil: day(-2), roomRentLimitPaise: 200_000 }), late = await policy(pid, { validFrom: day(-2) });
    assert.equal((await cashless(pid, late, 1000, { admissionId: a.id })).body.code, "POLICY_NOT_STARTED", "it started after the patient came in");
    const c = await cashless(pid, ended, 1000, { admissionId: a.id });
    assert.equal(c.status, 201, "it was running when the patient came in");
    assert.equal(c.body.serviceDate.slice(0, 10), day(-4));
    const d = (await call(rec, "GET", `/insurance/claims/${c.body.id}`)).body;
    assert.deepEqual(d.roomOverLimit, { ratePaise: 300_000, limitPaise: 200_000 }, "the desk is told the room is above the policy's limit");
    assert.equal((await act(c.body.id, "submit")).status, 409);
    await act(c.body.id, "approve_preauth", { amountPaise: 100_000 });
    const s = await act(c.body.id, "submit");
    assert.equal(s.status, 400); assert.match(s.body.error, /still admitted/);
  });

  it("asks for a manager's written reason past the sum insured, and marks the claim", async () => {
    const pid = await newP("Over Limit"), pol = await policy(pid, { sumInsuredPaise: 10_000_000 });
    assert.equal((await cashless(pid, pol, 70_000)).status, 201);
    const no = await cashless(pid, pol, 40_000);
    assert.equal(no.status, 409); assert.equal(no.body.code, "SUM_INSURED"); assert.equal(no.body.leftPaise, 3_000_000);
    assert.equal((await cashless(pid, pol, 40_000, { overrideReason: "Top-up policy applies" })).status, 409, "the front desk cannot approve it");
    assert.equal((await cashless(pid, pol, 40_000, {}, adm)).body.reasonNeeded, true);
    const yes = await cashless(pid, pol, 40_000, { overrideReason: "Top-up policy applies" }, adm);
    assert.equal(yes.status, 201); assert.equal(yes.body.overLimit, true);
    const d = (await call(rec, "GET", `/insurance/claims/${yes.body.id}`)).body;
    assert.equal(d.overrideByName, "Desk Head");
    assert.match(d.events[0].note, /Top-up policy applies/);
    const p = (await call(rec, "GET", `/patients/${pid}/policies`)).body[0];
    assert.equal(p.room.leftPaise, 0); assert.equal(p.room.heldPaise, 11_000_000);
  });

  it("two claims racing for the last of a sum insured: one is let through", async () => {
    const pid = await newP("Race Person"), pol = await policy(pid, { sumInsuredPaise: 10_000_000 });
    const r = await Promise.all([cashless(pid, pol, 60_000), cashless(pid, pol, 60_000), cashless(pid, pol, 60_000)]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
  });

  it("shares one sum insured over a family floater, and counts what was approved in this policy year only", async () => {
    const a = await newP("Floater One"), b = await newP("Floater Two");
    const f = { policyNo: "FAM-1", floater: true, sumInsuredPaise: 10_000_000 };
    const pa = await policy(a, f), pb = await policy(b, f);
    const c = (await cashless(a, pa, 80_000)).body;
    assert.equal((await cashless(b, pb, 40_000)).body.code, "SUM_INSURED", "the family has used it");
    await act(c.id, "approve_preauth", { amountPaise: 3_000_000 });
    assert.equal((await cashless(b, pb, 40_000)).status, 201, "only what was approved counts once the insurer has answered");
    const e = await act(c.id, "enhance", { amountPaise: 9_000_000, note: "Second surgery" });
    assert.equal(e.body.code, "SUM_INSURED", "asking for more is checked too");
  });

  it("keeps a record of who checked eligibility and how, and holds back a policy the payer refused", async () => {
    const pid = await newP("Checked Person"), pol = await policy(pid);
    assert.equal((await call(nurse, "POST", `/insurance/policies/${pol}/checks`, { method: "PHONE", result: "ELIGIBLE" })).status, 403);
    assert.equal((await call(desk, "POST", `/insurance/policies/${pol}/checks`, { method: "PHONE", result: "ELIGIBLE", checkedOn: day(1) })).status, 400, "not in the future");
    assert.equal((await call(desk, "POST", `/insurance/policies/${pol}/checks`, { method: "PHONE", reference: "Call 991", result: "NOT_ELIGIBLE", note: "Waiting period" })).status, 201);
    assert.equal((await cashless(pid, pol, 1000)).body.code, "NOT_ELIGIBLE");
    await call(desk, "POST", `/insurance/policies/${pol}/checks`, { method: "PORTAL", reference: "REQ-7", result: "ELIGIBLE", availablePaise: 40_000_000 });
    assert.equal((await cashless(pid, pol, 1000)).status, 201);
    const p = (await call(desk, "GET", `/patients/${pid}/policies`)).body[0];
    assert.equal(p.checks.length, 2); assert.equal(p.checks[0].by, "TPA Clerk"); assert.equal(p.checks[0].reference, "REQ-7");
    await assert.rejects(appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRaw`UPDATE hms.eligibility_checks SET result = 'ELIGIBLE'`; }), /permission denied/, "a check cannot be rewritten");
  });
});

describe("the life of a claim", () => {
  it("lists every allowed move, and refuses the rest", async () => {
    assert.deepEqual(nextActions("CLOSED"), []);
    assert.deepEqual(nextActions("SETTLED"), ["appeal"]);
    for (const a of ACTIONS) for (const [from, to] of Object.entries(MOVES[a])) assert.ok(to.length > 0 && from !== "CLOSED");
    const pid = await newP("Wrong Moves"), pol = await policy(pid), c = (await cashless(pid, pol, 1000)).body;
    for (const a of ACTIONS.filter((x) => !MOVES[x].PREAUTH_PENDING)) assert.equal((await act(c.id, a, { amountPaise: 100, note: "try it", reference: "X-1" })).status, 409, a);
    assert.equal((await act(c.id, "nonsense")).status, 400);
  });

  it("pre-auth: query, reply with papers, approval, enhancement refused and then given, and a reminder task", async () => {
    const pid = await newP("Preauth Person"), pol = await policy(pid), c = (await cashless(pid, pol, 50_000)).body;
    const paper = await upload(pid, "Lab report"), foreign = await upload(await newP("Not Theirs"), "Other paper");
    assert.equal((await act(c.id, "query")).status, 400, "a query needs its question");
    assert.equal((await act(c.id, "query", { note: "Send the MRI report" })).body.status, "PREAUTH_QUERY");
    const tasks = (await call(rec, "GET", `/tasks?patientId=${pid}`)).body;
    assert.equal(tasks.length, 1); assert.match(tasks[0].title, /Answer Sample Insurer on claim CLM-/);
    assert.equal(new Date(new Date(tasks[0].dueAt).getTime() + 19_800_000).toISOString().slice(0, 10), day(3), "the payer's own number of days");
    assert.equal((await act(c.id, "respond", { note: "Sent", documentIds: [foreign] })).status, 404, "only this patient's papers");
    assert.equal((await act(c.id, "respond", { note: "MRI report sent by email", documentIds: [paper] })).body.status, "PREAUTH_PENDING");
    assert.equal((await call(rec, "GET", `/tasks?patientId=${pid}&status=DONE`)).body.length, 1, "answering closes the reminder");
    assert.equal((await act(c.id, "approve_preauth", { amountPaise: 4_000_000, preauthNo: "AL-77" })).body.preauthNo, "AL-77");
    assert.equal((await act(c.id, "enhance", { amountPaise: 3_000_000, note: "Longer stay" })).status, 400, "an enhancement is a higher total");
    assert.equal((await act(c.id, "enhance", { amountPaise: 6_000_000, note: "Longer stay" })).body.status, "ENHANCEMENT_PENDING");
    assert.equal((await act(c.id, "reject_preauth", { note: "Not justified" })).body.status, "PREAUTH_APPROVED", "the first approval stands");
    await act(c.id, "enhance", { amountPaise: 6_000_000, note: "Surgeon's letter added" });
    assert.equal((await act(c.id, "approve_preauth", { amountPaise: 3_000_000 })).status, 400, "not below what was given");
    assert.equal((await act(c.id, "approve_preauth", { amountPaise: 5_500_000 })).body.preauthApprovedPaise, 5_500_000);
    const d = (await call(rec, "GET", `/insurance/claims/${c.id}`)).body;
    assert.equal(d.queries[0].answeredBy, "Desk tpa"); assert.equal(d.documents[0].queryId, d.queries[0].id);
    const bad = (await call(rec, "GET", `/insurance/claims/${c.id}/summary.pdf`));
    assert.match(bad.type, /pdf/);
    assert.equal(String((bad.body as Buffer).subarray(0, 5)), "%PDF-");
    assert.match((await call(rec, "GET", `/insurance/claims/${c.id}/preauth.pdf`)).type, /pdf/);
  });

  it("a refused pre-auth can be asked again or turned into a reimbursement, which the hospital is not owed", async () => {
    const pid = await newP("Refused Person"), pol = await policy(pid), inv = await bill(pid, 9000, { method: "UPI" });
    const c = (await cashless(pid, pol, 9000)).body;
    assert.equal((await act(c.id, "reject_preauth")).status, 400);
    await act(c.id, "reject_preauth", { note: "Waiting period" });
    assert.equal((await act(c.id, "retry_preauth", { amountPaise: 800_000, note: "Portability certificate added" })).body.status, "PREAUTH_PENDING");
    await act(c.id, "reject_preauth", { note: "Same reason" });
    const r = (await act(c.id, "to_reimbursement", { note: "Family will claim" })).body;
    assert.equal(r.payTo, "PATIENT"); assert.equal(r.kind, "REIMBURSEMENT");
    await act(c.id, "submit", { invoiceId: inv.id }); await act(c.id, "approve", { amountPaise: 900_000 });
    assert.equal((await call(rec, "GET", `/insurance/claims/${c.id}`)).body.outstandingPaise, 0, "the insurer owes the patient, not the hospital");
    assert.equal((await act(c.id, "settle", { amountPaise: 900_000, reference: "PATIENT-1" })).body.status, "SETTLED");
    assert.equal((await invoice(inv.id)).payments.length, 1, "nothing is posted to a bill the patient has already paid");
  });

  it("holds a claim to the payer's own checklist, unless someone says why", async () => {
    const pid = await newP("Paper Person"), pol = await policy(pid), inv = await bill(pid, 2000), doc = await upload(pid, "Discharge card");
    const saved = (await call(adm, "PATCH", `/insurance/payers/${payer}`, { checklist: [{ label: "Discharge summary", stage: "CLAIM" }, { label: "Discharge Summary", stage: "CLAIM", required: false }, { label: "Final bill", stage: "CLAIM" }] })).body.checklist;
    assert.deepEqual(saved.map((x: { key: string }) => x.key), ["discharge-summary", "discharge-summary-2", "final-bill"]);
    assert.equal((await call(rec, "PATCH", `/insurance/payers/${payer}`, { checklist: [] })).status, 403);
    const c = (await call(rec, "POST", "/insurance/claims", { patientId: pid, payerId: payer, policyId: pol, kind: "REIMBURSEMENT", invoiceId: inv.id })).body;
    assert.equal((await call(rec, "POST", `/insurance/claims/${c.id}/documents`, { documentIds: [doc], checklistKey: "nope" })).status, 400);
    assert.equal((await call(rec, "POST", `/insurance/claims/${c.id}/documents`, { documentIds: [doc], checklistKey: "discharge-summary" })).status, 201);
    const no = await act(c.id, "submit");
    assert.equal(no.body.code, "PAPERS_MISSING"); assert.deepEqual(no.body.missing, ["Final bill"]);
    assert.equal((await act(c.id, "submit", { missingReason: "Uploaded on the insurer's site" })).body.status, "SUBMITTED");
    const link = (await call(rec, "GET", `/insurance/claims/${c.id}`)).body.documents[0].id;
    assert.equal((await call(rec, "POST", `/insurance/claims/${c.id}/documents/${link}/remove`)).status, 200);
    assert.equal((await call(rec, "POST", `/insurance/claims/${c.id}/documents/${link}/remove`)).status, 404);
    await call(adm, "PATCH", `/insurance/payers/${payer}`, { checklist: [] });
  });

  it("keeps a scheme's package code on government claims only, and connects to nothing", async () => {
    const pid = await newP("Scheme Person"), pol = (await call(rec, "POST", `/patients/${pid}/policies`, { payerId: scheme, policyNo: "CARD-9" })).body.id;
    assert.equal((await cashless(pid, await policy(pid), 100, { packageCode: "PKG1" })).status, 400);
    assert.equal((await call(rec, "POST", "/insurance/claims", { patientId: pid, payerId: scheme, policyId: pol, kind: "CASHLESS", preauthRequestedPaise: 100, packageCode: "PKG1" })).body.packageCode, "PKG1");
  });
});

describe("the insurer's money", () => {
  it("two people settling the same claim: the same UTR posts once, and different ones never go past what is due", async () => {
    const c = await approved("Double Settle", 10_000);
    const same = await Promise.all([0, 1, 2].map(() => act(c.id, "settle", { amountPaise: 600_000, reference: " utr 5 " })));
    assert.deepEqual(same.map((r) => r.status), [200, 200, 200]);
    assert.equal(same.filter((r) => !r.body.duplicate).length, 1, "posted once");
    assert.equal((await act(c.id, "settle", { amountPaise: 700_000, reference: "UTR 5" })).status, 409, "the same UTR with another amount");
    const two = await Promise.all([act(c.id, "settle", { amountPaise: 400_000, reference: "UTR-6" }), act(c.id, "settle", { amountPaise: 400_000, reference: "UTR-7" }, desk)]);
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409]);
    const inv = await invoice(c.invoiceId);
    assert.equal(inv.paidPaise, 1_000_000); assert.equal(inv.status, "PAID"); assert.equal(inv.payments.length, 2);
    assert.equal((await act(c.id, "settle", { amountPaise: 600_000, reference: "UTR 5" })).body.duplicate, true, "a repeat is still harmless once settled");
  });

  it("counts deducted tax towards the bill but not as money collected, and never refunds it", async () => {
    const before = (await call(rec, "GET", "/billing/collections")).body.collectedPaise;
    const c = await approved("Tax Person", 10_000);
    const r = await act(c.id, "settle", { amountPaise: 900_000, tdsPaise: 100_000, reference: "UTR-TDS" });
    assert.equal(r.body.status, "SETTLED"); assert.equal(r.body.tdsPaise, 100_000);
    const inv = await invoice(c.invoiceId);
    assert.equal(inv.status, "PAID"); assert.equal(inv.payers.credits[0].kind, "TDS");
    assert.equal((await call(rec, "GET", "/billing/collections")).body.collectedPaise - before, 900_000);
    assert.equal((await call(adm, "POST", `/invoices/${c.invoiceId}/refunds`, { amountPaise: 950_000, method: "INSURANCE", reason: "Too much" })).status, 409);
    const back = await call(adm, "POST", `/invoices/${c.invoiceId}/refunds`, { amountPaise: 900_000, method: "INSURANCE", reason: "All the money" });
    assert.equal(back.body.status, "REFUNDED", JSON.stringify(back.body));
  });

  it("asks who bears what was not allowed: the patient, or a write-off by someone who may", async () => {
    const pid = await newP("Shortfall"), pol = await policy(pid), inv = await bill(pid, 10_000), c = (await cashless(pid, pol, 10_000, { invoiceId: inv.id })).body;
    await act(c.id, "approve_preauth", { amountPaise: 1_000_000 }); await act(c.id, "submit");
    assert.equal((await act(c.id, "approve", { amountPaise: 700_000 })).body.code, "REASON_REQUIRED");
    assert.equal((await act(c.id, "approve", { amountPaise: 700_000, reasons: [{ amountPaise: 100_000, reason: "Food" }] })).status, 400, "the reasons must add up");
    assert.equal((await act(c.id, "approve", { amountPaise: 700_000, reasons: [{ amountPaise: 100_000, reason: "Food" }, { amountPaise: 200_000, reason: "Consumables" }] })).status, 200);
    assert.equal((await act(c.id, "settle", { amountPaise: 600_000, reference: "UTR-S", closeShort: true })).status, 400, "short money needs a reason too");
    assert.equal((await act(c.id, "settle", { amountPaise: 600_000, reference: "UTR-S", closeShort: true, note: "Hospital discount" })).body.status, "SETTLED");
    let d = (await call(rec, "GET", `/insurance/claims/${c.id}`)).body;
    assert.equal(d.undecidedPaise, 400_000); assert.equal(d.stage, "decide"); assert.equal(d.disallowedPaise, 400_000);
    const by = (reason: string) => d.deductions.find((x: { reason: string }) => x.reason === reason).id;
    const decide = (token: string, id: string, body: object) => call(token, "POST", `/insurance/claims/${c.id}/deductions/${id}/decide`, body);
    assert.equal((await decide(rec, by("Food"), { bearer: "PATIENT", reason: "Not covered" })).status, 200);
    assert.equal((await decide(rec, by("Consumables"), { bearer: "WRITE_OFF", reason: "Goodwill" })).status, 403);
    const race = await Promise.all([decide(adm, by("Consumables"), { bearer: "WRITE_OFF", reason: "Goodwill" }), decide(adm, by("Consumables"), { bearer: "WRITE_OFF", reason: "Goodwill" })]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], "written off once");
    assert.equal((await decide(adm, by("Hospital discount"), { bearer: "WRITE_OFF", amountPaise: 60_000, reason: "Agreed rate" })).status, 200);
    assert.equal((await decide(adm, by("Hospital discount"), { bearer: "PATIENT", amountPaise: 50_000, reason: "Rest" })).status, 409);
    assert.equal((await decide(adm, by("Hospital discount"), { bearer: "PATIENT", reason: "Rest" })).status, 200);
    d = (await call(rec, "GET", `/insurance/claims/${c.id}`)).body;
    assert.equal(d.undecidedPaise, 0); assert.equal(d.stage, "done");
    const b = await invoice(inv.id);
    assert.equal(b.totalPaise - b.creditedPaise - b.paidPaise, 140_000, "the patient is left with food and the rest of the short payment");
    assert.equal(b.payments.reduce((a: number, p: { amountPaise: number }) => a + p.amountPaise, 0), 600_000, "only real money is a payment");
  });

  it("puts what the insurer covers but the patient has already paid into the patient's deposit", async () => {
    const c = await approved("Paid Twice", 10_000, 10_000, { method: "CASH", amountPaise: 300_000 });
    const r = await act(c.id, "settle", { amountPaise: 1_000_000, reference: "UTR-FULL" });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.advancePaise, 300_000);
    assert.equal((await invoice(c.invoiceId)).paidPaise, 1_000_000);
    assert.equal((await call(rec, "GET", `/patients/${c.patientId}/advances`)).body.availableBalancePaise, 300_000);
  });

  it("matches one payment to many claims line by line, and always shows what is unmatched", async () => {
    const a = await approved("Batch One", 5000), b = await approved("Batch Two", 3000), x = await approved("Batch Three", 1000);
    const body = { payerId: payer, reference: "NEFT-1", receivedOn: day(0), amountPaise: 750_000, tdsPaise: 50_000, lines: [{ claimId: a.id, amountPaise: 450_000, tdsPaise: 50_000 }] };
    const r = await call(desk, "POST", "/insurance/remittances", body);
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.unmatchedPaise, 300_000);
    assert.equal((await call(desk, "POST", "/insurance/remittances", { ...body, reference: "neft-1" })).body.duplicate, true);
    assert.equal((await call(desk, "POST", "/insurance/remittances", { ...body, amountPaise: 1 })).status, 409);
    const lines = (l: object[]) => call(desk, "POST", `/insurance/remittances/${r.body.id}/lines`, { lines: l });
    assert.equal((await lines([{ claimId: b.id, amountPaise: 250_000 }, { claimId: x.id, amountPaise: 100_000 }])).status, 409, "more than the payment");
    assert.equal((await call(rec, "GET", `/insurance/claims/${b.id}`)).body.settledPaise, 0, "and then none of the lines is kept");
    const race = await Promise.all([lines([{ claimId: b.id, amountPaise: 290_000, final: true, reason: "Rounding" }]), lines([{ claimId: x.id, amountPaise: 100_000 }])]);
    assert.deepEqual(race.map((z) => z.status).sort(), [200, 409], "two people cannot match the same money");
    const d = (await call(desk, "GET", `/insurance/remittances/${r.body.id}`)).body;
    assert.equal(d.unmatchedPaise, d.amountPaise - d.lines.reduce((s: number, l: { amountPaise: number }) => s + l.amountPaise, 0));
    assert.equal((await call(desk, "GET", "/insurance/remittances?open=true")).body.length, 1);
    assert.ok((await call(adm, "GET", "/insurance/summary")).body.unmatchedPaise > 0);
    const wrong = (await call(adm, "POST", "/insurance/payers", { name: "Another Payer", kind: "TPA" })).body.id;
    assert.equal((await call(desk, "POST", "/insurance/remittances", { payerId: wrong, reference: "NEFT-2", receivedOn: day(0), amountPaise: 100_000, lines: [{ claimId: x.id, amountPaise: 1000 }] })).status, 400, "a claim with another payer");
  });

  it("a rejected claim is sent again, and a short one appealed, each round with its own outcome", async () => {
    const pid = await newP("Appeal Person"), pol = await policy(pid), inv = await bill(pid, 10_000), c = (await cashless(pid, pol, 10_000, { invoiceId: inv.id })).body;
    await act(c.id, "approve_preauth", { amountPaise: 1_000_000 }); await act(c.id, "submit");
    assert.equal((await act(c.id, "reject")).status, 400, "a rejection needs its reason");
    await act(c.id, "reject", { note: "Late submission" });
    assert.equal((await act(c.id, "resubmit", { note: "Delay explained" })).body.status, "SUBMITTED");
    await act(c.id, "approve", { amountPaise: 600_000, note: "Room rent cap" });
    await act(c.id, "settle", { amountPaise: 600_000, reference: "UTR-A" });
    assert.equal((await act(c.id, "appeal", { amountPaise: 500_000, note: "Cap misread" })).status, 400, "not more than was refused");
    assert.equal((await act(c.id, "appeal", { amountPaise: 400_000, note: "Cap misread" })).body.status, "APPEAL");
    assert.equal((await act(c.id, "appeal_allow", { amountPaise: 450_000 })).status, 400);
    assert.equal((await act(c.id, "appeal_allow", { amountPaise: 250_000 })).body.approvedPaise, 850_000);
    assert.equal((await act(c.id, "settle", { amountPaise: 250_000, reference: "UTR-B" })).body.status, "SETTLED");
    assert.equal((await act(c.id, "appeal", { note: "One more try" })).body.status, "APPEAL");
    assert.equal((await act(c.id, "appeal_refuse", { note: "Final" })).body.status, "SETTLED", "back to where it was");
    const d = (await call(rec, "GET", `/insurance/claims/${c.id}`)).body;
    assert.deepEqual(d.appeals.map((a: { kind: string; outcome: string }) => [a.kind, a.outcome]), [["RESUBMISSION", "PARTLY"], ["APPEAL", "PARTLY"], ["APPEAL", "REFUSED"]]);
    assert.equal(d.disallowedPaise, 150_000); assert.equal(d.undecidedPaise, 150_000);
    assert.equal(d.deductions.reduce((s: number, x: { amountPaise: number; recoveredPaise: number }) => s + x.amountPaise - x.recoveredPaise, 0), d.disallowedPaise);
  });

  it("will not let a bill be voided while a claim rests on it", async () => {
    const pid = await newP("Void Person"), pol = await policy(pid), inv = await bill(pid, 500), c = (await cashless(pid, pol, 500, { invoiceId: inv.id })).body;
    assert.match((await call(adm, "POST", `/invoices/${inv.id}/void`)).body.error, /on claim CLM-/);
    assert.equal((await act(c.id, "close")).status, 400);
    assert.equal((await act(c.id, "close", { note: "Patient will pay" })).body.status, "CLOSED");
    assert.equal((await call(adm, "POST", `/invoices/${inv.id}/void`)).body.status, "VOID");
  });

  it("sorts claims by what the desk has to do next, and measures each payer", async () => {
    const s = (await call(adm, "GET", "/insurance/summary")).body;
    const total = Object.values(s.stages as Record<string, number>).reduce((a, b) => a + b, 0);
    let listed = 0;
    for (const st of ["preauth", "queries", "admitted", "to_submit", "with_payer", "money", "decide", "done"]) { const l = (await call(rec, "GET", `/insurance/claims?stage=${st}`)).body; assert.equal(l.length, s.stages[st] ?? 0, st); listed += l.length; }
    assert.equal(listed, total, "every claim is on exactly one list");
    const p = s.payers.find((x: { id: string }) => x.id === payer);
    assert.equal(p.ageing.d30 + p.ageing.d60 + p.ageing.d90 + p.ageing.older, p.receivablePaise);
    assert.ok(p.avgPreauthHours !== null && p.avgDaysToDecide !== null);
  });

  it("reminds about a query past its date", async () => {
    const pid = await newP("Late Query"), pol = await policy(pid), c = (await cashless(pid, pol, 100)).body;
    await act(c.id, "query", { note: "Send the ID proof", dueOn: day(-1) });
    assert.ok((await call(rec, "GET", "/inbox")).body.alerts.some((a: { key: string }) => a.key === "claim-queries"));
    assert.ok((await call(adm, "GET", "/tasks/suggestions")).body.some((a: { kind: string }) => a.kind === "CLAIM_QUERY"));
    assert.ok(!(await call(nurse, "GET", "/inbox")).body.alerts.some((a: { key: string }) => a.key === "claim-queries"));
  });
});

describe("who can see and do what", () => {
  it("keeps claims and payments inside the hospital and the branch", async () => {
    const c = await approved("Private Claim", 1000);
    for (const t of [other, north]) {
      assert.equal((await call(t, "GET", `/insurance/claims/${c.id}`)).status, 404);
      assert.equal((await act(c.id, "settle", { amountPaise: 100, reference: "STEAL" }, t)).status, 404);
      assert.ok(!(await call(t, "GET", "/insurance/claims")).body.some((x: { id: string }) => x.id === c.id));
    }
    const theirs = (await call(other, "POST", "/insurance/payers", { name: "Their Payer", kind: "INSURER" })).body.id;
    const pid = await newP("Cross Payer");
    assert.equal((await call(rec, "POST", `/patients/${pid}/policies`, { payerId: theirs, policyNo: "Z-1" })).status, 404);
    assert.equal((await call(other, "GET", `/patients/${pid}/policies`)).body.length, 0);
    assert.equal((await call(north, "POST", "/insurance/remittances", { payerId: payer, reference: "NORTH-1", receivedOn: day(0), amountPaise: 1000, lines: [{ claimId: c.id, amountPaise: 1000 }] })).status, 404, "another branch's claim");
  });
  it("asks for the right permission on each step", async () => {
    const c = await approved("Permission Claim", 1000);
    assert.equal((await call(nurse, "GET", "/insurance/claims")).status, 403);
    assert.equal((await act(c.id, "settle", { amountPaise: 100, reference: "N-1" }, nurse)).status, 403);
    assert.equal((await call(desk, "POST", "/insurance/payers", { name: "Nope", kind: "TPA" })).status, 403);
    assert.equal((await act(c.id, "settle", { amountPaise: 100_000, reference: "DESK-1" }, desk)).status, 200);
    assert.equal((await call(desk, "POST", "/invoices", { patientId: c.patientId, lines: [{ description: "x", unitPaise: 1 }] })).status, 403, "the insurance desk does not raise bills");
  });
});
