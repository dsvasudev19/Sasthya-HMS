import { nextSeq, type TenantTx } from "@hms/db";
import { rupees } from "./credits";
import { httpError } from "./util";

export type ItemKind = "FEE" | "LAB_TEST" | "MEDICINE" | "ROOM_DAY";
export const WARD_KINDS = ["GENERAL", "SEMI_PRIVATE", "PRIVATE", "ICU", "NICU", "MATERNITY", "EMERGENCY", "DAY_CARE"] as const;
const WARD_LABEL: Record<string, string> = { GENERAL: "General ward", SEMI_PRIVATE: "Semi-private room", PRIVATE: "Private room", ICU: "ICU", NICU: "NICU", MATERNITY: "Maternity ward", EMERGENCY: "Emergency bed", DAY_CARE: "Day care bed" };
const todayIst = () => new Date(new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));

/** What each item is called and what one unit costs on today's price list. Room days are valued at the dearest active ward of that kind in the branch. */
export async function priceItems(tx: TenantTx, items: { kind: string; feeItemId: string | null; labTestId: string | null; wardKind: string | null; limitPaise: number | null }[], branchId: string) {
  const fees = new Map((await tx.feeItem.findMany({ where: { id: { in: items.flatMap((i) => i.feeItemId ?? []) } } })).map((f) => [f.id, f]));
  const tests = new Map((await tx.labTest.findMany({ where: { id: { in: items.flatMap((i) => i.labTestId ?? []) } } })).map((t) => [t.id, t]));
  const wards = await tx.ward.groupBy({ by: ["kind"], where: { active: true, branchId, kind: { in: items.flatMap((i) => i.wardKind ?? []) } }, _max: { dailyRatePaise: true } });
  return items.map((i) => {
    if (i.kind === "FEE") { const f = fees.get(i.feeItemId!); return { label: f?.name ?? "Item", listPaise: f?.pricePaise ?? 0, live: !!f?.active }; }
    if (i.kind === "LAB_TEST") { const t = tests.get(i.labTestId!); return { label: t?.name ?? "Test", listPaise: t?.pricePaise ?? 0, live: !!t?.active }; }
    if (i.kind === "ROOM_DAY") return { label: `${WARD_LABEL[i.wardKind!] ?? i.wardKind}, days`, listPaise: wards.find((w) => w.kind === i.wardKind)?._max.dailyRatePaise ?? 0, live: true };
    return { label: `Medicines up to ${rupees(i.limitPaise!)}`, listPaise: 0, live: true };
  });
}

/** Copies a package onto a patient: its price, rules and items as they are today. */
export async function sellPackage(tx: TenantTx, o: { tenantId: string; branchId: string; patientId: string; packageId: string; billing: "NOW" | "AT_DISCHARGE"; invoiceFor: (p: { name: string; saleNo: string; pricePaise: number; gstPercent: number }) => Promise<string | undefined>; admissionId?: string; by: string }) {
  const p = await tx.carePackage.findUnique({ where: { id: o.packageId }, include: { items: true } });
  if (!p) throw httpError(404, "Package not found");
  const now = todayIst();
  if (!p.active || (p.onSaleFrom && now < p.onSaleFrom) || (p.onSaleUntil && now > p.onSaleUntil)) throw httpError(409, `${p.name} is not on sale today`);
  if (p.branchIds.length && !p.branchIds.includes(o.branchId)) throw httpError(409, `${p.name} is not offered at this branch`);
  if (!p.items.length) throw httpError(409, `${p.name} has nothing in it yet`);
  const year = new Date().getFullYear();
  const saleNo = `PKG-${year}-${String(await nextSeq(tx, o.tenantId, `package:${year}`)).padStart(5, "0")}`;
  const invoiceId = await o.invoiceFor({ name: p.name, saleNo, pricePaise: p.pricePaise, gstPercent: p.gstPercent });
  const s = await tx.patientPackage.create({ data: {
    tenantId: o.tenantId, branchId: o.branchId, patientId: o.patientId, packageId: p.id, saleNo, name: p.name, kind: p.kind, pricePaise: p.pricePaise, gstPercent: p.gstPercent, cancelFeePercent: p.cancelFeePercent, branchIds: p.branchIds,
    billing: o.billing, invoiceId, admissionId: o.admissionId, expiresOn: new Date(now.getTime() + p.validDays * 86_400_000), soldBy: o.by,
  } });
  const priced = await priceItems(tx, p.items, o.branchId);
  await tx.patientPackageItem.createMany({ data: p.items.map((i, n) => ({ tenantId: o.tenantId, saleId: s.id, kind: i.kind, feeItemId: i.feeItemId, labTestId: i.labTestId, wardKind: i.wardKind, label: priced[n]!.label, quantity: i.quantity, listPaise: priced[n]!.listPaise, limitPaise: i.limitPaise })) });
  return s;
}

export interface Covered { itemId: string; saleId: string; saleNo: string; quantity: number; listPaise: number }
interface Refs { labOrderId?: string; appointmentId?: string; admissionId?: string; invoiceId?: string; note?: string }

/**
 * Takes up to `quantity` of one thing from the patient's running packages, the one that ends soonest first. The rows are locked, so two
 * orders placed at once cannot both use the last one: the second is billed as an extra. Returns what was covered; write it down with recordUse.
 */
export async function cover(tx: TenantTx, o: { patientId: string; branchId: string; kind: "FEE" | "LAB_TEST" | "ROOM_DAY"; ref: string; quantity: number; admissionId?: string; saleId?: string }): Promise<Covered[]> {
  const rows = await tx.$queryRaw<{ id: string; sale_id: string; sale_no: string; left: number; list_paise: number }[]>`
    SELECT i.id, i.sale_id, s.sale_no, i.quantity - i.used_qty AS left, i.list_paise FROM hms.patient_package_items i JOIN hms.patient_packages s ON s.id = i.sale_id
    WHERE s.patient_id = ${o.patientId}::uuid AND s.status = 'ACTIVE' AND s.expires_on >= ${todayIst()}::date AND (cardinality(s.branch_ids) = 0 OR ${o.branchId}::uuid = ANY(s.branch_ids))
      AND i.kind = ${o.kind} AND COALESCE(i.fee_item_id::text, i.lab_test_id::text, i.ward_kind) = ${o.ref} AND i.used_qty < i.quantity
      AND (${o.saleId ?? null}::uuid IS NULL OR s.id = ${o.saleId ?? null}::uuid) AND (${o.kind} <> 'ROOM_DAY' OR s.admission_id = ${o.admissionId ?? null}::uuid)
    ORDER BY s.expires_on, s.sold_at, i.id FOR UPDATE OF s, i`;
  let need = o.quantity;
  const out: Covered[] = [];
  for (const r of rows) {
    const take = Math.min(need, r.left);
    if (take <= 0) continue; // a row someone else finished while this one waited for the lock
    const n = await tx.$executeRaw`UPDATE hms.patient_package_items SET used_qty = used_qty + ${take}, used_paise = used_paise + ${take * r.list_paise} WHERE id = ${r.id}::uuid AND used_qty + ${take} <= quantity`;
    if (n === 0) continue;
    out.push({ itemId: r.id, saleId: r.sale_id, saleNo: r.sale_no, quantity: take, listPaise: r.list_paise });
    need -= take;
    if (need === 0) break;
  }
  return out;
}
export const recordUse = (tx: TenantTx, tenantId: string, by: string, used: Covered[], refs: Refs) =>
  used.length ? tx.packageUse.createMany({ data: used.map((u) => ({ tenantId, saleId: u.saleId, itemId: u.itemId, quantity: u.quantity, valuePaise: u.quantity * u.listPaise, byId: by, ...refs })) }) : undefined;

/** Medicines count by value. Used only when the counter chose the package, and never past its limit. */
export async function coverMedicines(tx: TenantTx, o: { saleId: string; patientId: string; branchId: string; amountPaise: number }): Promise<{ itemId: string; saleId: string; saleNo: string; paise: number }[]> {
  await tx.$queryRaw`SELECT id FROM hms.patient_packages WHERE id = ${o.saleId}::uuid FOR UPDATE`;
  const s = await tx.patientPackage.findFirst({ where: { id: o.saleId, patientId: o.patientId, status: "ACTIVE", expiresOn: { gte: todayIst() } } });
  if (!s || (s.branchIds.length && !s.branchIds.includes(o.branchId))) throw httpError(409, "This package cannot be used here any more");
  const rows = await tx.$queryRaw<{ id: string; left: number }[]>`SELECT id, limit_paise - used_paise AS left FROM hms.patient_package_items WHERE sale_id = ${s.id}::uuid AND kind = 'MEDICINE' AND used_paise < limit_paise ORDER BY id FOR UPDATE`;
  let need = o.amountPaise;
  const out: { itemId: string; saleId: string; saleNo: string; paise: number }[] = [];
  for (const r of rows) {
    const take = Math.min(need, r.left); if (take <= 0) break;
    await tx.$executeRaw`UPDATE hms.patient_package_items SET used_paise = used_paise + ${take}, used_qty = used_qty + 1 WHERE id = ${r.id}::uuid`;
    out.push({ itemId: r.id, saleId: s.id, saleNo: s.saleNo, paise: take }); need -= take;
  }
  if (!out.length) throw httpError(409, "The medicine limit of this package is used up");
  return out;
}
export const recordMedicines = (tx: TenantTx, tenantId: string, by: string, used: Awaited<ReturnType<typeof coverMedicines>>, invoiceId: string) =>
  tx.packageUse.createMany({ data: used.map((u) => ({ tenantId, saleId: u.saleId, itemId: u.itemId, quantity: 1, valuePaise: u.paise, invoiceId, note: "Medicines", byId: by })) });

/** Gives back what a cancelled order or visit had used. */
export async function releaseUses(tx: TenantTx, where: { labOrderId: string } | { appointmentId: string } | { invoiceId: string } | { id: string }, by: string, reason: string) {
  const uses = await tx.packageUse.findMany({ where: { ...where, reversedAt: null } });
  for (const u of uses) {
    const n = await tx.packageUse.updateMany({ where: { id: u.id, reversedAt: null }, data: { reversedAt: new Date(), reversedBy: by, reverseReason: reason } });
    if (n.count) await tx.$executeRaw`UPDATE hms.patient_package_items SET used_qty = used_qty - ${u.quantity}, used_paise = used_paise - ${u.valuePaise} WHERE id = ${u.itemId}::uuid`;
  }
  return uses.length;
}

// ───────────── the inpatient bill ─────────────

type Stay = { id: string; bedId: string; days: number };
/** The room days of a stay that the packages tied to this admission include, by stay. `take` uses them up; without it this is only a preview. */
async function roomDays(tx: TenantTx, o: { admissionId: string; patientId: string; branchId: string; stays: Stay[] }, take: boolean) {
  const kinds = new Map((await tx.bed.findMany({ where: { id: { in: o.stays.map((s) => s.bedId) } }, select: { id: true, ward: { select: { kind: true } } } })).map((b) => [b.id, b.ward.kind]));
  const covered = new Map<string, number>(), used: Covered[] = [];
  const left = new Map<string, number>();
  if (!take) for (const i of await tx.patientPackageItem.findMany({ where: { kind: "ROOM_DAY", sale: { admissionId: o.admissionId, status: "ACTIVE", expiresOn: { gte: todayIst() } } } })) left.set(i.wardKind!, (left.get(i.wardKind!) ?? 0) + i.quantity - i.usedQty);
  for (const s of o.stays) {
    const kind = kinds.get(s.bedId); if (!kind) continue;
    let n = 0;
    if (take) { const c = await cover(tx, { patientId: o.patientId, branchId: o.branchId, kind: "ROOM_DAY", ref: kind, quantity: s.days, admissionId: o.admissionId }); used.push(...c); n = c.reduce((a, x) => a + x.quantity, 0); }
    else { n = Math.min(s.days, left.get(kind) ?? 0); left.set(kind, (left.get(kind) ?? 0) - n); }
    if (n) covered.set(s.id, n);
  }
  return { covered, used };
}
const billable = (tx: TenantTx, admissionId: string) => tx.patientPackage.findMany({ where: { admissionId, status: "ACTIVE", billing: "AT_DISCHARGE", invoiceId: null }, orderBy: { soldAt: "asc" } });
const packageLine = (s: { name: string; saleNo: string; pricePaise: number; gstPercent: number }) => ({ kind: "SERVICE" as const, description: `Package: ${s.name} (${s.saleNo})`, quantity: 1, unitPaise: s.pricePaise, gstPercent: s.gstPercent });

/** What packages will do to an inpatient bill, without using anything up. */
export async function previewStay(tx: TenantTx, o: { admissionId: string; patientId: string; branchId: string; stays: Stay[] }) {
  return { lines: (await billable(tx, o.admissionId)).map(packageLine), days: Object.fromEntries((await roomDays(tx, o, false)).covered) };
}
/**
 * At discharge: uses up the room days the packages include, adds packages that were to be billed now, and once the bill exists ties both
 * to it. Everything else on the bill is charged as usual.
 */
export async function packagesAtDischarge(tx: TenantTx, o: { tenantId: string; admissionId: string; patientId: string; branchId: string; stays: Stay[]; by: string }) {
  const { covered, used } = await roomDays(tx, o, true);
  const due = await billable(tx, o.admissionId);
  return {
    lines: due.map(packageLine), coveredDays: (stayId: string) => covered.get(stayId) ?? 0,
    done: async (invoiceId?: string) => {
      await recordUse(tx, o.tenantId, o.by, used, { admissionId: o.admissionId, invoiceId });
      if (invoiceId && due.length) await tx.patientPackage.updateMany({ where: { id: { in: due.map((s) => s.id) } }, data: { invoiceId } });
    },
  };
}

// ───────────── reading and closing ─────────────

type Item = { kind: string; quantity: number; usedQty: number; usedPaise: number; limitPaise: number | null; listPaise: number };
export const unusedOf = (i: Item) => (i.kind === "MEDICINE" ? { left: null, leftPaise: i.limitPaise! - i.usedPaise } : { left: i.quantity - i.usedQty, leftPaise: (i.quantity - i.usedQty) * i.listPaise });
export const saleState = (s: { status: string; expiresOn: Date }) => (s.status === "ACTIVE" && s.expiresOn < todayIst() ? "EXPIRED" : s.status);

/** What the hospital keeps if this package is cancelled today: what was used, at list price, and the package's cancellation fee. */
export function cancelTerms(s: { pricePaise: number; cancelFeePercent: number }, items: Item[], paidPaise: number, waiveFee: boolean) {
  const usedPaise = items.reduce((a, i) => a + i.usedPaise, 0);
  const feePaise = waiveFee ? 0 : Math.round((s.pricePaise * s.cancelFeePercent) / 100);
  const keepPaise = Math.min(s.pricePaise, usedPaise + feePaise);
  return { usedPaise, feePaise, keepPaise, refundPaise: Math.max(0, paidPaise - keepPaise) };
}
