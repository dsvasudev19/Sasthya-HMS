import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { doctorStatement } from "../src/payouts";
import { addStaff, admin, appDb, staffToken } from "./helpers";
import { hospital, inDays, type Hospital, type Res } from "./moneyKit";

/** Limits that must hold whichever way the step is taken, and working days that do not end at midnight. */
let h: Hospital;
const DAY = 86_400_000;
const istToday = () => new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
const as = async (role: string, name: string) => { const p = await addStaff(h.T, role, name); return { id: p.id, token: await staffToken(h.app, p.phone) }; };
before(async () => { h = await hospital("limits"); });
after(async () => { await h.done(); });

describe("a limit on write-offs", () => {
  it("also holds when the whole amount is written off without typing it", async () => {
    await h.ok(h.call(h.owner, "POST", "/policies", { name: "Large write-offs", permission: "insurance:writeoff", appliesToRoles: ["ADMIN"], conditions: [{ attr: "amountPaise", op: "gt", value: 100_000 }], message: "Ask the owner to write this off" }));
    const p = await h.patient("Short Paid"), inv = await h.bill(p.id, 5_000);
    const payer = await h.ok(h.call(h.adm, "POST", "/insurance/payers", { name: "Limit Insurer", kind: "INSURER" }));
    const pol = await h.ok(h.call(h.rec, "POST", `/patients/${p.id}/policies`, { payerId: payer.id, policyNo: "L-1", validFrom: inDays(-100), validUntil: inDays(200), sumInsuredPaise: 50_000_000 }));
    const c = await h.ok(h.call(h.rec, "POST", "/insurance/claims", { patientId: p.id, payerId: payer.id, policyId: pol.id, kind: "CASHLESS", preauthRequestedPaise: 500_000, invoiceId: inv.id }));
    const act = (body: object) => h.ok(h.call(h.adm, "POST", `/insurance/claims/${c.id}/act`, body), 200);
    await act({ action: "approve_preauth", amountPaise: 500_000 }); await act({ action: "submit" }); await act({ action: "approve", amountPaise: 200_000, note: "Room rent above the limit" });
    const d = (await h.call(h.adm, "GET", `/insurance/claims/${c.id}`)).body.deductions[0];
    const off = (token: string, body: object = {}) => h.call(token, "POST", `/insurance/claims/${c.id}/deductions/${d.id}/decide`, { bearer: "WRITE_OFF", reason: "Not worth chasing", ...body });
    assert.equal((await off(h.adm, { amountPaise: 300_000 })).status, 403);
    assert.equal((await off(h.adm)).status, 403);
    assert.equal((await off(h.adm, { amountPaise: 50_000 })).status, 200);
    assert.equal((await off(h.owner)).status, 200);
  });
});

describe("exceptions to a role", () => {
  it("cannot be lifted by the person they are for, nor by someone without the permission", async () => {
    await admin.tenantRole.create({ data: { tenantId: h.T.tenantId, key: "HR_HEAD", name: "HR head", permissions: ["team:manage", "roles:manage", "billing:refund"] } });
    const [a, b] = [await as("HR_HEAD", "First Head"), await as("HR_HEAD", "Second Head")];
    const stop = async (id: string) => (await h.ok(h.call(h.owner, "POST", `/team/${id}/overrides`, { permission: "billing:refund", effect: "REVOKE", reason: "Under review" }))).id as string;
    const [forA, forB] = [await stop(a.id), await stop(b.id)];
    assert.equal((await h.app.inject({ method: "DELETE", url: `/team/${a.id}/overrides/${forA}`, headers: { authorization: `Bearer ${a.token}` } })).statusCode, 409);
    assert.equal((await h.app.inject({ method: "DELETE", url: `/team/${b.id}/overrides/${forB}`, headers: { authorization: `Bearer ${a.token}` } })).statusCode, 403);
    assert.equal((await h.app.inject({ method: "DELETE", url: `/team/${a.id}/overrides/${forA}`, headers: { authorization: `Bearer ${h.owner}` } })).statusCode, 200);
  });
});

describe("where somebody works", () => {
  it("when their only branch closes they work nowhere, until an admin gives them another", async () => {
    const far = await h.ok(h.call(h.owner, "POST", "/branches", { code: "SHUT", name: "Closing branch" })), n = await as("NURSE", "Far Nurse");
    await h.ok(h.call(h.owner, "PUT", `/team/${n.id}/branches`, { branchIds: [far.id] }), 200);
    assert.equal((await h.call(n.token, "GET", "/branches")).body.active, far.id);
    await h.ok(h.call(h.owner, "PATCH", `/branches/${far.id}`, { active: false }), 200);
    assert.equal((await h.call(n.token, "GET", "/appointments")).status, 403);
    await h.ok(h.call(h.owner, "PUT", `/team/${n.id}/branches`, { branchIds: [] }), 200);
    assert.equal((await h.call(n.token, "GET", "/appointments")).status, 200);
  });
  it("taking the last branch away is giving the main one, so it needs someone who works there", async () => {
    await admin.tenantRole.create({ data: { tenantId: h.T.tenantId, key: "FAR_LEAD", name: "Far lead", permissions: ["team:manage", "patients:read"] } });
    const far = await h.ok(h.call(h.owner, "POST", "/branches", { code: "FARL", name: "Lead branch" })), lead = await as("FAR_LEAD", "Far Lead"), n = await as("NURSE", "Their Nurse");
    for (const x of [lead, n]) await h.ok(h.call(h.owner, "PUT", `/team/${x.id}/branches`, { branchIds: [far.id] }), 200);
    assert.equal((await h.call(lead.token, "PUT", `/team/${lead.id}/branches`, { branchIds: [] })).status, 403);
    assert.equal((await h.call(lead.token, "PUT", `/team/${n.id}/branches`, { branchIds: [] })).status, 403);
  });
  it("two owners taking each other off at once leave one", async () => {
    const other = await as("OWNER", "Second Owner"), third = h.users.owner;
    const r = await Promise.all([h.call(h.owner, "PUT", `/team/${other.id}/roles`, { roles: ["NURSE"] }), h.call(other.token, "PUT", `/team/${third}/roles`, { roles: ["NURSE"] })]);
    assert.ok(r.every((x) => x.status < 500), JSON.stringify(r.map((x) => x.body)));
    assert.ok((await admin.tenantMembership.count({ where: { tenantId: h.T.tenantId, role: "OWNER" } })) >= 1);
    // As it was, for whatever runs next.
    await admin.tenantMembership.deleteMany({ where: { tenantId: h.T.tenantId, identityId: { in: [other.id, third] } } });
    await admin.tenantMembership.create({ data: { tenantId: h.T.tenantId, identityId: third, role: "OWNER" } });
  });
});

describe("a list of medicines", () => {
  it("counts only what was kept, and says what is wrong in plain words", async () => {
    const row = (name: string, days: number) => ({ name, pricePaise: 100, batchNo: "IMP1", expiryDate: inDays(days), qty: 5, costPaise: 50 });
    const r = await h.ok(h.call(h.owner, "POST", "/medicines/import", { dryRun: false, rows: [row("Listed Once", 300), row("Listed Once", 200), { name: "Plain One", pricePaise: 100 }] }), 200);
    assert.deepEqual([r.created, r.updated, r.stockAdded, r.errors.length], [2, 0, 1, 1]);
    assert.match(r.errors[0].message, /different expiry date/);
  });
});

describe("the theatre", () => {
  it("an operation completed twice at once is charged once", async () => {
    const p = await h.patient("Day Care"), at = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const t = await h.ok(h.call(h.adm, "POST", "/ot/theatres", { name: "OT 1" }));
    const s = await h.ok(h.call(h.adm, "POST", "/ot/surgeries", { theatreId: t.id, patientId: p.id, procedure: "Cataract", surgeonId: h.T.doctor.id, start: at(1), end: at(2) }));
    await h.ok(h.call(h.adm, "POST", `/ot/surgeries/${s.id}/act`, { action: "start", checklistReason: "Emergency" }), 200);
    const started: Promise<Res>[] = [], body = { action: "complete", outcome: "Uneventful", charges: [{ description: "Surgeon's fee", unitPaise: 500_000, quantity: 1 }] };
    await admin.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`;
      await tx.$queryRaw`SELECT id FROM hms.surgeries WHERE id = ${s.id}::uuid FOR UPDATE`;
      for (const token of [h.adm, h.owner]) { started.push(h.call(token, "POST", `/ot/surgeries/${s.id}/act`, body)); await new Promise((r) => setTimeout(r, 350)); }
    }, { timeout: 20_000 });
    assert.deepEqual((await Promise.all(started)).map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual((await h.raw((tx) => tx.invoice.findMany({ where: { patientId: p.id } }))).map((i) => i.totalPaise), [500_000]);
  });
});

describe("attendance", () => {
  const line = (identityId: string, date: string, checkInAt: Date) => h.raw(async (tx) => tx.attendance.create({ data: { tenantId: h.T.tenantId, branchId: (await tx.branch.findFirstOrThrow()).id, identityId, date: new Date(date), checkInAt } }));
  const yesterday = () => new Date(Date.now() + 19_800_000 - DAY).toISOString().slice(0, 10);
  it("signing out in the morning ends the night shift that began the evening before", async () => {
    const n = await as("NURSE", "Night Nurse");
    // Signed in ten hours ago, on what was yesterday's date.
    await line(n.id, yesterday(), new Date(Date.now() - 10 * 3_600_000));
    assert.equal((await h.call(n.token, "GET", "/attendance/me")).body.checkedIn, true);
    assert.equal((await h.call(n.token, "POST", "/attendance/punch")).body.checkedIn, false);
    const rows = await h.raw((tx) => tx.attendance.findMany({ where: { identityId: n.id } }));
    assert.equal(rows.length, 1); assert.ok(rows[0]!.checkOutAt);
    assert.equal((await h.call(n.token, "POST", "/attendance/punch")).body.checkedIn, true, "the next evening is a new line");
  });
  it("a day someone forgot to sign out of is left alone", async () => {
    const n = await as("NURSE", "Day Nurse");
    await line(n.id, yesterday(), new Date(Date.now() - 23 * 3_600_000));
    assert.equal((await h.call(n.token, "POST", "/attendance/punch")).body.checkedIn, true);
    assert.equal((await h.raw((tx) => tx.attendance.findMany({ where: { identityId: n.id, date: new Date(istToday()) } }))).length, 1);
  });
});

describe("a doctor's share", () => {
  const month = (back: number) => { const d = new Date(Date.now() + 19_800_000); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 7); };
  const [older, middle, last] = [month(3), month(2), month(1)] as [string, string, string];
  /** A consultation of ₹600 paid in one month, and given back in another when asked. */
  const visit = async (paidIn: string, refundedIn?: string) => {
    const p = await h.patient(`Share ${paidIn}`), d = h.T.doctor.id;
    const a = await h.ok(h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: d, scheduledAt: new Date(Date.now() + 60_000).toISOString() }));
    const inv = (await h.ok(h.call(h.rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" }), 200)).invoice;
    await h.ok(h.call(h.rec, "POST", `/invoices/${inv.id}/payments`, { method: "CASH", amountPaise: 60_000 }));
    if (refundedIn) await h.ok(h.call(h.adm, "POST", `/invoices/${inv.id}/refunds`, { amountPaise: 60_000, method: "CASH", reason: "Not seen" }));
    await h.raw(async (tx) => {
      await tx.payment.updateMany({ where: { invoiceId: inv.id }, data: { businessDate: new Date(`${paidIn}-05`) } });
      if (refundedIn) await tx.refund.updateMany({ where: { invoiceId: inv.id }, data: { businessDate: new Date(`${refundedIn}-10`) } });
    });
  };
  const approve = (period: string) => h.call(h.owner, "POST", "/payouts/approve", { period, doctorId: h.T.doctor.id });
  const shown = async (period: string) => (await h.call(h.owner, "GET", `/payouts/statement?period=${period}`)).body.doctors.find((x: { doctorId: string }) => x.doctorId === h.T.doctor.id);
  before(async () => {
    await h.ok(h.call(h.owner, "PUT", "/payouts/shares", { doctorId: h.T.doctor.id, source: "CONSULTATION", percent: 50, effectiveFrom: "2020-01-01" }), 200);
    await h.raw((tx) => tx.feeItem.updateMany({ where: { code: "CONSULT_IN_PERSON" }, data: { pricePaise: 60_000 } }));
    // Earned long ago, given back in the oldest of the three months. Then one visit in the middle month and two in the last one.
    await visit(month(5), older); await visit(month(5), older); await visit(middle); await visit(last); await visit(last);
  });
  it("shows a month in which money was only given back, below zero", async () => {
    const s = (await doctorStatement(appDb, h.T.tenantId, older)).find((x) => x.doctorId === h.T.doctor.id);
    assert.equal(s?.sharePaise, -60_000);
    assert.deepEqual(await shown(older).then((x) => [x.broughtPaise, x.payablePaise, x.carryPaise]), [0, 0, -60_000]);
  });
  it("takes a month below zero off the next one, and never pays less than nothing", async () => {
    const early = await approve(middle);
    assert.equal(early.status, 409, JSON.stringify(early.body)); assert.equal(early.body.code, "EARLIER_MONTH"); assert.match(early.body.error, /Approve that month first/);
    const a = await h.ok(approve(older));
    assert.deepEqual([a.sharePaise, a.broughtPaise, a.carryPaise, a.status], [0, 0, -60_000, "CARRIED"]);
    assert.match((await h.call(h.owner, "POST", `/payouts/${a.id}/pay`, { reference: "UTR-0" })).body.error, /nothing to pay/);
    // 30,000 earned in the middle month against 60,000: half of it is worked off, and the rest goes on.
    assert.deepEqual(await shown(middle).then((x) => [x.sharePaise, x.broughtPaise, x.payablePaise, x.carryPaise]), [30_000, -60_000, 0, -30_000]);
    const two = await Promise.all([approve(middle), approve(middle)]);
    assert.deepEqual(two.map((x) => x.status).sort(), [201, 409]);
    const c = await h.ok(approve(last));
    assert.deepEqual([c.sharePaise, c.broughtPaise, c.carryPaise, c.status], [30_000, -30_000, 0, "APPROVED"]);
    assert.equal((await shown(older)).payout.carriedTo, middle); assert.equal((await shown(middle)).payout.carriedTo, last);
    await h.ok(h.call(h.owner, "POST", `/payouts/${c.id}/pay`, { reference: "UTR-1" }), 200);
    assert.match((await h.call(h.owner, "POST", `/payouts/${c.id}/pay`, { reference: "UTR-0" })).body.error, /Already paid/);
  });
});

describe("a doctor whose access is paused", () => {
  it("is neither offered nor accepted for visits, admissions, emergency or theatre, until they are back", async () => {
    const d = await as("DOCTOR", "Dr On Leave"), p = await h.patient("Wants A Doctor");
    const pause = (paused: boolean) => h.ok(h.call(h.adm, "PUT", `/team/${d.id}/paused`, { paused, reason: "On long leave" }), 200);
    const offered = async () => (await h.call(h.rec, "GET", "/doctors")).body.some((x: { id: string }) => x.id === d.id);
    const ward = await h.ok(h.call(h.adm, "POST", "/ipd/wards", { name: "Pause ward", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 1 }));
    const bed = await h.raw((tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward.id } }));
    const er = await h.ok(h.call(h.adm, "POST", "/er/visits", { patientLabel: "Unknown man", triage: 3, complaint: "Pain" }));
    const theatre = await h.ok(h.call(h.adm, "POST", "/ot/theatres", { name: "Pause theatre" }));
    const at = new Date(Date.now() + 2 * DAY).toISOString(), end = new Date(Date.now() + 2 * DAY + 3_600_000).toISOString();
    const visit = () => h.call(h.rec, "POST", "/appointments", { patientId: p.id, doctorId: d.id, scheduledAt: at });
    const admit = () => h.call(h.adm, "POST", "/ipd/admissions", { patientId: p.id, doctorId: d.id, bedId: bed.id, reason: "Observation" });
    const assign = () => h.call(h.adm, "PATCH", `/er/visits/${er.id}`, { doctorId: d.id });
    const operate = (surgeonId: string, anaesthetistId?: string) => h.call(h.adm, "POST", "/ot/surgeries", { patientId: p.id, procedure: "Hernia repair", surgeonId, anaesthetistId, theatreId: theatre.id, start: at, end });
    assert.equal(await offered(), true);
    await pause(true);
    assert.equal(await offered(), false);
    for (const r of [await visit(), await admit(), await assign(), await operate(d.id), await operate(h.T.doctor.id, d.id)]) assert.ok([400, 404, 409, 422].includes(r.status) && /doctor/i.test(r.body.error), JSON.stringify(r));
    await pause(false);
    assert.equal(await offered(), true);
    for (const r of [await visit(), await admit(), await assign(), await operate(h.T.doctor.id, d.id)]) assert.ok(r.status < 300, JSON.stringify(r));
  });
});
