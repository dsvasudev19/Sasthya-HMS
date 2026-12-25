import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient } from "@hms/db";
import { buildReport, REPORTS, REPORT_LABEL, runDueSchedules, toCsv, windowFor, type ReportName } from "../exports";
import { gstLedger, gstSummary } from "../gstReports";
import { featureGate } from "../gates";
import { PATIENT_TABLES, patientTableCounts, patientTableCsv, type PatientTable } from "../patientExport";
import { staff, staffGuard, todayIst } from "../guards";
import { addDays } from "../exports";
import { hasPermission, need } from "../authz";
import { httpError } from "../util";
import { pageOf, pageParams } from "../paging";

const idParam = z.object({ id: z.string().uuid() });
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const report = z.enum(REPORTS);
const dates = z.object({ from: ymd.optional(), to: ymd.optional() }).transform((q) => ({ from: q.from ?? addDays(todayIst(), -29), to: q.to ?? todayIst() }));
function checkRange(q: { from: string; to: string }) {
  if (q.from > q.to) throw httpError(400, "The start date must not be after the end date");
  if (new Date(q.to).getTime() - new Date(q.from).getTime() > 400 * 86_400_000) throw httpError(400, "Choose a range of up to 13 months");
}

/** Spreadsheet-ready downloads, and reports that are produced on a schedule and waiting when someone signs in. */
export default async function exportRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const pre = { preHandler: [featureGate(db, "reports"), staffGuard("exports:read")] };
  const csv = (reply: import("fastify").FastifyReply, name: string, body: string) => reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}.csv"`).send(body);

  /** A download shows what a page would, so it takes the same permission as that page. */
  const NEEDS: Record<ReportName, string> = { COLLECTIONS: "billing:read", DISCOUNTS: "billing:close", GST_REGISTER: "billing:read", GST_B2B: "billing:read", GST_B2C: "billing:read", GST_HSN: "billing:read", GST_EXEMPT: "billing:read", GST_CREDIT_NOTES: "billing:read", GST_DOCUMENTS: "billing:read", GST_PURCHASES: "billing:read", RECEIVABLES: "billing:read", CLAIMS: "insurance:read", DOCTOR_SHARE: "payouts:read" };
  const readable = (req: FastifyRequest) => REPORTS.filter((r) => hasPermission(req, NEEDS[r]));
  /** Scheduled reports cover the whole hospital, so they are for people who work in every branch. */
  const everyBranch = { preHandler: [...pre.preHandler, staffGuard("branches:all")] };

  // ── the hospital's own patient records ──
  // Not a paid report: the records belong to the hospital, so this works on every plan, while suspended, and after closing until the hand-over date.
  const whole = { preHandler: staffGuard("patients:export"), config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };
  app.get("/exports/patient-data", whole, async (req) => ({ sets: await patientTableCounts(db, staff(req).tid) }));
  app.get("/exports/patient-data/:set", whole, async (req, reply) => {
    const { set } = z.object({ set: z.enum(Object.keys(PATIENT_TABLES) as [PatientTable, ...PatientTable[]]) }).parse(req.params);
    const { tid: tenantId, sub } = staff(req);
    await withTenant(db, tenantId, (tx) => tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "export.patient_data", entity: "export", entityId: set } }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${set}.csv"`).header("cache-control", "private, no-store").send(patientTableCsv(db, tenantId, set));
  });

  app.get("/exports/reports", { ...pre, config: { care: "commercial" } }, async (req) => readable(req).map((r) => ({ key: r, label: REPORT_LABEL[r] })));

  // The same figures on screen, for the period and the branches in view.
  app.get("/exports/gst-summary", { preHandler: [featureGate(db, "reports"), staffGuard("exports:read"), staffGuard("billing:read")], config: { care: "commercial" } }, async (req) => {
    const q = dates.parse(req.query);
    checkRange(q);
    return { ...q, ...gstSummary(await gstLedger(db, staff(req).tid, q.from, q.to, req.access!.branchIds)) };
  });

  app.get("/exports/:report", { ...pre, config: { care: "commercial" } }, async (req, reply) => {
    const { report: name } = z.object({ report }).parse(req.params);
    await need(req, NEEDS[name]);
    const q = dates.parse(req.query);
    checkRange(q);
    const r = await buildReport(db, staff(req).tid, name as ReportName, q.from, q.to, req.access!.branchIds);
    await withTenant(db, staff(req).tid, (tx) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "export.download", entity: "report", entityId: name, meta: { from: q.from, to: q.to, rows: r.rows.length } } }));
    return csv(reply, `${name.toLowerCase()}-${q.from}-to-${q.to}`, toCsv(r.header, r.rows));
  });

  app.get("/exports/schedules/list", { ...everyBranch, config: { care: "commercial" } }, async (req) => {
    const p = z.object(pageParams).parse(req.query), where = { report: { in: readable(req) } };
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!p.page) return tx.reportSchedule.findMany({ where, orderBy: { createdAt: "desc" } });
      // The page on screen lists only what still runs.
      const running = { ...where, active: true };
      return { rows: await tx.reportSchedule.findMany({ where: running, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageOf(p) }), total: await tx.reportSchedule.count({ where: running }) };
    });
  });
  app.post("/exports/schedules", { ...everyBranch, config: { care: "normal" } }, async (req, reply) => {
    const i = z.object({ name: z.string().trim().min(2).max(80), report, frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY"]), notifyEmail: z.boolean().default(false) }).parse(req.body);
    await need(req, NEEDS[i.report]);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, (tx) => tx.reportSchedule.create({ data: { tenantId, ...i, createdBy: staff(req).sub } })));
  });
  app.delete("/exports/schedules/:id", { ...everyBranch, config: { care: "normal" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => { if (!(await tx.reportSchedule.findUnique({ where: { id } }))) throw httpError(404, "Schedule not found"); await tx.reportSchedule.update({ where: { id }, data: { active: false } }); return { stopped: true }; });
  });
  // Produce it now rather than waiting for the next period.
  app.post("/exports/schedules/:id/run", { ...everyBranch, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const s = await withTenant(db, tenantId, (tx) => tx.reportSchedule.findUnique({ where: { id } }));
    if (!s) throw httpError(404, "Schedule not found");
    await need(req, NEEDS[s.report as ReportName]);
    const w = windowFor(s.frequency);
    const r = await buildReport(db, tenantId, s.report as ReportName, w.from, w.to, req.access!.allowed.map((b) => b.id));
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await tx.reportSchedule.update({ where: { id }, data: { lastRunAt: new Date() } });
      const run = await tx.reportRun.create({ data: { tenantId, scheduleId: id, report: s.report, fromDate: new Date(w.from), toDate: new Date(w.to), rows: r.rows.length, csv: toCsv(r.header, r.rows) }, select: { id: true, report: true, fromDate: true, toDate: true, rows: true, createdAt: true } });
      return run;
    }));
  });
  app.get("/exports/runs", { ...everyBranch, config: { care: "commercial" } }, async (req) => {
    const p = z.object(pageParams).parse(req.query), where = { report: { in: readable(req) } };
    const select = { id: true, report: true, fromDate: true, toDate: true, rows: true, createdAt: true, schedule: { select: { name: true } } };
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!p.page) return tx.reportRun.findMany({ where, select, orderBy: { createdAt: "desc" }, take: 60 });
      return { rows: await tx.reportRun.findMany({ where, select, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageOf(p) }), total: await tx.reportRun.count({ where }) };
    });
  });
  app.get("/exports/runs/:id/download", { ...everyBranch, config: { care: "commercial" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, (tx) => tx.reportRun.findUnique({ where: { id } }));
    if (!r) throw httpError(404, "Report not found");
    await need(req, NEEDS[r.report as ReportName]);
    await withTenant(db, staff(req).tid, (tx) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "export.download", entity: "report", entityId: r.report, meta: { run: id, rows: r.rows } } }));
    return csv(reply, `${r.report.toLowerCase()}-${r.fromDate.toISOString().slice(0, 10)}-to-${r.toDate.toISOString().slice(0, 10)}`, r.csv);
  });
}
export { runDueSchedules };
