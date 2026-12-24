/**
 * What the intensive care chart knows about its readings: names, units and the widest values it takes, and the arithmetic of infusions and pressures.
 * The limits here catch a slip of the finger (a missing point, a swapped pair). They say nothing about what is healthy, and none of them raises an alert.
 */

export type Group = "HEART" | "BREATHING" | "GASES" | "NEURO" | "LAB" | "BODY";
export const GROUPS: { key: Group; label: string }[] = [
  { key: "HEART", label: "Heart and circulation" }, { key: "BREATHING", label: "Breathing and ventilator" }, { key: "GASES", label: "Blood gas" }, { key: "NEURO", label: "Brain and sedation" }, { key: "LAB", label: "Laboratory values" }, { key: "BODY", label: "Body" },
];
export interface FieldDef {
  key: string; group: Group; label: string; /** Fits a narrow column of the printed chart. */ short: string; unit: string; min: number; max: number; decimals: number;
  /** Kept with the ward's own observations, so that the early-warning score and the ward's screens see it too. */
  ward?: boolean;
  /** Chosen from a list instead of typed. For a part of the coma scale, the list has numbers and NT. */
  choices?: { value: string; label: string }[];
  /** A device may send it. */
  device?: boolean;
}
const n = (key: string, group: Group, label: string, short: string, unit: string, min: number, max: number, decimals = 0, more: Partial<FieldDef> = {}): FieldDef => ({ key, group, label, short, unit, min, max, decimals, ...more });
const pick = (key: string, group: Group, label: string, short: string, choices: [string, string][], more: Partial<FieldDef> = {}): FieldDef => ({ key, group, label, short, unit: "", min: 0, max: 0, decimals: 0, choices: choices.map(([value, l]) => ({ value, label: l })), ...more });
const W = { ward: true, device: true }, D = { device: true };
const NT: [string, string] = ["NT", "Cannot be tested"];
const PUPIL: [string, string][] = [["BRISK", "Brisk"], ["SLUGGISH", "Sluggish"], ["NONE", "No reaction"], NT];

/**
 * The Glasgow Coma Scale (Teasdale and Jennett, Lancet 1974; the wording of 2014) may be used in clinical care at no cost and without a licence, with
 * credit to the University of Glasgow: https://glasgowcomascale.org/permissions
 */
export const GCS_CREDIT = "Glasgow Coma Scale: University of Glasgow (Teasdale and Jennett, 1974), glasgowcomascale.org.";
export const FIELDS: FieldDef[] = [
  n("pulse", "HEART", "Pulse", "Pulse", "/min", 20, 250, 0, W),
  n("systolic", "HEART", "Cuff BP, upper", "Cuff sys", "mmHg", 40, 300, 0, W), n("diastolic", "HEART", "Cuff BP, lower", "Cuff dia", "mmHg", 20, 200, 0, W),
  n("abpSystolic", "HEART", "Arterial BP, upper", "Art sys", "mmHg", 20, 300, 0, D), n("abpDiastolic", "HEART", "Arterial BP, lower", "Art dia", "mmHg", 10, 200, 0, D),
  n("map", "HEART", "Mean BP (MAP)", "MAP", "mmHg", 10, 250, 0, D), n("cvp", "HEART", "Venous (CVP)", "CVP", "mmHg", -10, 50, 0, D),
  n("temperatureC", "HEART", "Temperature", "Temp", "°C", 30, 45, 1, W),
  n("spo2", "BREATHING", "SpO₂", "SpO₂", "%", 50, 100, 0, W), n("respRate", "BREATHING", "Breathing rate, total", "Resp rate", "/min", 4, 80, 0, W),
  pick("ventMode", "BREATHING", "Ventilator mode", "Mode", [["VC", "VC: volume control"], ["PC", "PC: pressure control"], ["PRVC", "PRVC: volume-targeted pressure control"], ["SIMV", "SIMV"], ["PS", "PS: pressure support"], ["CPAP", "CPAP"], ["BIPAP", "BiPAP"], ["APRV", "APRV"], ["HFOV", "HFOV"], ["OTHER", "Another mode"]]),
  n("fio2", "BREATHING", "FiO₂", "FiO₂", "%", 21, 100, 0, D), n("peep", "BREATHING", "PEEP", "PEEP", "cmH₂O", 0, 40, 0, D),
  n("pressureSupport", "BREATHING", "Pressure support", "PS", "cmH₂O", 0, 60, 0, D), n("rateSet", "BREATHING", "Rate set on the ventilator", "Rate set", "/min", 0, 120, 0, D),
  n("tidalSet", "BREATHING", "Tidal volume, set", "TV set", "ml", 2, 2000, 0, D), n("tidalOut", "BREATHING", "Tidal volume, breathed out", "TV out", "ml", 2, 2000, 0, D),
  n("minuteVolume", "BREATHING", "Minute volume", "Min vol", "L/min", 0.1, 60, 1, D), n("peakPressure", "BREATHING", "Peak pressure", "Peak", "cmH₂O", 0, 100, 0, D),
  n("plateau", "BREATHING", "Plateau pressure", "Plateau", "cmH₂O", 0, 100, 0, D), n("etco2", "BREATHING", "End-tidal CO₂", "EtCO₂", "mmHg", 0, 150, 0, D),
  n("ph", "GASES", "pH, arterial", "pH", "", 6.5, 8, 2), n("pao2", "GASES", "PaO₂", "PaO₂", "mmHg", 10, 700, 0), n("paco2", "GASES", "PaCO₂", "PaCO₂", "mmHg", 5, 250, 0),
  n("hco3", "GASES", "Bicarbonate", "HCO₃", "mmol/L", 1, 70, 1), n("baseExcess", "GASES", "Base excess", "BE", "mmol/L", -40, 40, 1), n("lactate", "GASES", "Lactate", "Lactate", "mmol/L", 0.1, 40, 1),
  n("sodium", "GASES", "Sodium", "Na", "mmol/L", 90, 200, 0), n("potassium", "GASES", "Potassium", "K", "mmol/L", 1, 12, 1),
  pick("acvpu", "NEURO", "Consciousness (ACVPU)", "ACVPU", [["A", "Alert"], ["C", "New confusion"], ["V", "Responds to voice"], ["P", "Responds to pain"], ["U", "Unresponsive"]], { ward: true }),
  pick("gcsE", "NEURO", "GCS, eyes", "GCS E", [["4", "Spontaneous"], ["3", "To sound"], ["2", "To pressure"], ["1", "None"], NT]),
  pick("gcsV", "NEURO", "GCS, voice", "GCS V", [["5", "Orientated"], ["4", "Confused"], ["3", "Words"], ["2", "Sounds"], ["1", "None"], NT]),
  pick("gcsM", "NEURO", "GCS, movement", "GCS M", [["6", "Obeys commands"], ["5", "Localising"], ["4", "Normal flexion"], ["3", "Abnormal flexion"], ["2", "Extension"], ["1", "None"], NT]),
  n("pupilL", "NEURO", "Left pupil", "Pupil L", "mm", 1, 9), pick("reactL", "NEURO", "Left pupil, to light", "Light L", PUPIL),
  n("pupilR", "NEURO", "Right pupil", "Pupil R", "mm", 1, 9), pick("reactR", "NEURO", "Right pupil, to light", "Light R", PUPIL),
  // The scale is the hospital's own (its name and range are in the settings); without one the row is not shown. None is supplied: the common ones have owners.
  n("sedation", "NEURO", "Sedation", "Sedation", "", -10, 100),
  n("painScore", "NEURO", "Pain, 0 to 10", "Pain", "", 0, 10, 0, { ward: true }),
  n("glucose", "LAB", "Blood sugar", "Sugar", "mg/dL", 10, 1000, 0, { ward: true }),
  n("platelets", "LAB", "Platelets", "Platelets", "×10³/µL", 1, 2000, 0), n("bilirubin", "LAB", "Bilirubin, total", "Bilirubin", "mg/dL", 0.1, 80, 1), n("creatinine", "LAB", "Creatinine", "Creatinine", "mg/dL", 0.1, 40, 1),
  n("weight", "BODY", "Weight", "Weight", "kg", 0.3, 400, 1),
];
export const FIELD: ReadonlyMap<string, FieldDef> = new Map(FIELDS.map((f) => [f.key, f]));
export const WARD_FIELDS = FIELDS.filter((f) => f.ward).map((f) => f.key);

/** Why a value cannot be taken, in words, or null. `v` is a number, or the chosen word. */
export function whyNot(key: string, v: number | string): string | null {
  const f = FIELD.get(key);
  if (!f) return "This chart has no such reading";
  if (f.choices) return f.choices.some((c) => c.value === String(v)) ? null : `Choose one of the answers for ${f.label}`;
  if (typeof v !== "number" || !Number.isFinite(v)) return `${f.label}: write a number`;
  if (v < f.min || v > f.max) return `${f.label}: ${v} ${f.unit} cannot be right. It takes ${f.min} to ${f.max}${f.unit ? ` ${f.unit}` : ""}.`;
  return Math.abs(v * 10 ** f.decimals - Math.round(v * 10 ** f.decimals)) > 1e-6 ? `${f.label}: ${f.decimals ? `at most ${f.decimals} digit${f.decimals > 1 ? "s" : ""} after the point` : "a whole number"}` : null;
}
/** Pairs that contradict each other, in one set of readings. */
export function mismatch(v: Record<string, number | string | undefined>): { field: string; message: string } | null {
  const g = (k: string) => (typeof v[k] === "number" ? (v[k] as number) : undefined), less = (a: string, b: string, message: string) => { const x = g(a), y = g(b); return x !== undefined && y !== undefined && x >= y ? { field: a, message } : null; };
  return less("diastolic", "systolic", "The lower cuff pressure must be below the upper one") ?? less("abpDiastolic", "abpSystolic", "The lower arterial pressure must be below the upper one")
    ?? ((g("map") !== undefined && ((g("abpSystolic") ?? 999) < g("map")! || (g("abpDiastolic") ?? -999) > g("map")!)) ? { field: "map", message: "The mean pressure must lie between the lower and the upper one" } : null)
    ?? ((g("peep") ?? 0) > (g("peakPressure") ?? 999) ? { field: "peep", message: "PEEP cannot be higher than the peak pressure" } : null);
}

/** Mean arterial pressure from a cuff, by the usual rule: lower + (upper - lower) / 3. */
export const meanFromCuff = (upper: number, lower: number) => Math.round(lower + (upper - lower) / 3);
/** The coma score, only when all three parts were tested. */
export function gcsTotal(e?: string | null, v?: string | null, m?: string | null): number | null {
  const parts = [e, v, m].map((x) => (x && x !== "NT" ? Number(x) : NaN));
  return parts.some(Number.isNaN) ? null : parts.reduce((a, b) => a + b, 0);
}

// ───────────── infusions: arithmetic and nothing else ─────────────

export const AMOUNT_UNITS = ["mg", "mcg", "g", "units", "mmol"] as const;
export type AmountUnit = (typeof AMOUNT_UNITS)[number];
type Family = "MASS" | "UNITS" | "MOLES";
const IN_BASE: Record<AmountUnit, [Family, number]> = { mcg: ["MASS", 1], mg: ["MASS", 1000], g: ["MASS", 1_000_000], units: ["UNITS", 1], mmol: ["MOLES", 1] };
export const DOSE_UNITS = {
  ML_H: { label: "ml/h", family: null, per: 1, kg: false, minutes: false }, MCG_KG_MIN: { label: "mcg/kg/min", family: "MASS", per: 1, kg: true, minutes: true }, MCG_KG_H: { label: "mcg/kg/h", family: "MASS", per: 1, kg: true, minutes: false },
  MCG_MIN: { label: "mcg/min", family: "MASS", per: 1, kg: false, minutes: true }, MG_KG_H: { label: "mg/kg/h", family: "MASS", per: 1000, kg: true, minutes: false }, MG_MIN: { label: "mg/min", family: "MASS", per: 1000, kg: false, minutes: true }, MG_H: { label: "mg/h", family: "MASS", per: 1000, kg: false, minutes: false },
  UNITS_H: { label: "units/h", family: "UNITS", per: 1, kg: false, minutes: false }, UNITS_KG_H: { label: "units/kg/h", family: "UNITS", per: 1, kg: true, minutes: false }, UNITS_MIN: { label: "units/min", family: "UNITS", per: 1, kg: false, minutes: true }, MMOL_H: { label: "mmol/h", family: "MOLES", per: 1, kg: false, minutes: false },
} as const satisfies Record<string, { label: string; family: Family | null; per: number; kg: boolean; minutes: boolean }>;
export type DoseUnit = keyof typeof DOSE_UNITS;
export interface Mix { amount?: number | null; amountUnit?: string | null; volumeMl: number; doseUnit: string; weightKg?: number | null }
const tidy = (x: number) => String(Number(x.toPrecision(6)));

/** Why this mixture cannot be worked out in this unit, or null. */
export function mixProblem(m: Mix): string | null {
  const u = DOSE_UNITS[m.doseUnit as DoseUnit];
  if (!u) return "Choose how the dose is counted";
  if (!(m.volumeMl > 0)) return "Write how many ml are in the syringe or bag";
  if (u.family === null) return null;
  const a = IN_BASE[m.amountUnit as AmountUnit];
  if (!m.amount || !a) return "Write how much medicine is in the syringe or bag";
  if (a[0] !== u.family) return `${m.amountUnit} cannot be counted in ${u.label}`;
  return u.kg && !m.weightKg ? "Write the weight the dose is worked out for" : null;
}
/** The dose at a rate, and the sum in words so that a person can check it. Null where the unit is ml/h or something is missing. */
export function doseAt(m: Mix, rateMlH: number): { dose: number; formula: string } | null {
  const u = DOSE_UNITS[m.doseUnit as DoseUnit];
  if (!u || u.family === null || mixProblem(m)) return null;
  const perMl = (m.amount! * IN_BASE[m.amountUnit as AmountUnit][1]) / u.per / m.volumeMl, word = u.label.split("/")[0]!;
  const dose = (rateMlH * perMl) / (u.kg ? m.weightKg! : 1) / (u.minutes ? 60 : 1);
  return { dose, formula: `${tidy(rateMlH)} ml/h × ${tidy(perMl)} ${word}/ml${u.kg ? ` ÷ ${tidy(m.weightKg!)} kg` : ""}${u.minutes ? " ÷ 60 min" : ""} = ${tidy(Number(dose.toPrecision(3)))} ${u.label}` };
}

export interface RateStep { at: Date; rateMlH: number }
/** What ran in between two times, in ml: each rate times how long it held. The last rate holds until `now`. */
export function infusedMl(steps: RateStep[], from: Date, to: Date, now = new Date()): number {
  const s = [...steps].sort((a, b) => a.at.getTime() - b.at.getTime()), end = Math.min(to.getTime(), now.getTime());
  return s.reduce((ml, x, i) => { const a = Math.max(x.at.getTime(), from.getTime()), b = Math.min(s[i + 1]?.at.getTime() ?? Infinity, end); return b > a ? ml + (x.rateMlH * (b - a)) / 3_600_000 : ml; }, 0);
}

// ───────────── lines, tubes and ventilation ─────────────

export const LINES = {
  ETT: "Breathing tube (ETT)", TRACHEOSTOMY: "Tracheostomy", CENTRAL_LINE: "Central venous line", ARTERIAL_LINE: "Arterial line", PERIPHERAL_LINE: "Peripheral cannula", DIALYSIS_LINE: "Dialysis catheter", URINARY_CATHETER: "Urinary catheter", FEEDING_TUBE: "Feeding tube (NG, OG)", CHEST_DRAIN: "Chest drain", SURGICAL_DRAIN: "Surgical drain", EPIDURAL: "Epidural catheter", PACING_WIRE: "Pacing wire", OTHER: "Other",
} as const;
export type LineKind = keyof typeof LINES;
export const VENTILATION = { INVASIVE: "Ventilator through a tube", NIV: "Mask ventilation (NIV, CPAP)", HFNC: "High-flow nasal oxygen" } as const;
export type VentKind = keyof typeof VENTILATION;
const IST = 5.5 * 3_600_000, day = (d: Date) => Math.floor((d.getTime() + IST) / 86_400_000);
/** Days in place by the calendar in India: the day it went in is day 1. */
export const lineDay = (inserted: Date, on: Date) => Math.max(1, day(on) - day(inserted) + 1);

// ───────────── limits that raise an alert ─────────────

export interface Limit { field: string; low?: number; high?: number; /** Everyone on the ward is told at once, not only the patient's doctor. */ urgent?: boolean }
export const LIMIT_FIELDS = FIELDS.filter((f) => !f.choices && f.key !== "weight");
export const outsideOf = (l: Limit, v: number): "LOW" | "HIGH" | null => (l.low !== undefined && v < l.low ? "LOW" : l.high !== undefined && v > l.high ? "HIGH" : null);
/** The hospital's own limits, with the patient's in their place where a doctor set one. A patient's limit without numbers switches that reading off. */
export function limitsFor(hospital: Limit[], patient: Limit[]): Limit[] {
  const own = new Set(patient.map((l) => l.field));
  return [...hospital.filter((l) => !own.has(l.field)), ...patient].filter((l) => l.low !== undefined || l.high !== undefined);
}
