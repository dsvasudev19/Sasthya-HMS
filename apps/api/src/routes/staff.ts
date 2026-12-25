import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  addMemberInput, bookingTimeProblem, createAppointmentInput, createPatientInput, issueCardInput, mergeInput, readBirth, renewCardInput, updateAppointmentStatusInput, cardPlanInput } from "@hms/contracts";
import { withTenant, type Prisma, type PrismaClient, type TenantTx } from "@hms/db";
import type { PaymentGateway } from "@hms/billing-core";
import { OPEN_ER, registrationCare, visitStatusCare } from "../care";
import { onceFromPhone, recordedAt } from "../deviceEntries";
import { idleMinutes, securityState } from "../security";
import { pageOf, pageParams, searchParam } from "../paging";
import { releaseStale } from "../collect";
import { httpError } from "../util";
import { checkIn } from "../appointments";
import { holdVisit } from "../locks";
import { assertBookable, istDateOf, nextToken } from "../booking";
import { branchesFor, hasPermission, inAnyBranch, inScope, may, need, permissionsFor } from "../authz";
import { consultationInvoice, createInvoice, dueOn, voidIfUnpaid } from "../billing";
import { once } from "../idempotency";
import { addMonths, applyCoverage, coverageFor, newCardNo, releaseCoverage } from "../cards";
import { companyDue } from "../credits";
import { releaseUses } from "../packages";
import { dayRange, staff, staffGuard, todayIst } from "../guards";
import { bookTele } from "../charges";
import { listDoctors } from "../doctorList";
import { beforeParam, NEWEST_FIRST, olderThan } from "../older";
import { mergePatients, mergePreview } from "../merge";
import { endAccessByOldPhone } from "../patientAccess";
import { inUse, noteView, patientBrief, patientFor, patientSearch, possibleDuplicates, registerPatient } from "../patients";
import { confirmAppointment, forgetReminder } from "../notify";
import { moduleAccess } from "../moduleUse";
import { featureGate } from "../gates";
import { assertVideo } from "./tele";
import { tenantView } from "./auth";
import { patientPatchInput } from "@hms/contracts";

export const appointmentInclude = {
  branch: { select: { id: true, code: true, name: true } },
  patient: { select: patientBrief },
  doctor: { select: { id: true, fullName: true } },
  invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } },
} as const;

const TRANSITIONS: Record<string, string[]> = {
  PENDING_PAYMENT: ["CANCELLED"],
  SCHEDULED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
  CHECKED_IN: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED"],
};
const IS: Record<string, string> = { PENDING_PAYMENT: "has not paid the booking charge yet", SCHEDULED: "has not been checked in yet", CHECKED_IN: "is waiting for the doctor", IN_PROGRESS: "is with the doctor", COMPLETED: "has already been seen", CANCELLED: "had this visit cancelled", NO_SHOW: "was marked as not having come" };
const DONE: Record<string, string> = { CHECKED_IN: "checked in", IN_PROGRESS: "called in", COMPLETED: "completed", CANCELLED: "cancelled", NO_SHOW: "marked as a no-show" };
const notPossible = (from: string, to: string) => `This patient ${IS[from]}, so the visit cannot be ${DONE[to]}.`;


async function cardView(tx: TenantTx, tenantId: string, cardId: string) {
  const card = await tx.healthCard.findUniqueOrThrow({
    where: { id: cardId },
    include: { plan: true, owner: { select: patientBrief }, members: { include: { patient: { select: patientBrief } } }, subscriptions: { orderBy: { endsAt: "desc" } } },
  });
  const members = await Promise.all(
    card.members.map(async (m) => ({ patient: m.patient, coverage: await coverageFor(tx, tenantId, m.patientId) })),
  );
  const now = new Date();
  const current = card.subscriptions.find((s) => s.startsAt <= now && s.endsAt > now) ?? null;
  return { ...card, members, activeSubscription: current };
}

export default async function staffRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  const tenantPrefix = async (tenantId: string) => (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).slug.slice(0, 3).toUpperCase();

  app.get("/me", { preHandler: staffGuard() }, async (req) => {
    const identity = await db.identity.findUniqueOrThrow({ where: { id: staff(req).sub }, include: { memberships: { where: { tenantId: staff(req).tid, displayName: { not: null } }, select: { displayName: true }, take: 1 } } });
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: staff(req).tid } });
    return {
      user: { id: identity.id, name: identity.memberships[0]?.displayName ?? identity.fullName, role: staff(req).role, roles: staff(req).roles, signInAs: identity.email ?? identity.phone },
      tenant: tenantView(await moduleAccess(db, tenant.id), tenant),
      services: app.services,
      permissions: await permissionsFor(tenant.id, staff(req).roles, staff(req).sub),
      branches: await branchesFor(staff(req)),
      mustChangePassword: identity.mustChangePassword,
      security: await securityState(tenant.id, identity.id),
      idleMinutes: await idleMinutes(tenant.id, req.sessionState?.client ?? "web"),
    };
  });

  // ── patients ──
  const idParam = z.object({ id: z.string().uuid() });
  app.get("/patients", { preHandler: staffGuard("patients:read") }, async (req) => {
    const { q, before } = z.object({ q: z.string().trim().max(60).optional(), before: beforeParam }).parse(req.query);
    const rows = await withTenant(db, staff(req).tid, async (tx) =>
      tx.patient.findMany({ where: q ? await patientSearch(tx, staff(req).tid, q, 50, before) : { ...inUse, ...olderThan(before) }, include: { formerRecords: { select: { patientNo: true } } }, orderBy: NEWEST_FIRST, take: 50 }),
    );
    return rows.map((p) => ({ ...patientFor(req, p), formerNos: p.formerRecords.map((f) => f.patientNo) }));
  });

  // Everything the front desk and doctor need about one patient. The record belongs to the whole hospital; visits and bills belong to their branch,
  // and each part is there only for people whose work it is.
  app.get("/patients/:id", { preHandler: staffGuard("patients:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const tenantId = staff(req).tid;
    const seesVisits = hasPermission(req, "appointments:read"), seesBills = hasPermission(req, "billing:read");
    return withTenant(db, tenantId, async (tx) => {
      const p = await tx.patient.findUnique({ where: { id }, include: { mergedInto: { select: { id: true, patientNo: true, fullName: true } }, formerRecords: { select: { patientNo: true, mergedAt: true } } } });
      if (!p) throw httpError(404, "Patient not found");
      // An old link or a printed card with the number of a joined record: say where the patient is now.
      if (p.mergedInto) return { id: p.id, patientNo: p.patientNo, fullName: p.fullName, mergedInto: p.mergedInto };
      const [coverage, appointments, invoices, open, visitsTotal, billsTotal] = await Promise.all([
        hasPermission(req, "cards:read") ? coverageFor(tx, tenantId, id) : null,
        seesVisits ? tx.appointment.findMany({ where: { patientId: id, ...inAnyBranch(req) }, include: appointmentInclude, orderBy: { scheduledAt: "desc" }, take: 30 }) : [],
        seesBills ? tx.invoice.findMany({ where: { patientId: id, ...inAnyBranch(req) }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, createdAt: true } }) : [],
        // What is owed counts every open bill, however old, not only the newest ones listed.
        seesBills ? tx.invoice.findMany({ where: { patientId: id, ...inAnyBranch(req), status: { in: ["UNPAID", "PARTIAL"] } }, select: { id: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } }) : [],
        seesVisits ? tx.appointment.count({ where: { patientId: id, ...inAnyBranch(req) } }) : 0,
        seesBills ? tx.invoice.count({ where: { patientId: id, ...inAnyBranch(req) } }) : 0,
      ]);
      const owed = open.reduce((a, i) => a + dueOn(i), 0);
      const company = [...(await companyDue(tx, open.map((i) => i.id))).values()].reduce((a, b) => a + b, 0); // a company pays this, not the patient
      await noteView(tx, req, "patient.view", "patient", id);
      return { ...patientFor(req, p), formerNos: p.formerRecords.map((f) => f.patientNo), coverage, appointments, invoices, visitsTotal, billsTotal, outstandingPaise: seesBills ? Math.max(0, owed - company) : null, companyDuePaise: company, sees: { visits: seesVisits, bills: seesBills } };
    });
  });

  // All of one patient's visits and bills, a page at a time: the record above carries only the newest few.
  const paged = z.object(pageParams);
  app.get("/patients/:id/visits", { preHandler: [staffGuard("patients:read"), staffGuard("appointments:read")] }, async (req) => {
    const { id } = idParam.parse(req.params), q = paged.parse(req.query), where = { patientId: id, ...inAnyBranch(req) };
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.patient.findFirst({ where: { id }, select: { id: true } }))) throw httpError(404, "Patient not found");
      return { total: await tx.appointment.count({ where }), rows: await tx.appointment.findMany({ where, include: appointmentInclude, orderBy: [{ scheduledAt: "desc" }, { id: "desc" }], ...pageOf(q) }) };
    });
  });
  app.get("/patients/:id/bills", { preHandler: [staffGuard("patients:read"), staffGuard("billing:read")] }, async (req) => {
    const { id } = idParam.parse(req.params), q = paged.parse(req.query), where = { patientId: id, ...inAnyBranch(req) };
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.patient.findFirst({ where: { id }, select: { id: true } }))) throw httpError(404, "Patient not found");
      return { total: await tx.invoice.count({ where }), rows: await tx.invoice.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, createdAt: true }, ...pageOf(q) }) };
    });
  });

  app.patch("/patients/:id", { config: { care: "normal" }, preHandler: staffGuard("patients:write") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { ageYears, ageMonths, birthYear, dateOfBirth, ...fields } = patientPatchInput.parse(req.body);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      const before = await tx.patient.findFirst({ where: { id, ...inUse } });
      if (!before) throw httpError(404, "Patient not found");
      const data = { ...fields, ...readBirth({ ageYears, ageMonths, birthYear, dateOfBirth }) };
      const after = await tx.patient.update({ where: { id }, data });
      const changed = Object.keys(data).filter((k) => String(before[k as keyof typeof before] ?? "") !== String(after[k as keyof typeof after] ?? ""));
      if (changed.length) await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "patient.update", entity: "patient", entityId: id, meta: { changed } } });
      if (before.phone && changed.includes("phone")) await endAccessByOldPhone(tx, { tenantId, patientId: id, phone: after.phone, by: staff(req).sub });
      return patientFor(req, after);
    });
  });

  app.post("/patients", { config: { care: registrationCare }, preHandler: staffGuard("patients:write") }, async (req, reply) => {
    const { erVisitId, notDuplicate, ageYears, ageMonths, birthYear, dateOfBirth, ...input } = createPatientInput.parse(req.body);
    const birth = readBirth({ ageYears, ageMonths, birthYear, dateOfBirth });
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const prefix = tenant.slug.slice(0, 3).toUpperCase();
    // Someone who arrived unidentified in the emergency department: linking the visit needs what registering an arrival needs.
    if (erVisitId) await need(req, "er:write");
    const patient = await withTenant(db, tenantId, async (tx) => {
      const p = await registerPatient(tx, { tenantId, prefix, by: staff(req).sub, person: input, birth, notDuplicate });
      if (erVisitId) {
        const linked = await tx.erVisit.updateMany({ where: { id: erVisitId, patientId: null, status: { in: OPEN_ER }, ...inScope(req) }, data: { patientId: p.id, patientLabel: p.fullName } });
        if (linked.count !== 1) throw httpError(409, "That emergency visit is closed or already has a patient record");
      }
      return p;
    });
    return reply.code(201).send(patientFor(req, patient));
  });

  // Records that may be the same person as this one, for the banner on the patient page.
  app.get("/patients/:id/duplicates", { preHandler: staffGuard("patients:read") }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withTenant(db, staff(req).tid, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id, ...inUse } });
      if (!p) throw httpError(404, "Patient not found");
      return possibleDuplicates(tx, p, id);
    });
  });

  // ── two records of one person ──
  app.get("/patients/:id/merge/:retiredId", { preHandler: staffGuard("patients:merge") }, async (req) => {
    const { id, retiredId } = z.object({ id: z.string().uuid(), retiredId: z.string().uuid() }).parse(req.params);
    return withTenant(db, staff(req).tid, (tx) => mergePreview(tx, id, retiredId));
  });
  app.post("/patients/:id/merge", { config: { care: "normal" }, preHandler: staffGuard("patients:merge") }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { retiredId, reason } = mergeInput.parse(req.body);
    return withTenant(db, staff(req).tid, (tx) => mergePatients(tx, req, { keptId: id, retiredId, reason }));
  });

  // ── appointments ──
  app.get("/appointments", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const { date } = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(todayIst()) }).parse(req.query);
    const { from, to } = dayRange(date);
    return withTenant(db, staff(req).tid, (tx) =>
      tx.appointment.findMany({ where: { scheduledAt: { gte: from, lt: to }, ...inScope(req) }, include: appointmentInclude, orderBy: { scheduledAt: "asc" } }),
    );
  });

  // Everything booked from today on, for the desk: what is confirmed, and what has been paid towards it.
  app.get("/appointments/booked", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const q = z.object({ q: searchParam, ...pageParams }).parse(req.query), tenantId = staff(req).tid;
    await releaseStale(db, gateway, tenantId);
    const where: Prisma.AppointmentWhereInput = {
      ...inScope(req), status: "SCHEDULED", scheduledAt: { gte: dayRange(todayIst()).from },
      ...(q.q ? { patient: { OR: [{ fullName: { contains: q.q, mode: "insensitive" } }, { phone: { contains: q.q } }, { patientNo: { contains: q.q, mode: "insensitive" } }] } } : {}),
    };
    return withTenant(db, tenantId, async (tx) => ({
      rows: await tx.appointment.findMany({ where, include: appointmentInclude, orderBy: [{ scheduledAt: "asc" }, { id: "asc" }], ...pageOf(q) }),
      total: await tx.appointment.count({ where }),
    }));
  });

  app.post("/appointments", { config: { care: "normal" }, preHandler: staffGuard("appointments:write") }, async (req, reply) => {
    const { backdateReason, ...input } = createAppointmentInput.parse(req.body);
    const tenantId = staff(req).tid;
    const when = bookingTimeProblem(input.scheduledAt);
    const backdated = when?.code === "PAST" && backdateReason !== undefined;
    if (backdated) await need(req, "appointments:backdate");
    else if (when) throw httpError(400, when.code === "PAST" && may(req, "appointments:backdate") ? `${when.message} To enter a visit that has already happened, say why.` : when.message, { code: when.code === "PAST" ? "TIME_PASSED" : "TOO_FAR_AHEAD" });
    if (input.doctorId && !(await listDoctors(db, tenantId)).some((d) => d.id === input.doctorId && d.active)) throw httpError(404, "Doctor not found");
    if (input.channel === "TELE") await assertVideo(app, db, tenantId);
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const created = await withTenant(db, tenantId, async (tx) => {
      const { branchId, branchCode } = req.access!;
      if (!(await tx.patient.findFirst({ where: { id: input.patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      await assertBookable(tx, { tenantId, doctorId: input.doctorId, branchId, scheduledAt: input.scheduledAt, canOverride: backdated || may(req, "appointments:override_slot"), backdated });
      const a = await tx.appointment.create({ data: { tenantId, branchId, tokenNo: await nextToken(tx, tenantId, branchCode, input.scheduledAt), ...input, ...(backdated ? { backdateReason } : {}) } });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: backdated ? "appointment.backdate" : "appointment.book", entity: "appointment", entityId: a.id, meta: backdated ? { scheduledAt: input.scheduledAt.toISOString(), reason: backdateReason } : {} } });
      await bookTele(tx, a, { tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch: { id: branchId, code: branchCode }, createdBy: staff(req).sub });
      if (!backdated) await confirmAppointment(tx, tenant, a);
      return tx.appointment.findUniqueOrThrow({ where: { id: a.id }, include: appointmentInclude });
    });
    return reply.code(201).send(created);
  });

  app.patch("/appointments/:id", { config: { care: visitStatusCare }, preHandler: staffGuard("appointments:write") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { status, recordedAt: enteredAt } = updateAppointmentStatusInput.parse(req.body);
    const tenantId = staff(req).tid;
    const prefix = await tenantPrefix(tenantId);
    return withTenant(db, tenantId, (tx) => onceFromPhone(tx, req, "VISIT_STATUS", { recordedAt: enteredAt }, async () => {
      const at = recordedAt(enteredAt);
      await holdVisit(tx, id);
      const appt = await tx.appointment.findFirst({ where: { id, ...inScope(req) } });
      if (!appt) throw httpError(404, "Appointment not found");
      // Kept on a phone since another day: the patient has long gone home, and a bill made now would be for a visit nobody can confirm.
      if (at && istDateOf(at) !== todayIst()) throw httpError(409, "This was entered on another day, so it was not saved. Check the visit and enter it at the desk.", { code: "TOO_OLD" });
      if (appt.status === status) throw httpError(409, status === "CHECKED_IN" ? "This patient is already checked in" : `This visit is already ${status.toLowerCase().replace("_", " ")}`, { code: "ALREADY" });
      if (!TRANSITIONS[appt.status]?.includes(status)) throw httpError(409, notPossible(appt.status, status), { code: "NOT_POSSIBLE" });
      // Closing the visit locks the doctor's note. One that has been started must be signed first, or the prescription in it never reaches the patient.
      if (status === "COMPLETED" && (await tx.consultation.count({ where: { appointmentId: id, completedAt: null, OR: [{ items: { some: {} } }, ...(["complaints", "findings", "diagnosis", "advice"] as const).map((k) => ({ [k]: { not: null, notIn: [""] } }))] } }))) throw httpError(409, "The doctor's note for this visit is not signed yet. The doctor completes the visit from the consultation screen.", { code: "NOTE_OPEN" });
      let feeWaived = appt.feeWaived, moneyHeld = false;
      if (status === "CHECKED_IN") return checkIn(tx, appt, { tenantPrefix: prefix, branch: req.access!.allowed.find((b) => b.id === appt.branchId)!, createdBy: staff(req).sub }).then(async (r) => tx.appointment.findUniqueOrThrow({ where: { id: r.id }, include: appointmentInclude }));
      if (status === "CANCELLED" || status === "NO_SHOW") {
        await releaseCoverage(tx, appt.id);
        await releaseUses(tx, { appointmentId: appt.id }, staff(req).sub, "The visit did not happen");
        feeWaived = false;
        // An invoice with money already taken stays open for a manual refund; an unpaid one is voided.
        await forgetReminder(tx, appt);
        moneyHeld = !(await voidIfUnpaid(tx, { appointmentId: appt.id, by: staff(req).sub, reason: status === "NO_SHOW" ? "Patient did not come" : "Visit cancelled" }));
      }
      const done = await tx.appointment.update({ where: { id }, data: { status, feeWaived }, include: appointmentInclude });
      // Money already taken for a visit that will not happen: whoever cancels it should know there is a refund to make.
      return moneyHeld ? { ...done, refundDue: true } : done;
    }, (aid) => tx.appointment.findUniqueOrThrow({ where: { id: aid }, include: appointmentInclude })));
  });

  app.get("/dashboard/today", { preHandler: staffGuard("appointments:read") }, async (req) => {
    const { from, to } = dayRange(todayIst());
    const list = await withTenant(db, staff(req).tid, (tx) =>
      tx.appointment.findMany({ where: { scheduledAt: { gte: from, lt: to }, ...inScope(req) }, include: appointmentInclude, orderBy: { scheduledAt: "asc" } }),
    );
    return { total: list.length, completed: list.filter((a) => a.status === "COMPLETED").length, appointments: list };
  });

  // ── health cards ── a card already sold keeps covering visits when the module is switched off; it cannot be sold or renewed then
  const cards = featureGate(db, "cards");
  app.get("/card-plans", { preHandler: staffGuard("cards:read") }, async (req) => {
    const { all } = z.object({ all: z.literal("1").optional() }).parse(req.query);
    return withTenant(db, staff(req).tid, (tx) => tx.healthCardPlan.findMany({ where: all ? {} : { active: true }, orderBy: { planPricePaise: "asc" } }));
  });
  // What the hospital sells is a price, so it is kept by whoever keeps the price list. A change never touches a period already bought.
  const oneMember = (i: { type: string; maxMembers: number }) => { if (i.type === "INDIVIDUAL" && i.maxMembers !== 1) throw httpError(400, "An individual card covers one person"); };
  app.post("/card-plans", { config: { care: "normal" }, preHandler: [cards, staffGuard("billing:close")] }, async (req, reply) => {
    const input = cardPlanInput.parse(req.body), tenantId = staff(req).tid;
    oneMember(input);
    return reply.code(201).send(await withTenant(db, tenantId, (tx) => tx.healthCardPlan.create({ data: { tenantId, ...input } })));
  });
  app.patch("/card-plans/:id", { config: { care: "normal" }, preHandler: [cards, staffGuard("billing:close")] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params), input = cardPlanInput.parse(req.body);
    oneMember(input);
    return withTenant(db, staff(req).tid, async (tx) => {
      if (!(await tx.healthCardPlan.findFirst({ where: { id } }))) throw httpError(404, "Plan not found");
      return tx.healthCardPlan.update({ where: { id }, data: input });
    });
  });

  app.get("/cards", { preHandler: staffGuard("cards:read") }, async (req) => {
    const { q, before: b } = z.object({ q: z.string().trim().max(60).optional(), before: beforeParam }).parse(req.query);
    const tenantId = staff(req).tid;
    const older = !b ? {} : b.id ? { AND: [{ issuedAt: { lte: b.at } }, { OR: [{ issuedAt: { lt: b.at } }, { id: { lt: b.id } }] }] } : { issuedAt: { lt: b.at } };
    return withTenant(db, tenantId, async (tx) => {
      const cards = await tx.healthCard.findMany({
        where: { ...older, ...(q ? { OR: [{ cardNo: { contains: q, mode: "insensitive" } }, { owner: { fullName: { contains: q, mode: "insensitive" } } }, { owner: { phone: { contains: q } } }] } : {}) },
        include: { plan: true, owner: { select: patientBrief }, members: true, subscriptions: { orderBy: { endsAt: "desc" }, take: 1 } },
        orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
        take: 50,
      });
      return cards.map((c) => ({ ...c, createdAt: c.issuedAt, planEndsAt: c.subscriptions[0]?.endsAt ?? null }));
    });
  });

  // Desk lookup by card number (QR payload) or by patient.
  app.get("/cards/lookup", { preHandler: staffGuard("cards:read") }, async (req, reply) => {
    const { cardNo, patientId } = z.object({ cardNo: z.string().trim().optional(), patientId: z.string().uuid().optional() }).parse(req.query);
    const tenantId = staff(req).tid;
    return withTenant(db, tenantId, async (tx) => {
      let pid = patientId;
      if (!pid && cardNo) {
        const card = await tx.healthCard.findUnique({ where: { tenantId_cardNo: { tenantId, cardNo: cardNo.toUpperCase() } }, include: { owner: true } });
        if (!card) return reply.code(404).send({ error: "Card not found" });
        return cardView(tx, tenantId, card.id);
      }
      if (!pid) return reply.code(400).send({ error: "cardNo or patientId required" });
      const member = await tx.healthCardMember.findUnique({ where: { tenantId_patientId: { tenantId, patientId: pid } } });
      if (!member) return reply.code(404).send({ error: "Patient has no health card" });
      return cardView(tx, tenantId, member.cardId);
    });
  });

  app.get("/cards/:id", { preHandler: staffGuard("cards:read") }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withTenant(db, staff(req).tid, (tx) => cardView(tx, staff(req).tid, id));
  });

  app.post("/cards", { config: { care: "normal" }, preHandler: [cards, staffGuard("cards:write")] }, async (req, reply) => {
    const input = issueCardInput.parse(req.body);
    const tenantId = staff(req).tid;
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const memberIds = [...new Set([input.ownerPatientId, ...input.memberPatientIds])];
    return once(db, req, reply, 201, async (tx) => {
      const plan = await tx.healthCardPlan.findFirst({ where: { id: input.planId, active: true } });
      if (!plan) throw httpError(404, "Plan not found");
      if (memberIds.length > plan.maxMembers) throw httpError(400, `This plan covers at most ${plan.maxMembers} member(s)`);
      const patients = await tx.patient.findMany({ where: { id: { in: memberIds }, ...inUse } });
      if (patients.length !== memberIds.length) throw httpError(404, "Patient not found");
      const already = await tx.healthCardMember.findFirst({ where: { patientId: { in: memberIds } }, include: { patient: true } });
      if (already) throw httpError(409, `${already.patient.fullName} already has a health card`);

      const now = new Date();
      const card = await tx.healthCard.create({
        data: { tenantId, cardNo: newCardNo(tenant.slug.slice(0, 3).toUpperCase()), planId: plan.id, ownerPatientId: input.ownerPatientId, issueFeePaise: plan.issueFeePaise },
      });
      await tx.healthCardMember.createMany({ data: memberIds.map((patientId) => ({ tenantId, cardId: card.id, patientId })) });
      await tx.cardSubscription.create({
        data: { tenantId, cardId: card.id, startsAt: now, endsAt: addMonths(now, plan.durationMonths), pricePaise: plan.planPricePaise, paymentMethod: input.paymentMethod, inPersonLimit: plan.inPersonVisits, teleLimit: plan.teleVisits },
      });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "card.issue", entity: "health_card", entityId: card.id, meta: { totalPaise: plan.issueFeePaise + plan.planPricePaise, paymentMethod: input.paymentMethod } } });
      const invoice = await createInvoice(tx, {
        tenantId, tenantPrefix: tenant.slug.slice(0, 3).toUpperCase(), branch: { id: req.access!.branchId, code: req.access!.branchCode }, patientId: input.ownerPatientId, source: "HEALTH_CARD", createdBy: staff(req).sub,
        lines: [
          { kind: "CARD_ISSUE", description: `${plan.name}: card fee`, quantity: 1, unitPaise: plan.issueFeePaise },
          { kind: "CARD_PLAN", description: `${plan.name}: ${plan.durationMonths}-month care plan`, quantity: 1, unitPaise: plan.planPricePaise },
        ],
        payment: { method: input.paymentMethod },
      });
      return { ...(await cardView(tx, tenantId, card.id)), amountDuePaise: plan.issueFeePaise + plan.planPricePaise, invoiceId: invoice.id };
    });
  });

  // Renewal: no card fee again, only the plan price. The new period starts when the current one ends.
  app.post("/cards/:id/renew", { config: { care: "normal" }, preHandler: [cards, staffGuard("cards:write")] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { paymentMethod } = renewCardInput.parse(req.body);
    const tenantId = staff(req).tid;
    return once(db, req, reply, 201, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.health_cards WHERE id = ${id}::uuid FOR NO KEY UPDATE`; // two renewals follow each other instead of covering the same months
      const card = await tx.healthCard.findUnique({ where: { id }, include: { plan: true, subscriptions: { orderBy: { endsAt: "desc" }, take: 1 } } });
      if (!card) throw httpError(404, "Card not found");
      if (card.status !== "ACTIVE") throw httpError(409, "Card is blocked");
      const now = new Date();
      const last = card.subscriptions[0]?.endsAt;
      const startsAt = last && last > now ? last : now;
      await tx.cardSubscription.create({
        data: { tenantId, cardId: id, startsAt, endsAt: addMonths(startsAt, card.plan.durationMonths), pricePaise: card.plan.planPricePaise, paymentMethod, inPersonLimit: card.plan.inPersonVisits, teleLimit: card.plan.teleVisits },
      });
      await tx.auditLog.create({ data: { tenantId, actorIdentityId: staff(req).sub, action: "card.renew", entity: "health_card", entityId: id, meta: { pricePaise: card.plan.planPricePaise, paymentMethod } } });
      const invoice = await createInvoice(tx, {
        tenantId, tenantPrefix: await tenantPrefix(tenantId), branch: { id: req.access!.branchId, code: req.access!.branchCode }, patientId: card.ownerPatientId, source: "HEALTH_CARD", createdBy: staff(req).sub,
        lines: [{ kind: "CARD_PLAN", description: `${card.plan.name}: ${card.plan.durationMonths}-month renewal`, quantity: 1, unitPaise: card.plan.planPricePaise }],
        payment: { method: paymentMethod },
      });
      return { ...(await cardView(tx, tenantId, id)), amountDuePaise: card.plan.planPricePaise, invoiceId: invoice.id };
    });
  });

  app.post("/cards/:id/members", { config: { care: "normal" }, preHandler: [cards, staffGuard("cards:write")] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { patientId } = addMemberInput.parse(req.body);
    const tenantId = staff(req).tid;
    const view = await withTenant(db, tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM hms.health_cards WHERE id = ${id}::uuid FOR NO KEY UPDATE`; // two people added at once are counted one after the other
      const card = await tx.healthCard.findUnique({ where: { id }, include: { plan: true, members: true } });
      if (!card) throw httpError(404, "Card not found");
      if (card.members.length >= card.plan.maxMembers) throw httpError(409, `This card already has ${card.plan.maxMembers} member(s)`);
      if (await tx.healthCardMember.findUnique({ where: { tenantId_patientId: { tenantId, patientId } } })) throw httpError(409, "Patient already has a health card");
      if (!(await tx.patient.findFirst({ where: { id: patientId, ...inUse } }))) throw httpError(404, "Patient not found");
      await tx.healthCardMember.create({ data: { tenantId, cardId: id, patientId } });
      return cardView(tx, tenantId, id);
    });
    return reply.code(201).send(view);
  });
}
