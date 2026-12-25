import type { FastifyInstance, FastifyRequest } from "fastify";
import { headOf } from "../tax";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import {
  amendmentInput, birthInput, birthPatch, checklistMarkInput, deathInput, deathPatch, deficiencyInput, holdInput, MLC_NATURE, mlcInput, mlcPatch, movementInput, reasonInput, recordSettingsPatch, releaseDecisionInput, releaseRequestInput, ymdSchema,
} from "@hms/contracts";
import { nextSeq, withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { hasPermission, inScope, may, need } from "../authz";
import { istDateOf } from "../booking";
import { toCsv, type Cell } from "../exports";
import { featureGate } from "../gates";
import { dayRange, istYear, staff, staffGuard, todayIst } from "../guards";
import { putSetting } from "../imaging";
import { sheet } from "../imagingPdf";
import { inUse, noteView } from "../patients";
import { fileInclude, fileStates, getRecordSettings, lockFile, RECORDS_KEY, settleDeficiencies, type FileRow } from "../recordFile";
import { recordStatistics } from "../recordStats";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000, PAGE = 50;
const asDay = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00Z`) : d === null ? null : undefined);
const isDup = (e: unknown) => (e as { code?: string }).code === "P2002";
const range = z.object({ from: ymdSchema.optional(), to: ymdSchema.optional() });
/** The last 90 days when nothing was chosen. */
const between = (q: { from?: string; to?: string }) => ({ gte: dayRange(q.from ?? istDateOf(new Date(Date.now() - 90 * DAY))).from, lt: dayRange(q.to ?? todayIst()).to });
const FORMAL = "This is an extract from the hospital's own register, for its records and for reporting. It is not a certificate and not a form of the Registrar.";

/** The medical records department: case files after discharge, the registers, copies given out and the statistics. Gated as the "records" feature. */
export default async function recordsRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "records"));
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) => tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const names = async (ids: (string | null | undefined)[]) => { const m = new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName])); return (x: string | null | undefined) => (x ? m.get(x) ?? null : null); };
  const letterhead = (tenantId: string, branchId: string) => withTenant(db, tenantId, (tx) => headOf(tx, tenantId, branchId));
  const colleague = async (tenantId: string, id: string) => { if (!(await db.tenantMembership.count({ where: { tenantId, identityId: id } }))) throw httpError(404, "That person is not on the staff"); return id; };
  const brief = { select: { id: true, fullName: true, patientNo: true, gender: true, dateOfBirth: true, dobEstimated: true } } as const;

  // ── how this hospital keeps its records ──
  app.get("/records/settings", { preHandler: staffGuard("records:read", "clinical:read") }, async (req) => withTenant(db, staff(req).tid, (tx) => getRecordSettings(tx, staff(req).tid)));
  app.patch("/records/settings", { config: { care: "normal" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const input = recordSettingsPatch.parse(req.body), tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const before = await getRecordSettings(tx, tenantId), after = { ...before, ...input };
      await putSetting(tx, tenantId, RECORDS_KEY, after);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "records.settings", entity: "settings", meta: { before: { ...before }, after } as never } });
      return after;
    });
  });

  // ── case files ──
  const NOT_CODED: Prisma.RecordFileWhereInput = { admission: { diagnoses: { none: { endedAt: null, stage: "FINAL", role: "PRINCIPAL", code: { not: null } } } } };
  const line = (f: FileRow, s: Awaited<ReturnType<typeof fileStates>> extends Map<string, infer V> ? V : never, who: (x: string | null | undefined) => string | null, req: FastifyRequest) => ({
    id: f.id, patient: f.patient, admissionId: f.admissionId, admissionNo: f.admission.admissionNo, admittedAt: f.admission.admittedAt, dischargedAt: f.admission.dischargedAt, dischargeType: f.admission.dischargeType, doctorId: f.admission.doctorId, doctorName: who(f.admission.doctorId), ward: f.admission.stays.at(-1)?.wardName ?? null,
    missing: s.missing, coded: s.coded, receivedAt: f.receivedAt, location: f.location, heldBy: f.heldBy, dueBack: f.dueBack, lockedAt: f.lockedAt, holdReason: f.holdReason, holdAt: f.holdAt, keepUntil: s.keepUntil, openDeficiencies: f.deficiencies.filter((d) => !d.resolvedAt).length,
    // That a stay is medico-legal is itself kept to those who work with the register.
    medicoLegal: hasPermission(req, "records:mlc") ? s.mlc : null,
  });
  app.get("/records/files", { preHandler: staffGuard("records:read") }, async (req) => {
    const q = z.object({ view: z.enum(["open", "ready", "coding", "out", "locked", "retention", "all"]).default("open"), q: z.string().trim().max(60).optional(), page: z.coerce.number().int().min(0).max(1000).default(0) }).parse(req.query), tenantId = staff(req).tid;
    const { rows, states, more, counts } = await withTenant(db, tenantId, async (tx) => {
      const years = (await getRecordSettings(tx, tenantId)).retentionYears, scope = inScope(req);
      const past = years ? new Date(Date.UTC(new Date().getUTCFullYear() - years, new Date().getUTCMonth(), new Date().getUTCDate())) : new Date(0);
      const views: Record<typeof q.view, Prisma.RecordFileWhereInput> = { open: { lockedAt: null }, ready: { lockedAt: null }, coding: NOT_CODED, out: { heldBy: { not: null } }, locked: { lockedAt: { not: null } }, retention: { holdAt: null, admission: { dischargedAt: { lt: past } } }, all: {} };
      const where: Prisma.RecordFileWhereInput = { ...scope, AND: [views[q.view], ...(q.q ? [{ OR: [{ admission: { admissionNo: { contains: q.q, mode: "insensitive" as const } } }, { patient: { fullName: { contains: q.q, mode: "insensitive" as const } } }, { patient: { patientNo: { contains: q.q, mode: "insensitive" as const } } }, { location: { contains: q.q, mode: "insensitive" as const } }] }] : [])] };
      const orderBy = { admission: { dischargedAt: ["locked", "all"].includes(q.view) ? ("desc" as const) : ("asc" as const) } };
      const counts = { open: await tx.recordFile.count({ where: { ...scope, ...views.open } }), coding: await tx.recordFile.count({ where: { ...scope, ...views.coding } }), out: await tx.recordFile.count({ where: { ...scope, ...views.out } }), retention: years ? await tx.recordFile.count({ where: { ...scope, ...views.retention } }) : 0, deficiencies: await tx.recordDeficiency.count({ where: { resolvedAt: null, file: scope } }) };
      if (q.view === "ready") {
        // What is complete has to be worked out, so the oldest open files are looked through.
        const all = await tx.recordFile.findMany({ where, include: fileInclude, orderBy, take: 400 }), states = await fileStates(tx, tenantId, all);
        const rows = all.filter((f) => states.get(f.id)!.missing === 0);
        return { rows: rows.slice(q.page * PAGE, (q.page + 1) * PAGE), states, more: rows.length > (q.page + 1) * PAGE, counts };
      }
      const rows = await tx.recordFile.findMany({ where, include: fileInclude, orderBy: [orderBy, { id: "asc" }], skip: q.page * PAGE, take: PAGE + 1 });
      return { rows: rows.slice(0, PAGE), states: await fileStates(tx, tenantId, rows.slice(0, PAGE)), more: rows.length > PAGE, counts };
    });
    const who = await names(rows.map((r) => r.admission.doctorId));
    return { files: rows.map((f) => line(f, states.get(f.id)!, who, req)), more, counts };
  });

  const detail = async (req: FastifyRequest, id: string) => {
    const tenantId = staff(req).tid;
    const r = await withTenant(db, tenantId, async (tx) => {
      const f = await tx.recordFile.findFirst({ where: { id, ...inScope(req) }, include: fileInclude });
      if (!f) throw httpError(404, "Case file not found");
      await noteView(tx, req, "records.view", "record_file", id, { patientId: f.patientId });
      return { f, s: (await fileStates(tx, tenantId, [f])).get(id)!, moves: await tx.recordMovement.findMany({ where: { fileId: id }, orderBy: { movedAt: "desc" } }), late: await tx.recordAmendment.findMany({ where: { fileId: id }, orderBy: { createdAt: "asc" } }) };
    });
    const { f, s } = r, who = await names([f.admission.doctorId, f.lockedBy, f.holdBy, f.receivedBy, ...s.items.map((i) => i.markedBy), ...f.deficiencies.flatMap((d) => [d.doctorId, d.raisedBy, d.resolvedBy]), ...r.moves.map((m) => m.movedBy), ...r.late.map((a) => a.writtenBy), ...f.admission.surgeries.map((x) => x.surgeonId)]);
    const clinical = hasPermission(req, "clinical:read");
    return {
      ...line(f, s, who, req), lockedByName: who(f.lockedBy), holdByName: who(f.holdBy), summary: clinical ? f.admission.summary : null, reason: clinical ? f.admission.reason : null,
      surgeries: clinical ? f.admission.surgeries.filter((x) => x.status !== "CANCELLED").map((x) => ({ id: x.id, procedure: x.procedure, status: x.status, on: x.startedAt ?? x.scheduledStart, surgeonName: who(x.surgeonId) })) : [],
      items: s.items.filter((i) => i.key !== "mlc_papers" || hasPermission(req, "records:mlc")).map((i) => ({ ...i, markedByName: who(i.markedBy) })),
      deficiencies: f.deficiencies.map((d) => ({ id: d.id, itemKey: d.itemKey, label: d.label, doctorId: d.doctorId, doctorName: who(d.doctorId), dueAt: d.dueAt, reminders: d.reminders, remindedAt: d.remindedAt, raisedAt: d.raisedAt, resolvedAt: d.resolvedAt, resolvedByName: who(d.resolvedBy) })),
      movements: r.moves.map(({ tenantId: _t, ...m }) => ({ ...m, movedByName: who(m.movedBy) })), amendments: r.late.map(({ tenantId: _t, ...a }) => ({ ...a, writtenByName: who(a.writtenBy) })),
      may: { manage: may(req, "records:manage"), code: may(req, "records:code"), amend: may(req, "records:manage") || may(req, "clinical:write") },
    };
  };
  app.get("/records/files/:id", { preHandler: staffGuard("records:read") }, async (req) => detail(req, idParam.parse(req.params).id));
  /** One step on one file, alone, then the file as it is now. */
  const onFile = async (req: FastifyRequest, fn: (tx: TenantTx, f: FileRow, tenantId: string, me: string) => Promise<unknown>) => {
    const { id } = idParam.parse(req.params);
    await withTenant(db, staff(req).tid, async (tx) => fn(tx, await lockFile(tx, { id }, req.access!.branchIds), staff(req).tid, staff(req).sub));
    return hasPermission(req, "records:read") ? detail(req, id) : { saved: true };
  };
  const unlocked = (f: FileRow) => { if (f.lockedAt) throw httpError(409, "This case file is locked. Add a late entry instead.", { code: "LOCKED" }); };

  app.put("/records/files/:id/items", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const i = checklistMarkInput.parse(req.body);
    return onFile(req, async (tx, f, tenantId, me) => {
      unlocked(f);
      const item = (await fileStates(tx, tenantId, [f])).get(f.id)!.items.find((x) => x.key === i.itemKey);
      if (!item) throw httpError(404, "That line is not on this file's checklist");
      if (i.state === "PRESENT" && !item.mayTick && item.by !== "SYSTEM") throw httpError(409, `“${item.label}” is ticked by itself once it is done in the system`);
      await tx.recordFileItem.upsert({ where: { tenantId_fileId_itemKey: { tenantId, fileId: f.id, itemKey: i.itemKey } }, update: { state: i.state, note: i.note || null, markedBy: me, markedAt: new Date() }, create: { tenantId, fileId: f.id, itemKey: i.itemKey, state: i.state, note: i.note || null, markedBy: me } });
      await audit(tx, req, "records.checklist", "record_file", f.id, { item: i.itemKey, state: i.state, from: item.state });
      if (i.state !== "MISSING") await settleDeficiencies(tx, f, [i.itemKey], me);
    });
  });
  app.post("/records/files/:id/deficiencies", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const i = deficiencyInput.parse(req.body);
    await colleague(staff(req).tid, i.doctorId);
    return onFile(req, async (tx, f, tenantId, me) => {
      unlocked(f);
      const item = (await fileStates(tx, tenantId, [f])).get(f.id)!.items.find((x) => x.key === i.itemKey);
      if (!item) throw httpError(404, "That line is not on this file's checklist");
      if (item.state !== "MISSING") throw httpError(409, "That is already in the file");
      if (f.deficiencies.some((d) => !d.resolvedAt && d.itemKey === i.itemKey)) throw httpError(409, "Someone has already been asked for this. Send a reminder instead.");
      const dueAt = new Date(Date.now() + (await getRecordSettings(tx, tenantId)).deficiencyDays * DAY);
      const task = await tx.task.create({ data: { tenantId, branchId: f.branchId, patientId: f.patientId, title: `Case file ${f.admission.admissionNo}: ${item.label}`, details: "Medical records needs this to complete the file.", dueAt, assignedTo: i.doctorId, createdBy: me } });
      const d = await tx.recordDeficiency.create({ data: { tenantId, fileId: f.id, itemKey: i.itemKey, label: item.label, doctorId: i.doctorId, taskId: task.id, dueAt, raisedBy: me } });
      await audit(tx, req, "records.deficiency", "record_file", f.id, { deficiencyId: d.id, item: i.itemKey, doctorId: i.doctorId });
    });
  });
  app.get("/records/deficiencies", { preHandler: staffGuard("records:read") }, async (req) => {
    const p = z.object(pageParams).parse(req.query), where = { resolvedAt: null, file: inScope(req) };
    const { rows, open, late } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.recordDeficiency.findMany({ where, include: { file: { include: { patient: brief, admission: { select: { admissionNo: true, dischargedAt: true } } } } }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 500 }) }),
      // A page holds part of a doctor's list: how many are open and overdue is counted over all of them.
      open: p.page ? await tx.recordDeficiency.groupBy({ by: ["doctorId"], where, _count: { _all: true } }) : [],
      late: p.page ? await tx.recordDeficiency.groupBy({ by: ["doctorId"], where: { ...where, dueAt: { lt: new Date() } }, _count: { _all: true } }) : [],
    }));
    const who = await names(rows.map((r) => r.doctorId)), by = new Map<string, { doctorId: string; doctorName: string | null; overdue: number; items: object[] }>();
    for (const r of rows) {
      const g = by.get(r.doctorId) ?? { doctorId: r.doctorId, doctorName: who(r.doctorId), overdue: 0, items: [] };
      const overdue = r.dueAt < new Date();
      g.overdue += Number(overdue);
      g.items.push({ id: r.id, fileId: r.fileId, label: r.label, patient: r.file.patient, admissionNo: r.file.admission.admissionNo, dischargedAt: r.file.admission.dischargedAt, dueAt: r.dueAt, overdue, reminders: r.reminders, remindedAt: r.remindedAt });
      by.set(r.doctorId, g);
    }
    const groups = [...by.values()].sort((a, b) => b.overdue - a.overdue || b.items.length - a.items.length);
    if (!p.page) return groups;
    const count = (of: typeof open, id: string) => of.find((x) => x.doctorId === id)?._count._all ?? 0;
    return { rows: groups.map((g) => ({ ...g, open: count(open, g.doctorId), overdue: count(late, g.doctorId) })), total: open.reduce((s, x) => s + x._count._all, 0) };
  });
  const oneDeficiency = async (tx: TenantTx, req: FastifyRequest) => {
    const { id } = idParam.parse(req.params);
    await tx.$queryRaw`SELECT id FROM hms.record_deficiencies WHERE id = ${id}::uuid FOR UPDATE`;
    const d = await tx.recordDeficiency.findFirst({ where: { id, file: inScope(req) } });
    if (!d) throw httpError(404, "Not found");
    if (d.resolvedAt) throw httpError(409, "This is already settled");
    return d;
  };
  app.post("/records/deficiencies/:id/remind", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) =>
    withTenant(db, staff(req).tid, async (tx) => {
      const d = await oneDeficiency(tx, req);
      if (d.remindedAt && Date.now() - d.remindedAt.getTime() < DAY / 2) throw httpError(409, "A reminder went out less than 12 hours ago");
      // A task the doctor closed without the paper being there is opened again.
      if (d.taskId) await tx.task.updateMany({ where: { id: d.taskId }, data: { status: "OPEN", priority: "HIGH", completedAt: null, completedBy: null, details: `Reminder ${d.reminders + 1}. Medical records still needs this to complete the file.` } });
      await audit(tx, req, "records.remind", "record_file", d.fileId, { deficiencyId: d.id });
      return tx.recordDeficiency.update({ where: { id: d.id }, data: { reminders: d.reminders + 1, remindedAt: new Date() }, select: { id: true, reminders: true, remindedAt: true } });
    }));
  app.post("/records/deficiencies/:id/withdraw", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { reason } = reasonInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const d = await oneDeficiency(tx, req);
      if (d.taskId) await tx.task.updateMany({ where: { id: d.taskId, status: "OPEN" }, data: { status: "CANCELLED" } });
      await audit(tx, req, "records.deficiency_withdrawn", "record_file", d.fileId, { deficiencyId: d.id, reason });
      await tx.recordDeficiency.update({ where: { id: d.id }, data: { resolvedAt: new Date(), resolvedBy: staff(req).sub } });
      return { id: d.id, withdrawn: true };
    });
  });

  app.post("/records/files/:id/move", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const i = movementInput.parse(req.body);
    return onFile(req, async (tx, f, tenantId, me) => {
      const place = "location" in i ? i.location || null : null;
      if (i.kind === "RECEIVED" && f.receivedAt) throw httpError(409, "This file has already been received");
      if (i.kind !== "RECEIVED" && !f.receivedAt) throw httpError(409, "Mark the paper file as received first");
      if (i.kind === "ISSUED" && f.heldBy) throw httpError(409, `The file is with ${f.heldBy}. Take it back first.`);
      if (i.kind === "ISSUED" && i.dueBack && i.dueBack < todayIst()) throw httpError(400, "The date to bring it back has passed");
      if (i.kind === "RETURNED" && !f.heldBy) throw httpError(409, "This file has not been given out");
      if (i.kind === "SHELVED" && f.heldBy) throw httpError(409, "The file is given out. Mark it as returned.");
      await tx.recordMovement.create({ data: { tenantId, fileId: f.id, kind: i.kind, location: place, movedBy: me, ...(i.kind === "ISSUED" ? { toWhom: i.toWhom, purpose: i.purpose, dueBack: asDay(i.dueBack) } : i.kind === "RETURNED" ? { toWhom: f.heldBy } : {}) } });
      await tx.recordFile.update({ where: { id: f.id }, data: { ...(i.kind === "RECEIVED" ? { receivedAt: new Date(), receivedBy: me } : {}), ...(place ? { location: place } : {}), ...(i.kind === "ISSUED" ? { heldBy: i.toWhom, dueBack: asDay(i.dueBack) ?? null } : i.kind === "RETURNED" ? { heldBy: null, dueBack: null } : {}) } });
      await audit(tx, req, "records.move", "record_file", f.id, { kind: i.kind });
    });
  });
  // There is no way back: what comes after is a late entry with its author, time and reason.
  app.post("/records/files/:id/lock", { config: { care: "continue" }, preHandler: staffGuard("records:manage") }, async (req) =>
    onFile(req, async (tx, f, tenantId, me) => {
      if (f.lockedAt) throw httpError(409, "This case file is already locked");
      const missing = (await fileStates(tx, tenantId, [f])).get(f.id)!.items.filter((i) => i.state === "MISSING");
      if (missing.length) throw httpError(409, `Not complete yet. Missing: ${missing.map((m) => m.label).join("; ")}.`, { code: "INCOMPLETE" });
      await tx.recordFile.update({ where: { id: f.id }, data: { lockedAt: new Date(), lockedBy: me } });
      await audit(tx, req, "records.lock", "record_file", f.id);
    }));
  app.post("/records/files/:id/amend", { config: { care: "always" }, preHandler: staffGuard("records:manage", "clinical:write") }, async (req) => {
    const i = amendmentInput.parse(req.body);
    return onFile(req, async (tx, f, tenantId, me) => {
      if (!f.lockedAt) throw httpError(409, "This file is not locked yet. Write in the record itself.");
      await tx.recordAmendment.create({ data: { tenantId, fileId: f.id, text: i.text, reason: i.reason, writtenBy: me } });
      await audit(tx, req, "records.amend", "record_file", f.id, { reason: i.reason });
    });
  });
  app.post("/records/files/:id/hold", { config: { care: "always" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { reason } = holdInput.parse(req.body);
    return onFile(req, async (tx, f, _t, me) => {
      if (f.holdAt) throw httpError(409, "This file is already held");
      await tx.recordFile.update({ where: { id: f.id }, data: { holdReason: reason, holdAt: new Date(), holdBy: me } });
      await audit(tx, req, "records.hold", "record_file", f.id, { reason });
    });
  });
  app.post("/records/files/:id/unhold", { config: { care: "normal" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { reason } = reasonInput.parse(req.body);
    return onFile(req, async (tx, f) => {
      if (!f.holdAt) throw httpError(409, "This file is not held");
      await tx.recordFile.update({ where: { id: f.id }, data: { holdReason: null, holdAt: null, holdBy: null } });
      await audit(tx, req, "records.unhold", "record_file", f.id, { reason, was: f.holdReason });
    });
  });

  // ── registers: what was written stays readable after a correction ──
  type Entry = { mlcId: string } | { birthId: string } | { deathId: string };
  /** Works out what a correction changes and keeps the old wording. Nothing changed is an answer, not a new line in the history. */
  const correct = async (tx: TenantTx, req: FastifyRequest, entry: Entry, before: object, data: Record<string, unknown>, reason: string) => {
    const old = before as Record<string, unknown>, flat = (v: unknown) => (v instanceof Date ? v.toISOString() : v ?? null);
    const changed = Object.keys(data).filter((k) => data[k] !== undefined && flat(data[k]) !== flat(old[k]));
    if (!changed.length) throw httpError(400, "Nothing was changed");
    const pick = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, flat(o[k])]));
    await tx.registerChange.create({ data: { tenantId: staff(req).tid, ...entry, before: pick(old) as never, after: pick(data) as never, reason, changedBy: staff(req).sub } });
    return changed;
  };
  const changesOf = async (tx: TenantTx, entry: Entry) => { const rows = await tx.registerChange.findMany({ where: entry, orderBy: { changedAt: "asc" } }), who = await names(rows.map((r) => r.changedBy)); return rows.map((r) => ({ id: r.id, before: r.before, after: r.after, reason: r.reason, changedAt: r.changedAt, changedByName: who(r.changedBy) })); };
  const pastOnly = (d: Date | null | undefined, what: string) => { if (d && d.getTime() > Date.now() + 5 * 60_000) throw httpError(400, `${what} cannot be in the future`); };
  /** Reads a register entry for changing it, so two corrections go one after the other. */
  const forUpdate = async (tx: TenantTx, table: "mlc_cases" | "birth_register" | "death_register", id: string) => { await tx.$queryRawUnsafe(`SELECT id FROM hms.${table} WHERE id = $1::uuid FOR UPDATE`, id); };
  const mayPrint = (reply: import("fastify").FastifyReply, name: string, pdf: Buffer) => reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("cache-control", "private, no-store").send(pdf);

  // ── medico-legal cases ──
  const mlcInclude = { patient: brief, admission: { select: { admissionNo: true } }, erVisit: { select: { arrivalNo: true } } } as const;
  app.get("/records/mlc", { preHandler: staffGuard("records:mlc") }, async (req) => {
    const q = range.extend({ q: z.string().trim().max(60).optional(), pending: z.enum(["true"]).optional(), ...pageParams }).parse(req.query);
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => {
      await noteView(tx, req, "mlc.list", "mlc_register", staff(req).tid);
      const has = { contains: q.q ?? "", mode: "insensitive" as const };
      const where: Prisma.MlcCaseWhereInput = { ...inScope(req), ...(q.pending ? { intimatedAt: null } : { createdAt: between(q) }), ...(q.q ? { OR: [{ mlcNo: has }, { patientLabel: has }, { policeRef: has }, { patient: { fullName: has } }, { patient: { patientNo: has } }] } : {}) };
      return { rows: await tx.mlcCase.findMany({ where, include: mlcInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 300 }) }), total: q.page ? await tx.mlcCase.count({ where }) : 0 };
    });
    const who = await names(rows.map((r) => r.examinedBy));
    const list = rows.map((r) => ({ id: r.id, mlcNo: r.mlcNo, patient: r.patient, patientLabel: r.patientLabel, nature: r.nature, examinedAt: r.examinedAt, examinedByName: who(r.examinedBy), admissionNo: r.admission?.admissionNo ?? null, arrivalNo: r.erVisit?.arrivalNo ?? null, policeStation: r.policeStation, intimatedAt: r.intimatedAt, policeRef: r.policeRef, createdAt: r.createdAt }));
    return q.page ? { rows: list, total } : list;
  });
  const mlcDetail = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const r = await tx.mlcCase.findFirst({ where: { id, ...inScope(req) }, include: { ...mlcInclude, branch: { select: { name: true, address: true, phone: true } } } });
    if (!r) throw httpError(404, "Medico-legal case not found");
    await noteView(tx, req, "mlc.view", "mlc_case", id);
    const who = await names([r.examinedBy, r.createdBy]);
    const { tenantId: _t, ...rest } = r;
    return { ...rest, examinedByName: who(r.examinedBy), createdByName: who(r.createdBy), changes: await changesOf(tx, { mlcId: id }) };
  };
  app.get("/records/mlc/:id", { preHandler: staffGuard("records:mlc") }, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, (tx) => mlcDetail(tx, req, id)); });
  app.post("/records/mlc", { config: { care: "always" }, preHandler: staffGuard("records:mlc") }, async (req, reply) => {
    const i = mlcInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    pastOnly(i.examinedAt, "The time of examination"); pastOnly(i.intimatedAt, "The time the police were told");
    if (i.intimatedAt && !i.policeStation) throw httpError(400, "Say which police station was told");
    const examinedBy = await colleague(tenantId, i.examinedBy ?? me);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const { patientId: given, admissionId, erVisitId, ...facts } = i;
      let patientId = given ?? null, label = "", branchId = req.access!.branchId;
      if (erVisitId) { const v = await tx.erVisit.findFirst({ where: { id: erVisitId, ...inScope(req) } }); if (!v) throw httpError(404, "Emergency visit not found"); if (patientId && v.patientId && v.patientId !== patientId) throw httpError(409, "That visit belongs to someone else"); patientId ??= v.patientId; label = v.patientLabel; branchId = v.branchId; }
      if (admissionId) { const a = await tx.admission.findFirst({ where: { id: admissionId, ...inScope(req) } }); if (!a) throw httpError(404, "Admission not found"); if (patientId && a.patientId !== patientId) throw httpError(409, "That stay belongs to someone else"); patientId = a.patientId; branchId = a.branchId; }
      if (patientId) { const p = await tx.patient.findFirst({ where: { id: patientId, ...inUse } }); if (!p) throw httpError(404, "Patient not found"); label = p.fullName; }
      const year = istYear();
      const row = await tx.mlcCase.create({ data: { tenantId, branchId, mlcNo: `MLC-${year}-${String(await nextSeq(tx, tenantId, `mlc:${year}`)).padStart(4, "0")}`, patientId, patientLabel: label, admissionId, erVisitId, ...facts, examinedBy, createdBy: me } }).catch((e) => { throw isDup(e) ? httpError(409, "This visit is already in the medico-legal register") : e; });
      await audit(tx, req, "mlc.create", "mlc_case", row.id, { mlcNo: row.mlcNo });
      return mlcDetail(tx, req, row.id);
    }));
  });
  app.patch("/records/mlc/:id", { config: { care: "always" }, preHandler: staffGuard("records:mlc") }, async (req) => {
    const { id } = idParam.parse(req.params), { reason, ...data } = mlcPatch.parse(req.body);
    pastOnly(data.intimatedAt, "The time the police were told");
    return withTenant(db, staff(req).tid, async (tx) => {
      await forUpdate(tx, "mlc_cases", id);
      const before = await tx.mlcCase.findFirst({ where: { id, ...inScope(req) } });
      if (!before) throw httpError(404, "Medico-legal case not found");
      if ((data.intimatedAt ?? before.intimatedAt) && !(data.policeStation ?? before.policeStation)) throw httpError(400, "Say which police station was told");
      const changed = await correct(tx, req, { mlcId: id }, before, data, reason);
      await tx.mlcCase.update({ where: { id }, data });
      await audit(tx, req, "mlc.update", "mlc_case", id, { mlcNo: before.mlcNo, changed });
      return mlcDetail(tx, req, id);
    });
  });
  const when = (d: Date | null | undefined) => (d ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "-");
  const dayOf = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
  const person = (p: { fullName: string; patientNo: string } | null, or = "Not identified") => (p ? `${p.fullName} (${p.patientNo})` : or);
  const corrected = (s: import("../imagingPdf").Sheet, changes: { changedAt: Date; changedByName: string | null; reason: string }[]) => { for (const c of changes) s.small(`Corrected on ${when(c.changedAt)} by ${c.changedByName ?? "not recorded"}. Reason: ${c.reason}`, "#991b1b"); };
  app.get("/records/mlc/:id/extract.pdf", { preHandler: staffGuard("records:mlc") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, async (tx) => { const r = await mlcDetail(tx, req, id); await audit(tx, req, "mlc.print", "mlc_case", id, { mlcNo: r.mlcNo }); return r; });
    return mayPrint(reply, r.mlcNo, await sheet({ hospital: await letterhead(staff(req).tid, r.branchId), title: "Medico-legal register", number: `${r.mlcNo}  ·  printed ${when(new Date())}`, footer: "Extract from the medico-legal register. Confidential." }, (s) => {
      s.band("Extract for the hospital's own use", "Confidential. Not the wound certificate, post-mortem request or any other form prescribed by the police or a court.", "amber");
      s.facts([["Person", r.patient ? person(r.patient) : r.patientLabel], ["Nature of the case", MLC_NATURE[r.nature as keyof typeof MLC_NATURE]], ["Examined", when(r.examinedAt)], ["Examined by", r.examinedByName ?? "-"], ["Brought by", r.broughtBy ?? "-"], ["Emergency visit / admission", [r.erVisit?.arrivalNo, r.admission?.admissionNo].filter(Boolean).join(", ") || "-"], ["Marks of identification", r.marks ?? "-"], ["", ""]]);
      s.line(); s.block("What is said to have happened", r.history); s.block("Injuries and findings", r.injuries); s.line();
      s.facts([["Police station told", r.policeStation ?? "Not recorded"], ["Told on", when(r.intimatedAt)], ["How", r.intimationMode ?? "-"], ["Officer", r.policeOfficer ?? "-"], ["Police reference", r.policeRef ?? "-"], ["Entered by", `${r.createdByName ?? "-"}, ${when(r.createdAt)}`]]);
      corrected(s, r.changes);
      s.sign("Date and seal", r.examinedByName ?? "Doctor", "Signature");
    }));
  });

  // ── births ──
  const births = ["records:read", "clinical:read"] as const, keep = ["records:manage", "clinical:write"] as const;
  const birthInclude = { mother: brief, baby: brief, admission: { select: { admissionNo: true } }, branch: { select: { name: true, address: true, phone: true } } } as const;
  const checkBirth = async (tx: TenantTx, req: FastifyRequest, b: { motherId: string; babyId?: string | null; bornAt: Date; admissionId?: string | null; reportedOn?: string | null }) => {
    pastOnly(b.bornAt, "The time of birth");
    if (b.reportedOn && (b.reportedOn > todayIst() || b.reportedOn < istDateOf(b.bornAt))) throw httpError(400, "The date it was reported must be between the birth and today");
    const m = await tx.patient.findFirst({ where: { id: b.motherId, ...inUse } });
    if (!m) throw httpError(404, "Mother not found");
    if (m.gender === "MALE") throw httpError(400, "The mother's record says male. Choose the right patient.");
    if (b.babyId) {
      const c = await tx.patient.findFirst({ where: { id: b.babyId, ...inUse } });
      if (!c || c.id === m.id) throw httpError(404, "Baby's record not found");
      if (c.dateOfBirth && !c.dobEstimated && c.dateOfBirth.toISOString().slice(0, 10) !== istDateOf(b.bornAt)) throw httpError(409, "The baby's record has another date of birth");
    }
    if (b.admissionId && !(await tx.admission.count({ where: { id: b.admissionId, patientId: b.motherId, ...inScope(req) } }))) throw httpError(404, "That stay is not the mother's");
  };
  app.get("/records/births", { preHandler: staffGuard(...births) }, async (req) => {
    const q = range.extend(pageParams).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where = { ...inScope(req), bornAt: between(q) };
      const rows = (await tx.birthEntry.findMany({ where, include: birthInclude, orderBy: [{ bornAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 500 }) })).map(({ tenantId: _t, branch: _b, ...r }) => r);
      return q.page ? { rows, total: await tx.birthEntry.count({ where }) } : rows;
    });
  });
  const birthDetail = async (tx: TenantTx, req: FastifyRequest, id: string) => { const r = await tx.birthEntry.findFirst({ where: { id, ...inScope(req) }, include: birthInclude }); if (!r) throw httpError(404, "Entry not found"); const { tenantId: _t, ...rest } = r; return { ...rest, changes: await changesOf(tx, { birthId: id }) }; };
  app.get("/records/births/:id", { preHandler: staffGuard(...births) }, async (req) => withTenant(db, staff(req).tid, (tx) => birthDetail(tx, req, idParam.parse(req.params).id)));
  app.post("/records/births", { config: { care: "always" }, preHandler: staffGuard(...keep) }, async (req, reply) => {
    const i = birthInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      await checkBirth(tx, req, i);
      const year = Number(istDateOf(i.bornAt).slice(0, 4));
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`birth:${i.motherId}`}, 0))`;
      // The same baby entered twice, by the ward and by the records desk.
      if (await tx.birthEntry.count({ where: { OR: [...(i.babyId ? [{ babyId: i.babyId }] : []), { motherId: i.motherId, birthOrder: i.birthOrder, bornAt: { gte: new Date(i.bornAt.getTime() - 2 * DAY), lte: new Date(i.bornAt.getTime() + 2 * DAY) } }] } })) throw httpError(409, "This birth is already in the register. For twins, enter the second baby as number 2.");
      const row = await tx.birthEntry.create({ data: { tenantId, branchId: req.access!.branchId, registerNo: `BR-${year}-${String(await nextSeq(tx, tenantId, `birth:${year}`)).padStart(4, "0")}`, ...i, reportedOn: asDay(i.reportedOn), createdBy: me } });
      await audit(tx, req, "births.create", "birth_entry", row.id, { registerNo: row.registerNo });
      return birthDetail(tx, req, row.id);
    }));
  });
  app.patch("/records/births/:id", { config: { care: "always" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { id } = idParam.parse(req.params), { reason, reportedOn, ...rest } = birthPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      await forUpdate(tx, "birth_register", id);
      const before = await tx.birthEntry.findFirst({ where: { id, ...inScope(req) } });
      if (!before) throw httpError(404, "Entry not found");
      const data = { ...rest, reportedOn: asDay(reportedOn) };
      await checkBirth(tx, req, { ...before, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)), motherId: before.motherId, bornAt: rest.bornAt ?? before.bornAt, admissionId: null, reportedOn: reportedOn === undefined ? before.reportedOn?.toISOString().slice(0, 10) : reportedOn });
      const changed = await correct(tx, req, { birthId: id }, before, data, reason);
      await tx.birthEntry.update({ where: { id }, data });
      await audit(tx, req, "births.update", "birth_entry", id, { registerNo: before.registerNo, changed });
      return birthDetail(tx, req, id);
    });
  });
  app.get("/records/births/:id/extract.pdf", { preHandler: staffGuard("records:read") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, async (tx) => { const r = await birthDetail(tx, req, id); await audit(tx, req, "births.print", "birth_entry", id, { registerNo: r.registerNo }); return r; });
    const SEX = { FEMALE: "Female", MALE: "Male", OTHER: "Other", UNDETERMINED: "Not determined" } as Record<string, string>;
    return mayPrint(reply, r.registerNo, await sheet({ hospital: await letterhead(staff(req).tid, r.branchId), title: "Birth register", number: `${r.registerNo}  ·  printed ${when(new Date())}`, footer: "Extract from the birth register. Not a certificate." }, (s) => {
      s.band("Not a birth certificate", FORMAL, "amber");
      s.facts([["Born on", when(r.bornAt)], ["Sex", SEX[r.sex] ?? r.sex], ["Mother", person(r.mother)], ["Father", r.fatherName ?? "-"], ["Outcome", r.outcome === "LIVE" ? "Live birth" : "Still birth"], ["Baby's record", person(r.baby, "-")], ["Weight", r.weightGrams ? `${r.weightGrams} g` : "-"], ["Weeks of pregnancy", r.gestationWeeks ? String(r.gestationWeeks) : "-"], ["Delivery", { NORMAL: "Normal", ASSISTED: "Assisted", CAESAREAN: "Caesarean" }[r.deliveryMode] ?? "-"], ["Number in this delivery", String(r.birthOrder)], ["Attended by", r.attendedBy], ["Admission", r.admission?.admissionNo ?? "-"], ["Reported to the Registrar on", dayOf(r.reportedOn)], ["Registrar's number", r.registrarRef ?? "-"]]);
      corrected(s, r.changes); s.sign("Date and seal", "Medical officer in charge", "Name and signature");
    }));
  });

  // ── deaths ──
  const deathInclude = { patient: brief, admission: { select: { admissionNo: true } }, erVisit: { select: { arrivalNo: true } }, branch: { select: { name: true, address: true, phone: true } } } as const;
  const checkDeath = (d: { diedAt: Date; bodyGivenAt?: Date | null; reportedOn?: string | null }) => {
    pastOnly(d.diedAt, "The time of death"); pastOnly(d.bodyGivenAt, "The time the body was handed over");
    if (d.bodyGivenAt && d.bodyGivenAt < d.diedAt) throw httpError(400, "The body cannot be handed over before the death");
    if (d.reportedOn && (d.reportedOn > todayIst() || d.reportedOn < istDateOf(d.diedAt))) throw httpError(400, "The date it was reported must be between the death and today");
  };
  app.get("/records/deaths", { preHandler: staffGuard(...births) }, async (req) => {
    const q = range.extend(pageParams).parse(req.query);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where = { ...inScope(req), diedAt: between(q) };
      const rows = await tx.deathEntry.findMany({ where, include: deathInclude, orderBy: [{ diedAt: "desc" }, { id: "desc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 500 }) }), who = await names(rows.map((r) => r.certifiedBy));
      // Stays and emergency visits that ended in a death, with nothing in the register.
      const stays = await tx.admission.findMany({ where: { ...inScope(req), dischargeType: "DEATH", dischargedAt: between(q), patient: { deaths: { none: {} } } }, select: { id: true, admissionNo: true, dischargedAt: true, patient: brief }, orderBy: { dischargedAt: "desc" }, take: 100 });
      const er = await tx.erVisit.findMany({ where: { ...inScope(req), status: "DEATH", closedAt: between(q), OR: [{ patientId: null }, { patient: { deaths: { none: {} } } }] }, select: { id: true, arrivalNo: true, closedAt: true, patientLabel: true, patient: brief }, orderBy: { closedAt: "desc" }, take: 100 });
      const entries = rows.map(({ tenantId: _t, branch: _b, ...r }) => ({ ...r, certifiedByName: who(r.certifiedBy) }));
      return { ...(q.page ? { rows: entries, total: await tx.deathEntry.count({ where }) } : { entries }), missing: [...stays.map((a) => ({ admissionId: a.id, erVisitId: null, ref: a.admissionNo, at: a.dischargedAt, patient: a.patient as typeof a.patient | null, label: a.patient.fullName })), ...er.map((v) => ({ admissionId: null, erVisitId: v.id, ref: v.arrivalNo, at: v.closedAt, patient: v.patient, label: v.patientLabel }))] };
    });
  });
  const deathDetail = async (tx: TenantTx, req: FastifyRequest, id: string) => { const r = await tx.deathEntry.findFirst({ where: { id, ...inScope(req) }, include: deathInclude }); if (!r) throw httpError(404, "Entry not found"); const { tenantId: _t, ...rest } = r; return { ...rest, certifiedByName: (await names([r.certifiedBy]))(r.certifiedBy), changes: await changesOf(tx, { deathId: id }) }; };
  app.get("/records/deaths/:id", { preHandler: staffGuard(...births) }, async (req) => withTenant(db, staff(req).tid, (tx) => deathDetail(tx, req, idParam.parse(req.params).id)));
  app.post("/records/deaths", { config: { care: "always" }, preHandler: staffGuard(...keep) }, async (req, reply) => {
    const i = deathInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    checkDeath(i);
    // The cause of death is a doctor's statement. A records clerk may enter it, but has to say whose it is.
    if (!i.certifiedBy && !hasPermission(req, "clinical:write")) throw httpError(400, "Choose the doctor who certified the cause of death");
    const certifiedBy = await colleague(tenantId, i.certifiedBy ?? me);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: i.patientId, ...inUse } });
      if (!p) throw httpError(404, "Patient not found");
      let branchId = req.access!.branchId;
      if (i.admissionId) { const a = await tx.admission.findFirst({ where: { id: i.admissionId, patientId: i.patientId, ...inScope(req) } }); if (!a) throw httpError(404, "That stay is not this patient's"); if (i.diedAt < a.admittedAt) throw httpError(400, "The death cannot be before the admission"); branchId = a.branchId; }
      if (i.erVisitId) { const v = await tx.erVisit.findFirst({ where: { id: i.erVisitId, patientId: i.patientId, ...inScope(req) } }); if (!v) throw httpError(404, "That emergency visit is not this patient's"); branchId = v.branchId; }
      const year = Number(istDateOf(i.diedAt).slice(0, 4));
      const row = await tx.deathEntry.create({ data: { tenantId, branchId, registerNo: `DR-${year}-${String(await nextSeq(tx, tenantId, `death:${year}`)).padStart(4, "0")}`, ...i, certifiedBy, reportedOn: asDay(i.reportedOn), createdBy: me } }).catch((e) => { throw isDup(e) ? httpError(409, "This patient's death is already in the register") : e; });
      await audit(tx, req, "deaths.create", "death_entry", row.id, { registerNo: row.registerNo });
      if (i.admissionId && (await tx.recordFile.count({ where: { admissionId: i.admissionId } }))) { const f = await lockFile(tx, { admissionId: i.admissionId }, req.access!.branchIds); await settleDeficiencies(tx, f, (await fileStates(tx, tenantId, [f])).get(f.id)!.items.filter((x) => x.auto === "DEATH_ENTERED").map((x) => x.key), me); }
      return deathDetail(tx, req, row.id);
    }));
  });
  app.patch("/records/deaths/:id", { config: { care: "always" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { id } = idParam.parse(req.params), { reason, reportedOn, ...rest } = deathPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      await forUpdate(tx, "death_register", id);
      const before = await tx.deathEntry.findFirst({ where: { id, ...inScope(req) } });
      if (!before) throw httpError(404, "Entry not found");
      const data = { ...rest, reportedOn: asDay(reportedOn) };
      checkDeath({ diedAt: rest.diedAt ?? before.diedAt, bodyGivenAt: rest.bodyGivenAt === undefined ? before.bodyGivenAt : rest.bodyGivenAt, reportedOn: reportedOn === undefined ? before.reportedOn?.toISOString().slice(0, 10) : reportedOn });
      const changed = await correct(tx, req, { deathId: id }, before, data, reason);
      await tx.deathEntry.update({ where: { id }, data });
      await audit(tx, req, "deaths.update", "death_entry", id, { registerNo: before.registerNo, changed });
      return deathDetail(tx, req, id);
    });
  });
  app.get("/records/deaths/:id/extract.pdf", { preHandler: staffGuard("records:read") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await withTenant(db, staff(req).tid, async (tx) => { const r = await deathDetail(tx, req, id); await audit(tx, req, "deaths.print", "death_entry", id, { registerNo: r.registerNo }); return r; });
    return mayPrint(reply, r.registerNo, await sheet({ hospital: await letterhead(staff(req).tid, r.branchId), title: "Death register", number: `${r.registerNo}  ·  printed ${when(new Date())}`, footer: "Extract from the death register. Not a certificate." }, (s) => {
      s.band("Not a death certificate or a medical certificate of cause of death", FORMAL, "amber");
      s.facts([["Name", person(r.patient)], ["Sex", r.patient.gender ? r.patient.gender[0] + r.patient.gender.slice(1).toLowerCase() : "-"], ["Date of birth", `${dayOf(r.patient.dateOfBirth)}${r.patient.dobEstimated ? " (estimated)" : ""}`], ["Died on", when(r.diedAt)], ["Manner of death", { NATURAL: "Natural", ACCIDENT: "Accident", SUICIDE: "Suicide", HOMICIDE: "Homicide", PENDING: "Pending investigation" }[r.manner] ?? "-"], ["Emergency visit / admission", [r.erVisit?.arrivalNo, r.admission?.admissionNo].filter(Boolean).join(", ") || "-"]]);
      s.line(); s.block("Immediate cause", r.immediateCause); s.block("Due to", r.antecedentCause); s.block("Underlying cause", r.underlyingCause); s.block("Other conditions", r.otherConditions); s.line();
      s.facts([["Cause certified by", r.certifiedByName ?? "-"], ["Body handed to", r.bodyGivenTo ?? "-"], ["Handed over on", when(r.bodyGivenAt)], ["Reported to the Registrar on", dayOf(r.reportedOn)], ["Registrar's number", r.registrarRef ?? "-"], ["", ""]]);
      corrected(s, r.changes); s.sign("Date and seal", "Medical officer in charge", "Name and signature");
    }));
  });

  // ── copies given out ──
  const releaseView = async (rows: Prisma.RecordReleaseGetPayload<{ include: { patient: typeof brief; admission: { select: { admissionNo: true } } } }>[]) => { const who = await names(rows.flatMap((r) => [r.takenBy, r.decidedBy])); return rows.map(({ tenantId: _t, ...r }) => ({ ...r, overdue: r.status === "REQUESTED" && r.dueAt < new Date(), takenByName: who(r.takenBy), decidedByName: who(r.decidedBy) })); };
  const releaseInclude = { patient: brief, admission: { select: { admissionNo: true } } } as const;
  app.get("/records/releases", { preHandler: staffGuard("records:read") }, async (req) => {
    const q = range.extend({ status: z.enum(["REQUESTED", "RELEASED", "REFUSED"]).optional(), ...pageParams }).parse(req.query);
    const where = { ...inScope(req), ...(hasPermission(req, "records:mlc") ? {} : { medicoLegal: false }), ...(q.status === "REQUESTED" ? { status: "REQUESTED" } : { requestedAt: between(q), ...(q.status ? { status: q.status } : {}) }) };
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => ({ rows: await tx.recordRelease.findMany({ where, include: releaseInclude, orderBy: [q.status === "REQUESTED" ? { dueAt: "asc" } : { requestedAt: "desc" }, { id: "asc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 300 }) }), total: q.page ? await tx.recordRelease.count({ where }) : 0 }));
    return q.page ? { rows: await releaseView(rows), total } : releaseView(rows);
  });
  app.post("/records/releases", { config: { care: "always" }, preHandler: staffGuard("records:manage") }, async (req, reply) => {
    const i = releaseRequestInput.parse(req.body), { tid: tenantId, sub: me } = staff(req);
    const [row] = await releaseView([await withTenant(db, tenantId, async (tx) => {
      if (!(await tx.patient.count({ where: { id: i.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      if (i.admissionId && !(await tx.admission.count({ where: { id: i.admissionId, patientId: i.patientId, ...inScope(req) } }))) throw httpError(404, "That stay is not this patient's");
      const medicoLegal = (await tx.mlcCase.count({ where: i.admissionId ? { OR: [{ admissionId: i.admissionId }, { erVisit: { admissionId: i.admissionId } }] } : { patientId: i.patientId } })) > 0, year = istYear(), now = Date.now();
      // Regulation 1.3.2 of the Indian Medical Council (Professional Conduct, Etiquette and Ethics) Regulations, 2002: records are issued within 72 hours of the request.
      // https://nmc.org.in/page/rules-regulations-rules-regulations-of-erstwhile-mci-code-of-medical-ethics-regulations-2002
      const r = await tx.recordRelease.create({ data: { tenantId, branchId: req.access!.branchId, requestNo: `REL-${year}-${String(await nextSeq(tx, tenantId, `release:${year}`)).padStart(4, "0")}`, ...i, relation: i.relation || null, authorityRef: i.authorityRef || null, idProof: i.idProof || null, medicoLegal, requestedAt: new Date(now), dueAt: new Date(now + 72 * 3_600_000), takenBy: me }, include: releaseInclude });
      await audit(tx, req, "records.release_request", "record_release", r.id, { requestNo: r.requestNo, authority: r.authority });
      return r;
    })]);
    // Someone without the medico-legal register learns only that another person has to decide.
    return reply.code(201).send(row);
  });
  app.post("/records/releases/:id/decide", { config: { care: "always" }, preHandler: staffGuard("records:manage") }, async (req) => {
    const { id } = idParam.parse(req.params), i = releaseDecisionInput.parse(req.body), me = staff(req).sub;
    return (await releaseView([await withTenant(db, staff(req).tid, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.record_releases WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.recordRelease.findFirst({ where: { id, ...inScope(req) } });
      if (!r) throw httpError(404, "Request not found");
      if (r.status !== "REQUESTED") throw httpError(409, "This request has already been settled");
      if (r.medicoLegal) await need(req, "records:mlc");
      const { decision, ...facts } = i;
      await audit(tx, req, decision === "RELEASED" ? "records.release" : "records.release_refused", "record_release", id, { requestNo: r.requestNo, patientId: r.patientId });
      return tx.recordRelease.update({ where: { id }, data: { status: decision, ...facts, decidedBy: me, decidedAt: new Date() }, include: releaseInclude });
    })]))[0];
  });

  // ── statistics ──
  const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-04");
  const statsQuery = z.object({ from: month.default(() => todayIst().slice(0, 7)), to: month.default(() => todayIst().slice(0, 7)) }).refine((q) => q.from <= q.to, "The first month comes after the last").refine((q) => (Number(q.to.slice(0, 4)) - Number(q.from.slice(0, 4))) * 12 + Number(q.to.slice(5)) - Number(q.from.slice(5)) < 24, "Choose at most 24 months");
  app.get("/records/statistics", { config: { care: "commercial" }, preHandler: staffGuard("records:read") }, async (req) => { const q = statsQuery.parse(req.query); return withTenant(db, staff(req).tid, (tx) => recordStatistics(tx, req.access!.branchIds, q.from, q.to)); });
  app.get("/records/statistics.csv", { config: { care: "commercial" }, preHandler: staffGuard("records:read") }, async (req, reply) => {
    const { table } = z.object({ table: z.enum(["census", "morbidity"]).default("census") }).parse(req.query), q = statsQuery.parse(req.query);
    const s = await withTenant(db, staff(req).tid, async (tx) => { await audit(tx, req, "records.statistics_export", "settings", staff(req).tid, { table, ...q }); return recordStatistics(tx, req.access!.branchIds, q.from, q.to); });
    const [head, rows]: [string[], Cell[][]] = table === "census"
      ? [["Month", "Beds", "In the hospital at the start", "Admissions", "Discharges and deaths", "Deaths", "Deaths within 48 hours", "In the hospital at the end", "Patient days", "Bed occupancy %", "Average length of stay (days)", "Bed turnover", "Births", "Still births"], s.months.map((m) => [m.month, m.beds, m.atStart, m.admissions, m.discharges, m.deaths, m.deathsWithin48h, m.atEnd, m.patientDays, m.occupancyPct, m.averageStay, m.turnover, m.births, m.stillBirths])]
      : [["System", "Version", "Code", "Diagnosis", "Inpatients", "Inpatient deaths", "Outpatient visits", "Emergency visits"], s.morbidity.map((m) => [m.system, m.version, m.code, m.title, m.stays, m.deaths, m.visits, m.er])];
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${table}-${q.from}-to-${q.to}.csv"`).header("cache-control", "private, no-store").send(toCsv(head, rows));
  });
}
