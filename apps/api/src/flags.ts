import type { PrismaClient } from "@hms/db";
import { SharedCache } from "@hms/ops";

export interface Flag { enabled: boolean; value: Record<string, unknown> | null }
const cache = new SharedCache<Map<string, Flag>>("flags", 10_000);

/** Platform-wide switches set by the operator, kept for a few seconds so every request can look at them cheaply. */
export const platformFlags = (db: PrismaClient): Promise<Map<string, Flag>> =>
  cache.get("all", async () => new Map((await db.platformFlag.findMany()).map((r) => [r.key, { enabled: r.enabled, value: (r.value as Record<string, unknown> | null) ?? null }])));
export const clearFlagCache = () => cache.drop();
