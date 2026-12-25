import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import type { TenantTx } from "@hms/db";
import { compareWithOrder, readDicom } from "../src/dicom";
import { firstPart, isInside, pacsAddressProblem } from "../src/pacs";
import { LocalFileStore } from "../src/storage";
import { dicomFile, upload, type Made } from "./dicomFile";
import { addStaff, admin, appDb, auth, cleanupTenant, makeApp, makeTenant, noKnownAllergies, staffToken, switchOn, testStore, type Fixture } from "./helpers";

type App = Awaited<ReturnType<typeof makeApp>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let app: App, T: Fixture, O: Fixture, tech = "", owner = "", doc = "", rec = "", other = "", p: Row, studyId = "";
const call = async (token: string, method: string, url: string, payload?: unknown) => { const r = await app.inject({ method: method as "GET", url, headers: auth(token), payload: payload as object | undefined }); return { status: r.statusCode, raw: r.rawPayload, headers: r.headers, body: String(r.headers["content-type"]).startsWith("application/json") ? (r.json() as Row) : {} }; };
const ok = async (token: string, method: string, url: string, payload?: unknown) => { const r = await call(token, method, url, payload); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const add = async (id: string, name: string, bytes: Buffer, fields: Record<string, string> = {}, token = tech) => { const u = upload(name, bytes, fields), r = await app.inject({ method: "POST", url: `/radiology/orders/${id}/files`, headers: { ...auth(token), ...u.headers }, payload: u.payload }); return { status: r.statusCode, body: r.json() as Row }; };
const inTenant = <R>(f: Fixture, fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantId}, true)`; return fn(tx); });
const scan = async () => { const o = await ok(doc, "POST", "/radiology/orders", { patientId: p.id, studyId, clinicalQuestion: "Any bleed?", pregnancy: "NOT_APPLICABLE" }); return ok(tech, "POST", `/radiology/orders/${o.id}/perform`, {}); };
const matching = (o: Row, extra: Made = {}) => dicomFile({ accession: o.accessionNo, patientId: p.patientNo, name: "RAO^MOHAN", birth: "19700615", sex: "M", ...extra });
/** How many files the store holds for this hospital, so a refused upload can be shown to leave nothing behind. */
const stored = () => { const dir = (testStore as unknown as { dir: string }).dir; const count = (d: string): number => readdirSync(d).reduce((n, f) => n + (statSync(path.join(d, f)).isDirectory() ? count(path.join(d, f)) : 1), 0); return count(dir); };

before(async () => {
  app = await makeApp(); T = await makeTenant("images"); O = await makeTenant("images2");
  await admin.tenant.updateMany({ where: { id: { in: [T.tenantId, O.tenantId] } }, data: { planCode: "UNLIMITED" } }); await switchOn(T, "radiology", "records"); await switchOn(O, "radiology", "records");
  tech = await staffToken(app, (await addStaff(T, "RADIOGRAPHER", "Tech")).phone); owner = await staffToken(app, (await addStaff(T, "OWNER", "Owner")).phone);
  doc = await staffToken(app, T.doctor.phone); rec = await staffToken(app, T.receptionist.phone); other = await staffToken(app, (await addStaff(O, "OWNER", "Other")).phone);
  p = await ok(rec, "POST", "/patients", { fullName: "Mohan Rao", gender: "MALE", dateOfBirth: "1970-06-15" }); await noKnownAllergies(T, p as { id: string });
  studyId = (await ok(owner, "POST", "/radiology/studies", { code: "CTBRAIN", name: "CT brain", modality: "CT", pricePaise: 300_000 })).id;
});
after(async () => { await cleanupTenant(T); await cleanupTenant(O); await app.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("reading a DICOM header", () => {
  it("finds who and what it shows, and says what does not agree", () => {
    const h = readDicom(dicomFile({ accession: "RAD-2026-00001", patientId: "T-I-000001", name: "RAO^MOHAN", birth: "19700615", sex: "M", instanceNo: 4 }))!;
    assert.deepEqual([h.modality, h.rows, h.columns, h.instanceNo, h.seriesText, h.transferSyntax], ["CT", 8, 8, 4, "Axial", "1.2.840.10008.1.2.1"]);
    assert.deepEqual(h.who, { patientId: "T-I-000001", name: "RAO MOHAN", birthDate: "19700615", sex: "M", accession: "RAD-2026-00001", studyDate: "20260102" });
    const patient = { patientNo: "T-I-000001", fullName: "Mohan Rao", dateOfBirth: new Date("1970-06-15"), dobEstimated: false, gender: "MALE" as const };
    const o = { accessionNo: "RAD-2026-00001", modality: "CT", patient };
    assert.deepEqual(compareWithOrder(h, o), []);
    const says = (m: Made) => compareWithOrder(readDicom(dicomFile({ accession: "RAD-2026-00001", patientId: "T-I-000001", ...m }))!, o).map((x) => x.what);
    assert.deepEqual(says({ patientId: "T-I-000099" }), ["patientId"]); assert.deepEqual(says({ accession: "RAD-2026-00009" }), ["accession"]);
    assert.deepEqual(says({ name: "KHAN^SALMA", sex: "F", birth: "19900101" }), ["name", "birthDate", "sex"]); assert.deepEqual(says({ modality: "MR" }), ["modality"]);
    assert.deepEqual(compareWithOrder(readDicom(dicomFile({}))!, o).map((x) => x.what), ["unidentified"], "silence is not agreement");
    assert.deepEqual(compareWithOrder(readDicom(dicomFile({ patientId: "OLD-7" }))!, { ...o, formerNos: ["OLD-7"] }), [], "a number from a record that was joined still counts");
    assert.equal(readDicom(Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), randomBytes(200)])), null);
  });
});

describe("images on an order", () => {
  it("takes a matching image once, encrypted, and gives back the same bytes", async () => {
    const o = await scan(), f = matching(o);
    assert.equal((await add(o.id, "a.dcm", f, {}, rec)).status, 403);
    const first = await add(o.id, "a.dcm", f);
    assert.equal(first.status, 201, JSON.stringify(first.body)); const n = stored();
    const again = await add(o.id, "a.dcm", f);
    assert.equal(again.status, 200); assert.equal(again.body.duplicate, true); assert.equal(stored(), n, "the second copy is not kept");
    const back = await call(doc, "GET", `/radiology/files/${first.body.id}/content`);
    assert.equal(back.status, 200); assert.ok(back.raw.equals(f));
    const key = (await inTenant(T, (tx) => tx.imagingFile.findUniqueOrThrow({ where: { id: first.body.id } }))).storageKey;
    assert.ok(!readFileSync(path.join((testStore as unknown as { dir: string }).dir, key)).includes("MOHAN"), "the name cannot be read on the disk");
    assert.equal((await call(other, "GET", `/radiology/files/${first.body.id}/content`)).status, 404); assert.equal((await call(rec, "GET", `/radiology/files/${first.body.id}/content`)).status, 403);
    const d = await ok(doc, "GET", `/radiology/orders/${o.id}`);
    assert.equal(d.images[0].seriesText, "Axial"); assert.equal(d.images[0].storageKey, undefined);
  });
  it("refuses an image of someone else until a person has looked, and keeps nothing of what it refuses", async () => {
    const o = await scan(), wrong = matching(o, { patientId: "T-X-000777", name: "KHAN^SALMA" }), n = stored();
    const r = await add(o.id, "w.dcm", wrong);
    assert.equal(r.status, 409); assert.equal(r.body.code, "IMAGE_MISMATCH"); assert.deepEqual(r.body.mismatch.map((m: Row) => m.what), ["patientId", "name"]); assert.equal(stored(), n);
    assert.equal((await add(o.id, "w.dcm", wrong, { mismatchReason: "ok" })).status, 409);
    assert.equal((await add(o.id, "w.dcm", wrong, { mismatchReason: "Machine kept the last patient's name; checked with the patient" })).status, 201);
    const d = await ok(tech, "GET", `/radiology/orders/${o.id}`);
    assert.match(d.images[0].mismatchReason, /checked with the patient/);
    const second = await scan();
    assert.equal((await add(second.id, "w.dcm", wrong, { mismatchReason: "Trying to add it twice" })).body.code, "IMAGE_ELSEWHERE");
  });
  it("takes pictures and PDF, goes by the content and not the name, and stops at the size limit", async () => {
    const o = await scan();
    assert.equal((await add(o.id, "a.pdf", Buffer.from("%PDF-1.4\nmade up\n%%EOF"))).status, 201);
    assert.equal((await add(o.id, "a.jpg", Buffer.from("<html>not a picture</html>"))).status, 415);
    assert.equal((await add(o.id, "a.dcm", Buffer.alloc(0))).status, 400);
    await ok(owner, "PATCH", "/radiology/settings", { maxFileMb: 1 });
    const n = stored();
    assert.equal((await add(o.id, "big.dcm", matching(o, { size: 900 }))).status, 413); assert.equal(stored(), n);
    await ok(owner, "PATCH", "/radiology/settings", { maxFileMb: 20 });
    // Larger than the 10 MB of ordinary documents.
    const big = matching(o, { size: 2600 }); assert.ok(big.length > 11 * 1024 * 1024);
    const r = await add(o.id, "big.dcm", big); assert.equal(r.status, 201);
    assert.ok((await call(doc, "GET", `/radiology/files/${r.body.id}/content`)).raw.equals(big));
  });
  it("a wrong image is taken out with a reason, and the row stays", async () => {
    const o = await scan(), id = (await add(o.id, "a.dcm", matching(o))).body.id;
    assert.equal((await call(tech, "DELETE", `/radiology/files/${id}`, {})).status, 400);
    await ok(tech, "DELETE", `/radiology/files/${id}`, { reason: "Blurred, taken again" });
    assert.equal((await call(doc, "GET", `/radiology/files/${id}/content`)).status, 404);
    assert.equal((await ok(doc, "GET", `/radiology/orders/${o.id}`)).images[0].removeReason, "Blurred, taken again");
    const early = await ok(doc, "POST", "/radiology/orders", { patientId: p.id, studyId, clinicalQuestion: "Any bleed?" });
    assert.equal((await add(early.id, "a.dcm", matching(early))).status, 409, "no images before the patient is here");
  });
});

describe("the encrypted store with large files", () => {
  const store = new LocalFileStore(mkdtempSync(path.join(tmpdir(), "hms-big-")), "cd".repeat(32)), H = randomUUID();
  const collect = async (r: Readable) => { const c: Buffer[] = []; for await (const x of r) c.push(x as Buffer); return Buffer.concat(c); };
  it("streams any size in and out, and notices a changed, cut or reordered file", async () => {
    for (const size of [0, 1, 65_535, 65_536, 1_048_576, 3_000_001]) { const b = randomBytes(size), k = await store.putStream(H, Readable.from([b.subarray(0, 100), b.subarray(100)])); assert.ok((await collect(await store.getStream(k))).equals(b), String(size)); assert.ok((await store.get(k)).equals(b)); }
    const k = await store.putStream(H, Readable.from([randomBytes(3_000_000)])), file = path.join((store as unknown as { dir: string }).dir, k), good = readFileSync(file);
    const broken = async (b: Buffer) => { writeFileSync(file, b); await assert.rejects(async () => collect(await store.getStream(k))); };
    const flipped = Buffer.from(good); flipped[2_000_000]! ^= 1; await broken(flipped);
    await broken(good.subarray(0, good.length - 1_100_000)); await broken(Buffer.concat([good, randomBytes(50)]));
    writeFileSync(file, good); assert.equal((await collect(await store.getStream(k))).length, 3_000_000);
  });
  it("a file written the old way still opens", async () => { const k = await store.put(H, Buffer.from("older")); assert.equal((await collect(await store.getStream(k))).toString(), "older"); });
  it("a stream that breaks leaves nothing behind", async () => { const dir = path.join((store as unknown as { dir: string }).dir, H), n = readdirSync(dir, { recursive: true }).length; await assert.rejects(store.putStream(H, new Readable({ read() { this.destroy(new Error("gone")); } }))); assert.equal(readdirSync(dir, { recursive: true }).length, n); });
});

/** A stand-in for an image archive that answers the way DICOM PS3.18 describes: QIDO-RS (10.6), WADO-RS (10.4) and STOW-RS (10.5). */
describe("the link to the image archive", () => {
  let pacs: Server, port = 0; const held = new Map<string, Buffer>(), seen: { method: string; url: string; auth?: string; accept?: string; type?: string }[] = []; let mode: "ok" | "partial" | "redirect" | "garbage" = "ok";
  const json = (h: Buffer) => { const d = readDicom(h)!; return { "00080050": { vr: "SH", Value: [d.who.accession] }, "00100020": { vr: "LO", Value: [d.who.patientId] }, "00100010": { vr: "PN", Value: [{ Alphabetic: "RAO^MOHAN" }] }, "0020000D": { vr: "UI", Value: [d.studyUid] }, "0020000E": { vr: "UI", Value: [d.seriesUid] }, "00080018": { vr: "UI", Value: [d.sopUid] }, "00080061": { vr: "CS", Value: ["CT"] }, "00201208": { vr: "IS", Value: [1] } }; };
  before(async () => {
    pacs = createServer((q, s) => {
      const u = new URL(q.url!, "http://x"); seen.push({ method: q.method!, url: q.url!, auth: q.headers.authorization, accept: q.headers.accept, type: q.headers["content-type"] });
      if (q.headers.authorization !== "Bearer archive-token") return void s.writeHead(401).end();
      if (mode === "redirect") return void s.writeHead(302, { location: "http://169.254.169.254/" }).end();
      if (mode === "garbage") return void s.writeHead(200, { "content-type": "text/html" }).end("<html>login</html>");
      const parts: Buffer[] = []; q.on("data", (c: Buffer) => parts.push(c)); q.on("end", () => {
        const one = /^\/dicom-web\/studies\/([\d.]+)\/series\/([\d.]+)\/instances\/([\d.]+)$/.exec(u.pathname), inst = /^\/dicom-web\/studies\/([\d.]+)\/instances$/.exec(u.pathname);
        if (q.method === "POST") {
          const b = Buffer.concat(parts), part = firstPart(b, q.headers["content-type"]!)!, h = readDicom(part)!;
          if (mode === "partial") return void s.writeHead(202, { "content-type": "application/dicom+json" }).end(JSON.stringify({ "00081198": { vr: "SQ", Value: [{}] } }));
          held.set(h.sopUid, part); return void s.writeHead(200, { "content-type": "application/dicom+json" }).end(JSON.stringify({ "00081199": { vr: "SQ", Value: [{}] } }));
        }
        if (one) { const f = held.get(one[3]!); if (!f) return void s.writeHead(404).end(); return void s.writeHead(200, { "content-type": 'multipart/related; type="application/dicom"; boundary=abc' }).end(Buffer.concat([Buffer.from("--abc\r\nContent-Type: application/dicom\r\n\r\n"), f, Buffer.from("\r\n--abc--\r\n")])); }
        const rows = [...held.values()].map(json).filter((r) => (inst ? r["0020000D"].Value[0] === inst[1] : (!u.searchParams.get("AccessionNumber") || r["00080050"].Value[0] === u.searchParams.get("AccessionNumber")) && (!u.searchParams.get("PatientID") || r["00100020"].Value[0] === u.searchParams.get("PatientID"))));
        if (!rows.length) return void s.writeHead(204).end();
        s.writeHead(200, { "content-type": "application/dicom+json" }).end(JSON.stringify(rows));
      });
    });
    await new Promise<void>((r) => pacs.listen(0, "127.0.0.1", r)); port = (pacs.address() as AddressInfo).port;
  });
  after(() => { delete process.env["PACS_ALLOWED_HOSTS"]; pacs.close(); });

  it("is off until it is set up, and refuses addresses inside a network unless the operator allows them", async () => {
    const o = await scan();
    assert.equal((await call(doc, "GET", `/radiology/orders/${o.id}/pacs`)).body.code, "PACS_OFF");
    for (const u of ["https://127.0.0.1/x", "https://10.1.2.3/x", "https://169.254.169.254/x", "https://[::1]/x", "http://pacs.example.org/x"]) assert.ok(pacsAddressProblem(u), u);
    assert.equal(pacsAddressProblem("https://pacs.example.org/dicom-web"), null);
    for (const a of ["192.168.1.4", "::ffff:10.0.0.1", "fd00::1", "not an address"]) assert.ok(isInside(a), a);
    assert.ok(!isInside("8.8.8.8"));
    assert.equal((await call(owner, "PUT", "/radiology/pacs", { enabled: true, baseUrl: `http://127.0.0.1:${port}/dicom-web` })).status, 400);
    assert.equal((await call(tech, "PUT", "/radiology/pacs", { enabled: true, baseUrl: "https://pacs.example.org" })).status, 403);
  });
  it("sends images out, finds them again by accession number and brings them back", async () => {
    process.env["PACS_ALLOWED_HOSTS"] = `127.0.0.1:${port}`;
    const set = await ok(owner, "PUT", "/radiology/pacs", { enabled: true, baseUrl: `http://127.0.0.1:${port}/dicom-web/`, auth: "BEARER", secret: "archive-token", viewerUrl: "https://viewer.example.org/{study}" });
    assert.equal(set.pacs.secretSet, true); assert.ok(!JSON.stringify(set).includes("archive-token"));
    const row = await inTenant(T, (tx) => tx.tenantSetting.findFirstOrThrow({ where: { key: "pacs" } }));
    assert.ok(!JSON.stringify(row.value).includes("archive-token"), "the token is sealed");
    assert.equal((await call(owner, "PUT", "/radiology/pacs", { enabled: true, baseUrl: "https://elsewhere.example.org/dicom-web", auth: "BEARER" })).status, 400, "a stored token does not follow a new address");
    await ok(owner, "POST", "/radiology/pacs/test", {});

    const o = await scan(), f = matching(o, { study: "1.2.826.0.1.99.1" });
    await add(o.id, "a.dcm", f);
    assert.deepEqual(await ok(tech, "POST", `/radiology/orders/${o.id}/pacs-send`, {}), { sent: 1, refused: 0 });
    const post = seen.find((x) => x.method === "POST")!; assert.match(post.type!, /^multipart\/related; type="application\/dicom"; boundary=/); assert.equal(post.url, "/dicom-web/studies/1.2.826.0.1.99.1");
    const found = await ok(doc, "GET", `/radiology/orders/${o.id}/pacs`);
    assert.deepEqual(found.byAccession.map((s: Row) => [s.studyUid, s.patientName, s.images]), [["1.2.826.0.1.99.1", "RAO MOHAN", 1]]); assert.deepEqual(found.byPatient, []);
    assert.deepEqual(await ok(tech, "POST", `/radiology/orders/${o.id}/pacs-import`, { studyUid: "1.2.826.0.1.99.1" }), { added: 0, already: 1 });
    const get = seen.find((x) => /\/instances\/[\d.]+$/.test(x.url))!; assert.match(get.accept!, /multipart\/related; type="application\/dicom"/);

    // The same study brought to another patient's order is caught by its header.
    held.set("1.2.3.4", matching(o, { study: "1.2.826.0.1.99.2", sop: "1.2.3.4", patientId: "T-X-1", accession: "OTHER-1" }));
    const wrong = await call(tech, "POST", `/radiology/orders/${o.id}/pacs-import`, { studyUid: "1.2.826.0.1.99.2" });
    assert.equal(wrong.body.code, "IMAGE_MISMATCH");
    mode = "partial"; assert.deepEqual(await ok(tech, "POST", `/radiology/orders/${o.id}/pacs-send`, {}), { sent: 0, refused: 1 });
    mode = "redirect"; const r = await call(doc, "GET", `/radiology/orders/${o.id}/pacs`); assert.equal(r.status, 502); assert.match(r.body.error, /not followed/);
    mode = "garbage"; assert.equal((await call(doc, "GET", `/radiology/orders/${o.id}/pacs`)).status, 502);
    mode = "ok"; await ok(owner, "PUT", "/radiology/pacs", { enabled: true, baseUrl: `http://127.0.0.1:${port}/dicom-web`, auth: "BEARER", secret: "wrong" });
    assert.match((await call(doc, "GET", `/radiology/orders/${o.id}/pacs`)).body.error, /refused the sign-in/);
  });
});
