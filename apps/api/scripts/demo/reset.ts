import type { PrismaClient } from "@hms/db";
import { DEMO_KEY } from "../../src/demo";
import type { Blobs } from "../../src/storage";
import { MARK } from "./world";

/**
 * Removes the hospitals that `pnpm db:seed:demo` made, and nothing else. A hospital goes only when its short name starts with "demo-" and it carries the
 * loader's own mark, which no screen or API can set.
 */
export async function resetDemo(admin: PrismaClient, blobs: Blobs): Promise<string[]> {
  const gone: string[] = [];
  const tables = await admin.$queryRaw<{ name: string }[]>`SELECT format('%I.%I', c.table_schema, c.table_name) AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.column_name = 'tenant_id' AND c.table_schema IN ('hms', 'platform') AND t.table_type = 'BASE TABLE' ORDER BY 1`;
  for (const t of await admin.tenant.findMany({ where: { slug: { startsWith: "demo-" } }, select: { id: true, name: true } })) {
    const files = await admin.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${t.id}, true)`;
      const mark = await tx.tenantSetting.findFirst({ where: { tenantId: t.id, key: DEMO_KEY } });
      if ((mark?.value as { madeBy?: string } | undefined)?.madeBy !== MARK) return null;
      const keys = (await tx.patientDocument.findMany({ where: { tenantId: t.id }, select: { storageKey: true } })).map((d) => d.storageKey);
      const people = (await tx.tenantMembership.findMany({ where: { tenantId: t.id, identity: { email: { endsWith: "@demo.invalid" } } }, select: { identityId: true } })).map((m) => m.identityId);
      // Tables point at each other, so each round takes what nothing points at any more.
      let left = tables.map((x) => x.name);
      while (left.length) {
        const stuck: string[] = [];
        for (const name of left) {
          await tx.$executeRawUnsafe("SAVEPOINT one");
          try { await tx.$executeRawUnsafe(`DELETE FROM ${name} WHERE tenant_id = $1::uuid`, t.id); } catch { await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT one"); stuck.push(name); }
          await tx.$executeRawUnsafe("RELEASE SAVEPOINT one");
        }
        if (stuck.length === left.length) throw new Error(`These still hold on to each other: ${stuck.join(", ")}`);
        left = stuck;
      }
      await tx.tenant.delete({ where: { id: t.id } });
      const only = await tx.identity.findMany({ where: { id: { in: people }, memberships: { none: {} } }, select: { id: true } });
      await tx.identity.deleteMany({ where: { id: { in: only.map((i) => i.id) } } });
      return keys;
    }, { timeout: 10 * 60_000, maxWait: 30_000 });
    if (!files) continue;
    for (const key of files) await blobs.delete(key);
    gone.push(t.name);
  }
  return gone;
}
