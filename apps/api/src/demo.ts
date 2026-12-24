import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "@hms/db";
import { withTenant } from "@hms/db";

/**
 * A demonstration hospital, filled with made-up people by `pnpm db:seed:demo`. The mark is a setting that only that program writes: no screen and no
 * route can set it, so a real hospital never carries it. It puts a banner on every screen and a word across every printed page, and nothing is ever
 * sent to its patients.
 */
export const DEMO_KEY = "demo";
export const isDemo = (db: PrismaClient, tenantId: string): Promise<boolean> =>
  withTenant(db, tenantId, async (tx) => !!(await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: DEMO_KEY } }, select: { key: true } })));

const paper = new AsyncLocalStorage<{ demo: boolean }>();
/** Every request starts unmarked; the guard marks it once it knows whose request it is. */
export const startUnmarked = (go: () => void) => paper.run({ demo: false }, go);
export const markDemoPaper = () => { const s = paper.getStore(); if (s) s.demo = true; };
export const isDemoPaper = () => paper.getStore()?.demo ?? false;
