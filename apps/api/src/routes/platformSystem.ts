import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant, poolStats, type PrismaClient } from "@hms/db";
import { cacheLink, jobSummary, messageQueue, PLATFORM, WORKER_LOST_SECONDS } from "@hms/ops";
import { maskPhone } from "../authCodes";
import { platformGuard } from "../guards";
import { httpError } from "../util";
import { operatorAudit } from "./platformOps";

const DAY = 86_400_000;
/** What an operator needs to see that the service is working, and to push along what got stuck. Counts and reasons only: no patient is named here. */
export default async function platformSystemRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", platformGuard);

  app.get("/platform/system", async () => {
    const seen = new Date(Date.now() - DAY);
    const [workers, jobs, queue, last] = await Promise.all([
      db.workerInstance.findMany({ where: { lastSeenAt: { gt: seen } }, orderBy: { lastSeenAt: "desc" }, take: 20 }), jobSummary(db), messageQueue(db),
      Promise.all((["DATABASE", "DOCUMENTS", "RESTORE_TEST"] as const).map(async (kind) => ({ kind, runs: await db.backupRun.findMany({ where: { kind }, orderBy: { finishedAt: "desc" }, take: 1 }), good: await db.backupRun.findFirst({ where: { kind, ok: true }, orderBy: { finishedAt: "desc" } }) }))),
    ]);
    const oldest = (xs: (Date | null)[]) => { const t = xs.filter((x): x is Date => !!x).map((x) => x.getTime()); return t.length ? Math.max(0, Math.round((Date.now() - Math.min(...t)) / 1000)) : 0; };
    const view = (r: (typeof last)[number]["good"]) => r && { at: r.finishedAt, ok: r.ok, seconds: Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000), sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes), artifact: r.artifact, details: r.details };
    return {
      workers: workers.map((w) => ({ id: w.id, host: w.host, version: w.version, provider: w.provider, startedAt: w.startedAt, lastSeenAt: w.lastSeenAt, running: w.running, state: w.stoppedAt ? "stopped" : Date.now() - w.lastSeenAt.getTime() > WORKER_LOST_SECONDS * 1000 ? "lost" : "alive" })),
      jobs, queue: { due: queue.reduce((n, q) => n + q.due, 0), waiting: queue.reduce((n, q) => n + q.waiting, 0), oldestSeconds: oldest(queue.map((q) => q.oldestDue)), pushDue: queue.reduce((n, q) => n + q.pushDue, 0), failed24h: queue.reduce((n, q) => n + q.failed24h, 0) },
      backups: Object.fromEntries(last.map((l) => [l.kind, { last: view(l.runs[0] ?? null), lastGood: view(l.good) }])),
      server: { uptimeSeconds: Math.round(process.uptime()), pool: poolStats(db), heardFromOthers: cacheLink() },
    };
  });

  app.get("/platform/system/failures", async () => {
    const jobs = await db.$queryRaw<{ job: string; scope: string; hospital: string | null; failures: number; last_error: string | null; last_error_at: Date | null; next_run_at: Date }[]>`
      SELECT s.job, s.scope, t.name AS hospital, s.failures, s.last_error, s.last_error_at, s.next_run_at FROM platform.job_states s LEFT JOIN platform.tenants t ON t.id::text = s.scope
      WHERE s.failures > 0 ORDER BY s.failures DESC, s.last_error_at DESC LIMIT 100`;
    const messages: object[] = [];
    for (const q of (await messageQueue(db)).filter((x) => x.failed24h > 0).sort((a, b) => b.failed24h - a.failed24h).slice(0, 20)) {
      const name = (await db.tenant.findUnique({ where: { id: q.tenantId }, select: { name: true } }))?.name ?? null;
      const rows = await withTenant(db, q.tenantId, (tx) => tx.message.findMany({ where: { status: "FAILED", createdAt: { gt: new Date(Date.now() - DAY) } }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, template: true, toPhone: true, error: true, attempts: true, createdAt: true } }));
      messages.push(...rows.map((m) => ({ ...m, toPhone: maskPhone(m.toPhone), tenantId: q.tenantId, hospital: name, failed24h: q.failed24h })));
    }
    return { jobs: jobs.map((j) => ({ job: j.job, scope: j.scope, hospital: j.hospital, failures: j.failures, lastError: j.last_error, lastErrorAt: j.last_error_at, nextRunAt: j.next_run_at })), messages };
  });

  app.post("/platform/system/jobs/retry", { config: { care: "open" } }, async (req) => {
    const { job, scope } = z.object({ job: z.string().max(60), scope: z.union([z.literal(PLATFORM), z.string().uuid()]) }).parse(req.body);
    const n = await db.jobState.updateMany({ where: { job, scope }, data: { nextRunAt: new Date(), failures: 0 } });
    if (n.count === 0) throw httpError(404, "No such job");
    await operatorAudit(db, req, "job.retry", { ...(scope === PLATFORM ? {} : { tenantId: scope }), type: "job", id: job });
    return { queued: true };
  });

  /** Sends one hospital's failed messages of the last day again, once whatever was wrong is fixed. Not those that may have arrived: only the hospital can ask the patient. */
  app.post("/platform/system/messages/retry", { config: { care: "open" } }, async (req) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.body);
    if (!(await db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw httpError(404, "Hospital not found");
    const now = new Date();
    const r = await withTenant(db, tenantId, (tx) => tx.message.updateMany({ where: { status: "FAILED", createdAt: { gt: new Date(Date.now() - DAY) }, sentAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], NOT: { error: { startsWith: "The gateway did not confirm" } } }, data: { status: "QUEUED", attempts: 0, error: null, sendingAt: null, nextAttemptAt: now } }));
    await operatorAudit(db, req, "messages.retry", { tenantId, meta: { messages: r.count } });
    return { queued: r.count };
  });
}
