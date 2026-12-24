import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import type { TenantTx } from "@hms/db";
import { clearAuthzCache } from "../src/authz";
import { addStaff, admin, appDb, auth, cleanupIdentities, cleanupTenant, makeApp, makeTenant, newPhone, noKnownAllergies, patientToken, staffToken, switchOn, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let app: App, T: Fixture, O: Fixture;
let rec = "", doc = "", nurse = "", tech = "", rad = "", rad2 = "", owner = "", other = "";
const study: Record<string, Row> = {}, room: Record<string, string> = {}, phones: string[] = [];
const call = async (token: string, method: string, url: string, payload?: unknown) => {
  const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined });
  return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? (r.json() as Row) : ({ raw: r.rawPayload, text: r.body } as Row) };
};
const ok = async (token: string, method: string, url: string, payload?: unknown) => { const r = await call(token, method, url, payload); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`); return r.body; };
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
function pdfText(buf: Buffer): string {
  let out = "";
  for (let at = buf.indexOf("stream\n"); at >= 0; at = buf.indexOf("stream\n", at + 7)) {
    let page: string; try { page = inflateSync(buf.subarray(at + 7, buf.indexOf("\nendstream", at))).toString("latin1"); } catch { continue; }
    for (const m of page.matchAll(/\[([^\]]*)\] TJ/g)) out += [...m[1]!.matchAll(/<([0-9a-f]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("") + " ";
  }
  return out.replace(/\s+/g, " ");
}
let born = 0;
// Each made-up person has a birthday of their own, so that they are not taken for one another.
const patient = async (extra: object = {}, clear = true) => { const phone = newPhone(); phones.push(phone); const p = (await ok(rec, "POST", "/patients", { fullName: `Scan ${phone.slice(-4)}`, phone, gender: "MALE", dateOfBirth: new Date(Date.UTC(1980, 0, ++born * 3)).toISOString().slice(0, 10), ...extra })) as { id: string }; if (clear) await noKnownAllergies(T, p); return { ...p, phone } as Row; };
const order = async (code: string, p: Row, extra: object = {}, token = doc) => ok(token, "POST", "/radiology/orders", { patientId: p.id, studyId: study[code]!.id, clinicalQuestion: "Rule out a fracture", ...extra });
const NO = { previousReaction: "NO", kidneyDisease: "NO", metformin: "NO" };
const report = (o: Row, extra: object = {}) => ({ stage: "PRELIMINARY", expectedRevision: o.revision, findings: "Both lungs are clear.", impression: "Normal study.", ...extra });
/** An X-ray that is done and paid for, ready to be reported. */
const performed = async (p?: Row, extra: object = {}) => { const o = await order("XCHEST", p ?? (await patient()), { payment: { method: "CASH" }, ...extra }, owner); return ok(tech, "POST", `/radiology/orders/${o.id}/perform`, {}); };
const soon = (min: number) => new Date(Math.ceil(Date.now() / 60_000) * 60_000 + min * 60_000).toISOString();

before(async () => {
  app = await makeApp();
  T = await makeTenant("scans"); O = await makeTenant("scans2");
  await admin.tenant.updateMany({ where: { id: { in: [T.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } }); await switchOn(T, "radiology", "records"); await switchOn(O, "radiology", "records");
  const add = async (role: string, name: string) => staffToken(app, (await addStaff(T, role, name)).phone);
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone);
  nurse = await add("NURSE", "Nurse Nila"); tech = await add("RADIOGRAPHER", "Tech Tarun"); rad = await add("RADIOLOGIST", "Dr Rekha"); rad2 = await add("RADIOLOGIST", "Dr Rohan"); owner = await add("OWNER", "Owner Om");
  other = await staffToken(app, (await addStaff(O, "OWNER", "Other Owner")).phone);
  const mk = async (body: object) => { const s = await ok(owner, "POST", "/radiology/studies", body); study[s.code] = s; };
  await mk({ code: "XCHEST", name: "X-ray chest PA", modality: "DX", bodyPart: "Chest", pricePaise: 40_000 });
  await mk({ code: "CTHEAD", name: "CT brain with contrast", modality: "CT", pricePaise: 450_000, contrast: true, durationMinutes: 30 });
  await mk({ code: "OBUS", name: "Ultrasound of pregnancy", modality: "US", pricePaise: 120_000, obstetric: true });
  await mk({ code: "USABD", name: "Ultrasound abdomen", modality: "US", pricePaise: 0 });
  room.x = (await ok(owner, "POST", "/radiology/rooms", { name: "X-ray 1", modality: "DX", aeTitle: "XR1" })).id; room.ct = (await ok(owner, "POST", "/radiology/rooms", { name: "CT 1", modality: "CT" })).id; room.us = (await ok(owner, "POST", "/radiology/rooms", { name: "USG 1", modality: "US" })).id;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await cleanupIdentities(phones); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("ordering a scan", () => {
  it("names a doctor as the one who asked, never whoever typed the order in at the desk", async () => {
    const asked = async (o: Row) => (await ok(rad, "GET", `/radiology/orders/${o.id}`)).askedByName, doctor = (await admin.identity.findUniqueOrThrow({ where: { id: T.doctor.id } })).fullName;
    assert.equal(await asked(await order("XCHEST", await patient(), { payment: { method: "CASH" } }, rec)), null);
    assert.equal(await asked(await order("XCHEST", await patient(), { payment: { method: "CASH" }, referredBy: "Dr Outside" }, rec)), "Dr Outside");
    assert.equal(await asked(await order("XCHEST", await patient())), doctor);
  });

  it("bills a walk-in at once, puts an inpatient's scan on the stay, and leaves an unpriced one on the unbilled list", async () => {
    const o = await order("XCHEST", await patient(), { payment: { method: "CASH" }, referredBy: "Dr Outside" }, owner);
    assert.match(o.accessionNo, /^RAD-\d{4}-\d{5}$/); assert.equal(o.invoice.status, "PAID"); assert.equal(o.invoice.totalPaise, 40_000);

    const p = await patient(), ward = await ok(owner, "POST", "/ipd/wards", { name: "Ward 1", kind: "GENERAL", dailyRatePaise: 100_000, bedCount: 2 });
    const bed = await inTenant(T, (tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward.id } }));
    const stay = await ok(owner, "POST", "/ipd/admissions", { patientId: p.id, bedId: bed.id, doctorId: T.doctor.id, reason: "Cough" });
    const i = await order("XCHEST", p, { admissionId: stay.id });
    assert.equal(i.invoice, null);
    const lines = await inTenant(T, (tx) => tx.admissionCharge.findMany({ where: { sourceType: "IMAGING", sourceId: i.id } }));
    assert.deepEqual(lines.map((l) => [l.unitPaise, l.status]), [[40_000, "PENDING"]]);

    const u = await order("USABD", await patient());
    await ok(tech, "POST", `/radiology/orders/${u.id}/perform`, {});
    const list = await ok(owner, "GET", "/billing/unbilled");
    assert.ok(JSON.stringify(list).includes(u.id), "a scan nobody priced is not forgotten");
  });

  it("shows a recorded contrast allergy and will not go on without a reason", async () => {
    const p = await patient({}, false);
    await ok(nurse, "PUT", `/patients/${p.id}/allergies`, { status: "RECORDED", allergies: [{ text: "Iodinated contrast", reaction: "Swelling of the face" }], basedOn: [] });
    const seen = await inTenant(T, (tx) => tx.patient.findUniqueOrThrow({ where: { id: p.id } }));
    assert.deepEqual(seen.allergies, ["Iodinated contrast"]);
    const check = await ok(doc, "GET", `/radiology/check?patientId=${p.id}&studyId=${study.CTHEAD!.id}`);
    assert.ok(check.concerns.some((c: Row) => c.code === "CONTRAST_ALLERGY"));
    const send = (extra: object) => call(doc, "POST", "/radiology/orders", { patientId: p.id, studyId: study.CTHEAD!.id, clinicalQuestion: "Bleed?", pregnancy: "NOT_APPLICABLE", ...extra });
    assert.equal((await send({})).body.code, "SCREENING", "the questions come first");
    const stop = await send({ screening: NO });
    assert.equal(stop.status, 409); assert.equal(stop.body.code, "CONFIRM");
    assert.equal((await send({ screening: NO, goAheadReason: "ok" })).status, 409, "two letters are not a reason");
    const o = await send({ screening: NO, goAheadReason: "Life-threatening bleed, steroid cover given" });
    assert.equal(o.status, 201); assert.equal(o.body.screening.ordered.reason, "Life-threatening bleed, steroid cover given");
    assert.equal((await call(tech, "POST", `/radiology/orders/${o.body.id}/perform`, { contrastGiven: "Iohexol 60 ml" })).body.code, "CONFIRM", "it is asked again at the machine");
    await ok(tech, "POST", `/radiology/orders/${o.body.id}/perform`, { contrastGiven: "Iohexol 60 ml", goAheadReason: "Confirmed with Dr on the phone", dose: { dlpMgyCm: 900 } });
  });

  it("asks a woman who may be pregnant before X-rays, and not a man", async () => {
    const w = await patient({ gender: "FEMALE", dateOfBirth: "1998-05-05" });
    const o = await order("XCHEST", w);
    assert.equal((await call(tech, "POST", `/radiology/orders/${o.id}/perform`, {})).body.code, "PREGNANCY");
    assert.equal((await call(tech, "POST", `/radiology/orders/${o.id}/perform`, { pregnancy: "YES" })).body.code, "CONFIRM");
    await ok(tech, "POST", `/radiology/orders/${o.id}/perform`, { pregnancy: "NO" });
    await performed();
  });

  it("keeps the order to its own hospital and its catalogue", async () => {
    const p = await patient();
    assert.equal((await call(other, "POST", "/radiology/orders", { patientId: p.id, studyId: study.XCHEST!.id, clinicalQuestion: "Any?" })).status, 404);
    await ok(owner, "PATCH", `/radiology/studies/${study.USABD!.id}`, { active: false });
    assert.equal((await call(doc, "POST", "/radiology/orders", { patientId: p.id, studyId: study.USABD!.id, clinicalQuestion: "Stones?" })).status, 404);
    await ok(owner, "PATCH", `/radiology/studies/${study.USABD!.id}`, { active: true });
    assert.equal((await call(nurse, "POST", "/radiology/orders", { patientId: p.id, studyId: study.XCHEST!.id, clinicalQuestion: "Any?" })).status, 403);
  });

  it("cancelling an unpaid scan voids its bill; a paid or finished one is not cancelled quietly", async () => {
    const o = await order("XCHEST", await patient());
    const c = await ok(doc, "POST", `/radiology/orders/${o.id}/cancel`, { reason: "Ordered twice" });
    assert.equal(c.status, "CANCELLED"); assert.equal(c.invoice.status, "VOID");
    const paid = await order("XCHEST", await patient(), { payment: { method: "CASH" } }, owner);
    assert.equal((await call(doc, "POST", `/radiology/orders/${paid.id}/cancel`, { reason: "Ordered twice" })).status, 409);
    assert.equal((await call(doc, "POST", `/radiology/orders/${(await performed()).id}/cancel`, { reason: "Ordered twice" })).status, 409);
  });
});

describe("slots", () => {
  it("two people booking the same machine at the same time: one gets it", async () => {
    const [a, b] = [await order("XCHEST", await patient()), await order("XCHEST", await patient())], start = soon(120);
    const r = await Promise.all([a, b].map((o, i) => call([rec, tech][i]!, "POST", `/radiology/orders/${o!.id}/schedule`, { roomId: room.x, start })));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    assert.equal(r.find((x) => x.status === 409)!.body.code, "SLOT_TAKEN");
    const loser = r[0]!.status === 409 ? a : b;
    await ok(rec, "POST", `/radiology/orders/${loser!.id}/schedule`, { roomId: room.x, start: soon(135) });
    assert.equal((await call(rec, "POST", `/radiology/orders/${loser!.id}/schedule`, { roomId: room.ct, start: soon(300) })).status, 409, "a CT room does not take an X-ray");
    assert.equal((await call(rec, "POST", `/radiology/orders/${loser!.id}/schedule`, { roomId: room.x, start: soon(-60) })).status, 400);
    assert.equal((await call(owner, "PATCH", `/radiology/rooms/${room.x}`, { active: false })).status, 409, "a room with bookings is not closed");
    await ok(rec, "POST", `/radiology/orders/${loser!.id}/arrive`, {});
    assert.equal((await call(rec, "POST", `/radiology/orders/${loser!.id}/arrive`, {})).status, 409);
  });
});

describe("the report", () => {
  it("goes from draft to preliminary to released by a second person, and every version stays", async () => {
    const o = await performed();
    await ok(owner, "PATCH", `/radiology/studies/${study.XCHEST!.id}`, { template: "Lungs:\nHeart size:" });
    assert.equal((await call(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { findings: "Lungs:\nHeart size:\n" }))).body.code, "TEMPLATE_ONLY", "headings alone are not findings");
    const draft = await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { stage: "DRAFT" }));
    assert.equal(draft.status, "PERFORMED"); assert.equal(draft.revision, 1);
    const same = await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(draft, { stage: "DRAFT" }));
    assert.equal(same.revision, 1, "saving the same words again adds nothing");
    assert.equal((await call(rad2, "PUT", `/radiology/orders/${o.id}/report`, report(o, { findings: "Something else" }))).body.code, "REPORT_CHANGED");
    const pre = await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(draft));
    assert.equal(pre.status, "REPORTED");
    const own = await call(rad, "POST", `/radiology/orders/${o.id}/release`, { revision: 2 });
    assert.equal(own.body.code, "SAME_PERSON"); assert.match(own.body.error, /Dr Rohan/);
    assert.equal((await call(tech, "POST", `/radiology/orders/${o.id}/release`, { revision: 2 })).status, 403);
    const both = await Promise.all([1, 2].map(() => call(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 2 })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "released once");
    const d = await ok(rad, "GET", `/radiology/orders/${o.id}`);
    assert.deepEqual(d.reports.map((r: Row) => [r.revision, r.kind, r.reportVersion]), [[1, "DRAFT", null], [2, "PRELIMINARY", null], [3, "FINAL", 1]]);
    assert.equal(d.verification, "SECOND_PERSON");

    assert.equal((await call(rad, "PUT", `/radiology/orders/${o.id}/report`, report(d, { findings: "Changed afterwards" }))).status, 409);
    const text = { findings: "Small nodule in the right upper lobe.", impression: "Nodule. CT advised.", expectedRevision: 3 };
    assert.equal((await call(rad2, "POST", `/radiology/orders/${o.id}/amend`, text)).status, 400, "a reason is needed");
    await ok(rad2, "POST", `/radiology/orders/${o.id}/amend`, { ...text, reason: "Nodule missed at first reading" });
    const pdf = pdfText((await call(rad, "GET", `/radiology/orders/${o.id}/report.pdf`)).body.raw);
    assert.match(pdf, /Amended report, version 2/); assert.match(pdf, /Nodule missed at first reading/); assert.match(pdf, /Its impression was: Normal study/);
  });

  it("the application's own database role cannot rewrite a version or change a report without one", async () => {
    const o = await performed();
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o));
    const asApp = (sql: string) => appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRawUnsafe(sql); });
    await assert.rejects(asApp(`UPDATE hms.imaging_reports SET findings = 'x' WHERE order_id = '${o.id}'`), /permission denied/);
    await assert.rejects(asApp(`DELETE FROM hms.imaging_reports WHERE order_id = '${o.id}'`), /permission denied/);
    await assert.rejects(asApp(`UPDATE hms.imaging_orders SET revision = revision + 1 WHERE id = '${o.id}'`), /matching history entry/);
  });

  it("one person may do both only when the owner allows it, and the report says so", async () => {
    assert.equal((await call(rec, "PATCH", "/radiology/settings", { allowSameVerifier: true })).status, 403);
    await ok(owner, "PATCH", "/radiology/settings", { allowSameVerifier: true });
    const o = await performed(), pre = await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o));
    assert.equal((await ok(rad, "POST", `/radiology/orders/${o.id}/release`, { revision: pre.revision })).verification, "SAME_PERSON");
    await ok(owner, "PATCH", "/radiology/settings", { allowSameVerifier: false });
  });

  it("is held for an unpaid bill, except by someone who may override it, and never for an emergency", async () => {
    const release = async (extra: object) => { const o = await order("XCHEST", await patient(), extra); await ok(tech, "POST", `/radiology/orders/${o.id}/perform`, {}); await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o)); return o; };
    const o = await release({});
    assert.equal((await call(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 1 })).body.code, "UNPAID");
    assert.equal((await call(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 1, force: true })).status, 403);
    await ok(owner, "POST", `/radiology/orders/${o.id}/release`, { revision: 1, force: true });
    await ok(rad2, "POST", `/radiology/orders/${(await release({ urgency: "STAT" })).id}/release`, { revision: 1 });
  });

  it("a critical finding alerts the doctor before release and is closed once", async () => {
    const p = await patient(), o = await order("XCHEST", p, { urgency: "STAT" });
    await ok(tech, "POST", `/radiology/orders/${o.id}/perform`, {});
    assert.equal((await call(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { critical: true }))).status, 400, "say what is critical");
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { critical: true, criticalText: "Tension pneumothorax, left" }));
    const mine = (await ok(doc, "GET", "/inbox")).alerts.find((a: Row) => a.key.startsWith("scan-alert:"));
    assert.match(mine.detail, /Tension pneumothorax/); assert.equal(mine.severity, "critical");
    const [a] = (await ok(doc, "GET", `/radiology/alerts?patientId=${p.id}`)) as unknown as Row[];
    assert.equal(a!.mine, true); assert.equal(a!.canAcknowledge, true);
    assert.equal((await call(tech, "POST", `/radiology/alerts/${a!.id}/acknowledge`, { action: "Seen" })).status, 403, "a radiographer records a call, not an acknowledgement");
    const two = await Promise.all([1, 2].map(() => call(doc, "POST", `/radiology/alerts/${a!.id}/acknowledge`, { action: "Chest drain inserted" })));
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await call(other, "POST", `/radiology/alerts/${a!.id}/acknowledge`, { action: "Seen" })).status, 404);
    // Withdrawing the finding tells the doctor again.
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report({ revision: 1 }, { impression: "Skin fold, no pneumothorax." }));
    const again = (await ok(doc, "GET", `/radiology/alerts?patientId=${p.id}`)) as unknown as Row[];
    assert.deepEqual(again.map((x) => x.kind), ["CHANGED"]);
  });

  it("the front desk follows the order without reading it, and the patient reads it only once released", async () => {
    const p = await patient(), o = await performed(p);
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { impression: "Healed old fracture." }));
    const desk = await ok(rec, "GET", `/radiology/orders/${o.id}`);
    assert.equal(desk.clinicalQuestion, null); assert.deepEqual(desk.reports, []); assert.equal((await call(rec, "GET", `/radiology/orders/${o.id}/report.pdf`)).status, 409);
    const join = async (phone: string) => { const t = await patientToken(app, phone); await ok(t, "POST", `/patient/hospitals/${T.tenantId}/join`, { confirmYear: 1980 }); return t; };
    const mine = await join(p.phone);
    assert.deepEqual((await ok(mine, "GET", "/patient/records")).scanReports, []);
    assert.equal((await call(mine, "POST", `/patient/scans/${T.tenantId}/${o.id}/link`, {})).status, 404);
    await ok(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 1 });
    assert.equal((await ok(mine, "GET", "/patient/records")).scanReports[0].impression, "Healed old fracture.");
    const link = new URL((await ok(mine, "POST", `/patient/scans/${T.tenantId}/${o.id}/link`, {})).url);
    assert.match(pdfText((await app.inject({ method: "GET", url: link.pathname })).rawPayload), /Healed old fracture/);
    const stranger = await join((await patient()).phone);
    assert.equal((await call(stranger, "POST", `/patient/scans/${T.tenantId}/${o.id}/link`, {})).status, 404);
    const history = await ok(doc, "GET", `/patients/${p.id}/history`);
    assert.equal(history.events.find((e: Row) => e.type === "IMAGING").impression, "Healed old fracture.");
    const fhir = await ok(doc, "GET", `/radiology/orders/${o.id}/fhir`).then((b) => (b.entry ? b : JSON.parse(b.text)));
    assert.ok(fhir.entry.some((e: Row) => e.resource.resourceType === "DiagnosticReport"));
  });
});

describe("an ultrasound of a pregnancy", () => {
  const form = { ageYears: 27, children: [{ sex: "FEMALE", ageYears: 3 }], relativeName: "Ravi Kumar", address: "12 Main Road, Mysuru", selfReferral: false, referredBy: "Dr Asha, City Clinic", weeks: 20, indications: [2, 17] };
  const reg = (validUntil = "2099-12-31") => ok(owner, "PATCH", "/radiology/settings", { pcpndt: { regNo: "KA/MYS/1234", validUntil } });
  it("is not booked or done without the registration, Form F and the woman's declaration", async () => {
    const o = await order("OBUS", await patient({ gender: "FEMALE", dateOfBirth: "1999-01-01" }), { payment: { method: "CASH" } }, owner);
    const book = () => call(rec, "POST", `/radiology/orders/${o.id}/schedule`, { roomId: room.us, start: soon(60) });
    assert.equal((await book()).body.code, "PCPNDT_REGISTRATION");
    await reg("2020-01-01"); assert.equal((await book()).body.code, "PCPNDT_REGISTRATION", "a registration that ran out does not count");
    await reg(); assert.equal((await book()).body.code, "FORM_F");
    assert.equal((await call(rec, "PUT", `/radiology/orders/${o.id}/form-f`, { ...form, indications: [] })).status, 400);
    assert.equal((await call(rec, "PUT", `/radiology/orders/${o.id}/form-f`, { ...form, referredBy: undefined })).status, 400, "who referred her, or self-referral");
    await ok(rec, "PUT", `/radiology/orders/${o.id}/form-f`, form);
    assert.equal((await book()).status, 200);
    const perform = () => call(tech, "POST", `/radiology/orders/${o.id}/perform`, {});
    assert.equal((await perform()).body.code, "FORM_F", "she signs first");
    await ok(rec, "PUT", `/radiology/orders/${o.id}/form-f`, { ...form, womanDeclared: { how: "SIGNATURE" } });
    assert.equal((await call(rec, "PUT", `/radiology/orders/${o.id}/form-f`, { ...form, weeks: 21, womanDeclared: { how: "SIGNATURE" } })).body.code, "REASON_REQUIRED");
    // The desk that fills the form reads it back and prints it, until the scan is done. What comes after is a finding.
    const seen = await ok(rec, "GET", `/radiology/orders/${o.id}`);
    assert.equal(seen.formF.data.weeks, 20); assert.equal(seen.may.findings, false); assert.equal(seen.screening, null);
    assert.equal((await call(rec, "GET", `/radiology/orders/${o.id}/form-f.pdf`)).status, 200);
    assert.equal((await perform()).status, 200);
    assert.equal((await ok(rec, "GET", `/radiology/orders/${o.id}`)).formF, null);
    assert.equal((await call(rec, "GET", `/radiology/orders/${o.id}/form-f.pdf`)).status, 403);
    assert.equal((await call(rec, "PUT", `/radiology/orders/${o.id}/form-f`, { ...form, womanDeclared: { how: "SIGNATURE" }, reason: "Wrong weeks" })).status, 403);

    // The sex of the foetus is refused wherever it could be written.
    for (const words of ["Single live male foetus", "It is a girl", "बेटा", "Fetal gender seen"]) {
      const r = await call(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { findings: words }));
      assert.equal(r.status, 400, words); assert.equal(r.body.code, "FETAL_SEX");
    }
    assert.equal((await call(owner, "PATCH", `/radiology/studies/${study.OBUS!.id}`, { template: "Sex:" })).body.code, "FETAL_SEX", "not in the template either");
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o, { findings: "Single live foetus, 20 weeks." }));
    assert.equal((await call(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 1 })).body.code, "FORM_F", "the doctor signs before release");
    assert.equal((await call(tech, "POST", `/radiology/orders/${o.id}/form-f/declare`, { registrationNo: "KMC 1" })).status, 403);
    await ok(rad, "POST", `/radiology/orders/${o.id}/form-f/declare`, { registrationNo: "KMC 12345" });
    await ok(rad2, "POST", `/radiology/orders/${o.id}/release`, { revision: 1 });
    const pdf = pdfText((await call(rad, "GET", `/radiology/orders/${o.id}/form-f.pdf`)).body.raw);
    assert.match(pdf, /KA\/MYS\/1234/); assert.match(pdf, /KMC 12345/); assert.match(pdf, /Not the statutory form/);
    const kept = await inTenant(T, (tx) => tx.imagingFormF.findMany({ where: { orderId: o.id } }));
    assert.equal(kept.length, 3, "every version of the form is kept");
  });
  it("only an ultrasound can be marked as one", async () => {
    assert.equal((await call(owner, "POST", "/radiology/studies", { code: "BADOB", name: "CT", modality: "CT", pricePaise: 0, obstetric: true })).status, 400);
  });
});

describe("worklist for the machines and counts", () => {
  it("answers a bridge with the key, and nobody else", async () => {
    const p = await patient(), o = await order("XCHEST", p);
    const start = soon(24 * 60);
    await ok(rec, "POST", `/radiology/orders/${o.id}/schedule`, { roomId: room.x, start });
    assert.equal((await call(rec, "POST", "/radiology/worklist-key", {})).status, 403);
    const { key, path } = await ok(owner, "POST", "/radiology/worklist-key", {});
    const date = new Date(new Date(start).getTime() + 19_800_000).toISOString().slice(0, 10);
    const ask = (token?: string, tenant = path) => app.inject({ method: "GET", url: `${tenant}?date=${date}&ae=XR1`, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const r = await ask(key);
    assert.equal(r.statusCode, 200); assert.match(String(r.headers["content-type"]), /application\/dicom\+json/);
    const mine = (r.json() as Row[]).find((x) => x["00080050"].Value[0] === o.accessionNo)!;
    assert.equal(mine["00400100"].Value[0]["00400001"].Value[0], "XR1"); assert.equal(mine["00100020"].Value[0], p.patientNo);
    assert.equal((await ask()).statusCode, 401); assert.equal((await ask("x".repeat(40))).statusCode, 401);
    assert.equal((await ask(key, `/public/imaging-worklist/${O.tenantId}`)).statusCode, 401, "the key opens one hospital");
    await ok(owner, "POST", "/radiology/worklist-key", {});
    assert.equal((await ask(key)).statusCode, 401, "a new key ends the old one");
  });
  it("counts what was done and how long the reports took", async () => {
    const s = await ok(owner, "GET", "/radiology/stats");
    assert.ok(s.period.performed >= 5); assert.ok(s.period.released >= 3); assert.equal(s.period.amended, 1); assert.equal(typeof s.period.medianReportHours, "number");
    assert.ok(s.byModality.some((m: Row) => m.modality === "DX"));
    assert.equal((await ok(other, "GET", "/radiology/stats")).period.ordered, 0);
  });
  it("a hospital where radiology was switched off can finish and read, not start", async () => {
    const o = await performed();
    const flip = (enabled: boolean) => admin.tenantFeatureOverride.updateMany({ where: { tenantId: T.tenantId, feature: "radiology" }, data: { enabled } }); await flip(false);
    const { clearTenantCache } = await import("../src/gates"); clearTenantCache(); clearAuthzCache(T.tenantId);
    const p = await patient();
    assert.equal((await call(doc, "POST", "/radiology/orders", { patientId: p.id, studyId: study.XCHEST!.id, clinicalQuestion: "Any?" })).body.code, "DISABLED");
    await ok(rad, "PUT", `/radiology/orders/${o.id}/report`, report(o));
    await ok(rad, "GET", `/radiology/orders/${o.id}`);
    await flip(true); clearTenantCache();
  });
});
