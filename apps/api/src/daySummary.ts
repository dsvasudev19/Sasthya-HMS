import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { fmtDate, ProviderError, render, toE164India, type MessageProvider } from "@hms/notifications";
import { clearAuthzCache, configureAuthz, staffWith } from "./authz";
import { istDay } from "./billing";
import { duesNow, periodBeds, periodMoney } from "./summary";

export interface DaySummarySettings { enabled: boolean; /** IST, HH:MM. */ time: string }
const KEY = "day_summary";
// The hour is a starting point for the hospital to change.
export const DAY_SUMMARY_DEFAULT: DaySummarySettings = { enabled: false, time: "20:30" };
export async function daySummarySettings(tx: TenantTx, tenantId: string): Promise<DaySummarySettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: KEY } } });
  return { ...DAY_SUMMARY_DEFAULT, ...((row?.value as Partial<DaySummarySettings> | undefined) ?? {}) };
}
export const saveDaySummarySettings = (tx: TenantTx, tenantId: string, value: DaySummarySettings) =>
  tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: KEY } }, update: { value: { ...value } }, create: { tenantId, key: KEY, value: { ...value } } });

/** One day as Overview shows it: every figure comes from the same place (summary.ts), so the two can never tell a different story. */
export async function dayFigures(tx: TenantTx, branches: { id: string; code: string }[], date: string) {
  const ids = branches.map((b) => b.id), at = istDay(date);
  const m = await periodMoney(tx, ids, date, date), beds = await periodBeds(tx, ids, date, date), dues = await duesNow(tx, ids);
  const v = await tx.appointment.groupBy({ by: ["status"], where: { branchId: { in: ids }, scheduledAt: { gte: at.from, lt: at.to } }, _count: { _all: true } });
  const n = (...s: string[]) => v.filter((x) => !s.length || s.includes(x.status)).reduce((a, x) => a + x._count._all, 0);
  const closings = await tx.dailyClosing.findMany({ where: { branchId: { in: ids }, date: new Date(`${date}T00:00:00Z`), reopenedAt: null }, select: { branchId: true, countedCashPaise: true, expectedCashPaise: true } });
  return {
    date, receivedPaise: m.receivedPaise, refundedPaise: m.refundedPaise, byMethod: m.byMethod, billedPaise: m.billedPaise, bills: m.bills, discountPaise: m.discountPaise, discountedBills: m.discounted, cancelledBills: m.voided,
    visits: { total: n(), completed: n("COMPLETED"), cancelled: n("CANCELLED", "NO_SHOW") }, admitted: beds.admitted, discharged: beds.discharged, duesPaise: dues.patientsPaise + dues.companiesPaise,
    /** Counted less expected, over the branches that have closed the day. */
    cashDifferencePaise: closings.length ? closings.reduce((a, c) => a + c.countedCashPaise - c.expectedCashPaise, 0) : null, notClosed: branches.filter((b) => !closings.some((c) => c.branchId === b.id)).map((b) => b.code),
  };
}
export type DayFigures = Awaited<ReturnType<typeof dayFigures>>;

const rs = (p: number) => `Rs ${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const WAY: Record<string, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card", CHEQUE: "Cheque", BANK_TRANSFER: "Bank transfer", INSURANCE: "Insurance" };
const cashWords = (f: DayFigures) => {
  const d = f.cashDifferencePaise, tally = d === null ? "" : d === 0 ? "tallies" : `${rs(Math.abs(d))} ${d < 0 ? "short" : "over"}`;
  return f.notClosed.length ? `${tally ? `${tally}, ` : ""}day not closed` : tally;
};
export const dayVars = (hospital: string, f: DayFigures) => ({
  hospital, date: fmtDate(new Date(`${f.date}T06:30:00Z`)), collected: rs(f.receivedPaise), billed: rs(f.billedPaise), visits: `${f.visits.total}, ${f.visits.completed} done`, beds: `${f.admitted} in, ${f.discharged} out`, dues: rs(f.duesPaise), cash: cashWords(f),
});
/** The longer text for email. No patient is named in it. */
export function dayText(hospital: string, f: DayFigures, several: boolean): string {
  const ways = Object.entries(f.byMethod).filter(([, v]) => v !== 0);
  return [
    `${hospital}, ${fmtDate(new Date(`${f.date}T06:30:00Z`))}`, "",
    `Collected: ${rs(f.receivedPaise)}`, `Given back: ${rs(f.refundedPaise)}`,
    ...(ways.length ? ["By way of paying, after money given back:", ...ways.map(([k, v]) => `  ${WAY[k] ?? k}: ${rs(v)}`)] : []), "",
    `Billed: ${rs(f.billedPaise)} on ${f.bills} ${f.bills === 1 ? "bill" : "bills"}`, `Discounts: ${rs(f.discountPaise)} on ${f.discountedBills}`, ...(f.cancelledBills ? [`Cancelled bills: ${f.cancelledBills}`] : []), `Still to collect, all open bills: ${rs(f.duesPaise)}`, "",
    `Visits: ${f.visits.total}, of which ${f.visits.completed} done and ${f.visits.cancelled} cancelled or missed`, `Admitted: ${f.admitted}. Discharged: ${f.discharged}`, "",
    f.cashDifferencePaise === null ? "Cash: not counted yet" : `Cash counted: ${f.cashDifferencePaise === 0 ? "tallies" : cashWords({ ...f, notClosed: [] })}`,
    ...(f.notClosed.length ? [`The day is not closed${several ? ` in ${f.notClosed.join(", ")}` : ""}, so these figures can still change.`] : []), "",
    "Turn this off in Swasthya: Overview, Evening summary.",
  ].join("\n");
}

const MINUTE = 60_000, MAX_TRIES = 4;
/** People who asked for it and may still see the hospital's money today, with the branches they may see. */
async function readers(db: PrismaClient, tenantId: string) {
  configureAuthz(db); clearAuthzCache(tenantId); // a permission taken away a minute ago counts
  const money = new Set((await staffWith(tenantId, "billing:read")).map((p) => p.id));
  return new Map((await staffWith(tenantId, "executive:read")).filter((p) => money.has(p.id)).map((p) => [p.id, p.branchIds]));
}

/**
 * Sends today's summary to everyone who asked for it, once the time has come. Safe to run every minute and on several workers: a person's row for the day
 * can be written once and taken once. What may have gone out is not sent again.
 */
export async function sendDaySummaries(db: PrismaClient, provider: MessageProvider, tenantId: string, now = new Date()): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 }, ist = new Date(now.getTime() + 5.5 * 3600_000).toISOString(), date = ist.slice(0, 10), day = new Date(`${date}T00:00:00Z`);
  const due = await withTenant(db, tenantId, async (tx) => {
    const s = await daySummarySettings(tx, tenantId);
    if (!s.enabled || ist.slice(11, 16) < s.time || (await tx.tenantSetting.count({ where: { key: "demo" } }))) return [];
    await tx.summarySend.updateMany({ where: { date: day, status: "SENDING", nextAttemptAt: { lte: now } }, data: { status: "FAILED", error: "It may or may not have arrived" } });
    const over = new Set((await tx.summarySend.findMany({ where: { date: day, OR: [{ status: { in: ["SENT", "FAILED", "SENDING"] } }, { nextAttemptAt: { gt: now } }] }, select: { identityId: true } })).map((x) => x.identityId));
    return (await tx.summarySubscriber.findMany()).filter((x) => !over.has(x.identityId));
  });
  if (!due.length) return out;
  const may = await readers(db, tenantId), tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
  for (const p of due) {
    const branchIds = may.get(p.identityId);
    if (!branchIds?.length) continue;
    const mine = await withTenant(db, tenantId, async (tx) => {
      await tx.summarySend.createMany({ data: [{ tenantId, identityId: p.identityId, date: day, channel: p.channel, nextAttemptAt: now }], skipDuplicates: true });
      return (await tx.summarySend.updateMany({ where: { identityId: p.identityId, date: day, status: "QUEUED", nextAttemptAt: { lte: now } }, data: { status: "SENDING", attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + 10 * MINUTE) } })).count === 1;
    });
    if (!mine) continue;
    const mark = (data: Parameters<TenantTx["summarySend"]["updateMany"]>[0]["data"]) => withTenant(db, tenantId, (tx) => tx.summarySend.updateMany({ where: { identityId: p.identityId, date: day, status: "SENDING" }, data }));
    const who = await db.identity.findUnique({ where: { id: p.identityId }, select: { phone: true, email: true } });
    if ((p.channel === "EMAIL" ? who?.email : who?.phone) !== p.contact) { await mark({ status: "FAILED", error: "The number or address has changed since it was confirmed" }); out.failed++; continue; }
    const f = await withTenant(db, tenantId, async (tx) => dayFigures(tx, await tx.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, code: true } }), date));
    const vars = dayVars(tenant.name, f), reference = crypto.randomUUID(), sms = { channel: "SMS" as const, body: render("OWNER_SUMMARY", "en", vars) };
    const send = (o: { channel: "SMS" | "WHATSAPP" | "EMAIL"; body: string }) => provider.send({ to: p.channel === "EMAIL" ? p.contact : toE164India(p.contact), template: "OWNER_SUMMARY", subject: `${tenant.name}: ${vars.date}`, vars, language: "en", reference, ...o });
    try {
      if (p.channel === "EMAIL") await send({ channel: "EMAIL", body: dayText(tenant.name, f, branchIds.length > 1) });
      else if (p.channel === "WHATSAPP" && provider.whatsapp !== false) await send({ channel: "WHATSAPP", body: sms.body }).catch((e) => { if (e instanceof ProviderError && e.useSms) return send(sms); throw e; });
      else await send(sms);
      await mark({ status: "SENT", sentAt: new Date(), error: null }); out.sent++;
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError((e as Error).message, false, "uncertain");
      const row = await withTenant(db, tenantId, (tx) => tx.summarySend.findFirst({ where: { identityId: p.identityId, date: day }, select: { attempts: true } }));
      const again = (err.kind === "temporary" || err.kind === "account") && (row?.attempts ?? MAX_TRIES) < MAX_TRIES;
      await mark({ status: again ? "QUEUED" : "FAILED", error: err.message.slice(0, 300), nextAttemptAt: new Date(now.getTime() + 10 * MINUTE) });
      if (!again) out.failed++;
    }
  }
  return out;
}
