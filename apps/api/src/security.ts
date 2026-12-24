import type { PrismaClient } from "@hms/db";
import { SharedCache } from "@hms/ops";
import { DEFAULT_IDLE_MINUTES, DEFAULT_MOBILE_IDLE_MINUTES } from "./session";

let db: PrismaClient;
export const configureSecurity = (client: PrismaClient) => { db = client; };
const TTL = 5_000;
const tenants = new SharedCache<boolean>("security.tenants", TTL);
const people = new SharedCache<boolean>("security.people", TTL, 20_000);
export const clearSecurityCache = () => { tenants.drop(); people.drop(); };

const requires = (tenantId: string) => tenants.get(tenantId, async () => !!(await db.tenantSecurity.findUnique({ where: { tenantId } }))?.require2fa);
export const enrolled = (identityId: string) => people.get(identityId, async () => !!(await db.identityMfa.findUnique({ where: { identityId } }))?.enabledAt);
/** True when the organization insists on two-step sign-in and this person has not set it up yet. */
export const mfaBlocked = async (tenantId: string, identityId: string) => (await requires(tenantId)) && !(await enrolled(identityId));
export const securityState = async (tenantId: string, identityId: string) => ({ mfaEnabled: await enrolled(identityId), mfaRequired: await requires(tenantId) });

/** How long this hospital lets a browser, or the staff phone app, sit unused. */
export const idleMinutes = async (tenantId: string, client: "web" | "mobile") => {
  const s = await db.tenantSecurity.findUnique({ where: { tenantId }, select: { idleMinutes: true, mobileIdleMinutes: true } });
  return client === "mobile" ? s?.mobileIdleMinutes ?? DEFAULT_MOBILE_IDLE_MINUTES : s?.idleMinutes ?? DEFAULT_IDLE_MINUTES;
};
