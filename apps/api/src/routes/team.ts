import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Role } from "@hms/auth";
import { effectivePlan, seatLimit } from "@hms/billing-core";
import { staffBranchesInput, teamAddInput, teamRolesInput, teamUpdateInput } from "@hms/contracts";
import { withTenant, type Prisma } from "@hms/db";
import type { AuthDeps } from "../authCodes";
import { clearAuthzCache, hasPermission } from "../authz";
import { staff, staffGuard, todayIst } from "../guards";
import { tenantInfo } from "../gates";
import { cancelInvitesBy, coversRoles, createInvite, inviteView, renewInvite, seats } from "../invites";
import { belongsOnlyTo, startReset } from "../resets";
import { clearSessionCache, endSessions } from "../session";
import { limit, RULES, throttleKey } from "../throttle";
import { logAccess } from "./access";
import { pageOf, pageParams, searchParam } from "../paging";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });

export default async function teamRoutes(app: FastifyInstance, d: AuthDeps) {
  const { db } = d;
  /** A role can be handed out only by someone who already holds every permission it grants (the owner holds all). */
  const mayGrant = (req: Parameters<typeof staff>[0], tenantId: string, keys: Role[]): Promise<boolean> => coversRoles(db, req.access!.permissions, tenantId, keys);

  /** Someone who does not work in every branch can open only their own branches to others, so nobody widens their own reach this way. */
  const mayOpenBranches = (req: Parameters<typeof staff>[0], ids: string[]) => {
    const mine = new Set(req.access!.allowed.map((b) => b.id));
    if (!hasPermission(req, "branches:all") && ids.some((id) => !mine.has(id))) throw httpError(403, "You can give access only to branches you work in yourself");
  };

  const list = async (tenantId: string, ids?: string[]) => {
    const rows = await db.tenantMembership.findMany({ where: { tenantId, ...(ids ? { identityId: { in: ids } } : {}) }, include: { identity: true }, orderBy: { createdAt: "asc" } });
    const branches = await db.staffBranch.findMany({ where: { tenantId } });
    const seen = new Map((await db.session.groupBy({ by: ["identityId"], where: { tenantId, identityId: { in: rows.map((m) => m.identityId) } }, _max: { lastActiveAt: true } })).map((x) => [x.identityId, x._max.lastActiveAt]));
    const month = new Date(Date.now() - 30 * 86_400_000);
    const by = new Map<string, { identityId: string; name: string | null; email: string | null; phone: string | null; roles: Role[]; branchIds: string[]; mustChangePassword: boolean; paused: boolean; lastSignIn: Date | null; idle: boolean }>();
    for (const m of rows) {
      const e = by.get(m.identityId) ?? { identityId: m.identityId, name: m.displayName ?? m.identity.fullName, email: m.identity.email, phone: m.identity.phone, roles: [], branchIds: branches.filter((b) => b.identityId === m.identityId).map((b) => b.branchId), mustChangePassword: m.identity.mustChangePassword, paused: !!m.pausedAt, lastSignIn: seen.get(m.identityId) ?? null, idle: m.createdAt < month && (seen.get(m.identityId) ?? m.createdAt) < month };
      e.roles.push(m.role as Role);
      by.set(m.identityId, e);
    }
    return [...by.values()];
  };

  /** One page of staff: who matches is worked out by the database, one person however many roles they hold. */
  const pageOfStaff = async (tenantId: string, f: { page?: number; pageSize: number; q?: string; role?: string; state?: "on" | "paused" | "idle" }) => {
    const month = new Date(Date.now() - 30 * 86_400_000);
    const unused: Prisma.TenantMembershipWhereInput[] = [{ pausedAt: null, createdAt: { lt: month } }, { identity: { sessions: { none: { tenantId, lastActiveAt: { gte: month } } } } }];
    // A person matches when any of their role rows does, so each condition is asked about the person, not the row.
    const has = (w: Prisma.TenantMembershipWhereInput): Prisma.TenantMembershipWhereInput => ({ identity: { memberships: { some: { tenantId, ...w } } } });
    const and: Prisma.TenantMembershipWhereInput[] = [];
    if (f.q) {
      const like = { contains: f.q, mode: "insensitive" as const };
      const named = (await db.tenantRole.findMany({ where: { tenantId, name: like }, select: { key: true } })).map((r) => r.key);
      and.push({ OR: [has({ displayName: like }), has({ displayName: null, identity: { fullName: like } }), { identity: { email: like } }, { identity: { phone: like } }, has({ role: { in: named } })] });
    }
    if (f.role) and.push(has({ role: f.role }));
    if (f.state === "on") and.push({ pausedAt: null });
    if (f.state === "paused") and.push({ pausedAt: { not: null } });
    if (f.state === "idle") and.push(...unused);
    const by = ["identityId"] as ["identityId"], where = { tenantId, AND: and };
    const [found, all, idle] = await Promise.all([
      db.tenantMembership.groupBy({ by, where, _min: { createdAt: true }, orderBy: [{ _min: { createdAt: "asc" } }, { identityId: "asc" }], ...pageOf(f) }),
      db.tenantMembership.groupBy({ by, where }),
      db.tenantMembership.groupBy({ by, where: { tenantId, AND: unused } }),
    ]);
    const ids = found.map((x) => x.identityId), members = await list(tenantId, ids);
    return { rows: ids.flatMap((id) => members.filter((m) => m.identityId === id)), total: all.length, idle: idle.length };
  };

  app.get("/team", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const f = z.object({ ...pageParams, q: searchParam, role: z.string().max(40).optional(), state: z.enum(["on", "paused", "idle"]).optional() }).parse(req.query);
    const [found, invites, seat] = await Promise.all([f.page ? pageOfStaff(tenantId, f) : list(tenantId), db.staffInvite.findMany({ where: { tenantId, acceptedAt: null, revokedAt: null, createdAt: { gt: new Date(Date.now() - 60 * 86_400_000) } }, orderBy: { createdAt: "desc" } }), seats(db, tenantId)]);
    const rest = { invites: invites.map(inviteView), seats: seat, messaging: d.live };
    // `seats.members` is everyone with a sign-in here, whatever the search shows.
    return Array.isArray(found) ? { members: found, ...rest } : { ...found, ...rest };
  });

  // Asks someone to join. They become staff only when they accept, with their own password. The answer never says whether they already use Swasthya.
  app.post("/team", { config: { care: "normal" }, preHandler: staffGuard("team:manage") }, async (req, reply) => {
    const { oneTimePassword, ...input } = teamAddInput.parse(req.body);
    const tenantId = staff(req).tid;
    if (!(await mayGrant(req, tenantId, input.roles))) throw httpError(403, "You cannot give a role that grants more than you have");
    mayOpenBranches(req, input.branchIds ?? []);
    await limit(db, throttleKey("invites", tenantId), RULES.invites, "Too many invitations in an hour");
    const r = await createInvite(d, { tenantId, ...input, invitedBy: staff(req).sub, withPassword: oneTimePassword });
    await logAccess(db, tenantId, staff(req).sub, "access.invite.create", r.invite.id, { name: input.fullName, roles: input.roles, branchIds: input.branchIds ?? [], ...(r.temporaryPassword ? { oneTimePassword: true } : {}) });
    return reply.code(201).send(r);
  });

  const pending = async (req: Parameters<typeof staff>[0]) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const i = await db.staffInvite.findFirst({ where: { id, tenantId, acceptedAt: null, revokedAt: null } });
    if (!i) throw httpError(404, "This invitation has already been used or cancelled");
    if (!(await mayGrant(req, tenantId, i.roles))) throw httpError(403, "You cannot manage an invitation that grants more than you have");
    return i;
  };
  app.post("/team/invites/:id/renew", { config: { care: "normal" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { oneTimePassword } = z.object({ oneTimePassword: z.boolean().default(false) }).parse(req.body ?? {});
    const i = await pending(req);
    await limit(db, throttleKey("invites", i.tenantId), RULES.invites, "Too many invitations in an hour");
    const r = await renewInvite(d, i, oneTimePassword);
    await logAccess(db, i.tenantId, staff(req).sub, "access.invite.renew", i.id, { name: i.fullName });
    return r;
  });
  app.delete("/team/invites/:id", { config: { care: "account" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const i = await pending(req);
    await db.staffInvite.updateMany({ where: { id: i.id, acceptedAt: null }, data: { revokedAt: new Date() } });
    await logAccess(db, i.tenantId, staff(req).sub, "access.invite.cancel", i.id, { name: i.fullName });
    return { cancelled: true };
  });

  /** Two owners taking each other off at the same moment take turns, so one of them always stays. */
  const lastOwnerGuard = async (tx: Prisma.TransactionClient, tenantId: string, identityId: string) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`owners:${tenantId}`}, 0))`;
    const owners = await tx.tenantMembership.findMany({ where: { tenantId, role: "OWNER", pausedAt: null } });
    if (owners.length === 1 && owners[0]!.identityId === identityId) throw httpError(409, "A hospital needs at least one owner");
  };

  app.put("/team/:id/roles", { config: { care: "normal" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { roles } = teamRolesInput.parse(req.body);
    const tenantId = staff(req).tid;
    const rows = await db.tenantMembership.findMany({ where: { tenantId, identityId: id } });
    const current = rows.map((m) => m.role as Role);
    if (current.length === 0) throw httpError(404, "Staff member not found");
    const changed = [...roles.filter((r) => !current.includes(r)), ...current.filter((r) => !roles.includes(r))];
    if (!(await mayGrant(req, tenantId, changed))) throw httpError(403, "You cannot change roles that grant more than you have");
    await db.$transaction(async (tx) => {
      if (current.includes("OWNER") && !roles.includes("OWNER")) await lastOwnerGuard(tx, tenantId, id);
      await tx.tenantMembership.deleteMany({ where: { tenantId, identityId: id, role: { notIn: roles } } });
      await tx.tenantMembership.createMany({ data: roles.filter((r) => !current.includes(r)).map((role) => ({ tenantId, identityId: id, role, displayName: rows[0]!.displayName, pausedAt: rows[0]!.pausedAt })), skipDuplicates: true });
    });
    clearAuthzCache(tenantId);
    clearSessionCache(); // their next request is refused, and the app renews itself with the new roles without signing them out
    await logAccess(db, tenantId, staff(req).sub, "access.team.roles", id, { before: current, after: roles });
    return { identityId: id, roles };
  });

  app.delete("/team/:id", { config: { care: "account" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    if (id === staff(req).sub) throw httpError(409, "You cannot remove yourself");
    const current = (await db.tenantMembership.findMany({ where: { tenantId, identityId: id } })).map((m) => m.role as Role);
    if (current.length === 0) throw httpError(404, "Staff member not found");
    if (!(await mayGrant(req, tenantId, current))) throw httpError(403, "You cannot remove someone with more access than you have");
    await db.$transaction(async (tx) => { await lastOwnerGuard(tx, tenantId, id); await tx.tenantMembership.deleteMany({ where: { tenantId, identityId: id } }); });
    await db.staffBranch.deleteMany({ where: { tenantId, identityId: id } });
    await db.passwordReset.updateMany({ where: { identityId: id, tenantId, usedAt: null }, data: { usedAt: new Date() } });
    await cancelInvitesBy(db, tenantId, id);
    clearAuthzCache(tenantId);
    await endSessions(db, { identityId: id, tenantId }, "removed"); // only here: their work at another hospital goes on
    await logAccess(db, tenantId, staff(req).sub, "access.team.remove", id, { roles: current });
    return { removed: true };
  });

  // Which branches a staff member can work in. Staff whose role has "work in every branch" are not limited by this.
  app.put("/team/:id/branches", { config: { care: "normal" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { branchIds } = staffBranchesInput.parse(req.body);
    const tenantId = staff(req).tid;
    if ((await db.tenantMembership.count({ where: { tenantId, identityId: id } })) === 0) throw httpError(404, "Staff member not found");
    const valid = await withTenant(db, tenantId, (tx) => tx.branch.findMany({ where: { id: { in: branchIds }, active: true }, select: { id: true } }));
    if (valid.length !== new Set(branchIds).size) throw httpError(404, "Branch not found");
    const had = (await db.staffBranch.findMany({ where: { tenantId, identityId: id }, select: { branchId: true } })).map((b) => b.branchId);
    // No branch at all means the main one, so that is what somebody is given who loses the last.
    const main = await withTenant(db, tenantId, (tx) => tx.branch.findFirst({ where: { isMain: true }, select: { id: true } })), meant = (ids: string[]) => (ids.length || !main ? ids : [main.id]);
    const was = meant(had), will = meant(branchIds);
    mayOpenBranches(req, [...will.filter((b) => !was.includes(b)), ...was.filter((b) => !will.includes(b))]);
    await db.$transaction([
      db.staffBranch.deleteMany({ where: { tenantId, identityId: id } }),
      db.staffBranch.createMany({ data: valid.map((b) => ({ tenantId, identityId: id, branchId: b.id })) }),
    ]);
    clearAuthzCache(tenantId);
    await logAccess(db, tenantId, staff(req).sub, "access.team.branches", id, { branchIds: valid.map((b) => b.id) });
    return { identityId: id, branchIds: valid.map((b) => b.id) };
  });

  // Pausing keeps the person on the list, with their roles, but lets them do nothing until it is lifted. For long leave or while something is looked into.
  app.put("/team/:id/paused", { config: { care: "account" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { paused, reason } = z.object({ paused: z.boolean(), reason: z.string().trim().min(3).max(200).optional() }).refine((x) => !x.paused || !!x.reason, { message: "Say why" }).parse(req.body);
    const tenantId = staff(req).tid;
    if (id === staff(req).sub) throw httpError(409, "You cannot pause your own access");
    const roles = (await db.tenantMembership.findMany({ where: { tenantId, identityId: id } })).map((m) => m.role as Role);
    if (roles.length === 0) throw httpError(404, "Staff member not found");
    if (!(await mayGrant(req, tenantId, roles))) throw httpError(403, "You cannot pause someone with more access than you have");
    await db.$transaction(async (tx) => { if (paused) await lastOwnerGuard(tx, tenantId, id); await tx.tenantMembership.updateMany({ where: { tenantId, identityId: id }, data: { pausedAt: paused ? new Date() : null } }); });
    clearAuthzCache(tenantId);
    if (paused) { await cancelInvitesBy(db, tenantId, id); await endSessions(db, { identityId: id, tenantId }, "paused"); }
    await logAccess(db, tenantId, staff(req).sub, paused ? "access.team.pause" : "access.team.resume", id, { reason: reason ?? null });
    return { paused };
  });

  // Starts a reset for a person whose account is only this hospital's. The answer is a link that works once; no password is ever shown.
  app.post("/team/:id/reset-password", { config: { care: "account" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    if (id === staff(req).sub) throw httpError(409, "Change your own password under Security");
    const roles = (await db.tenantMembership.findMany({ where: { tenantId, identityId: id } })).map((m) => m.role as Role);
    if (roles.length === 0) throw httpError(404, "Staff member not found");
    if (!(await mayGrant(req, tenantId, roles))) throw httpError(403, "You cannot reset someone with more access than you have");
    await limit(db, throttleKey("resets", tenantId), RULES.invites, "Too many resets in an hour");
    const r = await startReset(d, { identityId: id, tenantId, by: staff(req).sub });
    await logAccess(db, tenantId, staff(req).sub, "access.team.reset_password", id, { expiresAt: r.expiresAt });
    return r;
  });

  // A hospital decides what it calls someone. How they sign in is theirs alone to change, from their own Security page.
  app.patch("/team/:id", { config: { care: "normal" }, preHandler: staffGuard("team:manage") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = teamUpdateInput.parse(req.body);
    const tenantId = staff(req).tid;
    const rows = await db.tenantMembership.findMany({ where: { tenantId, identityId: id }, include: { identity: true } });
    if (rows.length === 0) throw httpError(404, "Staff member not found");
    const who = rows[0]!.identity;
    if ((input.email !== undefined && input.email !== who.email) || (input.phone !== undefined && input.phone !== who.phone)) throw httpError(403, "Only the person can change the email or mobile number they sign in with, from their own Security page", { code: "OWN_CONTACT_ONLY" });
    if (!(await mayGrant(req, tenantId, rows.map((m) => m.role)))) throw httpError(403, "You cannot edit someone with more access than you have");
    const before = rows[0]!.displayName ?? who.fullName;
    if (input.fullName && input.fullName !== before) {
      // When this hospital is all their account opens, the name on the account is corrected too, so every printout agrees.
      const own = await belongsOnlyTo(db, id, tenantId);
      if (own) await db.identity.update({ where: { id }, data: { fullName: input.fullName } });
      await db.tenantMembership.updateMany({ where: { tenantId, identityId: id }, data: { displayName: own || input.fullName === who.fullName ? null : input.fullName } });
      clearAuthzCache(tenantId);
      await logAccess(db, tenantId, staff(req).sub, "access.team.update", id, { before, after: input.fullName });
    }
    return { id, fullName: input.fullName ?? before, email: who.email, phone: who.phone };
  });

  app.get("/team/stats", { preHandler: staffGuard("team:manage") }, async (req) => {
    const tenantId = staff(req).tid;
    const t = await tenantInfo(db, tenantId);
    const members = await list(tenantId);
    const today = new Date(`${todayIst()}T00:00:00Z`);

    const [punchedInCount, shiftsTodayCount, onLeaveCount] = await withTenant(db, tenantId, async (tx) => {
      const [punched, shifts, leaves] = await Promise.all([
        tx.attendance.count({ where: { date: today, checkOutAt: null } }),
        tx.shift.count({ where: { date: today } }),
        tx.leaveRequest.count({ where: { status: "APPROVED", fromDate: { lte: today }, toDate: { gte: today } } }),
      ]);
      return [punched, shifts, leaves];
    });

    const rolesMap: Record<string, number> = {};
    for (const m of members) {
      for (const r of m.roles) {
        rolesMap[r] = (rolesMap[r] ?? 0) + 1;
      }
    }

    return {
      totalStaff: members.length,
      seatsLimit: seatLimit(effectivePlan(t), t.maxSeats),
      onDutyNow: punchedInCount,
      shiftsToday: shiftsTodayCount,
      onLeaveToday: onLeaveCount,
      byRole: rolesMap,
    };
  });
}
