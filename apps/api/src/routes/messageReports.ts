import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyHmac } from "@hms/billing-core";
import type { PrismaClient } from "@hms/db";
import { applyReport, gupshupReports, stopWhatsapp, whatsappEvents } from "@hms/notifications";
import { sameSecret } from "@hms/ops";

export interface ReportTokens { gupshup?: string; webhook?: string; /** Meta signs with the app secret, and proves the address once with a word we chose. */ whatsapp?: { appSecret: string; verifyToken?: string; phoneNumberId?: string } }

/**
 * What became of a message after the gateway took it. Each gateway proves itself its own way; without its secret in the settings its address does not
 * exist. Reports may come twice or out of order: applying one again changes nothing.
 */
export default async function messageReportRoutes(app: FastifyInstance, { db, tokens }: { db: PrismaClient; tokens: ReportTokens }) {
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));
  const json = (raw: unknown): unknown => { try { return raw ? JSON.parse(raw as string) : null; } catch { return null; } };

  // Gupshup calls an address it is given in its console and has no signature, so the address carries a long secret: .../webhooks/messages/gupshup?key=...
  // Addresses are never logged here (observe.ts). A proxy in front must not log this one's query either; infra/ has that set.
  const gupshup = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as Record<string, unknown>;
    if (!tokens.gupshup) return reply.code(404).send({ error: "Not enabled" });
    if (!sameSecret(typeof q["key"] === "string" ? q["key"] : undefined, tokens.gupshup)) return reply.code(401).send({ error: "Bad key" });
    let applied = 0;
    for (const r of gupshupReports(q, json(req.body))) if ((await applyReport(db, "gupshup", r)) === "applied") applied++;
    return { applied };
  };
  app.get("/webhooks/messages/gupshup", gupshup);
  app.post("/webhooks/messages/gupshup", { config: { care: "open" } }, gupshup);

  // Meta asks once, when the address is entered in its dashboard, and signs every call after that: X-Hub-Signature-256 is the HMAC-SHA256 of the exact
  // bytes with the app secret. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint
  app.get("/webhooks/messages/whatsapp", async (req, reply) => {
    const q = req.query as Record<string, unknown>, word = tokens.whatsapp?.verifyToken;
    if (!word) return reply.code(404).send({ error: "Not enabled" });
    if (q["hub.mode"] !== "subscribe" || !sameSecret(typeof q["hub.verify_token"] === "string" ? q["hub.verify_token"] : undefined, word)) return reply.code(403).send({ error: "Bad token" });
    return reply.type("text/plain").send(String(q["hub.challenge"] ?? "").slice(0, 200));
  });
  app.post("/webhooks/messages/whatsapp", { config: { care: "open" } }, async (req, reply) => {
    if (!tokens.whatsapp) return reply.code(404).send({ error: "Not enabled" });
    const sent = req.headers["x-hub-signature-256"];
    if (typeof sent !== "string" || !sent.startsWith("sha256=") || !verifyHmac((req.body as string) ?? "", sent.slice(7), tokens.whatsapp.appSecret)) return reply.code(401).send({ error: "Bad signature" });
    const { reports, stops } = whatsappEvents(json(req.body), tokens.whatsapp.phoneNumberId);
    let applied = 0;
    for (const r of reports) if ((await applyReport(db, "whatsapp", r)) === "applied") applied++;
    let stopped = 0;
    for (const phone of new Set(stops)) stopped += await stopWhatsapp(db, phone);
    return { applied, stopped };
  });

  // A gateway of your own signs the exact bytes it sends: x-signature = hex HMAC-SHA256 of the body with MESSAGING_WEBHOOK_TOKEN.
  const report = z.object({ reports: z.array(z.object({ id: z.string().max(200).optional(), reference: z.string().uuid().optional(), status: z.enum(["DELIVERED", "FAILED"]), reason: z.string().max(200).optional(), at: z.string().datetime({ offset: true }).optional() }).refine((r) => r.id || r.reference, "Say which message: id or reference")).max(100) });
  app.post("/webhooks/messages/webhook", { config: { care: "open" } }, async (req, reply) => {
    if (!tokens.webhook) return reply.code(404).send({ error: "Not enabled" });
    if (!verifyHmac((req.body as string) ?? "", req.headers["x-signature"] as string | undefined, tokens.webhook)) return reply.code(401).send({ error: "Bad signature" });
    let applied = 0;
    for (const r of report.parse(json(req.body)).reports) if ((await applyReport(db, "webhook", { refs: [r.id, r.reference?.replace(/-/g, "")].filter((x): x is string => !!x), outcome: r.status, reason: r.reason && `Not delivered: ${r.reason}`, at: r.at ? new Date(r.at) : undefined })) === "applied") applied++;
    return { applied };
  });
}
