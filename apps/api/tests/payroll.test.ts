import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SUGGESTED_RULES } from "@hms/billing-core";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital;
const thisMonth = day(0).slice(0, 7), monthsAgo = (n: number) => { const [y, m] = thisMonth.split("-").map(Number); return new Date(Date.UTC(y!, m! - 1 - n, 1)).toISOString().slice(0, 7); };
const last = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5)), 0)).getUTCDate();
const M = monthsAgo(3), ACCOUNT = "123456789012";
before(async () => {
  app = await makeApp();
  h = await moduleHospital(app, "payroll", { boss: "OWNER", admin: "ADMIN", accountant: "ACCOUNTANT", clerk: "ACCOUNTANT", doctor: "DOCTOR", nurse: "NURSE", nurse2: "NURSE", tech: "LAB_TECH", desk: "RECEPTIONIST" });
});
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

const id = (who: string) => h.people[who]!.id;
let no = 0;
const person = (who: string, o: object = {}) => h.ok("accountant", "PUT", `/payroll/people/${id(who)}`, { employeeNo: `E${++no}`, joinedOn: "2020-01-01", pfMember: true, epsMember: true, esiMember: false, tdsMode: "NONE", payMode: "BANK", ifsc: "ABCD0123456", bankName: "Test Bank", account: ACCOUNT, ptState: "Karnataka", ...o });
const pay = (who: string, components: Record<string, number>, effectiveFrom = "2020-01-01") => h.ok("accountant", "POST", `/payroll/people/${id(who)}/salary`, { effectiveFrom, reason: "Agreed salary", components: Object.entries(components).map(([key, rupees]) => ({ key, paise: rupees * 100 })) });
interface Line { id: string; code: string; label: string; amountPaise: number; forPeriod: string | null }
interface Slip { id: string; identityId: string; paidHalfDays: number; netPaise: number; grossPaise: number; lines: Line[]; flags: { text: string; stop?: boolean }[] }
interface Run { id: string; status: string; totals: { netPaise: number }; slips: Slip[]; changed?: boolean }
const slip = (r: Run, who: string) => r.slips.find((s) => s.identityId === id(who))!, line = (s: Slip, code: string) => s.lines.filter((l) => l.code === code).reduce((a, l) => a + l.amountPaise, 0) / 100;
const finish = async (r: Run, paidOn = day(0)) => { await h.ok("accountant", "POST", `/payroll/runs/${r.id}/check`); const v = await h.ok("boss", "GET", `/payroll/runs/${r.id}`); await h.ok("boss", "POST", `/payroll/runs/${r.id}/approve`, { netPaise: v.totals.netPaise }); return h.ok("accountant", "POST", `/payroll/runs/${r.id}/lock`, { paidOn, reference: "NEFT batch 1" }) as Promise<Run>; };

describe("who may see salaries", () => {
  it("nobody without a payroll permission, the administrator included, and nobody's account number comes back", async () => {
    await h.no(409, "NO_RULES", "accountant", "POST", "/payroll/runs", { period: M });
    await h.no(400, null, "accountant", "POST", "/payroll/rules", { effectiveFrom: "2020-01-01", rules: SUGGESTED_RULES, note: "Checked by the accountant" });
    await h.ok("accountant", "POST", "/payroll/rules", { effectiveFrom: "2020-01-01", rules: SUGGESTED_RULES, note: "Checked by the accountant", confirmed: true });
    await person("nurse"); await pay("nurse", { BASIC: 20_000, HRA: 8_000 });
    for (const who of ["admin", "doctor", "nurse", "desk"]) for (const url of ["/payroll/people", `/payroll/people/${id("nurse")}`, "/payroll/runs", "/payroll/rules"]) await h.no(403, "PERMISSION", who, "GET", url);
    for (const url of ["/payroll/people", `/payroll/people/${id("nurse")}`]) { const t = JSON.stringify(await h.ok("accountant", "GET", url)); assert.ok(!t.includes(ACCOUNT)); assert.doesNotMatch(t, /accountSealed|panSealed/); assert.match(t, /9012/); }
    const p = await h.inTenant((tx) => tx.payProfile.findFirstOrThrow({ where: { identityId: id("nurse") } })); assert.ok(p.accountSealed && !p.accountSealed.includes(ACCOUNT));
    assert.ok(!JSON.stringify(await h.inTenant((tx) => tx.auditLog.findMany({ where: { action: { startsWith: "payroll." } } }))).includes(ACCOUNT));
  });
  it("nobody enters their own pay", async () => { await h.no(403, "OWN_PAY", "accountant", "PUT", `/payroll/people/${id("accountant")}`, { employeeNo: "X", joinedOn: "2020-01-01", pfMember: false, esiMember: false, tdsMode: "NONE", payMode: "CASH" }); await h.no(403, "OWN_PAY", "accountant", "POST", `/payroll/people/${id("accountant")}/salary`, { effectiveFrom: "2020-01-01", reason: "A raise", components: [{ key: "BASIC", paise: 9_000_000 }] }); });
});

describe("a month from draft to paid", () => {
  let run: Run;
  it("counts days from joining, leaving, roster, attendance and leave", async () => {
    const days = last(M), d = (n: number) => new Date(`${M}-${String(n).padStart(2, "0")}T00:00:00Z`);
    await person("nurse2", { joinedOn: `${M}-16`, pfMember: false, epsMember: false }); await pay("nurse2", { BASIC: 30_000 }, `${M}-16`);
    await person("tech", { esiMember: true }); await pay("tech", { BASIC: 12_000, HRA: 3_000 });
    await h.inTenant(async (tx) => {
      const b = (await tx.branch.findFirstOrThrow()).id, at = d(2);
      // The nurse was rostered and absent on the 3rd, away without pay on the 5th, and on paid leave on the 6th.
      await tx.shift.createMany({ data: [2, 3].map((n) => ({ tenantId: h.T.tenantId, branchId: b, identityId: id("nurse"), date: d(n), kind: "DAY", startTime: "08:00", endTime: "14:00", createdBy: id("boss") })) });
      await tx.attendance.create({ data: { tenantId: h.T.tenantId, branchId: b, identityId: id("nurse"), date: d(2), checkInAt: at } });
      // A night that ends on the next morning is one duty, of the day it began (duty.ts), the last night of the month included.
      for (const n of [10, days]) {
        const from = new Date(d(n).getTime() + 14.5 * 3_600_000);
        await tx.shift.create({ data: { tenantId: h.T.tenantId, branchId: b, identityId: id("nurse"), date: d(n), kind: "NIGHT", startTime: "20:00", endTime: "08:00", createdBy: id("boss") } });
        await tx.attendance.create({ data: { tenantId: h.T.tenantId, branchId: b, identityId: id("nurse"), date: d(n), checkInAt: from, checkOutAt: new Date(from.getTime() + 12 * 3_600_000) } });
      }
      await tx.leaveRequest.createMany({ data: [[5, "OTHER"], [6, "CASUAL"]].map(([n, kind]) => ({ tenantId: h.T.tenantId, identityId: id("nurse"), fromDate: d(n as number), toDate: d(n as number), kind: kind as string, status: "APPROVED" })) });
    });
    run = await h.ok("accountant", "POST", "/payroll/runs", { period: M });
    const a = slip(run, "nurse"), b = slip(run, "nurse2"), t = slip(run, "tech");
    assert.equal(a.paidHalfDays / 2, days - 2); assert.equal((a as unknown as { dayCounts: { worked: number } }).dayCounts.worked, 3); assert.equal(line(a, "BASIC"), Math.round((20_000 * (days - 2)) / days)); assert.equal(b.paidHalfDays / 2, days - 15); assert.equal(line(b, "BASIC"), Math.round((30_000 * (days - 15)) / days));
    assert.deepEqual([line(t, "PF"), line(t, "ESI"), line(t, "ESI_EMPLOYER")], [1_440, 90, 390], "house rent is not part of wages, so all three are worked out on 12,000");
    for (const s of run.slips) assert.equal(s.netPaise % 100, 0);
    await h.no(409, "ALREADY_EXISTS", "clerk", "POST", "/payroll/runs", { period: M });
  });
  it("a corrected day and an extra line stay through a recalculation, and only a draft takes them", async () => {
    const s = slip(run, "nurse"); await h.no(400, null, "clerk", "PUT", `/payroll/slips/${s.id}/days`, { paidDays: 32, reason: "Typing error" }); await h.no(400, /Say why/, "clerk", "PUT", `/payroll/slips/${s.id}/days`, { paidDays: 29 });
    run = await h.ok("clerk", "PUT", `/payroll/slips/${s.id}/days`, { paidDays: last(M), reason: "Absent day was a swap" }); run = await h.ok("clerk", "POST", `/payroll/slips/${s.id}/lines`, { type: "OVERTIME", amountPaise: 150_000, reason: "Two nights" });
    run = await h.ok("accountant", "POST", `/payroll/runs/${run.id}/recalculate`); const now = slip(run, "nurse"); assert.deepEqual([line(now, "BASIC"), line(now, "HRA"), line(now, "OVERTIME"), line(now, "PF"), line(now, "PT")], [20_000, 8_000, 1_500, 2_400, M.endsWith("-02") ? 300 : 200]); assert.equal(run.changed, false);
    assert.equal(now.netPaise, now.grossPaise - now.lines.filter((l) => ["PF", "PT"].includes(l.code)).reduce((a, l) => a + l.amountPaise, 0));
  });
  it("someone who did not work on it approves it, at the figures they saw, and then it is fixed", async () => {
    await h.no(409, null, "boss", "POST", `/payroll/runs/${run.id}/approve`, { netPaise: run.totals.netPaise }); run = await h.ok("accountant", "POST", `/payroll/runs/${run.id}/check`); assert.equal(run.status, "CHECKED");
    await h.no(409, null, "clerk", "PUT", `/payroll/slips/${slip(run, "tech").id}/days`, { paidDays: 1, reason: "Late change" }); await h.no(403, "PERMISSION", "clerk", "POST", `/payroll/runs/${run.id}/approve`, { netPaise: run.totals.netPaise });
    await h.no(409, null, "accountant", "GET", `/payroll/runs/${run.id}/bank.csv`); await h.no(409, "CHANGED", "boss", "POST", `/payroll/runs/${run.id}/approve`, { netPaise: run.totals.netPaise + 1 });
    const both = await Promise.all([1, 2].map(() => h.call("boss", "POST", `/payroll/runs/${run.id}/approve`, { netPaise: run.totals.netPaise }))); assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const inApp = (fn: (tx: Parameters<Parameters<typeof appDb.$transaction>[0]>[0]) => Promise<unknown>) => appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${h.T.tenantId}, true)`; await fn(tx as never); });
    await assert.rejects(inApp((tx) => tx.payslip.updateMany({ where: { runId: run.id }, data: { netPaise: 1 } })), /payroll_is_frozen/); await assert.rejects(inApp((tx) => tx.payslipLine.deleteMany({ where: { payslipId: slip(run, "tech").id } })), /payroll_is_frozen/);
    await assert.rejects(h.inTenant((tx) => tx.payrollRun.update({ where: { id: run.id }, data: { approvedBy: id("accountant") } })), /chk/, "the database wants two people as well");
  });
  it("whoever prepared it cannot approve it, whatever their role", async () => {
    const r: Run = await h.ok("boss", "POST", "/payroll/runs", { period: monthsAgo(5) }); await h.ok("accountant", "POST", `/payroll/runs/${r.id}/check`); await h.no(403, "SECOND_PERSON", "boss", "POST", `/payroll/runs/${r.id}/approve`, { netPaise: r.totals.netPaise }); await h.ok("accountant", "POST", `/payroll/runs/${r.id}/cancel`, { reason: "Paid on paper" });
  });
  it("the bank sheet holds the whole numbers, for those who prepare payroll, fixed at approval and on the trail", async () => {
    await person("tech", { employeeNo: "E3", esiMember: true, account: "999999999999" }); await h.no(403, "PERMISSION", "admin", "GET", `/payroll/runs/${run.id}/bank.csv`);
    const r = await h.call("accountant", "GET", `/payroll/runs/${run.id}/bank.csv`); assert.equal(r.status, 200); assert.ok(r.body.includes(ACCOUNT)); assert.ok(!r.body.includes("999999999999"), "a number changed after approval does not redirect this payment"); assert.ok(r.body.includes((slip(run, "nurse").netPaise / 100).toFixed(2)));
    assert.equal(await h.inTenant((tx) => tx.auditLog.count({ where: { action: "payroll.bank_sheet" } })), 1);
    for (const f of ["statutory.csv", "register.csv"]) { const c = await h.call("accountant", "GET", `/payroll/runs/${run.id}/${f}`); assert.equal(c.status, 200); assert.ok(!c.body.includes(ACCOUNT)); }
  });
  it("each person sees their own payslip once it is paid, and nobody else's", async () => {
    assert.deepEqual(await h.ok("nurse", "GET", "/payroll/me"), []); await h.no(404, null, "nurse", "GET", `/payroll/me/${slip(run, "nurse").id}/pdf`); await h.no(400, null, "accountant", "POST", `/payroll/runs/${run.id}/lock`, { paidOn: day(1), reference: "NEFT 1" });
    await h.ok("accountant", "POST", `/payroll/runs/${run.id}/lock`, { paidOn: day(0), reference: "NEFT 1" }); await h.no(409, null, "accountant", "POST", `/payroll/runs/${run.id}/send-back`, { reason: "One more change" });
    const mine = await h.ok("nurse", "GET", "/payroll/me"); assert.equal(mine.length, 1); assert.equal(mine[0].netPaise, slip(run, "nurse").netPaise); assert.doesNotMatch(JSON.stringify(mine), /Sealed/);
    const pdf = await h.call("nurse", "GET", `/payroll/me/${mine[0].id}/pdf`); assert.equal(pdf.status, 200); assert.ok(pdf.body.startsWith("%PDF")); await h.no(404, null, "nurse", "GET", `/payroll/me/${slip(run, "tech").id}/pdf`); await h.no(403, "PERMISSION", "nurse", "GET", `/payroll/slips/${mine[0].id}/pdf`);
  });
});

describe("income tax", () => {
  it("says when earlier months of the tax year are missing, until they are entered", async () => {
    const start = Number(M.slice(5)) >= 4 ? Number(M.slice(0, 4)) : Number(M.slice(0, 4)) - 1; if (M === `${start}-04`) return; // the first month of a tax year has nothing before it
    await person("desk", { tdsMode: "ESTIMATE", pfMember: false, epsMember: false }); await pay("desk", { BASIC: 200_000 }); const cancel = async (r: Run) => h.ok("accountant", "POST", `/payroll/runs/${r.id}/cancel`, { reason: "Only a check" }), P = monthsAgo(4) >= `${start}-05` ? monthsAgo(4) : M; if (P === M) return;
    const r: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: P }); assert.ok(slip(r, "desk").flags.some((f) => /not entered, so the income tax may be too low/.test(f.text))); await cancel(r);
    await person("desk", { tdsMode: "ESTIMATE", pfMember: false, epsMember: false, earlierTaxYear: start, earlierTaxablePaise: 80_000_000, earlierTdsPaise: 0 }); const again: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: P }), s = slip(again, "desk"); assert.ok(!s.flags.some((f) => /too low/.test(f.text))); assert.ok(line(s, "TDS") > 0); await cancel(again);
    await person("desk", { tdsMode: "NONE", pfMember: false, epsMember: false, leftOn: "2020-01-31" });
  });
});

describe("later months", () => {
  it("a raise from a month already paid comes as arrears once, and not again in the month after", async () => {
    await pay("tech", { BASIC: 14_000, HRA: 3_000 }, `${M}-01`);
    const next: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: monthsAgo(2) }), s = slip(next, "tech"), back = s.lines.filter((l) => l.forPeriod === M); assert.equal(back.find((l) => l.code.includes("BASIC"))!.amountPaise, 200_000); assert.ok(back.some((l) => l.code === "PF" && l.amountPaise === 24_000)); await finish(next);
    const third: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: monthsAgo(1) }); assert.deepEqual(slip(third, "tech").lines.filter((l) => l.forPeriod === M), []);
    // Someone changes a salary while the page is open: checking shows the new figures instead of signing them off unseen.
    await pay("tech", { BASIC: 14_500, HRA: 3_000 }, `${monthsAgo(1)}-01`); const c: Run = await h.ok("accountant", "POST", `/payroll/runs/${third.id}/check`); assert.deepEqual([c.status, c.changed], ["DRAFT", true]);
    await h.ok("accountant", "POST", `/payroll/runs/${third.id}/cancel`, { reason: "Made again below" });
  });
  it("someone who leaves is settled on their own, and left out of the monthly payroll", async () => {
    const P = monthsAgo(1), mid = Math.floor(last(P) / 2); await h.no(409, null, "accountant", "POST", `/payroll/people/${id("nurse2")}/final`); await person("nurse2", { employeeNo: "E2", joinedOn: `${M}-16`, leftOn: `${P}-${mid}`, pfMember: false, epsMember: false });
    const f: Run = await h.ok("accountant", "POST", `/payroll/people/${id("nurse2")}/final`); assert.equal(f.slips.length, 1); assert.equal(line(f.slips[0]!, "BASIC"), Math.round((30_000 * mid) / last(P)));
    const g: Run = await h.ok("accountant", "POST", `/payroll/slips/${f.slips[0]!.id}/lines`, { type: "LEAVE_ENCASHMENT", amountPaise: 500_000, reason: "Five days left" }); assert.equal(line(g.slips[0]!, "LEAVE_ENCASHMENT"), 5_000); await finish(g);
    await h.no(409, "ALREADY_EXISTS", "accountant", "POST", `/payroll/people/${id("nurse2")}/final`); const m: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: P }); assert.equal(slip(m, "nurse2"), undefined); assert.ok(slip(m, "nurse"));
  });
  it("February pays the whole salary for a whole month, and the February profession tax", async () => {
    const y = Number(thisMonth.slice(0, 4)), feb = thisMonth >= `${y}-02` ? `${y}-02` : `${y - 1}-02`;
    if (await h.inTenant((tx) => tx.payrollRun.count({ where: { period: feb, status: { not: "CANCELLED" } } }))) return; // already run above, and its figures were checked there
    await pay("nurse", { BASIC: 20_000, HRA: 8_000 }, "2020-01-01"); const r: Run = await h.ok("accountant", "POST", "/payroll/runs", { period: feb }), s = slip(r, "nurse"); assert.deepEqual([s.paidHalfDays / 2, line(s, "BASIC"), line(s, "PT")], [last(feb), 20_000, 300]);
  });
  it("without the module nothing new begins and what was paid stays readable", async () => { await h.switchTo("payroll", false); await h.no(403, "DISABLED", "accountant", "POST", "/payroll/runs", { period: M }); assert.equal((await h.call("accountant", "GET", "/payroll/people")).status, 200); await h.switchTo("payroll", true); });
});
