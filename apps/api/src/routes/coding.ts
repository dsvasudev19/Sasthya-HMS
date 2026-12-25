import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import { CODE_SYSTEMS, diagnosesInput, favouriteInput, proceduresInput, type CodeSystem, type DiagnosisInput } from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { hasPermission, inScope, need } from "../authz";
import { activeSets, checkCodes, loadCodeSet, readCodeFile, searchCodes } from "../codes10";
import { staff, staffGuard } from "../guards";
import { fileStates, lockFile, settleDeficiencies } from "../recordFile";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const system = z.enum(Object.keys(CODE_SYSTEMS) as [CodeSystem, ...CodeSystem[]]);
/** The full ICD-10-CM order file is about 15 MB. */
const MAX_CODE_FILE = 48 * 1024 * 1024;

/** The code lists, and the diagnoses and procedures recorded with them. Not tied to a paid module: a diagnosis is part of every visit. */
export default async function codingRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  await app.register(multipart, { limits: { fileSize: MAX_CODE_FILE, files: 1, fields: 5, fieldSize: 500, parts: 8 } });
  const readers = ["clinical:read", "records:read", "records:code"];

  app.get("/codes/search", { preHandler: staffGuard(...readers) }, async (req) => {
    const q = z.object({ q: z.string().trim().max(80), system: system.optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, (tx) => searchCodes(tx, q.q, q.system));
  });
  /** What this person marked, and what they recorded lately. */
  app.get("/codes/mine", { preHandler: staffGuard(...readers) }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const me = staff(req).sub;
      const rows = await tx.diagnosis.findMany({ where: { recordedBy: me, code: { not: null } }, select: { system: true, version: true, code: true, text: true }, orderBy: { recordedAt: "desc" }, take: 60 });
      const recent = [...new Map(rows.map((r) => [`${r.system}|${r.code}`, { system: r.system!, version: r.version!, code: r.code!, title: r.text }])).values()].slice(0, 12);
      return { favourites: await tx.codeFavourite.findMany({ where: { identityId: me }, select: { id: true, system: true, version: true, code: true, title: true }, orderBy: { title: "asc" } }), recent };
    }));
  app.post("/codes/favourites", { config: { care: "normal" }, preHandler: staffGuard(...readers) }, async (req, reply) => {
    const i = favouriteInput.parse(req.body), { tid: tenantId, sub: identityId } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { await checkCodes(tx, [i]); await tx.codeFavourite.createMany({ data: [{ tenantId, identityId, ...i }], skipDuplicates: true }); return tx.codeFavourite.findFirstOrThrow({ where: { identityId, system: i.system, code: i.code }, select: { id: true, system: true, version: true, code: true, title: true } }); }));
  });
  app.delete("/codes/favourites/:id", { config: { care: "normal" }, preHandler: staffGuard(...readers) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const gone = await withTenant(db, staff(req).tid, (tx) => tx.codeFavourite.deleteMany({ where: { id, identityId: staff(req).sub } }));
    if (!gone.count) throw httpError(404, "That is not in your list");
    return { removed: true };
  });

  app.get("/codes/sets", { preHandler: staffGuard(...readers) }, async (req) => withTenant(db, staff(req).tid, async (tx) => ({ systems: CODE_SYSTEMS, sets: await tx.codeSet.findMany({ select: { id: true, system: true, version: true, source: true, fileName: true, codeCount: true, active: true, importedAt: true, retiredAt: true }, orderBy: { importedAt: "desc" }, take: 40 }) })));
  // The hospital brings the file. ICD-10-CM can be downloaded from the US government; WHO's ICD-10 and ICD-11 and SNOMED CT need a licence from their owners.
  app.post("/codes/sets", { config: { care: "normal" }, preHandler: staffGuard("records:code") }, async (req, reply) => {
    const given: Record<string, string> = {}; let file: { name: string; bytes: Buffer } | null = null;
    try { for await (const part of req.parts()) if (part.type === "file") file = { name: part.filename, bytes: await part.toBuffer() }; else given[part.fieldname] = String(part.value); }
    catch (e) { if ((e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw httpError(413, "That file is larger than 48 MB. Unpack it first and choose the text file inside."); throw e; }
    if (!file) throw httpError(400, "Choose the file with the codes");
    const i = z.object({ system, version: z.string().trim().min(2, "Write the version, like 2027").max(60), source: z.string().trim().min(3, "Write where the file comes from").max(200), licensed: z.literal("true", { error: "Confirm that the hospital may use this list" }) }).parse(given);
    if (file.bytes.subarray(0, 2).toString("latin1") === "PK") throw httpError(415, "This is a zip file. Unpack it first and choose the text file inside.");
    const { layout, rows } = readCodeFile(file.bytes.toString("utf8"));
    if (layout !== "CSV" && i.system !== "ICD10CM") throw httpError(400, "This file is in the layout of ICD-10-CM. Choose that system.");
    const set = await withTenant(db, staff(req).tid, (tx) => loadCodeSet(tx, { tenantId: staff(req).tid, by: staff(req).sub, system: i.system, version: i.version, source: i.source, fileName: file!.name.slice(-120), sha256: createHash("sha256").update(file!.bytes).digest("hex"), rows }), { timeout: 120_000 });
    return reply.code(201).send({ id: set.id, layout, codes: set.codeCount, headings: rows.filter((r) => !r.billable).length });
  });

  // ── diagnoses of a visit, a stay and an emergency visit ──
  type Kind = "visit" | "stay" | "er";
  interface Place { where: Prisma.DiagnosisWhereInput; link: { consultationId?: string; admissionId?: string; erVisitId?: string }; patientId: string; branchId: string; admissionId: string | null }
  const place = async (tx: TenantTx, req: FastifyRequest, kind: Kind, id: string, write: boolean): Promise<Place> => {
    if (kind === "visit") {
      const a = await tx.appointment.findFirst({ where: { id, ...inScope(req) }, include: { consultation: { select: { id: true, completedAt: true } } } });
      if (!a) throw httpError(404, "Appointment not found");
      if (write) {
        await tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${id}::uuid FOR UPDATE`;
        const done = !!a.consultation?.completedAt || !["CHECKED_IN", "IN_PROGRESS"].includes(a.status);
        // A signed visit belongs to its doctor. Only a coder adds codes to it afterwards.
        if (done && !hasPermission(req, "records:code")) throw httpError(409, a.consultation?.completedAt ? "This visit is signed. Ask medical records to add the code." : "The patient must be checked in");
        if (!done) await need(req, "clinical:write");
      }
      let consultationId = a.consultation?.id;
      if (!consultationId && write) consultationId = (await tx.consultation.create({ data: { tenantId: a.tenantId, appointmentId: a.id, patientId: a.patientId, doctorId: staff(req).sub } })).id;
      return { where: { consultationId: consultationId ?? "00000000-0000-0000-0000-000000000000" }, link: { consultationId }, patientId: a.patientId, branchId: a.branchId, admissionId: null };
    }
    if (kind === "stay") {
      if (write) await tx.$queryRaw`SELECT id FROM hms.admissions WHERE id = ${id}::uuid FOR UPDATE`;
      const a = await tx.admission.findFirst({ where: { id, ...inScope(req) } });
      if (!a) throw httpError(404, "Admission not found");
      return { where: { admissionId: id }, link: { admissionId: id }, patientId: a.patientId, branchId: a.branchId, admissionId: id };
    }
    if (write) await tx.$queryRaw`SELECT id FROM hms.er_visits WHERE id = ${id}::uuid FOR UPDATE`;
    const v = await tx.erVisit.findFirst({ where: { id, ...inScope(req) } });
    if (!v) throw httpError(404, "Visit not found");
    if (write && !v.patientId) throw httpError(409, "Register the patient first. A diagnosis belongs to a patient's record.");
    return { where: { erVisitId: id }, link: { erVisitId: id }, patientId: v.patientId ?? "", branchId: v.branchId, admissionId: null };
  };
  /** A locked case file takes changes only from medical records, with a reason that stays on the file. */
  const throughLock = async (tx: TenantTx, req: FastifyRequest, admissionId: string | null, reason: string | undefined, what: string) => {
    if (!admissionId || !(await tx.recordFile.count({ where: { admissionId } }))) return;
    const f = await lockFile(tx, { admissionId }, req.access!.branchIds);
    if (!f.lockedAt) return;
    await need(req, "records:manage");
    if ((reason ?? "").length < 3) throw httpError(409, "This case file is locked. Say why it is changed.", { code: "LOCKED" });
    await tx.recordAmendment.create({ data: { tenantId: f.tenantId, fileId: f.id, text: what, reason: reason!, writtenBy: staff(req).sub } });
  };
  const list = async (tx: TenantTx, where: Prisma.DiagnosisWhereInput) => {
    const rows = await tx.diagnosis.findMany({ where: { ...where, endedAt: null }, orderBy: [{ stage: "asc" }, { role: "asc" }, { position: "asc" }] });
    const who = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedBy))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));
    return rows.map((r) => ({ id: r.id, stage: r.stage, role: r.role, certainty: r.certainty, system: r.system, version: r.version, code: r.code, text: r.text, recordedAt: r.recordedAt, recordedByName: who.get(r.recordedBy) ?? null }));
  };
  const same = (a: { stage: string; role: string; certainty: string; system?: string | null; code?: string | null; text: string }, b: DiagnosisInput) => a.stage === b.stage && a.role === b.role && a.certainty === b.certainty && (a.system ?? null) === (b.system ?? null) && (a.code ?? null) === (b.code ?? null) && a.text === b.text;

  for (const [kind, url] of [["visit", "/appointments/:id/diagnoses"], ["stay", "/ipd/admissions/:id/diagnoses"], ["er", "/er/visits/:id/diagnoses"]] as const) {
    app.get(url, { preHandler: staffGuard("clinical:read") }, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, async (tx) => list(tx, (await place(tx, req, kind, id, false)).where)); });
    app.put(url, { config: { care: "always" }, preHandler: staffGuard("clinical:write", "records:code") }, async (req) => {
      const { id } = idParam.parse(req.params), i = diagnosesInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
      for (const stage of ["PROVISIONAL", "FINAL"]) if (i.diagnoses.filter((d) => d.stage === stage && d.role === "PRINCIPAL").length > 1) throw httpError(400, "Only one diagnosis can be the principal one");
      return withTenant(db, tenantId, async (tx) => {
        const p = await place(tx, req, kind, id, true);
        const now = await tx.diagnosis.findMany({ where: { ...p.where, endedAt: null } });
        if (now.some((d) => !i.basedOn.includes(d.id))) throw httpError(409, "Someone else has added a diagnosis since you opened this. Open it again.", { code: "CHANGED" });
        const left = [...now], added: { d: DiagnosisInput; position: number }[] = [];
        i.diagnoses.forEach((d, position) => { const k = left.findIndex((x) => same(x, d)); if (k < 0) added.push({ d, position }); else left.splice(k, 1); });
        if (!added.length && !left.length) return list(tx, p.where);
        await checkCodes(tx, added.map((a) => a.d));
        const say = (d: { code?: string | null; text: string }) => [d.code, d.text].filter(Boolean).join(" ");
        await throughLock(tx, req, p.admissionId, i.reason, `Diagnoses changed. Added: ${added.map((a) => say(a.d)).join("; ") || "none"}. Taken out: ${left.map(say).join("; ") || "none"}.`);
        if (left.length) await tx.diagnosis.updateMany({ where: { id: { in: left.map((d) => d.id) } }, data: { endedAt: new Date(), endedBy: me } });
        if (added.length) await tx.diagnosis.createMany({ data: added.map(({ d, position }) => ({ tenantId, branchId: p.branchId, patientId: p.patientId, ...p.link, ...d, position, recordedBy: me })) });
        await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "diagnosis.update", entity: kind === "visit" ? "appointment" : kind === "stay" ? "admission" : "er_visit", entityId: id, meta: { patientId: p.patientId, added: added.length, ended: left.length } } });
        await settle(tx, req, p.admissionId);
        return list(tx, p.where);
      });
    });
  }
  /** Coding a stay may be what someone was asked for. */
  const settle = async (tx: TenantTx, req: FastifyRequest, admissionId: string | null) => {
    if (!admissionId || !(await tx.recordFile.count({ where: { admissionId } }))) return;
    const f = await lockFile(tx, { admissionId }, req.access!.branchIds), s = (await fileStates(tx, f.tenantId, [f])).get(f.id)!;
    await settleDeficiencies(tx, f, s.items.filter((x) => x.state === "PRESENT").map((x) => x.key), staff(req).sub);
  };

  const procedures = (tx: TenantTx, admissionId: string) => tx.procedureDone.findMany({ where: { admissionId, endedAt: null }, select: { id: true, text: true, system: true, version: true, code: true, doneOn: true, surgeryId: true, recordedAt: true }, orderBy: { doneOn: "asc" } });
  app.get("/ipd/admissions/:id/procedures", { preHandler: staffGuard("clinical:read") }, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, async (tx) => { await place(tx, req, "stay", id, false); return procedures(tx, id); }); });
  app.put("/ipd/admissions/:id/procedures", { config: { care: "always" }, preHandler: staffGuard("clinical:write", "records:code") }, async (req) => {
    const { id } = idParam.parse(req.params), i = proceduresInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const p = await place(tx, req, "stay", id, true);
      const a = await tx.admission.findUniqueOrThrow({ where: { id }, select: { admittedAt: true, dischargedAt: true } });
      const day = (d: Date) => new Date(d.getTime() + 19_800_000).toISOString().slice(0, 10);
      for (const x of i.procedures) if (x.doneOn < day(a.admittedAt) || x.doneOn > day(a.dischargedAt ?? new Date())) throw httpError(400, `${x.text}: the date is outside the stay`);
      const ops = i.procedures.map((x) => x.surgeryId).filter((x): x is string => !!x);
      if (ops.length && (await tx.surgery.count({ where: { id: { in: ops }, admissionId: id } })) !== new Set(ops).size) throw httpError(404, "Surgery not found in this stay");
      const now = await tx.procedureDone.findMany({ where: { admissionId: id, endedAt: null } });
      if (now.some((d) => !i.basedOn.includes(d.id))) throw httpError(409, "Someone else has added a procedure since you opened this. Open it again.", { code: "CHANGED" });
      const left = [...now], added = i.procedures.filter((x) => { const k = left.findIndex((y) => y.text === x.text && y.code === (x.code ?? null) && y.system === (x.system ?? null) && y.doneOn.toISOString().slice(0, 10) === x.doneOn && y.surgeryId === (x.surgeryId ?? null)); if (k >= 0) left.splice(k, 1); return k < 0; });
      if (!added.length && !left.length) return procedures(tx, id);
      await checkCodes(tx, added);
      await throughLock(tx, req, id, i.reason, `Procedures changed. Added: ${added.map((x) => x.text).join("; ") || "none"}. Taken out: ${left.map((x) => x.text).join("; ") || "none"}.`);
      if (left.length) await tx.procedureDone.updateMany({ where: { id: { in: left.map((d) => d.id) } }, data: { endedAt: new Date(), endedBy: me } });
      if (added.length) await tx.procedureDone.createMany({ data: added.map((x) => ({ tenantId, branchId: p.branchId, patientId: p.patientId, admissionId: id, ...x, doneOn: new Date(`${x.doneOn}T00:00:00Z`), recordedBy: me })) });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "procedure.update", entity: "admission", entityId: id, meta: { added: added.length, ended: left.length } } });
      await settle(tx, req, id);
      return procedures(tx, id);
    });
  });
}
