import { Prisma, type TenantTx } from "@hms/db";

/** Everything that begins with `s`, as a range of sorted text. */
const from = (s: string) => Prisma.sql`k.key >= ${s} AND k.key < ${`${s}\u{10FFFF}`}`;

/**
 * The newest records found by what was typed, through hms.search_keys (the migration says why a plain "contains" is not possible). Every word must begin
 * some part of the name; a number may also be the whole or the last part of a record's number, or the beginning or end of a phone number.
 */
export async function findByKey(tx: TenantTx, tenantId: string, kind: "patient" | "invoice" | "lab_order", q: string, limit: number, before?: string): Promise<string[]> {
  const text = q.trim().toLowerCase().slice(0, 60), digits = text.replace(/\D/g, "");
  // Every bill begins with the same letters, so a bill or an order is looked for once there are two digits to go by.
  if (!text || (kind !== "patient" && digits.length < 2)) return [];
  const asPhone = kind === "patient" && digits.length >= 3 && /^[+\d\s-]+$/.test(text) ? digits.slice(-10) : null;
  // The longest word first: it leaves the fewest records for the others to be compared with.
  const words = asPhone ? [text.replace(/\s/g, "")] : [...new Set(text.split(/[\s,;:()'"]+/).filter(Boolean))].sort((a, b) => b.length - a.length).slice(0, 5);
  const [first, ...rest] = words;
  if (!first) return [];
  // Someone reading out a card may give any number of the zeros in front.
  const plain = /^0+[1-9]\d*$/.test(first) ? Prisma.sql` OR k.key = ${first.replace(/^0+/, "")}` : Prisma.empty;
  const match = asPhone ? Prisma.sql`((${from(first)}) OR (${from(`#${asPhone}`)}) OR (${from(`~${[...asPhone].reverse().join("")}`)})${plain})` : Prisma.sql`((${from(first)})${plain})`;
  const others = rest.map((w) => Prisma.sql`AND EXISTS (SELECT 1 FROM hms.search_keys k WHERE k.tenant_id = ${tenantId}::uuid AND k.kind = ${kind} AND k.ref_id = r.id AND ${from(w)})`);
  const table = { patient: Prisma.sql`hms.patients`, invoice: Prisma.sql`hms.invoices`, lab_order: Prisma.sql`hms.lab_orders` }[kind];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM (SELECT DISTINCT k.ref_id FROM hms.search_keys k WHERE k.tenant_id = ${tenantId}::uuid AND k.kind = ${kind} AND ${match}) f
    JOIN ${table} r ON r.tenant_id = ${tenantId}::uuid AND r.id = f.ref_id WHERE ${before ? Prisma.sql`r.created_at < ${new Date(before)}` : Prisma.sql`true`} ${others.length ? Prisma.join(others, " ") : Prisma.empty} ORDER BY r.created_at DESC LIMIT ${limit}`;
  return rows.map((r) => r.id);
}
