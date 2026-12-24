import { housekeeping, paperOf, purgeLogs, runDueSchedules, sendDaySummaries } from "@hms/api/jobs";
import { monthOf } from "@hms/billing-core";
import { escalateLabAlerts } from "@hms/db/lab";
import { remindWardAlerts } from "@hms/db/ward";
import { purgeHeldBills, purgeIdempotencyKeys } from "@hms/db/money";
import { enforceBilling, generateInvoices } from "@hms/db/platform-billing";
import { checkReceipts, deliverDue, deliverPush, scheduleReminders, type MessageProvider, type PushProvider } from "@hms/notifications";
import { notifyCaches, type Job } from "@hms/ops";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const LIVE = ["TRIAL", "ACTIVE"] as const;

/**
 * Everything the worker does, one hospital at a time. Each run is safe to repeat and safe beside another copy of itself, because a run that took too
 * long may still be finishing when the next one starts.
 */
export function workerJobs(o: { provider: MessageProvider; push: PushProvider | null; webUrl: string }): Job[] {
  return [
    {
      // Patients come first: this has its own turn, waits at most a minute after a failure, and goes on for a hospital that is suspended.
      name: "lab-escalation", tenants: [...LIVE, "SUSPENDED"], everyMs: MINUTE, budgetMs: 20_000, maxBackoffMs: MINUTE, urgent: true,
      async run({ db, scope, log }) { const { escalated } = await escalateLabAlerts(db, new Date(), [scope]); if (escalated) log.warn({ escalated }, "critical lab alerts passed the time limit"); },
    },
    {
      name: "ward-alerts", tenants: [...LIVE, "SUSPENDED"], everyMs: MINUTE, budgetMs: 20_000, maxBackoffMs: MINUTE, urgent: true,
      async run({ db, scope, log }) { const { reminded } = await remindWardAlerts(db, new Date(), [scope]); if (reminded) log.warn({ reminded }, "ward alerts sent again because nobody answered"); },
    },
    ...(o.push ? [{
      name: "push", tenants: [...LIVE, "SUSPENDED"], everyMs: 5_000, budgetMs: 25_000, maxBackoffMs: 2 * MINUTE, urgent: true,
      async run({ db, scope, log }) { const r = await deliverPush(db, o.push!, scope); if (r.sent || r.failed) log.info(r, "notifications"); return { more: r.more }; },
    } satisfies Job, {
      name: "push-receipts", tenants: [...LIVE, "SUSPENDED"], everyMs: 5 * MINUTE, budgetMs: 30_000,
      async run({ db, scope }) { await checkReceipts(db, o.push!, scope); },
    } satisfies Job] : []),
    {
      name: "reminders", tenants: [...LIVE], everyMs: MINUTE, budgetMs: 30_000,
      async run({ db, scope, log }) { const r = await scheduleReminders(db, new Date(), [scope]); if (r.queued) log.info({ queued: r.queued }, "reminders queued"); return { more: r.more }; },
    },
    {
      name: "messages", tenants: [...LIVE], everyMs: 10_000, budgetMs: 90_000, maxBackoffMs: 10 * MINUTE,
      async run({ db, scope, signal, log }) { const r = await deliverDue(db, o.provider, new Date(), 40, [scope], signal, (tenantId, messageId) => paperOf(db, tenantId, messageId)); if (r.sent || r.retried || r.failed) log.info(r, "messages"); if (r.stopped) throw new Error(r.stopped); return { more: r.more }; },
    },
    {
      name: "reports", tenants: [...LIVE], everyMs: 15 * MINUTE, budgetMs: 5 * MINUTE,
      async run({ db, scope, log }) {
        const made = await runDueSchedules(db, new Date(), [scope], async (r) => {
          const to = o.provider.email ? await db.identity.findFirst({ where: { id: r.createdBy, memberships: { some: { tenantId: r.tenantId, pausedAt: null } } }, select: { email: true } }) : null;
          if (to?.email) await o.provider.send({ to: to.email, channel: "EMAIL", subject: "A scheduled report is ready", template: "SCHEDULED_REPORT", reference: crypto.randomUUID(), body: `A report you scheduled is ready, for ${r.from}${r.to === r.from ? "" : ` to ${r.to}`}.\n\nSign in to see it: ${o.webUrl}/exports\n\nIt is not attached, because it holds hospital records.` });
        });
        if (made) log.info({ made }, "reports");
      },
    },
    {
      // The owner's evening summary, once a day for each person who asked for it.
      name: "day-summary", tenants: [...LIVE], everyMs: 2 * MINUTE, budgetMs: 2 * MINUTE,
      async run({ db, scope, log }) { const r = await sendDaySummaries(db, o.provider, scope); if (r.sent || r.failed) log.info(r, "evening summaries"); },
    },
    {
      // Trials that end, hospitals with overdue invoices, and those that have paid.
      name: "subscription", tenants: [...LIVE, "SUSPENDED"], everyMs: 15 * MINUTE, budgetMs: 30_000,
      async run({ db, scope, log }) { const r = await enforceBilling(db, new Date(), [scope]); if (r.trialsEnded || r.suspended || r.reactivated) { await notifyCaches(db, [["tenant", scope]]); log.info(r, "subscription changed"); } },
    },
    {
      name: "platform-invoices", tenants: [...LIVE, "SUSPENDED"], everyMs: 6 * HOUR, budgetMs: 2 * MINUTE,
      async run({ db, scope, log }) {
        const last = monthOf(new Date(Date.now() - 20 * 86_400_000)).label; // a date safely inside the previous month on the first days of a month
        if (last === monthOf(new Date()).label) return;
        const { created } = await generateInvoices(db, last, new Date(), [scope]); if (created) log.info({ month: last }, "subscription invoice created");
      },
    },
    {
      name: "kept-answers", tenants: [...LIVE, "SUSPENDED"], everyMs: 6 * HOUR, budgetMs: MINUTE,
      async run({ db, scope }) { await purgeIdempotencyKeys(db, new Date(), [scope]); await purgeHeldBills(db, new Date(), [scope]); },
    },
    { name: "housekeeping", everyMs: HOUR, budgetMs: 10 * MINUTE, async run({ db }) { await purgeLogs(db); await housekeeping(db); } },
  ];
}
