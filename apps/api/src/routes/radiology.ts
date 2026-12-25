import { headOf } from "../tax";
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageInGroups } from "../pageGroups";
import { pageParams } from "../paging";
import { hashToken, newRefreshToken } from "@hms/auth";
import {
  formFInput, IONISING, imagingAmendInput, imagingCancelInput, imagingOrderInput, imagingPerformInput, imagingReleaseInput, imagingReportInput, imagingRoomInput, imagingRoomPatch, imagingSettingsPatch, imagingSlotInput,
  imagingStudyInput, imagingStudyPatch, labAckInput, labPhoneInput, MODALITIES, pacsInput, walkInImagingOrderInput, ymdSchema, type ContrastScreening, type Modality,
} from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { authorize, hasPermission, inScope, may, need, staffWith } from "../authz";
import { buildImagingBundle } from "../abdm/imagingFhir";
import { inHouseCare } from "../care";
import { featureGate } from "../gates";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { askedBy, assertFormF, billImaging, concernsFor, getImagingSettings, latestFormF, latestReport, lockImaging, mustAnswer, newAccession, newStudyUid, noFetalSex, orderInclude, putSetting, sameText, saveImagingSettings, seesFindings, SERVER_MAX_MB, writeReport, type LockedImaging, type StoredFormF } from "../imaging";
import { formFPdf, scanReportPdf } from "../imagingPdf";
import { isEscalated, isMine, ownAlerts } from "../labAlerts";
import { reportReady } from "../notify";
import { getPacs, pacsAddressProblem, PACS_KEY, worklistItem } from "../pacs";
import { inUse, noteView } from "../patients";
import { seal } from "../sealed";
import { httpError, prefixOf } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000, WORKLIST_KEY = "imaging_worklist";
const isDup = (e: unknown) => (e as { code?: string }).code === "P2002";
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return Math.round((s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) * 10) / 10; };

/** The report as it stands, for staff who may preview it and for the patient once it is released. */
export async function scanReport(db: PrismaClient, tenantId: string, where: Prisma.ImagingOrderWhereInput, mayPreview: boolean) {
  const { o, issuer, hospital, referrer } = await withTenant(db, tenantId, async (tx) => {
    const o = await tx.imagingOrder.findFirst({ where, include: { patient: true, branch: { select: { name: true, address: true, phone: true } }, reports: { orderBy: { revision: "asc" } } } });
    const by = o?.reports.filter((r) => r.reportVersion !== null).at(-1)?.issuedBy;
    return { o, referrer: o && (await askedBy(tx, tenantId, o)), issuer: by ? await tx.doctorProfile.findFirst({ where: { identityId: by }, select: { registrationNo: true } }) : null, hospital: o && (await headOf(tx, tenantId, o.branchId)) };
  });
  if (!o || !hospital) throw httpError(404, "Scan order not found");
  const released = o.status === "RELEASED";
  if (!released && !mayPreview) throw httpError(409, "This report has not been released yet");
  if (o.status === "CANCELLED") throw httpError(409, "This scan was cancelled");
  const versions = o.reports.filter((r) => r.reportVersion !== null), text = released ? versions.at(-1) : o.reports.at(-1);
  if (!text) throw httpError(409, "Nobody has written this report yet");
  const people = new Map((await db.identity.findMany({ where: { id: { in: [...new Set([text.writtenBy, ...versions.map((v) => v.issuedBy)].filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((p) => [p.id, p.fullName]));
  const last = released ? versions.at(-1)! : null, first = versions[0];
  const pdf = await scanReportPdf({
    hospital,
    accessionNo: o.accessionNo, study: o.studyName, modality: o.modality, laterality: o.laterality, performedAt: o.performedAt, referrer, clinicalQuestion: o.clinicalQuestion, contrastGiven: o.contrastGiven, dose: o.dose as Record<string, number> | null, obstetric: o.obstetric,
    patient: { name: o.patient.fullName, patientNo: o.patient.patientNo, gender: o.patient.gender, dob: o.patient.dateOfBirth }, report: text, writtenBy: people.get(text.writtenBy) ?? null,
    issued: last ? { version: last.reportVersion!, at: last.createdAt, firstAt: first!.createdAt, firstBy: people.get(first!.issuedBy!) ?? null, by: people.get(last.issuedBy!) ?? null, registrationNo: issuer?.registrationNo, verification: last.verification ?? "SECOND_PERSON" } : null,
    earlier: released ? versions.slice(1).map((v, i) => ({ version: v.reportVersion!, at: v.createdAt, by: people.get(v.issuedBy!) ?? null, reason: v.reason, impression: versions[i]!.impression })) : [],
  });
  return { pdf, accessionNo: o.accessionNo };
}

/** Radiology: what can be ordered, when and where it is done, the report and who answers for it. Images are in imagingFiles.ts. Gated as the "radiology" feature. */
export default async function radiologyRoutes(app: FastifyInstance, { db, secret }: { db: PrismaClient; secret: string }) {
  const gate = featureGate(db, "radiology");
  // Alerts already raised stay open to be seen and closed even if the module is later switched off; the worklist checks its own key.
  app.addHook("preHandler", async (req, reply) => (/\/(alerts|public)\b/.test(req.routeOptions.url ?? "") ? undefined : gate(req, reply)));
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const names = async (ids: (string | null | undefined)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
  const codeOf = (req: FastifyRequest, branchId: string) => req.access!.allowed.find((b) => b.id === branchId)!.code;

  // ── catalogue and rooms ──
  app.get("/radiology/studies", { preHandler: staffGuard("radiology:read") }, async (req) => {
    const { all } = z.object({ all: z.enum(["true"]).optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, (tx) => tx.imagingStudy.findMany({ where: { ...(all ? {} : { active: true }), OR: [{ branchId: null }, inScope(req)] }, orderBy: [{ modality: "asc" }, { name: "asc" }] }));
  });
  const checkStudy = (req: FastifyRequest, s: { modality?: string; obstetric?: boolean; branchId?: string | null }) => {
    if (s.obstetric && s.modality !== "US") throw httpError(400, "Only an ultrasound can be marked as an ultrasound of a pregnancy");
    if (s.branchId && !req.access!.allowed.some((b) => b.id === s.branchId)) throw httpError(404, "Branch not found");
  };
  app.post("/radiology/studies", { config: { care: "normal" }, preHandler: staffGuard("radiology:catalogue") }, async (req, reply) => {
    const input = imagingStudyInput.parse(req.body);
    checkStudy(req, input);
    noFetalSex(input.obstetric, input.template, input.name);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.imagingStudy.create({ data: { tenantId: staff(req).tid, ...input } }).catch((e) => { throw isDup(e) ? httpError(409, `The code ${input.code} is already used`) : e; });
      await audit(tx, req, "radiology.study_create", "imaging_study", s.id, { code: s.code, pricePaise: s.pricePaise });
      return s;
    }));
  });
  // Orders already placed keep the name and the price they were placed with.
  app.patch("/radiology/studies/:id", { config: { care: "normal" }, preHandler: staffGuard("radiology:catalogue") }, async (req) => {
    const { id } = idParam.parse(req.params), input = imagingStudyPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const before = await tx.imagingStudy.findUnique({ where: { id } });
      if (!before) throw httpError(404, "That scan is not in the list");
      const after = { ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
      checkStudy(req, after); noFetalSex(after.obstetric, after.template, after.name);
      await audit(tx, req, "radiology.study_update", "imaging_study", id, { code: before.code, changed: Object.keys(input), pricePaise: { from: before.pricePaise, to: after.pricePaise } });
      return tx.imagingStudy.update({ where: { id }, data: input });
    });
  });
  app.get("/radiology/rooms", { preHandler: staffGuard("radiology:read") }, async (req) => withTenant(db, staff(req).tid, (tx) => tx.imagingRoom.findMany({ where: inScope(req), orderBy: [{ active: "desc" }, { name: "asc" }] })));
  app.post("/radiology/rooms", { config: { care: "normal" }, preHandler: staffGuard("radiology:catalogue") }, async (req, reply) => {
    const input = imagingRoomInput.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => {
      const r = await tx.imagingRoom.create({ data: { tenantId: staff(req).tid, branchId: req.access!.branchId, ...input, aeTitle: input.aeTitle || null } }).catch((e) => { throw isDup(e) ? httpError(409, "This branch already has a room with that name") : e; });
      await audit(tx, req, "radiology.room_create", "imaging_room", r.id, { name: r.name });
      return r;
    }));
  });
  app.patch("/radiology/rooms/:id", { config: { care: "normal" }, preHandler: staffGuard("radiology:catalogue") }, async (req) => {
    const { id } = idParam.parse(req.params), input = imagingRoomPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const r = await tx.imagingRoom.findFirst({ where: { id, ...inScope(req) } });
      if (!r) throw httpError(404, "Room not found");
      if ((input.active === false || (input.modality && input.modality !== r.modality)) && (await tx.imagingOrder.count({ where: { roomId: id, status: { in: ["SCHEDULED", "ARRIVED"] } } }))) throw httpError(409, "Patients are booked in this room. Move them first.");
      await audit(tx, req, "radiology.room_update", "imaging_room", id, { changed: Object.keys(input) });
      return tx.imagingRoom.update({ where: { id }, data: { ...input, ...(input.aeTitle === undefined ? {} : { aeTitle: input.aeTitle || null }) } }).catch((e) => { throw isDup(e) ? httpError(409, "This branch already has a room with that name") : e; });
    });
  });

  // ── how this hospital runs the department ──
  const settingsView = async (req: FastifyRequest) => {
    const tenantId = staff(req).tid;
    const { s, pacs, key } = await withTenant(db, tenantId, async (tx) => ({ s: await getImagingSettings(tx, tenantId), pacs: await getPacs(tx, tenantId), key: await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: WORKLIST_KEY } } }) }));
    const { pcpndt, ...plain } = s;
    const verifiers = (await staffWith(tenantId, "radiology:verify")).filter((v) => v.branchIds.some((b) => req.access!.branchIds.includes(b)));
    return {
      ...plain, serverMaxMb: SERVER_MAX_MB, pcpndt: pcpndt[req.access!.branchId] ?? null, branch: req.access!.allowed.find((b) => b.id === req.access!.branchId)!.name, verifiers: verifiers.map((v) => ({ id: v.id, name: v.name })),
      // The secret never leaves the server, only whether there is one.
      pacs: pacs ? { enabled: pacs.enabled, baseUrl: pacs.baseUrl, auth: pacs.auth, secretSet: !!pacs.secret, viewerUrl: pacs.viewerUrl ?? null } : null,
      worklistKeySet: !!key,
    };
  };
  app.get("/radiology/settings", { preHandler: staffGuard("radiology:read") }, settingsView);
  app.patch("/radiology/settings", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const { pcpndt, ...input } = imagingSettingsPatch.parse(req.body), tenantId = staff(req).tid;
    if (input.allowSameVerifier !== undefined) await need(req, "radiology:policy");
    if (input.maxFileMb && input.maxFileMb > SERVER_MAX_MB) throw httpError(400, `This server takes files of up to ${SERVER_MAX_MB} MB`);
    await withTenant(db, tenantId, async (tx) => {
      const before = await getImagingSettings(tx, tenantId), regs = { ...before.pcpndt };
      if (pcpndt === null) delete regs[req.access!.branchId]; else if (pcpndt) regs[req.access!.branchId] = pcpndt;
      const after = { ...before, ...input, pcpndt: regs };
      await saveImagingSettings(tx, tenantId, after);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "radiology.settings", entity: "settings", meta: { before: { ...before }, after } as never } });
    });
    return settingsView(req);
  });
  app.put("/radiology/pacs", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const { secret: typed, ...input } = pacsInput.parse(req.body), tenantId = staff(req).tid;
    const problem = pacsAddressProblem(input.baseUrl);
    if (problem) throw httpError(400, problem);
    await withTenant(db, tenantId, async (tx) => {
      const before = await getPacs(tx, tenantId);
      // A stored token goes only to the archive it was typed for.
      if (!typed && before?.secret && input.auth !== "NONE" && new URL(before.baseUrl).origin !== new URL(input.baseUrl).origin) throw httpError(400, "The address changed. Type the token again for the new one.");
      const kept = input.auth === "NONE" ? null : typed ? seal(secret, "pacs-secret", typed) : before?.auth === input.auth ? before.secret ?? null : null;
      if (input.auth !== "NONE" && !kept) throw httpError(400, "Type the token");
      await putSetting(tx, tenantId, PACS_KEY, { ...input, secret: kept });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "radiology.pacs", entity: "settings", meta: { enabled: input.enabled, baseUrl: input.baseUrl, auth: input.auth, ...(typed ? { secret: "set" } : {}) } } });
    });
    return settingsView(req);
  });
  app.post("/radiology/worklist-key", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const { token, hash } = newRefreshToken(), tenantId = staff(req).tid;
    await withTenant(db, tenantId, async (tx) => { await putSetting(tx, tenantId, WORKLIST_KEY, { hash, createdAt: new Date().toISOString() }); await audit(tx, req, "radiology.worklist_key", "settings", tenantId); });
    return { key: token, path: `/public/imaging-worklist/${tenantId}` };
  });

  // ── orders ──
  type Row = Prisma.ImagingOrderGetPayload<{ include: typeof orderInclude }>;
  /** The desk follows the order. The clinical side of it is for the department and whoever treats the patient. */
  const visible = (req: FastifyRequest, o: Row) => {
    const { screening, clinicalQuestion, contrastGiven, dose, performNote, _count, study: { template, ...study }, ...rest } = o;
    const clinical = seesFindings(req);
    return { ...rest, study: { ...study, ...(clinical ? { template } : {}) }, files: _count.files, clinicalQuestion: clinical ? clinicalQuestion : null, screening: clinical ? screening : null, contrastGiven: clinical ? contrastGiven : null, dose: clinical ? dose : null, performNote: clinical ? performNote : null };
  };
  /** The desk fills Form F with her, so it reads it back too, until the scan is done. What is added after that is a finding. */
  const deskFormF = (req: FastifyRequest, o: { performedAt: Date | null }) => may(req, "radiology:schedule") && !o.performedAt;
  const view = async (tx: TenantTx, req: FastifyRequest, id: string) => visible(req, await tx.imagingOrder.findUniqueOrThrow({ where: { id }, include: orderInclude }));

  app.get("/radiology/orders", { preHandler: staffGuard("radiology:read") }, async (req) => {
    const q = z.object({ status: z.enum(["ORDERED", "SCHEDULED", "ARRIVED", "PERFORMED", "REPORTED", "RELEASED", "CANCELLED"]).optional(), modality: z.string().max(4).optional(), patientId: z.string().uuid().optional(), q: z.string().trim().max(60).optional(), ...pageParams }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where: Prisma.ImagingOrderWhereInput = { ...inScope(req), ...(q.status ? { status: q.status } : q.patientId ? {} : { OR: [{ status: { not: "CANCELLED" } }, { createdAt: { gte: new Date(Date.now() - 2 * DAY) } }] }), ...(q.modality ? { modality: q.modality } : {}), ...(q.patientId ? { patientId: q.patientId } : {}),
        ...(q.q ? { AND: [{ OR: [{ accessionNo: { contains: q.q, mode: "insensitive" } }, { patient: { fullName: { contains: q.q, mode: "insensitive" } } }, { patient: { patientNo: { contains: q.q, mode: "insensitive" } } }] }] } : {}) };
      if (q.page) {
        // The same order as below, over every row: what is still to be done by urgency, then what is finished.
        const done = ["RELEASED", "CANCELLED"], groups: Prisma.ImagingOrderWhereInput[] = [...["STAT", "URGENT", "ROUTINE"].map((urgency) => ({ urgency, status: { notIn: done } })), { status: { in: done } }];
        const paged = await pageInGroups(groups, q, (g) => tx.imagingOrder.count({ where: { AND: [where, g] } }), (g, skip, take) => tx.imagingOrder.findMany({ where: { AND: [where, g] }, include: orderInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take }));
        return { rows: paged.rows.map((o) => visible(req, o)), total: paged.total };
      }
      const rows = await tx.imagingOrder.findMany({ where, include: orderInclude, orderBy: { createdAt: "desc" }, take: 150 });
      // The most urgent of what is still to be done first.
      const rank = (o: Row) => (["RELEASED", "CANCELLED"].includes(o.status) ? 9 : ["STAT", "URGENT", "ROUTINE"].indexOf(o.urgency));
      return rows.sort((a, b) => rank(a) - rank(b) || b.createdAt.getTime() - a.createdAt.getTime()).map((o) => visible(req, o));
    });
  });

  app.get("/radiology/orders/:id", { preHandler: staffGuard("radiology:read") }, async (req) => {
    const { id } = idParam.parse(req.params), clinical = seesFindings(req), tenantId = staff(req).tid;
    const { o, reports, files, form, concerns, settings, pacs, asked, admission } = await withTenant(db, tenantId, async (tx) => {
      const o = await tx.imagingOrder.findFirst({ where: { id, ...inScope(req) }, include: orderInclude });
      if (!o) throw httpError(404, "Scan order not found");
      if (clinical || (o.obstetric && deskFormF(req, o))) await noteView(tx, req, "radiology.view", "imaging_order", id, { patientId: o.patientId });
      return {
        o, reports: clinical ? await tx.imagingReport.findMany({ where: { orderId: id }, orderBy: { revision: "asc" } }) : [], files: clinical ? await tx.imagingFile.findMany({ where: { orderId: id }, orderBy: [{ seriesNo: "asc" }, { instanceNo: "asc" }, { createdAt: "asc" }] }) : [],
        form: o.obstetric && (clinical || deskFormF(req, o)) ? await latestFormF(tx, id) : null, concerns: clinical && !["RELEASED", "CANCELLED"].includes(o.status) ? await concernsFor(tx, o.patient, o, { pregnancy: o.pregnancy, screening: (o.screening as { answers?: ContrastScreening } | null)?.answers }) : [],
        settings: await getImagingSettings(tx, tenantId), pacs: await getPacs(tx, tenantId), asked: await askedBy(tx, tenantId, o), admission: await tx.admissionCharge.count({ where: { sourceType: "IMAGING", sourceId: id } }),
      };
    });
    const who = await names([o.orderedBy, o.performedBy, o.releasedBy, o.cancelledBy, ...reports.flatMap((r) => [r.writtenBy, r.issuedBy]), ...files.flatMap((f) => [f.uploadedBy, f.removedBy]), form?.savedBy, form?.doctorDeclaredBy]);
    const own = (s: string | null | undefined) => (s ? who.get(s) ?? null : null);
    return {
      ...visible(req, o), orderedByName: own(o.orderedBy), askedByName: asked, performedByName: own(o.performedBy), releasedByName: own(o.releasedBy), cancelledByName: own(o.cancelledBy), onStay: admission > 0, concerns, ionising: IONISING.includes(o.modality as Modality),
      reports: reports.map(({ tenantId: _t, ...r }) => ({ ...r, writtenByName: own(r.writtenBy), issuedByName: own(r.issuedBy) })),
      images: files.map(({ tenantId: _t, storageKey: _k, sha256: _s, sizeBytes, ...f }) => ({ ...f, sizeBytes: Number(sizeBytes), uploadedByName: own(f.uploadedBy), removedByName: own(f.removedBy) })),
      formF: form ? { revision: form.revision, centreRegNo: form.centreRegNo, data: form.data, declaredAt: form.declaredAt, doctorDeclaredAt: form.doctorDeclaredAt, doctorDeclaredByName: own(form.doctorDeclaredBy), savedAt: form.savedAt, savedByName: own(form.savedBy) } : null,
      registration: o.obstetric ? settings.pcpndt[o.branchId] ?? null : null,
      pacs: pacs?.enabled ? { viewer: pacs.viewerUrl ?? null } : null, maxFileMb: settings.maxFileMb, allowSameVerifier: settings.allowSameVerifier,
      may: { schedule: may(req, "radiology:schedule"), perform: may(req, "radiology:write"), report: may(req, "radiology:report"), verify: may(req, "radiology:verify"), cancel: may(req, "radiology:schedule") || may(req, "radiology:write") || may(req, "radiology:order"), override: may(req, "radiology:release_override"), findings: clinical, fhir: may(req, "abdm:write") && clinical },
    };
  });

  /** What the record says against a scan, before anyone presses Order. */
  app.get("/radiology/check", { preHandler: staffGuard("radiology:order", "radiology:schedule") }, async (req) => {
    const { patientId, studyId } = z.object({ patientId: z.string().uuid(), studyId: z.string().uuid() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: patientId, ...inUse } }), s = await tx.imagingStudy.findFirst({ where: { id: studyId, active: true } });
      if (!p || !s) throw httpError(404, p ? "That scan is no longer in the list" : "Patient not found");
      return { concerns: (await concernsFor(tx, p, s, { pregnancy: "NOT_ASKED" })), askPregnancy: (await concernsFor(tx, p, { ...s, contrast: false }, { pregnancy: "YES" })).length > 0, askContrast: s.contrast, obstetric: s.obstetric, preparation: s.preparation, pricePaise: s.pricePaise };
    });
  });

  // From a visit, a ward or the emergency department by a doctor, or at the desk for someone who walks in with a request.
  const orderFrom = walkInImagingOrderInput.and(z.object({ appointmentId: z.string().uuid().optional(), admissionId: z.string().uuid().optional(), erVisitId: z.string().uuid().optional() }).refine((v) => [v.appointmentId, v.admissionId, v.erVisitId].filter(Boolean).length <= 1, "A scan is ordered from one place"));
  app.post("/radiology/orders", { config: { care: inHouseCare }, preHandler: staffGuard("radiology:order", "radiology:schedule") }, async (req, reply) => {
    const i = orderFrom.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    if (i.payment) await need(req, "billing:write");
    const prefix = await prefixOf(db, tenantId);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } });
      if (!patient) throw httpError(404, "Patient not found");
      let branchId = req.access!.branchId, consultationId: string | undefined, admissionId = i.admissionId, erVisitId = i.erVisitId;
      if (i.appointmentId) {
        await need(req, "radiology:order");
        const a = await tx.appointment.findFirst({ where: { id: i.appointmentId, patientId: i.patientId, ...inScope(req) }, include: { consultation: { select: { id: true, completedAt: true } } } });
        if (!a) throw httpError(404, "Appointment not found for this patient");
        if (!["CHECKED_IN", "IN_PROGRESS"].includes(a.status) || a.consultation?.completedAt) throw httpError(409, "This visit is not open. Order the scan from the radiology page instead.");
        branchId = a.branchId;
        consultationId = a.consultation?.id ?? (await tx.consultation.create({ data: { tenantId, appointmentId: a.id, patientId: i.patientId, doctorId: me } })).id;
      }
      if (i.admissionId) { const a = await tx.admission.findFirst({ where: { id: i.admissionId, patientId: i.patientId, status: "ADMITTED", ...inScope(req) } }); if (!a) throw httpError(404, "This patient is not admitted under that stay"); branchId = a.branchId; }
      if (i.erVisitId) { const v = await tx.erVisit.findFirst({ where: { id: i.erVisitId, patientId: i.patientId, ...inScope(req) } }); if (!v) throw httpError(404, "Emergency visit not found for this patient"); branchId = v.branchId; }
      const study = await tx.imagingStudy.findFirst({ where: { id: i.studyId, active: true, OR: [{ branchId: null }, { branchId }] } });
      if (!study) throw httpError(404, "That scan is not offered here");
      noFetalSex(study.obstetric, i.clinicalQuestion, i.goAheadReason);
      if (study.contrast && !i.screening) throw httpError(400, "Answer the questions about contrast first", { code: "SCREENING" });
      const concerns = await concernsFor(tx, patient, study, i);
      mustAnswer(concerns, i.goAheadReason);
      const o = await tx.imagingOrder.create({ data: {
        tenantId, branchId, accessionNo: await newAccession(tx, tenantId), patientId: i.patientId, studyId: study.id, studyName: study.name, modality: study.modality, bodyPart: study.bodyPart, laterality: i.laterality, contrast: study.contrast, obstetric: study.obstetric, pricePaise: study.pricePaise,
        consultationId, admissionId, erVisitId, orderedBy: me, referredBy: i.referredBy || null, clinicalQuestion: i.clinicalQuestion, urgency: i.urgency, pregnancy: study.obstetric ? "YES" : i.pregnancy, studyUid: newStudyUid(),
        screening: { answers: i.screening ?? null, ordered: { concerns: concerns.map((c) => c.text), reason: i.goAheadReason ?? null } } as never,
      } });
      if (i.payment || (await getImagingSettings(tx, tenantId)).billAt === "ORDER") {
        const inv = await billImaging(tx, o, { prefix, branch: { id: branchId, code: codeOf(req, branchId) }, by: me, payment: i.payment });
        if (inv && i.payment) authorize(req, "billing:write", { amountPaise: inv.totalPaise });
      }
      await audit(tx, req, "radiology.order", "imaging_order", o.id, { accessionNo: o.accessionNo, study: study.code, urgency: o.urgency, wentAhead: concerns.some((c) => c.needsReason) });
      return view(tx, req, o.id);
    }));
  });

  /** Runs one step on one order, alone: what the step checks is still true when it writes. */
  const onOrder = <T>(req: FastifyRequest, fn: (tx: TenantTx, o: LockedImaging, tenantId: string) => Promise<T>) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => fn(tx, await lockImaging(tx, id, req.access!.branchIds), staff(req).tid));
  };

  // ── slots ──
  app.get("/radiology/schedule", { preHandler: staffGuard("radiology:read") }, async (req) => {
    const { date } = z.object({ date: ymdSchema.default(todayIst()) }).parse(req.query), { from, to } = dayRange(date);
    return withTenant(db, staff(req).tid, async (tx) => ({
      date, rooms: await tx.imagingRoom.findMany({ where: { ...inScope(req), active: true }, orderBy: { name: "asc" } }),
      bookings: (await tx.imagingOrder.findMany({ where: { ...inScope(req), slotStart: { gte: from, lt: to }, status: { not: "CANCELLED" } }, include: orderInclude, orderBy: { slotStart: "asc" } })).map((o) => visible(req, o)),
    }));
  });
  app.post("/radiology/orders/:id/schedule", { config: { care: "always" }, preHandler: staffGuard("radiology:schedule", "radiology:write") }, async (req) => {
    const i = imagingSlotInput.parse(req.body);
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["ORDERED", "SCHEDULED"].includes(o.status)) throw httpError(409, o.status === "ARRIVED" ? "The patient is already here" : "This scan can no longer be moved");
      if (i.start.getTime() < Date.now() - 5 * 60_000) throw httpError(400, "That time has already passed");
      if (i.start.getTime() > Date.now() + 180 * DAY) throw httpError(400, "A slot can be up to six months ahead");
      const room = await tx.imagingRoom.findFirst({ where: { id: i.roomId, active: true, branchId: o.branchId } });
      if (!room) throw httpError(404, "Room not found");
      if (room.modality !== o.modality) throw httpError(409, `${room.name} is for ${MODALITIES[room.modality as Modality]}, and this is ${MODALITIES[o.modality as Modality]}`);
      await assertFormF(tx, o, await getImagingSettings(tx, tenantId), "BOOK", new Date(i.start.getTime() + 19_800_000).toISOString().slice(0, 10));
      // One booker at a time for this machine, so two people cannot both find the same slot free.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`imaging-room:${room.id}`}, 0))`;
      const end = new Date(i.start.getTime() + (i.minutes ?? o.study.durationMinutes) * 60_000);
      const clash = await tx.imagingOrder.findFirst({ where: { id: { not: o.id }, roomId: room.id, status: { in: ["SCHEDULED", "ARRIVED"] }, slotStart: { lt: end }, slotEnd: { gt: i.start } } });
      const t = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
      if (clash) throw httpError(409, `${room.name} is booked from ${t(clash.slotStart!)} to ${t(clash.slotEnd!)}`, { code: "SLOT_TAKEN" });
      await tx.imagingOrder.update({ where: { id: o.id }, data: { status: "SCHEDULED", roomId: room.id, slotStart: i.start, slotEnd: end } });
      await audit(tx, req, "radiology.schedule", "imaging_order", o.id, { room: room.name, start: i.start });
      return view(tx, req, o.id);
    });
  });
  app.post("/radiology/orders/:id/arrive", { config: { care: "always" }, preHandler: staffGuard("radiology:schedule", "radiology:write") }, async (req) =>
    onOrder(req, async (tx, o, tenantId) => {
      if (!["ORDERED", "SCHEDULED"].includes(o.status)) throw httpError(409, "This patient has already been marked as here");
      await assertFormF(tx, o, await getImagingSettings(tx, tenantId), "BOOK");
      await tx.imagingOrder.update({ where: { id: o.id }, data: { status: "ARRIVED", arrivedAt: new Date() } });
      await audit(tx, req, "radiology.arrive", "imaging_order", o.id);
      return view(tx, req, o.id);
    }));

  app.post("/radiology/orders/:id/perform", { config: { care: "always" }, preHandler: staffGuard("radiology:write") }, async (req) => {
    const i = imagingPerformInput.parse(req.body ?? {}), { sub: me, tid } = staff(req), prefix = await prefixOf(db, tid);
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["ORDERED", "SCHEDULED", "ARRIVED"].includes(o.status)) throw httpError(409, o.status === "CANCELLED" ? "This scan was cancelled" : "This scan has already been done");
      const settings = await getImagingSettings(tx, tenantId);
      await assertFormF(tx, o, settings, "PERFORM");
      noFetalSex(o.obstetric, i.note, i.contrastGiven, i.goAheadReason);
      const pregnancy = o.obstetric ? "YES" : i.pregnancy ?? o.pregnancy;
      const answers = (o.screening as { answers?: ContrastScreening } | null)?.answers;
      const concerns = o.obstetric ? [] : await concernsFor(tx, o.patient, { modality: o.modality, contrast: o.contrast || !!i.contrastGiven }, { pregnancy, screening: answers });
      if (concerns.some((c) => c.code === "PREGNANCY_NOT_ASKED")) throw httpError(409, "Ask whether the patient may be pregnant, and record the answer, before the scan.", { code: "PREGNANCY" });
      mustAnswer(concerns, i.goAheadReason);
      const now = new Date();
      await tx.imagingOrder.update({ where: { id: o.id }, data: {
        status: "PERFORMED", arrivedAt: o.arrivedAt ?? now, performedAt: now, performedBy: me, pregnancy, contrastGiven: i.contrastGiven || null, performNote: i.note || null, ...(i.dose ? { dose: i.dose } : {}),
        screening: { ...((o.screening as object | null) ?? {}), performed: { concerns: concerns.map((c) => c.text), reason: i.goAheadReason ?? null, by: me, at: now.toISOString() } } as never,
      } });
      if (settings.billAt === "PERFORMED" && !o.invoiceId && !(await tx.admissionCharge.count({ where: { sourceType: "IMAGING", sourceId: o.id } }))) await billImaging(tx, o, { prefix, branch: { id: o.branchId, code: codeOf(req, o.branchId) }, by: me });
      await audit(tx, req, "radiology.perform", "imaging_order", o.id, { contrast: !!i.contrastGiven, wentAhead: concerns.some((c) => c.needsReason) });
      return view(tx, req, o.id);
    });
  });

  app.post("/radiology/orders/:id/cancel", { config: { care: "always" }, preHandler: staffGuard("radiology:order", "radiology:schedule", "radiology:write") }, async (req) => {
    const { reason } = imagingCancelInput.parse(req.body);
    return onOrder(req, async (tx, o) => {
      if (!["ORDERED", "SCHEDULED", "ARRIVED"].includes(o.status)) throw httpError(409, "Only a scan that has not been done can be cancelled");
      noFetalSex(o.obstetric, reason);
      if (o.invoice && o.invoice.status !== "VOID") {
        const voided = await tx.invoice.updateMany({ where: { id: o.invoice.id, paidPaise: 0 }, data: { status: "VOID", voidedAt: new Date() } });
        if (voided.count === 0) throw httpError(409, "The bill has payments; ask the owner to handle the refund");
      }
      const onStay = { sourceType: "IMAGING", sourceId: o.id };
      if (await tx.admissionCharge.count({ where: { ...onStay, status: "BILLED" } })) throw httpError(409, "This scan is already on the final inpatient bill; ask the owner to handle the refund");
      await tx.admissionCharge.updateMany({ where: { ...onStay, status: "PENDING" }, data: { status: "WAIVED", reason: "Scan cancelled", decidedBy: staff(req).sub, decidedAt: new Date() } });
      await audit(tx, req, "radiology.cancel", "imaging_order", o.id, { reason, from: o.status });
      await tx.imagingOrder.update({ where: { id: o.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: staff(req).sub, cancelReason: reason } });
      return view(tx, req, o.id);
    });
  });

  // ── Form F ──
  app.put("/radiology/orders/:id/form-f", { config: { care: "always" }, preHandler: staffGuard("radiology:write", "radiology:schedule") }, async (req) => {
    const { reason, ...data } = formFInput.parse(req.body), me = staff(req).sub;
    return onOrder(req, async (tx, o, tenantId) => {
      if (!o.obstetric) throw httpError(409, "Form F is only for an ultrasound of a pregnancy");
      if (o.status === "CANCELLED") throw httpError(409, "This scan was cancelled");
      if (!may(req, "radiology:write") && !deskFormF(req, o)) throw httpError(403, "The scan is done. The imaging department completes the form now.");
      const reg = (await getImagingSettings(tx, tenantId)).pcpndt[o.branchId];
      if (!reg) throw httpError(409, "Enter this branch's PC-PNDT registration number in the radiology settings first.", { code: "PCPNDT_REGISTRATION" });
      noFetalSex(true, data.indicationNote, data.mtpIndication, reason);
      const before = await latestFormF(tx, o.id), old = before?.data as StoredFormF | undefined;
      if (before?.declaredAt && (reason ?? "").length < 3) throw httpError(400, "She has already signed. Say why the form is changed.", { code: "REASON_REQUIRED" });
      // What her signature or the doctor's stood under has changed, so a signature on it does not carry over unless it is given again.
      const row = await tx.imagingFormF.create({ data: {
        tenantId, orderId: o.id, patientId: o.patientId, revision: (before?.revision ?? 0) + 1, centreRegNo: reg.regNo, data: { ...data, ...(old?.doctor ? { doctor: old.doctor, procedureOn: old.procedureOn } : {}) } as never,
        declaredAt: data.womanDeclared ? before?.declaredAt ?? new Date() : null, doctorDeclaredAt: null, reason: reason || null, savedBy: me,
      } });
      await audit(tx, req, "radiology.form_f", "imaging_order", o.id, { revision: row.revision, declared: !!row.declaredAt });
      return { revision: row.revision, declaredAt: row.declaredAt, doctorDeclaredAt: null };
    });
  });
  app.post("/radiology/orders/:id/form-f/declare", { config: { care: "always" }, preHandler: staffGuard("radiology:report", "radiology:verify") }, async (req) => {
    const { registrationNo } = z.object({ registrationNo: z.string().trim().min(3, "Enter your medical registration number").max(40) }).parse(req.body), me = staff(req).sub;
    const doctor = await db.identity.findUniqueOrThrow({ where: { id: me }, select: { fullName: true } });
    return onOrder(req, async (tx, o, tenantId) => {
      const f = o.obstetric ? await latestFormF(tx, o.id) : null;
      if (!f) throw httpError(409, "There is no Form F to sign");
      if (!o.performedAt) throw httpError(409, "Sign after the scan has been done");
      if (!f.declaredAt) throw httpError(409, "The woman's own declaration is missing");
      if (f.doctorDeclaredAt) throw httpError(409, "This form is already signed");
      const row = await tx.imagingFormF.create({ data: { tenantId, orderId: o.id, patientId: o.patientId, revision: f.revision + 1, centreRegNo: f.centreRegNo, declaredAt: f.declaredAt, doctorDeclaredAt: new Date(), doctorDeclaredBy: me, savedBy: me, reason: "Doctor's declaration",
        data: { ...(f.data as object), doctor: { name: doctor.fullName ?? "", registrationNo }, procedureOn: new Date(o.performedAt.getTime() + 19_800_000).toISOString().slice(0, 10) } } });
      await audit(tx, req, "radiology.form_f_declared", "imaging_order", o.id, { revision: row.revision });
      return { revision: row.revision, declaredAt: row.declaredAt, doctorDeclaredAt: row.doctorDeclaredAt };
    });
  });
  app.get("/radiology/orders/:id/form-f.pdf", { preHandler: staffGuard("radiology:write", "radiology:report", "radiology:verify", "radiology:schedule") }, async (req, reply) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    const { o, f, hospital } = await withTenant(db, tenantId, async (tx) => {
      const o = await tx.imagingOrder.findFirst({ where: { id, ...inScope(req) }, include: { patient: true, branch: true } });
      if (!o) throw httpError(404, "Scan order not found");
      if (!seesFindings(req) && !deskFormF(req, o)) throw httpError(403, "The scan is done. The imaging department prints the form now.");
      const f = await latestFormF(tx, id);
      if (!f) throw httpError(409, "Form F has not been filled in");
      await audit(tx, req, "radiology.form_f_print", "imaging_order", id, { revision: f.revision });
      return { o, f, hospital: await headOf(tx, tenantId, o.branchId) };
    });
    const pdf = await formFPdf({ hospital, accessionNo: o.accessionNo, regNo: f.centreRegNo, revision: f.revision, savedAt: f.savedAt, patient: { name: o.patient.fullName, patientNo: o.patient.patientNo }, form: f.data as unknown as StoredFormF, declaredAt: f.declaredAt, doctorDeclaredAt: f.doctorDeclaredAt, study: o.studyName });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="form-f-${o.accessionNo}.pdf"`).header("cache-control", "private, no-store").send(pdf);
  });

  // ── report ──
  app.put("/radiology/orders/:id/report", { config: { care: "always" }, preHandler: staffGuard("radiology:report") }, async (req) => {
    const { stage, expectedRevision, ...text } = imagingReportInput.parse(req.body), me = staff(req).sub;
    return onOrder(req, async (tx, o) => {
      if (!["PERFORMED", "REPORTED"].includes(o.status)) throw httpError(409, o.status === "RELEASED" ? "This report is released. Someone who verifies reports can amend it." : "The scan has not been done yet");
      noFetalSex(o.obstetric, text.technique, text.findings, text.impression, text.criticalText);
      if (o.revision !== expectedRevision) throw httpError(409, "Someone else has changed this report since you opened it. Open it again.", { code: "REPORT_CHANGED" });
      if (o.status === "REPORTED" && stage === "DRAFT") throw httpError(409, "This report is already waiting for verification. Save it as a preliminary report.");
      // The headings alone, sent on by mistake, read like a normal scan.
      if (stage !== "DRAFT" && text.findings.trim() === (await tx.imagingStudy.findUniqueOrThrow({ where: { id: o.studyId } })).template?.trim()) throw httpError(400, "The findings are still only the headings. Write what you see under them.", { code: "TEMPLATE_ONLY" });
      const before = await latestReport(tx, o.id);
      if (before && sameText(before, text) && (stage === "DRAFT" || before.kind === "PRELIMINARY")) return view(tx, req, o.id);
      await writeReport(tx, o, { ...text, kind: stage, writtenBy: me, actor: me });
      await audit(tx, req, "radiology.report", "imaging_order", o.id, { stage, revision: o.revision + 1, critical: text.critical });
      return view(tx, req, o.id);
    });
  });

  const refuseOwn = async (req: FastifyRequest, tenantId: string, branchId: string, what: string) => {
    const who = (await staffWith(tenantId, "radiology:verify")).filter((v) => v.id !== staff(req).sub && v.branchIds.includes(branchId)).map((v) => v.name ?? "a colleague");
    throw httpError(409, `${what} ${who.length ? `Ask ${who.slice(0, 4).join(", ")}.` : "Nobody else here can: the owner can give someone the Radiologist role, or allow one person to do both in the radiology settings."}`, { code: "SAME_PERSON" });
  };
  app.post("/radiology/orders/:id/release", { config: { care: "always" }, preHandler: staffGuard("radiology:verify") }, async (req) => {
    const { revision, force } = imagingReleaseInput.parse(req.body), me = staff(req).sub;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return onOrder(req, async (tx, o, tenantId) => {
      if (o.status !== "REPORTED") throw httpError(409, o.status === "RELEASED" ? "This report is already released" : "There is no report waiting for verification");
      if (o.revision !== revision) throw httpError(409, "The report changed after you opened it. Read it again before you release it.", { code: "REPORT_CHANGED" });
      const settings = await getImagingSettings(tx, tenantId), r = (await latestReport(tx, o.id))!;
      const own = r.writtenBy === me;
      if (own && !settings.allowSameVerifier) await refuseOwn(req, tenantId, o.branchId, "You wrote this report, so someone else has to verify it.");
      await assertFormF(tx, o, settings, "RELEASE");
      // Someone in a bed or in the emergency department is being treated on this report: it never waits for a bill.
      if (o.invoice && !["PAID", "VOID"].includes(o.invoice.status) && !o.admissionId && !o.erVisitId && o.urgency !== "STAT") {
        if (force) await need(req, "radiology:release_override");
        else throw httpError(409, "The bill is not paid yet. Collect payment before releasing the report.", { code: "UNPAID" });
        await audit(tx, req, "radiology.release_unpaid", "imaging_order", o.id);
      }
      const verification = own ? "SAME_PERSON" : "SECOND_PERSON";
      await writeReport(tx, o, { technique: r.technique, findings: r.findings, impression: r.impression, critical: r.critical, criticalText: r.criticalText, kind: "FINAL", writtenBy: r.writtenBy, issuedBy: me, verification, actor: me });
      await audit(tx, req, "radiology.release", "imaging_order", o.id, { verification });
      await reportReady(tx, tenant, { id: o.id, orderNo: o.accessionNo, patientId: o.patientId });
      return view(tx, req, o.id);
    });
  });
  app.post("/radiology/orders/:id/amend", { config: { care: "always" }, preHandler: staffGuard("radiology:verify") }, async (req) => {
    const { reason, expectedRevision, ...text } = imagingAmendInput.parse(req.body), me = staff(req).sub;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return onOrder(req, async (tx, o, tenantId) => {
      if (o.status !== "RELEASED") throw httpError(409, "Only a released report can be amended. Correct the report instead.");
      if (o.revision !== expectedRevision) throw httpError(409, "Someone else has changed this report since you opened it. Open it again.", { code: "REPORT_CHANGED" });
      noFetalSex(o.obstetric, text.technique, text.findings, text.impression, text.criticalText, reason);
      const r = (await latestReport(tx, o.id))!;
      if (sameText(r, text)) throw httpError(400, "Nothing was changed");
      const own = r.writtenBy === me;
      if (own && !(await getImagingSettings(tx, tenantId)).allowSameVerifier) await refuseOwn(req, tenantId, o.branchId, "You wrote the report that is being corrected, so someone else has to amend it.");
      const verification = own ? "SAME_PERSON" : "AMENDER";
      await writeReport(tx, o, { ...text, kind: "AMENDMENT", writtenBy: me, issuedBy: me, verification, reason, actor: me });
      await audit(tx, req, "radiology.amend", "imaging_order", o.id, { version: o.reportVersion + 1, reason, verification });
      await reportReady(tx, tenant, { id: o.id, orderNo: o.accessionNo, patientId: o.patientId }, o.reportVersion + 1);
      return view(tx, req, o.id);
    });
  });
  app.get("/radiology/orders/:id/report.pdf", { preHandler: staffGuard("radiology:read") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { pdf, accessionNo } = await scanReport(db, staff(req).tid, { id, ...inScope(req) }, seesFindings(req));
    await withTenant(db, staff(req).tid, (tx) => noteView(tx, req, "radiology.report_view", "imaging_order", id));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="report-${accessionNo}.pdf"`).header("cache-control", "private, no-store").send(pdf);
  });
  // Only a released report leaves the hospital as a FHIR file.
  app.get("/radiology/orders/:id/fhir", { preHandler: [staffGuard("radiology:read"), staffGuard("abdm:write")] }, async (req, reply) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    if (!seesFindings(req)) await need(req, "clinical:read");
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const { o, r, files } = await withTenant(db, tenantId, async (tx) => {
      const o = await tx.imagingOrder.findFirst({ where: { id, ...inScope(req) }, include: { patient: true } });
      if (!o) throw httpError(404, "Scan order not found");
      if (o.status !== "RELEASED") throw httpError(409, "This report has not been released yet");
      await audit(tx, req, "radiology.export_fhir", "imaging_order", id, { patientId: o.patientId });
      return { o, r: (await latestReport(tx, id))!, files: await tx.imagingFile.findMany({ where: { orderId: id, removedAt: null, kind: "DICOM" } }) };
    });
    const doctor = await db.identity.findUnique({ where: { id: r.issuedBy! }, select: { id: true, fullName: true } });
    const bundle = buildImagingBundle({ hospital: tenant, patient: o.patient, order: o, report: r, issuer: doctor, images: files });
    return reply.header("content-type", "application/fhir+json").header("content-disposition", `attachment; filename="${o.accessionNo}.fhir.json"`).header("cache-control", "private, no-store").send(bundle);
  });

  // ── critical findings and corrected reports ──
  const alertInclude = { patient: { select: { id: true, fullName: true, patientNo: true } }, order: { select: { id: true, accessionNo: true, studyName: true, status: true, revision: true, performedAt: true } }, branch: { select: { name: true } }, report: { select: { critical: true, criticalText: true, impression: true, reason: true, kind: true } } } as const;
  const loadAlerts = (tx: TenantTx, where: Prisma.ImagingAlertWhereInput) => tx.imagingAlert.findMany({ where, include: alertInclude, orderBy: { raisedAt: "desc" }, take: 100 });
  const mayAck = (req: FastifyRequest, a: { doctorId: string | null; admissionDoctorId: string | null }) => isMine(a, staff(req).sub) || hasPermission(req, "clinical:write") || hasPermission(req, "radiology:verify");
  const mayCall = (req: FastifyRequest) => hasPermission(req, "radiology:write") || hasPermission(req, "radiology:report") || hasPermission(req, "radiology:verify");
  const present = async (tx: TenantTx, req: FastifyRequest, rows: Awaited<ReturnType<typeof loadAlerts>>) => {
    const minutes = (await getImagingSettings(tx, staff(req).tid)).criticalEscalateMinutes, now = new Date();
    const who = await names(rows.flatMap((a) => [a.doctorId, a.admissionDoctorId, a.raisedBy, a.acknowledgedBy])), n = (x: string | null) => (x ? who.get(x) ?? null : null);
    return rows.map((a) => ({
      id: a.id, kind: a.kind, status: a.status, raisedAt: a.raisedAt, raisedByName: n(a.raisedBy), mine: isMine(a, staff(req).sub), escalated: isEscalated(a, minutes, now), escalateMinutes: minutes, noDoctor: !a.doctorId && !a.admissionDoctorId,
      patient: a.patient, order: a.order, branchName: a.branch.name, finding: a.report.critical ? a.report.criticalText : a.report.impression, critical: a.report.critical, reason: a.report.reason, doctorName: n(a.doctorId), admissionDoctorName: n(a.admissionDoctorId),
      acknowledged: a.acknowledgedAt ? { at: a.acknowledgedAt, byName: n(a.acknowledgedBy), via: a.ackVia, action: a.actionTaken, informedName: a.informedName, informedAt: a.informedAt } : null,
      canAcknowledge: a.status === "OPEN" && mayAck(req, a), canRecordCall: a.status === "OPEN" && mayCall(req),
    }));
  };
  const readers = ["clinical:read", "radiology:write", "radiology:report", "radiology:verify"];
  app.get("/radiology/alerts", { preHandler: staffGuard(...readers) }, async (req) => {
    const q = z.object({ view: z.enum(["open", "recent"]).default("open"), patientId: z.string().uuid().optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => present(tx, req, await loadAlerts(tx, { AND: [ownAlerts(req, "radiology:verify"), q.view === "open" ? { status: "OPEN" } : { OR: [{ status: "OPEN" }, { raisedAt: { gte: new Date(Date.now() - 7 * DAY) } }] }, ...(q.patientId ? [{ patientId: q.patientId }] : [])] })));
  });
  /** Closes an open alert exactly once. The second of two people is told who got there first. */
  const close = async (tx: TenantTx, req: FastifyRequest, a: Awaited<ReturnType<typeof loadAlerts>>[number], data: Prisma.ImagingAlertUncheckedUpdateManyInput, action: string) => {
    const now = new Date(), late = isEscalated(a, (await getImagingSettings(tx, staff(req).tid)).criticalEscalateMinutes, now) && !a.escalatedAt;
    const done = await tx.imagingAlert.updateMany({ where: { id: a.id, status: "OPEN" }, data: { status: "ACKNOWLEDGED", acknowledgedBy: staff(req).sub, acknowledgedAt: now, ...(late ? { escalatedAt: now } : {}), ...data } });
    const [shown] = await present(tx, req, await loadAlerts(tx, { id: a.id }));
    if (done.count === 0) throw httpError(409, shown!.status === "SUPERSEDED" ? "This report has been changed since. Open the list again." : `${shown!.acknowledged?.byName ?? "Someone"} has already acknowledged this.`, { code: "ALERT_CLOSED" });
    await audit(tx, req, action, "imaging_alert", a.id, { orderId: a.orderId, via: String(data.ackVia) });
    return shown!;
  };
  const oneAlert = async (tx: TenantTx, req: FastifyRequest) => { const [a] = await loadAlerts(tx, { AND: [idParam.parse(req.params), ownAlerts(req, "radiology:verify")] }); if (!a) throw httpError(404, "Alert not found"); return a; };
  app.post("/radiology/alerts/:id/acknowledge", { config: { care: "always" }, preHandler: staffGuard(...readers) }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const a = await oneAlert(tx, req);
      if (!mayAck(req, a)) throw httpError(403, "Only a doctor or a radiologist can acknowledge this. The department can record a phone call instead.");
      const { action } = labAckInput.parse(req.body);
      return close(tx, req, a, { ackVia: "SCREEN", actionTaken: action }, "radiology.alert_acknowledged");
    }));
  app.post("/radiology/alerts/:id/phone", { config: { care: "always" }, preHandler: staffGuard(...readers) }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const a = await oneAlert(tx, req);
      if (!mayCall(req)) throw httpError(403, "Only the radiology department can record a call");
      const i = labPhoneInput.parse(req.body);
      if (!i.readBack) throw httpError(400, "Ask them to read the finding back before you record the call");
      if (i.informedAt.getTime() > Date.now() + 60_000) throw httpError(400, "The call cannot be in the future");
      if (a.order.performedAt && i.informedAt.getTime() < a.order.performedAt.getTime() - 60_000) throw httpError(400, "The call cannot be earlier than the scan");
      return close(tx, req, a, { ackVia: "PHONE", informedName: i.informedName, informedAt: i.informedAt, actionTaken: i.note || "Told by phone; finding read back" }, "radiology.alert_phoned");
    }));

  // ── counts and turnaround ──
  app.get("/radiology/stats", { preHandler: staffGuard("radiology:read") }, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query), since = new Date(Date.now() - days * DAY);
    return withTenant(db, staff(req).tid, async (tx) => {
      const now = await tx.imagingOrder.groupBy({ by: ["status"], where: { ...inScope(req), status: { notIn: ["RELEASED", "CANCELLED"] } }, _count: { _all: true } });
      const rows = await tx.imagingOrder.findMany({ where: { ...inScope(req), createdAt: { gte: since } }, select: { modality: true, status: true, urgency: true, createdAt: true, performedAt: true, releasedAt: true, reportVersion: true, study: { select: { turnaroundHours: true } } } });
      const hours = (r: (typeof rows)[number]) => (r.releasedAt!.getTime() - r.performedAt!.getTime()) / 3_600_000;
      const done = rows.filter((r) => r.releasedAt && r.performedAt), late = rows.filter((r) => r.performedAt && r.status !== "CANCELLED" && (r.releasedAt ?? new Date()).getTime() - r.performedAt.getTime() > r.study.turnaroundHours * 3_600_000);
      return {
        waiting: Object.fromEntries(["ORDERED", "SCHEDULED", "ARRIVED", "PERFORMED", "REPORTED"].map((s) => [s, now.find((n) => n.status === s)?._count._all ?? 0])),
        openCritical: await tx.imagingAlert.count({ where: { AND: [ownAlerts(req, "radiology:verify"), { status: "OPEN", kind: "CRITICAL" }] } }),
        period: { days, ordered: rows.length, performed: rows.filter((r) => r.performedAt).length, released: done.length, cancelled: rows.filter((r) => r.status === "CANCELLED").length, amended: rows.filter((r) => r.reportVersion > 1).length, medianReportHours: median(done.map(hours)), withinTargetPct: done.length ? Math.round((done.filter((r) => hours(r) <= r.study.turnaroundHours).length / done.length) * 1000) / 10 : null, late: late.length },
        byModality: [...new Set(rows.map((r) => r.modality))].sort().map((m) => ({ modality: m, ordered: rows.filter((r) => r.modality === m).length, performed: rows.filter((r) => r.modality === m && r.performedAt).length, medianReportHours: median(done.filter((r) => r.modality === m).map(hours)) })),
      };
    });
  });

  // ── worklist for the machines ──
  const worklist = async (tx: TenantTx, scope: object, date: string, ae?: string) => {
    const { from, to } = dayRange(date);
    const rows = await tx.imagingOrder.findMany({ where: { ...scope, status: { in: ["SCHEDULED", "ARRIVED"] }, slotStart: { gte: from, lt: to }, ...(ae ? { room: { aeTitle: ae } } : {}) }, include: { patient: true, room: true }, orderBy: { slotStart: "asc" } });
    return Promise.all(rows.map(async (r) => worklistItem({ accessionNo: r.accessionNo, studyUid: r.studyUid, studyName: r.studyName, modality: r.modality, aeTitle: r.room!.aeTitle, room: r.room!.name, start: r.slotStart!, patient: r.patient, referrer: await askedBy(tx, r.tenantId, r) })));
  };
  const worklistQuery = z.object({ date: ymdSchema.default(todayIst()), ae: z.string().max(16).optional() });
  app.get("/radiology/worklist", { preHandler: staffGuard("radiology:write", "radiology:schedule") }, async (req, reply) => {
    const q = worklistQuery.parse(req.query);
    return reply.header("content-type", "application/dicom+json").send(await withTenant(db, staff(req).tid, (tx) => worklist(tx, inScope(req), q.date, q.ae)));
  });
  /**
   * The same list for a bridge that has no person to sign in: a small program next to a DICOM server such as Orthanc or dcm4chee, which answers the scanners.
   * This is not a DICOM worklist service itself. The key is made by the hospital, stored only as a hash, and opens nothing else.
   */
  app.get("/public/imaging-worklist/:tenantId", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.params), q = worklistQuery.parse(req.query);
    const given = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? "")?.[1];
    const out = await withTenant(db, tenantId, async (tx) => {
      const want = ((await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: WORKLIST_KEY } } }))?.value as { hash?: string } | undefined)?.hash;
      const a = Buffer.from(hashToken(given ?? "")), b = Buffer.from(want ?? hashToken("nobody"));
      if (!given || !want || !timingSafeEqual(a, b)) throw httpError(401, "Unauthorized");
      return worklist(tx, {}, q.date, q.ae);
    });
    return reply.header("content-type", "application/dicom+json").header("cache-control", "no-store").send(out);
  });
}
