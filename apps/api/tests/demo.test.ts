// The demonstration hospital (scripts/demo): it loads whole, its books balance, it shows every state a salesperson talks about, nothing leaves it, and it can be removed alone.
import { generateInvoices } from "@hms/db/platform-billing";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import { deliverDue } from "@hms/notifications";
import { whyNot } from "../scripts/demo/allowed";
import { liveMoment, loadDemo, type Loaded } from "../scripts/demo/hospital";
import { resetDemo } from "../scripts/demo/reset";
import { DiskBlobs, LocalFileStore } from "../src/storage";
import { admin, appDb, auth, cleanupTenant, makeApp, makeTenant, newPhone, provider, staffToken, type Fixture } from "./helpers";
import { IN_ORDER, offBooks } from "./moneyKit";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TenantTx } from "@hms/db";

const PASSWORD = "Shown on a screen 26", dir = mkdtempSync(path.join(tmpdir(), "hms-demo-")), store = new LocalFileStore(dir, "cd".repeat(32)), blobs = new DiskBlobs(dir);
let demo: Loaded, app: Awaited<ReturnType<typeof makeApp>>, other: Fixture, realPatient: string;
const raw = <T>(fn: (tx: TenantTx) => Promise<T>, tenantId = demo.tenantId) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`; return fn(tx); }, { timeout: 60_000 });
const tokenOf = async (login: string) => { const r = await app.inject({ method: "POST", url: "/auth/login", payload: { email: `${login}@demo.invalid`, password: PASSWORD } }); assert.equal(r.statusCode, 200, r.body); return r.json().token as string; };
const get = async (token: string, url: string) => { const r = await app.inject({ method: "GET", url, headers: auth(token) }); assert.equal(r.statusCode, 200, `${url}: ${r.body.slice(0, 300)}`); return r; };
/** How many pages of a PDF carry the word DEMO of the mark across the sheet, and how many pages there are. */
const marked = (pdf: Buffer) => {
  let n = 0;
  for (let at = pdf.indexOf("stream\n"); at >= 0; at = pdf.indexOf("stream\n", at + 7)) { const end = pdf.indexOf("endstream", at); try { if (/<44454d4f/i.test(inflateSync(pdf.subarray(at + 7, end)).toString("latin1"))) n++; } catch { /* a font or a picture */ } }
  return { marked: n, pages: pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length ?? 0 };
};

before(async () => {
  await resetDemo(admin, blobs); // left behind by a run that was stopped
  app = await makeApp({ video: true }); other = await makeTenant("notdemo");
  const r = await app.inject({ method: "POST", url: "/patients", headers: auth(await staffToken(app, other.receptionist.phone)), payload: { fullName: "Someone Real", phone: newPhone() } });
  realPatient = r.json().id;
  demo = await loadDemo({ store, password: PASSWORD, quiet: true });
}, { timeout: 9 * 60_000 });
after(async () => { await resetDemo(admin, blobs); await cleanupTenant(other); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("the demonstration hospital", () => {
  it("balances: every bill, deposit and batch of stock is the sum of what happened to it", async () => {
    assert.deepEqual(await raw((tx) => offBooks(tx, demo.tenantId)), IN_ORDER);
    const gaps = await raw((tx) => tx.$queryRaw`SELECT regexp_replace(invoice_no, '[0-9]+$', '') AS kind FROM hms.invoices GROUP BY 1 HAVING count(*) <> max(substring(invoice_no from '[0-9]+$')::int)`);
    assert.deepEqual(gaps, [], "bill numbers run without gaps");
    const late = await raw((tx) => tx.$queryRaw`SELECT 1 FROM hms.payments WHERE business_date <> (received_at AT TIME ZONE 'Asia/Kolkata')::date`);
    assert.deepEqual(late, [], "money counts on the day it was taken");
  });

  it("the day's closing and the reports say the same as the bills", async () => {
    const owner = await tokenOf("owner"), on = (d: number) => new Date(demo.now + d * 86_400_000 + 19_800_000).toISOString().slice(0, 10);
    const closings = await raw((tx) => tx.dailyClosing.findMany({ orderBy: { date: "desc" }, take: 12 }));
    assert.equal(closings.length, 12);
    for (const c of closings) assert.ok([0, -5_000].includes(c.countedCashPaise - c.expectedCashPaise), `${c.date.toISOString()}: ${c.countedCashPaise} counted, ${c.expectedCashPaise} expected`);
    const [paid] = await raw((tx) => tx.$queryRaw<{ v: bigint }[]>`SELECT (SELECT COALESCE(sum(amount_paise), 0) FROM hms.payments WHERE business_date = ${on(-1)}::date AND kind = 'RECEIVED') + (SELECT COALESCE(sum(amount_paise), 0) FROM hms.patient_advances WHERE business_date = ${on(-1)}::date) - (SELECT COALESCE(sum(amount_paise), 0) FROM hms.refunds WHERE business_date = ${on(-1)}::date AND kind <> 'TO_ADVANCE') AS v`);
    assert.equal((await get(owner, `/billing/collections?date=${on(-1)}`)).json().collectedPaise, Number(paid!.v));
  });

  it("shows every state that is talked about", async () => {
    const day = new Date(demo.now + 19_800_000).toISOString().slice(0, 10), from = new Date(`${day}T00:00:00+05:30`), to = new Date(from.getTime() + 86_400_000);
    const got = await raw(async (tx) => {
      const set = (xs: { status: string }[]) => new Set<string>(xs.map((x) => x.status));
      return {
        queue: set(await tx.appointment.findMany({ where: { scheduledAt: { gte: from, lt: to } }, select: { status: true } })), lab: set(await tx.labOrder.findMany({ select: { status: true } })), bills: set(await tx.invoice.findMany({ select: { status: true } })), claims: set(await tx.claim.findMany({ select: { status: true } })),
        theatre: set(await tx.surgery.findMany({ select: { status: true } })), er: set(await tx.erVisit.findMany({ where: { arrivedAt: { gte: from } }, select: { status: true } })), leave: set(await tx.leaveRequest.findMany({ select: { status: true } })), orders: set(await tx.purchaseOrder.findMany({ select: { status: true } })), tasks: set(await tx.task.findMany({ select: { status: true } })),
      };
    });
    const has = (what: keyof typeof got, ...want: string[]) => { for (const x of want) assert.ok(got[what].has(x), `${what}: no ${x} among ${[...got[what]].join(", ")}`); };
    has("queue", "SCHEDULED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "NO_SHOW", "CANCELLED"); has("lab", "ORDERED", "COLLECTED", "RESULTED", "RELEASED", "CANCELLED"); has("bills", "PAID", "PARTIAL", "UNPAID", "REFUNDED", "VOID");
    has("claims", "SETTLED", "APPROVED", "REJECTED", "PREAUTH_APPROVED", "PREAUTH_QUERY"); has("theatre", "COMPLETED", "IN_PROGRESS", "SCHEDULED", "POSTPONED"); has("er", "WAITING", "IN_TREATMENT", "OBSERVATION", "ADMITTED", "DISCHARGED"); has("leave", "APPROVED", "PENDING"); has("tasks", "OPEN", "DONE");
    const n = await raw(async (tx) => ({
      critical: await tx.labResultAlert.count({ where: { acknowledgedAt: null } }), inBeds: await tx.admission.count({ where: { status: "ADMITTED" } }), discount: await tx.discountApproval.count({ where: { status: "PENDING" } }), hba1c: await tx.labOrderItem.count({ where: { test: { code: "HBA1C" }, order: { patient: { fullName: { startsWith: "Kamala" } }, status: "RELEASED" } } }),
      expired: await tx.stockBatch.count({ where: { expiryDate: { lt: from }, qtyOnHand: { gt: 0 } } }), soon: await tx.stockBatch.count({ where: { expiryDate: { gte: from, lt: new Date(demo.now + 30 * 86_400_000) }, qtyOnHand: { gt: 0 } } }), company: await tx.companyReceipt.count(), packages: await tx.patientPackage.count(), feedback: await tx.feedback.count({ where: { score: { not: null } } }), documents: await tx.patientDocument.count(), deposits: await tx.patientAdvance.count({ where: { balancePaise: { gt: 0 } } }), returns: await tx.saleReturn.count(),
    }));
    assert.ok(n.critical === 1 && n.inBeds === 6 && n.discount === 1 && n.hba1c === 4 && n.expired === 1 && n.soon === 1 && n.company === 1 && n.packages === 3 && n.feedback >= 15 && n.documents >= 10 && n.deposits >= 3 && n.returns === 1, JSON.stringify(n));
    assert.ok(demo.counts["patients"]! >= 57 && demo.counts["patients"]! <= 62);
  });

  it("lets everybody wait for as long as they would have waited", async () => {
    const visits = await raw((tx) => tx.appointment.findMany({ where: { checkedInAt: { not: null } }, select: { scheduledAt: true, checkedInAt: true, calledAt: true, status: true } }));
    assert.ok(visits.length > 80);
    for (const v of visits) { const early = v.scheduledAt.getTime() - v.checkedInAt!.getTime(); assert.ok(early > -10 * 60_000 && early < 3_600_000, `${v.scheduledAt.toISOString()} arrived ${v.checkedInAt!.toISOString()}`); assert.ok(!v.calledAt || v.calledAt >= v.checkedInAt!); }
  });

  it("is never sent an invoice of ours", async () => {
    const month = new Date(demo.now + 19_800_000 - 40 * 86_400_000).toISOString().slice(0, 7);
    assert.deepEqual(await generateInvoices(admin, month, new Date(), [demo.tenantId]), { created: 0 });
  });

  it("holds nobody real: invented surnames, numbers no operator has been given, sign-ins that cannot receive mail", async () => {
    const people = await raw((tx) => tx.patient.findMany({ select: { fullName: true, phone: true } }));
    for (const p of people) { assert.match(p.fullName, / (Namuna|Udaharan|Kalpit|Example|Sample)$|^(Ramesh Kale|Meena Joshi)$/); assert.match(p.phone!, /^65000\d{5}$/); }
    for (const s of demo.staff) assert.match(s.login, /@demo\.invalid$/);
  });

  it("says that it is a demonstration on the screen and across every printed page, and nobody else's papers do", async () => {
    const desk = await tokenOf("desk"), mine = await staffToken(app, other.receptionist.phone);
    assert.equal((await get(desk, "/me")).json().tenant.demo, true); assert.equal((await get(mine, "/me")).json().tenant.demo, false);
    const bill = await raw((tx) => tx.invoice.findFirstOrThrow({ where: { status: "PAID", source: "IPD" } })), rx = await raw((tx) => tx.consultation.findFirstOrThrow({ where: { completedAt: { not: null }, rxNo: { not: null } } }));
    for (const [who, url] of [["desk", `/invoices/${bill.id}/pdf`], ["doctor", `/consultations/${rx.id}/prescription.pdf`]] as const) { const p = marked((await get(await tokenOf(who), url)).rawPayload); assert.ok(p.pages > 0 && p.marked === p.pages, `${url}: ${JSON.stringify(p)}`); }
    const made = await app.inject({ method: "POST", url: "/invoices", headers: auth(mine), payload: { patientId: realPatient, lines: [{ description: "Dressing", unitPaise: 10_000 }], payment: { method: "CASH" } } });
    assert.equal(marked((await get(mine, `/invoices/${made.json().id}/pdf`)).rawPayload).marked, 0);
  });

  it("opens its specimen papers", async () => {
    for (const d of await raw((tx) => tx.patientDocument.findMany({ select: { id: true, kind: true, storageKey: true } }))) assert.equal((await store.get(d.storageKey)).subarray(0, 5).toString(), "%PDF-", d.kind);
  });

  it("sends nothing, even with a message service connected", async () => {
    const p = await raw((tx) => tx.patient.findFirstOrThrow({}));
    assert.equal(await raw((tx) => tx.message.count({ where: { status: { not: "SKIPPED" } } })), 0);
    await raw((tx) => tx.message.create({ data: { tenantId: demo.tenantId, patientId: p.id, toPhone: p.phone!, template: "MANUAL", body: "Hello", dedupeKey: "demo-test" } }));
    const before = provider.sent.length;
    await deliverDue(appDb, provider, new Date(), 50, [demo.tenantId]);
    assert.equal(provider.sent.length, before);
    assert.equal((await raw((tx) => tx.message.findFirstOrThrow({ where: { dedupeKey: "demo-test" } }))).status, "SKIPPED");
  });

  it("is refused on a production server unless that server is set apart for it", () => {
    const here = "postgresql://hms_migrator:x@localhost:5432/hms", away = "postgresql://hms_migrator:x@db.example.org:5432/hms";
    assert.equal(whyNot({ MIGRATOR_DATABASE_URL: here }), null);
    assert.match(whyNot({ MIGRATOR_DATABASE_URL: here, NODE_ENV: "production" })!, /production server/);
    assert.match(whyNot({ MIGRATOR_DATABASE_URL: away })!, /db\.example\.org/); assert.match(whyNot({})!, /unknown/);
    assert.equal(whyNot({ MIGRATOR_DATABASE_URL: away, NODE_ENV: "production", ALLOW_DEMO: "yes" }), null);
  });

  it("is put in the middle of a working day", () => {
    const at = (h: string) => liveMoment(Date.parse(`2026-12-24T${h}:00+05:30`)) - Date.parse("2026-12-24T00:00:00+05:30");
    assert.deepEqual([at("06:00"), at("12:15"), at("23:30")], [10.5, 12.25, 17].map((h) => h * 3_600_000));
  });

  it("is there once, and goes without touching another hospital", async () => {
    await assert.rejects(loadDemo({ store, password: PASSWORD }), /already a demonstration/);
    const named = await makeTenant("lookalike"); // a real hospital that happens to be called demo-…
    await admin.tenant.update({ where: { id: named.tenantId }, data: { slug: `demo-${named.slug}` } });
    try {
      const before = await raw((tx) => tx.patient.count(), other.tenantId);
      assert.deepEqual(await resetDemo(admin, blobs), [demo.name]);
      assert.equal(await admin.tenant.count({ where: { id: demo.tenantId } }), 0);
      assert.equal(await admin.identity.count({ where: { email: { endsWith: "@demo.invalid" } } }), 0);
      assert.equal(await raw((tx) => tx.patient.count(), other.tenantId), before);
      assert.equal(await admin.tenant.count({ where: { id: { in: [other.tenantId, named.tenantId] } } }), 2);
      assert.deepEqual(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()), [], "its papers are gone as well");
      assert.deepEqual(await resetDemo(admin, blobs), []);
    } finally { await cleanupTenant(named); }
  });
});
