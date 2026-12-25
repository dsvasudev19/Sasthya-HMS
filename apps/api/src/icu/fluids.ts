import { doseAt, infusedMl, type RateStep } from "@hms/clinical-safety/icu";
import type { IcuInfusion, IcuInfusionRate, MedicineOrder, TenantTx } from "@hms/db";

type RateRow = IcuInfusionRate & { was: IcuInfusionRate | null };
/** An infusion with the rates that count, oldest first. */
export interface Run { i: IcuInfusion & { order: MedicineOrder }; rates: RateRow[]; steps: RateStep[]; ended: Date | null }
export async function infusionsOf(tx: TenantTx, admissionIds: string[]): Promise<Run[]> {
  if (!admissionIds.length) return [];
  const rows = await tx.icuInfusion.findMany({ where: { admissionId: { in: admissionIds } }, include: { order: true, rates: true }, orderBy: { createdAt: "asc" } });
  if (!rows.length) return [];
  // A doctor who changes the dose writes a new order in place of the old one. The pump runs on, so what holds for it is the newest.
  const next = new Map((await tx.medicineOrder.findMany({ where: { admissionId: { in: admissionIds }, kind: "INFUSION", replacesId: { not: null } } })).map((o) => [o.replacesId!, o]));
  const newest = (o: MedicineOrder): MedicineOrder => { const n = next.get(o.id); return n ? newest(n) : o; };
  return rows.map(({ rates: all, ...row }) => {
    const i = { ...row, order: newest(row.order) };
    const replaced = new Set(all.map((r) => r.correctsId)), byId = new Map(all.map((r) => [r.id, r]));
    const rates = all.filter((r) => !replaced.has(r.id)).map((r) => ({ ...r, was: r.correctsId ? byId.get(r.correctsId) ?? null : null })).sort((a, b) => a.at.getTime() - b.at.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
    return { i, rates, steps: rates.map((r) => ({ at: r.at, rateMlH: Number(r.rateMlH) })), ended: rates.at(-1)?.ended ? rates.at(-1)!.at : null };
  });
}
export const hourly = (steps: RateStep[], from: Date, to: Date) => infusedMl(steps, from, to);
export const mixOf = (i: IcuInfusion) => ({ amount: i.amount === null ? null : Number(i.amount), amountUnit: i.amountUnit, volumeMl: Number(i.volumeMl), doseUnit: i.doseUnit, weightKg: i.weightKg === null ? null : Number(i.weightKg) });
export const doseOf = (i: IcuInfusion, rate: number) => doseAt(mixOf(i), rate);
