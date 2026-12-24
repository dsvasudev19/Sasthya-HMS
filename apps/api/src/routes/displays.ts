import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashToken, newRefreshToken } from "@hms/auth";
import { withTenant, type PrismaClient } from "@hms/db";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { httpError } from "../util";
import { drName, seeingPatients, waitingRoom } from "../visits";

const idParam = z.object({ id: z.string().uuid() });
/** How long after being called a token stays in the big letters, when the doctor has not called anyone since. */
const SHOWN_FOR_MS = 60 * 60_000;

/** "Asha R." and nothing more. A name of one word gives only that word's first letter. */
export const maskedName = (full: string) => { const w = full.trim().split(/\s+/).filter((x) => !/^(mr|mrs|ms|miss|dr|smt|shri|sri|kum|master|baby)\.?$/i.test(x)); return w.length > 1 ? `${w[0]} ${[...w[w.length - 1]!][0]!.toUpperCase()}.` : `${[...(w[0] ?? "")][0]?.toUpperCase() ?? ""}.`; };

/** Screens for a waiting room: made and ended by an administrator, and opened by their own link without any staff sign-in. */
export default async function displayRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const manage = staffGuard("settings:write");
  const select = { id: true, name: true, branchId: true, doctorIds: true, language: true, createdAt: true, lastSeenAt: true, endedAt: true } as const;
  const fields = { name: z.string().trim().min(2, "Give the screen a name, such as OPD ground floor").max(60), doctorIds: z.array(z.string().uuid()).max(50), language: z.enum(["EN", "HI", "BOTH"]) };

  app.get("/waiting-displays", { preHandler: manage }, async (req) => {
    const { tid: tenantId } = staff(req), doctors = await seeingPatients(db, tenantId);
    return withTenant(db, tenantId, async (tx) => ({
      displays: await tx.waitingDisplay.findMany({ where: { branchId: { in: req.access!.allowed.map((b) => b.id) }, endedAt: null }, select, orderBy: { createdAt: "asc" } }),
      settings: await waitingRoom(tx, tenantId), doctors: doctors.map((d) => ({ id: d.id, name: drName(d.name), specialty: d.specialty })),
    }));
  });

  // The secret is in this one answer and nowhere else: what is kept is its hash, so a lost link is ended and a new one made.
  app.post("/waiting-displays", { config: { care: "normal" }, preHandler: manage }, async (req, reply) => {
    const i = z.object({ name: fields.name, doctorIds: fields.doctorIds.default([]), language: fields.language.default("BOTH") }).parse(req.body);
    const { tid: tenantId, sub } = staff(req), { token, hash } = newRefreshToken(), known = await seeingPatients(db, tenantId);
    if (i.doctorIds.some((id) => !known.some((d) => d.id === id))) throw httpError(404, "Doctor not found");
    return reply.code(201).send(await withTenant(db, tenantId, async (tx) => {
      if ((await tx.waitingDisplay.count({ where: { endedAt: null } })) >= 50) throw httpError(409, "There are 50 screens already. End one that is no longer used.");
      const d = await tx.waitingDisplay.create({ data: { tenantId, branchId: req.access!.branchId, createdBy: sub, tokenHash: hash, ...i }, select });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "display.create", entity: "waiting_display", entityId: d.id, meta: { name: d.name } } });
      return { display: d, key: `${tenantId}.${token}` };
    }));
  });

  app.patch("/waiting-displays/:id", { config: { care: "normal" }, preHandler: manage }, async (req) => {
    const { id } = idParam.parse(req.params), i = z.object(fields).partial().parse(req.body), { tid: tenantId } = staff(req), known = await seeingPatients(db, tenantId);
    if (i.doctorIds?.some((x) => !known.some((d) => d.id === x))) throw httpError(404, "Doctor not found");
    return withTenant(db, tenantId, async (tx) => {
      if (!(await tx.waitingDisplay.updateMany({ where: { id, endedAt: null, branchId: { in: req.access!.allowed.map((b) => b.id) } }, data: i })).count) throw httpError(404, "Screen not found");
      return tx.waitingDisplay.findUniqueOrThrow({ where: { id }, select });
    });
  });

  app.delete("/waiting-displays/:id", { config: { care: "always" }, preHandler: manage }, async (req) => {
    const { id } = idParam.parse(req.params), { tid: tenantId, sub } = staff(req);
    return withTenant(db, tenantId, async (tx) => {
      if (!(await tx.waitingDisplay.updateMany({ where: { id, endedAt: null, branchId: { in: req.access!.allowed.map((b) => b.id) } }, data: { endedAt: new Date(), endedBy: sub } })).count) throw httpError(404, "Screen not found");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "display.end", entity: "waiting_display", entityId: id } });
      return { ended: true };
    });
  });

  app.put("/settings/waiting-room", { config: { care: "normal" }, preHandler: manage }, async (req) => {
    const i = z.object({ showNames: z.boolean().optional(), /** Where each doctor sits in the branch being worked in. An empty text takes the room away. */ rooms: z.record(z.string().uuid(), z.string().trim().max(30)).optional() }).parse(req.body);
    const { tid: tenantId, sub } = staff(req), branchId = req.access!.branchId;
    return withTenant(db, tenantId, async (tx) => {
      const old = await waitingRoom(tx, tenantId);
      const mine = Object.fromEntries(Object.entries({ ...old.rooms[branchId], ...i.rooms }).filter(([, v]) => v));
      const value = { showNames: i.showNames ?? old.showNames, rooms: { ...old.rooms, [branchId]: mine } };
      await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key: "waiting_room" } }, update: { value }, create: { tenantId, key: "waiting_room", value } });
      // Showing names to a waiting room is the hospital's decision about its patients' privacy, so who made it is on record.
      if (value.showNames !== old.showNames) await tx.auditLog.create({ data: { tenantId, actorIdentityId: sub, action: "settings.waiting_room", entity: "tenant_settings", meta: { showNames: value.showNames } } });
      return value;
    });
  });

  // ── what the screen itself asks for, every few seconds ──
  // Tokens, doctors and rooms. No patient number, phone, reason, time of booking or money leaves here, whatever else is asked.
  app.get("/public/display", async (req, reply) => {
    const key = /^Display ([0-9a-f-]{36})\.([\w-]{20,100})$/i.exec(req.headers.authorization ?? "");
    const gone = () => httpError(401, "This screen's link has ended. Ask the administrator for a new one.", { code: "DISPLAY_ENDED" });
    if (!key || !z.string().uuid().safeParse(key[1]).success) throw gone();
    const tenantId = key[1]!.toLowerCase(), tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true, status: true } });
    if (!tenant || tenant.status === "CLOSED") throw gone();
    const doctors = await seeingPatients(db, tenantId);
    reply.header("cache-control", "no-store");
    return withTenant(db, tenantId, async (tx) => {
      const d = await tx.waitingDisplay.findUnique({ where: { tenantId_tokenHash: { tenantId, tokenHash: hashToken(key[2]!) } }, include: { branch: { select: { name: true, isMain: true } } } });
      if (!d || d.endedAt) throw gone();
      if (!d.lastSeenAt || Date.now() - d.lastSeenAt.getTime() > 60_000) await tx.waitingDisplay.updateMany({ where: { id: d.id }, data: { lastSeenAt: new Date() } });
      const { showNames, rooms } = await waitingRoom(tx, tenantId), { from, to } = dayRange(todayIst());
      const rows = await tx.appointment.findMany({
        where: { branchId: d.branchId, channel: "IN_PERSON", scheduledAt: { gte: from, lt: to }, status: { in: ["CHECKED_IN", "IN_PROGRESS"] }, tokenNo: { not: null }, ...(d.doctorIds.length ? { OR: [{ doctorId: { in: d.doctorIds } }, { doctorId: null }] } : {}) },
        select: { id: true, tokenNo: true, status: true, doctorId: true, calledAt: true, ...(showNames ? { patient: { select: { fullName: true } } } : {}) }, orderBy: [{ scheduledAt: "asc" }, { tokenNo: "asc" }], take: 300,
      });
      const show = (a: (typeof rows)[number]) => {
        const doctor = a.doctorId ? doctors.find((x) => x.id === a.doctorId) : undefined, name = (a as { patient?: { fullName: string } }).patient?.fullName;
        return { token: a.tokenNo!, doctor: doctor ? drName(doctor.name) : null, room: a.doctorId ? rooms[d.branchId]?.[a.doctorId] ?? null : null, ...(name ? { name: maskedName(name) } : {}) };
      };
      // One token per doctor in the big letters: the one called last.
      const latest = new Map<string, (typeof rows)[number]>();
      for (const a of rows) if (a.status === "IN_PROGRESS" && a.calledAt && Date.now() - a.calledAt.getTime() < SHOWN_FOR_MS) { const k = a.doctorId ?? a.id, had = latest.get(k); if (!had || had.calledAt! < a.calledAt) latest.set(k, a); }
      return {
        hospital: tenant.name, branch: d.branch.isMain ? null : d.branch.name, screen: d.name, language: d.language, at: new Date(),
        now: [...latest.values()].sort((a, b) => b.calledAt!.getTime() - a.calledAt!.getTime()).map((a) => ({ ...show(a), calledAt: a.calledAt })),
        waiting: rows.filter((a) => a.status === "CHECKED_IN").map(show),
      };
    });
  });
}
