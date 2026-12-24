import type { FastifyInstance, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import type { PlatformClaims, StaffClaims } from "@hms/auth";
import type { PrismaClient } from "@hms/db";
import { withTenant } from "@hms/db";
import { clearFails, hashRecovery, newRecoveryCodes, newSecret, otpauthUrl, verifySecondFactor } from "../mfa";
import { seal } from "../sealed";
import { clearSecurityCache, enrolled, securityState } from "../security";
import { accountGuard, staff, staffGuard } from "../guards";
import { coversRoles } from "../invites";
import { assertManagedHere } from "../resets";
import { clearSessionCache, DEFAULT_IDLE_MINUTES, DEFAULT_MOBILE_IDLE_MINUTES, endSessions } from "../session";
import { signInKit } from "../signIn";
import { logEvent } from "../syslog";
import { httpError } from "../util";

const mine = (req: FastifyRequest) => req.user as StaffClaims | PlatformClaims;
const tidOf = (req: FastifyRequest) => { const u = mine(req); return u.kind === "staff" ? u.tid : null; };

export default async function mfaRoutes(app: FastifyInstance, { db, secret }: { db: PrismaClient; secret: string }) {
  const kit = signInKit(app, db);
  // Setting up, for anyone signed in: hospital staff of any role, so someone who is told to do it always can, and platform operators, who must.
  const state = async (req: FastifyRequest) => { const u = mine(req); return u.kind === "staff" ? securityState(u.tid, u.sub) : { mfaEnabled: await enrolled(u.sub), mfaRequired: app.operatorSecondStep }; };
  app.get("/auth/mfa/status", { preHandler: accountGuard }, async (req) => ({ ...(await state(req)), recoveryCodesLeft: (await db.identityMfa.findUnique({ where: { identityId: mine(req).sub } }))?.recoveryHashes.length ?? 0 }));

  // Step 1: make a secret for the authenticator app. Nothing changes about sign-in until it is confirmed.
  app.post("/auth/mfa/setup", { preHandler: accountGuard, config: { care: "open", rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const id = mine(req).sub;
    const existing = await db.identityMfa.findUnique({ where: { identityId: id } });
    if (existing?.enabledAt) throw httpError(409, "Two-step sign-in is already on. Turn it off first to set it up again");
    const identity = await db.identity.findUniqueOrThrow({ where: { id }, select: { email: true, phone: true } });
    const s = newSecret();
    await db.identityMfa.upsert({ where: { identityId: id }, create: { identityId: id, secretEnc: seal(secret, "mfa-secret", s) }, update: { secretEnc: seal(secret, "mfa-secret", s), lastStep: null, recoveryHashes: [] } });
    const label = identity.email ?? (identity.phone ? `${identity.phone.slice(-4).padStart(10, "•")}` : "Staff");
    const url = otpauthUrl(s, label);
    return { secret: s, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 352 }) };
  });

  // Step 2: prove the app works by entering a code. Recovery codes are shown once.
  app.post("/auth/mfa/enable", { preHandler: accountGuard, config: { care: "open", rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") }).parse(req.body);
    const id = mine(req).sub;
    const row = await db.identityMfa.findUnique({ where: { identityId: id } });
    if (!row) throw httpError(409, "Start the setup first");
    if (row.enabledAt) throw httpError(409, "Two-step sign-in is already on");
    if (!(await verifySecondFactor(db, secret, id, code, true))) throw httpError(400, "That code is not right. Check the time on your phone and try the next one");
    const codes = newRecoveryCodes();
    await db.identityMfa.update({ where: { identityId: id }, data: { enabledAt: new Date(), recoveryHashes: codes.map(hashRecovery) } });
    clearSecurityCache();
    logEvent({ level: "SECURITY", source: "auth", message: "Two-step sign-in turned on", identityId: id, tenantId: tidOf(req), ip: req.ip });
    return { enabled: true, recoveryCodes: codes };
  });

  app.post("/auth/mfa/disable", { preHandler: accountGuard, config: { care: "open", rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const i = z.object({ password: z.string().min(1), code: z.string().trim().min(6).max(14) }).parse(req.body);
    const id = mine(req).sub;
    if ((await state(req)).mfaRequired) throw httpError(409, tidOf(req) === null ? "Operators always use two-step sign-in, so it cannot be turned off" : "Your organization requires two-step sign-in, so it cannot be turned off");
    const identity = await db.identity.findUniqueOrThrow({ where: { id } });
    await kit.confirmPassword(identity, i.password, "Your password is not right", 403);
    if (!(await verifySecondFactor(db, secret, id, i.code))) throw httpError(400, "That code is not right");
    await db.identityMfa.delete({ where: { identityId: id } });
    clearSecurityCache();
    logEvent({ level: "SECURITY", source: "auth", message: "Two-step sign-in turned off", identityId: id, tenantId: tidOf(req), ip: req.ip });
    return { enabled: false };
  });

  // ── the organization's rule, and help for someone who has lost their phone ──
  app.get("/security/policy", { preHandler: staffGuard("security:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const [pol, members] = await Promise.all([db.tenantSecurity.findUnique({ where: { tenantId } }), db.tenantMembership.findMany({ where: { tenantId }, include: { identity: { select: { id: true, fullName: true, phone: true, email: true, mfa: { select: { enabledAt: true } } } } } })]);
    const people = [...new Map(members.map((m) => [m.identityId, m])).values()];
    return { require2fa: !!pol?.require2fa, idleMinutes: pol?.idleMinutes ?? DEFAULT_IDLE_MINUTES, mobileIdleMinutes: pol?.mobileIdleMinutes ?? DEFAULT_MOBILE_IDLE_MINUTES, people: people.map((m) => ({ identityId: m.identityId, name: m.displayName ?? m.identity.fullName, phone: m.identity.phone ? `••••${m.identity.phone.slice(-4)}` : (m.identity.email ?? ""), enrolled: !!m.identity.mfa?.enabledAt })) };
  });
  app.put("/security/policy", { config: { care: "normal" }, preHandler: staffGuard("security:manage") }, async (req) => {
    const input = z.object({ require2fa: z.boolean().optional(), idleMinutes: z.number().int().min(5).max(240).optional(), mobileIdleMinutes: z.number().int().min(60).max(10_080).optional() }).refine((x) => Object.values(x).some((v) => v !== undefined), { message: "Nothing to change" }).parse(req.body);
    const tenantId = staff(req).tid;
    const row = await db.tenantSecurity.upsert({ where: { tenantId }, create: { tenantId, ...input, updatedBy: staff(req).sub }, update: { ...input, updatedBy: staff(req).sub } });
    clearSecurityCache(); clearSessionCache();
    await withTenant(db, tenantId, (tx) => tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "security.policy", entity: "security", meta: input } }));
    return { require2fa: row.require2fa, idleMinutes: row.idleMinutes, mobileIdleMinutes: row.mobileIdleMinutes };
  });
  app.post("/security/mfa/:identityId/reset", { config: { care: "account" }, preHandler: staffGuard("security:manage") }, async (req) => {
    const { identityId } = z.object({ identityId: z.string().uuid() }).parse(req.params);
    const tenantId = staff(req).tid;
    const roles = (await db.tenantMembership.findMany({ where: { tenantId, identityId }, select: { role: true } })).map((m) => m.role);
    if (roles.length === 0) throw httpError(404, "That person is not on your staff");
    if (!(await coversRoles(db, req.access!.permissions, tenantId, roles))) throw httpError(403, "You cannot do this for someone with more access than you have");
    // The second step protects everything their account opens, so another hospital's must not be taken off from here.
    await assertManagedHere(db, identityId, tenantId, "This person's account opens more than your hospital, so you cannot reset their two-step sign-in. They can use a recovery code, or contact Swasthya support.");
    await db.identityMfa.deleteMany({ where: { identityId } });
    await clearFails(db, identityId);
    await endSessions(db, { identityId }, "second_step_reset");
    clearSecurityCache();
    await withTenant(db, tenantId, (tx) => tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "security.mfa_reset", entity: "identity", entityId: identityId } }));
    return { reset: true };
  });
}
