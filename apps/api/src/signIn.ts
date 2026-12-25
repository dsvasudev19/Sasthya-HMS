import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { primaryRole, verifyNobody, verifyPassword, type Role } from "@hms/auth";
import type { Identity, PrismaClient } from "@hms/db";
import { branchesFor, permissionsFor } from "./authz";
import { moduleAccess } from "./moduleUse";
import { enrolled, idleMinutes, securityState } from "./security";
import { DEFAULT_IDLE_MINUTES, handoverOpen, issue, startSession, type Client } from "./session";
import { clearHits, limit, RULES, throttleKey, unhit } from "./throttle";
import { httpError } from "./util";

declare module "fastify" {
  /** What this installation is connected to. Without one of these the screens say so, instead of offering something that cannot happen. */
  interface FastifyInstance { services: { messages: boolean; /** WhatsApp is connected, on top of SMS. */ whatsapp: boolean; email: boolean; /** Notifications on phones. */ push: boolean; payments: boolean; video: boolean; /** False with an SMS service that sends only registered texts: a message written by hand cannot go by SMS there. */ freeText: boolean } }
}

export const clientOf = (b: unknown): Client => ((b as { client?: string } | undefined)?.client === "mobile" ? "mobile" : "web");

export const tenantView = (m: { features: string[]; readOnlyFeatures: string[]; demo: boolean }, t: { id: string; kind?: "HOSPITAL" | "CLINIC" | "PHARMACY"; name: string; planCode: "PAY_PER_PATIENT" | "STARTER" | "UNLIMITED"; status: "TRIAL" | "ACTIVE" | "SUSPENDED" | "CLOSED"; trialEndsAt: Date | null; suspendedReason: string | null; handoverUntil: Date | null }) => ({
  id: t.id, name: t.name, kind: t.kind ?? "HOSPITAL", plan: t.planCode, status: t.status, trialEndsAt: t.trialEndsAt, suspendedReason: t.suspendedReason, handoverUntil: t.handoverUntil, ...m,
});

/** What the second step is waiting for: a hospital, an invitation to accept there, or the operator console. */
export type Door = { tenantId: string; inviteId?: string } | { platform: true };
export interface Ticket { kind?: string; sub?: string; tid?: string; inv?: string; op?: boolean; pw?: string; client?: Client }
/** Changes whenever the password does, so a half-finished sign-in cannot outlive a reset. */
export const passwordMark = (hash: string | null) => createHash("sha256").update(`mark|${hash ?? ""}`).digest("hex").slice(0, 16);

export type SignIn = ReturnType<typeof signInKit>;
export function signInKit(app: FastifyInstance, db: PrismaClient) {
  const staffSession = async (req: FastifyRequest, reply: FastifyReply, identityId: string, tenantId: string, client: Client, open?: { sid: string; refreshToken: string }) => {
    const identity = await db.identity.findUniqueOrThrow({ where: { id: identityId } });
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const mine = await db.tenantMembership.findMany({ where: { identityId, tenantId, pausedAt: null }, orderBy: { createdAt: "asc" } });
    const roles = mine.map((m) => m.role as Role);
    if (roles.length === 0 || (tenant.status === "CLOSED" && !handoverOpen(tenant, roles))) throw httpError(403, "No active hospital for this account");
    const role = primaryRole(roles);
    const s = open ?? (await startSession(req, { identityId, kind: "staff", tenantId, roles, client }));
    const claims = { kind: "staff" as const, sub: identityId, tid: tenantId, role, roles, sid: s.sid };
    return {
      ...issue(app, reply, claims, client, s.refreshToken),
      user: { id: identity.id, name: mine.find((m) => m.displayName)?.displayName ?? identity.fullName, role, roles, signInAs: identity.email ?? identity.phone },
      tenant: tenantView(await moduleAccess(db, tenantId), tenant),
      services: app.services,
      permissions: await permissionsFor(tenantId, roles, identityId),
      branches: await branchesFor(claims),
      mustChangePassword: identity.mustChangePassword,
      security: await securityState(tenantId, identityId),
      idleMinutes: await idleMinutes(tenantId, client),
    };
  };

  const platformSession = async (req: FastifyRequest, reply: FastifyReply, identityId: string, client: Client, open?: { sid: string; refreshToken: string }) => {
    const admin = await db.platformAdmin.findUnique({ where: { identityId }, include: { identity: true } });
    if (!admin) throw httpError(403, "Not a platform operator");
    const s = open ?? (await startSession(req, { identityId, kind: "platform", client }));
    const mfaEnabled = await enrolled(identityId);
    return { ...issue(app, reply, { kind: "platform", sub: identityId, sid: s.sid }, client, s.refreshToken), user: { id: identityId, name: admin.identity.fullName, role: "PLATFORM", signInAs: admin.identity.email ?? admin.identity.phone }, mustChangePassword: admin.identity.mustChangePassword, security: { mfaEnabled, mfaRequired: app.operatorSecondStep }, idleMinutes: DEFAULT_IDLE_MINUTES };
  };

  /** After the right password. A person with two-step sign-in gets a short-lived ticket instead, and the session only starts once the second step passes. */
  const afterPassword = async (req: FastifyRequest, reply: FastifyReply, who: Identity, door: Door, client: Client, before?: () => Promise<unknown>) => {
    if (await enrolled(who.id)) {
      const ticket: Ticket = { kind: "mfa", sub: who.id, pw: passwordMark(who.passwordHash), client, ...("platform" in door ? { op: true } : { tid: door.tenantId, inv: door.inviteId }) };
      reply.code(202);
      return { mfaRequired: true as const, challenge: app.jwt.sign(ticket as never, { expiresIn: "5m" }) };
    }
    await before?.();
    return "platform" in door ? platformSession(req, reply, who.id, client) : staffSession(req, reply, who.id, door.tenantId, client);
  };

  /**
   * Checks a password for an email or phone, counting the try first. Unknown accounts take as long and count the same as wrong passwords.
   * The count for the account as a whole does not apply where the person has signed in before, so somebody guessing from elsewhere cannot keep them out.
   */
  const checkPassword = async (req: FastifyRequest, contact: { email?: string; phone?: string }, password: string): Promise<{ who: Identity | null; ok: boolean; done: () => Promise<void> }> => {
    const name = contact.email ?? contact.phone!;
    const place = throttleKey("password", name, req.ip), account = throttleKey("password", name), address = throttleKey("password-from", req.ip);
    const who = await db.identity.findFirst({ where: contact.email ? { email: contact.email } : { phone: contact.phone } });
    await limit(db, address, RULES.address);
    await limit(db, place, RULES.place);
    const known = who ? await db.session.findFirst({ where: { identityId: who.id, ip: req.ip, kind: { not: "patient" }, createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }, select: { id: true } }) : null;
    if (!known) await limit(db, account, RULES.account);
    const ok = who?.passwordHash ? await verifyPassword(password, who.passwordHash) : await verifyNobody(password);
    const done = async () => { await clearHits(db, place, account); await unhit(db, address); };
    if (ok) await done();
    return { who, ok, done };
  };

  /** A signed-in person proving again that it is them, before changing how they sign in. */
  const confirmPassword = async (who: Identity, password: string, message: string, status: number) => {
    const key = throttleKey("confirm-password", who.id);
    await limit(db, key, RULES.place);
    if (!who.passwordHash || !(await verifyPassword(password, who.passwordHash))) throw httpError(status, message);
    await clearHits(db, key);
  };

  return { staffSession, platformSession, afterPassword, checkPassword, confirmPassword };
}
