import { createHash, randomUUID } from "node:crypto";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import type { MessageProvider } from "@hms/notifications";
import { moduleOn } from "../gates";
import { unseal } from "../sealed";
import type { FileStore } from "../storage";
import { httpError } from "../util";
import { ABHA_PATH, confirmedStatus, PATH, type AbdmPlatform, type Endpoints } from "./config";
import { encryptForAbha } from "./crypto";

/** What every ABDM module works with. */
export interface Abdm { db: PrismaClient; secret: string; platform: AbdmPlatform; provider: MessageProvider; /** False while text messages are only logged. */ messagingLive: boolean; store: FileStore; work: Background; /** What went wrong behind an answer that was already sent. Never holds anything of a patient. */ warn(m: string): void }

/** Work that goes on after an answer was sent. Kept in one place so a test, or a server being stopped, can wait for it. */
export class Background {
  private readonly running = new Set<Promise<unknown>>();
  constructor(private readonly warn: (m: string) => void) {}
  run(name: string, job: () => Promise<unknown>) {
    const p = job().catch((e: unknown) => { this.warn(`abdm ${name} failed: ${safeText(e instanceof Error ? e.message : String(e))}`); }).finally(() => this.running.delete(p));
    this.running.add(p);
  }
  async idle() { while (this.running.size) await Promise.all(this.running); }
}

/** One hospital's own connection, from its own credentials. */
export interface Hospital { tenantId: string; name: string; hipId: string | null; sandbox: boolean; active: boolean; clientId: string; clientSecret: string; endpoints: Endpoints; confirmed: "VERIFIED" | "SANDBOX" | "TEST" }

export const NOT_SET_UP = "ABDM is not set up for this hospital yet. An administrator can add its credentials under Settings, ABDM";
export async function hospitalOf(x: Abdm, tenantId: string): Promise<Hospital | null> {
  const [c, t] = await Promise.all([withTenant(x.db, tenantId, (tx) => tx.abdmFacilityConfig.findUnique({ where: { tenantId } })), x.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } })]);
  if (!c?.clientId || !c.clientSecretEnc) return null;
  return { tenantId, name: c.facilityName ?? t.name, hipId: c.hipId, sandbox: c.sandbox, active: c.active && (await moduleOn(x.db, tenantId, "abdm")), clientId: c.clientId, clientSecret: unseal(x.secret, "abdm-client-secret", c.clientSecretEnc), endpoints: x.platform.endpoints(c.sandbox), confirmed: confirmedStatus(x.platform, c.sandbox) };
}
/** For anything that touches a patient: the hospital must have gone live. */
export async function liveHospital(x: Abdm, tenantId: string): Promise<Hospital & { hipId: string }> {
  const h = await hospitalOf(x, tenantId);
  if (!h) throw httpError(409, NOT_SET_UP, { code: "ABDM_OFF" });
  if (!h.active || !h.hipId) throw httpError(409, "ABDM is switched off for this hospital", { code: "ABDM_OFF" });
  return { ...h, hipId: h.hipId };
}

/** Text that may be stored or logged: long numbers (a mobile, an ABHA number) and addresses are covered. */
export const safeText = (s: string) => s.replace(/[\w.+-]+@[\w.-]+/g, "••••").replace(/\d[\d\s-]{4,}\d/g, "••••").slice(0, 240);

/** What went wrong, in ABDM's own words and code. They are shown as they are: the published codes have several meanings, so guessing one would mislead. */
export class AbdmError extends Error {
  constructor(readonly call: string, readonly status: number, readonly code: string | null, message: string, readonly retryAfterMs: number | null = null) { super(message); }
  /** Worth trying the same thing again later: nobody answered, too many requests, or ABDM is having trouble. */
  get temporary() { return this.status === 0 || this.status === 429 || this.status >= 500; }
}
export const asHttp = (e: unknown): never => {
  if (e instanceof AbdmError) throw httpError(e.temporary ? 503 : 422, e.status === 0 ? e.message : `ABDM answered: ${e.message}`, { code: "ABDM", abdmCode: e.code });
  throw e;
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
/** The three published shapes of an error: { error: { code, message } }, { code, message, description } and plain text. The ABHA service also answers { field: "what is wrong" }. */
function errorIn(body: unknown, text: string): { code: string | null; message: string } | null {
  const e = obj(obj(body)["error"]), top = obj(body), from = e["code"] !== undefined || e["message"] !== undefined ? e : top;
  const code = from["code"] === undefined || from["code"] === null ? null : String(from["code"]).replace(/[:\s]+$/, "");
  const say = [from["message"], from["description"], typeof top["error"] === "string" ? top["error"] : null].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  const fields = !say && !code ? Object.entries(top).filter(([k, v]) => typeof v === "string" && k !== "timestamp").map(([, v]) => v as string) : [];
  const message = (say ?? (fields.length ? fields.join(". ") : body === null ? text : "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  return code || message ? { code, message: message || `Error ${code}` } : null;
}

const sessions = new Map<string, { token: string; until: number }>(), pending = new Map<string, Promise<string>>();
const certificates = new Map<string, { key: string; until: number }>();
const clocks = new Map<string, number>(); // how far the other side's clock is ahead of ours, by address
const lastNoted = new Map<string, { ok: boolean; at: number }>();
const keyOf = (h: Hospital) => `${h.tenantId}|${h.endpoints.gateway}|${createHash("sha256").update(`${h.clientId}\n${h.clientSecret}`).digest("hex")}`;
/** Forgets the access token, for new credentials and for tests. */
export const forgetSession = (tenantId?: string) => { for (const k of [...sessions.keys()]) if (!tenantId || k.startsWith(tenantId)) sessions.delete(k); if (!tenantId) { certificates.clear(); clocks.clear(); lastNoted.clear(); } };

/** The last time it worked and the last time it did not are facts from the wire: written here and nowhere else. */
async function note(x: Abdm, h: Hospital, call: string, error: AbdmError | null) {
  const before = lastNoted.get(h.tenantId), now = Date.now();
  if (before && before.ok === !error && now - before.at < 30_000 && call !== "services") return;
  lastNoted.set(h.tenantId, { ok: !error, at: now });
  const offset = clocks.get(h.endpoints.gateway) ?? clocks.get(h.endpoints.abha) ?? null;
  await withTenant(x.db, h.tenantId, (tx) => tx.abdmFacilityConfig.updateMany({ where: { tenantId: h.tenantId, clientId: h.clientId, sandbox: h.sandbox }, data: error ? { lastErrorAt: new Date(), lastErrorCall: call, lastErrorText: `${error.code ? `${error.code.slice(0, 40)}: ` : ""}${safeText(error.message)}` } : { lastOkAt: new Date(), lastOkCall: call, clockOffsetMs: offset } })).catch(() => undefined);
}

export interface Call { /** A plain name for logs and the settings page. */ name: string; base?: "gateway" | "abha"; method?: "GET" | "POST" | "PATCH"; path: string; body?: unknown; headers?: Record<string, string>; requestId?: string; /** Asking twice does no harm, so it is tried up to three times. */ repeatable?: boolean; binary?: boolean }
export interface Answer { status: number; body: Json; bytes: Buffer; type: string }

async function once(x: Abdm, h: Hospital, c: Call, token: string | null): Promise<Answer> {
  const base = c.base === "abha" ? h.endpoints.abha : h.endpoints.gateway, offset = clocks.get(base) ?? 0;
  const headers: Record<string, string> = {
    accept: c.binary ? "*/*" : "application/json", ...(c.body === undefined ? {} : { "content-type": "application/json" }),
    // Both sides must agree on the time: when our clock is off by more than a few seconds, theirs is used.
    "REQUEST-ID": c.requestId ?? randomUUID(), TIMESTAMP: new Date(Date.now() + (Math.abs(offset) > 5000 ? offset : 0)).toISOString(),
    ...(c.base === "abha" ? {} : { "X-CM-ID": h.endpoints.cmId }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...c.headers,
  };
  let r: Response, bytes: Buffer;
  const sent = Date.now();
  try {
    r = await x.platform.fetch(`${base}${c.path}`, { method: c.method ?? "POST", headers, body: c.body === undefined ? undefined : JSON.stringify(c.body), signal: AbortSignal.timeout(c.base === "abha" ? 30_000 : 15_000), redirect: "error" });
    bytes = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    throw new AbdmError(c.name, 0, null, (e as Error).name === "TimeoutError" ? "ABDM did not answer in time. Try again in a minute" : "ABDM could not be reached. Try again in a minute");
  }
  const theirs = Date.parse(r.headers.get("date") ?? "");
  if (!Number.isNaN(theirs)) { const off = theirs - (sent + Date.now()) / 2; if (Math.abs(off) > 2000) clocks.set(base, Math.round(off)); else clocks.delete(base); }
  const type = r.headers.get("content-type") ?? "", text = c.binary && r.ok ? "" : bytes.toString("utf8");
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : {}; } catch { /* plain text */ }
  // Some refusals come with a 200, so the body is looked at before the status.
  const wrong = !r.ok || (obj(body)["error"] && obj(body)["authResult"] === undefined) ? errorIn(body, text) : null;
  if (!r.ok || wrong) {
    const wait = Number(r.headers.get("retry-after"));
    throw new AbdmError(c.name, r.ok ? 422 : r.status, wrong?.code ?? null, wrong?.message ?? (r.status >= 500 ? "ABDM is having trouble. Try again in a few minutes" : `the request was refused (${r.status})`), Number.isFinite(wait) && wait > 0 ? wait * 1000 : null);
  }
  return { status: r.status, body: obj(body), bytes, type };
}

async function session(x: Abdm, h: Hospital): Promise<string> {
  const k = keyOf(h), have = sessions.get(k);
  if (have && have.until > Date.now()) return have.token;
  const busy = pending.get(k);
  if (busy) return busy;
  const p = (async () => {
    const { body } = await attempts({ name: "session", path: PATH.session, repeatable: true }, () => once(x, h, { name: "session", path: PATH.session, body: { clientId: h.clientId, clientSecret: h.clientSecret, grantType: "client_credentials" } }, null));
    const token = body["accessToken"], ttl = Number(body["expiresIn"]);
    if (typeof token !== "string" || !token) throw new AbdmError("session", 422, null, "ABDM gave no access token");
    sessions.set(k, { token, until: Date.now() + Math.max(30, (Number.isFinite(ttl) ? ttl : 600) - 60) * 1000 });
    return token;
  })().finally(() => pending.delete(k));
  pending.set(k, p);
  return p;
}

async function attempts<T>(c: Pick<Call, "name" | "path" | "repeatable">, go: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await go(); } catch (e) {
      if (!(e instanceof AbdmError) || !e.temporary || !c.repeatable || n >= 2) throw e;
      await new Promise((r) => setTimeout(r, Math.min(e.retryAfterMs ?? 0, 5000) || 250 * 2 ** n + Math.random() * 150));
    }
  }
}

/** One call to ABDM as this hospital. Every attempt carries a request id of its own, except where the caller has to know it. */
export async function call(x: Abdm, h: Hospital, c: Call): Promise<Answer> {
  try {
    const out = await attempts(c, async () => {
      const token = await session(x, h);
      try { return await once(x, h, c, token); } catch (e) {
        if (!(e instanceof AbdmError) || e.status !== 401) throw e;
        if (sessions.get(keyOf(h))?.token === token) sessions.delete(keyOf(h));
        return once(x, h, c, await session(x, h)); // an access token can end early; a second refusal is an answer
      }
    });
    await note(x, h, c.name, null);
    return out;
  } catch (e) {
    if (e instanceof AbdmError) await note(x, h, e.call, e);
    throw e;
  }
}

/** The access token itself, for sending records straight to another system under a consent. */
export const accessToken = session;

/** Encrypts an Aadhaar number, a mobile number or a one-time code to the ABHA service's own key. The plain value goes nowhere else. */
export async function toAbha(x: Abdm, h: Hospital, value: string): Promise<string> {
  const base = h.endpoints.abha, have = certificates.get(base);
  if (have && have.until > Date.now()) return encryptForAbha(have.key, value);
  const { body } = await call(x, h, { name: "certificate", base: "abha", method: "GET", path: ABHA_PATH.certificate, repeatable: true });
  if (typeof body["publicKey"] !== "string") throw new AbdmError("certificate", 422, null, "ABDM gave no public key");
  const method = String(body["encryptionAlgorithm"] ?? "");
  if (method && !/OAEPWithSHA-1AndMGF1/i.test(method)) throw new AbdmError("certificate", 422, null, "ABDM now asks for another encryption method, which this system does not have yet");
  const out = encryptForAbha(body["publicKey"], value); // a key that cannot be read is never kept
  certificates.set(base, { key: body["publicKey"], until: Date.now() + 3600_000 });
  return out;
}

// ── questions answered later, on another connection ──
export type ExchangeKind = "LINK_TOKEN" | "LINK" | "CONTEXT_CHANGED" | "CONSENT_REQUEST" | "CONSENT_STATUS" | "CONSENT_FETCH" | "DATA_REQUEST";
/** Sends something ABDM answers with a callback. The question is on record first, so an answer that is faster than our own database is still expected. */
export async function ask(x: Abdm, h: Hospital, q: { kind: ExchangeKind; refId: string | null; path: string; body: unknown; headers?: Record<string, string>; also?: (tx: TenantTx, requestId: string) => Promise<unknown> }): Promise<string> {
  const requestId = randomUUID();
  await withTenant(x.db, h.tenantId, async (tx) => { await tx.abdmExchange.create({ data: { tenantId: h.tenantId, requestId, kind: q.kind, refId: q.refId } }); await q.also?.(tx, requestId); });
  try {
    await call(x, h, { name: q.kind.toLowerCase().replace(/_/g, " "), path: q.path, body: q.body, headers: q.headers, requestId });
  } catch (e) {
    if (e instanceof AbdmError) await withTenant(x.db, h.tenantId, (tx) => tx.abdmExchange.updateMany({ where: { requestId, status: "SENT" }, data: { status: "FAILED", errorCode: e.code, errorText: safeText(e.message), answeredAt: new Date() } }));
    throw e;
  }
  return requestId;
}
/** Matches an answer to its question, once. Null: nobody here asked, or it was answered already. */
export async function answered(tx: TenantTx, tenantId: string, kind: ExchangeKind | ExchangeKind[], requestId: string, error: { code: string | null; message: string } | null) {
  const kinds = Array.isArray(kind) ? kind : [kind];
  const { count } = await tx.abdmExchange.updateMany({ where: { tenantId, requestId, kind: { in: kinds }, status: { in: ["SENT", "NO_ANSWER"] } }, data: error ? { status: "FAILED", errorCode: error.code, errorText: safeText(error.message), answeredAt: new Date() } : { status: "ANSWERED", answeredAt: new Date() } });
  return count === 1 ? tx.abdmExchange.findUniqueOrThrow({ where: { tenantId_requestId: { tenantId, requestId } } }) : null;
}
