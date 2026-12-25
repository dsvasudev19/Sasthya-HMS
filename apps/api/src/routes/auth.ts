import { patient, patientGuard } from "../guards";
import { googleSubject } from "../google";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { generateOtp, hashOtp, hashPassword, passwordProblem, safeEqualHex, type Role } from "@hms/auth";
import { loginInput, otpRequestInput, otpVerifyInput, signupInput } from "@hms/contracts";
import { TRIAL_DAYS } from "@hms/billing-core";
import type { Identity } from "@hms/db";
import { render, toE164India } from "@hms/notifications";
import { consumeOtp, limitCodeRequests, notice, takeCode, type AuthDeps } from "../authCodes";
import { platformFlags } from "../flags";
import { authenticate, COOKIE, CSRF_HEADER, endSessions, handoverOpen, PLATFORM_COOKIE, renewSession, sessionOf, startSession, type Client } from "../session";
import { acceptInvite, firstSignIn, isFor, openInviteById } from "../invites";
import { verifySecondFactor } from "../mfa";
import { provisionTenant } from "../provision";
import { clientOf, passwordMark, signInKit, type Ticket } from "../signIn";
import { accountHint, logEvent } from "../syslog";
import { httpError } from "../util";

export { tenantView } from "../signIn";

const perMinute = (max: number) => ({ max, timeWindow: "1 minute" });
/** Signing in counts by address, and a whole hospital, or a mobile operator's customers, can share one. This is room for a change of shift; guessing is stopped by the counters per person and place in throttle.ts. */
const shiftChange = perMinute(40);

export default async function authRoutes(app: FastifyInstance, d: AuthDeps) {
  const { db, secret, provider, devCodes } = d;
  const kit = signInKit(app, db);
  const { staffSession, platformSession, afterPassword, checkPassword } = kit;

  // ── hospital staff: email (or phone) + password ──
  app.post("/auth/login", { config: { care: "open", rateLimit: shiftChange } }, async (req, reply) => {
    const input = loginInput.parse(req.body);
    const contact = input.email ? { email: input.email } : { phone: input.phone! };
    const found = await checkPassword(req, contact, input.password);
    let identity: Identity | null = found.ok ? found.who : null;
    // A one-time password from an invitation, for someone who has no account yet.
    if (!identity && !found.who) { identity = await firstSignIn(db, contact, input.password); if (identity) await found.done(); }
    // Same response for unknown account and wrong password.
    if (!identity) {
      logEvent({ level: "SECURITY", source: "auth", message: "Failed staff sign-in", ip: req.ip, meta: { ...accountHint(input), known: !!found.who } });
      return reply.code(401).send({ error: "Invalid email, mobile number or password" });
    }

    const memberships = await db.tenantMembership.findMany({ where: { identityId: identity.id, pausedAt: null }, include: { tenant: true } });
    const byTenant = new Map<string, { tenantId: string; name: string; roles: Role[] }>();
    for (const m of memberships.filter((x) => x.tenant.status !== "CLOSED" || handoverOpen(x.tenant, [x.role]))) {
      const e = byTenant.get(m.tenantId) ?? { tenantId: m.tenantId, name: m.tenant.status === "CLOSED" ? `${m.tenant.name} (closed, records only)` : m.tenant.name, roles: [] };
      e.roles.push(m.role as Role);
      byTenant.set(m.tenantId, e);
    }
    const choices = [...byTenant.values()].filter((c) => !input.tenantId || c.tenantId === input.tenantId);
    if (choices.length === 0) return reply.code(403).send({ error: "No active hospital for this account" });
    if (choices.length > 1) return reply.code(300).send({ choose: choices });
    return afterPassword(req, reply, identity, { tenantId: choices[0]!.tenantId }, clientOf(req.body));
  });

  // The second step, for hospital staff, for someone accepting an invitation, and for platform operators.
  app.post("/auth/login/mfa", { config: { care: "open", rateLimit: shiftChange } }, async (req, reply) => {
    const { challenge, code } = z.object({ challenge: z.string().min(20).max(2000), code: z.string().trim().min(6).max(14) }).parse(req.body);
    const gone = () => reply.code(401).send({ error: "That sign-in has expired. Start again." });
    let t: Ticket;
    try { t = app.jwt.verify(challenge); } catch { return gone(); }
    if (t.kind !== "mfa" || !t.sub || (!t.tid && !t.op)) return gone();
    const who = await db.identity.findUnique({ where: { id: t.sub } });
    if (!who || t.pw !== passwordMark(who.passwordHash)) return gone();
    if (!(await verifySecondFactor(db, secret, t.sub, code))) { logEvent({ level: "SECURITY", source: "auth", message: "Failed second step", identityId: t.sub, tenantId: t.tid, ip: req.ip }); return reply.code(401).send({ error: "That code is not right" }); }
    const client = t.client ?? "web";
    if (t.op) return platformSession(req, reply, t.sub, client);
    if (t.inv) {
      const i = await openInviteById(db, t.inv);
      if (!isFor(i, who)) return gone();
      await acceptInvite(db, i, async () => who);
    }
    return staffSession(req, reply, t.sub, t.tid!, client);
  });

  const refreshToken = (req: FastifyRequest, cookieName: string): string | null => {
    const body = (req.body as { refreshToken?: unknown } | undefined)?.refreshToken;
    if (typeof body === "string" && body) return body;
    const cookie = req.cookies[cookieName];
    return cookie && req.headers[CSRF_HEADER] ? cookie : null;
  };

  // A refusal here never clears the cookie: by the time the answer arrives another tab may have signed in again and hold a good one. A dead one opens nothing.
  const refresh = (kind: "staff" | "platform") => async (req: FastifyRequest, reply: FastifyReply) => {
    const token = refreshToken(req, kind === "platform" ? PLATFORM_COOKIE : COOKIE);
    if (!token) return reply.code(401).send({ error: "Not signed in" });
    const r = await renewSession(secret, token, kind);
    if (!r.ok) return reply.code(401).send({ error: r.code === "SESSION_IDLE" ? "You were signed out because the screen was left unused" : "Session expired", code: r.code });
    const client: Client = (req.body as { refreshToken?: string } | undefined)?.refreshToken ? "mobile" : "web";
    // Sessions from before devices were recorded: a cookie shows it is a browser.
    if (client === "web") await db.session.updateMany({ where: { id: r.sid, client: "mobile" }, data: { client: "web" } });
    try {
      return kind === "platform" ? await platformSession(req, reply, r.identityId, client, r) : await staffSession(req, reply, r.identityId, r.tenantId!, client, r);
    } catch (e) {
      if (((e as { statusCode?: number }).statusCode ?? 500) >= 500) throw e; // our fault, not theirs: they can try again
      await endSessions(db, { id: r.sid }, "removed");
      return reply.code(401).send({ error: "Session expired", code: "SESSION_ENDED" });
    }
  };
  const logout = (cookieName: string) => async (req: FastifyRequest, reply: FastifyReply) => {
    const token = refreshToken(req, cookieName);
    const sid = token ? await sessionOf(token) : null;
    if (sid) await endSessions(db, { id: sid }, "signed_out");
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  };
  app.post("/auth/refresh", { config: { care: "open", rateLimit: perMinute(120) } }, refresh("staff"));
  app.post("/auth/logout", { config: { care: "open" } }, logout(COOKIE));
  app.post("/auth/platform/refresh", { config: { care: "open", rateLimit: perMinute(60) } }, refresh("platform"));
  app.post("/auth/platform/logout", { config: { care: "open" } }, logout(PLATFORM_COOKIE));

  // Changing the password signs out every other session and starts a fresh one.
  app.post("/auth/change-password", { config: { care: "open", rateLimit: perMinute(10) } }, async (req, reply) => {
    const user = await authenticate(req);
    if (!user) return reply.code(401).send({ error: "Unauthorized", code: req.refusal });
    if (user.kind === "patient") return reply.code(403).send({ error: "Forbidden" });
    const { currentPassword, newPassword } = z.object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().max(128) }).parse(req.body);
    const identity = await db.identity.findUniqueOrThrow({ where: { id: user.sub } });
    const problem = passwordProblem(newPassword, [identity.phone, identity.email, identity.fullName]);
    if (problem) throw httpError(400, problem);
    await kit.confirmPassword(identity, currentPassword, "Current password is wrong", 403);
    if (currentPassword === newPassword) throw httpError(400, "Choose a different password");
    await db.identity.update({ where: { id: identity.id }, data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false } });
    await db.passwordReset.updateMany({ where: { identityId: identity.id, usedAt: null }, data: { usedAt: new Date() } });
    await endSessions(db, { identityId: identity.id }, "password_changed");
    logEvent({ level: "SECURITY", source: "auth", message: "Password changed", identityId: identity.id, tenantId: user.kind === "staff" ? user.tid : null, ip: req.ip });
    await notice(d, identity, "PASSWORD_CHANGED");
    const client = clientOf(req.body);
    return user.kind === "platform" ? platformSession(req, reply, identity.id, client) : staffSession(req, reply, identity.id, user.tid, client);
  });

  // ── our own platform operators ──
  app.post("/auth/platform/login", { config: { care: "open", rateLimit: perMinute(10) } }, async (req, reply) => {
    const { email, phone, password } = z.object({
      email: z.string().trim().email().toLowerCase().optional(),
      phone: z.string().regex(/^\d{10}$/).optional(),
      password: z.string().min(1).max(128),
    }).refine((x) => !!x.email || !!x.phone, { message: "Email or phone is required" }).parse(req.body);
    const { who, ok } = await checkPassword(req, email ? { email } : { phone: phone! }, password);
    if (!who || !ok || !(await db.platformAdmin.findUnique({ where: { identityId: who.id } }))) {
      logEvent({ level: "SECURITY", source: "auth", message: "Failed operator sign-in", ip: req.ip, meta: accountHint({ email, phone }) });
      return reply.code(401).send({ error: "Invalid email or password" });
    }
    return afterPassword(req, reply, who, { platform: true }, clientOf(req.body));
  });

  // ── hospital self-signup: 30-day free trial with every feature ──
  app.post("/signup", { config: { care: "open", rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (req, reply) => {
    const input = signupInput.parse(req.body);
    if (!(await platformFlags(db)).get("signup_open")?.enabled) throw httpError(403, "New sign-ups are paused for now. Please contact Swasthya.");
    // Before the code is used up, so a refused password does not cost them the code.
    const problem = passwordProblem(input.password, [input.phone, input.email, input.ownerName]);
    if (problem) throw httpError(400, problem);
    if (!(await consumeOtp(db, secret, input.phone, input.code))) return reply.code(401).send({ error: "Wrong or expired code" });
    // The code proves the mobile number and nothing else, so only the number finds an account. The email is used only when it was proven the same way.
    const emailProven = !!input.email && !!input.emailCode && !!(await takeCode(d, { purpose: "SIGNUP", value: input.email, code: input.emailCode }));
    let identity = await db.identity.findUnique({ where: { phone: input.phone } });
    if (identity?.passwordHash) {
      // Someone who already runs a hospital here can open another one with their existing password.
      await kit.confirmPassword(identity, input.password, "This account already has a password. Use your existing password, or sign in.", 409);
    } else {
      const hash = await hashPassword(input.password);
      identity = identity
        ? await db.identity.update({ where: { id: identity.id }, data: { passwordHash: hash, fullName: identity.fullName ?? input.ownerName } })
        : await db.identity.create({ data: { phone: input.phone, fullName: input.ownerName, passwordHash: hash } });
    }
    if (emailProven && !identity.email && !(await db.identity.findUnique({ where: { email: input.email! }, select: { id: true } })))
      identity = await db.identity.update({ where: { id: identity.id }, data: { email: input.email! } });
    const trialDays = Number((await platformFlags(db)).get("trial_days")?.value?.["days"] ?? TRIAL_DAYS);
    const tenant = await provisionTenant(db, { name: input.hospitalName, kind: input.kind, planCode: input.planCode, status: "TRIAL", trialDays, ownerIdentityId: identity.id });
    reply.code(201);
    const r = await afterPassword(req, reply, identity, { tenantId: tenant.id }, input.client ?? "web");
    return "mfaRequired" in r ? r : { ...r, emailLinked: !!input.email && identity.email === input.email };
  });

  // ── patients: phone OTP ──
  app.post("/patient/otp/request", { config: { care: "open", rateLimit: { max: 60, timeWindow: "10 minutes" } } }, async (req, reply) => {
    const { phone } = otpRequestInput.parse(req.body);
    await limitCodeRequests(db, "otp", phone, req.ip);
    const code = generateOtp();
    const challenge = await db.otpChallenge.create({ data: { phone, codeHash: hashOtp(phone, code, secret), expiresAt: new Date(Date.now() + 5 * 60_000) } });
    try {
      await provider.send({ to: toE164India(phone), body: render("OTP", "en", { code }), channel: "SMS", template: "OTP", vars: { code }, language: "en", reference: challenge.id });
    } catch (e) {
      req.log.error({ err: e }, "OTP delivery failed");
      await db.otpChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date() } }); // the code can never be used
      return reply.code(502).send({ error: "We could not send the code. Please try again." });
    }
    return { sent: true, ...(devCodes ? { devCode: code } : {}) };
  });

  // Shows the number is theirs, for the patient app only: this token never opens anything a hospital's staff can see, even on the same account.
  app.post("/patient/otp/verify", { config: { care: "open", rateLimit: shiftChange } }, async (req, reply) => {
    const { phone, code } = otpVerifyInput.parse(req.body);
    // What the phone calls itself, so the person recognises it in the list of phones they are signed in on. Shown to nobody else.
    const device = z.object({ device: z.string().trim().max(60).regex(/^[\w .,()+/-]*$/).optional().catch(undefined) }).parse(req.body).device;
    if (!(await consumeOtp(db, secret, phone, code))) return reply.code(401).send({ error: "Wrong or expired code" });
    const identity = await db.identity.upsert({ where: { phone }, update: {}, create: { phone } });
    const { sid } = await startSession(req, { identityId: identity.id, kind: "patient", client: "mobile", device: device ? `Swasthya app on ${device}` : undefined });
    const token = app.jwt.sign({ kind: "patient", sub: identity.id, sid }, { expiresIn: "30d" });
    return { token, identity: { id: identity.id, phone: identity.phone, name: identity.fullName } };
  });
  // ── patients: Google, for someone who has already proved their mobile number and linked it. A record is never opened by an email address alone. ──
  const googleInput = z.object({ idToken: z.string().min(20).max(4000), device: z.string().trim().max(60).regex(/^[\w .,()+/-]*$/).optional().catch(undefined) });
  app.post("/patient/google", { config: { care: "open", rateLimit: shiftChange } }, async (req, reply) => {
    const { idToken, device } = googleInput.parse(req.body);
    const identity = await db.identity.findUnique({ where: { googleSub: await googleSubject(idToken) } });
    if (!identity || identity.closedAt) return reply.code(404).send({ error: "Sign in with your mobile number once, then connect Google under your profile.", code: "NOT_LINKED" });
    const { sid } = await startSession(req, { identityId: identity.id, kind: "patient", client: "mobile", device: device ? `Swasthya app on ${device}` : undefined });
    const token = app.jwt.sign({ kind: "patient", sub: identity.id, sid }, { expiresIn: "30d" });
    return { token, identity: { id: identity.id, phone: identity.phone, name: identity.fullName } };
  });
  app.put("/patient/google", { config: { care: "account", rateLimit: shiftChange }, preHandler: patientGuard }, async (req) => {
    const { idToken } = googleInput.parse(req.body);
    const sub = await googleSubject(idToken), id = patient(req).sub;
    if (await db.identity.count({ where: { googleSub: sub, NOT: { id } } })) throw httpError(409, "This Google account is connected to another mobile number.", { code: "GOOGLE_TAKEN" });
    await db.identity.update({ where: { id }, data: { googleSub: sub } });
    return { linked: true };
  });
  app.delete("/patient/google", { config: { care: "account" }, preHandler: patientGuard }, async (req) => {
    await db.identity.update({ where: { id: patient(req).sub }, data: { googleSub: null } });
    return { linked: false };
  });
  app.post("/patient/sign-out", { config: { care: "open" } }, async (req, reply) => {
    const user = await authenticate(req);
    if (user && user.kind !== "patient") return reply.code(403).send({ error: "Forbidden" });
    if (user?.kind === "patient") await endSessions(db, { id: user.sid }, "signed_out");
    return { ok: true };
  });
}
