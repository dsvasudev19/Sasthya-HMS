import type { PrismaClient } from "@hms/db";

/** Why the demonstration may not be loaded or removed here, or null. Made-up patients must never stand beside real ones. */
export function whyNot(env: Record<string, string | undefined>): string | null {
  if (env["ALLOW_DEMO"] === "yes") return null;
  if (env["NODE_ENV"] === "production") return "This is a production server. The demonstration belongs on a server of its own: set ALLOW_DEMO=yes there, and never where real patients are kept.";
  const host = /@(\[[^\]]+\]|[^:/?]+)/.exec(env["MIGRATOR_DATABASE_URL"] ?? "")?.[1] ?? "";
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return `The database is on ${host || "an unknown computer"}, not on this one. For a separate demonstration server, set ALLOW_DEMO=yes.`;
  return null;
}
/** On a server, the demonstration is refused as soon as any other hospital has a patient, whatever the settings say. */
export async function realHospitals(admin: PrismaClient): Promise<number> {
  let n = 0;
  for (const t of await admin.tenant.findMany({ where: { NOT: { slug: { startsWith: "demo-" } } }, select: { id: true } }))
    n += await admin.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${t.id}, true)`; return (await tx.patient.findFirst({ where: { tenantId: t.id }, select: { id: true } })) ? 1 : 0; });
  return n;
}
