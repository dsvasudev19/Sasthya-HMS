import type { FastifyReply, FastifyRequest } from "fastify";
import { can, deniedBy, type PatientClaims, type Permission, type PlatformClaims, type StaffClaims } from "@hms/auth";
import { buildAccess, istParts, refusal } from "./authz";
import { enrolled, mfaBlocked } from "./security";
import { authenticate } from "./session";

/** 401 with the reason, so the app can tell "sign in again, you were away" from "your access changed". */
export const refuse = (req: FastifyRequest, reply: FastifyReply) => reply.code(401).send({ error: req.refusal === "SESSION_IDLE" ? "You were signed out because the screen was left unused" : "Unauthorized", ...(req.refusal ? { code: req.refusal } : {}) });
const PASSWORD_FIRST = { error: "Choose your own password to continue.", code: "PASSWORD_CHANGE_REQUIRED" };

export type StaffGuard = ((req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) & { needs: Permission[] };

/**
 * Staff routes: verifies the token and the session behind it, resolves what the caller's roles currently allow (so role edits take effect within
 * seconds), checks the permission, then lets the hospital's policies veto it. The hospital and branch always come from the token and
 * the signed-in user's allowed branches, never from the request body.
 * Several permissions mean any one of them is enough. None (`staffGuard()`) is for what everyone on the staff may do for themselves.
 */
export const staffGuard = (...needs: Permission[]): StaffGuard => Object.assign(async (req: FastifyRequest, reply: FastifyReply) => {
  const user = await authenticate(req);
  if (!user) return refuse(req, reply);
  if (user.kind !== "staff") return reply.code(403).send({ error: "Forbidden" });
  const me = req.routeOptions.url === "/me";
  if (!me && req.sessionState!.mustChangePassword) return reply.code(403).send(PASSWORD_FIRST);
  // An organization can insist on two-step sign-in. Until someone has set it up, the only thing they can do is read who they are and set it up.
  if (!me && (await mfaBlocked(user.tid, user.sub))) return reply.code(403).send({ error: "Your organization requires two-step sign-in. Set it up to continue.", code: "MFA_SETUP_REQUIRED" });
  const header = req.headers["x-branch-id"];
  const access = await buildAccess(user, typeof header === "string" ? header : undefined);
  req.access = access;
  if (needs.length === 0) return;
  const held = needs.filter((p) => can(access.permissions, p));
  if (held.length === 0) return reply.code(403).send(await refusal(req, needs));
  const attrs = { ...istParts(), branchCode: access.branchCode, userId: user.sub };
  const denied = held.map((permission) => deniedBy(access.policies, { permission, roles: access.roles, attrs }));
  if (denied.every(Boolean)) return reply.code(403).send({ error: denied[0]!.message, code: "POLICY", policy: denied[0]!.name });
}, { needs });

/** Patient app routes. */
export const patientGuard = async (req: FastifyRequest, reply: FastifyReply) => {
  const user = await authenticate(req);
  if (!user) return refuse(req, reply);
  if (user.kind !== "patient") return reply.code(403).send({ error: "Forbidden" });
};

/** Platform operators (our own staff). They reach every hospital, so their own password and a second step come before anything else. */
export const platformGuard = async (req: FastifyRequest, reply: FastifyReply) => {
  const user = await authenticate(req);
  if (!user) return refuse(req, reply);
  if (user.kind !== "platform") return reply.code(403).send({ error: "Forbidden" });
  if (req.server.operatorSecondStep) {
    if (req.sessionState!.mustChangePassword) return reply.code(403).send(PASSWORD_FIRST);
    if (!(await enrolled(user.sub))) return reply.code(403).send({ error: "Set up two-step sign-in to continue.", code: "MFA_SETUP_REQUIRED" });
  }
};

/** Anyone signed in to a hospital or the operator console, whatever their role: for managing their own sign-in. */
export const accountGuard = async (req: FastifyRequest, reply: FastifyReply) => {
  const user = await authenticate(req);
  if (!user) return refuse(req, reply);
  if (user.kind === "patient" || (user.kind as string) === "mfa") return reply.code(403).send({ error: "Forbidden" });
};

export const staff = (req: FastifyRequest) => req.user as StaffClaims;
export const platformUser = (req: FastifyRequest) => req.user as PlatformClaims;
export const patient = (req: FastifyRequest) => req.user as PatientClaims;

const DAY = 24 * 3600_000;
/** Day boundaries use the Indian time zone, the default for every tenant. */
export const startOfDay = (date: string) => new Date(`${date}T00:00:00+05:30`);
export const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
/** The year on a number issued now. The server's own clock may be in another zone, which matters for the first hours of 1 January. */
export const istYear = () => Number(todayIst().slice(0, 4));
export const dayRange = (date: string) => {
  const from = startOfDay(date);
  return { from, to: new Date(from.getTime() + DAY) };
};
