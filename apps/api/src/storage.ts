import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { S3Client } from "./s3";

/** Where document bytes live. The database only keeps the key. */
export interface FileStore {
  put(tenantId: string, bytes: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
  /** Writes, reads back and removes a small file: whether documents can be stored right now. */
  check?(): Promise<void>;
  /** Encrypts a file again with the newest key. False when it already is. */
  reseal?(key: string): Promise<boolean>;
}

/** Plain bytes in, plain bytes out. What passes through is encrypted already. */
export interface Blobs { put(key: string, bytes: Buffer): Promise<void>; get(key: string): Promise<Buffer>; delete(key: string): Promise<void> }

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

/**
 * AES-256-GCM encryption at rest, whatever holds the files. Each file has its own random IV, an auth tag, the name of its key, and its own storage key
 * bound in, so a file that was changed, or put in the place of another, fails to open instead of being served. Names never contain anything a caller chose.
 */
export class SealedStore implements FileStore {
  constructor(private blobs: Blobs, private keys: { id: string; key: Buffer }[]) { if (keys.length === 0) throw new Error("A key is needed: patient files are never stored unencrypted"); }

  async put(tenantId: string, bytes: Buffer): Promise<string> {
    const now = new Date();
    const key = `${tenantId}/${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}`;
    await this.blobs.put(this.safe(key), this.seal(key, bytes));
    return key;
  }
  async get(key: string): Promise<Buffer> { return this.open(key, await this.blobs.get(this.safe(key))); }
  async check(): Promise<void> {
    const nobody = "00000000-0000-0000-0000-000000000000", text = Buffer.from(randomUUID());
    const key = await this.put(nobody, text);
    try { if (!(await this.get(key)).equals(text)) throw new Error("The document storage gave back something else"); } finally { await this.blobs.delete(key).catch(() => undefined); }
  }
  async reseal(key: string): Promise<boolean> {
    const blob = await this.blobs.get(this.safe(key));
    if (blob[0] === 2 && blob.subarray(2, 2 + blob[1]!).toString() === this.keys[0]!.id) return false;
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
      const n = blob[1]!, id = blob.subarray(2, 2 + n).toString(), k = this.keys.find((x) => x.id === id);
      if (!k) throw new Error(`This file was encrypted with the key "${id}", which is not in DOCUMENTS_KEYS`);
      return dec(k.key, 2 + n, Buffer.concat([blob.subarray(0, 2 + n), Buffer.from(key)]));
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
