import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** What a sealed value is for. Each purpose has its own key, so a value sealed for one can never be opened as another. */
export type SealPurpose = "mfa-secret" | "abdm-client-secret" | "payroll-account" | "pacs-secret" | "abdm-link-token" | "abdm-transfer-key" | "abdm-record" | "abdm-profile" | "abdm-session" | "offline-store" | "scheme-beneficiary";

const key = (appSecret: string, purpose: SealPurpose) => createHash("sha256").update(`${purpose}:${appSecret}`).digest();

/** AES-256-GCM for small secrets kept in the database. The layout is iv (12) + tag (16) + ciphertext, base64. */
export const seal = (appSecret: string, purpose: SealPurpose, plain: string) => { const iv = randomBytes(12); const c = createCipheriv("aes-256-gcm", key(appSecret, purpose), iv); const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]); return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64"); };
export const unseal = (appSecret: string, purpose: SealPurpose, blob: string) => { const b = Buffer.from(blob, "base64"); const d = createDecipheriv("aes-256-gcm", key(appSecret, purpose), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"); };
