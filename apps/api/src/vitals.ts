import type { Vitals } from "@hms/contracts";
import type { TenantTx } from "@hms/db";
import { recordedAt } from "./deviceEntries";
import { holdVisit } from "./locks";
import { httpError } from "./util";
import { assertPressure, readNote } from "./visitNote";

export async function loadAppointment(tx: TenantTx, id: string, branchIds: string[]) {
  const a = await tx.appointment.findFirst({ where: { id, branchId: { in: branchIds } }, include: { patient: true, doctor: { select: { id: true, fullName: true } }, invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } } } });
  if (!a) throw httpError(404, "Appointment not found");
  return a;
}

/** The consultation can be edited while the patient is checked in or in the room, and until it is completed. */
export function assertEditable(status: string, completedAt: Date | null | undefined) {
  if (!["CHECKED_IN", "IN_PROGRESS"].includes(status)) throw httpError(409, "The patient must be checked in");
  if (completedAt) throw httpError(409, "This consultation is already completed");
}

export async function ensureConsultation(tx: TenantTx, tenantId: string, a: { id: string; patientId: string; status: string }, doctorId?: string) {
  const existing = await tx.consultation.findUnique({ where: { tenantId_appointmentId: { tenantId, appointmentId: a.id } } });
  if (existing) return existing;
  return tx.consultation.create({ data: { tenantId, appointmentId: a.id, patientId: a.patientId, doctorId } });
}

/** The readings of one visit, with the time they were taken. Older ones never replace newer ones unless somebody has looked at both and says so. */
export async function saveVitals(tx: TenantTx, o: { tenantId: string; visitId: string; branchIds: string[]; vitals: Vitals; at?: Date; /** Somebody has decided that readings from more than a day ago are still to go into this visit. */ late?: boolean; replaceNewer?: boolean; by: string }) {
  const { tenantId, visitId: id, vitals, at, replaceNewer } = o;
  const taken = (o.late && at && at < new Date() ? at : recordedAt(at)) ?? new Date();
  await holdVisit(tx, id);
  const appt = await loadAppointment(tx, id, o.branchIds);
  await ensureConsultation(tx, tenantId, appt);
  const c = await tx.consultation.findUniqueOrThrow({ where: { tenantId_appointmentId: { tenantId, appointmentId: id } } });
  assertEditable(appt.status, c.completedAt);
  const older = at && c.vitalsAt && c.vitalsAt > taken;
  const clash = older ? Object.keys(vitals).filter((k) => (c.vitals as Record<string, unknown> | null)?.[k] !== undefined && (c.vitals as Record<string, unknown>)[k] !== vitals[k as keyof typeof vitals]) : [];
  if (clash.length && !replaceNewer) throw httpError(409, "Newer vitals were saved for this visit while you were offline. Yours were not saved over them.", { code: "NEWER_READINGS", saved: c.vitals, savedAt: c.vitalsAt, yours: vitals, yoursAt: taken });
  const u = await tx.consultation.update({ where: { id: c.id }, data: { vitals: { ...((c.vitals as object | null) ?? {}), ...vitals }, vitalsAt: older && !replaceNewer ? c.vitalsAt : taken, vitalsBy: o.by } });
  assertPressure(u.vitals);
  return readNote(tx, c.id);
}
