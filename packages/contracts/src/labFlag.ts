export type LabFlagName = "NORMAL" | "LOW" | "HIGH" | "CRITICAL_LOW" | "CRITICAL_HIGH";
/** Compares a number with its reference and critical limits. Null when there is no reference range: nothing says it is normal. The same rule marks a value while it is typed and when it is saved. */
export function labFlagFor(value: number, t: { refLow: number | null; refHigh: number | null; critLow: number | null; critHigh: number | null }): LabFlagName | null {
  if (t.critLow !== null && value <= t.critLow) return "CRITICAL_LOW";
  if (t.critHigh !== null && value >= t.critHigh) return "CRITICAL_HIGH";
  if (t.refLow !== null && value < t.refLow) return "LOW";
  if (t.refHigh !== null && value > t.refHigh) return "HIGH";
  return t.refLow === null && t.refHigh === null ? null : "NORMAL";
}
