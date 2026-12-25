import { readdirSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { Prisma, PrismaClient } from "../generated/prisma/client";

export * from "../generated/prisma/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const num = (name: string, fallback: number) => { const v = Number(process.env[name]); return process.env[name] && Number.isFinite(v) && v >= 0 ? v : fallback; };
const pools = new WeakMap<object, pg.Pool>();

/**
 * Every connection of the app speaks UTC, whatever the server is set to. Prisma sends a time without its zone, meaning UTC, so a server on
 * Asia/Kolkata stored each one five and a half hours early, and a session just opened was refused as left unused.
 */
const UTC = "-c timezone=UTC";

export interface DbOptions { max?: number; statementTimeoutMs?: number; name?: string }
/**
 * Client that connects as the DML-only app role (DATABASE_URL). It cannot run DDL or bypass RLS. The limits keep one slow query or a forgotten
 * transaction from taking the whole service with it: a statement, a wait for a lock and an idle transaction each end on their own.
 */
export function createDb(connectionString = process.env["DATABASE_URL"], o: DbOptions = {}): PrismaClient {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const pool = new pg.Pool({
    connectionString, options: UTC, max: o.max ?? num("DB_POOL_MAX", 10), application_name: o.name ?? "hms", keepAlive: true,
    connectionTimeoutMillis: num("DB_CONNECT_TIMEOUT_MS", 5_000), idleTimeoutMillis: num("DB_IDLE_CLIENT_MS", 30_000), maxLifetimeSeconds: num("DB_CONNECTION_LIFETIME_S", 1_800),
    statement_timeout: o.statementTimeoutMs ?? num("DB_STATEMENT_TIMEOUT_MS", 30_000), lock_timeout: num("DB_LOCK_TIMEOUT_MS", 10_000), idle_in_transaction_session_timeout: num("DB_IDLE_TRANSACTION_MS", 30_000),
  });
  pool.on("error", () => undefined); // an idle connection the server closed: the pool replaces it, and the process must not end over it
  const db = new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true }), transactionOptions: { maxWait: num("DB_TRANSACTION_WAIT_MS", 5_000), timeout: num("DB_TRANSACTION_MS", 15_000) } });
  pools.set(db, pool);
  return db;
}
/** Connections open, idle, and requests waiting for one. */
export const poolStats = (db: PrismaClient) => { const p = pools.get(db); return p ? { max: p.options.max, total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount } : null; };

export interface Listener { connected(): boolean; close(): Promise<void> }
/**
 * Listens to one channel on a connection of its own and keeps it: a lost connection is made again, and `onGap` runs each time, because messages sent
 * in between are gone for good. Resolves after the first attempt, connected or not.
 */
export async function listen(url: string, channel: string, onMessage: (payload: string) => void, onGap: () => void, log?: (msg: string) => void): Promise<Listener> {
  let client: pg.Client | null = null, closed = false, wait = 250, timer: ReturnType<typeof setTimeout> | undefined, ping: ReturnType<typeof setInterval> | undefined;
  const again = () => { if (closed || timer) return; timer = setTimeout(() => { timer = undefined; void connect(); }, wait); timer.unref(); wait = Math.min(wait * 2, 10_000); };
  const lost = (c: pg.Client, why: string) => { if (client !== c) return; client = null; clearInterval(ping); c.removeAllListeners("notification"); void c.end().catch(() => undefined); if (!closed) { log?.(`${channel}: connection lost (${why}), connecting again`); again(); } };
  async function connect() {
    const c = new pg.Client({ connectionString: url, application_name: `hms-${channel}`, keepAlive: true, connectionTimeoutMillis: 5_000 });
    c.on("error", (e) => lost(c, e.message));
    c.on("end", () => lost(c, "ended"));
    c.on("notification", (m) => { try { onMessage(m.payload ?? ""); } catch { /* a message from another version: the time to live covers it */ } });
    try {
      await c.connect();
      await c.query(`LISTEN "${channel.replace(/"/g, "")}"`);
      if (closed) { await c.end(); return; }
      client = c; wait = 250;
      onGap();
      // A connection cut without a goodbye looks alive until something is asked of it.
      ping = setInterval(() => { const t = setTimeout(() => lost(c, "no answer"), 5_000); c.query("SELECT 1").then(() => clearTimeout(t), () => { clearTimeout(t); lost(c, "no answer"); }); }, 20_000);
      ping.unref();
    } catch (e) { void c.end().catch(() => undefined); log?.(`${channel}: cannot connect (${(e as Error).message})`); again(); }
  }
  await connect();
  return { connected: () => client !== null, close: async () => { closed = true; clearTimeout(timer); clearInterval(ping); const c = client; client = null; await c?.end().catch(() => undefined); } };
}

/** The newest change to the database this version of the code knows about. Built servers have it compiled in; a checkout reads its own folder. */
declare const __LATEST_MIGRATION__: string | undefined;
export function latestMigration(): string | null {
  if (typeof __LATEST_MIGRATION__ !== "undefined") return __LATEST_MIGRATION__;
  try { return readdirSync(new URL("../prisma/migrations", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort().at(-1) ?? null; } catch { return null; }
}

export type TenantTx = Prisma.TransactionClient;

/**
 * Runs `fn` in one transaction pinned to a tenant. `set_config(..., true)` is transaction-local, so it is safe
 * behind PgBouncer; row-level security then hides every other tenant's rows in `hms`.
 * The tenant id must come from the verified token + membership, never from the request body.
 */
export async function withTenant<T>(
  db: PrismaClient,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  opts?: { timeout?: number; maxWait?: number },
): Promise<T> {
  if (!UUID.test(tenantId)) throw new Error("Invalid tenant id");
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  }, opts);
}

/** Owner-role client for migrations tooling, seeds and test fixtures. Never use it in request handling. */
export function createAdminDb(connectionString = process.env["MIGRATOR_DATABASE_URL"]): PrismaClient {
  if (!connectionString) throw new Error("MIGRATOR_DATABASE_URL is not set");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString.replace(/\?schema=.*$/, ""), options: UTC }) });
}

/** Next value of a per-tenant sequence. Atomic, so concurrent requests never get the same number. */
export async function nextSeq(tx: TenantTx, tenantId: string, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO hms.counters (tenant_id, key, value) VALUES (${tenantId}::uuid, ${key}, 1)
    ON CONFLICT (tenant_id, key) DO UPDATE SET value = hms.counters.value + 1
    RETURNING value`;
  return rows[0]!.value;
}
