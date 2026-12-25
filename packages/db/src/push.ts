import type { TenantTx } from "./index";

export interface PushNotice {
  tenantId: string;
  identityIds: (string | null | undefined)[];
  app: "staff" | "patient";
  kind: "LAB_CRITICAL" | "LAB_ESCALATED" | "WARD_ALERT" | "APPOINTMENT_REMINDER" | "PATIENT_UPDATE";
  /** Shown on a locked screen and carried by other companies' servers: never a name, a test, a value or anything else about a patient. */
  title: string;
  body: string;
  /** What the app opens when it is tapped. Record ids only; the app fetches the rest behind the person's own sign-in. */
  data?: Record<string, string>;
  urgent?: boolean;
  /** The same notice is queued once per phone, however often this is called. */
  dedupeKey: string;
  expiresAt?: Date;
}

/**
 * Queues a notification for every phone these people are signed in on, in the caller's transaction. A staff phone counts only if it is signed in to
 * this hospital. Nobody signed in on a phone means nothing is queued, so this is never the only way someone is told.
 */
export async function enqueuePush(tx: TenantTx, n: PushNotice): Promise<number> {
  const ids = [...new Set(n.identityIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return 0;
  const phones = await tx.pushToken.findMany({
    where: { identityId: { in: ids }, app: n.app, session: { endedAt: null, expiresAt: { gt: new Date() }, ...(n.app === "staff" ? { tenantId: n.tenantId } : {}) } },
    select: { id: true, token: true, identityId: true }, take: 200,
  });
  if (phones.length === 0) return 0;
  const r = await tx.pushMessage.createMany({
    data: phones.map((p) => ({ tenantId: n.tenantId, identityId: p.identityId, token: p.token, app: n.app, kind: n.kind, title: n.title, body: n.body, data: n.data, urgent: n.urgent ?? false, expiresAt: n.expiresAt, dedupeKey: `${n.dedupeKey}:${p.id}` })),
    skipDuplicates: true,
  });
  return r.count;
}

/** Who sees this patient's record in the patient app: the person themselves, and family members who added them. */
export async function patientIdentities(tx: TenantTx, tenantId: string, patientId: string): Promise<string[]> {
  const [own, family] = await Promise.all([
    tx.patientLink.findMany({ where: { tenantId, patientId }, select: { identityId: true } }),
    tx.familyLink.findMany({ where: { patientId, endedAt: null }, select: { identityId: true } }),
  ]);
  return [...own, ...family].map((x) => x.identityId);
}

/** Tells the patient's phones that there is something to look at. `screen` is a place in the app; the words name nobody and nothing medical. */
export async function notifyPatient(tx: TenantTx, o: { tenantId: string; patientId: string; screen: "visits" | "records" | "bills" | "orders" | "stays"; title: string; body: string; dedupeKey: string }): Promise<number> {
  return enqueuePush(tx, { tenantId: o.tenantId, identityIds: await patientIdentities(tx, o.tenantId, o.patientId), app: "patient", kind: "PATIENT_UPDATE", title: o.title, body: o.body, data: { screen: o.screen }, dedupeKey: o.dedupeKey, expiresAt: new Date(Date.now() + 24 * 3_600_000) });
}
