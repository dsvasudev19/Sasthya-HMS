import { randomUUID } from "node:crypto";
import { generateOtp, hashOtp, safeEqualHex } from "@hms/auth";
import type { PrismaClient } from "@hms/db";
import { fmtDate, fmtTime, render, toE164India, type AccountTemplate, type MessageProvider } from "@hms/notifications";
import { limit, RULES, throttleKey } from "./throttle";

export type Channel = "EMAIL" | "PHONE";
export type Purpose = "INVITE" | "SIGNUP" | "CONTACT" | "RESET";
export interface Contact { email?: string | null; phone?: string | null }

/** Everything the account routes share: the message provider and whether it reaches real people. */
export interface AuthDeps { db: PrismaClient; secret: string; provider: MessageProvider; /** False while messages are only logged: nobody would ever receive a code. */ live: boolean; /** Development only: codes come back in the answer. */ devCodes: boolean }

const TTL_MINUTES = 10;
export const maskPhone = (p: string) => `••••••${p.slice(-4)}`;
export const maskEmail = (e: string) => `${e.slice(0, 1)}•••@${e.split("@")[1] ?? ""}`;
export const mask = (channel: Channel, value: string) => (channel === "PHONE" ? maskPhone(value) : maskEmail(value));

const SUBJECT: Record<AccountTemplate, string> = { OTP: "Your Swasthya code", INVITE: "You are invited to join a hospital on Swasthya", RESET_CODE: "Your code to choose a new password", RESET_LINK: "Choose a new password", CONTACT_CODE: "Confirm this email address", ABHA_LINK_CODE: "Your code to link your visits to your ABHA", PASSWORD_CHANGED: "Your password was changed", CONTACT_CHANGED: "Your sign-in details were changed" };

/** The channels this installation can really reach a person on, mobile first. */
export const reachable = (d: AuthDeps, c: Contact): { channel: Channel; value: string }[] =>
  !d.live ? [] : [...(c.phone ? [{ channel: "PHONE" as const, value: c.phone }] : []), ...(c.email && d.provider.email ? [{ channel: "EMAIL" as const, value: c.email }] : [])];

export const sendAccount = (d: AuthDeps, channel: Channel, value: string, template: AccountTemplate, vars: Record<string, string>) =>
  d.provider.send({ to: channel === "PHONE" ? toE164India(value) : value, channel: channel === "PHONE" ? "SMS" : "EMAIL", ...(channel === "EMAIL" ? { subject: SUBJECT[template] } : {}), body: render(template, "en", vars), template, reference: randomUUID() });

/** Tells someone that their sign-in changed, on everything we can reach them on. A failed notice never undoes the change. */
export async function notice(d: AuthDeps, to: Contact, template: "PASSWORD_CHANGED" | "CONTACT_CHANGED", vars: Record<string, string> = {}) {
  const now = new Date();
  await Promise.allSettled(reachable(d, to).map((c) => sendAccount(d, c.channel, c.value, template, { ...vars, date: fmtDate(now), time: fmtTime(now) })));
}

/** Asking for codes is counted per number or email, and per address, before anything is looked up, so the answer is the same whoever is asked about. */
export async function limitCodeRequests(db: PrismaClient, purpose: string, value: string, ip: string) {
  await limit(db, throttleKey("codes-from", ip), RULES.codeRequestAddress, "Too many codes requested");
  await limit(db, throttleKey("code", purpose, value), RULES.codeRequest, "Too many codes requested");
}

const hashFor = (d: AuthDeps, purpose: Purpose, value: string, code: string) => hashOtp(`${purpose}|${value}`, code, d.secret);

export async function sendCode(d: AuthDeps, o: { purpose: Purpose; channel: Channel; value: string; identityId?: string }): Promise<{ devCode?: string }> {
  const code = generateOtp();
  const row = await d.db.contactCode.create({ data: { purpose: o.purpose, channel: o.channel, value: o.value, identityId: o.identityId, codeHash: hashFor(d, o.purpose, o.value, code), expiresAt: new Date(Date.now() + TTL_MINUTES * 60_000) } });
  try {
    await sendAccount(d, o.channel, o.value, o.purpose === "RESET" ? "RESET_CODE" : "CONTACT_CODE", { code });
  } catch (e) {
    await d.db.contactCode.update({ where: { id: row.id }, data: { usedAt: new Date() } }); // never delivered, so it can never be used
    throw e;
  }
  return d.devCodes ? { devCode: code } : {};
}

/**
 * Checks and uses up a code. The try is counted in the same statement that finds the code still open, so several guesses sent at once get no more
 * than five answers between them, and a right code works for one of them only.
 */
export async function takeCode(d: AuthDeps, o: { purpose: Purpose; value: string; code: string; identityId?: string }): Promise<{ identityId: string | null } | null> {
  const row = await d.db.contactCode.findFirst({ where: { purpose: o.purpose, value: o.value, usedAt: null, expiresAt: { gt: new Date() }, ...(o.identityId ? { identityId: o.identityId } : {}) }, orderBy: { createdAt: "desc" } });
  if (!row) return null;
  const counted = await d.db.contactCode.updateMany({ where: { id: row.id, attempts: { lt: 5 }, usedAt: null }, data: { attempts: { increment: 1 } } });
  if (counted.count === 0 || !safeEqualHex(row.codeHash, hashFor(d, o.purpose, o.value, o.code))) return null;
  const won = await d.db.contactCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  return won.count === 1 ? { identityId: row.identityId } : null;
}
