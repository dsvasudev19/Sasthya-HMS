import { randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { PaymentGateway } from "@hms/billing-core";
import { withTenant, type Invoice, type Patient, type PrismaClient, type TenantTx } from "@hms/db";
import { whoPays } from "./credits";
import { httpError } from "./util";

/** A link made this recently for the same amount is given again, so that a second tap does not leave two links that can both be paid. */
const REUSE_DAYS = 7;

/**
 * A page where the patient's part of a bill can be paid online. The gateway is asked while no database transaction is open: when it is slow, the rest of
 * the hospital goes on working. The link is handed out only once it is saved, because a payment on it has to find it.
 */
export async function payLink(db: PrismaClient, gateway: PaymentGateway, req: FastifyRequest, tenant: { id: string; name: string }, read: (tx: TenantTx) => Promise<Invoice & { patient: Patient | null }>, /** Takes less than all that is due, for a booking charge. */ part?: (inv: Invoice, due: number) => number): Promise<{ url: string; amountPaise: number; invoice: Invoice }> {
  const { inv, due, have } = await withTenant(db, tenant.id, async (tx) => {
    const inv = await read(tx), owed = (await whoPays(tx, inv)).patientDuePaise, due = part ? part(inv, owed) : owed; // a company's part is not the patient's to pay
    if (inv.status === "VOID" || inv.status === "REFUNDED" || due <= 0) throw httpError(409, "Nothing is due on this bill");
    return { inv, due, have: await tx.paymentLink.findFirst({ where: { invoiceId: inv.id, status: "CREATED", url: { not: "" }, amountPaise: due, /* an app's order has no page to open */ createdAt: { gt: new Date(Date.now() - REUSE_DAYS * 86_400_000) } }, orderBy: { createdAt: "desc" } }) };
  });
  if (have) return { url: have.url, amountPaise: due, invoice: inv };
  const phone = inv.patient?.phone ?? inv.customerPhone;
  // A bill can have several links in its life, after part of it was paid for instance, so each link has a reference of its own. The notes name the bill.
  const made = await gateway.createPaymentLink({
    amountPaise: due, reference: `${inv.invoiceNo}-${randomBytes(4).toString("hex")}`.slice(-40), description: `${tenant.name} bill ${inv.invoiceNo}`, customerName: inv.patient?.fullName ?? inv.customerName ?? undefined,
    customerPhone: phone ? `+91${phone}` : undefined, notes: { tenantId: tenant.id, invoiceId: inv.id },
  }).catch((err) => { req.log.error({ err }, "payment link"); throw httpError(502, "The online payment service did not answer, so no link was made. Try again in a minute, or pay at the desk."); });
  await withTenant(db, tenant.id, (tx) => tx.paymentLink.create({ data: { tenantId: tenant.id, invoiceId: inv.id, gatewayRef: made.gatewayRef, url: made.url, amountPaise: due } }));
  return { url: made.url, amountPaise: due, invoice: inv };
}
