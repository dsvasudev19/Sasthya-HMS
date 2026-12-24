// A stand-in analyser sends HL7 and ASTM: what is taken, beside which order it stands, and that nothing of it is a result before a person has accepted it.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { convert, unitKey } from "../src/labMachines";
import type { TenantTx } from "@hms/db";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

type Reply = { status: number; body: any };
const inTenant = <R,>(x: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${x.tenantId}, true)`; return fn(tx); });
let app: Awaited<ReturnType<typeof makeApp>>, T: Fixture, U: Fixture, tok: Record<string, string>, hl: { id: string; key: string }, as: { id: string; key: string }, hb: string, glu: string, hbsag: string, patient: string, otherTok = "";
const ask = async (who: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object): Promise<Reply> => { const r = await app.inject({ method, url, headers: auth(tok[who] ?? who), payload }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
const ok = async (...a: Parameters<typeof ask>) => { const r = await ask(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const send = async (key: string, body: string, type = body.startsWith("MSH") ? "application/hl7-v2" : "text/x-astm"): Promise<Reply> => { const r = await app.inject({ method: "POST", url: "/webhooks/lab-results", headers: { authorization: `Device ${key}`, "content-type": type }, payload: body }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
let clock = 0;
/** One result over HL7; the time of measuring moves on, as it does on a machine. */
const oru = (label: string, code: string, value: string, unit = "g/dL", o: { status?: string; type?: string; at?: string } = {}) => `MSH|^~\\&|AN|LAB|||20261224100000||ORU^R01|M${++clock}|P|2.5.1\rPID|1||WRONG-ID^^^X||Wrongname^Real\rOBR|1||${label}|||\rOBX|1|${o.type ?? "NM"}|${code}^Name of ${code}||${value}|${unit}|||||${o.status ?? "F"}|||${o.at ?? new Date(Date.now() - 3_600_000 + clock * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14) + "+0000"}`;
const astm = (label: string, code: string, value: string, unit = "mg/dL") => `H|\\^&\rP|1\rO|1|${label}||^^^${code}|R\rR|1|^^^${code}|${value}|${unit}||N||F||||2026122410${String(++clock % 60).padStart(2, "0")}00\rL|1|N\r`;
const newOrder = async (testIds = [hb], collect = true, sampleBarcode?: string) => { const o = await ok("owner", "POST", "/lab/orders", { patientId: patient, testIds, payment: { method: "CASH" } }); if (collect) await ok("tech", "POST", `/lab/orders/${o.id}/collect`, sampleBarcode ? { sampleBarcode } : {}); return o as { id: string; orderNo: string; items: { id: string; testId: string }[] }; };
const bench = async (id: string) => ok("tech", "GET", `/lab/orders/${id}/bench`), open = async () => (await ok("tech", "GET", "/lab/machine-results")).results as any[];
const why = async (label: string) => (await open()).filter((r) => r.label === label).map((r) => r.why);

before(async () => {
  app = await makeApp(); T = await makeTenant("labmach"); U = await makeTenant("labmachb");
  for (const x of [T, U]) { await admin.tenant.update({ where: { id: x.tenantId }, data: { planCode: "UNLIMITED" } }); await admin.tenantFeatureOverride.create({ data: { tenantId: x.tenantId, feature: "lab_machines", enabled: true, setBy: x.doctor.id } }); clearTenantCache(x.tenantId); }
  tok = { owner: await staffToken(app, (await addStaff(T, "OWNER", "Lab Owner")).phone), tech: await staffToken(app, (await addStaff(T, "LAB_TECH", "Tech Tara")).phone), path: await staffToken(app, (await addStaff(T, "PATHOLOGIST", "Dr Path")).phone), desk: await staffToken(app, T.receptionist.phone) };
  otherTok = await staffToken(app, (await addStaff(U, "OWNER", "Other Owner")).phone);
  const test = async (code: string, more: object) => (await ok("owner", "POST", "/lab/tests", { code, name: `Test ${code}`, pricePaise: 10_000, ...more })).id;
  hb = await test("MHB", { unit: "g/dL", refLow: 12, refHigh: 16, critLow: 7, critHigh: 20, deltaPercent: 20 }); glu = await test("MGLU", { unit: "mg/dL", refLow: 70, refHigh: 140, critHigh: 500 }); hbsag = await test("MHBS", {});
  patient = (await ok("owner", "POST", "/patients", { fullName: "Mina Machine", dateOfBirth: "1980-01-01", gender: "FEMALE" })).id;
  const add = async (name: string, protocol: string) => { const r = await ok("path", "POST", "/lab/machines", { name, protocol, model: "Stand-in" }); return { id: r.machine.id, key: r.key }; };
  hl = await add("Cell counter", "HL7"); as = await add("Chemistry", "ASTM");
});
after(async () => { await cleanupTenant(T); await cleanupTenant(U); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("units and values", () => {
  it("are the same only where they are the same, and never guessed", () => {
    for (const [a, b] of [["10*3/uL", "×10³/µL"], ["x10^3/ul", "10*3/uL"], ["mg/dl", "mg/dL"], ["mmol / L", "mmol/L"], ["μmol/l", "umol/L"]]) assert.equal(unitKey(a!), unitKey(b!), `${a} ${b}`);
    for (const [a, b] of [["mU/L", "MU/L"], ["mg/dL", "g/dL"], ["mmol/L", "mg/dL"], ["10^3/uL", "10^6/uL"]]) assert.notEqual(unitKey(a!), unitKey(b!));
    const none = { unit: null, factor: null }, gdl = { unit: "g/dL", numeric: true }, c = (value: string, unit: string, code: object = none, test = gdl) => convert({ value, unit }, code as typeof none, test);
    assert.deepEqual([c("13.2", "g/dl"), c("132", "g/L"), c("13.2", ""), c("13.2", "", { unit: "g/dL", factor: null })], [{ value: 13.2, text: null }, "UNIT", "UNIT", { value: 13.2, text: null }]);
    const f = { unit: "g/L", factor: 0.1 }; assert.deepEqual([c("132", "g/L", f), c("132", "", f), c("13.2", "g/dL", f), c("8", "mmol/L", f), c("< 30", "g/L", f), c(">=250", "g/L", f)], [{ value: 13.2, text: null }, { value: 13.2, text: null }, { value: 13.2, text: null }, "UNIT", { value: null, text: "< 3" }, { value: null, text: ">= 25" }]);
    assert.deepEqual([c("---", "g/dL"), c("", "g/dL"), c("0.0001", "g/dL"), c("1.23456", "g/dL"), c("1,5", "g/dL"), c("9999999999", "g/dL")], ["VALUE", "VALUE", "VALUE", { value: 1.235, text: null }, "VALUE", "VALUE"]);
    assert.deepEqual([c("Negative", "", none, { unit: null, numeric: false } as never), c("1.2", "S/CO", none, { unit: null, numeric: false } as never), c("0.29", "", { unit: null, factor: null }, { unit: null, numeric: true } as never)], [{ value: null, text: "Negative" }, "UNIT", { value: 0.29, text: null }]);
  });
});

describe("the door", () => {
  it("needs the key of a machine in use, of this hospital, and the module", async () => {
    const msg = oru("X", "HGB", "13"); for (const k of ["nonsense", `${T.tenantId}.${"x".repeat(40)}`, `${U.tenantId}.${hl.key.split(".")[1]}`]) assert.equal((await send(k, msg)).status, 401, k);
    assert.equal((await send(hl.key, astm("X", "GLU", "5"))).status, 415); assert.equal((await send(as.key, oru("X", "HGB", "5"))).status, 415);
    const off = async (enabled: boolean) => { await admin.tenantFeatureOverride.updateMany({ where: { tenantId: T.tenantId, feature: "lab_machines" }, data: { enabled } }); clearTenantCache(T.tenantId); }; await off(false); try { assert.equal((await send(hl.key, msg)).status, 403); } finally { await off(true); }
    const extra = await ok("path", "POST", "/lab/machines", { name: "Old one", protocol: "HL7" }), id = extra.machine.id; const fresh = await ok("path", "POST", `/lab/machines/${id}/key`); assert.equal((await send(extra.key, msg)).status, 401, "the old key ends at once");
    assert.equal((await send(fresh.key, "MSH|^~\\&|A||||||ADT^A01|1|P|2.5")).status, 400); assert.match((await ok("path", "GET", "/lab/machines")).machines.find((m: { id: string }) => m.id === id).problem, /ADT/); await ok("path", "DELETE", `/lab/machines/${id}`); assert.equal((await send(fresh.key, msg)).status, 401);
    assert.ok(!JSON.stringify(await ok("path", "GET", "/lab/machines")).includes(hl.key.split(".")[1]!));
    assert.deepEqual([(await ask("tech", "POST", "/lab/machines", { name: "No", protocol: "HL7" })).status, (await ask("desk", "GET", "/lab/machines")).status, (await ask("path", "GET", `/lab/machines/${hl.id}/codes`)).status, (await ask(otherTok, "GET", `/lab/machines/${hl.id}/codes`)).status], [403, 403, 200, 404]);
  });
  it("refuses a message that is cut off, and answers HL7 with an ACK", async () => { assert.equal((await send(as.key, astm("X", "GLU", "5").replace(/L\|1\|N\r$/, ""))).status, 400); const r = await send(hl.key, oru("nobody", "ZZZ", "1")); assert.match(r.body, /MSA\|AA\|M\d+\|1 kept/); assert.ok(!/Wrongname/.test(r.body)); });
});

describe("a value from the machine", () => {
  it("waits for its code to be explained, is then placed by itself, and is no result yet", async () => {
    const o = await newOrder(); await send(hl.key, oru(o.orderNo, "HGB", "132", "g/L")); assert.deepEqual(await why(o.orderNo), ["CODE"]); assert.equal((await ok("path", "GET", "/lab/machines")).machines.find((m: any) => m.id === hl.id).unknownCodes >= 1, true);
    const known = (await ok("path", "GET", `/lab/machines/${hl.id}/codes`)).find((c: any) => c.code === "HGB"); assert.deepEqual([known.seenName, known.seenUnit, known.testId], ["Name of HGB", "g/L", null]);
    assert.equal((await ok("path", "PUT", `/lab/machines/${hl.id}/codes`, { code: "HGB", testId: hb })).placed, 0); assert.deepEqual(await why(o.orderNo), ["UNIT"], "a unit is not guessed");
    assert.equal((await ok("path", "PUT", `/lab/machines/${hl.id}/codes`, { code: "HGB", testId: hb, unit: "g/L", factor: 0.1 })).placed, 1); assert.deepEqual(await why(o.orderNo), []);
    const b = await bench(o.id); assert.deepEqual(b.fromMachine.map((x: any) => [x.value, x.rawValue, x.rawUnit, x.machine]), [["13.2", "132", "g/L", "Cell counter"]]); assert.deepEqual(b.deltas, [{ itemId: o.items[0]!.id, percent: 20 }]);
    const now = await ok("tech", "GET", `/lab/orders/${o.id}`); assert.deepEqual([now.status, now.items[0].resultValue], ["COLLECTED", null]); assert.equal((await ask("path", "POST", `/lab/orders/${o.id}/release`, {})).status, 409);
    const alerts = await inTenant(T, (tx) => tx.labResultAlert.count({ where: { orderId: o.id } })); assert.equal(alerts, 0); assert.ok(!JSON.stringify(await inTenant(T, (tx) => tx.labMachineResult.findMany())).includes("Wrong"), "no patient of the message is kept");
    const row = { itemId: o.items[0]!.id, resultValue: 13.2, machineResultId: b.fromMachine[0].id }; assert.equal((await ask("path", "PUT", `/lab/orders/${o.id}/results`, { results: [row] })).status, 403);
    assert.equal((await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [row] })).status, "RESULTED"); assert.deepEqual((await bench(o.id)).fromMachine, []);
    const kept = await inTenant(T, (tx) => tx.labMachineResult.findFirstOrThrow({ where: { id: row.machineResultId } })); assert.deepEqual([kept.status, kept.revision], ["ACCEPTED", 1]);
    await ok("path", "POST", `/lab/orders/${o.id}/release`, {}); await send(hl.key, oru(o.orderNo, "HGB", "90", "g/L")); assert.deepEqual(await why(o.orderNo), ["RELEASED"]); assert.equal(Number((await ok("tech", "GET", `/lab/orders/${o.id}`)).items[0].resultValue), 13.2);
  });
  it("comes once, however often it is sent", async () => {
    const o = await newOrder(), m = oru(o.orderNo, "HGB", "120", "g/L"); assert.match((await send(hl.key, m)).body, /1 kept/); assert.match((await send(hl.key, m)).body, /0 kept/); await Promise.all([1, 2, 3].map(() => send(hl.key, m))); assert.equal((await bench(o.id)).fromMachine.length, 1);
    const twice = oru(o.orderNo, "HGB", "121", "g/L"); const r = await Promise.all([send(hl.key, twice), send(hl.key, twice)]); assert.deepEqual(r.map((x) => /(\d) kept/.exec(x.body)![1]).sort(), ["0", "1"]);
    assert.equal((await send(hl.key, m.replace(/\|M\d+\|/, "|NEWID|"))).body.includes("0 kept"), true, "sent again under a new number");
  });
  it("raises the critical alert only when it is accepted, and keeps the second person", async () => {
    const o = await newOrder(); await send(hl.key, oru(o.orderNo, "HGB", "55", "g/L")); const count = () => inTenant(T, (tx) => tx.labResultAlert.count({ where: { orderId: o.id, kind: "CRITICAL" } })); assert.equal(await count(), 0);
    const [w] = (await bench(o.id)).fromMachine; await ok("owner", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0]!.id, resultValue: 5.5, machineResultId: w.id }] }); assert.equal(await count(), 1);
    assert.equal((await ask("owner", "POST", `/lab/orders/${o.id}/release`, {})).body.code, "SAME_PERSON"); await ok("path", "POST", `/lab/orders/${o.id}/release`, {});
  });
  it("can be sent back for another run, replaced by a typed one, and holds the release until somebody has looked", async () => {
    const o = await newOrder(), item = o.items[0]!.id; await send(hl.key, oru(o.orderNo, "HGB", "100", "g/L")); let [w] = (await bench(o.id)).fromMachine;
    assert.equal((await ask("tech", "POST", `/lab/machine-results/${w.id}/repeat`, { reason: "x" })).status, 400); await ok("tech", "POST", `/lab/machine-results/${w.id}/repeat`, { reason: "Clot in the tube" }); assert.equal((await ask("tech", "POST", `/lab/machine-results/${w.id}/repeat`, { reason: "Again" })).status, 409);
    assert.equal((await ask("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: item, resultValue: 10, machineResultId: w.id }] })).status, 409, "a value sent back cannot be accepted");
    await send(hl.key, oru(o.orderNo, "HGB", "130", "g/L")); [w] = (await bench(o.id)).fromMachine; await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: item, resultValue: 12.9, machineResultId: w.id }] });
    assert.equal((await inTenant(T, (tx) => tx.labMachineResult.findUniqueOrThrow({ where: { id: w.id } }))).status, "REPLACED");
    await send(hl.key, oru(o.orderNo, "HGB", "145", "g/L")); assert.equal((await ask("path", "POST", `/lab/orders/${o.id}/release`, {})).body.code, "MACHINE_WAITING"); [w] = (await bench(o.id)).fromMachine;
    assert.equal((await ask("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: item, resultValue: 14.5, machineResultId: w.id, expectedRevision: 1 }] })).body.code, "REASON_REQUIRED"); await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: item, resultValue: 14.5, machineResultId: w.id, expectedRevision: 1 }], reason: "Repeat run" }); await ok("path", "POST", `/lab/orders/${o.id}/release`, {});
  });
  it("is put with the others of its sample when that is rejected", async () => { const o = await newOrder(); await send(hl.key, oru(o.orderNo, "HGB", "100", "g/L")); await ok("tech", "POST", `/lab/orders/${o.id}/sample-reject`, { reason: "Haemolysed" }); assert.equal((await inTenant(T, (tx) => tx.labMachineResult.findFirstOrThrow({ where: { orderId: o.id } }))).status, "DISMISSED"); await send(hl.key, oru(o.orderNo, "HGB", "101", "g/L")); assert.deepEqual(await why(o.orderNo), ["NOT_COLLECTED"]); });
  it("moves when the hospital corrects what its code means", async () => {
    await ok("path", "PUT", `/lab/machines/${as.id}/codes`, { code: "SWAP", testId: hb, unit: "mg/dL", factor: 1 }); const o = await newOrder([hb, glu]); await send(as.key, astm(o.orderNo, "SWAP", "95")); assert.equal((await bench(o.id)).fromMachine[0].itemId, o.items.find((i) => i.testId === hb)!.id);
    await ok("path", "PUT", `/lab/machines/${as.id}/codes`, { code: "SWAP", testId: glu }); const b = await bench(o.id); assert.deepEqual(b.fromMachine.map((x: any) => [x.itemId, x.value]), [[o.items.find((i) => i.testId === glu)!.id, "95"]]);
    await ok("path", "PUT", `/lab/machines/${as.id}/codes`, { code: "SWAP", testId: null, ignored: true }); assert.deepEqual([(await bench(o.id)).fromMachine, await why(o.orderNo)], [[], []]); assert.equal((await send(as.key, astm(o.orderNo, "SWAP", "96"))).body.ignored, 1);
  });
});

describe("what belongs nowhere", () => {
  it("is listed with its reason, and never put with a patient by guess", async () => {
    await ok("path", "PUT", `/lab/machines/${as.id}/codes`, { code: "GLU", testId: glu }); const not = await newOrder([hb]), before = await newOrder([glu], false);
    for (const [label, message, reason] of [["", astm("", "GLU", "90"), "NO_LABEL"], ["LAB-1999-00001", astm("LAB-1999-00001", "GLU", "90"), "UNKNOWN_LABEL"], [not.orderNo, astm(not.orderNo, "GLU", "90"), "NOT_ORDERED"], [before.orderNo, astm(before.orderNo, "GLU", "90"), "NOT_COLLECTED"], ["CTRL", astm("CTRL", "GLU", "90").replace("|R\rR", "|R||||||Q\rR"), "CONTROL_UNKNOWN"]] as const) { const r = await send(as.key, message); assert.deepEqual([r.status, r.body.exceptions], [200, 1], JSON.stringify(r.body)); assert.deepEqual(await why(label), [reason], label); }
    const o = await newOrder([glu]); await send(as.key, astm(o.orderNo, "GLU", "high")); await send(as.key, astm(o.orderNo, "GLU", "90").replace("||F||", "||P||")); assert.deepEqual((await why(o.orderNo)).sort(), ["NOT_FINAL", "VALUE"]);
    const late = (await open()).find((r) => r.label === before.orderNo); await ok("tech", "POST", `/lab/orders/${before.id}/collect`, {}); assert.deepEqual(await ok("tech", "POST", `/lab/machine-results/${late.id}/retry`), { placed: true, orderId: before.id, words: null });
    const lost = (await open()).find((r) => r.label === "LAB-1999-00001"); assert.equal((await ok("tech", "POST", `/lab/machine-results/${lost.id}/retry`)).placed, false); assert.equal((await ask("path", "POST", `/lab/machine-results/${lost.id}/dismiss`, { reason: "Test tube" })).status, 403); assert.equal((await ask(otherTok, "POST", `/lab/machine-results/${lost.id}/dismiss`, { reason: "Test tube" })).status, 404);
    await ok("tech", "POST", `/lab/machine-results/${lost.id}/dismiss`, { reason: "A trial run" }); assert.deepEqual(await why("LAB-1999-00001"), []); assert.equal((await send(as.key, astm("LAB-1999-00001", "GLU", "90"))).body.exceptions, 1, "another run is another value");
  });
  it("one tube for two orders goes to the one with the test, or is asked about", async () => {
    const a = await newOrder([hb], true, "TUBE-77"), b = await newOrder([glu], true, "TUBE-77"); await send(as.key, astm("tube-77", "GLU", "99")); assert.equal((await bench(b.id)).fromMachine.length, 1); assert.equal((await bench(a.id)).fromMachine.length, 0); await newOrder([glu], true, "TUBE-77"); await send(as.key, astm("TUBE-77", "GLU", "98")); assert.deepEqual(await why("TUBE-77"), ["AMBIGUOUS"]);
  });
  it("does not reach the order of another hospital with the same number", async () => {
    const t2 = (await ok(otherTok, "POST", "/lab/tests", { code: "MGLU", name: "Glucose", pricePaise: 1000, unit: "mg/dL" })).id, p2 = (await ok(otherTok, "POST", "/patients", { fullName: "Other Person", dateOfBirth: "1980-01-01", gender: "MALE" })).id, o2 = await ok(otherTok, "POST", "/lab/orders", { patientId: p2, testIds: [t2], payment: { method: "CASH" }, sampleBarcode: "SHARED-1" }); await ok(otherTok, "POST", `/lab/orders/${o2.id}/collect`, {});
    await send(as.key, astm("SHARED-1", "GLU", "90")); assert.deepEqual(await why("SHARED-1"), ["UNKNOWN_LABEL"]); assert.equal((await ok(otherTok, "GET", `/lab/orders/${o2.id}/bench`)).fromMachine.length, 0); assert.equal((await ask("tech", "GET", `/lab/orders/${o2.id}/bench`)).status, 404); assert.equal((await ok(otherTok, "GET", "/lab/machine-results")).results.length, 0);
  });
});

describe("a question from the machine", () => {
  it("is answered with the tests it can do, and no name", async () => {
    const o = await newOrder([hb, glu]), ask2 = (label: string) => send(as.key, `H|\\^&\rQ|1|^${label}||ALL||||||||O\rL|1|N\r`); const r = await ask2(o.orderNo); assert.equal(r.status, 200); assert.match(r.body, new RegExp(`O\\|1\\|${o.orderNo}\\|\\|\\^\\^\\^GLU\\|`)); assert.ok(!/Mina|HGB/.test(r.body));
    await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items.find((i) => i.testId === glu)!.id, resultValue: 100 }] }); assert.match((await ask2(o.orderNo)).body, /\rL\|1\|I/); assert.match((await ask2("UNKNOWN")).body, /^H.*\rL\|1\|I\r$/);
  });
  it("a result in words is taken for a test that is answered in words", async () => { await ok("path", "PUT", `/lab/machines/${hl.id}/codes`, { code: "HBSAG", testId: hbsag }); const o = await newOrder([hbsag]); await send(hl.key, oru(o.orderNo, "HBSAG", "NEG^Non-reactive", "", { type: "CWE" })); const [w] = (await bench(o.id)).fromMachine; assert.equal(w.value, "Non-reactive"); await ok("tech", "PUT", `/lab/orders/${o.id}/results`, { results: [{ itemId: o.items[0]!.id, resultText: "Non-reactive", machineResultId: w.id }] }); assert.equal((await inTenant(T, (tx) => tx.labMachineResult.findUniqueOrThrow({ where: { id: w.id } }))).status, "ACCEPTED"); });
});
