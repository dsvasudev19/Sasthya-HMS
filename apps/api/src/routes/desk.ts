import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createPatientInput, readBirth } from "@hms/contracts";
import { withTenant, type PrismaClient } from "@hms/db";
import { checkIn } from "../appointments";
import { hasPermission, inAnyBranch, inScope, need, seesResults } from "../authz";
import { consultationFee, dueOn, recordPayment } from "../billing";
import { doctorSlots, nextToken } from "../booking";
import { coverageFor } from "../cards";
import { assertPatientPart, companyDue } from "../credits";
import { featuresOf, tenantInfo } from "../gates";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { once } from "../idempotency";
import { inUse, patientBrief, registerPatient } from "../patients";
import { httpError } from "../util";
import { callNext, callPatient, drName, moveVisit, quoteVisit, seeingPatients, todaysVisits, waitingRoom } from "../visits";
import { appointmentInclude } from "./staff";

const idParam = z.object({ id: z.string().uuid() });
const DAY = 86_400_000;

/** The front desk in one step, the day's calendar, calling patients in, and what each person has to do next. */
export default async function deskRoutes(app: FastifyInstance, { db }: { db: PrismaClient }) {
  const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

  // ── what to do next, for the first screen after signing in ──
  app.get("/workspace", { preHandler: staffGuard() }, async (req) => {
    const { tid: tenantId, sub: me } = staff(req), ids = req.access!.branchIds;
    const on = featuresOf(await tenantInfo(db, tenantId)), today = todayIst();
    const visits = hasPermission(req, "appointments:read"), doctors = visits ? await seeingPatients(db, tenantId) : [];
    return withTenant(db, tenantId, async (tx) => {
      const out: Record<string, unknown> = { date: today, now: new Date() };
      if (visits) {
        const day = await todaysVisits(tx, req), rooms = (await waitingRoom(tx, tenantId)).rooms;
        const leave = new Set((await tx.doctorLeave.findMany({ where: { fromDate: { lte: new Date(`${today}T00:00:00Z`) }, toDate: { gte: new Date(`${today}T00:00:00Z`) } }, select: { doctor: { select: { identityId: true } } } })).map((l) => l.doctor.identityId));
        const hours = await tx.doctorSchedule.findMany({ where: { branchId: { in: ids }, weekday: weekdayOf(today) }, select: { startMinute: true, endMinute: true, doctor: { select: { identityId: true } } }, orderBy: { startMinute: "asc" } });
        const any = await consultationFee(tx, { tenantId, channel: "IN_PERSON" });
        out["visits"] = day;
        out["doctors"] = doctors.filter((d) => !d.hasProfile || d.branchIds.length === 0 || d.branchIds.some((b) => ids.includes(b))).map((d) => ({
          id: d.id, name: drName(d.name), specialty: d.specialty, room: rooms[req.access!.branchId]?.[d.id] ?? null, onLeave: leave.has(d.id),
          hours: hours.filter((h) => h.doctor.identityId === d.id).map((h) => [h.startMinute, h.endMinute]), hasHours: d.branchIds.length > 0,
          feePaise: d.feeInPersonPaise ?? any.price, waiting: day.visits.filter((v) => v.doctorId === d.id && v.status === "CHECKED_IN").length,
        }));
        out["anyDoctorFeePaise"] = any.price;
      }
      if (hasPermission(req, "clinical:write")) {
        // Seen but never signed: the prescription has not reached the patient and the visit is still open.
        const open = await tx.appointment.findMany({ where: { doctorId: me, ...inScope(req), status: "IN_PROGRESS", scheduledAt: { gte: new Date(Date.now() - 30 * DAY), lt: dayRange(today).from } }, select: { id: true, scheduledAt: true, patient: { select: { id: true, fullName: true, patientNo: true } } }, orderBy: { scheduledAt: "desc" }, take: 20 });
        out["unsigned"] = open;
      }
      if (hasPermission(req, "lab:read") && on.includes("lab")) {
        const [n] = await tx.$queryRaw<{ collect: number; enter: number; verify: number }[]>`SELECT (count(*) FILTER (WHERE status = 'ORDERED'))::int AS collect, (count(*) FILTER (WHERE status = 'COLLECTED'))::int AS enter, (count(*) FILTER (WHERE status = 'RESULTED'))::int AS verify FROM hms.lab_orders WHERE branch_id = ANY(${ids}::uuid[]) AND status IN ('ORDERED', 'COLLECTED', 'RESULTED')`;
        // A patient waiting for a needle, a sample waiting for a result, a report waiting for a signature: the longest wait first.
        const mine = [...(hasPermission(req, "lab:write") ? ["ORDERED", "COLLECTED"] as const : []), ...(hasPermission(req, "lab:verify") ? ["RESULTED"] as const : [])];
        const rows = mine.length ? await tx.labOrder.findMany({ where: { ...inScope(req), status: { in: mine } }, select: { id: true, orderNo: true, status: true, createdAt: true, collectedAt: true, patient: { select: { id: true, fullName: true, patientNo: true } }, items: { select: { testName: true } } }, orderBy: { createdAt: "asc" }, take: 60 }) : [];
        out["lab"] = { ...n, orders: rows.map(({ items, ...o }) => ({ ...o, tests: items.map((i) => i.testName) })), critical: seesResults(req) ? await tx.labResultAlert.count({ where: { ...inScope(req), kind: "CRITICAL", status: "OPEN" } }) : null };
      }
      if (hasPermission(req, "pharmacy:read") && on.includes("pharmacy")) {
        const waiting = { completedAt: { gte: new Date(Date.now() - 3 * DAY) }, items: { some: {} }, dispenses: { none: { voidedAt: null } }, appointment: inScope(req) };
        const [s] = await tx.$queryRaw<{ low: number; soon: number; expired: number }[]>`
          SELECT (SELECT count(*) FROM hms.medicines m LEFT JOIN (SELECT medicine_id, sum(qty_on_hand) AS qty FROM hms.stock_batches WHERE qty_on_hand > 0 AND branch_id = ANY(${ids}::uuid[]) AND expiry_date > ${today}::date GROUP BY 1) b ON b.medicine_id = m.id WHERE m.active AND COALESCE(b.qty, 0) <= m.reorder_level)::int AS low,
                 (SELECT count(*) FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0 AND expiry_date > ${today}::date AND expiry_date <= ${today}::date + 60)::int AS soon,
                 (SELECT count(*) FROM hms.stock_batches WHERE branch_id = ANY(${ids}::uuid[]) AND qty_on_hand > 0 AND expiry_date <= ${today}::date)::int AS expired`;
        const shift = hasPermission(req, "pharmacy:pos") ? await tx.posShift.findFirst({ where: { openedBy: me, closedAt: null }, select: { openedAt: true } }) : null;
        out["pharmacy"] = {
          prescriptions: await tx.consultation.count({ where: waiting }),
          next: (await tx.consultation.findMany({ where: waiting, select: { id: true, rxNo: true, completedAt: true, patient: { select: { id: true, fullName: true, patientNo: true } }, doctor: { select: { fullName: true } }, _count: { select: { items: true } } }, orderBy: { completedAt: "asc" }, take: 20 })).map(({ _count, ...c }) => ({ ...c, medicines: _count.items })),
          ...s, shiftSince: shift?.openedAt ?? null, counter: hasPermission(req, "pharmacy:pos"),
        };
      }
      if (hasPermission(req, "ipd:read") && on.includes("ipd")) out["beds"] = { admitted: await tx.admission.count({ where: { ...inScope(req), status: "ADMITTED" } }), free: await tx.bed.count({ where: { active: true, status: "AVAILABLE", ward: { active: true, branchId: { in: ids } } } }) };
      if (hasPermission(req, "er:read") && on.includes("emergency")) out["emergency"] = { waiting: await tx.erVisit.count({ where: { ...inScope(req), status: "WAITING" } }), inCare: await tx.erVisit.count({ where: { ...inScope(req), status: { in: ["IN_TREATMENT", "OBSERVATION"] } } }) };
      return out;
    });
  });

  // ── the front desk ──
  const quoteQuery = z.object({ patientId: z.string().uuid(), doctorId: z.string().uuid().optional() });
  /** One patient as the desk needs them when they walk up: are they expected, who did they see last, what will this visit cost, what do they still owe. */
  app.get("/desk/patient", { preHandler: staffGuard("appointments:write") }, async (req) => {
    const q = quoteQuery.parse(req.query), { tid: tenantId } = staff(req), { from, to } = dayRange(todayIst());
    await need(req, "patients:read");
    return withTenant(db, tenantId, async (tx) => {
      const patient = await tx.patient.findFirst({ where: { id: q.patientId, ...inUse }, select: patientBrief });
      if (!patient) throw httpError(404, "Patient not found");
      const today = await tx.appointment.findMany({ where: { patientId: patient.id, ...inScope(req), scheduledAt: { gte: from, lt: to }, status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } }, select: { id: true, scheduledAt: true, tokenNo: true, status: true, channel: true, doctorId: true, doctor: { select: { fullName: true } } }, orderBy: { scheduledAt: "asc" } });
      const last = await tx.appointment.findFirst({ where: { patientId: patient.id, doctorId: { not: null }, status: "COMPLETED", ...inAnyBranch(req) }, select: { doctorId: true, scheduledAt: true }, orderBy: { scheduledAt: "desc" } });
      const card = hasPermission(req, "cards:read") ? await coverageFor(tx, tenantId, patient.id) : null;
      let owedPaise: number | null = null;
      if (hasPermission(req, "billing:read")) {
        const open = await tx.invoice.findMany({ where: { patientId: patient.id, ...inAnyBranch(req), status: { in: ["UNPAID", "PARTIAL"] } }, select: { id: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } });
        const company = await companyDue(tx, open.map((i) => i.id));
        owedPaise = open.reduce((t, i) => t + Math.max(0, dueOn(i) - (company.get(i.id) ?? 0)), 0);
      }
      return { patient, today: today.map(({ doctor, ...a }) => ({ ...a, doctor: a.doctorId ? drName(doctor?.fullName) : null })), last, card, owedPaise, quote: await quoteVisit(tx, { tenantId, branchId: req.access!.branchId, patientId: patient.id, doctorId: q.doctorId }) };
    });
  });

  const arrival = z.object({
    /** Exactly one of these: someone new, someone already registered, or a visit that was booked. */
    patient: createPatientInput.optional(), patientId: z.string().uuid().optional(), appointmentId: z.string().uuid().optional(),
    /** Null: whichever doctor is free. Has to be said for a visit that was not booked. */
    doctorId: z.string().uuid().nullable().optional(),
    reason: z.string().trim().max(300).optional(),
    /** The person is already here for one visit today and needs another. */
    another: z.boolean().default(false),
    /** Left out when the money is taken later. The way it was paid is always said, never assumed. */
    payment: z.object({ method: z.enum(["CASH", "UPI", "CARD", "BANK_TRANSFER", "CHEQUE"]), reference: z.string().trim().max(80).optional(), /** What the desk told the patient. Nothing is saved when the fee is something else by now. */ amountPaise: z.number().int().min(1) }).optional(),
  }).refine((v) => [v.patient, v.patientId, v.appointmentId].filter(Boolean).length === 1, { message: "Say who has arrived", path: ["patientId"] })
    .refine((v) => !!v.appointmentId || v.doctorId !== undefined, { message: "Choose the doctor, or any available doctor", path: ["doctorId"] });

  /**
   * Someone is at the desk: registers them if they are new, books them for now if they were not booked, checks them in, raises the consultation bill and takes
   * the fee. All of it or none of it. Send an Idempotency-Key, so that a lost answer can be asked for again without a second patient, visit or payment.
   */
  app.post("/desk/arrivals", { config: { care: "normal" }, preHandler: staffGuard("appointments:write") }, async (req, reply) => {
    const i = arrival.parse(req.body), { tid: tenantId, sub: by } = staff(req), branch = req.access!.allowed.find((b) => b.id === req.access!.branchId)!;
    if (i.patient) await need(req, "patients:write");
    if (i.payment) await need(req, "billing:write", { amountPaise: i.payment.amountPaise });
    if (i.doctorId && !(await seeingPatients(db, tenantId)).some((d) => d.id === i.doctorId)) throw httpError(404, "Doctor not found");
    const prefix = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).slug.slice(0, 3).toUpperCase(), { from, to } = dayRange(todayIst());
    return once(db, req, reply, 201, async (tx) => {
      let visit = i.appointmentId ? await tx.appointment.findFirst({ where: { id: i.appointmentId, ...inScope(req) } }) : null;
      if (i.appointmentId && !visit) throw httpError(404, "Appointment not found");
      let registered = false, walkIn = false;
      if (visit) {
        await tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${visit.id}::uuid FOR UPDATE`;
        visit = await tx.appointment.findUniqueOrThrow({ where: { id: visit.id } });
        if (visit.channel === "TELE") throw httpError(409, "This is a video visit. The patient joins from their phone.", { code: "NOT_POSSIBLE" });
        if (visit.status !== "SCHEDULED") throw httpError(409, visit.status === "CHECKED_IN" || visit.status === "IN_PROGRESS" ? "This patient is already checked in" : "This visit is closed", { code: "ALREADY" });
        if (visit.scheduledAt < from || visit.scheduledAt >= to) throw httpError(409, "This visit is booked for another day. Move it to today first.", { code: "NOT_TODAY" });
      } else {
        let patientId = i.patientId;
        if (i.patient) {
          const { notDuplicate, erVisitId: _, ageYears, ageMonths, birthYear, dateOfBirth, ...person } = i.patient;
          patientId = (await registerPatient(tx, { tenantId, prefix, by, person, birth: readBirth({ ageYears, ageMonths, birthYear, dateOfBirth }), notDuplicate })).id; registered = true;
        } else {
          // Two desks, or two presses, for the same person: the second one sees the first one's visit.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`arrival:${patientId}`}, 0))`;
          if (!(await tx.patient.findFirst({ where: { id: patientId, ...inUse } }))) throw httpError(404, "Patient not found");
          const open = i.another ? null : await tx.appointment.findFirst({ where: { patientId, ...inScope(req), scheduledAt: { gte: from, lt: to }, channel: "IN_PERSON", status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } }, select: { id: true, status: true, tokenNo: true, doctorId: true, doctor: { select: { fullName: true } } }, orderBy: { scheduledAt: "asc" } });
          if (open) throw httpError(409, open.status === "SCHEDULED" ? `This patient has an appointment today${open.doctorId ? ` with ${drName(open.doctor?.fullName)}` : ""}, token ${open.tokenNo}. Check them in for that one.` : `This patient is already here with token ${open.tokenNo}.`, { code: "HAS_VISIT", appointmentId: open.id, status: open.status });
        }
        const now = new Date(); walkIn = true;
        visit = await tx.appointment.create({ data: { tenantId, branchId: branch.id, patientId: patientId!, doctorId: i.doctorId ?? null, scheduledAt: now, tokenNo: await nextToken(tx, tenantId, branch.code, now), channel: "IN_PERSON", reason: i.reason || "Walk-in" } });
      }
      const done = await checkIn(tx, visit, { tenantPrefix: prefix, branch: req.access!.allowed.find((b) => b.id === visit!.branchId)!, createdBy: by });
      const inv = done.invoice, due = inv ? dueOn(inv) : 0;
      if (i.payment) {
        if (due !== i.payment.amountPaise) throw httpError(409, due === 0 ? "There is nothing to pay for this visit any more. Look at the fee again." : `The fee is ₹${(due / 100).toLocaleString("en-IN")}, not ₹${(i.payment.amountPaise / 100).toLocaleString("en-IN")}. Look at it again before you take the money.`, { code: "FEE_CHANGED", feePaise: due });
        await assertPatientPart(tx, await tx.invoice.findUniqueOrThrow({ where: { id: inv!.id } }), due);
        await recordPayment(tx, tenantId, inv!.id, { amountPaise: due, method: i.payment.method, reference: i.payment.reference || undefined, receivedBy: by });
      }
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: walkIn ? "appointment.walkin" : "appointment.checkin", entity: "appointment", entityId: visit.id, meta: { via: "desk", ...(registered ? { registered: true } : {}), ...(i.payment ? { paid: i.payment.method } : {}) } } });
      const { invoice, ...appointment } = await tx.appointment.findUniqueOrThrow({ where: { id: visit.id }, include: appointmentInclude });
      return { appointment: { ...appointment, ...(hasPermission(req, "billing:read") ? { invoice } : {}) }, registered, walkIn, duePaise: invoice ? dueOn(invoice) : 0, paidPaise: i.payment ? due : 0, method: i.payment?.method ?? null };
    });
  });

  // ── the calendar ──
  /** One day of one branch: every doctor with their hours, their free slots, and whether they are on leave. The visits themselves come from GET /appointments. */
  app.get("/calendar", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const { date } = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(todayIst()) }).parse(req.query);
    const { tid: tenantId } = staff(req), ids = req.access!.branchIds, day = new Date(`${date}T00:00:00Z`);
    const doctors = (await seeingPatients(db, tenantId)).filter((d) => !d.hasProfile || d.branchIds.length === 0 || d.branchIds.some((b) => ids.includes(b)));
    return withTenant(db, tenantId, async (tx) => {
      const leaves = await tx.doctorLeave.findMany({ where: { fromDate: { lte: day }, toDate: { gte: day } }, select: { doctor: { select: { identityId: true } } } });
      const hours = await tx.doctorSchedule.findMany({ where: { branchId: { in: ids }, weekday: weekdayOf(date) }, select: { startMinute: true, endMinute: true, branchId: true, doctor: { select: { identityId: true } } }, orderBy: { startMinute: "asc" } });
      const rooms = (await waitingRoom(tx, tenantId)).rooms;
      const out = [];
      for (const d of doctors) {
        const mine = hours.filter((h) => h.doctor.identityId === d.id), onLeave = leaves.some((l) => l.doctor.identityId === d.id);
        // Free slots belong to one branch; the combined view of several shows the visits only.
        const slots = req.access!.viewingAll || onLeave || !mine.length ? [] : await doctorSlots(tx, tenantId, d.id, req.access!.branchId, date);
        out.push({ id: d.id, name: drName(d.name), specialty: d.specialty, room: rooms[req.access!.branchId]?.[d.id] ?? null, slotMinutes: d.slotMinutes, keepsHours: d.branchIds.length > 0, onLeave, hours: onLeave ? [] : mine.map((h) => [h.startMinute, h.endMinute]), slots: slots.map((s) => ({ time: s.time, available: s.available })) });
      }
      return { date, doctors: out };
    });
  });

  // ── moving a visit ──
  app.post("/appointments/:id/move", { config: { care: "always" }, preHandler: staffGuard("appointments:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const i = z.object({ scheduledAt: z.coerce.date().optional(), doctorId: z.string().uuid().nullable().optional(), /** Sends the patient the new time, when the hospital sends confirmations. */ tell: z.boolean().default(true) }).refine((v) => v.scheduledAt !== undefined || v.doctorId !== undefined, "Choose a new time or another doctor").parse(req.body);
    const { tid: tenantId } = staff(req);
    if (i.doctorId && !(await seeingPatients(db, tenantId)).some((d) => d.id === i.doctorId)) throw httpError(404, "Doctor not found");
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    return withTenant(db, tenantId, async (tx) => { await moveVisit(tx, req, { id, ...i, tenant }); return tx.appointment.findUniqueOrThrow({ where: { id }, include: appointmentInclude }); });
  });

  // ── calling patients in ──
  const calls = staffGuard("clinical:write", "vitals:write", "appointments:write");
  const called = (tx: Parameters<typeof checkIn>[0], id: string) => tx.appointment.findUniqueOrThrow({ where: { id }, select: { id: true, tokenNo: true, status: true, calledAt: true, doctorId: true, patient: { select: { id: true, fullName: true, patientNo: true } } } });
  /** A doctor calls their own next patient. A nurse or the desk says for which doctor. */
  app.post("/desk/call-next", { config: { care: "always" }, preHandler: calls }, async (req) => {
    const { doctorId } = z.object({ doctorId: z.string().uuid().optional() }).parse(req.body ?? {});
    const { tid: tenantId, sub: me } = staff(req), doctors = await seeingPatients(db, tenantId), who = doctorId ?? me;
    if (!doctors.some((d) => d.id === who)) throw httpError(doctorId ? 404 : 400, doctorId ? "Doctor not found" : "Choose the doctor whose next patient you are calling", { code: "WHICH_DOCTOR" });
    return withTenant(db, tenantId, async (tx) => {
      const id = await callNext(tx, req, who);
      if (!id) throw httpError(404, who === me ? "Nobody is waiting for you" : `Nobody is waiting for ${drName(doctors.find((d) => d.id === who)!.name)}`, { code: "NOBODY" });
      return called(tx, id);
    });
  });
  app.post("/appointments/:id/call", { config: { care: "always" }, preHandler: calls }, async (req) => {
    const { id } = idParam.parse(req.params), { anyDoctor } = z.object({ /** Takes over a patient who is waiting for another doctor. */ anyDoctor: z.boolean().default(false) }).parse(req.body ?? {});
    const { tid: tenantId, sub: me } = staff(req), amDoctor = (await seeingPatients(db, tenantId)).some((d) => d.id === me);
    return withTenant(db, tenantId, async (tx) => { await callPatient(tx, req, id, { anyDoctor, amDoctor }); return called(tx, id); });
  });
}
