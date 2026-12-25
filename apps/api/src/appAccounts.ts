import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { endSessions } from "./session";

/**
 * Closing an account in the patient app: at one hospital, when its staff agree to the request, or everywhere, when the person deletes the account in the
 * app. What ends is the sign-in and what belongs to the app. The medical record is the hospital's and stays with it.
 */
export async function leaveHospital(tx: TenantTx, o: { identityId: string; by: string; reason: string }) {
  await tx.familyLink.updateMany({ where: { identityId: o.identityId, endedAt: null }, data: { endedAt: new Date(), endedBy: o.by, endedReason: o.reason } });
  await tx.patient.updateMany({ where: { identityId: o.identityId }, data: { identityId: null } });
}

/** Signs the person out of the app on every phone and empties the sign-in. Someone who also works at a hospital keeps their name and number for that. */
export async function emptySignIn(db: PrismaClient, identityId: string): Promise<{ keptForWork: boolean }> {
  for (const s of await db.session.findMany({ where: { identityId, kind: "patient", endedAt: null }, select: { id: true } })) await endSessions(db, { id: s.id }, "account_closed");
  await db.pushToken.deleteMany({ where: { identityId, app: "patient" } });
  const who = await db.identity.findUniqueOrThrow({ where: { id: identityId }, include: { memberships: { take: 1 }, platformAdmins: { take: 1 } } });
  const keptForWork = !!who.passwordHash || who.memberships.length > 0 || who.platformAdmins.length > 0;
  if (!keptForWork) {
    if (who.phone) await db.otpChallenge.deleteMany({ where: { phone: who.phone } });
    // Which phones and places they signed in from says something about them too.
    await db.session.updateMany({ where: { identityId, kind: "patient" }, data: { userAgent: null, ip: null } });
    await db.identity.update({ where: { id: identityId }, data: { phone: null, email: null, fullName: null, googleSub: null, closedAt: new Date() } });
  }
  return { keptForWork };
}

/** Deletes the whole account at once. Answers with the hospitals that keep a record, so the person knows whom to ask for a copy or a correction. */
export async function deleteAppAccount(db: PrismaClient, identityId: string) {
  const links = await db.patientLink.findMany({ where: { identityId }, include: { tenant: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
  const hospitals: { name: string; phone: string | null }[] = [];
  for (const l of links) {
    const phone = await withTenant(db, l.tenantId, async (tx) => {
      await leaveHospital(tx, { identityId, by: identityId, reason: "App account deleted" });
      await tx.patientRequest.updateMany({ where: { identityId, status: "OPEN" }, data: { status: "WITHDRAWN" } });
      await tx.pushMessage.deleteMany({ where: { identityId, app: "patient" } });
      await tx.auditLog.create({ data: { tenantId: l.tenantId, actorIdentityId: identityId, action: "app_account.delete", entity: "patient", entityId: l.patientId } });
      return (await tx.branch.findFirst({ where: { isMain: true }, select: { phone: true } }))?.phone ?? null;
    });
    await db.patientLink.deleteMany({ where: { id: l.id } });
    hospitals.push({ name: l.tenant.name, phone });
  }
  return { ...(await emptySignIn(db, identityId)), hospitals };
}
