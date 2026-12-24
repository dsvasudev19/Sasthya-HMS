import { createHash, createHmac, randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";

/**
 * AWS Signature Version 4 for S3-compatible storage (AWS, MinIO, Ceph and most Indian cloud providers), as described at
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html. Its own worked example is in tests/storage.test.ts.
 */
export interface S3Config { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; /** Puts the bucket in the host name, as AWS prefers. Off for MinIO and most others. */ virtualHost?: boolean }

const MB = 1024 * 1024;
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const mac = (k: string | Buffer, s: string) => createHmac("sha256", k).update(s).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function signV4(c: Pick<S3Config, "region" | "accessKeyId" | "secretAccessKey">, r: { method: string; url: URL; headers: Record<string, string>; bodyHash: string; now?: Date }): Record<string, string> {
  const stamp = (r.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, ""), day = stamp.slice(0, 8);
  const all: Record<string, string> = { ...Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v.trim()])), host: r.url.host, "x-amz-content-sha256": r.bodyHash, "x-amz-date": stamp };
  const names = Object.keys(all).sort();
  const query = [...r.url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join("&");
  const request = [r.method, r.url.pathname.split("/").map((p) => enc(decodeURIComponent(p))).join("/"), query, ...names.map((n) => `${n}:${all[n]}`), "", names.join(";"), r.bodyHash].join("\n");
  const scope = `${day}/${c.region}/s3/aws4_request`;
  const key = mac(mac(mac(mac(`AWS4${c.secretAccessKey}`, day), c.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha(request)].join("\n")).digest("hex");
  const { host: _, ...send } = all;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

export class S3Client {
  constructor(private c: S3Config, private timeoutMs = 20_000) {}
  private url(key: string): URL {
    const u = new URL(this.c.endpoint);
    if (this.c.virtualHost) u.host = `${this.c.bucket}.${u.host}`;
    u.pathname = `${u.pathname.replace(/\/$/, "")}/${this.c.virtualHost ? "" : `${this.c.bucket}/`}${key}`;
    return u;
  }
  /** Tries again on a dropped connection, a 429 or a 5xx: storing or reading the same object twice is harmless. */
  private async call(method: "PUT" | "GET" | "HEAD" | "DELETE", key: string, body?: Buffer | { file: string; hash: string; size: number }, timeoutMs = this.timeoutMs): Promise<Response> {
    const url = this.url(key), bodyHash = body && "file" in body ? body.hash : sha(body ?? ""), send = body && "file" in body ? await openAsBlob(body.file) : body;
    for (let attempt = 1; ; attempt++) {
      let res: Response | null = null, why: string;
      try {
        res = await fetch(url, { method, headers: signV4(this.c, { method, url, bodyHash, headers: body ? { "content-type": "application/octet-stream" } : {} }), body: send as BodyInit | undefined, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
        if (res.status < 500 && res.status !== 429) return res;
        why = `answered ${res.status}`;
      } catch (e) { why = (e as Error).name === "TimeoutError" ? "did not answer in time" : "could not be reached"; }
      if (attempt === 3) throw new Error(`The document storage ${why}`);
      await res?.body?.cancel();
      await new Promise((r) => setTimeout(r, 200 * 4 ** (attempt - 1)));
    }
  }
  async put(key: string, bytes: Buffer) { const r = await this.call("PUT", key, bytes); if (!r.ok) throw new Error(`The document storage refused the file (${r.status} ${await code(r)})`); }
  async get(key: string): Promise<Buffer> { const r = await this.call("GET", key); if (!r.ok) throw new Error(r.status === 404 ? "No such file in the document storage" : `The document storage refused to give the file (${r.status} ${await code(r)})`); return Buffer.from(await r.arrayBuffer()); }
  /** The signature needs the length and the hash first, so a large file waits on this machine's disk for a moment. It is encrypted before it comes here. */
  async putStream(key: string, source: Readable) {
    const file = path.join(tmpdir(), `hms-${randomUUID()}.part`), hash = createHash("sha256");
    try {
      await pipeline(source, new Transform({ transform(c: Buffer, _e, done) { hash.update(c); done(null, c); } }), createWriteStream(file, { mode: 0o600, flags: "wx" }));
      const size = (await stat(file)).size, r = await this.call("PUT", key, { file, hash: hash.digest("hex"), size }, this.long(size));
      if (!r.ok) throw new Error(`The document storage refused the file (${r.status} ${await code(r)})`);
    } finally { await rm(file, { force: true }); }
  }
  async getStream(key: string): Promise<Readable> {
    const r = await this.call("GET", key, undefined, this.long(1024 * MB)); // how large it is, is only known from the answer
    if (!r.ok) throw new Error(r.status === 404 ? "No such file in the document storage" : `The document storage refused to give the file (${r.status} ${await code(r)})`);
    return r.body ? Readable.fromWeb(r.body as ReadableStream) : Readable.from([]);
  }
  /** The usual time and a second for every megabyte. */
  private long(bytes: number) { return this.timeoutMs + Math.ceil(bytes / MB) * 1000; }
  async delete(key: string) { const r = await this.call("DELETE", key); if (!r.ok && r.status !== 404) throw new Error(`The document storage refused to delete (${r.status})`); }
}
const code = async (r: Response) => /<Code>(\w+)<\/Code>/.exec(await r.text().catch(() => ""))?.[1] ?? "";
