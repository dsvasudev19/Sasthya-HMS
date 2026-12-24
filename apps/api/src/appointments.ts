import type { TenantTx } from "@hms/db";
import { consultationInvoice } from "./billing";
import { applyCoverage } from "./cards";
import { patientBrief } from "./patients";
import { httpError } from "./util";

/**
 * Holds a visit still until this change is done. Whoever changes its status, signs it or bills it takes this first and reads it afterwards, so that the desk
 * cancelling and the doctor signing at the same moment come one after the other. Taken before the lock on the patient's money, never after.
 */
export const holdVisit = (tx: TenantTx, id: string) => tx.$queryRaw`SELECT id FROM hms.appointments WHERE id = ${id}::uuid FOR NO KEY UPDATE`;

/**
 * Checks a patient in: applies their health card if it covers the visit, and raises the consultation bill. One place, so the
 * reception screen, the scanner and the mobile app all do exactly the same thing.
 */
export async function checkIn(tx: TenantTx, appt: { id: string; tenantId: string; branchId: string; patientId: string; doctorId: string | null; channel: "IN_PERSON" | "TELE"; feeWaived: boolean }, o: { tenantPrefix: string; branch: { id: string; code: string }; createdBy: string }) {
  await holdVisit(tx, appt.id);
  const now = await tx.appointment.findUniqueOrThrow({ where: { id: appt.id }, select: { status: true } });
  if (now.status !== "SCHEDULED") throw httpError(409, now.status === "CHECKED_IN" ? "This patient is already checked in" : `This visit is already ${now.status.toLowerCase().replace("_", " ")}`, { code: "ALREADY" });
  // A video visit may have been billed when it was booked; its card visit was used then, not again now.
  const billed = await tx.invoice.count({ where: { appointmentId: appt.id } });
  const feeWaived = billed ? appt.feeWaived : await applyCoverage(tx, appt as never);
  await consultationInvoice(tx, appt as never, { tenantPrefix: o.tenantPrefix, branch: o.branch, feeWaived, createdBy: o.createdBy });
  return tx.appointment.update({ where: { id: appt.id }, data: { status: "CHECKED_IN", feeWaived }, include: { invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } }, patient: { select: patientBrief }, doctor: { select: { id: true, fullName: true } } } });
}
