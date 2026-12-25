import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import type { PaperTemplate } from "@hms/notifications";
import { inScope } from "../authz";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { openPaper, peekPaper } from "../paperFiles";
import { sendPaper, type PaperKind } from "../papers";
import { inUse } from "../patients";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const linkParam = z.object({ tenantId: z.string().uuid(), token: z.string().regex(/^[\w-]{20,40}$/) });

/** Sends a bill, a prescription or a released report to the patient's own number, and records who agreed to WhatsApp. */
export default async function paperRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "messaging"));

  const send = async (req: FastifyRequest, kind: PaperKind, template: PaperTemplate, find: (tx: TenantTx, id: string) => Promise<{ patientId: string | null; vars?: Record<string, string> }>) => {
    if (!app.services.messages) throw httpError(409, "No message service is connected here, so nothing can be sent. Print it or share the PDF instead.", { code: "NO_MESSAGES" });
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
    return withTenant(db, tenantId, async (tx) => {
      const r = await find(tx, id), p = r.patientId ? await tx.patient.findUnique({ where: { id: r.patientId }, select: { phone: true } }) : null;
      if (!r.patientId || !p?.phone) throw httpError(409, "This patient has no mobile number on record");
      // Pressed twice, it goes once: the same paper again only after two minutes.
      const sent = await sendPaper(tx, { tenantId, hospital: tenant.name, patientId: r.patientId, kind, recordId: id, template, vars: r.vars, dedupeKey: `paper:${kind}:${id}:${Math.floor(Date.now() / 120_000)}`, by: staff(req).sub });
      if (!sent) throw httpError(409, "This was sent a moment ago. Wait two minutes before you send it again.", { code: "JUST_SENT" });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "paper.send", entity: { BILL: "invoice", RX: "consultation", LAB: "lab_order" }[kind], entityId: id, meta: { channel: sent.channel, to: `...${p.phone.slice(-4)}` } } });
      return { queued: true, channel: sent.channel, to: `••••••${p.phone.slice(-4)}` };
    });
  };
  const slow = { rateLimit: { max: 30, timeWindow: "1 minute" } };

  app.post("/invoices/:id/send", { config: { care: "continue", ...slow }, preHandler: staffGuard("billing:write") }, async (req, reply) => reply.code(202).send(await send(req, "BILL", "BILL_COPY", async (tx, id) => {
    const i = await tx.invoice.findFirst({ where: { id, ...inScope(req) }, select: { patientId: true, invoiceNo: true, status: true } });
    if (!i) throw httpError(404, "Bill not found");
    if (i.status === "VOID") throw httpError(409, "This bill is cancelled");
    return { patientId: i.patientId, vars: { billNo: i.invoiceNo } };
  })));

  app.post("/consultations/:id/send", { config: { care: "continue", ...slow }, preHandler: staffGuard("clinical:write") }, async (req, reply) => reply.code(202).send(await send(req, "RX", "RX_COPY", async (tx, id) => {
    const c = await tx.consultation.findFirst({ where: { id }, select: { patientId: true, completedAt: true } });
    if (!c) throw httpError(404, "Prescription not found");
    if (!c.completedAt) throw httpError(409, "Sign the prescription first");
    return { patientId: c.patientId };
  })));

  app.post("/lab/orders/:id/send", { config: { care: "continue", ...slow }, preHandler: staffGuard("lab:read") }, async (req, reply) => reply.code(202).send(await send(req, "LAB", "REPORT_COPY", async (tx, id) => {
    const o = await tx.labOrder.findFirst({ where: { id, ...inScope(req) }, select: { patientId: true, orderNo: true, status: true } });
    if (!o) throw httpError(404, "Lab order not found");
    if (o.status !== "RELEASED") throw httpError(409, "This report has not been released yet");
    return { patientId: o.patientId, vars: { orderNo: o.orderNo } };
  })));

  // ── WhatsApp needs the person's agreement, so who wrote it down, when and how is kept ──
  app.get("/patients/:id/whatsapp", { preHandler: staffGuard("patients:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { p, rows } = await withTenant(db, staff(req).tid, async (tx) => ({ p: await tx.patient.findUnique({ where: { id }, select: { phone: true, whatsappPhone: true } }), rows: await tx.whatsappConsent.findMany({ where: { patientId: id }, orderBy: { recordedAt: "desc" }, take: 20 }) }));
    if (!p) throw httpError(404, "Patient not found");
    const who = new Map((await db.identity.findMany({ where: { id: { in: rows.flatMap((r) => r.recordedBy ?? []) } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    return { connected: app.services.whatsapp, agreed: !!p.phone && p.whatsappPhone === p.phone, /** They agreed with a number that is no longer theirs. */ otherNumber: !!p.whatsappPhone && p.whatsappPhone !== p.phone, history: rows.map((r) => ({ id: r.id, given: r.given, how: r.how, note: r.note, at: r.recordedAt, by: r.recordedBy ? who.get(r.recordedBy) ?? "Staff" : null, number: `••••••${r.phone.slice(-4)}` })) };
  });
  app.put("/patients/:id/whatsapp", { config: { care: "normal" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object({ agreed: z.boolean(), how: z.enum(["COUNTER", "PHONE", "FORM"]), note: z.string().trim().max(200).optional() }).parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id, ...inUse }, select: { phone: true, whatsappPhone: true } });
      if (!p) throw httpError(404, "Patient not found");
      const phone = i.agreed ? p.phone : p.whatsappPhone ?? p.phone;
      if (!phone) throw httpError(409, "This patient has no mobile number on record");
      if (i.agreed === (p.whatsappPhone === p.phone && !!p.phone)) return { agreed: i.agreed };
      await tx.patient.update({ where: { id }, data: { whatsappPhone: i.agreed ? phone : null } });
      await tx.whatsappConsent.create({ data: { tenantId, patientId: id, phone, given: i.agreed, how: i.how, note: i.note || null, recordedBy: staff(req).sub } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "patient.whatsapp", entity: "patient", entityId: id, meta: { agreed: i.agreed, how: i.how } } });
      return { agreed: i.agreed };
    });
  });
}

/** What the patient's link opens. No sign-in: the long random part of the address is the key. The first answer names only the hospital and the kind of paper. */
export async function publicPaperRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const slow = { rateLimit: { max: 20, timeWindow: "1 minute" } };
  app.get("/public/papers/:tenantId/:token", { config: slow }, async (req) => { const { tenantId, token } = linkParam.parse(req.params); return peekPaper(db, tenantId, token); });
  // Asked for by a press on the page and not by opening the address, so that a messaging app that looks at links does not fetch the paper.
  app.post("/public/papers/:tenantId/:token", { config: { care: "open", ...slow } }, async (req, reply) => {
    const { tenantId, token } = linkParam.parse(req.params), pdf = await openPaper(db, tenantId, token);
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${pdf.filename}"`).header("cache-control", "private, no-store").send(pdf.bytes);
  });
}
