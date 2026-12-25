import { doseAt, gcsTotal, meanFromCuff } from "@hms/clinical-safety/icu";
import { sofa, sustained, type Agent, type Assumed, type SofaInput } from "@hms/clinical-safety/sofa";
import type { Admission, TenantTx } from "@hms/db";
import { cellsIn, liveFluid } from "./flow";
import { infusionsOf, mixOf } from "./fluids";
import { getIcuSettings, labFactor } from "./settings";

const MIN = 60_000, HOUR = 3_600_000;
/** How long before a blood gas a FiO2 may have been written down and still be taken for the oxygen it was breathed at. Our own choice, shown on the screen, for an intensivist to confirm. */
export const FIO2_WITHIN_MINUTES = 60;
/** A day of urine counts as whole when no gap between two entries is longer than a shift. Our own choice as well. */
export const URINE_GAP_HOURS = 8;

/** Everything the score looks at in the 24 hours before `to`, from what was written down, accepted from a device or released by the laboratory. */
export async function sofaInput(tx: TenantTx, a: Admission, to: Date): Promise<{ from: Date; input: SofaInput }> {
  const from = new Date(to.getTime() - 24 * HOUR), settings = await getIcuSettings(tx, a.tenantId), upTo = new Date(to.getTime() + 1);
  const cells = await cellsIn(tx, a.id, new Date(from.getTime() - FIO2_WITHIN_MINUTES * MIN), upTo, { limits: [], lateMinutes: 1e9 }), day = cells.filter((c) => c.at >= from);
  const of = (field: string, list = day) => list.filter((c) => c.field === field && c.value !== null).map((c) => ({ at: c.at, value: c.value! }));
  const runs = await tx.icuVentilation.findMany({ where: { admissionId: a.id, withdrawnBy: null, kind: { in: ["INVASIVE", "NIV"] }, startedAt: { lte: to } } }), fio2 = of("fio2", cells);
  const gases = of("pao2").map((g) => {
    const near = fio2.filter((f) => f.at <= g.at && g.at.getTime() - f.at.getTime() <= FIO2_WITHIN_MINUTES * MIN).at(-1);
    return { at: g.at, pao2: g.value, fio2: near?.value ?? null, supported: runs.some((v) => v.startedAt <= g.at && (!v.endedAt || v.endedAt >= g.at)) };
  });
  const lab = async (kind: "platelets" | "bilirubin" | "creatinine") => {
    const testId = settings.labTests[kind], typed = of(kind);
    if (!testId) return typed;
    // By the time the sample was taken, which is when the value was true.
    const items = await tx.labOrderItem.findMany({ where: { testId, resultValue: { not: null }, order: { patientId: a.patientId, status: "RELEASED", OR: [{ collectedAt: { gte: from, lte: to } }, { collectedAt: null, releasedAt: { gte: from, lte: to } }] } }, include: { order: { select: { collectedAt: true, releasedAt: true } } } });
    return [...typed, ...items.flatMap((x) => { const f = labFactor(kind, x.unit); return f === null ? [] : [{ at: x.order.collectedAt ?? x.order.releasedAt!, value: Number(x.resultValue) * f }]; })];
  };
  const cuff = of("systolic").flatMap((u) => { const l = of("diastolic").find((x) => x.at.getTime() === u.at.getTime()); return l ? [{ at: u.at, value: meanFromCuff(u.value, l.value), fromCuff: true }] : []; });
  const weight = of("weight", cells).at(-1)?.value ?? (await tx.icuReading.findFirst({ where: { admissionId: a.id, field: "weight", withdrawn: false, correctedBy: { is: null }, at: { lte: to } }, orderBy: { at: "desc" } }))?.value;
  const agents: SofaInput["agents"] = [], agentUnknown: string[] = [];
  // Two syringes of the same medicine one after the other are one infusion for the score.
  const byAgent = new Map<Agent, { at: Date; dose: number | null; run: string }[]>();
  for (const r of await infusionsOf(tx, [a.id])) if (r.i.agent) {
    const mix = { ...mixOf(r.i), doseUnit: "MCG_KG_MIN", weightKg: r.i.weightKg === null ? (weight == null ? null : Number(weight)) : Number(r.i.weightKg) };
    const list = byAgent.get(r.i.agent as Agent) ?? []; byAgent.set(r.i.agent as Agent, list);
    for (const s of r.steps) list.push({ at: s.at, dose: s.rateMlH === 0 ? 0 : doseAt(mix, s.rateMlH)?.dose ?? null, run: r.i.id });
  }
  for (const [agent, list] of byAgent) {
    list.sort((x, y) => x.at.getTime() - y.at.getTime());
    const now = new Map<string, number | null>(), steps = list.map((s) => { now.set(s.run, s.dose); return { at: s.at, dose: [...now.values()].some((d) => d === null) ? null : [...now.values()].reduce<number>((n, d) => n + d!, 0) }; });
    if (steps.some((s) => s.dose === null) && sustained({ agent, steps: steps.map((s) => ({ at: s.at, dose: s.dose === null ? 1 : 0 })) }, from, to) > 0) agentUnknown.push(agent.toLowerCase());
    const dose = sustained({ agent, steps: steps.map((s) => ({ at: s.at, dose: s.dose ?? 0 })) }, from, to);
    if (dose > 0) agents.push({ agent, dose: Number(dose.toPrecision(6)) });
  }
  const parts = new Map<number, Record<string, string | null>>();
  for (const c of day) if (/^gcs[EVM]$/.test(c.field)) parts.set(c.at.getTime(), { ...parts.get(c.at.getTime()), [c.field]: c.choice });
  const sets = [...parts].map(([t, p]) => ({ at: new Date(t), total: gcsTotal(p["gcsE"], p["gcsV"], p["gcsM"]), nt: Object.values(p).includes("NT") }));
  const urine = await tx.fluidEntry.findMany({ where: { admissionId: a.id, direction: "OUT", kind: "URINE", at: { gte: from, lte: to }, ...liveFluid }, select: { at: true, ml: true }, orderBy: { at: "asc" } });
  const marks = [from, ...urine.map((u) => u.at), to], gap = Math.max(...marks.slice(1).map((m, i) => m.getTime() - marks[i]!.getTime()));
  return {
    from, input: {
      gases, platelets: await lab("platelets"), bilirubin: await lab("bilirubin"), creatinine: await lab("creatinine"), maps: [...of("map").map((m) => ({ ...m, fromCuff: false })), ...cuff], agents, agentUnknown,
      gcs: sets.flatMap((s) => (s.total === null ? [] : [{ at: s.at, total: s.total }])), gcsNotTestable: sets.some((s) => s.nt),
      urine: { ml: urine.reduce((n, u) => n + u.ml, 0), entries: urine.length, complete: a.admittedAt <= from && urine.length > 0 && gap <= URINE_GAP_HOURS * HOUR },
    },
  };
}
export async function sofaOf(tx: TenantTx, a: Admission, to: Date, assumed: Assumed[] = []) { const { from, input } = await sofaInput(tx, a, to); return { from, to, ...sofa(input, assumed) }; }
