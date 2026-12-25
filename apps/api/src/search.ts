import { Prisma, type TenantTx } from "@hms/db";
import { NEWEST_FIRST, olderSql, type Before } from "./older";

/** Everything that begins with `s`, as a range of sorted text. */
const from = (s: string) => Prisma.sql`k.key >= ${s} AND k.key < ${`${s}\u{10FFFF}`}`;

/**
 * The newest records found by what was typed, through hms.search_keys (the migration says why a plain "contains" is not possible). Every word must begin
 * some part of the name; a number may also be the whole or the last part of a record's number, or the beginning or end of a phone number.
 */
export async function findByKey(tx: TenantTx, tenantId: string, kind: "patient" | "invoice" | "customer" | "lab_order", q: string, limit: number, before?: Before): Promise<string[]> {
  const text = q.trim().toLowerCase().slice(0, 60), digits = text.replace(/\D/g, "");
  // The number on a paper from an internet cut, whole or its beginning.
  if (/^off-[\w-]+$/.test(text)) {
    const w = { provisionalNo: { startsWith: text.toUpperCase() } }, args = { where: w, orderBy: NEWEST_FIRST, take: limit };
    if (kind === "invoice") return (await tx.invoice.findMany({ ...args, select: { id: true } })).map((r) => r.id);
    if (kind === "patient") return [...new Set((await tx.appointment.findMany({ ...args, select: { patientId: true } })).map((r) => r.patientId))];
    return [];
  }
  // Every bill begins with the same letters, so a bill or an order is looked for once there are two digits to go by.
  if (!text || ((kind === "invoice" || kind === "lab_order") && digits.length < 2)) return [];
  const asPhone = kind === "patient" && digits.length >= 3 && /^[+\d\s-]+$/.test(text) ? digits.slice(-10) : null;
  // The longest word first: it leaves the fewest records for the others to be compared with.
  const words = asPhone ? [text.replace(/\s/g, "")] : [...new Set(text.split(/[\s,;:()'"]+/).filter(Boolean))].sort((a, b) => b.length - a.length).slice(0, 5);
  const [first, ...rest] = words;
  if (!first) return [];
  // Someone reading out a card may give any number of the zeros in front.
  const plain = /^0+[1-9]\d*$/.test(first) ? Prisma.sql` OR k.key = ${first.replace(/^0+/, "")}` : Prisma.empty;
  const match = asPhone ? Prisma.sql`((${from(first)}) OR (${from(`#${asPhone}`)}) OR (${from(`~${[...asPhone].reverse().join("")}`)})${plain})` : Prisma.sql`((${from(first)})${plain})`;
  const others = rest.map((w) => Prisma.sql`AND EXISTS (SELECT 1 FROM hms.search_keys k WHERE k.tenant_id = ${tenantId}::uuid AND k.kind = ${kind} AND k.ref_id = r.id AND ${from(w)})`);
  const table = { patient: Prisma.sql`hms.patients`, invoice: Prisma.sql`hms.invoices`, customer: Prisma.sql`hms.invoices`, lab_order: Prisma.sql`hms.lab_orders` }[kind];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM (SELECT DISTINCT k.ref_id FROM hms.search_keys k WHERE k.tenant_id = ${tenantId}::uuid AND k.kind = ${kind} AND ${match}) f
    JOIN ${table} r ON r.tenant_id = ${tenantId}::uuid AND r.id = f.ref_id WHERE ${olderSql(before)} ${others.length ? Prisma.join(others, " ") : Prisma.empty} ORDER BY r.created_at DESC, r.id DESC LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

/** The newest bills found by their number, a credit note's number, the name on them, or the patient. `where` is what else the list is limited to. */
export async function findBills(tx: TenantTx, tenantId: string, q: string, where: Prisma.InvoiceWhereInput, limit: number): Promise<string[]> {
  const keyed = [...(await findByKey(tx, tenantId, "invoice", q, 500)), ...(await findByKey(tx, tenantId, "customer", q, 500))], patients = await findByKey(tx, tenantId, "patient", q, 500);
  const newest = (w: Prisma.InvoiceWhereInput) => tx.invoice.findMany({ where: { AND: [where, w] }, select: { id: true, createdAt: true }, orderBy: NEWEST_FIRST, take: limit });
  const rows = [...(keyed.length ? await newest({ id: { in: keyed } }) : []), ...(patients.length ? await newest({ patientId: { in: patients } }) : [])];
  return [...new Set(rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).map((r) => r.id))].slice(0, limit);
}
