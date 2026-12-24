import { hashPassword, hashToken, passwordProblem } from "@hms/auth";
import type { Identity, PrismaClient } from "@hms/db";
import { mask, notice, reachable, sendAccount, takeCode, type AuthDeps, type Contact } from "./authCodes";
import { contactWhere, newLinkToken, resetLink } from "./invites";
import { endSessions } from "./session";
import { httpError } from "./util";

export const RESET_LINK_MINUTES = 60;
const NOT_FROM_HERE = "You cannot reset this person's password. Ask them to use Forgot password on the sign-in screen.";

/**
 * One account can open several hospitals and the patient app. So a hospital may start a reset only for a person who has nothing else on theirs:
 * no other hospital, no patient records at another hospital, and no operator access. Everyone else resets their own.
 */
export async function belongsOnlyTo(db: PrismaClient, identityId: string, tenantId: string): Promise<boolean> {
  const [elsewhere, records, operator] = await Promise.all([
    db.tenantMembership.count({ where: { identityId, tenantId: { not: tenantId } } }),
    db.patientLink.count({ where: { identityId, tenantId: { not: tenantId } } }),
    db.platformAdmin.count({ where: { identityId } }),
  ]);
  return elsewhere + records + operator === 0;
}
export const assertManagedHere = async (db: PrismaClient, identityId: string, tenantId: string, message = NOT_FROM_HERE) => {
  if (!(await belongsOnlyTo(db, identityId, tenantId))) throw httpError(409, message, { code: "SELF_SERVICE_ONLY" });
};

/** Starts a reset for someone. Their password keeps working until they use the link; nobody is ever told a password. */
export async function startReset(d: AuthDeps, o: { identityId: string; tenantId: string; by: string; byOperator?: boolean }) {
  await assertManagedHere(d.db, o.identityId, o.tenantId);
  const { token, hash } = newLinkToken();
  const [, row] = await d.db.$transaction([
    d.db.passwordReset.updateMany({ where: { identityId: o.identityId, usedAt: null }, data: { usedAt: new Date() } }), // only the newest link works
    d.db.passwordReset.create({ data: { identityId: o.identityId, tokenHash: hash, tenantId: o.tenantId, createdBy: o.by, byOperator: o.byOperator ?? false, expiresAt: new Date(Date.now() + RESET_LINK_MINUTES * 60_000) } }),
  ]);
  const [who, t] = await Promise.all([d.db.identity.findUniqueOrThrow({ where: { id: o.identityId }, select: { email: true, phone: true } }), d.db.tenant.findUniqueOrThrow({ where: { id: o.tenantId }, select: { name: true } })]);
  const to: string[] = [];
  for (const c of reachable(d, who)) try { await sendAccount(d, c.channel, c.value, "RESET_LINK", { hospital: t.name, link: resetLink(token) }); to.push(mask(c.channel, c.value)); } catch { /* the link on screen still works */ }
  return { link: resetLink(token), expiresAt: row.expiresAt, delivery: { sent: to.length > 0, to } };
}

/** Sets a new password and ends every session. Two-step sign-in stays on: the person still needs their code to sign in. */
async function setPassword(d: AuthDeps, who: Identity, password: string) {
  await d.db.$transaction([
    d.db.identity.update({ where: { id: who.id }, data: { passwordHash: await hashPassword(password), mustChangePassword: false } }),
    d.db.passwordReset.updateMany({ where: { identityId: who.id, usedAt: null }, data: { usedAt: new Date() } }),
  ]);
  await endSessions(d.db, { identityId: who.id }, "password_changed");
  await notice(d, who, "PASSWORD_CHANGED");
}
const check = (password: string, who: Contact & { fullName?: string | null }) => { const p = passwordProblem(password, [who.phone, who.email, who.fullName]); if (p) throw httpError(400, p); };

const LINK_GONE = "This link has been used or has run out. Ask for a new one.";
export async function openReset(db: PrismaClient, token: string) {
  const row = await db.passwordReset.findUnique({ where: { tokenHash: hashToken(token) }, include: { identity: true } });
  // The person may have joined another hospital since the link was made; then it is no longer this hospital's to use.
  if (!row || row.usedAt || row.expiresAt <= new Date() || !(await belongsOnlyTo(db, row.identityId, row.tenantId))) throw httpError(410, LINK_GONE, { code: "LINK_GONE" });
  return row;
}
export async function resetByLink(d: AuthDeps, token: string, password: string): Promise<Identity> {
  const row = await openReset(d.db, token);
  check(password, row.identity);
  const won = await d.db.passwordReset.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
  if (won.count === 0) throw httpError(410, LINK_GONE, { code: "LINK_GONE" });
  await setPassword(d, row.identity, password);
  return row.identity;
}

/** The person's own reset, with a code sent to the number or email they sign in with. */
export async function resetByCode(d: AuthDeps, contact: { channel: "EMAIL" | "PHONE"; value: string }, code: string, password: string): Promise<Identity | null> {
  // Checked before the code is used up, so a weak password does not cost them the code.
  check(password, contact.channel === "PHONE" ? { phone: contact.value } : { email: contact.value });
  const ok = await takeCode(d, { purpose: "RESET", value: contact.value, code });
  if (!ok?.identityId) return null;
  const who = await d.db.identity.findFirst({ where: { id: ok.identityId, ...contactWhere(contact.channel === "PHONE" ? { phone: contact.value } : { email: contact.value }) } });
  if (!who) return null;
  await setPassword(d, who, password);
  return who;
}
