import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ymdSchema } from "@hms/contracts";
import { withTenant, type AbdmExternalRecord } from "@hms/db";
import { hospitalOf, liveHospital, type Abdm } from "../abdm/client";
import { HI_TYPES } from "../abdm/config";
import { askForRecords, askStatus, requestConsent } from "../abdm/hiu";
import { readable } from "../abdm/reading";
import { featureGate } from "../gates";
import { staff, staffGuard, todayIst } from "../guards";
import { noteView } from "../patients";
import { unseal } from "../sealed";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const off = { error: "This system has no connection to ABDM", code: "ABDM_OFF" };
const MAX_KEEP_DAYS = 365;
const ist = (ymd: string, end = false) => new Date(`${ymd}T${end ? "23:59:59.999" : "00:00:00"}+05:30`);
const asking = z.object({
  /** Care of this patient, or an emergency in which they cannot be asked. Other purposes are not a doctor's to choose here. */
  purpose: z.enum(["CAREMGT", "BTG"]).default("CAREMGT"),
  hiTypes: z.array(z.enum(HI_TYPES)).min(1, "Choose at least one kind of record").transform((v) => [...new Set(v)]),
  from: ymdSchema, to: ymdSchema, eraseOn: ymdSchema,
}).superRefine((v, ctx) => {
  const today = todayIst();
  if (v.from > v.to) ctx.addIssue({ code: "custom", path: ["from"], message: "The first day must be before the last" });
  if (v.to > today) ctx.addIssue({ code: "custom", path: ["to"], message: "Records from the future cannot be asked for" });
  if (v.eraseOn <= today) ctx.addIssue({ code: "custom", path: ["eraseOn"], message: "Choose a day after today" });
  if (ist(v.eraseOn).getTime() > Date.now() + MAX_KEEP_DAYS * 86_400_000) ctx.addIssue({ code: "custom", path: ["eraseOn"], message: "A year at most" });
});

/** Consents, and records from other hospitals: asking a patient for them, and reading what came. Nothing here changes this hospital's own record. */
export default async function abdmRecordRoutes(app: FastifyInstance, { db, x }: { db: Abdm["db"]; x: Abdm | null }) {
  app.addHook("preHandler", featureGate(db, "abdm"));
  const need = async (_r: FastifyRequest, reply: { code(n: number): { send(b: unknown): unknown } }) => { if (!x) return reply.code(409).send(off); };
  const doctor = { preHandler: [staffGuard("abdm:external"), staffGuard("clinical:read"), need] };
  const reading = { preHandler: staffGuard("clinical:read") };
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean) as string[])] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  /** Every consent this hospital holds or was given, for whoever answers for it. */
  app.get("/abdm/consents", { preHandler: staffGuard("abdm:read") }, async (req) => {
    const q = z.object({ role: z.enum(["HIP", "HIU"]).optional(), cursor: z.string().uuid().optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const rows = await tx.abdmConsentArtifact.findMany({ where: q.role ? { role: q.role } : {}, include: { patient: { select: { id: true, fullName: true, patientNo: true } }, transfers: { orderBy: { createdAt: "desc" }, take: 5 }, _count: { select: { records: { where: { erasedAt: null } } } } }, orderBy: { id: "desc" }, take: 51, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
      return { more: rows.length > 50, items: rows.slice(0, 50).map((c) => ({
        id: c.id, role: c.role, consentId: c.consentId, status: c.status, purpose: c.purposeText ?? c.purpose, hiTypes: c.hiTypes, from: c.dateFrom, to: c.dateTo, until: c.expiry, endedAt: c.endedAt, createdAt: c.createdAt, patient: c.patient, other: c.role === "HIP" ? c.hiuName ?? c.hiuId : c.hipName ?? c.hipId, requester: c.requesterName, signature: c.signatureState, held: c._count.records,
        transfers: c.transfers.map((t) => ({ id: t.id, at: t.createdAt, status: t.status, error: t.error, done: (t.results as { hiStatus: string }[]).filter((r) => r.hiStatus === "DELIVERED" || r.hiStatus === "OK").length, total: (t.results as unknown[]).length })),
      })) };
    });
  });

  const requestView = async (tenantId: string, where: object, take: number, skip = 0) => {
    const rows = await withTenant(db, tenantId, (tx) => tx.abdmConsentRequest.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take, include: { patient: { select: { id: true, fullName: true, patientNo: true } }, artefacts: { include: { transfers: { orderBy: { createdAt: "desc" }, take: 1 }, _count: { select: { records: { where: { erasedAt: null } } } } } } } }));
    const who = await names(rows.map((r) => r.requestedBy));
    return rows.map((r) => ({
      id: r.id, status: r.status, purpose: r.purpose, hiTypes: r.hiTypes, from: r.dateFrom, to: r.dateTo, eraseAt: r.eraseAt, error: r.error, createdAt: r.createdAt, updatedAt: r.updatedAt, by: who.get(r.requestedBy) ?? null, patient: r.patient,
      hospitals: r.artefacts.map((a) => ({ id: a.id, name: a.hipName ?? a.hipId, status: a.status, until: a.expiry, held: a._count.records, transfer: a.transfers[0] ? { status: a.transfers[0].status, error: a.transfers[0].error, at: a.transfers[0].createdAt } : null })),
    }));
  };
  app.get("/abdm/consent-requests", doctor, async (req) => {
    const q = z.object({ mine: z.enum(["true", "false"]).default("true"), ...pageParams }).parse(req.query), { tid: tenantId, sub } = staff(req), where = q.mine === "true" ? { requestedBy: sub } : {};
    if (!q.page) return requestView(tenantId, where, 100);
    const { skip, take } = pageOf(q);
    return { rows: await requestView(tenantId, where, take, skip), total: await withTenant(db, tenantId, (tx) => tx.abdmConsentRequest.count({ where })) };
  });
  app.get("/patients/:id/consent-requests", reading, async (req) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const p = await withTenant(db, tenantId, (tx) => tx.patient.findUnique({ where: { id }, select: { abhaAddress: true, abhaStatus: true } }));
    if (!p) throw httpError(404, "Patient not found");
    const h = x ? await hospitalOf(x, tenantId) : null;
    return { live: !!h?.active, canReceive: !!x?.platform.publicUrl, confirmed: !!h && !!p.abhaAddress && p.abhaStatus === h.confirmed, address: p.abhaAddress, items: await requestView(tenantId, { patientId: id }, 50) };
  });
  app.post("/patients/:id/consent-requests", { config: { care: "normal" }, ...doctor }, async (req, reply) => {
    const { id } = idParam.parse(req.params), i = asking.parse(req.body), { tid: tenantId, sub } = staff(req);
    const to = i.to === todayIst() ? new Date() : ist(i.to, true);
    const made = await requestConsent(x!, tenantId, { patientId: id, doctorId: sub, purpose: i.purpose, hiTypes: i.hiTypes, from: ist(i.from), to, eraseAt: ist(i.eraseOn, true) });
    return reply.code(201).send((await requestView(tenantId, { id: made }, 1))[0]);
  });
  app.post("/abdm/consent-requests/:id/refresh", { config: { care: "normal" }, ...doctor }, async (req) => { const { id } = idParam.parse(req.params); await askStatus(x!, staff(req).tid, id); return (await requestView(staff(req).tid, { id }, 1))[0]; });
  /** Asks a hospital again under a consent that still stands, for what did not arrive or is new since. */
  app.post("/abdm/consents/:id/fetch", { config: { care: "normal" }, ...doctor }, async (req) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    if (!(await withTenant(db, tenantId, (tx) => tx.abdmConsentArtifact.count({ where: { id, role: "HIU" } })))) throw httpError(404, "Consent not found");
    await askForRecords(x!, await liveHospital(x!, tenantId), id);
    return { ok: true };
  });

  const brief = (r: Omit<AbdmExternalRecord, "contentEnc">) => ({ id: r.id, hiType: r.hiType, title: r.title, recordDate: r.recordDate, source: r.sourceName ?? r.sourceId, receivedAt: r.receivedAt, eraseAt: r.eraseAt, erasedAt: r.erasedAt, erasedWhy: r.erasedWhy, issues: r.issues.length });
  app.get("/patients/:id/external-records", reading, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const { id } = idParam.parse(req.params);
    if (!(await tx.patient.count({ where: { id } }))) throw httpError(404, "Patient not found");
    await noteView(tx, req, "abdm.external_list", "patient", id);
    return (await tx.abdmExternalRecord.findMany({ where: { patientId: id }, orderBy: [{ recordDate: "desc" }, { receivedAt: "desc" }], take: 300, omit: { contentEnc: true } })).map(brief);
  }));
  /** Opens one record. Every opening is on record, with who and why it was allowed. */
  const open = (req: FastifyRequest, action: string) => withTenant(db, staff(req).tid, async (tx) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await tx.abdmExternalRecord.findUnique({ where: { id }, include: { consent: { select: { consentId: true, status: true, expiry: true } } } });
    if (!r) throw httpError(404, "Record not found");
    if (!r.contentEnc || r.consent.status !== "GRANTED" || r.eraseAt <= new Date()) throw httpError(410, r.erasedWhy === "REVOKED" ? "The patient withdrew their consent, so this record was erased" : "The consent for this record has ended, so it was erased", { code: "ERASED" });
    await noteView(tx, req, action, "abdm_external_record", id, { patientId: r.patientId, source: r.sourceName ?? r.sourceId, consentId: r.consent.consentId });
    return { r, doc: readable(JSON.parse(unseal(x?.secret ?? "", "abdm-record", r.contentEnc))) };
  });
  app.get("/abdm/external-records/:id", { preHandler: [staffGuard("clinical:read"), need] }, async (req, reply) => {
    const { r, doc } = await open(req, "abdm.external_view");
    return reply.header("cache-control", "private, no-store").send({ ...brief(r), problems: r.issues, patientId: r.patientId, authors: doc.authors, hospital: doc.hospital, patient: doc.patient, sections: doc.sections, files: doc.files.map((f, n) => ({ n, title: f.title, type: f.type })) });
  });
  app.get("/abdm/external-records/:id/files/:n", { preHandler: [staffGuard("clinical:read"), need] }, async (req, reply) => {
    const { n } = z.object({ n: z.coerce.number().int().min(0).max(500) }).parse(req.params), { doc } = await open(req, "abdm.external_file"), f = doc.files[n];
    if (!f) throw httpError(404, "File not found");
    if (!f.type) throw httpError(415, "This kind of file cannot be shown here");
    // Someone else's file: the browser is told exactly what it is and runs nothing in it.
    return reply.header("content-type", f.type).header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox").header("cache-control", "private, no-store").header("content-disposition", `inline; filename="record-${n + 1}.${f.type.split("/")[1]}"`).send(Buffer.from(f.data, "base64"));
  });
}
