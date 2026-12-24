import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { staff } from "./guards";
import { httpError } from "./util";

/** How long an answer is kept for a request sent again. Long enough for a counter that was offline over a weekend. */
const KEEP_DAYS = 7;

/** The same content gives the same text, whatever order the keys arrive in. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`
      : JSON.stringify(v ?? null);

/** Two transactions waiting on each other: PostgreSQL ends one of them, and nothing of it remains. */
const collided = (e: unknown) => (e as { code?: string }).code === "P2034" || /40P01|deadlock detected/.test(String((e as Error).message ?? e));

/**
 * Runs a change to money or stock in one transaction and answers with its result.
 *
 * With an `Idempotency-Key` header, the key and the answer are written in that same transaction. So either both the change and its answer
 * exist or neither does, even when the server stops right after the commit and before the answer reaches the counter: sending the request
 * again returns the first answer and changes nothing. Two copies arriving together take turns on the key. The same key with different content
 * is refused. An error is never kept: the change did not happen, so trying again is a fresh attempt.
 */
export async function once<T>(db: PrismaClient, req: FastifyRequest, reply: FastifyReply, status: number | ((result: T) => number), fn: (tx: TenantTx) => Promise<T>, opts: { timeout?: number } = {}): Promise<FastifyReply> {
  const { tid: tenantId, sub: actorId } = staff(req);
  const header = req.headers["idempotency-key"];
  const key = typeof header === "string" ? header.trim() : undefined;
  if (key !== undefined && !/^[\w.:-]{8,100}$/.test(key)) throw httpError(400, "The Idempotency-Key header must be 8 to 100 letters, digits, dots or dashes");
  const route = `${req.method} ${req.url.split("?")[0]}`;
  const branch = req.headers["x-branch-id"];
  const requestHash = createHash("sha256").update(`${route}\n${typeof branch === "string" ? branch : ""}\n${canonical(req.body ?? null)}`).digest("hex");

  const attempt = () => withTenant(db, tenantId, async (tx): Promise<{ status: number; body: unknown; replayed: boolean }> => {
    if (key) {
      const expiresAt = new Date(Date.now() + KEEP_DAYS * 86_400_000);
      // Waits here while another request with the same key is still at work.
      const mine = await tx.$executeRaw`INSERT INTO hms.idempotency_keys (id, tenant_id, key, route, request_hash, actor_id, expires_at)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${key}, ${route}, ${requestHash}, ${actorId}::uuid, ${expiresAt}) ON CONFLICT (tenant_id, key) DO NOTHING`;
      if (mine === 0) {
        const first = await tx.idempotencyKey.findUniqueOrThrow({ where: { tenantId_key: { tenantId, key } } });
        if (first.requestHash !== requestHash || first.actorId !== actorId) throw httpError(422, "This request was already used for something else. Start again.", { code: "KEY_REUSED" });
        return { status: first.status!, body: first.response, replayed: true };
      }
    }
    const body = await fn(tx), code = typeof status === "function" ? status(body) : status;
    if (key) await tx.idempotencyKey.update({ where: { tenantId_key: { tenantId, key } }, data: { status: code, response: JSON.parse(JSON.stringify(body ?? null)) } });
    return { status: code, body, replayed: false };
  }, { timeout: opts.timeout ?? 20_000, maxWait: 10_000 });

  for (let left = 3; ; left--) {
    try {
      const r = await attempt();
      if (r.replayed) reply.header("idempotency-replayed", "true");
      return reply.code(r.status).send(r.body);
    } catch (e) {
      if (left === 0 || !collided(e)) throw e;
    }
  }
}
