import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hashPassword } from "@hms/auth";
import { createDb, withTenant, type PrismaClient } from "@hms/db";
import { FIRST_RELEASE, migrate, OLD_HOSPITAL, runSql } from "@hms/db/migrate";
import { syncSystemRoles } from "@hms/db/access";
import { buildApp } from "../src/app";
import { dueOn } from "../src/billing";
import { APP_SECRET, auth, PASSWORD, provider, testStore } from "./helpers";

/**
 * A hospital that has been running on the first release: its database is built from that release's migrations and filled with that release's rows, then
 * brought up to date in the order a real one would be, and the application of today is started on it. The migrator role needs CREATEDB
 * (infra/postgres/bootstrap.sql gives it), because all this happens in a database of its own.
 */
const T = "0a000000-0000-4000-8000-000000000001", id = (kind: string, n: number) => `${kind}000000-0000-4000-8000-00000000000${n}`;
const own = process.env["MIGRATOR_DATABASE_URL"]!, name = `${new URL(own).pathname.slice(1)}_upgrade`;
const at = (url: string) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };
let db: PrismaClient, app: Awaited<ReturnType<typeof buildApp>>;
const tokens: Record<string, string> = {};
interface Res { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (who: string, method: string, url: string, payload?: object): Promise<Res> => {
  const r = await app.inject({ method: method as "GET", url, headers: auth(tokens[who]!), payload });
  return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.rawPayload };
};
const ok = async (p: Promise<Res>, status = 200) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };

before(async () => {
  await runSql(own, [{ name: "drop", sql: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` }]); await runSql(own, [{ name: "create", sql: `CREATE DATABASE ${name}` }]);
  await migrate(at(own), { until: FIRST_RELEASE });
  await runSql(at(own), [{ name: "old-hospital.sql", sql: readFileSync(OLD_HOSPITAL, "utf8").replaceAll("$$HASH$$", await hashPassword(PASSWORD)) }]);
  assert.ok((await migrate(at(own), { after: FIRST_RELEASE })).length > 5);
  db = createDb(at(process.env["DATABASE_URL"]!));
  await syncSystemRoles(db); // as server.ts does when it starts
  app = await buildApp(db, { jwtSecret: APP_SECRET, provider, store: testStore, rateLimit: false, systemLog: false, logger: false, devCodes: true, operatorSecondStep: false });
});
after(async () => { await app?.close(); await db?.$disconnect(); await runSql(own, [{ name: "drop", sql: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` }]); });

describe("a hospital of the first release, after the upgrade", () => {
  it("has the tables, rules and row security of today", async () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db");
    for (const s of ["check-db-policy.ts", "check-schema-drift.ts"]) await promisify(execFile)(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), `scripts/${s}`], { cwd: dir, env: { ...process.env, MIGRATOR_DATABASE_URL: at(own), DATABASE_URL: at(process.env["DATABASE_URL"]!) } });
  });

  it("lets everybody sign in with the password they had, with their role, a role of the hospital's own included", async () => {
    for (const [who, phone, role, may] of [["owner", "7600000001", "OWNER", "team:manage"], ["doctor", "7600000002", "DOCTOR", "ipd:discharge"], ["desk", "7600000003", "RECEPTIONIST", "insurance:write"], ["pharmacy", "7600000004", "PHARMACIST", "pharmacy:pos"], ["night", "7600000005", "NIGHT_BILLING", "billing:write"]] as const) {
      const r = await app.inject({ method: "POST", url: "/auth/login", payload: { phone, password: PASSWORD } });
      assert.equal(r.statusCode, 200, `${role}: ${r.body}`); tokens[who] = r.json().token;
      const me = await ok(call(who, "GET", "/me"));
      assert.ok(JSON.stringify(me).includes(role), role); assert.ok((me.permissions as string[]).includes(may) || (me.permissions as string[]).includes("*"), `${role} has ${may}: ${me.permissions}`);
    }
    assert.equal((await call("night", "GET", "/pharmacy/dashboard")).status, 403, "nobody gained what they did not have");
  });

  it("shows old bills with the numbers and amounts they had, and what is due on them", async () => {
    const want: Record<string, [string, number, number]> = { "LAK-2026-00001": ["PAID", 30_000, 0], "LAK-2026-00002": ["PARTIAL", 90_000, 50_000], "LAK-2026-00003": ["PAID", 11_200, 0], "LAK-2026-00004": ["VOID", 5_000, 0], "LAK-2026-00005": ["PAID", 600_000, 0], "LAK-2026-00006": ["UNPAID", 13_000, 13_000], "LAK-2026-00007": ["PAID", 20_000, 0] };
    const list = (await ok(call("desk", "GET", "/invoices"))) as { id: string; invoiceNo: string; status: string; totalPaise: number; paidPaise: number; creditedPaise: number }[];
    assert.deepEqual(Object.fromEntries(list.filter((i) => i.invoiceNo in want).map((i) => [i.invoiceNo, [i.status, i.totalPaise, dueOn(i)]])), want);
    for (const n of [1, 2, 3, 5, 6, 7]) {
      const d = await ok(call("desk", "GET", `/invoices/${id("0e", n)}`)); assert.ok(d.lines.length); assert.equal(d.payers.patientDuePaise, want[`LAK-2026-0000${n}`]![2]);
      assert.equal((await ok(call("desk", "GET", `/invoices/${id("0e", n)}/pdf`))).subarray(0, 4).toString(), "%PDF");
    }
    assert.equal((await ok(call("desk", "GET", `/patients/${id("0d", 2)}`))).outstandingPaise, 63_000);
    // The tax an old pharmacy bill printed is still what the bill says.
    const old = await withTenant(db, T, (tx) => tx.invoice.findUniqueOrThrow({ where: { id: id("0e", 3) }, include: { lines: true } }));
    assert.deepEqual([old.taxPaise, old.refundedPaise, old.creditedPaise, old.lines[0]!.gstPercent], [1_200, 5_600, 0, 12]);
  });

  it("carries on with them: a payment, a refund of a bill that never said how it was paid, and a new bill in the new series", async () => {
    await ok(call("night", "POST", `/invoices/${id("0e", 6)}/payments`, { amountPaise: 13_000, method: "UPI", reference: "U1" }), 201);
    assert.equal((await ok(call("desk", "GET", `/invoices/${id("0e", 6)}`))).status, "PAID");
    const back = await call("owner", "POST", `/invoices/${id("0e", 7)}/refunds`, { amountPaise: 5_000, method: "CASH", reason: "Charged twice" }); assert.ok(back.status < 300, JSON.stringify(back.body));
    const b = await ok(call("desk", "POST", "/invoices", { patientId: id("0d", 1), lines: [{ description: "Dressing", unitPaise: 15_000 }] }), 201);
    assert.match(b.invoiceNo, /^LAK-[BRT]\d{4}-00001$/); assert.ok(b.invoiceNo.length <= 16);
  });

  it("has the stock it had, and sells from it", async () => {
    const m = (await ok(call("pharmacy", "GET", `/medicines/${id("1a", 1)}/batches`)));
    assert.deepEqual(m.batches.map((x: { batchNo: string; qtyOnHand: number }) => [x.batchNo, x.qtyOnHand]), [["AM-1", 90]]); assert.equal(m.movements.length, 3);
    await ok(call("pharmacy", "POST", "/pos/shifts/open", { openingCashPaise: 0 }), 201);
    // Two things the first release did not ask: how a medicine is scheduled, and a rate of GST that is still in force.
    await ok(call("pharmacy", "PATCH", `/medicines/${id("1a", 2)}`, { taxCategory: "TAXABLE", gstPercent: 5, hsnCode: "300490", scheduleClass: "NONE" }));
    const s = await ok(call("pharmacy", "POST", "/pos/sales", { customerName: "Walk-in", items: [{ medicineId: id("1a", 2), qty: 10 }], payments: [{ method: "CASH", amountPaise: 2_000 }] }), 201);
    assert.equal(s.invoice.totalPaise, 2_000);
    const off = await withTenant(db, T, (tx) => tx.$queryRaw<unknown[]>`SELECT b.batch_no FROM hms.stock_batches b LEFT JOIN hms.stock_movements m ON m.batch_id = b.id GROUP BY b.id HAVING b.qty_on_hand <> COALESCE(sum(m.qty), 0)`);
    assert.deepEqual(off, [], "every batch equals the sum of its movements");
    // What is left of the old sale can still come back, and no more than that.
    const back = (qty: number) => call("owner", "POST", "/pos/returns", { dispenseId: id("1c", 1), items: [{ dispenseLineId: "1c100000-0000-4000-8000-000000000001", qty }], reason: "Not needed", refundMethod: "CASH" });
    assert.ok([400, 409].includes((await back(11)).status)); const r = await back(4); assert.ok(r.status < 300, JSON.stringify(r.body)); assert.equal(r.body.refundedPaise, 2_240);
  });

  it("has every laboratory result with its flag, and lets the waiting sample be reported", async () => {
    const o = await ok(call("owner", "GET", `/lab/orders/${id("1f", 1)}`));
    assert.deepEqual([o.status, ...o.items.map((i: { testName: string; resultValue: string; flag: string }) => [i.testName, Number(i.resultValue), i.flag]).sort()], ["RELEASED", ["Blood sugar (fasting)", 92, "NORMAL"], ["Haemoglobin", 6.2, "CRITICAL_LOW"]]);
    assert.equal((await ok(call("owner", "GET", `/lab/orders/${id("1f", 1)}/report.pdf`))).subarray(0, 4).toString(), "%PDF");
    const w = await ok(call("owner", "GET", `/lab/orders/${id("1f", 2)}`));
    const done = await call("owner", "PUT", `/lab/orders/${id("1f", 2)}/results`, { results: [{ itemId: w.items[0].id, resultValue: 13.1 }] }); assert.ok(done.status < 300, JSON.stringify(done.body));
  });

  it("keeps the medical record: allergies, long-standing illness, the old visit and its prescription", async () => {
    const p = await ok(call("doctor", "GET", `/patients/${id("0d", 1)}`));
    assert.deepEqual([[...p.allergies].sort(), p.chronicConditions, p.appointments.length], [["Penicillin", "Sulfa"], ["Hypertension"], 1]); assert.equal(p.allergyStatus, "RECORDED");
    assert.notEqual((await ok(call("doctor", "GET", `/patients/${id("0d", 2)}`))).allergyStatus, "NONE_KNOWN", "an empty box never meant that somebody asked");
    const rx = await ok(call("doctor", "GET", "/consultations/0f100000-0000-4000-8000-000000000001/prescription.pdf")); assert.equal(rx.subarray(0, 4).toString(), "%PDF");
    const c = await ok(call("desk", "GET", "/cards/3b000000-0000-4000-8000-000000000001")); assert.equal(c.cardNo, "HC-LAK-000001");
  });

  it("finishes a stay that began before the upgrade, and does not ask for a bill for the one that has it", async () => {
    const old = await ok(call("desk", "GET", `/ipd/admissions/${id("2c", 1)}/account`)); assert.deepEqual([old.billStatus, old.invoiceId], ["BILLED", id("0e", 5)]);
    assert.deepEqual((await ok(call("desk", "GET", "/billing/unbilled"))).items.filter((x: { type: string }) => x.type === "IPD"), []);
    await ok(call("doctor", "PUT", `/patients/${id("0d", 2)}/allergies`, { status: "NONE_KNOWN", allergies: [], basedOn: [] }));
    await ok(call("doctor", "POST", `/ipd/admissions/${id("2c", 2)}/discharge`, { type: "RECOVERED", summary: { diagnosis: "Fracture, plastered" } }));
    const b = await ok(call("desk", "POST", `/ipd/admissions/${id("2c", 2)}/bill`, {}), 201); assert.equal(b.invoice.totalPaise, 2 * 150_000);
  });

  it("takes the insurer's money on the claim that was waiting, and knows the employer as a company", async () => {
    const claims = (await ok(call("desk", "GET", "/insurance/claims"))) as { claimNo: string; status: string }[];
    assert.deepEqual(claims.map((c) => [c.claimNo, c.status]).sort(), [["CLM-2026-00001", "SETTLED"], ["CLM-2026-00002", "APPROVED"]]);
    await ok(call("desk", "POST", `/insurance/claims/${id("2f", 2)}/act`, { action: "settle", amountPaise: 40_500, tdsPaise: 4_500, reference: "NEFT-77" }));
    const inv = await ok(call("desk", "GET", `/invoices/${id("0e", 2)}`)); assert.deepEqual([inv.paidPaise, inv.creditedPaise, dueOn(inv)], [80_500, 4_500, 5_000]);
    assert.deepEqual((await ok(call("desk", "GET", "/companies"))).map((c: { name: string }) => c.name), ["Hassan Granites"]);
  });
});
