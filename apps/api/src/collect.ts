import { GatewayError, type PaymentGateway } from "@hms/billing-core";
import { withTenant, type PrismaClient } from "@hms/db";
import { releaseCoverage } from "./cards";
import { voidIfUnpaid } from "./billing";
import { staleBefore } from "./holds";
import { settle } from "./settle";
import { holdVisit } from "./locks";

/**
 * Asks the gateway about the orders made for one bill (a desk's QR code, or the app's checkout) and puts on the bill what has been taken. This is how money
 * arrives where the gateway's callbacks cannot reach us. Returns what was newly recorded; settle() keeps one payment from being counted twice.
 */
export async function collect(db: PrismaClient, gateway: PaymentGateway, tenantId: string, invoiceId: string): Promise<number> {
  // An order has no page of its own; a payment link does, and is reported by the gateway itself.
  const orders = await withTenant(db, tenantId, (tx) => tx.paymentLink.findMany({ where: { invoiceId, url: "", status: "CREATED", createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } }, orderBy: { createdAt: "desc" }, take: 10 }));
  let taken = 0;
  for (const o of orders) {
    // An order the gateway says it does not know (made before the keys or the gateway were changed) has no money on it here, and must not hide
    // what the others have. No answer at all is different: the caller has to hear of that.
    const paid = await gateway.orderPayments(o.gatewayRef).catch((e: unknown) => { if (e instanceof GatewayError && /answered 4(00|04)$/.test(e.message)) return []; throw e; });
    for (const p of paid) {
      if ((await settle(db, { tenantId, invoiceId, ref: o.gatewayRef, paymentId: p.id, amountPaise: p.amountPaise, method: p.method })) === "recorded") taken += p.amountPaise;
    }
  }
  return taken;
}

/** Lets go of bookings that were never paid for. The gateway is asked first: somebody may have paid and closed the app before it could say so. */
export async function releaseStale(db: PrismaClient, gateway: PaymentGateway | null, tenantId: string): Promise<void> {
  const stale = await withTenant(db, tenantId, (tx) => tx.appointment.findMany({ where: { status: "PENDING_PAYMENT", createdAt: { lt: staleBefore() } }, select: { id: true, invoice: { select: { id: true } } }, take: 20 }));
  for (const a of stale) {
    // A gateway that does not answer leaves the booking for the next time: it may have been paid.
    if (gateway && a.invoice) { try { await collect(db, gateway, tenantId, a.invoice.id); } catch { continue; } }
    await withTenant(db, tenantId, async (tx) => {
      await holdVisit(tx, a.id);
      if (!(await tx.appointment.findFirst({ where: { id: a.id, status: "PENDING_PAYMENT" } }))) return;
      await releaseCoverage(tx, a.id);
      if (!(await voidIfUnpaid(tx, { appointmentId: a.id, reason: "The booking charge was not paid in time" }))) return;
      await tx.appointment.update({ where: { id: a.id }, data: { status: "CANCELLED", feeWaived: false } });
      await tx.auditLog.create({ data: { tenantId, action: "appointment.hold.expired", entity: "appointment", entityId: a.id } });
    });
  }
}
