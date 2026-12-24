import assert from "node:assert/strict";
import { generateKeyPairSync, privateDecrypt, constants, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decryptRecord, encryptForAbha, encryptRecord, keyMaterial, newKey, openRecord, recordChecksum, sessionKey } from "../src/abdm/crypto";

const V = JSON.parse(readFileSync(new URL("./stand-in/crypto-vectors.json", import.meta.url), "utf8"));

// The published vectors use plain scalars, which X25519 does not accept as they are. So their shared point is worked out here, on its own, with textbook
// curve arithmetic, and only the rest of the scheme is taken from the code under test.
const P = 2n ** 255n - 19n, m = (n: bigint) => ((n % P) + P) % P;
const inv = (n: bigint) => { let r = 1n, b = m(n), e = P - 2n; for (; e; e >>= 1n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; } return r; };
const Aw = m((3n - 486662n ** 2n) * inv(3n));
type Pt = [bigint, bigint] | null;
const add = (p: Pt, q: Pt): Pt => {
  if (!p) return q; if (!q) return p;
  if (p[0] === q[0] && m(p[1] + q[1]) === 0n) return null;
  const l = p[0] === q[0] ? m((3n * p[0] * p[0] + Aw) * inv(2n * p[1])) : m((q[1] - p[1]) * inv(q[0] - p[0]));
  const x = m(l * l - p[0] - q[0]);
  return [x, m(l * (p[0] - x) - p[1])];
};
const times = (k: bigint, p: Pt) => { let r: Pt = null, q = p; for (; k; k >>= 1n) { if (k & 1n) r = add(r, q); q = add(q, q); } return r; };
const int = (b: Buffer) => BigInt(`0x${b.toString("hex")}`);
const point = (b64: string): Pt => { const b = Buffer.from(b64, "base64"); return [int(b.subarray(1, 33)), int(b.subarray(33))]; };
const shared = (secret: string, peer: string) => Buffer.from(times(int(Buffer.from(secret, "base64")), point(peer))![0].toString(16).padStart(64, "0"), "hex");

describe("record encryption", () => {
  it("opens the record published with the reference tool, from either side", () => {
    const { requester, sender, plain, content } = V.fidelius;
    for (const x of [shared(requester.secret, sender.keyValue), shared(sender.secret, requester.keyValue)]) assert.equal(openRecord(content, sessionKey(x, sender.nonce, requester.nonce)), plain);
  });

  it("opens what BouncyCastle encrypted to one of our keys, given as a bare point or in its X.509 form", () => {
    const { ours, theirs, plain } = V.bouncyCastle;
    assert.equal(decryptRecord(theirs.content, ours, theirs), plain);
    assert.equal(decryptRecord(theirs.content, ours, { keyValue: theirs.x509, nonce: theirs.nonce }), plain);
  });

  it("writes keys the reference tool could read: 65 bytes, on the curve, and the same secret by textbook arithmetic", () => {
    for (let i = 0; i < 8; i++) {
      const a = newKey(), b = newKey();
      const raw = Buffer.from(a.keyValue, "base64"); assert.equal(raw.length, 65); assert.equal(raw[0], 4);
      const text = `Ünïcode ₹ ${randomUUID()}`, sealed = encryptRecord(text, a, b);
      assert.equal(decryptRecord(sealed, b, a), text);
      const clamp = (s: string) => { const k = Buffer.from(s, "base64").reverse(); k[31]! &= 248; k[0]! &= 127; k[0]! |= 64; return k.toString("base64"); };
      assert.equal(openRecord(sealed, sessionKey(shared(clamp(a.secret), b.keyValue), a.nonce, b.nonce)), text);
    }
  });

  it("refuses a changed record, another key, another nonce and a public key off the curve", () => {
    const a = newKey(), b = newKey(), c = newKey(), sealed = encryptRecord("Made-up record", a, b);
    const flip = (s: string, i: number) => { const x = Buffer.from(s, "base64"); x[i]! ^= 1; return x.toString("base64"); };
    assert.throws(() => decryptRecord(flip(sealed, 0), b, a)); assert.throws(() => decryptRecord(flip(sealed, 20), b, a));
    assert.throws(() => decryptRecord(sealed, c, a)); assert.throws(() => decryptRecord(sealed, b, { ...a, nonce: c.nonce }));
    assert.throws(() => encryptRecord("x", a, { ...b, keyValue: flip(b.keyValue, 40) }), /not on the curve/);
    assert.throws(() => encryptRecord("x", a, { ...b, keyValue: "AAAA" }), /expected form/);
    assert.throws(() => encryptRecord("x", a, { ...b, nonce: "AAAA" }), /32 bytes/);
    // u = 0 has order 2: every secret would agree on it.
    const zero = Buffer.concat([Buffer.from([4]), Buffer.from(((486662n * inv(3n)) % P).toString(16).padStart(64, "0"), "hex"), Buffer.alloc(32)]).toString("base64");
    assert.throws(() => encryptRecord("x", a, { ...b, keyValue: zero }));
  });

  it("describes a key the way the transfer format asks for, and never its secret half", () => {
    const k = newKey(), at = new Date("2026-12-24T10:00:00Z"), out = keyMaterial(k, at);
    assert.deepEqual(out, { cryptoAlg: "ECDH", curve: "Curve25519", dhPublicKey: { expiry: "2026-12-24T10:00:00.000Z", parameters: "Curve25519/32byte random key", keyValue: k.keyValue }, nonce: k.nonce });
    assert.ok(!JSON.stringify(out).includes(k.secret));
    assert.equal(recordChecksum("abc"), "900150983cd24fb0d6963f7d28e17f72"); // RFC 1321
  });
});

describe("encryption to the ABHA service", () => {
  it("is RSA-OAEP with SHA-1, for a key with or without PEM lines", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = publicKey.export({ format: "pem", type: "spki" }) as string, bare = (publicKey.export({ format: "der", type: "spki" }) as Buffer).toString("base64");
    for (const k of [pem, bare]) {
      const out = encryptForAbha(k, "123456");
      assert.equal(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, Buffer.from(out, "base64")).toString(), "123456");
      assert.notEqual(out, encryptForAbha(k, "123456"));
    }
  });
});
