import { withTenant, type PrismaClient } from "@hms/db";
import { networkError, ProviderError } from "./provider";

/** Expo's push service, as documented at https://docs.expo.dev/push-notifications/sending-notifications/ */
export interface PushOut { to: string; title: string; body: string; data?: Record<string, string>; urgent: boolean; ttlSeconds?: number }
export type Ticket = { ok: true; id: string } | { ok: false; error: string; message: string };
export interface PushProvider { readonly name: string; send(batch: PushOut[]): Promise<Ticket[]>; receipts(ids: string[]): Promise<Map<string, { ok: boolean; error?: string; message?: string }>> }

export const PUSH_BATCH = 100, RECEIPT_BATCH = 1000;

export class ExpoPush implements PushProvider {
  readonly name = "expo";
  constructor(private o: { accessToken?: string; url?: string; timeoutMs?: number } = {}) {}
  private async post(path: string, body: unknown): Promise<{ data?: unknown; errors?: { code?: string; message?: string }[] }> {
    let res: Response;
    try {
      res = await fetch(`${this.o.url ?? "https://exp.host"}/--/api/v2/push/${path}`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", ...(this.o.accessToken ? { authorization: `Bearer ${this.o.accessToken}` } : {}) }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000) });
    } catch (e) { throw networkError(e); }
    const json = (await res.json().catch(() => ({}))) as { data?: unknown; errors?: { code?: string; message?: string }[] };
    if (!res.ok || json.errors?.length) { const code = json.errors?.[0]?.code ?? String(res.status); throw new ProviderError(`Expo refused the request (${code})`, res.status === 429 || res.status >= 500, res.status === 429 || res.status >= 500 ? "temporary" : "account"); }
    return json;
  }
  async send(batch: PushOut[]): Promise<Ticket[]> {
    const r = await this.post("send", batch.map((m) => ({ to: m.to, title: m.title, body: m.body, data: m.data, sound: "default", priority: m.urgent ? "high" : "default", channelId: m.urgent ? "urgent" : "default", ...(m.ttlSeconds ? { ttl: m.ttlSeconds } : {}) })));
    const tickets = (Array.isArray(r.data) ? r.data : [r.data]) as { status?: string; id?: string; message?: string; details?: { error?: string } }[];
    return batch.map((_, i) => { const t = tickets[i]; return t?.status === "ok" && t.id ? { ok: true, id: t.id } : { ok: false, error: t?.details?.error ?? "Unknown", message: t?.message ?? "no answer for this one" }; });
  }
  async receipts(ids: string[]) {
    const r = await this.post("getReceipts", { ids });
    return new Map(Object.entries((r.data ?? {}) as Record<string, { status?: string; message?: string; details?: { error?: string } }>).map(([id, x]) => [id, { ok: x.status === "ok", error: x.details?.error, message: x.message }]));
  }
}
/** Development: prints that something would have been shown. */
export class ConsolePush implements PushProvider {
  readonly name = "console";
  readonly sent: PushOut[] = [];
  async send(batch: PushOut[]): Promise<Ticket[]> { this.sent.push(...batch); if (process.env["NODE_ENV"] !== "test") for (const m of batch) console.log(`[push] ${m.title}: ${m.body}`); return batch.map(() => ({ ok: true, id: `console-${crypto.randomUUID()}` })); }
  async receipts(ids: string[]) { return new Map(ids.map((id) => [id, { ok: true }])); }
}
/** Off unless chosen: nobody is told that a phone will ring when it will not. */
export function createPush(env: Record<string, string | undefined> = process.env): PushProvider | null {
  const kind = env["PUSH_PROVIDER"] ?? (env["NODE_ENV"] === "production" ? "off" : "console");
  return kind === "expo" ? new ExpoPush({ accessToken: env["EXPO_ACCESS_TOKEN"] }) : kind === "console" && env["NODE_ENV"] !== "production" ? new ConsolePush() : null;
}

const MAX = 6, WAIT = [15_000, 30_000, 120_000, 600_000, 1_800_000];

/** Sends one hospital's waiting notifications. A phone whose app is gone, or whose owner has signed out since, is dropped. */
export async function deliverPush(db: PrismaClient, push: PushProvider, tenantId: string, now = new Date()): Promise<{ sent: number; failed: number; retried: number; more: boolean }> {
  const lease = new Date(now.getTime() + 60_000), out = { sent: 0, failed: 0, retried: 0, more: false };
  const rows = await withTenant(db, tenantId, (tx) => tx.$queryRaw<{ id: string; token: string; title: string; body: string; data: Record<string, string> | null; urgent: boolean; attempts: number; expires_at: Date | null; live: boolean }[]>`
    WITH turn AS MATERIALIZED (SELECT id FROM hms.push_messages WHERE tenant_id = ${tenantId}::uuid AND status = 'QUEUED' AND next_attempt_at <= ${now} ORDER BY urgent DESC, next_attempt_at LIMIT ${PUSH_BATCH} FOR UPDATE SKIP LOCKED)
    UPDATE hms.push_messages m SET next_attempt_at = ${lease} FROM turn WHERE m.tenant_id = ${tenantId}::uuid AND m.id = turn.id
    RETURNING m.id, m.token, m.title, m.body, m.data, m.urgent, m.attempts, m.expires_at,
      EXISTS (SELECT 1 FROM platform.push_tokens k JOIN platform.sessions s ON s.id = k.session_id WHERE k.token = m.token AND k.identity_id = m.identity_id AND s.ended_at IS NULL AND s.expires_at > now()) AS live`);
  out.more = rows.length === PUSH_BATCH;
  const set = (ids: string[], data: object) => (ids.length ? withTenant(db, tenantId, (tx) => tx.pushMessage.updateMany({ where: { id: { in: ids } }, data })) : Promise.resolve());
  const late = rows.filter((r) => r.expires_at && r.expires_at <= now), gone = rows.filter((r) => !late.includes(r) && !r.live), go = rows.filter((r) => !late.includes(r) && r.live);
  await set(late.map((r) => r.id), { status: "FAILED", error: "Too late to be useful" });
  await set(gone.map((r) => r.id), { status: "FAILED", error: "Signed out on that phone" });
  out.failed += late.length + gone.length;
  if (go.length === 0) return out;
  const again = async (r: (typeof rows)[number], why: string) => { const attempts = r.attempts + 1, end = attempts >= MAX; await set([r.id], { attempts, error: why.slice(0, 300), status: end ? "FAILED" : "QUEUED", nextAttemptAt: new Date(now.getTime() + WAIT[Math.min(attempts, WAIT.length) - 1]!) }); end ? out.failed++ : out.retried++; };
  let tickets: Ticket[];
  try { tickets = await push.send(go.map((r) => ({ to: r.token, title: r.title, body: r.body, data: r.data ?? undefined, urgent: r.urgent, ttlSeconds: r.expires_at ? Math.max(60, Math.round((r.expires_at.getTime() - now.getTime()) / 1000)) : undefined }))); }
  // A second ring for the same critical result does no harm; a missing one might. So a lost answer is tried again.
  catch (e) { for (const r of go) await again(r, (e as Error).message); throw e; }
  for (const [i, r] of go.entries()) {
    const t = tickets[i]!;
    if (t.ok) { await set([r.id], { status: "SENT", sentAt: new Date(), attempts: r.attempts + 1, ticketId: t.id, error: null, nextAttemptAt: new Date(now.getTime() + 15 * 60_000) }); out.sent++; }
    else if (t.error === "DeviceNotRegistered") { await forget(db, r.token); await set([r.id], { status: "FAILED", error: "The app is no longer on that phone" }); out.failed++; }
    else if (t.error === "MessageRateExceeded" || t.error === "Unknown") await again(r, t.message);
    else { await set([r.id], { status: "FAILED", attempts: r.attempts + 1, error: `${t.error}: ${t.message}`.slice(0, 300) }); out.failed++; }
  }
  return out;
}

/** Asks Expo what became of notifications sent a quarter of an hour ago or more. It keeps the answers for a day. */
export async function checkReceipts(db: PrismaClient, push: PushProvider, tenantId: string, now = new Date()): Promise<{ checked: number }> {
  const rows = await withTenant(db, tenantId, (tx) => tx.pushMessage.findMany({ where: { status: "SENT", nextAttemptAt: { lte: now }, ticketId: { not: null } }, select: { id: true, token: true, ticketId: true, sentAt: true }, orderBy: { nextAttemptAt: "asc" }, take: RECEIPT_BATCH }));
  if (rows.length === 0) return { checked: 0 };
  const got = await push.receipts(rows.map((r) => r.ticketId!));
  const ok: string[] = [], wait: string[] = [], lost: string[] = [];
  for (const r of rows) {
    const x = got.get(r.ticketId!);
    if (!x) { (r.sentAt && now.getTime() - r.sentAt.getTime() > 24 * 3_600_000 ? lost : wait).push(r.id); continue; }
    if (x.ok) { ok.push(r.id); continue; }
    if (x.error === "DeviceNotRegistered") await forget(db, r.token);
    await withTenant(db, tenantId, (tx) => tx.pushMessage.update({ where: { id: r.id }, data: { status: "FAILED", error: `${x.error ?? "Failed"}: ${x.message ?? ""}`.slice(0, 300).replace(r.token, "[token]") } }));
  }
  await withTenant(db, tenantId, async (tx) => {
    if (ok.length) await tx.pushMessage.updateMany({ where: { id: { in: ok } }, data: { status: "DELIVERED", deliveredAt: now } });
    if (lost.length) await tx.pushMessage.updateMany({ where: { id: { in: lost } }, data: { status: "FAILED", error: "No receipt came within a day" } });
    if (wait.length) await tx.pushMessage.updateMany({ where: { id: { in: wait } }, data: { nextAttemptAt: new Date(now.getTime() + 15 * 60_000) } });
  });
  return { checked: rows.length };
}
const forget = (db: PrismaClient, token: string) => db.pushToken.deleteMany({ where: { token } });
