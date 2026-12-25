import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { addDaysTo, ASSET_CATEGORIES, ASSET_FILE_KINDS, assetInput, assetPatch, assetStatusInput, condemnDecision, condemnInput, faultInput, istDate, partInput, scheduleInput, schedulePatch, workAct, type AssetFileKind } from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { inAnyBranch, inScope } from "../authz";
import { assetView, endDown, inUseOnly, lockAsset, nextDue, note, OPEN_WORK, setDown, uptimeReport } from "../equipment";
import { whileOn } from "../care";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { audit, codeOf, dayOf, DAY, idParam, labelPdf, mustBeStaff, namesOf, nextNo, period, rs, sendCsv, sendPdf, stamp, toDate } from "../plant";
import { sniffMime, type FileStore } from "../storage";
import { httpError } from "../util";
import { MAX_DOCUMENT_BYTES, uploadLimits } from "./documents";

const DATES = ["purchasedOn", "installedOn", "warrantyUntil", "contractFrom", "contractUntil"] as const;
const fileSelect = { id: true, kind: true, title: true, fileName: true, mimeType: true, sizeBytes: true, uploadedBy: true, createdAt: true } as const;

/** The hospital's machines: the register, what falls due, breakdowns, repairs, downtime and cost. Gated as the "equipment" feature. */
export default async function equipmentRoutes(app: FastifyInstance, { db, store }: { db: PrismaClient; store: FileStore }) {
  await app.register(multipart, uploadLimits);
  const gate = featureGate(db, "equipment");
  const read = { preHandler: [gate, staffGuard("equipment:read")] }, write = { preHandler: [gate, staffGuard("equipment:write")] };
  const scoped = (req: FastifyRequest) => req.access!.branchIds;

  // ── the register ──
  const listWhere = (req: FastifyRequest, q: { q?: string; status?: string; category?: string }): Prisma.AssetWhereInput => ({ ...inScope(req), ...(q.status ? { status: q.status } : {}), ...(q.category ? { category: q.category } : {}),
    ...(q.q ? { OR: (["assetNo", "name", "make", "model", "serialNo", "department", "location"] as const).map((f) => ({ [f]: { contains: q.q, mode: "insensitive" as const } })) } : {}) });
  const listQuery = z.object({ q: z.string().trim().max(60).optional(), status: z.enum(["WORKING", "DOWN", "CONDEMNED"]).optional(), category: z.string().max(30).optional() });
  app.get("/equipment/assets", read, async (req) => {
    const q = listQuery.extend({ before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.asset.findMany({ where: { AND: [listWhere(req, q), olderThan(q.before)] }, include: { branch: { select: { name: true } }, theatre: { select: { name: true } }, assetSchedules: { where: { active: true }, select: { nextDue: true }, orderBy: { nextDue: "asc" }, take: 1 } }, orderBy: NEWEST_FIRST, take: 200 }));
    return rows.map(({ assetSchedules, ...a }) => ({ ...assetView(a), nextDue: dayOf(assetSchedules[0]?.nextDue) }));
  });

  const checkTheatre = async (tx: TenantTx, theatreId: string | null | undefined, branchId: string) => { if (theatreId && !(await tx.theatre.findFirst({ where: { id: theatreId, branchId } }))) throw httpError(404, "Theatre not found in this branch"); };
  const stored = (i: z.infer<typeof assetPatch>) => { const { costPaise, ...rest } = i; return { ...rest, ...(costPaise !== undefined ? { costPaise: costPaise === null ? null : BigInt(costPaise) } : {}), ...Object.fromEntries(DATES.filter((k) => i[k] !== undefined).map((k) => [k, toDate(i[k])])), ...(i.theatreId === null ? { stopsTheatre: false } : {}), ...(i.contractKind === "NONE" ? { contractWith: null, contractPhone: null, contractFrom: null, contractUntil: null, contractPaise: null } : {}) }; };
  /** The rules that need the whole record, once what was sent is put on top of what is there. */
  const whole = (a: { contractKind?: string; contractUntil?: Date | null; contractFrom?: Date | null; stopsTheatre?: boolean; theatreId?: string | null }) => {
    if (a.contractKind && a.contractKind !== "NONE" && !a.contractUntil) throw httpError(400, "Say until when the contract runs");
    if (a.contractFrom && a.contractUntil && a.contractUntil < a.contractFrom) throw httpError(400, "The contract ends before it starts");
    if (a.stopsTheatre && !a.theatreId) throw httpError(400, "Choose the theatre it belongs to");
  };
  /** The same serial number of the same make twice is nearly always one machine entered twice. */
  const sameSerial = async (tx: TenantTx, a: { serialNo?: string | null; make?: string | null }, except?: string) => {
    if (!a.serialNo) return;
    const twin = await tx.asset.findFirst({ where: { serialNo: { equals: a.serialNo, mode: "insensitive" }, ...(a.make ? { make: { equals: a.make, mode: "insensitive" } } : {}), id: except ? { not: except } : undefined }, select: { assetNo: true, name: true } });
    if (twin) throw httpError(409, `That serial number is already in the register as ${twin.assetNo}, ${twin.name}`, { code: "SAME_SERIAL" });
  };

  app.post("/equipment/assets", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const i = assetInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const data = stored(i);
      whole(data as Parameters<typeof whole>[0]);
      await checkTheatre(tx, i.theatreId, req.access!.branchId);
      const assetNo = await nextNo(tx, tenantId, "EQ"); // also makes two people entering the same machine take turns
      await sameSerial(tx, i);
      const a = await tx.asset.create({ data: { ...data, name: i.name, tenantId, branchId: req.access!.branchId, assetNo, createdBy: sub } as Prisma.AssetUncheckedCreateInput });
      await note(tx, req, a.id, "REGISTERED");
      await audit(tx, req, "equipment.create", "asset", a.id, { assetNo: a.assetNo, name: a.name });
      return assetView(a);
    }));
  });

  app.patch("/equipment/assets/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = assetPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await lockAsset(tx, id, scoped(req));
      inUseOnly(a);
      const data = stored(i) as Prisma.AssetUncheckedUpdateInput;
      whole({ ...a, ...data } as Parameters<typeof whole>[0]);
      await checkTheatre(tx, i.theatreId, a.branchId);
      if (i.serialNo !== undefined || i.make !== undefined) await sameSerial(tx, { serialNo: i.serialNo === undefined ? a.serialNo : i.serialNo, make: i.make === undefined ? a.make : i.make }, id);
      const after = await tx.asset.update({ where: { id }, data });
      if (after.department !== a.department || after.location !== a.location || after.theatreId !== a.theatreId) await note(tx, req, id, "MOVED", [[a.department, a.location].filter(Boolean).join(", ") || "not noted", [after.department, after.location].filter(Boolean).join(", ") || "not noted"].join(" to "));
      if (after.contractUntil?.getTime() !== a.contractUntil?.getTime() || after.contractKind !== a.contractKind) await note(tx, req, id, "CONTRACT", after.contractKind === "NONE" ? "No contract" : `${after.contractKind}${after.contractWith ? ` with ${after.contractWith}` : ""} until ${dayOf(after.contractUntil)}`);
      await audit(tx, req, "equipment.update", "asset", id, { fields: Object.keys(i) });
      return assetView(after);
    });
  });

  app.get("/equipment/assets/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const a = await withTenant(db, staff(req).tid, (tx) => tx.asset.findFirst({ where: { id, ...inScope(req) }, include: {
      branch: { select: { name: true } }, theatre: { select: { name: true } }, assetDocuments: { where: { removedAt: null }, select: fileSelect, orderBy: { createdAt: "desc" } }, assetSchedules: { orderBy: [{ active: "desc" }, { nextDue: "asc" }] },
      assetWorkOrders: { include: { assetWorkParts: { where: { removedAt: null }, orderBy: { createdAt: "asc" } } }, orderBy: { createdAt: "desc" }, take: 200 }, assetDowntimes: { orderBy: { fromAt: "desc" }, take: 100 }, assetEvents: { orderBy: { at: "desc" }, take: 100 }, assetCondemnations: { orderBy: { askedAt: "desc" } },
    } }));
    if (!a) throw httpError(404, "Equipment not found");
    const who = await namesOf(db, [a.createdBy, ...a.assetDocuments.map((x) => x.uploadedBy), ...a.assetSchedules.map((x) => x.assignedTo), ...a.assetWorkOrders.flatMap((x) => [x.reportedBy, x.assignedTo, x.closedBy]), ...a.assetEvents.map((x) => x.byId), ...a.assetCondemnations.flatMap((x) => [x.askedBy, x.decidedBy])]);
    const name = (x: string | null) => (x ? who.get(x) ?? null : null);
    const { assetDocuments, assetSchedules, assetWorkOrders, assetDowntimes, assetEvents, assetCondemnations, ...rest } = a;
    return { ...assetView(rest), downSince: assetDowntimes.find((d) => !d.toAt)?.fromAt ?? null,
      documents: assetDocuments.map((x) => ({ ...x, uploadedByName: name(x.uploadedBy) })), schedules: assetSchedules.map((s) => ({ ...s, nextDue: dayOf(s.nextDue), assigneeName: name(s.assignedTo) })),
      work: assetWorkOrders.map(({ assetWorkParts: parts, ...w }) => ({ ...w, dueOn: dayOf(w.dueOn), parts, reportedByName: name(w.reportedBy), assigneeName: name(w.assignedTo), closedByName: name(w.closedBy) })), downtimes: assetDowntimes,
      events: assetEvents.map((e) => ({ ...e, byName: name(e.byId) })), condemnations: assetCondemnations.map((c) => ({ ...c, askedByName: name(c.askedBy), decidedByName: name(c.decidedBy) })) };
  });

  app.get("/equipment/assets/:id/label.pdf", read, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { copies } = z.object({ copies: z.coerce.number().int().min(1).max(10).default(1) }).parse(req.query);
    const { a, hospital } = await withTenant(db, staff(req).tid, async (tx) => ({ a: await tx.asset.findFirst({ where: { id, ...inScope(req) } }), hospital: (await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid }, select: { name: true } })).name }));
    if (!a) throw httpError(404, "Equipment not found");
    return sendPdf(reply, a.assetNo, await labelPdf({ code: a.assetNo, title: a.name, lines: [[a.make, a.model, a.serialNo && `S/N ${a.serialNo}`].filter(Boolean).join("  "), hospital], copies }));
  });

  // ── papers ──
  app.post("/equipment/assets/:id/documents", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { tid: tenantId, sub } = staff(req);
    const fields: Record<string, string> = {};
    let file: { name: string; bytes: Buffer } | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type !== "file") { fields[part.fieldname] = String(part.value); continue; }
        if (file) throw httpError(400, "Upload one file at a time");
        file = { name: part.filename, bytes: await part.toBuffer() };
      }
    } catch (e) { throw (e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE" ? httpError(413, `That file is larger than ${MAX_DOCUMENT_BYTES / 1_048_576} MB`) : e; }
    if (!file?.bytes.length) throw httpError(400, "Choose a file to upload");
    const i = z.object({ kind: z.enum(Object.keys(ASSET_FILE_KINDS) as [AssetFileKind, ...AssetFileKind[]]).default("OTHER"), title: z.string().trim().max(120).optional() }).parse(fields);
    const mime = sniffMime(file.bytes);
    if (!mime) throw httpError(415, "Only PDF, JPEG, PNG or WebP files can be added");
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    // Looked up, stored, then recorded: a slow store must not hold a transaction open.
    const find = async (tx: TenantTx) => { if (!(await tx.asset.findFirst({ where: { id, ...inScope(req) } }))) throw httpError(404, "Equipment not found"); return tx.assetDocument.findFirst({ where: { assetId: id, sha256, removedAt: null }, select: fileSelect }); };
    const same = await withTenant(db, tenantId, find);
    if (same) return reply.code(200).send({ ...same, duplicate: true });
    const storageKey = await store.put(tenantId, file.bytes).catch((err) => { req.log.error({ err }, "document storage"); throw httpError(503, "The file could not be stored just now. Try again in a minute."); });
    const doc = await withTenant(db, tenantId, async (tx) => {
      await find(tx);
      const d = await tx.assetDocument.create({ data: { tenantId, assetId: id, kind: i.kind, title: i.title || ASSET_FILE_KINDS[i.kind], fileName: file!.name.replace(/[^\w.\- ()]/g, "_").slice(-100) || "document", mimeType: mime, sizeBytes: file!.bytes.length, sha256, storageKey, uploadedBy: sub }, select: fileSelect });
      await audit(tx, req, "equipment.document.add", "asset", id, { documentId: d.id, kind: d.kind });
      return d;
    });
    return reply.code(201).send({ ...doc, duplicate: false });
  });
  app.get("/equipment/documents/:id/file", read, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const d = await withTenant(db, staff(req).tid, (tx) => tx.assetDocument.findFirst({ where: { id, removedAt: null, asset: inScope(req) } }));
    if (!d) throw httpError(404, "Document not found");
    const bytes = await store.get(d.storageKey).catch(() => { throw httpError(410, "The stored file is missing or unreadable. Contact support."); });
    return reply.header("content-type", d.mimeType).header("content-disposition", `inline; filename="${d.fileName.replace(/"/g, "")}"`).header("cache-control", "private, no-store").send(bytes);
  });
  app.delete("/equipment/documents/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3, "Say why it is removed").max(200) }).parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const d = await tx.assetDocument.findFirst({ where: { id, removedAt: null, asset: inScope(req) } });
      if (!d) throw httpError(404, "Document not found");
      await tx.assetDocument.update({ where: { id }, data: { removedAt: new Date(), removedBy: staff(req).sub, removeReason: reason } });
      await audit(tx, req, "equipment.document.remove", "asset", d.assetId, { documentId: id, reason });
      return { removed: true };
    });
  });

  // ── in and out of use ──
  app.post("/equipment/assets/:id/status", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = assetStatusInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await lockAsset(tx, id, scoped(req));
      inUseOnly(a);
      if (a.status === i.status) throw httpError(409, i.status === "DOWN" ? "It is already marked out of order" : "It is already in use");
      if (i.status === "DOWN") await setDown(tx, req, a, i.reason);
      else {
        const open = await tx.assetWorkOrder.findFirst({ where: { assetId: id, unusable: true, status: { in: OPEN_WORK } } });
        if (open) throw httpError(409, `Finish ${open.workNo} first. That puts it back in use.`);
        await endDown(tx, req, a, "WORKING", i.reason);
      }
      return assetView(await tx.asset.findUniqueOrThrow({ where: { id } }));
    });
  });

  app.post("/equipment/assets/:id/condemn", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = condemnInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const a = await lockAsset(tx, id, scoped(req));
      inUseOnly(a);
      if (await tx.assetCondemnation.count({ where: { assetId: id, decision: "PENDING" } })) throw httpError(409, "Someone has already asked for this. It waits for approval.");
      const c = await tx.assetCondemnation.create({ data: { tenantId, assetId: id, ...i, askedBy: sub } });
      await note(tx, req, id, "CONDEMN_ASKED", i.reason);
      await audit(tx, req, "equipment.condemn.ask", "asset", id, { reason: i.reason });
      return c;
    }));
  });
  app.get("/equipment/condemnations", { preHandler: [gate, staffGuard("equipment:read", "equipment:approve")] }, async (req) => {
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.assetCondemnation.findMany({ where: { decision: "PENDING", asset: inScope(req) }, include: { asset: { select: { id: true, assetNo: true, name: true, department: true, costPaise: true, purchasedOn: true } } }, orderBy: { askedAt: "asc" }, take: 200 }));
    const who = await namesOf(db, rows.map((r) => r.askedBy));
    return rows.map(({ asset, ...r }) => ({ ...r, askedByName: who.get(r.askedBy) ?? null, mine: r.askedBy === staff(req).sub, asset: { ...asset, costPaise: asset.costPaise === null ? null : Number(asset.costPaise), purchasedOn: dayOf(asset.purchasedOn) } }));
  });
  app.post("/equipment/condemnations/:id/decide", { preHandler: [gate, staffGuard("equipment:approve")], config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = condemnDecision.parse(req.body);
    const { sub } = staff(req);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await tx.assetCondemnation.findFirst({ where: { id, asset: inScope(req) } });
      if (!c) throw httpError(404, "Request not found");
      const a = await lockAsset(tx, c.assetId, scoped(req));
      if (c.askedBy === sub) throw httpError(409, "Somebody else has to decide what you asked for");
      const done = await tx.assetCondemnation.updateMany({ where: { id, decision: "PENDING" }, data: { decision: i.approve ? "APPROVED" : "REFUSED", decidedBy: sub, decidedAt: new Date(), decisionNote: i.note } });
      if (done.count === 0) throw httpError(409, "This was already decided");
      if (i.approve) {
        await endDown(tx, req, a, "CONDEMNED", c.reason);
        await tx.assetSchedule.updateMany({ where: { assetId: a.id, active: true }, data: { active: false } });
        for (const w of await tx.assetWorkOrder.findMany({ where: { assetId: a.id, status: { in: OPEN_WORK } } })) await closeWork(tx, req, w, { status: "CANCELLED", closeReason: "The equipment was condemned" });
      } else await note(tx, req, a.id, "CONDEMN_REFUSED", i.note);
      await audit(tx, req, i.approve ? "equipment.condemn" : "equipment.condemn.refuse", "asset", a.id, { assetNo: a.assetNo, reason: c.reason, note: i.note });
      return tx.assetCondemnation.findUniqueOrThrow({ where: { id } });
    });
  });

  // ── maintenance and calibration ──
  app.post("/equipment/assets/:id/schedules", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = scheduleInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    await mustBeStaff(db, tenantId, i.assignedTo);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      inUseOnly(await lockAsset(tx, id, scoped(req)));
      const s = await tx.assetSchedule.create({ data: { ...i, nextDue: toDate(i.nextDue)!, tenantId, assetId: id, createdBy: sub } });
      await audit(tx, req, "equipment.schedule.add", "asset", id, { scheduleId: s.id, title: s.title });
      return { ...s, nextDue: dayOf(s.nextDue) };
    }));
  });
  app.patch("/equipment/schedules/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = schedulePatch.parse(req.body);
    await mustBeStaff(db, staff(req).tid, i.assignedTo);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.assetSchedule.findFirst({ where: { id, asset: inScope(req) }, include: { asset: true } });
      if (!s) throw httpError(404, "Plan not found");
      if (i.active) inUseOnly(s.asset);
      const after = await tx.assetSchedule.update({ where: { id }, data: { ...i, nextDue: toDate(i.nextDue) as Date | undefined } });
      await audit(tx, req, "equipment.schedule.change", "asset", s.assetId, { scheduleId: id, before: { every: s.every, unit: s.unit, nextDue: dayOf(s.nextDue), active: s.active }, after: i });
      return { ...after, nextDue: dayOf(after.nextDue) };
    });
  });
  /** Planned jobs that are late or fall due within so many days, and contracts and warranties about to end. */
  app.get("/equipment/due", read, async (req) => {
    const { within } = z.object({ within: z.coerce.number().int().min(0).max(366).default(30) }).parse(req.query);
    const today = istDate(), until = toDate(addDaysTo(today, within))!, soon = toDate(addDaysTo(today, 60))!, now = toDate(today)!;
    const pick = { id: true, assetNo: true, name: true, department: true, location: true, status: true } as const;
    const d = await withTenant(db, staff(req).tid, async (tx) => ({
      schedules: await tx.assetSchedule.findMany({ where: { active: true, nextDue: { lte: until }, asset: { ...inScope(req), status: { not: "CONDEMNED" } } }, include: { asset: { select: pick }, assetWorkOrders: { where: { status: { in: OPEN_WORK } }, select: { id: true, workNo: true } } }, orderBy: { nextDue: "asc" }, take: 500 }),
      ending: await tx.asset.findMany({ where: { ...inScope(req), status: { not: "CONDEMNED" }, OR: [{ contractKind: { not: "NONE" }, contractUntil: { lte: soon } }, { warrantyUntil: { gte: now, lte: soon } }] }, select: { ...pick, contractKind: true, contractWith: true, contractPhone: true, contractUntil: true, warrantyUntil: true }, orderBy: { assetNo: "asc" }, take: 500 }),
    }));
    const who = await namesOf(db, d.schedules.map((s) => s.assignedTo));
    return { today, schedules: d.schedules.map(({ assetWorkOrders, ...s }) => ({ ...s, nextDue: dayOf(s.nextDue), overdue: s.nextDue < now, assigneeName: s.assignedTo ? who.get(s.assignedTo) ?? null : null, work: assetWorkOrders[0] ?? null })), ending: d.ending.map((a) => ({ ...a, contractUntil: dayOf(a.contractUntil), warrantyUntil: dayOf(a.warrantyUntil) })) };
  });

  // ── jobs ──
  /** Puts a job on somebody's own list of tasks, and takes it off the last person's. */
  const giveTo = async (tx: TenantTx, req: FastifyRequest, w: { id: string; workNo: string; branchId: string; taskId: string | null; urgent: boolean; problem: string; dueOn: Date | null }, assetName: string, assignedTo: string | null | undefined) => {
    if (w.taskId) await tx.task.updateMany({ where: { id: w.taskId, status: "OPEN" }, data: { status: "CANCELLED" } });
    if (!assignedTo) return null;
    return (await tx.task.create({ data: { tenantId: staff(req).tid, branchId: w.branchId, title: `${w.workNo}: ${assetName}`.slice(0, 200), details: w.problem.slice(0, 1000), priority: w.urgent ? "URGENT" : "NORMAL", dueAt: w.dueOn && new Date(w.dueOn.getTime() + 12 * 3_600_000), assignedTo, createdBy: staff(req).sub } })).id;
  };
  const closeWork = async (tx: TenantTx, req: FastifyRequest, w: { id: string; taskId: string | null }, data: Prisma.AssetWorkOrderUncheckedUpdateInput) => {
    const now = new Date();
    if (w.taskId) await tx.task.updateMany({ where: { id: w.taskId, status: "OPEN" }, data: data.status === "DONE" ? { status: "DONE", completedAt: now, completedBy: staff(req).sub } : { status: "CANCELLED" } });
    return tx.assetWorkOrder.update({ where: { id: w.id }, data: { ...data, closedAt: now, closedBy: staff(req).sub } });
  };

  /** What a label belongs to, for anyone on the staff: enough to be sure it is the right machine, nothing about cost. */
  app.get("/equipment/lookup", { preHandler: [gate, staffGuard()] }, async (req) => {
    const { code } = z.object({ code: z.string().trim().min(2).max(60) }).parse(req.query);
    const a = await withTenant(db, staff(req).tid, (tx) => tx.asset.findFirst({ where: { assetNo: codeOf(code), ...inAnyBranch(req) }, select: { id: true, assetNo: true, name: true, make: true, model: true, department: true, location: true, status: true, assetWorkOrders: { where: { kind: "BREAKDOWN", status: { in: OPEN_WORK } }, select: { workNo: true, reportedAt: true, status: true } } } }));
    if (!a) throw httpError(404, `No equipment has the number ${codeOf(code).slice(0, 30)}. Check the label.`);
    const { assetWorkOrders, ...rest } = a;
    return { ...rest, openFault: assetWorkOrders[0] ?? null };
  });
  /** Anyone who sees a machine fail can say so. A machine that already has an open breakdown gets the new report added to it. */
  app.post("/equipment/faults", { preHandler: [gate, staffGuard()], config: { care: whileOn("equipment") } }, async (req, reply) => {
    const i = faultInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    const out = await withTenant(db, tenantId, async (tx) => {
      const found = await tx.asset.findFirst({ where: { assetNo: codeOf(i.code), ...inAnyBranch(req) }, select: { id: true } });
      if (!found) throw httpError(404, "No equipment has that number. Check the label.");
      const a = await lockAsset(tx, found.id, req.access!.allowed.map((b) => b.id));
      inUseOnly(a);
      const open = await tx.assetWorkOrder.findFirst({ where: { assetId: a.id, kind: "BREAKDOWN", status: { in: OPEN_WORK } } });
      const w = open
        ? await tx.assetWorkOrder.update({ where: { id: open.id }, data: { urgent: open.urgent || i.urgent, unusable: open.unusable || i.unusable } })
        : await tx.assetWorkOrder.create({ data: { tenantId, branchId: a.branchId, workNo: await nextNo(tx, tenantId, "WO"), assetId: a.id, kind: "BREAKDOWN", problem: i.problem, urgent: i.urgent, unusable: i.unusable, reportedBy: sub } });
      await note(tx, req, a.id, open ? "REPORTED_AGAIN" : "FAULT", `${w.workNo}: ${i.problem}`);
      if (i.unusable) await setDown(tx, req, a, i.problem, w.id);
      await audit(tx, req, "equipment.fault", "asset", a.id, { workNo: w.workNo, unusable: i.unusable });
      return { again: !!open, workNo: w.workNo, asset: { assetNo: a.assetNo, name: a.name }, status: i.unusable ? "DOWN" : a.status };
    });
    return reply.code(out.again ? 200 : 201).send(out);
  });

  app.post("/equipment/schedules/:id/work", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const s = await tx.assetSchedule.findFirst({ where: { id, active: true, asset: inScope(req) } });
      if (!s) throw httpError(404, "Plan not found");
      const a = await lockAsset(tx, s.assetId, scoped(req));
      const open = await tx.assetWorkOrder.findFirst({ where: { scheduleId: id, status: { in: OPEN_WORK } } });
      if (open) throw httpError(409, `${open.workNo} is already open for this`);
      const w = await tx.assetWorkOrder.create({ data: { tenantId, branchId: a.branchId, workNo: await nextNo(tx, tenantId, "WO"), assetId: a.id, scheduleId: id, kind: s.kind, problem: s.title, dueOn: s.nextDue, assignedTo: s.assignedTo, vendor: s.vendor, reportedBy: sub } });
      const taskId = await giveTo(tx, req, w, a.name, s.assignedTo);
      return taskId ? tx.assetWorkOrder.update({ where: { id: w.id }, data: { taskId } }) : w;
    }));
  });

  app.get("/equipment/work", read, async (req) => {
    const q = z.object({ show: z.enum(["open", "closed"]).default("open"), kind: z.enum(["BREAKDOWN", "MAINTENANCE", "CALIBRATION", "SAFETY_TEST"]).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.assetWorkOrder.findMany({ where: { ...inScope(req), status: { in: q.show === "open" ? OPEN_WORK : ["DONE", "CANCELLED"] }, ...(q.kind ? { kind: q.kind } : {}), ...olderThan(q.before) }, include: { asset: { select: { id: true, assetNo: true, name: true, department: true, location: true, status: true } } }, orderBy: NEWEST_FIRST, take: 200 }));
    const who = await namesOf(db, rows.flatMap((r) => [r.reportedBy, r.assignedTo]));
    return rows.map((r) => ({ ...r, dueOn: dayOf(r.dueOn), reportedByName: who.get(r.reportedBy) ?? null, assigneeName: r.assignedTo ? who.get(r.assignedTo) ?? null : null }));
  });
  /** One job, with everything the person doing it needs. */
  const jobOf = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const w = await tx.assetWorkOrder.findFirst({ where: { id, ...inScope(req) }, include: { assetWorkParts: { where: { removedAt: null }, orderBy: { createdAt: "asc" } }, assetDowntimes: true, schedule: { select: { every: true, unit: true } },
      asset: { select: { id: true, assetNo: true, name: true, make: true, model: true, serialNo: true, department: true, location: true, status: true, contractKind: true, contractWith: true, contractPhone: true, contractUntil: true, warrantyUntil: true } } } });
    if (!w) throw httpError(404, "Job not found");
    const who = await namesOf(db, [w.reportedBy, w.assignedTo, w.closedBy]);
    const { assetWorkParts: parts, assetDowntimes, asset, ...rest } = w;
    const downMs = assetDowntimes.reduce((s, d) => s + ((d.toAt ?? new Date()).getTime() - d.fromAt.getTime()), 0);
    return { ...rest, dueOn: dayOf(w.dueOn), parts, asset: { ...asset, contractUntil: dayOf(asset.contractUntil), warrantyUntil: dayOf(asset.warrantyUntil) }, partsPaise: parts.reduce((s, p) => s + p.quantity * p.unitPaise, 0), downMinutes: assetDowntimes.length ? Math.max(1, Math.round(downMs / 60_000)) : 0, reportedByName: who.get(w.reportedBy) ?? null, assigneeName: w.assignedTo ? who.get(w.assignedTo) ?? null : null, closedByName: w.closedBy ? who.get(w.closedBy) ?? null : null };
  };
  app.get("/equipment/work/:id", read, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, (tx) => jobOf(tx, req, id)); });

  const openJob = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const found = await tx.assetWorkOrder.findFirst({ where: { id, ...inScope(req) }, select: { assetId: true } });
    if (!found) throw httpError(404, "Job not found");
    const asset = await lockAsset(tx, found.assetId, scoped(req));
    const w = await tx.assetWorkOrder.findUniqueOrThrow({ where: { id } });
    if (!OPEN_WORK.includes(w.status)) throw httpError(409, `${w.workNo} is already ${w.status === "DONE" ? "finished" : "cancelled"}`);
    return { w, asset };
  };
  app.post("/equipment/work/:id/act", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = workAct.parse(req.body);
    if (i.action === "assign") await mustBeStaff(db, staff(req).tid, i.assignedTo);
    return withTenant(db, staff(req).tid, async (tx) => {
      const { w, asset } = await openJob(tx, req, id);
      switch (i.action) {
        case "assign": await tx.assetWorkOrder.update({ where: { id }, data: { assignedTo: i.assignedTo ?? null, vendor: i.vendor ?? null, taskId: i.assignedTo === w.assignedTo ? w.taskId : await giveTo(tx, req, w, asset.name, i.assignedTo) } }); break;
        case "start": await tx.assetWorkOrder.update({ where: { id }, data: { status: "IN_PROGRESS", startedAt: w.startedAt ?? new Date() } }); break;
        case "wait": await tx.assetWorkOrder.update({ where: { id }, data: { status: "WAITING_PART", startedAt: w.startedAt ?? new Date() } }); break;
        case "cancel": await closeWork(tx, req, w, { status: "CANCELLED", closeReason: i.reason }); break;
        case "complete": {
          if (w.kind !== "BREAKDOWN" && !i.result) throw httpError(400, "Say whether it passed or failed");
          await closeWork(tx, req, w, { status: "DONE", actionTaken: i.actionTaken, result: w.kind === "BREAKDOWN" ? null : i.result, certificateNo: i.certificateNo, labourPaise: i.labourPaise, startedAt: w.startedAt ?? new Date() });
          const s = w.scheduleId ? await tx.assetSchedule.findUnique({ where: { id: w.scheduleId } }) : null;
          // Failing leaves the job due, and a machine that fails its calibration or test is not used on a patient until it is put right.
          if (s && i.result === "PASSED") await tx.assetSchedule.update({ where: { id: s.id }, data: { nextDue: toDate(nextDue(s))! } });
          if (i.result === "FAILED") await setDown(tx, req, asset, `Failed: ${w.problem}`, w.id);
        }
      }
      // It goes back into use when the job that stopped it is finished and no other open job says it cannot be used. After a failed test, mending something else is not enough: the test has to pass.
      if (i.action === "complete" && i.result !== "FAILED" && asset.status === "DOWN") {
        const failed = asset.statusNote?.startsWith("Failed: "), cleared = w.kind === "BREAKDOWN" ? w.unusable && !failed : asset.statusNote === `Failed: ${w.problem}`;
        if (cleared && !(await tx.assetWorkOrder.count({ where: { assetId: asset.id, unusable: true, status: { in: OPEN_WORK } } }))) await endDown(tx, req, asset, "WORKING", `${w.workNo} finished`);
      }
      await note(tx, req, asset.id, { assign: "ASSIGNED", start: "WORK_STARTED", wait: "WAITING_PART", complete: "WORK_DONE", cancel: "WORK_CANCELLED" }[i.action], `${w.workNo}: ${i.action === "complete" ? `${i.actionTaken}${i.result ? ` (${i.result.toLowerCase()})` : ""}` : i.action === "cancel" ? i.reason : w.problem}`);
      await audit(tx, req, `equipment.work.${i.action}`, "asset_work_order", id, { workNo: w.workNo });
      return jobOf(tx, req, id);
    });
  });
  app.post("/equipment/work/:id/parts", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const i = partInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { await openJob(tx, req, id); await tx.assetWorkPart.create({ data: { tenantId, workOrderId: id, ...i, addedBy: sub } }); return jobOf(tx, req, id); }));
  });
  app.delete("/equipment/work/:id/parts/:partId", { ...write, config: { care: "continue" } }, async (req) => {
    const { id, partId } = z.object({ id: z.string().uuid(), partId: z.string().uuid() }).parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      await openJob(tx, req, id);
      if ((await tx.assetWorkPart.updateMany({ where: { id: partId, workOrderId: id, removedAt: null }, data: { removedAt: new Date(), removedBy: staff(req).sub } })).count === 0) throw httpError(404, "Part not found");
      return jobOf(tx, req, id);
    });
  });

  // ── the overview and the reports ──
  app.get("/equipment/overview", read, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const today = toDate(istDate())!, mine = inScope(req);
    const [working, down, open, urgent, overdue, dueSoon, asks, theatres] = await Promise.all([
      tx.asset.count({ where: { ...mine, status: "WORKING" } }), tx.asset.count({ where: { ...mine, status: "DOWN" } }), tx.assetWorkOrder.count({ where: { ...mine, status: { in: OPEN_WORK } } }), tx.assetWorkOrder.count({ where: { ...mine, status: { in: OPEN_WORK }, urgent: true } }),
      tx.assetSchedule.count({ where: { active: true, nextDue: { lt: today }, asset: { ...mine, status: { not: "CONDEMNED" } } } }), tx.assetSchedule.count({ where: { active: true, nextDue: { gte: today, lte: new Date(today.getTime() + 30 * DAY) }, asset: { ...mine, status: { not: "CONDEMNED" } } } }), tx.assetCondemnation.count({ where: { decision: "PENDING", asset: mine } }),
      tx.theatre.findMany({ where: { branchId: req.access!.branchId, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }), // names only, for the form: an engineer has no need of the schedule
    ]);
    return { working, down, openWork: open, urgentWork: urgent, overdue, dueSoon, condemnAsks: asks, theatres };
  }));
  app.get("/equipment/report", read, async (req) => {
    const q = period.parse(req.query), p = z.object(pageParams).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => uptimeReport(tx, scoped(req), q.from, q.to));
    if (!p.page) return { ...q, rows };
    // Uptime is worked out for every machine before the worst can be put first; the totals are over all of them.
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0), { skip, take } = pageOf(p);
    const sorted = [...rows].sort((a, b) => (a.uptimePct ?? 101) - (b.uptimePct ?? 101) || b.totalPaise - a.totalPaise);
    return { ...q, rows: sorted.slice(skip, skip + take), total: rows.length, sums: { countedHours: sum((r) => r.countedHours), downHours: sum((r) => r.downHours), breakdowns: sum((r) => r.breakdowns), planned: sum((r) => r.planned), totalPaise: sum((r) => r.totalPaise) } };
  });
  app.get("/equipment/export/:sheet", read, async (req, reply) => {
    const { sheet } = z.object({ sheet: z.enum(["register", "uptime", "service"]) }).parse(req.params);
    const q = period.parse(req.query);
    const cat = (k: string) => ASSET_CATEGORIES[k as keyof typeof ASSET_CATEGORIES] ?? k;
    const word = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");
    return withTenant(db, staff(req).tid, async (tx) => {
      await audit(tx, req, "export.download", "report", `equipment-${sheet}`, q);
      if (sheet === "register") {
        const rows = await tx.asset.findMany({ where: listWhere(req, listQuery.parse(req.query)), include: { branch: { select: { code: true } }, theatre: { select: { name: true } } }, orderBy: { assetNo: "asc" } });
        return sendCsv(reply, "equipment-register", ["Number", "Branch", "Name", "Category", "Make", "Model", "Serial number", "UDI", "Risk class", "Department", "Place", "Theatre", "Status", "Supplier", "Purchased", "Installed", "Cost (Rs)", "Warranty until", "Contract", "Contract with", "Contract from", "Contract until", "Contract (Rs)"],
          rows.map((a) => [a.assetNo, a.branch.code, a.name, cat(a.category), a.make, a.model, a.serialNo, a.udi, a.riskClass, a.department, a.location, a.theatre?.name ?? "", word(a.status), a.supplier, dayOf(a.purchasedOn), dayOf(a.installedOn), a.costPaise === null ? "" : rs(Number(a.costPaise)), dayOf(a.warrantyUntil), a.contractKind === "NONE" ? "" : a.contractKind, a.contractWith, dayOf(a.contractFrom), dayOf(a.contractUntil), a.contractPaise === null ? "" : rs(a.contractPaise)]));
      }
      if (sheet === "uptime") return sendCsv(reply, `equipment-uptime-${q.from}-to-${q.to}`, ["Number", "Branch", "Name", "Category", "Department", "Status", "Hours counted", "Hours out of order", "Uptime %", "Breakdowns", "Planned jobs done", "Labour (Rs)", "Parts (Rs)", "Contract share (Rs)", "Total (Rs)"],
        (await uptimeReport(tx, scoped(req), q.from, q.to)).map((r) => [r.assetNo, r.branch, r.name, cat(r.category), r.department, word(r.status), r.countedHours, r.downHours, r.uptimePct, r.breakdowns, r.planned, rs(r.labourPaise), rs(r.partsPaise), rs(r.contractPaise), rs(r.totalPaise)]));
      const rows = await tx.assetWorkOrder.findMany({ where: { ...inScope(req), reportedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + DAY) } }, include: { asset: { select: { assetNo: true, name: true } }, assetWorkParts: { where: { removedAt: null } } }, orderBy: { reportedAt: "asc" } });
      return sendCsv(reply, `equipment-service-${q.from}-to-${q.to}`, ["Job", "Equipment", "Name", "Kind", "Status", "Reported", "Closed", "Problem or plan", "What was done", "Result", "Certificate", "Parts", "Labour (Rs)", "Parts (Rs)"],
        rows.map((w) => [w.workNo, w.asset.assetNo, w.asset.name, word(w.kind), word(w.status), stamp(w.reportedAt), stamp(w.closedAt), w.problem, w.actionTaken ?? w.closeReason, w.result && word(w.result), w.certificateNo, w.assetWorkParts.map((p) => `${p.quantity} x ${p.name}`).join("; "), rs(w.labourPaise), rs(w.assetWorkParts.reduce((s, p) => s + p.quantity * p.unitPaise, 0))]));
    });
  });
}
