import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashToken } from "@hms/auth";
import type { Feature } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { platformFlags } from "./flags";
import { moduleOn } from "./gates";
import { limit, throttleKey, type Rule } from "./throttle";
import { httpError } from "./util";

/** A gateway that sends every few seconds is fine; one that has gone wild is not. */
const PER_DEVICE: Rule = { max: 120, windowS: 60, blockS: 60 }, WRONG_KEYS: Rule = { max: 30, windowS: 600, blockS: 600 };

/** The door every device of a hospital comes in by: `Authorization: Device <hospital>.<key>`, a limit, maintenance, and the module it belongs to. */
export async function deviceAtDoor<T extends { id: string; tenantId: string; endedAt: Date | null }>(db: PrismaClient, req: FastifyRequest, o: { kind: string; feature: Feature; off: string; perMinute?: number; find: (tx: TenantTx, tenantId: string, keyHash: string) => Promise<T | null> }): Promise<T> {
  const key = /^Device ([0-9a-f-]{36})\.([\w-]{20,100})$/i.exec(req.headers.authorization ?? ""), tenantId = z.string().uuid().safeParse(key?.[1]).data?.toLowerCase();
  const tenant = tenantId ? await db.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }) : null;
  const d = tenantId && tenant && tenant.status !== "CLOSED" ? await withTenant(db, tenantId, (tx) => o.find(tx, tenantId, hashToken(key![2]!))) : null;
  if (!d || d.endedAt) { await limit(db, throttleKey(`${o.kind}-key`, req.ip), WRONG_KEYS); throw httpError(401, "This key is not known or has ended"); }
  await limit(db, throttleKey(`${o.kind}-device`, d.id), { ...PER_DEVICE, max: o.perMinute ?? PER_DEVICE.max }, "Too many messages");
  const maint = (await platformFlags(db)).get("maintenance_mode");
  if (maint?.enabled) throw httpError(503, "Maintenance. Send this again later.", { code: "MAINTENANCE" });
  if (!(await moduleOn(db, d.tenantId, o.feature))) throw httpError(403, o.off, { code: "DISABLED" });
  return d;
}

/** Lets a scope of routes take these kinds of body as plain text. */
export const takesText = (app: FastifyInstance, bodyLimit: number, types: string[]) => { for (const type of types) app.addContentTypeParser(type, { parseAs: "string", bodyLimit }, (_req, body, done) => done(null, body)); };
export const HL7_TYPES = ["application/hl7-v2", "application/hl7-v2+er7", "x-application/hl7-v2+er7"];
