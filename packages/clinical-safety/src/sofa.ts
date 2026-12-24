/**
 * The SOFA score (Sequential, first "Sepsis-related", Organ Failure Assessment) for adults: six organ systems, 0 to 4 points each, from the worst
 * readings of 24 hours.
 *
 * Vincent JL, Moreno R, Takala J, et al. The SOFA (Sepsis-related Organ Failure Assessment) score to describe organ dysfunction/failure. Intensive Care
 * Med 1996;22:707-710. The cut-offs below are those of table 1 in Lambden S, Laterre PF, Levy MM, Francois B. The SOFA score: development, utility and
 * challenges of accurate assessment in clinical trials. Crit Care 2019;23:374 (https://doi.org/10.1186/s13054-019-2663-7), which is open access under
 * CC BY 4.0, read against table 1 of Singer M, et al. JAMA 2016;315:801-810 (https://pmc.ncbi.nlm.nih.gov/articles/PMC4968574/), which also says that
 * a catecholamine counts when it ran for at least an hour. The revised SOFA-2 of 2025 has other cut-offs and is not this score.
 *
 * It describes how far organs are failing. It supports the people at the bedside and decides nothing.
 */
export const SOFA_CREDIT = "SOFA: Vincent JL et al., Intensive Care Med 1996;22:707-710. Cut-offs as in Lambden S et al., Crit Care 2019;23:374 (CC BY 4.0). This is not the revised SOFA-2 of 2025. The score supports the team at the bedside; it decides nothing.";

export type System = "RESPIRATION" | "COAGULATION" | "LIVER" | "CIRCULATION" | "NERVOUS" | "KIDNEYS";
export const SYSTEMS: { key: System; label: string }[] = [
  { key: "RESPIRATION", label: "Breathing" }, { key: "COAGULATION", label: "Clotting" }, { key: "LIVER", label: "Liver" }, { key: "CIRCULATION", label: "Circulation" }, { key: "NERVOUS", label: "Brain" }, { key: "KIDNEYS", label: "Kidneys" },
];
export type Points = 0 | 1 | 2 | 3 | 4;

/** `supported`: on a ventilator when the gas was taken. Without support this system gives 2 points at most. Null: nobody can tell, so `respiration` says what is certain. */
export const respiration = (pf: number, supported: boolean): Points => (pf < 100 && supported ? 4 : pf < 200 && supported ? 3 : pf < 300 ? 2 : pf < 400 ? 1 : 0);
export const coagulation = (platelets: number): Points => (platelets < 20 ? 4 : platelets < 50 ? 3 : platelets < 100 ? 2 : platelets < 150 ? 1 : 0);
/** The tables are written to one decimal, so a value is read to one decimal first: 1.95 is 2.0. */
const one = (x: number) => Math.round((x + Number.EPSILON) * 10) / 10;
export const liver = (bilirubin: number): Points => { const b = one(bilirubin); return b >= 12 ? 4 : b >= 6 ? 3 : b >= 2 ? 2 : b >= 1.2 ? 1 : 0; };
export type Agent = "NORADRENALINE" | "ADRENALINE" | "DOPAMINE" | "DOBUTAMINE";
/** Doses in mcg/kg/min that held for at least an hour. */
export const agentPoints = (a: Agent, dose: number): Points => (dose <= 0 ? 0 : a === "DOBUTAMINE" ? 2 : a === "DOPAMINE" ? (dose > 15 ? 4 : dose > 5 ? 3 : 2) : dose > 0.1 ? 4 : 3);
export const pressure = (map: number): Points => (map < 70 ? 1 : 0);
export const nervous = (gcs: number): Points => (gcs < 6 ? 4 : gcs < 10 ? 3 : gcs < 13 ? 2 : gcs < 15 ? 1 : 0);
export const creatininePoints = (creatinine: number): Points => { const c = one(creatinine); return c >= 5 ? 4 : c >= 3.5 ? 3 : c >= 2 ? 2 : c >= 1.2 ? 1 : 0; };
/** Only for a whole day of measured urine. */
export const urinePoints = (ml: number): Points => (ml < 200 ? 4 : ml < 500 ? 3 : 0);

export interface AgentRun { agent: Agent; steps: { at: Date; dose: number }[] }
/** The highest dose of a medicine that held for a full hour and reached into the window. */
export function sustained(run: AgentRun, from: Date, to: Date): number {
  const s = [...run.steps].sort((a, b) => a.at.getTime() - b.at.getTime()).map((x, i, all) => ({ dose: x.dose, a: x.at.getTime(), b: Math.min(all[i + 1]?.at.getTime() ?? Infinity, to.getTime()) })).filter((x) => x.b > x.a);
  let best = 0;
  for (const level of new Set(s.map((x) => x.dose))) if (level > best) {
    let start: number | null = null, end = 0;
    for (const x of [...s, { dose: -1, a: Infinity, b: Infinity }]) {
      if (x.dose >= level && start !== null && x.a === end) end = x.b;
      else { if (start !== null && end - start >= 3_600_000 && end > from.getTime()) best = level; if (x.dose >= level) { start = x.a; end = x.b; } else start = null; }
    }
  }
  return best;
}

export interface SofaInput {
  /** Every arterial gas of the day with the oxygen it was breathed at. `fio2` in percent; null where none was written down close enough. */
  gases: { at: Date; pao2: number; fio2: number | null; supported: boolean }[];
  platelets: { at: Date; value: number }[]; bilirubin: { at: Date; value: number }[]; creatinine: { at: Date; value: number }[];
  maps: { at: Date; value: number; /** Worked out from a cuff pressure. */ fromCuff: boolean }[];
  agents: { agent: Agent; dose: number }[];
  /** A catecholamine ran, but its dose is not known in mcg/kg/min. */
  agentUnknown: string[];
  gcs: { at: Date; total: number }[]; gcsNotTestable: boolean;
  urine: { ml: number; /** The patient was here for the whole 24 hours and no gap was too long. */ complete: boolean; entries: number };
}
export interface Part { system: System; points: Points | null; /** What it is at least, while something is missing. */ atLeast: Points; used: string; missing: string | null; note?: string }
export interface Assumed { system: System; points: Points; reason: string }
export interface Sofa { parts: (Part & { assumed?: { reason: string } })[]; total: number | null; atLeast: number; missing: System[] }

const worst = <T>(list: T[], by: (x: T) => number): T | undefined => list.reduce<T | undefined>((w, x) => (w === undefined || by(x) > by(w) ? x : w), undefined);
/** Two digits are enough for a ratio on screen; the points use the exact number. */
const r = (x: number) => String(Math.round(x));

/** Works the score out. What was not measured is named and scores nothing; a doctor may put points in its place, with the reason, and that is shown too. */
export function sofa(i: SofaInput, assumed: Assumed[] = []): Sofa {
  const parts: Part[] = [];
  const gas = worst(i.gases.filter((g) => g.fio2), (g) => respiration((g.pao2 / g.fio2!) * 100, g.supported) * 10_000 - (g.pao2 / g.fio2!) * 100);
  if (gas) {
    const pf = (gas.pao2 / gas.fio2!) * 100, p = respiration(pf, gas.supported);
    parts.push({ system: "RESPIRATION", points: p, atLeast: p, used: `PaO₂ ${r(gas.pao2)} mmHg on ${r(gas.fio2!)}% oxygen, ratio ${r(pf)}`, missing: null, note: gas.supported ? "On a ventilator at that time" : pf < 200 ? "No ventilator was recorded at that time, so not more than 2 points" : undefined });
    const unread = i.gases.filter((g) => !g.fio2).length, p0 = parts[0]!;
    if (unread) p0.note = [p0.note, `${unread} blood gas${unread > 1 ? "es" : ""} left out: no FiO₂ was written down at that time`].filter(Boolean).join(". ");
  } else parts.push({ system: "RESPIRATION", points: null, atLeast: 0, used: "", missing: i.gases.length ? "FiO₂ at the time of the blood gas" : "An arterial blood gas with FiO₂" });
  const plt = worst(i.platelets, (x) => -x.value);
  parts.push(plt ? { system: "COAGULATION", points: coagulation(plt.value), atLeast: coagulation(plt.value), used: `Platelets ${r(plt.value)} ×10³/µL`, missing: null } : { system: "COAGULATION", points: null, atLeast: 0, used: "", missing: "Platelets" });
  const bil = worst(i.bilirubin, (x) => x.value);
  parts.push(bil ? { system: "LIVER", points: liver(bil.value), atLeast: liver(bil.value), used: `Bilirubin ${one(bil.value)} mg/dL`, missing: null } : { system: "LIVER", points: null, atLeast: 0, used: "", missing: "Bilirubin" });
  const drug = worst(i.agents.filter((a) => a.dose > 0), (a) => agentPoints(a.agent, a.dose) * 1000 + a.dose), low = worst(i.maps, (x) => -x.value);
  const byDrug = drug ? agentPoints(drug.agent, drug.dose) : 0, byMap = low ? pressure(low.value) : 0, circ = Math.max(byDrug, byMap) as Points;
  const known = i.agentUnknown.length === 0 && (byDrug >= 2 || !!low);
  parts.push({ system: "CIRCULATION", points: known ? circ : null, atLeast: circ, missing: known ? null : i.agentUnknown.length ? `The dose of ${i.agentUnknown.join(", ")} in mcg/kg/min` : "Blood pressure",
    used: [drug ? `${drug.agent[0]}${drug.agent.slice(1).toLowerCase()} ${Number(drug.dose.toPrecision(2))} mcg/kg/min` : "", low ? `Lowest mean pressure ${r(low.value)} mmHg${low.fromCuff ? ", worked out from the cuff" : ""}` : ""].filter(Boolean).join(". ") });
  const coma = worst(i.gcs, (x) => -x.total);
  parts.push(coma ? { system: "NERVOUS", points: nervous(coma.total), atLeast: nervous(coma.total), used: `Coma score ${coma.total}`, missing: null, note: i.gcsNotTestable ? "At other times a part could not be tested" : undefined } : { system: "NERVOUS", points: null, atLeast: 0, used: "", missing: i.gcsNotTestable ? "Coma score: a part could not be tested" : "Coma score, all three parts" });
  const cr = worst(i.creatinine, (x) => x.value), byCr = cr ? creatininePoints(cr.value) : 0, byUrine = i.urine.complete ? urinePoints(i.urine.ml) : 0, kid = Math.max(byCr, byUrine) as Points;
  // Creatinine alone is the usual way. Urine alone settles it only at 4 points: below that, a creatinine could still make it worse.
  const kidKnown = !!cr || byUrine === 4;
  parts.push({ system: "KIDNEYS", points: kidKnown ? kid : null, atLeast: kid, missing: kidKnown ? null : "Creatinine", used: [cr ? `Creatinine ${one(cr.value)} mg/dL` : "", i.urine.complete ? `Urine ${r(i.urine.ml)} ml in 24 hours` : ""].filter(Boolean).join(". "), note: i.urine.complete ? undefined : i.urine.entries ? "Urine is not counted: it was not written down for the whole 24 hours" : "No urine was written down" });
  const out = parts.map((p) => { const a = p.points === null ? assumed.find((x) => x.system === p.system) : undefined; return a ? { ...p, points: Math.max(a.points, p.atLeast) as Points, atLeast: Math.max(a.points, p.atLeast) as Points, assumed: { reason: a.reason } } : p; });
  const atLeast = out.reduce((s, p) => s + p.atLeast, 0), missing = out.filter((p) => p.points === null).map((p) => p.system);
  return { parts: out, total: missing.length ? null : atLeast, atLeast, missing };
}
