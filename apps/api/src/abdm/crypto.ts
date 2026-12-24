import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, publicEncrypt, randomBytes, type KeyObject } from "node:crypto";

/**
 * How health records are encrypted between two ABDM systems, and how Aadhaar numbers and one-time codes are encrypted to the ABHA service.
 * The scheme (ECDH on Curve25519 in short Weierstrass form, HKDF-SHA256, AES-256-GCM) and the layout of keys and nonces are in SPEC.md, "Encryption".
 *
 * Peers send points of the Weierstrass form of the curve, as BouncyCastle writes them: 04 | X | Y. It is the same curve as X25519 in other coordinates
 * (RFC 7748 section 4.1; draft-ietf-lwig-curve-representations appendix E): x = u + 486662/3. So the secret arithmetic stays in OpenSSL, and only
 * public values are converted here.
 */
const P = 2n ** 255n - 19n, A = 486662n;
const mod = (n: bigint) => ((n % P) + P) % P;
const pow = (b: bigint, e: bigint) => { let r = 1n, x = mod(b); for (; e > 0n; e >>= 1n) { if (e & 1n) r = (r * x) % P; x = (x * x) % P; } return r; };
const inv = (n: bigint) => pow(n, P - 2n);
const SHIFT = mod(A * inv(3n));
const WA = mod((3n - A * A) * inv(3n)), WB = mod((2n * A ** 3n - 9n * A) * inv(27n));
const rhs = (x: bigint) => mod(x ** 3n + WA * x + WB);
const SQRT_M1 = pow(2n, (P - 1n) / 4n);
/** A square root modulo p, or null when there is none (p = 5 mod 8). */
const sqrt = (n: bigint) => { const r = pow(n, (P + 3n) / 8n); return mod(r * r) === mod(n) ? r : mod(r * SQRT_M1 * r * SQRT_M1) === mod(n) ? mod(r * SQRT_M1) : null; };

const big = (b: Buffer) => BigInt(`0x${b.toString("hex") || "0"}`);
const bytes = (n: bigint) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");
const swap = (b: Buffer) => Buffer.from(b).reverse();

const rawPublic = (k: KeyObject) => Buffer.from(k.export({ format: "jwk" }).x!, "base64url"); // u, little-endian
const xOf = (u: Buffer) => mod(big(swap(u)) + SHIFT);
const X25519_PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const privateKey = (scalar: Buffer) => createPrivateKey({ key: Buffer.concat([X25519_PKCS8, scalar]), format: "der", type: "pkcs8" });

/** Reads a peer's public key: 65 bytes (04 | X | Y), or the same inside an X.509 wrapper. Anything that is not a point on the curve is refused. */
function readPoint(keyValue: string): KeyObject {
  const der = Buffer.from(keyValue, "base64"), p = der.length > 65 ? der.subarray(der.length - 65) : der;
  if (p.length !== 65 || p[0] !== 4) throw new Error("The public key is not in the expected form");
  const x = big(p.subarray(1, 33)), y = big(p.subarray(33));
  if (x >= P || y >= P || mod(y * y) !== rhs(x)) throw new Error("The public key is not on the curve");
  return createPublicKey({ key: { kty: "OKP", crv: "X25519", x: swap(bytes(mod(x - SHIFT))).toString("base64url") }, format: "jwk" });
}

export interface KeyMaterial { cryptoAlg: string; curve: string; dhPublicKey: { expiry: string; parameters: string; keyValue: string }; nonce: string }
export interface OwnKey { /** base64, 32 bytes. Secret: sealed when stored. */ secret: string; keyValue: string; nonce: string }

/** A new key pair and nonce. Used for one transfer only. */
export function newKey(): OwnKey {
  const { privateKey: k, publicKey } = generateKeyPairSync("x25519");
  const x = xOf(rawPublic(publicKey)), y = sqrt(rhs(x))!; // either root will do: the shared secret depends on x alone
  return { secret: Buffer.from(k.export({ format: "jwk" }).d!, "base64url").toString("base64"), keyValue: Buffer.concat([Buffer.from([4]), bytes(x), bytes(y)]).toString("base64"), nonce: randomBytes(32).toString("base64") };
}
export const keyMaterial = (k: OwnKey, expiresAt: Date): KeyMaterial => ({ cryptoAlg: "ECDH", curve: "Curve25519", dhPublicKey: { expiry: expiresAt.toISOString(), parameters: "Curve25519/32byte random key", keyValue: k.keyValue }, nonce: k.nonce });

/** AES key and IV from the shared point and both nonces: XOR of the nonces, its first 20 bytes the HKDF salt and its last 12 the IV. */
export function sessionKey(sharedX: Buffer, nonceA: string, nonceB: string): { key: Buffer; iv: Buffer } {
  const a = Buffer.from(nonceA, "base64"), b = Buffer.from(nonceB, "base64");
  if (a.length !== 32 || b.length !== 32) throw new Error("A nonce must have 32 bytes");
  const x = Buffer.from(a.map((v, i) => v ^ b[i]!));
  return { key: Buffer.from(hkdfSync("sha256", sharedX, x.subarray(0, 20), Buffer.alloc(0), 32)), iv: x.subarray(20) };
}
const agree = (own: Pick<OwnKey, "secret" | "nonce">, peer: { keyValue: string; nonce: string }) => {
  const u = diffieHellman({ privateKey: privateKey(Buffer.from(own.secret, "base64")), publicKey: readPoint(peer.keyValue) }); // refuses points of small order
  return sessionKey(bytes(xOf(u)), own.nonce, peer.nonce);
};

export function encryptRecord(plain: string, own: Pick<OwnKey, "secret" | "nonce">, peer: { keyValue: string; nonce: string }): string {
  const { key, iv } = agree(own, peer), c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([c.update(plain, "utf8"), c.final(), c.getAuthTag()]).toString("base64");
}
export function openRecord(content: string, { key, iv }: { key: Buffer; iv: Buffer }): string {
  const b = Buffer.from(content, "base64");
  if (b.length < 17) throw new Error("The record is empty");
  const d = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]).toString("utf8");
}
/** Throws when the record was changed on the way or was not meant for this key. */
export const decryptRecord = (content: string, own: Pick<OwnKey, "secret" | "nonce">, peer: { keyValue: string; nonce: string }) => openRecord(content, agree(own, peer));

/** The checksum the transfer format asks for: MD5 of the plain record. It finds accidents, not tampering; the GCM tag does that. */
export const recordChecksum = (plain: string) => createHash("md5").update(plain, "utf8").digest("hex");

/** RSA-OAEP with SHA-1, to the public key the ABHA service publishes. The key arrives as base64 DER, with or without PEM lines. */
export function encryptForAbha(publicKey: string, value: string): string {
  const key = createPublicKey({ key: Buffer.from(publicKey.replace(/-----[^-]+-----|\s/g, ""), "base64"), format: "der", type: "spki" });
  return publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, Buffer.from(value, "utf8")).toString("base64");
}
