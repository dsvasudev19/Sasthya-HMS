import type { FastifyInstance } from "fastify";
import { bearer, LATENCY_BUCKETS, processMetrics, sameSecret, scrubPath, serviceMetrics, type Check, type Checks, type Metrics } from "@hms/ops";
import { latestMigration, poolStats, type PrismaClient } from "@hms/db";
import type { FileStore } from "./storage";
import { logDrops } from "./syslog";

/** The route as it is written in the code (/patients/:id), never the address that was asked for: that may hold a name, a phone number or a signed link. */
export const routeName = (req: { routeOptions?: { url?: string }; url: string }) => req.routeOptions?.url ?? scrubPath(req.url);

/** One line of log and one count for every request, both free of personal data. */
export function registerObservability(app: FastifyInstance, o: { metrics: Metrics; db: PrismaClient }) {
  const total = o.metrics.counter("hms_http_requests_total", "Requests answered"), seconds = o.metrics.histogram("hms_http_request_duration_seconds", "Time to answer", LATENCY_BUCKETS);
  const inFlight = o.metrics.gauge("hms_http_requests_in_flight", "Requests being worked on"), pool = o.metrics.gauge("hms_db_pool_connections", "Database connections of this server"), drops = o.metrics.gauge("hms_log_entries_dropped", "Lines that did not reach the system log since this server started");
  let open = 0;
  processMetrics(o.metrics); serviceMetrics(o.metrics, o.db);
  o.metrics.collect(() => {
    const p = poolStats(o.db);
    if (p) { pool.set({ state: "max" }, p.max ?? 0); pool.set({ state: "open" }, p.total); pool.set({ state: "idle" }, p.idle); pool.set({ state: "waiting" }, p.waiting); }
    inFlight.set({}, open); drops.set({}, logDrops());
  });
  app.addHook("onRequest", (req, reply, done) => { open++; reply.header("x-request-id", req.id); done(); });
  app.addHook("onResponse", (req, reply, done) => {
    open--;
    const known = req.routeOptions?.url, route = routeName(req), status = reply.statusCode, s = reply.elapsedTime / 1000;
    if (known !== "/health" && known !== "/ready" && known !== "/metrics") {
      // An address nobody serves is one label, or a scanner could make as many as it likes.
      total.inc({ method: req.method, route: known ?? "unmatched", status }); seconds.observe({ method: req.method, route: known ?? "unmatched" }, s);
      const u = req.user as { tid?: string; kind?: string } | undefined;
      req.log[status >= 500 ? "error" : "info"]({ method: req.method, route, status, ms: Math.round(s * 1000), tenantId: u?.tid, as: u?.kind }, "request");
    }
    done();
  });
}

const within = <T>(ms: number, p: Promise<T>) => { let t: ReturnType<typeof setTimeout>; return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error("no answer in time")), ms); })]).finally(() => clearTimeout(t)); };

/** Whether this server should be given work: the database answers, it has every change this version needs, and documents can be stored. */
export function readiness(db: PrismaClient, store: FileStore, state: { closing: boolean }): Checks {
  let storage: { at: number; r: Check } | null = null;
  const wanted = latestMigration();
  const ask = async (f: () => Promise<Check>): Promise<Check> => { try { return await within(3_000, f()); } catch (e) { return { ok: false, detail: (e as Error).message.split("\n").at(-1)!.slice(0, 150) }; } };
  return async () => {
    const database = await ask(async () => { await db.$queryRaw`SELECT 1`; return { ok: true }; });
    const migrations = !database.ok ? { ok: false, detail: "the database did not answer" } : await ask(async () => {
      const [t] = await db.$queryRaw<{ there: boolean }[]>`SELECT to_regclass('platform._prisma_migrations') IS NOT NULL AS there`;
      if (!t!.there || !wanted) return { ok: true, detail: "not tracked in this database" };
      const rows = await db.$queryRaw<{ n: string }[]>`SELECT migration_name AS n FROM platform._prisma_migrations WHERE migration_name = ${wanted} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      return rows.length ? { ok: true } : { ok: false, detail: `${wanted} has not been applied` };
    });
    if (!storage || Date.now() - storage.at > (storage.r.ok ? 60_000 : 5_000)) storage = { at: Date.now(), r: await ask(async () => { await store.check?.(); return { ok: true }; }) };
    return { serving: { ok: !state.closing, ...(state.closing ? { detail: "shutting down" } : {}) }, database, migrations, storage: storage.r };
  };
}

export function registerProbes(app: FastifyInstance, o: { metrics: Metrics; ready: Checks; metricsToken?: string }) {
  app.get("/health", { logLevel: "silent" }, async () => ({ ok: true }));
  // Anyone can ask whether we are ready; which part is not, and why, is in the log and on the inside port.
  app.get("/ready", { logLevel: "silent" }, async (_req, reply) => { const checks = await o.ready(); const ok = Object.values(checks).every((c) => c.ok); return reply.code(ok ? 200 : 503).send({ ok, checks: Object.fromEntries(Object.entries(checks).map(([k, c]) => [k, c.ok])) }); });
  if (o.metricsToken) app.get("/metrics", { logLevel: "silent" }, async (req, reply) => (sameSecret(bearer(req.headers.authorization), o.metricsToken!) ? reply.header("content-type", "text/plain; version=0.0.4; charset=utf-8").send(await o.metrics.render()) : reply.code(401).send({ error: "Unauthorized" })));
}

/** The database is there but cannot take more just now, or went away mid-way. */
export const isBusy = (err: Error & { code?: string }) =>
  ["P2028", "P2024", "P1001", "P1002", "P1008", "P1017", "57014", "55P03", "57P01", "ECONNREFUSED"].includes(err.code ?? "") || /timeout exceeded when trying to connect|statement timeout|lock timeout|too many clients|Connection terminated|Unable to start a transaction in the given time|Can't reach database/i.test(err.message);
