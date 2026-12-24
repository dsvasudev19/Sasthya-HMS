import { createHash } from "node:crypto";
import { Transform, type Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { compareWithOrder, HEADER_BYTES, readDicom, type DicomHeader } from "../dicom";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { getImagingSettings, lockImaging, SERVER_MAX_MB } from "../imaging";
import { getPacs, PacsClient, UID } from "../pacs";
import { noteView } from "../patients";
import { isDicom, sniffMime, type FileStore } from "../storage";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const MB = 1024 * 1024;
const reasonField = z.string().trim().max(300).optional();
/** The most images taken over from the archive in one go. A larger study is opened in the archive's own viewer. */
const MAX_IMPORT = 500;

interface Stored { key: string; size: number; sha256: string; head: Buffer }

/** Images and papers of a scan: encrypted at rest, checked against the order before they are attached, and the link to the hospital's image archive. */
export default async function imagingFileRoutes(app: FastifyInstance, { db, store, secret }: { db: PrismaClient; store: FileStore; secret: string }) {
  app.addHook("preHandler", featureGate(db, "radiology"));
  await app.register(multipart, { limits: { fileSize: SERVER_MAX_MB * MB, files: 1, fields: 4, fieldSize: 2000, parts: 6 } });
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity: "imaging_order", entityId, meta } });
  const sees = staffGuard("clinical:read", "radiology:write", "radiology:report", "radiology:verify");

  /** Writes a file to the store as it comes in, counting it and keeping its first part to look at. Nothing larger than allowed is kept. */
  const keep = async (tenantId: string, source: Readable, maxMb: number): Promise<Stored> => {
    const hash = createHash("sha256"), head: Buffer[] = [];
    let size = 0, kept = 0;
    const watch = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length; hash.update(chunk);
        if (size > maxMb * MB) return done(httpError(413, `That file is larger than ${maxMb} MB`));
        if (kept < HEADER_BYTES) { head.push(chunk.subarray(0, HEADER_BYTES - kept)); kept += chunk.length; }
        done(null, chunk);
      },
    });
    source.on("error", (e) => watch.destroy(e));
    // The first bytes can be refused before the store has opened its file, so the reason is kept here. The rest of the body is read and dropped, so that the answer reaches the browser.
    let why: Error | null = null;
    watch.on("error", (e) => { why ??= e; source.resume(); });
    const key = await store.putStream(tenantId, source.pipe(watch)).catch((e) => { throw why ?? e; });
    return { key, size, sha256: hash.digest("hex"), head: Buffer.concat(head) };
  };

  const kindOf = (f: Stored): { kind: "DICOM"; mime: string; header: DicomHeader } | { kind: "IMAGE" | "PDF"; mime: string; header: null } => {
    if (f.size === 0) throw httpError(400, "That file is empty");
    if (isDicom(f.head)) {
      const header = readDicom(f.head);
      if (!header) throw httpError(415, "This DICOM file cannot be read, or it is an index (DICOMDIR) and not an image");
      return { kind: "DICOM", mime: "application/dicom", header };
    }
    const mime = sniffMime(f.head);
    if (mime === "application/pdf") return { kind: "PDF", mime, header: null };
    if (mime === "image/jpeg" || mime === "image/png") return { kind: "IMAGE", mime, header: null };
    throw httpError(415, "Only DICOM, JPEG, PNG and PDF files can be added");
  };

  /** Attaches a stored file to the order it belongs to. An image that says it is of someone else is refused until a person has looked and said why it is right. */
  const attach = (req: FastifyRequest, orderId: string, f: Stored, name: string, o: { source: "UPLOAD" | "PACS"; reason?: string }) => {
    const { tid: tenantId, sub: me } = staff(req), k = kindOf(f);
    return withTenant(db, tenantId, async (tx) => {
      const order = await lockImaging(tx, orderId, req.access!.branchIds);
      if (order.status === "CANCELLED") throw httpError(409, "This scan was cancelled");
      if (["ORDERED", "SCHEDULED"].includes(order.status)) throw httpError(409, "Mark the patient as here, or the scan as done, before adding images");
      const same = await tx.imagingFile.findFirst({ where: { orderId, sha256: f.sha256, removedAt: null }, select: { id: true } });
      if (same) return { id: same.id, duplicate: true };
      const h = k.header;
      if (h) {
        const other = await tx.imagingFile.findFirst({ where: { sopUid: h.sopUid, removedAt: null }, include: { order: { select: { id: true, accessionNo: true } } } });
        if (other) throw httpError(409, other.orderId === orderId ? "This image is already here in another version. Remove that one first." : `This image is already attached to ${other.order.accessionNo}`, { code: "IMAGE_ELSEWHERE" });
      }
      const former = await tx.patient.findMany({ where: { mergedIntoId: order.patientId }, select: { patientNo: true } });
      const mismatch = h ? compareWithOrder(h, { accessionNo: order.accessionNo, modality: order.modality, patient: order.patient, formerNos: former.map((p) => p.patientNo) }) : [];
      if (mismatch.length && (o.reason ?? "").length < 5) throw httpError(409, "This image does not match the order. Check that it is of this patient and this scan.", { code: "IMAGE_MISMATCH", mismatch });
      const row = await tx.imagingFile.create({ data: {
        tenantId, orderId, patientId: order.patientId, kind: k.kind, fileName: name.replace(/[^\w.\- ()]/g, "_").slice(-100) || "image", mimeType: k.mime, sizeBytes: BigInt(f.size), sha256: f.sha256, storageKey: f.key, source: o.source, uploadedBy: me,
        ...(h ? { studyUid: h.studyUid, seriesUid: h.seriesUid, sopUid: h.sopUid, sopClass: h.sopClass, transferSyntax: h.transferSyntax, modality: h.modality, seriesNo: h.seriesNo, instanceNo: h.instanceNo, seriesText: h.seriesText, rows: h.rows, columns: h.columns, frames: h.frames, header: h.who } : {}),
        ...(mismatch.length ? { mismatch: mismatch as never, mismatchReason: o.reason } : {}),
      } });
      await audit(tx, req, "radiology.file_add", orderId, { fileId: row.id, kind: k.kind, source: o.source, bytes: f.size, ...(mismatch.length ? { mismatch: mismatch.map((m) => m.what), reason: o.reason } : {}) });
      return { id: row.id, duplicate: false };
    });
  };
  /** Nothing stays in the store that no row points to. */
  const settle = async <T extends { duplicate: boolean }>(f: Stored, work: Promise<T>): Promise<T> => { try { const r = await work; if (r.duplicate) await store.discard(f.key); return r; } catch (e) { await store.discard(f.key); throw e; } };

  app.post("/radiology/orders/:id/files", { config: { care: "always" }, preHandler: staffGuard("radiology:write") }, async (req, reply) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const { maxFileMb } = await withTenant(db, tenantId, async (tx) => { if (!(await tx.imagingOrder.count({ where: { id, ...inScope(req) } }))) throw httpError(404, "Scan order not found"); return getImagingSettings(tx, tenantId); });
    const fields: Record<string, string> = {};
    let file: Stored | null = null, name = "image";
    try {
      for await (const part of req.parts()) {
        if (part.type === "file") { if (file) throw httpError(400, "Send one file at a time"); name = part.filename; file = await keep(tenantId, part.file, maxFileMb); if (part.file.truncated) throw httpError(413, `That file is larger than ${maxFileMb} MB`); } else fields[part.fieldname] = String(part.value);
      }
    } catch (e) {
      if (file) await store.discard(file.key);
      if ((e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw httpError(413, `That file is larger than ${maxFileMb} MB`);
      throw e;
    }
    if (!file) throw httpError(400, "Choose a file to add");
    const f = file, parsed = reasonField.safeParse(fields["mismatchReason"]);
    const out = await settle(f, (async () => { if (!parsed.success) throw httpError(400, "Keep the reason under 300 letters"); return attach(req, id, f, name, { source: "UPLOAD", reason: parsed.data }); })());
    return reply.code(out.duplicate ? 200 : 201).send(out);
  });

  app.get("/radiology/files/:id/content", { preHandler: [staffGuard("radiology:read"), sees] }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const f = await withTenant(db, staff(req).tid, async (tx) => {
      const f = await tx.imagingFile.findFirst({ where: { id, removedAt: null, order: inScope(req) } });
      if (!f) throw httpError(404, "File not found");
      await noteView(tx, req, "radiology.images_view", "imaging_order", f.orderId);
      return f;
    });
    const bytes = await store.getStream(f.storageKey).catch(() => { throw httpError(410, "The stored file is missing or unreadable. Contact support."); });
    return reply.header("content-type", f.mimeType).header("content-length", String(f.sizeBytes)).header("content-disposition", `${f.kind === "DICOM" ? "attachment" : "inline"}; filename="${f.fileName}"`).header("cache-control", "private, no-store").send(bytes);
  });

  // Takes a wrong image out of the examination. The file and the row stay, with who removed it and why.
  app.delete("/radiology/files/:id", { config: { care: "always" }, preHandler: staffGuard("radiology:write") }, async (req) => {
    const { id } = idParam.parse(req.params), { reason } = z.object({ reason: z.string().trim().min(3, "Say why it is removed").max(200) }).parse(req.body ?? {});
    return withTenant(db, staff(req).tid, async (tx) => {
      const f = await tx.imagingFile.findFirst({ where: { id, removedAt: null, order: inScope(req) } });
      if (!f) throw httpError(404, "File not found");
      await tx.imagingFile.updateMany({ where: { id, removedAt: null }, data: { removedAt: new Date(), removedBy: staff(req).sub, removeReason: reason } });
      await audit(tx, req, "radiology.file_remove", f.orderId, { fileId: id, reason });
      return { removed: true };
    });
  });

  // ── the hospital's image archive ──
  const client = async (req: FastifyRequest) => {
    const s = await withTenant(db, staff(req).tid, (tx) => getPacs(tx, staff(req).tid));
    if (!s?.enabled) throw httpError(409, "The link to the image archive is not switched on", { code: "PACS_OFF" });
    return new PacsClient(s, secret);
  };
  const orderOf = (req: FastifyRequest) => withTenant(db, staff(req).tid, async (tx) => {
    const o = await tx.imagingOrder.findFirst({ where: { id: idParam.parse(req.params).id, ...inScope(req) }, include: { patient: { select: { patientNo: true } } } });
    if (!o) throw httpError(404, "Scan order not found");
    return { o, settings: await getImagingSettings(tx, staff(req).tid) };
  });
  app.post("/radiology/pacs/test", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const s = await withTenant(db, staff(req).tid, (tx) => getPacs(tx, staff(req).tid));
    if (!s) throw httpError(409, "Enter the archive's address first");
    await new PacsClient(s, secret).studies({ accession: "HMS-CONNECTION-TEST" }, 1);
    return { ok: true };
  });
  app.get("/radiology/orders/:id/pacs", { preHandler: [staffGuard("radiology:read"), sees] }, async (req) => {
    const { o } = await orderOf(req), pacs = await client(req);
    const mine = await pacs.studies({ accession: o.accessionNo });
    return { byAccession: mine, byPatient: (await pacs.studies({ patientId: o.patient.patientNo })).filter((s) => !mine.some((m) => m.studyUid === s.studyUid)) };
  });
  app.post("/radiology/orders/:id/pacs-import", { config: { care: "always" }, preHandler: staffGuard("radiology:write") }, async (req) => {
    const { studyUid, mismatchReason } = z.object({ studyUid: z.string().regex(UID), mismatchReason: reasonField }).parse(req.body);
    const { o, settings } = await orderOf(req), pacs = await client(req);
    const list = await pacs.instances(studyUid, MAX_IMPORT + 1);
    if (list.length === 0) throw httpError(404, "The archive has no images for that study");
    if (list.length > MAX_IMPORT) throw httpError(409, `This study has more than ${MAX_IMPORT} images. Open it in the archive's viewer.`);
    let added = 0, already = 0;
    for (const i of list) {
      const bytes = await pacs.retrieve(studyUid, i, settings.maxFileMb * MB);
      const f: Stored = { key: await store.put(staff(req).tid, bytes), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), head: bytes.subarray(0, HEADER_BYTES) };
      const r = await settle(f, attach(req, o.id, f, `${i.sop}.dcm`, { source: "PACS", reason: mismatchReason }));
      if (r.duplicate) already++; else added++;
    }
    return { added, already };
  });
  app.post("/radiology/orders/:id/pacs-send", { config: { care: "always" }, preHandler: staffGuard("radiology:write") }, async (req) => {
    const { o } = await orderOf(req), pacs = await client(req);
    const files = await withTenant(db, staff(req).tid, (tx) => tx.imagingFile.findMany({ where: { orderId: o.id, kind: "DICOM", removedAt: null, source: "UPLOAD" } }));
    if (!files.length) throw httpError(409, "There are no uploaded DICOM images to send");
    let sent = 0, refused = 0;
    for (const f of files) { const failed = await pacs.store(f.studyUid!, [await store.get(f.storageKey)]); refused += failed; sent += 1 - failed; }
    await withTenant(db, staff(req).tid, (tx) => audit(tx, req, "radiology.pacs_send", o.id, { sent, refused }));
    return { sent, refused };
  });
}
