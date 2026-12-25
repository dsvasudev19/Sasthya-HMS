import { randomBytes } from "node:crypto";
import { can, expandPermissions, hashPassword, hashToken, passwordProblem, temporaryPassword, verifyPassword } from "@hms/auth";
import { effectivePlan, seatLimit } from "@hms/billing-core";
import { withTenant, type Identity, type PrismaClient, type StaffInvite, type TenantTx } from "@hms/db";
import { mask, reachable, sendAccount, sendCode, takeCode, type AuthDeps, type Channel, type Contact } from "./authCodes";
import { clearAuthzCache } from "./authz";
import { tenantInfo } from "./gates";
import { httpError } from "./util";

export const INVITE_DAYS = 7;
const DAY = 86_400_000;
const webUrl = () => (process.env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "");
/** The secret sits after the #, which browsers never send to a server, so it stays out of access logs and referrers. */
export const inviteLink = (token: string) => `${webUrl()}/join#${token}`;
export const resetLink = (token: string) => `${webUrl()}/reset#${token}`;
export const newLinkToken = () => { const token = randomBytes(32).toString("base64url"); return { token, hash: hashToken(token) }; };

export const contactWhere = (c: Contact) => ({ OR: [...(c.email ? [{ email: c.email }] : []), ...(c.phone ? [{ phone: c.phone }] : [])] });
const open = () => ({ acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } });

/** A role can be handed out, taken away or managed only by someone who already holds every permission it grants (the owner holds all). */
export async function coversRoles(db: PrismaClient, held: Set<string>, tenantId: string, keys: string[]): Promise<boolean> {
  const roles = await db.tenantRole.findMany({ where: { tenantId, key: { in: keys } } });
  if (roles.length !== new Set(keys).size) throw httpError(400, "One of those roles does not exist");
  return roles.every((r) => [...expandPermissions(r.permissions)].every((p) => can(held, p)));
}

/** Staff accounts in use: the people here, and the ones who have been asked and have not answered yet. */
export async function seats(db: PrismaClient, tenantId: string) {
  const [members, invited, t] = await Promise.all([
    db.tenantMembership.findMany({ where: { tenantId }, distinct: ["identityId"], select: { identityId: true } }),
    db.staffInvite.count({ where: { tenantId, ...open() } }),
    tenantInfo(db, tenantId),
  ]);
  return { members: members.length, invited, used: members.length + invited, limit: seatLimit(effectivePlan(t), t.maxSeats) };
}
const noSeat = (limit: number) => Object.assign(httpError(402, `Your plan allows ${limit} staff accounts. Upgrade to add more.`), { extra: { code: "UPGRADE", feature: "seats" } });

export const inviteView = (i: StaffInvite) => ({ id: i.id, name: i.fullName, email: i.email, phone: i.phone, roles: i.roles, branchIds: i.branchIds, invitedAt: i.createdAt, expiresAt: i.expiresAt, expired: i.expiresAt <= new Date() });

export interface InviteInput { tenantId: string; fullName: string; email?: string; phone?: string; roles: string[]; branchIds?: string[]; invitedBy: string; byOperator?: boolean; withPassword?: boolean }

/**
 * Asks someone to join. Nothing here looks at whether that person already has an account anywhere: the answer is the same either way,
 * and they find out for themselves when they open the link.
 */
export async function createInvite(d: AuthDeps, i: InviteInput) {
  const { db } = d;
  if (i.branchIds?.length) {
    const valid = await withTenant(db, i.tenantId, (tx) => tx.branch.count({ where: { id: { in: i.branchIds }, active: true } }));
    if (valid !== new Set(i.branchIds).size) throw httpError(404, "Branch not found");
  }
  // The hospital already sees its own staff list, so saying this gives nothing away.
  if (await db.tenantMembership.findFirst({ where: { tenantId: i.tenantId, identity: contactWhere(i) } })) throw httpError(409, "This person is already on your staff. Change their roles in the staff list");
  const again = await db.staffInvite.findMany({ where: { tenantId: i.tenantId, ...contactWhere(i), ...open() }, select: { id: true, roles: true } });
  const s = await seats(db, i.tenantId);
  if (!i.byOperator && s.used - again.length >= s.limit) throw noSeat(s.limit);

  // Without messages the person cannot be sent anything, so the hospital can hand over a one-time password instead of a link.
  // It is part of the invitation, not of an account: it opens nothing if they already have one.
  const password = i.withPassword && !d.live ? temporaryPassword() : undefined;
  const { token, hash } = newLinkToken();
  const [, invite] = await db.$transaction([
    db.staffInvite.updateMany({ where: { id: { in: again.map((a) => a.id) } }, data: { revokedAt: new Date() } }), // asking again replaces the earlier link
    db.staffInvite.create({ data: { tenantId: i.tenantId, email: i.email, phone: i.phone, fullName: i.fullName, roles: [...new Set(i.roles)], branchIds: i.branchIds ?? [], tokenHash: hash, passwordHash: password ? await hashPassword(password) : null, invitedBy: i.invitedBy, byOperator: i.byOperator ?? false, expiresAt: new Date(Date.now() + INVITE_DAYS * DAY) } }),
  ]);
  return { invite: inviteView(invite), link: inviteLink(token), temporaryPassword: password, delivery: await deliver(d, invite, token) };
}

async function deliver(d: AuthDeps, i: StaffInvite, token: string): Promise<{ sent: boolean; to: string[] }> {
  const t = await d.db.tenant.findUniqueOrThrow({ where: { id: i.tenantId }, select: { name: true } });
  const to: string[] = [];
  for (const c of reachable(d, i)) {
    try { await sendAccount(d, c.channel, c.value, "INVITE", { hospital: t.name, link: inviteLink(token) }); to.push(mask(c.channel, c.value)); } catch { /* the link on screen still works */ }
  }
  return { sent: to.length > 0, to };
}

/** A new link for an invitation that was lost or ran out. The old link stops working. */
export async function renewInvite(d: AuthDeps, i: StaffInvite, withPassword = false) {
  const { token, hash } = newLinkToken();
  const password = withPassword && !d.live ? temporaryPassword() : undefined;
  if (i.expiresAt <= new Date() && !i.byOperator) { const s = await seats(d.db, i.tenantId); if (s.used >= s.limit) throw noSeat(s.limit); }
  const r = await d.db.staffInvite.updateMany({ where: { id: i.id, acceptedAt: null, revokedAt: null }, data: { tokenHash: hash, passwordHash: password ? await hashPassword(password) : null, expiresAt: new Date(Date.now() + INVITE_DAYS * DAY) } });
  if (r.count === 0) throw httpError(409, "This invitation has already been used or cancelled");
  const fresh = await d.db.staffInvite.findUniqueOrThrow({ where: { id: i.id } });
  return { invite: inviteView(fresh), link: inviteLink(token), temporaryPassword: password, delivery: await deliver(d, fresh, token) };
}

const HAS_ACCOUNT = "There is already a Swasthya account for this mobile number or email. Sign in with your own password to accept. If you do not remember it, use Forgot password first.";
const GONE = "This invitation has been used, cancelled or has run out. Ask the hospital to send a new one.";
export async function openInvite(db: PrismaClient, token: string) {
  const i = await db.staffInvite.findUnique({ where: { tokenHash: hashToken(token) }, include: { tenant: { select: { id: true, name: true, status: true } } } });
  if (!i || i.acceptedAt || i.revokedAt || i.expiresAt <= new Date() || i.tenant.status === "CLOSED") throw httpError(410, GONE, { code: "INVITE_GONE" });
  return i;
}
export async function openInviteById(db: PrismaClient, id: string): Promise<StaffInvite> {
  const i = await db.staffInvite.findFirst({ where: { id, ...open() } });
  if (!i) throw httpError(410, GONE, { code: "INVITE_GONE" });
  return i;
}
type OpenInvite = Awaited<ReturnType<typeof openInvite>>;

/**
 * Marks the invitation used and adds the person, together or not at all. Two people pressing accept at once: one of them joins.
 * `who` finds or creates the person inside the same transaction, so a refused invitation never leaves a half-made account behind.
 */
export async function acceptInvite(db: PrismaClient, i: Pick<StaffInvite, "id" | "tenantId" | "roles" | "branchIds" | "fullName" | "byOperator">, who: (tx: TenantTx) => Promise<Identity>): Promise<Identity> {
  const t = await tenantInfo(db, i.tenantId);
  const limit = seatLimit(effectivePlan(t), t.maxSeats);
  const branches = i.branchIds.length ? await withTenant(db, i.tenantId, (tx) => tx.branch.findMany({ where: { id: { in: i.branchIds }, active: true }, select: { id: true } })) : [];
  const person = await db.$transaction(async (tx) => {
    // One at a time per hospital, so the last free account cannot be taken twice.
    await tx.$queryRaw`SELECT id FROM platform.tenants WHERE id = ${i.tenantId}::uuid FOR UPDATE`;
    if (!(await tx.staffInvite.count({ where: { id: i.id, ...open() } }))) throw httpError(410, GONE, { code: "INVITE_GONE" });
    const p = await who(tx);
    const used = await tx.staffInvite.updateMany({ where: { id: i.id, ...open() }, data: { acceptedAt: new Date(), acceptedBy: p.id, passwordHash: null } });
    if (used.count === 0) throw httpError(410, GONE, { code: "INVITE_GONE" });
    const here = await tx.tenantMembership.findMany({ where: { tenantId: i.tenantId }, select: { identityId: true, pausedAt: true } });
    const known = new Set(here.map((m) => m.identityId));
    if (here.some((m) => m.identityId === p.id && m.pausedAt)) throw httpError(409, "This hospital has paused your access. Speak to its admin.");
    if (!known.has(p.id) && !i.byOperator && known.size >= limit) throw httpError(409, "This hospital has no free staff account. Ask the person who invited you to make room.");
    const roles = await tx.tenantRole.findMany({ where: { tenantId: i.tenantId, key: { in: i.roles } }, select: { key: true } });
    if (roles.length !== i.roles.length) throw httpError(409, "The role in this invitation no longer exists. Ask the hospital to send a new one.");
    await tx.tenantMembership.createMany({ data: i.roles.map((role) => ({ tenantId: i.tenantId, identityId: p.id, role, displayName: p.fullName === i.fullName ? null : i.fullName })), skipDuplicates: true });
    if (branches.length) await tx.staffBranch.createMany({ data: branches.map((b) => ({ tenantId: i.tenantId, identityId: p.id, branchId: b.id })), skipDuplicates: true });
    return p;
  }).catch((e: { code?: string }) => { throw e.code === "P2002" ? httpError(409, HAS_ACCOUNT, { code: "SIGN_IN_TO_ACCEPT" }) : e; });
  clearAuthzCache(i.tenantId);
  await withTenant(db, i.tenantId, (tx) => tx.auditLog.create({ data: { tenantId: i.tenantId, actorIdentityId: person.id, action: "access.invite.accept", entity: "access", entityId: i.id, meta: { roles: i.roles } } }));
  return person;
}

/** What the person holding the link sees before saying who they are. It never says whether an account exists. */
export async function invitePage(d: AuthDeps, token: string) {
  const i = await openInvite(d.db, token);
  const roles = await d.db.tenantRole.findMany({ where: { tenantId: i.tenantId, key: { in: i.roles } }, select: { name: true } });
  return { hospital: i.tenant.name, name: i.fullName, roles: roles.map((r) => r.name), expiresAt: i.expiresAt, contacts: [...(i.phone ? [mask("PHONE", i.phone)] : []), ...(i.email ? [mask("EMAIL", i.email)] : [])], codeTo: reachable(d, i).map((c) => ({ channel: c.channel, to: mask(c.channel, c.value) })) };
}

export async function inviteCode(d: AuthDeps, token: string, channel: Channel) {
  const i = await openInvite(d.db, token);
  const c = reachable(d, i).find((x) => x.channel === channel);
  if (!c) throw httpError(409, "We cannot send a code there");
  return { value: c.value, send: () => sendCode(d, { purpose: "INVITE", channel: c.channel, value: c.value }) };
}


/**
 * Accepting as someone new: the person chooses their own password. Where messages work they first type a code sent to the invited number or email,
 * so only its holder can open an account on it or learn that one exists. The link alone never touches an existing account.
 */
export async function acceptAsNew(d: AuthDeps, token: string, input: { password: string; fullName?: string; channel?: Channel; code?: string }): Promise<{ invite: OpenInvite; identity: Identity }> {
  const { db } = d;
  const i = await openInvite(db, token);
  const ways = reachable(d, i);
  const fullName = input.fullName ?? i.fullName;
  const problem = passwordProblem(input.password, [i.phone, i.email, fullName]);
  if (problem) throw httpError(400, problem);
  let contact: Contact = { phone: i.phone, email: i.email };
  let proven = false;
  if (ways.length > 0) {
    const way = ways.find((w) => w.channel === (input.channel ?? ways[0]!.channel));
    if (!way || !input.code || !(await takeCode(d, { purpose: "INVITE", value: way.value, code: input.code }))) throw httpError(401, "Wrong or expired code");
    contact = way.channel === "PHONE" ? { phone: way.value } : { email: way.value };
    proven = true;
  }
  const passwordHash = await hashPassword(input.password);
  const taken = () => httpError(409, HAS_ACCOUNT, { code: "SIGN_IN_TO_ACCEPT" });
  const identity = await acceptInvite(db, i, async (tx) => {
    const existing = await tx.identity.findFirst({ where: contactWhere(contact) });
    if (!existing) return tx.identity.create({ data: { ...contact, fullName, passwordHash } });
    // Someone who only uses the patient app, and has just shown the number is theirs, may add a staff password to it.
    if (!proven || existing.passwordHash) throw taken();
    const done = await tx.identity.updateMany({ where: { id: existing.id, passwordHash: null }, data: { passwordHash, mustChangePassword: false, ...(existing.fullName ? {} : { fullName }) } });
    if (done.count === 0) throw taken();
    return tx.identity.findUniqueOrThrow({ where: { id: existing.id } });
  });
  return { invite: i, identity };
}

/** Whether a signed-in person is the one who was asked: their own number or email is on the invitation. */
export const isFor = (i: Contact, who: Contact) => (!!i.phone && i.phone === who.phone) || (!!i.email && i.email === who.email);

/**
 * The one-time password path, used only where messages do not work: a brand-new person signs in with it at the ordinary screen. The account is made
 * then, and must choose its own password before anything else. When an account exists for the number or email, this is never reached.
 */
export async function firstSignIn(db: PrismaClient, contact: Contact, password: string): Promise<Identity | null> {
  const invites = await db.staffInvite.findMany({ where: { ...contactWhere(contact), ...open(), passwordHash: { not: null } }, orderBy: { createdAt: "desc" }, take: 3 });
  for (const i of invites) {
    if (!(await verifyPassword(password, i.passwordHash!))) continue;
    if (await db.identity.findFirst({ where: contactWhere(i), select: { id: true } })) return null;
    const passwordHash = await hashPassword(password);
    return acceptInvite(db, i, (tx) => tx.identity.create({ data: { email: i.email, phone: i.phone, fullName: i.fullName, passwordHash, mustChangePassword: true } }));
  }
  return null;
}

/** When someone leaves, invitations they sent and nobody has answered go with them. */
export const cancelInvitesBy = (db: PrismaClient, tenantId: string, identityId: string) => db.staffInvite.updateMany({ where: { tenantId, invitedBy: identityId, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
