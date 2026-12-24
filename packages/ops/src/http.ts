import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Metrics } from "./metrics";

const digest = (s: string) => createHash("sha256").update(s).digest();
export const sameSecret = (given: string | undefined, wanted: string) => given !== undefined && timingSafeEqual(digest(given), digest(wanted));
export const bearer = (header: string | undefined) => /^Bearer (.+)$/.exec(header ?? "")?.[1];

export interface Check { ok: boolean; detail?: string }
export type Checks = () => Promise<Record<string, Check>>;

/**
 * The inside door: /health, /ready and /metrics on their own port, for the machine's own monitoring. Never publish this port. Without a token the
 * figures are given to anyone who can reach it.
 */
export function internalServer(o: { metrics: Metrics; ready: Checks; token?: string }): Server {
  return createServer((req, res) => {
    const send = (status: number, type: string, body: string) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
    const path = (req.url ?? "/").split("?")[0];
    void (async () => {
      if (req.method !== "GET") return send(405, "text/plain", "Method not allowed");
      if (path === "/health") return send(200, "application/json", '{"ok":true}');
      if (path === "/ready") { const checks = await o.ready(); const ok = Object.values(checks).every((c) => c.ok); return send(ok ? 200 : 503, "application/json", JSON.stringify({ ok, checks })); }
      if (path === "/metrics") return o.token && !sameSecret(bearer(req.headers.authorization), o.token) ? send(401, "text/plain", "Unauthorized") : send(200, "text/plain; version=0.0.4; charset=utf-8", await o.metrics.render());
      return send(404, "text/plain", "Not found");
    })().catch(() => { if (!res.headersSent) send(500, "text/plain", "Error"); });
  });
}
