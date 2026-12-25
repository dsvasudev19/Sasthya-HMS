// A stand-in for the gateway of a monitor and a ventilator: what it may send, whose reading it becomes, and that none of it is on the chart before a nurse has looked.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ackFor, hl7Time, Hl7Error, parseOru } from "@hms/device-messages/hl7";
import { factorOf } from "../src/icu/devices";
import { labFactor } from "../src/icu/settings";
import { clearTenantCache } from "../src/gates";
import { admin, appDb, cleanupTenant, makeApp } from "./helpers";
import { ago, icuHospital } from "./icuKit";

let app: Awaited<ReturnType<typeof makeApp>>, H: Awaited<ReturnType<typeof icuHospital>>, monitor: { id: string; key: string }, a: { id: string; patientNo: string }, b: { id: string; patientNo: string };
const send = async (key: string, body: object | string, type = typeof body === "string" ? "application/hl7-v2" : "application/json") => { const r = await app.inject({ method: "POST", url: "/webhooks/icu-readings", headers: { authorization: `Device ${key}`, "content-type": type }, payload: body as string }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
const reading = (code: string, value: number | string, unit: string, at = ago(2)) => ({ code, value, unit, at });
const rows = (where: object = {}) => H.inTenant((tx) => tx.icuDeviceReading.findMany({ where, orderBy: [{ observedAt: "asc" }, { field: "asc" }] }));
before(async () => {
  app = await makeApp(); H = await icuHospital(app, "icudev");
  const d = await H.ok("owner", "POST", "/icu/devices", { name: "Monitor 1", kind: "MONITOR", keepMinutes: 1, mapping: { MDC_ECG_HEART_RATE: { field: "pulse" }, "150037": { field: "abpSystolic", unit: "mmHg" }, "150038": { field: "abpDiastolic", unit: "mmHg" } } }); monitor = { id: d.device.id, key: d.key };
  a = await H.admit("Bed One", "ICU-01", { hoursAgo: 30 }); b = await H.admit("Bed Two", "ICU-02", { hoursAgo: 30 });
});
after(async () => { await cleanupTenant(H.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("reading HL7 v2", () => {
  const msg = "MSH|^~\\&|GW|ICU|||20261224140005+0530||ORU^R01^ORU_R01|77|P|2.6\rPID|||SUN-1^^^H~ALT&9^^^X||X^Y\rPV1||I|ICU^^ICU-01\rOBR|1||||||20261224140000+0530\rOBX|1|NM|147842^MDC_ECG_HEART_RATE^MDC||88|/min^bpm|||||F\rOBX|2|ST|1^Note||a\\F\\b \\T\\ c||||||X|||20261224133000+0000\r";
  it("takes the parts it needs, whatever ends the lines", () => {
    for (const t of [msg, msg.replaceAll("\r", "\n"), msg.replaceAll("\r", "\r\n"), `\u000b${msg}\u001c\r`]) {
      const m = parseOru(t); assert.deepEqual([m.controlId, m.version, m.bed, m.patientIds], ["77", "2.6", "ICU-01", ["SUN-1", "ALT&9"]]);
      assert.deepEqual(m.observations.map((o) => [o.code, o.value, o.unit, o.status, o.at?.toISOString()]), [["147842", "88", "/min", "F", "2026-12-24T08:30:00.000Z"], ["1", "a|b & c", "", "X", "2026-12-24T13:30:00.000Z"]]);
    }
  });
  it("uses the separators the message names", () => assert.equal(parseOru("MSH#*~\\&#GW####20261224##ORU*R01#5#P#2.4\rPV1##I#W*1*B9").bed, "B9"));
  it("refuses what is not one ORU^R01 about one patient", () => { for (const t of ["", "hello", msg.replace("ORU^R01^ORU_R01", "ADT^A01"), msg.replace("|77|", "||"), `${msg}PID|||OTHER`]) assert.throws(() => parseOru(t), Hl7Error); });
  it("reads times with and without a zone, and none that does not exist", () => { assert.equal(hl7Time("202612241400")?.toISOString(), "2026-12-24T08:30:00.000Z"); assert.equal(hl7Time("20261224140001.123-0500")?.toISOString(), "2026-12-24T19:00:01.000Z"); for (const t of ["20261331140000", "20261224", "20261224250000", "", "now"]) assert.equal(hl7Time(t), null); });
  it("answers with the control id of the message, and nothing that breaks out of its field", () => { const r = ackFor(parseOru(msg), "AR", "no|way^x\rMSH", new Date("2026-12-24T08:30:00Z")).split("\r"); assert.match(r[0]!, /^MSH\|\^~\\&\|SWASTHYA\|.*\|ACK\^R01\|/); assert.equal(r[1], "MSA|AR|77|no\\F\\way\\S\\x MSH"); });
});

describe("units", () => {
  it("are turned into the chart's own or refused", () => {
    assert.deepEqual([factorOf("abpSystolic", "mm[Hg]"), factorOf("abpSystolic", "kPa"), factorOf("peep", "cmH2O"), factorOf("peep", "mbar"), factorOf("tidalOut", "L"), factorOf("minuteVolume", "L/min"), factorOf("temperatureC", "°F"), factorOf("pulse", ""), factorOf("fio2", "1")], [1, 7.50062, 1, 1.01972, 1000, 1, null, null, null]);
  });
  it("of the laboratory likewise", () => { assert.deepEqual([labFactor("creatinine", "mg/dL"), labFactor("platelets", "×10³/µL"), labFactor("platelets", "10^3/uL"), labFactor("platelets", "lakh/cumm"), labFactor("platelets", "/cumm"), labFactor("bilirubin", "g/L"), labFactor("creatinine", null)], [1, 1, 1, 100, 0.001, null, null]); assert.ok(Math.abs(labFactor("creatinine", "µmol/L")! * 88.4 - 1) < 0.001); assert.ok(Math.abs(labFactor("bilirubin", "umol/L")! * 17.1 - 1) < 0.001); });
});

describe("what a gateway sends", () => {
  it("needs a key that is known, for a device at a bed", async () => {
    for (const k of ["nonsense", `${H.T.tenantId}.${"x".repeat(40)}`, `00000000-0000-4000-8000-000000000000.${"x".repeat(40)}`]) assert.equal((await send(k, { readings: [reading("pulse", 80, "bpm")] })).status, 401);
    assert.equal((await send(monitor.key, { readings: [reading("pulse", 80, "bpm")] })).body.code, "NO_BED");
    assert.equal((await H.ask("desk", "POST", `/icu/devices/${monitor.id}/bed`, { bedId: H.bed("ICU-01") })).status, 403); assert.equal((await H.ask("nurse", "POST", `/icu/devices/${monitor.id}/bed`, { bedId: H.bed("GEN-01") })).status, 404, "only a bed of intensive care");
    await H.ok("nurse", "POST", `/icu/devices/${monitor.id}/bed`, { bedId: H.bed("ICU-01") });
    await H.inTenant((tx) => tx.icuDeviceBed.updateMany({ data: { fromAt: new Date(Date.now() - 20 * 3_600_000) } }));
    assert.ok(!JSON.stringify(await H.ok("owner", "GET", "/icu/devices")).includes(monitor.key.split(".")[1]!)); assert.equal((await H.ask("nurse", "GET", "/icu/devices")).status, 403);
  });
  it("keeps what it can read, says what it left out, and adds nothing when it is sent again", async () => {
    const body = { messageId: "1", bed: "icu 01", patientNo: a.patientNo, readings: [reading("MDC_ECG_HEART_RATE", 88, "bpm"), reading("150037", "118", ""), reading("spo2", 97.4, "%"), reading("fio2", 0.4, "1"), reading("XYZ", 1, "%"), reading("etco2", 900, "mmHg"), reading("peep", "high", "cmH2O"), reading("cvp", 8, "mmHg", new Date(Date.now() + 3_600_000).toISOString()), reading("cvp", 8, "mmHg", ago(25 * 60)), reading("platelets", 100, "")] };
    const r = await send(monitor.key, body); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual([r.body.kept, r.body.already, r.body.leftOut.length], [3, 0, 7]); assert.ok(!JSON.stringify(r.body).includes("Bed One"));
    assert.deepEqual((await send(monitor.key, body)).body.already, 3); assert.equal((await Promise.all([send(monitor.key, body), send(monitor.key, body)])).reduce((n, x) => n + x.body.kept, 0), 0);
    assert.deepEqual((await rows()).map((x) => [x.field, Number(x.value), x.status, x.admissionId === a.id]), [["abpSystolic", 118, "WAITING", true], ["pulse", 88, "WAITING", true], ["spo2", 97, "WAITING", true]]);
  });
  it("is not on the chart, not in a score and raises no alert until a nurse accepts it", async () => {
    await H.ok("doctor", "POST", `/icu/admissions/${a.id}/limits`, { limits: [{ field: "pulse", high: 85 }], reason: "Watch the rate" });
    const s = await H.sheet(a.id); assert.equal(s.cells.length, 0); assert.equal(s.waiting.length, 3); assert.equal(s.waiting[0].device, "Monitor 1"); assert.equal((await H.ok("doctor", "GET", "/ipd/alerts")).length, 0);
    const pick = s.waiting.filter((w: { field: string }) => w.field !== "spo2").map((w: { id: string }) => w.id), drop = s.waiting.filter((w: { field: string }) => w.field === "spo2").map((w: { id: string }) => w.id);
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${b.id}/device-readings`, { action: "ACCEPT", ids: pick })).status, 409, "not for the patient in the next bed");
    assert.deepEqual(await H.ok("nurse", "POST", `/icu/admissions/${a.id}/device-readings`, { action: "ACCEPT", ids: pick }), { accepted: 2 });
    assert.equal((await H.ask("nurse", "POST", `/icu/admissions/${a.id}/device-readings`, { action: "REFUSE", ids: drop })).status, 400); await H.ok("nurse", "POST", `/icu/admissions/${a.id}/device-readings`, { action: "REFUSE", ids: drop, reason: "Probe was off" });
    assert.equal((await H.ask("nurse2", "POST", `/icu/admissions/${a.id}/device-readings`, { action: "ACCEPT", ids: pick })).body.code, "ALREADY_DECIDED");
    const t = await H.sheet(a.id); assert.deepEqual(t.cells.map((c: { field: string; value: number; device: string; by: string; limit: string | null }) => [c.field, c.value, c.device, c.by, c.limit]).sort(), [["abpSystolic", 118, "Monitor 1", "Nurse Nisha", null], ["pulse", 88, "Monitor 1", "Nurse Nisha", "HIGH"]]); assert.equal(t.waiting.length, 0);
    assert.equal((await H.ok("doctor", "GET", "/ipd/alerts")).filter((x: { kind: string }) => x.kind === "LIMIT").length, 1);
  });
  it("keeps nothing of a message that names another bed or another patient, and the hospital sees why", async () => {
    const before = (await rows()).length, r = [reading("etco2", 38, "mmHg", ago(4))];
    assert.equal((await send(monitor.key, { bed: "ICU-02", readings: r })).body.code, "WRONG_BED"); assert.equal((await send(monitor.key, { patientNo: b.patientNo, readings: r })).body.code, "WRONG_PATIENT"); assert.equal((await rows()).length, before);
    const d = (await H.ok("owner", "GET", "/icu/devices")).devices[0]; assert.match(d.problem, /another patient/); assert.ok(d.lastSeenAt); assert.ok(!d.problem.includes("Bed Two"));
  });
  it("speaks HL7 v2 as well, with an ACK", async () => {
    const t = new Date(Date.parse(ago(6)) + 19_800_000).toISOString().replace(/[-:T]/g, "").slice(0, 14), msg = (bed: string, id: string) => `MSH|^~\\&|GW|ICU|||${t}||ORU^R01^ORU_R01|${id}|P|2.6\rPID|||${a.patientNo}\rPV1||I|ICU^^${bed}\rOBR|1||||||${t}\rOBX|1|NM|MDC_ECG_HEART_RATE^HR||91|bpm|||||R\rOBX|2|NM|150038^Dia||64||||||F\rOBX|3|NM|150037^Sys||120||||||X\r`;
    const good = await send(monitor.key, msg("ICU-01", "501")); assert.equal(good.status, 200); assert.match(good.body, /\rMSA\|AA\|501\|1 left out/);
    assert.deepEqual((await rows({ messageId: "501" })).map((x) => [x.field, Number(x.value)]), [["abpDiastolic", 64], ["pulse", 91]]);
    const bad = await send(monitor.key, msg("ICU-02", "502")); assert.equal(bad.status, 409); assert.match(bad.body, /MSA\|AR\|502\|The message is for bed ICU-02/); assert.match((await send(monitor.key, "MSH|^~\\&|x")).body, /MSA\|AR/);
  });
  it("gives a late reading to the patient who was in the bed when it was measured", async () => {
    const at30 = ago(30);
    await H.ok("nurse", "POST", `/icu/devices/${monitor.id}/bed`, { bedId: H.bed("ICU-02") }); const moved = new Date();
    await H.inTenant(async (tx) => { await tx.icuDeviceBed.updateMany({ where: { toAt: null }, data: { fromAt: new Date(moved.getTime() - 10 * 60_000) } }); await tx.icuDeviceBed.updateMany({ where: { toAt: { not: null } }, data: { toAt: new Date(moved.getTime() - 10 * 60_000) } }); });
    assert.equal((await send(monitor.key, { messageId: "late", readings: [reading("etco2", 40, "mmHg", at30), reading("etco2", 45, "mmHg", ago(3))] })).body.kept, 2);
    assert.deepEqual((await rows({ messageId: "late" })).map((x) => [Number(x.value), x.admissionId]), [[40, a.id], [45, b.id]]);
    await H.ok("nurse", "POST", `/icu/devices/${monitor.id}/bed`, { bedId: H.bed("ICU-03") }); assert.match((await send(monitor.key, { readings: [reading("etco2", 41, "mmHg", new Date().toISOString())] })).body.leftOut[0].why, /Nobody was in the bed/);
  });
  it("one that has gone wild is held back, a new key ends the old one, and an ended device or module takes nothing", async () => {
    const wild = await H.ok("owner", "POST", "/icu/devices", { name: "Ventilator 1", kind: "VENTILATOR" }); await H.ok("owner", "POST", `/icu/devices/${wild.device.id}/bed`, { bedId: H.bed("ICU-01") });
    const all = await Promise.all(Array.from({ length: 125 }, () => send(wild.key, { readings: [reading("peep", 8, "cmH2O")] }))); assert.deepEqual([all.filter((r) => r.status === 200).length, all.filter((r) => r.status === 429).length], [120, 5]); assert.equal((await rows({ field: "peep" })).length, 0, "the ventilator came to the bed after that reading");
    const key = (await H.ok("owner", "POST", `/icu/devices/${monitor.id}/key`, {})).key; assert.equal((await send(monitor.key, { readings: [reading("pulse", 80, "bpm")] })).status, 401); assert.equal((await send(key, { readings: [reading("pulse", 80, "bpm")] })).status, 200);
    const flip = async (enabled: boolean) => { await admin.tenantFeatureOverride.updateMany({ where: { tenantId: H.T.tenantId, feature: "icu" }, data: { enabled } }); clearTenantCache(H.T.tenantId); };
    await flip(false); assert.equal((await send(key, { readings: [reading("pulse", 80, "bpm")] })).body.code, "DISABLED"); await flip(true);
    await H.ok("owner", "DELETE", `/icu/devices/${monitor.id}`); assert.equal((await send(key, { readings: [reading("pulse", 80, "bpm")] })).status, 401);
  });
});
