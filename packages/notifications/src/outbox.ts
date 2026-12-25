import { effectivePlan, resolveFeatures, type TenantPlanState } from "@hms/billing-core";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { enqueuePush, notifyPatient } from "@hms/db/push";
import type { DeliveryReport } from "./gupshup";
import { ProviderError, toE164India, type MessageProvider } from "./provider";
import { fmtDate, fmtTime, OPT_OUT_APPLIES, PAPER_TEMPLATES, render, TEMPLATES, type AccountTemplate, type TemplateName } from "./templates";
import { isWhatsappTemplate, whatsappBody, type WhatsappTemplate } from "./whatsapp";


export interface MessagingSettings {
  appointmentConfirmed: boolean;
  appointmentReminder: boolean;
  followUpReminder: boolean;
  cardExpiry: boolean;
  reportReady: boolean;
  /** A receipt after every payment a patient makes. */
  receiptAfterPayment: boolean;
  /** What goes by WhatsApp to the patients who agreed to it. Everything else, and everybody else, gets a text message. */
  whatsapp: PatientWhatsapp[];
  /** Reminders that fall between these times (IST, HH:MM) wait for the morning. The same time twice means no quiet hours. */
  quietFrom: string;
  quietTo: string;
}
export type PatientWhatsapp = Exclude<WhatsappTemplate, "OWNER_SUMMARY">;
// The hours are a starting point for the hospital to change, not taken from a rule. Answers to something the patient just did are sent at any time.
export const DEFAULT_SETTINGS: MessagingSettings = { appointmentConfirmed: true, appointmentReminder: true, followUpReminder: true, cardExpiry: true, reportReady: true, receiptAfterPayment: false, whatsapp: [], quietFrom: "21:00", quietTo: "08:00" };

export async function getSettings(tx: TenantTx, tenantId: string): Promise<MessagingSettings> {
  const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "messaging" } } });
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<MessagingSettings> | undefined) ?? {}) };
}

export async function saveSettings(tx: TenantTx, tenantId: string, s: Partial<MessagingSettings>): Promise<MessagingSettings> {
  const value = { ...(await getSettings(tx, tenantId)), ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) };
  await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "messaging" } }, update: { value: { ...value } }, create: { tenantId, key: "messaging", value: { ...value } } });
  return value;
}

const HOUR = 3600_000;
const ist = (d: Date) => new Date(d.getTime() + 5.5 * HOUR).toISOString();
const istDate = (d: Date) => ist(d).slice(0, 10);
export function isQuiet(s: Pick<MessagingSettings, "quietFrom" | "quietTo">, now: Date): boolean {
  const t = ist(now).slice(11, 16);
  return s.quietFrom <= s.quietTo ? t >= s.quietFrom && t < s.quietTo : t >= s.quietFrom || t < s.quietTo;
}

/** Whether this hospital sends messages to its patients: its plan has them and the operator has not switched them off, or has switched them on. */
export async function messagingOn(db: Pick<PrismaClient, "tenantFeatureOverride">, t: { id: string } & TenantPlanState): Promise<boolean> {
  const own = await db.tenantFeatureOverride.findUnique({ where: { tenantId_feature: { tenantId: t.id, feature: "messaging" } }, select: { enabled: true } });
  return resolveFeatures(effectivePlan(t), own ? { messaging: own.enabled } : {}).includes("messaging");
}

type Auto = Exclude<TemplateName, "MANUAL" | "OWNER_SUMMARY" | AccountTemplate>;

/** The same news on the patient's phone, where the app is installed. A template that is not listed goes by message only. */
const ON_PHONE: Partial<Record<Auto, { screen: "visits" | "records" | "bills"; title: string; body: string }>> = {
  APPOINTMENT_CONFIRMED: { screen: "visits", title: "Visit booked", body: "Open the app to see the day and time." },
  APPOINTMENT_REMINDER: { screen: "visits", title: "Visit reminder", body: "You have a visit coming up. Open the app to see it." },
  FOLLOWUP_REMINDER: { screen: "visits", title: "Follow-up due", body: "Open the app to book your follow-up." },
  REPORT_READY: { screen: "records", title: "Report ready", body: "A report is ready. Open the app to see it." },
  TELE_READY: { screen: "visits", title: "Your doctor is waiting", body: "Open the app to join the video visit." },
  PAYMENT_LINK: { screen: "bills", title: "A bill to pay", body: "Open the app to see the bill." },
};

/** Whether this patient gets this message on WhatsApp: the hospital sends it that way, and the patient agreed with the number they still have. */
const byWhatsapp = (s: MessagingSettings, template: string, p: { phone: string | null; whatsappPhone: string | null }) => isWhatsappTemplate(template) && template !== "OWNER_SUMMARY" && s.whatsapp.includes(template) && !!p.phone && p.whatsappPhone === p.phone;

/**
 * Queues a message in the caller's transaction. Returns false when nothing was queued: no phone number, the patient opted out
 * of reminders, or the same message (same dedupe key) is already queued. Never throws on duplicates.
 */
export async function enqueue(tx: TenantTx, o: { tenantId: string; patientId: string; template: Auto; vars: (language: string) => Record<string, string | number>; dedupeKey: string; sendAfter?: Date; expiresAt?: Date; /** The id to give the message, when something else has to point at it. */ id?: string }): Promise<boolean> {
  const p = await tx.patient.findUnique({ where: { id: o.patientId }, select: { id: true, phone: true, reminderOptOut: true, fullName: true, language: true, whatsappPhone: true } });
  if (!p?.phone) return false;
  if (OPT_OUT_APPLIES.includes(o.template) && p.reminderOptOut) return false;
  const vars = { name: p.fullName.split(" ")[0] ?? p.fullName, ...o.vars(p.language) };
  const channel = byWhatsapp(await getSettings(tx, o.tenantId), o.template, p) ? "WHATSAPP" as const : "SMS" as const;
  const res = await tx.message.createMany({
    data: [{ ...(o.id ? { id: o.id } : {}), channel, tenantId: o.tenantId, patientId: p.id, toPhone: p.phone, template: o.template, language: p.language, body: channel === "WHATSAPP" ? whatsappBody(o.template, p.language, vars) : render(o.template, p.language, vars), vars, dedupeKey: o.dedupeKey, nextAttemptAt: o.sendAfter ?? new Date(), expiresAt: o.expiresAt }],
    skipDuplicates: true,
  });
  const phone = ON_PHONE[o.template];
  // A reminder that the text message holds back for the night does not ring the phone at night either.
  if (res.count === 1 && phone && !(OPT_OUT_APPLIES.includes(o.template) && isQuiet(await getSettings(tx, o.tenantId), new Date()))) await notifyPatient(tx, { tenantId: o.tenantId, patientId: p.id, ...phone, dedupeKey: `p:${o.dedupeKey}` });
  return res.count === 1;
}

export async function enqueueManual(tx: TenantTx, o: { tenantId: string; patientId: string; text: string }): Promise<boolean> {
  const p = await tx.patient.findUnique({ where: { id: o.patientId } });
  if (!p?.phone) return false;
  await tx.message.create({ data: { tenantId: o.tenantId, patientId: p.id, toPhone: p.phone, template: "MANUAL", language: p.language, body: o.text, dedupeKey: `manual:${crypto.randomUUID()}` } });
  return true;
}

// ───────────── scheduling ─────────────

/** Reminders looked at in one go. More than this and the hospital gets another turn, so a very large one never holds up the rest. */
const PER_RUN = 200;

/**
 * Looks for reminders that are due. Safe to run every minute: the query leaves out everybody who has been told already, and the dedupe key settles it
 * when two workers look at once.
 */
export async function scheduleReminders(db: PrismaClient, now = new Date(), onlyTenants?: string[]): Promise<{ queued: number; more: boolean }> {
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) } });
  let queued = 0, more = false;
  for (const t of tenants) {
    if (!(await messagingOn(db, t))) continue;
    const s = await withTenant(db, t.id, (tx) => getSettings(tx, t.id));
    const step = async <R>(find: (tx: TenantTx) => Promise<R[]>, each: (tx: TenantTx, r: R) => Promise<boolean>) => {
      const rows = await withTenant(db, t.id, find);
      if (rows.length === PER_RUN) more = true;
      for (let i = 0; i < rows.length; i += 25) queued += await withTenant(db, t.id, async (tx) => { let n = 0; for (const r of rows.slice(i, i + 25)) if (await each(tx, r)) n++; return n; });
    };

    // Booked within a day of the visit: the confirmation is reminder enough.
    if (s.appointmentReminder) await step(
      (tx) => tx.$queryRaw<{ id: string; patient_id: string; scheduled_at: Date; token_no: number | null }[]>`
        SELECT a.id, a.patient_id, a.scheduled_at, a.token_no FROM hms.appointments a JOIN hms.patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
        WHERE a.tenant_id = ${t.id}::uuid AND a.status = 'SCHEDULED' AND a.scheduled_at > ${now} AND a.scheduled_at <= ${new Date(now.getTime() + 24 * HOUR)} AND a.created_at < a.scheduled_at - interval '24 hours'
          AND p.phone IS NOT NULL AND NOT p.reminder_opt_out AND NOT EXISTS (SELECT 1 FROM hms.messages m WHERE m.tenant_id = a.tenant_id AND m.dedupe_key = 'appt-r24:' || a.id)
        ORDER BY a.scheduled_at LIMIT ${PER_RUN}`,
      async (tx, a) => {
        const people = await tx.patientLink.findMany({ where: { tenantId: t.id, patientId: a.patient_id }, select: { identityId: true } });
        await enqueuePush(tx, { tenantId: t.id, identityIds: people.map((p) => p.identityId), app: "patient", kind: "APPOINTMENT_REMINDER", title: "Appointment reminder", body: "You have an appointment in the next day. Open the app for the time and place.", data: { screen: "appointments", appointmentId: a.id }, dedupeKey: `appt-r24:${a.id}`, expiresAt: a.scheduled_at });
        return enqueue(tx, { tenantId: t.id, patientId: a.patient_id, template: "APPOINTMENT_REMINDER", dedupeKey: `appt-r24:${a.id}`, expiresAt: a.scheduled_at, vars: (l) => ({ hospital: t.name, date: fmtDate(a.scheduled_at, l), time: fmtTime(a.scheduled_at, l), token: a.token_no ?? "" }) });
      });

    const tomorrow = new Date(`${istDate(new Date(now.getTime() + 24 * HOUR))}T00:00:00Z`);
    if (s.followUpReminder) await step(
      (tx) => tx.$queryRaw<{ id: string; patient_id: string }[]>`
        SELECT c.id, c.patient_id FROM hms.consultations c JOIN hms.patients p ON p.tenant_id = c.tenant_id AND p.id = c.patient_id
        WHERE c.tenant_id = ${t.id}::uuid AND c.follow_up_on = ${tomorrow}::date AND c.completed_at IS NOT NULL AND p.phone IS NOT NULL AND NOT p.reminder_opt_out
          AND NOT EXISTS (SELECT 1 FROM hms.messages m WHERE m.tenant_id = c.tenant_id AND m.dedupe_key = 'followup:' || c.id) LIMIT ${PER_RUN}`,
      (tx, c) => enqueue(tx, { tenantId: t.id, patientId: c.patient_id, template: "FOLLOWUP_REMINDER", dedupeKey: `followup:${c.id}`, expiresAt: new Date(tomorrow.getTime() + 12 * HOUR), vars: (l) => ({ hospital: t.name, date: fmtDate(tomorrow, l) }) }));

    // Not when the card has been renewed already.
    if (s.cardExpiry) await step(
      (tx) => tx.$queryRaw<{ id: string; ends_at: Date; card_no: string; patient_id: string }[]>`
        SELECT s.id, s.ends_at, c.card_no, c.owner_patient_id AS patient_id FROM hms.card_subscriptions s JOIN hms.health_cards c ON c.tenant_id = s.tenant_id AND c.id = s.card_id JOIN hms.patients p ON p.tenant_id = c.tenant_id AND p.id = c.owner_patient_id
        WHERE s.tenant_id = ${t.id}::uuid AND s.ends_at > ${now} AND s.ends_at <= ${new Date(now.getTime() + 7 * 24 * HOUR)} AND p.phone IS NOT NULL AND NOT p.reminder_opt_out
          AND NOT EXISTS (SELECT 1 FROM hms.card_subscriptions n WHERE n.tenant_id = s.tenant_id AND n.card_id = s.card_id AND n.ends_at > s.ends_at)
          AND NOT EXISTS (SELECT 1 FROM hms.messages m WHERE m.tenant_id = s.tenant_id AND m.dedupe_key = 'card7:' || s.id) LIMIT ${PER_RUN}`,
      (tx, c) => enqueue(tx, { tenantId: t.id, patientId: c.patient_id, template: "CARD_EXPIRY", dedupeKey: `card7:${c.id}`, expiresAt: c.ends_at, vars: (l) => ({ hospital: t.name, cardNo: c.card_no, date: fmtDate(c.ends_at, l) }) }));
  }
  return { queued, more };
}

// ───────────── delivery ─────────────

export const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000];
const LEASE_MS = 3 * 60_000;
/** Messages on their way at once for one hospital, and how many failures in a row mean that the gateway itself is down. */
const AT_ONCE = 4, GIVE_UP_AFTER = 3;

interface Claimed { id: string; to_phone: string; body: string; channel: "SMS" | "WHATSAPP"; attempts: number; template: string; language: string; vars: Record<string, string | number> | null; unsure: boolean; expired: boolean; opted_out: boolean; whatsapp_ok: boolean }

export interface Delivered { sent: number; retried: number; failed: number; /** Skipped because the moment has passed or the patient has opted out since. */ skipped: number; /** A full batch was found: there may be more. */ more: boolean; /** Why sending stopped early: the gateway is down, or its account is not in order. */ stopped?: string }

/** Makes the PDF that belongs to a message; null when it may no longer be sent (a cancelled bill, a report taken back). */
export type PaperOf = (tenantId: string, messageId: string) => Promise<{ bytes: Uint8Array; filename: string } | null>;

/** The same message as a text message, for whoever WhatsApp cannot reach. */
const asSms = (m: { template: string; language: string; vars: unknown; body: string }, why: string) => ({
  channel: "SMS" as const, status: "QUEUED" as const, sendingAt: null, sentAt: null, providerRef: null, error: `Goes by SMS instead. ${why}`.slice(0, 300),
  body: Object.hasOwn(TEMPLATES, m.template) ? render(m.template as Exclude<TemplateName, "MANUAL">, m.language, (m.vars ?? {}) as Record<string, string>) : m.body,
});

/**
 * Sends queued messages. Each message is leased first (its next attempt is pushed a few minutes out) in a short transaction, so several
 * workers never send the same message, and no database transaction is held open during the network call. When the gateway is down or its account
 * is not in order, what is left goes back in the queue as it was, and `stopped` says why, so that the caller waits before trying again.
 */
export async function deliverDue(db: PrismaClient, provider: MessageProvider, now = new Date(), batch = 50, onlyTenants?: string[], signal?: AbortSignal, paper?: PaperOf): Promise<Delivered> {
  const out: Delivered = { sent: 0, retried: 0, failed: 0, skipped: 0, more: false };
  const tenants = await db.tenant.findMany({ where: { status: { in: ["ACTIVE", "TRIAL"] }, ...(onlyTenants ? { id: { in: onlyTenants } } : {}) }, select: { id: true } });
  for (const t of tenants) {
    const lease = new Date(now.getTime() + LEASE_MS);
    const claimed = await withTenant(db, t.id, async (tx) => {
      const held = isQuiet(await getSettings(tx, t.id), now) ? OPT_OUT_APPLIES : [];
      return tx.$queryRaw<Claimed[]>`
        WITH turn AS MATERIALIZED (SELECT id FROM hms.messages WHERE tenant_id = ${t.id}::uuid AND status = 'QUEUED' AND next_attempt_at <= ${now} AND NOT template = ANY (${held}::text[]) ORDER BY next_attempt_at LIMIT ${batch} FOR UPDATE SKIP LOCKED)
        UPDATE hms.messages m SET next_attempt_at = ${lease} FROM turn WHERE m.tenant_id = ${t.id}::uuid AND m.id = turn.id
        RETURNING m.id, m.to_phone, m.body, m.channel, m.attempts, m.template, m.language, m.vars, m.sending_at IS NOT NULL AS unsure, coalesce(m.expires_at <= ${now}, false) AS expired,
          m.template = ANY (${OPT_OUT_APPLIES}::text[]) AND coalesce((SELECT p.reminder_opt_out FROM hms.patients p WHERE p.tenant_id = m.tenant_id AND p.id = m.patient_id), false) AS opted_out,
          m.channel = 'WHATSAPP' AND coalesce((SELECT p.whatsapp_phone = m.to_phone FROM hms.patients p WHERE p.tenant_id = m.tenant_id AND p.id = m.patient_id), false) AS whatsapp_ok`;
    });
    if (claimed.length === batch) out.more = true;
    // A demonstration hospital (apps/api/src/demo.ts): its people are made up, so nothing leaves, whatever service is connected.
    if (claimed.length && (await withTenant(db, t.id, (tx) => tx.tenantSetting.count({ where: { key: "demo" } })))) {
      await withTenant(db, t.id, (tx) => tx.message.updateMany({ where: { id: { in: claimed.map((m) => m.id) }, status: "QUEUED" }, data: { status: "SKIPPED", sendingAt: null, error: "Not sent: this is a demonstration hospital" } }));
      out.skipped += claimed.length; continue;
    }
    const set = (id: string, data: Parameters<TenantTx["message"]["update"]>[0]["data"]) => withTenant(db, t.id, (tx) => tx.message.updateMany({ where: { id, status: "QUEUED" }, data }));

    let inARow = 0, stop: ProviderError | null = null;
    const line = [...claimed];
    const next = async () => {
      for (let m = line.shift(); m; m = line.shift()) {
        if (stop || signal?.aborted) { line.unshift(m); return; }
        if (m.expired || m.opted_out) { await set(m.id, { status: "SKIPPED", sendingAt: null, error: m.expired ? "Not sent: it would have arrived too late" : "Not sent: the patient has opted out of reminders" }); out.skipped++; continue; }
        // Agreed when it was queued, but not any more, or WhatsApp has been disconnected since.
        if (m.channel === "WHATSAPP" && !m.unsure && (!m.whatsapp_ok || provider.whatsapp === false)) { Object.assign(m, asSms(m, m.whatsapp_ok ? "WhatsApp is not connected." : "The patient has not agreed to WhatsApp.")); await set(m.id, { channel: m.channel, body: m.body }); }
        // A worker stopped between asking the gateway and writing down its answer. Only a gateway that recognises a repeat may be asked again.
        const repeats = provider.repeatsSafely?.(m.channel) ?? !!provider.idempotent;
        if (m.unsure && !repeats) { await set(m.id, { status: "FAILED", sendingAt: null, error: UNSURE }); out.failed++; continue; }
        await set(m.id, { sendingAt: new Date(), provider: provider.name });
        try {
          const document = m.channel === "WHATSAPP" && PAPER_TEMPLATES.includes(m.template) ? await paper?.(t.id, m.id) : undefined;
          if (document === null) { await set(m.id, { status: "SKIPPED", sendingAt: null, error: "Not sent: the paper was withdrawn before it went out" }); out.skipped++; continue; }
          const r = await provider.send({ to: toE164India(m.to_phone), body: m.body, channel: m.channel, template: m.template, language: m.language, vars: m.vars ?? undefined, reference: m.id, document });
          const by = r.provider ?? provider.name;
          await withTenant(db, t.id, async (tx) => {
            await tx.message.updateMany({ where: { id: m.id, status: "QUEUED" }, data: { status: "SENT", sentAt: new Date(), attempts: m.attempts + 1, provider: by, providerRef: r.providerRef, sendingAt: null, error: null } });
            await tx.messageRef.createMany({ data: [...new Set([r.providerRef, m.id.replace(/-/g, "")])].map((providerRef) => ({ provider: by, providerRef, tenantId: t.id, messageId: m.id })), skipDuplicates: true });
          });
          inARow = 0; out.sent++;
        } catch (e) {
          const err = e instanceof ProviderError ? e : new ProviderError((e as Error).message, true);
          if (m.channel === "WHATSAPP" && err.useSms) { await set(m.id, { ...asSms(m, `${err.message}.`), nextAttemptAt: now }); out.retried++; out.more = true; continue; }
          if (err.kind === "account") { stop ??= err; await set(m.id, { sendingAt: null, nextAttemptAt: new Date(now.getTime() + 60_000), error: `Waiting: ${err.message}`.slice(0, 300) }); continue; }
          const attempts = m.attempts + 1, again = err.retryable || (err.kind === "uncertain" && repeats), giveUp = !again || attempts >= MAX_ATTEMPTS;
          await set(m.id, { attempts, sendingAt: null, error: (err.kind === "uncertain" && !again ? UNSURE : err.message).slice(0, 300), status: giveUp ? "FAILED" : "QUEUED", nextAttemptAt: new Date(now.getTime() + (BACKOFF_MS[attempts - 1] ?? BACKOFF_MS.at(-1)!)) });
          giveUp ? out.failed++ : out.retried++;
          if (err.kind !== "message" && ++inARow >= GIVE_UP_AFTER) stop ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    if (line.length) await withTenant(db, t.id, (tx) => tx.message.updateMany({ where: { id: { in: line.map((m) => m.id) }, status: "QUEUED", nextAttemptAt: lease }, data: { nextAttemptAt: now } }));
    if (stop) out.stopped = (stop as ProviderError).message;
  }
  return out;
}
const UNSURE = "The gateway did not confirm it, so it may or may not have arrived. Ask the patient before sending it again.";

/** Applies what a gateway says about a message it took. Unknown numbers are ignored, a repeat changes nothing, and "delivered" is never taken back. */
export async function applyReport(db: PrismaClient, provider: string, r: DeliveryReport): Promise<"applied" | "unknown" | "unchanged"> {
  const ref = await db.messageRef.findFirst({ where: { provider, providerRef: { in: r.refs } } });
  if (!ref) return "unknown";
  return withTenant(db, ref.tenantId, async (tx) => {
    // WhatsApp's word counts only while the message is still a WhatsApp message: once it has gone again as an SMS, that one is what matters.
    const mine = provider === "whatsapp" ? { channel: "WHATSAPP" as const } : {};
    if (r.useSms && provider === "whatsapp") {
      const m = await tx.message.findFirst({ where: { id: ref.messageId, status: { in: ["SENT", "QUEUED"] }, ...mine } });
      return m && (await tx.message.updateMany({ where: { id: m.id, status: m.status, ...mine }, data: { ...asSms(m, `${r.reason ?? "WhatsApp could not deliver it"}.`), attempts: 0, nextAttemptAt: new Date() } })).count ? "applied" : "unchanged";
    }
    // A report can overtake our own note that the message was sent, or arrive for one whose answer we never got.
    const done = await tx.message.updateMany({
      where: { id: ref.messageId, ...mine, status: { in: r.outcome === "DELIVERED" ? ["SENT", "QUEUED", "FAILED"] : ["SENT", "QUEUED"] } },
      data: r.outcome === "DELIVERED" ? { status: "DELIVERED", deliveredAt: r.at ?? new Date(), error: null, sendingAt: null } : { status: "FAILED", error: (r.reason ?? "Not delivered").slice(0, 300), sendingAt: null },
    });
    return done.count ? "applied" : "unchanged";
  });
}

/** The patient answered STOP on WhatsApp: at every hospital here that has this number, WhatsApp messages end and reminders too. */
export async function stopWhatsapp(db: PrismaClient, phone: string): Promise<number> {
  let n = 0;
  for (const t of await db.tenant.findMany({ select: { id: true } })) n += await withTenant(db, t.id, async (tx) => {
    const people = await tx.patient.findMany({ where: { whatsappPhone: phone }, select: { id: true } });
    for (const p of people) {
      await tx.patient.update({ where: { id: p.id }, data: { whatsappPhone: null, reminderOptOut: true } });
      await tx.whatsappConsent.create({ data: { tenantId: t.id, patientId: p.id, phone, given: false, how: "REPLY" } });
    }
    return people.length;
  });
  return n;
}
