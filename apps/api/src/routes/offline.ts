import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { nextSeq, withTenant, type PrismaClient } from "@hms/db";
import { ceilingFor, getMoneySettings } from "@hms/db/money";
import { hasPermission, inScope } from "../authz";
import { consultationFee } from "../billing";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { choicesInput, computerAtDoor, deposit, envelope, findComputer, mayKeep, newComputerKey, offlineSettings, personKey, saveOfflineSettings, settleEntry, shown, takeEntry } from "../offline";
import { inUse, patientBrief } from "../patients";
import { allergyViews } from "../safety";
import { idleMinutes } from "../security";
import { startOfToday } from "../stock";
import { issuerOf } from "../tax";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";
import { drName, quoteVisit, seeingPatients } from "../visits";
import { hashToken } from "@hms/auth";
import { featuresOf, tenantInfo } from "../gates";

const idParam = z.object({ id: z.string().uuid() }), key = z.string().regex(/^[\w-]{20,100}$/);
const OFF = "Working through an internet cut is switched off for this hospital.";

/** Computers kept ready for an internet cut, what they hold, and what they send afterwards (docs/OFFLINE.md). */
export default async function offlineRoutes(app: FastifyInstance, { db, secret }: { db: PrismaClient; secret: string }) {
  const names = async (ids: (string | null)[]) => new Map((await db.identity.findMany({ where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((i) => [i.id, i.fullName]));

  // ── the hospital's decision, and the list of computers ──
  app.get("/offline/settings", { preHandler: staffGuard() }, async (req) => withTenant(db, staff(req).tid, (tx) => offlineSettings(tx, staff(req).tid)));
  app.put("/offline/settings", { config: { care: "normal" }, preHandler: staffGuard("offline:manage") }, async (req) => {
    const s = z.object({ on: z.boolean(), hours: z.number().int().min(4).max(72) }).parse(req.body), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      await saveOfflineSettings(tx, tenantId, s);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "offline.settings", entity: "tenant", entityId: tenantId, meta: s } });
      return s;
    });
  });
  app.get("/offline/computers", { preHandler: staffGuard("offline:manage") }, async (req) => {
    const p = z.object(pageParams).parse(req.query);
    const { rows, total } = await withTenant(db, staff(req).tid, async (tx) => ({
      rows: await tx.offlineComputer.findMany({ where: inScope(req), select: { id: true, code: true, label: true, createdAt: true, createdBy: true, lastContactAt: true, waiting: true, endedAt: true, branch: { select: { id: true, name: true } }, people: { select: { identityId: true, lastFilledAt: true } } }, orderBy: [{ endedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "desc" }], ...(p.page ? pageOf(p) : { skip: 0, take: 200 }) }),
      total: p.page ? await tx.offlineComputer.count({ where: inScope(req) }) : 0,
    }));
    const who = await names(rows.flatMap((r) => [r.createdBy, ...r.people.map((x) => x.identityId)]));
    const shownRows = rows.map(({ people, createdBy, ...r }) => ({ ...r, by: who.get(createdBy) ?? null, people: people.map((x) => ({ name: who.get(x.identityId) ?? null, lastFilledAt: x.lastFilledAt })) }));
    return p.page ? { rows: shownRows, total } : shownRows;
  });
  app.post("/offline/computers", { config: { care: "normal" }, preHandler: staffGuard("offline:manage") }, async (req, reply) => {
    const { label } = z.object({ label: z.string().trim().min(2).max(60) }).parse(req.body), { tid: tenantId, sub } = staff(req);
    if (req.access!.viewingAll) throw httpError(400, "Choose the branch this computer stands in first.");
    const mine = newComputerKey();
    const c = await withTenant(db, tenantId, async (tx) => {
      if (!(await offlineSettings(tx, tenantId)).on) throw httpError(409, OFF, { code: "OFF" });
      const code = String(await nextSeq(tx, tenantId, "offline-computer")).padStart(2, "0");
      const row = await tx.offlineComputer.create({ data: { tenantId, branchId: req.access!.branchId, code, label, keyHash: hashToken(mine), createdBy: sub, lastContactAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "offline.computer_added", entity: "offline_computer", entityId: row.id, meta: { code, label } } });
      return row;
    });
    return reply.code(201).send({ id: c.id, code: c.code, label: c.label, branchId: c.branchId, tenantId, key: mine });
  });
  app.delete("/offline/computers/:id", { config: { care: "always" }, preHandler: staffGuard("offline:manage") }, async (req) => {
    const { id } = idParam.parse(req.params), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const { count } = await tx.offlineComputer.updateMany({ where: { id, ...inScope(req), endedAt: null }, data: { endedAt: new Date(), endedBy: sub } });
      if (!count) throw httpError(404, "Computer not found, or already taken off the list");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "offline.computer_ended", entity: "offline_computer", entityId: id } });
      return { ok: true };
    });
  });

  // ── what one person needs on one computer ──
  /** The person's own key for what they left there, and nothing else: enough to send it after signing in again. */
  const own = z.object({ key });
  app.post("/offline/key", { config: { care: "always" }, preHandler: staffGuard("offline:use") }, async (req) => {
    const i = own.parse(req.body), { tid: tenantId, sub, sid } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      const c = await findComputer(tx, tenantId, i.key);
      if (!c) throw httpError(404, "This computer is not on the list");
      return { key: (await personKey(tx, secret, { tenantId, computerId: c.id, identityId: sub, sessionId: sid })).key };
    });
  });
  /** Today's list, and the stock of this branch: only what this person's own work needs, and only while the hospital wants it. */
  app.post("/offline/pack", { config: { care: "always" }, preHandler: staffGuard("offline:use") }, async (req) => {
    const i = own.parse(req.body), { tid: tenantId, sub, sid } = staff(req), today = todayIst(), { from, to } = dayRange(today);
    const doctors = hasPermission(req, "appointments:write") ? await seeingPatients(db, tenantId) : [], idle = await idleMinutes(tenantId, "web"), shop = featuresOf(await tenantInfo(db, tenantId)).includes("pharmacy") && hasPermission(req, "pharmacy:pos");
    return withTenant(db, tenantId, async (tx) => {
      const c = await findComputer(tx, tenantId, i.key), s = await offlineSettings(tx, tenantId);
      if (!c || c.endedAt) throw httpError(410, "This computer was taken off the list.", { code: "COMPUTER_ENDED" });
      if (!s.on) throw httpError(409, OFF, { code: "OFF" });
      if (req.access!.branchId !== c.branchId || req.access!.viewingAll) throw httpError(409, "This computer is kept ready for another branch.", { code: "OTHER_BRANCH", branchId: c.branchId });
      const mine = await personKey(tx, secret, { tenantId, computerId: c.id, identityId: sub, sessionId: sid });
      if (!mine.lastFilledAt || mine.lastFilledAt.getTime() < Date.now() - 12 * 3_600_000) await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "offline.filled", entity: "offline_computer", entityId: c.id } });
      await tx.offlineComputer.update({ where: { id: c.id }, data: { lastContactAt: new Date() } });

      const sees = hasPermission(req, "patients:read"), lists = sees && hasPermission(req, "appointments:read"), desk = lists && hasPermission(req, "appointments:write");
      const visits = sees ? await tx.appointment.findMany({ where: { branchId: c.branchId, scheduledAt: { gte: from, lt: to }, channel: "IN_PERSON", status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED"] } }, select: { id: true, patientId: true, doctorId: true, scheduledAt: true, tokenNo: true, status: true, provisionalNo: true }, orderBy: { scheduledAt: "asc" }, take: 1000 }) : [];
      const registered = desk ? await tx.patient.findMany({ where: { ...inUse, createdAt: { gte: from } }, select: { id: true }, take: 1000 }) : [];
      const people = await tx.patient.findMany({ where: { id: { in: [...new Set([...visits.map((v) => v.patientId), ...registered.map((p) => p.id)])] }, ...inUse }, select: patientBrief });
      const allergies = await allergyViews(tx, people.map((p) => p.id));
      const fees = new Map<string, { feePaise: number; coveredBy: string | null }>();
      if (desk) for (const v of visits.filter((v) => v.status === "SCHEDULED").slice(0, 300)) { const q = await quoteVisit(tx, { tenantId, branchId: c.branchId, patientId: v.patientId, doctorId: v.doctorId }); fees.set(v.id, { feePaise: q.feePaise, coveredBy: q.coveredBy }); }
      const any = desk ? (await consultationFee(tx, { tenantId, channel: "IN_PERSON" })).price : 0;
      const { seller } = await issuerOf(tx, tenantId, c.branchId), me = await tx.identity.findUnique({ where: { id: sub }, select: { fullName: true } });
      const batches = shop ? await tx.stockBatch.findMany({ where: { branchId: c.branchId, qtyOnHand: { gt: 0 }, expiryDate: { gt: startOfToday() } }, select: { id: true, medicineId: true, batchNo: true, expiryDate: true, qtyOnHand: true }, orderBy: [{ expiryDate: "asc" }, { receivedAt: "asc" }] }) : [];
      const medicines = shop ? await tx.medicine.findMany({ where: { active: true }, select: { id: true, name: true, genericName: true, strength: true, unitLabel: true, packSize: true, packLabel: true, pricePaise: true, gstPercent: true, taxCategory: true, scheduleClass: true, barcode: true, rack: true }, orderBy: { name: "asc" } }) : [];
      return {
        now: new Date(), day: today, hours: s.hours, idleMinutes: idle, key: mine.key, computer: { id: c.id, code: c.code, label: c.label, branchId: c.branchId },
        person: { id: sub, name: me?.fullName ?? null }, hospital: { name: seller.name, branch: seller.branch, address: seller.address, phone: seller.phone, licence: shop ? seller.drugLicence : "" },
        can: { list: lists, desk, register: desk && hasPermission(req, "patients:write"), fee: desk && hasPermission(req, "billing:write"), vitals: lists && hasPermission(req, "vitals:write"), sell: shop },
        doctors: desk ? doctors.filter((d) => !d.hasProfile || d.branchIds.length === 0 || d.branchIds.includes(c.branchId)).map((d) => ({ id: d.id, name: drName(d.name), feePaise: d.feeInPersonPaise ?? any })) : visits.length ? (await seeingPatients(db, tenantId)).map((d) => ({ id: d.id, name: drName(d.name), feePaise: 0 })) : [],
        anyDoctorFeePaise: any, visits: lists ? visits.map((v) => ({ ...v, ...(fees.get(v.id) ?? {}) })) : [], patients: people.map((p) => ({ ...p, allergy: allergies.get(p.id)! })),
        medicines: medicines.map((m) => ({ ...m, batches: batches.filter((b) => b.medicineId === m.id).map((b) => ({ id: b.id, no: b.batchNo, expiry: b.expiryDate.toISOString().slice(0, 10), qty: b.qtyOnHand })) })).filter((m) => m.batches.length),
        rules: shop ? (await tx.interactionRule.findMany({ where: { active: true } })).map((r) => ({ id: r.id, a: r.a, b: r.b, aLabel: r.aLabel, bLabel: r.bLabel, severity: r.severity, advice: r.advice, source: r.source })) : [],
        shiftId: shop ? (await tx.posShift.findFirst({ where: { branchId: c.branchId, openedBy: sub, closedAt: null }, select: { id: true } }))?.id ?? null : null,
        discountLimit: shop ? ceilingFor(await getMoneySettings(tx, tenantId), req.access!.roles) : 0,
      };
    });
  });

  // ── what was entered in the cut ──
  app.post("/offline/entries", { config: { care: "always" }, preHandler: staffGuard("offline:use") }, async (req) => {
    const i = z.object({ key, entry: envelope }).parse(req.body), { tid: tenantId } = staff(req);
    const c = await withTenant(db, tenantId, (tx) => findComputer(tx, tenantId, i.key));
    if (!c) throw httpError(404, "This computer is not on the list");
    return takeEntry(db, req, c, i.entry);
  });
  /** One's own; with the right to settle, everybody's in the branch. Those that need somebody come first, the newest first within each. */
  app.get("/offline/entries", { preHandler: staffGuard("offline:use", "offline:settle") }, async (req) => {
    const q = z.object({ show: z.enum(["open", "all"]).default("open"), ...pageParams }).parse(req.query), { show, page } = q, { tid: tenantId, sub } = staff(req);
    const where = { ...inScope(req), ...(hasPermission(req, "offline:settle") ? {} : { actorId: sub }) }, open = { ...where, status: { in: ["HELD", "LOOK"] } };
    const listed = show === "open" ? open : where;
    const { rows, waiting, total } = await withTenant(db, tenantId, async (tx) => ({ waiting: await tx.offlineEntry.count({ where: open }), total: page ? await tx.offlineEntry.count({ where: listed }) : 0, rows: await tx.offlineEntry.findMany({ where: listed, include: shown, omit: { fingerprint: true }, orderBy: [{ capturedAt: "desc" }, { id: "desc" }], ...(page ? pageOf(q) : { skip: 0, take: 200 }) }) }));
    const who = await names(rows.flatMap((r) => [r.actorId, r.settledBy]));
    const out = rows.map((r) => ({ ...r, by: who.get(r.actorId) ?? null, settledByName: r.settledBy ? who.get(r.settledBy) ?? null : null }));
    return page ? { rows: out, total, waiting } : { waiting, entries: out };
  });
  const settle = z.discriminatedUnion("do", [z.object({ do: z.literal("APPLY"), choices: choicesInput.default({}) }), z.object({ do: z.literal("DISMISS"), note: z.string().trim().min(10, "Say why nothing is made of it, in at least ten letters").max(500) }), z.object({ do: z.literal("SEEN"), note: z.string().trim().max(500).optional() })]);
  app.post("/offline/entries/:id/settle", { config: { care: "always" }, preHandler: staffGuard("offline:use", "offline:settle") }, async (req) => settleEntry(db, req, idParam.parse(req.params).id, settle.parse(req.body)));

  // ── the computer by itself, with nobody signed in ──
  app.post("/public/offline/contact", { config: { care: "open" } }, async (req) => {
    const c = await computerAtDoor(db, req), { waiting } = z.object({ waiting: z.number().int().min(0).max(100_000) }).parse(req.body);
    const { s, people } = await withTenant(db, c.tenantId, async (tx) => {
      await tx.offlineComputer.update({ where: { id: c.id }, data: { waiting, lastContactAt: new Date() } });
      return { s: await offlineSettings(tx, c.tenantId), people: await tx.offlinePerson.findMany({ where: { computerId: c.id }, select: { identityId: true, sessionId: true } }) };
    });
    // Who may still have something here. With the hospital's switch off nobody keeps lists, but these people can still send what they entered.
    const keep: string[] = [];
    if (!c.endedAt) for (const p of people) if (await mayKeep(db, c.tenantId, p)) keep.push(p.identityId);
    return { now: new Date(), on: s.on && !c.endedAt, ended: !!c.endedAt, keep };
  });
  app.post("/public/offline/deposits", { config: { care: "open" }, bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const c = await computerAtDoor(db, req);
    return deposit(db, secret, c, z.object({ entries: z.array(z.object({ clientId: z.string().uuid(), personId: z.string().uuid(), iv: z.string().max(40), data: z.string().max(200_000) })).min(1).max(50) }).parse(req.body).entries);
  });
}
