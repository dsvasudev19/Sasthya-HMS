import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PaymentGateway } from "@hms/billing-core";
import type { PrismaClient } from "@hms/db";
import { settlePlatformInvoice } from "../platformPay";
import { settle } from "../settle";

const uuid = z.string().uuid();

type Notes = { kind?: string; tenantId?: string; invoiceId?: string; platformInvoiceId?: string };
/** What either gateway says was paid: for which link or order, with which payment, how much, and what we wrote on it when we asked. */
interface Paid { ref?: string; paymentId?: string; amountPaise?: number; card: boolean; notes?: Notes }

/** Payment gateway callbacks. The signature is checked against the exact bytes received, so JSON is parsed only afterwards. */
export default async function webhookRoutes(app: FastifyInstance, { db, gateways }: { db: PrismaClient; gateways: PaymentGateway[] }) {
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  const record = async ({ ref, paymentId, amountPaise, card, notes }: Paid) => {
    // Swasthya's own subscription invoices share the endpoint; the notes say which kind this is.
    if (notes?.kind === "platform") {
      const id = uuid.safeParse(notes.platformInvoiceId);
      if (!id.success || !paymentId) return { ignored: true };
      const inv = await db.platformInvoice.findUnique({ where: { id: id.data } });
      if (!inv || inv.gatewayRef !== ref || (amountPaise ?? 0) < inv.totalPaise) return { ignored: true };
      return { outcome: (await settlePlatformInvoice(db, id.data, paymentId)).outcome };
    }
    const tenantId = uuid.safeParse(notes?.tenantId), invoiceId = uuid.safeParse(notes?.invoiceId);
    if (!ref || !paymentId || !amountPaise || !tenantId.success || !invoiceId.success) return { ignored: true };
    return { outcome: await settle(db, { tenantId: tenantId.data, invoiceId: invoiceId.data, ref, paymentId, amountPaise, method: card ? "CARD" : "UPI" }) };
  };

  /** The body of a callback that really came from this gateway, or nothing once the refusal has been sent. */
  const signed = <T>(name: string, req: FastifyRequest, reply: FastifyReply, header: string): T | null => {
    const gateway = gateways.find((g) => (name === "cashfree" ? g.name === "cashfree" : g.name !== "cashfree")); // the Razorpay address serves whatever else was given, a stand-in in tests
    if (!gateway) { void reply.code(404).send({ error: "Not enabled" }); return null; }
    const raw = req.body as string, one = (h: string) => req.headers[h] as string | undefined;
    if (!gateway.verifyWebhook(raw, one(header), one("x-webhook-timestamp"))) { void reply.code(401).send({ error: "Bad signature" }); return null; }
    try { return JSON.parse(raw) as T; } catch { void reply.code(400).send({ error: "Bad JSON" }); return null; }
  };

  app.post("/webhooks/razorpay", { config: { care: "open" } }, async (req, reply) => {
    type Entity = { entity?: { id?: string; notes?: Notes; amount?: number; method?: string } };
    const event = signed<{ event?: string; payload?: { payment_link?: Entity; order?: Entity; payment?: Entity } }>("razorpay", req, reply, "x-razorpay-signature");
    if (!event) return reply;
    const link = event.payload?.payment_link?.entity, order = event.payload?.order?.entity, pay = event.payload?.payment?.entity;
    // A paid link also reports its own order; only the orders the app asked for are taken as orders, or a link would be counted twice.
    const of = event.event === "payment_link.paid" ? link : event.event === "order.paid" && order?.notes?.kind === "app_order" ? order : null;
    if (!of) return { ignored: true };
    return record({ ref: of.id, paymentId: pay?.id, amountPaise: pay?.amount, card: pay?.method === "card", notes: of.notes });
  });

  app.post("/webhooks/cashfree", { config: { care: "open" } }, async (req, reply) => {
    const event = signed<{ type?: string; data?: { link_id?: string; link_status?: string; link_amount_paid?: string | number; link_notes?: Notes; order?: { order_id?: string; order_tags?: Notes; transaction_id?: string | number; transaction_status?: string }; payment?: { cf_payment_id?: string | number; payment_amount?: number; payment_status?: string; payment_group?: string } } }>("cashfree", req, reply, "x-webhook-signature");
    if (!event) return reply;
    const d = event.data, paise = (n: string | number | undefined) => (n === undefined ? undefined : Math.round(Number(n) * 100));
    if (event.type === "PAYMENT_LINK_EVENT" && d?.link_status === "PAID" && d.order?.transaction_status === "SUCCESS") return record({ ref: d.link_id, paymentId: String(d.order.transaction_id ?? ""), amountPaise: paise(d.link_amount_paid), card: false, notes: d.link_notes });
    if (/^PAYMENT_SUCCESS/.test(event.type ?? "") && d?.payment?.payment_status === "SUCCESS" && d.order?.order_tags?.kind === "app_order") return record({ ref: d.order.order_id, paymentId: String(d.payment.cf_payment_id ?? ""), amountPaise: paise(d.payment.payment_amount), card: /card/.test(d.payment.payment_group ?? ""), notes: d.order.order_tags });
    return { ignored: true };
  });
}
