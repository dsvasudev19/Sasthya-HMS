import { createDb } from "@hms/db";
import { syncSystemRoles } from "@hms/db/access";
import { configuredGateways, createGateway } from "@hms/billing-core";
import { createProvider } from "@hms/notifications";
import { createLogger, DATABASE_RULES, DOCUMENT_RULES, internalServer, is, JobRunner, joinCaches, leaveCaches, MESSAGING_RULES, Metrics, requireEnv } from "@hms/ops";
import { createAbdm } from "./abdm/config";
import { abdmJob } from "./abdm/jobs";
import { buildApp } from "./app";
import { clearAuthzCache } from "./authz";
import { readiness } from "./observe";
import { createFileStore } from "./storage";
import { flushLogs } from "./syslog";

const env = process.env;
const given = (k: string) => !!env[k];
requireEnv("The API", [
  ...DATABASE_RULES, ...MESSAGING_RULES, ...DOCUMENT_RULES,
  { name: "JWT_SECRET", need: "always", test: (v) => (env["NODE_ENV"] === "production" ? is.secret(32)(v) : v.length < 32 ? "must be at least 32 characters" : null), hint: "make one with openssl rand -hex 32" },
  { name: "PORT", test: is.port }, { name: "METRICS_PORT", test: is.port }, { name: "METRICS_TOKEN", test: (v) => (env["NODE_ENV"] === "production" ? is.secret(16)(v) : null) },
  { name: "CORS_ORIGINS", need: "production", test: is.origins, hint: "the addresses staff and operators open, separated by commas" }, { name: "PUBLIC_WEB_URL", need: "production", test: is.webUrl, hint: "where staff open the hospital app; invitations and prescriptions point there" },
  { name: "TRUST_PROXY", need: "production", hint: "1 behind one proxy, or false when nothing stands in front" }, { name: "REDIS_URL", test: is.url("redis", "rediss") },
  { name: "AUTH_DEV_CODES", test: (v) => (env["NODE_ENV"] === "production" && v === "true" ? "must not be true in production: it hands one-time codes to whoever asks" : null) },
  { name: "WHATSAPP_APP_SECRET", need: () => env["NODE_ENV"] === "production" && given("WHATSAPP_PHONE_NUMBER_ID"), hint: "without it nobody learns that a number is not on WhatsApp, and no SMS goes instead" }, { name: "WHATSAPP_VERIFY_TOKEN", need: () => given("WHATSAPP_APP_SECRET"), test: is.secret(16), hint: "a word of your own, typed into Meta's dashboard too" },
  { name: "SHUTDOWN_DELAY_MS", test: is.whole(0, 120_000) }, { name: "API_BODY_LIMIT", test: is.whole(10_000, 50_000_000) },
  { name: "PAYMENT_PROVIDER", test: (v) => (v === "razorpay" || v === "cashfree" || (v === "test" && env["NODE_ENV"] !== "production") ? null : "must be razorpay or cashfree (test only outside production)") },
  { name: "CASHFREE_APP_ID", need: () => given("CASHFREE_SECRET_KEY") || env["PAYMENT_PROVIDER"] === "cashfree" }, { name: "CASHFREE_SECRET_KEY", need: () => given("CASHFREE_APP_ID") || env["PAYMENT_PROVIDER"] === "cashfree" },
  { name: "CASHFREE_ENV", test: (v) => (v === "sandbox" || v === "production" ? null : "must be sandbox or production") },
  { name: "RAZORPAY_KEY_ID", need: () => given("RAZORPAY_KEY_SECRET") || given("RAZORPAY_WEBHOOK_SECRET") }, { name: "RAZORPAY_KEY_SECRET", need: () => given("RAZORPAY_KEY_ID") }, { name: "RAZORPAY_WEBHOOK_SECRET", need: () => given("RAZORPAY_KEY_ID") },
]);

/** Behind a load balancer or nginx, TRUST_PROXY says how many proxies to believe (1), or their addresses; without it everyone appears to come from the proxy. */
const proxies = (v: string | undefined) => (!v || v === "false" ? false : /^\d+$/.test(v) ? (_address: string, hop: number) => hop < Number(v) : v);

const log = createLogger("api"), metrics = new Metrics(), closing = { closing: false };
const db = createDb(undefined, { name: "hms-api" }), store = createFileStore();
await joinCaches(db, env["DATABASE_DIRECT_URL"] || env["DATABASE_URL"]!, (m) => log.warn(m));
await syncSystemRoles(db); // brings every hospital's built-in roles up to date with the product defaults
clearAuthzCache();
const redis = env["REDIS_URL"] ? new (await import("ioredis")).Redis(env["REDIS_URL"], { connectTimeout: 1_000, commandTimeout: 500, maxRetriesPerRequest: 1, enableOfflineQueue: false }) : undefined;
redis?.on("error", (err) => log.warn({ err }, "redis"));

const app = await buildApp(db, {
  jwtSecret: env["JWT_SECRET"]!, provider: createProvider(), gateway: createGateway(), gateways: configuredGateways(), abdm: createAbdm(), store, logger: log, metrics, closing, redis, corsOrigins: env["CORS_ORIGINS"]?.split(",").map((o) => o.trim()), messagingLive: (env["MESSAGING_PROVIDER"] ?? "console") !== "console",
  push: env["PUSH_PROVIDER"] === "expo", devCodes: env["AUTH_DEV_CODES"] === "true", trustProxy: proxies(env["TRUST_PROXY"]), metricsToken: env["METRICS_TOKEN"], reportTokens: { gupshup: env["MESSAGE_REPORTS_TOKEN"], webhook: env["MESSAGING_WEBHOOK_TOKEN"], ...(env["WHATSAPP_APP_SECRET"] ? { whatsapp: { appSecret: env["WHATSAPP_APP_SECRET"], verifyToken: env["WHATSAPP_VERIFY_TOKEN"], phoneNumberId: env["WHATSAPP_PHONE_NUMBER_ID"] } } : {}) }, bodyLimit: env["API_BODY_LIMIT"] ? Number(env["API_BODY_LIMIT"]) : undefined,
});
const inside = env["METRICS_PORT"] ? internalServer({ metrics, ready: readiness(db, store, closing), token: env["METRICS_TOKEN"] }).listen(Number(env["METRICS_PORT"]), env["METRICS_HOST"] ?? "127.0.0.1") : null;

// The regular ABDM work of every hospital that uses it. It opens sealed keys and records, which the worker cannot, so it runs here. The lease in the
// database lets one server at a time do it for a hospital, and the operator's system page shows how it goes, like any other background work.
const abdmWork = new JobRunner(db, [abdmJob(app.abdm!)], log, { concurrency: 2, metrics });
let round: Promise<unknown> | null = null;
setInterval(() => { if (!closing.closing) round ??= abdmWork.drain().catch((err) => log.error({ err }, "abdm")).finally(() => { round = null; }); }, 20_000).unref();

/**
 * Asked to stop: say "not ready" first and wait, so the proxy sends new requests elsewhere; then finish what is running, write out the log and leave.
 * Whatever happens, the process is gone after half a minute.
 */
async function stop(why: string, code = 0) {
  if (closing.closing) return;
  closing.closing = true;
  log.info({ why }, "stopping");
  setTimeout(() => process.exit(code || 1), 30_000 + Number(env["SHUTDOWN_DELAY_MS"] ?? 0)).unref();
  await new Promise((r) => setTimeout(r, Number(env["SHUTDOWN_DELAY_MS"] ?? 0)));
  // A browser keeps its connection open long after the answer; those are closed as they fall idle, or closing would wait for them.
  const idle = setInterval(() => app.server.closeIdleConnections(), 100);
  await round; await app.close().catch((err) => log.error({ err }, "closing"));
  clearInterval(idle);
  await flushLogs();
  await leaveCaches(); inside?.close(); redis?.disconnect();
  await db.$disconnect().catch(() => undefined);
  log.info("stopped");
  process.exit(code);
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void stop(sig));
// Something nobody handled: the state of this process is unknown, so it finishes its requests and lets a fresh one take over.
process.on("unhandledRejection", (err) => { log.fatal({ err }, "unhandled rejection"); void stop("unhandled rejection", 1); });
process.on("uncaughtException", (err) => { log.fatal({ err }, "uncaught exception"); void stop("uncaught exception", 1); });

await app.listen({ port: Number(env["PORT"] ?? 4000), host: env["HOST"] ?? "0.0.0.0" });
