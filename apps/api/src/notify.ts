import { effectivePlan, hasFeature, type TenantPlanState } from "@hms/billing-core";
import { enqueue, fmtDate, fmtTime, getSettings } from "@hms/notifications";
import type { TenantTx } from "@hms/db";

/** Queues the booking confirmation (honours the hospital's setting). Call inside the booking transaction. */
export async function confirmAppointment(tx: TenantTx, tenant: { id: string; name: string } & TenantPlanState, a: { id: string; patientId: string; scheduledAt: Date; tokenNo: number | null }, moved = false) {
  if (!hasFeature(effectivePlan(tenant), "messaging") || !(await getSettings(tx, tenant.id)).appointmentConfirmed) return;
  await enqueue(tx, {
    tenantId: tenant.id, patientId: a.patientId, template: "APPOINTMENT_CONFIRMED", dedupeKey: moved ? `appt-conf:${a.id}:${a.scheduledAt.getTime()}` : `appt-conf:${a.id}`,
    vars: (l) => ({ hospital: tenant.name, date: fmtDate(a.scheduledAt, l), time: fmtTime(a.scheduledAt, l), token: a.tokenNo ?? "" }),
  });
}

export async function reportReady(tx: TenantTx, tenant: { id: string; name: string } & TenantPlanState, o: { id: string; orderNo: string; patientId: string }, version = 1) {
  if (!hasFeature(effectivePlan(tenant), "messaging") || !(await getSettings(tx, tenant.id)).reportReady) return;
  await enqueue(tx, { tenantId: tenant.id, patientId: o.patientId, template: "REPORT_READY", dedupeKey: version > 1 ? `report:${o.id}:v${version}` : `report:${o.id}`, vars: () => ({ hospital: tenant.name, orderNo: o.orderNo }) });
}

/**
 * A visit that is cancelled or moved: a reminder of the old time that has not gone out is dropped, and one that has makes way for the reminder of the
 * new time (each visit gets one, by its key).
 */
export async function forgetReminder(tx: TenantTx, a: { id: string; scheduledAt: Date }) {
  const old = await tx.message.findFirst({ where: { dedupeKey: `appt-r24:${a.id}` }, select: { id: true, status: true } });
  if (old) await tx.message.update({ where: { id: old.id }, data: { dedupeKey: `appt-r24:${a.id}:${a.scheduledAt.getTime()}`, ...(old.status === "QUEUED" ? { status: "SKIPPED", error: "The visit was cancelled or moved" } : {}) } });
}
