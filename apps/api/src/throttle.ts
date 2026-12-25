import { createHmac } from "node:crypto";
import type { PrismaClient } from "@hms/db";
import { httpError } from "./util";

/** At most `max` tries in `windowS` seconds; one more and the key waits `blockS` seconds. */
export interface Rule { max: number; windowS: number; blockS: number }

let secret = "";
export const configureThrottle = (appSecret: string) => { secret = appSecret; };
/** Counters are named by a keyed hash, so the table never lists whose phone or email is being tried. */
export const throttleKey = (...parts: string[]) => createHmac("sha256", secret).update(`throttle|${parts.join("|")}`).digest("base64url");

/**
 * Counts one try and says how many seconds to wait (0: go ahead). The try is counted before the password or code is looked at, in one
 * statement, so any number of requests at once on any number of servers get no more than `max` answers.
 */
export async function hit(db: PrismaClient, key: string, r: Rule): Promise<number> {
  const rows = await db.$queryRaw<{ wait: number | null }[]>`
    INSERT INTO platform.auth_throttles AS t (key, hits, window_ends_at) VALUES (${key}, 1, now() + make_interval(secs => ${r.windowS}))
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN t.blocked_until > now() THEN t.hits WHEN t.blocked_until IS NOT NULL OR t.window_ends_at <= now() THEN 1 ELSE t.hits + 1 END,
      window_ends_at = CASE WHEN t.blocked_until > now() THEN t.window_ends_at WHEN t.blocked_until IS NOT NULL OR t.window_ends_at <= now() THEN now() + make_interval(secs => ${r.windowS}) ELSE t.window_ends_at END,
      blocked_until = CASE WHEN t.blocked_until > now() THEN t.blocked_until WHEN t.blocked_until IS NULL AND t.window_ends_at > now() AND t.hits + 1 > ${r.max} THEN now() + make_interval(secs => ${r.blockS}) ELSE NULL END
    RETURNING extract(epoch FROM blocked_until - now())::float8 AS wait`;
  return Math.max(0, Math.ceil(rows[0]?.wait ?? 0));
}
/** A right answer wipes the slate. */
export const clearHits = (db: PrismaClient, ...keys: string[]) => db.authThrottle.deleteMany({ where: { key: { in: keys } } });
/** Takes one try back on a counter that many people share. */
export const unhit = (db: PrismaClient, key: string) => db.$executeRaw`UPDATE platform.auth_throttles SET hits = greatest(hits - 1, 0) WHERE key = ${key} AND blocked_until IS NULL`;

const wait = (s: number) => (s < 90 ? "a minute" : `${Math.ceil(s / 60)} minutes`);
export const tooMany = (seconds: number, what = "Too many tries") => httpError(429, `${what}. Try again in ${wait(seconds)}.`, { code: "TOO_MANY_TRIES", retryAfterSeconds: seconds });
export async function limit(db: PrismaClient, key: string, r: Rule, what?: string): Promise<void> {
  const s = await hit(db, key, r);
  if (s > 0) throw tooMany(s, what);
}

export const RULES = {
  /** Wrong passwords for one account from one place. */
  place: { max: 8, windowS: 600, blockS: 300 },
  /** Wrong passwords for one account from everywhere. Only a short wait, and never for a place the person has signed in from before, so a stranger cannot keep them out. */
  account: { max: 30, windowS: 600, blockS: 60 },
  /** Wrong passwords from one place for any account. High, because a whole hospital can share one address. */
  address: { max: 200, windowS: 600, blockS: 120 },
  /** Wrong second-step codes: reached only with the right password. */
  secondStep: { max: 5, windowS: 600, blockS: 600 },
  /** Asking for a code to one number or email from one place. */
  codeRequest: { max: 3, windowS: 600, blockS: 600 },
  /** The same from everywhere, for places the person has not signed in from; after that one a minute, and at most so many in a day. */
  codeRequestNumber: { max: 10, windowS: 600, blockS: 600 },
  codeRequestTurn: { max: 1, windowS: 60, blockS: 60 },
  codeRequestDay: { max: 40, windowS: 86_400, blockS: 7_200 },
  codeRequestAddress: { max: 60, windowS: 600, blockS: 300 },
  /** Invitations and reset links one hospital can start in an hour. */
  invites: { max: 60, windowS: 3600, blockS: 1800 },
  /** Opening invitation and reset links from one place. */
  links: { max: 60, windowS: 600, blockS: 300 },
} satisfies Record<string, Rule>;
