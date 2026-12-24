import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { S3Client } from "./s3";

/** Where document bytes live. The database only keeps the key. */
export interface FileStore {
  put(tenantId: string, bytes: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
  /** For large files, which never have to fit in memory. If the source fails part of the way, nothing is left behind. */
  putStream(tenantId: string, source: Readable): Promise<string>;
  getStream(key: string): Promise<Readable>;
  /** Takes back a file that was just stored and turned out to be unusable. A file the database knows about is never removed. */
  discard(key: string): Promise<void>;
  /** Writes, reads back and removes a small file: whether documents can be stored right now. */
  check?(): Promise<void>;
  /** Encrypts a file again with the newest key. False when it already is. */
  reseal?(key: string): Promise<boolean>;
}

/** Plain bytes in, plain bytes out. What passes through is encrypted already. */
export interface Blobs {
  put(key: string, bytes: Buffer): Promise<void>; get(key: string): Promise<Buffer>; delete(key: string): Promise<void>;
  putStream(key: string, source: Readable): Promise<void>; getStream(key: string): Promise<Readable>;
}

const HEX = /^[0-9a-f]{64}$/i;
/**
 * The keys for documents, newest first. New files use the first one; the rest stay so that older files still open. `DOCUMENTS_KEYS` is a list like
 * "2026b:<64 hex>,2026a:<64 hex>"; `DOCUMENTS_KEY` alone is one key named "1".
 */
export function readKeys(env: Record<string, string | undefined>): { id: string; key: Buffer }[] {
  const list = (env["DOCUMENTS_KEYS"] ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => { const [id, hex] = x.split(":"); if (!/^[\w.-]{1,32}$/.test(id ?? "") || !HEX.test(hex ?? "")) throw new Error("DOCUMENTS_KEYS must look like name:64hex,name:64hex, newest first"); return { id: id!, key: Buffer.from(hex!, "hex") }; });
  const one = env["DOCUMENTS_KEY"];
  if (one && !HEX.test(one)) throw new Error("DOCUMENTS_KEY must be 64 hex characters (openssl rand -hex 32)");
  if (one && !list.some((k) => k.id === "1" || k.key.equals(Buffer.from(one, "hex")))) list.push({ id: "1", key: Buffer.from(one, "hex") });
  if (new Set(list.map((k) => k.id)).size !== list.length) throw new Error("DOCUMENTS_KEYS names the same key twice");
  return list;
}

// ── large files ──
const PIECE = 1024 * 1024, TAG = 16;
/** Which piece of the file this is, and whether it is the last: part of what is authenticated, so pieces cannot be reordered, dropped or cut off. */
const nonce = (prefix: Buffer, n: number, last: boolean) => { const b = Buffer.alloc(12); prefix.copy(b); b.writeUInt32BE(n, 7); b[11] = last ? 1 : 0; return b; };
/** Encrypts in pieces of 1 MB, each with its own tag: 3, length of the key's name, the name, a random prefix (7), the pieces. */
function sealing(k: { id: string; key: Buffer }, storageKey: string): Transform {
  const prefix = randomBytes(7), head = Buffer.concat([Buffer.from([3, Buffer.byteLength(k.id)]), Buffer.from(k.id), prefix]), aad = Buffer.concat([head, Buffer.from(storageKey)]);
  let held = Buffer.alloc(0), n = 0, begun = false;
  const piece = (bytes: Buffer, last: boolean) => { const c = createCipheriv("aes-256-gcm", k.key, nonce(prefix, n++, last)).setAAD(aad); return Buffer.concat([c.update(bytes), c.final(), c.getAuthTag()]); };
  const start = (t: Transform) => { if (!begun) { begun = true; t.push(head); } };
  return new Transform({
    transform(chunk: Buffer, _enc, done) { start(this); held = Buffer.concat([held, chunk]); while (held.length > PIECE) { this.push(piece(held.subarray(0, PIECE), false)); held = held.subarray(PIECE); } done(); },
    flush(done) { start(this); this.push(piece(held, true)); done(); },
  });
}
/** Hands out a piece only after its tag has been checked: a file that was changed or cut short ends in an error, not in half an image that looks whole. `whole` opens a file written in one piece. */
function opening(keyNamed: (id: string) => Buffer, storageKey: string, whole: (blob: Buffer) => Buffer): Transform {
  const size = PIECE + TAG;
  let held = Buffer.alloc(0), n = 0, o: { key: Buffer; prefix: Buffer; aad: Buffer } | null = null;
  const piece = (sealed: Buffer, last: boolean) => { const d = createDecipheriv("aes-256-gcm", o!.key, nonce(o!.prefix, n++, last), { authTagLength: TAG }).setAAD(o!.aad); d.setAuthTag(sealed.subarray(-TAG)); return Buffer.concat([d.update(sealed.subarray(0, -TAG)), d.final()]); };
  const work = (t: Transform, last: boolean) => {
    if (!o && held.length > 0 && held[0] !== 3) { if (last) t.push(whole(held)); return; }
    if (!o && held.length >= 2 && held.length >= 9 + held[1]!) { const at = 9 + held[1]!, head = held.subarray(0, at); o = { key: keyNamed(head.subarray(2, at - 7).toString()), prefix: Buffer.from(head.subarray(at - 7)), aad: Buffer.concat([head, Buffer.from(storageKey)]) }; held = held.subarray(at); }
    if (!o) { if (last) throw new Error("This file is not in a form we know"); return; }
    while (held.length > size) { t.push(piece(held.subarray(0, size), false)); held = held.subarray(size); }
    if (last) t.push(piece(held, true));
  };
  return new Transform({
    transform(chunk: Buffer, _enc, done) { try { held = Buffer.concat([held, chunk]); work(this, false); done(); } catch (e) { done(e as Error); } },
    flush(done) { try { work(this, true); done(); } catch (e) { done(e as Error); } },
  });
}
const collect = async (r: Readable): Promise<Buffer> => { const parts: Buffer[] = []; for await (const p of r) parts.push(p as Buffer); return Buffer.concat(parts); };

/**
 * AES-256-GCM encryption at rest, whatever holds the files. Each file has its own random IV, an auth tag, the name of its key, and its own storage key
 * bound in, so a file that was changed, or put in the place of another, fails to open instead of being served. Names never contain anything a caller chose.
 */
export class SealedStore implements FileStore {
  constructor(private blobs: Blobs, private keys: { id: string; key: Buffer }[]) { if (keys.length === 0) throw new Error("A key is needed: patient files are never stored unencrypted"); }

  private place(tenantId: string): string { const now = new Date(); return this.safe(`${tenantId}/${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}`); }
  async put(tenantId: string, bytes: Buffer): Promise<string> {
    const key = this.place(tenantId);
    await this.blobs.put(key, this.seal(key, bytes));
    return key;
  }
  async get(key: string): Promise<Buffer> { const blob = await this.blobs.get(this.safe(key)); return blob[0] === 3 ? collect(Readable.from([blob]).pipe(this.opened(key))) : this.open(key, blob); }
  async putStream(tenantId: string, source: Readable): Promise<string> { const key = this.place(tenantId); await this.sealInto(key, source); return key; }
  async getStream(key: string): Promise<Readable> { return this.through(await this.blobs.getStream(this.safe(key)), this.opened(key)); }
  async discard(key: string): Promise<void> { await this.blobs.delete(this.safe(key)); }
  /** Whichever of the two breaks ends the other, so that neither waits for ever. */
  private through(from: Readable, to: Transform): Transform { from.on("error", (e) => to.destroy(e)); to.on("error", () => undefined /* it can break before anybody listens; the one who reads on is told */); to.on("close", () => from.destroy()); return from.pipe(to); }
  private sealInto(key: string, source: Readable) { return this.blobs.putStream(key, this.through(source, sealing(this.keys[0]!, key))); }
  private opened(key: string): Transform { return opening((id) => this.named(id), key, (blob) => this.open(key, blob)); }
  private named(id: string): Buffer { const k = this.keys.find((x) => x.id === id); if (!k) throw new Error(`This file was encrypted with the key "${id}", which is not in DOCUMENTS_KEYS`); return k.key; }
  async check(): Promise<void> {
    const nobody = "00000000-0000-0000-0000-000000000000", text = Buffer.from(randomUUID());
    const key = await this.put(nobody, text);
    try { if (!(await this.get(key)).equals(text)) throw new Error("The document storage gave back something else"); } finally { await this.blobs.delete(key).catch(() => undefined); }
  }
  async reseal(key: string): Promise<boolean> {
    const from = await this.blobs.getStream(this.safe(key)); let head = Buffer.alloc(0);
    for await (const c of from) { head = Buffer.concat([head, c as Buffer]); if (head.length >= 40) break; } // enough for the name of the key, which is at most 32 long
    from.destroy();
    if ((head[0] === 2 || head[0] === 3) && head.subarray(2, 2 + head[1]!).toString() === this.keys[0]!.id) return false;
    if (head[0] === 3) { await this.sealInto(key, await this.getStream(key)); return true; }
    const blob = await this.blobs.get(key);
    await this.blobs.put(key, this.seal(key, this.open(key, blob)));
    return true;
  }

  private safe(key: string): string {
    if (!/^[0-9a-f-]{36}\/\d{6}\/[0-9a-f-]{36}$/.test(key)) throw new Error("Bad storage key");
    return key;
  }
  /** 2, length of the key's name, the name, iv (12), tag (16), ciphertext. */
  private seal(key: string, bytes: Buffer): Buffer {
    const k = this.keys[0]!, iv = randomBytes(12), head = Buffer.concat([Buffer.from([2, Buffer.byteLength(k.id)]), Buffer.from(k.id)]);
    const c = createCipheriv("aes-256-gcm", k.key, iv).setAAD(Buffer.concat([head, Buffer.from(key)]));
    const body = Buffer.concat([c.update(bytes), c.final()]);
    return Buffer.concat([head, iv, c.getAuthTag(), body]);
  }
  private open(key: string, blob: Buffer): Buffer {
    const dec = (k: Buffer, at: number, aad?: Buffer) => { const d = createDecipheriv("aes-256-gcm", k, blob.subarray(at, at + 12), { authTagLength: 16 }); if (aad) d.setAAD(aad); d.setAuthTag(blob.subarray(at + 12, at + 28)); return Buffer.concat([d.update(blob.subarray(at + 28)), d.final()]); };
    if (blob[0] === 2) {
      const n = blob[1]!;
      return dec(this.named(blob.subarray(2, 2 + n).toString()), 2 + n, Buffer.concat([blob.subarray(0, 2 + n), Buffer.from(key)]));
    }
    if (blob[0] === 1) { // written before keys had names: whichever fits
      for (const k of this.keys) try { return dec(k.key, 1); } catch { /* the next one */ }
      throw new Error("This file does not open with any of the keys in DOCUMENTS_KEYS");
    }
    // Early development copies were kept in the clear. Production never wrote one, so there it is refused; elsewhere `documents:reseal` encrypts it.
    if (blob[0] === 0 && process.env["NODE_ENV"] !== "production") return blob.subarray(1);
    throw new Error("This file is not in a form we know");
  }
}

/** One folder on this machine's own disk. Right for a single server; with several, use a shared disk or the S3 store. */
export class DiskBlobs implements Blobs {
  constructor(private dir: string) {}
  async put(key: string, bytes: Buffer) {
    const file = path.join(this.dir, key), tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    // Written aside, put safely on the disk, then renamed: a power cut never leaves half a file under the real name.
    const h = await open(tmp, "wx", 0o600);
    try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
    await rename(tmp, file);
  }
  get(key: string) { return readFile(path.join(this.dir, key)); }
  async putStream(key: string, source: Readable) {
    const file = path.join(this.dir, key), tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await pipeline(source, createWriteStream(tmp, { mode: 0o600, flags: "wx" }));
      const h = await open(tmp, "r+"); try { await h.sync(); } finally { await h.close(); }
      await rename(tmp, file);
    } catch (e) { source.destroy(); await rm(tmp, { force: true }); throw e; }
  }
  async getStream(key: string) { const h = await open(path.join(this.dir, key), "r"); return createReadStream("", { fd: h }); }
  async delete(key: string) { await rm(path.join(this.dir, key), { force: true }); }
}
export class LocalFileStore extends SealedStore {
  constructor(readonly dir: string, hexKey: string) { super(new DiskBlobs(dir), readKeys({ DOCUMENTS_KEY: hexKey })); }
}

/** Development without a key of its own: one is made once and kept beside the files, so nothing is ever stored in the clear. */
export function devKey(dir: string): string {
  const file = path.join(path.dirname(path.resolve(dir)), "DEVELOPMENT-ONLY-documents.key");
  try { return readFileSync(file, "utf8").trim().split("\n").at(-1)!; } catch { /* first start */ }
  mkdirSync(path.dirname(file), { recursive: true });
  const hex = randomBytes(32).toString("hex");
  try { writeFileSync(file, `# Made by the API for development only. Never use it, or keep it, for real patient files.\n${hex}\n`, { mode: 0o600, flag: "wx" }); } catch { return readFileSync(file, "utf8").trim().split("\n").at(-1)!; } // another server got there first
  return hex;
}

export function createBlobs(env: Record<string, string | undefined> = process.env): Blobs {
  if (env["DOCUMENTS_STORE"] === "s3") {
    const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is required with DOCUMENTS_STORE=s3`); return v; };
    return new S3Client({ endpoint: need("S3_ENDPOINT"), bucket: need("S3_BUCKET"), region: need("S3_REGION"), accessKeyId: need("S3_ACCESS_KEY_ID"), secretAccessKey: need("S3_SECRET_ACCESS_KEY"), virtualHost: env["S3_VIRTUAL_HOST"] === "true" });
  }
  return new DiskBlobs(documentsDir(env));
}
const documentsDir = (env: Record<string, string | undefined>) => env["DOCUMENTS_DIR"] ?? path.join(process.cwd(), "data", "documents");

export function createFileStore(env: Record<string, string | undefined> = process.env): SealedStore {
  let keys = readKeys(env);
  if (keys.length === 0) {
    if (env["NODE_ENV"] === "production") throw new Error("DOCUMENTS_KEY is required in production: patient files must be encrypted at rest");
    keys = [{ id: "development-only", key: Buffer.from(devKey(documentsDir(env)), "hex") }];
  }
  return new SealedStore(createBlobs(env), keys);
}

/** What a file really is, judged by its first bytes and never by the name or the type the browser claimed. */
export function sniffMime(b: Buffer): "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** A DICOM file: 128 bytes of anything, then "DICM" (PS3.10, 7.1). */
export const isDicom = (b: Buffer) => b.length >= 132 && b.subarray(128, 132).toString("latin1") === "DICM";
