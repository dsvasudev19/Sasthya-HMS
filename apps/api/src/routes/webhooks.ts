import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PaymentGateway } from "@hms/billing-core";
import { withTenant, type PrismaClient } from "@hms/db";
import { recordPayment } from "../billing";
import { whoPays } from "../credits";
import { lockPatientMoney } from "../money";
import { settlePlatformInvoice } from "../platformPay";

const uuid = z.string().uuid();

/** Payment gateway callbacks. The signature is checked against the exact bytes received, so JSON is parsed only afterwards. */
export default async function webhookRoutes(app: FastifyInstance, { db, gateway }: { db: PrismaClient; gateway: PaymentGateway | null }) {
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  app.post("/webhooks/razorpay", { config: { care: "open" } }, async (req, reply) => {
    if (!gateway) return reply.code(404).send({ error: "Not enabled" });
    const raw = req.body as string;
    if (!gateway.verifyWebhook(raw, req.headers["x-razorpay-signature"] as string | undefined)) return reply.code(401).send({ error: "Bad signature" });
    let event: { event?: string; payload?: { payment_link?: { entity?: { id?: string; notes?: { kind?: string; tenantId?: string; invoiceId?: string; platformInvoiceId?: string } } }; payment?: { entity?: { id?: string; amount?: number; method?: string } } } };
    try { event = JSON.parse(raw); } catch { return reply.code(400).send({ error: "Bad JSON" }); }
    if (event.event !== "payment_link.paid") return { ignored: true };

    const link = event.payload?.payment_link?.entity;
    const pay = event.payload?.payment?.entity;
    // Swasthya's own subscription invoices share the endpoint; the link notes say which kind this is.
    if (link?.notes?.kind === "platform") {
      const id = uuid.safeParse(link.notes.platformInvoiceId);
      if (!id.success || !pay?.id) return { ignored: true };
      const inv = await db.platformInvoice.findUnique({ where: { id: id.data } });
      if (!inv || inv.gatewayRef !== link.id || (pay.amount ?? 0) < inv.totalPaise) return { ignored: true };
      return { outcome: (await settlePlatformInvoice(db, id.data, pay.id)).outcome };
    }
    const tenantId = uuid.safeParse(link?.notes?.tenantId);
    const invoiceId = uuid.safeParse(link?.notes?.invoiceId);
    if (!link?.id || !pay?.id || !pay.amount || !tenantId.success || !invoiceId.success) return { ignored: true };

    try {
      const method = pay.method === "card" ? "CARD" as const : "UPI" as const;
      const outcome = await withTenant(db, tenantId.data, async (tx) => {
        const pl = await tx.paymentLink.findUnique({ where: { tenantId_gatewayRef: { tenantId: tenantId.data, gatewayRef: link.id! } } });
        const inv = await tx.invoice.findUnique({ where: { id: invoiceId.data } });
        if (inv) await lockPatientMoney(tx, tenantId.data, inv.patientId);
        if (await tx.payment.findUnique({ where: { tenantId_externalId: { tenantId: tenantId.data, externalId: pay.id! } } })) return "duplicate";
        if (await tx.unmatchedPayment.findUnique({ where: { tenantId_gatewayPaymentId: { tenantId: tenantId.data, gatewayPaymentId: pay.id! } } })) return "duplicate";
        // Money that the bill cannot take (paid twice, voided or refunded meanwhile, or a link this system did not make) is real money all the same.
        // It waits on the "Online payments without a bill" list until someone uses it, keeps it as a deposit, or sends it back.
        const park = async (cause: string, at: { branchId: string; invoiceId?: string; patientId?: string | null }) => {
          await tx.unmatchedPayment.create({ data: { tenantId: tenantId.data, branchId: at.branchId, invoiceId: at.invoiceId, patientId: at.patientId, gatewayPaymentId: pay.id!, amountPaise: pay.amount!, method, cause } });
          await tx.auditLog.create({ data: { tenantId: tenantId.data, action: "payment.unmatched", entity: "invoice", entityId: invoiceId.data, meta: { gatewayPaymentId: pay.id, amountPaise: pay.amount, cause } } });
        };
        if (!pl || pl.invoiceId !== invoiceId.data || !inv) {
          const branchId = inv?.branchId ?? (await tx.branch.findFirst({ where: { isMain: true }, select: { id: true } }))?.id;
          if (branchId) await park("LINK_NOT_FOUND", { branchId, invoiceId: inv?.id, patientId: inv?.patientId });
          return "unknown";
        }
        const now = await tx.invoice.findUniqueOrThrow({ where: { id: inv.id } }); // as it is now that nobody else is changing it
        await tx.paymentLink.update({ where: { id: pl.id }, data: { status: "PAID" } });
        // A company may have taken on its part since the link was made: that part is not the patient's to pay.
        const cause = now.status === "VOID" ? "BILL_VOID" : now.status === "REFUNDED" ? "BILL_REFUNDED" : pay.amount! > (await whoPays(tx, now)).patientDuePaise ? "MORE_THAN_DUE" : null;
        if (cause) { await park(cause, { branchId: now.branchId, invoiceId: now.id, patientId: now.patientId }); return "unmatched"; }
        await recordPayment(tx, tenantId.data, invoiceId.data, { amountPaise: pay.amount!, method, reference: pay.id, externalId: pay.id });
        return "recorded";
      });
      return { outcome };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return { outcome: "duplicate" }; // a simultaneous delivery won the race
      throw e;
    }
  });
}
