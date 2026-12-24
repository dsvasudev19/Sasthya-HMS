import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyHmac } from "@hms/billing-core";
import type { PrismaClient } from "@hms/db";
import { applyReport, gupshupReports } from "@hms/notifications";
import { sameSecret } from "@hms/ops";

/**
 * What became of a message after the gateway took it. Each gateway proves itself its own way; without its secret in the settings its address does not
 * exist. Reports may come twice or out of order: applying one again changes nothing.
 */
export default async function messageReportRoutes(app: FastifyInstance, { db, tokens }: { db: PrismaClient; tokens: { gupshup?: string; webhook?: string } }) {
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
