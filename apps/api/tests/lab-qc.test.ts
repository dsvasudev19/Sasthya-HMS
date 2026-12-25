// Controls: daily values by hand and from an analyser, what the rules do with them, and when a report waits for them.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type Reply = { status: number; body: any };
const inTenant = <R,>(x: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${x.tenantId}, true)`; return fn(tx); });
let app: Awaited<ReturnType<typeof makeApp>>, T: Fixture, U: Fixture, tok: Record<string, string>, hb: string, glu: string, patient: string, c1: string, c2: string, t1: string, t2: string;
const ask = async (who: string, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object): Promise<Reply> => { const r = await app.inject({ method, url, headers: auth(tok[who]!), payload }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.rawPayload }; };
const ok = async (...a: Parameters<typeof ask>) => { const r = await ask(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const later = "2030-01-31", ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const control = async (name: string, level: string, more: object = {}) => (await ok("path", "POST", "/lab/qc/controls", { name, level, lot: "L-1", expiresOn: later, ...more })).id as string;
const targets = async (id: string, list: object[]) => { await ok("path", "PUT", `/lab/qc/controls/${id}/targets`, { targets: list }); return (await ok("tech", "GET", "/lab/qc")).controls.find((c: any) => c.id === id).targets as { id: string; testId: string }[]; };
const measure = async (entries: [string, number][], hoursAgo = 0) => (await ok("tech", "POST", "/lab/qc/results", { entries: entries.map(([targetId, value]) => ({ targetId, value })), ...(hoursAgo ? { measuredAt: ago(hoursAgo) } : {}) })).results as { id: string; targetId: string; outcome: string; rules: string[] }[];
const order = async (testIds: string[]) => { const o = await ok("owner", "POST", "/lab/orders", { patientId: patient, testIds, payment: { method: "CASH" } }); await ok("tech", "POST", `/lab/orders/${o.id}/collect`, {}); await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: o.items.map((i: any) => ({ itemId: i.id, resultValue: 13 })) }); return o as { id: string; orderNo: string; items: { id: string }[] }; };
const clear = () => inTenant(T, async (tx) => { await tx.labMachineResult.deleteMany(); await tx.labControlResult.deleteMany(); });

before(async () => {
  app = await makeApp(); T = await makeTenant("labqc"); U = await makeTenant("labqcb"); for (const x of [T, U]) await admin.tenant.update({ where: { id: x.tenantId }, data: { planCode: "UNLIMITED" } });
  tok = { owner: await staffToken(app, (await addStaff(T, "OWNER", "Lab Owner")).phone), tech: await staffToken(app, (await addStaff(T, "LAB_TECH", "Tech Tara")).phone), path: await staffToken(app, (await addStaff(T, "PATHOLOGIST", "Dr Path")).phone), desk: await staffToken(app, T.receptionist.phone), other: await staffToken(app, (await addStaff(U, "OWNER", "Other")).phone) };
  const test = async (code: string) => (await ok("owner", "POST", "/lab/tests", { code, name: `Test ${code}`, pricePaise: 10_000, unit: "g/dL", refLow: 12, refHigh: 16 })).id; hb = await test("QHB"); glu = await test("QGLU");
  patient = (await ok("owner", "POST", "/patients", { fullName: "Quality Person", dateOfBirth: "1980-01-01", gender: "FEMALE" })).id;
  c1 = await control("Tri-level", "1"); c2 = await control("Tri-level", "2"); [{ id: t1 }] = await targets(c1, [{ testId: hb, mean: 10, sd: 0.5 }]) as [{ id: string; testId: string }]; [{ id: t2 }] = await targets(c2, [{ testId: hb, mean: 15, sd: 0.5 }]) as [{ id: string; testId: string }];
});
after(async () => { await cleanupTenant(T); await cleanupTenant(U); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("materials and targets", () => {
  it("are set up by those who may, for this hospital and branch", async () => {
    assert.deepEqual([(await ask("tech", "POST", "/lab/qc/controls", { name: "Xx", level: "1", lot: "1", expiresOn: later })).status, (await ask("desk", "GET", "/lab/qc")).status, (await ask("other", "PATCH", `/lab/qc/controls/${c1}`, { name: "Mine" })).status, (await ask("other", "PUT", `/lab/qc/controls/${c1}/targets`, { targets: [] })).status, (await ask("other", "POST", "/lab/qc/results", { entries: [{ targetId: t1, value: 10 }] })).status], [403, 403, 404, 404, 404]);
    for (const bad of [{ expiresOn: "2020-01-01" }, { expiresOn: "2030-02-31" }, { label: "LAB-2026-00001" }, { lot: "" }]) assert.equal((await ask("path", "POST", "/lab/qc/controls", { name: "Bad", level: "1", lot: "1", expiresOn: later, ...bad })).status, 400, JSON.stringify(bad));
    for (const bad of [{ sd: 0 }, { sd: -1 }, { mean: 1.23456 }]) assert.equal((await ask("path", "PUT", `/lab/qc/controls/${c1}/targets`, { targets: [{ testId: hb, mean: 10, sd: 1, ...bad }] })).status, 400);
    const x = await control("Labelled", "1", { label: "QC-A" }); assert.equal((await ask("path", "POST", "/lab/qc/controls", { name: "Second", level: "1", lot: "1", expiresOn: later, label: "qc-a" })).status, 409); await ok("path", "PATCH", `/lab/qc/controls/${x}`, { ended: true }); await control("Second", "1", { label: "qc-a" });
  });
  it("a changed target starts a new one and keeps the old with its values", async () => {
    const c = await control("Moving", "1"), [a] = await targets(c, [{ testId: glu, mean: 5, sd: 1 }]); await measure([[a!.id, 8.5]]); const [same] = await targets(c, [{ testId: glu, mean: 5, sd: 1 }]); assert.equal(same!.id, a!.id); const [b] = await targets(c, [{ testId: glu, mean: 6, sd: 1 }]); assert.notEqual(b!.id, a!.id);
    assert.equal((await ask("tech", "POST", "/lab/qc/results", { entries: [{ targetId: a!.id, value: 5 }] })).status, 404); const list = (await ok("tech", "GET", `/lab/qc/results?testId=${glu}`)).results; assert.deepEqual([list[0].mean, list[0].outcome], [5, "REJECTED"]); await ok("path", "PATCH", `/lab/qc/controls/${c}`, { ended: true });
  });
});

describe("daily values", () => {
  it("are judged against those before them, and a failure asks what was done", async () => {
    await clear(); const say = async (...a: Parameters<typeof measure>) => (await measure(...a)).map((r) => [r.outcome, r.rules.join()]);
    assert.deepEqual(await say([[t1, 10.2], [t2, 15.1]], 50), [["OK", ""], ["OK", ""]]); assert.deepEqual(await say([[t1, 11.1]], 26), [["WARNING", "1-2s"]]); const [bad] = await measure([[t1, 11.1]], 25); assert.deepEqual([bad!.outcome, bad!.rules], ["REJECTED", ["2-2s"]]);
    let q = await ok("tech", "GET", "/lab/qc"); assert.equal(q.groups.find((g: any) => g.testId === hb).state, "FAILED"); assert.equal(q.needAction.length, 1);
    assert.equal((await ask("tech", "POST", `/lab/qc/results/${bad!.id}/action`, { action: "" })).status, 400); await ok("tech", "POST", `/lab/qc/results/${bad!.id}/action`, { action: "New reagent opened and calibrated" }); assert.equal((await ask("tech", "POST", `/lab/qc/results/${bad!.id}/action`, { action: "Something else" })).status, 409);
    q = await ok("tech", "GET", "/lab/qc"); assert.equal(q.needAction.length, 0); assert.equal(q.groups.find((g: any) => g.testId === hb).state, "FAILED", "a sentence passes no control");
    assert.deepEqual(await say([[t1, 11.1]], 3), [["WARNING", "1-2s"]], "counted afresh after the corrective action"); assert.equal((await ok("tech", "GET", "/lab/qc")).groups.find((g: any) => g.testId === hb).state, "MISSING", "level 2 was last measured two days ago"); await measure([[t2, 15]]); assert.equal((await ok("tech", "GET", "/lab/qc")).groups.find((g: any) => g.testId === hb).state, "OK");
  });
  it("R-4s looks only within a run, as long as the hospital says", async () => {
    await clear(); await measure([[t1, 11.1]], 4); assert.deepEqual((await measure([[t2, 13.9]], 2))[0]!.rules, ["1-2s"]); await clear(); await ok("owner", "PATCH", "/lab/settings", { qcRunMinutes: 180 }); await measure([[t1, 11.1]], 4); assert.deepEqual((await measure([[t2, 13.9]], 2))[0]!.rules, ["R-4s"]); await ok("owner", "PATCH", "/lab/settings", { qcRunMinutes: 60 }); await clear(); assert.deepEqual((await measure([[t1, 11.1], [t2, 13.9]])).map((r) => r.outcome).sort(), ["REJECTED", "WARNING"]);
  });
  it("two people at once see each other's value", async () => { await clear(); await measure([[t1, 11.1]], 5); const r = await Promise.all([measure([[t1, 10.6]]), measure([[t1, 10.6]]), measure([[t1, 10.6]])]); assert.deepEqual(r.map((x) => x[0]!.outcome).sort(), ["OK", "OK", "REJECTED"], "the third of them is the fourth above 1 SD"); });
  it("a wrong one is taken out with a reason, by those who set controls up, and stays in sight", async () => {
    await clear(); const [r] = await measure([[t1, 100]]); assert.equal((await ask("tech", "POST", `/lab/qc/results/${r!.id}/withdraw`, { reason: "Typing mistake" })).status, 403); await ok("path", "POST", `/lab/qc/results/${r!.id}/withdraw`, { reason: "Typing mistake" }); assert.equal((await ask("path", "POST", `/lab/qc/results/${r!.id}/withdraw`, { reason: "Typing mistake" })).status, 409);
    const [x] = (await ok("tech", "GET", `/lab/qc/results?testId=${hb}`)).results; assert.deepEqual([x.value, x.withdrawn.reason, x.withdrawn.by], [100, "Typing mistake", "Dr Path"]); assert.equal((await measure([[t1, 10]]))[0]!.outcome, "OK");
  });
  it("are not entered for tomorrow, twice in one go, or on an expired lot", async () => {
    assert.equal((await ask("tech", "POST", "/lab/qc/results", { entries: [{ targetId: t1, value: 10 }], measuredAt: ago(-2) })).status, 400); assert.equal((await ask("tech", "POST", "/lab/qc/results", { entries: [{ targetId: t1, value: 10 }, { targetId: t1, value: 10 }] })).status, 400); assert.equal((await ask("desk", "POST", "/lab/qc/results", { entries: [{ targetId: t1, value: 10 }] })).status, 403);
    const c = await control("Short", "1"), [t] = await targets(c, [{ testId: glu, mean: 5, sd: 1 }]); await inTenant(T, (tx) => tx.labControl.update({ where: { id: c }, data: { expiresOn: new Date("2026-01-01") } })); assert.equal((await ask("tech", "POST", "/lab/qc/results", { entries: [{ targetId: t!.id, value: 5 }] })).body.code, "CONTROL_EXPIRED"); await ok("path", "PATCH", `/lab/qc/controls/${c}`, { ended: true });
  });
});

describe("a report and its controls", () => {
  it("warns by default, holds the report back where the hospital wants it, and leaves tests without controls alone", async () => {
    await clear(); const [bad] = await measure([[t1, 12], [t2, 15]]).then((r) => r.filter((x) => x.targetId === t1)); assert.equal(bad!.outcome, "REJECTED"); const o = await order([hb]), b = await ok("path", "GET", `/lab/orders/${o.id}/bench`); assert.deepEqual([b.qc[0].state, b.qc[0].holds, b.qcBlocksRelease], ["FAILED", true, false]); assert.match(b.qc[0].words, /Tri-level 1 failed \(1-3s\)/);
    await ok("path", "POST", `/lab/orders/${o.id}/release`, {}); assert.deepEqual((await inTenant(T, (tx) => tx.auditLog.findFirstOrThrow({ where: { action: "lab.release", entityId: o.id } }))).meta, { verification: "SECOND_PERSON", controls: ["Test QHB: FAILED"] });
    assert.equal((await ask("tech", "PATCH", "/lab/settings", { qcBlocksRelease: true })).status, 403); await ok("owner", "PATCH", "/lab/settings", { qcBlocksRelease: true });
    try {
      const held = await order([hb]), r = await ask("path", "POST", `/lab/orders/${held.id}/release`, {}); assert.deepEqual([r.status, r.body.code], [409, "QC_HOLD"]); await ok("path", "POST", `/lab/orders/${(await order([glu])).id}/release`, {});
      await ok("tech", "POST", `/lab/qc/results/${bad!.id}/action`, { action: "Probe cleaned" }); assert.equal((await ask("path", "POST", `/lab/orders/${held.id}/release`, {})).body.code, "QC_HOLD"); await measure([[t1, 10], [t2, 15]]); await ok("path", "POST", `/lab/orders/${held.id}/release`, {});
      const amended = await ask("path", "POST", `/lab/orders/${held.id}/amend`, { results: [{ itemId: held.items[0]!.id, resultValue: 12.5, expectedRevision: 1 }], reason: "Wrong tube read" }); assert.equal(amended.status, 200, "correcting a wrong report never waits");
      await clear(); const none = await order([hb]); assert.match((await ask("path", "POST", `/lab/orders/${none.id}/release`, {})).body.error, /not measured in the last 24 hours/);
    } finally { await ok("owner", "PATCH", "/lab/settings", { qcBlocksRelease: false }); }
  });
});

describe("controls on an analyser", () => {
  it("are known by their label, judged, and hold only what that machine measured", async () => {
    await clear(); await admin.tenantFeatureOverride.create({ data: { tenantId: T.tenantId, feature: "lab_machines", enabled: true, setBy: T.doctor.id } }); clearTenantCache(T.tenantId);
    const m = await ok("path", "POST", "/lab/machines", { name: "Counter", protocol: "ASTM" }), id = m.machine.id; await ok("path", "PUT", `/lab/machines/${id}/codes`, { code: "HGB", testId: hb, unit: "g/L", factor: 0.1 }); let min = 0;
    const send = async (label: string, value: string, q = false) => { const r = await app.inject({ method: "POST", url: "/webhooks/lab-results", headers: { authorization: `Device ${m.key}`, "content-type": "text/x-astm" }, payload: `H|\\^&\rP|1\rO|1|${label}||^^^HGB|R||||||${q ? "Q" : "N"}\rR|1|^^^HGB|${value}|g/L||||F||||${new Date(Date.now() + 19_800_000 - 3_600_000 + ++min * 60_000).toISOString().replace(/[-:T]/g, "").slice(0, 14)}\rL|1\r` }); return r.json(); };
    const c = await control("On machine", "1", { label: "QC-HB1" }); assert.equal((await send("QC-HB1", "100")).exceptions, 1); assert.equal((await ok("tech", "GET", "/lab/machine-results")).results[0].why, "NO_TARGET"); await targets(c, [{ testId: hb, machineId: id, mean: 10, sd: 0.2 }]);
    assert.equal((await send("qc-hb1", "101", true)).controls, 1); assert.equal((await send("QC-HB1", "110")).controls, 1); const list = (await ok("tech", "GET", `/lab/qc/results?testId=${hb}&machineId=${id}`)).results; assert.deepEqual(list.map((r: any) => [r.value, r.outcome, r.byMachine]), [[10.1, "OK", true], [11, "REJECTED", true]]);
    await measure([[t1, 10], [t2, 15]]); await ok("owner", "PATCH", "/lab/settings", { qcBlocksRelease: true });
    try {
      const o = await ok("owner", "POST", "/lab/orders", { patientId: patient, testIds: [hb], payment: { method: "CASH" } }); await ok("tech", "POST", `/lab/orders/${o.id}/collect`, {}); await send(o.orderNo, "130"); const [w] = (await ok("tech", "GET", `/lab/orders/${o.id}/bench`)).fromMachine; await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0].id, resultValue: 13, machineResultId: w.id }] });
      assert.match((await ask("path", "POST", `/lab/orders/${o.id}/release`, {})).body.error, /Counter: On machine 1 failed/); const hand = await order([hb]), b = await ok("path", "GET", `/lab/orders/${hand.id}/bench`); assert.deepEqual([b.qc[0].state, b.qc[0].holds], ["FAILED", false]); await ok("path", "POST", `/lab/orders/${hand.id}/release`, {});
      await send("QC-HB1", "100"); await ok("path", "POST", `/lab/orders/${o.id}/release`, {});
    } finally { await ok("owner", "PATCH", "/lab/settings", { qcBlocksRelease: false }); }
  });
  it("the month is on paper and in a spreadsheet, with failures nobody has answered", async () => {
    await ok("tech", "POST", "/lab/qc/notes", { text: "Yearly service by the supplier" }); assert.equal((await ok("tech", "GET", "/lab/qc/notes"))[0].by, "Tech Tara"); const month = new Date(Date.now() + 19_800_000).toISOString().slice(0, 7);
    const pdf = await ok("path", "GET", `/lab/qc/report.pdf?month=${month}`) as Buffer; assert.equal(pdf.subarray(0, 4).toString(), "%PDF"); assert.ok(pdf.length > 5000); assert.equal((await ok("path", "GET", "/lab/qc/report.pdf?month=2020-01") as Buffer).subarray(0, 4).toString(), "%PDF"); assert.equal((await ask("path", "GET", "/lab/qc/report.pdf?month=2020-13")).status, 400);
    const csv = (await ok("path", "GET", `/lab/qc/export.csv?month=${month}`) as Buffer).toString(); assert.match(csv, /Counter,On machine,1,L-1,2030-01-31,10,0.2,11,g\/dL,Failed,1-3s/); assert.equal((await ask("desk", "GET", `/lab/qc/export.csv?month=${month}`)).status, 403);
  });
});
