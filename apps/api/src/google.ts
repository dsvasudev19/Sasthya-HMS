import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { httpError } from "./util";

/** The client ids of our own apps, from the Google Cloud console. With none set, Google sign-in is off. */
export const googleClientIds = () => (process.env["GOOGLE_CLIENT_IDS"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);

type Key = JsonWebKey & { kid?: string };
let cache: { keys: Key[]; until: number } | null = null;
async function keyFor(kid: string): Promise<Key | undefined> {
  if (!cache || cache.until < Date.now() || !cache.keys.some((k) => k.kid === kid)) {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/certs", { redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) throw httpError(503, "Google sign-in is not reachable just now. Sign in with your mobile number.");
    const age = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
    cache = { keys: ((await res.json()) as { keys: Key[] }).keys, until: Date.now() + age * 1000 };
  }
  return cache.keys.find((k) => k.kid === kid);
}

/** Who Google says this is. The token must be Google's, for one of our apps, and still valid; nothing else in it is trusted. */
export async function googleSubject(idToken: string): Promise<string> {
  const ids = googleClientIds();
  if (!ids.length) throw httpError(503, "Google sign-in is not set up here. Sign in with your mobile number.");
  const bad = () => httpError(401, "Google could not confirm this sign-in. Try again.");
  const [h, p, sig, extra] = idToken.split(".");
  if (!h || !p || !sig || extra !== undefined) throw bad();
  const read = (x: string) => { try { return JSON.parse(Buffer.from(x, "base64url").toString("utf8")) as Record<string, unknown>; } catch { throw bad(); } };
  const head = read(h), body = read(p);
  if (head["alg"] !== "RS256" || typeof head["kid"] !== "string") throw bad();
  const jwk = await keyFor(head["kid"]);
  if (!jwk || !verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sig, "base64url"))) throw bad();
  const now = Date.now() / 1000, sub = body["sub"];
  if (!["accounts.google.com", "https://accounts.google.com"].includes(String(body["iss"])) || !ids.includes(String(body["aud"])) || Number(body["exp"] ?? 0) < now - 60 || typeof sub !== "string" || !sub) throw bad();
  return sub;
}
