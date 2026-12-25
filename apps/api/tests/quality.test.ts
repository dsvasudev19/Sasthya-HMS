// Incidents: anybody reports in a minute, few read, somebody else closes. Indicators: from the hospital's own records, and what could not be counted is said.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import PDFKit from "pdfkit";
import { withTenant } from "@hms/db";
import { figure, INDICATORS, type Period } from "../src/indicators";
import { admin, appDb, auth, cleanupTenant, makeApp } from "./helpers";
import { DAY, day, moduleHospital, type App, type Hospital } from "./moduleKit";

let app: App, h: Hospital, branch = "";
const REPORT = { kind: "FALL", happenedAt: new Date(Date.now() - 3_600_000).toISOString(), area: "Ward 2", description: "Slipped near the bathroom door", harm: "LOW" };
const report = async (who: string, more: object = {}) => (await h.ok(who, "POST", "/quality/incidents", { ...REPORT, ...more })) as { id: string; incidentNo: string };
const patient = async (name: string) => (await h.ok("owner", "POST", "/patients", { fullName: name })).id as string;
const pdf = (text: string) => new Promise<Buffer>((done) => { const p = new PDFKit(), b: Buffer[] = []; p.on("data", (x: Buffer) => b.push(x)); p.on("end", () => done(Buffer.concat(b))); p.text(text); p.end(); });
const upload = async (who: string, id: string, bytes: Buffer) => { const b = "x-q", r = await app.inject({ method: "POST", url: `/quality/documents/${id}/versions`, headers: { ...auth(h.people[who]!.token), "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="changes"\r\n\r\nNew telephone list\r\n--${b}\r\ncontent-disposition: form-data; name="file"; filename="fire.pdf"\r\ncontent-type: application/pdf\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]) }); return { status: r.statusCode, body: r.json() }; };

before(async () => { app = await makeApp(); h = await moduleHospital(app, "quality", { owner: "OWNER", quality: "QUALITY", admin: "ADMIN", nurse: "NURSE", cashier: "CASHIER", doctor: "DOCTOR" }); branch = (await h.inTenant((tx) => tx.branch.findFirstOrThrow())).id; });
after(async () => { await cleanupTenant(h.T); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("reporting an incident", () => {
  it("is open to everyone on the staff, and only a few read all of them", async () => {
    const r = await report("cashier", { patientId: await patient("Fallen Person") }); assert.match(r.incidentNo, /^IR-\d{5}$/);
    const own = await h.ok("cashier", "GET", `/quality/incidents/${r.id}`); assert.equal(own.whole, false); assert.equal(own.status, "REPORTED"); assert.ok(!("patient" in own) && !("notes" in own));
    await h.no(404, null, "nurse", "GET", `/quality/incidents/${r.id}`); await h.no(403, null, "nurse", "GET", "/quality/incidents"); await h.no(403, null, "nurse", "POST", `/quality/incidents/${r.id}/triage`, {});
    const whole = await h.ok("quality", "GET", `/quality/incidents/${r.id}`); assert.equal(whole.patient.fullName, "Fallen Person"); assert.equal(whole.reportedByName, "Cashier quality");
    assert.equal((await h.ok("cashier", "GET", "/quality/incidents/mine")).reported.length, 1);
    assert.ok((await h.ok("quality", "GET", "/inbox")).alerts.some((a: { key: string }) => a.key === "incidents"));
  });
  it("keeps no trace of who sent an anonymous one", async () => {
    const r = await report("nurse", { anonymous: true }), row = await h.inTenant((tx) => tx.incident.findUniqueOrThrow({ where: { id: r.id } }));
    assert.equal(row.reportedBy, null); assert.equal(await h.inTenant((tx) => tx.auditLog.count({ where: { entityId: r.id } })), 0);
    assert.equal((await h.ok("quality", "GET", `/quality/incidents/${r.id}`)).reportedByName, null); assert.equal((await h.ok("nurse", "GET", "/quality/incidents/mine")).reported.length, 0);
  });
  it("counts a needle-stick once, in the waste register too, and names nobody", async () => {
    await h.no(400, /name anybody/, "nurse", "POST", "/quality/incidents", { ...REPORT, kind: "SHARPS", patientId: await patient("Nobody") });
    for (let n = 0; n < 2; n++) await report("nurse", { kind: "SHARPS", area: "Laboratory" });
    const rows = (await h.ok("owner", "GET", "/waste/needle-sticks")).rows; assert.deepEqual(rows.filter((x: { area: string }) => x.area === "Laboratory").map((x: { count: number }) => x.count), [2]);
  });
  it("refuses a time to come, harm on a near miss, and an empty story", async () => {
    await h.no(400, /future/, "nurse", "POST", "/quality/incidents", { ...REPORT, happenedAt: new Date(Date.now() + DAY).toISOString() });
    await h.no(400, null, "nurse", "POST", "/quality/incidents", { ...REPORT, nearMiss: true }); await h.no(400, null, "nurse", "POST", "/quality/incidents", { ...REPORT, description: "x" });
  });
  it("cannot be changed or removed afterwards, not even by the program", async () => {
    const r = await report("nurse"), as = (sql: string) => withTenant(appDb, h.T.tenantId, (tx) => tx.$executeRawUnsafe(sql));
    for (const sql of [`UPDATE hms.incidents SET description = 'x' WHERE id = '${r.id}'`, `UPDATE hms.incidents SET reported_harm = 'NONE' WHERE id = '${r.id}'`, `DELETE FROM hms.incidents WHERE id = '${r.id}'`, "DELETE FROM hms.incident_notes", "UPDATE hms.incident_notes SET text = 'x'"]) await assert.rejects(as(sql), /permission denied/);
  });
});

describe("looking into it", () => {
  it("goes from a person, through cause and actions, to somebody else who closes it", async () => {
    const r = await report("nurse"), at = `/quality/incidents/${r.id}`, id = (w: string) => h.people[w]!.id;
    await h.no(409, /who looks/, "quality", "POST", `${at}/notes`, { text: "Too early" }); await h.no(409, null, "admin", "POST", `${at}/close`, { note: "Nothing to see" });
    await h.ok("quality", "POST", `${at}/triage`, { harm: "MODERATE", ownerId: id("doctor"), note: "Please look at the floor" });
    // The doctor has no right to read incidents, but was asked to look into this one.
    const seen = await h.ok("doctor", "GET", at); assert.equal(seen.whole, true); assert.equal(seen.reportedHarm, "LOW"); assert.equal(seen.harm, "MODERATE"); await h.no(403, null, "doctor", "GET", "/quality/incidents");
    await h.no(409, /cause/, "admin", "POST", `${at}/close`, { note: "All done here" });
    await h.ok("doctor", "POST", `${at}/notes`, { text: "The drain was blocked", cause: true });
    const a = await h.ok("doctor", "POST", `${at}/actions`, { title: "Clean the drain every week", assignedTo: id("nurse"), dueOn: day(3) });
    const task = (await h.ok("nurse", "GET", "/tasks")).find((t: { id: string }) => t.id === a.taskId); assert.equal(task.title, "Clean the drain every week"); assert.doesNotMatch(JSON.stringify(task), /bathroom/);
    await h.no(409, /not done/, "admin", "POST", `${at}/close`, { note: "All done here" }); await h.ok("nurse", "PATCH", `/tasks/${a.taskId}`, { status: "DONE" });
    await h.no(403, null, "quality", "POST", `${at}/close`, { note: "All done here" });
    await h.ok("admin", "POST", `${at}/close`, { note: "Drain is on the weekly round" }); await h.no(409, "CLOSED", "doctor", "POST", `${at}/notes`, { text: "One more" });
    await h.ok("owner", "POST", `${at}/reopen`, { note: "It happened again" }); assert.equal((await h.ok("quality", "GET", at)).notes.at(-1).kind, "REOPENED");
  });
  it("is never closed by who reported it or looked into it", async () => {
    for (const [who, owner] of [["admin", "doctor"], ["nurse", "admin"]] as const) {
      const r = await report(who), at = `/quality/incidents/${r.id}`; await h.ok("quality", "POST", `${at}/triage`, { harm: "LOW", ownerId: h.people[owner]!.id, note: "Look into it" }); await h.ok(owner, "POST", `${at}/notes`, { text: "Wet floor", cause: true });
      await h.no(409, "CANNOT_CLOSE", "admin", "POST", `${at}/close`, { note: "Closing my own" }); assert.match((await h.ok("admin", "GET", at)).closing.stop, /somebody else/);
      await h.ok("owner", "POST", `${at}/close`, { note: "Seen and agreed" });
    }
  });
  it("takes up what another module holds, once, without writing it again", async () => {
    const w = await h.ok("owner", "POST", "/waste/accidents", { happenedAt: new Date().toISOString(), kind: "SPILL", area: "Store", sequence: "A bag burst on the stairs" });
    const there = await h.ok("quality", "GET", "/quality/incidents/elsewhere"); assert.ok(there.some((x: { sourceId: string }) => x.sourceId === w.id)); assert.doesNotMatch(JSON.stringify(there), /stairs/);
    const both = await Promise.all([1, 2].map(() => h.call("quality", "POST", "/quality/incidents/take-up", { sourceKind: "WASTE_ACCIDENT", sourceId: w.id, harm: "NONE" }))); assert.deepEqual(both.map((r) => r.status).sort((a, b) => a - b).map((s) => s < 300), [true, false]);
    assert.ok(!(await h.ok("quality", "GET", "/quality/incidents/elsewhere")).some((x: { sourceId: string }) => x.sourceId === w.id));
  });
  it("shows how they move over the months", async () => {
    const s = await h.ok("quality", "GET", "/quality/incidents/summary?months=3"); assert.equal(s.months.length, 3); assert.ok(s.kinds.FALL >= 4); assert.equal(s.needleSticks.at(-1).count, 2);
  });
});

describe("indicators", () => {
  const month = day(0).slice(0, 7), one = async (key: string) => (await h.ok("quality", "GET", `/quality/indicators?month=${month}`)).indicators.find((i: { key: string }) => i.key === key);
  it("divides what was written down and says how much was not", async () => {
    const p = await patient("Waiting Person"), now = Date.now(), first = new Date(`${month}-01T00:00:00+05:30`).getTime(), t = (n: number) => new Date(Math.max(first, now - 4 * 3_600_000) + n * 60_000);
    await h.inTenant(async (tx) => {
      const base = { tenantId: h.T.tenantId, branchId: branch, patientId: p, patientLabel: "Waiting Person", complaint: "Fever", triage: 3, arrivalMode: "WALK_IN", createdBy: h.people.owner!.id };
      await tx.erVisit.create({ data: { ...base, arrivalNo: "Q-1", arrivedAt: t(0), seenAt: t(10), closedAt: t(20), status: "DISCHARGED" } });
      await tx.erVisit.create({ data: { ...base, arrivalNo: "Q-2", arrivedAt: t(30), seenAt: t(60), closedAt: t(70), status: "DISCHARGED" } });
      await tx.erVisit.create({ data: { ...base, arrivalNo: "Q-3", patientId: null, arrivedAt: t(40), closedAt: t(50), status: "LWBS" } });
    });
    const w = await one("er_wait"); assert.deepEqual([w.value, w.median, w.numerator, w.denominator, w.missing], [20, 20, 40, 2, 1]);
    // The first came back; for the second the 72 hours are not over, so it is not called a success.
    const r = await one("return_72h"); assert.deepEqual([r.numerator, r.denominator, r.missing, r.value], [1, 1, 1, 100]);
    const list = await h.ok("quality", "GET", `/quality/indicators/er_wait?month=${month}`); assert.deepEqual(list.rows.map((x: { ref: string; value: number | null }) => [x.ref, x.value]), [["Q-1", 10], ["Q-2", 30], ["Q-3", null]]); assert.doesNotMatch(JSON.stringify(list), /Waiting Person/);
  });
  it("counts doses, beds and stays by the clock", async () => {
    const p = await patient("Bed Person"), from = new Date("2026-03-01T00:00:00+05:30"), to = new Date("2026-04-01T00:00:00+05:30"), at = (d: number, hh: string) => new Date(`2026-03-${String(d).padStart(2, "0")}T${hh}:00+05:30`);
    const o: Period = { branchIds: [branch], from, to, now: new Date("2026-05-01T00:00:00Z"), tenantId: h.T.tenantId, settings: { harmWords: {}, alertMinutes: 10, criticalMinutes: null } };
    const run = async (key: string) => h.inTenant(async (tx) => { const d = INDICATORS.find((x) => x.key === key)!; return figure(d, await d.rows(tx, o)); });
    assert.equal((await run("stay")).value, null, "nothing to count is not a zero");
    await h.inTenant(async (tx) => {
      const T = { tenantId: h.T.tenantId }, by = h.people.owner!.id;
      const ward = await tx.ward.create({ data: { ...T, branchId: branch, name: "Q ward", kind: "GENERAL", dailyRatePaise: 1000 } as never }), beds = [await tx.bed.create({ data: { ...T, wardId: ward.id, code: "1" } }), await tx.bed.create({ data: { ...T, wardId: ward.id, code: "2" } })];
      const a = await tx.admission.create({ data: { ...T, branchId: branch, patientId: p, admissionNo: "Q-A", doctorId: by, reason: "Rest", createdBy: by, admittedAt: at(1, "00:00"), dischargedAt: at(11, "00:00"), status: "DISCHARGED", dischargeType: "RECOVERED" } });
      await tx.bedStay.create({ data: { ...T, admissionId: a.id, bedId: beds[0]!.id, wardName: "Q ward", bedCode: "1", dailyRatePaise: 1000, fromAt: at(1, "00:00"), toAt: at(11, "00:00") } });
      const m = await tx.medicineOrder.create({ data: { ...T, admissionId: a.id, name: "Test tablet", dose: "1", route: "By mouth", kind: "REGULAR", times: ["09:00"], startAt: at(1, "08:00"), stopAt: at(5, "00:00"), orderedBy: by, writtenBy: by } });
      for (const [d, hh, outcome] of [[1, "09:10", "GIVEN"], [2, "12:30", "GIVEN"], [3, "09:05", "REFUSED"]] as const) await tx.medicineDose.create({ data: { ...T, orderId: m.id, dueAt: at(d, "09:00"), outcome, at: at(d, hh), reason: outcome === "REFUSED" ? "Did not want it" : null, recordedBy: by } });
      await tx.deteriorationAlert.create({ data: { ...T, branchId: branch, admissionId: a.id, kind: "LIMIT", detail: [], level: 3, score: 6, complete: true, since: at(2, "10:00"), raisedAt: at(2, "10:00"), actionTaken: "Doctor called", status: "ACKNOWLEDGED", acknowledgedAt: at(2, "10:08"), acknowledgedBy: by } });
      await tx.deteriorationAlert.create({ data: { ...T, branchId: branch, admissionId: a.id, kind: "LIMIT", detail: [], level: 3, score: 6, complete: true, since: at(3, "10:00"), raisedAt: at(3, "10:00"), status: "CLOSED" } });
    });
    const doses = await run("doses"); assert.deepEqual([doses.numerator, doses.denominator], [2, 4], "one given late, one never recorded; the refused one is answered");
    assert.equal((await run("stay")).value, 10); const beds = await run("bed_use"); assert.deepEqual([beds.numerator, beds.denominator, beds.value], [10, 62, 16.1]); assert.equal((await run("alerts")).value, 50);
  });
  it("prints the month, and leaves out what belongs to a module that is off", async () => {
    const p = await h.call("quality", "GET", `/quality/report.pdf?month=${month}`); assert.equal(p.status, 200); assert.equal(p.headers["content-type"], "application/pdf");
    const csv = (await h.call("quality", "GET", `/quality/report.csv?month=${month}`)).body as string; assert.match(csv, /Could not be counted/); assert.match(csv, /Emergency: arrival to doctor/);
    await h.no(400, /not begun/, "quality", "GET", "/quality/indicators?month=2099-01"); await h.no(403, null, "nurse", "GET", "/quality/indicators");
    await admin.tenantFeatureOverride.create({ data: { tenantId: h.T.tenantId, feature: "emergency", enabled: false, setBy: h.T.doctor.id } }); await h.switchTo("emergency", false);
    assert.equal(await one("er_wait"), undefined); await h.no(404, null, "quality", "GET", `/quality/indicators/er_wait?month=${month}`); await h.switchTo("emergency", true);
  });
});

describe("policies, audits and committee notes", () => {
  it("keeps every version, and asks for a new one to be read again", async () => {
    const d = await h.ok("quality", "POST", "/quality/documents", { code: "pol-1", title: "Fire safety", kind: "POLICY", reviewOn: day(-1), mustRead: true }); await h.no(409, "CODE_TAKEN", "quality", "POST", "/quality/documents", { code: "POL-1", title: "Another", kind: "SOP" });
    assert.equal((await h.ok("nurse", "GET", "/quality/documents")).documents.length, 0, "nothing to read before there is a file");
    assert.equal((await upload("quality", d.id, Buffer.from("not a pdf"))).status, 415); assert.equal((await upload("nurse", d.id, await pdf("x"))).status, 403);
    const v1 = (await upload("quality", d.id, await pdf("One"))).body.id; await h.ok("nurse", "POST", `/quality/document-versions/${v1}/read`); await h.ok("nurse", "POST", `/quality/document-versions/${v1}/read`);
    const [mine] = (await h.ok("nurse", "GET", "/quality/documents")).documents; assert.ok(mine.current.readByMe); assert.ok(mine.reviewLate);
    const v2 = await upload("quality", d.id, await pdf("Two")); assert.equal(v2.body.version, 2);
    assert.equal((await h.ok("nurse", "GET", "/quality/documents")).documents[0].current.readByMe, null); await h.no(404, null, "nurse", "GET", `/quality/document-versions/${v1}/file`); assert.equal((await h.call("quality", "GET", `/quality/document-versions/${v1}/file`)).status, 200); await h.no(409, /newer/, "quality", "POST", `/quality/document-versions/${v1}/read`);
    const all = await h.ok("quality", "GET", `/quality/documents/${d.id}`); assert.deepEqual(all.versions.map((v: { reads: unknown[] }) => v.reads.length), [0, 1]); assert.ok(all.notRead.includes("Nurse quality"));
    await h.ok("quality", "PATCH", `/quality/documents/${d.id}`, { retired: true }); await h.no(404, null, "nurse", "GET", `/quality/document-versions/${v2.body.id}/file`);
  });
  it("turns what a meeting decided into tasks", async () => {
    const m = await h.ok("quality", "POST", "/quality/meetings", { kind: "COMMITTEE", title: "Safety committee", heldOn: day(0), notes: "Talked about floors" });
    await h.ok("quality", "POST", `/quality/meetings/${m.id}/actions`, { title: "Buy mats", assignedTo: h.people.admin!.id, dueOn: day(5) }); await h.no(404, /staff/, "quality", "POST", `/quality/meetings/${m.id}/actions`, { title: "Buy mats", assignedTo: m.id, dueOn: day(5) });
    const [row] = await h.ok("quality", "GET", "/quality/meetings"); assert.equal(row.actions[0].assignedTo, "Admin quality"); await h.no(403, null, "nurse", "GET", "/quality/meetings"); await h.no(400, null, "quality", "POST", "/quality/meetings", { kind: "AUDIT", title: "Hand washing", heldOn: day(2), notes: "Later" });
  });
  it("shows the hospital's own words for harm", async () => {
    await h.ok("quality", "PUT", "/quality/settings", { harmWords: { LOW: "Minor" }, alertMinutes: 20 }); assert.equal((await h.ok("nurse", "GET", "/quality/settings")).harmWords.LOW, "Minor"); await h.no(403, null, "nurse", "PUT", "/quality/settings", {});
  });
});
