import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import { DEFAULT_ROLES } from "@hms/auth";
import { withTenant, type TenantTx } from "@hms/db";
import { ensureSystemRoles } from "@hms/db/access";
import { escalateLabAlerts } from "@hms/db/lab";
import { clearAuthzCache } from "../src/authz";
import { clearTenantCache } from "../src/gates";
import { ageIn, flagFor, limitsFor } from "../src/lab";
import { verificationLines } from "../src/pdf";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, patientToken, staffToken, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
type Item = { id: string; testName: string; revision: number; flag: string | null; resultValue: string | null; resultText: string | null; refRange: string | null; rangeLabel: string | null; critLow: string | null };
type Order = { id: string; orderNo: string; status: string; reportVersion: number; verification: string | null; items: Item[]; invoice: { id: string; totalPaise: number } };
type Alert = { id: string; kind: string; status: string; mine: boolean; escalated: boolean; noDoctor: boolean; value: string | null; flag: string | null; previous: { value: string | null; flag: string | null } | null; current: { value: string | null } | null; order: { id: string }; doctorName: string | null; admissionDoctorName: string | null; withdrawn: boolean; canAcknowledge: boolean; canRecordCall: boolean; acknowledged: { byName: string; via: string; action: string; informedName: string | null } | null };

let app: App, T: Fixture, O: Fixture, branch2: string;
let rec: string, doc: string, doc2: string, nurse: string, tech: string, tech2: string, path: string, path2: string, owner: string, adm: string, far: string, other: string;
const ids: Record<string, string> = {};
const patientPhones: string[] = [];

const call = async (token: string, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.inject({ method, url, headers: { ...auth(token), ...headers }, payload: payload as object | undefined });
  return { status: res.statusCode, body: res.json() };
};
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });

/** The words a PDF shows, read back from its compressed page streams. */
function pdfText(buf: Buffer): string {
  let out = "";
  for (let at = buf.indexOf("stream\n"); at >= 0; at = buf.indexOf("stream\n", at + 7)) {
    const end = buf.indexOf("\nendstream", at);
    let page: string;
    try { page = inflateSync(buf.subarray(at + 7, end)).toString("latin1"); } catch { continue; }
    for (const m of page.matchAll(/\[([^\]]*)\] TJ/g)) out += [...m[1]!.matchAll(/<([0-9a-f]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("") + " ";
  }
  return out.replace(/\s+/g, " ");
}
const report = async (token: string, id: string) => {
  const r = await app.inject({ method: "GET", url: `/lab/orders/${id}/report.pdf`, headers: auth(token) });
  return { status: r.statusCode, text: r.statusCode === 200 ? pdfText(r.rawPayload) : r.body };
};

before(async () => {
  app = await makeApp();
  T = await makeTenant("labs"); O = await makeTenant("labs2");
  const add = async (key: string, role: string, name: string) => { const s = await addStaff(T, role, name); ids[key] = s.id; return staffToken(app, s.phone); };
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  doc2 = await add("doc2", "DOCTOR", "Dr Second"); nurse = await add("nurse", "NURSE", "Nurse Nina");
  tech = await add("tech", "LAB_TECH", "Tech Tara"); tech2 = await add("tech2", "LAB_TECH", "Tech Two");
  path = await add("path", "PATHOLOGIST", "Path Priya"); path2 = await add("path2", "PATHOLOGIST", "Path Pavan");
  owner = await add("owner", "OWNER", "Owner Om"); adm = await add("adm", "ADMIN", "Admin Asha");
  branch2 = (await inTenant(T, (tx) => tx.branch.create({ data: { tenantId: T.tenantId, code: "FAR", name: "Far branch" } }))).id;
  const f = await addStaff(T, "LAB_TECH", "Far Tech");
  await admin.staffBranch.create({ data: { tenantId: T.tenantId, identityId: f.id, branchId: branch2 } });
  clearAuthzCache(T.tenantId);
  far = await staffToken(app, f.phone);
  const op = await addStaff(O, "OWNER", "Other Owner");
  other = await staffToken(app, op.phone);
});
after(async () => {
  await cleanupTenant(T); await cleanupTenant(O); await cleanupIdentities(patientPhones);
  await app.close(); await admin.$disconnect(); await appDb.$disconnect();
});

const newPatient = async (extra: object = {}) => {
  const phone = newPhone();
  return { phone, ...((await call(rec, "POST", "/patients", { fullName: `Pat ${phone.slice(-4)}`, phone, ...extra })).body as { id: string; fullName: string }) };
};
const testId = async (code: string) => ((await call(tech, "GET", "/lab/tests")).body as { id: string; code: string }[]).find((t) => t.code === code)!.id;
/** An order whose sample is already collected. With `visit`, the doctor ordered it in a consultation; without, it is a walk-in. */
const collected = async (codes: string[], o: { visit?: boolean; patientId?: string; paid?: boolean } = {}): Promise<Order> => {
  const patientId = o.patientId ?? (await newPatient()).id;
  const testIds = await Promise.all(codes.map(testId));
  let order: Order;
  if (o.visit) {
    const a = (await call(rec, "POST", "/appointments", { patientId, scheduledAt: new Date(Date.now() + 3600_000).toISOString() })).body as { id: string };
    await call(rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" });
    const r = await call(doc, "POST", `/appointments/${a.id}/lab-orders`, { testIds });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    order = r.body;
    if (o.paid !== false && order.invoice) await call(rec, "POST", `/invoices/${order.invoice.id}/payments`, { amountPaise: order.invoice.totalPaise, method: "CASH" });
  } else {
    const r = await call(tech, "POST", "/lab/orders", { patientId, testIds, ...(o.paid === false ? {} : { payment: { method: "CASH" } }) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    order = r.body;
  }
  return (await call(tech, "POST", `/lab/orders/${order.id}/collect`)).body as Order;
};
const save = (token: string, o: Order, rows: object[], extra: object = {}) => call(token, "PUT", `/lab/orders/${o.id}/results`, { results: rows, ...extra });
const enter = async (o: Order, value: number, token = tech) => { const r = await save(token, o, [{ itemId: o.items[0]!.id, resultValue: value }]); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body as Order; };
const alertsOf = async (o: Order, token = tech, view = "recent") => ((await call(token, "GET", `/lab/alerts?view=${view}`)).body as Alert[]).filter((a) => a.order.id === o.id);
const revisionsOf = async (o: Order) => (await call(tech, "GET", `/lab/orders/${o.id}/history`)).body.revisions as { revision: number; kind: string; resultValue: string | null; resultText: string | null; flag: string | null; reason: string | null; enteredByName: string; unit: string; refRange: string; critLow: string | null }[];

describe("result history", () => {
  it("replacing a value needs a reason and the revision that was seen, and leaves both rows", async () => {
    const o = await collected(["HB"]);
    const item = o.items[0]!.id;
    const first = await enter(o, 11);
    assert.equal(first.items[0]!.revision, 1);

    assert.equal((await save(tech2, o, [{ itemId: item, resultValue: 14 }], { reason: "Typing mistake" })).status, 409, "a value nobody looked at is not replaced");
    const bare = await save(tech2, o, [{ itemId: item, resultValue: 14, expectedRevision: 1 }]);
    assert.equal(bare.status, 400); assert.equal(bare.body.code, "REASON_REQUIRED");
    assert.equal((await save(tech2, o, [{ itemId: item, resultValue: 14, expectedRevision: 1, reason: "  " }])).status, 400);

    const again = await save(tech2, o, [{ itemId: item, resultValue: 11 }]);
    assert.equal(again.body.items[0].revision, 1, "sending the same value again changes nothing");

    const fixed = await save(tech2, o, [{ itemId: item, resultValue: 14, expectedRevision: 1, reason: "Typing mistake" }]);
    assert.equal(fixed.status, 200); assert.equal(fixed.body.items[0].revision, 2); assert.equal(Number(fixed.body.items[0].resultValue), 14);
    const h = await revisionsOf(o);
    assert.deepEqual(h.map((r) => [r.revision, r.kind, Number(r.resultValue), r.flag, r.reason, r.enteredByName]), [[1, "ENTRY", 11, "LOW", null, "Tech Tara"], [2, "CORRECTION", 14, "NORMAL", "Typing mistake", "Tech Two"]]);
    assert.equal(h[0]!.unit, "g/dL"); assert.equal(h[0]!.refRange, "12 - 16"); assert.equal(Number(h[0]!.critLow), 7, "the limits used are kept with the value");
  });

  it("of two people saving different values at once, one is told", async () => {
    const o = await collected(["HB"]);
    const fresh = await Promise.all([13, 14, 15].map((v, i) => save([tech, tech2, owner][i]!, o, [{ itemId: o.items[0]!.id, resultValue: v }])));
    assert.deepEqual(fresh.map((r) => r.status).sort(), [200, 409, 409]);
    const edits = await Promise.all([12.1, 12.2].map((v, i) => save([tech, tech2][i]!, o, [{ itemId: o.items[0]!.id, resultValue: v, expectedRevision: 1, reason: "Repeat run" }])));
    assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await revisionsOf(o)).length, 2);
  });

  it("the application's own database role cannot rewrite or remove history, nor change a result around it", async () => {
    const o = await collected(["HB"]);
    await enter(o, 6);
    for (const sql of [
      `UPDATE hms.lab_result_revisions SET result_value = 1`, `DELETE FROM hms.lab_result_revisions`, `TRUNCATE hms.lab_result_revisions`,
      `UPDATE hms.lab_report_versions SET reason = 'x'`, `DELETE FROM hms.lab_report_versions`,
      `DELETE FROM hms.lab_result_alerts`, `UPDATE hms.lab_result_alerts SET revision = 9`, `UPDATE hms.lab_result_alerts SET raised_at = now()`, `DELETE FROM hms.lab_test_ranges`,
    ]) await assert.rejects(withTenant(appDb, T.tenantId, (tx) => tx.$executeRawUnsafe(sql)), /permission denied/, sql);
    const direct = (sql: string) => assert.rejects(withTenant(appDb, T.tenantId, (tx) => tx.$executeRawUnsafe(sql)), /history entry|one revision at a time/, sql);
    await direct(`UPDATE hms.lab_order_items SET result_value = 13, flag = 'NORMAL' WHERE id = '${o.items[0]!.id}'`);
    await direct(`UPDATE hms.lab_order_items SET result_value = 13, flag = 'NORMAL', revision = 2 WHERE id = '${o.items[0]!.id}'`);
  });

  it("a rejected sample takes its values off the order but not out of the history, and cannot come back as a result", async () => {
    const o = await collected(["HB", "MALARIA"], { visit: true });
    const hb = o.items.find((i) => i.testName === "Haemoglobin")!;
    await save(tech, o, [{ itemId: hb.id, resultValue: 5 }]);
    const r = await call(tech, "POST", `/lab/orders/${o.id}/sample-reject`, { reason: "Clotted" });
    assert.equal(r.status, 200); assert.equal(r.body.status, "ORDERED");
    assert.equal(r.body.items.find((i: Item) => i.id === hb.id).resultValue, null);
    const h = await revisionsOf(o);
    assert.deepEqual(h.map((x) => [x.kind, x.resultValue === null ? null : Number(x.resultValue)]), [["ENTRY", 5], ["WITHDRAWN", null]]);
    assert.match(h[1]!.reason!, /Clotted/);
    const [now] = await alertsOf(o, doc, "open");
    assert.equal(now!.kind, "CHANGED"); assert.equal(now!.withdrawn, true); assert.equal(now!.previous!.value, "5 g/dL", "the doctor is told the critical value no longer stands");

    await call(tech, "POST", `/lab/orders/${o.id}/collect`);
    const part = await save(tech, o, [{ itemId: o.items.find((i) => i.id !== hb.id)!.id, resultText: "Negative" }]);
    assert.equal(part.body.status, "COLLECTED", "the haemoglobin has to be measured again");
    const next = await save(tech, o, [{ itemId: hb.id, resultValue: 12.5 }]);
    assert.equal(next.status, 200, "a new sample needs no reason for a first value");
    assert.equal(next.body.status, "RESULTED");
    const [then] = await alertsOf(o, doc, "open");
    assert.equal(then!.value, "12.5 g/dL"); assert.equal(then!.previous!.value, "5 g/dL", "the doctor still sees what the alert began with");
  });

  it("a cancelled order never loses results, and says who cancelled it and why", async () => {
    const o = await collected(["HB", "MALARIA"], { paid: false });
    assert.equal((await call(tech, "POST", `/lab/orders/${o.id}/cancel`)).status, 400, "a taken sample is not thrown away without a reason");
    await save(tech, o, [{ itemId: o.items[0]!.id, ...(o.items[0]!.testName === "Haemoglobin" ? { resultValue: 13 } : { resultText: "Negative" }) }]);
    assert.equal((await call(tech, "POST", `/lab/orders/${o.id}/cancel`, { reason: "Patient left" })).status, 409, "part of the work is already there");
    const o2 = await collected(["HB"], { paid: false });
    const both = await Promise.all([call(tech, "POST", `/lab/orders/${o2.id}/cancel`, { reason: "Patient left" }), call(tech2, "POST", `/lab/orders/${o2.id}/cancel`, { reason: "Patient left" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const row = await inTenant(T, (tx) => tx.labOrder.findUniqueOrThrow({ where: { id: o2.id } }));
    assert.equal(row.cancelReason, "Patient left"); assert.ok(row.cancelledAt); assert.ok([ids["tech"], ids["tech2"]].includes(row.cancelledBy!));
  });

  it("two people collecting the same sample: one does, one is told", async () => {
    const p = await newPatient();
    const o = (await call(tech, "POST", "/lab/orders", { patientId: p.id, testIds: [await testId("HB")] })).body as Order;
    const r = await Promise.all([call(tech, "POST", `/lab/orders/${o.id}/collect`, { sampleBarcode: "A1" }), call(tech2, "POST", `/lab/orders/${o.id}/collect`, { sampleBarcode: "B2" })]);
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  });
});

describe("critical alerts", () => {
  it("one alert per critical revision, shown to the ordering doctor and the laboratory at once", async () => {
    const o = await collected(["HB"], { visit: true });
    await enter(o, 5.2);
    await save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 5.2 }]); // replay
    await save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 5.2, notes: "Seen twice", expectedRevision: 1, reason: "Added a note" }]);
    const mine = await alertsOf(o, doc);
    assert.equal(mine.length, 1); assert.equal(mine[0]!.mine, true); assert.equal(mine[0]!.value, "5.2 g/dL"); assert.equal(mine[0]!.flag, "CRITICAL_LOW");
    assert.equal((await alertsOf(o, tech)).length, 1);
    const bell = (await call(doc, "GET", "/inbox")).body.alerts as { key: string; severity: string; title: string }[];
    assert.ok(bell.some((a) => a.key === `lab-alert:${mine[0]!.id}` && a.severity === "critical" && a.title.includes("5.2")));
    assert.ok(((await call(tech, "GET", "/inbox")).body.alerts as { key: string }[]).some((a) => a.key === "lab-critical"));
    assert.ok(((await call(adm, "GET", "/tasks/suggestions")).body as { key: string; priority: string }[]).some((s) => s.key === `lab-critical:${mine[0]!.id}` && s.priority === "URGENT"));

    const redo = await save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 5.6, expectedRevision: 2, reason: "Repeat run" }]);
    assert.equal(redo.status, 200);
    const all = await alertsOf(o, doc);
    assert.deepEqual(all.map((a) => [a.value, a.status]).sort(), [["5.2 g/dL", "SUPERSEDED"], ["5.6 g/dL", "OPEN"]], "a second critical value is a new alert");
  });

  it("is acknowledged once, by whom and with what they did, even when two people press at once", async () => {
    const o = await collected(["HB"], { visit: true });
    await enter(o, 4.9);
    const [a] = await alertsOf(o, doc);
    for (const t of [rec, nurse, tech]) assert.equal((await call(t, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Seen it" })).status, 403, "reading results is not enough to answer for one");
    assert.equal((await call(doc, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: " " })).status, 400);
    const r = await Promise.all([call(doc, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Asked for blood" }), call(doc2, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Admitting now" })]);
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    const [done] = await alertsOf(o, doc);
    assert.equal(done!.status, "ACKNOWLEDGED"); assert.equal(done!.acknowledged!.via, "SCREEN");
    const won = r.find((x) => x.status === 200)!.body as Alert;
    assert.equal(done!.acknowledged!.action, won.acknowledged!.action);
    assert.equal((await alertsOf(o, doc, "open")).length, 0);
    const audits = await inTenant(T, (tx) => tx.auditLog.count({ where: { action: "lab.alert_acknowledged", entityId: a!.id } }));
    assert.equal(audits, 1);
  });

  it("the laboratory records a phone call only with a name, a sensible time and a read-back", async () => {
    const o = await collected(["HB"], { visit: true });
    await enter(o, 4.8);
    const [a] = await alertsOf(o, tech);
    const phone = (body: object, t = tech) => call(t, "POST", `/lab/alerts/${a!.id}/phone`, { informedName: "Dr On Call", informedAt: new Date().toISOString(), readBack: true, ...body });
    for (const t of [rec, nurse]) assert.equal((await phone({}, t)).status, 403);
    assert.equal((await phone({ readBack: false })).status, 400);
    assert.equal((await phone({ informedName: "" })).status, 400);
    assert.equal((await phone({ informedAt: new Date(Date.now() + 3600_000).toISOString() })).status, 400, "not in the future");
    assert.equal((await phone({ informedAt: new Date(Date.now() - 86_400_000).toISOString() })).status, 400, "not before the sample");
    const ok = await phone({});
    assert.equal(ok.status, 200);
    assert.equal(ok.body.acknowledged.via, "PHONE"); assert.equal(ok.body.acknowledged.informedName, "Dr On Call"); assert.equal(ok.body.acknowledged.byName, "Tech Tara");
    assert.equal((await phone({})).status, 409);
  });

  it("a correction to a safe value closes the alert as superseded and tells the doctor both values", async () => {
    const o = await collected(["HB"], { visit: true });
    await enter(o, 1.2);
    const [first] = await alertsOf(o, doc);
    await save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 12, expectedRevision: 1, reason: "Decimal in the wrong place" }]);
    const all = await alertsOf(o, doc);
    const old = all.find((a) => a.id === first!.id)!, change = all.find((a) => a.id !== first!.id)!;
    assert.equal(old.status, "SUPERSEDED"); assert.equal(old.value, "1.2 g/dL"); assert.equal(old.current!.value, "12 g/dL");
    assert.equal(change.kind, "CHANGED"); assert.equal(change.status, "OPEN"); assert.equal(change.value, "12 g/dL"); assert.equal(change.previous!.value, "1.2 g/dL");
    assert.equal((await call(doc, "POST", `/lab/alerts/${old.id}/acknowledge`, { action: "Too late" })).status, 409);
    assert.equal((await call(doc, "POST", `/lab/alerts/${change.id}/acknowledge`, { action: "Cancelled the transfusion" })).status, 200);

    // An acknowledgement already given stays on record when the value is corrected afterwards.
    const o2 = await collected(["HB"], { visit: true });
    await enter(o2, 1.3);
    const [b] = await alertsOf(o2, doc);
    await call(doc, "POST", `/lab/alerts/${b!.id}/acknowledge`, { action: "Asked for blood" });
    await save(tech, o2, [{ itemId: o2.items[0]!.id, resultValue: 13, expectedRevision: 1, reason: "Decimal in the wrong place" }]);
    const after = await alertsOf(o2, doc);
    assert.equal(after.find((x) => x.id === b!.id)!.acknowledged!.action, "Asked for blood");
    assert.equal(after.filter((x) => x.kind === "CHANGED" && x.status === "OPEN").length, 1, "whoever acted on it hears that it changed");
  });

  it("goes to the admission doctor too, and with no doctor to the supervisors; overdue ones escalate", async () => {
    const p = await newPatient();
    await inTenant(T, async (tx) => {
      const b = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
      await tx.admission.create({ data: { tenantId: T.tenantId, branchId: b.id, patientId: p.id, admissionNo: `A-${Date.now()}`, doctorId: ids["doc2"]!, reason: "Fever", createdBy: ids["doc2"]! } });
    });
    const o = await collected(["HB"], { visit: true, patientId: p.id });
    await enter(o, 5);
    const [ward] = await alertsOf(o, doc2);
    assert.equal(ward!.mine, true); assert.equal(ward!.admissionDoctorName, "Dr Second"); assert.equal(ward!.doctorName, "Dr labs");

    const w = await collected(["HB"]); // walk-in, typed in by the technician
    await enter(w, 5);
    const [a] = await alertsOf(w, path);
    assert.equal(a!.noDoctor, true, "the person who typed the order is not a responsible doctor"); assert.equal(a!.canAcknowledge, true); assert.equal(a!.escalated, false);

    assert.equal((await call(tech, "PATCH", "/lab/settings", { criticalEscalateMinutes: 10 })).status, 403);
    assert.equal((await call(adm, "PATCH", "/lab/settings", { criticalEscalateMinutes: 10 })).status, 200);
    const later = new Date(Date.now() + 11 * 60_000);
    assert.equal((await escalateLabAlerts(appDb, new Date(), [T.tenantId])).escalated, 0);
    const n = (await escalateLabAlerts(appDb, later, [T.tenantId])).escalated;
    assert.ok(n >= 2); assert.equal((await escalateLabAlerts(appDb, later, [T.tenantId])).escalated, 0, "stamped once");
    // Screens go by the clock, whether or not the worker ran.
    await inTenant(T, (tx) => tx.labResultAlert.update({ where: { id: a!.id }, data: { raisedAt: new Date(Date.now() - 11 * 60_000), escalatedAt: null } }));
    assert.equal((await alertsOf(w, adm))[0]!.escalated, true);
    for (const t of [path, adm, owner]) assert.match(((await call(t, "GET", "/inbox")).body.alerts as { key: string; detail: string }[]).find((x) => x.key === "lab-critical")!.detail, /longer than 10 minutes/);
    assert.equal((await call(path, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Rang the patient" })).status, 200);
    assert.equal(await inTenant(T, (tx) => tx.message.count({ where: { body: { contains: "ritical" } } })), 0, "nothing about it goes out by SMS");
  });

  it("the bell still rings when the task list is not in the hospital's plan", async () => {
    const o = await collected(["HB"], { visit: true });
    await enter(o, 5);
    await admin.tenantFeatureOverride.create({ data: { tenantId: T.tenantId, feature: "tasks", enabled: false, setBy: ids["owner"]! } });
    clearTenantCache(T.tenantId);
    assert.equal((await call(doc, "GET", "/inbox")).status, 200);
    // Nor does an alert already raised vanish with the laboratory module.
    await admin.tenantFeatureOverride.create({ data: { tenantId: T.tenantId, feature: "lab", enabled: false, setBy: ids["owner"]! } });
    clearTenantCache(T.tenantId);
    assert.equal((await call(doc, "GET", "/lab/orders")).status, 200, "results stay readable");
    const [a] = await alertsOf(o, doc, "open");
    assert.equal((await call(doc, "POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Asked for blood" })).status, 200);
    await admin.tenantFeatureOverride.deleteMany({ where: { tenantId: T.tenantId } });
    clearTenantCache(T.tenantId);
  });
});

describe("verification and release", () => {
  it("needs the permission and a second person; the message says whom to ask", async () => {
    const o = await collected(["HB"]);
    await enter(o, 13, owner);
    for (const t of [tech, doc, rec, nurse]) assert.equal((await call(t, "POST", `/lab/orders/${o.id}/release`, {})).status, 403);
    const own = await call(owner, "POST", `/lab/orders/${o.id}/release`, {});
    assert.equal(own.status, 409); assert.equal(own.body.code, "SAME_PERSON"); assert.match(own.body.error, /Path Priya/);
    const ok = await call(path, "POST", `/lab/orders/${o.id}/release`, {});
    assert.equal(ok.status, 200); assert.equal(ok.body.verification, "SECOND_PERSON"); assert.equal(ok.body.reportVersion, 1);
    const who = (await call(tech, "GET", "/lab/settings")).body as { allowSameVerifier: boolean; verifiers: { name: string }[] };
    assert.equal(who.allowSameVerifier, false);
    assert.deepEqual(who.verifiers.map((v) => v.name), ["Admin Asha", "Owner Om", "Path Pavan", "Path Priya"]);
    // Whoever entered only one of several results is still too close to it.
    const two = await collected(["HB", "FBS"]);
    await save(tech, two, [{ itemId: two.items[0]!.id, resultValue: 90 }]); await save(adm, two, [{ itemId: two.items[1]!.id, resultValue: 13 }]);
    assert.equal((await call(adm, "POST", `/lab/orders/${two.id}/release`, {})).status, 409);
    assert.equal((await call(owner, "POST", `/lab/orders/${two.id}/release`, {})).status, 200, "an existing hospital's owner can release from day one");
  });

  it("only the owner can let one person do both, it is audited, and the report says so", async () => {
    assert.equal((await call(adm, "PATCH", "/lab/settings", { allowSameVerifier: true })).status, 403);
    assert.equal((await call(owner, "PATCH", "/lab/settings", { allowSameVerifier: true })).status, 200);
    assert.ok((await inTenant(T, (tx) => tx.auditLog.count({ where: { action: "lab.settings", actorIdentityId: ids["owner"] } }))) >= 1);
    const o = await collected(["HB"]);
    await enter(o, 13, owner);
    const r = await call(owner, "POST", `/lab/orders/${o.id}/release`, {});
    assert.equal(r.status, 200); assert.equal(r.body.verification, "SAME_PERSON");
    assert.match((await report(tech, o.id)).text, /Entered and verified by the same person/);
    const normal = await collected(["HB"]);
    await enter(normal, 13);
    assert.equal((await call(owner, "POST", `/lab/orders/${normal.id}/release`, {})).body.verification, "SECOND_PERSON");
    assert.equal((await call(owner, "PATCH", "/lab/settings", { allowSameVerifier: false })).status, 200);
  });

  it("refuses to release a value that changed after the verifier opened it, and lets only one of an edit and a release win", async () => {
    const o = await enter(await collected(["HB"]), 13);
    const seen = [{ itemId: o.items[0]!.id, revision: 1 }];
    await save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 12.5, expectedRevision: 1, reason: "Repeat run" }]);
    const stale = await call(path, "POST", `/lab/orders/${o.id}/release`, { seen });
    assert.equal(stale.status, 409); assert.equal(stale.body.code, "RESULT_CHANGED");
    const [edit, release] = await Promise.all([
      save(tech, o, [{ itemId: o.items[0]!.id, resultValue: 12.4, expectedRevision: 2, reason: "Repeat run" }]),
      call(path, "POST", `/lab/orders/${o.id}/release`, { seen: [{ itemId: o.items[0]!.id, revision: 2 }] }),
    ]);
    assert.deepEqual([edit.status, release.status].sort(), [200, 409]);
    if (release.status === 409) assert.equal((await call(path, "POST", `/lab/orders/${o.id}/release`, {})).status, 200);
    const twice = await Promise.all([call(path, "POST", `/lab/orders/${o.id}/release`, {}), call(path2, "POST", `/lab/orders/${o.id}/release`, {})]);
    assert.deepEqual(twice.map((x) => x.status), [409, 409]);
  });

  it("an open critical alert does not hold the report back, and stays open after it", async () => {
    const o = await enter(await collected(["HB"], { visit: true }), 5);
    assert.equal((await call(path, "POST", `/lab/orders/${o.id}/release`, {})).status, 200);
    assert.equal((await alertsOf(o, doc, "open")).length, 1);
  });
});

describe("amending a released report", () => {
  it("adds a version, keeps the old value for everyone, and tells the doctor when the flag moves", async () => {
    const p = await newPatient();
    patientPhones.push(p.phone);
    const o = await enter(await collected(["HB"], { visit: true, patientId: p.id }), 13);
    await inTenant(T, (tx) => tx.doctorProfile.create({ data: { tenantId: T.tenantId, identityId: ids["path"]!, displayName: "Dr Path Priya", registrationNo: "TEST-REG-77" } }));
    const item = o.items[0]!.id;
    const draft = await report(tech, o.id);
    assert.match(draft.text, /PROVISIONAL/); assert.match(draft.text, /Not verified/); assert.equal((await report(rec, o.id)).status, 409, "the counter cannot print an unverified report");
    const amend = (t: string, body: object) => call(t, "POST", `/lab/orders/${o.id}/amend`, { results: [{ itemId: item, resultValue: 9, expectedRevision: 1 }], reason: "Wrong tube read", ...body });
    assert.equal((await amend(path, {})).status, 409, "nothing is released yet");
    await call(path, "POST", `/lab/orders/${o.id}/release`, {});
    const v1 = await report(rec, o.id);
    assert.match(v1.text, /Verified by Path Priya/); assert.match(v1.text, /TEST-REG-77/); assert.doesNotMatch(v1.text, /PROVISIONAL|On Duty|MBBS|Amended/); assert.match(v1.text, /entered by: Tech Tara/); assert.match(v1.text, /Dr\. labs/);

    assert.equal((await save(tech, o, [{ itemId: item, resultValue: 9, expectedRevision: 1, reason: "Wrong tube read" }])).status, 409, "a released result is not edited in place");
    assert.equal((await amend(tech, {})).status, 403);
    assert.equal((await amend(path, { reason: "" })).status, 400);
    assert.equal((await amend(path, { results: [{ itemId: item, resultValue: 13 }] })).status, 400, "nothing changed");
    assert.equal((await amend(path, { results: [{ itemId: item, resultValue: 9, expectedRevision: 0 }] })).status, 409);

    const both = await Promise.all([amend(path, {}), amend(path2, { results: [{ itemId: item, resultValue: 8.5, expectedRevision: 1 }] })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const value = both[0]!.status === 200 ? "9" : "8.5";
    const now = (await call(tech, "GET", `/lab/orders/${o.id}`)).body as Order;
    assert.equal(now.status, "RELEASED"); assert.equal(now.reportVersion, 2); assert.equal(now.verification, "AMENDER");
    const h = await revisionsOf(o);
    assert.deepEqual(h.map((r) => [r.kind, Number(r.resultValue), r.reason]), [["ENTRY", 13, null], ["AMENDMENT", Number(value), "Wrong tube read"]]);

    const v2 = (await report(rec, o.id)).text;
    assert.match(v2, /Amended report, version 2, on \d\d \w+ \d{4}\. Reason: Wrong tube read/);
    assert.match(v2, new RegExp(`Haemoglobin: was 13 g/dL, corrected to ${value} g/dL \\(LOW\\)`));
    assert.match(v2, /Amended by Path P/); assert.match(v2, /Version 1, [^.]*released by Path Priya/);

    const [a] = await alertsOf(o, doc, "open");
    assert.equal(a!.kind, "CHANGED"); assert.equal(a!.previous!.value, "13 g/dL"); assert.equal(a!.mine, true);

    const ptok = await patientToken(app, p.phone);
    await app.inject({ method: "POST", url: `/patient/hospitals/${T.tenantId}/join`, headers: auth(ptok), payload: {} });
    const rep = (await app.inject({ method: "GET", url: "/patient/records", headers: auth(ptok) })).json().labReports.find((r: { id: string }) => r.id === o.id);
    assert.equal(rep.version, 2); assert.equal(rep.amendments[0].reason, "Wrong tube read"); assert.match(rep.amendments[0].changes[0].from, /13/);
    assert.equal(rep.items[0].resultedBy, undefined, "who typed it is not the patient's business");
    const ev = ((await call(doc, "GET", `/patients/${p.id}/history`)).body.events as { type: string; id: string; version: number; amendments: unknown[] }[]).find((e) => e.type === "LAB" && e.id === o.id)!;
    assert.equal(ev.version, 2); assert.equal(ev.amendments.length, 1);

    // Correcting your own correction needs someone else again.
    const first = both[0]!.status === 200 ? path : path2, second = first === path ? path2 : path;
    const redo = { results: [{ itemId: item, resultValue: 6, expectedRevision: 2 }], reason: "Read it again" };
    assert.equal((await amend(first, redo)).body.code, "SAME_PERSON");
    assert.equal((await revisionsOf(o)).length, 2, "a refused amendment leaves nothing behind");
    assert.equal((await amend(second, redo)).status, 200);
    const open = await alertsOf(o, doc, "open");
    assert.equal(open.length, 1); assert.equal(open[0]!.kind, "CRITICAL", "an amended value that is critical is a critical alert"); assert.equal(open[0]!.previous!.value, "13 g/dL", "from the value the doctor last had");
    assert.match((await report(rec, o.id)).text, /version 3.*Version 2.*Version 3/);
  });

  it("words the check honestly in every case", () => {
    const i = { version: 1, at: new Date(), firstAt: new Date(), by: null, verification: "NOT_RECORDED" };
    assert.deepEqual(verificationLines(null)[0], "Not verified");
    assert.match(verificationLines(i).join(" "), /Name not recorded.*was not recorded/);
  });
});

describe("limits and flags", () => {
  it("refuses limits that are the wrong way round, without touching anything else", async () => {
    const t = (n: number, extra: object) => call(path, "POST", "/lab/tests", { code: `RNG${n}`, name: `Range ${n}`, pricePaise: 100, ...extra });
    const bad: object[] = [{ refLow: 10, refHigh: 5 }, { critLow: 9, critHigh: 9 }, { refLow: 5, refHigh: 10, critLow: 6 }, { refLow: 5, refHigh: 10, critHigh: 9 }, { refLow: 5, critHigh: 4 }];
    for (const [i, b] of bad.entries()) assert.equal((await t(i, b)).status, 400, JSON.stringify(b));
    const ok = await t(9, { sampleType: "URINE", turnaroundHours: 12, refLow: 5, refHigh: 10, critLow: 2 });
    assert.equal(ok.status, 201);
    assert.equal((await call(path, "PATCH", `/lab/tests/${ok.body.id}`, { refLow: 12 })).status, 400, "checked against what is already there");
    const priced = await call(path, "PATCH", `/lab/tests/${ok.body.id}`, { pricePaise: 200 });
    assert.equal(priced.body.sampleType, "URINE", "a new price does not turn urine into blood"); assert.equal(priced.body.turnaroundHours, 12);
    assert.equal((await call(rec, "PATCH", `/lab/tests/${ok.body.id}`, { pricePaise: 1 })).status, 403);
    assert.equal((await call(other, "PATCH", `/lab/tests/${ok.body.id}`, { pricePaise: 1 })).status, 404);
  });

  it("leaves words unflagged, reads a number typed as words, and never calls a value normal without a range", async () => {
    const o = await collected(["HB", "MALARIA"]);
    const hb = o.items.find((i) => i.testName === "Haemoglobin")!, mal = o.items.find((i) => i !== hb)!;
    const r = await save(tech, o, [{ itemId: hb.id, resultText: "6.1" }, { itemId: mal.id, resultText: "Positive" }]);
    const got = (id: string) => (r.body as Order).items.find((i) => i.id === id)!;
    assert.equal(got(hb.id).flag, "CRITICAL_LOW", "typed as text, still caught"); assert.equal(got(mal.id).flag, null);
    assert.equal((await alertsOf(o)).length, 1);
    assert.match((await report(tech, o.id)).text, /Positive \*.*Not auto-flagged/);
    assert.equal((await save(tech, o, [{ itemId: mal.id, resultValue: 1, resultText: "Positive", expectedRevision: 1, reason: "Both given" }])).status, 400);
    assert.equal((await save(tech, o, [{ itemId: hb.id, resultValue: 6.1234, expectedRevision: 1, reason: "Finer reading" }])).status, 400, "never rounded silently");
    const none = { refLow: null, refHigh: null, critLow: null, critHigh: null };
    assert.equal(flagFor(5, none), null); assert.equal(flagFor(5, { ...none, critHigh: 5 }), "CRITICAL_HIGH"); assert.equal(flagFor(4, { ...none, critHigh: 5 }), null);
  });

  it("uses a hospital's own range for sex and age, frozen on the order, and never loses the critical limits", async () => {
    const id = (await call(path, "POST", "/lab/tests", { code: "BAND", name: "Banded test", pricePaise: 100, unit: "u", refLow: 10, refHigh: 20, critLow: 3, critHigh: 40 })).body.id as string;
    const put = (ranges: object[]) => call(path, "PUT", `/lab/tests/${id}/ranges`, { ranges });
    assert.equal((await put([{ sex: "FEMALE" }])).status, 400, "a row with no range says nothing");
    assert.equal((await put([{ sex: "FEMALE", refLow: 2, refHigh: 9 }])).status, 400, "the test's critical limit would fall inside it");
    assert.equal((await put([{ ageFrom: 0, ageTo: 17, refLow: 5, refHigh: 9 }, { ageFrom: 17, ageTo: 60, refLow: 6, refHigh: 9 }])).status, 400, "overlap");
    assert.equal((await put([{ sex: "FEMALE", ageFrom: 18, refLow: 8, refHigh: 15 }, { ageFrom: 0, ageTo: 17, refLow: 5, refHigh: 9, critLow: 4 }])).status, 200);
    for (const t of [rec, doc]) assert.equal((await call(t, "PUT", `/lab/tests/${id}/ranges`, { ranges: [] })).status, 403);
    assert.equal((await call(other, "PUT", `/lab/tests/${id}/ranges`, { ranges: [] })).status, 404);

    const woman = await newPatient({ gender: "FEMALE", dateOfBirth: "1990-01-01" });
    const o = await collected(["BAND"], { patientId: woman.id });
    assert.equal(o.items[0]!.refRange, "8 - 15"); assert.equal(o.items[0]!.rangeLabel, "Female, 18 years and over"); assert.equal(Number(o.items[0]!.critLow), 3);
    assert.equal((await put([])).status, 200);
    const r = await enter(o, 9);
    assert.equal(r.items[0]!.flag, "NORMAL", "judged by the range it was ordered with");
    assert.equal((await collected(["BAND"], { patientId: woman.id })).items[0]!.refRange, "10 - 20");
  });

  it("picks the band by completed age and falls back openly", () => {
    const L = { refLow: 1, refHigh: 2, critLow: null, critHigh: 9 };
    const band = (b: object) => ({ sex: null, ageUnit: "YEARS", ageFrom: null, ageTo: null, refLow: 5, refHigh: 6, critLow: null, critHigh: null, ...b });
    const test = { ...L, ranges: [band({ ageFrom: 0, ageTo: 17 }), band({ ageUnit: "DAYS", ageFrom: 0, ageTo: 28, refLow: 7 }), band({ sex: "MALE", ageFrom: 18, refLow: 4 })] };
    const on = new Date("2026-06-15T06:00:00Z");
    const at = (gender: string | null, dob: string | null) => limitsFor(test, { gender, dateOfBirth: dob ? new Date(`${dob}T00:00:00Z`) : null }, on);
    assert.equal(at("MALE", "2008-06-15").refLow, 4, "18 today"); assert.equal(at("MALE", "2008-06-16").refLow, 5, "18 tomorrow");
    assert.equal(at("MALE", "2008-06-15").critHigh, 9, "general critical limit kept");
    assert.equal(at(null, "2026-06-01").refLow, 7); assert.equal(at("FEMALE", "1990-01-01").rangeLabel, "General range");
    assert.equal(at(null, null).refLow, 1); assert.match(at(null, null).rangeLabel!, /not recorded/);
    assert.equal(ageIn("MONTHS", new Date("2026-01-31"), new Date("2026-02-28")), 0);
  });
});

describe("a test done by another laboratory", () => {
  it("says where the sample is, takes the report that comes back, and goes through the same check as every result", async () => {
    const o = await collected(["HB", "WBC"]), [first, second] = o.items as [Item, Item], url = `/lab/orders/${o.id}`;
    assert.equal((await call(rec, "POST", `${url}/outside`, { itemIds: [first.id], lab: "City Reference Lab" })).status, 403);
    assert.equal((await call(tech, "POST", `${url}/outside/received`, { itemIds: [first.id] })).status, 409, "it was not sent");
    const sent = await call(tech, "POST", `${url}/outside`, { itemIds: [first.id], lab: "City Reference Lab" });
    assert.equal(sent.status, 200); const it1 = (b: { items: unknown[] }) => (b.items as (Item & { outsideLab: string | null; outsideReceivedAt: string | null; outsideDocumentId: string | null })[]).find((i) => i.id === first.id)!;
    assert.deepEqual([it1(sent.body).outsideLab, it1(sent.body).outsideReceivedAt], ["City Reference Lab", null]);
    const patientId = (await call(tech, "GET", url)).body.patient.id, paper = async (p: string) => inTenant(T, (tx) => tx.patientDocument.create({ data: { tenantId: T.tenantId, patientId: p, kind: "LAB_REPORT", title: "Outside report", fileName: "r.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: `${Math.random()}`, storageKey: "none", uploadedBy: ids["tech"]! } }));
    const stranger = await inTenant(T, (tx) => tx.patient.create({ data: { tenantId: T.tenantId, patientNo: `OUT-${Date.now()}`, fullName: "Somebody Else" } }));
    assert.equal((await call(tech, "POST", `${url}/outside/received`, { itemIds: [first.id], documentId: (await paper(stranger.id)).id })).status, 404, "another patient's paper is refused");
    const doc1 = await paper(patientId), back = await call(tech, "POST", `${url}/outside/received`, { itemIds: [first.id], documentId: doc1.id });
    assert.equal(back.status, 200); assert.equal(back.body.status, "COLLECTED", "the other test is still open");
    assert.deepEqual([it1(back.body).outsideDocumentId, it1(back.body).resultText], [doc1.id, "See the report of City Reference Lab"]);
    assert.equal((await call(tech, "PUT", `${url}/results`, { results: [{ itemId: second.id, resultValue: 9 }] })).body.status, "RESULTED");
    assert.equal((await call(tech, "POST", `${url}/outside`, { itemIds: [second.id], lab: "Late Lab" })).status, 409, "a test with a result is not sent out");
    assert.match((await report(path, o.id)).text, /Done at City Reference Lab/);
    const shown = () => inTenant(T, (tx) => tx.patientDocument.findUniqueOrThrow({ where: { id: doc1.id }, select: { visibleToPatient: true } }));
    assert.equal((await shown()).visibleToPatient, false); assert.equal((await call(path, "POST", `${url}/release`, {})).status, 200); assert.equal((await shown()).visibleToPatient, true, "it goes out with the report that points to it");
  });
  it("starts again when the sample is rejected", async () => {
    const o = await collected(["HB"]), url = `/lab/orders/${o.id}`;
    await call(tech, "POST", `${url}/outside`, { itemIds: [o.items[0]!.id], lab: "City Reference Lab" });
    const r = await call(tech, "POST", `${url}/sample-reject`, { reason: "Clotted" }); assert.equal(r.status, 200);
    assert.equal((await call(tech, "GET", url)).body.items[0].outsideLab, null);
  });
});

describe("who can reach what", () => {
  it("another branch and another hospital get 404 on every step, and readers change nothing", async () => {
    const o = await enter(await collected(["HB"], { visit: true }), 5);
    const [a] = await alertsOf(o, doc);
    const steps: ["GET" | "POST" | "PUT", string, object | undefined][] = [
      ["GET", `/lab/orders/${o.id}`, undefined], ["GET", `/lab/orders/${o.id}/history`, undefined], ["GET", `/lab/orders/${o.id}/report.pdf`, undefined],
      ["POST", `/lab/orders/${o.id}/collect`, {}], ["PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0]!.id, resultValue: 9 }] }],
      ["POST", `/lab/orders/${o.id}/sample-reject`, { reason: "Clotted" }], ["POST", `/lab/orders/${o.id}/cancel`, { reason: "Patient left" }],
      ["POST", `/lab/alerts/${a!.id}/phone`, { informedName: "Dr X", informedAt: new Date().toISOString(), readBack: true }],
    ];
    const verify: typeof steps = [["POST", `/lab/orders/${o.id}/release`, {}], ["POST", `/lab/orders/${o.id}/amend`, { results: [{ itemId: o.items[0]!.id, resultValue: 9 }], reason: "Wrong tube" }], ["POST", `/lab/alerts/${a!.id}/acknowledge`, { action: "Seen it" }]];
    for (const [m, u, b] of steps) assert.equal((await call(far, m, u, b)).status, 404, `far ${m} ${u}`);
    for (const [m, u, b] of [...steps, ...verify]) assert.equal((await call(other, m, u, b)).status, 404, `other ${m} ${u}`);
    for (const [m, u, b] of [verify[0]!, verify[1]!]) assert.equal((await call(owner, m, u, b, { "x-branch-id": branch2 })).status, 404, "the branch chosen on screen counts");
    assert.equal((await alertsOf(o, far)).length, 0); assert.equal((await alertsOf(o, other)).length, 0);
    for (const t of [rec, nurse, doc]) for (const [m, u, b] of [...steps.filter((s) => s[0] !== "GET"), verify[0]!, verify[1]!]) assert.equal((await call(t, m, u, b)).status, 403, `${m} ${u}`);
    assert.equal(((await call(tech, "GET", `/lab/orders/${o.id}`)).body as Order).items[0]!.revision, 1);
    const scan = await call(far, "POST", "/scan", { code: o.orderNo });
    assert.equal(scan.body.outcome, "DENIED", "scanning a slip does not cross branches either");
  });

  it("the new role reaches existing hospitals, and a role a hospital made under the same key is left alone", async () => {
    const def = DEFAULT_ROLES.find((r) => r.key === "PATHOLOGIST")!;
    assert.ok(!def.permissions.includes("lab:write"));
    assert.ok(!DEFAULT_ROLES.find((r) => r.key === "LAB_TECH")!.permissions.includes("lab:verify"));
    assert.ok(DEFAULT_ROLES.find((r) => r.key === "ADMIN")!.permissions.includes("lab:verify")); assert.ok(!DEFAULT_ROLES.find((r) => r.key === "ADMIN")!.permissions.includes("lab:policy"));
    const row = { tenantId_key: { tenantId: O.tenantId, key: "PATHOLOGIST" } };
    await admin.tenantRole.update({ where: row, data: { isSystem: false, name: "Our pathologist", permissions: ["lab:read"] } });
    await ensureSystemRoles(admin, O.tenantId);
    assert.deepEqual((await admin.tenantRole.findUniqueOrThrow({ where: row })).permissions, ["lab:read"]);
    await admin.tenantRole.delete({ where: row });
    await ensureSystemRoles(admin, O.tenantId);
    assert.deepEqual((await admin.tenantRole.findUniqueOrThrow({ where: row })).permissions, def.permissions);
  });
});
