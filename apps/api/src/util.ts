import type { PrismaClient } from "@hms/db";

/** Runs `fn` for each, a few at a time: one question per hospital must not take every connection to the database at once. */
export async function inTurns<T, R>(items: T[], fn: (t: T) => Promise<R>, atOnce = 6): Promise<R[]> {
  const out: R[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => { for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!); }));
  return out;
}

export const httpError = (statusCode: number, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { statusCode, extra });

/** Three-letter hospital prefix used in numbers like SUN-2026-00012. */
export const prefixOf = async (db: PrismaClient, tenantId: string) =>
  (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).slug.slice(0, 3).toUpperCase();
