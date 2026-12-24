import type { FastifyRequest } from "fastify";
import { bookingTimeProblem } from "@hms/contracts";
import type { PrismaClient, TenantTx } from "@hms/db";
import { hasPermission, inScope, may } from "./authz";
import { consultationFee } from "./billing";
import { assertBookable, istDateOf, nextToken } from "./booking";
import { canCover, coverageFor } from "./cards";
import { listDoctors, type DoctorRow } from "./doctorList";
import { dayRange, staff, todayIst } from "./guards";
import { confirmAppointment, forgetReminder } from "./notify";
import { coveringPackage } from "./packages";
import { httpError } from "./util";

/** "Dr Asha Rao", whether or not the name was entered with its title. */
export const drName = (name: string | null | undefined) => (name ? `Dr ${name.replace(/^Dr\.?\s+/i, "")}` : "the doctor");

/** The people patients are booked with: those with the Doctor role or a doctor's profile. An owner or administrator may hold a doctor's permissions without seeing anyone; they count only when there is nobody else. */
export async function seeingPatients(db: PrismaClient, tenantId: string): Promise<DoctorRow[]> {
  const all = (await listDoctors(db, tenantId)).filter((d) => d.active), doctors = all.filter((d) => d.isDoctor || d.hasProfile);
  return doctors.length ? doctors : all;
}

// ───────────── the waiting-room settings ─────────────

export interface WaitingRoom { /** First name and initial beside the token. Off until the hospital decides otherwise. */ showNames: boolean; /** Where each doctor sits, by branch: { branchId: { doctorId: "Room 2" } }. */ rooms: Record<string, Record<string, string>> }
export async function waitingRoom(tx: TenantTx, tenantId: string): Promise<WaitingRoom> {
  const v = (await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: "waiting_room" } } }))?.value as Partial<WaitingRoom> | undefined;
  return { showNames: v?.showNames === true, rooms: v?.rooms ?? {} };
}

// ───────────── what a visit will cost ─────────────

/** The fee the desk will see on the bill, before anything is saved: the doctor's own, and nothing when a card or a package covers it. */
export async function quoteVisit(tx: TenantTx, o: { tenantId: string; branchId: string; patientId?: string; doctorId?: string | null }) {
  const { fee, price } = await consultationFee(tx, { tenantId: o.tenantId, doctorId: o.doctorId, channel: "IN_PERSON" });
  if (o.patientId) {
    const card = await coverageFor(tx, o.tenantId, o.patientId);
    if (canCover(card, "IN_PERSON")) return { feePaise: 0, listPaise: price, coveredBy: `Health card ${card!.cardNo}` };
    const sale = fee && (await coveringPackage(tx, { patientId: o.patientId, branchId: o.branchId, feeItemId: fee.id }));
    if (sale) return { feePaise: 0, listPaise: price, coveredBy: `Package ${sale}` };
  }
  return { feePaise: price, listPaise: price, coveredBy: null };
}

// ───────────── calling patients in ─────────────

/**
 * Calls the next waiting patient of one doctor: their own first, in the order of the day, then someone who was not booked with any doctor, who becomes
 * theirs. Two people pressing at once get two different patients. Null when nobody is waiting.
 */
export async function callNext(tx: TenantTx, req: FastifyRequest, doctorId: string): Promise<string | null> {
  const { from, to } = dayRange(todayIst());
  const [next] = await tx.$queryRaw<{ id: string; own: boolean }[]>`
    SELECT id, doctor_id IS NOT NULL AS own FROM hms.appointments
    WHERE branch_id = ANY(${req.access!.branchIds}::uuid[]) AND scheduled_at >= ${from} AND scheduled_at < ${to} AND status = 'CHECKED_IN' AND channel = 'IN_PERSON' AND (doctor_id = ${doctorId}::uuid OR doctor_id IS NULL)
    ORDER BY doctor_id NULLS LAST, scheduled_at, token_no LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if (!next) return null;
  await tx.appointment.update({ where: { id: next.id }, data: { status: "IN_PROGRESS", ...(next.own ? {} : { doctorId }) } });
  await tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: staff(req).sub, action: "appointment.call", entity: "appointment", entityId: next.id, meta: next.own ? {} : { assignedTo: doctorId } } });
  return next.id;
}

/** Calls one patient in, or calls them again when they have not come. A patient booked with another doctor is called only by someone who says so. */
export async function callPatient(tx: TenantTx, req: FastifyRequest, id: string, o: { anyDoctor: boolean; amDoctor: boolean }): Promise<void> {
  const me = staff(req).sub;
  await tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${id}::uuid FOR UPDATE`;
  const a = await tx.appointment.findFirst({ where: { id, ...inScope(req) }, include: { doctor: { select: { fullName: true } } } });
  if (!a) throw httpError(404, "Appointment not found");
  if (a.status !== "CHECKED_IN" && a.status !== "IN_PROGRESS") throw httpError(409, a.status === "SCHEDULED" ? "This patient has not been checked in yet" : "This visit is closed", { code: "NOT_POSSIBLE" });
  if (o.amDoctor && a.doctorId && a.doctorId !== me && !o.anyDoctor) throw httpError(409, `This patient is waiting for ${drName(a.doctor?.fullName)}.`, { code: "OTHER_DOCTOR", doctor: drName(a.doctor?.fullName) });
  await tx.appointment.update({ where: { id }, data: { status: "IN_PROGRESS", calledAt: new Date(), ...(o.amDoctor && !a.doctorId ? { doctorId: me } : {}) } });
  await tx.auditLog.create({ data: { tenantId: staff(req).tid, actorIdentityId: me, action: "appointment.call", entity: "appointment", entityId: id, meta: a.status === "IN_PROGRESS" ? { again: true } : {} } });
}

// ───────────── moving a visit ─────────────

/**
 * Another time, another doctor, or both. The visit keeps its history, and its token when it stays on the same day. A visit that is already billed names
 * its doctor on the bill, so it cannot be given to someone else; it is cancelled and booked again.
 */
export async function moveVisit(tx: TenantTx, req: FastifyRequest, o: { id: string; scheduledAt?: Date; doctorId?: string | null; tenant: Parameters<typeof confirmAppointment>[1]; tell: boolean }): Promise<void> {
  await tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${o.id}::uuid FOR UPDATE`;
  const a = await tx.appointment.findFirst({ where: { id: o.id, ...inScope(req) }, include: { invoice: { select: { status: true } }, doctor: { select: { fullName: true } } } });
  if (!a) throw httpError(404, "Appointment not found");
  const at = o.scheduledAt ?? a.scheduledAt, doctorId = o.doctorId === undefined ? a.doctorId : o.doctorId;
  const newTime = at.getTime() !== a.scheduledAt.getTime(), newDoctor = doctorId !== a.doctorId;
  if (!newTime && !newDoctor) throw httpError(400, "Nothing was changed. Choose another time or another doctor.");
  if (a.status !== "SCHEDULED" && a.status !== "CHECKED_IN") throw httpError(409, "Only a visit that has not started can be moved", { code: "NOT_POSSIBLE" });
  if (a.status === "CHECKED_IN" && newTime) throw httpError(409, "The patient is already here. The visit can be given to another doctor, not moved to another time.", { code: "NOT_POSSIBLE" });
  if (newDoctor && a.doctorId && a.invoice && a.invoice.status !== "VOID") throw httpError(409, `This visit is already billed for ${drName(a.doctor?.fullName)}. Cancel it, which cancels an unpaid bill too, and book the patient with the other doctor.`, { code: "BILLED" });
  if (newTime) { const problem = bookingTimeProblem(at); if (problem) throw httpError(400, problem.message, { code: "TIME_PASSED" }); }
  if (newTime || a.status === "SCHEDULED") await assertBookable(tx, { tenantId: a.tenantId, doctorId, branchId: a.branchId, scheduledAt: at, canOverride: may(req, "appointments:override_slot") });
  const sameDay = istDateOf(a.scheduledAt) === istDateOf(at);
  if (newTime) await forgetReminder(tx, a);
  const moved = await tx.appointment.update({ where: { id: a.id }, data: { scheduledAt: at, doctorId, ...(sameDay ? {} : { tokenNo: await nextToken(tx, a.tenantId, req.access!.allowed.find((b) => b.id === a.branchId)!.code, at) }) } });
  await tx.auditLog.create({ data: { tenantId: a.tenantId, actorIdentityId: staff(req).sub, action: "appointment.move", entity: "appointment", entityId: a.id, meta: { ...(newTime ? { from: a.scheduledAt.toISOString(), to: at.toISOString() } : {}), ...(newDoctor ? { fromDoctor: a.doctorId, toDoctor: doctorId } : {}) } } });
  if (newTime && o.tell) await confirmAppointment(tx, o.tenant, moved, true);
}

// ───────────── the day's list ─────────────

const visitInclude = {
  patient: { select: { id: true, fullName: true, patientNo: true, phone: true, gender: true, dateOfBirth: true, dobEstimated: true } },
  doctor: { select: { id: true, fullName: true } },
  tele: { select: { status: true, patientJoinedAt: true } },
  invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } },
  consultation: { select: { vitals: true, vitalsAt: true, completedAt: true } },
} as const;
/** The most a screen shows of one day. A hospital with more than this in one branch looks at one doctor at a time. */
const MOST = 400;

/** Today's open visits with what each desk needs of them. The bill is there for people who may see bills, and only whether vitals were taken, never the readings. */
export async function todaysVisits(tx: TenantTx, req: FastifyRequest) {
  const { from, to } = dayRange(todayIst());
  const where = { ...inScope(req), scheduledAt: { gte: from, lt: to } };
  const byStatus = await tx.appointment.groupBy({ by: ["status"], where, _count: { _all: true } });
  const n = (...s: string[]) => byStatus.filter((r) => s.includes(r.status)).reduce((t, r) => t + r._count._all, 0);
  const rows = await tx.appointment.findMany({ where: { ...where, status: { in: ["SCHEDULED", "CHECKED_IN", "IN_PROGRESS"] } }, include: visitInclude, orderBy: [{ scheduledAt: "asc" }, { tokenNo: "asc" }], take: MOST });
  const bills = hasPermission(req, "billing:read");
  return {
    counts: { expected: n("SCHEDULED"), waiting: n("CHECKED_IN"), inRoom: n("IN_PROGRESS"), seen: n("COMPLETED"), notComing: n("CANCELLED", "NO_SHOW") },
    more: Math.max(0, n("SCHEDULED", "CHECKED_IN", "IN_PROGRESS") - rows.length),
    visits: rows.map(({ consultation, invoice, tenantId: _, ...a }) => ({ ...a, vitalsTaken: !!consultation?.vitalsAt || Object.keys((consultation?.vitals as object | null) ?? {}).length > 0, ...(bills ? { invoice } : {}) })),
  };
}
