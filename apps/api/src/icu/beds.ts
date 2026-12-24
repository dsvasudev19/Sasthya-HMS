import type { FastifyRequest } from "fastify";
import { VENTILATION, type VentKind } from "@hms/clinical-safety/icu";
import type { TenantTx } from "@hms/db";
import { staff } from "../guards";
import { infusionsOf } from "./fluids";
import { getIcuSettings } from "./settings";

export const ICU_WARDS = ["ICU", "NICU"];
/** Every bed of an intensive care ward, and any other bed that was marked. */
export const isIntensive = (b: { intensive: boolean; ward: { kind: string } }) => b.intensive || ICU_WARDS.includes(b.ward.kind);
export const intensiveBeds = { OR: [{ intensive: true }, { ward: { kind: { in: ICU_WARDS } } }] };

/** 24-hour blocks counted from the first time a ventilator ran that have ventilator time in them. Two times on it in one day are one day. */
export function ventDays(runs: { from: Date; to: Date }[]): number {
  if (!runs.length) return 0;
  const first = Math.min(...runs.map((r) => r.from.getTime())), blocks = new Set<number>();
  for (const r of runs) for (let b = Math.floor((r.from.getTime() - first) / 86_400_000); first + b * 86_400_000 < Math.max(r.to.getTime(), r.from.getTime() + 1); b++) blocks.add(b);
  return blocks.size;
}
export const ventHours = (runs: { from: Date; to: Date }[]) => Math.max(runs.length ? 1 : 0, Math.ceil(runs.reduce((n, r) => n + r.to.getTime() - r.from.getTime(), 0) / 3_600_000 - 1e-9));

const MISTAKE = "The ventilator was recorded by mistake";
/**
 * Keeps the charge for a ventilator up to date: one line for each way of ventilating, on the stay's running charges, made when it starts and counted
 * again with every entry until it stops. The line belongs to the first time it ran, so it can never be there twice. Once it is on a bill, or somebody
 * waived it, it is left alone.
 */
export async function settleVentilator(tx: TenantTx, req: FastifyRequest, admissionId: string, now = new Date()): Promise<void> {
  const { tid: tenantId, sub } = staff(req), all = await tx.icuVentilation.findMany({ where: { admissionId }, orderBy: [{ startedAt: "asc" }, { id: "asc" }] });
  if (!all.length) return;
  const { ventilatorFees } = await getIcuSettings(tx, tenantId);
  for (const kind of Object.keys(VENTILATION) as VentKind[]) {
    const mine = all.filter((v) => v.kind === kind);
    if (!mine.length) continue;
    const rows = await tx.admissionCharge.findMany({ where: { admissionId, sourceType: { in: ["VENT_DAY", "VENT_HOUR"] }, sourceId: { in: mine.map((v) => v.id) } } });
    const have = rows.find((r) => r.status !== "WAIVED" || r.reason !== MISTAKE);
    if (have && have.status !== "PENDING") continue;
    const runs = mine.filter((v) => !v.withdrawnBy).map((v) => ({ from: v.startedAt, to: v.endedAt ?? now })), count = (hour: boolean) => (hour ? ventHours(runs) : ventDays(runs));
    if (have) {
      const quantity = count(have.sourceType === "VENT_HOUR");
      if (!quantity) await tx.admissionCharge.update({ where: { id: have.id }, data: { status: "WAIVED", reason: MISTAKE, decidedBy: sub, decidedAt: now } });
      else if (quantity !== have.quantity) await tx.admissionCharge.update({ where: { id: have.id }, data: { quantity } });
      continue;
    }
    const f = ventilatorFees[kind], hour = f?.per === "HOUR", fee = f && runs.length ? await tx.feeItem.findFirst({ where: { id: f.feeItemId, active: true, pricePaise: { gt: 0 } } }) : null;
    if (fee) await tx.admissionCharge.create({ data: { tenantId, admissionId, sourceType: hour ? "VENT_HOUR" : "VENT_DAY", sourceId: mine.find((v) => !v.withdrawnBy)!.id, feeItemId: fee.id, description: `${fee.name}, ${hour ? "hours" : "days"}`, quantity: count(hour), unitPaise: fee.pricePaise, createdBy: sub } });
  }
}

/** The patient leaves the hospital: whatever still ran ends now, before the bill is made. Lines stay as they are, since some go home with the patient. */
export async function closeIcu(tx: TenantTx, req: FastifyRequest, admissionId: string, now: Date): Promise<void> {
  const { tid: tenantId, sub } = staff(req);
  await tx.icuVentilation.updateMany({ where: { admissionId, endedAt: null, withdrawnBy: null }, data: { endedAt: now, endedBy: sub, endNote: "Discharged" } });
  for (const r of await infusionsOf(tx, [admissionId])) if (!r.ended) await tx.icuInfusionRate.create({ data: { tenantId, infusionId: r.i.id, at: now, rateMlH: 0, dose: null, ended: true, note: "Discharged", recordedBy: sub } });
  await settleVentilator(tx, req, admissionId, now);
}
