import type { PrismaClient } from "@hms/db";
import { DEFAULT_IDLE_MINUTES, DEFAULT_MOBILE_IDLE_MINUTES } from "./session";

let db: PrismaClient;
export const configureSecurity = (client: PrismaClient) => { db = client; };
const TTL = 5_000;
const tenants = new Map<string, { v: boolean; at: number }>();
const people = new Map<string, { v: boolean; at: number }>();
export const clearSecurityCache = () => { tenants.clear(); people.clear(); };

const requires = async (tenantId: string) => {
  const c = tenants.get(tenantId);
  if (c && Date.now() - c.at < TTL) return c.v;
  const v = !!(await db.tenantSecurity.findUnique({ where: { tenantId } }))?.require2fa;
  tenants.set(tenantId, { v, at: Date.now() });
  return v;
};
export const enrolled = async (identityId: string) => {
  const c = people.get(identityId);
  if (c && Date.now() - c.at < TTL) return c.v;
  const v = !!(await db.identityMfa.findUnique({ where: { identityId } }))?.enabledAt;
  people.set(identityId, { v, at: Date.now() });
  return v;
};
/** True when the organization insists on two-step sign-in and this person has not set it up yet. */
export const mfaBlocked = async (tenantId: string, identityId: string) => (await requires(tenantId)) && !(await enrolled(identityId));
export const securityState = async (tenantId: string, identityId: string) => ({ mfaEnabled: await enrolled(identityId), mfaRequired: await requires(tenantId) });

/** How long this hospital lets a browser, or the staff phone app, sit unused. */
export const idleMinutes = async (tenantId: string, client: "web" | "mobile") => {
  const s = await db.tenantSecurity.findUnique({ where: { tenantId }, select: { idleMinutes: true, mobileIdleMinutes: true } });
  return client === "mobile" ? s?.mobileIdleMinutes ?? DEFAULT_MOBILE_IDLE_MINUTES : s?.idleMinutes ?? DEFAULT_IDLE_MINUTES;
};
