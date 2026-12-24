import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant } from "@hms/db";
import { limitCodeRequests, mask, reachable, sendCode, takeCode, type AuthDeps } from "../authCodes";
import { dayFigures, daySummarySettings, saveDaySummarySettings } from "../daySummary";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { httpError } from "../util";

const channel = z.enum(["SMS", "WHATSAPP", "EMAIL"]);

/** The owner's evening summary: when it goes out, and who asked for it. Each person asks for themselves, on a number or address of their own. */
export default async function daySummaryRoutes(app: FastifyInstance, d: AuthDeps) {
  const { db } = d, guard = [featureGate(db, "reports"), staffGuard("executive:read"), staffGuard("billing:read")];
  const own = async (id: string, c: z.infer<typeof channel>) => {
    const p = await db.identity.findUniqueOrThrow({ where: { id }, select: { phone: true, email: true } }), value = c === "EMAIL" ? p.email : p.phone;
    if (!value) throw httpError(409, c === "EMAIL" ? "You have no email address here. Add one under My account first." : "You have no mobile number here. Add one under My account first.");
    if (c === "WHATSAPP" && !app.services.whatsapp) throw httpError(409, "WhatsApp is not connected on this installation");
    if (!reachable(d, c === "EMAIL" ? { email: value } : { phone: value }).length) throw httpError(409, c === "EMAIL" ? "No email service is connected on this installation" : "No SMS service is connected on this installation");
    return { value, way: c === "EMAIL" ? "EMAIL" as const : "PHONE" as const };
  };

  app.get("/analytics/day-summary", { config: { care: "commercial" }, preHandler: guard }, async (req) => {
    const { date } = z.object({ date: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).optional() }).parse(req.query), on = date ?? todayIst(), { tid, sub } = staff(req);
    if (on > todayIst()) throw httpError(400, "That day has not come yet");
    const p = await db.identity.findUniqueOrThrow({ where: { id: sub }, select: { phone: true, email: true } });
    return withTenant(db, tid, async (tx) => {
      const mine = await tx.summarySubscriber.findUnique({ where: { tenantId_identityId: { tenantId: tid, identityId: sub } } });
      const last = await tx.summarySend.findFirst({ where: { identityId: sub }, orderBy: { date: "desc" }, select: { date: true, status: true, error: true, sentAt: true } });
      return {
        ...(await daySummarySettings(tx, tid)), figures: await dayFigures(tx, req.access!.allowed.filter((b) => req.access!.branchIds.includes(b.id)), on), last,
        mine: mine && { channel: mine.channel, to: mask(mine.channel === "EMAIL" ? "EMAIL" : "PHONE", mine.contact), changed: (mine.channel === "EMAIL" ? p.email : p.phone) !== mine.contact },
        ways: [{ channel: "SMS", to: p.phone && mask("PHONE", p.phone), ready: app.services.messages }, { channel: "WHATSAPP", to: p.phone && mask("PHONE", p.phone), ready: app.services.whatsapp }, { channel: "EMAIL", to: p.email && mask("EMAIL", p.email), ready: app.services.email }],
      };
    });
  });

  app.put("/settings/day-summary", { config: { care: "normal" }, preHandler: [featureGate(db, "reports"), staffGuard("settings:write")] }, async (req) => {
    const i = z.object({ enabled: z.boolean(), time: z.string().regex(/^(1[6-9]|2[0-3]):[0-5]\d$/, "Choose a time from 4 pm") }).parse(req.body), tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      await saveDaySummarySettings(tx, tenantId, i);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.day_summary", entity: "tenant_settings", meta: i } });
      return i;
    });
  });

  // The figures leave the hospital, so the number or address is confirmed by a code first, even one that is already used to sign in.
  app.post("/analytics/day-summary/code", { config: { care: "normal", rateLimit: { max: 6, timeWindow: "1 minute" } }, preHandler: guard }, async (req) => {
    const i = z.object({ channel }).parse(req.body), { sub } = staff(req), to = await own(sub, i.channel);
    await limitCodeRequests(db, "CONTACT", to.value, req.ip);
    return { sent: true, to: mask(to.way, to.value), ...(await sendCode(d, { purpose: "CONTACT", channel: to.way, value: to.value, identityId: sub })) };
  });
  app.post("/analytics/day-summary/subscribe", { config: { care: "normal", rateLimit: { max: 10, timeWindow: "1 minute" } }, preHandler: guard }, async (req) => {
    const i = z.object({ channel, code: z.string().regex(/^\d{6}$/, "Type the 6 digits") }).parse(req.body), { sub, tid: tenantId } = staff(req), to = await own(sub, i.channel);
    if (!(await takeCode(d, { purpose: "CONTACT", value: to.value, code: i.code, identityId: sub }))) throw httpError(400, "That code is wrong or has expired");
    return withTenant(db, tenantId, async (tx) => {
      const data = { channel: i.channel, contact: to.value, confirmedAt: new Date() };
      await tx.summarySubscriber.upsert({ where: { tenantId_identityId: { tenantId, identityId: sub } }, update: data, create: { tenantId, identityId: sub, ...data } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "day_summary.subscribe", entity: "identity", entityId: sub, meta: { channel: i.channel, to: mask(to.way, to.value) } } });
      return { channel: i.channel, to: mask(to.way, to.value) };
    });
  });
  app.delete("/analytics/day-summary/subscribe", { config: { care: "always" }, preHandler: staffGuard() }, async (req) => {
    const { sub, tid: tenantId } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const n = await tx.summarySubscriber.deleteMany({ where: { identityId: sub } });
      if (n.count) await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "day_summary.stop", entity: "identity", entityId: sub } });
      return { stopped: true };
    });
  });
}
