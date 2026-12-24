import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

/** What a hospital answers to a discovery request. Field names follow PatientDiscoveryResult in the published HIP contract (see routes/abdmGateway.ts). */
export interface DiscoveryResult {
  requestId: string;
  timestamp: string;
  transactionId: string;
  resp: { requestId: string };
  patient?: { referenceNumber: string; display: string; careContexts: { referenceNumber: string; display: string }[]; matchedBy: string[] };
  error?: { code: number; message: string };
}

/**
 * The connection to the national (ABDM) gateway. No installation has one yet: it needs the hospital's own registration with the
 * National Health Authority, so buildApp gets null and none of the gateway addresses exist. An adapter supplies what only that
 * registration can settle; the checks on what comes in live here and in routes/abdmGateway.ts.
 */
export interface AbdmGateway {
  readonly name: string;
  /** The exact `iss` of tokens the gateway sends. */
  readonly issuer: string;
  /** Every registered hospital and app holds tokens from the same issuer, so a token must also name the gateway itself: this claim, with this value. */
  readonly caller: { claim: string; value: string };
  /** The gateway's published signing keys (JWKS). The adapter caches them: this runs before a caller has proved anything. */
  signingKeys(): Promise<JsonWebKey[]>;
  /** Delivers an answer to the gateway's own address. Results never go back to whoever made the request. */
  sendDiscoveryResult(hipId: string, result: DiscoveryResult): Promise<void>;
}

const SKEW_S = 60; // clocks differ a little between servers
const part = (s: string): Record<string, unknown> | null => { try { const v: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; } };

/** True only for an unexpired RS256 token signed by one of the gateway's published keys and issued to the gateway itself. */
export async function isFromGateway(gateway: AbdmGateway, authorization: string | undefined, now = Date.now()): Promise<boolean> {
  const jwt = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization ?? "");
  if (!jwt) return false;
  const [, h, p, sig] = jwt as unknown as [string, string, string, string];
  const header = part(h), claims = part(p);
  if (!header || !claims || header["alg"] !== "RS256" || typeof header["kid"] !== "string" || "crit" in header) return false;

  const s = Math.floor(now / 1000);
  const { exp, nbf, iat } = claims;
  if (typeof exp !== "number" || exp <= s) return false;
  if (nbf !== undefined && (typeof nbf !== "number" || nbf > s + SKEW_S)) return false;
  if (iat !== undefined && (typeof iat !== "number" || iat > s + SKEW_S)) return false;
  if (claims["iss"] !== gateway.issuer || claims[gateway.caller.claim] !== gateway.caller.value) return false;

  const jwk = (await gateway.signingKeys()).find((k) => k["kid"] === header["kid"] && k.kty === "RSA" && (k["use"] === undefined || k["use"] === "sig"));
  if (!jwk) return false;
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 && verify("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}
