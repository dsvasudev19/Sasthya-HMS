import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { Prisma, type PrismaClient } from "@hms/db";
import type { Logger } from "./log";
import type { Metrics } from "./metrics";
import { scrub } from "./scrub";

/** The scope of a job that belongs to the platform rather than to one hospital. */
export const PLATFORM = "*";

export interface JobContext {
  db: PrismaClient;
  /** The hospital this run is for, or PLATFORM. */
  scope: string;
  /** Aborted when the time is up or the worker is stopping: finish the step in hand and return. */
  signal: AbortSignal;
  log: Logger;
}
export interface Job {
  name: string;
  /** Runs once per hospital with one of these statuses, or once for the platform. */
  tenants?: ("TRIAL" | "ACTIVE" | "SUSPENDED" | "CLOSED")[];
  everyMs: number;
  /** A run may take this long. After that it counts as failed and its place is given to another hospital. */
  budgetMs: number;
  /** The longest wait after repeated failures. Short for work a patient's safety hangs on. */
  maxBackoffMs?: number;
  /** Goes before other work that is due. */
  urgent?: boolean;
  /** `more: true` means there is work left: the hospital goes to the back of the line and gets another turn soon. */
  run(c: JobContext): Promise<{ more?: boolean } | void>;
}

export interface WorkerOptions { concurrency?: number; pollMs?: number; heartbeatMs?: number; provider?: string; version?: string; metrics?: Metrics; /** Tests share a database: only these hospitals, and no platform jobs unless PLATFORM is listed. */ onlyScopes?: string[] }

const MIN_BACKOFF_MS = 15_000;
export const backoffMs = (failures: number, everyMs: number, maxMs = 30 * 60_000) => Math.min(maxMs, Math.max(MIN_BACKOFF_MS, Math.min(everyMs, 60_000)) * 2 ** Math.min(failures - 1, 12));

/**
 * Runs jobs for every hospital. The line is a table: whoever is due longest goes first, each run holds a lease in the database, and a hospital whose
 * run fails or takes too long waits its turn again while the others carry on. Any number of these can run at once, on any number of machines.
 */
export class JobRunner {
  readonly id = randomUUID();
  private running = new Map<string, { scope: string; stop: AbortController; done: Promise<void> }>();
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private seededAt = 0;
  private readonly slots: number;
  private readonly runs; private readonly seconds;

  constructor(private db: PrismaClient, private jobs: Job[], private log: Logger, private o: WorkerOptions = {}) {
    this.slots = o.concurrency ?? 6;
    this.runs = o.metrics?.counter("hms_job_runs_total", "Background runs by outcome");
    this.seconds = o.metrics?.histogram("hms_job_duration_seconds", "How long background runs take", [0.05, 0.25, 1, 5, 15, 60, 300]);
    o.metrics?.collect(() => { o.metrics!.gauge("hms_job_running", "Background runs in progress on this worker").set({}, this.running.size); });
  }

  async start(): Promise<void> {
    await this.heartbeat();
    this.beat = setInterval(() => void this.heartbeat().catch((e) => this.log.warn({ err: e }, "heartbeat failed")), this.o.heartbeatMs ?? 10_000);
    this.loop = (async () => {
      while (!this.stopping) {
        let started = 0;
        try { started = await this.claim(); } catch (e) { this.log.error({ err: e }, "could not look for work"); }
        if (started === 0 && !this.stopping) await new Promise<void>((r) => { const t = setTimeout(r, this.o.pollMs ?? 1_000); this.wake = () => { clearTimeout(t); r(); }; });
      }
    })();
  }

  /** Takes no new work, lets what is running finish, and after `graceMs` tells it to stop. */
  async stop(graceMs = 20_000): Promise<void> {
    this.stopping = true; this.wake?.();
    await this.loop;
    if (this.beat) clearInterval(this.beat);
    const all = Promise.allSettled([...this.running.values()].map((r) => r.done));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise((r) => { timer = setTimeout(r, graceMs); })]);
    clearTimeout(timer);
    for (const r of this.running.values()) r.stop.abort();
    await Promise.race([all, new Promise((r) => { timer = setTimeout(r, 5_000); })]);
    clearTimeout(timer);
    await this.db.workerInstance.updateMany({ where: { id: this.id }, data: { stoppedAt: new Date(), running: this.running.size } }).catch(() => undefined);
  }

  /** One pass for tests and for a single run from the command line: everything that is due now, until nothing is. */
  async drain(): Promise<number> {
    let n = 0;
    for (;;) {
      const s = await this.claim();
      n += s;
      if (s === 0 && this.running.size === 0) return n;
      if (this.running.size) await Promise.race([...this.running.values()].map((r) => r.done));
    }
  }

  private async heartbeat() {
    const now = new Date(), live = { lastSeenAt: now, running: this.running.size, stoppedAt: null };
    await this.db.workerInstance.upsert({ where: { id: this.id }, update: live, create: { id: this.id, host: hostname().slice(0, 100), version: this.o.version ?? null, provider: this.o.provider ?? null, startedAt: now, ...live } });
  }

  /** Every hospital has a row for every job of its kind. New hospitals are picked up within a minute. */
  private async seed() {
    if (Date.now() - this.seededAt < 60_000) return;
    for (const j of this.jobs) {
      if (j.tenants) await this.db.$executeRaw`INSERT INTO platform.job_states (job, scope) SELECT ${j.name}, t.id::text FROM platform.tenants t WHERE t.status::text = ANY (${j.tenants}) AND (${this.o.onlyScopes ?? null}::text[] IS NULL OR t.id::text = ANY (${this.o.onlyScopes ?? null}::text[])) ON CONFLICT DO NOTHING`;
      else if (!this.o.onlyScopes || this.o.onlyScopes.includes(PLATFORM)) await this.db.$executeRaw`INSERT INTO platform.job_states (job, scope) VALUES (${j.name}, ${PLATFORM}) ON CONFLICT DO NOTHING`;
    }
    this.seededAt = Date.now();
  }

  private async claim(): Promise<number> {
    const free = this.slots - this.running.size;
    if (free <= 0) { await Promise.race([...this.running.values()].map((r) => r.done)); return 1; }
    await this.seed();
    // One hospital never holds more than two places here, however many of its jobs are slow.
    const count = new Map<string, number>();
    for (const r of this.running.values()) if (r.scope !== PLATFORM) count.set(r.scope, (count.get(r.scope) ?? 0) + 1);
    const busy = [...count].filter(([, n]) => n >= 2).map(([s]) => s);
    const kinds = Prisma.join(this.jobs.map((j) => Prisma.sql`(${j.name}, ${j.tenants ?? [PLATFORM]}::text[], ${j.urgent ? 0 : 1}::int, ${j.budgetMs / 1000 + 30}::float8)`));
    const rows = await this.db.$queryRaw<{ job: string; scope: string; failures: number }[]>`
      WITH kind (job, statuses, rank, lease_s) AS (VALUES ${kinds}), due AS MATERIALIZED (
        SELECT s.job, s.scope, k.lease_s FROM platform.job_states s JOIN kind k ON k.job = s.job LEFT JOIN platform.tenants t ON t.id::text = s.scope
        WHERE s.next_run_at <= now() AND (s.lease_until IS NULL OR s.lease_until < now()) AND coalesce(t.status::text, ${PLATFORM}) = ANY (k.statuses) AND (t.id IS NOT NULL OR s.scope = ${PLATFORM})
          AND NOT s.scope = ANY (${busy}::text[]) AND (${this.o.onlyScopes ?? null}::text[] IS NULL OR s.scope = ANY (${this.o.onlyScopes ?? null}::text[]))
        ORDER BY k.rank, s.next_run_at LIMIT ${free} FOR UPDATE OF s SKIP LOCKED)
      UPDATE platform.job_states s SET lease_owner = ${this.id}::uuid, lease_until = now() + make_interval(secs => due.lease_s), last_started_at = now()
      FROM due WHERE s.job = due.job AND s.scope = due.scope RETURNING s.job, s.scope, s.failures`;
    for (const r of rows) this.launch(this.jobs.find((j) => j.name === r.job)!, r.scope, r.failures);
    return rows.length;
  }

  private launch(job: Job, scope: string, failures: number) {
    const key = `${job.name}|${scope}`, stop = new AbortController(), t0 = Date.now();
    const log = this.log.child({ job: job.name, ...(scope === PLATFORM ? {} : { tenantId: scope }) });
    const done = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined, error: Error | null = null, more = false;
      try {
        const late = new Promise<never>((_, no) => { timer = setTimeout(() => { stop.abort(); no(new Error(`took longer than ${Math.round(job.budgetMs / 1000)} s`)); }, job.budgetMs); });
        const r = await Promise.race([job.run({ db: this.db, scope, signal: stop.signal, log }), late]);
        more = !!r?.more;
      } catch (e) { error = e instanceof Error ? e : new Error(String(e)); } finally { clearTimeout(timer); }
      const ms = Date.now() - t0;
      this.runs?.inc({ job: job.name, outcome: error ? "failed" : "ok" }); this.seconds?.observe({ job: job.name }, ms / 1000);
      try {
        if (error) {
          const wait = backoffMs(failures + 1, job.everyMs, job.maxBackoffMs);
          log.warn({ err: error, failures: failures + 1, retryInSeconds: Math.round(wait / 1000) }, "background run failed");
          await this.db.$executeRaw`UPDATE platform.job_states SET lease_owner = NULL, lease_until = NULL, failures = failures + 1, last_error = ${scrub(error.message).slice(0, 300)}, last_error_at = now(), last_duration_ms = ${ms}, next_run_at = now() + make_interval(secs => ${(wait / 1000) * (0.9 + Math.random() * 0.2)}::float8) WHERE job = ${job.name} AND scope = ${scope} AND lease_owner = ${this.id}::uuid`;
        } else await this.db.$executeRaw`UPDATE platform.job_states SET lease_owner = NULL, lease_until = NULL, failures = 0, last_error = NULL, last_success_at = now(), last_duration_ms = ${ms}, next_run_at = now() + make_interval(secs => ${more ? -0.001 : job.everyMs / 1000}::float8) WHERE job = ${job.name} AND scope = ${scope} AND lease_owner = ${this.id}::uuid`;
      } catch (e) { log.error({ err: e }, "could not record the end of a run; its lease will run out"); }
      this.running.delete(key);
    })();
    this.running.set(key, { scope, stop, done });
  }
}

export interface JobSummary { job: string; scopes: number; failing: number; overdueSeconds: number; lastSuccessAt: Date | null; lastError: string | null }
/** How each kind of work is doing over all hospitals. "Overdue" is how long the most delayed one has been waiting for its turn. */
export const jobSummary = (db: PrismaClient): Promise<JobSummary[]> => db.$queryRaw<JobSummary[]>`
  SELECT s.job, count(*)::int AS scopes, count(*) FILTER (WHERE s.failures >= 3)::int AS failing, max(s.last_success_at) AS "lastSuccessAt",
         coalesce(max(extract(epoch FROM now() - s.next_run_at)) FILTER (WHERE s.next_run_at < now() AND s.failures = 0), 0)::float8 AS "overdueSeconds",
         (array_agg(s.last_error ORDER BY s.last_error_at DESC NULLS LAST) FILTER (WHERE s.failures > 0))[1] AS "lastError"
  FROM platform.job_states s LEFT JOIN platform.tenants t ON t.id::text = s.scope WHERE s.scope = '*' OR t.status <> 'CLOSED' GROUP BY s.job ORDER BY s.job`;
export const WORKER_LOST_SECONDS = 45;

export interface QueueSummary { tenantId: string; waiting: number; due: number; oldestDue: Date | null; failed24h: number; pushDue: number; pushOldestDue: Date | null }
export const messageQueue = async (db: PrismaClient): Promise<QueueSummary[]> =>
  (await db.$queryRaw<{ tenant_id: string; waiting: bigint; due: bigint; oldest_due: Date | null; failed_24h: bigint; push_due: bigint; push_oldest_due: Date | null }[]>`SELECT * FROM platform.message_queue()`)
    .map((r) => ({ tenantId: r.tenant_id, waiting: Number(r.waiting), due: Number(r.due), oldestDue: r.oldest_due, failed24h: Number(r.failed_24h), pushDue: Number(r.push_due), pushOldestDue: r.push_oldest_due }));

/** What only the database knows: read by every API server, so it is still reported when no worker is alive. Kept for a few seconds between readings. */
export function serviceMetrics(m: Metrics, db: PrismaClient, keepMs = 10_000) {
  const g = {
    workers: m.gauge("hms_workers_alive", "Background workers seen in the last 45 seconds"), depth: m.gauge("hms_queue_messages", "Messages and notifications due to be sent"), age: m.gauge("hms_queue_oldest_seconds", "How long the oldest of them has been due"),
    failed: m.gauge("hms_messages_failed_24h", "Messages that were given up in the last day"), success: m.gauge("hms_job_last_success_seconds", "When each kind of background work last succeeded"),
    failing: m.gauge("hms_job_failing_hospitals", "Hospitals whose background work failed three times or more in a row"), overdue: m.gauge("hms_job_overdue_seconds", "How long the most delayed hospital has waited for its turn"),
    backup: m.gauge("hms_backup_last_success_seconds", "When a backup or a tested restore last succeeded"), up: m.gauge("hms_database_up", "Whether the database answered"),
  };
  let at = 0;
  m.collect(async () => {
    if (Date.now() - at < keepMs) return;
    at = Date.now();
    try {
      const [workers, jobs, queue, backups] = await Promise.all([
        db.workerInstance.count({ where: { stoppedAt: null, lastSeenAt: { gt: new Date(Date.now() - WORKER_LOST_SECONDS * 1000) } } }), jobSummary(db), messageQueue(db),
        db.backupRun.groupBy({ by: ["kind"], where: { ok: true }, _max: { finishedAt: true } }),
      ]);
      const oldest = (xs: (Date | null)[]) => Math.max(0, ...xs.filter((x): x is Date => !!x).map((x) => (Date.now() - x.getTime()) / 1000));
      g.up.set({}, 1); g.workers.set({}, workers);
      g.depth.set({ kind: "message" }, queue.reduce((n, q) => n + q.due, 0)); g.depth.set({ kind: "push" }, queue.reduce((n, q) => n + q.pushDue, 0));
      g.age.set({ kind: "message" }, oldest(queue.map((q) => q.oldestDue))); g.age.set({ kind: "push" }, oldest(queue.map((q) => q.pushOldestDue)));
      g.failed.set({}, queue.reduce((n, q) => n + q.failed24h, 0));
      for (const j of jobs) { if (j.lastSuccessAt) g.success.set({ job: j.job }, j.lastSuccessAt.getTime() / 1000); g.failing.set({ job: j.job }, j.failing); g.overdue.set({ job: j.job }, j.overdueSeconds); }
      for (const b of backups) if (b._max.finishedAt) g.backup.set({ kind: b.kind }, b._max.finishedAt.getTime() / 1000);
    } catch { g.up.set({}, 0); }
  });
}
