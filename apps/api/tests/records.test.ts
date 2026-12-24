import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import type { TenantTx } from "@hms/db";
import { SHORT_LIST, SHORT_LIST_VERSION } from "@hms/contracts";
import { clearAuthzCache } from "../src/authz";
import { readCodeFile } from "../src/codes10";
import { upload } from "./dicomFile";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, noKnownAllergies, staffToken, switchOn, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let app: App, T: Fixture, O: Fixture, rec = "", doc = "", mrd = "", nurse = "", owner = "", other = "", plainReader = "";
const DAY = 86_400_000;
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, raw: r.rawPayload, text: r.body, body: String(r.headers["content-type"]).startsWith("application/json") ? (r.json() as Row) : {} }; };
const ok = async (token: string, method: string, url: string, payload?: unknown) => { const r = await call(token, method, url, payload); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${r.text.slice(0, 400)}`); return r.body; };
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
const asApp = (sql: string) => appDb.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; await tx.$executeRawUnsafe(sql); });
function pdfText(buf: Buffer): string {
  let out = "";
  for (let at = buf.indexOf("stream\n"); at >= 0; at = buf.indexOf("stream\n", at + 7)) { let page: string; try { page = inflateSync(buf.subarray(at + 7, buf.indexOf("\nendstream", at))).toString("latin1"); } catch { continue; } for (const m of page.matchAll(/\[([^\]]*)\] TJ/g)) out += [...m[1]!.matchAll(/<([0-9a-f]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("") + " "; }
  return out.replace(/\s+/g, " ");
}
let n = 0;
const NAMES = ["Asha Bhat", "Farida Khan", "Gopal Iyer", "Harish Nair", "Indu Menon", "Jaya Pillai", "Kiran Shah", "Leela Das", "Manoj Sen", "Nafisa Ali", "Omkar Jha", "Prema Rao", "Rajan Pal", "Sita Devi", "Tarun Roy", "Usha Kaul", "Vikram Bose", "Wasim Akhtar", "Yamini Sood", "Zubin Mody"];
const patient = async (extra: object = {}) => { const i = n++; return noKnownAllergies(T, (await ok(rec, "POST", "/patients", { fullName: `${NAMES[i % NAMES.length]} ${"ABCDEFGH"[Math.floor(i / NAMES.length)]}`, gender: "FEMALE", dateOfBirth: new Date(Date.UTC(1985, 0, 1 + i * 11)).toISOString().slice(0, 10), ...extra })) as { id: string }) as Promise<Row & { id: string }>; };
let ward = "";
const admit = async (p?: Row, extra: object = {}) => { p ??= await patient(); const bed = await inTenant(T, (tx) => tx.bed.findFirstOrThrow({ where: { wardId: ward, status: "AVAILABLE" } })); return { ...(await ok(owner, "POST", "/ipd/admissions", { patientId: p.id, bedId: bed.id, doctorId: T.doctor.id, reason: "Fever", ...extra })), patient: p } as Row; };
const leave = async (a: Row, type = "RECOVERED") => { await ok(owner, "POST", `/ipd/admissions/${a.id}/discharge`, { type, summary: { diagnosis: "Dengue fever", course: "Recovered" } }); return inTenant(T, (tx) => tx.recordFile.findFirstOrThrow({ where: { admissionId: a.id } })); };
const DENGUE = { system: "ICD10CM", version: SHORT_LIST_VERSION, code: "A90", text: "Dengue fever [classical dengue]" }, SUGAR = { system: "ICD10CM", version: SHORT_LIST_VERSION, code: "E11.9", text: "Type 2 diabetes mellitus without complications" };
const load = async (text: string, fields: Record<string, string>, token = mrd) => { const u = upload("codes.txt", Buffer.from(text), fields), r = await app.inject({ method: "POST", url: "/codes/sets", headers: { ...auth(token), ...u.headers }, payload: u.payload }); return { status: r.statusCode, body: r.json() as Row }; };

before(async () => {
  app = await makeApp(); T = await makeTenant("mrd"); O = await makeTenant("mrd2");
  await admin.tenant.updateMany({ where: { id: { in: [T.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } }); await switchOn(T, "radiology", "records"); await switchOn(O, "radiology", "records");
  const add = async (role: string, name: string) => staffToken(app, (await addStaff(T, role, name)).phone);
  rec = await staffToken(app, T.receptionist.phone); doc = await staffToken(app, T.doctor.phone); mrd = await add("MRD", "Records Ravi"); nurse = await add("NURSE", "Nurse"); owner = await add("OWNER", "Owner");
  await admin.tenantRole.create({ data: { tenantId: T.tenantId, key: "FILE_READER", name: "File reader", permissions: ["records:read", "records:manage"] } }); clearAuthzCache(T.tenantId); plainReader = await add("FILE_READER", "Clerk");
  other = await staffToken(app, (await addStaff(O, "OWNER", "Other")).phone);
  ward = (await ok(owner, "POST", "/ipd/wards", { name: "General", kind: "GENERAL", dailyRatePaise: 0, bedCount: 20 })).id;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

// Hand-written lines in the published layouts; not a copy of the classification.
const orderLine = (no: number, code: string, flag: 0 | 1, title: string) => `${String(no).padStart(5, "0")} ${code.padEnd(7)} ${flag} ${title.slice(0, 60).padEnd(60)} ${title}`;
describe("code lists", () => {
  it("finds a code by its number, by words in any order and by the words people use", async () => {
    const find = async (q: string) => ((await ok(doc, "GET", `/codes/search?q=${encodeURIComponent(q)}`)) as unknown as Row[]).map((c) => c.code);
    assert.equal((await find("E11.9"))[0], "E11.9"); assert.equal((await find("e119"))[0], "E11.9"); assert.ok((await find("diabetes type 2")).includes("E11.65"));
    assert.ok((await find("sugar")).includes("E11.9")); assert.deepEqual(await find("anaemia"), ["D50.9"]); assert.deepEqual(await find("zzz"), []); assert.deepEqual(await find("a"), []);
    assert.equal(new Set(SHORT_LIST.map((c) => c.code)).size, SHORT_LIST.length); assert.ok(SHORT_LIST.every((c) => /^[A-Z]\d[0-9A-Z](\.[0-9A-Z]{1,4})?$/.test(c.code) && c.title));
  });
  it("keeps each person's favourites, and what they used lately", async () => {
    const fav = await ok(doc, "POST", "/codes/favourites", { system: "ICD10CM", version: SHORT_LIST_VERSION, code: "I10", title: "Essential (primary) hypertension" });
    assert.equal((await call(doc, "POST", "/codes/favourites", { system: "ICD10CM", version: "x", code: "Q99.99", title: "Nothing" })).body.code, "UNKNOWN_CODE");
    assert.equal((await ok(doc, "GET", "/codes/mine")).favourites.length, 1); assert.equal((await ok(nurse, "GET", "/codes/mine")).favourites.length, 0);
    assert.equal((await call(nurse, "DELETE", `/codes/favourites/${fav.id}`)).status, 404); await ok(doc, "DELETE", `/codes/favourites/${fav.id}`);
  });
  it("reads the published layouts and a simple CSV, and refuses a file that is not whole", () => {
    const f = readCodeFile([orderLine(1, "A90", 1, "Dengue fever [classical dengue]"), orderLine(2, "E11", 0, "Type 2 diabetes mellitus"), orderLine(3, "E1165", 1, "Type 2 diabetes mellitus with hyperglycemia")].join("\r\n"));
    assert.equal(f.layout, "CMS_ORDER"); assert.deepEqual(f.rows.map((r) => [r.code, r.billable]), [["A90", true], ["E11", false], ["E11.65", true]]);
    assert.deepEqual(readCodeFile("A90     Dengue fever\nE1165   With hyperglycemia").rows.map((r) => r.code), ["A90", "E11.65"]);
    assert.deepEqual(readCodeFile('code,title,synonyms,heading\nX1,"Snake bite, viper",sarpa,\nX,Bites,,yes').rows, [{ code: "X1", title: "Snake bite, viper", billable: true, synonyms: "sarpa" }, { code: "X", title: "Bites", billable: false, synonyms: "" }]);
    for (const [text, why] of [["", /empty/], ["hello\nworld", /neither/], [`${orderLine(1, "A90", 1, "Dengue")}\nrubbish`, /Line 2/], ["code,title\nA1,One\nA1,Two", /twice/], ["code,title\nA1", /Line 2/]] as const) assert.throws(() => readCodeFile(text), why);
  });
  it("loading a list replaces the one before, keeps the version, and asks who may use it", async () => {
    const T2 = { system: "ICD10CM", version: "2027", source: "Made-up sample in the layout of the CMS file", licensed: "true" };
    const file = [orderLine(1, "A90", 1, "Dengue fever [classical dengue]"), orderLine(2, "E11", 0, "Type 2 diabetes mellitus"), orderLine(3, "E119", 1, "Type 2 diabetes mellitus without complications"), orderLine(4, "K359", 1, "Made-up appendix entry")].join("\n");
    assert.equal((await load(file, T2, doc)).status, 403); assert.equal((await load(file, { ...T2, licensed: "" })).status, 400); assert.equal((await load("PK\u0003\u0004zip", T2)).status, 415); assert.equal((await load(file, { ...T2, system: "ICD11" })).status, 400);
    assert.equal((await load(`${file}\nbroken`, T2)).status, 400); assert.equal((await inTenant(T, (tx) => tx.codeSet.count())), 0, "nothing is loaded in part");
    const a = await load(file, T2); assert.equal(a.status, 201, JSON.stringify(a.body)); assert.deepEqual([a.body.layout, a.body.codes, a.body.headings], ["CMS_ORDER", 4, 1]);
    const p = await patient(), stay = await admit(p), put = (d: object) => call(doc, "PUT", `/ipd/admissions/${stay.id}/diagnoses`, { basedOn: [], diagnoses: [{ stage: "PROVISIONAL", ...d }] });
    assert.equal((await put({ system: "ICD10CM", version: "2027", code: "E11", text: "Type 2 diabetes mellitus" })).body.code, "CODE_TOO_GENERAL");
    assert.equal((await put({ system: "ICD10CM", version: "2027", code: "J00", text: "Cold" })).body.code, "UNKNOWN_CODE", "the short list no longer counts once a whole list is loaded");
    assert.equal((await put({ system: "ICD10CM", version: "2027", code: "K35.9", text: "Made-up appendix entry" })).status, 200);
    const b = await load(file.split("\n").slice(0, 3).join("\n"), { ...T2, version: "2028" }); assert.equal(b.status, 201);
    const sets = (await ok(mrd, "GET", "/codes/sets")).sets as Row[]; assert.deepEqual(sets.map((s) => [s.version, s.active]), [["2028", true], ["2027", false]]);
    assert.equal(((await ok(doc, "GET", `/ipd/admissions/${stay.id}/diagnoses`)) as unknown as Row[])[0]!.version, "2027", "what was coded keeps its version");
    assert.deepEqual((await ok(other, "GET", "/codes/sets")).sets, []);
    await assert.rejects(asApp(`UPDATE hms.diagnosis_codes SET title = 'x'`), /permission denied/);
    // The rest of the tests use the short list again.
    await inTenant(T, (tx) => tx.codeSet.updateMany({ data: { active: false, retiredAt: new Date() } }));
  });
});

describe("diagnoses", () => {
  const visit = async () => { const p = await patient(), a = await ok(rec, "POST", "/appointments", { patientId: p.id, doctorId: T.doctor.id, scheduledAt: new Date(Date.now() + 60_000).toISOString() }); await ok(rec, "PATCH", `/appointments/${a.id}`, { status: "CHECKED_IN" }); return { p, id: a.id as string }; };
  it("of a visit: the doctor's until it is signed, then only medical records can add a code", async () => {
    const v = await visit(), url = `/appointments/${v.id}/diagnoses`;
    assert.equal((await call(nurse, "PUT", url, { basedOn: [], diagnoses: [DENGUE] })).status, 403); assert.equal((await call(other, "PUT", url, { basedOn: [], diagnoses: [DENGUE] })).status, 404);
    assert.equal((await call(doc, "PUT", url, { basedOn: [], diagnoses: [{ ...DENGUE, role: "PRINCIPAL" }, { ...SUGAR, role: "PRINCIPAL" }] })).status, 400); assert.equal((await call(doc, "PUT", url, { basedOn: [], diagnoses: [{ code: "A90", text: "Dengue" }] })).status, 400, "a code without its system");
    const first = (await ok(doc, "PUT", url, { basedOn: [], diagnoses: [{ ...DENGUE, role: "PRINCIPAL", certainty: "SUSPECTED" }, { text: "Mild dehydration" }] })) as unknown as Row[];
    assert.deepEqual(first.map((d) => [d.role, d.code]), [["PRINCIPAL", "A90"], ["SECONDARY", null]]);
    assert.equal((await call(doc, "PUT", url, { basedOn: [first[0]!.id], diagnoses: [SUGAR] })).body.code, "CHANGED", "someone who did not see the second one cannot drop it");
    const second = (await ok(doc, "PUT", url, { basedOn: first.map((d) => d.id), diagnoses: [{ ...DENGUE, role: "PRINCIPAL", certainty: "CONFIRMED" }, { text: "Mild dehydration" }] })) as unknown as Row[];
    assert.equal(second.find((d) => !d.code)!.id, first.find((d) => !d.code)!.id, "what did not change is not written again");
    assert.equal(await inTenant(T, (tx) => tx.diagnosis.count({ where: { patientId: v.p.id } })), 3, "the earlier entry is kept");
    await assert.rejects(asApp(`UPDATE hms.diagnoses SET text = 'x' WHERE patient_id = '${v.p.id}'`), /permission denied/); await assert.rejects(asApp(`DELETE FROM hms.diagnoses`), /permission denied/);

    await ok(doc, "PUT", `/appointments/${v.id}/consultation`, { diagnosis: "Dengue fever [classical dengue] (A90); Mild dehydration", items: [] }); await ok(doc, "POST", `/appointments/${v.id}/consultation/complete`, {});
    const now = second.map((d) => d.id), more = { basedOn: now, diagnoses: [{ ...DENGUE, role: "PRINCIPAL", certainty: "CONFIRMED" }, { text: "Mild dehydration" }, SUGAR] };
    assert.equal((await call(doc, "PUT", url, more)).status, 409); await ok(mrd, "PUT", url, more);
    const h = await ok(doc, "GET", `/patients/${v.p.id}/history`); assert.deepEqual(h.problems.map((x: Row) => x.code ?? x.text).sort(), ["A90", "E11.9", "Mild dehydration"]);

    const c = await inTenant(T, (tx) => tx.consultation.findFirstOrThrow({ where: { patientId: v.p.id } })), print = async () => pdfText((await call(doc, "GET", `/consultations/${c.id}/prescription.pdf`)).raw);
    assert.doesNotMatch(await print(), /E11\.9/); await ok(mrd, "PATCH", "/records/settings", { printCodes: true }); const paper = await print(); assert.match(paper, /Mild dehydration/); assert.match(paper, /E11\.9/); await ok(mrd, "PATCH", "/records/settings", { printCodes: false });
  });
  it("of a visit: what the doctor writes is what is recorded, and a correction ends the old entry and keeps it", async () => {
    const v = await visit(), url = `/appointments/${v.id}`, live = async () => ((await ok(doc, "GET", `${url}/diagnoses`)) as unknown as Row[]).map((d) => [d.role, d.certainty, d.code, d.text]);
    await ok(doc, "PUT", `${url}/consultation`, { diagnosis: "Essential (primary) hypertension (I10); ?anaemia; Seen by us before (X99.99)", items: [] }); assert.deepEqual(await live(), [], "a draft is not a diagnosis yet");
    await ok(doc, "POST", `${url}/consultation/complete`, {});
    assert.deepEqual(await live(), [["PRINCIPAL", "CONFIRMED", "I10", "Essential (primary) hypertension"], ["SECONDARY", "SUSPECTED", null, "?anaemia"], ["SECONDARY", "CONFIRMED", null, "Seen by us before (X99.99)"]], "a code nobody can look up stays in the words");
    const now = ((await ok(mrd, "GET", `${url}/diagnoses`)) as unknown as Row[]); await ok(mrd, "PUT", `${url}/diagnoses`, { basedOn: now.map((d) => d.id), diagnoses: [...now.map((d) => ({ role: d.role, certainty: d.certainty, text: d.text, ...(d.code ? { system: d.system, version: d.version, code: d.code } : {}) })), SUGAR] });
    await ok(doc, "POST", `${url}/consultation/amend`, { expectedVersion: 1, reason: "Blood count came back", diagnosis: "Essential (primary) hypertension (I10); Iron deficiency anemia, unspecified (D50.9)" });
    assert.deepEqual((await live()).map((x) => x[2]).sort(), ["D50.9", "E11.9", "I10"], "what was coded by hand stays");
    const all = await inTenant(T, (tx) => tx.diagnosis.findMany({ where: { patientId: v.p.id }, orderBy: { position: "asc" } })); assert.equal(all.length, 5); assert.ok(all.filter((d) => d.endedAt).every((d) => d.endedBy === T.doctor.id)); assert.equal(all.filter((d) => d.endedAt).length, 2);
  });
  it("on admission: a first idea, coded where the doctor chose a code", async () => {
    const a = await admit(undefined, { provisionalDiagnosis: "Pneumonia, unspecified organism (J18.9)" }), [d] = (await ok(doc, "GET", `/ipd/admissions/${a.id}/diagnoses`)) as unknown as Row[];
    assert.deepEqual([d!.stage, d!.certainty, d!.code], ["PROVISIONAL", "SUSPECTED", "J18.9"]);
  });
  it("two people saving at once: one is told", async () => {
    const v = await visit(), r = await Promise.all([DENGUE, SUGAR].map((d) => call(doc, "PUT", `/appointments/${v.id}/diagnoses`, { basedOn: [], diagnoses: [d] })));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  });
  it("of an emergency visit: only once the person is known", async () => {
    const e = await ok(owner, "POST", "/er/visits", { patientLabel: "Unknown man", complaint: "Fall", triage: 3 });
    assert.match((await call(doc, "PUT", `/er/visits/${e.id}/diagnoses`, { basedOn: [], diagnoses: [DENGUE] })).body.error, /Register the patient/);
    const p = await patient(), k = await ok(owner, "POST", "/er/visits", { patientId: p.id, patientLabel: "Known", complaint: "Fever", triage: 3 });
    assert.equal(((await ok(doc, "PUT", `/er/visits/${k.id}/diagnoses`, { basedOn: [], diagnoses: [DENGUE] })) as unknown as Row[]).length, 1);
  });
  it("procedures belong to the days of the stay", async () => {
    const a = await admit(), url = `/ipd/admissions/${a.id}/procedures`, today = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
    assert.equal((await call(doc, "PUT", url, { basedOn: [], procedures: [{ text: "Appendicectomy", doneOn: "2020-01-01" }] })).status, 400);
    assert.equal(((await ok(doc, "PUT", url, { basedOn: [], procedures: [{ text: "Lumbar puncture", doneOn: today }] })) as unknown as Row[])[0]!.text, "Lumbar puncture");
  });
});

describe("a case file", () => {
  it("opens at discharge, asks doctors for what is missing, locks when complete, and then takes only late entries", async () => {
    const a = await admit(), f = await leave(a), url = `/records/files/${f.id}`;
    assert.equal((await call(doc, "GET", url)).status, 403); assert.equal((await call(other, "GET", url)).status, 404);
    const seen = await ok(mrd, "GET", url), by = (k: string, d: Row = seen) => d.items.find((i: Row) => i.key === k);
    assert.equal(by("summary").by, "SYSTEM"); assert.equal(by("final_coded").state, "MISSING"); assert.equal(by("surgery_notes"), undefined, "no operation, no operation notes");
    assert.equal((await call(mrd, "PUT", `${url}/items`, { itemKey: "final_coded", state: "PRESENT" })).status, 409, "a tick does not make it coded");
    assert.match((await call(mrd, "POST", `${url}/lock`)).body.error, /Final diagnosis coded/);

    const two = await Promise.all([1, 2].map(() => call(mrd, "POST", `${url}/deficiencies`, { itemKey: "notes", doctorId: T.doctor.id }))); assert.deepEqual(two.map((r) => r.status).sort(), [200, 409], "asked once");
    const task = ((await ok(doc, "GET", "/tasks")) as unknown as Row[]).find((t) => t.title.includes(a.admissionNo))!; assert.match(task.title, /notes signed/i);
    const [g] = (await ok(mrd, "GET", "/records/deficiencies")) as unknown as Row[]; assert.equal(g!.doctorId, T.doctor.id);
    await ok(doc, "PATCH", `/tasks/${task.id}`, { status: "DONE" });
    const d = g!.items.find((x: Row) => x.fileId === f.id); await ok(mrd, "POST", `/records/deficiencies/${d.id}/remind`, {});
    assert.equal((await inTenant(T, (tx) => tx.task.findUniqueOrThrow({ where: { id: task.id } }))).status, "OPEN", "closing the task does not put the paper in the file"); assert.equal((await call(mrd, "POST", `/records/deficiencies/${d.id}/remind`, {})).status, 409, "not twice in a row");
    await ok(mrd, "PUT", `${url}/items`, { itemKey: "notes", state: "PRESENT" });
    assert.equal((await inTenant(T, (tx) => tx.task.findUniqueOrThrow({ where: { id: task.id } }))).status, "DONE");
    assert.equal((await call(mrd, "PUT", `${url}/items`, { itemKey: "consent", state: "NOT_NEEDED" })).status, 400, "say why"); await ok(mrd, "PUT", `${url}/items`, { itemKey: "consent", state: "NOT_NEEDED", note: "On the admission form" }); await ok(mrd, "PUT", `${url}/items`, { itemKey: "investigations", state: "PRESENT" });
    const words = (await ok(mrd, "GET", `/ipd/admissions/${a.id}/diagnoses`)) as unknown as Row[]; assert.deepEqual(words.map((d) => [d.stage, d.role, d.code, d.text]), [["FINAL", "PRINCIPAL", null, "Dengue fever"]], "what the summary says, still without a code");
    await ok(mrd, "PUT", `/ipd/admissions/${a.id}/diagnoses`, { basedOn: words.map((d) => d.id), diagnoses: [{ ...DENGUE, stage: "FINAL", role: "PRINCIPAL" }] });
    assert.ok((await ok(mrd, "GET", "/records/files?view=ready")).files.some((x: Row) => x.id === f.id)); assert.ok(!(await ok(mrd, "GET", "/records/files?view=coding")).files.some((x: Row) => x.id === f.id));
    assert.equal((await call(mrd, "POST", `${url}/amend`, { text: "Added", reason: "Forgotten" })).status, 409, "an open file has no late entries");
    assert.ok((await ok(mrd, "POST", `${url}/lock`)).lockedAt);

    assert.equal((await call(mrd, "PUT", `${url}/items`, { itemKey: "notes", state: "MISSING" })).body.code, "LOCKED");
    const now = ((await ok(mrd, "GET", `/ipd/admissions/${a.id}/diagnoses`)) as unknown as Row[]).map((x) => x.id), change = { basedOn: now, diagnoses: [{ ...SUGAR, stage: "FINAL", role: "PRINCIPAL" }] };
    assert.equal((await call(doc, "PUT", `/ipd/admissions/${a.id}/diagnoses`, { ...change, reason: "Wrong code" })).status, 403); assert.equal((await call(mrd, "PUT", `/ipd/admissions/${a.id}/diagnoses`, change)).body.code, "LOCKED"); await ok(mrd, "PUT", `/ipd/admissions/${a.id}/diagnoses`, { ...change, reason: "Wrong code chosen" });
    await ok(doc, "POST", `${url}/amend`, { text: "Patient was also told to return in a week.", reason: "Left out of the summary" });
    const end = await ok(mrd, "GET", url); assert.equal(end.amendments.length, 2); assert.match(end.amendments[0].text, /A90.*Taken out|Taken out: A90/); assert.equal(end.amendments[1].reason, "Left out of the summary");
    await assert.rejects(asApp(`UPDATE hms.record_amendments SET text = 'x'`), /permission denied/);
  });
  it("the paper file is tracked from shelf to hand and back, and a legal hold outlives the retention period", async () => {
    const f = await leave(await admit()), url = `/records/files/${f.id}`, move = (b: object) => call(mrd, "POST", `${url}/move`, b);
    assert.equal((await move({ kind: "ISSUED", toWhom: "Dr A", purpose: "Audit" })).status, 409, "it has to be received first"); assert.equal((await move({ kind: "RECEIVED", location: "Rack 4" })).status, 200);
    assert.equal((await move({ kind: "ISSUED", toWhom: "Dr A", purpose: "Audit", dueBack: "2020-01-01" })).status, 400);
    const r = await Promise.all(["Dr A", "Dr B"].map((toWhom) => move({ kind: "ISSUED", toWhom, purpose: "Audit" }))); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409], "one file, one holder");
    assert.equal((await ok(mrd, "GET", "/records/files?view=out")).files.length, 1); assert.equal((await move({ kind: "SHELVED", location: "Rack 5" })).status, 409); const back = await move({ kind: "RETURNED" }); assert.equal(back.body.heldBy, null); assert.equal(back.body.location, "Rack 4"); assert.equal(back.body.movements.length, 3);

    assert.equal((await call(mrd, "PATCH", "/records/settings", { retentionYears: 2 })).status, 400, "not below the 3 years of the medical council's rules"); await ok(mrd, "PATCH", "/records/settings", { retentionYears: 5 });
    await inTenant(T, (tx) => tx.admission.update({ where: { id: f.admissionId }, data: { admittedAt: new Date(Date.now() - 2010 * DAY), dischargedAt: new Date(Date.now() - 2000 * DAY) } }));
    const due = async () => (await ok(mrd, "GET", "/records/files?view=retention")).files.map((x: Row) => x.id); assert.deepEqual(await due(), [f.id]);
    await ok(mrd, "POST", `${url}/hold`, { reason: "Consumer court case 12/2026" }); assert.deepEqual(await due(), []); assert.equal((await call(mrd, "POST", `${url}/hold`, { reason: "Again" })).status, 409); assert.equal((await call(mrd, "POST", `${url}/unhold`, {})).status, 400); await ok(mrd, "POST", `${url}/unhold`, { reason: "Case closed" }); assert.deepEqual(await due(), [f.id]);
    await ok(mrd, "PATCH", "/records/settings", { retentionYears: null });
  });
});

describe("the registers", () => {
  it("a medico-legal case is numbered, kept to those who may see it, and corrected without losing the old words", async () => {
    const p = await patient(), a = await admit(p), body = { admissionId: a.id, nature: "ROAD_ACCIDENT", history: "Hit by a car, says his brother", examinedAt: new Date().toISOString() };
    assert.equal((await call(nurse, "POST", "/records/mlc", body)).status, 403); assert.equal((await call(doc, "POST", "/records/mlc", { ...body, intimatedAt: new Date().toISOString() })).status, 400, "which police station?");
    const two = await Promise.all([1, 2].map(() => call(doc, "POST", "/records/mlc", body))); assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]); const m = two.find((r) => r.status === 201)!.body; assert.match(m.mlcNo, /^MLC-\d{4}-0001$/); assert.equal(m.patientId, p.id);
    assert.equal((await call(plainReader, "GET", "/records/mlc")).status, 403); assert.equal((await call(other, "GET", `/records/mlc/${m.id}`)).status, 404);
    assert.equal((await call(doc, "PATCH", `/records/mlc/${m.id}`, { policeStation: "MG Road" })).status, 400, "say why"); const c = await ok(doc, "PATCH", `/records/mlc/${m.id}`, { history: "Hit by a two-wheeler, says his brother", policeStation: "MG Road", intimatedAt: new Date().toISOString(), reason: "Brother corrected it" });
    assert.equal(c.changes[0].before.history, "Hit by a car, says his brother"); assert.equal((await call(doc, "PATCH", `/records/mlc/${m.id}`, { policeStation: "MG Road", reason: "Same again" })).status, 400);
    await assert.rejects(asApp(`DELETE FROM hms.register_changes`), /permission denied/); await assert.rejects(asApp(`DELETE FROM hms.mlc_cases`), /permission denied/);
    assert.ok(!JSON.stringify(await inTenant(T, (tx) => tx.auditLog.findMany({ where: { entity: "mlc_case" } }))).includes("two-wheeler"), "the audit trail says what was done, not what is in the register");
    const paper = pdfText((await call(doc, "GET", `/records/mlc/${m.id}/extract.pdf`)).raw); assert.match(paper, /two-wheeler/); assert.match(paper, /Not the wound certificate/); assert.match(paper, /Brother corrected it/);

    // The case file asks for the medico-legal papers; only those who work with the register learn why.
    const f = await leave(a); assert.ok((await ok(mrd, "GET", `/records/files/${f.id}`)).items.some((i: Row) => i.key === "mlc_papers")); const clerk = await ok(plainReader, "GET", `/records/files/${f.id}`); assert.equal(clerk.medicoLegal, null); assert.ok(!clerk.items.some((i: Row) => i.key === "mlc_papers"));

    // Copies of a medico-legal record are decided by someone who may open the register.
    const r = await ok(plainReader, "POST", "/records/releases", { patientId: p.id, admissionId: a.id, requestedBy: "Suresh", authority: "POLICE", authorityRef: "Letter 44/2026", asked: "Discharge summary" });
    assert.equal((await call(plainReader, "POST", `/records/releases/${r.id}/decide`, { decision: "RELEASED", given: "Summary", givenTo: "SI Kumar", copies: 1 })).status, 403); await ok(mrd, "POST", `/records/releases/${r.id}/decide`, { decision: "RELEASED", given: "Summary, 3 pages", givenTo: "SI Kumar", copies: 1 });
    // An unidentified person in the emergency department can be entered too.
    const e = await ok(owner, "POST", "/er/visits", { patientLabel: "Unknown woman, about 30", complaint: "Burns", triage: 1 }); assert.equal((await ok(doc, "POST", "/records/mlc", { erVisitId: e.id, nature: "BURNS", history: "Brought by neighbours", examinedAt: new Date().toISOString() })).patientLabel, "Unknown woman, about 30");
  });
  it("a birth is entered once, twins twice, with an extract that is no certificate", async () => {
    const m = await patient(), born = new Date(Date.now() - 3 * 3_600_000).toISOString(), body = { motherId: m.id, bornAt: born, sex: "FEMALE", deliveryMode: "NORMAL", attendedBy: "Dr Asha", weightGrams: 2900 };
    assert.equal((await call(rec, "POST", "/records/births", body)).status, 403); assert.equal((await call(mrd, "POST", "/records/births", { ...body, motherId: (await patient({ gender: "MALE" })).id })).status, 400); assert.equal((await call(mrd, "POST", "/records/births", { ...body, bornAt: new Date(Date.now() + DAY).toISOString() })).status, 400);
    const two = await Promise.all([mrd, doc].map((t) => call(t, "POST", "/records/births", body))); assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]); const b = two.find((r) => r.status === 201)!.body; assert.match(b.registerNo, /^BR-\d{4}-0001$/);
    await ok(mrd, "POST", "/records/births", { ...body, birthOrder: 2, sex: "MALE" });
    assert.equal((await call(doc, "PATCH", `/records/births/${b.id}`, { fatherName: "Ravi", reason: "Told later" })).status, 403); assert.equal((await ok(mrd, "PATCH", `/records/births/${b.id}`, { fatherName: "Ravi", reason: "Told later" })).changes.length, 1);
    assert.match(pdfText((await call(mrd, "GET", `/records/births/${b.id}/extract.pdf`)).raw), /Not a birth certificate/); assert.equal((await call(other, "GET", `/records/births/${b.id}`)).status, 404);
  });
  it("a death that was discharged but not entered is listed until it is, and a cause of death needs a doctor's name", async () => {
    const a = await admit(), f = await leave(a, "DEATH"), list = async () => (await ok(mrd, "GET", "/records/deaths")).missing.map((x: Row) => x.admissionId); assert.ok((await list()).includes(a.id));
    const body = { patientId: a.patient.id, admissionId: a.id, diedAt: new Date().toISOString(), immediateCause: "Septic shock", manner: "NATURAL" };
    assert.equal((await call(mrd, "POST", "/records/deaths", body)).status, 400); assert.equal((await call(mrd, "POST", "/records/deaths", { ...body, certifiedBy: T.doctor.id, diedAt: "2020-01-01T00:00:00Z" })).status, 400);
    await ok(mrd, "POST", `/records/files/${f.id}/deficiencies`, { itemKey: "death_register", doctorId: T.doctor.id });
    const two = await Promise.all([doc, mrd].map((t) => call(t, "POST", "/records/deaths", { ...body, certifiedBy: T.doctor.id }))); assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]); assert.ok(!(await list()).includes(a.id));
    const file = await ok(mrd, "GET", `/records/files/${f.id}`); assert.equal(file.items.find((i: Row) => i.key === "death_register").state, "PRESENT"); assert.ok(file.deficiencies[0].resolvedAt, "entering it settles what was asked for");
    const d = two.find((r) => r.status === 201)!.body; assert.equal((await call(mrd, "PATCH", `/records/deaths/${d.id}`, { bodyGivenAt: "2020-01-01T00:00:00Z", reason: "Handed over" })).status, 400);
    assert.match(pdfText((await call(mrd, "GET", `/records/deaths/${d.id}/extract.pdf`)).raw), /Not a death certificate/);
  });
});

describe("copies given out", () => {
  it("records who asked, on what right, and what they got, within 72 hours", async () => {
    const p = await patient(), body = { patientId: p.id, requestedBy: "Asha", authority: "PATIENT", idProof: "Voter card", asked: "All reports of 2026" };
    assert.equal((await call(mrd, "POST", "/records/releases", { ...body, authority: "INSURER" })).status, 400, "on what authority?"); assert.equal((await call(mrd, "POST", "/records/releases", { ...body, idProof: "1234 5678 9012" })).status, 400, "the kind of proof, not its number"); assert.equal((await call(doc, "POST", "/records/releases", body)).status, 403);
    const r = await ok(mrd, "POST", "/records/releases", body); assert.equal(new Date(r.dueAt).getTime() - new Date(r.requestedAt).getTime(), 72 * 3_600_000);
    const two = await Promise.all([{ decision: "RELEASED", given: "12 pages", givenTo: "Asha", copies: 1 }, { decision: "REFUSED", refusal: "No proof of identity" }].map((x) => call(mrd, "POST", `/records/releases/${r.id}/decide`, x))); assert.deepEqual(two.map((x) => x.status).sort(), [200, 409]);
    assert.equal((await call(other, "POST", `/records/releases/${r.id}/decide`, { decision: "REFUSED", refusal: "No" + "ne" })).status, 404);
    await inTenant(T, async (tx) => { const x = await tx.recordRelease.create({ data: { tenantId: T.tenantId, branchId: r.branchId, requestNo: "REL-X", patientId: p.id, requestedBy: "Asha", authority: "PATIENT", asked: "Old", dueAt: new Date(Date.now() - DAY), takenBy: T.doctor.id } }); return x; });
    assert.ok(((await ok(owner, "GET", "/tasks/suggestions")) as unknown as Row[]).some((s) => s.kind === "RECORDS" && s.priority === "URGENT"));
  });
});

describe("statistics", () => {
  it("counts patient days, stays, turnover, deaths and coded diagnoses by month", async () => {
    await inTenant(O, async (tx) => {
      const b = await tx.branch.findFirstOrThrow(), w = await tx.ward.create({ data: { tenantId: O.tenantId, branchId: b.id, name: "W", kind: "GENERAL", dailyRatePaise: 0 } }); for (const code of ["1", "2"]) await tx.bed.create({ data: { tenantId: O.tenantId, wardId: w.id, code } });
      const stay = async (no: number, from: string, to: string | null, type: "RECOVERED" | "DEATH" = "RECOVERED") => { const p = await tx.patient.create({ data: { tenantId: O.tenantId, patientNo: `S-${no}`, fullName: `S ${no}` } }), a = await tx.admission.create({ data: { tenantId: O.tenantId, branchId: b.id, patientId: p.id, admissionNo: `A-${no}`, doctorId: O.doctor.id, reason: "x", admittedAt: new Date(`${from}:00+05:30`), createdBy: O.doctor.id, ...(to ? { status: "DISCHARGED", dischargedAt: new Date(`${to}:00+05:30`), dischargeType: type } : {}) } }); if (to) await tx.diagnosis.create({ data: { tenantId: O.tenantId, branchId: b.id, patientId: p.id, admissionId: a.id, stage: "FINAL", role: "PRINCIPAL", certainty: "CONFIRMED", ...DENGUE, recordedBy: O.doctor.id } }); };
      await stay(1, "2026-03-28T10:00", "2026-04-03T10:00"); // over the end of a month
      await stay(2, "2026-04-10T08:00", "2026-04-10T18:00"); // in and out on one day
      await stay(3, "2026-04-20T23:30", "2026-04-22T01:00", "DEATH");
    });
    const s = await ok(other, "GET", "/records/statistics?from=2026-03&to=2026-04"), [mar, apr] = s.months;
    assert.deepEqual([mar.atStart, mar.admissions, mar.discharges, mar.atEnd, mar.patientDays], [0, 1, 0, 1, 4]);
    // April: two nights of the first stay, one day of the second, two nights of the third.
    assert.deepEqual([apr.atStart, apr.admissions, apr.discharges, apr.deaths, apr.deathsWithin48h, apr.atEnd, apr.patientDays], [1, 2, 3, 1, 1, 0, 5]);
    assert.equal(apr.averageStay, 3, "6 + 1 + 2 days over 3 stays"); assert.equal(apr.turnover, 1.5); assert.equal(apr.occupancyPct, 8.3); assert.equal(s.uncodedStays, 0);
    assert.deepEqual(s.morbidity.map((m: Row) => [m.code, m.stays, m.deaths]), [["A90", 3, 1]]);
    const csv = await call(other, "GET", "/records/statistics.csv?from=2026-03&to=2026-04"); assert.match(csv.text, /2026-04,2,1,2,3,1,1,0,5,8\.3,3,1\.5,0,0/); assert.match((await call(other, "GET", "/records/statistics.csv?table=morbidity&from=2026-04&to=2026-04")).text, /ICD10CM,.*,A90,/);
    assert.equal((await call(other, "GET", "/records/statistics?from=2020-01&to=2026-04")).status, 400);
  });
});
