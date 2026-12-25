import { randomBytes } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import type { TenantTx } from "@hms/db";
import { unseal } from "./sealed";
import { httpError } from "./util";

/**
 * The hospital's image archive, spoken to over the DICOM web services of PS3.18 (https://dicom.nema.org/medical/dicom/current/output/html/part18.html):
 * search (QIDO-RS), retrieve (WADO-RS) and store (STOW-RS). Off until a hospital enters its address.
 */
export interface PacsSettings { enabled: boolean; baseUrl: string; auth: "NONE" | "BEARER" | "BASIC"; secret?: string | null; viewerUrl?: string | null }
export const PACS_KEY = "pacs";
export const getPacs = async (tx: TenantTx, tenantId: string) => ((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: PACS_KEY } } }))?.value as PacsSettings | undefined) ?? null;

/** Addresses inside a network. A hospital types the archive's address, and this server must not become a way to reach what is behind its own firewall. */
const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) inside.addSubnet(net, bits, "ipv6");
export const isInside = (address: string): boolean => { const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]; const a = v4 ?? address; return isIP(a) === 0 || (/^::ffff:/i.test(address) && !v4) || inside.check(a, isIP(a) === 4 ? "ipv4" : "ipv6"); };
/** Archives on the same private network as this server, named by whoever runs it: PACS_ALLOWED_HOSTS="pacs.local:8042,10.0.4.7:8080". Only these may be private or use plain http. */
const trusted = (u: URL) => (process.env["PACS_ALLOWED_HOSTS"] ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean).includes(`${u.hostname}:${u.port || (u.protocol === "https:" ? "443" : "80")}`.toLowerCase());

export function pacsAddressProblem(raw: string): string | null {
  const u = new URL(raw);
  if (trusted(u)) return null;
  if (u.protocol !== "https:") return "The archive must be reached over https. An archive on the server's own network has to be allowed by whoever runs this system.";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isInside(host)) return "That address is inside a private network. Whoever runs this system has to allow it.";
  return null;
}

const down = (why: string) => httpError(502, `The image archive did not answer as expected: ${why}`, { code: "PACS" });
interface Answer { status: number; type: string; body: Buffer }
const MB = 1024 * 1024;

export class PacsClient {
  private base: URL;
  private headers: Record<string, string> = {};
  constructor(s: PacsSettings, appSecret: string) {
    const problem = pacsAddressProblem(s.baseUrl);
    if (problem) throw httpError(409, problem);
    this.base = new URL(s.baseUrl);
    if (s.auth !== "NONE" && s.secret) { const v = unseal(appSecret, "pacs-secret", s.secret); this.headers["authorization"] = s.auth === "BEARER" ? `Bearer ${v}` : `Basic ${Buffer.from(v).toString("base64")}`; }
  }

  private call(method: "GET" | "POST", path: string, o: { accept?: string; query?: Record<string, string>; body?: Buffer; type?: string; maxBytes?: number } = {}): Promise<Answer> {
    const url = new URL(`${this.base.href.replace(/\/$/, "")}${path}`);
    for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
    const max = o.maxBytes ?? 8 * MB, allowed = trusted(url);
    return new Promise((resolve, reject) => {
      const options: RequestOptions = {
        method, timeout: 20_000, headers: { ...this.headers, ...(o.accept ? { accept: o.accept } : {}), ...(o.body ? { "content-type": o.type!, "content-length": String(o.body.length) } : {}) },
        // The name is resolved once and the address checked is the address used, so it cannot change in between.
        lookup: (host, opts, cb) => dnsLookup(host, { ...opts, all: true }, (err, list: LookupAddress[]) => {
          if (err) return cb(err, "", 4);
          if (!allowed && list.some((a) => isInside(a.address))) return cb(Object.assign(new Error("address not allowed"), { code: "EPRIVATE" }), "", 4);
          if (opts.all) (cb as unknown as (e: null, l: LookupAddress[]) => void)(null, list); else cb(null, list[0]!.address, list[0]!.family);
        }),
      };
      const done = (res: IncomingMessage) => {
        const parts: Buffer[] = []; let size = 0;
        res.on("data", (c: Buffer) => { size += c.length; if (size > max) { res.destroy(); reject(down("the answer is larger than allowed")); } else parts.push(c); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), body: Buffer.concat(parts) }));
        res.on("error", () => reject(down("the connection broke")));
      };
      const r = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, options, done);
      r.on("timeout", () => r.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
      r.on("error", (e: Error & { code?: string }) => reject(down(e.code === "EPRIVATE" ? "that address is inside a private network" : e.code === "ETIMEDOUT" ? "no answer within 20 seconds" : `connection failed (${e.code ?? "unknown"})`)));
      r.end(o.body);
    });
  }

  private refused(a: Answer): Error {
    if (a.status === 401 || a.status === 403) return down("it refused the sign-in. Check the token.");
    if (a.status >= 300 && a.status < 400) return down("it sent us to another address, which is not followed. Enter the final address.");
    return down(`status ${a.status}`);
  }

  /** QIDO-RS. An archive with nothing to report answers 204, or 200 with an empty list. */
  private async search(path: string, query: Record<string, string>): Promise<Record<string, Attr>[]> {
    const a = await this.call("GET", path, { accept: "application/dicom+json", query });
    if (a.status === 204) return [];
    if (a.status !== 200 && a.status !== 206) throw this.refused(a);
    try { const v: unknown = JSON.parse(a.body.toString("utf8")); if (Array.isArray(v)) return v as Record<string, Attr>[]; } catch { /* said below */ }
    throw down("the list is not DICOM JSON");
  }

  async studies(by: { accession?: string; patientId?: string }, limit = 50): Promise<PacsStudy[]> {
    const rows = await this.search("/studies", { ...(by.accession ? { AccessionNumber: by.accession } : {}), ...(by.patientId ? { PatientID: by.patientId } : {}), includefield: "StudyDescription", limit: String(limit) });
    return rows.flatMap((r) => {
      const studyUid = str(r, "0020000D");
      return studyUid ? [{ studyUid, accession: str(r, "00080050"), date: str(r, "00080020"), description: str(r, "00081030"), modalities: values(r, "00080061").map(String), patientId: str(r, "00100020"), patientName: str(r, "00100010"), series: num(r, "00201206"), images: num(r, "00201208") }] : [];
    });
  }

  /** Every image of a study, by its address. */
  async instances(studyUid: string, limit: number): Promise<{ series: string; sop: string }[]> {
    const rows = await this.search(`/studies/${studyUid}/instances`, { limit: String(limit) });
    return rows.flatMap((r) => { const series = str(r, "0020000E"), sop = str(r, "00080018"); return series && sop && UID.test(series) && UID.test(sop) ? [{ series, sop }] : []; });
  }

  /** WADO-RS: one image, as the archive holds it. */
  async retrieve(studyUid: string, i: { series: string; sop: string }, maxBytes: number): Promise<Buffer> {
    const a = await this.call("GET", `/studies/${studyUid}/series/${i.series}/instances/${i.sop}`, { accept: 'multipart/related; type="application/dicom"; transfer-syntax=*', maxBytes: maxBytes + MB });
    if (a.status !== 200) throw this.refused(a);
    const part = /^multipart\/related/i.test(a.type) ? firstPart(a.body, a.type) : /^application\/dicom(;|$)/i.test(a.type) ? a.body : null;
    if (!part) throw down("the image did not come as DICOM");
    return part;
  }

  /** STOW-RS: hands images to the archive. Returns how many it refused. */
  async store(studyUid: string, files: Buffer[]): Promise<number> {
    const boundary = `hms-${randomBytes(12).toString("hex")}`;
    const body = Buffer.concat([...files.flatMap((f) => [Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`), f, Buffer.from("\r\n")]), Buffer.from(`--${boundary}--\r\n`)]);
    const a = await this.call("POST", `/studies/${studyUid}`, { accept: "application/dicom+json", body, type: `multipart/related; type="application/dicom"; boundary=${boundary}` });
    // 200: all stored. 202: some were. 409: none were. The answer then lists the failures (00081198).
    if (![200, 202, 409].includes(a.status)) throw this.refused(a);
    if (a.status === 409) return files.length;
    try { const r = JSON.parse(a.body.toString("utf8")) as Record<string, Attr> | Record<string, Attr>[]; const failed = values((Array.isArray(r) ? r[0] : r) ?? {}, "00081198").length; return a.status === 202 ? Math.max(1, failed) : failed; } catch { return a.status === 202 ? 1 : 0; }
  }
}

export interface PacsStudy { studyUid: string; accession: string | null; date: string | null; description: string | null; modalities: string[]; patientId: string | null; patientName: string | null; series: number | null; images: number | null }
/** One attribute in the DICOM JSON model (PS3.18, annex F). */
export interface Attr { vr: string; Value?: unknown[] }
export const UID = /^[0-9.]{1,64}$/;
const values = (r: Record<string, Attr>, tag: string): unknown[] => (Array.isArray(r[tag]?.Value) ? r[tag]!.Value! : []);
const str = (r: Record<string, Attr>, tag: string): string | null => { const v = values(r, tag)[0]; const s = v && typeof v === "object" ? (v as { Alphabetic?: unknown }).Alphabetic : v; return s === undefined || s === null ? null : String(s).replace(/\^+/g, " ").trim() || null; };
const num = (r: Record<string, Attr>, tag: string): number | null => { const n = Number(values(r, tag)[0]); return Number.isFinite(n) && values(r, tag).length ? n : null; };

/** The first part of a multipart/related answer (RFC 2387, RFC 2046). */
export function firstPart(body: Buffer, type: string): Buffer | null {
  const b = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (!b) return null;
  const start = body.indexOf(`--${b}`), head = start < 0 ? -1 : body.indexOf("\r\n\r\n", start);
  if (head < 0) return null;
  const end = body.indexOf(`\r\n--${b}`, head + 4);
  return end < 0 ? null : body.subarray(head + 4, end);
}

// ───────────── worklist ─────────────

export interface WorklistRow { accessionNo: string; studyUid: string; studyName: string; modality: string; aeTitle: string | null; room: string; start: Date; patient: { patientNo: string; fullName: string; dateOfBirth: Date | null; gender: string | null; allergies: string[] }; referrer: string | null }
/** One booked scan with the attributes of a modality worklist entry (PS3.4, annex K), in the DICOM JSON model. A bridge turns it into what a scanner asks for. */
export function worklistItem(r: WorklistRow): Record<string, Attr> {
  const ist = new Date(r.start.getTime() + 19_800_000).toISOString();
  const one = (vr: string, v: unknown): Attr => (v === null || v === undefined || v === "" ? { vr } : { vr, Value: [v] });
  // Family^Given: the last word is taken as the family name, which is how the name prints on the image, not a claim about the person's name.
  const w = r.patient.fullName.trim().split(/\s+/), pn = (parts: string[]) => (parts.length > 1 ? `${parts.at(-1)}^${parts.slice(0, -1).join(" ")}` : parts[0] ?? "");
  return {
    "00080005": one("CS", "ISO_IR 192"), "00080050": one("SH", r.accessionNo), "00080090": r.referrer ? { vr: "PN", Value: [{ Alphabetic: pn(r.referrer.split(/\s+/)) }] } : { vr: "PN" },
    "00100010": { vr: "PN", Value: [{ Alphabetic: pn(w) }] }, "00100020": one("LO", r.patient.patientNo), "00100030": one("DA", r.patient.dateOfBirth?.toISOString().slice(0, 10).replace(/-/g, "")),
    "00100040": one("CS", r.patient.gender === "MALE" ? "M" : r.patient.gender === "FEMALE" ? "F" : r.patient.gender ? "O" : null), "00102110": r.patient.allergies.length ? { vr: "LO", Value: r.patient.allergies } : { vr: "LO" },
    "0020000D": one("UI", r.studyUid), "00321060": one("LO", r.studyName), "00401001": one("SH", r.accessionNo),
    "00400100": { vr: "SQ", Value: [{ "00080060": one("CS", r.modality), "00400001": one("AE", r.aeTitle), "00400002": one("DA", ist.slice(0, 10).replace(/-/g, "")), "00400003": one("TM", ist.slice(11, 19).replace(/:/g, "")), "00400007": one("LO", r.studyName), "00400009": one("SH", r.accessionNo), "00400010": one("SH", r.room) }] },
  };
}
