import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Where document bytes live. The database only keeps the key; swapping in S3 or similar means implementing these calls. */
export interface FileStore {
  put(tenantId: string, bytes: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
  /** For large files, which never have to fit in memory. If the source fails part of the way, nothing is left behind. */
  putStream(tenantId: string, source: Readable): Promise<string>;
  getStream(key: string): Promise<Readable>;
  /** Takes back a file that was just stored and turned out to be unusable. A file the database knows about is never removed. */
  discard(key: string): Promise<void>;
}

const PIECE = 1024 * 1024;
/** Which piece of the file this is, and whether it is the last: part of what is authenticated, so pieces cannot be reordered, dropped or cut off. */
const nonce = (prefix: Buffer, n: number, last: boolean) => { const b = Buffer.alloc(12); prefix.copy(b); b.writeUInt32BE(n, 7); b[11] = last ? 1 : 0; return b; };

/** Encrypts in pieces of 1 MB, each with its own tag. */
function sealing(key: Buffer): Transform {
  const prefix = randomBytes(7);
  let held = Buffer.alloc(0), n = 0, begun = false;
  const piece = (bytes: Buffer, last: boolean) => { const c = createCipheriv("aes-256-gcm", key, nonce(prefix, n++, last)); return Buffer.concat([c.update(bytes), c.final(), c.getAuthTag()]); };
  const head = (t: Transform) => { if (!begun) { begun = true; t.push(Buffer.concat([Buffer.from([2]), prefix])); } };
  return new Transform({
    transform(chunk: Buffer, _enc, done) { head(this); held = Buffer.concat([held, chunk]); while (held.length > PIECE) { this.push(piece(held.subarray(0, PIECE), false)); held = held.subarray(PIECE); } done(); },
    flush(done) { head(this); this.push(piece(held, true)); done(); },
  });
}
/** Hands out a piece only after its tag has been checked. A file that was changed or cut short ends in an error, not in half an image that looks whole. */
function opening(key: Buffer, prefix: Buffer): Transform {
  let held = Buffer.alloc(0), n = 0;
  const size = PIECE + 16;
  const piece = (sealed: Buffer, last: boolean) => { const d = createDecipheriv("aes-256-gcm", key, nonce(prefix, n++, last)); d.setAuthTag(sealed.subarray(-16)); return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]); };
  return new Transform({
    transform(chunk: Buffer, _enc, done) { try { held = Buffer.concat([held, chunk]); while (held.length > size) { this.push(piece(held.subarray(0, size), false)); held = held.subarray(size); } done(); } catch (e) { done(e as Error); } },
    flush(done) { try { this.push(piece(held, true)); done(); } catch (e) { done(e as Error); } },
  });
}

/**
 * Local disk store with AES-256-GCM encryption at rest. Each file gets its own random IV and an auth tag, so a tampered
 * or swapped file fails to decrypt instead of being served. Keys never contain anything a caller chose.
 */
export class LocalFileStore implements FileStore {
  private key: Buffer | null;
  constructor(private dir: string, hexKey?: string) {
    if (hexKey && !/^[0-9a-f]{64}$/i.test(hexKey)) throw new Error("DOCUMENTS_KEY must be 64 hex characters (openssl rand -hex 32)");
    this.key = hexKey ? Buffer.from(hexKey, "hex") : null;
  }

  private async place(tenantId: string): Promise<{ key: string; file: string }> {
    const now = new Date();
    const key = `${tenantId}/${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}`;
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    return { key, file };
  }

  async put(tenantId: string, bytes: Buffer): Promise<string> {
    const { key, file } = await this.place(tenantId);
    await writeFile(file, this.seal(bytes), { mode: 0o600 });
    return key;
  }

  async get(key: string): Promise<Buffer> {
    const blob = await readFile(this.resolve(key));
    if (blob[0] !== 2) return this.open(blob);
    const parts: Buffer[] = [];
    for await (const p of await this.getStream(key)) parts.push(p as Buffer);
    return Buffer.concat(parts);
  }

  async putStream(tenantId: string, source: Readable): Promise<string> {
    const { key, file } = await this.place(tenantId);
    try {
      if (this.key) await pipeline(source, sealing(this.key), createWriteStream(file, { mode: 0o600, flags: "wx" }));
      else await pipeline(source, async function* (from) { yield Buffer.from([0]); for await (const c of from) yield c as Buffer; }, createWriteStream(file, { mode: 0o600, flags: "wx" }));
      return key;
    } catch (e) { await rm(file, { force: true }); throw e; }
  }

  async getStream(key: string): Promise<Readable> {
    const file = this.resolve(key);
    const h = await open(file, "r"), head = Buffer.alloc(8);
    try { await h.read(head, 0, 8, 0); } finally { await h.close(); }
    if (head[0] === 1) return Readable.from([await this.get(key)]);
    if (head[0] === 0) return createReadStream(file, { start: 1 });
    if (!this.key) throw new Error("This file is encrypted but DOCUMENTS_KEY is not set");
    const from = createReadStream(file, { start: 8 }), out = opening(this.key, head.subarray(1, 8));
    from.on("error", (e) => out.destroy(e));
    out.on("close", () => from.destroy());
    return from.pipe(out);
  }

  async discard(key: string): Promise<void> { await rm(this.resolve(key), { force: true }); }

  private resolve(key: string): string {
    if (!/^[0-9a-f-]{36}\/\d{6}\/[0-9a-f-]{36}$/.test(key)) throw new Error("Bad storage key");
    return path.join(this.dir, key);
  }

  private seal(bytes: Buffer): Buffer {
    if (!this.key) return Buffer.concat([Buffer.from([0]), bytes]);
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(bytes), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
  }

  private open(blob: Buffer): Buffer {
    if (blob[0] === 0) return blob.subarray(1);
    if (!this.key) throw new Error("This file is encrypted but DOCUMENTS_KEY is not set");
    const d = createDecipheriv("aes-256-gcm", this.key, blob.subarray(1, 13));
    d.setAuthTag(blob.subarray(13, 29));
    return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
  }
}

export function createFileStore(env: Record<string, string | undefined> = process.env): FileStore {
  const dir = env["DOCUMENTS_DIR"] ?? path.join(process.cwd(), "data", "documents");
  if (env["NODE_ENV"] === "production" && !env["DOCUMENTS_KEY"]) throw new Error("DOCUMENTS_KEY is required in production: patient files must be encrypted at rest");
  return new LocalFileStore(dir, env["DOCUMENTS_KEY"]);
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
