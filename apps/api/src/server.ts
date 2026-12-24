import { createDb } from "@hms/db";
import { syncSystemRoles } from "@hms/db/access";
import { createGateway } from "@hms/billing-core";
import { createProvider } from "@hms/notifications";
import { createAbdm } from "./abdm/config";
import { abdmRound } from "./abdm/jobs";
import { buildApp } from "./app";
import { runDueSchedules } from "./exports";
import { purgeAuthRows } from "./session";
import { flushLogs, purgeLogs } from "./syslog";

const jwtSecret = process.env["JWT_SECRET"];
if (!jwtSecret) throw new Error("JWT_SECRET must be set");

/** Behind a load balancer or nginx, TRUST_PROXY says how many proxies to believe (1), or their addresses; without it everyone appears to come from the proxy. */
const proxies = (v: string | undefined) => (!v || v === "false" ? false : /^\d+$/.test(v) ? (_address: string, hop: number) => hop < Number(v) : v);

const db = createDb();
await syncSystemRoles(db); // brings every hospital's built-in roles up to date with the product defaults
const app = await buildApp(db, { jwtSecret, provider: createProvider(), gateway: createGateway(), abdm: createAbdm(), corsOrigins: process.env["CORS_ORIGINS"]?.split(","), messagingLive: (process.env["MESSAGING_PROVIDER"] ?? "console") !== "console",
  devCodes: process.env["AUTH_DEV_CODES"] === "true", trustProxy: proxies(process.env["TRUST_PROXY"]) });
// Keep the system log to its retention window, and write out what is buffered when the server is asked to stop.
setInterval(() => void purgeLogs(db).catch(() => undefined), 3_600_000).unref();
setInterval(() => void purgeAuthRows(db).catch(() => undefined), 3_600_000).unref();
// Links new visits of patients who agreed, and erases received records the moment their consent ends. One round at a time.
let round = false;
setInterval(() => { if (round || !app.abdm) return; round = true; void abdmRound(app.abdm).catch(() => undefined).finally(() => { round = false; }); }, 60_000).unref();
setInterval(() => void runDueSchedules(db).catch(() => undefined), 900_000).unref();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void flushLogs().finally(() => process.exit(0)); });
await app.listen({ port: Number(process.env["PORT"] ?? 4000), host: "0.0.0.0" });
