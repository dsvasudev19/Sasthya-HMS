import type { TenantTx } from "@hms/db";
import { consultationInvoice } from "./billing";
import { applyCoverage } from "./cards";
import { patientBrief } from "./patients";

/**
 * Checks a patient in: applies their health card if it covers the visit, and raises the consultation bill. One place, so the
 * reception screen, the scanner and the mobile app all do exactly the same thing.
 */
export async function checkIn(tx: TenantTx, appt: { id: string; tenantId: string; branchId: string; patientId: string; doctorId: string | null; channel: "IN_PERSON" | "TELE"; feeWaived: boolean }, o: { tenantPrefix: string; branch: { id: string; code: string }; createdBy: string }) {
  // A video visit may have been billed when it was booked; its card visit was used then, not again now.
  const billed = await tx.invoice.count({ where: { appointmentId: appt.id } });
  const feeWaived = billed ? appt.feeWaived : await applyCoverage(tx, appt as never);
  await consultationInvoice(tx, appt as never, { tenantPrefix: o.tenantPrefix, branch: o.branch, feeWaived, createdBy: o.createdBy });
  return tx.appointment.update({ where: { id: appt.id }, data: { status: "CHECKED_IN", feeWaived }, include: { invoice: { select: { id: true, invoiceNo: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } }, patient: { select: patientBrief }, doctor: { select: { id: true, fullName: true } } } });
}
