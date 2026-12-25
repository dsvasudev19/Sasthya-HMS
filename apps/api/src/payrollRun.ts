import {
  arrearsFor, computeSlip, countDays, monthDays, monthText, nextPeriod, taxYearOf, toRupee, type DayFacts, type PayrollRules, type SlipInput, type SlipLine, type Structure,
} from "@hms/billing-core";
import { istDate } from "@hms/contracts";
import type { Payslip, PayslipLine, PayProfile, PayrollRun, Prisma, TenantTx } from "@hms/db";
import { httpError } from "./util";

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
export const firstDay = (period: string) => `${period}-01`;
export const lastDay = (period: string) => `${period}-${String(monthDays(period)).padStart(2, "0")}`;
export const FINISHED = ["APPROVED", "LOCKED"];

/** One payroll at a time in a hospital: two people preparing the same month would each miss what the other did. */
export const holdPayroll = (tx: TenantTx, tenantId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payroll:${tenantId}`}, 0))`;

/** The rules the accountant confirmed for a month: the newest that had begun by its last day. */
export async function rulesFor(tx: TenantTx, period: string): Promise<{ id: string; rules: PayrollRules } | null> {
  const r = await tx.payrollRule.findFirst({ where: { effectiveFrom: { lte: utc(lastDay(period)) } }, orderBy: [{ effectiveFrom: "desc" }, { confirmedAt: "desc" }] });
  return r && { id: r.id, rules: r.rules as unknown as PayrollRules };
}
export const structuresOf = (rows: { effectiveFrom: Date; components: unknown }[]): Structure[] => rows.map((s) => ({ effectiveFrom: ymd(s.effectiveFrom), components: s.components as Structure["components"] }));

export const employedIn = (period: string) => ({ joinedOn: { lte: utc(lastDay(period)) }, OR: [{ leftOn: null }, { leftOn: { gte: utc(firstDay(period)) } }] });
type Who = SlipInput["who"];
/** Kept with every payslip, so that arrears for that month can be worked out the way the month itself was. */
interface Kept { half: number[]; who: Who }
const toLine = (l: PayslipLine): SlipLine => ({ kind: l.kind as SlipLine["kind"], code: l.code, label: l.label, amountPaise: l.amountPaise, countsAsWages: l.countsAsWages, taxable: l.taxable, source: l.source as SlipLine["source"], forPeriod: l.forPeriod });

async function daysOf(tx: TenantTx, ids: string[], period: string): Promise<(id: string) => DayFacts> {
  const from = utc(firstDay(period)), to = utc(lastDay(period)), date = { gte: from, lte: to };
  const [att, shifts, leave] = [await tx.attendance.findMany({ where: { identityId: { in: ids }, date }, select: { identityId: true, date: true } }), await tx.shift.findMany({ where: { identityId: { in: ids }, date, kind: { not: "ON_CALL" } }, select: { identityId: true, date: true } }), await tx.leaveRequest.findMany({ where: { identityId: { in: ids }, status: "APPROVED", fromDate: { lte: to }, toDate: { gte: from } }, select: { identityId: true, fromDate: true, toDate: true, kind: true } })];
  return (id) => {
    const off = new Map<string, string>();
    for (const l of leave.filter((x) => x.identityId === id)) for (let d = l.fromDate < from ? from : l.fromDate; d <= l.toDate && d <= to; d = new Date(d.getTime() + 86_400_000)) off.set(ymd(d), l.kind);
    return { attended: new Set(att.filter((x) => x.identityId === id).map((x) => ymd(x.date))), rostered: new Set(shifts.filter((x) => x.identityId === id).map((x) => ymd(x.date))), leave: off };
  };
}

/**
 * Works out every payslip of a draft again from what is entered now: days, salaries, months already paid. What somebody typed for this month (corrected days,
 * extra lines) is kept. Answers whether any figure changed, so that nobody signs off numbers they have not seen.
 */
export async function calculate(tx: TenantTx, run: PayrollRun, names: (id: string) => string | null, only?: string): Promise<{ changed: boolean; people: number }> {
  if (run.status !== "DRAFT") throw httpError(409, "Only a draft can be worked out again");
  const { tenantId, period } = run, rule = await tx.payrollRule.findUniqueOrThrow({ where: { id: run.ruleId } }), rules = rule.rules as unknown as PayrollRules, today = istDate();
  const old = await tx.payslip.findMany({ where: { runId: run.id }, include: { payslipLines: true } });
  // Someone paid their final settlement in this month is not paid again by the monthly payroll.
  const settled = run.kind === "MONTHLY" ? (await tx.payslip.findMany({ where: { period, run: { kind: "FINAL", status: { not: "CANCELLED" } } }, select: { identityId: true } })).map((s) => s.identityId) : [];
  const people = await tx.payProfile.findMany({ where: { ...(only ? { identityId: only } : run.kind === "FINAL" ? { identityId: { in: old.map((s) => s.identityId) } } : {}), ...employedIn(period), NOT: { identityId: { in: settled } } }, orderBy: { employeeNo: "asc" } });
  const ids = people.map((p) => p.identityId), facts = await daysOf(tx, ids, period);
  const structures = await tx.salaryStructure.findMany({ where: { identityId: { in: ids } }, orderBy: [{ effectiveFrom: "asc" }, { setAt: "asc" }] });
  const before = await tx.payslip.findMany({ where: { identityId: { in: ids }, runId: { not: run.id }, run: { status: { in: FINISHED } }, period: { gte: nextPeriod(period, -12), lte: period } }, include: { payslipLines: true, run: { include: { rule: true } } } });
  const gone = old.filter((s) => !only && !ids.includes(s.identityId));
  if (gone.length) { await tx.payslipLine.deleteMany({ where: { payslipId: { in: gone.map((s) => s.id) } } }); await tx.payslip.deleteMany({ where: { id: { in: gone.map((s) => s.id) } } }); }
  let changed = gone.length > 0;

  for (const p of people) {
    const mine = structuresOf(structures.filter((s) => s.identityId === p.identityId)), paid = before.filter((s) => s.identityId === p.identityId), slip = old.find((s) => s.identityId === p.identityId);
    const d = countDays(period, ymd(p.joinedOn), p.leftOn && ymd(p.leftOn), facts(p.identityId), rules.unpaidLeave, today), counted = d.half.filter((h) => h > 0).reduce((a, h) => a + h, 0), employedHalf = d.count.employed * 2;
    const fixed = slip?.daysBy ? Math.min(slip.paidHalfDays, employedHalf) : undefined;
    const who: Who = { pfMember: p.pfMember, pfOnFull: p.pfOnFull, epsMember: p.epsMember, esiMember: p.esiMember, ptState: p.ptState, gender: p.gender, tdsMode: p.tdsMode as Who["tdsMode"], tdsMonthlyPaise: p.tdsMonthlyPaise, hasPan: !!p.panLast4, leaving: run.kind === "FINAL" };
    const extra = (slip?.payslipLines ?? []).filter((l) => l.source === "MANUAL").map(toLine);
    const arrears: SlipLine[] = []; let overpaid: string[] = [];
    for (const m of paid.filter((s) => s.period < period)) {
      const kept = m.figures as unknown as Partial<Kept>;
      if (!kept.half || !kept.who) continue;
      const lines = [...m.payslipLines.filter((l) => !l.forPeriod), ...paid.flatMap((s) => s.payslipLines.filter((l) => l.forPeriod === m.period))].map(toLine);
      const a = arrearsFor({ period: m.period, rules: m.run.rule.rules as unknown as PayrollRules, half: kept.half, paidHalf: m.daysBy ? m.paidHalfDays : undefined, lines, who: kept.who }, mine);
      arrears.push(...a.lines); if (a.overpaid) overpaid = [...overpaid, m.period];
    }
    const year = taxYearOf(period), inYear = paid.filter((s) => taxYearOf(s.period) === year), earlier = p.earlierTaxYear === year;
    // Tax is worked out on the whole year, so months of it that nobody entered would make it too low.
    const joined = ymd(p.joinedOn).slice(0, 7), begin = joined > `${year}-04` ? joined : `${year}-04`, missing = p.tdsMode === "ESTIMATE" && !earlier && begin < period && !inYear.some((x) => x.period === begin);
    const s = computeSlip({ period, rules, who, structures: mine, half: d.half, paidHalf: fixed, extra, arrears, yearSoFar: {
      taxablePaise: inYear.reduce((a, x) => a + x.taxablePaise, 0) + (earlier ? p.earlierTaxablePaise : 0), tdsPaise: inYear.flatMap((x) => x.payslipLines).filter((l) => l.code === "TDS").reduce((a, l) => a + l.amountPaise, 0) + (earlier ? p.earlierTdsPaise : 0),
    } });
    const flags = [...s.flags, ...(d.noRecords && !slip?.daysBy ? [{ text: "No roster, attendance or leave is recorded for this month, so every day counts as paid. Check the days." }] : []), ...overpaid.map((m) => ({ text: `The salary for ${monthText(m)} was lowered after it was paid. Nothing is taken back here: add a deduction if that was agreed.` })), ...(missing ? [{ text: `Pay from ${monthText(begin)} on is not entered, so the income tax may be too low. Enter what was paid earlier this tax year in this person's details.` }] : []), ...(p.payMode === "BANK" && !p.accountLast4 ? [{ text: "No bank account is entered." }] : [])];
    const data = {
      name: names(p.identityId) ?? p.employeeNo, employeeNo: p.employeeNo, designation: p.designation, daysInMonth: monthDays(period), employedHalfDays: employedHalf, countedHalfDays: counted, paidHalfDays: fixed ?? counted, dayCounts: d.count as unknown as Prisma.InputJsonObject,
      grossPaise: s.grossPaise, wagesPaise: s.wagesPaise, taxablePaise: s.taxablePaise, deductionsPaise: s.deductionsPaise, netPaise: s.netPaise, employerPaise: s.employerPaise, figures: { ...s.figures, half: d.half, who } as unknown as Prisma.InputJsonObject, flags: flags as unknown as Prisma.InputJsonArray, payMode: p.payMode,
    };
    if (!slip || slip.netPaise !== s.netPaise || slip.grossPaise !== s.grossPaise || slip.employerPaise !== s.employerPaise) changed = true;
    const row = slip ? await tx.payslip.update({ where: { id: slip.id }, data }) : await tx.payslip.create({ data: { tenantId, runId: run.id, identityId: p.identityId, period, ...data } });
    // The lines typed by hand keep their rows; everything worked out is written afresh.
    await tx.payslipLine.deleteMany({ where: { payslipId: row.id, source: { not: "MANUAL" } } });
    await tx.payslipLine.createMany({ data: s.lines.map((l, sort) => ({ l, sort })).filter((x) => x.l.source !== "MANUAL").map(({ l, sort }) => ({ tenantId, payslipId: row.id, kind: l.kind, code: l.code, label: l.label, amountPaise: l.amountPaise, countsAsWages: l.countsAsWages, taxable: l.taxable, source: l.source, forPeriod: l.forPeriod ?? null, sort })) });
  }
  return { changed, people: people.length };
}

export type FullSlip = Payslip & { payslipLines: PayslipLine[] };
const sum = (s: FullSlip, ...codes: string[]) => s.payslipLines.filter((l) => codes.includes(l.code)).reduce((a, l) => a + l.amountPaise, 0);

/** The figures that go into the provident fund, insurance and tax returns. The filing itself is done on the portals by the hospital. */
export function statutory(slips: FullSlip[], rules: PayrollRules, profiles: Pick<PayProfile, "identityId" | "uan" | "esiNo" | "ptState">[]) {
  const rows = slips.map((s) => {
    const f = s.figures as Record<string, number>, p = profiles.find((x) => x.identityId === s.identityId);
    return { name: s.name, employeeNo: s.employeeNo, uan: p?.uan ?? null, esiNo: p?.esiNo ?? null, ptState: p?.ptState ?? null, grossPaise: s.grossPaise, wagesPaise: s.wagesPaise, pfWagesPaise: f.pfBasePaise ?? 0, pfPaise: sum(s, "PF"), epsPaise: sum(s, "EPS_EMPLOYER"), epfEmployerPaise: sum(s, "EPF_EMPLOYER"), edliPaise: sum(s, "EDLI_EMPLOYER"), esiWagesPaise: f.esiBasePaise ?? 0, esiPaise: sum(s, "ESI"), esiEmployerPaise: sum(s, "ESI_EMPLOYER"), ptPaise: sum(s, "PT"), tdsPaise: sum(s, "TDS") };
  });
  const t = (k: keyof (typeof rows)[number]) => rows.reduce((a, r) => a + Number(r[k]), 0), base = slips.reduce((a, s) => a + ((s.figures as Record<string, number>).adminBasePaise ?? 0), 0);
  const totals = { grossPaise: t("grossPaise"), pfPaise: t("pfPaise"), epsPaise: t("epsPaise"), epfEmployerPaise: t("epfEmployerPaise"), edliPaise: t("edliPaise"), pfAdminPaise: base > 0 ? Math.max(rules.pf.adminMinPaise, toRupee((base * rules.pf.adminBp) / 10_000)) : 0, esiPaise: t("esiPaise"), esiEmployerPaise: t("esiEmployerPaise"), ptPaise: t("ptPaise"), tdsPaise: t("tdsPaise") };
  return { rows, totals: { ...totals, pfPayablePaise: totals.pfPaise + totals.epsPaise + totals.epfEmployerPaise + totals.edliPaise + totals.pfAdminPaise, esiPayablePaise: totals.esiPaise + totals.esiEmployerPaise } };
}
