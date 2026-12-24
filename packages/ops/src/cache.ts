import { randomUUID } from "node:crypto";
import { listen, type Listener, type PrismaClient } from "@hms/db";

const CHANNEL = "hms_cache";
const me = randomUUID();
/** [cache, key or null for everything, "p" when the key is the beginning of the keys meant] */
type Drop = [string, string | null, "p"?];

const caches = new Map<string, SharedCache<unknown>>();
let sender: PrismaClient | null = null;
let queue: Drop[] = [];
let sending: Promise<void> | null = null;

/**
 * A short-lived copy of something in the database, on this server. A change made here is dropped here at once and on every other server a moment
 * later, through the database itself (LISTEN/NOTIFY). The time to live is the backstop for a change nobody announced, or a lost connection.
 */
export class SharedCache<V> {
  private rows = new Map<string, { at: number; v: V }>();
  private loading = new Map<string, Promise<V>>();
  /** Goes up with every drop, so a value read before a change is never stored after it. */
  private epoch = 0;
  constructor(readonly name: string, private ttlMs: number, private max = 5_000) { caches.set(name, this as SharedCache<unknown>); }

  async get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.peek(key);
    if (hit !== undefined) return hit;
    let p = this.loading.get(key);
    if (!p) {
      const epoch = this.epoch;
      p = load().then((v) => { if (epoch === this.epoch) this.set(key, v); return v; });
      this.loading.set(key, p);
      const done = () => { if (this.loading.get(key) === p) this.loading.delete(key); };
      p.then(done, done);
    }
    return p;
  }
  peek(key: string): V | undefined { const r = this.rows.get(key); return r && Date.now() - r.at < this.ttlMs ? r.v : undefined; }
  set(key: string, v: V) { if (this.rows.size >= this.max && !this.rows.has(key)) this.rows.delete(this.rows.keys().next().value!); this.rows.set(key, { at: Date.now(), v }); }
  /** A marker to hand to `setIf`: the value is stored only if nothing was dropped since. */
  mark() { return this.epoch; }
  setIf(mark: number, key: string, v: V) { if (mark === this.epoch) this.set(key, v); }

  /** Forget one key, or everything, here and on every other server. */
  drop(key?: string) { this.dropHere(key ?? null); announce([this.name, key ?? null]); }
  dropPrefix(prefix: string) { this.dropHere(prefix, true); announce([this.name, prefix, "p"]); }
  dropHere(key: string | null, prefix = false) {
    this.epoch++; this.loading.clear();
    if (key === null) this.rows.clear();
    else if (!prefix) this.rows.delete(key);
    else for (const k of [...this.rows.keys()]) if (k.startsWith(key)) this.rows.delete(k);
  }
}

function announce(d: Drop) {
  if (!sender) return;
  queue.push(d);
  sending ??= Promise.resolve().then(async () => {
    while (queue.length && sender) { const batch = queue.splice(0, 60); await notifyCaches(sender, batch).catch(() => undefined); }
  }).finally(() => { sending = null; });
}
/** Resolves once every change made so far has been announced. A reply waits for this, so the next request sees the change on whichever server it lands. */
export const announced = (): Promise<void> | null => sending;

/** For a process without caches of its own (the worker): tells the API servers to forget something. */
export async function notifyCaches(db: PrismaClient, drops: Drop[]): Promise<void> {
  await db.$executeRaw`SELECT pg_notify(${CHANNEL}, ${JSON.stringify({ from: me, drops })})`;
}

let listener: Listener | null = null;
/** Connects this process's caches to every other server's. `url` must reach PostgreSQL itself: LISTEN does not work through PgBouncer in transaction mode. */
export async function joinCaches(db: PrismaClient, url: string, log?: (msg: string) => void): Promise<Listener> {
  sender = db;
  await listener?.close();
  const clearAll = () => { for (const c of caches.values()) c.dropHere(null); };
  listener = await listen(url, CHANNEL, (payload) => {
    const m = JSON.parse(payload) as { from: string; drops: Drop[] };
    if (m.from !== me) for (const [name, key, p] of m.drops) caches.get(name)?.dropHere(key, p === "p");
  }, clearAll, log); // whatever was announced while the connection was down is unknown, so everything is read afresh
  return listener;
}
export async function leaveCaches() { sender = null; await listener?.close(); listener = null; }
export const cacheLink = () => listener?.connected() ?? null;
