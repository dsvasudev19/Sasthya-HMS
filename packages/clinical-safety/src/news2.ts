/**
 * National Early Warning Score 2 (NEWS2) for adults in hospital.
 *
 * Reproduced from: Royal College of Physicians. National Early Warning Score (NEWS) 2: Standardising the assessment of acute-illness severity in the
 * NHS. Updated report of a working party. London: RCP, 2017. (Chart 1 for the scores, chart 2 for the levels, chart 4 for the response.)
 * The RCP places no copyright restriction on NEWS2 as long as it is acknowledged, not modified, and its charts are reproduced in colour
 * (https://www.rcp.ac.uk/resources/national-early-warning-score-news-2/); the report expects it in electronic records provided that "the standardised
 * scoring systems and alert thresholds that underpin the NEWS remain unaltered". So nothing in this file may be made a setting.
 *
 * Not for anyone under 16, not in pregnancy (recommendation 2), and to be read with caution after a spinal cord injury. A score supports a clinician's
 * judgement and never replaces it.
 */
export const NEWS2_CREDIT = "Reproduced from: Royal College of Physicians. National Early Warning Score (NEWS) 2: Standardising the assessment of acute-illness severity in the NHS. Updated report of a working party. London: RCP, 2017.";

/** Alert, new Confusion, responds to Voice, responds to Pain, Unresponsive. */
export type Acvpu = "A" | "C" | "V" | "P" | "U";
export interface Observations { respRate?: number; spo2?: number; oxygen?: boolean; systolic?: number; pulse?: number; acvpu?: Acvpu; temperatureC?: number }
export type Parameter = "respRate" | "spo2" | "oxygen" | "systolic" | "pulse" | "acvpu" | "temperatureC";
export const PARAMETERS: { key: Parameter; label: string }[] = [
  { key: "respRate", label: "Breathing rate" }, { key: "spo2", label: "SpO₂" }, { key: "oxygen", label: "Air or oxygen" }, { key: "systolic", label: "Systolic BP" }, { key: "pulse", label: "Pulse" }, { key: "acvpu", label: "Consciousness" }, { key: "temperatureC", label: "Temperature" },
];
export type Points = 0 | 1 | 2 | 3;
/** 1 for most people. 2 only for confirmed hypercapnic respiratory failure with a prescribed target of 88 to 92%, when a competent clinician has decided so and written it down. */
export type Spo2Scale = 1 | 2;

const respRate = (n: number): Points => (n <= 8 ? 3 : n <= 11 ? 1 : n <= 20 ? 0 : n <= 24 ? 2 : 3);
const spo2OnScale1 = (n: number): Points => (n <= 91 ? 3 : n <= 93 ? 2 : n <= 95 ? 1 : 0);
const spo2OnScale2 = (n: number, oxygen: boolean): Points => (n <= 83 ? 3 : n <= 85 ? 2 : n <= 87 ? 1 : n <= 92 || !oxygen ? 0 : n <= 94 ? 1 : n <= 96 ? 2 : 3);
const systolic = (n: number): Points => (n <= 90 ? 3 : n <= 100 ? 2 : n <= 110 ? 1 : n <= 219 ? 0 : 3);
const pulse = (n: number): Points => (n <= 40 ? 3 : n <= 50 ? 1 : n <= 90 ? 0 : n <= 110 ? 1 : n <= 130 ? 2 : 3);
/** The chart is read to one decimal, so 35.04 is 35.0. */
const temperature = (c: number): Points => { const t = Math.round(c * 10) / 10; return t <= 35 ? 3 : t <= 36 ? 1 : t <= 38 ? 0 : t <= 39 ? 1 : 2; };

/** 0 nobody extra; 1 total 1 to 4; 2 one reading scores 3; 3 total 5 or 6; 4 total 7 or more. */
export type Level = 0 | 1 | 2 | 3 | 4;
export interface News2 {
  scale: Spo2Scale;
  points: Partial<Record<Parameter, Points>>;
  /** What was not measured. While anything is missing there is no total. */
  missing: Parameter[];
  total: number | null;
  /** What the readings that are there add up to. With something missing, the real score is this or higher. */
  atLeast: number;
  level: Level;
}

export function news2(o: Observations, scale: Spo2Scale = 1): News2 {
  const points: News2["points"] = {};
  if (o.respRate !== undefined) points.respRate = respRate(o.respRate);
  // On scale 2 a high saturation means something different on oxygen, so it cannot be scored until that is known.
  if (o.spo2 !== undefined && (scale === 1 || o.oxygen !== undefined || o.spo2 <= 92)) points.spo2 = scale === 1 ? spo2OnScale1(o.spo2) : spo2OnScale2(o.spo2, o.oxygen === true);
  if (o.oxygen !== undefined) points.oxygen = o.oxygen ? 2 : 0;
  if (o.systolic !== undefined) points.systolic = systolic(o.systolic);
  if (o.pulse !== undefined) points.pulse = pulse(o.pulse);
  if (o.acvpu !== undefined) points.acvpu = o.acvpu === "A" ? 0 : 3;
  if (o.temperatureC !== undefined) points.temperatureC = temperature(o.temperatureC);
  const missing = PARAMETERS.map((p) => p.key).filter((k) => o[k] === undefined);
  const atLeast = Object.values(points).reduce<number>((a, b) => a + b, 0);
  const red = Object.values(points).some((p) => p === 3);
  const level: Level = atLeast >= 7 ? 4 : atLeast >= 5 ? 3 : red ? 2 : atLeast >= 1 ? 1 : 0;
  return { scale, points, missing, total: missing.length ? null : atLeast, atLeast, level };
}

/** What the RCP asks for at each level (charts 2 and 4, recommendations 38 to 40). `everyMinutes` is the longest gap between observations: a hospital may choose shorter. */
export const RESPONSE: Record<Level, { name: string; everyMinutes: number; continuous?: boolean; who: string }> = {
  0: { name: "Score 0", everyMinutes: 720, who: "Carry on with routine observations." },
  1: { name: "Low", everyMinutes: 360, who: "A registered nurse assesses the patient and decides whether to observe more often or call a doctor." },
  2: { name: "One reading scores 3", everyMinutes: 60, who: "The nurse tells the doctor looking after the patient, who reviews and decides whether to escalate." },
  3: { name: "Medium", everyMinutes: 60, who: "Urgent review by a doctor or a team able to assess acutely ill patients. Think of sepsis." },
  4: { name: "High", everyMinutes: 60, continuous: true, who: "Emergency assessment by a team with critical care skills. Think of moving to a higher level of care. Continuous monitoring." },
};

export type NoScore = "UNDER_16" | "PREGNANT" | "AGE_UNKNOWN" | "ASK_PREGNANCY";
export const NO_SCORE: Record<NoScore, string> = {
  UNDER_16: "No early-warning score: NEWS2 is not for anyone under 16.",
  PREGNANT: "No early-warning score: NEWS2 is not used in pregnancy.",
  AGE_UNKNOWN: "No early-warning score: the patient's age is not recorded.",
  ASK_PREGNANCY: "No early-warning score yet: say whether the patient is pregnant. NEWS2 is not used in pregnancy.",
};
/** Completed years, by the calendar. */
export function ageOn(born: Date, on = new Date()): number {
  const had = on.getUTCMonth() > born.getUTCMonth() || (on.getUTCMonth() === born.getUTCMonth() && on.getUTCDate() >= born.getUTCDate());
  return on.getUTCFullYear() - born.getUTCFullYear() - (had ? 0 : 1);
}
/** Why this patient has no score, or null. Pregnancy is asked about at the ages the WHO calls reproductive (15 to 49) and believed whenever it is recorded. */
export function whyNoScore(p: { dateOfBirth: Date | null; gender: string | null; pregnant: boolean | null }, on = new Date()): NoScore | null {
  if (p.pregnant) return "PREGNANT";
  if (!p.dateOfBirth) return "AGE_UNKNOWN";
  const age = ageOn(p.dateOfBirth, on);
  if (age < 16) return "UNDER_16";
  return p.gender === "FEMALE" && age <= 49 && p.pregnant === null ? "ASK_PREGNANCY" : null;
}
