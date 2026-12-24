import { judge, RULES, zOf, type Outcome, type QcPoint, type Rule } from "@hms/clinical-safety/qc";
import type { LabControlTarget, TenantTx } from "@hms/db";
import type { LabSettings } from "@hms/db/lab";
import { todayIst } from "./guards";
import { httpError } from "./util";

export const NO_MACHINE = "by hand";
export const expired = (on: Date) => on.toISOString().slice(0, 10) < todayIst();
/** Controls of one test on one machine are judged together. */
const groupOf = (t: { testId: string; machineId: string | null }) => `${t.testId}:${t.machineId ?? ""}`;

/** Writes down one value of a control and what the rules say of it. Two people entering at once go one after the other, so each sees the other's value. */
export async function recordControl(tx: TenantTx, o: { target: LabControlTarget; branchId: string; value: number; /** Left out: now. */ measuredAt?: Date; by: string | null; runMinutes: number }) {
  const { target: t } = o, runMs = o.runMinutes * 60_000;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lab-qc:${o.branchId}:${groupOf(t)}`}, 0))`;
  // Read after the lock: of two people saving at once, the second one's value is the later one.
  const measuredAt = o.measuredAt ?? new Date();
  const earlier = (await tx.labControlResult.findMany({ where: { withdrawnAt: null, measuredAt: { lte: measuredAt }, target: { endedAt: null, testId: t.testId, machineId: t.machineId, control: { branchId: o.branchId, endedAt: null } } }, include: { target: { select: { controlId: true, mean: true, sd: true } } }, orderBy: [{ measuredAt: "desc" }, { id: "desc" }], take: 200 })).reverse();
  // After a corrective action the counting starts again: a shift that was put right must not go on failing.
  const last = earlier.map((r) => r.outcome === "REJECTED" && !!r.actionAt).lastIndexOf(true);
  const point = (r: (typeof earlier)[number]): QcPoint => ({ material: r.target.controlId, z: zOf(Number(r.value), Number(r.target.mean), Number(r.target.sd)), at: r.measuredAt.getTime() });
  const said = judge(earlier.slice(last + 1).map(point), { material: t.controlId, z: zOf(o.value, Number(t.mean), Number(t.sd)), at: measuredAt.getTime() }, runMs);
  return tx.labControlResult.create({ data: { tenantId: t.tenantId, targetId: t.id, value: o.value, measuredAt, rules: said.rules, outcome: said.outcome, enteredBy: o.by } });
}

export type QcState = "OK" | "FAILED" | "MISSING";
export interface QcGroup { testId: string; machineId: string | null; machine: string | null; state: QcState; words: string }

/** How the controls of a branch stand now, for each test and machine that has any. A corrective action alone passes nothing: a good control after it does. */
export async function qcGroups(tx: TenantTx, branchId: string, s: Pick<LabSettings, "qcValidHours">, testIds?: string[], now = new Date()): Promise<QcGroup[]> {
  const targets = await tx.labControlTarget.findMany({ where: { endedAt: null, control: { branchId, endedAt: null }, OR: [{ machineId: null }, { machine: { endedAt: null } }], ...(testIds ? { testId: { in: testIds } } : {}) }, include: { control: true, machine: { select: { name: true } }, results: { where: { withdrawnAt: null }, orderBy: [{ measuredAt: "desc" }, { id: "desc" }], take: 1 } } });
  const groups = new Map<string, typeof targets>();
  for (const t of targets) groups.set(groupOf(t), [...(groups.get(groupOf(t)) ?? []), t]);
  return [...groups.values()].map((list) => {
    const { testId, machineId, machine } = list[0]!, level = (t: (typeof list)[number]) => `${t.control.name} ${t.control.level}`;
    const since = now.getTime() - s.qcValidHours * 3_600_000, failed = list.find((t) => t.results[0]?.outcome === "REJECTED"), missing = list.find((t) => !t.results[0] || t.results[0].measuredAt.getTime() < since);
    const [state, words]: [QcState, string] = failed ? ["FAILED", `${level(failed)} failed (${failed.results[0]!.rules.join(", ")}) and no good control has followed`]
      : missing ? ["MISSING", `${level(missing)} ${expired(missing.control.expiresOn) ? "has expired" : `was not measured in the last ${s.qcValidHours} hours`}`] : ["OK", ""];
    return { testId, machineId, machine: machine?.name ?? null, state, words };
  });
}

export interface QcProblem { itemId: string; testName: string; state: Exclude<QcState, "OK">; words: string; /** Whether the hospital's rule would hold the release back for it. */ holds: boolean }
/**
 * What is wrong with the controls behind an order's results. The machine is known where its value was accepted. For a value typed by hand one passed control of the
 * test is enough, whichever machine it was measured on; a failed one beside it is still said. A test without any control material is left alone.
 */
export async function qcOfOrder(tx: TenantTx, o: { branchId: string; items: { id: string; testId: string; testName: string; revision: number; outsideLab: string | null }[] }, s: Pick<LabSettings, "qcValidHours">): Promise<QcProblem[]> {
  const items = o.items.filter((i) => !i.outsideLab), groups = items.length ? await qcGroups(tx, o.branchId, s, items.map((i) => i.testId)) : [];
  if (!groups.length) return [];
  const accepted = await tx.labMachineResult.findMany({ where: { itemId: { in: items.map((i) => i.id) }, status: "ACCEPTED" }, select: { itemId: true, machineId: true, revision: true } });
  return items.flatMap((i): QcProblem[] => {
    const all = groups.filter((g) => g.testId === i.testId), on = accepted.find((a) => a.itemId === i.id && a.revision === i.revision)?.machineId, own = on ? all.filter((g) => g.machineId === on) : [];
    const list = own.length ? own : all, bad = list.find((g) => g.state === "FAILED") ?? list.find((g) => g.state === "MISSING"), passed = list.some((g) => g.state === "OK");
    if (!bad || (passed && bad.state === "MISSING")) return [];
    return [{ itemId: i.id, testName: i.testName, state: bad.state as "FAILED" | "MISSING", words: `${bad.machine ? `${bad.machine}: ` : ""}${bad.words}`, holds: !passed }];
  });
}

export const ruleWords = (rules: string[]) => rules.map((r) => `${r}: ${RULES[r as Rule] ?? r}`).join(". ");
export const outcomeWord: Record<Outcome, string> = { OK: "Passed", WARNING: "Warning", REJECTED: "Failed" };
/** Mean, SD (n - 1) and CV of what was measured. */
export function spread(values: number[]) {
  const n = values.length; if (!n) return { n, mean: null, sd: null, cv: null };
  const mean = values.reduce((a, b) => a + b, 0) / n, sd = n > 1 ? Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  return { n, mean, sd, cv: sd === null || mean === 0 ? null : (sd / Math.abs(mean)) * 100 };
}
/** A target of this branch that may be used now. */
export async function usableTarget(tx: TenantTx, where: object) {
  const t = await tx.labControlTarget.findFirst({ where: { endedAt: null, ...where }, include: { control: true, test: { select: { name: true } } } });
  if (!t || t.control.endedAt) throw httpError(404, "This control is no longer in use");
  if (expired(t.control.expiresOn)) throw httpError(409, `${t.control.name} ${t.control.level}, lot ${t.control.lot}, has expired. Open a new lot and set its targets.`, { code: "CONTROL_EXPIRED" });
  return t;
}
