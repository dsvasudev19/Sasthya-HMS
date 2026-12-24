/**
 * The multi-rule procedure for controls: Westgard JO, Barry PL, Hunt MR, Groth T. A multi-rule Shewhart chart for quality control in clinical chemistry. Clin Chem
 * 1981;27:493-501, with the wording of its author's page https://westgard.com/mltirule.htm:
 *   1-2s  one control beyond mean ± 2s: a warning, look closely
 *   1-3s  one control beyond mean ± 3s
 *   2-2s  two consecutive controls beyond the same mean + 2s or the same mean - 2s
 *   R-4s  one control of a run above mean + 2s and another below mean - 2s; only within a run
 *   4-1s  four consecutive controls beyond the same mean + 1s or the same mean - 1s
 *   10x   ten consecutive controls on one side of the mean
 * Our reading where the page leaves room: "consecutive" is looked at within one material and also across the materials of the same test and machine, for 2-2s across
 * materials only within a run. 4-1s and 10x reject by themselves, without waiting for a 1-2s before them (the page calls this the modern version). Exactly on a line is
 * not beyond it, and a value exactly on the mean lies on neither side.
 */
export const RULES = {
  "1-2s": "One value is more than 2 SD from the mean", "1-3s": "One value is more than 3 SD from the mean", "2-2s": "Two values in a row are more than 2 SD off on the same side",
  "R-4s": "In one run, one value is above 2 SD and another below", "4-1s": "Four values in a row are more than 1 SD off on the same side", "10x": "Ten values in a row are on the same side of the mean",
} as const;
export type Rule = keyof typeof RULES;
export type Outcome = "OK" | "WARNING" | "REJECTED";
/** One value of a control: of which material, how many SD from its mean, and when. */
export interface QcPoint { material: string; z: number; at: number }

/** Free of what computers do to decimals: (5.3 - 5) / 0.1 is 3, not 2.9999999999999982. */
export const zOf = (value: number, mean: number, sd: number) => Number(((value - mean) / sd).toFixed(6));

/**
 * Judges the newest value against the ones before it: values of the same test on the same machine, oldest first, without those taken out and without those from before
 * the last corrective action. `runMs` is how close together two controls must be measured to count as one run.
 */
export function judge(before: QcPoint[], now: QcPoint, runMs: number): { outcome: Outcome; rules: Rule[] } {
  const all = [...before, now], own = all.filter((p) => p.material === now.material), run = all.filter((p) => Math.abs(now.at - p.at) <= runMs), rules: Rule[] = [];
  const sameSide = (list: QcPoint[], n: number, beyond: number) => { const l = list.slice(-n); return l.length === n && (l.every((p) => p.z > beyond) || l.every((p) => p.z < -beyond)); };
  if (Math.abs(now.z) > 3) rules.push("1-3s");
  if (sameSide(own, 2, 2) || sameSide(run, 2, 2)) rules.push("2-2s");
  if (Math.abs(now.z) > 2 && run.some((p) => (now.z > 0 ? p.z < -2 : p.z > 2))) rules.push("R-4s");
  if (sameSide(own, 4, 1) || sameSide(all, 4, 1)) rules.push("4-1s");
  if (sameSide(own, 10, 0) || sameSide(all, 10, 0)) rules.push("10x");
  if (rules.length) return { outcome: "REJECTED", rules };
  return Math.abs(now.z) > 2 ? { outcome: "WARNING", rules: ["1-2s"] } : { outcome: "OK", rules: [] };
}
