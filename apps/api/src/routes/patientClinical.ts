import type { FastifyInstance, FastifyReply } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { holdVisit } from "../locks";
import { patient, patientGuard } from "../guards";
import { markDemoPaper } from "../demo";
import { featuresOf, tenantInfo } from "../gates";
import { labReport } from "../labReport";
import { eachHospital, mayOpen, mySelf, patientWrites } from "../patientAccess";
import { patientBillPdf, patientReceiptPdf } from "../patientBill";
import { inUse } from "../patients";
import { dischargePdf, stayBillPdf } from "../stayPapers";
import { limit, throttleKey } from "../throttle";
import { audit, KIND_TITLE, readUpload, uploadLimits } from "./documents";
import { scanReport } from "./radiology";
import { viewerRoutes } from "./viewer";
import { buildPrescription } from "./rx";
import { ensureTeleSession } from "./tele";
import { joinWindow, noVideo, teleJoinUrl } from "../tele";
import type { FileStore } from "../storage";
import { httpError } from "../util";

const both = z.object({ tenantId: z.string().uuid(), id: z.string().uuid() });

/** What one of these links opens. */
type What = "rx" | "doc" | "lab" | "scan" | "bill" | "discharge" | "staybill" | "receipt";
const inline = (reply: FastifyReply, type: string, name: string, bytes: Buffer) =>
  reply.header("content-type", type).header("content-disposition", `inline; filename="${name.replace(/"/g, "")}"`).header("cache-control", "private, no-store").send(bytes);

/** What a patient can reach about their own care, and their family's, from the app: files, prescriptions, reports, and their video room. It is theirs, so the hospital's plan with Swasthya never hides it. */
export default async function patientClinicalRoutes(app: FastifyInstance, { db, store }: { db: PrismaClient; store: FileStore }) {
  await app.register(multipart, uploadLimits);
  const writes = [patientGuard, patientWrites(db)];

  /** Whether this person may open that record now, and the patient it belongs to. Asked when a link is made and again when it is used. */
  const check = async (tx: TenantTx, me: string, selfId: string, what: What, id: string): Promise<string> => {
    const of = what === "rx" ? (await tx.consultation.findFirst({ where: { id, completedAt: { not: null } }, select: { patientId: true } }))?.patientId
      : what === "doc" ? (await tx.patientDocument.findFirst({ where: { id, removedAt: null, visibleToPatient: true }, select: { patientId: true } }))?.patientId
        : what === "scan" ? (await tx.imagingOrder.findFirst({ where: { id, status: "RELEASED" }, select: { patientId: true } }))?.patientId
        : what === "lab" ? (await tx.labOrder.findFirst({ where: { id, status: "RELEASED" }, select: { patientId: true } }))?.patientId
          : what === "discharge" ? (await tx.admission.findFirst({ where: { id, status: "DISCHARGED" }, select: { patientId: true } }))?.patientId
          : what === "staybill" ? (await tx.admission.findFirst({ where: { id, invoiceId: null }, select: { patientId: true } }))?.patientId
          : what === "receipt" ? (await tx.payment.findFirst({ where: { id, amountPaise: { gt: 0 }, OR: [{ chequeStatus: null }, { chequeStatus: { not: "BOUNCED" } }] }, select: { invoice: { select: { patientId: true } } } }))?.invoice.patientId
          : (await tx.invoice.findFirst({ where: { id, status: { not: "VOID" } }, select: { patientId: true } }))?.patientId;
    if (!of || !(await mayOpen(tx, me, selfId, of))) throw httpError(404, { rx: "Prescription not found", doc: "Document not found", lab: "Report not found", scan: "Report not found", bill: "Bill not found", receipt: "Receipt not found", discharge: "Summary not found", staybill: "Bill not found" }[what]);
    return of;
  };
  const send = async (reply: FastifyReply, me: string, tenantId: string, what: What, id: string) => {
    const self = await mySelf(db, me, tenantId);
    if ((await tenantInfo(db, tenantId)).demo) markDemoPaper();
    const of = await withTenant(db, tenantId, (tx) => check(tx, me, self.patientId, what, id));
    if (what === "lab") { const r = await labReport(db, tenantId, { id, patientId: of, status: "RELEASED" }, false); return inline(reply, "application/pdf", `lab-report-${r.orderNo}.pdf`, r.pdf); }
    if (what === "scan") { const r = await scanReport(db, tenantId, { id, patientId: of, status: "RELEASED" }, false); return inline(reply, "application/pdf", `report-${r.accessionNo}.pdf`, r.pdf); }
    if (what === "receipt") { const r = await patientReceiptPdf(db, tenantId, id); return inline(reply, "application/pdf", `receipt-${r.name}.pdf`, r.pdf); }
    if (what === "bill") { const b = await patientBillPdf(db, tenantId, id); return inline(reply, "application/pdf", `${b.name}.pdf`, b.pdf); }
    if (what === "discharge" || what === "staybill") { const r = await (what === "discharge" ? dischargePdf : stayBillPdf)(db, tenantId, id); return inline(reply, "application/pdf", `${r.name}.pdf`, r.pdf); }
    if (what === "rx") { const out = await withTenant(db, tenantId, (tx) => buildPrescription(db, tenantId, tx, id, { completedOnly: true })); return inline(reply, "application/pdf", `${out.name}.pdf`, out.bytes); }
    const doc = await withTenant(db, tenantId, async (tx) => { await audit(tx, tenantId, me, "document.view.patient", id); return tx.patientDocument.findUniqueOrThrow({ where: { id } }); });
    return inline(reply, doc.mimeType, doc.fileName, await store.get(doc.storageKey).catch(() => { throw httpError(410, "The stored file is missing"); }));
  };

  app.get("/patient/documents", { preHandler: patientGuard }, async (req) => {
    const q = z.object({ before: z.coerce.date().optional(), limit: z.coerce.number().int().min(1).max(100).default(100), patientId: z.string().uuid().optional() }).parse(req.query);
    const lists = await eachHospital(db, req, q, async (tx, h) => {
      const rows = await tx.patientDocument.findMany({ where: { patientId: { in: h.ids }, removedAt: null, visibleToPatient: true, ...(q.before ? { createdAt: { lt: q.before } } : {}) }, select: { id: true, patientId: true, kind: true, title: true, note: true, fileName: true, mimeType: true, sizeBytes: true, fromPatient: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: q.limit });
      return rows.map((r) => ({ ...r, hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(r.patientId) }));
    });
    return lists.flat().sort((a, b) => +b.createdAt - +a.createdAt).slice(0, q.limit);
  });

  // An old report or a photo of a prescription from elsewhere, for the doctor to see. Marked as sent by the patient wherever staff see it.
  app.post("/patient/documents/:tenantId", { config: { care: "open", rateLimit: { max: 20, timeWindow: "1 minute" } }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.params);
    const { patientId } = z.object({ patientId: z.string().uuid() }).parse(req.query);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    if (!["ACTIVE", "TRIAL"].includes(self.tenant.status) || !featuresOf(await tenantInfo(db, tenantId)).includes("documents")) throw httpError(409, "This hospital does not take files through the app. Please bring them with you.", { code: "NO_FILES" });
    await limit(db, throttleKey("patient-files", me), { max: 30, windowS: 86_400, blockS: 3600 }, "You have sent a lot of files today");
    const { file, input, mime, sha, safeName } = await readUpload(req);
    if (input.kind === "CONSENT") throw httpError(400, "Consent forms are signed at the hospital");
    // Stored first, recorded after: a slow document storage must not hold a database transaction open. Everything is checked again when it is recorded.
    const select = { id: true, kind: true, title: true, fileName: true, mimeType: true, sizeBytes: true, fromPatient: true, createdAt: true } as const;
    const check = async (tx: TenantTx) => {
      if (!(await mayOpen(tx, me, self.patientId, patientId)) || !(await tx.patient.findFirst({ where: { id: patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`file:${patientId}:${sha}`}, 0))`;
      return tx.patientDocument.findFirst({ where: { patientId, sha256: sha, removedAt: null, visibleToPatient: true }, select });
    };
    const storageKey = (await withTenant(db, tenantId, check)) ? null : await store.put(tenantId, file.bytes).catch((err) => { req.log.error({ err }, "document storage"); throw httpError(503, "The file could not be stored just now. Try again in a minute."); });
    const out = await withTenant(db, tenantId, async (tx) => {
      const same = await check(tx);
      if (same || !storageKey) return { doc: same!, duplicate: true };
      const doc = await tx.patientDocument.create({ data: { tenantId, patientId, kind: input.kind, title: input.title || KIND_TITLE[input.kind] || "Document", note: input.note, fileName: safeName, mimeType: mime, sizeBytes: file.bytes.length, sha256: sha, storageKey, visibleToPatient: true, fromPatient: true, uploadedBy: me }, select });
      await audit(tx, tenantId, me, "document.upload.patient", doc.id, { kind: doc.kind, patientId, bytes: doc.sizeBytes });
      return { doc, duplicate: false };
    });
    return reply.code(out.duplicate ? 200 : 201).send({ ...out.doc, duplicate: out.duplicate });
  });

  app.get("/patient/documents/:tenantId/:id/file", { preHandler: patientGuard }, async (req, reply) => { const { tenantId, id } = both.parse(req.params); return send(reply, patient(req).sub, tenantId, "doc", id); });
  app.get("/patient/prescriptions/:tenantId/:id/pdf", { preHandler: patientGuard }, async (req, reply) => { const { tenantId, id } = both.parse(req.params); return send(reply, patient(req).sub, tenantId, "rx", id); });

  // A phone cannot attach a login header to a PDF it hands to the system viewer, so the app asks for a link that works for two
  // minutes, for one file, for this person. The file itself is still served only after the same checks.
  const base = (req: { headers: Record<string, unknown>; protocol: string }) => `${req.protocol}://${String(req.headers["host"])}`;
  const linkTo = (what: What) => async (req: Parameters<typeof patient>[0] & { protocol: string }) => {
    const { tenantId, id } = both.parse(req.params);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    await withTenant(db, tenantId, (tx) => check(tx, me, self.patientId, what, id));
    return { url: `${base(req)}/dl/${app.jwt.sign({ kind: "dl", what, tid: tenantId, rid: id, sub: me } as never, { expiresIn: "2m" })}` };
  };
  const linkRoute = { config: { care: "open" as const, rateLimit: { max: 60, timeWindow: "1 minute" } }, preHandler: patientGuard };
  app.post("/patient/prescriptions/:tenantId/:id/link", linkRoute, linkTo("rx"));
  app.post("/patient/documents/:tenantId/:id/link", linkRoute, linkTo("doc"));
  app.post("/patient/lab-reports/:tenantId/:id/link", linkRoute, linkTo("lab"));
  app.post("/patient/invoices/:tenantId/:id/link", linkRoute, linkTo("bill"));
  app.post("/patient/payments/:tenantId/:id/link", linkRoute, linkTo("receipt"));

  app.post("/patient/discharge-summaries/:tenantId/:id/link", linkRoute, linkTo("discharge"));
  app.post("/patient/stay-bills/:tenantId/:id/link", linkRoute, linkTo("staybill"));
  app.post("/patient/scans/:tenantId/:id/link", linkRoute, linkTo("scan"));

  viewerRoutes(app);
  app.get("/dl/:token", async (req, reply) => {
    const { token } = z.object({ token: z.string().min(20).max(2000) }).parse(req.params);
    let c: { kind?: string; what?: string; tid?: string; rid?: string; sub?: string };
    try { c = app.jwt.verify(token); } catch { throw httpError(410, "This link has expired. Open it again from the app."); }
    if (c.kind !== "dl" || !c.tid || !c.rid || !c.sub || !["rx", "doc", "lab", "scan", "bill", "discharge", "staybill", "receipt"].includes(c.what ?? "")) throw httpError(403, "Not allowed");
    return send(reply, c.sub, c.tid, c.what as What, c.rid);
  });

  // The patient taps Join: they wait in the room (shown to the doctor as "waiting") until the doctor opens it.
  app.post("/patient/appointments/:tenantId/:id/tele/join", { config: { care: "open" }, preHandler: writes }, async (req) => {
    if (!app.services.video) throw noVideo("Video is not set up at this hospital. Please ring the hospital and ask how the doctor will speak to you.");
    const { tenantId, id } = both.parse(req.params);
    const me = patient(req).sub, self = await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      await holdVisit(tx, id);
      const a = await tx.appointment.findFirst({ where: { id }, include: { doctor: { select: { fullName: true } }, patient: { select: { fullName: true } } } });
      if (!a || !(await mayOpen(tx, me, self.patientId, a.patientId))) throw httpError(404, "Appointment not found");
      if (a.channel !== "TELE") throw httpError(409, "This is not a video appointment");
      if (!["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"].includes(a.status)) throw httpError(409, "This appointment is no longer open");
      const w = joinWindow(a.scheduledAt);
      const now = new Date();
      if (now < w.from) throw httpError(409, `You can join from ${w.from.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}, 15 minutes before your appointment.`);
      if (now > w.to) throw httpError(410, "This appointment time has passed.");
      let s = await ensureTeleSession(tx, tenantId, id);
      if (s.mode === "PHONE" && s.status === "LIVE") throw httpError(409, "The doctor is doing this visit by phone. Keep your phone with you.", { code: "BY_PHONE" });
      if (!s.patientJoinedAt) s = await tx.teleSession.update({ where: { id: s.id }, data: { patientJoinedAt: now } });
      if (a.status === "SCHEDULED") await tx.appointment.update({ where: { id }, data: { status: "CHECKED_IN" } });
      return { url: teleJoinUrl({ room: s.room, name: a.patient.fullName, moderator: false }), doctorPresent: s.status === "LIVE", doctor: a.doctor?.fullName ?? null };
    });
  });
}
