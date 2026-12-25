import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams, searchParam } from "../paging";
import { monthText, RULE_SOURCES, SUGGESTED_FROM, SUGGESTED_RULES, taxYearOf, type PayrollRules, type SlipFlag } from "@hms/billing-core";
import { istDate, ymdSchema } from "@hms/contracts";
import { withTenant, type PayProfile, type PayrollRun, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { cell, CSV_BOM, type Cell } from "../exports";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { staffNames } from "../names";
import { calculate, FINISHED, holdPayroll, lastDay, rulesFor, statutory } from "../payrollRun";
import { payslipPdf } from "../payslipPdf";
import { seal, unseal } from "../sealed";
import { headOf } from "../tax";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const paise = z.number().int().min(0).max(1_000_000_000), bp = z.number().int().min(0).max(10_000);
const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month");
const key = z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,23}$/, "Capital letters and digits only");
const day = (d: Date | null) => d && d.toISOString().slice(0, 10);
const RESERVED = ["PF", "ESI", "PT", "TDS", "EPF_EMPLOYER", "EPS_EMPLOYER", "EDLI_EMPLOYER", "ESI_EMPLOYER"];

const rulesInput = z.object({
  components: z.array(z.object({ key: key.refine((k) => !RESERVED.includes(k), "This name is used for a deduction"), label: text(2, 60), countsAsWages: z.boolean(), taxable: z.boolean() })).min(1).max(20).refine((c) => new Set(c.map((x) => x.key)).size === c.length, "Each pay component once"),
  excludedShareBp: bp, deductionCapBp: bp, unpaidLeave: z.array(z.enum(["CASUAL", "SICK", "EARNED", "OTHER"])).max(4),
  pf: z.object({ employeeBp: bp, employerBp: bp, ceilingPaise: paise, epsBp: bp, epsCeilingPaise: paise, edliBp: bp, adminBp: bp, adminMinPaise: paise }).refine((p) => p.epsBp <= p.employerBp, "The pension part cannot be more than the employer's share"),
  esi: z.object({ employeeBp: bp, employerBp: bp, ceilingPaise: paise }),
  pt: z.array(z.object({ state: text(2, 40), slabs: z.array(z.object({ gender: z.enum(["ANY", "MALE", "FEMALE"]), fromPaise: paise, monthlyPaise: paise.max(250_000, "Profession tax is at most Rs 2,500 a year"), februaryPaise: paise.max(250_000, "Profession tax is at most Rs 2,500 a year") })).max(20) })).max(36).refine((s) => new Set(s.map((x) => x.state)).size === s.length, "Each State once"),
  tds: z.object({ taxYear: z.number().int().min(2025).max(2100), slabs: z.array(z.object({ abovePaise: paise, bp })).min(1).max(12), standardDeductionPaise: paise, rebateLimitPaise: paise, rebateMaxPaise: paise, cessBp: bp, surchargeFromPaise: paise, noPanBp: bp }),
});
const profileInput = z.object({
  employeeNo: text(1, 20), designation: z.string().trim().max(60).nullish(), branchId: z.string().uuid().optional(), gender: z.enum(["MALE", "FEMALE"]).nullish(), joinedOn: ymdSchema, leftOn: ymdSchema.nullish(),
  pfMember: z.boolean(), pfOnFull: z.boolean().default(false), epsMember: z.boolean().default(false), esiMember: z.boolean(), ptState: z.string().trim().max(40).nullish(), tdsMode: z.enum(["NONE", "ESTIMATE", "FIXED"]), tdsMonthlyPaise: paise.default(0),
  earlierTaxYear: z.number().int().min(2025).max(2100).nullish(), earlierTaxablePaise: paise.default(0), earlierTdsPaise: paise.default(0),
  uan: z.string().trim().regex(/^\d{12}$/, "A UAN has 12 digits").nullish(), esiNo: z.string().trim().regex(/^\d{10,17}$/, "Check the insurance number").nullish(), payMode: z.enum(["BANK", "CHEQUE", "CASH"]), bankName: z.string().trim().max(80).nullish(), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "An IFSC looks like ABCD0123456").nullish(),
  /** Sent only when it changes. Never answered back: only the last four digits are. */
  account: z.string().trim().regex(/^\d{9,18}$/, "An account number has 9 to 18 digits").optional(), pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, "A PAN looks like ABCDE1234F").optional(),
}).superRefine((v, ctx) => {
  if (v.leftOn && v.leftOn < v.joinedOn) ctx.addIssue({ code: "custom", path: ["leftOn"], message: "The last working day is before the first" });
  if (v.epsMember && !v.pfMember) ctx.addIssue({ code: "custom", path: ["epsMember"], message: "Pension goes with provident fund membership" });
});
/** What is added by hand to one payslip. The first group is on the list of what wages do not include (Code on Social Security, 2020, section 2(88)). */
const EXTRAS = {
  OVERTIME: { label: "Overtime", kind: "EARNING", wages: false, taxable: true }, INCENTIVE: { label: "Incentive or commission", kind: "EARNING", wages: false, taxable: true }, BONUS: { label: "Bonus", kind: "EARNING", wages: false, taxable: true }, LEAVE_ENCASHMENT: { label: "Leave encashment", kind: "EARNING", wages: false, taxable: true },
  NOTICE_PAY: { label: "Notice pay", kind: "EARNING", wages: false, taxable: true }, GRATUITY: { label: "Gratuity", kind: "EARNING", wages: false, taxable: false }, RETRENCHMENT: { label: "Retrenchment compensation", kind: "EARNING", wages: false, taxable: false }, OTHER_EARNING: { label: "Other earning", kind: "EARNING", wages: true, taxable: true },
  ADVANCE: { label: "Salary advance taken back", kind: "DEDUCTION", wages: false, taxable: false }, LOAN: { label: "Loan instalment", kind: "DEDUCTION", wages: false, taxable: false }, NOTICE_SHORT: { label: "Notice not served", kind: "DEDUCTION", wages: false, taxable: false }, OTHER_DEDUCTION: { label: "Other deduction", kind: "DEDUCTION", wages: false, taxable: false },
} as const;

/**
 * Salaries and the monthly payroll. One person prepares it, somebody else approves it, and from then on it cannot change. Salaries are seen by nobody without a
 * payroll permission, except each person's own payslips. Audit entries name the act and the person, never an amount. Gated as the "payroll" feature.
 */
export default async function payrollRoutes(app: FastifyInstance, { db, secret }: { db: PrismaClient; secret: string }) {
  const gate = featureGate(db, "payroll");
  const as = (...p: string[]) => ({ preHandler: [gate, staffGuard(...p)] });
  const read = as("payroll:read"), write = as("payroll:write"), approve = as("payroll:approve"), mine = as();
  const run = <T>(req: FastifyRequest, fn: (tx: TenantTx) => Promise<T>) => withTenant(db, staff(req).tid, fn, { timeout: 60_000 });
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId?: string, meta?: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const csv = (reply: FastifyReply, name: string, header: string[], rows: Cell[][]) => reply.header("content-type", "text/csv; charset=utf-8").header("cache-control", "no-store").header("content-disposition", `attachment; filename="${name}.csv"`).send(`${CSV_BOM}${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`);
  const team = async (tenantId: string) => { const m = await db.tenantMembership.findMany({ where: { tenantId }, include: { identity: { select: { id: true, fullName: true } } } }); return [...new Map(m.map((x) => [x.identityId, { id: x.identityId, name: x.displayName ?? x.identity.fullName, roles: m.filter((y) => y.identityId === x.identityId).map((y) => y.role) }])).values()]; };
  const namesOf = async (tenantId: string, ids: string[]) => { const t = await team(tenantId), who = await staffNames(db, ids); return (id: string) => t.find((x) => x.id === id)?.name ?? who(id); };
  /** Without what is sealed: the numbers never leave the database except into the bank's own sheet. */
  const profileOut = ({ accountSealed: _a, panSealed: _p, ...p }: PayProfile) => ({ ...p, joinedOn: day(p.joinedOn), leftOn: day(p.leftOn) });
  const notSelf = (req: FastifyRequest, id: string) => { if (id === staff(req).sub) throw httpError(403, "Somebody else has to enter your own pay", { code: "OWN_PAY" }); };

  // ── rules ──
  app.get("/payroll/rules", read, async (req) => {
    const rows = await run(req, (tx) => tx.payrollRule.findMany({ orderBy: [{ effectiveFrom: "desc" }, { confirmedAt: "desc" }] })), who = await staffNames(db, rows.map((r) => r.confirmedBy));
    return { rules: rows.map((r) => ({ ...r, effectiveFrom: day(r.effectiveFrom), confirmedByName: who(r.confirmedBy) })), suggested: { effectiveFrom: SUGGESTED_FROM, rules: SUGGESTED_RULES, sources: RULE_SOURCES }, extras: EXTRAS };
  });
  app.post("/payroll/rules", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const i = z.object({ effectiveFrom: ymdSchema.refine((d) => d.endsWith("-01"), "Rates start on the first day of a month"), rules: rulesInput, note: text(5, 500), confirmed: z.literal(true, "Confirm that these figures were checked") }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await run(req, async (tx) => {
      const r = await tx.payrollRule.create({ data: { tenantId, effectiveFrom: new Date(i.effectiveFrom), rules: i.rules as unknown as Prisma.InputJsonObject, note: i.note, confirmedBy: sub } });
      await audit(tx, req, "payroll.rules", "payroll_rule", r.id, { effectiveFrom: i.effectiveFrom, note: i.note });
      return { ...r, effectiveFrom: i.effectiveFrom };
    }));
  });

  // ── people ──
  app.get("/payroll/people", read, async (req) => {
    const p = z.object({ ...pageParams, q: searchParam }).parse(req.query);
    const o = await run(req, async (tx) => ({ profiles: await tx.payProfile.findMany(), pay: await tx.salaryStructure.findMany({ where: { effectiveFrom: { lte: new Date(istDate()) } }, orderBy: [{ effectiveFrom: "asc" }, { setAt: "asc" }] }) }));
    const everyone = await team(staff(req).tid), names = await namesOf(staff(req).tid, o.profiles.map((p) => p.identityId)), now = new Map(o.pay.map((s) => [s.identityId, s]));
    const total = (id: string) => (now.get(id)?.components as { paise: number }[] | undefined)?.reduce((a, c) => a + c.paise, 0) ?? null;
    const list = [...o.profiles.map((p) => ({ id: p.identityId, name: names(p.identityId), roles: everyone.find((x) => x.id === p.identityId)?.roles ?? [], profile: profileOut(p), monthlyPaise: total(p.identityId) })), ...everyone.filter((x) => !o.profiles.some((p) => p.identityId === x.id)).map((x) => ({ ...x, profile: null, monthlyPaise: null }))].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
    if (!p.page) return list;
    // Names are kept apart from the hospital's records, so the list is put together first and then searched and cut here.
    const q = p.q?.toLowerCase(), of = q ? list.filter((x) => `${x.name ?? ""} ${x.profile?.employeeNo ?? ""}`.toLowerCase().includes(q)) : list, { skip, take } = pageOf(p);
    return { rows: of.slice(skip, skip + take), total: of.length, todo: list.filter((x) => !x.profile || (x.monthlyPaise === null && !x.profile.leftOn)).length };
  });
  const known = async (tenantId: string, id: string) => { if ((await db.tenantMembership.count({ where: { tenantId, identityId: id } })) === 0) throw httpError(404, "That person is not on the staff"); };
  app.get("/payroll/people/:id", read, async (req) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const o = await run(req, async (tx) => ({ p: await tx.payProfile.findFirst({ where: { identityId: id } }), pay: await tx.salaryStructure.findMany({ where: { identityId: id }, orderBy: [{ effectiveFrom: "desc" }, { setAt: "desc" }] }), slips: await tx.payslip.findMany({ where: { identityId: id, run: { status: { in: FINISHED } } }, select: { id: true, period: true, netPaise: true, run: { select: { kind: true, status: true } } }, orderBy: { period: "desc" }, take: 24 }) }));
    if (!o.p) await known(tenantId, id);
    const who = await staffNames(db, o.pay.map((s) => s.setBy));
    return { id, name: (await namesOf(tenantId, [id]))(id), profile: o.p && profileOut(o.p), salaries: o.pay.map((s) => ({ ...s, effectiveFrom: day(s.effectiveFrom), setByName: who(s.setBy) })), slips: o.slips };
  });
  app.put("/payroll/people/:id", { ...write, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params), { account, pan, joinedOn, leftOn, branchId, ...i } = profileInput.parse(req.body), { tid: tenantId, sub } = staff(req);
    notSelf(req, id); await known(tenantId, id);
    return run(req, async (tx) => {
      const old = await tx.payProfile.findFirst({ where: { identityId: id } });
      if (await tx.payProfile.findFirst({ where: { employeeNo: i.employeeNo, NOT: { identityId: id } } })) throw httpError(409, "Somebody else has this employee number");
      if (branchId && !(await tx.branch.findUnique({ where: { id: branchId } }))) throw httpError(404, "Branch not found");
      const paidUntil = (await tx.payslip.findFirst({ where: { identityId: id, run: { status: { in: FINISHED } } }, orderBy: { period: "desc" }, select: { period: true } }))?.period;
      if (leftOn && paidUntil && leftOn < `${paidUntil}-01`) throw httpError(409, `This person is already paid for ${monthText(paidUntil)}. The last working day cannot be before that month`);
      const data = { ...i, joinedOn: new Date(joinedOn), leftOn: leftOn ? new Date(leftOn) : null, ...(account ? { accountSealed: seal(secret, "payroll-account", account), accountLast4: account.slice(-4) } : {}), ...(pan ? { panSealed: seal(secret, "payroll-account", pan), panLast4: pan.slice(-4) } : {}), updatedBy: sub, updatedAt: new Date() };
      const p = old ? await tx.payProfile.update({ where: { id: old.id }, data: { ...data, ...(branchId ? { branchId } : {}) } }) : await tx.payProfile.create({ data: { tenantId, identityId: id, branchId: branchId ?? req.access!.branchId, ...data } });
      // A changed bank account is where payroll fraud begins, so that it changed is always on the trail. The number is not.
      await audit(tx, req, old ? "payroll.person.change" : "payroll.person.add", "identity", id, { bankAccountChanged: !!account, panChanged: !!pan });
      return profileOut(p);
    });
  });
  app.post("/payroll/people/:id/salary", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ effectiveFrom: ymdSchema, components: z.array(z.object({ key, paise: paise.min(1) })).min(1).max(20), reason: text(3, 200) }).refine((v) => new Set(v.components.map((c) => c.key)).size === v.components.length, "Each pay component once").parse(req.body), { tid: tenantId, sub } = staff(req);
    notSelf(req, id);
    return reply.code(201).send(await run(req, async (tx) => {
      const p = await tx.payProfile.findFirst({ where: { identityId: id } });
      if (!p) throw httpError(404, "Enter this person's payroll details first");
      if (i.effectiveFrom < day(p.joinedOn)!) throw httpError(400, "The salary starts before this person joined");
      const known_ = (await rulesFor(tx, i.effectiveFrom.slice(0, 7) > istDate().slice(0, 7) ? i.effectiveFrom.slice(0, 7) : istDate().slice(0, 7)))?.rules.components.map((c) => c.key);
      if (!known_) throw httpError(409, "Confirm the pay components and rates first", { code: "NO_RULES" });
      const strange = i.components.find((c) => !known_.includes(c.key));
      if (strange) throw httpError(400, `${strange.key} is not one of the hospital's pay components`);
      const s = await tx.salaryStructure.create({ data: { tenantId, identityId: id, effectiveFrom: new Date(i.effectiveFrom), components: i.components, reason: i.reason, setBy: sub } });
      await audit(tx, req, "payroll.salary", "identity", id, { effectiveFrom: i.effectiveFrom });
      const paid = await tx.payslip.count({ where: { identityId: id, period: { gte: i.effectiveFrom.slice(0, 7) }, run: { status: { in: FINISHED } } } });
      return { ...s, effectiveFrom: i.effectiveFrom, monthsAlreadyPaid: paid };
    }));
  });

  // ── runs ──
  const slipInclude = { payslipLines: { orderBy: { sort: "asc" as const } } };
  const lock = async (tx: TenantTx, req: FastifyRequest, id: string): Promise<PayrollRun> => { await holdPayroll(tx, staff(req).tid); const r = await tx.payrollRun.findUnique({ where: { id } }); if (!r) throw httpError(404, "Payroll not found"); return r; };
  const view = async (req: FastifyRequest, id: string) => {
    const o = await run(req, async (tx) => { const r = await tx.payrollRun.findUnique({ where: { id }, include: { payslips: { include: slipInclude, orderBy: { name: "asc" } }, rule: true } }); if (!r) throw httpError(404, "Payroll not found"); return { r, profiles: await tx.payProfile.findMany({ where: { identityId: { in: r.payslips.map((s) => s.identityId) } }, select: { identityId: true, uan: true, esiNo: true, ptState: true, leftOn: true } }) }; });
    const { payslips, rule, ...r } = o.r, who = await staffNames(db, [r.createdBy, r.checkedBy, r.approvedBy, r.lockedBy, r.changedBy]), rules = rule.rules as unknown as PayrollRules;
    const totals = { people: payslips.length, grossPaise: payslips.reduce((a, s) => a + s.grossPaise, 0), deductionsPaise: payslips.reduce((a, s) => a + s.deductionsPaise, 0), netPaise: payslips.reduce((a, s) => a + s.netPaise, 0), employerPaise: payslips.reduce((a, s) => a + s.employerPaise, 0) };
    const flags = (s: (typeof payslips)[number]) => s.flags as unknown as SlipFlag[], me = staff(req).sub;
    const touched = new Set([r.createdBy, r.checkedBy, r.changedBy, ...payslips.flatMap((s) => [s.daysBy, ...s.payslipLines.map((l) => l.addedBy)])]);
    return {
      ...r, paidOn: day(r.paidOn), createdByName: who(r.createdBy), checkedByName: who(r.checkedBy), approvedByName: who(r.approvedBy), lockedByName: who(r.lockedBy), rulesFrom: day(rule.effectiveFrom), totals, stops: payslips.reduce((a, s) => a + flags(s).filter((f) => f.stop).length, 0), preparedByMe: touched.has(me),
      // Wages of someone who leaves are due within two working days: Code on Wages, 2019, section 17(2).
      leftOn: r.kind === "FINAL" ? day(o.profiles[0]?.leftOn ?? null) : null,
      statutory: statutory(payslips, rules, o.profiles),
      slips: payslips.map(({ accountSealed: _a, figures: _f, payslipLines, ...s }) => ({ ...s, flags: flags(s as never), lines: payslipLines })),
    };
  };
  app.get("/payroll/runs", read, async (req) => {
    const p = z.object(pageParams).parse(req.query);
    return run(req, async (tx) => {
      const rows = (await tx.payrollRun.findMany({ include: { payslips: { select: { netPaise: true, name: true } } }, orderBy: [{ period: "desc" }, { createdAt: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 60 }) })).map(({ payslips, ...r }) => ({ ...r, paidOn: day(r.paidOn), people: payslips.length, name: r.kind === "FINAL" ? payslips[0]?.name ?? null : null, netPaise: payslips.reduce((a, s) => a + s.netPaise, 0) }));
      return p.page ? { rows, total: await tx.payrollRun.count() } : rows;
    });
  });
  app.get("/payroll/runs/:id", read, async (req) => view(req, idParam.parse(req.params).id));

  const start = async (req: FastifyRequest, period: string, kind: "MONTHLY" | "FINAL", identityId?: string) => {
    const { tid: tenantId, sub } = staff(req);
    const ids = await run(req, async (tx) => (await tx.payProfile.findMany({ select: { identityId: true } })).map((p) => p.identityId)), names = await namesOf(tenantId, ids);
    return run(req, async (tx) => {
      await holdPayroll(tx, tenantId);
      const rule = await rulesFor(tx, period);
      if (!rule) throw httpError(409, "The accountant has to confirm the rates for this month first", { code: "NO_RULES" });
      const r = await tx.payrollRun.create({ data: { tenantId, period, kind, ruleId: rule.id, createdBy: sub } });
      const { people } = await calculate(tx, r, names, identityId);
      if (!people) throw httpError(409, kind === "FINAL" ? "This person was not employed in that month" : "Nobody has payroll details for this month yet. Enter them under People", { code: "NOBODY" });
      await audit(tx, req, kind === "FINAL" ? "payroll.final" : "payroll.start", "payroll_run", r.id, { period });
      return r.id;
    });
  };
  app.post("/payroll/runs", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { period } = z.object({ period: periodSchema }).parse(req.body);
    if (period > istDate().slice(0, 7)) throw httpError(400, "This month has not begun yet");
    if (await run(req, (tx) => tx.payrollRun.findFirst({ where: { period, kind: "MONTHLY", status: { not: "CANCELLED" } } }))) throw httpError(409, "There is already a payroll for this month", { code: "ALREADY_EXISTS" });
    const id = await start(req, period, "MONTHLY").catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "There is already a payroll for this month", { code: "ALREADY_EXISTS" }) : e; });
    return reply.code(201).send(await view(req, id));
  });
  app.post("/payroll/people/:id/final", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const p = await run(req, (tx) => tx.payProfile.findFirst({ where: { identityId: id } }));
    if (!p) throw httpError(404, "That person has no payroll details");
    if (!p.leftOn) throw httpError(409, "Enter the last working day first");
    const period = day(p.leftOn)!.slice(0, 7);
    const paid = await run(req, (tx) => tx.payslip.findFirst({ where: { identityId: id, period: { gte: period }, run: { status: { not: "CANCELLED" }, OR: [{ kind: "FINAL" }, { status: { in: FINISHED } }] } }, include: { run: { select: { kind: true } } } }));
    if (paid) throw httpError(409, paid.run.kind === "FINAL" ? "There is already a final settlement for this person" : "This month is already paid by the monthly payroll", { code: "ALREADY_EXISTS" });
    const runId = await start(req, period, "FINAL", id);
    // The monthly draft of the same month lets go of them.
    await run(req, async (tx) => { await holdPayroll(tx, staff(req).tid); const m = await tx.payrollRun.findFirst({ where: { period, kind: "MONTHLY", status: "DRAFT" }, include: { payslips: { where: { identityId: id } } } }); for (const s of m?.payslips ?? []) { await tx.payslipLine.deleteMany({ where: { payslipId: s.id } }); await tx.payslip.delete({ where: { id: s.id } }); } });
    return reply.code(201).send(await view(req, runId));
  });
  const recalc = async (req: FastifyRequest, tx: TenantTx, r: PayrollRun, names: (id: string) => string | null, only?: string) => calculate(tx, r, names, only);
  const allNames = async (req: FastifyRequest) => { const ids = await run(req, async (tx) => (await tx.payProfile.findMany({ select: { identityId: true } })).map((p) => p.identityId)); return namesOf(staff(req).tid, ids); };
  app.post("/payroll/runs/:id/recalculate", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), names = await allNames(req);
    const { changed } = await run(req, async (tx) => { const r = await lock(tx, req, id); if (r.status !== "DRAFT") throw httpError(409, "Only a draft can be worked out again"); const rule = await rulesFor(tx, r.period); return recalc(req, tx, rule && rule.id !== r.ruleId ? await tx.payrollRun.update({ where: { id }, data: { ruleId: rule.id } }) : r, names); });
    return { ...(await view(req, id)), changed };
  });

  /** A draft payslip and the run it is in, held for this change. */
  const slipFor = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    await holdPayroll(tx, staff(req).tid);
    const s = await tx.payslip.findUnique({ where: { id }, include: { run: true } });
    if (!s) throw httpError(404, "Payslip not found");
    if (s.identityId === staff(req).sub) throw httpError(403, "Somebody else has to change your own payslip", { code: "OWN_PAY" });
    if (s.run.status !== "DRAFT") throw httpError(409, "This payroll is no longer a draft. Send it back first");
    return s;
  };
  const after = async (tx: TenantTx, req: FastifyRequest, s: { id: string; identityId: string; run: PayrollRun }, names: (id: string) => string | null) => {
    await calculate(tx, s.run, names, s.identityId);
    await tx.payrollRun.update({ where: { id: s.run.id }, data: { changedBy: staff(req).sub } });
  };
  app.put("/payroll/slips/:id/days", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ paidDays: z.number().min(0).max(31).multipleOf(0.5, "Use whole or half days").nullable(), reason: z.string().trim().max(200).optional() }).refine((v) => v.paidDays === null || (v.reason ?? "").length >= 3, { message: "Say why the days are different", path: ["reason"] }).parse(req.body), names = await allNames(req);
    const runId = await run(req, async (tx) => {
      const s = await slipFor(tx, req, id);
      if (i.paidDays !== null && i.paidDays * 2 > s.employedHalfDays) throw httpError(400, `This person was employed for ${s.employedHalfDays / 2} days of this month`);
      await tx.payslip.update({ where: { id }, data: i.paidDays === null ? { daysBy: null, daysNote: null } : { paidHalfDays: i.paidDays * 2, daysBy: staff(req).sub, daysNote: i.reason } });
      await after(tx, req, s, names);
      await audit(tx, req, "payroll.days", "payslip", id, { reason: i.reason ?? null });
      return s.runId;
    });
    return view(req, runId);
  });
  app.post("/payroll/slips/:id/lines", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = z.object({ type: z.enum(Object.keys(EXTRAS) as [keyof typeof EXTRAS]), label: z.string().trim().max(60).optional(), amountPaise: paise.min(1), reason: text(3, 200), taxable: z.boolean().optional(), countsAsWages: z.boolean().optional() }).parse(req.body), names = await allNames(req), t = EXTRAS[i.type];
    const runId = await run(req, async (tx) => {
      const s = await slipFor(tx, req, id);
      await tx.payslipLine.create({ data: { tenantId: staff(req).tid, payslipId: id, kind: t.kind, code: i.type, label: i.label || t.label, amountPaise: i.amountPaise, countsAsWages: t.kind === "EARNING" && (i.countsAsWages ?? t.wages), taxable: t.kind === "EARNING" && (i.taxable ?? t.taxable), source: "MANUAL", addedBy: staff(req).sub, reason: i.reason, sort: 50 } });
      await after(tx, req, s, names);
      await audit(tx, req, "payroll.line.add", "payslip", id, { type: i.type, reason: i.reason });
      return s.runId;
    });
    return reply.code(201).send(await view(req, runId));
  });
  app.delete("/payroll/slips/:id/lines/:lineId", { ...write, config: { care: "continue" } }, async (req) => {
    const { id, lineId } = z.object({ id: z.string().uuid(), lineId: z.string().uuid() }).parse(req.params), names = await allNames(req);
    const runId = await run(req, async (tx) => {
      const s = await slipFor(tx, req, id);
      if ((await tx.payslipLine.deleteMany({ where: { id: lineId, payslipId: id, source: "MANUAL" } })).count === 0) throw httpError(404, "That line was not added by hand, or is already gone");
      await after(tx, req, s, names);
      await audit(tx, req, "payroll.line.remove", "payslip", id);
      return s.runId;
    });
    return view(req, runId);
  });

  app.post("/payroll/runs/:id/check", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), names = await allNames(req);
    const changed = await run(req, async (tx) => {
      const r = await lock(tx, req, id);
      if (r.status !== "DRAFT") throw httpError(409, "This payroll is already checked");
      if (r.kind === "MONTHLY" && lastDay(r.period) > istDate() && lastDay(r.period).slice(0, 7) > istDate().slice(0, 7)) throw httpError(409, "This month has not begun yet");
      const c = await calculate(tx, r, names);
      if (c.changed) return true; // saved, and shown again before anybody signs it off
      const stops = (await tx.payslip.findMany({ where: { runId: id }, select: { name: true, flags: true } })).filter((s) => (s.flags as unknown as SlipFlag[]).some((f) => f.stop));
      if (stops.length) throw httpError(409, `Settle what is marked in red first: ${stops.map((s) => s.name).join(", ")}`, { code: "STOPS" });
      await tx.payrollRun.update({ where: { id }, data: { status: "CHECKED", checkedBy: staff(req).sub, checkedAt: new Date(), sentBackReason: null } });
      await audit(tx, req, "payroll.check", "payroll_run", id, { period: r.period });
      return false;
    });
    return { ...(await view(req, id)), changed };
  });
  app.post("/payroll/runs/:id/send-back", { ...as("payroll:write", "payroll:approve"), config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 300) }).parse(req.body);
    await run(req, async (tx) => {
      const r = await lock(tx, req, id);
      if (!["CHECKED", "APPROVED"].includes(r.status)) throw httpError(409, r.status === "LOCKED" ? "This payroll is paid and cannot be changed. Correct it in the next month" : "This payroll is a draft already");
      await tx.payrollRun.update({ where: { id }, data: { status: "DRAFT", checkedBy: null, checkedAt: null, approvedBy: null, approvedAt: null, sentBackReason: reason } });
      await audit(tx, req, "payroll.send_back", "payroll_run", id, { period: r.period, reason });
    });
    return view(req, id);
  });
  /** Somebody who neither prepared, nor checked, nor changed anything in it. */
  app.post("/payroll/runs/:id/approve", { ...approve, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), { netPaise } = z.object({ /** The total they are looking at, so that approving a page left open cannot approve other figures. */ netPaise: z.number().int() }).parse(req.body), me = staff(req).sub;
    await run(req, async (tx) => {
      const r = await lock(tx, req, id);
      if (r.status !== "CHECKED") throw httpError(409, r.status === "DRAFT" ? "This payroll has to be checked first" : "This payroll is already approved");
      const slips = await tx.payslip.findMany({ where: { runId: id }, include: { payslipLines: { select: { addedBy: true } } } });
      if ([r.createdBy, r.checkedBy, r.changedBy, ...slips.flatMap((s) => [s.daysBy, ...s.payslipLines.map((l) => l.addedBy)])].includes(me)) throw httpError(403, "Somebody who did not work on this payroll has to approve it", { code: "SECOND_PERSON" });
      if (slips.reduce((a, s) => a + s.netPaise, 0) !== netPaise) throw httpError(409, "The figures have changed. Look at them again", { code: "CHANGED" });
      // The account money goes to is fixed at this moment: changing it later does not redirect a payroll that is already approved.
      for (const p of await tx.payProfile.findMany({ where: { identityId: { in: slips.map((s) => s.identityId) } } })) await tx.payslip.updateMany({ where: { runId: id, identityId: p.identityId }, data: { payMode: p.payMode, bankName: p.bankName, ifsc: p.ifsc, accountSealed: p.accountSealed, accountLast4: p.accountLast4 } });
      await tx.payrollRun.update({ where: { id }, data: { status: "APPROVED", approvedBy: me, approvedAt: new Date() } });
      await audit(tx, req, "payroll.approve", "payroll_run", id, { period: r.period, people: slips.length });
    });
    return view(req, id);
  });
  app.post("/payroll/runs/:id/lock", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ paidOn: ymdSchema, reference: text(2, 80) }).parse(req.body);
    if (i.paidOn > istDate()) throw httpError(400, "The day of payment is in the future");
    await run(req, async (tx) => {
      const r = await lock(tx, req, id);
      if (r.status !== "APPROVED") throw httpError(409, r.status === "LOCKED" ? "This payroll is already marked as paid" : "It has to be approved first");
      await tx.payrollRun.update({ where: { id }, data: { status: "LOCKED", lockedBy: staff(req).sub, lockedAt: new Date(), paidOn: new Date(i.paidOn), paymentRef: i.reference } });
      await audit(tx, req, "payroll.paid", "payroll_run", id, { period: r.period, paidOn: i.paidOn, reference: i.reference });
    });
    return view(req, id);
  });
  app.post("/payroll/runs/:id/cancel", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: text(3, 200) }).parse(req.body);
    return run(req, async (tx) => {
      const r = await lock(tx, req, id);
      if (!["DRAFT", "CHECKED"].includes(r.status)) throw httpError(409, "An approved payroll has to be sent back first");
      await audit(tx, req, "payroll.cancel", "payroll_run", id, { period: r.period, reason });
      return tx.payrollRun.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason } });
    });
  });

  // ── papers ──
  const rs = (p: number) => (p / 100).toFixed(2);
  /** For the bank's bulk transfer page. The one place where whole account numbers come out, and every download is on the trail. */
  app.get("/payroll/runs/:id/bank.csv", write, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await run(req, async (tx) => {
      const r = await tx.payrollRun.findUnique({ where: { id }, include: { payslips: { orderBy: { name: "asc" } } } });
      if (!r) throw httpError(404, "Payroll not found");
      if (!FINISHED.includes(r.status)) throw httpError(409, "The transfer sheet is ready once the payroll is approved");
      const missing = r.payslips.filter((s) => s.payMode === "BANK" && s.netPaise > 0 && (!s.accountSealed || !s.ifsc));
      if (missing.length) throw httpError(409, `Bank account or IFSC is missing for ${missing.map((s) => s.name).join(", ")}. Send the payroll back, enter it, and approve again.`, { code: "NO_ACCOUNT" });
      await audit(tx, req, "payroll.bank_sheet", "payroll_run", id, { period: r.period, people: r.payslips.length });
      return r;
    });
    return csv(reply, `bank-transfer-${r.period}`, ["Beneficiary name", "Account number", "IFSC", "Bank", "Amount (Rs)", "Narration"], r.payslips.filter((s) => s.payMode === "BANK" && s.netPaise > 0).map((s) => [s.name, unseal(secret, "payroll-account", s.accountSealed!), s.ifsc, s.bankName ?? "", rs(s.netPaise), `Salary ${r.period} ${s.employeeNo}`]));
  });
  app.get("/payroll/runs/:id/statutory.csv", read, async (req, reply) => {
    const v = await view(req, idParam.parse(req.params).id), t = v.statutory.totals;
    return csv(reply, `statutory-${v.period}`, ["Employee no.", "Name", "UAN", "ESI no.", "Gross (Rs)", "Wages (Rs)", "PF wages (Rs)", "PF, employee (Rs)", "Pension, employer (Rs)", "PF, employer (Rs)", "EDLI (Rs)", "ESI wages (Rs)", "ESI, employee (Rs)", "ESI, employer (Rs)", "State", "Profession tax (Rs)", "Income tax (Rs)"], [
      ...v.statutory.rows.map((r): Cell[] => [r.employeeNo, r.name, r.uan ?? "", r.esiNo ?? "", rs(r.grossPaise), rs(r.wagesPaise), rs(r.pfWagesPaise), rs(r.pfPaise), rs(r.epsPaise), rs(r.epfEmployerPaise), rs(r.edliPaise), rs(r.esiWagesPaise), rs(r.esiPaise), rs(r.esiEmployerPaise), r.ptState ?? "", rs(r.ptPaise), rs(r.tdsPaise)]),
      ["", "Total", "", "", rs(t.grossPaise), "", "", rs(t.pfPaise), rs(t.epsPaise), rs(t.epfEmployerPaise), rs(t.edliPaise), "", rs(t.esiPaise), rs(t.esiEmployerPaise), "", rs(t.ptPaise), rs(t.tdsPaise)], ["", "PF administration charge", "", "", "", "", "", rs(t.pfAdminPaise)]]);
  });
  app.get("/payroll/runs/:id/register.csv", read, async (req, reply) => {
    const v = await view(req, idParam.parse(req.params).id), heads = [...new Map(v.slips.flatMap((s) => s.lines).sort((a, b) => ["EARNING", "DEDUCTION", "EMPLOYER"].indexOf(a.kind) - ["EARNING", "DEDUCTION", "EMPLOYER"].indexOf(b.kind) || a.sort - b.sort).map((l) => [`${l.kind}|${l.label}`, l.label]))];
    return csv(reply, `salary-register-${v.period}`, ["Employee no.", "Name", "Designation", "Days paid", ...heads.map((h) => `${h[1]} (Rs)`), "Gross (Rs)", "Deductions (Rs)", "Net pay (Rs)"], v.slips.map((s) => [s.employeeNo, s.name, s.designation ?? "", s.paidHalfDays / 2, ...heads.map(([k]) => rs(s.lines.filter((l) => `${l.kind}|${l.label}` === k).reduce((a, l) => a + l.amountPaise, 0))), rs(s.grossPaise), rs(s.deductionsPaise), rs(s.netPaise)]));
  });
  const slipPdf = async (req: FastifyRequest, reply: FastifyReply, where: Prisma.PayslipWhereInput) => {
    const o = await run(req, async (tx) => {
      const s = await tx.payslip.findFirst({ where, include: { ...slipInclude, run: { select: { status: true, kind: true, paidOn: true } } } });
      if (!s) throw httpError(404, "Payslip not found");
      const p = await tx.payProfile.findFirst({ where: { identityId: s.identityId } });
      return { s, p, hospital: await headOf(tx, staff(req).tid, p?.branchId ?? req.access!.branchId) };
    });
    const { s, p } = o, done = FINISHED.includes(s.run.status);
    return reply.header("content-type", "application/pdf").header("cache-control", "no-store").header("content-disposition", `inline; filename="payslip-${s.period}-${s.employeeNo.replace(/[^\w-]/g, "-")}.pdf"`).send(await payslipPdf(s, { hospital: o.hospital, uan: p?.uan ?? null, esiNo: p?.esiNo ?? null, accountLast4: done ? s.accountLast4 : p?.accountLast4 ?? null, bankName: done ? s.bankName : p?.bankName ?? null, paidOn: s.run.paidOn, kind: s.run.kind, draft: !done }));
  };
  app.get("/payroll/slips/:id/pdf", read, async (req, reply) => slipPdf(req, reply, { id: idParam.parse(req.params).id }));

  // ── each person's own ──
  app.get("/payroll/me", mine, async (req) => run(req, async (tx) => (await tx.payslip.findMany({ where: { identityId: staff(req).sub, run: { status: "LOCKED" } }, include: { ...slipInclude, run: { select: { kind: true, paidOn: true } } }, orderBy: { period: "desc" }, take: 36 })).map(({ accountSealed: _a, figures: _f, flags: _g, payslipLines, run: r, ...s }) => ({ ...s, kind: r.kind, paidOn: day(r.paidOn), taxYear: taxYearOf(s.period), lines: payslipLines }))));
  app.get("/payroll/me/:id/pdf", mine, async (req, reply) => slipPdf(req, reply, { id: idParam.parse(req.params).id, identityId: staff(req).sub, run: { status: "LOCKED" } }));
}
