import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PlatformClaims, StaffClaims } from "@hms/auth";
import { passwordRule } from "@hms/contracts";
import { limitCodeRequests, mask, notice, reachable, sendCode, takeCode, type AuthDeps, type Channel } from "../authCodes";
import { PLANS, TRIAL_DAYS, TRIAL_WARNING_DAYS } from "@hms/billing-core";
import { platformFlags } from "../flags";
import { offersOnPlans } from "../planPrices";
import { accountGuard } from "../guards";
import { acceptAsNew, acceptInvite, inviteCode, invitePage, isFor, openInvite } from "../invites";
import { openReset, resetByCode, resetByLink } from "../resets";
import { DEFAULT_IDLE_MINUTES, endSessions } from "../session";
import { idleMinutes } from "../security";
import { clientOf, signInKit } from "../signIn";
import { accountHint, logEvent } from "../syslog";
import { limit, RULES, throttleKey } from "../throttle";
import { httpError } from "../util";

const phone = z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number");
const email = z.string().trim().email("Enter a valid email address").toLowerCase();
const contactShape = z.object({ email: email.optional(), phone: phone.optional() });
const oneContact = (x: { email?: string; phone?: string }) => !!x.email !== !!x.phone;
const ONE = { message: "Enter your mobile number or your email" };
const token = z.string().regex(/^[\w-]{20,100}$/, "This link is not complete. Copy the whole link and try again.");
const code = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");
const channel = z.enum(["EMAIL", "PHONE"]);
const asContact = (x: { email?: string; phone?: string }): { channel: Channel; value: string } => (x.phone ? { channel: "PHONE", value: x.phone } : { channel: "EMAIL", value: x.email! });
const slow = (max: number) => ({ max, timeWindow: "1 minute" });

/** "Chrome on Windows": enough to recognise your own device. */
export function deviceName(ua: string | null, kind: string, client: string): string {
  if (kind === "patient") return "Swasthya patient app";
  if (client === "mobile") return "Swasthya staff app";
  const u = ua ?? "";
  const browser = /Edg\//.test(u) ? "Edge" : /OPR\//.test(u) ? "Opera" : /Firefox\//.test(u) ? "Firefox" : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "A browser";
  const os = /Windows/.test(u) ? "Windows" : /Android/.test(u) ? "Android" : /iPhone|iPad/.test(u) ? "iPhone or iPad" : /Mac OS X/.test(u) ? "Mac" : /CrOS/.test(u) ? "Chromebook" : /Linux/.test(u) ? "Linux" : null;
  return os ? `${browser} on ${os}` : browser;
}

/** A person's own sign-in: joining a hospital, choosing a new password, changing contacts, and seeing where they are signed in. */
export default async function identityRoutes(app: FastifyInstance, d: AuthDeps) {
  const { db } = d;
  const kit = signInKit(app, db);
  const me = (req: FastifyRequest) => req.user as StaffClaims | PlatformClaims;
  const tidOf = (req: FastifyRequest) => { const u = me(req); return u.kind === "staff" ? u.tid : null; };
  const links = (req: FastifyRequest) => limit(db, throttleKey("links", req.ip), RULES.links);

  // What this installation can do, so the screens never promise a code that nobody will receive.
  app.get("/auth/options", async () => {
    const flags = await platformFlags(db), open = await offersOnPlans(db);
    // `signUp`: open, closed for now, or impossible because no code would arrive.
    return { codes: d.live, emailCodes: d.live && !!d.provider.email, signUp: !flags.get("signup_open")?.enabled ? "CLOSED" : d.live || d.devCodes ? "OPEN" : "NO_CODES", trialDays: Number(flags.get("trial_days")?.value?.["days"] ?? TRIAL_DAYS), warningDays: TRIAL_WARNING_DAYS, plans: Object.values(PLANS).map(({ messageQuota: _, ...p }) => ({ ...p, offer: open.get(p.code) ?? null })) };
  });

  // ── accepting an invitation ── (the link's secret travels in the body, never in an address that a log would keep)
  app.post("/auth/invites/view", { config: { care: "open", rateLimit: slow(30) } }, async (req) => { await links(req); return invitePage(d, z.object({ token }).parse(req.body).token); });

  app.post("/auth/invites/code", { config: { care: "open", rateLimit: slow(6) } }, async (req) => {
    const i = z.object({ token, channel }).parse(req.body);
    const c = await inviteCode(d, i.token, i.channel);
    await limitCodeRequests(db, "INVITE", c.value, req.ip);
    return { sent: true, ...(await c.send()) };
  });

  // Someone new: they choose their own password here.
  app.post("/auth/invites/accept", { config: { care: "open", rateLimit: slow(10) } }, async (req, reply) => {
    const i = z.object({ token, password: passwordRule, fullName: z.string().trim().min(2).max(100).optional(), channel: channel.optional(), code: code.optional(), client: z.string().optional() }).parse(req.body);
    await links(req);
    const { invite, identity } = await acceptAsNew(d, i.token, i);
    logEvent({ level: "SECURITY", source: "auth", message: "Invitation accepted by a new person", identityId: identity.id, tenantId: invite.tenantId, ip: req.ip });
    return reply.code(201).send(await kit.staffSession(req, reply, identity.id, invite.tenantId, clientOf(req.body)));
  });

  // Someone who already has an account: their own password, and their second step if they use one, then they join.
  app.post("/auth/invites/join", { config: { care: "open", rateLimit: slow(10) } }, async (req, reply) => {
    const i = contactShape.extend({ token, password: z.string().min(1).max(128), client: z.string().optional() }).refine(oneContact, ONE).parse(req.body);
    const invite = await openInvite(db, i.token);
    const { who, ok } = await kit.checkPassword(req, i.phone ? { phone: i.phone } : { email: i.email! }, i.password);
    if (!who || !ok) {
      logEvent({ level: "SECURITY", source: "auth", message: "Failed sign-in while accepting an invitation", tenantId: invite.tenantId, ip: req.ip, meta: accountHint(i) });
      return reply.code(401).send({ error: "Invalid email, mobile number or password" });
    }
    if (!isFor(invite, who)) throw httpError(403, "This invitation is for a different mobile number or email. Ask the hospital to invite the one you sign in with.", { code: "NOT_FOR_YOU" });
    return kit.afterPassword(req, reply, who, { tenantId: invite.tenantId, inviteId: invite.id }, clientOf(req.body), () => acceptInvite(db, invite, async () => who));
  });

  // ── forgot password ──
  // The answer is the same, and as quick, whether or not there is an account: the looking up and sending happen after it has gone.
  app.post("/auth/password/forgot", { config: { care: "open", rateLimit: slow(6) } }, async (req) => {
    const c = asContact(contactShape.refine(oneContact, ONE).parse(req.body));
    await limitCodeRequests(db, "RESET", c.value, req.ip);
    void (async () => {
      const who = await db.identity.findUnique({ where: c.channel === "PHONE" ? { phone: c.value } : { email: c.value } });
      if (who?.passwordHash) await sendCode(d, { purpose: "RESET", ...c, identityId: who.id });
    })().catch((e) => req.log.error({ err: e }, "password code was not sent"));
    return { sent: true };
  });
  app.post("/auth/password/forgot/confirm", { config: { care: "open", rateLimit: slow(10) } }, async (req, reply) => {
    const i = contactShape.extend({ code, newPassword: passwordRule }).refine(oneContact, ONE).parse(req.body);
    const who = await resetByCode(d, asContact(i), i.code, i.newPassword);
    if (!who) return reply.code(401).send({ error: "Wrong or expired code" });
    logEvent({ level: "SECURITY", source: "auth", message: "Password reset with a code", identityId: who.id, ip: req.ip });
    return { reset: true };
  });

  // ── a reset link from the hospital or from support ──
  app.post("/auth/password/link/view", { config: { care: "open", rateLimit: slow(30) } }, async (req) => {
    await links(req);
    const r = await openReset(db, z.object({ token }).parse(req.body).token);
    const c = r.identity.phone ? mask("PHONE", r.identity.phone) : mask("EMAIL", r.identity.email ?? "");
    return { account: c, expiresAt: r.expiresAt };
  });
  app.post("/auth/password/link/use", { config: { care: "open", rateLimit: slow(10) } }, async (req) => {
    const i = z.object({ token, newPassword: passwordRule }).parse(req.body);
    await links(req);
    const who = await resetByLink(d, i.token, i.newPassword);
    logEvent({ level: "SECURITY", source: "auth", message: "Password reset with a link", identityId: who.id, ip: req.ip });
    return { reset: true };
  });

  // Signing up with an email address as well: a code shows it is theirs.
  app.post("/auth/signup/email-code", { config: { care: "open", rateLimit: slow(6) } }, async (req) => {
    const i = z.object({ email }).parse(req.body);
    if (!reachable(d, { email: i.email }).length) return { sent: false };
    await limitCodeRequests(db, "SIGNUP", i.email, req.ip);
    return { sent: true, ...(await sendCode(d, { purpose: "SIGNUP", channel: "EMAIL", value: i.email })) };
  });

  // ── my sign-in details ──
  app.get("/auth/profile", { preHandler: accountGuard }, async (req) => {
    const p = await db.identity.findUniqueOrThrow({ where: { id: me(req).sub }, select: { fullName: true, email: true, phone: true } });
    return { name: p.fullName, email: p.email, phone: p.phone, canChange: { phone: d.live, email: d.live && !!d.provider.email } };
  });
  app.post("/auth/contact/start", { preHandler: accountGuard, config: { care: "open", rateLimit: slow(6) } }, async (req) => {
    const i = contactShape.extend({ password: z.string().min(1).max(128) }).refine(oneContact, { message: "Change one at a time" }).parse(req.body);
    const c = asContact(i);
    const who = await db.identity.findUniqueOrThrow({ where: { id: me(req).sub } });
    await kit.confirmPassword(who, i.password, "Your password is not right", 403);
    if ((c.channel === "PHONE" ? who.phone : who.email) === c.value) throw httpError(400, "That is already what you sign in with");
    if (!reachable(d, i).length) throw httpError(409, "Codes cannot be sent yet, so this cannot be changed here. Ask your hospital admin or Swasthya support.", { code: "NO_CODES" });
    await limitCodeRequests(db, "CONTACT", c.value, req.ip);
    // If it belongs to another account no code goes out, and the answer does not say so.
    if (!(await db.identity.findUnique({ where: c.channel === "PHONE" ? { phone: c.value } : { email: c.value }, select: { id: true } }))) return { sent: true, ...(await sendCode(d, { purpose: "CONTACT", ...c, identityId: who.id })) };
    return { sent: true };
  });
  app.post("/auth/contact/confirm", { preHandler: accountGuard, config: { care: "open", rateLimit: slow(10) } }, async (req, reply) => {
    const i = contactShape.extend({ code }).refine(oneContact, ONE).parse(req.body);
    const c = asContact(i);
    const id = me(req).sub;
    if (!(await takeCode(d, { purpose: "CONTACT", value: c.value, code: i.code, identityId: id }))) return reply.code(401).send({ error: "Wrong or expired code" });
    const before = await db.identity.findUniqueOrThrow({ where: { id } });
    await db.identity.update({ where: { id }, data: c.channel === "PHONE" ? { phone: c.value } : { email: c.value } });
    await endSessions(db, { identityId: id, exceptId: me(req).sid }, "contact_changed");
    // The old contact is told, so a change made by somebody else does not pass unseen.
    await notice(d, before, "CONTACT_CHANGED", { what: c.channel === "PHONE" ? "mobile number" : "email address" });
    logEvent({ level: "SECURITY", source: "auth", message: `Sign-in ${c.channel === "PHONE" ? "mobile number" : "email"} changed`, identityId: id, tenantId: tidOf(req), ip: req.ip });
    return { email: c.channel === "EMAIL" ? c.value : before.email, phone: c.channel === "PHONE" ? c.value : before.phone };
  });

  // ── where I am signed in ──
  app.get("/auth/sessions", { preHandler: accountGuard }, async (req) => {
    const rows = await db.session.findMany({ where: { identityId: me(req).sub, endedAt: null, expiresAt: { gt: new Date() } }, include: { tenant: { select: { name: true, security: { select: { idleMinutes: true, mobileIdleMinutes: true } } } } }, orderBy: { lastActiveAt: "desc" }, take: 100 });
    // One that has sat past its limit is over, even if nobody has knocked on it since.
    const open = rows.filter((r) => { const min = r.kind === "patient" ? null : r.kind === "platform" ? DEFAULT_IDLE_MINUTES : r.client === "mobile" ? r.tenant?.security?.mobileIdleMinutes ?? 720 : r.tenant?.security?.idleMinutes ?? DEFAULT_IDLE_MINUTES; return min === null || Date.now() - r.lastActiveAt.getTime() < min * 60_000; });
    return open.map((r) => ({ id: r.id, current: r.id === me(req).sid, device: deviceName(r.userAgent, r.kind, r.client), where: r.kind === "platform" ? "Operator console" : r.kind === "patient" ? "Patient app" : r.tenant?.name ?? null, ip: r.ip, signedInAt: r.createdAt, lastUsedAt: r.lastActiveAt }));
  });
  app.delete("/auth/sessions/:id", { preHandler: accountGuard, config: { care: "open" } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await endSessions(db, { id, identityId: me(req).sub }, "ended_by_person");
    if (r.count === 0) throw httpError(404, "That sign-in has already ended");
    return { ended: 1 };
  });
  app.post("/auth/sessions/end", { preHandler: accountGuard, config: { care: "open" } }, async (req) => {
    const { others } = z.object({ others: z.boolean().default(true) }).parse(req.body ?? {});
    const r = await endSessions(db, { identityId: me(req).sub, ...(others ? { exceptId: me(req).sid } : {}) }, "ended_by_person");
    logEvent({ level: "SECURITY", source: "auth", message: others ? "Signed out everywhere else" : "Signed out everywhere", identityId: me(req).sub, tenantId: tidOf(req), ip: req.ip });
    return { ended: r.count };
  });

  // The browser says a person is still at the desk. Being a POST, it counts as use (see authenticate); lists that refresh by themselves do not.
  app.post("/auth/activity", { preHandler: accountGuard, config: { care: "open", rateLimit: slow(30) } }, async (req) => ({ idleMinutes: tidOf(req) === null ? DEFAULT_IDLE_MINUTES : await idleMinutes(tidOf(req)!, req.sessionState!.client) }));
}
