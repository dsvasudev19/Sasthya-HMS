import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { stageOf, undecided } from "../src/claims";
import { hashPassword } from "@hms/auth";
import { admin, auth, cleanupIdentities, newPhone, PASSWORD } from "./helpers";
import { hospital, type Hospital } from "./moneyKit";

/** Lists and totals that grow with every year of use: they stay short, say how to get the rest, and add up to the same as going through every row. */
let h: Hospital;
const DAY = 86_400_000, ago = (d: number) => new Date(Date.now() - d * DAY);
before(async () => { h = await hospital("longlists"); });
after(async () => { await h.done(); });

describe("the prescriptions waiting at the counter", () => {
  it("come in the order they were written, the newest page first, with the allergies and reasons of each", async () => {
    const people = await Promise.all(["Asha Kiran", "Bina Kiran", "Chetan Rao"].map((n) => h.patient(n)));
    const branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow({}))).id, rx = people.map((p, i) => ({ id: randomUUID(), p, at: new Date(Date.now() - (30 - i * 10) * 60_000) }));
    await h.raw(async (tx) => {
      for (const [i, r] of rx.entries()) {
        const a = await tx.appointment.create({ data: { tenantId: h.T.tenantId, branchId, patientId: r.p.id, doctorId: h.T.doctor.id, scheduledAt: r.at, status: "COMPLETED" } });
        await tx.consultation.create({ data: { id: r.id, tenantId: h.T.tenantId, appointmentId: a.id, patientId: r.p.id, doctorId: h.T.doctor.id, completedAt: r.at, rxNo: `RX-T-${i}`, items: { create: [{ name: "Paracetamol" }] } } as never });
      }
      await tx.patient.update({ where: { id: people[1]!.id }, data: { allergies: ["Penicillin"], allergyStatus: "RECORDED" } });
      await tx.safetyOverride.create({ data: { tenantId: h.T.tenantId, stage: "PRESCRIBE", consultationId: rx[1]!.id, patientId: people[1]!.id, alertKey: "k", kind: "ALLERGY", detail: "Penicillin", level: "STOP", title: "Allergy", reason: "Tolerated before", createdBy: h.T.doctor.id } as never });
    });
    const list = async (q = "") => (await h.ok(h.call(h.pharm, "GET", `/pharmacy/prescriptions${q}`), 200)) as { rxNo: string; completedAt: string; allergy: { allergies: { text: string }[] }; prescriber: { reason: string }[] }[];
    const all = await list(); assert.deepEqual(all.map((r) => r.rxNo), ["RX-T-0", "RX-T-1", "RX-T-2"]);
    assert.deepEqual(all.map((r) => r.allergy.allergies.map((a) => a.text)), [[], ["Penicillin"], []]); assert.deepEqual(all.map((r) => r.prescriber.map((p) => p.reason)), [[], ["Tolerated before"], []]);
    const last = await list("?limit=1"); assert.deepEqual(last.map((r) => r.rxNo), ["RX-T-2"], "whoever just left the doctor is on the list");
    assert.deepEqual((await list(`?limit=5&before=${encodeURIComponent(last[0]!.completedAt)}`)).map((r) => r.rxNo), ["RX-T-0", "RX-T-1"]);
    assert.deepEqual((await list("?q=kiran")).map((r) => r.rxNo), ["RX-T-0", "RX-T-1"]); assert.deepEqual((await list("?q=rx-t-2")).map((r) => r.rxNo), ["RX-T-2"]);
  });
});

describe("the insurance summary", () => {
  it("is the same whether a claim is over or still running", async () => {
    const p = await h.patient("Insured Person"), branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow({}))).id;
    const payers = await Promise.all(["Alpha Life", "Beta General"].map((name) => h.ok(h.call(h.adm, "POST", "/insurance/payers", { name, kind: "INSURER" }))));
    const S = ["DRAFT", "PREAUTH_APPROVED", "SUBMITTED", "QUERY", "APPROVED", "SETTLED", "CLOSED", "REJECTED", "PREAUTH_REJECTED"];
    let seed = 7; const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    await h.raw(async (tx) => {
      for (let i = 0; i < 90; i++) {
        const status = S[i % S.length]!, approvedPaise = 10_000 + r(50_000), sent = ["DRAFT", "PREAUTH_APPROVED", "PREAUTH_REJECTED"].includes(status) ? null : ago(200 - r(150));
        const c = await tx.claim.create({ data: { tenantId: h.T.tenantId, branchId, patientId: p.id, payerId: payers[i % 2].id, claimNo: `C-${i}`, kind: "CASHLESS", status, createdBy: h.users.adm, payTo: i % 7 ? "HOSPITAL" : "PATIENT", billedPaise: i % 5 ? 90_000 : 0, preauthRequestedPaise: 70_000, approvedPaise, settledPaise: status === "SETTLED" ? approvedPaise - 500 : 0, tdsPaise: status === "SETTLED" ? 500 : 0, disallowedPaise: r(9_000), claimedPaise: 90_000,
          submittedAt: sent, decidedAt: sent && i % 3 ? new Date(sent.getTime() + r(20) * DAY / 2) : null, closedAt: sent && ["SETTLED", "CLOSED"].includes(status) ? new Date(sent.getTime() + (20 + r(20)) * DAY) : null, preauthRequestedAt: ago(210), preauthDecidedAt: i % 4 ? new Date(ago(210).getTime() + r(48) * 3_600_000) : null } });
        if (i % 4 === 0) await tx.claimDeduction.create({ data: { tenantId: h.T.tenantId, claimId: c.id, kind: "DISALLOWED", amountPaise: 5_000, reason: "Not covered", patientPaise: i % 8 ? 5_000 : 0, createdBy: h.users.adm } });
        if (status === "CLOSED" && i % 2) await tx.claimQuery.create({ data: { tenantId: h.T.tenantId, claimId: c.id, stage: "CLAIM", question: "Bills?", dueOn: ago(3), raisedBy: h.users.adm } as never });
      }
    });
    const got = await h.ok(h.call(h.adm, "GET", "/insurance/summary"), 200);
    // The long way: every claim, one by one.
    const all = await h.raw((tx) => tx.claim.findMany({ include: { deductions: true, queries: { where: { answeredAt: null } }, admission: true } }));
    const one = (v: number) => Math.round(v * 10) / 10, avg = (v: (number | null)[]) => { const x = v.filter((n): n is number => n !== null); return x.length ? one(x.reduce((a, b) => a + b, 0) / x.length) : null; }, days = (a: Date | null, b: Date | null) => (a && b ? (b.getTime() - a.getTime()) / DAY : null);
    const open = (c: (typeof all)[number]) => (c.payTo === "HOSPITAL" ? c.deductions.reduce((a, d) => a + undecided(d), 0) : 0);
    const stages: Record<string, number> = {}, status: Record<string, { count: number; paise: number }> = {};
    for (const c of all) { const s = stageOf({ ...c, toDecide: open(c) > 0 }); stages[s] = (stages[s] ?? 0) + 1; const e = (status[c.status] ??= { count: 0, paise: 0 }); e.count++; e.paise += c.status === "APPROVED" ? (c.payTo === "HOSPITAL" ? c.approvedPaise : 0) : c.billedPaise || c.preauthRequestedPaise; }
    assert.deepEqual(got.stages, stages); assert.deepEqual(got.byStatus, status);
    const sum = (f: (c: (typeof all)[number]) => number, of = all) => of.reduce((a, c) => a + f(c), 0);
    assert.deepEqual([got.settledPaise, got.tdsPaise, got.disallowedPaise, got.undecidedPaise, got.overdueQueries], [sum((c) => c.settledPaise), sum((c) => c.tdsPaise), sum((c) => c.disallowedPaise), sum(open), all.filter((c) => c.queries.length).length]);
    for (const p of got.payers) {
      const mine = all.filter((c) => c.payerId === p.id), decided = mine.filter((c) => c.decidedAt).length, rejected = mine.filter((c) => c.status === "REJECTED").length;
      assert.deepEqual([p.claims, p.decided, p.rejected, p.rejectionPct], [mine.length, decided, rejected, Math.round((rejected / decided) * 1000) / 10]);
      assert.deepEqual([p.avgDaysToDecide, p.avgDaysToSettle], [avg(mine.map((c) => days(c.submittedAt, c.decidedAt))), avg(mine.filter((c) => c.status === "SETTLED").map((c) => days(c.submittedAt, c.closedAt)))]);
    }
  });
});

describe("what patients say", () => {
  it("is counted per doctor and per week by the database", async () => {
    const branchId = (await h.raw((tx) => tx.branch.findFirstOrThrow({}))).id, p = await h.patient("Told Us");
    const scores = [10, 9, 9, 7, 8, 3, 6, null, null, 0];
    await h.raw((tx) => tx.feedback.createMany({ data: scores.map((score, i) => ({ tenantId: h.T.tenantId, branchId, patientId: p.id, token: `t-${randomUUID()}`, context: "VISIT", doctorId: i % 2 ? h.T.doctor.id : null, score, comment: score === null ? null : `Comment ${score}`, answeredAt: score === null ? null : ago(i < 5 ? 1 : 10), createdAt: ago(12) })) }));
    const f = await h.ok(h.call(h.owner, "GET", "/feedback"), 200);
    assert.deepEqual([f.sent, f.responses, f.responseRatePct, f.nps, f.average, f.promoters, f.passives, f.detractors], [10, 8, 80, 0, 6.5, 3, 2, 3]);
    assert.deepEqual(f.byDoctor.map((d: { responses: number; nps: number; average: number }) => [d.responses, d.nps, d.average]), [[4, -25, 4.8]]); // 9, 7, 3 and 0
    assert.deepEqual(f.weeks.slice(-2).map((w: { responses: number; nps: number }) => [w.responses, w.nps]), [[3, -100], [5, 60]]); assert.equal(f.weeks.length, 12);
    assert.deepEqual(f.comments.map((c: { score: number }) => c.score), [0, 3, 6, 7, 8, 9, 9, 10]);
  });
});

describe("the operator's lists", () => {
  it("go on where the page ended", async () => {
    const phone = newPhone(), op = await admin.identity.create({ data: { phone, fullName: "Ops Lists", passwordHash: await hashPassword(PASSWORD) } }); await admin.platformAdmin.create({ data: { identityId: op.id } });
    const token = (await h.app.inject({ method: "POST", url: "/auth/platform/login", payload: { phone, password: PASSWORD } })).json().token as string;
    const get = async (url: string) => { const r = await h.app.inject({ method: "GET", url, headers: auth(token) }); assert.equal(r.statusCode, 200, r.body); return r.json(); };
    const [first] = await get("/platform/tenants?limit=1"), rest = await get(`/platform/tenants?limit=200&before=${encodeURIComponent(`${first.createdAt}~${first.id}`)}`) as { id: string }[];
    assert.ok(!rest.some((t) => t.id === first.id)); assert.equal(rest.length + 1, Math.min(201, await admin.tenant.count()));
    const a = await get("/platform/analytics?limit=1"); assert.equal(a.rows.length, 1); assert.equal(a.total, await admin.tenant.count());
    assert.ok(Array.isArray(await get("/platform/invoices"))); assert.equal((await get("/platform/overview")).tenants.total, a.total);
    await admin.platformAdmin.delete({ where: { identityId: op.id } }); await cleanupIdentities([phone]);
  });
});
