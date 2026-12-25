import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { enqueue, messagingOn } from "@hms/notifications";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import { checkIn } from "../appointments";
import { holdVisit } from "../locks";
import { featureGate, moduleOn } from "../gates";
import { staff, staffGuard, startOfDay, todayIst } from "../guards";
import { joinWindow, newRoom, noVideo, teleJoinUrl, videoService } from "../tele";
import { pageOf, pageParams } from "../paging";
import { httpError } from "../util";

const idParam = z.object({ id: z.string().uuid() });

/** Finds or creates the room for a tele appointment. Safe against two people opening it at the same moment. */
export async function ensureTeleSession(tx: TenantTx, tenantId: string, appointmentId: string) {
  const found = await tx.teleSession.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId } } });
  if (found) return found;
  const made = await tx.teleSession.createMany({ data: [{ tenantId, appointmentId, room: newRoom() }], skipDuplicates: true });
  void made;
  return tx.teleSession.findUniqueOrThrow({ where: { tenantId_appointmentId: { tenantId, appointmentId } } });
}

const NO_VIDEO = "Video visits are not set up on this installation. See the patient in person, or speak on the phone.";
/** A video visit can only be booked where the module is on and a video server is connected. */
export async function assertVideo(app: FastifyInstance, db: PrismaClient, tenantId: string) {
  if (!(await moduleOn(db, tenantId, "tele"))) throw httpError(403, "Video visits are not switched on for this hospital", { code: "DISABLED", feature: "tele" });
  if (!app.services.video) throw noVideo(NO_VIDEO);
}

export default async function teleRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  app.addHook("preHandler", featureGate(db, "tele"));
  const loadTele = async (tx: TenantTx, id: string, branchIds: string[]) => {
    const a = await tx.appointment.findFirst({ where: { id, branchId: { in: branchIds } }, include: { patient: { select: { id: true, fullName: true } }, doctor: { select: { id: true, fullName: true } } } });
    if (!a) throw httpError(404, "Appointment not found");
    if (a.channel !== "TELE") throw httpError(409, "This is not a video appointment");
    if (a.status === "PENDING_PAYMENT") throw httpError(409, "The booking charge for this appointment has not been paid yet");
    if (["CANCELLED", "NO_SHOW", "COMPLETED"].includes(a.status)) throw httpError(409, `This appointment is ${a.status.toLowerCase().replace("_", " ")}`);
    return a;
  };

  app.get("/tele/service", { preHandler: staffGuard("appointments:read") }, async () => ({ video: app.services.video ? videoService() : "NONE" }));

  // The doctor opens the room: marks them present, lets the patient in, and nudges the patient by SMS once. Or says that the visit is done by phone,
  // because the patient cannot connect or there is no video here: the visit starts the same way, without a room and without a message.
  app.post("/appointments/:id/tele/start", { config: { care: "always" }, preHandler: staffGuard("tele:conduct") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { by } = z.object({ by: z.enum(["VIDEO", "PHONE"]).default("VIDEO") }).parse(req.body ?? {});
    if (by === "VIDEO" && !app.services.video) throw noVideo("Video is not set up for this hospital yet. Ring the patient and carry on by phone.");
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const me = await db.identity.findUniqueOrThrow({ where: { id: staff(req).sub } });
    return withTenant(db, tenantId, async (tx) => {
      await holdVisit(tx, id);
      const a = await loadTele(tx, id, req.access!.branchIds);
      const w = joinWindow(a.scheduledAt);
      const now = new Date();
      if (now < w.from) throw httpError(409, "Too early. The room opens 15 minutes before the appointment.");
      let s = await ensureTeleSession(tx, tenantId, id);
      s = await tx.teleSession.update({ where: { id: s.id }, data: { doctorJoinedAt: s.doctorJoinedAt ?? now, startedAt: s.startedAt ?? now, status: "LIVE", mode: by, endedAt: null } });
      // Starting the call is the check-in of a video visit: the health card is used or the bill is raised, unless that happened at booking.
      // A patient who joined first is already shown as arrived, with nothing billed yet.
      const arrived = a.status === "CHECKED_IN" && !(await tx.invoice.count({ where: { appointmentId: a.id } })) && !(await tx.chargeDecision.count({ where: { sourceType: "CONSULTATION", sourceId: a.id } }));
      if (a.status === "SCHEDULED" || arrived) await checkIn(tx, a, { tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch: req.access!.allowed.find((b) => b.id === a.branchId)!, createdBy: staff(req).sub, arrived });
      if (by === "VIDEO" && (await messagingOn(tx, tenant))) {
        await enqueue(tx, { tenantId, patientId: a.patientId, template: "TELE_READY", dedupeKey: `tele-ready:${s.id}`, vars: () => ({ hospital: tenant.name, doctor: (a.doctor?.fullName ?? me.fullName ?? "the doctor").replace(/^Dr\.?\s+/i, "") }) });
      }
      return { sessionId: s.id, status: s.status, url: by === "PHONE" ? null : teleJoinUrl({ room: s.room, name: `Dr ${(me.fullName ?? "Doctor").replace(/^Dr\.?\s+/i, "")}`, moderator: true }), patientWaiting: !!s.patientJoinedAt };
    });
  });

  app.get("/appointments/:id/tele", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const a = await tx.appointment.findFirst({ where: { id, branchId: { in: req.access!.branchIds } }, select: { id: true, channel: true, scheduledAt: true, patient: { select: { phone: true } } } });
      if (!a) throw httpError(404, "Appointment not found");
      const s = await tx.teleSession.findUnique({ where: { tenantId_appointmentId: { tenantId: staff(req).tid, appointmentId: id } }, select: { status: true, mode: true, patientJoinedAt: true, doctorJoinedAt: true, startedAt: true, endedAt: true } });
      return { channel: a.channel, window: joinWindow(a.scheduledAt), session: s, video: app.services.video ? videoService() : "NONE", phone: a.patient.phone };
    });
  });

  app.post("/appointments/:id/tele/end", { config: { care: "always" }, preHandler: staffGuard("tele:conduct") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const a = await tx.appointment.findFirst({ where: { id, branchId: { in: req.access!.branchIds }, channel: "TELE" } });
      if (!a) throw httpError(404, "Appointment not found");
      const s = await tx.teleSession.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
      if (!s || s.status !== "LIVE") throw httpError(409, "The call is not live");
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "tele.end", entity: "appointment", entityId: id } });
      const u = await tx.teleSession.update({ where: { id: s.id }, data: { status: "ENDED", endedAt: new Date() } });
      return { status: u.status, endedAt: u.endedAt, minutes: Math.max(1, Math.round((u.endedAt!.getTime() - (u.startedAt ?? u.endedAt!).getTime()) / 60_000)) };
    });
  });

  // The tele-consultation desk: today and the next week, with who is waiting.
  app.get("/tele/schedule", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const q = z.object(pageParams).parse(req.query);
    // The whole of today: a visit nobody opened at its time still has to be answered.
    const from = startOfDay(todayIst());
    const to = new Date(Date.now() + 7 * 86_400_000);
    return withTenant(db, staff(req).tid, async (tx) => {
      const where: Prisma.AppointmentWhereInput = { channel: "TELE", branchId: { in: req.access!.branchIds }, scheduledAt: { gte: from, lte: to }, status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } };
      const rows = await tx.appointment.findMany({
        where,
        include: { patient: { select: { id: true, fullName: true, patientNo: true, phone: true } }, doctor: { select: { id: true, fullName: true } }, tele: { select: { status: true, mode: true, patientJoinedAt: true, doctorJoinedAt: true } } },
        orderBy: [{ scheduledAt: "asc" }, { id: "asc" }], ...(q.page ? pageOf(q) : { skip: 0, take: 100 }),
      });
      const now = Date.now();
      const out = rows.map((a) => { const w = joinWindow(a.scheduledAt); return { ...a, canJoin: now >= w.from.getTime() && now <= w.to.getTime() }; });
      if (!q.page) return out;
      // Who is waiting is counted over the whole list: they may be on another page.
      return { rows: out, total: await tx.appointment.count({ where }), waiting: await tx.appointment.count({ where: { AND: [where, { tele: { is: { status: "WAITING", patientJoinedAt: { not: null } } } }] } }) };
    });
  });
}
