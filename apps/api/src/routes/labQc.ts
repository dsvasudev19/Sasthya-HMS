import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { getLabSettings } from "@hms/db/lab";
import { inScope } from "../authz";
import { toCsv } from "../exports";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { expired, NO_MACHINE, outcomeWord, qcGroups, recordControl, ruleWords, spread, usableTarget } from "../labQc";
import { qcReportPdf, type QcSheet } from "../labQcPdf";
import { staffNames } from "../names";
import { headOf } from "../tax";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() }), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "This day does not exist");
/** Kept with four decimals: a control's SD is often finer than a result. */
const fine = z.number().min(-9_999_999).max(9_999_999).refine((v) => Number(v.toFixed(4)) === v, "Use at most 4 decimal places");
const controlInput = z.object({ name: z.string().trim().min(2).max(80), level: z.string().trim().min(1).max(30), lot: z.string().trim().min(1).max(40), expiresOn: day, label: z.string().trim().min(2).max(40).optional().nullable() });
const targetsInput = z.object({ targets: z.array(z.object({ testId: z.string().uuid(), machineId: z.string().uuid().nullable().default(null), mean: fine, sd: fine.refine((v) => v > 0, "The SD must be more than 0") })).max(200) });
const month = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const said = z.string().trim().min(3, "Write what was done").max(500);

/** Control materials, their daily values, the rules, and the month on paper. Part of the laboratory: it works by hand, and with analysers where they are connected. */
export default async function labQcRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "lab"));
  const see = { preHandler: [staffGuard("lab:read"), staffGuard("lab:write", "lab:verify", "lab:qc")] }, manage = { preHandler: staffGuard("lab:qc"), config: { care: "normal" as const } }, bench = { preHandler: staffGuard("lab:write", "lab:qc"), config: { care: "always" as const } };
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, id: string, meta: object) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity: "lab_control", entityId: id, meta: meta as never } });
  const mine = async (tx: TenantTx, req: FastifyRequest, id: string) => { const c = await tx.labControl.findFirst({ where: { id, endedAt: null, ...inScope(req) } }); if (!c) throw httpError(404, "Control material not found"); return c; };
  /** A control's label may be nobody's sample: both would be read from a tube. */
  const freeLabel = async (tx: TenantTx, branchId: string, label: string | null | undefined, but?: string) => {
    if (!label) return;
    if (/^LAB-/i.test(label)) throw httpError(400, "A label that begins with LAB- belongs to patients' orders");
    if (await tx.labControl.count({ where: { branchId, endedAt: null, label: { equals: label, mode: "insensitive" }, ...(but ? { NOT: { id: but } } : {}) } })) throw httpError(409, "Another control material in use has this label");
  };
  const num = (v: unknown) => Number(v);

  app.get("/lab/qc", see, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const branchId = req.access!.branchId, s = await getLabSettings(tx, staff(req).tid);
    const controls = await tx.labControl.findMany({ where: { branchId, endedAt: null }, orderBy: [{ name: "asc" }, { level: "asc" }], include: { targets: { where: { endedAt: null }, include: { test: { select: { name: true, unit: true } }, machine: { select: { name: true } }, results: { where: { withdrawnAt: null }, orderBy: [{ measuredAt: "desc" }, { id: "desc" }], take: 1 } } } } });
    const groups = await qcGroups(tx, branchId, s), tests = await tx.labTest.findMany({ where: { id: { in: groups.map((g) => g.testId) } }, select: { id: true, name: true, unit: true } });
    // A failed control waits for a sentence about what was done, whatever came after it.
    const open = await tx.labControlResult.findMany({ where: { outcome: "REJECTED", actionAt: null, withdrawnAt: null, target: { control: { branchId } } }, orderBy: { measuredAt: "desc" }, take: 100, include: { target: { include: { control: { select: { name: true, level: true } }, test: { select: { name: true, unit: true } }, machine: { select: { name: true } } } } } });
    const machines = await tx.labMachine.findMany({ where: { branchId, endedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } });
    return {
      settings: { qcBlocksRelease: s.qcBlocksRelease, qcValidHours: s.qcValidHours, qcRunMinutes: s.qcRunMinutes }, machines,
      groups: groups.map((g) => ({ ...g, testName: tests.find((t) => t.id === g.testId)?.name ?? "Test", unit: tests.find((t) => t.id === g.testId)?.unit ?? null })).sort((a, b) => a.testName.localeCompare(b.testName)),
      controls: controls.map(({ targets, expiresOn, ...c }) => ({ id: c.id, name: c.name, level: c.level, lot: c.lot, label: c.label, expiresOn: expiresOn.toISOString().slice(0, 10), expired: expired(expiresOn), targets: targets.map((t) => ({ id: t.id, testId: t.testId, testName: t.test.name, unit: t.test.unit, machineId: t.machineId, machine: t.machine?.name ?? null, mean: num(t.mean), sd: num(t.sd), last: t.results[0] ? { value: num(t.results[0].value), outcome: t.results[0].outcome, measuredAt: t.results[0].measuredAt } : null })) })),
      needAction: open.map((r) => ({ id: r.id, value: num(r.value), unit: r.target.test.unit, rules: r.rules, measuredAt: r.measuredAt, testId: r.target.testId, machineId: r.target.machineId, testName: r.target.test.name, control: `${r.target.control.name} ${r.target.control.level}`, machine: r.target.machine?.name ?? null })),
    };
  }));

  app.post("/lab/qc/controls", manage, async (req, reply) => {
    const i = controlInput.parse(req.body), { tid: tenantId, sub } = staff(req), branchId = req.access!.branchId;
    if (i.expiresOn < todayIst()) throw httpError(400, "This lot has expired already");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await freeLabel(tx, branchId, i.label);
      const c = await tx.labControl.create({ data: { tenantId, branchId, createdBy: sub, ...i, label: i.label || null, expiresOn: new Date(i.expiresOn) } });
      await audit(tx, req, "lab.qc_control", c.id, { added: { name: c.name, level: c.level, lot: c.lot } });
      return { id: c.id };
    }));
  });
  app.patch("/lab/qc/controls/:id", manage, async (req) => {
    const { id } = idParam.parse(req.params), i = controlInput.pick({ name: true, expiresOn: true, label: true }).partial().extend({ ended: z.literal(true).optional() }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await mine(tx, req, id); await freeLabel(tx, c.branchId, i.label, id);
      await tx.labControl.updateMany({ where: { id }, data: { ...(i.name ? { name: i.name } : {}), ...(i.expiresOn ? { expiresOn: new Date(i.expiresOn) } : {}), ...(i.label !== undefined ? { label: i.label || null } : {}), ...(i.ended ? { endedAt: new Date(), endedBy: staff(req).sub } : {}) } });
      await audit(tx, req, "lab.qc_control", id, i.ended ? { ended: true } : { changed: i });
      return { ok: true };
    });
  });
  /** The whole set for one material. A target that is not touched goes on; a changed one starts anew, and with it the counting of the rules. */
  app.put("/lab/qc/controls/:id/targets", manage, async (req) => {
    const { id } = idParam.parse(req.params), { targets } = targetsInput.parse(req.body), { tid: tenantId, sub } = staff(req), key = (t: { testId: string; machineId: string | null }) => `${t.testId}:${t.machineId}`;
    if (new Set(targets.map(key)).size !== targets.length) throw httpError(400, "The same test is listed twice for one machine");
    return withTenant(db, tenantId, async (tx) => {
      const c = await mine(tx, req, id), tests = [...new Set(targets.map((t) => t.testId))], machines = [...new Set(targets.flatMap((t) => t.machineId ?? []))];
      await tx.$queryRaw`SELECT id FROM hms.lab_controls WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      if ((await tx.labTest.count({ where: { id: { in: tests } } })) !== tests.length) throw httpError(404, "Test not found");
      if ((await tx.labMachine.count({ where: { id: { in: machines }, branchId: c.branchId, endedAt: null } })) !== machines.length) throw httpError(404, "Analyser not found");
      const now = await tx.labControlTarget.findMany({ where: { controlId: id, endedAt: null } }), same = (a: (typeof now)[number]) => targets.some((t) => key(t) === key(a) && t.mean === num(a.mean) && t.sd === num(a.sd));
      await tx.labControlTarget.updateMany({ where: { id: { in: now.filter((t) => !same(t)).map((t) => t.id) } }, data: { endedAt: new Date() } });
      const fresh = targets.filter((t) => !now.some((a) => same(a) && key(a) === key(t)));
      await tx.labControlTarget.createMany({ data: fresh.map((t) => ({ tenantId, controlId: id, setBy: sub, ...t })) });
      if (fresh.length || now.some((t) => !same(t))) await audit(tx, req, "lab.qc_targets", id, { set: fresh, ended: now.filter((t) => !same(t)).length });
      return { ok: true };
    });
  });

  // ── the daily values ──
  app.post("/lab/qc/results", bench, async (req, reply) => {
    const i = z.object({ entries: z.array(z.object({ targetId: z.string().uuid(), value: fine })).min(1).max(100), measuredAt: z.coerce.date().optional() }).parse(req.body), { tid: tenantId, sub } = staff(req), at = i.measuredAt ?? new Date();
    if (at.getTime() > Date.now() + 60_000) throw httpError(400, "The time of measuring cannot be in the future");
    if (at.getTime() < Date.now() - 7 * 86_400_000) throw httpError(400, "A control is entered within seven days");
    if (new Set(i.entries.map((e) => e.targetId)).size !== i.entries.length) throw httpError(400, "The same control is listed twice");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const { qcRunMinutes: runMinutes } = await getLabSettings(tx, tenantId), out = [];
      // Always in the same order, so that two people saving at once wait for each other instead of blocking each other.
      const targets = []; for (const e of i.entries) targets.push({ e, t: await usableTarget(tx, { id: e.targetId, control: inScope(req) }) });
      for (const { e, t } of targets.sort((a, b) => `${a.t.testId}${a.t.machineId}${a.t.id}`.localeCompare(`${b.t.testId}${b.t.machineId}${b.t.id}`))) {
        const r = await recordControl(tx, { target: t, branchId: t.control.branchId, value: e.value, measuredAt: i.measuredAt, by: sub, runMinutes });
        out.push({ id: r.id, targetId: t.id, testName: t.test.name, control: `${t.control.name} ${t.control.level}`, value: e.value, outcome: r.outcome, rules: r.rules });
      }
      return { results: out };
    }));
  });
  const inBranch = async (tx: TenantTx, req: FastifyRequest) => { const { id } = idParam.parse(req.params), r = await tx.labControlResult.findFirst({ where: { id, target: { control: inScope(req) } } }); if (!r) throw httpError(404, "Control value not found"); if (r.withdrawnAt) throw httpError(409, "This value was taken out"); return r; };
  app.post("/lab/qc/results/:id/action", bench, async (req) => {
    const { action } = z.object({ action: said }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const r = await inBranch(tx, req); if (r.outcome !== "REJECTED") throw httpError(409, "This control did not fail");
      if (!(await tx.labControlResult.updateMany({ where: { id: r.id, actionAt: null }, data: { action, actionBy: staff(req).sub, actionAt: new Date() } })).count) throw httpError(409, "Somebody has written down already what was done");
      await audit(tx, req, "lab.qc_action", r.id, { action }); return { ok: true };
    });
  });
  // Only for a value that was typed wrong or read from the wrong tube. It stays in the list and on the month's paper, with who took it out and why.
  app.post("/lab/qc/results/:id/withdraw", { ...bench, preHandler: staffGuard("lab:qc") }, async (req) => {
    const { reason } = z.object({ reason: said }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const r = await inBranch(tx, req), done = await tx.labControlResult.updateMany({ where: { id: r.id, withdrawnAt: null }, data: { withdrawnBy: staff(req).sub, withdrawnAt: new Date(), withdrawnReason: reason } });
      if (!done.count) throw httpError(409, "This value was taken out");
      await audit(tx, req, "lab.qc_withdraw", r.id, { reason, outcome: r.outcome, value: num(r.value) }); return { ok: true };
    });
  });

  /** One test on one machine: every value of its controls, for the chart. */
  app.get("/lab/qc/results", see, async (req) => {
    const q = z.object({ testId: z.string().uuid(), machineId: z.string().uuid().optional(), days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.labControlResult.findMany({ where: { measuredAt: { gte: new Date(Date.now() - q.days * 86_400_000) }, target: { testId: q.testId, machineId: q.machineId ?? null, control: { branchId: req.access!.branchId } } }, orderBy: [{ measuredAt: "desc" }, { id: "desc" }], take: 1000, include: { target: { include: { control: { select: { id: true, name: true, level: true, lot: true } } } } } }));
    const who = await staffNames(db, rows.flatMap((r) => [r.enteredBy, r.actionBy, r.withdrawnBy]));
    return { more: rows.length === 1000, results: rows.reverse().map((r) => ({ id: r.id, targetId: r.targetId, controlId: r.target.control.id, control: `${r.target.control.name} ${r.target.control.level}`, lot: r.target.control.lot, mean: num(r.target.mean), sd: num(r.target.sd), value: num(r.value), measuredAt: r.measuredAt, outcome: r.outcome, rules: r.rules, enteredBy: r.enteredBy ? who(r.enteredBy) : null, byMachine: !r.enteredBy, action: r.action, actionBy: who(r.actionBy), withdrawn: r.withdrawnAt ? { reason: r.withdrawnReason, by: who(r.withdrawnBy) } : null })) };
  });

  // ── a note about the machines ──
  app.get("/lab/qc/notes", see, async (req) => {
    const p = z.object(pageParams).parse(req.query), where = { branchId: req.access!.branchId };
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => ({ rows: await tx.labQcNote.findMany({ where, orderBy: [{ writtenAt: "desc" }, { id: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 50 }), include: { machine: { select: { name: true } } } }), total: p.page ? await tx.labQcNote.count({ where }) : 0 }));
    const who = await staffNames(db, rows.map((r) => r.writtenBy)), notes = rows.map((r) => ({ id: r.id, text: r.text, machine: r.machine?.name ?? null, at: r.writtenAt, by: who(r.writtenBy) }));
    return p.page ? { rows: notes, total } : notes;
  });
  app.post("/lab/qc/notes", bench, async (req, reply) => {
    const i = z.object({ text: said, machineId: z.string().uuid().nullable().default(null) }).parse(req.body), { tid: tenantId, sub } = staff(req), branchId = req.access!.branchId;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { if (i.machineId && !(await tx.labMachine.count({ where: { id: i.machineId, branchId } }))) throw httpError(404, "Analyser not found"); return { id: (await tx.labQcNote.create({ data: { tenantId, branchId, writtenBy: sub, ...i } })).id }; }));
  });

  // ── the month ──
  const ofMonth = async (req: FastifyRequest) => {
    const { month: m } = month.parse(req.query), from = new Date(`${m}-01T00:00:00+05:30`), [y, n] = m.split("-").map(Number), to = new Date(`${n === 12 ? y! + 1 : y}-${String(n === 12 ? 1 : n! + 1).padStart(2, "0")}-01T00:00:00+05:30`), branchId = req.access!.branchId;
    const { rows, notes, head } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.labControlResult.findMany({ where: { measuredAt: { gte: from, lt: to }, target: { control: { branchId } } }, orderBy: [{ measuredAt: "asc" }, { id: "asc" }], include: { target: { include: { control: true, test: { select: { name: true, unit: true } }, machine: { select: { name: true } } } } } }),
      notes: await tx.labQcNote.findMany({ where: { branchId, writtenAt: { gte: from, lt: to } }, orderBy: { writtenAt: "asc" }, include: { machine: { select: { name: true } } } }), head: await headOf(tx, staff(req).tid, branchId),
    }));
    return { m, rows, notes, head, who: await staffNames(db, [...rows.flatMap((r) => [r.enteredBy, r.actionBy, r.withdrawnBy]), ...notes.map((x) => x.writtenBy)]) };
  };
  app.get("/lab/qc/report.pdf", see, async (req, reply) => {
    const { m, rows, notes, head, who } = await ofMonth(req), sheets = new Map<string, QcSheet>();
    for (const r of rows) {
      const t = r.target, s = sheets.get(t.id) ?? { test: t.test.name, unit: t.test.unit, machine: t.machine?.name ?? NO_MACHINE, control: `${t.control.name} ${t.control.level}`, lot: t.control.lot, mean: num(t.mean), sd: num(t.sd), values: [], warnings: 0, failed: 0, points: [] };
      if (!r.withdrawnAt) { s.values.push(num(r.value)); s.points.push({ at: r.measuredAt, value: num(r.value), outcome: r.outcome }); if (r.outcome === "WARNING") s.warnings++; if (r.outcome === "REJECTED") s.failed++; }
      sheets.set(t.id, s);
    }
    const about = (r: (typeof rows)[number]) => ({ at: r.measuredAt, what: `${r.target.test.name}, ${r.target.machine?.name ?? NO_MACHINE}`, control: `${r.target.control.name} ${r.target.control.level}`, value: `${num(r.value)} ${r.target.test.unit ?? ""}`.trim() });
    const pdf = await qcReportPdf({ head, month: m, sheets: [...sheets.values()].sort((a, b) => `${a.test}${a.machine}${a.control}`.localeCompare(`${b.test}${b.machine}${b.control}`)).map((s) => ({ ...s, found: spread(s.values) })),
      failed: rows.filter((r) => r.outcome === "REJECTED" && !r.withdrawnAt).map((r) => ({ ...about(r), rules: r.rules, action: r.action, by: who(r.actionBy) })), withdrawn: rows.filter((r) => r.withdrawnAt).map((r) => ({ ...about(r), reason: r.withdrawnReason!, by: who(r.withdrawnBy) })), notes: notes.map((n) => ({ at: n.writtenAt, machine: n.machine?.name ?? null, text: n.text, by: who(n.writtenBy) })) });
    return reply.header("content-type", "application/pdf").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="quality-control-${m}.pdf"`).send(pdf);
  });
  app.get("/lab/qc/export.csv", see, async (req, reply) => {
    const { m, rows, who } = await ofMonth(req), t = (d: Date | null) => (d ? new Date(d.getTime() + 19_800_000).toISOString().slice(0, 16).replace("T", " ") : "");
    return reply.header("content-type", "text/csv; charset=utf-8").header("cache-control", "private, no-store").header("content-disposition", `attachment; filename="quality-control-${m}.csv"`)
      .send(toCsv(["Measured (IST)", "Test", "Analyser", "Control", "Level", "Lot", "Expires", "Mean", "SD", "Value", "Unit", "Outcome", "Rules", "Entered by", "What was done", "Done by", "Taken out because", "Taken out by"], rows.map((r) => [t(r.measuredAt), r.target.test.name, r.target.machine?.name ?? NO_MACHINE, r.target.control.name, r.target.control.level, r.target.control.lot, r.target.control.expiresOn.toISOString().slice(0, 10), num(r.target.mean), num(r.target.sd), num(r.value), r.target.test.unit, outcomeWord[r.outcome as "OK"], ruleWords(r.rules), r.enteredBy ? who(r.enteredBy) : "The analyser", r.action, who(r.actionBy), r.withdrawnReason, who(r.withdrawnBy)])));
  });
}
