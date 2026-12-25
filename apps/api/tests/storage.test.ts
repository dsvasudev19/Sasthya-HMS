import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import { copy, reseal, verify } from "../src/documentsCli";
import { S3Client, signV4 } from "../src/s3";
import { createFileStore, DiskBlobs, readKeys, SealedStore } from "../src/storage";
import { admin, appDb, auth, cleanupTenant, makeTenant, newPhone, APP_SECRET, provider, staffToken, type Fixture } from "./helpers";
import { buildApp } from "../src/app";

const TENANT = "01a2a79f-eb45-715a-b2c8-e96235fc650c", OLD = "11".repeat(32), NEW = "22".repeat(32), secret = Buffer.from("Potassium 7.1, please call");
const dir = () => mkdtempSync(path.join(tmpdir(), "hms-store-"));

/** Keeps objects in memory and checks each request's signature by working it out again from what arrived. */
const objects = new Map<string, Buffer>(); let failNext = 0, calls = 0;
const cfg = { region: "ap-south-1", accessKeyId: "local", secretAccessKey: "local-only" };
const s3 = http.createServer((req, res) => {
  const parts: Buffer[] = []; req.on("data", (d) => parts.push(d)); req.on("end", () => {
    calls++; const body = Buffer.concat(parts), url = new URL(req.url!, `http://${req.headers.host}`), h = req.headers as Record<string, string>;
    if (failNext > 0) { failNext--; res.writeHead(503); return res.end(); }
    const signed = /SignedHeaders=([^,]+)/.exec(h["authorization"] ?? "")?.[1]?.split(";") ?? [];
    const when = (h["x-amz-date"] ?? "").replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, "$1-$2-$3T$4:$5:$6Z");
    const want = signV4(cfg, { method: req.method!, url, headers: Object.fromEntries(signed.filter((n) => !["host", "x-amz-date", "x-amz-content-sha256"].includes(n)).map((n) => [n, h[n]!])), bodyHash: createHash("sha256").update(body).digest("hex"), now: new Date(when) });
    if (want["authorization"] !== h["authorization"]) { res.writeHead(403); return res.end("<Error><Code>SignatureDoesNotMatch</Code></Error>"); }
    const k = url.pathname;
    if (req.method === "PUT") { objects.set(k, body); return res.end(); }
    if (req.method === "DELETE") { objects.delete(k); res.writeHead(204); return res.end(); }
    if (!objects.has(k)) { res.writeHead(404); return res.end("<Error><Code>NoSuchKey</Code></Error>"); }
    return res.end(objects.get(k));
  });
});
let endpoint: string; const env = () => ({ DOCUMENTS_STORE: "s3", S3_ENDPOINT: endpoint, S3_BUCKET: "hospital-files", S3_REGION: cfg.region, S3_ACCESS_KEY_ID: cfg.accessKeyId, S3_SECRET_ACCESS_KEY: cfg.secretAccessKey, DOCUMENTS_KEY: OLD });
let T: Fixture, app: Awaited<ReturnType<typeof buildApp>>, desk: string, nurseDir: string;
before(async () => { endpoint = await new Promise((r) => s3.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s3.address() as { port: number }).port}`))); T = await makeTenant("store"); });
after(async () => { s3.closeAllConnections(); s3.close(); await cleanupTenant(T); await app?.close(); await admin.$disconnect(); await appDb.$disconnect(); });

describe("document storage", () => {
  it("signs requests the way Amazon's own worked examples say", () => {
    const aws = { region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" }, now = new Date("2013-05-24T00:00:00Z");
    const sig = (r: Parameters<typeof signV4>[1]) => /Signature=(\w+)/.exec(signV4(aws, r)["authorization"]!)![1];
    assert.equal(sig({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { Range: "bytes=0-9" }, bodyHash: createHash("sha256").update("").digest("hex"), now }), "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    assert.equal(sig({ method: "PUT", url: new URL("https://examplebucket.s3.amazonaws.com/test$file.text"), headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" }, bodyHash: createHash("sha256").update("Welcome to Amazon S3.").digest("hex"), now }), "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
    assert.equal(sig({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"), headers: {}, bodyHash: createHash("sha256").update("").digest("hex"), now }), "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });

  it("keeps files in an S3-compatible store, encrypted, and rides out a short failure", async () => {
    const store = createFileStore(env()); const key = await store.put(TENANT, secret);
    const kept = objects.get(`/hospital-files/${key}`)!; assert.ok(kept); assert.ok(!kept.includes(secret)); assert.deepEqual(await store.get(key), secret);
    failNext = 2; calls = 0; assert.deepEqual(await store.get(key), secret); assert.equal(calls, 3);
    failNext = 3; await assert.rejects(store.get(key), /answered 503/); failNext = 0;
    await assert.rejects(new S3Client({ endpoint, bucket: "hospital-files", ...cfg, secretAccessKey: "wrong" }).get(key), /403 SignatureDoesNotMatch/);
    const n = objects.size; await store.check(); assert.equal(objects.size, n, "the test file is taken away again");
  });

  it("carries a large file through in pieces, on the disk and in the S3 store, and gives it the newest key", async () => {
    const all = async (r: Readable) => { const c: Buffer[] = []; for await (const x of r) c.push(x as Buffer); return Buffer.concat(c); }, big = randomBytes(2_500_000), d = dir();
    const s3Store = createFileStore(env()), onS3 = await s3Store.putStream(TENANT, Readable.from([big.subarray(0, 700_000), big.subarray(700_000)])), kept = objects.get(`/hospital-files/${onS3}`)!;
    assert.ok(kept.length > big.length && !kept.includes(big.subarray(0, 64))); assert.ok((await all(await s3Store.getStream(onS3))).equals(big)); assert.ok((await s3Store.get(onS3)).equals(big));
    const n = objects.size; await assert.rejects(s3Store.putStream(TENANT, new Readable({ read() { this.destroy(new Error("the line dropped")); } }))); assert.equal(objects.size, n, "half a file is not stored"); await s3Store.discard(onS3); assert.equal(objects.size, n - 1);
    const old = new SealedStore(new DiskBlobs(d), readKeys({ DOCUMENTS_KEY: OLD })), both = new SealedStore(new DiskBlobs(d), readKeys({ DOCUMENTS_KEYS: `next:${NEW}`, DOCUMENTS_KEY: OLD })), next = new SealedStore(new DiskBlobs(d), readKeys({ DOCUMENTS_KEYS: `next:${NEW}` }));
    const a = await old.putStream(TENANT, Readable.from([big])), b = await old.putStream(TENANT, Readable.from([Buffer.from("small")]));
    assert.equal(await both.reseal(a), true); assert.equal(await both.reseal(a), false); assert.ok((await all(await next.getStream(a))).equals(big)); await assert.rejects(next.get(b), /not in DOCUMENTS_KEYS/);
    copyFileSync(path.join(d, b), path.join(d, a)); await assert.rejects(async () => all(await old.getStream(a)), undefined, "a file in another's place does not open");
  });

  it("a file that was changed, or put in another's place, does not open", async () => {
    const d = dir(), store = new SealedStore(new DiskBlobs(d), readKeys({ DOCUMENTS_KEY: OLD })), a = await store.put(TENANT, secret), b = await store.put(TENANT, Buffer.from("another patient"));
    const blob = readFileSync(path.join(d, a)); blob[blob.length - 1]! ^= 1; writeFileSync(path.join(d, a), blob); await assert.rejects(store.get(a));
    copyFileSync(path.join(d, b), path.join(d, a)); await assert.rejects(store.get(a), "the other file's bytes under this name");
    await assert.rejects(store.get("../../etc/passwd"), /Bad storage key/); if (process.platform !== "win32") assert.equal(statSync(path.join(d, b)).mode & 0o777, 0o600);
  });

  it("changes keys without losing older files", async () => {
    const d = dir(), one = new SealedStore(new DiskBlobs(d), readKeys({ DOCUMENTS_KEY: OLD })), key = await one.put(TENANT, secret);
    const both = createFileStore({ DOCUMENTS_DIR: d, DOCUMENTS_KEYS: `2026b:${NEW}`, DOCUMENTS_KEY: OLD }); assert.deepEqual(await both.get(key), secret, "older files still open");
    const onlyNew = createFileStore({ DOCUMENTS_DIR: d, DOCUMENTS_KEYS: `2026b:${NEW}` }); await assert.rejects(onlyNew.get(key), /key "1", which is not in DOCUMENTS_KEYS/);
    assert.equal(await both.reseal(key), true); assert.equal(await both.reseal(key), false); assert.deepEqual(await onlyNew.get(key), secret, "and the old key can go");
    assert.throws(() => readKeys({ DOCUMENTS_KEYS: "x:12" }), /newest first/); assert.throws(() => readKeys({ DOCUMENTS_KEYS: `a:${OLD},a:${NEW}` }), /twice/);
  });

  it("never writes in the clear: development makes a marked key, production insists on one", async () => {
    const d = path.join(dir(), "documents"), store = createFileStore({ DOCUMENTS_DIR: d }), key = await store.put(TENANT, secret);
    assert.ok(!readFileSync(path.join(d, key)).includes(secret)); const file = path.join(path.dirname(d), "DEVELOPMENT-ONLY-documents.key"); assert.match(readFileSync(file, "utf8"), /development only/);
    assert.deepEqual(await createFileStore({ DOCUMENTS_DIR: d }).get(key), secret, "the same key next time"); assert.throws(() => createFileStore({ NODE_ENV: "production", DOCUMENTS_DIR: d }), /required in production/);
  });

  it("moves a hospital's files to the other store, encrypts them again and finds what is missing", async () => {
    nurseDir = dir(); const disk = createFileStore({ DOCUMENTS_DIR: nurseDir, DOCUMENTS_KEY: OLD });
    app = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, store: disk, rateLimit: false, systemLog: false, logger: false });
    const nurse = await admin.identity.findUniqueOrThrow({ where: { id: T.doctor.id } }); desk = await staffToken(app, nurse.phone!);
    const rec = await staffToken(app, T.receptionist.phone), p = (await app.inject({ method: "POST", url: "/patients", headers: auth(rec), payload: { fullName: "Files Farida", phone: newPhone() } })).json() as { id: string };
    const up = async (name: string) => { const b = "--x", body = `${b}\r\ncontent-disposition: form-data; name="kind"\r\n\r\nOTHER\r\n${b}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: application/pdf\r\n\r\n%PDF-1.4 ${name}\r\n${b}--\r\n`; const r = await app.inject({ method: "POST", url: `/patients/${p.id}/documents`, headers: { ...auth(desk), "content-type": "multipart/form-data; boundary=x" }, payload: body }); assert.equal(r.statusCode, 201, r.body); };
    await up("a.pdf"); await up("b.pdf"); objects.clear();
    const keys = (await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return tx.patientDocument.findMany({ select: { storageKey: true } }); })).map((d) => d.storageKey);
    const to = new S3Client({ endpoint, bucket: "hospital-files", ...cfg }), first = await copy(appDb, new DiskBlobs(nurseDir), to);
    assert.equal(first.changed, 2); assert.equal((await copy(appDb, new DiskBlobs(nurseDir), to)).changed, 0, "running it again copies nothing");
    const moved = createFileStore({ ...env(), DOCUMENTS_KEYS: `next:${NEW}` }); assert.equal((await reseal(appDb, moved)).changed, 2);
    assert.equal((await verify(appDb, createFileStore({ ...env(), DOCUMENTS_KEY: undefined, DOCUMENTS_KEYS: `next:${NEW}` }))).problems.filter((x) => keys.some((k) => x.startsWith(k))).length, 0);
    objects.delete(`/hospital-files/${keys[0]}`); assert.deepEqual((await verify(appDb, moved)).problems.filter((x) => keys.some((k) => x.startsWith(k))).length, 1);
    assert.ok(existsSync(nurseDir) && readdirSync(nurseDir).length > 0);
  });

  it("a storage that is down gives a clear answer and records nothing", async () => {
    const down = await buildApp(appDb, { jwtSecret: APP_SECRET, provider, store: { put: async () => { throw new Error("disk full"); }, get: async () => { throw new Error("x"); }, check: async () => { throw new Error("disk full"); } }, rateLimit: false, systemLog: false, logger: false });
    const rec = await staffToken(down, T.receptionist.phone), p = (await down.inject({ method: "POST", url: "/patients", headers: auth(rec), payload: { fullName: "No Room", phone: newPhone() } })).json() as { id: string };
    const body = `--x\r\ncontent-disposition: form-data; name="file"; filename="a.pdf"\r\ncontent-type: application/pdf\r\n\r\n%PDF-1.4 z\r\n--x--\r\n`;
    const r = await down.inject({ method: "POST", url: `/patients/${p.id}/documents`, headers: { ...auth(desk), "content-type": "multipart/form-data; boundary=x" }, payload: body });
    assert.equal(r.statusCode, 503); assert.match(r.json().error, /could not be stored/); assert.equal((await down.inject({ method: "GET", url: `/patients/${p.id}/documents`, headers: auth(desk) })).json().length, 0);
    const ready = await down.inject({ method: "GET", url: "/ready" }); assert.equal(ready.statusCode, 503); assert.deepEqual(ready.json(), { ok: false, checks: { serving: true, database: true, migrations: true, storage: false } }, "and the reason stays inside"); await down.close();
  });
});
