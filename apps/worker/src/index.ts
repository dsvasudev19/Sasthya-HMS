import { createDb } from "@hms/db";
import { createProvider, createPush } from "@hms/notifications";
import { createLogger, DATABASE_RULES, internalServer, is, JobRunner, MESSAGING_RULES, Metrics, processMetrics, requireEnv, serviceMetrics } from "@hms/ops";
import { workerJobs } from "./jobs";

// Background work: reminders and messages, notifications, escalation of critical results, scheduled reports, subscriptions, clearing up. Run one or
// several, on any machines: they share the work through the database. `--once` does everything that is due and ends.
const env = process.env;
requireEnv("The worker", [...DATABASE_RULES, ...MESSAGING_RULES, { name: "WORKER_CONCURRENCY", test: is.whole(1, 50) }, { name: "METRICS_PORT", test: is.port }, { name: "PUBLIC_WEB_URL", need: "production", test: is.webUrl, hint: "where staff open the hospital app" }]);

const log = createLogger("worker"), metrics = new Metrics();
const concurrency = Number(env["WORKER_CONCURRENCY"] ?? 6);
const db = createDb(undefined, { name: "hms-worker", max: Number(env["DB_POOL_MAX"] ?? concurrency + 4), statementTimeoutMs: Number(env["DB_STATEMENT_TIMEOUT_MS"] ?? 60_000) });
const provider = createProvider(), push = createPush();
const runner = new JobRunner(db, workerJobs({ provider, push, webUrl: (env["PUBLIC_WEB_URL"] ?? "http://localhost:5173").replace(/\/$/, "") }), log, { concurrency, metrics, provider: [provider.name, push ? `push:${push.name}` : "push:off"].join(", "), version: env["HMS_VERSION"] });

if (process.argv.includes("--once")) { log.info({ runs: await runner.drain() }, "done"); await db.$disconnect(); process.exit(0); }

processMetrics(metrics); serviceMetrics(metrics, db);
let closing = false, lastOk = Date.now();
const inside = env["METRICS_PORT"] ? internalServer({
  metrics, token: env["METRICS_TOKEN"],
  ready: async () => ({ serving: { ok: !closing }, database: await db.workerInstance.count({ where: { id: runner.id, lastSeenAt: { gt: new Date(Date.now() - 60_000) } } }).then((n) => { if (n) lastOk = Date.now(); return { ok: n === 1, detail: n ? undefined : "no heartbeat for a minute" }; }, () => ({ ok: false, detail: `the database has not answered for ${Math.round((Date.now() - lastOk) / 1000)} s` })) }),
}).listen(Number(env["METRICS_PORT"]), env["METRICS_HOST"] ?? "127.0.0.1") : null;

async function stop(why: string, code = 0) {
  if (closing) return;
  closing = true;
  log.info({ why }, "stopping: finishing what is running");
  setTimeout(() => process.exit(code || 1), 40_000).unref();
  await runner.stop(20_000);
  inside?.close();
  await db.$disconnect().catch(() => undefined);
  log.info("stopped");
  process.exit(code);
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void stop(sig));
process.on("unhandledRejection", (err) => { log.fatal({ err }, "unhandled rejection"); void stop("unhandled rejection", 1); });
process.on("uncaughtException", (err) => { log.fatal({ err }, "uncaught exception"); void stop("uncaught exception", 1); });

// The database may still be starting: wait for it instead of leaving, since a worker that gives up sends no reminders.
for (let wait = 1_000; ; wait = Math.min(wait * 2, 30_000)) {
  try { await runner.start(); break; } catch (err) { log.warn({ err }, "waiting for the database"); await new Promise((r) => setTimeout(r, wait)); }
}
log.info({ provider: provider.name, push: push?.name ?? "off", concurrency }, "started");
