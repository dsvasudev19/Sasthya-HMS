import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withTenant } from "@hms/db";
import { liveHospital, type Abdm, type Hospital } from "../abdm/client";
import { CALLBACK_ROOT, TIMING } from "../abdm/config";
import { onChangedTold, onLinked, onLinkToken } from "../abdm/contexts";
import { isFromGateway } from "../abdm/gateway";
import { onDiscover, onHipConsent, onHiRequest, onLinkConfirm, onLinkInit, onShare } from "../abdm/hip";
import { onDataAccepted, onFetched, onHiuConsent, expects, onRequested, onStatus, receive } from "../abdm/hiu";
import * as m from "../abdm/messages";
import { featuresOf, tenantInfo } from "../gates";
import { httpError } from "../util";

declare module "fastify" { interface FastifyRequest { /** Which of the two ABDM environments this request proved to come from: true is the sandbox. */ abdmFrom?: boolean[] } }
type Live = Hospital & { hipId: string };

/**
 * What the national gateway calls, and where other hospitals deliver records a patient agreed to share with this one. Every address answers a stranger with 401
 * before anything is read. A caller that is the gateway learns only that its message was taken: the real answer goes to the gateway's own address.
 */
export default async function abdmGatewayRoutes(app: FastifyInstance, x: Abdm) {
  const { db, platform } = x;
  /** The one hospital that is live under this id. The row-level policy shows that single row and no other. */
  const hospitalFor = async (hipId: string): Promise<{ tenantId: string; sandbox: boolean } | null> => {
    const row = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.abdm_hip_id', ${hipId}, true)`;
      return tx.abdmFacilityConfig.findFirst({ where: { hipId, active: true }, select: { tenantId: true, sandbox: true } });
    });
    if (!row) return null;
    const t = await tenantInfo(db, row.tenantId);
    return (t.status === "ACTIVE" || t.status === "TRIAL") && featuresOf(t).includes("abdm") ? row : null;
  };
  const prove = async (req: FastifyRequest) => {
    const from: boolean[] = [];
    for (const sandbox of [true, false]) { const trust = platform.trust(sandbox); if (trust && (await isFromGateway(trust, req.headers.authorization))) from.push(sandbox); }
    req.abdmFrom = from;
  };

  /** One callback. The hospital comes from the header, the request id can be used once, and the work goes on after the answer. */
  const callback = <S extends z.ZodType>(path: string, header: "x-hip-id" | "x-hiu-id", status: 200 | 202, schema: S, handle: (h: Live, requestId: string, body: z.output<S>) => Promise<unknown>) =>
    app.post(`${CALLBACK_ROOT}/api/v3${path}`, {
      config: { care: "open", rateLimit: { max: 600, timeWindow: "1 minute" } },
      // Who is asking comes first, before the body is looked at or anything is read.
      onRequest: async (req, reply) => { await prove(req); if (!req.abdmFrom!.length) return reply.code(401).send({ error: "Unauthorized" }); },
    }, async (req, reply) => {
      const requestId = z.string().uuid("REQUEST-ID must be a UUID").parse(req.headers["request-id"]), at = Date.parse(String(req.headers["timestamp"] ?? ""));
      if (Number.isNaN(at) || Math.abs(Date.now() - at) > TIMING.freshMs) throw httpError(400, "The request is too old or its clock is wrong");
      const row = await hospitalFor(z.string().trim().min(1).max(50).parse(req.headers[header]));
      if (!row || !req.abdmFrom!.includes(row.sandbox)) throw httpError(404, "This facility is not served here");
      const body = schema.parse(req.body);
      // On its own, so the request counts as used even if the work behind it fails.
      await withTenant(db, row.tenantId, (tx) => tx.abdmGatewayRequest.create({ data: { tenantId: row.tenantId, requestId } })).catch((e) => { throw (e as { code?: string }).code === "P2002" ? httpError(409, "This request was already received") : e; });
      const h = await liveHospital(x, row.tenantId);
      x.work.run(path, () => handle(h, requestId, body));
      return reply.code(status).send({ accepted: true });
    });

  // ── as the holder of records ──
  callback("/hip/token/on-generate-token", "x-hip-id", 202, m.onToken, (h, _id, b) => onLinkToken(x, h.tenantId, m.requestOf(b), { abhaAddress: b.abhaAddress?.toLowerCase(), linkToken: b.linkToken ?? undefined, error: b.error }));
  // A refusal here can come without an error object, only as a status in words.
  callback("/link/on_carecontext", "x-hip-id", 202, m.onLink, (h, _id, b) => onLinked(x, h.tenantId, m.requestOf(b), { error: b.error ?? (/^fail/i.test(b.status ?? "") ? { code: null, message: b.status! } : null) }));
  callback("/links/context/on-notify", "x-hip-id", 202, m.onChanged, (h, _id, b) => onChangedTold(x, h.tenantId, m.requestOf(b), b.error));
  callback("/hip/patient/care-context/discover", "x-hip-id", 202, m.discover, (h, id, b) => onDiscover(x, h, id, b));
  callback("/hip/link/care-context/init", "x-hip-id", 202, m.linkInit, (h, id, b) => onLinkInit(x, h, id, b));
  callback("/hip/link/care-context/confirm", "x-hip-id", 202, m.linkConfirm, (h, id, b) => onLinkConfirm(x, h, id, b));
  callback("/consent/request/hip/notify", "x-hip-id", 200, m.hipConsent, (h, id, b) => onHipConsent(x, h, id, b));
  callback("/hip/health-information/request", "x-hip-id", 200, m.hiRequest, (h, id, b) => onHiRequest(x, h, id, b));
  callback("/hip/patient/share", "x-hip-id", 200, m.share, (h, id, b) => onShare(x, h, id, b));
  // ── as the one asking for records ──
  callback("/hiu/consent/request/on-init", "x-hiu-id", 202, m.onConsentInit, (h, _id, b) => onRequested(x, h.tenantId, m.requestOf(b), { id: b.consentRequest?.id ?? null, error: b.error }));
  callback("/hiu/consent/request/on-status", "x-hiu-id", 202, m.onConsentStatus, (h, _id, b) => onStatus(x, h, m.requestOf(b), b));
  callback("/hiu/consent/request/notify", "x-hiu-id", 202, m.hiuConsent, (h, id, b) => onHiuConsent(x, h, id, b));
  callback("/hiu/consent/on-fetch", "x-hiu-id", 202, m.onConsentFetch, (h, _id, b) => onFetched(x, h, m.requestOf(b), b));
  callback("/hiu/health-information/on-request", "x-hiu-id", 202, m.onDataRequest, (h, _id, b) => onDataAccepted(x, h, m.requestOf(b), b));

  const parts = (req: FastifyRequest) => (/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([\w-]{43})$/.exec((req.params as { address: string }).address) ?? []).slice(1) as [string?, string?];
  /**
   * Records from another hospital. That hospital does not sign in here: the address itself is the proof, made for one transfer, never shown to anyone and dead
   * once the transfer ends. What arrives can only be opened with the key made for the same transfer.
   */
  app.post(`${CALLBACK_ROOT}/push/:address`, { config: { care: "open", rateLimit: { max: 600, timeWindow: "1 minute" } }, bodyLimit: 48 * 1024 * 1024, logLevel: "warn",
    onRequest: async (req, reply) => { const [t, k] = parts(req); if (!t || !k || !(await expects(x, t, k))) return reply.code(404).send({ error: "Not found" }); },
  }, async (req, reply) => {
    const [tenantId, token] = parts(req);
    const page = m.pushed.safeParse(req.body);
    const taken = tenantId && token && page.success ? await receive(x, tenantId, token, page.data) : null;
    return taken ? reply.code(202).send({ accepted: true }) : reply.code(404).send({ error: "Not found" });
  });
}
