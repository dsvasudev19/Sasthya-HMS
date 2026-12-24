import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { TenantTx } from "@hms/db";
import { httpError } from "./util";

/** The oldest entry a phone may still send. After a day the patient's state has moved on, and the entry belongs on paper or in a dated note. */
export const LATEST_HOURS = 24;
/** Phones' clocks are a little off; anything further ahead is a wrong clock. */
const AHEAD_MS = 2 * 60_000;

/** When an entry was made on the phone, if it says so. Refused when it cannot be right, never silently changed. */
export function recordedAt(at: Date | undefined, now = new Date()): Date | undefined {
  if (!at) return undefined;
  if (at.getTime() > now.getTime() + AHEAD_MS) throw httpError(400, "The time on this entry is in the future. Check the clock on the phone.", { code: "CLOCK_AHEAD" });
  if (at.getTime() < now.getTime() - LATEST_HOURS * 3_600_000) throw httpError(409, `This entry is more than ${LATEST_HOURS} hours old, so it was not saved. Write it as a note with its date and time.`, { code: "TOO_OLD" });
  return at > now ? now : at;
}

const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`
      : JSON.stringify(v ?? null);

/**
 * Work a phone may send twice because the first answer never reached it. With an `Idempotency-Key` header (an id the phone made when the person
 * pressed Save), the first request does the work and leaves its key in the same transaction; the same request again gets what the first one made,
 * through `again`, and changes nothing. The same key with other content, or from somebody else, is refused. Without the header it simply runs.
 */
export async function onceFromPhone<T extends { id: string }>(tx: TenantTx, req: FastifyRequest, kind: string, o: { recordedAt?: Date }, work: () => Promise<T>, again: (id: string) => Promise<T>): Promise<T> {
  const header = req.headers["idempotency-key"];
  if (header === undefined) return work();
  const key = z.string().uuid().safeParse(header);
  if (!key.success) throw httpError(400, "The Idempotency-Key header must be a UUID here");
  const clientId = key.data.toLowerCase(), { sub: actorId } = req.user;
  const [{ tid }] = (await tx.$queryRaw`SELECT hms.current_tenant_id() AS tid`) as [{ tid: string }];
  const fingerprint = createHash("sha256").update(`${req.method} ${req.url.split("?")[0]}\n${canonical(req.body ?? null)}`).digest("hex");
  // Two copies arriving together take turns; the second one finds the first.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`entry:${tid}:${clientId}`}, 0))`;
  const first = await tx.deviceEntry.findUnique({ where: { tenantId_clientId: { tenantId: tid, clientId } } });
  if (first) {
    if (first.fingerprint !== fingerprint || first.actorId !== actorId) throw httpError(422, "This entry was already used for something else. Start again.", { code: "KEY_REUSED" });
    return again(first.resultId);
  }
  const made = await work();
  await tx.deviceEntry.create({ data: { tenantId: tid, clientId, actorId, kind, fingerprint, resultId: made.id, recordedAt: o.recordedAt } });
  return made;
}
