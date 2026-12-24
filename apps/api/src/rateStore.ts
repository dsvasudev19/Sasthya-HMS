import type { FastifyRequest } from "fastify";
import type { PrismaClient } from "@hms/db";
import { throttleKey } from "./throttle";

interface Count { known: number; pending: number; endsAt: number; syncedAt: number; busy: boolean }
type Done = (err: Error | null, r?: { current: number; ttl: number }) => void;

/** Up to this many a minute, every request is counted in the database before it is answered. Above it, servers report their counts in small batches. */
const EXACT_UP_TO = 60;

/**
 * Request counters in PostgreSQL, so a limit is one limit however many API servers there are. High limits are counted here and added to the shared
 * total every second or every few dozen requests, so they may be overrun by a few per cent; low ones (sign-in, codes) are exact. If the database
 * does not answer, this server goes on counting for itself.
 */
export class SharedRateStore {
  private local: Map<string, Count>;
  constructor(private db: PrismaClient, private prefix = "", local?: Map<string, Count>) { this.local = local ?? new Map(); }

  child(o: { routeInfo?: { method?: string | string[]; url?: string } }) { return new SharedRateStore(this.db, `${String(o.routeInfo?.method ?? "")}${o.routeInfo?.url ?? ""}|`, this.local); }

  incr(key: string, done: Done, windowMs: number, max: number) {
    const name = throttleKey("rate", this.prefix, key), now = Date.now();
    let c = this.local.get(name);
    if (!c || c.endsAt <= now) {
      if (this.local.size > 20_000) for (const [k, v] of this.local) if (v.endsAt <= now || this.local.size > 30_000) this.local.delete(k);
      this.local.set(name, c = { known: 0, pending: 0, endsAt: now + windowMs, syncedAt: 0, busy: false });
    }
    const row = c;
    row.pending++;
    const answer = (current = row.known + row.pending) => done(null, { current, ttl: Math.max(1, row.endsAt - Date.now()) });
    if (max <= EXACT_UP_TO || row.syncedAt === 0) { void this.sync(name, row, windowMs, true).then(answer, () => answer()); return; }
    if (!row.busy && (row.pending >= max / 40 || now - row.syncedAt > 1_000)) void this.sync(name, row, windowMs, false).catch(() => undefined);
    answer();
  }

  private async sync(name: string, c: Count, windowMs: number, alone: boolean): Promise<number> {
    // Counting exactly: this request's own one. Otherwise everything counted here since the last time.
    const n = alone ? 1 : c.pending;
    c.busy = true;
    try {
      const [r] = await this.db.$queryRaw<{ hits: number; ttl: number }[]>`
        INSERT INTO platform.rate_limits AS t (key, hits, window_ends_at) VALUES (${name}, ${n}, now() + make_interval(secs => ${windowMs / 1000}::float8))
        ON CONFLICT (key) DO UPDATE SET hits = CASE WHEN t.window_ends_at <= now() THEN excluded.hits ELSE t.hits + excluded.hits END, window_ends_at = CASE WHEN t.window_ends_at <= now() THEN excluded.window_ends_at ELSE t.window_ends_at END
        RETURNING hits, (extract(epoch FROM window_ends_at - now()) * 1000)::float8 AS ttl`;
      c.pending = Math.max(0, c.pending - n); c.known = Math.max(c.known, r!.hits); c.endsAt = Date.now() + r!.ttl; c.syncedAt = Date.now();
      return r!.hits;
    } finally { c.busy = false; }
  }
}

/**
 * Who a request counts against. Someone signed in is counted by their session, so a hospital whose hundred desks share one address is not held to
 * one person's limit; the token's signature is checked, so a made-up one changes nothing. Sign-in and other routes with a limit of their own always
 * count by address. An IPv6 visitor is counted by their /64 network, since each of them can use every address in it.
 */
export function rateKey(req: FastifyRequest): string {
  const own = req.routeOptions.config?.rateLimit !== undefined;
  const token = own ? undefined : /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (token) try { const c = req.server.jwt.verify<{ sid?: string }>(token); if (c.sid) return `session:${c.sid}`; } catch { /* counted by address */ }
  return `ip:${network(req.ip)}`;
}
export const RATE_MAX = { session: 600, address: 1200 };

export function network(ip: string): string {
  const v4 = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(ip)?.[1];
  if (v4) return v4;
  const [head = "", tail] = ip.split("%")[0]!.split("::");
  const a = head.split(":").filter(Boolean), b = tail === undefined ? [] : tail.split(":").filter(Boolean);
  const all = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return `${all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(":")}::/64`;
}
