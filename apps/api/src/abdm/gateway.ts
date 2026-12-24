import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import type { GatewayTrust } from "./config";

const SKEW_S = 60; // clocks differ a little between servers
const part = (s: string): Record<string, unknown> | null => { try { const v: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; } };
const signing = (keys: JsonWebKey[]) => keys.filter((k) => k.kty === "RSA" && (k["use"] === undefined || k["use"] === "sig"));
function signedBy(jwk: JsonWebKey, data: Buffer, signature: Buffer): boolean {
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 && verify("RSA-SHA256", data, key, signature);
  } catch { return false; }
}

/** True only for an unexpired RS256 token signed by one of the gateway's published keys and issued to the gateway itself. */
export async function isFromGateway(trust: GatewayTrust, authorization: string | undefined, now = Date.now()): Promise<boolean> {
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
  if (claims["iss"] !== trust.issuer || claims[trust.caller.claim] !== trust.caller.value) return false;

  const jwk = signing(await trust.signingKeys()).find((k) => k["kid"] === header["kid"]);
  return !!jwk && signedBy(jwk, Buffer.from(`${h}.${p}`), Buffer.from(sig, "base64url"));
}

/**
 * Whether a consent artefact carries the consent manager's signature. Not confirmed (SPEC.md): the published documents show a base64 `signature` beside
 * `consentDetail` and name neither the algorithm nor the exact bytes. This checks RS256 over the detail as it was sent, with the gateway's own keys. If the
 * National Health Authority names another method, this function is the only thing that changes; until it matches, REQUIRED keeps every consent out.
 */
export async function isSignedConsent(trust: GatewayTrust, consentDetail: unknown, signature: unknown): Promise<boolean> {
  if (typeof signature !== "string" || !signature) return false;
  const data = Buffer.from(JSON.stringify(consentDetail)), sig = Buffer.from(signature, "base64");
  return signing(await trust.signingKeys()).some((k) => signedBy(k, data, sig));
}
