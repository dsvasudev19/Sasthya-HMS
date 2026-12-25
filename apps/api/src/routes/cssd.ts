import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { pageOf, pageParams } from "../paging";
import { addDaysTo, cycleInput, cycleRecall, cycleRelease, cycleResults, issueInput, istDate, returnInput, setInput, setPatch, STERILISING, steriliserInput, steriliserPatch } from "@hms/contracts";
import { withTenant, type InstrumentSet, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { inScope } from "../authz";
import { whileOn } from "../care";
import { featureGate } from "../gates";
import { staff, staffGuard } from "../guards";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { audit, codeOf, dayOf, DAY, idParam, labelPdf, namesOf, nextNo, period, sendCsv, sendPdf, stamp, toDate } from "../plant";
import { affectedBy, handOut, lockSet, nameless, setView } from "../sterile";
import { httpError } from "../util";

/** The sterile supply department: sets, loads, and where each set went. Gated as the "cssd" feature. */
export default async function cssdRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const gate = featureGate(db, "cssd");
  const read = { preHandler: [gate, staffGuard("cssd:read")] }, write = { preHandler: [gate, staffGuard("cssd:write")] };

  // ── sets ──
  app.get("/cssd/sets", read, async (req) => {
    const q = z.object({ q: z.string().trim().max(60).optional(), status: z.enum(["TO_PROCESS", "IN_CYCLE", "STERILE", "ISSUED", "RECALLED", "EXPIRED"]).optional(), all: z.enum(["1"]).optional(), ...pageParams }).parse(req.query);
    const today = toDate(istDate())!;
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => {
      const where: Prisma.InstrumentSetWhereInput = { ...inScope(req), ...(q.all ? {} : { active: true }), ...(q.status ? { status: q.status === "EXPIRED" ? "STERILE" : q.status } : {}), ...(q.q ? { OR: [{ setNo: { contains: q.q, mode: "insensitive" } }, { name: { contains: q.q, mode: "insensitive" } }, { department: { contains: q.q, mode: "insensitive" } }] } : {}) };
      // "Sterile" and "past the date" are told apart by the date of the pack, so the database has to know which packs are past it before it can cut a page.
      if (q.page && (q.status === "STERILE" || q.status === "EXPIRED")) {
        const current = (await tx.instrumentSet.findMany({ where, select: { currentPackId: true } })).map((s) => s.currentPackId).filter((x): x is string => !!x);
        const past = (await tx.sterilePack.findMany({ where: { id: { in: current }, sterileUntil: { lt: today } }, select: { id: true } })).map((p) => p.id);
        where.AND = q.status === "EXPIRED" ? { currentPackId: { in: past } } : { OR: [{ currentPackId: null }, { currentPackId: { notIn: past } }] };
      }
      const sets = await tx.instrumentSet.findMany({ where, orderBy: { setNo: "asc" }, ...(q.page ? pageOf(q) : { skip: 0, take: 1000 }) });
      const packs = new Map((await tx.sterilePack.findMany({ where: { id: { in: sets.map((s) => s.currentPackId).filter((x): x is string => !!x) } }, include: { cycle: { select: { id: true, cycleNo: true } } } })).map((p) => [p.id, p]));
      const out = new Map((await tx.sterileIssue.findMany({ where: { setId: { in: sets.map((s) => s.id) }, returnedAt: null }, select: { id: true, setId: true, toKind: true, toName: true, issuedAt: true } })).map((i) => [i.setId, i]));
      return { rows: sets.map((s) => setView(s, packs.get(s.currentPackId ?? ""), out.get(s.id), today)), total: q.page ? await tx.instrumentSet.count({ where }) : 0 };
    });
    if (q.page) return { rows, total };
    return q.status === "EXPIRED" ? rows.filter((r) => r.expired) : q.status === "STERILE" ? rows.filter((r) => !r.expired) : rows;
  });
  app.post("/cssd/sets", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const i = setInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const s = await tx.instrumentSet.create({ data: { tenantId, branchId: req.access!.branchId, setNo: await nextNo(tx, tenantId, "SS"), ...i, createdBy: sub } });
      await audit(tx, req, "cssd.set.create", "instrument_set", s.id, { setNo: s.setNo, name: s.name });
      return s;
    }));
  });
  app.patch("/cssd/sets/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = setPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await lockSet(tx, { id }, req.access!.branchIds);
      if (i.active === false && !["TO_PROCESS", "RECALLED"].includes(s.status)) throw httpError(409, "Take the set back before you retire it");
      const after = await tx.instrumentSet.update({ where: { id }, data: i });
      // The old list is kept here: a set opened last month held what it held then.
      await audit(tx, req, "cssd.set.update", "instrument_set", id, { before: Object.fromEntries(Object.keys(i).map((k) => [k, s[k as keyof InstrumentSet]])), after: i });
      return after;
    });
  });
  app.get("/cssd/sets/:id", read, async (req) => {
    const { id } = idParam.parse(req.params);
    const d = await withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.instrumentSet.findFirst({ where: { id, ...inScope(req) }, include: { sterilePacks: { include: { cycle: { select: { id: true, cycleNo: true, status: true, startedAt: true, steriliser: { select: { name: true } } } } }, orderBy: { createdAt: "desc" }, take: 100 }, sterileIssues: { include: { surgery: { select: { id: true, procedure: true, scheduledStart: true, patient: { select: { fullName: true, patientNo: true } } } } }, orderBy: { issuedAt: "desc" }, take: 100 } } });
      if (!s) throw httpError(404, "Set not found");
      return s;
    });
    const who = await namesOf(db, d.sterileIssues.flatMap((i) => [i.issuedBy, i.returnedBy]));
    const { sterilePacks, sterileIssues, ...s } = d;
    return { ...setView(s, sterilePacks.find((p) => p.id === s.currentPackId), sterileIssues.find((i) => !i.returnedAt), toDate(istDate())!), packs: sterilePacks.map((p) => ({ ...p, sterileUntil: dayOf(p.sterileUntil) })), issues: sterileIssues.map((i) => ({ ...i, surgery: nameless(req, i.surgery), issuedByName: who.get(i.issuedBy) ?? null, returnedByName: i.returnedBy ? who.get(i.returnedBy) ?? null : null })) };
  });
  app.get("/cssd/sets/:id/label.pdf", read, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const s = await withTenant(db, staff(req).tid, async (tx) => { const s = await tx.instrumentSet.findFirst({ where: { id, ...inScope(req) } }); return s && { ...s, pack: s.currentPackId ? await tx.sterilePack.findUnique({ where: { id: s.currentPackId }, include: { cycle: { select: { cycleNo: true, loadNo: true, status: true } } } }) : null }; });
    if (!s) throw httpError(404, "Set not found");
    // The date goes on only once the load is released. Before that a label would promise something nobody has checked.
    const sterile = s.pack && s.status === "STERILE" && s.pack.cycle.status === "RELEASED";
    return sendPdf(reply, s.setNo, await labelPdf({ code: s.setNo, title: s.name, lines: sterile ? [`Load ${s.pack!.cycle.cycleNo}${s.pack!.cycle.loadNo ? ` (${s.pack!.cycle.loadNo})` : ""}`, `STERILE UNTIL ${dayOf(s.pack!.sterileUntil)}`] : [s.department ?? "", ""] }));
  });

  // ── sterilisers ──
  app.get("/cssd/sterilisers", read, async (req) => withTenant(db, staff(req).tid, (tx) => tx.steriliser.findMany({ where: inScope(req), include: { asset: { select: { assetNo: true, name: true, status: true } } }, orderBy: [{ active: "desc" }, { name: "asc" }] })));
  const checkAsset = async (tx: TenantTx, assetId: string | null | undefined, branchId: string) => { if (assetId && !(await tx.asset.findFirst({ where: { id: assetId, branchId } }))) throw httpError(404, "That equipment is not in this branch's register"); };
  const twice = (e: unknown) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "This branch already has a steriliser with that name") : e; };
  app.post("/cssd/sterilisers", { ...write, config: { care: "normal" } }, async (req, reply) => {
    const i = steriliserInput.parse(req.body);
    const tenantId = staff(req).tid;
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => { await checkAsset(tx, i.assetId, req.access!.branchId); const s = await tx.steriliser.create({ data: { tenantId, branchId: req.access!.branchId, ...i } }); await audit(tx, req, "cssd.steriliser.create", "steriliser", s.id, { name: s.name }); return s; }).catch(twice));
  });
  app.patch("/cssd/sterilisers/:id", { ...write, config: { care: "continue" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = steriliserPatch.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const s = await tx.steriliser.findFirst({ where: { id, ...inScope(req) } });
      if (!s) throw httpError(404, "Steriliser not found");
      await checkAsset(tx, i.assetId, s.branchId);
      await audit(tx, req, "cssd.steriliser.update", "steriliser", id, i);
      return tx.steriliser.update({ where: { id }, data: i });
    }).catch(twice);
  });

  // ── loads ──
  app.get("/cssd/cycles", read, async (req) => {
    const q = z.object({ status: z.enum(["RUNNING", "RELEASED", "FAILED"]).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.sterileCycle.findMany({ where: { ...inScope(req), ...(q.status ? { status: q.status } : {}), ...olderThan(q.before) }, include: { steriliser: { select: { name: true, method: true } }, _count: { select: { sterilePacks: true } } }, orderBy: NEWEST_FIRST, take: 100 }));
    const who = await namesOf(db, rows.map((r) => r.operatorId));
    return rows.map(({ _count, ...r }) => ({ ...r, temperatureC: r.temperatureC === null ? null : Number(r.temperatureC), sets: _count.sterilePacks, operatorName: who.get(r.operatorId) ?? null }));
  });
  const cycleOf = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    const c = await tx.sterileCycle.findFirst({ where: { id, ...inScope(req) }, include: { steriliser: { select: { name: true, method: true } }, sterilePacks: { include: { set: { select: { id: true, setNo: true, name: true } } }, orderBy: { createdAt: "asc" } } } });
    if (!c) throw httpError(404, "Load not found");
    const affected = (await affectedBy(tx, id)).map((a) => ({ ...a, surgery: nameless(req, a.surgery) })), who = await namesOf(db, [c.operatorId, c.releasedBy, c.failedBy]);
    const name = (x: string | null) => (x ? who.get(x) ?? null : null);
    return { ...c, temperatureC: c.temperatureC === null ? null : Number(c.temperatureC), sterilePacks: undefined, packs: c.sterilePacks.map((p) => ({ ...p, sterileUntil: dayOf(p.sterileUntil) })), affected, operatorName: name(c.operatorId), releasedByName: name(c.releasedBy), failedByName: name(c.failedBy) };
  };
  app.get("/cssd/cycles/:id", read, async (req) => { const { id } = idParam.parse(req.params); return withTenant(db, staff(req).tid, (tx) => cycleOf(tx, req, id)); });

  app.post("/cssd/cycles", { ...write, config: { care: "continue" } }, async (req, reply) => {
    const { steriliserId, setIds, biologicalUsed, startedAt = new Date(), ...i } = cycleInput.parse(req.body);
    const { tid: tenantId, sub } = staff(req);
    if (startedAt.getTime() > Date.now() + 5 * 60_000) throw httpError(400, "The load cannot start in the future");
    if (startedAt.getTime() < Date.now() - 3 * DAY) throw httpError(400, "A load can be entered up to three days late");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      const m = await tx.steriliser.findFirst({ where: { id: steriliserId, active: true, branchId: req.access!.branchId }, include: { asset: true } });
      if (!m) throw httpError(404, "Steriliser not found");
      if (m.asset && m.asset.status !== "WORKING") throw httpError(409, `${m.name} is ${m.asset.status === "DOWN" ? "out of order" : "condemned"} in the equipment register${m.asset.statusNote ? `: ${m.asset.statusNote}` : ""}`, { code: "EQUIPMENT_DOWN" });
      const ids = [...new Set(setIds)].sort();
      const c = await tx.sterileCycle.create({ data: { ...i, tenantId, branchId: m.branchId, cycleNo: await nextNo(tx, tenantId, "SC"), steriliserId, startedAt, biological: biologicalUsed ? "PENDING" : "NOT_USED", operatorId: sub } });
      for (const id of ids) { // in one order, so that two loads sharing a set wait for each other instead of blocking
        const s = await lockSet(tx, { id }, [m.branchId]);
        if (!s.active) throw httpError(409, `${s.setNo} is retired`);
        if (s.status === "IN_CYCLE" || s.status === "ISSUED") throw httpError(409, `${s.setNo} is ${s.status === "ISSUED" ? "still out. Take it back first" : "already in another load"}`);
        // A set can be done again while it still counts as sterile, for example when its wrap is torn. Its old load then no longer holds it.
        if (s.currentPackId && s.status === "STERILE") await tx.sterilePack.update({ where: { id: s.currentPackId }, data: { status: "REPLACED" } });
        const p = await tx.sterilePack.create({ data: { tenantId, cycleId: c.id, setId: id, contents: s.contents as Prisma.InputJsonValue, sterileUntil: toDate(addDaysTo(istDate(startedAt), s.shelfLifeDays))! } });
        await tx.instrumentSet.update({ where: { id }, data: { status: "IN_CYCLE", currentPackId: p.id } });
      }
      await audit(tx, req, "cssd.cycle.start", "sterile_cycle", c.id, { cycleNo: c.cycleNo, sets: ids.length });
      return cycleOf(tx, req, c.id);
    }, { timeout: 20_000 }));
  });

  const lockCycle = async (tx: TenantTx, req: FastifyRequest, id: string) => {
    await tx.$queryRaw`SELECT id FROM hms.sterile_cycles WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.sterileCycle.findFirst({ where: { id, ...inScope(req) } });
    if (!c) throw httpError(404, "Load not found");
    return c;
  };
  /** The load did not sterilise: what is on the shelf or still in the machine is quarantined, what is out has to come back, and the operations are listed. */
  const failCycle = async (tx: TenantTx, req: FastifyRequest, c: { id: string; cycleNo: string; branchId: string }, reason: string, readings: Prisma.SterileCycleUpdateInput = {}) => {
    const { tid: tenantId, sub } = staff(req);
    await tx.sterileCycle.update({ where: { id: c.id }, data: { ...readings, status: "FAILED", failReason: reason, failedAt: new Date(), failedBy: sub } });
    const packs = await tx.sterilePack.findMany({ where: { cycleId: c.id, status: { in: ["LOADED", "STERILE", "ISSUED"] } }, orderBy: { setId: "asc" } });
    await tx.sterilePack.updateMany({ where: { id: { in: packs.map((p) => p.id) } }, data: { status: "RECALLED" } });
    await tx.instrumentSet.updateMany({ where: { currentPackId: { in: packs.map((p) => p.id) }, status: { in: ["IN_CYCLE", "STERILE"] } }, data: { status: "RECALLED" } });
    const hit = await affectedBy(tx, c.id);
    if (hit.length) await tx.task.create({ data: { tenantId, branchId: c.branchId, title: `Recall ${c.cycleNo}: ${hit.length} set${hit.length === 1 ? " was" : "s were"} given out`, details: `${reason}. Bring back what is still out, and tell the surgeons of the operations listed on the load.`, priority: "URGENT", createdBy: sub, assignedTo: sub } });
    await audit(tx, req, "cssd.recall", "sterile_cycle", c.id, { cycleNo: c.cycleNo, reason, sets: packs.length, givenOut: hit.length });
  };

  app.post("/cssd/cycles/:id/results", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { chemical, biological, endedAt, ...i } = cycleResults.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockCycle(tx, req, id);
      if (c.status === "FAILED") throw httpError(409, "This load has failed. Its record is closed.");
      if (endedAt && (endedAt < c.startedAt || endedAt.getTime() > Date.now() + 5 * 60_000)) throw httpError(400, "Check the end time");
      if (c.status === "RELEASED" && (endedAt || Object.values(i).some((v) => v !== undefined) || (chemical && chemical !== c.chemical))) throw httpError(409, "The load is released. Only the biological indicator can still be added.");
      if (chemical && c.chemical !== "PENDING" && chemical !== c.chemical) throw httpError(409, `The chemical indicator was already read as ${c.chemical.toLowerCase()}`);
      if (biological && c.biological === "NOT_USED") throw httpError(409, "No biological indicator was put in this load");
      if (biological && c.biological !== "PENDING" && biological !== c.biological) throw httpError(409, `The biological indicator was already read as ${c.biological.toLowerCase()}`);
      const readings = { ...i, ...(endedAt ? { endedAt } : {}), ...(chemical ? { chemical, endedAt: endedAt ?? c.endedAt ?? new Date() } : {}), ...(biological ? { biological } : {}) };
      await audit(tx, req, "cssd.cycle.results", "sterile_cycle", id, { chemical, biological });
      // The failed reading and the recall are one step: at no moment is a load both failed and released.
      if (chemical === "FAIL" || biological === "FAIL") await failCycle(tx, req, c, `${chemical === "FAIL" ? "Chemical" : "Biological"} indicator failed`, readings);
      else await tx.sterileCycle.update({ where: { id }, data: readings });
      return cycleOf(tx, req, id);
    });
  });
  app.post("/cssd/cycles/:id/release", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { earlyReason } = cycleRelease.parse(req.body ?? {});
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockCycle(tx, req, id);
      if (c.status !== "RUNNING") throw httpError(409, c.status === "RELEASED" ? "This load is already released" : "This load has failed");
      if (c.chemical !== "PASS") throw httpError(409, "Read the chemical indicator first");
      if (c.biological === "PENDING" && (earlyReason ?? "").length < 3) throw httpError(409, "The biological indicator has not been read. Wait for it, or say why the load is needed now.", { code: "BIOLOGICAL_PENDING" });
      await tx.sterileCycle.update({ where: { id }, data: { status: "RELEASED", releasedAt: new Date(), releasedBy: staff(req).sub, earlyReason: c.biological === "PENDING" ? earlyReason : null } });
      const packs = (await tx.sterilePack.findMany({ where: { cycleId: id, status: "LOADED" }, select: { id: true } })).map((p) => p.id);
      await tx.sterilePack.updateMany({ where: { id: { in: packs } }, data: { status: "STERILE" } });
      await tx.instrumentSet.updateMany({ where: { currentPackId: { in: packs }, status: "IN_CYCLE" }, data: { status: "STERILE" } });
      await audit(tx, req, "cssd.cycle.release", "sterile_cycle", id, { cycleNo: c.cycleNo, early: c.biological === "PENDING" ? earlyReason : undefined });
      return cycleOf(tx, req, id);
    });
  });
  app.post("/cssd/cycles/:id/recall", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = cycleRecall.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const c = await lockCycle(tx, req, id);
      if (c.status === "FAILED") throw httpError(409, "This load was already recalled");
      await failCycle(tx, req, c, reason);
      return cycleOf(tx, req, id);
    });
  });

  // ── out and back ──
  app.get("/cssd/issues", read, async (req) => {
    const q = z.object({ show: z.enum(["out", "back"]).default("out") }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, (tx) => tx.sterileIssue.findMany({ where: { ...inScope(req), returnedAt: q.show === "out" ? null : { not: null } }, include: { set: { select: { id: true, setNo: true, name: true } }, pack: { select: { status: true, cycle: { select: { id: true, cycleNo: true } } } }, surgery: { select: { id: true, procedure: true, scheduledStart: true } } }, orderBy: { issuedAt: "desc" }, take: 300 }));
    const who = await namesOf(db, rows.flatMap((r) => [r.issuedBy, r.returnedBy]));
    return rows.map((r) => ({ ...r, issuedByName: who.get(r.issuedBy) ?? null, returnedByName: r.returnedBy ? who.get(r.returnedBy) ?? null : null }));
  });
  app.post("/cssd/issues", { ...write, config: { care: whileOn("cssd") } }, async (req, reply) => {
    const { code, ...i } = issueInput.parse(req.body);
    return reply.code(201).send(await withTenant(db, staff(req).tid, async (tx) => { const s = await lockSet(tx, { setNo: codeOf(code) }, req.access!.branchIds); return handOut(tx, req, s, i); }));
  });
  app.post("/cssd/issues/:id/return", { ...write, config: { care: "always" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = returnInput.parse(req.body);
    return withTenant(db, staff(req).tid, async (tx) => {
      const found = await tx.sterileIssue.findFirst({ where: { id, ...inScope(req) } });
      if (!found) throw httpError(404, "Not found");
      await lockSet(tx, { id: found.setId }, req.access!.branchIds);
      const done = await tx.sterileIssue.updateMany({ where: { id, returnedAt: null }, data: { returnedAt: new Date(), returnedBy: staff(req).sub, returnedState: i.state, returnNote: i.note } });
      if (done.count === 0) throw httpError(409, "This set was already taken back");
      await tx.sterilePack.updateMany({ where: { id: found.packId, status: "ISSUED" }, data: { status: "RETURNED" } });
      await tx.instrumentSet.update({ where: { id: found.setId }, data: { status: "TO_PROCESS", currentPackId: null } });
      await audit(tx, req, "cssd.return", "instrument_set", found.setId, { state: i.state, note: i.note });
      return tx.sterileIssue.findUniqueOrThrow({ where: { id } });
    });
  });

  app.get("/cssd/overview", read, async (req) => withTenant(db, staff(req).tid, async (tx) => {
    const today = toDate(istDate())!, mine = { ...inScope(req), active: true };
    const [toProcess, inCycle, issued, recalled, running, early, sterile] = await Promise.all([
      tx.instrumentSet.count({ where: { ...mine, status: "TO_PROCESS" } }), tx.instrumentSet.count({ where: { ...mine, status: "IN_CYCLE" } }), tx.instrumentSet.count({ where: { ...mine, status: "ISSUED" } }), tx.instrumentSet.count({ where: { ...mine, status: "RECALLED" } }),
      tx.sterileCycle.count({ where: { ...inScope(req), status: "RUNNING" } }), tx.sterileCycle.count({ where: { ...inScope(req), status: "RELEASED", biological: "PENDING" } }), tx.instrumentSet.findMany({ where: { ...mine, status: "STERILE" }, select: { currentPackId: true } }),
    ]);
    const packs = await tx.sterilePack.findMany({ where: { id: { in: sterile.map((s) => s.currentPackId!).filter(Boolean) } }, select: { sterileUntil: true } });
    return { toProcess, inCycle, issued, recalled, running, awaitingBiological: early, sterile: packs.filter((p) => p.sterileUntil >= today).length, expired: packs.filter((p) => p.sterileUntil < today).length, expiringSoon: packs.filter((p) => p.sterileUntil >= today && p.sterileUntil.getTime() <= today.getTime() + 3 * DAY).length };
  }));

  // The register of loads, for an inspection.
  app.get("/cssd/cycles.csv", read, async (req, reply) => {
    const q = period.parse(req.query);
    const rows = await withTenant(db, staff(req).tid, async (tx) => { await audit(tx, req, "export.download", "report", "sterilising-loads", q); return tx.sterileCycle.findMany({ where: { ...inScope(req), startedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + DAY) } }, include: { steriliser: true, sterilePacks: { include: { set: { select: { setNo: true, name: true } } } } }, orderBy: { startedAt: "asc" } }); });
    const who = await namesOf(db, rows.flatMap((r) => [r.operatorId, r.releasedBy]));
    const w = (s: string) => ({ NOT_USED: "Not used", PENDING: "Not read", PASS: "Pass", FAIL: "Fail", RUNNING: "Not released", RELEASED: "Released", FAILED: "Failed" })[s] ?? s;
    return sendCsv(reply, `sterilising-loads-${q.from}-to-${q.to}`, ["Load", "Machine", "Method", "Load number on machine", "Programme", "Temperature (C)", "Pressure", "Minutes", "Started", "Ended", "Chemical indicator", "Biological indicator", "Biological lot", "Status", "Released early because", "Failed because", "Operator", "Released by", "Released", "Sets"],
      rows.map((r) => [r.cycleNo, r.steriliser.name, STERILISING[r.steriliser.method as keyof typeof STERILISING] ?? r.steriliser.method, r.loadNo, r.program, r.temperatureC === null ? "" : Number(r.temperatureC), r.pressure, r.exposureMinutes, stamp(r.startedAt), stamp(r.endedAt), w(r.chemical), w(r.biological), r.biologicalLot, w(r.status), r.earlyReason, r.failReason, who.get(r.operatorId) ?? "", r.releasedBy ? who.get(r.releasedBy) ?? "" : "", stamp(r.releasedAt), r.sterilePacks.map((p) => `${p.set.setNo} ${p.set.name}`).join("; ")]));
  });
}
