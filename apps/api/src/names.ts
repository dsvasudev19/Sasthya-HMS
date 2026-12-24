import type { PrismaClient } from "@hms/db";

/** The names behind a list of staff ids, whether or not they still work here. */
export async function staffNames(db: PrismaClient, ids: (string | null | undefined)[]): Promise<(id: string | null | undefined) => string | null> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const by = new Map(wanted.length ? (await db.identity.findMany({ where: { id: { in: wanted } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]) : []);
  return (id) => (id ? by.get(id) ?? null : null);
}
