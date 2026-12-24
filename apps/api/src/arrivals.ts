import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { createPatientInput, readBirth } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { checkIn } from "./appointments";
import { hasPermission, inScope } from "./authz";
import { createPatientAdvance, dueOn, recordPayment, type Provisional } from "./billing";
import { nextToken } from "./booking";
import { assertPatientPart, companyDue } from "./credits";
import { dayRange } from "./guards";
import { holdVisit } from "./locks";
import { inUse, registerPatient } from "./patients";
import { appointmentInclude } from "./routes/staff";
import { httpError } from "./util";
import { drName } from "./visits";

export const arrivalInput = z.object({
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
export type Arrival = z.infer<typeof arrivalInput>;

/**
 * The fee of a visit. What the patient was asked for has to be what is due, unless somebody decided afterwards that money taken during a cut stands: then as much
 * as is due goes on the bill and the rest is kept as the patient's deposit, so that every rupee in the drawer is accounted for.
 */
export async function takeFee(tx: TenantTx, o: { tenantId: string; by: string; invoiceId: string | null; due: number; patientId: string; branchId: string; payment: NonNullable<Arrival["payment"]>; provisional?: Provisional; paidStands?: boolean }): Promise<number> {
  const { method, amountPaise } = o.payment, reference = o.payment.reference || undefined, takenAt = o.provisional?.at;
  if (!o.paidStands) {
    if (o.due !== amountPaise) throw httpError(409, o.due === 0 ? "There is nothing to pay for this visit any more. Look at the fee again." : `The fee is ₹${(o.due / 100).toLocaleString("en-IN")}, not ₹${(amountPaise / 100).toLocaleString("en-IN")}. Look at it again before you take the money.`, { code: "FEE_CHANGED", feePaise: o.due });
    await assertPatientPart(tx, await tx.invoice.findUniqueOrThrow({ where: { id: o.invoiceId! } }), o.due);
  }
  const owes = o.invoiceId ? Math.max(0, o.due - ((await companyDue(tx, [o.invoiceId])).get(o.invoiceId) ?? 0)) : 0, onBill = Math.min(owes, amountPaise), over = amountPaise - onBill;
  if (onBill > 0) await recordPayment(tx, o.tenantId, o.invoiceId!, { amountPaise: onBill, method, reference, receivedBy: o.by, takenAt });
  if (over > 0) await createPatientAdvance(tx, { tenantId: o.tenantId, branchId: o.branchId, patientId: o.patientId, amountPaise: over, method, reference, receivedBy: o.by, takenAt, notes: `More than the fee, taken during an internet cut${o.provisional ? ` (${o.provisional.no})` : ""}` });
  return onBill;
}

/**
 * Someone is at the desk: registered if new, booked if not booked, checked in, billed and paid, inside the caller's transaction. The desk uses it as it happens;
 * a visit entered during an internet cut comes here later with the time it really was, and every rule runs again.
 */
export async function arrive(tx: TenantTx, req: FastifyRequest, i: Arrival, o: { tenantId: string; by: string; prefix: string; branch: { id: string; code: string }; provisional?: Provisional; /** Somebody has decided: what was paid stands, whatever the fee is now. */ paidStands?: boolean }) {
  const { tenantId, by, prefix, branch } = o, at = o.provisional?.at ?? new Date(), { from, to } = dayRange(new Date(at.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10));
  let visit = i.appointmentId ? await tx.appointment.findFirst({ where: { id: i.appointmentId, ...inScope(req) } }) : null;
  if (i.appointmentId && !visit) throw httpError(404, "Appointment not found");
  let registered = false, walkIn = false;
  if (visit) {
    await holdVisit(tx, visit.id);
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
    walkIn = true;
    visit = await tx.appointment.create({ data: { tenantId, branchId: branch.id, patientId: patientId!, doctorId: i.doctorId ?? null, scheduledAt: at, tokenNo: await nextToken(tx, tenantId, branch.code, at), channel: "IN_PERSON", reason: i.reason || "Walk-in" } });
  }
  const done = await checkIn(tx, visit, { tenantPrefix: prefix, branch: req.access!.allowed.find((b) => b.id === visit!.branchId)!, createdBy: by });
  const inv = done.invoice, due = inv ? dueOn(inv) : 0;
  if (o.provisional) {
    await tx.appointment.update({ where: { id: visit.id }, data: { provisionalNo: o.provisional.no } });
    if (inv) await tx.invoice.update({ where: { id: inv.id }, data: { provisionalNo: o.provisional.no, occurredAt: o.provisional.at } });
  }
  const paid = i.payment ? await takeFee(tx, { ...o, invoiceId: inv?.id ?? null, due, patientId: visit.patientId, branchId: visit.branchId, payment: i.payment }) : 0;
  await tx.auditLog.create({ data: { tenantId, actorIdentityId: by, action: walkIn ? "appointment.walkin" : "appointment.checkin", entity: "appointment", entityId: visit.id, meta: { via: "desk", ...(registered ? { registered: true } : {}), ...(i.payment ? { paid: i.payment.method } : {}) } } });
  const { invoice, ...appointment } = await tx.appointment.findUniqueOrThrow({ where: { id: visit.id }, include: appointmentInclude });
  return { appointment: { ...appointment, ...(hasPermission(req, "billing:read") ? { invoice } : {}) }, registered, walkIn, duePaise: invoice ? dueOn(invoice) : 0, paidPaise: paid, method: i.payment?.method ?? null };
}
