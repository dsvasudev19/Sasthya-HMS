import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams, searchParam } from "../paging";
import {
  labAmendInput, labCancelInput, labLimitsProblem, labOutsideBackInput, labOutsideInput, labResultsInput, labSettingsPatch, labTestInput, labTestPatch, labTestRangesInput, releaseInput, sampleRejectInput, walkInLabOrderInput, type LabLimits,
} from "@hms/contracts";
import { withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import { getLabSettings, saveLabSettings } from "@hms/db/lab";
import { inHouseCare } from "../care";
import { featureGate } from "../gates";
import { inScope, may, need, seesResults, staffWith } from "../authz";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { bandLabel, collectSample, createLabOrder, hasResult, limitsOf, lockOrder, openLabOrders, orderInclude, saveResults, withdrawResults, type LockedOrder } from "../lab";
import { alertScope } from "../labAlerts";
import { labReport } from "../labReport";
import { dropWaiting, settleWaiting } from "../labMachines";
import { qcOfOrder } from "../labQc";
import { inUse, noteView } from "../patients";
import { findByKey } from "../search";
import { reportReady } from "../notify";
import { releaseForVoid, whoPays } from "../credits";
import { once } from "../idempotency";
import { releaseUses } from "../packages";
import { issueCreditNote } from "../tax";
import { httpError, prefixOf } from "../util";

const idParam = z.object({ id: z.string().uuid() });
/** Work that waits is listed whole, as far as one page can hold: the oldest order in it matters most. */
const OPEN_PAGE = 300;

export default async function labRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "lab"));
  const audit = (tx: TenantTx, req: FastifyRequest, action: string, entity: string, entityId: string, meta: object = {}) =>
    tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action, entity, entityId, meta } });
  const checkLimits = (l: LabLimits, prefix = "") => {
    const problem = labLimitsProblem(l);
    if (problem) throw httpError(400, `${prefix}${problem}`);
  };

  const pick = (o: LockedOrder, ids: string[]) => ids.map((id) => { const x = o.items.find((i) => i.id === id); if (!x) throw httpError(404, "Test not found in this order"); return x; });

  // ── catalogue ──
  const withRanges = { ranges: { where: { active: true }, orderBy: [{ sex: "asc" as const }, { ageUnit: "asc" as const }, { ageFrom: { sort: "asc" as const, nulls: "first" as const } }] } };
  app.get("/lab/tests", { preHandler: staffGuard("lab:read") }, async (req) => {
    const p = z.object({ ...pageParams, q: searchParam }).parse(req.query), all = { where: { active: true }, include: withRanges, orderBy: { name: "asc" as const } };
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!p.page) return tx.labTest.findMany(all);
      // Every word typed is in the name, the code or the department.
      const has = (w: string) => ({ contains: w, mode: "insensitive" as const });
      const where = { active: true, AND: (p.q?.split(/\s+/) ?? []).map((w) => ({ OR: [{ name: has(w) }, { code: has(w) }, { department: has(w) }] })) };
      return { rows: await tx.labTest.findMany({ ...all, where, ...pageOf(p) }), total: await tx.labTest.count({ where }) };
    });
  });
  app.post("/lab/tests", { config: { care: "normal" }, preHandler: staffGuard("lab:catalogue") }, async (req, reply) => {
    const input = labTestInput.parse(req.body);
    checkLimits(input);
    const created = await withTenant(db, staff(req).tid, async (tx) => {
      const t = await tx.labTest.create({ data: { tenantId: staff(req).tid, ...input } });
      await audit(tx, req, "lab.test_create", "lab_test", t.id, { code: t.code, limits: limitsOf(t) });
      return t;
    });
    return reply.code(201).send(created);
  });
  // Orders already placed keep the limits they were placed with; a change here applies to new orders.
  app.patch("/lab/tests/:id", { config: { care: "normal" }, preHandler: staffGuard("lab:catalogue") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = labTestPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const before = await tx.labTest.findUnique({ where: { id }, include: withRanges });
      if (!before) throw httpError(404, "Test not found");
      const limitKeys = ["refLow", "refHigh", "critLow", "critHigh"] as const;
      if (limitKeys.some((k) => input[k] !== undefined)) {
        const merged = { ...limitsOf(before), ...Object.fromEntries(limitKeys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])) };
        checkLimits(merged);
        for (const r of before.ranges) { const l = limitsOf(r); checkLimits({ ...l, critLow: l.critLow ?? merged.critLow, critHigh: l.critHigh ?? merged.critHigh }, `${bandLabel(r)}: `); }
      }
      const after = await tx.labTest.update({ where: { id }, data: input, include: withRanges });
      await audit(tx, req, "lab.test_update", "lab_test", id, { code: after.code, changed: Object.keys(input), before: limitsOf(before), after: limitsOf(after) });
      return after;
    });
  });
  // Replaces the whole set. Old rows are retired, not removed; results already flagged keep the limits they were judged by.
  app.put("/lab/tests/:id/ranges", { config: { care: "normal" }, preHandler: staffGuard("lab:catalogue") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { ranges } = labTestRangesInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM hms.lab_tests WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) throw httpError(404, "Test not found");
      const general = limitsOf(await tx.labTest.findUniqueOrThrow({ where: { id } }));
      const rows = ranges.map((r) => ({ sex: r.sex ?? null, ageUnit: r.ageUnit, ageFrom: r.ageFrom ?? null, ageTo: r.ageTo ?? null, refLow: r.refLow ?? null, refHigh: r.refHigh ?? null, critLow: r.critLow ?? null, critHigh: r.critHigh ?? null }));
      rows.forEach((r, i) => {
        const label = `${bandLabel(r)}: `;
        if (r.refLow === null && r.refHigh === null) throw httpError(400, `${label}Give at least one end of the reference range`);
        if (r.ageFrom !== null && r.ageTo !== null && r.ageFrom > r.ageTo) throw httpError(400, `${label}The ages are the wrong way round`);
        checkLimits({ ...r, critLow: r.critLow ?? general.critLow, critHigh: r.critHigh ?? general.critHigh }, label);
        const clash = rows.slice(0, i).find((o) => o.sex === r.sex && o.ageUnit === r.ageUnit && (o.ageFrom ?? 0) <= (r.ageTo ?? Infinity) && (r.ageFrom ?? 0) <= (o.ageTo ?? Infinity) && (o.ageFrom === null && o.ageTo === null) === (r.ageFrom === null && r.ageTo === null));
        if (clash) throw httpError(400, `${bandLabel(clash)} and ${bandLabel(r)} overlap`);
      });
      await tx.labTestRange.updateMany({ where: { testId: id, active: true }, data: { active: false } });
      if (rows.length) await tx.labTestRange.createMany({ data: rows.map((r) => ({ tenantId, testId: id, createdBy: staff(req).sub, ...r })) });
      await audit(tx, req, "lab.test_ranges", "lab_test", id, { ranges: rows });
      return tx.labTest.findUniqueOrThrow({ where: { id }, include: withRanges });
    });
  });

  // ── how this hospital runs its laboratory ──
  const settingsView = async (req: FastifyRequest) => {
    const tenantId = staff(req).tid;
    const s = await withTenant(db, tenantId, (tx) => getLabSettings(tx, tenantId));
    // Who can release here, so a technician is told whom to ask instead of meeting a closed door.
    const verifiers = (await staffWith(tenantId, "lab:verify")).filter((v) => v.branchIds.some((b) => req.access!.branchIds.includes(b)));
    return { ...s, verifiers: verifiers.map((v) => ({ id: v.id, name: v.name })) };
  };
  app.get("/lab/settings", { preHandler: staffGuard("lab:read") }, settingsView);
  app.patch("/lab/settings", { config: { care: "normal" }, preHandler: staffGuard("settings:write") }, async (req) => {
    const input = labSettingsPatch.parse(req.body);
    const tenantId = staff(req).tid;
    if (input.allowSameVerifier !== undefined) {
      await need(req, "lab:policy");
    }
    await withTenant(db, tenantId, async (tx) => {
      const before = await getLabSettings(tx, tenantId);
      const after = { ...before, ...input };
      await saveLabSettings(tx, tenantId, after);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "lab.settings", entity: "settings", meta: { before: { ...before }, after: { ...after } } } });
    });
    return settingsView(req);
  });

  // ── orders ──
  /** The front desk follows an order and hands over the finished report. The values themselves are for the laboratory and whoever treats the patient. */
  const visible = <T extends { clinicalNotes: string | null; items: { resultValue: unknown; resultText: string | null; flag: string | null; notes: string | null }[] }>(req: FastifyRequest, o: T): T =>
    seesResults(req) ? o : { ...o, clinicalNotes: null, items: o.items.map((i) => ({ ...i, resultValue: null, resultText: null, flag: null, notes: null })) };
  app.get("/lab/orders", { preHandler: staffGuard("lab:read") }, async (req) => {
    const { status, patientId, before, q } = z.object({ status: z.enum(["ORDERED", "COLLECTED", "RESULTED", "RELEASED", "CANCELLED"]).optional(), patientId: z.string().uuid().optional(), q: z.string().trim().max(60).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, async (tx) => {
      // Orders still being worked on are a handful among years of finished ones, and have an index of their own that only a plain status in the text of the query can use.
      // By order number, by the label on the tube, or by the patient.
      const found = q ? { OR: [{ id: { in: await findByKey(tx, staff(req).tid, "lab_order", q, 200) } }, { sampleBarcode: { equals: q, mode: "insensitive" as const } }, { patientId: { in: await findByKey(tx, staff(req).tid, "patient", q, 200) } }] } : null;
      const open = !patientId && !found && (status === "ORDERED" || status === "COLLECTED" || status === "RESULTED") ? (await openLabOrders(tx, req.access!.branchIds, [status], { limit: OPEN_PAGE, before })).map((o) => o.id) : null;
      return tx.labOrder.findMany({ where: open ? { id: { in: open } } : { AND: [found ?? {}, olderThan(before)], ...inScope(req), ...(status ? { status } : {}), ...(patientId ? { patientId } : {}) }, include: orderInclude, orderBy: NEWEST_FIRST, take: open ? OPEN_PAGE : 100 });
    });
    return rows.map((o) => visible(req, o));
  });

  app.get("/lab/orders/:id", { preHandler: staffGuard("lab:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const o = await tx.labOrder.findFirstOrThrow({ where: { id, ...inScope(req) }, include: orderInclude });
      if (seesResults(req)) await noteView(tx, req, "lab.view", "lab_order", id, { patientId: o.patientId });
      // Whether the patient was sent a message that the report is ready: this version's, not an earlier one's.
      const notice = o.status === "RELEASED" ? await tx.message.findFirst({ where: { dedupeKey: o.reportVersion > 1 ? `report:${id}:v${o.reportVersion}` : `report:${id}` }, select: { status: true, createdAt: true, sentAt: true } }) : null;
      return { ...visible(req, o), notice };
    });
  });

  // The last released result of the same tests, to compare with while typing. One value per test, whatever branch it was measured in.
  app.get("/lab/orders/:id/previous", { preHandler: [staffGuard("lab:read"), staffGuard("clinical:read", "lab:write", "lab:verify")] }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const o = await tx.labOrder.findFirst({ where: { id, ...inScope(req) }, select: { patientId: true, createdAt: true, items: { select: { id: true, testId: true } } } });
      if (!o) throw httpError(404, "Order not found");
      const rows = await tx.labOrderItem.findMany({
        where: { testId: { in: o.items.map((i) => i.testId) }, resultedAt: { not: null }, order: { patientId: o.patientId, status: "RELEASED", createdAt: { lt: o.createdAt }, NOT: { id } } },
        select: { testId: true, resultValue: true, resultText: true, unit: true, flag: true, resultedAt: true, order: { select: { orderNo: true, createdAt: true } } }, orderBy: { order: { createdAt: "desc" } }, take: 200,
      });
      return o.items.flatMap((i) => { const r = rows.find((x) => x.testId === i.testId); return r ? [{ itemId: i.id, value: r.resultValue === null ? r.resultText : String(Number(r.resultValue)), numeric: r.resultValue !== null, unit: r.unit, flag: r.flag, at: r.resultedAt, orderNo: r.order.orderNo }] : []; });
    });
  });

  // What stands beside the entry form: values an analyser sent for this tube that nobody has accepted yet, and what is wrong with the controls.
  app.get("/lab/orders/:id/bench", { preHandler: [staffGuard("lab:read"), staffGuard("lab:write", "lab:verify")] }, async (req) => {
    const { id } = idParam.parse(req.params), tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const o = await tx.labOrder.findFirst({ where: { id, ...inScope(req) }, include: { items: true } });
      if (!o) throw httpError(404, "Order not found");
      const working = ["COLLECTED", "RESULTED"].includes(o.status), s = await getLabSettings(tx, tenantId);
      const rows = working ? await tx.labMachineResult.findMany({ where: { orderId: id, status: "WAITING" }, orderBy: [{ receivedAt: "desc" }, { observedAt: { sort: "desc", nulls: "last" } }], select: { id: true, itemId: true, resultValue: true, resultText: true, rawValue: true, rawUnit: true, rawFlags: true, note: true, observedAt: true, receivedAt: true, machine: { select: { name: true } } } }) : [];
      const tests = await tx.labTest.findMany({ where: { id: { in: o.items.map((i) => i.testId) }, deltaPercent: { not: null } }, select: { id: true, deltaPercent: true } });
      return {
        fromMachine: rows.map(({ machine, resultValue, resultText, ...r }) => ({ ...r, machine: machine.name, value: resultValue === null ? resultText : String(Number(resultValue)) })),
        deltas: o.items.flatMap((i) => { const t = tests.find((x) => x.id === i.testId); return t ? [{ itemId: i.id, percent: t.deltaPercent! }] : []; }),
        qc: working ? await qcOfOrder(tx, o, s) : [], qcBlocksRelease: s.qcBlocksRelease,
      };
    });
  });

  // Every value ever entered on an order, who entered it and why it changed, with each issue of the report.
  app.get("/lab/orders/:id/history", { preHandler: [staffGuard("lab:read"), staffGuard("clinical:read", "lab:write", "lab:verify")] }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { revisions, versions } = await withTenant(db, staff(req).tid, async (tx) => {
      const o = await tx.labOrder.findFirst({ where: { id, ...inScope(req) }, select: { id: true } });
      if (!o) throw httpError(404, "Order not found");
      return {
        revisions: await tx.labResultRevision.findMany({ where: { orderId: id }, include: { item: { select: { testName: true } } }, orderBy: [{ itemId: "asc" }, { revision: "asc" }] }),
        versions: await tx.labReportVersion.findMany({ where: { orderId: id }, orderBy: { version: "asc" } }),
      };
    });
    const people = await db.identity.findMany({ where: { id: { in: [...new Set([...revisions.map((r) => r.enteredBy), ...versions.map((v) => v.issuedBy)].filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } });
    const name = (x: string | null) => (x ? people.find((p) => p.id === x)?.fullName ?? null : null);
    return {
      revisions: revisions.map(({ item, tenantId: _t, ...r }) => ({ ...r, testName: item.testName, enteredByName: name(r.enteredBy) })),
      versions: versions.map((v) => ({ version: v.version, reason: v.reason, verification: v.verification, issuedAt: v.issuedAt, issuedByName: name(v.issuedBy) })),
    };
  });

  // Walk-in or desk order (the doctor's in-visit order is POST /appointments/:id/lab-orders).
  app.post("/lab/orders", { config: { care: inHouseCare }, preHandler: staffGuard("lab:write") }, async (req, reply) => {
    const input = walkInLabOrderInput.parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = await prefixOf(db, tenantId);
    return once(db, req, reply, 201, async (tx) => {
      if (!(await tx.patient.findFirst({ where: { id: input.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      return createLabOrder(tx, { tenantId, prefix, branch: { id: req.access!.branchId, code: req.access!.branchCode }, patientId: input.patientId, testIds: input.testIds, orderedBy: staff(req).sub, payment: input.payment, sampleBarcode: input.sampleBarcode, clinicalNotes: input.clinicalNotes });
    });
  });

  /** Runs one step on one order, alone: the order is locked first, so what the step checks is still true when it writes. */
  const onOrder = <T>(req: FastifyRequest, fn: (tx: TenantTx, order: LockedOrder, tenantId: string) => Promise<T>) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => fn(tx, await lockOrder(tx, id, req.access!.branchIds), staff(req).tid));
  };

  app.post("/lab/orders/:id/collect", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const body = z.object({ sampleBarcode: z.string().trim().max(40).optional() }).parse(req.body ?? {});
    return onOrder(req, (tx, order, tenantId) => collectSample(tx, { tenantId, order, by: staff(req).sub, sampleBarcode: body.sampleBarcode || undefined }));
  });

  // Up to release, a bad sample can be sent back. Values read from it are withdrawn, so none of them can end up on the report.
  app.post("/lab/orders/:id/sample-reject", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const { reason } = sampleRejectInput.parse(req.body);
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["COLLECTED", "RESULTED"].includes(o.status)) throw httpError(409, o.status === "RELEASED" ? "The report is already released. Amend it instead." : "Only collected samples can be rejected");
      const withdrawn = o.items.filter(hasResult).length;
      await withdrawResults(tx, { tenantId, order: o, by: staff(req).sub, reason });
      // What another laboratory had was this sample. The new one has to be sent again.
      await tx.labOrderItem.updateMany({ where: { orderId: o.id, outsideLab: { not: null } }, data: { outsideLab: null, outsideSentAt: null, outsideSentBy: null, outsideReceivedAt: null, outsideReceivedBy: null, outsideDocumentId: null } });
      await dropWaiting(tx, o.id, staff(req).sub, `Sample rejected: ${reason}`);
      await audit(tx, req, "lab.sample_reject", "lab_order", o.id, { reason, withdrawn, sampleBarcode: o.sampleBarcode });
      return tx.labOrder.update({ where: { id: o.id }, data: { status: "ORDERED", collectedAt: null, rejectionReason: reason }, include: orderInclude });
    });
  });

  // Enter or correct results before release. Numeric results are flagged against the limits copied onto the order.
  app.put("/lab/orders/:id/results", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const { results, reason } = labResultsInput.parse(req.body);
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["COLLECTED", "RESULTED"].includes(o.status)) throw httpError(409, o.status === "ORDERED" ? "Collect the sample first" : o.status === "CANCELLED" ? "This order was cancelled" : "Results are locked once released. A person who verifies reports can amend it.");
      await saveResults(tx, { tenantId, order: o, rows: results, by: staff(req).sub, reason });
      await settleWaiting(tx, { order: o, rows: results, by: staff(req).sub });
      const items = await tx.labOrderItem.findMany({ where: { orderId: o.id } });
      return tx.labOrder.update({ where: { id: o.id }, data: { status: items.every(hasResult) ? "RESULTED" : "COLLECTED" }, include: orderInclude });
    });
  });

  // A test this laboratory does not do itself: which laboratory has the sample, since when, and the report that came back.
  app.post("/lab/orders/:id/outside", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const i = labOutsideInput.parse(req.body), sentAt = i.sentAt ?? new Date();
    if (sentAt.getTime() > Date.now() + 60_000) throw httpError(400, "The day it was sent cannot be in the future");
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["COLLECTED", "RESULTED"].includes(o.status)) throw httpError(409, o.status === "ORDERED" ? "Take the sample first" : "This order is finished");
      const items = pick(o, i.itemIds);
      if (items.some(hasResult)) throw httpError(409, "A result is already entered for this test. Nothing needs to be sent out.");
      await tx.labOrderItem.updateMany({ where: { tenantId, id: { in: i.itemIds } }, data: { outsideLab: i.lab, outsideSentAt: sentAt, outsideSentBy: staff(req).sub, outsideReceivedAt: null, outsideReceivedBy: null, outsideDocumentId: null } });
      await audit(tx, req, "lab.outside_sent", "lab_order", o.id, { lab: i.lab, items: i.itemIds });
      return tx.labOrder.findUniqueOrThrow({ where: { id: o.id }, include: orderInclude });
    });
  });
  // The report is a file in the patient's record. Values can still be typed from it; without any, the result says where to read it, and somebody checks it like every other.
  app.post("/lab/orders/:id/outside/received", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const i = labOutsideBackInput.parse(req.body), at = i.receivedAt ?? new Date();
    if (at.getTime() > Date.now() + 60_000) throw httpError(400, "The day it came back cannot be in the future");
    return onOrder(req, async (tx, o, tenantId) => {
      if (!["COLLECTED", "RESULTED"].includes(o.status)) throw httpError(409, "This order is finished");
      const items = pick(o, i.itemIds);
      if (items.some((x) => !x.outsideLab)) throw httpError(409, "This test was not sent to another laboratory");
      if (i.documentId && !(await tx.patientDocument.count({ where: { id: i.documentId, patientId: o.patientId, removedAt: null } }))) throw httpError(404, "The report was not found in this patient's record");
      await tx.labOrderItem.updateMany({ where: { tenantId, id: { in: i.itemIds } }, data: { outsideReceivedAt: at, outsideReceivedBy: staff(req).sub, ...(i.documentId ? { outsideDocumentId: i.documentId } : {}) } });
      // Not for the patient's app yet: like every result, it waits for the release below.
      if (i.documentId) await tx.patientDocument.update({ where: { id: i.documentId }, data: { visibleToPatient: false } });
      if (i.documentId) await saveResults(tx, { tenantId, order: o, rows: items.filter((x) => !hasResult(x)).map((x) => ({ itemId: x.id, resultText: `See the report of ${x.outsideLab}` })), by: staff(req).sub });
      const now = await tx.labOrderItem.findMany({ where: { orderId: o.id } });
      await audit(tx, req, "lab.outside_received", "lab_order", o.id, { items: i.itemIds, ...(i.documentId ? { documentId: i.documentId } : {}) });
      return tx.labOrder.update({ where: { id: o.id }, data: { status: now.every(hasResult) ? "RESULTED" : "COLLECTED" }, include: orderInclude });
    });
  });

  // Verify and release. Someone other than whoever entered the results puts their name to the report. The bill must be paid, unless an owner/admin overrides.
  app.post("/lab/orders/:id/release", { config: { care: "always" }, preHandler: staffGuard("lab:verify") }, async (req) => {
    const { force, seen } = releaseInput.parse(req.body ?? {});
    const me = staff(req).sub;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    const others = async (branchId: string) => (await staffWith(tenant.id, "lab:verify")).filter((v) => v.id !== me && v.branchIds.includes(branchId)).map((v) => v.name ?? "a colleague");
    return onOrder(req, async (tx, o, tenantId) => {
      if (o.status !== "RESULTED" || !o.items.every(hasResult)) throw httpError(409, o.status === "RELEASED" ? "This report is already released" : "All results must be entered before release");
      if (seen?.some((s) => o.items.find((i) => i.id === s.itemId)?.revision !== s.revision)) throw httpError(409, "A result changed after you opened this order. Check it again before you release it.", { code: "RESULT_CHANGED" });
      // A value of the machine that nobody has looked at may say something else than the one that was typed.
      const waiting = await tx.labMachineResult.findFirst({ where: { orderId: o.id, status: "WAITING" }, select: { item: { select: { testName: true } } } });
      if (waiting) throw httpError(409, `The analyser sent a value for ${waiting.item!.testName} that nobody has accepted or sent back. A technician has to look at it first.`, { code: "MACHINE_WAITING" });
      const settings = await getLabSettings(tx, tenantId), qc = await qcOfOrder(tx, o, settings), held = settings.qcBlocksRelease ? qc.filter((q) => q.holds) : [];
      if (held.length) throw httpError(409, `Quality control holds this report back. ${held.map((q) => `${q.testName}: ${q.words}`).join(". ")}. Measure the control again, then release.`, { code: "QC_HOLD" });
      const enteredByMe = o.items.some((i) => i.resultedBy === me);
      if (enteredByMe && !settings.allowSameVerifier) {
        const who = await others(o.branchId);
        throw httpError(409, `You entered a result on this order, so someone else has to verify it. ${who.length ? `Ask ${who.slice(0, 4).join(", ")}.` : "Nobody else here can: the owner can give someone the Pathologist role, or allow one person to do both in the laboratory settings."}`, { code: "SAME_PERSON" });
      }
      // What a company pays later is not the patient's to pay, and their report does not wait for it.
      if (o.invoice && o.invoice.status !== "PAID" && (["VOID", "REFUNDED"].includes(o.invoice.status) || (await whoPays(tx, o.invoice)).patientDuePaise > 0)) {
        if (force) await need(req, "lab:release_override");
        if (!(force && may(req, "lab:release_override"))) throw httpError(409, "The bill is not paid yet. Collect payment before releasing the report.");
        await audit(tx, req, "lab.release_unpaid", "lab_order", o.id);
      }
      const verification = enteredByMe ? "SAME_PERSON" : "SECOND_PERSON";
      const now = new Date();
      await tx.labReportVersion.create({ data: { tenantId, orderId: o.id, version: 1, verification, issuedBy: me, issuedAt: now } });
      await audit(tx, req, "lab.release", "lab_order", o.id, { verification, ...(qc.length ? { controls: qc.map((q) => `${q.testName}: ${q.state}`) } : {}) });
      const released = await tx.labOrder.update({ where: { id: o.id }, data: { status: "RELEASED", releasedAt: now, releasedBy: me, reportVersion: 1, verification }, include: orderInclude });
      // The patient reads "See the report of ..." for a test done elsewhere, so that report goes out with this one.
      const papers = o.items.flatMap((i) => i.outsideDocumentId ?? []);
      if (papers.length) await tx.patientDocument.updateMany({ where: { id: { in: papers } }, data: { visibleToPatient: true } });
      await reportReady(tx, tenant, { id: o.id, orderNo: o.orderNo, patientId: o.patientId });
      return released;
    });
  });

  // Corrects a released report: the old value stays in the history and on the new report, which goes out as the next version.
  app.post("/lab/orders/:id/amend", { config: { care: "always" }, preHandler: staffGuard("lab:verify") }, async (req) => {
    const { results, reason } = labAmendInput.parse(req.body);
    const me = staff(req).sub;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return onOrder(req, async (tx, o, tenantId) => {
      if (o.status !== "RELEASED") throw httpError(409, "Only a released report can be amended. Correct the result instead.");
      const version = o.reportVersion + 1;
      const now = new Date();
      const changed = await saveResults(tx, { tenantId, order: o, rows: results, by: me, reason, amendVersion: version });
      if (changed.length === 0) throw httpError(400, "Nothing was changed");
      // Correcting your own entry is the case where nobody else has looked at either value.
      const own = changed.some((i) => i.resultedBy === me);
      if (own && !(await getLabSettings(tx, tenantId)).allowSameVerifier) throw httpError(409, "You entered the value that is being corrected, so someone else has to amend the report.", { code: "SAME_PERSON" });
      const verification = own ? "SAME_PERSON" : "AMENDER";
      await tx.labReportVersion.create({ data: { tenantId, orderId: o.id, version, reason, verification, issuedBy: me, issuedAt: now } });
      await audit(tx, req, "lab.amend", "lab_order", o.id, { version, reason, verification, items: changed.map((i) => i.id) });
      const amended = await tx.labOrder.update({ where: { id: o.id }, data: { reportVersion: version, verification }, include: orderInclude });
      await reportReady(tx, tenant, { id: o.id, orderNo: o.orderNo, patientId: o.patientId }, version);
      return amended;
    });
  });

  // Only an order nothing has been measured on can be cancelled. Once a sample has been taken, the reason is needed.
  app.post("/lab/orders/:id/cancel", { config: { care: "always" }, preHandler: staffGuard("lab:write") }, async (req) => {
    const { reason } = labCancelInput.parse(req.body ?? {});
    return onOrder(req, async (tx, o) => {
      if (!["ORDERED", "COLLECTED"].includes(o.status)) throw httpError(409, "Only orders without results can be cancelled");
      if (o.items.some(hasResult)) throw httpError(409, "Results have been entered on this order, so it cannot be cancelled. If the sample was bad, reject the sample.");
      if (o.status === "COLLECTED" && (!reason || reason.length < 3)) throw httpError(400, "The sample has been taken. Say why the order is cancelled.", { code: "REASON_REQUIRED" });
      if (o.invoice && o.invoice.status !== "VOID") {
        // Checked and voided in one step: a payment taken at the desk at the same moment is not lost.
        const voided = await tx.invoice.updateMany({ where: { id: o.invoice.id, paidPaise: 0 }, data: { status: "VOID", voidedAt: new Date(), voidedBy: staff(req).sub, voidReason: reason || "Lab order cancelled" } });
        // A bill that was paid and then refunded in full is settled already.
        if (voided.count === 0 && (await tx.invoice.count({ where: { id: o.invoice.id, status: "REFUNDED" } })) === 0) throw httpError(409, "This order has been paid for. Refund the bill first (owner or admin), then cancel the order.");
        if (voided.count) await releaseForVoid(tx, { invoiceId: o.invoice.id, by: staff(req).sub });
        if (voided.count) await issueCreditNote(tx, { tenantId: staff(req).tid, invoiceId: o.invoice.id, kind: "VOID", reason: reason || "Lab order cancelled", by: staff(req).sub });
      }
      // For an inpatient the tests are on the running charges instead of a bill of their own.
      const onStay = { sourceType: "LAB", sourceId: { in: o.items.map((i) => i.id) } };
      if (await tx.admissionCharge.count({ where: { ...onStay, status: "BILLED" } })) throw httpError(409, "These tests are already on the final inpatient bill; ask the owner to handle the refund");
      await tx.admissionCharge.updateMany({ where: { ...onStay, status: "PENDING" }, data: { status: "WAIVED", reason: "Lab order cancelled", decidedBy: staff(req).sub, decidedAt: new Date() } });
      await releaseUses(tx, { labOrderId: o.id }, staff(req).sub, "The test order was cancelled");
      await dropWaiting(tx, o.id, staff(req).sub, "The order was cancelled");
      await audit(tx, req, "lab.cancel", "lab_order", o.id, { reason: reason || null, from: o.status });
      return tx.labOrder.update({ where: { id: o.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: staff(req).sub, cancelReason: reason || null }, include: orderInclude });
    });
  });

  app.get("/lab/stats", { preHandler: staffGuard("lab:read") }, async (req) => {
    return withTenant(db, staff(req).tid, async (tx) => {
      const count = await tx.$queryRaw<{ status: string; n: number }[]>`SELECT status::text AS status, count(*)::int AS n FROM hms.lab_orders WHERE tenant_id = ${staff(req).tid}::uuid AND branch_id = ANY (${req.access!.branchIds}::uuid[]) GROUP BY 1`;
      const [ordered, collected, resulted, released] = ["ORDERED", "COLLECTED", "RESULTED", "RELEASED"].map((s) => count.find((c) => c.status === s)?.n ?? 0);
      const [critical] = await Promise.all([
        tx.labResultAlert.count({ where: { AND: [alertScope(req), { status: "OPEN", kind: "CRITICAL" }] } }), // still waiting for someone
      ]);
      // Late: longer in the laboratory than its slowest test is meant to take, counted from when the sample was taken.
      const [t] = await tx.$queryRaw<{ late: number; today: number; week: number; week_on_time: number }[]>`
        WITH o AS (SELECT o.status::text AS status, o.released_at, o.collected_at + make_interval(hours => (SELECT coalesce(max(t.turnaround_hours), 24) FROM hms.lab_order_items i JOIN hms.lab_tests t ON t.tenant_id = i.tenant_id AND t.id = i.test_id WHERE i.order_id = o.id)::int) AS due
          FROM hms.lab_orders o WHERE o.tenant_id = ${staff(req).tid}::uuid AND o.branch_id = ANY (${req.access!.branchIds}::uuid[]) AND o.collected_at IS NOT NULL
            AND (o.status IN ('COLLECTED', 'RESULTED') OR (o.status = 'RELEASED' AND o.released_at > now() - interval '7 days')))
        SELECT count(*) FILTER (WHERE status <> 'RELEASED' AND due < now())::int AS late, count(*) FILTER (WHERE status = 'RELEASED' AND released_at >= ${dayRange(todayIst()).from})::int AS today,
          count(*) FILTER (WHERE status = 'RELEASED')::int AS week, count(*) FILTER (WHERE status = 'RELEASED' AND released_at <= due)::int AS week_on_time FROM o`;
      return { ordered, collected, resulted, released, critical, late: t!.late, releasedToday: t!.today, releasedWeek: t!.week, onTimeWeek: t!.week_on_time };
    });
  });

  app.get("/lab/orders/:id/report.pdf", { preHandler: staffGuard("lab:read") }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    // An unreleased report is for the people working on it, not for the counter to hand out.
    const { pdf, orderNo } = await labReport(db, staff(req).tid, { id, ...inScope(req) }, seesResults(req));
    await withTenant(db, staff(req).tid, (tx) => noteView(tx, req, "lab.report_view", "lab_order", id));
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `inline; filename="lab-report-${orderNo}.pdf"`)
      .send(pdf);
  });
}
