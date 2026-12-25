import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@hms/db";
import { unseal } from "./sealed";
import { clearHits, limit, RULES, throttleKey } from "./throttle";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const base32 = (b: Buffer) => { let bits = 0, v = 0, out = ""; for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(v << (5 - bits)) & 31]; return out; };
const fromBase32 = (s: string) => { let bits = 0, v = 0; const out: number[] = []; for (const c of s.replace(/=+$/, "")) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };

/** RFC 6238 time-based one-time password: six digits, thirty-second steps. */
export const totp = (secretB32: string, step: number) => {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", fromBase32(secretB32)).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
};
export const currentStep = (now = Date.now()) => Math.floor(now / 30_000);
export const newSecret = () => base32(randomBytes(20));
export const otpauthUrl = (secret: string, account: string, issuer = "Swasthya HMS") => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const newRecoveryCodes = () => Array.from({ length: 8 }, () => `${randomBytes(3).toString("hex")}-${randomBytes(3).toString("hex")}`);
export const hashRecovery = (c: string) => sha(c.trim().toLowerCase());

const guessKey = (identityId: string) => throttleKey("second-step", identityId);
/** Five wrong codes in ten minutes stops that person's second step for ten minutes, on every server. Clearing it is for someone who has just been given a fresh start. */
export const clearFails = (db: PrismaClient, identityId: string) => clearHits(db, guessKey(identityId));

/** Checks an authenticator code (once per time step) or a recovery code (once ever). Too many wrong ones is a 429, whatever the code. */
export async function verifySecondFactor(db: PrismaClient, appSecret: string, identityId: string, input: string, pending = false): Promise<boolean> {
  await limit(db, guessKey(identityId), RULES.secondStep, "Too many wrong codes");
  const row = await db.identityMfa.findUnique({ where: { identityId } });
  if (!row || (!row.enabledAt && !pending)) return false;
  const code = input.replace(/\s/g, "");
  if (/^\d{6}$/.test(code)) {
    const secret = unseal(appSecret, "mfa-secret", row.secretEnc), now = currentStep();
    for (const step of [now, now - 1, now + 1]) {
      const want = Buffer.from(totp(secret, step));
      if (want.length === code.length && timingSafeEqual(want, Buffer.from(code)) && step > (row.lastStep ?? 0)) {
        // updateMany with the step in the filter makes a replayed code lose the race.
        const r = await db.identityMfa.updateMany({ where: { identityId, OR: [{ lastStep: null }, { lastStep: { lt: step } }] }, data: { lastStep: step } });
        if (r.count === 1) { await clearFails(db, identityId); return true; }
      }
    }
  } else if (/^[0-9a-f]{6}-[0-9a-f]{6}$/i.test(code)) {
    const h = hashRecovery(code);
    if (row.recoveryHashes.includes(h)) {
      // Taken out of the list where it stands, so two codes used at the same moment both stay used.
      const n = await db.$executeRaw`UPDATE platform.identity_mfa SET recovery_hashes = array_remove(recovery_hashes, ${h}) WHERE identity_id = ${identityId}::uuid AND ${h} = ANY (recovery_hashes)`;
      if (n === 1) { await clearFails(db, identityId); return true; }
    }
  }
  return false;
}
