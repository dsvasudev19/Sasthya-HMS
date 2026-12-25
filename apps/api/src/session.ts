import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { hashToken, primaryRole, type AccessClaims, type Role } from "@hms/auth";
import type { PrismaClient } from "@hms/db";
import { SharedCache } from "@hms/ops";
import { logEvent } from "./syslog";
import type {} from "@fastify/cookie";
import type {} from "@fastify/jwt";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AccessClaims;
    user: AccessClaims;
  }
}

export const ACCESS_TTL = "15m";
const REFRESH_DAYS = 30;
export const COOKIE = "hms_rt";
/** Platform operators use their own cookie so a hospital session and an operator session on the same host never mix. */
export const PLATFORM_COOKIE = "hms_pt";
export const cookieFor = (kind: "staff" | "platform") => (kind === "platform" ? PLATFORM_COOKIE : COOKIE);

export type Client = "web" | "mobile";
export type SessionKind = "staff" | "platform" | "patient";

/** The browser sends this header on refresh and logout; a cross-site form cannot, which blocks CSRF on cookie requests. */
export const CSRF_HEADER = "x-requested-with";

export const DEFAULT_IDLE_MINUTES = 15;
export const DEFAULT_MOBILE_IDLE_MINUTES = 720;

let db: PrismaClient;
export const configureSessions = (client: PrismaClient) => { db = client; cache.dropHere(null); };

// ───────────── is this session still good? ─────────────

/** After an account closes, only its organization admin can still get in, only to read and download, and only until the hand-over date. */
export const handoverOpen = (t: { status: string; handoverUntil: Date | null }, roles: string[]) => roles.includes("OWNER") && !!t.handoverUntil && t.handoverUntil > new Date();

interface State { at: number; identityId: string; tenantId: string | null; kind: SessionKind; client: Client; ended: string | null; idleS: number; limitS: number | null; roles: string[]; mustChangePassword: boolean }
/** Sessions that end are dropped on every server at once. This is the backstop, and how old "last used" may be. */
const STATE_TTL = 3_000;
const cache = new SharedCache<State>("session", STATE_TTL, 20_000);
export const clearSessionCache = () => cache.drop();

async function load(sid: string): Promise<State | null> {
  const mark = cache.mark();
  const [r] = await db.$queryRaw<{ identity_id: string; tenant_id: string | null; kind: SessionKind; client: Client; ended_reason: string | null; expired: boolean; idle_s: number; must_change: boolean; status: string | null; handover_until: Date | null; idle: number | null; mobile_idle: number | null; roles: string[]; operator: boolean }[]>`
    SELECT s.identity_id, s.tenant_id, s.kind, s.client, s.ended_reason, s.expires_at <= now() AS expired, extract(epoch FROM now() - s.last_active_at)::float8 AS idle_s,
           i.must_change_password AS must_change, t.status::text AS status, t.handover_until, ts.idle_minutes AS idle, ts.mobile_idle_minutes AS mobile_idle,
           ARRAY(SELECT m.role FROM platform.tenant_memberships m WHERE m.tenant_id = s.tenant_id AND m.identity_id = s.identity_id AND m.paused_at IS NULL) AS roles,
           EXISTS (SELECT 1 FROM platform.platform_admins a WHERE a.identity_id = s.identity_id) AS operator
    FROM platform.sessions s JOIN platform.identities i ON i.id = s.identity_id
    LEFT JOIN platform.tenants t ON t.id = s.tenant_id LEFT JOIN platform.tenant_security ts ON ts.tenant_id = s.tenant_id
    WHERE s.id = ${sid}::uuid`;
  if (!r) return null;
  const limitS = r.kind === "patient" ? null : 60 * (r.kind === "platform" ? DEFAULT_IDLE_MINUTES : r.client === "mobile" ? r.mobile_idle ?? DEFAULT_MOBILE_IDLE_MINUTES : r.idle ?? DEFAULT_IDLE_MINUTES);
  const ended = r.ended_reason ?? (r.expired ? "expired"
    : r.kind === "staff" && r.roles.length === 0 ? "removed"
    : r.kind === "staff" && r.status === "CLOSED" && !handoverOpen({ status: r.status, handoverUntil: r.handover_until }, r.roles) ? "closed"
    : r.kind === "platform" && !r.operator ? "removed" : null);
  const v: State = { at: Date.now(), identityId: r.identity_id, tenantId: r.tenant_id, kind: r.kind, client: r.client, ended, idleS: Math.max(0, r.idle_s), limitS, roles: r.roles, mustChangePassword: r.must_change };
  cache.setIf(mark, sid, v);
  return v;
}

const idleNow = (s: State) => s.idleS + (Date.now() - s.at) / 1000;
const isIdle = (s: State) => s.limitS !== null && idleNow(s) >= s.limitS;

/** The session as it is now, with an idle one ended for good. A session about to be refused is always read afresh first. */
async function current(sid: string): Promise<State | null> {
  const hit = cache.peek(sid);
  let s = hit && !hit.ended && !isIdle(hit) ? hit : await load(sid);
  if (s && !s.ended && isIdle(s)) {
    await endSessions(db, { id: sid }, "idle");
    s = { ...s, ended: "idle" };
  }
  return s;
}

/** Someone did something: the idle limit starts again. Written at most every twenty seconds. */
export async function touch(sid: string): Promise<void> {
  const s = cache.peek(sid), mark = cache.mark();
  if (s && idleNow(s) < 20) return;
  await db.$executeRaw`UPDATE platform.sessions SET last_active_at = now() WHERE id = ${sid}::uuid AND ended_at IS NULL`;
  if (s) cache.setIf(mark, sid, { ...s, idleS: 0, at: Date.now() });
}

export type Checked = { ok: true; state: State } | { ok: false; code: string };
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Whether an access token may still be used. The signature alone is not enough: the session behind it must be open, within its idle limit, and the
 * roles in the token must be the ones the person holds now. After a role change the browser simply renews its token and carries on.
 */
export async function checkClaims(c: AccessClaims): Promise<Checked> {
  if (!c.sid || !/^[0-9a-f-]{36}$/i.test(c.sid)) return { ok: false, code: "SESSION_ENDED" };
  const s = await current(c.sid);
  if (!s || s.kind !== c.kind || s.identityId !== c.sub || (c.kind === "staff" && s.tenantId !== c.tid)) return { ok: false, code: "SESSION_ENDED" };
  if (s.ended) return { ok: false, code: s.ended === "idle" ? "SESSION_IDLE" : "SESSION_ENDED" };
  if (c.kind === "staff" && !same(c.roles, s.roles)) return { ok: false, code: "TOKEN_STALE" };
  return { ok: true, state: s };
}

declare module "fastify" {
  interface FastifyRequest { sessionState?: State; refusal?: string }
  /** Operators must use a second step. Always true outside tests. */
  interface FastifyInstance { operatorSecondStep: boolean }
}
const seen = new WeakMap<FastifyRequest, Promise<AccessClaims | null>>();
/** The caller, or null when the token is missing, wrong or no longer allowed. Looked up once per request, however many guards ask. */
export function authenticate(req: FastifyRequest): Promise<AccessClaims | null> {
  let p = seen.get(req);
  if (!p) {
    p = (async () => {
      try { await req.jwtVerify(); } catch { req.refusal = "TOKEN_EXPIRED"; return null; }
      const r = await checkClaims(req.user);
      if (!r.ok) { req.refusal = r.code; return null; }
      req.sessionState = r.state;
      // In a browser only work counts as use: lists that refresh by themselves must not keep an unattended desk signed in. The phone app has none.
      if (r.state.limitS !== null && (r.state.client === "mobile" || (req.method !== "GET" && req.method !== "HEAD"))) await touch(req.user.sid!);
      else if (r.state.limitS === null && idleNow(r.state) > 3600) await touch(req.user.sid!); // the patient app has no limit; this only keeps "last used" about right
      return req.user;
    })();
    seen.set(req, p);
  }
  return p;
}

// ───────────── starting, renewing and ending ─────────────

/** The next refresh token follows from the one before it and the server's secret, so asking twice with the same token gives the same answer. */
const successor = (secret: string, token: string) => createHmac("sha256", secret).update(`refresh|${token}`).digest("base64url");

const setCookie = (reply: FastifyReply, kind: "staff" | "platform", token: string) =>
  reply.setCookie(cookieFor(kind), token, { httpOnly: true, sameSite: "strict", secure: process.env["NODE_ENV"] === "production", path: "/", maxAge: REFRESH_DAYS * 86_400 });

/** What every sign-in answers with: the short-lived access token, and the refresh token as a cookie (browser) or in the body (phone app). */
export function issue(app: FastifyInstance, reply: FastifyReply, claims: AccessClaims, client: Client, refreshToken: string) {
  if (client === "web") setCookie(reply, claims.kind as "staff" | "platform", refreshToken);
  return { token: app.jwt.sign(claims, { expiresIn: ACCESS_TTL }), refreshToken: client === "mobile" ? refreshToken : undefined };
}

export async function startSession(req: FastifyRequest, s: { identityId: string; kind: SessionKind; tenantId?: string; roles?: Role[]; client: Client; device?: string }): Promise<{ sid: string; refreshToken: string }> {
  // Signing in on a browser that is still signed in replaces that session, so a shared desk never keeps the previous person's.
  if (s.client === "web" && s.kind !== "patient") {
    const old = req.cookies?.[cookieFor(s.kind)];
    const row = old ? await db.refreshToken.findUnique({ where: { tokenHash: hashToken(old) }, select: { familyId: true } }) : null;
    if (row) await endSessions(db, { id: row.familyId }, "replaced");
  }
  const sid = randomUUID(), refreshToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86_400_000);
  await db.session.create({
    data: {
      id: sid, identityId: s.identityId, tenantId: s.tenantId, kind: s.kind, client: s.client, ip: req.ip, userAgent: s.device ?? req.headers["user-agent"]?.slice(0, 300), expiresAt,
      ...(s.kind === "patient" ? {} : { refreshTokens: { create: { identityId: s.identityId, tenantId: s.tenantId, role: s.roles ? primaryRole(s.roles) : null, kind: s.kind, tokenHash: hashToken(refreshToken), expiresAt } } }),
    },
  });
  return { sid, refreshToken };
}

/** Two tabs waking together, or an answer lost on a bad connection, come back with the same token well within this time. */
export const REUSE_GRACE_MS = 60_000;

/**
 * A phone in a ward with no signal can lose the answer and only ask again hours later. As long as nobody has used the token that answer carried, and
 * nothing has been done in the session since, nobody has it, and giving it out again signs nobody else in. Once it has been used, an old token is a copy.
 */
async function answerWasLost(used: { familyId: string; usedAt: Date | null }, next: string): Promise<boolean> {
  if (!used.usedAt) return false;
  const [n, s] = await Promise.all([db.refreshToken.findUnique({ where: { tokenHash: hashToken(next) } }), db.session.findUnique({ where: { id: used.familyId }, select: { client: true, lastActiveAt: true } })]);
  return !!n && !n.usedAt && !n.revokedAt && s?.client === "mobile" && s.lastActiveAt.getTime() <= used.usedAt.getTime();
}

export type Renewed = { ok: true; identityId: string; tenantId: string | null; sid: string; refreshToken: string } | { ok: false; code: string };

/**
 * Trades a refresh token for the next one. The same token asked again within a minute gets the same next token (or the newest one that follows from
 * it), so a race is harmless. After that minute, a used token means it was copied: the whole session ends, for the thief and the owner alike.
 */
export async function renewSession(secret: string, token: string, kind: "staff" | "platform"): Promise<Renewed> {
  const ended = (code = "SESSION_ENDED"): Renewed => ({ ok: false, code });
  const row = await db.refreshToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.kind !== kind) return ended(); // unknown, or presented at the wrong door: refuse without using it up
  const s = await current(row.familyId);
  if (!s || s.ended || row.revokedAt || row.expiresAt < new Date()) return ended(s?.ended === "idle" ? "SESSION_IDLE" : undefined);

  const good = (refreshToken: string): Renewed => ({ ok: true, identityId: row.identityId, tenantId: row.tenantId, sid: row.familyId, refreshToken });
  let next = successor(secret, token);
  // One transaction, so whoever loses the race finds the next token already there.
  const won = await db.$transaction(async (tx) => {
    const used = await tx.refreshToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
    if (used.count === 0) return false;
    await tx.refreshToken.create({ data: { identityId: row.identityId, tenantId: row.tenantId, role: row.role, kind: row.kind, familyId: row.familyId, tokenHash: hashToken(next), expiresAt: row.expiresAt } });
    return true;
  });
  if (won) return good(next);

  const now = await db.refreshToken.findUnique({ where: { id: row.id } });
  if (!now || now.revokedAt) return ended();
  if (now.usedAt && Date.now() - now.usedAt.getTime() <= REUSE_GRACE_MS) {
    for (let i = 0; i < 20; i++) {
      const n = await db.refreshToken.findUnique({ where: { tokenHash: hashToken(next) } });
      if (!n || n.revokedAt) return ended();
      if (!n.usedAt) return good(next);
      next = successor(secret, next);
    }
  }
  if (now.usedAt && (await answerWasLost(now, next))) return good(next);
  logEvent({ level: "SECURITY", source: "auth", message: "A used sign-in token came back; the session was ended", identityId: row.identityId, tenantId: row.tenantId });
  await endSessions(db, { id: row.familyId }, "replayed");
  return ended();
}

/** Which session a refresh token belongs to, for signing out. */
export const sessionOf = async (token: string) => (await db.refreshToken.findUnique({ where: { tokenHash: hashToken(token) }, select: { familyId: true } }))?.familyId ?? null;

/** Ends sessions at once: their access tokens stop here immediately and on every other server within seconds, and their refresh tokens for good. */
export async function endSessions(client: PrismaClient, where: { id?: string; identityId?: string; tenantId?: string; exceptId?: string }, reason: string): Promise<{ count: number }> {
  if (!where.id && !where.identityId) throw new Error("say whose sessions to end");
  const ids = (await client.session.findMany({ where: { endedAt: null, ...(where.id ? { id: where.id } : {}), ...(where.identityId ? { identityId: where.identityId } : {}), ...(where.tenantId ? { tenantId: where.tenantId } : {}), ...(where.exceptId ? { NOT: { id: where.exceptId } } : {}) }, select: { id: true } })).map((r) => r.id);
  if (ids.length === 0) return { count: 0 };
  const at = new Date();
  await client.$transaction([
    client.session.updateMany({ where: { id: { in: ids }, endedAt: null }, data: { endedAt: at, endedReason: reason } }),
    client.refreshToken.updateMany({ where: { familyId: { in: ids }, revokedAt: null }, data: { revokedAt: at } }),
  ]);
  for (const id of ids) cache.drop(id);
  return { count: ids.length };
}

/** Housekeeping: finished sign-ins, spent codes and old counters are cleared away. The audit trail and the system log are kept separately. */
export async function purgeAuthRows(client: PrismaClient): Promise<void> {
  const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
  await client.session.deleteMany({ where: { OR: [{ endedAt: { lt: ago(90) } }, { expiresAt: { lt: ago(90) } }] } });
  await client.contactCode.deleteMany({ where: { expiresAt: { lt: ago(7) } } });
  await client.otpChallenge.deleteMany({ where: { expiresAt: { lt: ago(7) } } });
  await client.passwordReset.deleteMany({ where: { expiresAt: { lt: ago(90) } } });
  await client.authThrottle.deleteMany({ where: { windowEndsAt: { lt: ago(1) }, OR: [{ blockedUntil: null }, { blockedUntil: { lt: new Date() } }] } });
}
