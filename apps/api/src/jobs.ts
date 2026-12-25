import type { PrismaClient } from "@hms/db";
export { runDueSchedules } from "./exports";
export { purgeLogs } from "./syslog";
export { paperOf } from "./paperFiles";
export { sendDaySummaries } from "./daySummary";
import { purgeAuthRows } from "./session";

/** Work that belongs to the API's own tables and reports but is done by the background worker (apps/worker), so that it runs once however many API servers there are. */
export async function housekeeping(db: PrismaClient): Promise<void> {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  await purgeAuthRows(db);
  await db.rateLimit.deleteMany({ where: { windowEndsAt: { lt: ago(1) } } });
  await db.displayPairing.deleteMany({ where: { expiresAt: { lt: ago(1) } } });
  await db.messageRef.deleteMany({ where: { createdAt: { lt: ago(30) } } }); // reports come within days
  await db.workerInstance.deleteMany({ where: { lastSeenAt: { lt: ago(7) } } });
  await db.$executeRaw`DELETE FROM platform.job_states s WHERE s.scope <> '*' AND NOT EXISTS (SELECT 1 FROM platform.tenants t WHERE t.id::text = s.scope)`;
}
