import { z } from "zod";
import { FIELD, LIMIT_FIELDS, type Limit } from "@hms/clinical-safety/icu";
import type { TenantTx } from "@hms/db";

/** What a hospital decides about its intensive care. The numbers are starting points to change; none is taken from a standard, and no alert limits are supplied. */
export interface IcuSettings {
  /** The chart is marked when nothing was written for longer than this and a quarter of an hour. */
  everyMinutes: number;
  /** An entry written down this long after its time is marked as late, with both times. */
  lateMinutes: number;
  /** After somebody answered an alert, the same reading outside the same limit is left alone this long. */
  againMinutes: number;
  limits: Limit[];
  /** The hospital's own sedation scale. No row is shown without one. */
  sedation: { name: string; low: number; high: number } | null;
  /** Which laboratory tests give the values the SOFA score needs. */
  labTests: { platelets?: string; bilirubin?: string; creatinine?: string };
  /** What a ventilator costs. Charged by itself while one is recorded. */
  ventilatorFees: Partial<Record<"INVASIVE" | "NIV" | "HFNC", { feeItemId: string; per: "DAY" | "HOUR" }>>;
}
export const DEFAULT_ICU: IcuSettings = { everyMinutes: 60, lateMinutes: 30, againMinutes: 240, limits: [], sedation: null, labTests: {}, ventilatorFees: {} };
const KEY = "icu_care";
export async function getIcuSettings(tx: TenantTx, tenantId: string): Promise<IcuSettings> {
  return { ...DEFAULT_ICU, ...((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } }))?.value as Partial<IcuSettings> | undefined) };
}
export async function saveIcuSettings(tx: TenantTx, tenantId: string, s: IcuSettings): Promise<void> {
  const value = JSON.parse(JSON.stringify(s)) as object;
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value }, create: { tenantId, key: KEY, value } });
}

const can = new Set(LIMIT_FIELDS.map((f) => f.key));
export const limitInput = z.object({ field: z.string().refine((f) => can.has(f), "No alert can be set for this reading"), low: z.number().optional(), high: z.number().optional(), urgent: z.boolean().optional() })
  .refine((l) => [l.low, l.high].every((v) => v === undefined || (v >= FIELD.get(l.field)!.min && v <= FIELD.get(l.field)!.max)), "This limit lies outside what the chart takes")
  .refine((l) => l.low === undefined || l.high === undefined || l.low < l.high, "The lower limit must be below the upper one");
export const limitList = z.array(limitInput).max(40).refine((l) => new Set(l.map((x) => x.field)).size === l.length, "A reading is there twice");
const minutes = (min: number, max: number) => z.number().int().min(min).max(max);
export const settingsInput = z.object({
  everyMinutes: minutes(15, 240), lateMinutes: minutes(5, 240), againMinutes: minutes(15, 1440), limits: limitList.refine((l) => l.every((x) => x.low !== undefined || x.high !== undefined), "Give a lower or an upper limit"),
  sedation: z.object({ name: z.string().trim().min(2).max(40), low: z.number().int().min(-10).max(100), high: z.number().int().min(-10).max(100) }).refine((s) => s.low < s.high, "The lowest must be below the highest").nullable(),
  labTests: z.object({ platelets: z.string().uuid().optional(), bilirubin: z.string().uuid().optional(), creatinine: z.string().uuid().optional() }),
  ventilatorFees: z.object(Object.fromEntries((["INVASIVE", "NIV", "HFNC"] as const).map((k) => [k, z.object({ feeItemId: z.string().uuid(), per: z.enum(["DAY", "HOUR"]) }).optional()])) as Record<"INVASIVE" | "NIV" | "HFNC", z.ZodOptional<z.ZodObject<{ feeItemId: z.ZodString; per: z.ZodEnum<{ DAY: "DAY"; HOUR: "HOUR" }> }>>>),
});

/** How a laboratory's unit becomes the one the score is written in. Anything else is refused when the test is chosen, not guessed at when a score is made. */
export function labFactor(kind: keyof IcuSettings["labTests"], unit: string | null): number | null {
  const u = (unit ?? "").toLowerCase().replace(/\s+/g, "").replace("μ", "µ").replace(/umol/, "µmol").replace(/³/g, "3").replace(/\^/g, "").replace(/[x×*]/g, "");
  if (kind === "platelets") return ["103/µl", "103/ul", "109/l", "k/µl", "k/ul", "thousand/µl", "thou/µl", "103/cumm", "103/mm3", "1000/µl"].includes(u) ? 1 : ["lakh/µl", "lakhs/µl", "lakh/cumm", "lakhs/cumm", "lakh/ul", "lakhs/ul", "105/µl"].includes(u) ? 100 : ["/µl", "/ul", "/cumm", "/mm3", "cells/µl", "cells/ul", "cells/cumm"].includes(u) ? 0.001 : null;
  // Molar masses: bilirubin 584.66 g/mol, creatinine 113.12 g/mol.
  return u === "mg/dl" ? 1 : u === "µmol/l" ? (kind === "bilirubin" ? 584.66 : 113.12) / 10_000 : null;
}
