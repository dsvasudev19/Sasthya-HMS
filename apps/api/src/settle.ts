import { withTenant, type PrismaClient } from "@hms/db";
import { whoPays } from "./credits";
import { recordPayment } from "./billing";
import { lockPatientMoney } from "./money";

/** Money a gateway says it has taken for something we asked it to take: a link or an app's order (`ref`). */
export interface GatewayMoney { tenantId: string; invoiceId: string; ref: string; paymentId: string; amountPaise: number; method: "CARD" | "UPI" }
export type Settled = "recorded" | "duplicate" | "unmatched" | "unknown";

/** Puts it on the bill once, however often it is reported. */
export async function settle(db: PrismaClient, o: GatewayMoney): Promise<Settled> {
  try {
    return await withTenant(db, o.tenantId, async (tx) => {
        const pl = await tx.paymentLink.findUnique({ where: { tenantId_gatewayRef: { tenantId: o.tenantId, gatewayRef: o.ref } } });
        const inv = await tx.invoice.findUnique({ where: { id: o.invoiceId } });
        if (inv) await lockPatientMoney(tx, o.tenantId, inv.patientId);
        if (await tx.payment.findUnique({ where: { tenantId_externalId: { tenantId: o.tenantId, externalId: o.paymentId } } })) return "duplicate";
        if (await tx.unmatchedPayment.findUnique({ where: { tenantId_gatewayPaymentId: { tenantId: o.tenantId, gatewayPaymentId: o.paymentId } } })) return "duplicate";
        // Money that the bill cannot take (paid twice, voided or refunded meanwhile, or a link this system did not make) is real money all the same.
        // It waits on the "Online payments without a bill" list until someone uses it, keeps it as a deposit, or sends it back.
        const park = async (cause: string, at: { branchId: string; invoiceId?: string; patientId?: string | null }) => {
          await tx.unmatchedPayment.create({ data: { tenantId: o.tenantId, branchId: at.branchId, invoiceId: at.invoiceId, patientId: at.patientId, gatewayPaymentId: o.paymentId, amountPaise: o.amountPaise, method: o.method, cause } });
          await tx.auditLog.create({ data: { tenantId: o.tenantId, action: "payment.unmatched", entity: "invoice", entityId: o.invoiceId, meta: { gatewayPaymentId: o.paymentId, amountPaise: o.amountPaise, cause } } });
        };
        if (!pl || pl.invoiceId !== o.invoiceId || !inv) {
          const branchId = inv?.branchId ?? (await tx.branch.findFirst({ where: { isMain: true }, select: { id: true } }))?.id;
          if (branchId) await park("LINK_NOT_FOUND", { branchId, invoiceId: inv?.id, patientId: inv?.patientId });
          return "unknown";
        }
        const now = await tx.invoice.findUniqueOrThrow({ where: { id: inv.id } }); // as it is now that nobody else is changing it
        await tx.paymentLink.update({ where: { id: pl.id }, data: { status: "PAID" } });
        // A company may have taken on its part since the link was made: that part is not the patient's to pay.
        const cause = now.status === "VOID" ? "BILL_VOID" : now.status === "REFUNDED" ? "BILL_REFUNDED" : o.amountPaise > (await whoPays(tx, now)).patientDuePaise ? "MORE_THAN_DUE" : null;
        if (cause) { await park(cause, { branchId: now.branchId, invoiceId: now.id, patientId: now.patientId }); return "unmatched"; }
        await recordPayment(tx, o.tenantId, o.invoiceId, { amountPaise: o.amountPaise, method: o.method, reference: o.paymentId, externalId: o.paymentId });
        return "recorded";
      });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return "duplicate"; // a simultaneous delivery won the race
    throw e;
  }
}
