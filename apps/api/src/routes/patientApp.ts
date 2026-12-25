import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { bookingTimeProblem, joinHospitalInput, patientBookingInput, patientRescheduleInput, readBirth, ymdSchema } from "@hms/contracts";
import { nextSeq, withTenant, type PrismaClient, type TenantTx } from "@hms/db";
import type { PaymentGateway } from "@hms/billing-core";
import { assertBookable, doctorSlots, istDateOf, nextToken } from "../booking";
import { listDoctors } from "../doctorList";
import { consultationFee, consultationInvoice, createInvoice, dueOn, voidIfUnpaid } from "../billing";
import { voidInvoice } from "../voids";
import { bookingCharge } from "../bookingCharge";
import { canCover, coverageFor, newCardNo, releaseCoverage } from "../cards";
import { bookTele } from "../charges";
import { onceFromPhone } from "../deviceEntries";
import { holdVisit } from "../locks";
import { payLink } from "../payLinks";
import { settle } from "../settle";
import { featuresOf, tenantInfo } from "../gates";
import { whoPays } from "../credits";
import { dayRange, patient, patientGuard, todayIst } from "../guards";
import { amendmentsOf } from "../labReport";
import { confirmAppointment, forgetReminder } from "../notify";
import { releaseStale } from "../collect";
import { HOLD_MINUTES } from "../holds";
import { eachHospital, knowsPerson, listed, mayOpen, mySelf, patientWrites, peopleAt, registeredUnder, who, askYear } from "../patientAccess";
import { possibleDuplicates } from "../patients";
import { IN_ORDER } from "../safety";
import { joinWindow } from "../tele";
import { assertVideo } from "./tele";
import { httpError } from "../util";

const bookable = ["ACTIVE", "TRIAL"] as const;
const both = z.object({ tenantId: z.string().uuid(), id: z.string().uuid() });
const perMinute = (max: number) => ({ max, timeWindow: "1 minute" });
/** More than this and someone is holding slots they will not use. */
const MAX_UPCOMING = 8, MAX_MOVES = 3;
/** Lists come a page at a time: `before` is the date of the last row the phone already has. */
const page = z.object({ before: z.coerce.date().optional(), limit: z.coerce.number().int().min(1).max(50).default(20), patientId: z.string().uuid().optional(), tenantId: z.string().uuid().optional() });

export default async function patientAppRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  const writes = [patientGuard, patientWrites(db)];

  // ── public directory (no login) ──
  app.get("/public/hospitals", async (req) => {
    const { q } = z.object({ q: z.string().trim().max(60).optional() }).parse(req.query);
    return db.tenant.findMany({
      where: { status: { in: [...bookable] }, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
      select: { id: true, name: true, kind: true },
      orderBy: { name: "asc" },
      take: 30,
    });
  });

  const openTenant = async (id: string) => {
    const t = await db.tenant.findFirst({ where: { id, status: { in: [...bookable] } } });
    if (!t) throw httpError(404, "Hospital not found");
    return t;
  };

  app.get("/public/hospitals/:id/branches", async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await openTenant(id);
    return withTenant(db, id, (tx) => tx.branch.findMany({ where: { active: true }, orderBy: [{ isMain: "desc" }, { name: "asc" }], select: { id: true, code: true, name: true, address: true, phone: true, isMain: true, photoUrl: true } }));
  });

  // Doctors a patient can book, with specialty and fee. Doctors with a schedule must work at the chosen branch.
  app.get("/public/hospitals/:id/doctors", async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { branchId } = z.object({ branchId: z.string().uuid().optional() }).parse(req.query);
    await openTenant(id);
    const all = await listDoctors(db, id);
    // Patients are offered people who see patients: with the Doctor role, or with a doctor's profile. An administrator who may also write in records is neither.
    return all.filter((d) => d.active && (d.isDoctor || d.hasProfile) && (!branchId || !d.hasProfile || d.branchIds.length === 0 || d.branchIds.includes(branchId)))
      .map((d) => ({ id: d.id, name: d.name, specialty: d.specialty, qualification: d.qualification, photoUrl: d.photoUrl, bookingInPersonPaise: gateway ? bookingCharge(d.feeInPersonPaise ?? 0) : 0, bookingTelePaise: gateway ? bookingCharge(d.feeTelePaise ?? 0) : 0, feeInPersonPaise: d.feeInPersonPaise, feeTelePaise: d.feeTelePaise, hasSchedule: d.hasProfile && d.branchIds.length > 0 }));
  });

  app.get("/public/hospitals/:id/doctors/:doctorId/slots", async (req) => {
    const { id, doctorId } = z.object({ id: z.string().uuid(), doctorId: z.string().uuid() }).parse(req.params);
    const { date, branchId } = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), branchId: z.string().uuid() }).parse(req.query);
    await openTenant(id);
    const slots = await withTenant(db, id, (tx) => doctorSlots(tx, id, doctorId, branchId, date));
    return slots.map((s) => ({ time: s.time.toISOString(), available: s.available }));
  });

  // Free times of every doctor at a branch on one day, for someone who does not mind which doctor. Only real, published times: a doctor without
  // a timetable is not offered, because nobody has said when they are in.
  app.get("/public/hospitals/:id/slots", { config: { rateLimit: perMinute(120) } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { date, branchId } = z.object({ date: ymdSchema, branchId: z.string().uuid() }).parse(req.query);
    await openTenant(id);
    const doctors = (await listDoctors(db, id)).filter((d) => d.active && d.branchIds.includes(branchId));
    const free = await withTenant(db, id, async (tx) => {
      const out: { time: string; doctorId: string; doctorName: string | null; specialty: string | null }[] = [];
      for (const d of doctors) for (const s of await doctorSlots(tx, id, d.id, branchId, date)) if (s.available) out.push({ time: s.time.toISOString(), doctorId: d.id, doctorName: d.name, specialty: d.specialty });
      return out;
    });
    return free.sort((a, b) => a.time.localeCompare(b.time)).slice(0, 200);
  });

  // ── signed-in patient ──
  app.get("/patient/me", { preHandler: patientGuard }, async (req) => {
    const identity = await db.identity.findUniqueOrThrow({ where: { id: patient(req).sub } });
    const at = await eachHospital(db, req, {}, async (tx, h) => {
      const self = h.ids[0] ? await tx.patient.findUnique({ where: { id: h.ids[0] }, select: { language: true, reminderOptOut: true } }) : null;
      const main = await tx.branch.findFirst({ where: { isMain: true }, select: { phone: true } });
      return { h, self, phone: main?.phone ?? null };
    });
    const hospitals = await Promise.all(at.filter((x) => x.h.ids.length).map(async ({ h, phone }) => {
      const features = featuresOf(await tenantInfo(db, h.tenant.id)), open = bookable.some((b) => b === h.tenant.status);
      return {
        tenantId: h.tenant.id, name: h.tenant.name, phone, patientId: h.ids[0]!, patientNo: h.people[0]!.patientNo,
        // What this hospital takes through the app right now, so that nothing is offered that it would refuse.
        takes: { bookings: open, files: open && features.includes("documents"), video: open && app.services.video && features.includes("tele"), feedback: open && features.includes("feedback"), payments: !!gateway, medicines: open && features.includes("pharmacy") },
        people: h.people.map((p) => ({ ...who(p), patientNo: p.patientNo, via: p.via })),
      };
    }));
    const session = await db.session.findUnique({ where: { id: req.user.sid }, select: { expiresAt: true } });
    return {
      identity: { id: identity.id, phone: identity.phone, name: identity.fullName }, hospitals,
      notifications: app.services.push,
      google: !!(await db.identity.findUnique({ where: { id: patient(req).sub }, select: { googleSub: true } }))?.googleSub,
      language: at[0]?.self?.language ?? null, reminderOptOut: at.some((x) => x.self?.reminderOptOut),
      // Worth renewing: a week of it has gone by.
      renewSession: !!session && session.expiresAt.getTime() - Date.now() < 23 * 86_400_000,
    };
  });

  // Register at a hospital, or connect to the record the front desk already created for this phone number.
  app.post("/patient/hospitals/:tenantId/join", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req, reply) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.params);
    const input = joinHospitalInput.parse(req.body);
    const identity = await db.identity.findUniqueOrThrow({ where: { id: patient(req).sub } });
    const tenant = await db.tenant.findFirst({ where: { id: tenantId, status: { in: [...bookable] } } });
    if (!tenant) throw httpError(404, "Hospital not found");
    const prefix = tenant.slug.slice(0, 3).toUpperCase();

    // Who this is, when the hospital already knows the number. One phone often serves a whole family, so the app never picks for them.
    const { mine, others } = await withTenant(db, tenantId, async (tx) => ({
      mine: await tx.patient.findFirst({ where: { identityId: identity.id, mergedIntoId: null } }), others: await registeredUnder(tx, identity.phone),
    }));
    let pick = mine;
    if (!pick && !input.notListed && others.length) {
      pick = input.patientId ? others.find((p) => p.id === input.patientId) ?? null : others.length === 1 && !askYear(others[0]!) ? others[0]! : null;
      if (!pick && others.length === 1 && !input.patientId) await knowsPerson(db, identity.id, pick = others[0]!, input.confirmYear);
      else if (!pick) throw httpError(409, "This hospital has more than one person under your number. Choose who you are.", { code: "CHOOSE_PERSON", people: others.map(listed) });
      else await knowsPerson(db, identity.id, pick, input.confirmYear);
    }
    const rec = await withTenant(db, tenantId, async (tx) => {
      if (pick) return pick.identityId ? pick : tx.patient.update({ where: { id: pick.id }, data: { identityId: identity.id } });
      if (!input.fullName) throw httpError(400, "Give your full name to register", { code: "NAME_NEEDED" });
      // Two taps at once, or the front desk at this moment: one waits, and then sees the other's record.
      if (identity.phone) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`patient:${tenantId}:${identity.phone}`}, 0))`;
      const birth = readBirth(input);
      const same = await possibleDuplicates(tx, { fullName: input.fullName, phone: identity.phone, gender: input.gender, ...birth });
      if (same.length) throw httpError(409, "The hospital already has someone with this name under your number. Choose them from the list.", { code: "CHOOSE_PERSON", people: others.map(listed) });
      const n = await nextSeq(tx, tenantId, "patient");
      return tx.patient.create({ data: { tenantId, patientNo: `${prefix}-${String(n).padStart(6, "0")}`, identityId: identity.id, phone: identity.phone, fullName: input.fullName, gender: input.gender, ...birth } });
    });
    await db.patientLink.upsert({ where: { identityId_tenantId: { identityId: identity.id, tenantId } }, update: { patientId: rec.id }, create: { identityId: identity.id, tenantId, patientId: rec.id } });
    if (!identity.fullName) await db.identity.update({ where: { id: identity.id }, data: { fullName: rec.fullName } });
    return reply.code(201).send({ tenantId, patientId: rec.id, patientNo: rec.patientNo, fullName: rec.fullName });
  });

  app.get("/patient/appointments", { preHandler: patientGuard }, async (req) => {
    const q = page.extend({ view: z.enum(["recent", "upcoming", "past"]).default("recent") }).parse(req.query);
    const today = dayRange(todayIst());
    const live = ["PENDING_PAYMENT", "SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] as const;
    const when = q.view === "upcoming" ? { scheduledAt: { gte: today.from }, status: { in: [...live] } }
      : q.view === "past" ? { OR: [{ scheduledAt: { lt: today.from } }, { status: { notIn: [...live] } }], ...(q.before ? { scheduledAt: { lt: q.before } } : {}) }
        : { scheduledAt: { gte: new Date(Date.now() - 30 * 24 * 3600_000) } };
    await release(req);
    const lists = await eachHospital(db, req, q, async (tx, h) => {
      const rows = await tx.appointment.findMany({ where: { patientId: { in: h.ids }, ...when }, include: { doctor: { select: { id: true, fullName: true } }, branch: { select: { name: true, address: true, phone: true } } }, orderBy: { scheduledAt: q.view === "past" ? "desc" : "asc" }, ...(q.view === "past" ? { take: q.limit } : {}) });
      return Promise.all(
        rows.map(async (a) => {
          // People ahead in today's queue with the same doctor (or anyone, when no doctor is assigned).
          const inLine = a.scheduledAt >= today.from && a.scheduledAt < today.to && ["SCHEDULED", "CHECKED_IN"].includes(a.status) && a.tokenNo !== null;
          const ahead = inLine
            ? await tx.appointment.count({ where: { branchId: a.branchId, scheduledAt: { gte: today.from, lt: today.to }, status: { in: ["CHECKED_IN", "IN_PROGRESS"] }, tokenNo: { lt: a.tokenNo! }, ...(a.doctorId ? { doctorId: a.doctorId } : {}) } })
            : null;
          const open = a.status === "SCHEDULED" && a.scheduledAt > new Date(), unpaid = a.status === "PENDING_PAYMENT";
          const w = a.channel === "TELE" && !unpaid ? joinWindow(a.scheduledAt) : null;
          // What can still be paid now to go with this booking, and what is left for the desk.
          let booking: { chargePaise: number; paidPaise: number; laterPaise: number; invoiceId: string | null } | null = null;
          if (gateway && (open || unpaid) && !a.feeWaived) {
            const inv = await tx.invoice.findFirst({ where: { appointmentId: a.id }, select: { id: true, status: true, totalPaise: true, paidPaise: true } });
            if (inv?.paidPaise) booking = { chargePaise: 0, paidPaise: inv.paidPaise, laterPaise: inv.totalPaise - inv.paidPaise, invoiceId: inv.id };
            else if (inv?.status !== "VOID" && (inv || !canCover(await coverageFor(tx, h.tenant.id, a.patientId), a.channel))) {
              const total = inv?.totalPaise ?? (await consultationFee(tx, a)).price, chargePaise = bookingCharge(total);
              if (chargePaise > 0) booking = { chargePaise, paidPaise: 0, laterPaise: total - chargePaise, invoiceId: inv?.id ?? null };
            }
          }
          return { ...a, booking, ahead, hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(a.patientId), canCancel: (a.status === "SCHEDULED" || unpaid) && a.scheduledAt >= today.from, holdUntil: unpaid ? new Date(a.createdAt.getTime() + HOLD_MINUTES * 60_000) : null, canMove: open, joinFrom: w?.from ?? null, joinUntil: w?.to ?? null };
        }),
      );
    });
    const all = lists.flat().sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
    return q.view === "past" ? all.reverse().slice(0, q.limit) : all;
  });

  app.post("/patient/appointments", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req, reply) => {
    const input = patientBookingInput.parse(req.body);
    const when = bookingTimeProblem(input.scheduledAt);
    if (when) throw httpError(400, when.message);
    const me = patient(req).sub;
    const link = await mySelf(db, me, input.tenantId, "Register with this hospital first");
    if (input.doctorId && !(await listDoctors(db, input.tenantId)).some((d) => d.id === input.doctorId && d.active)) throw httpError(404, "Doctor not found");
    const tenant = link.tenant;
    // A hospital that cannot check a new patient in must not promise them a time.
    if (!bookable.some((s) => s === tenant.status)) throw httpError(409, "This hospital is not taking online bookings right now. Please call them.");
    if (input.channel === "TELE") await assertVideo(app, db, input.tenantId);
    const patientId = input.patientId ?? link.patientId;
    await releaseStale(db, gateway, input.tenantId);
    const created = await withTenant(db, input.tenantId, (tx) => onceFromPhone(tx, req, "PATIENT_BOOKING", {}, async () => {
      if (!(await mayOpen(tx, me, link.patientId, patientId))) throw httpError(403, "Add this person to your family first");
      const branch = input.branchId ? await tx.branch.findFirst({ where: { id: input.branchId, active: true } }) : await tx.branch.findFirst({ where: { isMain: true } });
      if (!branch) throw httpError(404, "Branch not found");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`booking:${patientId}`}, 0))`;
      const ahead = await tx.appointment.findMany({ where: { patientId, status: { in: ["SCHEDULED", "PENDING_PAYMENT"] }, scheduledAt: { gt: new Date() } }, select: { scheduledAt: true, doctorId: true } });
      if (ahead.length >= MAX_UPCOMING) throw httpError(409, "There are already several visits booked. Cancel one you do not need, or call the hospital.", { code: "TOO_MANY_BOOKINGS" });
      if (ahead.some((a) => a.doctorId === (input.doctorId ?? null) && istDateOf(a.scheduledAt) === istDateOf(input.scheduledAt))) throw httpError(409, "There is already a visit booked with this doctor on that day. Change its time instead.", { code: "ALREADY_BOOKED" });
      await assertBookable(tx, { tenantId: input.tenantId, doctorId: input.doctorId, branchId: branch.id, scheduledAt: input.scheduledAt, canOverride: false });
      const tokenNo = await nextToken(tx, input.tenantId, branch.code, input.scheduledAt);
      const a = await tx.appointment.create({
        data: { tenantId: input.tenantId, branchId: branch.id, patientId, doctorId: input.doctorId, scheduledAt: input.scheduledAt, channel: input.channel, reason: input.reason, tokenNo },
      });
      await bookTele(tx, a, { tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch, createdBy: me });
      // Where there is something to pay now, this is not a booking yet: the time is held until it is paid (see holds.ts).
      let owes = false;
      if (gateway) {
        let inv = await tx.invoice.findFirst({ where: { appointmentId: a.id } });
        if (!inv && !canCover(await coverageFor(tx, input.tenantId, a.patientId), a.channel)) inv = await consultationInvoice(tx, a, { tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch, feeWaived: false, createdBy: me });
        owes = !!inv && inv.status !== "VOID" && inv.paidPaise === 0 && bookingCharge(inv.totalPaise) > 0;
      }
      if (owes) return tx.appointment.update({ where: { id: a.id }, data: { status: "PENDING_PAYMENT" } });
      await confirmAppointment(tx, tenant, a);
      return a;
    }, (id) => tx.appointment.findUniqueOrThrow({ where: { id } })));
    const payment = created.status !== "PENDING_PAYMENT" ? null : await withTenant(db, input.tenantId, async (tx) => {
      const inv = await tx.invoice.findFirstOrThrow({ where: { appointmentId: created.id }, select: { id: true, totalPaise: true } });
      return { invoiceId: inv.id, amountPaise: bookingCharge(inv.totalPaise), totalPaise: inv.totalPaise, holdUntil: new Date(created.createdAt.getTime() + HOLD_MINUTES * 60_000) };
    });
    return reply.code(201).send({ ...created, payment });
  });

  /** Lets go of unpaid bookings in every hospital this person uses, before their visits are shown. */
  const release = async (req: FastifyRequest) => { for (const h of await db.patient.findMany({ where: { identityId: patient(req).sub }, select: { tenantId: true }, distinct: ["tenantId"] })) await releaseStale(db, gateway, h.tenantId); };

  /** The visit, held still, if it belongs to someone this person may act for. */
  const myVisit = async (tx: Parameters<typeof mayOpen>[0], me: string, selfId: string, id: string) => {
    await holdVisit(tx, id);
    const a = await tx.appointment.findFirst({ where: { id }, include: { branch: true } });
    if (!a || !(await mayOpen(tx, me, selfId, a.patientId))) throw httpError(404, "Appointment not found");
    return a;
  };

  app.post("/patient/appointments/:tenantId/:id/cancel", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req) => {
    const { tenantId, id } = both.parse(req.params);
    const me = patient(req).sub, link = await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      const a = await myVisit(tx, me, link.patientId, id);
      if (a.status !== "SCHEDULED" && a.status !== "PENDING_PAYMENT") throw httpError(409, a.status === "CANCELLED" ? "This visit is already cancelled" : "Only scheduled appointments can be cancelled");
      if (a.scheduledAt < dayRange(todayIst()).from) throw httpError(409, "The day of this visit has passed");
      // A video visit may have been billed, or a card visit used, when it was booked.
      await releaseCoverage(tx, id);
      const settled = await voidIfUnpaid(tx, { appointmentId: id, reason: "Cancelled by the patient" });
      await forgetReminder(tx, a);
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "appointment.cancel.patient", entity: "appointment", entityId: id } });
      const done = await tx.appointment.update({ where: { id }, data: { status: "CANCELLED", feeWaived: false } });
      // Money already taken is returned by a person at the hospital, never by the app.
      return { ...done, refundAtHospital: !settled };
    });
  });

  // Moving a visit keeps its bill, its card visit and its history; only the time and the token change.
  app.post("/patient/appointments/:tenantId/:id/reschedule", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req) => {
    const { tenantId, id } = both.parse(req.params);
    const input = patientRescheduleInput.parse(req.body);
    const problem = bookingTimeProblem(input.scheduledAt);
    if (problem) throw httpError(400, problem.message);
    const me = patient(req).sub, link = await mySelf(db, me, tenantId);
    if (!bookable.some((s) => s === link.tenant.status)) throw httpError(409, "This hospital is not taking online bookings right now. Please call them.");
    if (input.doctorId && !(await listDoctors(db, tenantId)).some((d) => d.id === input.doctorId && d.active)) throw httpError(404, "Doctor not found");
    return withTenant(db, tenantId, async (tx) => {
      const a = await myVisit(tx, me, link.patientId, id);
      if (a.status !== "SCHEDULED") throw httpError(409, "Only a visit that has not started can be moved");
      if (a.scheduledAt < new Date()) throw httpError(409, "The time of this visit has passed. Please book a new one.");
      if (a.scheduledAt.getTime() === input.scheduledAt.getTime()) throw httpError(400, "That is the time you already have");
      // Another doctor can have another fee, and this visit may already be billed.
      if (input.doctorId && a.doctorId && input.doctorId !== a.doctorId) throw httpError(409, "To see another doctor, cancel this visit and book a new one");
      if ((await tx.auditLog.count({ where: { action: "appointment.reschedule.patient", entityId: id } })) >= MAX_MOVES) throw httpError(409, `This visit has been moved ${MAX_MOVES} times. Please call the hospital to change it again.`, { code: "TOO_MANY_MOVES" });
      const doctorId = a.doctorId ?? input.doctorId ?? null;
      await assertBookable(tx, { tenantId, doctorId, branchId: a.branchId, scheduledAt: input.scheduledAt, canOverride: false });
      const sameDay = istDateOf(a.scheduledAt) === istDateOf(input.scheduledAt);
      await forgetReminder(tx, a);
      const moved = await tx.appointment.update({ where: { id }, data: { scheduledAt: input.scheduledAt, doctorId, ...(sameDay ? {} : { tokenNo: await nextToken(tx, tenantId, a.branch.code, input.scheduledAt) }) } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: me, action: "appointment.reschedule.patient", entity: "appointment", entityId: id, meta: { from: a.scheduledAt.toISOString(), to: input.scheduledAt.toISOString() } } });
      await confirmAppointment(tx, link.tenant, moved, true);
      return moved;
    });
  });

  // Makes the visit's bill, so that the booking charge is paid on it like any other payment, with its own receipt.
  app.post("/patient/appointments/:tenantId/:id/booking-charge", { config: { care: "open", rateLimit: perMinute(20) }, preHandler: writes }, async (req) => {
    if (!gateway) throw httpError(503, "Online payments are not available at this hospital yet");
    const { tenantId, id } = both.parse(req.params), me = patient(req).sub, link = await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      const a = await myVisit(tx, me, link.patientId, id);
      if ((a.status !== "SCHEDULED" && a.status !== "PENDING_PAYMENT") || a.scheduledAt <= new Date()) throw httpError(409, "This visit is no longer waiting to be paid for");
      let inv = await tx.invoice.findFirst({ where: { appointmentId: id } });
      if (inv?.paidPaise) throw httpError(409, "The booking charge is already paid");
      if (a.feeWaived || (!inv && canCover(await coverageFor(tx, tenantId, a.patientId), a.channel))) throw httpError(409, "A health card covers this visit. There is nothing to pay.");
      inv ??= await consultationInvoice(tx, a, { tenantPrefix: link.tenant.slug.slice(0, 3).toUpperCase(), branch: a.branch, feeWaived: false, createdBy: me });
      const amountPaise = bookingCharge(inv.totalPaise);
      if (inv.status === "VOID" || amountPaise <= 0) throw httpError(409, "There is nothing to pay for this booking");
      return { invoiceId: inv.id, amountPaise, totalPaise: inv.totalPaise };
    });
  });
  /** The booking charge on a consultation bill nobody has paid on yet; otherwise all that is due. */
  const asked = z.object({ booking: z.boolean().optional() }).default({});
  const firstPart = (inv: { source: string; paidPaise: number }, due: number) => (inv.source === "CONSULTATION" && inv.paidPaise === 0 ? Math.min(due, bookingCharge(due) || due) : due);

  // ── buying a health card ──
  const sells = async (tenantId: string, status: string) => !!gateway && bookable.some((s) => s === status) && featuresOf(await tenantInfo(db, tenantId)).includes("cards");
  app.get("/patient/card-plans", { preHandler: patientGuard }, async (req) => {
    const out = await eachHospital(db, req, {}, async (tx, h) => {
      if (!(await sells(h.tenant.id, h.tenant.status))) return [];
      const plans = await tx.healthCardPlan.findMany({ where: { active: true }, orderBy: { planPricePaise: "asc" }, select: { id: true, name: true, type: true, issueFeePaise: true, planPricePaise: true, durationMonths: true, maxMembers: true, inPersonVisits: true, teleVisits: true } });
      const carded = new Set((await tx.healthCardMember.findMany({ where: { patientId: { in: h.ids }, card: { subscriptions: { some: {} } } }, select: { patientId: true } })).map((m) => m.patientId));
      return [{ hospital: { id: h.tenant.id, name: h.tenant.name }, plans, people: h.people.map((p) => ({ ...who(p), hasCard: carded.has(p.patientId) })) }];
    });
    return out.flat();
  });

  app.post("/patient/cards/buy", { config: { care: "open", rateLimit: perMinute(10) }, preHandler: writes }, async (req, reply) => {
    const input = z.object({ tenantId: z.string().uuid(), planId: z.string().uuid(), memberPatientIds: z.array(z.string().uuid()).max(4).default([]) }).parse(req.body);
    const me = patient(req).sub, link = await mySelf(db, me, input.tenantId);
    if (!(await sells(input.tenantId, link.tenant.status))) throw httpError(409, "This hospital does not sell health cards in the app. Please ask at the desk.");
    const prefix = link.tenant.slug.slice(0, 3).toUpperCase(), owner = link.patientId, members = [...new Set([owner, ...input.memberPatientIds])];
    const invoiceId = await withTenant(db, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`card:${input.tenantId}:${owner}`}, 0))`;
      const plan = await tx.healthCardPlan.findFirst({ where: { id: input.planId, active: true } });
      if (!plan) throw httpError(404, "Plan not found");
      if (members.length > plan.maxMembers) throw httpError(400, `This plan covers at most ${plan.maxMembers} member(s)`);
      for (const id of members) if (!(await mayOpen(tx, me, owner, id))) throw httpError(403, "Add this person to your family first");
      // A card chosen earlier and never paid for is put aside: its bill is cancelled and it is made again as asked now.
      const old = await tx.healthCard.findFirst({ where: { ownerPatientId: owner, subscriptions: { none: {} } } });
      if (old) {
        const unpaid = await tx.invoice.findMany({ where: { patientId: owner, source: "HEALTH_CARD", status: "UNPAID", paidPaise: 0 } });
        for (const u of unpaid) await voidInvoice(tx, { tenantId: input.tenantId, invoiceId: u.id, by: me, reason: "Another health card was chosen in the app" });
        await tx.healthCardMember.deleteMany({ where: { cardId: old.id } });
      }
      const taken = await tx.healthCardMember.findFirst({ where: { patientId: { in: members } }, include: { patient: true } });
      if (taken) throw httpError(409, `${taken.patient.fullName} already has a health card. Renew it or add people at the hospital desk.`);
      const data = { planId: plan.id, issueFeePaise: plan.issueFeePaise };
      const card = old ? await tx.healthCard.update({ where: { id: old.id }, data }) : await tx.healthCard.create({ data: { tenantId: input.tenantId, cardNo: newCardNo(prefix), ownerPatientId: owner, ...data } });
      await tx.healthCardMember.createMany({ data: members.map((patientId) => ({ tenantId: input.tenantId, cardId: card.id, patientId })) });
      const branch = await tx.branch.findFirstOrThrow({ where: { isMain: true } });
      const inv = await createInvoice(tx, {
        tenantId: input.tenantId, tenantPrefix: prefix, branch, patientId: owner, source: "HEALTH_CARD", createdBy: me,
        lines: [{ kind: "CARD_ISSUE", description: `${plan.name}: card fee`, quantity: 1, unitPaise: plan.issueFeePaise }, { kind: "CARD_PLAN", description: `${plan.name}: ${plan.durationMonths}-month care plan`, quantity: 1, unitPaise: plan.planPricePaise }],
      });
      await tx.auditLog.create({ data: { tenantId: input.tenantId, actorIdentityId: me, action: "card.order.patient", entity: "health_card", entityId: card.id, meta: { invoiceId: inv.id } } });
      return inv.id;
    });
    return reply.code(201).send({ invoiceId });
  });

  // What a health card would give for a visit about to be booked. It is used at check-in, as at the desk.
  app.get("/patient/hospitals/:tenantId/cover", { preHandler: patientGuard }, async (req) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.params), q = z.object({ patientId: z.string().uuid() }).parse(req.query);
    const me = patient(req).sub, link = await mySelf(db, me, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      if (!(await mayOpen(tx, me, link.patientId, q.patientId))) throw httpError(403, "Add this person to your family first");
      const c = await coverageFor(tx, tenantId, q.patientId);
      return { card: c?.subscriptionId ? { planName: c.planName, inPerson: c.remaining.inPerson, tele: c.remaining.tele } : null };
    });
  });

  // A patient pays their own bill online from the app.
  app.post("/patient/invoices/:tenantId/:id/payment-link", { config: { care: "open" }, preHandler: writes }, async (req, reply) => {
    if (!gateway) throw httpError(503, "Online payments are not available at this hospital yet");
    const { tenantId, id } = both.parse(req.params);
    const link = await mySelf(db, patient(req).sub, tenantId);
    const { url, amountPaise } = await payLink(db, gateway, req, link.tenant, async (tx) => {
      const inv = await tx.invoice.findFirst({ where: { id }, include: { patient: true } });
      if (!inv || !(await mayOpen(tx, patient(req).sub, link.patientId, inv.patientId))) throw httpError(404, "Bill not found");
      return inv;
    }, asked.parse(req.body ?? {}).booking ? firstPart : undefined);
    return reply.code(201).send({ url, amountPaise });
  });

  // Paying inside the app: an order for the gateway's own checkout. The hospital's choice of gateway comes with it; the phone has no say.
  const myBill = async (tx: TenantTx, identity: string, self: string, id: string) => {
    const inv = await tx.invoice.findFirst({ where: { id }, include: { patient: true } });
    if (!inv || !(await mayOpen(tx, identity, self, inv.patientId))) throw httpError(404, "Bill not found");
    return inv;
  };
  const unanswered = (req: FastifyRequest) => (err: unknown) => { req.log.error({ err }, "payment gateway"); throw httpError(502, "The online payment service did not answer. Try again in a minute, or pay at the desk."); };

  app.post("/patient/invoices/:tenantId/:id/checkout", { config: { care: "open" }, preHandler: writes }, async (req, reply) => {
    if (!gateway) throw httpError(503, "Online payments are not available at this hospital yet");
    const { tenantId, id } = both.parse(req.params), me = patient(req).sub;
    const link = await mySelf(db, me, tenantId);
    const part = asked.parse(req.body ?? {}).booking;
    const { inv, due } = await withTenant(db, tenantId, async (tx) => {
      const inv = await myBill(tx, me, link.patientId, id), owed = (await whoPays(tx, inv)).patientDuePaise, due = part ? firstPart(inv, owed) : owed;
      if (inv.status === "VOID" || inv.status === "REFUNDED" || due <= 0) throw httpError(409, "Nothing is due on this bill");
      return { inv, due };
    });
    const phone = inv.patient?.phone ?? inv.customerPhone ?? (await db.identity.findUnique({ where: { id: me }, select: { phone: true } }))?.phone ?? undefined;
    const name = inv.patient?.fullName ?? inv.customerName ?? undefined;
    const order = await gateway.createOrder({ amountPaise: due, reference: `${inv.invoiceNo}-${randomBytes(4).toString("hex")}`, customerId: me, customerName: name, customerPhone: phone, notes: { kind: "app_order", tenantId, invoiceId: inv.id } }).catch(unanswered(req));
    // Kept beside the payment links, without a page: a payment on it has to find it.
    await withTenant(db, tenantId, (tx) => tx.paymentLink.create({ data: { tenantId, invoiceId: inv.id, gatewayRef: order.orderId, url: "", amountPaise: due } }));
    const description = `${link.tenant.name} bill ${inv.invoiceNo}`;
    // The same checkout as a page of this server, for a phone that does not have the gateway's own screens.
    const token = app.jwt.sign({ kind: "pay", provider: gateway.name, ...order, amountPaise: due, name, phone, description } as never, { expiresIn: "20m" });
    return reply.code(201).send({ provider: gateway.name, ...order, amountPaise: due, name, phone, description, pageUrl: `${req.protocol}://${String(req.headers["host"])}/public/pay/${token}` });
  });

  // The app says the checkout finished. Whether money moved is asked of the gateway, so this also works where its callbacks cannot reach us.
  app.post("/patient/invoices/:tenantId/:id/checkout/:orderId/confirm", { config: { care: "open" }, preHandler: writes }, async (req) => {
    if (!gateway) throw httpError(503, "Online payments are not available at this hospital yet");
    const { tenantId, id, orderId } = both.extend({ orderId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).parse(req.params), me = patient(req).sub;
    const link = await mySelf(db, me, tenantId);
    await withTenant(db, tenantId, async (tx) => {
      const inv = await myBill(tx, me, link.patientId, id);
      if (!(await tx.paymentLink.findFirst({ where: { gatewayRef: orderId, invoiceId: inv.id } }))) throw httpError(404, "Payment not found");
    });
    const paid = await gateway.orderPayments(orderId).catch(unanswered(req));
    for (const p of paid) await settle(db, { tenantId, invoiceId: id, ref: orderId, paymentId: p.id, amountPaise: p.amountPaise, method: p.method });
    return { paid: paid.length > 0 };
  });

  // Bills and receipts across all of the patient's hospitals. What is due is worked out here, so that no phone does its own arithmetic about money.
  const billParts = { lines: true, payments: { select: { id: true, amountPaise: true, method: true, receivedAt: true }, orderBy: { receivedAt: "asc" as const } } };
  // Returned medicines and a company's part are off it. What an insurer may pay stays on it, as on the hospital's own screen, until the insurer has paid.
  const bill = async <T extends Parameters<typeof whoPays>[1]>(tx: TenantTx, i: T, h: { id: string; name: string }, of: ReturnType<typeof who> | null) => ({ ...i, duePaise: dueOn(i) > 0 ? (await whoPays(tx, i)).patientDuePaise : 0, hospital: h, patient: of });
  app.get("/patient/invoices", { preHandler: patientGuard }, async (req) => {
    const q = page.parse(req.query);
    const lists = await eachHospital(db, req, q, async (tx, h) => {
      const rows = await tx.invoice.findMany({ where: { patientId: { in: h.ids }, ...(q.before ? { createdAt: { lt: q.before } } : {}) }, include: billParts, orderBy: { createdAt: "desc" }, take: q.limit });
      return Promise.all(rows.map((i) => bill(tx, i, { id: h.tenant.id, name: h.tenant.name }, h.of(i.patientId))));
    });
    return lists.flat().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, q.limit);
  });
  // One bill, asked again after paying online: it is paid when the hospital's books say so, not when the payment page closes.
  app.get("/patient/invoices/:tenantId/:id", { preHandler: patientGuard }, async (req) => {
    const { tenantId, id } = both.parse(req.params);
    const link = await mySelf(db, patient(req).sub, tenantId);
    return withTenant(db, tenantId, async (tx) => {
      const i = await tx.invoice.findFirst({ where: { id }, include: billParts });
      const p = i && (await peopleAt(tx, patient(req).sub, link.patientId)).find((x) => x.patientId === i.patientId);
      if (!i || !p) throw httpError(404, "Bill not found");
      return bill(tx, i, { id: tenantId, name: link.tenant.name }, who(p));
    });
  });

  // Prescriptions from completed visits and released lab and scan reports, across the patient's hospitals.
  app.get("/patient/records", { preHandler: patientGuard }, async (req) => {
    const q = page.extend({ only: z.enum(["visits", "labs", "scans"]).optional() }).parse(req.query);
    const parts = await eachHospital(db, req, q, async (tx, h) => {
      const hospital = { id: h.tenant.id, name: h.tenant.name };
      const consultations = q.only === "labs" || q.only === "scans" ? [] : await tx.consultation.findMany({
        where: { patientId: { in: h.ids }, completedAt: q.before && q.only ? { lt: q.before } : { not: null } },
        include: { items: { orderBy: IN_ORDER }, doctor: { select: { fullName: true } } },
        orderBy: { completedAt: "desc" },
        take: q.limit,
      });
      const labReports = q.only === "visits" || q.only === "scans" ? [] : await tx.labOrder.findMany({
        where: { patientId: { in: h.ids }, status: "RELEASED", ...(q.before && q.only ? { releasedAt: { lt: q.before } } : {}) },
        include: { items: { orderBy: { testName: "asc" } }, versions: { orderBy: { version: "asc" } }, revisions: { orderBy: { revision: "asc" } } },
        orderBy: { releasedAt: "desc" },
        take: q.limit,
      });
      const scans = q.only === "visits" || q.only === "labs" ? [] : await tx.imagingOrder.findMany({
        where: { patientId: { in: h.ids }, status: "RELEASED", ...(q.before && q.only ? { releasedAt: { lt: q.before } } : {}) },
        include: { reports: { where: { reportVersion: { not: null } }, orderBy: { revision: "desc" }, take: 1 } }, orderBy: { releasedAt: "desc" }, take: q.limit,
      });
      return {
        scanReports: scans.map((o) => ({ id: o.id, accessionNo: o.accessionNo, study: o.studyName, date: o.releasedAt, hospital, patient: h.of(o.patientId), version: o.reportVersion, impression: o.reports[0]?.impression ?? "", amendedBecause: o.reportVersion > 1 ? o.reports[0]?.reason ?? null : null })),
        consultations: consultations.map((c) => ({ id: c.id, rxNo: c.rxNo, date: c.completedAt, hospital, patient: h.of(c.patientId), doctor: c.doctor?.fullName ?? null, diagnosis: c.diagnosis, advice: c.advice, followUpOn: c.followUpOn, vitals: c.vitals, items: c.items, version: c.noteVersion })),
        // Only what the printed report says. An amended report says so, why, and what each value was before.
        labReports: labReports.map((o) => ({
          id: o.id, orderNo: o.orderNo, date: o.releasedAt, hospital, patient: h.of(o.patientId), version: o.reportVersion,
          items: o.items.map((i) => ({ id: i.id, testName: i.testName, unit: i.unit, refRange: i.refRange, resultValue: i.resultValue, resultText: i.resultText, flag: i.flag, notes: i.notes })),
          amendments: amendmentsOf(o).map((a) => ({ version: a.version, date: a.at, reason: a.reason, changes: a.changes.map((c) => ({ itemId: c.itemId, testName: c.testName, from: c.from, to: c.to })) })),
        })),
      };
    });
    return {
      consultations: parts.flatMap((p) => p.consultations).sort((a, b) => +new Date(b.date!) - +new Date(a.date!)).slice(0, q.limit),
      scanReports: parts.flatMap((p) => p.scanReports).sort((a, b) => +new Date(b.date!) - +new Date(a.date!)).slice(0, q.limit),
      labReports: parts.flatMap((p) => p.labReports).sort((a, b) => +new Date(b.date!) - +new Date(a.date!)).slice(0, q.limit),
    };
  });

  app.get("/patient/cards", { preHandler: patientGuard }, async (req) => {
    const q = page.parse(req.query);
    const out = await eachHospital(db, req, q, async (tx, h) => {
      // A family on one card sees it once, with what each of them has left.
      const members = await tx.healthCardMember.findMany({ where: { patientId: { in: h.ids } }, include: { card: { include: { plan: true, members: { include: { patient: { select: { fullName: true } } } } } } } });
      const cards = new Map<string, (typeof members)[number]>();
      for (const id of h.ids) { const m = members.find((x) => x.patientId === id); if (m && !cards.has(m.cardId)) cards.set(m.cardId, m); }
      return Promise.all([...cards.values()].map(async (m) => ({
        hospital: { id: h.tenant.id, name: h.tenant.name }, patient: h.of(m.patientId),
        cardNo: m.card.cardNo, status: m.card.status, planName: m.card.plan.name, type: m.card.plan.type,
        members: m.card.members.map((x) => x.patient.fullName),
        coverage: await coverageFor(tx, h.tenant.id, m.patientId),
        // Bought in the app and not paid yet: the bill to pay, so that it starts.
        payBillId: (await tx.cardSubscription.count({ where: { cardId: m.cardId } })) ? null : (await tx.invoice.findFirst({ where: { patientId: m.card.ownerPatientId, source: "HEALTH_CARD", status: { in: ["UNPAID", "PARTIAL"] } }, orderBy: { createdAt: "desc" }, select: { id: true } }))?.id ?? null,
      })));
    });
    return out.flat();
  });
}
