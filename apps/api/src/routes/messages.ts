import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { manualMessageInput, messagingSettingsInput } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { enqueueManual, getSettings, PAPER_TEMPLATES, saveSettings } from "@hms/notifications";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { hideLinks } from "../papers";
import { inUse } from "../patients";
import { httpError } from "../util";

export default async function messagesRoutes(app: FastifyInstance, { db, freeText }: { db: PrismaClient; freeText: boolean }) {
  app.addHook("preHandler", featureGate(db, "messaging"));
  app.get("/messages", { preHandler: staffGuard("messages:read") }, async (req) => {
    const { status, q, before } = z.object({ status: z.enum(["QUEUED", "SENT", "DELIVERED", "FAILED", "SKIPPED"]).optional(), q: z.string().trim().max(60).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) =>
      tx.message.findMany({
        where: { ...(status ? { status } : {}), ...olderThan(before), ...(q ? { OR: [{ toPhone: { contains: q } }, { patient: { fullName: { contains: q, mode: "insensitive" } } }] } : {}) },
        omit: { vars: true, sendingAt: true, expiresAt: true },
        include: { patient: { select: { id: true, fullName: true, patientNo: true } } },
        orderBy: NEWEST_FIRST,
        take: 100,
      }),
    );
    return rows.map((m) => (PAPER_TEMPLATES.includes(m.template) ? { ...m, body: hideLinks(m.body) } : m));
  });

  // Messages sent so far this calendar month (IST), by status. Used for plan quotas.
  app.get("/messages/usage", { preHandler: staffGuard("messages:read") }, async (req) => {
    const ist = new Date(Date.now() + 5.5 * 3600_000);
    const from = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3600_000);
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.message.groupBy({ by: ["status"], where: { createdAt: { gte: from } }, _count: { _all: true } });
      const by = Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
      return { month: ist.toISOString().slice(0, 7), sent: (by["SENT"] ?? 0) + (by["DELIVERED"] ?? 0), delivered: by["DELIVERED"] ?? 0, queued: by["QUEUED"] ?? 0, failed: by["FAILED"] ?? 0 };
    });
  });

  app.post("/messages", { config: { care: "normal" }, preHandler: staffGuard("messages:write") }, async (req, reply) => {
    const { patientId, text } = manualMessageInput.parse(req.body);
    if (!freeText) throw httpError(409, "Your SMS service sends only approved texts, so a message cannot be written by hand. Call the patient instead.", { code: "APPROVED_TEXT_ONLY" });
    const tenantId = staff(req).tid;
    const ok = await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.findFirst({ where: { id: patientId, ...inUse }, select: { id: true } }))) throw httpError(404, "Patient not found");
      // Free text leaves the hospital under its name, so who wrote it is kept with it. The words themselves stay on the message.
      const sent = await enqueueManual(tx, { tenantId, patientId, text });
      if (sent) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "message.send", entity: "patient", entityId: patientId, meta: { characters: text.length } } });
      return sent;
    });
    if (!ok) throw httpError(400, "This patient has no mobile number");
    return reply.code(202).send({ queued: true });
  });

  app.post("/messages/:id/retry", { config: { care: "normal" }, preHandler: staffGuard("messages:write") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const m = await tx.message.findUnique({ where: { id } });
      if (!m) throw httpError(404, "Message not found");
      if (m.status !== "FAILED") throw httpError(409, "Only failed messages can be retried");
      if (PAPER_TEMPLATES.includes(m.template)) throw httpError(409, "Send it again from the bill, the visit or the report: the link in this message may have expired.");
      return tx.message.update({ where: { id }, data: { status: "QUEUED", attempts: 0, error: null, sendingAt: null, sentAt: null, nextAttemptAt: new Date() } });
    });
  });

  app.get("/settings/messaging", { preHandler: staffGuard("messages:read") }, async (req) =>
    ({ ...(await withTenant(db, staff(req).tid, (tx) => getSettings(tx, staff(req).tid))), freeText, whatsappConnected: app.services.whatsapp }),
  );
  app.put("/settings/messaging", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const input = messagingSettingsInput.parse(req.body);
    if (input.whatsapp?.length && !app.services.whatsapp) throw httpError(409, "WhatsApp is not connected on this installation", { code: "NO_WHATSAPP" });
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const saved = await saveSettings(tx, tenantId, input);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "settings.messaging", entity: "tenant_settings", meta: input } });
      return { ...saved, freeText, whatsappConnected: app.services.whatsapp };
    });
  });
}
