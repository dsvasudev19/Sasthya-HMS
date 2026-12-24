import assert from "node:assert/strict";
import { OPTIONAL_FEATURES, type Feature } from "@hms/billing-core";
import type { TenantTx } from "@hms/db";
import { clearTenantCache } from "../src/gates";
import { addStaff, admin, auth, makeApp, makeTenant, staffToken, type Fixture } from "./helpers";

/** A hospital with the optional modules switched on, people in every role by first letter of their part, and short ways to ask and to look. */
export type App = Awaited<ReturnType<typeof makeApp>>;
export interface Res { status: number; body: any; headers: Record<string, unknown> } // eslint-disable-line @typescript-eslint/no-explicit-any
export const DAY = 86_400_000;
export const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * DAY).toISOString().slice(0, 10);

export async function moduleHospital(app: App, name: string, roles: Record<string, string>, features: readonly Feature[] = OPTIONAL_FEATURES) {
  const T: Fixture = await makeTenant(name), people: Record<string, { id: string; token: string; phone: string }> = {};
  await admin.tenant.update({ where: { id: T.tenantId }, data: { planCode: "UNLIMITED" } });
  await admin.tenantFeatureOverride.createMany({ data: features.map((feature) => ({ tenantId: T.tenantId, feature, enabled: true, setBy: T.doctor.id })) });
  for (const [who, role] of Object.entries(roles)) { const s = await addStaff(T, role, `${who[0]!.toUpperCase()}${who.slice(1)} ${name}`); people[who] = { ...s, token: await staffToken(app, s.phone) }; }
  const call = async (who: string, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
    const r = await app.inject({ method: method as "GET", url, headers: { ...auth(people[who]!.token), ...headers }, payload: payload as object | undefined });
    return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body, headers: r.headers };
  };
  /** Must work. */
  const ok = async (who: string, method: string, url: string, payload?: unknown) => { const r = await call(who, method, url, payload); assert.ok(r.status < 300, `${who} ${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  /** Must be refused, with this status and, when given, this code or these words. */
  const no = async (status: number, code: string | RegExp | null, who: string, method: string, url: string, payload?: unknown) => {
    const r = await call(who, method, url, payload); assert.equal(r.status, status, `${who} ${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
    if (typeof code === "string") assert.equal(r.body.code, code, JSON.stringify(r.body)); else if (code) assert.match(JSON.stringify(r.body), code);
    return r.body;
  };
  const inTenant = <R>(fn: (tx: TenantTx) => Promise<R>) => admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${T.tenantId}, true)`; return fn(tx); });
  const switchTo = async (feature: Feature, on: boolean) => { await admin.tenantFeatureOverride.updateMany({ where: { tenantId: T.tenantId, feature }, data: { enabled: on } }); clearTenantCache(T.tenantId); };
  return { T, people, call, ok, no, inTenant, switchTo };
}
export type Hospital = Awaited<ReturnType<typeof moduleHospital>>;
