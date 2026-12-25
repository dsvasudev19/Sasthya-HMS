import type { TenantTx } from "./index";

export interface PushNotice {
  tenantId: string;
  identityIds: (string | null | undefined)[];
  app: "staff" | "patient";
  kind: "LAB_CRITICAL" | "LAB_ESCALATED" | "WARD_ALERT" | "APPOINTMENT_REMINDER";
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
